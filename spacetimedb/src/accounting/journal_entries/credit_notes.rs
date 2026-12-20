//! Customer credit note creation reversing a posted invoice.

use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::types::{AccountMoveState, MoveType, PaymentState};

use super::lines::insert_draft_account_move_line;
use super::manual_invoice::capture_invoice_metadata_for_move;
use super::params::{AddAccountMoveLineParams, CreateCreditNoteParams};
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

fn inverted_move_line_params(line: &AccountMoveLine, sequence: u32) -> AddAccountMoveLineParams {
    AddAccountMoveLineParams {
        account_id: line.account_id,
        name: if line.name.starts_with("Credit: ") {
            line.name.clone()
        } else {
            format!("Credit: {}", line.name)
        },
        debit: line.credit,
        credit: line.debit,
        sequence,
        quantity: line.quantity,
        price_unit: line.price_unit,
        discount: line.discount,
        tax_ids: line.tax_ids.clone(),
        partner_id: line.partner_id,
        product_id: line.product_id,
        product_uom_id: line.product_uom_id,
        product_category_id: line.product_category_id,
        analytic_account_id: line.analytic_account_id,
        analytic_tag_ids: line.analytic_tag_ids.clone(),
        display_type: line.display_type.clone(),
        is_downpayment: line.is_downpayment,
        exclude_from_invoice_tab: line.exclude_from_invoice_tab,
        blocked: line.blocked,
        group_tax_id: line.group_tax_id,
        tax_line_id: line.tax_line_id,
        tax_group_id: line.tax_group_id,
        tax_repartition_line_id: line.tax_repartition_line_id,
        tax_audit: line.tax_audit.clone(),
        reconcile_model_id: line.reconcile_model_id,
        payment_id: line.payment_id,
        statement_line_id: line.statement_line_id,
        matching_number: line.matching_number.clone(),
        matching_label: line.matching_label.clone(),
        expected_pay_date: line.expected_pay_date,
        expected_pay_date_currency_id: line.expected_pay_date_currency_id,
        expected_pay_date_amount: line.expected_pay_date_amount,
        expected_pay_date_residual: line.expected_pay_date_residual,
        metadata: line.metadata.clone(),
    }
}

/// Create a draft customer credit note (OutRefund) reversing a posted customer invoice.
#[spacetimedb::reducer]
pub fn create_credit_note_from_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    invoice_id: u64,
    params: CreateCreditNoteParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let source = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_id)
        .ok_or("Invoice not found")?;

    if source.organization_id != organization_id {
        return Err("Invoice does not belong to this organization".to_string());
    }
    if source.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    if source.move_type != MoveType::OutInvoice {
        return Err("Credit notes can only be created from customer invoices".to_string());
    }

    if source.state != AccountMoveState::Posted {
        return Err("Invoice must be posted before creating a credit note".to_string());
    }

    let all_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice_id)
        .collect();

    if all_lines.is_empty() {
        return Err("Invoice has no lines".to_string());
    }

    let metadata = Some(
        serde_json::json!({
            "reversed_entry_id": invoice_id,
            "reason": params.reason,
        })
        .to_string(),
    );
    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        company_id,
        &MoveType::OutRefund,
        source.partner_id,
        metadata.as_deref(),
    )?;

    let credit_note = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: source.ref_.clone(),
        move_type: MoveType::OutRefund,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: source.invoice_date,
        invoice_date_due: source.invoice_date_due,
        invoice_payment_term_id: source.invoice_payment_term_id,
        invoice_origin: Some(format!("Reversal of {}", source.name)),
        invoice_partner_display_name: source.invoice_partner_display_name.clone(),
        invoice_cash_rounding_id: source.invoice_cash_rounding_id,
        payment_reference: source.payment_reference.clone(),
        partner_shipping_id: source.partner_shipping_id,
        sale_order_id: source.sale_order_id,
        partner_id: source.partner_id,
        commercial_partner_id: source.commercial_partner_id,
        partner_bank_id: source.partner_bank_id,
        fiscal_position_id: source.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: source.invoice_incoterm_id,
        incoterm_location: source.incoterm_location.clone(),
        campaign_id: source.campaign_id,
        source_id: source.source_id,
        medium_id: source.medium_id,
        company_id: source.company_id,
        journal_id: source.journal_id,
        currency_id: source.currency_id,
        company_currency_id: source.company_currency_id,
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
        restrict_mode_hash_table: source.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: metadata.clone(),
    });

    let full_reversal = params.line_ids.is_empty();
    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let amount_total;
    let mut sequence = 0u32;

    if full_reversal {
        for line in &all_lines {
            insert_draft_account_move_line(
                ctx,
                &credit_note,
                inverted_move_line_params(line, sequence),
            )?;
            sequence += 1;
        }
        amount_untaxed = source.amount_untaxed;
        amount_tax = source.amount_tax;
        amount_total = source.amount_total;
    } else {
        let selected: Vec<_> = all_lines
            .iter()
            .filter(|line| params.line_ids.contains(&line.id))
            .collect();

        if selected.is_empty() {
            return Err("No matching invoice lines found for credit note".to_string());
        }

        let mut receivable_credit = 0.0f64;
        for line in selected {
            let line_amount = line.debit.max(line.credit).max(line.price_subtotal.abs());
            receivable_credit += line_amount;
            if line.product_id.is_some() && line.display_type.is_none() {
                amount_untaxed += line.price_subtotal.abs();
            }
            insert_draft_account_move_line(
                ctx,
                &credit_note,
                inverted_move_line_params(line, sequence),
            )?;
            sequence += 1;
        }

        let receivable_source = all_lines
            .iter()
            .find(|line| line.product_id.is_none() && line.debit > line.credit)
            .or_else(|| all_lines.iter().find(|line| line.debit > line.credit));

        let receivable_account_id = receivable_source
            .map(|line| line.account_id)
            .ok_or("Could not resolve receivable account on source invoice")?;

        let receivable_partner = receivable_source
            .and_then(|line| line.partner_id)
            .or(source.partner_id);

        insert_draft_account_move_line(
            ctx,
            &credit_note,
            AddAccountMoveLineParams {
                account_id: receivable_account_id,
                name: format!(
                    "Credit: {}",
                    source
                        .invoice_partner_display_name
                        .clone()
                        .unwrap_or_else(|| "Accounts Receivable".to_string())
                ),
                debit: 0.0,
                credit: receivable_credit,
                sequence,
                quantity: 1.0,
                price_unit: receivable_credit,
                discount: 0.0,
                tax_ids: Vec::new(),
                partner_id: receivable_partner,
                product_id: None,
                product_uom_id: None,
                product_category_id: None,
                analytic_account_id: None,
                analytic_tag_ids: Vec::new(),
                display_type: None,
                is_downpayment: false,
                exclude_from_invoice_tab: false,
                blocked: false,
                group_tax_id: None,
                tax_line_id: None,
                tax_group_id: None,
                tax_repartition_line_id: None,
                tax_audit: None,
                reconcile_model_id: None,
                payment_id: None,
                statement_line_id: None,
                matching_number: None,
                matching_label: None,
                expected_pay_date: None,
                expected_pay_date_currency_id: None,
                expected_pay_date_amount: 0.0,
                expected_pay_date_residual: 0.0,
                metadata: None,
            },
        )?;

        amount_total = receivable_credit;
    }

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
        ..credit_note.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_credit_note_from_invoice",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: credit_note.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutRefund",
                    "reversed_entry_id": invoice_id,
                    "amount_total": amount_total,
                    "reason": params.reason,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "reversed_entry_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    log::info!(
        "Created credit note {} from invoice {}",
        credit_note.id,
        invoice_id
    );
    Ok(())
}
