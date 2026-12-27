//! Vendor billing from received purchase orders with FX and tax evidence validation.

use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::accounting::money::validate_pilot_money_amount;
use crate::accounting::relations::{require_active_account, require_active_tax};
use crate::accounting::tax_management::account_tax_group;
use crate::accounting::payment_terms::resolve_order_invoice_due_date;
use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company, require_company_in_organization};
use crate::crm::contacts::contact;
use crate::helpers::{check_permission, AuditLogParams};
use crate::purchasing::purchase_orders::{purchase_order, purchase_order_line};
use crate::types::{AccountMoveState, AccountTypeInternal, MoveType, PaymentState, TaxTypeUse};

use super::helpers::{compute_invoice_totals_internal, load_active_journal_in_scope};
use super::lines::insert_draft_account_move_line;
use super::params::CreateBillFromPurchaseOrderParams;
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

pub(super) fn purchase_bill_tax_rules(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    ids: &[u64],
) -> Result<Vec<crate::accounting::bill_economics::PercentageTax>, String> {
    let mut taxes = Vec::with_capacity(ids.len());
    for id in ids {
        let tax = require_active_tax(ctx, organization_id, company_id, *id, "vendor bill")?;
        if tax.amount_type != crate::types::TaxAmountType::Percent
            || !matches!(tax.type_tax_use, TaxTypeUse::Purchase | TaxTypeUse::None)
            || tax.include_base_amount
            || tax.has_negative_factor
            || !tax.invoice_repartition_line_ids.is_empty()
        {
            return Err(
                "vendor bills support non-compounding percentage purchase taxes only".into(),
            );
        }
        taxes.push(crate::accounting::bill_economics::PercentageTax {
            id: *id,
            rate: tax.amount,
            included: tax.price_include,
        });
    }
    Ok(taxes)
}

#[derive(Clone, Copy)]
struct PurchaseBillFx {
    rate: f64,
    company_rounding: Option<f64>,
    source_id: Option<u64>,
    source_date: Option<Timestamp>,
    source_company_id: Option<u64>,
}

fn validate_uniform_po_tax_evidence(
    lines: &[crate::purchasing::purchase_orders::PurchaseOrderLine],
) -> Result<(), String> {
    validate_uniform_tax_evidence_values(
        lines
            .iter()
            .map(|line| (line.product_qty, line.price_unit, line.price_tax)),
    )
}

fn validate_uniform_tax_evidence_values(
    lines: impl IntoIterator<Item = (f64, f64, f64)>,
) -> Result<(), String> {
    let mut effective_rate: Option<f64> = None;
    for (quantity, price, tax) in lines {
        let gross = quantity * price;
        if !gross.is_finite() || !tax.is_finite() || tax < 0.0 {
            return Err("PO line tax evidence is invalid".into());
        }
        if gross.abs() <= 1e-12 {
            if tax.abs() > 1e-8 {
                return Err("zero-value PO line carries unexplained tax evidence".into());
            }
            continue;
        }
        let rate = tax / gross;
        if let Some(expected) = effective_rate {
            if (rate - expected).abs() > 1e-8 {
                return Err("PO lines have mixed tax evidence; per-line tax identities are required before billing".into());
            }
        } else {
            effective_rate = Some(rate);
        }
    }
    Ok(())
}

#[cfg(test)]
mod po_tax_evidence_tests {
    use super::validate_uniform_tax_evidence_values;

    #[test]
    fn mixed_line_tax_evidence_fails_closed() {
        assert!(
            validate_uniform_tax_evidence_values([(1.0, 100.0, 20.0), (1.0, 50.0, 10.0)]).is_ok()
        );
        let error = validate_uniform_tax_evidence_values([(1.0, 100.0, 20.0), (1.0, 50.0, 0.0)])
            .unwrap_err();
        assert!(error.contains("per-line tax identities"));
    }
}

fn purchase_bill_fx(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    currency_id: u64,
    company_currency_id: u64,
    invoice_date: Timestamp,
) -> Result<PurchaseBillFx, String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("bill company unavailable")?;
    if company.currency_id != company_currency_id {
        return Err("bill company currency is inconsistent".into());
    }
    if currency_id == company_currency_id {
        return Ok(PurchaseBillFx {
            rate: 1.0,
            company_rounding: None,
            source_id: None,
            source_date: None,
            source_company_id: None,
        });
    }

    crate::core::reference::require_active_currency_for_organization(
        ctx,
        organization_id,
        currency_id,
    )?;
    let company_currency = crate::core::reference::require_active_currency_for_organization(
        ctx,
        organization_id,
        company_currency_id,
    )?;
    let resolved = crate::core::reference::resolve_currency_rate_snapshot_as_of(
        ctx,
        organization_id,
        company_id,
        currency_id,
        company_currency_id,
        invoice_date,
    )?;
    Ok(PurchaseBillFx {
        rate: resolved.rate,
        company_rounding: Some(company_currency.rounding_factor),
        source_id: resolved.source_id,
        source_date: resolved.source_date,
        source_company_id: resolved.source_company_id,
    })
}

fn set_bill_line_amounts(
    line: &mut AccountMoveLine,
    document_amount: f64,
    ledger_amount: f64,
    credit: bool,
) {
    let sign = if credit { -1.0 } else { 1.0 };
    line.price = document_amount;
    line.price_subtotal = document_amount;
    line.price_total = document_amount;
    line.debit = if credit { 0.0 } else { ledger_amount };
    line.credit = if credit { ledger_amount } else { 0.0 };
    line.balance = sign * ledger_amount;
    line.amount_currency = sign * document_amount;
    line.amount_residual = sign * ledger_amount;
    line.amount_residual_currency = sign * document_amount;
    line.debit_currency = if credit { 0.0 } else { document_amount };
    line.credit_currency = if credit { document_amount } else { 0.0 };
}

/// Create a vendor bill (InInvoice) from a confirmed Purchase Order.
///
/// Lines are created for any PO line where `qty_received > qty_invoiced`.
/// Returns an error if there are no uninvoiced received quantities.
#[spacetimedb::reducer]
pub fn create_bill_from_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    purchase_order_id: u64,
    params: CreateBillFromPurchaseOrderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let po = ctx
        .db
        .purchase_order()
        .id()
        .find(&purchase_order_id)
        .ok_or("Purchase order not found")?;

    if po.organization_id != organization_id {
        return Err("Purchase order does not belong to this organization".to_string());
    }

    use crate::types::PoState;
    if po.state != PoState::Purchase && po.state != PoState::Done {
        return Err("Purchase order must be confirmed before billing".to_string());
    }

    let order_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&purchase_order_id)
        .collect();

    for line in &order_lines {
        if line.organization_id != organization_id
            || line.company_id != po.company_id
            || line.currency_id != po.currency_id
            || line.partner_id != po.partner_id
            || !line.qty_received.is_finite()
            || !line.qty_invoiced.is_finite()
            || line.qty_received < 0.0
            || line.qty_invoiced < 0.0
        {
            return Err("PO bill source scope or quantities are inconsistent".into());
        }
    }
    let billable_lines: Vec<_> = order_lines
        .into_iter()
        .filter(|line| line.qty_received > line.qty_invoiced)
        .collect();

    if billable_lines.is_empty() {
        return Err("No received quantity to bill on this purchase order".to_string());
    }
    validate_uniform_po_tax_evidence(&billable_lines)?;

    let journal =
        load_active_journal_in_scope(ctx, organization_id, po.company_id, params.journal_id)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&po.company_id)
        .ok_or("Company not found")?;

    let workflow_superuser_bypass =
        crate::workflow::authorization::require_workflow_company_access(
            ctx,
            organization_id,
            po.company_id,
            ctx.sender(),
        )?;
    if journal
        .currency_id
        .is_some_and(|id| id != po.currency_id && id != company.currency_id)
    {
        return Err("purchase journal currency is incompatible with the PO".into());
    }

    let expense_account = require_active_account(
        ctx,
        organization_id,
        po.company_id,
        params.default_expense_account_id,
        "expense",
    )?;
    let payable_account = require_active_account(
        ctx,
        organization_id,
        po.company_id,
        params.payable_line.account_id,
        "payable",
    )?;
    if matches!(
        expense_account.internal_type,
        Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
    ) || payable_account.internal_type != Some(AccountTypeInternal::Payable)
    {
        return Err("vendor bill expense/payable account roles are invalid".into());
    }

    for template in [&params.expense_line, &params.payable_line] {
        if template.tax_line_id.is_some()
            || template.tax_group_id.is_some()
            || template.tax_repartition_line_id.is_some()
            || template.display_type.is_some()
            || template.payment_id.is_some()
            || template.statement_line_id.is_some()
            || template.matching_number.is_some()
            || template.is_downpayment
        {
            return Err(
                "PO bills cannot inherit tax journal, display, or payment identities from templates"
                    .into(),
            );
        }
    }
    if params.expense_line.exclude_from_invoice_tab
        || params.expense_line.discount != 0.0
        || params.payable_line.discount != 0.0
        || !params.payable_line.tax_ids.is_empty()
        || params.payable_line.product_id.is_some()
    {
        return Err(
            "PO bill templates require zero discount, expense visibility, and a plain payable until PO lines retain discount evidence".into(),
        );
    }

    let fx_snapshot = purchase_bill_fx(
        ctx,
        organization_id,
        po.company_id,
        po.currency_id,
        company.currency_id,
        params.invoice_date,
    )?;
    let taxes = purchase_bill_tax_rules(
        ctx,
        organization_id,
        po.company_id,
        &params.expense_line.tax_ids,
    )?;

    let mut tax_accounts = std::collections::BTreeMap::new();
    for rule in &taxes {
        let tax = require_active_tax(ctx, organization_id, po.company_id, rule.id, "vendor bill")?;
        let group_id = tax
            .tax_group_id
            .ok_or("selected purchase tax needs a configured input-tax group")?;
        let group = ctx
            .db
            .account_tax_group()
            .id()
            .find(&group_id)
            .ok_or("input-tax group unavailable")?;
        if group.organization_id != organization_id || group.company_id != po.company_id {
            return Err("input-tax group is outside the bill company".into());
        }
        let account_id = group
            .tax_receivable_account_id
            .ok_or("tax group needs an input-tax account")?;
        let account =
            require_active_account(ctx, organization_id, po.company_id, account_id, "input tax")?;
        if account.internal_group != Some(crate::types::AccountInternalGroup::Asset)
            || matches!(
                account.internal_type,
                Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
            )
        {
            return Err(
                "input-tax account must be an asset account outside receivable/payable control"
                    .into(),
            );
        }
        tax_accounts.insert(rule.id, (account_id, group_id));
    }

    let mut planned_lines = Vec::with_capacity(billable_lines.len());
    let mut tax_totals = std::collections::BTreeMap::<u64, (f64, f64)>::new();
    let mut document_total = 0.0;
    let mut ledger_total = 0.0;
    for line in billable_lines {
        let quantity = line.qty_received - line.qty_invoiced;
        let economics = crate::accounting::bill_economics::calculate(
            quantity,
            line.price_unit,
            params.expense_line.discount,
            &taxes,
        )?;
        let tax_amount: f64 = economics.taxes.values().sum();
        crate::accounting::bill_economics::validate_po_tax_evidence(
            line.price_tax,
            line.product_qty,
            quantity,
            params.expense_line.discount,
            tax_amount,
        )?;
        let ledger_subtotal = crate::accounting::bill_economics::ledger_amount(
            economics.subtotal,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
        document_total += economics.total;
        ledger_total += ledger_subtotal;
        for (tax_id, amount) in &economics.taxes {
            let aggregate = tax_totals.entry(*tax_id).or_default();
            aggregate.0 += amount;
            aggregate.1 += economics.subtotal;
        }
        planned_lines.push((line, quantity, economics, ledger_subtotal));
    }
    for (amount, _) in tax_totals.values() {
        ledger_total += crate::accounting::bill_economics::ledger_amount(
            *amount,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
    }
    validate_pilot_money_amount("vendor bill total", document_total)?;
    validate_pilot_money_amount("vendor bill company total", ledger_total)?;

    let partner_display_name = ctx
        .db
        .contact()
        .id()
        .find(&po.partner_id)
        .map(|c| c.display_name.clone());

    let invoice_date_due = resolve_order_invoice_due_date(
        ctx,
        organization_id,
        params.invoice_date,
        po.payment_term_id,
    )?;

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: po.partner_ref.clone(),
        move_type: MoveType::InInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: Some(params.invoice_date),
        invoice_date_due: Some(invoice_date_due),
        invoice_payment_term_id: po.payment_term_id,
        invoice_origin: Some(format!("PO{}", purchase_order_id)),
        invoice_partner_display_name: partner_display_name.clone(),
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(po.partner_id),
        commercial_partner_id: Some(po.partner_id),
        partner_bank_id: None,
        fiscal_position_id: po.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: po.incoterm_id,
        incoterm_location: po.incoterm_location.clone(),
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id: po.company_id,
        journal_id: params.journal_id,
        currency_id: po.currency_id,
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
        metadata: crate::documents::invoice_profile::without_invoice_document_metadata(
            params.metadata.as_deref().or(po.notes.as_deref()),
        ),
    });

    let bill_line_count = planned_lines.len();
    for (seq, (line, quantity, economics, ledger_subtotal)) in planned_lines.into_iter().enumerate()
    {
        let analytic_tag_ids = line.analytic_tag_ids.clone();
        let account_analytic_id = line.account_analytic_id;
        let product_id = line.product_id;
        let product_uom = line.product_uom;
        let price_unit = line.price_unit;
        let qty_invoiced_prev = line.qty_invoiced;
        let product_qty = line.product_qty;

        let mut line_params = params.expense_line.clone();
        line_params.account_id = params.default_expense_account_id;
        line_params.name = format!("Product {}", product_id);
        line_params.debit = ledger_subtotal;
        line_params.credit = 0.0;
        line_params.sequence = seq as u32;
        line_params.quantity = quantity;
        line_params.price_unit = price_unit;
        line_params.partner_id = Some(po.partner_id);
        line_params.product_id = Some(product_id);
        line_params.product_uom_id = Some(product_uom);
        if line_params.analytic_account_id.is_none() {
            line_params.analytic_account_id = account_analytic_id;
        }
        // Always take tags from the PO line — do not treat template `[]` as preserve.
        line_params.analytic_tag_ids = analytic_tag_ids;

        let mut created_line = insert_draft_account_move_line(ctx, &move_record, line_params)?;
        set_bill_line_amounts(
            &mut created_line,
            economics.subtotal,
            ledger_subtotal,
            false,
        );
        created_line.price_total = economics.total;
        ctx.db.account_move_line().id().update(created_line.clone());
        let mut invoice_lines = line.invoice_lines.clone();
        // Capture provenance while the exact source and inserted row are both known.
        if !invoice_lines.contains(&created_line.id) {
            invoice_lines.push(created_line.id);
        }

        ctx.db.purchase_order_line().id().update(
            crate::purchasing::purchase_orders::PurchaseOrderLine {
                invoice_lines,
                qty_invoiced: qty_invoiced_prev + quantity,
                qty_to_invoice: (product_qty - (qty_invoiced_prev + quantity)).max(0.0),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..line
            },
        );
    }

    for (offset, (tax_id, (amount, base))) in tax_totals.iter().enumerate() {
        let (account_id, group_id) = tax_accounts[tax_id];
        let ledger_amount = crate::accounting::bill_economics::ledger_amount(
            *amount,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
        let mut tax_params = crate::accounting::line_params::journal_line_params(
            account_id,
            format!("Purchase tax {tax_id}"),
            ledger_amount,
            0.0,
            (bill_line_count + offset) as u32,
        );
        tax_params.quantity = 1.0;
        tax_params.price_unit = *amount;
        tax_params.partner_id = Some(po.partner_id);
        tax_params.tax_line_id = Some(*tax_id);
        tax_params.tax_group_id = Some(group_id);
        tax_params.exclude_from_invoice_tab = true;
        let mut tax_line = insert_draft_account_move_line(ctx, &move_record, tax_params)?;
        set_bill_line_amounts(&mut tax_line, *amount, ledger_amount, false);
        tax_line.tax_base_amount = *base;
        ctx.db.account_move_line().id().update(tax_line);
    }

    let mut payable_params = params.payable_line.clone();
    payable_params.credit = ledger_total;
    payable_params.debit = 0.0;
    payable_params.sequence = (bill_line_count + tax_totals.len()) as u32;
    payable_params.quantity = 1.0;
    payable_params.price_unit = document_total;
    if payable_params.name.is_empty() {
        payable_params.name = partner_display_name
            .clone()
            .unwrap_or_else(|| "Accounts Payable".to_string());
    }
    payable_params.partner_id = Some(po.partner_id);
    if payable_params.expected_pay_date.is_none() {
        payable_params.expected_pay_date = Some(invoice_date_due);
    }
    let mut payable = insert_draft_account_move_line(ctx, &move_record, payable_params)?;
    set_bill_line_amounts(&mut payable, document_total, ledger_total, true);
    ctx.db.account_move_line().id().update(payable);

    compute_invoice_totals_internal(ctx, organization_id, move_record.id)?;

    // Preserve exact bill relations; Purchasing owns derived invoice coverage.
    let mut updated_invoice_ids = po.invoice_ids.clone();
    updated_invoice_ids.push(move_record.id);
    let new_invoice_count = po.invoice_count + 1;
    let company_id = po.company_id;

    ctx.db
        .purchase_order()
        .id()
        .update(crate::purchasing::purchase_orders::PurchaseOrder {
            invoice_ids: updated_invoice_ids,
            invoice_count: new_invoice_count,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..po
        });
    crate::purchasing::purchase_orders::refresh_po_invoice_status(
        ctx,
        organization_id,
        purchase_order_id,
    )?;

    write_business_audit(
        ctx,
        organization_id,
        "create_bill_from_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "InInvoice",
                    "purchase_order_id": purchase_order_id,
                    "amount_total": document_total,
                    "company_amount_total": ledger_total,
                    "currency_id": move_record.currency_id,
                    "fx_rate": fx_snapshot.rate,
                    "fx_snapshot": {
                        "version": 1,
                        "rate": fx_snapshot.rate,
                        "company_rounding": fx_snapshot.company_rounding,
                        "source_kind": if fx_snapshot.source_id.is_some() { "currency_rate" } else { "identity" },
                        "source_id": fx_snapshot.source_id,
                        "source_date_micros": fx_snapshot.source_date.map(|date| date.to_micros_since_unix_epoch()),
                        "source_company_id": fx_snapshot.source_company_id,
                        "as_of_micros": params.invoice_date.to_micros_since_unix_epoch(),
                        "from_currency_id": move_record.currency_id,
                        "to_currency_id": move_record.company_currency_id,
                    },
                    "tax_ids": params.expense_line.tax_ids,
                    "discount": params.expense_line.discount,
                    "workflow_superuser_bypass": workflow_superuser_bypass,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "purchase_order_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    log::info!(
        "Created bill {} for purchase order {}",
        move_record.id,
        purchase_order_id
    );
    Ok(())
}
