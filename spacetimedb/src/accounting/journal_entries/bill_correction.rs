//! Purchase-order vendor bill line correction with exact tax and FX evidence.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::chart_of_accounts::account_account;
use crate::accounting::relations::require_active_tax;
use crate::core::audit::audit_log;
use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::purchasing::purchase_orders::{purchase_order, purchase_order_line};
use crate::types::{AccountMoveState, AccountTypeInternal, MoveType};

use super::billing_purchasing::purchase_bill_tax_rules;
use super::helpers::{
    compute_invoice_totals_internal, load_account_move_in_scope, load_move_lines_in_scope,
};
use super::params::UpdateAccountMoveLineParams;
use super::reconciliation::is_receivable_or_payable_line_type;
use super::tables::{account_move_line, AccountMove, AccountMoveLine};

/// Correct a PO bill with exact source, tax-line and FX evidence without changing identities.
/// All validation precedes writes; SpacetimeDB commits the correction atomically.
pub(super) fn correct_po_bill_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line: AccountMoveLine,
    params: &UpdateAccountMoveLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;
    let bill = load_account_move_in_scope(ctx, organization_id, line.move_id)?;
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        bill.company_id,
        ctx.sender(),
    )?;
    if bill.move_type != MoveType::InInvoice
        || bill.state != AccountMoveState::Draft
        || bill.posted_before
    {
        return Err("Economic correction requires a never-posted draft vendor bill".into());
    }
    let (fx, rounding) = correction_fx(ctx, &bill)?;
    if params.debit.is_some()
        || params.credit.is_some()
        || params.partner_id.is_some()
        || params.analytic_account_id.is_some()
        || params.metadata.is_some()
    {
        return Err("Economic correction cannot be combined with journal or relation edits".into());
    }
    let expected_qty = params
        .expected_quantity
        .ok_or("Reviewed quantity is required")?;
    let expected_price = params
        .expected_price_unit
        .ok_or("Reviewed unit price is required")?;
    if !expected_qty.is_finite()
        || !expected_price.is_finite()
        || line.quantity != expected_qty
        || line.price_unit != expected_price
    {
        return Err("Bill line changed; refresh and review before correcting".into());
    }
    let quantity = params.quantity.unwrap_or(line.quantity);
    let price = params.price_unit.unwrap_or(line.price_unit);
    let proposed = correction_economics(ctx, &bill, &line, quantity, price)?;
    let subtotal = proposed.subtotal;
    let origin = bill
        .invoice_origin
        .as_deref()
        .ok_or("Canonical PO origin is required")?;
    let po_id: u64 = origin
        .strip_prefix("PO")
        .and_then(|v| v.parse().ok())
        .ok_or("Canonical PO origin is required")?;
    if origin != format!("PO{po_id}") {
        return Err("Canonical PO origin is required".into());
    }
    let po = ctx
        .db
        .purchase_order()
        .id()
        .find(&po_id)
        .ok_or("Linked purchase order unavailable")?;
    if po.organization_id != organization_id
        || po.company_id != bill.company_id
        || po.currency_id != bill.currency_id
        || Some(po.partner_id) != bill.partner_id
        || po.invoice_ids.iter().filter(|id| **id == bill.id).count() != 1
        || ctx
            .db
            .purchase_order()
            .iter()
            .filter(|p| p.invoice_ids.contains(&bill.id))
            .count()
            != 1
    {
        return Err("Bill purchase-order lineage is invalid".into());
    }
    let po_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&po.id)
        .collect();
    let owners: Vec<_> = po_lines
        .iter()
        .filter(|p| p.invoice_lines.contains(&line.id))
        .collect();
    if owners.len() != 1
        || owners[0]
            .invoice_lines
            .iter()
            .filter(|id| **id == line.id)
            .count()
            != 1
    {
        return Err(
            "Bill line requires one exact PO-line relationship; legacy lineage cannot be guessed"
                .into(),
        );
    }
    let mut source = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&owners[0].id)
        .ok_or("Source PO line unavailable")?;
    if ctx
        .db
        .purchase_order_line()
        .iter()
        .filter(|p| p.invoice_lines.contains(&line.id))
        .count()
        != 1
        || source.organization_id != organization_id
        || source.company_id != bill.company_id
        || source.currency_id != bill.currency_id
        || line.product_id != Some(source.product_id)
        || line.product_uom_id != Some(source.product_uom)
        || line.partner_id != bill.partner_id
    {
        return Err("Bill-line source identity is invalid".into());
    }
    let mut source_billed = 0.0;
    let mut unique_ids = std::collections::BTreeSet::new();
    for id in &source.invoice_lines {
        if !unique_ids.insert(*id) {
            return Err("Duplicate bill-line relationship".into());
        }
        let related = ctx
            .db
            .account_move_line()
            .id()
            .find(id)
            .ok_or("Dangling bill-line relationship")?;
        let related_bill = load_account_move_in_scope(ctx, organization_id, related.move_id)?;
        if related.company_id != bill.company_id
            || related.organization_id != organization_id
            || related.product_id != line.product_id
            || related.product_uom_id != line.product_uom_id
            || related_bill.move_type != MoveType::InInvoice
            || related_bill.currency_id != bill.currency_id
            || related_bill.state == AccountMoveState::Cancelled
            || related_bill.invoice_origin.as_deref() != Some(origin)
            || !po.invoice_ids.contains(&related.move_id)
            || !related.quantity.is_finite()
            || related.quantity < 0.0
        {
            return Err("Bill-line quantity lineage is invalid".into());
        }
        source_billed += related.quantity;
    }
    let tolerance = crate::purchasing::purchase_orders::qty_match_tolerance_for_order(&po);
    if !tolerance.is_finite()
        || !source.qty_invoiced.is_finite()
        || (source_billed - source.qty_invoiced).abs() > 1e-8
        || !source.qty_received.is_finite()
        || !source.product_qty.is_finite()
        || source.qty_received < 0.0
        || source.product_qty < 0.0
        || source.qty_invoiced < 0.0
    {
        return Err("PO billed quantity does not agree with exact bill-line lineage".into());
    }
    let next_billed = source_billed - line.quantity + quantity;
    if !next_billed.is_finite()
        || next_billed > source.qty_received + tolerance
        || next_billed > source.product_qty + tolerance
    {
        return Err("Corrected billed quantity exceeds received or ordered quantity".into());
    }
    let bill_lines = load_move_lines_in_scope(ctx, organization_id, &bill)?;
    let counterparts: Vec<_> = bill_lines
        .iter()
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .collect();
    if counterparts.len() != 1
        || !counterparts[0]
            .account_internal_type
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("payable"))
        || counterparts[0].partner_id != bill.partner_id
    {
        return Err("Economic correction requires one canonical payable line".into());
    }
    let mut payable = counterparts[0].clone();
    let mut total = 0.0;
    let mut previous_total = 0.0;
    let mut ledger_total = 0.0;
    let mut previous_ledger_total = 0.0;
    // Each tax must have one explicit aggregate journal row. Repartitioned or
    // unlinked tax amounts cannot be reconstructed from PO price_tax.
    let mut tax_totals = std::collections::BTreeMap::<u64, (f64, f64, f64, f64)>::new();
    for expense in bill_lines
        .iter()
        .filter(|l| l.id != payable.id && l.tax_line_id.is_none())
    {
        let exact_sources: Vec<_> = po_lines
            .iter()
            .filter(|p| p.invoice_lines.contains(&expense.id))
            .collect();
        if exact_sources.len() != 1
            || ctx
                .db
                .purchase_order_line()
                .iter()
                .filter(|p| p.invoice_lines.contains(&expense.id))
                .count()
                != 1
            || expense.product_id != Some(exact_sources[0].product_id)
            || expense.product_uom_id != Some(exact_sources[0].product_uom)
            || expense.partner_id != bill.partner_id
            || expense.exclude_from_invoice_tab
            || expense.display_type.is_some()
            || expense.tax_group_id.is_some()
            || expense.tax_repartition_line_id.is_some()
            || exact_sources[0].organization_id != organization_id
            || exact_sources[0].company_id != bill.company_id
            || exact_sources[0].currency_id != bill.currency_id
            || exact_sources[0]
                .invoice_lines
                .iter()
                .filter(|id| **id == expense.id)
                .count()
                != 1
        {
            return Err("Economic correction requires canonical PO expense lines".into());
        }
        let old = correction_economics(ctx, &bill, expense, expense.quantity, expense.price_unit)?;
        let new = if expense.id == line.id {
            &proposed
        } else {
            &old
        };
        let old_ledger =
            crate::accounting::bill_economics::ledger_amount(old.subtotal, fx, rounding)?;
        let new_ledger =
            crate::accounting::bill_economics::ledger_amount(new.subtotal, fx, rounding)?;
        validate_correction_amounts(
            ctx,
            expense,
            &bill,
            old.subtotal,
            old.total,
            old_ledger,
            false,
        )?;
        previous_total += old.subtotal;
        total += new.subtotal;
        previous_ledger_total += old_ledger;
        ledger_total += new_ledger;
        for (id, old_tax) in &old.taxes {
            let values = tax_totals.entry(*id).or_default();
            values.0 += old_tax;
            values.1 += new.taxes[id];
            values.2 += old.subtotal;
            values.3 += new.subtotal;
        }
    }
    let mut tax_updates = Vec::new();
    let mut seen_taxes = std::collections::BTreeSet::new();
    for tax_line in bill_lines.iter().filter(|l| l.tax_line_id.is_some()) {
        let id = tax_line.tax_line_id.ok_or("Tax identity missing")?;
        let values = tax_totals
            .get(&id)
            .ok_or("Tax journal row has no expense tax relationship")?;
        let tax = require_active_tax(ctx, organization_id, bill.company_id, id, "correction")?;
        if !seen_taxes.insert(id)
            || tax_line.product_id.is_some()
            || !tax_line.tax_ids.is_empty()
            || tax_line.tax_repartition_line_id.is_some()
            || tax_line.tax_group_id != tax.tax_group_id
            || tax_line.partner_id != bill.partner_id
            || tax_line.discount != 0.0
            || !correction_equal(tax_line.tax_base_amount, values.2)
        {
            return Err("Tax journal identity or base is inconsistent".into());
        }
        let old_ledger = crate::accounting::bill_economics::ledger_amount(values.0, fx, rounding)?;
        let new_ledger = crate::accounting::bill_economics::ledger_amount(values.1, fx, rounding)?;
        validate_correction_amounts(ctx, tax_line, &bill, values.0, values.0, old_ledger, false)?;
        let mut updated_tax = tax_line.clone();
        apply_correction_amounts(&mut updated_tax, values.1, new_ledger, false);
        updated_tax.quantity = 1.0;
        updated_tax.price_unit = values.1;
        updated_tax.tax_base_amount = values.3;
        updated_tax.write_uid = Some(ctx.sender());
        updated_tax.write_date = Some(ctx.timestamp);
        tax_updates.push(updated_tax);
        previous_total += values.0;
        total += values.1;
        previous_ledger_total += old_ledger;
        ledger_total += new_ledger;
    }
    if seen_taxes.len() != tax_totals.len() {
        return Err("Every expense tax requires one exact tax journal row".into());
    }
    validate_correction_amounts(
        ctx,
        &payable,
        &bill,
        previous_total,
        previous_total,
        previous_ledger_total,
        true,
    )?;
    let old_tax_total: f64 = tax_totals.values().map(|v| v.0).sum();
    if !correction_equal(bill.amount_tax, old_tax_total)
        || !total.is_finite()
        || !ledger_total.is_finite()
        || !payable.tax_ids.is_empty()
        || payable.tax_line_id.is_some()
        || payable.tax_group_id.is_some()
    {
        return Err("Bill tax or payable economics do not agree".into());
    }
    let before = serde_json::json!({"quantity": line.quantity, "price_unit": line.price_unit, "discount": line.discount, "subtotal": line.price_subtotal, "total": bill.amount_total});
    let mut updated = line;
    updated.quantity = quantity;
    updated.price_unit = price;
    updated.name = params.name.clone().unwrap_or(updated.name);
    apply_correction_amounts(
        &mut updated,
        subtotal,
        crate::accounting::bill_economics::ledger_amount(subtotal, fx, rounding)?,
        false,
    );
    updated.price_total = proposed.total;
    updated.write_uid = Some(ctx.sender());
    updated.write_date = Some(ctx.timestamp);
    payable.quantity = 1.0;
    payable.price_unit = total;
    apply_correction_amounts(&mut payable, total, ledger_total, true);
    payable.write_uid = Some(ctx.sender());
    payable.write_date = Some(ctx.timestamp);
    source.qty_invoiced = next_billed;
    source.qty_to_invoice = (source.qty_received - next_billed).max(0.0);
    source.match_state =
        crate::purchasing::purchase_orders::compute_line_match_state(&source, tolerance);
    source.write_uid = ctx.sender();
    source.write_date = ctx.timestamp;
    ctx.db.account_move_line().id().update(updated.clone());
    ctx.db.account_move_line().id().update(payable);
    for tax_line in tax_updates {
        ctx.db.account_move_line().id().update(tax_line);
    }
    crate::purchasing::purchase_orders::persist_line_match_state(ctx, &po, source);
    crate::purchasing::purchase_orders::refresh_po_invoice_status(ctx, organization_id, po.id)?;
    compute_invoice_totals_internal(ctx, organization_id, bill.id)?;
    write_business_audit(ctx, organization_id,
        "update_account_move_line", AuditLogParams { company_id: Some(bill.company_id), table_name: "account_move_line", record_id: updated.id, action: "CORRECT_ECONOMICS", old_values: Some(before.to_string()), new_values: Some(serde_json::json!({"quantity": quantity, "price_unit": price, "subtotal": subtotal, "total": total}).to_string()), changed_fields: vec!["quantity".into(), "price_unit".into(), "price_subtotal".into()], metadata: Some(serde_json::json!({"currency_id": bill.currency_id, "company_currency_id": bill.company_currency_id, "fx_rate": fx, "discount": updated.discount, "tax_ids": updated.tax_ids}).to_string()) })?;
    Ok(())
}

fn correction_economics(
    ctx: &ReducerContext,
    bill: &AccountMove,
    line: &AccountMoveLine,
    quantity: f64,
    price: f64,
) -> Result<crate::accounting::bill_economics::BillEconomics, String> {
    let taxes = purchase_bill_tax_rules(ctx, bill.organization_id, bill.company_id, &line.tax_ids)?;
    crate::accounting::bill_economics::calculate(quantity, price, line.discount, &taxes)
}

fn correction_fx(ctx: &ReducerContext, bill: &AccountMove) -> Result<(f64, Option<f64>), String> {
    let created_at = bill
        .create_date
        .ok_or("Bill creation timestamp is unavailable")?;
    let creator = bill.create_uid.ok_or("Bill creator is unavailable")?;
    let creation_events: Vec<_> = ctx
        .db
        .audit_log()
        .audit_by_table()
        .filter(&"account_move".to_string())
        .filter(|event| {
            event.organization_id == bill.organization_id
                && event.company_id == Some(bill.company_id)
                && event.record_id == bill.id
                && event.action == "CREATE"
                && event.timestamp == created_at
                && event.user_identity == creator
        })
        .collect();
    if creation_events.len() != 1 {
        return Err("Bill FX snapshot audit evidence is missing or ambiguous".into());
    }
    let values: serde_json::Value = serde_json::from_str(
        creation_events[0]
            .new_values
            .as_deref()
            .ok_or("Bill FX snapshot audit evidence is missing")?,
    )
    .map_err(|_| "Bill FX snapshot audit evidence is invalid")?;
    let snapshot = values
        .get("fx_snapshot")
        .and_then(serde_json::Value::as_object)
        .ok_or("Bill FX snapshot audit evidence is missing")?;

    let required_u64 = |name: &str| {
        snapshot
            .get(name)
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| format!("Bill FX snapshot {name} is invalid"))
    };
    if required_u64("version")? != 1
        || required_u64("from_currency_id")? != bill.currency_id
        || required_u64("to_currency_id")? != bill.company_currency_id
        || snapshot
            .get("as_of_micros")
            .and_then(serde_json::Value::as_i64)
            != Some(
                bill.invoice_date
                    .unwrap_or(bill.date)
                    .to_micros_since_unix_epoch(),
            )
    {
        return Err("Bill FX snapshot does not match the bill identity or date".into());
    }
    let rate = snapshot
        .get("rate")
        .and_then(serde_json::Value::as_f64)
        .filter(|rate| rate.is_finite() && *rate > 0.0)
        .ok_or("Bill FX snapshot rate is invalid")?;
    let rounding = match snapshot.get("company_rounding") {
        Some(serde_json::Value::Null) | None => None,
        Some(value) => Some(
            value
                .as_f64()
                .filter(|rounding| rounding.is_finite() && *rounding > 0.0)
                .ok_or("Bill FX snapshot rounding is invalid")?,
        ),
    };

    if bill.currency_id == bill.company_currency_id {
        if !correction_equal(rate, 1.0)
            || rounding.is_some()
            || snapshot
                .get("source_kind")
                .and_then(serde_json::Value::as_str)
                != Some("identity")
            || !snapshot
                .get("source_id")
                .is_none_or(serde_json::Value::is_null)
        {
            return Err("Bill identity-currency FX snapshot is inconsistent".into());
        }
        return Ok((rate, rounding));
    }

    if snapshot
        .get("source_kind")
        .and_then(serde_json::Value::as_str)
        != Some("currency_rate")
    {
        return Err("Bill foreign-currency FX snapshot source is invalid".into());
    }
    let _source_id = required_u64("source_id")?;
    let source_date_micros = snapshot
        .get("source_date_micros")
        .and_then(serde_json::Value::as_i64)
        .ok_or("Bill FX snapshot source date is invalid")?;
    let source_company_id = match snapshot.get("source_company_id") {
        Some(serde_json::Value::Null) | None => None,
        Some(value) => Some(
            value
                .as_u64()
                .ok_or("Bill FX snapshot source company is invalid")?,
        ),
    };
    if source_date_micros
        > bill
            .invoice_date
            .unwrap_or(bill.date)
            .to_micros_since_unix_epoch()
        || source_company_id.is_some_and(|id| id != bill.company_id)
    {
        return Err("Bill FX snapshot source is inconsistent with the bill".into());
    }
    Ok((rate, rounding))
}

fn correction_equal(actual: f64, expected: f64) -> bool {
    actual.is_finite() && expected.is_finite() && (actual - expected).abs() <= 1e-8
}

fn validate_correction_amounts(
    ctx: &ReducerContext,
    line: &AccountMoveLine,
    bill: &AccountMove,
    amount: f64,
    total: f64,
    ledger: f64,
    credit: bool,
) -> Result<(), String> {
    let sign = if credit { -1.0 } else { 1.0 };
    let account = ctx
        .db
        .account_account()
        .id()
        .find(&line.account_id)
        .ok_or("Correction account unavailable")?;
    let payable = matches!(account.internal_type, Some(AccountTypeInternal::Payable));
    if account.organization_id != bill.organization_id
        || account.company_id != bill.company_id
        || account.deprecated
        || payable != credit
        || matches!(account.internal_type, Some(AccountTypeInternal::Receivable))
        || line.currency_id != bill.currency_id
        || line.company_currency_id != bill.company_currency_id
        || line.currency_id_field != Some(bill.currency_id)
        || line.parent_state != AccountMoveState::Draft
        || line.is_matching
        || line.payment_id.is_some()
        || line.statement_line_id.is_some()
        || line.matching_number.is_some()
        || !correction_equal(line.price_subtotal, amount)
        || !correction_equal(line.price, amount)
        || !correction_equal(line.price_total, total)
        || !correction_equal(line.debit, if credit { 0.0 } else { ledger })
        || !correction_equal(line.credit, if credit { ledger } else { 0.0 })
        || !correction_equal(line.balance, sign * ledger)
        || !correction_equal(line.amount_residual, sign * ledger)
        || !correction_equal(line.amount_currency, sign * amount)
        || !correction_equal(line.amount_residual_currency, sign * amount)
        || !correction_equal(line.debit_currency, if credit { 0.0 } else { amount })
        || !correction_equal(line.credit_currency, if credit { amount } else { 0.0 })
    {
        return Err("Stored bill amounts, reconciliation or currency evidence is inconsistent; refresh and review".into());
    }
    Ok(())
}

fn apply_correction_amounts(line: &mut AccountMoveLine, amount: f64, ledger: f64, credit: bool) {
    let sign = if credit { -1.0 } else { 1.0 };
    line.price = amount;
    line.price_subtotal = amount;
    line.price_total = amount;
    line.debit = if credit { 0.0 } else { ledger };
    line.credit = if credit { ledger } else { 0.0 };
    line.balance = sign * ledger;
    line.amount_currency = sign * amount;
    line.amount_residual = sign * ledger;
    line.amount_residual_currency = sign * amount;
    line.debit_currency = if credit { 0.0 } else { amount };
    line.credit_currency = if credit { amount } else { 0.0 };
}

pub(super) fn is_po_owned_vendor_bill(
    ctx: &ReducerContext,
    organization_id: u64,
    move_record: &AccountMove,
) -> Result<bool, String> {
    if move_record.move_type != MoveType::InInvoice {
        return Ok(false);
    }
    let owners: Vec<_> = ctx
        .db
        .purchase_order()
        .iter()
        .filter_map(|order| {
            let occurrences = order
                .invoice_ids
                .iter()
                .filter(|id| **id == move_record.id)
                .count();
            (occurrences > 0).then_some((order, occurrences))
        })
        .collect();
    if owners.is_empty() {
        return Ok(false);
    }
    if owners.len() != 1
        || owners[0].1 != 1
        || owners[0].0.organization_id != organization_id
        || owners[0].0.company_id != move_record.company_id
    {
        return Err("PO-owned bill has invalid or cross-scope purchase-order lineage".into());
    }
    Ok(true)
}
