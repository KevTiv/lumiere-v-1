//! Invoice total recomputation, three-way match validation, and invoice posting reducers.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::chart_of_accounts::{account_account, AccountAccount};
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::purchasing::purchase_orders::{
    purchase_order, purchase_order_line, validate_three_way_match_po_lines,
};
use crate::types::{AccountMoveState, AccountTypeInternal, MoveType, PaymentState};

use super::helpers::{
    compute_invoice_totals_internal, load_account_move_in_scope, load_move_lines_in_scope,
    post_cogs_entries,
};
use super::manual_invoice::capture_invoice_metadata_for_move;
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

#[spacetimedb::reducer]
pub fn compute_invoice_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    match move_record.move_type {
        MoveType::OutInvoice | MoveType::InInvoice | MoveType::OutRefund | MoveType::InRefund => {}
        _ => {
            return Err("compute_invoice_totals is only valid for invoice/refund moves".to_string())
        }
    }

    compute_invoice_totals_internal(ctx, organization_id, move_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "compute_invoice_totals",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "COMPUTE_TOTALS",
            old_values: None,
            new_values: None,
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Mark all lines on a draft move as posted, re-loading each row by primary key so
/// stale index snapshots cannot trigger WASM update panics.
pub(super) fn mark_move_lines_posted(
    ctx: &ReducerContext,
    move_id: u64,
    name: &str,
) -> Result<(), String> {
    let line_ids: Vec<u64> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .map(|l| l.id)
        .collect();

    if line_ids.is_empty() {
        return Err("Cannot post a move without lines".to_string());
    }

    for line_id in line_ids {
        if line_id == 0 {
            return Err("Encountered move line with invalid id 0".to_string());
        }
        let line = ctx
            .db
            .account_move_line()
            .id()
            .find(&line_id)
            .ok_or_else(|| format!("Move line {line_id} not found before post"))?;
        let account_id = line.account_id;
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Posted,
            move_name: Some(name.to_string()),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
        if let Some(account) = ctx.db.account_account().id().find(&account_id) {
            if !account.used {
                ctx.db.account_account().id().update(AccountAccount {
                    used: true,
                    write_uid: Some(ctx.sender()),
                    write_date: Some(ctx.timestamp),
                    ..account
                });
            }
        }
    }

    Ok(())
}

/// PO-owned relations are authority; origin is only a consistency label.
/// Legacy bills without exact line provenance must be repaired from evidence, not guessed.
pub(super) fn validate_in_invoice_three_way_match(
    ctx: &ReducerContext,
    move_record: &AccountMove,
    move_id: u64,
) -> Result<(), String> {
    // Scan all owners, including other tenants: a foreign or duplicate owner
    // must not disappear merely because the current-company read is scoped.
    let bill_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .collect();
    for ml in &bill_lines {
        if ml.organization_id != move_record.organization_id
            || ml.company_id != move_record.company_id
        {
            return Err(
                "strict PO provenance failed: bill line has inconsistent scope or parent".into(),
            );
        }
        if !ml.quantity.is_finite() || !ml.price_unit.is_finite() {
            return Err(format!(
                "strict PO provenance failed: bill line {} has nonfinite quantity or price",
                ml.id
            ));
        }
    }
    let mut source_po = None;
    for po in ctx.db.purchase_order().iter() {
        let occurrences = po.invoice_ids.iter().filter(|&&id| id == move_id).count();
        if occurrences == 0 {
            continue;
        }
        if occurrences != 1 || source_po.is_some() {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} has multiple or duplicate PO owners"
            ));
        }
        if po.organization_id != move_record.organization_id
            || po.company_id != move_record.company_id
        {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} PO owner is outside bill scope"
            ));
        }
        source_po = Some(po);
    }

    let Some(po) = source_po else {
        if ctx.db.purchase_order_line().iter().any(|source| {
            source
                .invoice_lines
                .iter()
                .any(|id| bill_lines.iter().any(|line| line.id == *id))
        }) {
            return Err(format!("strict PO provenance failed: bill {move_id} has source membership without canonical PO ownership"));
        }
        if move_record.invoice_origin.as_deref().is_some_and(|origin| {
            origin
                .strip_prefix("PO")
                .and_then(|id| id.parse::<u64>().ok())
                .is_some_and(|id| origin == format!("PO{id}"))
        }) {
            return Err(format!("strict PO provenance failed: bill {move_id} asserts PO origin without canonical PO ownership"));
        }
        return Ok(()); // Legitimate manual, non-PO vendor invoice.
    };
    let po_id = po.id;
    if move_record.partner_id != Some(po.partner_id) {
        return Err(format!(
            "strict PO provenance failed: bill {move_id} partner disagrees with PO {po_id}"
        ));
    }
    for ml in &bill_lines {
        if (ml.product_id.is_some()
            || ctx
                .db
                .account_account()
                .id()
                .find(&ml.account_id)
                .is_some_and(|account| account.internal_type == Some(AccountTypeInternal::Payable)))
            && ml.partner_id != Some(po.partner_id)
        {
            return Err(format!(
                "strict PO provenance failed: bill line {} partner disagrees with PO {po_id}",
                ml.id
            ));
        }
    }
    if let Some(origin) = move_record.invoice_origin.as_deref() {
        if origin != format!("PO{po_id}") {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} origin disagrees with PO {po_id}"
            ));
        }
    }

    let po_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&po_id)
        .collect();

    if po_lines.is_empty() {
        return Err(format!(
            "strict PO provenance failed: PO {po_id} has no source lines"
        ));
    }
    for line in &po_lines {
        if line.organization_id != po.organization_id
            || line.company_id != po.company_id
            || line.order_id != po_id
            || line.partner_id != po.partner_id
            || line.currency_id != po.currency_id
        {
            return Err(
                "strict PO provenance failed: PO line has inconsistent scope or parent".into(),
            );
        }
        if !line.qty_received.is_finite()
            || !line.qty_invoiced.is_finite()
            || !line.price_unit.is_finite()
        {
            return Err(format!(
                "strict PO provenance failed: PO line {} has nonfinite quantity or price",
                line.id
            ));
        }
    }

    // Reverse edges must survive deletion/rebalancing, not just forward lookup.
    let mut current_memberships = std::collections::BTreeSet::new();
    for source in &po_lines {
        for &id in &source.invoice_lines {
            let occurrences = ctx
                .db
                .purchase_order_line()
                .iter()
                .map(|line| {
                    line.invoice_lines
                        .iter()
                        .filter(|&&member| member == id)
                        .count()
                })
                .sum::<usize>();
            if occurrences != 1 {
                return Err(
                    "strict PO provenance failed: multiple or duplicate source memberships".into(),
                );
            }
            let referenced = ctx
                .db
                .account_move_line()
                .id()
                .find(&id)
                .ok_or("strict PO provenance failed: dangling source invoice membership")?;
            if referenced.organization_id != po.organization_id
                || referenced.company_id != po.company_id
                || po
                    .invoice_ids
                    .iter()
                    .filter(|&&bill| bill == referenced.move_id)
                    .count()
                    != 1
            {
                return Err("strict PO provenance failed: source invoice membership has inconsistent scope or parent".into());
            }
            let parent =
                ctx.db.account_move().id().find(&referenced.move_id).ok_or(
                    "strict PO provenance failed: source invoice membership parent missing",
                )?;
            if parent.organization_id != po.organization_id || parent.company_id != po.company_id {
                return Err("strict PO provenance failed: source invoice membership has inconsistent scope or parent".into());
            }
            if referenced.product_id != Some(source.product_id) {
                return Err(format!(
                    "strict PO provenance failed: product disagrees with source PO line {}",
                    source.id
                ));
            }
            if !referenced.quantity.is_finite() || !referenced.price_unit.is_finite() {
                return Err("strict PO provenance failed: source invoice membership has nonfinite quantity or price".into());
            }
            if referenced.move_id == move_id {
                current_memberships.insert(id);
            }
        }
    }

    let tolerance = crate::purchasing::purchase_orders::qty_match_tolerance_for_order(&po);
    let price_tol = crate::purchasing::purchase_orders::price_match_tolerance_for_order(&po);
    validate_three_way_match_po_lines(&po_lines, tolerance)?;

    for ml in &bill_lines {
        if ml.organization_id != move_record.organization_id
            || ml.company_id != move_record.company_id
            || ml.move_id != move_id
        {
            return Err(
                "strict PO provenance failed: bill line has inconsistent scope or parent".into(),
            );
        }
        let Some(product_id) = ml.product_id else {
            continue; // Payable and tax lines retain their Accounting owners.
        };
        let mut source_line = None;
        for line in ctx.db.purchase_order_line().iter() {
            let occurrences = line.invoice_lines.iter().filter(|&&id| id == ml.id).count();
            if occurrences == 0 {
                continue;
            }
            if occurrences != 1 || source_line.is_some() {
                return Err(format!("strict PO provenance failed: bill line {} has multiple or duplicate source memberships", ml.id));
            }
            if line.order_id != po_id
                || line.organization_id != po.organization_id
                || line.company_id != po.company_id
                || line.partner_id != po.partner_id
                || line.currency_id != po.currency_id
            {
                return Err(format!("strict PO provenance failed: bill line {} source has inconsistent scope or parent", ml.id));
            }
            source_line = Some(line);
        }
        let po_line = source_line.ok_or_else(|| {
            format!(
                "strict PO provenance failed: bill line {} has no exact source PO line membership",
                ml.id
            )
        })?;
        if po_line.product_id != product_id {
            return Err(format!("strict PO provenance failed: bill line {} product disagrees with source PO line {}", ml.id, po_line.id));
        };
        if ml.quantity > po_line.qty_received + tolerance {
            return Err(format!(
                "three-way match failed: line {} billed {:.4} exceeds received {:.4}",
                po_line.id, ml.quantity, po_line.qty_received
            ));
        }
        if (ml.price_unit - po_line.price_unit).abs() > price_tol {
            return Err(format!(
                "three-way match failed: line {} bill price {:.4} differs from PO price {:.4} (tol {:.4})",
                po_line.id, ml.price_unit, po_line.price_unit, price_tol
            ));
        }
    }

    let actual_products: std::collections::BTreeSet<_> = bill_lines
        .iter()
        .filter(|line| line.product_id.is_some())
        .map(|line| line.id)
        .collect();
    if current_memberships != actual_products {
        return Err("strict PO provenance failed: bill product lines do not exactly match source memberships".into());
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn post_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    cogs_account_id: u64,
    inventory_account_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    if move_record.state != AccountMoveState::Draft {
        return Err("Invoice is not in draft state".to_string());
    }

    match move_record.move_type {
        MoveType::OutInvoice | MoveType::InInvoice | MoveType::OutRefund | MoveType::InRefund => {}
        _ => return Err("post_invoice is only valid for invoice/refund moves".to_string()),
    }

    if move_record.move_type == MoveType::InInvoice {
        validate_in_invoice_three_way_match(ctx, &move_record, move_id)?;
    }

    ensure_accounting_period_open_for_date(ctx, move_record.company_id, move_record.date)?;

    crate::accounting::credit_control::ensure_partner_credit_allows_invoice(
        ctx,
        organization_id,
        move_record.company_id,
        move_record.partner_id,
        move_record.amount_total,
    )?;
    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        move_record.company_id,
        &move_record.move_type,
        move_record.partner_id,
        move_record.metadata.as_deref(),
    )?;

    compute_invoice_totals_internal(ctx, organization_id, move_id)?;
    post_cogs_entries(
        ctx,
        organization_id,
        &move_record,
        cogs_account_id,
        inventory_account_id,
    )?;

    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    let total_debit: f64 = lines.iter().map(|l| l.debit).sum();
    let total_credit: f64 = lines.iter().map(|l| l.credit).sum();

    if (total_debit - total_credit).abs() > 0.01 {
        return Err("Invoice move is not balanced after COGS posting".to_string());
    }

    let name = if move_record.name.is_empty() {
        format!("INV{}/{}", move_record.journal_id, move_id)
    } else {
        move_record.name.clone()
    };

    mark_move_lines_posted(ctx, move_id, &name)?;

    let refreshed = load_account_move_in_scope(ctx, organization_id, move_id)?;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        name,
        posted_before: true,
        payment_state: PaymentState::NotPaid,
        metadata,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..refreshed
    });

    write_business_audit(
        ctx,
        organization_id,
        "post_invoice",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "POST_INVOICE",
            old_values: Some(serde_json::json!({ "state": "Draft" }).to_string()),
            new_values: Some(serde_json::json!({ "state": "Posted" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    if move_record.move_type == MoveType::OutInvoice {
        if let Some(sale_order_id) = move_record.sale_order_id {
            crate::sales::oms_extensions::maybe_accrue_commission_on_invoice_post(
                ctx,
                organization_id,
                sale_order_id,
            )?;
        }
        crate::workflow::designer::events::dispatch(
            ctx,
            organization_id,
            move_record.company_id,
            move_id,
            crate::workflow::designer::events::RecordEvent::CustomerInvoicePosted,
        )?;
    }

    Ok(())
}
