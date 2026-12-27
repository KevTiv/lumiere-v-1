//! Customer invoicing from confirmed sale orders.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::payment_terms::resolve_order_invoice_due_date;
use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use crate::core::organization::company;
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::crm::contacts::contact;
use crate::helpers::{calculate_tax, check_permission, AuditLogParams};
use crate::sales::sales_core::{sale_order, sale_order_line, SaleOrderLine};
use crate::types::{AccountMoveState, InvoiceStatus, LineInvoiceStatus, MoveType, PaymentState};

use super::helpers::load_active_journal_in_scope;
use super::lines::insert_draft_account_move_line;
use super::manual_invoice::capture_invoice_metadata_for_move;
use super::params::CreateInvoiceFromSaleOrderParams;
use super::tables::{account_move, account_move_line, AccountMove};

// ── Billing flow reducers ─────────────────────────────────────────────────────

// A Production & Jobs retry must never invoice a later delivery on the same
// order. Check the original invoice set in the reducer transaction, including
// when two API calls overlap after a lost response. Other callers are unchanged.
fn validate_job_invoice_baseline(
    metadata: Option<&str>,
    company: u64,
    order: u64,
    invoices: &[u64],
) -> Result<(), String> {
    let Some(value) = metadata.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
    else {
        return Ok(());
    };
    let Some(job) = value.get("productionJobInvoice") else {
        return Ok(());
    };
    if job["companyId"].as_u64() != Some(company)
        || job["orderId"].as_u64() != Some(order)
        || job["key"].as_str().is_none_or(str::is_empty)
        || job["invoiceIds"] != serde_json::json!(invoices)
    {
        return Err(
            "Job invoicing requires the original company, order and invoice history".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn job_invoice_guard_rejects_rebilling_later_deliveries() {
    let marker =
        r#"{"productionJobInvoice":{"key":"once","companyId":2,"orderId":8,"invoiceIds":[1]}}"#;
    assert!(validate_job_invoice_baseline(Some(marker), 2, 8, &[1]).is_ok());
    assert!(validate_job_invoice_baseline(Some(marker), 2, 8, &[1, 2]).is_err());
    assert!(validate_job_invoice_baseline(Some(marker), 3, 8, &[1]).is_err());
    assert!(validate_job_invoice_baseline(Some(marker), 2, 9, &[1]).is_err());
    assert!(validate_job_invoice_baseline(Some("Order note"), 2, 8, &[1, 2]).is_ok());
}

/// Create a customer invoice (OutInvoice) from a confirmed Sale Order.
///
/// Returns an error if there are no lines to invoice.
#[spacetimedb::reducer]
pub fn create_invoice_from_sale_order(
    ctx: &ReducerContext,
    organization_id: u64,
    sale_order_id: u64,
    params: CreateInvoiceFromSaleOrderParams,
) -> Result<(), String> {
    let mut business_audit_changes = Vec::new();
    check_permission(ctx, organization_id, "account_move", "create")?;

    let order = ctx
        .db
        .sale_order()
        .id()
        .find(&sale_order_id)
        .ok_or("Sale order not found")?;

    if order.organization_id != organization_id {
        return Err("Sale order does not belong to this organization".to_string());
    }

    use crate::types::SaleState;
    if order.state != SaleState::Sale && order.state != SaleState::Done {
        return Err("Sale order must be confirmed before invoicing".to_string());
    }

    let billing = super::super::sales_receipts::Billing::check(ctx, &order, &params)?;
    if matches!(billing, super::super::sales_receipts::Billing::Replay) {
        return Ok(());
    }
    validate_job_invoice_baseline(
        params.metadata.as_deref(),
        order.company_id,
        order.id,
        &order.invoice_ids,
    )?;

    // Delivery-based policy: refresh qty_to_invoice from delivered residual before selecting lines.
    if order.invoice_policy == "delivery" {
        for line in ctx
            .db
            .sale_order_line()
            .order_line_by_order()
            .filter(&sale_order_id)
        {
            if line.display_type.is_some() {
                continue;
            }
            let qty_to_invoice = (line.qty_delivered - line.qty_invoiced).max(0.0);
            if (qty_to_invoice - line.qty_to_invoice).abs() > f64::EPSILON {
                ctx.db.sale_order_line().id().update(SaleOrderLine {
                    qty_to_invoice,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..line
                });
            }
        }
    }

    let invoiceable_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .order_line_by_order()
        .filter(&sale_order_id)
        .filter(|l| billing.quantity(l.id, l.qty_to_invoice) > 0.0 && l.display_type.is_none())
        .collect();

    if invoiceable_lines.is_empty() {
        return Err("No lines to invoice on this sale order".to_string());
    }

    let journal =
        load_active_journal_in_scope(ctx, organization_id, order.company_id, params.journal_id)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&order.company_id)
        .ok_or("Company not found")?;

    let partner_display_name = ctx
        .db
        .contact()
        .id()
        .find(&order.partner_invoice_id)
        .map(|c| c.display_name.clone());

    let invoice_date = ctx.timestamp;
    let invoice_date_due = resolve_order_invoice_due_date(
        ctx,
        organization_id,
        invoice_date,
        order.payment_term_id,
    )?;

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(), // auto-assigned on post
        ref_: order.client_order_ref.clone(),
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: invoice_date,
        invoice_date: Some(invoice_date),
        invoice_date_due: Some(invoice_date_due),
        invoice_payment_term_id: order.payment_term_id,
        invoice_origin: Some(format!("SO{}", sale_order_id)),
        invoice_partner_display_name: partner_display_name.clone(),
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: Some(order.partner_shipping_id),
        sale_order_id: Some(sale_order_id),
        partner_id: Some(order.partner_invoice_id),
        commercial_partner_id: Some(order.partner_invoice_id),
        partner_bank_id: None,
        fiscal_position_id: order.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: order.incoterm_id,
        incoterm_location: order.incoterm_location.clone(),
        campaign_id: order.campaign_id,
        source_id: order.source_id,
        medium_id: order.medium_id,
        company_id: order.company_id,
        journal_id: params.journal_id,
        currency_id: journal.currency_id.unwrap_or(order.currency_id),
        company_currency_id: company.currency_id,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: journal.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: capture_invoice_metadata_for_move(
            ctx,
            organization_id,
            order.company_id,
            &MoveType::OutInvoice,
            Some(order.partner_invoice_id),
            if matches!(billing, super::super::sales_receipts::Billing::Native) {
                params.metadata.as_deref().or(order.note.as_deref())
            } else {
                order.note.as_deref()
            },
        )?,
    });

    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let invoice_line_count = invoiceable_lines.len();

    for (seq, line) in invoiceable_lines.into_iter().enumerate() {
        let qty = billing.quantity(line.id, line.qty_to_invoice);
        let subtotal = qty * line.price_unit * (1.0 - line.discount / 100.0);
        let tax_amount = calculate_tax(ctx, &line.tax_id, subtotal);
        let tax_ids = line.tax_id.clone();
        let analytic_tag_ids = line.analytic_tag_ids.clone();
        let is_downpayment = line.is_downpayment;
        let product_id = line.product_id;
        let product_uom = line.product_uom;
        let line_name = line.name.clone();
        let line_discount = line.discount;
        let qty_invoiced_prev = line.qty_invoiced;

        let mut line_params = params.income_line.clone();
        line_params.account_id = params.default_income_account_id;
        line_params.name = line_name;
        line_params.debit = 0.0;
        line_params.credit = subtotal;
        line_params.sequence = seq as u32;
        line_params.quantity = qty;
        line_params.price_unit = line.price_unit;
        line_params.discount = line_discount;
        line_params.tax_ids = tax_ids;
        // Always take tags from the sale line — do not treat template `[]` as preserve.
        line_params.analytic_tag_ids = analytic_tag_ids;
        if line_params.partner_id.is_none() {
            line_params.partner_id = Some(order.partner_invoice_id);
        }
        line_params.product_id = Some(product_id);
        line_params.product_uom_id = Some(product_uom);
        line_params.is_downpayment = is_downpayment;
        if line_params.analytic_account_id.is_none() {
            line_params.analytic_account_id = order.analytic_account_id;
        }

        insert_draft_account_move_line(ctx, &move_record, line_params)?;

        ctx.db
            .sale_order_line()
            .id()
            .update(crate::sales::sales_core::SaleOrderLine {
                qty_invoiced: qty_invoiced_prev + qty,
                qty_to_invoice: line.qty_to_invoice - qty,
                invoice_status: if qty < line.qty_to_invoice {
                    LineInvoiceStatus::ToInvoice
                } else {
                    LineInvoiceStatus::Invoiced
                },
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..line
            });

        amount_untaxed += subtotal;
        amount_tax += tax_amount;
    }

    let amount_total = amount_untaxed + amount_tax;

    let mut receivable_params = params.receivable_line.clone();
    receivable_params.debit = amount_total;
    receivable_params.credit = 0.0;
    receivable_params.sequence = invoice_line_count as u32;
    receivable_params.quantity = 1.0;
    receivable_params.price_unit = amount_total;
    if receivable_params.name.is_empty() {
        receivable_params.name = partner_display_name
            .clone()
            .unwrap_or_else(|| "Accounts Receivable".to_string());
    }
    if receivable_params.partner_id.is_none() {
        receivable_params.partner_id = Some(order.partner_invoice_id);
    }
    if receivable_params.expected_pay_date.is_none() {
        receivable_params.expected_pay_date = Some(invoice_date_due);
    }
    insert_draft_account_move_line(ctx, &move_record, receivable_params)?;

    // Update AccountMove totals
    ctx.db.account_move().id().update(AccountMove {
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record.clone()
    });

    // Determine new invoice_status. `Invoiced` means every product line is billed in full; it must
    // not be inferred from "nothing billable right now", which is also true while the rest of the
    // order is still undelivered under the delivery policy. In that case the order is `NoInvoice`
    // (nothing to bill yet) and a later delivery moves it back to `ToInvoice`. Marking it
    // `Invoiced` would stay sticky and block billing the remainder.
    let (any_remaining, fully_invoiced) = {
        let mut any_remaining = false;
        let mut fully_invoiced = true;
        for l in ctx
            .db
            .sale_order_line()
            .order_line_by_order()
            .filter(&sale_order_id)
            .filter(|l| l.display_type.is_none())
        {
            any_remaining |= l.qty_to_invoice > 0.0;
            if !l.is_downpayment && l.qty_invoiced + 1e-9 < l.product_uom_qty {
                fully_invoiced = false;
            }
        }
        (any_remaining, fully_invoiced)
    };

    let new_invoice_status = if any_remaining {
        InvoiceStatus::ToInvoice
    } else if fully_invoiced {
        InvoiceStatus::Invoiced
    } else {
        InvoiceStatus::NoInvoice
    };

    // Update SaleOrder
    let mut updated_invoice_ids = order.invoice_ids.clone();
    updated_invoice_ids.push(move_record.id);
    let new_invoice_count = order.invoice_count + 1;
    let company_id = order.company_id;

    ctx.db
        .sale_order()
        .id()
        .update(crate::sales::sales_core::SaleOrder {
            invoice_ids: updated_invoice_ids,
            invoice_count: new_invoice_count,
            invoice_status: new_invoice_status,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..order
        });

    billing.save(ctx, organization_id, company_id, move_record.id);

    business_audit_changes.extend(capture_business_audit(
        ctx,
        organization_id,
        "create_invoice_from_sale_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "sale_order_id": sale_order_id,
                    "amount_total": amount_total,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "sale_order_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?);

    let committed_order = ctx
        .db
        .sale_order()
        .id()
        .find(&sale_order_id)
        .ok_or("Sale order disappeared before commit recording")?;
    let committed_move = ctx
        .db
        .account_move()
        .id()
        .find(&move_record.id)
        .ok_or("Invoice disappeared before commit recording")?;
    let mut committed_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_record.id)
        .collect();
    committed_lines.sort_by_key(|line| line.id);
    let mut committed_sale_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .order_line_by_order()
        .filter(&sale_order_id)
        .collect();
    committed_sale_lines.sort_by_key(|line| line.id);
    let mut changes = vec![
        RowChange::upsert_stdb_row(
            "sale_order",
            serde_json::json!({"id": committed_order.id}),
            &committed_order,
        )?,
        RowChange::upsert_stdb_row(
            "account_move",
            serde_json::json!({"id": committed_move.id}),
            &committed_move,
        )?,
    ];
    for line in &committed_lines {
        changes.push(RowChange::upsert_stdb_row(
            "account_move_line",
            serde_json::json!({"id": line.id}),
            line,
        )?);
    }
    for line in &committed_sale_lines {
        changes.push(RowChange::upsert_stdb_row(
            "sale_order_line",
            serde_json::json!({"id": line.id}),
            line,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.create_invoice_from_sale_order".to_string(),
            correlation_id: format!("sale-order:{sale_order_id}:invoice:{}", move_record.id),
            changes: merge_business_audit_changes(changes, business_audit_changes)?,
        },
    )?;

    log::info!(
        "Created invoice {} for sale order {}",
        move_record.id,
        sale_order_id
    );
    Ok(())
}
