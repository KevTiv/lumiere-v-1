//! INT-05/INT-08: order-to-cash invoicing certification.
//!
//! Proves an order is billed exactly for what it should be: never twice, never beyond what was
//! delivered under the delivery policy, and never by another tenant. Payment semantics are
//! certified separately (`pretenant/payments_cert.rs`).
use spacetimedb::{ReducerContext, Table};

use crate::accounting::chart_of_accounts::{
    account_journal, create_account_journal, CreateAccountJournalParams,
};
use crate::accounting::journal_entries::{
    create_invoice_from_sale_order, AddAccountMoveLineParams, CreateInvoiceFromSaleOrderParams,
};
use crate::accounting::payments::unregister_payment_allocations;
use crate::inventory::stock::{
    assign_stock_picking, confirm_stock_picking, validate_stock_picking,
    validate_stock_picking_backorder,
};
use crate::sales::sales_core::{sale_order, sale_order_line};
use crate::test_harness::{chart_keys, ensure_test_superuser, OrgFixture};
use crate::types::{InvoiceStatus, JournalType};

use super::backorder_certification_test::{
    backorder_of, company_currency_id, confirmed_order, confirmed_order_with_policy, expect_close,
    only_move, ready_delivery, record_done, scope,
};

fn move_line(
    account_id: u64,
    name: &str,
    partner_id: Option<u64>,
    exclude_from_invoice_tab: bool,
) -> AddAccountMoveLineParams {
    AddAccountMoveLineParams {
        account_id,
        name: name.to_string(),
        debit: 0.0,
        credit: 0.0,
        sequence: 0,
        quantity: 0.0,
        price_unit: 0.0,
        discount: 0.0,
        tax_ids: vec![],
        partner_id,
        product_id: None,
        product_uom_id: None,
        product_category_id: None,
        analytic_account_id: None,
        analytic_tag_ids: vec![],
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab,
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
    }
}

/// Invoice parameters for the fixture, creating its sales journal on first use.
fn invoice_params(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
) -> Result<CreateInvoiceFromSaleOrderParams, String> {
    let org_id = fixture.organization_id;
    let company_id = fixture.company_id;
    let currency_id = company_currency_id(ctx, company_id)?;
    let revenue_id = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("Harness missing revenue account")?;
    let ar_id = *fixture
        .chart_account_ids
        .get(chart_keys::AR)
        .ok_or("Harness missing receivable account")?;

    let journal_code = format!("SO{company_id}");
    let find_journal = |ctx: &ReducerContext| {
        ctx.db
            .account_journal()
            .iter()
            .find(|j| j.organization_id == org_id && j.code == journal_code)
            .map(|j| j.id)
    };
    let journal_id = match find_journal(ctx) {
        Some(id) => id,
        None => {
            create_account_journal(
                ctx,
                org_id,
                CreateAccountJournalParams {
                    company_id: Some(company_id),
                    name: "O2C Cert Sales Journal".to_string(),
                    code: journal_code.clone(),
                    type_: JournalType::Sale,
                    currency_id: Some(currency_id),
                    default_account_id: Some(revenue_id),
                    suspense_account_id: None,
                    loss_account_id: None,
                    profit_account_id: None,
                    bank_account_id: None,
                    payment_credit_account_id: None,
                    payment_debit_account_id: None,
                    invoice_reference_type: None,
                    invoice_reference_model: None,
                    sequence_id: None,
                    refund_sequence_id: None,
                    sequence_override_regex: None,
                    secure_sequence_id: None,
                    alias_name: None,
                    alias_domain: None,
                    sale_activity_type_id: None,
                    sale_activity_user_id: None,
                    sale_activity_note: None,
                    sale_activity_date_deadline: None,
                    restrict_mode_hash_table: false,
                    active: true,
                    at_least_one_inbound: true,
                    at_least_one_outbound: true,
                    dedicated_payment_method_ids: vec![],
                    sale_activity_done: false,
                    metadata: None,
                },
            )?;
            find_journal(ctx).ok_or("Sales journal not found after create")?
        }
    };

    Ok(CreateInvoiceFromSaleOrderParams {
        journal_id,
        default_income_account_id: revenue_id,
        receivable_line: move_line(ar_id, "Accounts Receivable", Some(fixture.partner_id), true),
        income_line: move_line(revenue_id, "", None, false),
        metadata: None,
    })
}

/// Total invoiced quantity across an order's product lines.
fn invoiced_qty(ctx: &ReducerContext, order_id: u64) -> f64 {
    ctx.db
        .sale_order_line()
        .order_line_by_order()
        .filter(&order_id)
        .filter(|l| l.display_type.is_none())
        .map(|l| l.qty_invoiced)
        .sum()
}

fn to_invoice_qty(ctx: &ReducerContext, order_id: u64) -> f64 {
    ctx.db
        .sale_order_line()
        .order_line_by_order()
        .filter(&order_id)
        .filter(|l| l.display_type.is_none())
        .map(|l| l.qty_to_invoice)
        .sum()
}

fn invoice_count(ctx: &ReducerContext, order_id: u64) -> Result<usize, String> {
    ctx.db
        .sale_order()
        .id()
        .find(&order_id)
        .map(|o| o.invoice_ids.len())
        .ok_or_else(|| "Sale order missing".to_string())
}

fn invoice_status(ctx: &ReducerContext, order_id: u64) -> Result<InvoiceStatus, String> {
    ctx.db
        .sale_order()
        .id()
        .find(&order_id)
        .map(|o| o.invoice_status)
        .ok_or_else(|| "Sale order missing".to_string())
}

fn expect_refused(what: &str, result: Result<(), String>, reason: &str) -> Result<(), String> {
    match result {
        Ok(()) => Err(format!("{what} must be refused")),
        Err(e) if e.contains(reason) => Ok(()),
        Err(e) => Err(format!("{what}: expected \"{reason}\", got: {e}")),
    }
}

/// Delivery policy: bill 4 delivered, deliver the remaining 6, bill 6. Nothing is billable before
/// delivery, a repeat is refused, the order is not marked invoiced while units are undelivered
/// (which would hide billing of the rest), and the total billed is exactly what was ordered.
pub fn test_delivery_policy_invoices_only_what_was_delivered(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let order_id =
        confirmed_order_with_policy(ctx, &fixture, 10.0, "inv-delivery", Some("delivery"))?;

    // Nothing delivered: nothing to bill.
    expect_refused(
        "invoicing before any delivery",
        create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?),
        "No lines to invoice",
    )?;

    // Ship 4 and keep 6 owed.
    let picking_id = ready_delivery(ctx, &fixture, order_id)?;
    let (move_id, _, _) = only_move(ctx, org_id, picking_id)?;
    record_done(ctx, &fixture, move_id, 4.0)?;
    validate_stock_picking_backorder(ctx, org_id, picking_id, scope(&fixture))?;

    create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?)?;
    expect_close(
        "invoiced after first invoice",
        invoiced_qty(ctx, order_id),
        4.0,
    )?;
    if invoice_count(ctx, order_id)? != 1 {
        return Err("Expected exactly one invoice after the first billing".to_string());
    }
    if invoice_status(ctx, order_id)? == InvoiceStatus::Invoiced {
        return Err(
            "A partly delivered order must not be Invoiced: 6 units are still to deliver and bill"
                .to_string(),
        );
    }

    // A repeat before more is delivered would double-bill: refused.
    expect_refused(
        "a duplicate invoice",
        create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?),
        "No lines to invoice",
    )?;
    if invoice_count(ctx, order_id)? != 1 {
        return Err("A refused duplicate must not add an invoice".to_string());
    }

    // Deliver the remainder: it becomes billable, exactly once.
    let backorder = backorder_of(ctx, org_id, picking_id)?;
    confirm_stock_picking(ctx, org_id, backorder, scope(&fixture))?;
    assign_stock_picking(ctx, org_id, backorder, scope(&fixture))?;
    validate_stock_picking(ctx, org_id, backorder, scope(&fixture))?;
    expect_close(
        "billable after delivery",
        to_invoice_qty(ctx, order_id),
        6.0,
    )?;
    if invoice_status(ctx, order_id)? != InvoiceStatus::ToInvoice {
        return Err(format!(
            "Delivering the rest must make the order ToInvoice again, got {:?}",
            invoice_status(ctx, order_id)?
        ));
    }

    create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?)?;
    expect_close("invoiced in total", invoiced_qty(ctx, order_id), 10.0)?;
    if invoice_count(ctx, order_id)? != 2 {
        return Err("Expected two invoices for two deliveries".to_string());
    }
    if invoice_status(ctx, order_id)? != InvoiceStatus::Invoiced {
        return Err("A fully delivered and billed order must be Invoiced".to_string());
    }
    expect_refused(
        "billing a fully invoiced order",
        create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?),
        "No lines to invoice",
    )
}

/// Default (ordered) policy: the whole order is billed once, and a repeat is refused.
pub fn test_ordered_policy_invoice_is_not_repeatable(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let order_id = confirmed_order(ctx, &fixture, 5.0, "inv-ordered")?;

    create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?)?;
    expect_close("invoiced", invoiced_qty(ctx, order_id), 5.0)?;
    if invoice_status(ctx, order_id)? != InvoiceStatus::Invoiced {
        return Err("A fully billed order must be Invoiced".to_string());
    }
    expect_refused(
        "a duplicate invoice",
        create_invoice_from_sale_order(ctx, org_id, order_id, invoice_params(ctx, &fixture)?),
        "No lines to invoice",
    )?;
    if invoice_count(ctx, order_id)? != 1 {
        return Err("A refused duplicate must not add an invoice".to_string());
    }
    expect_close("invoiced after refusal", invoiced_qty(ctx, order_id), 5.0)
}

/// Another tenant cannot bill this tenant's order.
pub fn test_invoice_cross_org_rejected(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;
    // Ordered policy: billable straight away, so only the tenant check can refuse it.
    let order_id = confirmed_order(ctx, &fixture_a, 5.0, "inv-cross-org")?;

    expect_refused(
        "a foreign organization invoicing this order",
        create_invoice_from_sale_order(
            ctx,
            fixture_b.organization_id,
            order_id,
            invoice_params(ctx, &fixture_a)?,
        ),
        "does not belong to this organization",
    )?;
    if invoice_count(ctx, order_id)? != 0 {
        return Err("A rejected cross-tenant call must not create an invoice".to_string());
    }
    expect_close("invoiced", invoiced_qty(ctx, order_id), 0.0)
}

/// Follow only the receipt handed back by the approval reducer. A second,
/// unrelated order is present for the same customer.
pub(crate) fn settle_reviewed_quotation(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    order_id: u64,
) -> Result<(), String> {
    use super::backorder_certification_test::{delivered, reserved};
    use crate::accounting::chart_of_accounts::{
        create_account_account, CreateAccountAccountParams,
    };
    use crate::accounting::journal_entries::{account_move, post_invoice};
    use crate::accounting::payments::{
        account_payment, create_payment, post_payment, register_payment_on_invoice,
        CreatePaymentParams,
    };
    use crate::accounting_tests::helpers::seed_bank_journal;
    use crate::sales::sales_core::confirm_sales_order;
    use crate::test_harness::{find_account_id, seed_account_type};
    use crate::types::{AccountInternalGroup, PartnerType, PaymentState, PaymentType};

    let org = fixture.organization_id;
    let company = fixture.company_id;
    use super::backorder_certification_test::{on_hand, set_on_hand};
    set_on_hand(ctx, fixture, 10.0)?;
    confirm_sales_order(ctx, org, company, order_id)?;
    let order = || ctx.db.sale_order().id().find(order_id).ok_or("lost order");
    if order()?.invoice_policy != "delivery" || order()?.amount_total != 100.0 {
        return Err("wrong confirmed terms for ten units".into());
    }
    let account = |name: &str, code: &str, group: AccountInternalGroup| {
        let user_type_id =
            seed_account_type(ctx, org, company, name, "other", group.clone(), false)?;
        create_account_account(
            ctx,
            org,
            CreateAccountAccountParams {
                company_id: Some(company),
                code: code.into(),
                name: name.into(),
                user_type_id,
                currency_id: None,
                internal_type: None,
                internal_group: Some(group),
                group_id: None,
                reconcile: false,
                tax_ids: vec![],
                note: None,
                opening_debit: 0.0,
                opening_credit: 0.0,
                allowed_journal_ids: vec![],
                non_trade: false,
                is_off_balance: false,
                metadata: None,
            },
        )?;
        find_account_id(ctx, org, company, code)
    };
    let cogs = account("Cost of goods sold", "51000", AccountInternalGroup::Expense)?;
    let inventory = account("Stock", "13000", AccountInternalGroup::Asset)?;
    let (journal_id, _) = seed_bank_journal(ctx, fixture)?;
    let mut picking = ready_delivery(ctx, fixture, order_id)?;
    let mut prior_invoice = None;
    let mut payment_ids = Vec::new();
    for (number, shipped, receipts) in [(1usize, 6.0, &[25.0, 35.0][..]), (2, 4.0, &[40.0][..])] {
        expect_close(
            "reserved",
            reserved(ctx, fixture),
            if number == 1 { 10.0 } else { 4.0 },
        )?;
        let (movement, _, _) = only_move(ctx, org, picking)?;
        let request = shipment(ctx, picking, movement, shipped)?;
        let dispatch = |q| {
            crate::accounting::reviewed_sales::execute_reviewed_sale_step(
                ctx, org, company, order_id, q,
            )
        };
        let mut stale = request.clone();
        stale["moves"][0]["recorded"] = serde_json::json!(1.0);
        if dispatch(stale.to_string()).is_ok() {
            return Err("stale quantity accepted".into());
        }
        if number == 1 {
            use crate::inventory::stock::stock_move;
            let moves = ctx.db.stock_move();
            let mut duplicate = moves.id().find(movement).ok_or("missing move")?;
            duplicate.id = 0;
            let extra = moves.insert(duplicate);
            if dispatch(request.to_string()).is_ok() {
                return Err("changed move membership accepted".into());
            }
            let mut repeated = request.clone();
            let mut second = request["moves"][0].clone();
            second["id"] = serde_json::json!(extra.id.to_string());
            repeated["moves"]
                .as_array_mut()
                .ok_or("missing reviewed moves")?
                .push(second);
            if dispatch(repeated.to_string()).is_ok() {
                return Err("two moves consumed the same sale line".into());
            }
            moves.id().delete(extra.id);
        }
        let mut rival = request.clone();
        rival["moves"][0]["quantity"] = serde_json::json!(shipped - 1.0);
        dispatch(request.to_string())?;
        dispatch(request.to_string())?;
        if dispatch(rival.to_string()).is_ok() {
            return Err("racing operator changed the shipment".into());
        }
        if validate_stock_picking_backorder(ctx, org, picking, scope(fixture)).is_ok() {
            return Err("delivery retry applied twice".into());
        }
        let total = if number == 1 { 6.0 } else { 10.0 };
        expect_close("released reservation", reserved(ctx, fixture), 0.0)?;
        expect_close("stock remaining", on_hand(ctx, fixture), 10.0 - total)?;
        expect_close("shipped", delivered(ctx, order_id), total)?;
        let saved = order()?;
        if let Some(first) = prior_invoice.take() {
            // The first response arrives after the second shipment. It cannot bill it.
            create_invoice_from_sale_order(ctx, org, order_id, first)?;
            if invoice_count(ctx, order_id)? != 1 {
                return Err("late retry billed next shipment".into());
            }
        }
        let mut billing = invoice_params(ctx, fixture)?;
        let marker =
            |quantity: f64| {
                Some(serde_json::json!({"salesBilling":{
            "companyId":company.to_string(),"orderId":order_id.to_string(),
            "invoiceIds":saved.invoice_ids.iter().map(u64::to_string).collect::<Vec<_>>(),
            "pickingIds":saved.picking_ids.iter().map(u64::to_string).collect::<Vec<_>>(),
            "lines":[[saved.order_line[0].to_string(),quantity]]
        }}).to_string())
            };
        billing.metadata = marker(shipped + 1.0);
        if create_invoice_from_sale_order(ctx, org, order_id, billing.clone()).is_ok() {
            return Err("stale quantity authorized".into());
        }
        billing.metadata = marker(shipped);
        create_invoice_from_sale_order(ctx, org, order_id, billing.clone())?;
        create_invoice_from_sale_order(ctx, org, order_id, billing.clone())?;
        prior_invoice = Some(billing);
        if invoice_count(ctx, order_id)? != number {
            return Err("duplicate invoice".into());
        }
        let invoice_id = order()?.invoice_ids[number - 1];
        expect_close("quantity billed", invoiced_qty(ctx, order_id), total)?;
        post_invoice(ctx, org, invoice_id, cogs, inventory)?;
        let invoice = || {
            ctx.db
                .account_move()
                .id()
                .find(invoice_id)
                .filter(|m| {
                    m.organization_id == org
                        && m.company_id == company
                        && m.sale_order_id == Some(order_id)
                })
                .ok_or("invoice not linked")
        };
        let mut remaining = shipped * 10.0;
        expect_close("invoice total", invoice()?.amount_total, remaining)?;
        for (nth, &amount) in receipts.iter().enumerate() {
            let reference = format!("Receipt-{company}-{invoice_id}-{nth}");
            let payment = CreatePaymentParams {
                idempotency_key: if nth == 0 {
                    format!("sales-invoice:{invoice_id}")
                } else {
                    format!("sales-invoice:{invoice_id}:{}", nth + 1)
                },
                company_id: company,
                payment_type: PaymentType::InBound,
                partner_type: PartnerType::Customer,
                partner_id: fixture.partner_id,
                amount,
                currency_id: order()?.currency_id,
                date: Some(ctx.timestamp),
                journal_id,
                ref_: Some(reference.clone()),
                memo: None,
            };
            let mut wrong = payment.clone();
            wrong.amount = remaining + 1.0;
            if create_payment(ctx, org, wrong).is_ok() {
                return Err("overpayment accepted".into());
            }
            create_payment(ctx, org, payment.clone())?;
            create_payment(ctx, org, payment.clone())?;
            let mut altered = payment.clone();
            altered.ref_ = Some("changed".into());
            if create_payment(ctx, org, altered).is_ok() {
                return Err("conflicting receipt replay accepted".into());
            }
            let payments = ctx
                .db
                .account_payment()
                .iter()
                .filter(|p| {
                    p.organization_id == org
                        && p.company_id == company
                        && p.ref_.as_ref() == Some(&reference)
                })
                .collect::<Vec<_>>();
            let [created] = payments.as_slice() else {
                return Err("ambiguous receipt after retry".into());
            };
            let id = created.id;
            payment_ids.push(id);
            if nth == 0 && number == 1 {
                let mut premature = payment.clone();
                premature.idempotency_key.push_str(":2");
                premature.ref_ = Some("second".into());
                if create_payment(ctx, org, premature).is_ok() {
                    return Err("second receipt accepted before first allocation".into());
                }
            }
            post_payment(ctx, org, id)?;
            if register_payment_on_invoice(ctx, org, id, vec![invoice_id + 1], false).is_ok() {
                return Err("wrong target accepted".into());
            }
            register_payment_on_invoice(ctx, org, id, vec![invoice_id], false)?;
            create_payment(ctx, org, payment)?;
            let receipt = ctx
                .db
                .account_payment()
                .id()
                .find(id)
                .ok_or("missing receipt")?;
            remaining -= amount;
            let state = if remaining == 0.0 {
                PaymentState::Paid
            } else {
                PaymentState::Partial
            };
            if receipt.reconciled_invoice_ids != [invoice_id]
                || receipt.state != PaymentState::Paid
                || invoice()?.payment_state != state
            {
                return Err("incorrect receipt allocation".into());
            }
            expect_close("balance", invoice()?.amount_residual, remaining)?;
        }
        if number == 1 {
            picking = backorder_of(ctx, org, picking)?;
            if order()?.picking_ids.get(1) != Some(&picking) {
                return Err("unlinked backorder".into());
            }
            confirm_stock_picking(ctx, org, picking, scope(fixture))?;
            assign_stock_picking(ctx, org, picking, scope(fixture))?;
        }
    }
    payment_ids.sort_unstable();
    payment_ids.dedup();
    if payment_ids.len() != 3
        || order()?.picking_ids.len() != 2
        || order()?.invoice_status != InvoiceStatus::Invoiced
    {
        return Err("unexpected final delivery, invoice or receipt count".into());
    }
    split_collection(ctx, fixture, cogs, inventory, journal_id)
}

fn shipment(
    ctx: &ReducerContext,
    picking: u64,
    movement: u64,
    quantity: f64,
) -> Result<serde_json::Value, String> {
    use crate::inventory::stock::{stock_move, stock_picking};
    let mv = ctx
        .db
        .stock_move()
        .id()
        .find(movement)
        .ok_or("missing movement")?;
    let transfer = ctx
        .db
        .stock_picking()
        .id()
        .find(picking)
        .ok_or("missing transfer")?;
    Ok(
        serde_json::json!({"kind":"delivery","pickingId":picking.to_string(),"revision":transfer.updated_at.to_micros_since_unix_epoch(),
        "moves":[{"id":movement.to_string(),"lineId":mv.sale_line_id.ok_or("missing line")?.to_string(),
        "revision":mv.write_date.to_micros_since_unix_epoch(),"demand":mv.product_uom_qty,"recorded":mv.quantity_done,"quantity":quantity}]}),
    )
}

fn billing_marker(
    order: &crate::sales::sales_core::SaleOrder,
    due: f64,
    qty: f64,
) -> serde_json::Value {
    serde_json::json!({"salesBilling":{
        "companyId":order.company_id.to_string(),"orderId":order.id.to_string(),
        "invoiceIds":order.invoice_ids.iter().map(u64::to_string).collect::<Vec<_>>(),
        "pickingIds":order.picking_ids.iter().map(u64::to_string).collect::<Vec<_>>(),
        "lines":[[order.order_line[0].to_string(),due]],"quantities":[qty]
    }})
}

fn reviewed_payment(
    ctx: &ReducerContext,
    org: u64,
    reference: &str,
) -> Result<crate::accounting::payments::AccountPayment, String> {
    use crate::accounting::payments::account_payment;
    let mut matches = ctx
        .db
        .account_payment()
        .payment_by_org()
        .filter(&org)
        .filter(|p| p.ref_.as_deref() == Some(reference));
    let payment = matches
        .next()
        .ok_or_else(|| format!("missing payment {reference}"))?;
    if matches.next().is_some() {
        return Err(format!("duplicated payment {reference}"));
    }
    Ok(payment)
}

// Read back both the ledger allocation and the exact operation receipts used for retries.
fn expect_settled(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    request: &serde_json::Value,
    id: u64,
    targets: &[u64],
    keys: &[String],
) -> Result<(), String> {
    use crate::accounting::idempotency::{accounting_operation_receipt, receipt_id};
    use crate::types::{PaymentState, PaymentType};
    let (kind, direction) = match request["kind"].as_str() {
        Some("combined") => ("sales_collection", PaymentType::InBound),
        Some("refund") => ("sales_refund", PaymentType::OutBound),
        _ => return Err("unexpected payment kind".into()),
    };
    let org = fixture.organization_id;
    let payment = reviewed_payment(
        ctx,
        org,
        request["reference"].as_str().ok_or("missing reference")?,
    )?;
    if payment.id != id
        || payment.payment_type != direction
        || payment.state != PaymentState::Paid
        || payment.reconciled_invoice_ids != targets
        || !payment.reconciled_bill_ids.is_empty()
    {
        return Err(format!("unexpected allocation for payment {id}"));
    }
    expect_close(
        "posted amount",
        payment.amount,
        request["amount"].as_f64().ok_or("missing amount")?,
    )?;
    expect_balance(ctx, payment.move_id.ok_or("missing payment move")?, 0.0)?;
    for key in keys {
        let receipt = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, fixture.company_id, kind, key))
            .ok_or_else(|| format!("missing {kind} receipt {key}"))?;
        if receipt.result_id != id
            || receipt.result_table != "account_payment"
            || receipt.payload_fingerprint != request.to_string()
        {
            return Err(format!("changed {kind} receipt {key}"));
        }
    }
    Ok(())
}

fn expect_balance(ctx: &ReducerContext, id: u64, due: f64) -> Result<(), String> {
    use crate::accounting::journal_entries::account_move;
    use crate::types::PaymentState;
    let invoice = ctx
        .db
        .account_move()
        .id()
        .find(id)
        .ok_or("missing accounting move")?;
    let state = if due == 0.0 {
        PaymentState::Paid
    } else if due == invoice.amount_total {
        PaymentState::NotPaid
    } else {
        PaymentState::Partial
    };
    if invoice.payment_state != state {
        return Err(format!("unexpected payment state on move {id}"));
    }
    expect_close("outstanding balance", invoice.amount_residual, due)
}

fn split_collection(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    cogs: u64,
    inventory: u64,
    journal: u64,
) -> Result<(), String> {
    use super::backorder_certification_test::on_hand;
    use crate::accounting::journal_entries::{account_move, post_invoice};
    use crate::accounting::payments::{post_payment, register_payment_on_invoice};
    use crate::sales::return_orders::{
        confirm_return_order, create_credit_note_from_return_order, return_order,
        CreateCreditNoteFromReturnOrderParams,
    };
    let org = fixture.organization_id;
    let company = fixture.company_id;
    // A fully shipped quant may have been removed. Restock the warehouse,
    // never the customer location that now holds the original delivery.
    crate::inventory::stock::increase_quant_at_location(
        ctx,
        org,
        company,
        fixture.product_id,
        fixture.location_id,
        10.0,
        10.0,
    )?;
    expect_close("restocked warehouse", on_hand(ctx, fixture), 10.0)?;
    let id = confirmed_order_with_policy(ctx, fixture, 10.0, "split-deposit", Some("delivery"))?;
    let order = || {
        ctx.db
            .sale_order()
            .id()
            .find(id)
            .ok_or("missing split order")
    };
    let unit = order()?.amount_total / 10.0;
    let step = |q: serde_json::Value| {
        crate::accounting::reviewed_sales::execute_reviewed_sale_step(
            ctx,
            org,
            company,
            id,
            q.to_string(),
        )
    };
    let collect = |sequence: u32,
                   amount: f64,
                   balances: serde_json::Value|
     -> Result<u64, String> {
        let reference = format!("order-{id}-{sequence}");
        let request = serde_json::json!({"kind":"collection","sequence":sequence,"amount":amount,"journalId":journal.to_string(),
            "dateMicros":ctx.timestamp.to_micros_since_unix_epoch(),"reference":reference,"deposit":sequence==1,"balances":balances});
        step(request.clone())?;
        step(request)?;
        let payment = reviewed_payment(ctx, org, &reference)?;
        post_payment(ctx, org, payment.id)?;
        Ok(payment.id)
    };
    let deposit = collect(1, unit, serde_json::json!([]))?;
    let picking = ready_delivery(ctx, fixture, id)?;
    let (movement, _, _) = only_move(ctx, org, picking)?;
    step(shipment(ctx, picking, movement, 10.0)?)?;
    let mut bill = invoice_params(ctx, fixture)?;
    bill.metadata = Some(billing_marker(&order()?, 10.0, 11.0).to_string());
    if create_invoice_from_sale_order(ctx, org, id, bill.clone()).is_ok() {
        return Err("overbilling permitted".into());
    }
    for (due, qty) in [(10.0, 3.0), (7.0, 7.0)] {
        let mut request = billing_marker(&order()?, due, qty);
        if due == 10.0 {
            request["salesBilling"]["basisPoints"] = serde_json::json!(3000);
            bill.metadata = Some(request.to_string());
            if create_invoice_from_sale_order(ctx, org, id, bill.clone()).is_ok() {
                return Err("ambiguous percentage permitted".into());
            }
            request["salesBilling"]
                .as_object_mut()
                .unwrap()
                .remove("quantities");
        }
        bill.metadata = Some(request.to_string());
        create_invoice_from_sale_order(ctx, org, id, bill.clone())?;
        create_invoice_from_sale_order(ctx, org, id, bill.clone())?;
        let invoice = *order()?.invoice_ids.last().ok_or("missing split invoice")?;
        post_invoice(ctx, org, invoice, cogs, inventory)?;
    }
    let invoices = order()?.invoice_ids;
    let [first, second] = invoices.as_slice() else {
        return Err("wrong split invoice count".into());
    };
    register_payment_on_invoice(ctx, org, deposit, vec![*first], false)?;
    let payment = collect(
        2,
        unit * 8.0,
        serde_json::json!([
            [first.to_string(), unit * 2.0],
            [second.to_string(), unit * 7.0]
        ]),
    )?;
    if register_payment_on_invoice(ctx, org, payment, vec![*second, *first], false).is_ok() {
        return Err("reordered allocation allowed".into());
    }
    register_payment_on_invoice(ctx, org, payment, invoices.clone(), false)?;
    use crate::accounting::bank_reconciliation::{
        account_bank_statement, account_bank_statement_line, create_account_bank_statement,
        create_account_bank_statement_line, CreateAccountBankStatementLineParams,
        CreateAccountBankStatementParams,
    };
    create_account_bank_statement(
        ctx,
        org,
        company,
        journal,
        CreateAccountBankStatementParams {
            name: Some("Exact bank settlement".to_string()),
            reference: None,
            date: Some(ctx.timestamp),
            balance_start: 0.0,
            currency_id: order()?.currency_id,
            metadata: None,
        },
    )?;
    let statement = ctx
        .db
        .account_bank_statement()
        .bank_statement_by_org()
        .filter(&org)
        .find(|row| row.journal_id == journal)
        .ok_or("settlement statement missing")?;
    create_account_bank_statement_line(
        ctx,
        org,
        company,
        statement.id,
        CreateAccountBankStatementLineParams {
            date: ctx.timestamp,
            amount: unit,
            amount_currency: unit,
            currency_id: Some(order()?.currency_id),
            foreign_currency_id: None,
            partner_id: Some(fixture.partner_id),
            bank_account_id: None,
            account_number: None,
            move_id: None,
            is_reconciled: false,
            transaction_type: None,
            move_ids: vec![],
            payment_ids: vec![],
            amount_residual: unit,
            auto_reconcile_ids: vec![],
            metadata: None,
        },
    )?;
    let bank = ctx
        .db
        .account_bank_statement_line()
        .statement_line_by_statement()
        .filter(&statement.id)
        .next()
        .ok_or("settlement bank line missing")?;
    let settle = serde_json::json!({"kind":"bank","lineId":bank.id.to_string(),"amount":unit,
        "sequence":3, "balances":[[second.to_string(),unit]]});
    step(settle.clone()).map_err(|e| format!("bank match: {e}"))?;
    step(settle)?;
    let matched = ctx
        .db
        .account_bank_statement_line()
        .id()
        .find(bank.id)
        .ok_or("lost bank line")?;
    if !matched.is_reconciled || matched.payment_ids.len() != 1 || matched.amount_residual != 0.0 {
        return Err("unconfirmed bank settlement".into());
    }
    for &invoice in &invoices {
        expect_close(
            "split invoice balance",
            ctx.db
                .account_move()
                .id()
                .find(invoice)
                .ok_or("invoice")?
                .amount_residual,
            0.0,
        )?;
    }
    for (number, qty) in [(1, 2.0), (2, 8.0)] {
        let rma = serde_json::json!({"kind":"return","sequence":number,"lineId":order()?.order_line[0].to_string(),"quantity":qty,"reason":"Damaged"});
        if number == 2 {
            let mut excessive = rma.clone();
            excessive["quantity"] = serde_json::json!(9.0);
            if step(excessive).is_ok() {
                return Err("over-return allowed".into());
            }
        }
        step(rma.clone())?;
        step(rma)?;
        let ret = || {
            ctx.db
                .return_order()
                .return_order_by_company()
                .filter(&company)
                .filter(|r| r.sale_order_id == Some(id))
                .max_by_key(|r| r.id)
                .ok_or("return missing")
        };
        let rid = ret()?.id;
        confirm_return_order(ctx, org, company, rid)?;
        let transfer = ret()?.picking_id.ok_or("missing return transfer")?;
        confirm_stock_picking(ctx, org, transfer, scope(fixture))?;
        assign_stock_picking(ctx, org, transfer, scope(fixture))?;
        validate_stock_picking(ctx, org, transfer, scope(fixture))?;
        expect_close(
            "returned stock",
            on_hand(ctx, fixture),
            if number == 1 { 2.0 } else { 10.0 },
        )?;
        certify_exchange(ctx, &order()?, &ret()?, number, qty)?;
        create_credit_note_from_return_order(
            ctx,
            org,
            company,
            rid,
            CreateCreditNoteFromReturnOrderParams {
                journal_id: bill.journal_id,
                default_income_account_id: bill.default_income_account_id,
                receivable_line: bill.receivable_line.clone(),
                income_line: bill.income_line.clone(),
                metadata: None,
            },
        )?;
        let credit = ret()?.credit_move_id.ok_or("missing credit note")?;
        post_invoice(ctx, org, credit, cogs, inventory)?;
        expect_close(
            "credit value",
            ctx.db
                .account_move()
                .id()
                .find(credit)
                .ok_or("credit")?
                .amount_total,
            unit * qty,
        )?;
        // Keep the original single-refund wire format for return one. Return two is
        // paid in two instalments with independent refund sequences and references.
        let total = unit * qty;
        let partial = 3.0 * unit + 0.25;
        let instalments = if number == 1 {
            vec![("customer payout", total)]
        } else {
            vec![
                ("first instalment", partial),
                ("last instalment", total - partial),
            ]
        };
        let mut balance = total;
        let mut refunds = vec![];
        for (index, (reference, amount)) in instalments.into_iter().enumerate() {
            let mut refund = serde_json::json!({"kind":"refund","sequence":number,"creditId":credit.to_string(),
                "amount":amount,"reference":reference,"dateMicros":ctx.timestamp.to_micros_since_unix_epoch(),
                "journalId":journal.to_string()});
            let mut key = format!("sales-order:{id}:{number}");
            if number == 2 {
                refund["refundSequence"] = serde_json::json!(index + 1);
                if index == 0 && step(refund.clone()).is_ok() {
                    return Err("partial refund accepted without a reviewed balance".into());
                }
                refund["balance"] = serde_json::json!(balance);
                if index > 0 {
                    key.push_str(&format!(":{}", index + 1));
                }
                for (field, value) in [
                    ("refundSequence", serde_json::json!(index + 2)),
                    (
                        "balance",
                        serde_json::json!(if index == 0 { total - 1.0 } else { total }),
                    ),
                    (
                        "reference",
                        serde_json::json!(if index == 0 {
                            "customer payout"
                        } else {
                            "first instalment"
                        }),
                    ),
                    ("amount", serde_json::json!(1.001)),
                ] {
                    let mut invalid = refund.clone();
                    invalid[field] = value;
                    if step(invalid).is_ok() {
                        return Err(format!("invalid refund {field} accepted"));
                    }
                }
            }
            let mut excessive = refund.clone();
            excessive["amount"] = serde_json::json!(balance + 1.0);
            if step(excessive).is_ok() {
                return Err("over-refund allowed".into());
            }
            step(refund.clone())?;
            step(refund.clone())?;
            let payment = reviewed_payment(ctx, org, reference)?;
            post_payment(ctx, org, payment.id)?;
            if amount < balance {
                let mut premature = refund.clone();
                premature["refundSequence"] = serde_json::json!(2);
                premature["reference"] = serde_json::json!("premature payout");
                if step(premature).is_ok() {
                    return Err("accepted refund before applying the previous payment".into());
                }
            }
            if register_payment_on_invoice(ctx, org, payment.id, vec![*first], false).is_ok() {
                return Err("misdirected refund".into());
            }
            register_payment_on_invoice(ctx, org, payment.id, vec![credit], false)?;
            balance -= amount;
            expect_balance(ctx, credit, balance)?;
            refunds.push((refund, key, payment.id));
        }
        let payouts: Vec<_> = refunds.iter().map(|(_, _, id)| *id).collect();
        for (request, key, payment) in refunds {
            step(request.clone())?;
            let mut changed = request.clone();
            changed["reference"] = serde_json::json!("changed on retry");
            if step(changed).is_ok() {
                return Err("conflicting refund replay accepted".into());
            }
            expect_settled(ctx, fixture, &request, payment, &[credit], &[key])?;
        }
        expect_balance(ctx, credit, 0.0)?;
        if let [first, last] = payouts.as_slice() {
            // Remove the most recent refund first. The original signed credit
            // and its earlier payment must still be independently reversible.
            unregister_payment_allocations(ctx, org, *last)?;
            expect_balance(ctx, credit, total - partial)?;
            if unregister_payment_allocations(ctx, org, *last).is_ok() {
                return Err("duplicate refund correction changed the balance".into());
            }
            unregister_payment_allocations(ctx, org, *first)?;
            expect_balance(ctx, credit, total)?;
        }
        expect_close(
            "order paid after refund",
            order()?.amount_paid,
            order()?.amount_total,
        )?;
    }
    combined_collections(ctx, fixture, cogs, inventory, journal, unit)
}

// Leave the second invoice of the first order untouched even though the total
// payment could clear that order. FIFO applies within each reviewed share.
fn combined_collections(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    cogs: u64,
    inventory: u64,
    journal: u64,
    unit: f64,
) -> Result<(), String> {
    use crate::accounting::journal_entries::post_invoice;
    use crate::accounting::payments::{post_payment, register_payment_on_invoice};
    use serde_json::json;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let order = |id: u64| {
        ctx.db
            .sale_order()
            .id()
            .find(id)
            .ok_or("missing combined sale")
    };
    let left = confirmed_order_with_policy(ctx, fixture, 2.0, "combined-left", Some("order"))?;
    let right = confirmed_order_with_policy(ctx, fixture, 3.0, "combined-right", Some("order"))?;
    let mut bill = invoice_params(ctx, fixture)?;
    bill.metadata = Some(billing_marker(&order(left)?, 2.0, 1.0).to_string());
    create_invoice_from_sale_order(ctx, org, left, bill)?;
    for sale in [left, right] {
        create_invoice_from_sale_order(ctx, org, sale, invoice_params(ctx, fixture)?)?;
        for invoice in order(sale)?.invoice_ids {
            post_invoice(ctx, org, invoice, cogs, inventory)?;
        }
    }
    let [a, b] = order(left)?.invoice_ids[..] else {
        return Err("missing split invoices".into());
    };
    let [c] = order(right)?.invoice_ids[..] else {
        return Err("missing combined invoice".into());
    };
    let submit = |q: &serde_json::Value| {
        crate::accounting::reviewed_sales::execute_reviewed_sale_step(
            ctx,
            org,
            company,
            left,
            q.to_string(),
        )
    };
    let keys = |sequence: u32| [left, right].map(|id| format!("sales-order:{id}:{sequence}"));
    let partial = json!({"kind":"combined","amount":3.0*unit,"reference":"combined instalment",
    "dateMicros":ctx.timestamp.to_micros_since_unix_epoch(),"journalId":journal.to_string(),
    "orders":[
        {"orderId":left.to_string(),"sequence":1,"balances":[[a.to_string(),unit],[b.to_string(),unit]],"amount":unit-0.25},
        {"orderId":right.to_string(),"sequence":1,"balances":[[c.to_string(),3.0*unit]],"amount":2.0*unit+0.25}
    ]});
    for (first, second) in [
        (0.0, 3.0 * unit),
        (2.0 * unit + 1.0, unit - 1.0),
        (1.001, 3.0 * unit - 1.001),
        (unit, unit),
    ] {
        let mut invalid = partial.clone();
        invalid["orders"][0]["amount"] = json!(first);
        invalid["orders"][1]["amount"] = json!(second);
        if submit(&invalid).is_ok() {
            return Err(format!("invalid shares {first} and {second} accepted"));
        }
    }
    let mut duplicate = partial.clone();
    duplicate["orders"][1] = partial["orders"][0].clone();
    duplicate["amount"] = json!(2.0 * (unit - 0.25));
    let mut incomplete = partial.clone();
    incomplete["orders"][0]["balances"] = json!([[a.to_string(), unit]]);
    if submit(&duplicate).is_ok() || submit(&incomplete).is_ok() {
        return Err("accepted duplicate order or incomplete invoice snapshot".into());
    }
    submit(&partial)?;
    submit(&partial)?;
    let payment = reviewed_payment(ctx, org, "combined instalment")?;
    post_payment(ctx, org, payment.id)?;
    let mut stale = partial.clone();
    stale["orders"][0]["sequence"] = json!(2);
    stale["orders"][1]["sequence"] = json!(2);
    stale["reference"] = json!("new receipt");
    if submit(&stale).is_ok() {
        return Err("combined payment accepted before allocation".into());
    }
    for wrong in [vec![a, b, c], vec![a], vec![c, a]] {
        if register_payment_on_invoice(ctx, org, payment.id, wrong, false).is_ok() {
            return Err("changed combined targets".into());
        }
    }
    register_payment_on_invoice(ctx, org, payment.id, vec![a, c], false)?;
    expect_balance(ctx, a, 0.25)?;
    expect_balance(ctx, b, unit)?;
    expect_balance(ctx, c, unit - 0.25)?;
    expect_close("left allocated", order(left)?.amount_paid, unit - 0.25)?;
    expect_close(
        "right allocated",
        order(right)?.amount_paid,
        2.0 * unit + 0.25,
    )?;
    if submit(&stale).is_ok() {
        return Err("stale combined balances accepted".into());
    }

    // A legacy request omits both per-order amounts and settles the full balance.
    let combined = json!({"kind":"combined","amount":2.0*unit,"reference":"combined receipt",
    "dateMicros":ctx.timestamp.to_micros_since_unix_epoch(),"journalId":journal.to_string(),
    "orders":[
        {"orderId":left.to_string(),"sequence":2,"balances":[[a.to_string(),0.25],[b.to_string(),unit]]},
        {"orderId":right.to_string(),"sequence":2,"balances":[[c.to_string(),unit-0.25]]}
    ]});
    let mut reused = combined.clone();
    reused["reference"] = partial["reference"].clone();
    if submit(&reused).is_ok() {
        return Err("duplicate combined reference accepted".into());
    }
    submit(&combined)?;
    submit(&combined)?;
    let final_payment = reviewed_payment(ctx, org, "combined receipt")?;
    post_payment(ctx, org, final_payment.id)?;
    register_payment_on_invoice(ctx, org, final_payment.id, vec![a, b, c], false)?;
    submit(&partial)?;
    submit(&combined)?;
    let mut changed = partial.clone();
    changed["orders"][0]["amount"] = json!(unit);
    changed["orders"][1]["amount"] = json!(2.0 * unit);
    if submit(&changed).is_ok() {
        return Err("reallocated payment replay accepted".into());
    }
    expect_settled(ctx, fixture, &partial, payment.id, &[a, c], &keys(1))?;
    expect_settled(
        ctx,
        fixture,
        &combined,
        final_payment.id,
        &[a, b, c],
        &keys(2),
    )?;
    for invoice in [a, b, c] {
        expect_balance(ctx, invoice, 0.0)?;
    }
    for sale in [left, right] {
        let saved = order(sale)?;
        expect_close("combined order paid", saved.amount_paid, saved.amount_total)?;
        expect_close("combined order balance", saved.amount_residual, 0.0)?;
    }
    // Reverse the *earlier* payment across two different orders. Keep the
    // later payment's shares, including its fully paid second invoice.
    unregister_payment_allocations(ctx, org, payment.id)?;
    expect_balance(ctx, a, unit - 0.25)?;
    expect_balance(ctx, b, 0.0)?;
    expect_balance(ctx, c, 2.0 * unit + 0.25)?;
    expect_close(
        "left remaining payment",
        order(left)?.amount_paid,
        unit + 0.25,
    )?;
    expect_close(
        "right remaining payment",
        order(right)?.amount_paid,
        unit - 0.25,
    )?;
    if unregister_payment_allocations(ctx, org, payment.id).is_ok() {
        return Err("duplicate payment correction accepted".into());
    }
    unregister_payment_allocations(ctx, org, final_payment.id)?;
    expect_balance(ctx, a, unit)?;
    expect_balance(ctx, b, unit)?;
    expect_balance(ctx, c, 3.0 * unit)?;
    for sale in [left, right] {
        let saved = order(sale)?;
        expect_close("corrected order paid", saved.amount_paid, 0.0)?;
        expect_close(
            "corrected order residual",
            saved.amount_residual,
            saved.amount_total,
        )?;
    }
    Ok(())
}

fn certify_exchange(
    ctx: &ReducerContext,
    order: &crate::sales::sales_core::SaleOrder,
    rma: &crate::sales::return_orders::ReturnOrder,
    sequence: u32,
    quantity: f64,
) -> Result<(), String> {
    use crate::accounting::idempotency::{accounting_operation_receipt, receipt_id};
    use crate::sales::oms_extensions::create_exchange_order_from_return;
    use crate::types::SaleState;
    use serde_json::json;

    let (org, company) = (order.organization_id, order.company_id);
    let line = ctx
        .db
        .sale_order_line()
        .id()
        .find(order.order_line[0])
        .ok_or("missing item")?;
    let total = line.price_total * quantity / line.product_uom_qty;
    let request = json!({
        "kind": "exchange", "sequence": sequence, "returnId": rma.id.to_string(),
        "orderRevision": order.write_date.to_micros_since_unix_epoch(),
        "revision": rma.write_date.to_micros_since_unix_epoch(),
        "pickingId": rma.picking_id.ok_or("missing transfer")?.to_string(),
        "lineId": line.id.to_string(), "productId": line.product_id.to_string(),
        "uomId": line.product_uom.to_string(), "quantity": quantity,
        "priceUnit": line.price_unit, "total": total,
    });
    let submit = |body: &serde_json::Value| {
        crate::accounting::reviewed_sales::execute_reviewed_sale_step(
            ctx,
            org,
            company,
            order.id,
            body.to_string(),
        )
    };
    for (field, value) in [
        ("returnId", json!((rma.id + 1).to_string())),
        ("revision", json!(-1)),
        ("orderRevision", json!(-1)),
        ("quantity", json!(quantity + 1.0)),
        ("total", json!(total + 1.0)),
        ("sequence", json!(sequence + 1)),
        ("confirm", json!(true)),
    ] {
        let mut bad = request.clone();
        bad[field] = value;
        if submit(&bad).is_ok() {
            return Err(format!("invalid exchange {field} accepted"));
        }
    }
    let fingerprint = if sequence == 1 {
        submit(&request)?;
        submit(&request)?;
        request.to_string()
    } else {
        create_exchange_order_from_return(ctx, org, company, rma.id)?;
        if submit(&request).is_ok() {
            return Err("reviewed request replaced a native exchange".into());
        }
        format!("native-exchange:{}", rma.id)
    };
    let mut conflicting = request.clone();
    conflicting["total"] = json!(total + 1.0);
    if submit(&conflicting).is_ok()
        || create_exchange_order_from_return(ctx, org, company, rma.id).is_ok()
    {
        return Err("duplicate exchange accepted".into());
    }
    let key = format!("sales-order:{}:{sequence}", order.id);
    let receipt = ctx
        .db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id(org, company, "sales_exchange", &key))
        .ok_or("missing exchange receipt")?;
    let origin = format!("exchange:RMA/{}", rma.id);
    let mut linked = ctx
        .db
        .sale_order()
        .sale_order_by_partner()
        .filter(&order.partner_id)
        .filter(|o| {
            o.origin_so_id == Some(order.id) && o.origin.as_deref() == Some(origin.as_str())
        });
    let draft = linked.next().ok_or("missing exchange order")?;
    if linked.next().is_some()
        || receipt.result_id != draft.id
        || receipt.result_table != "sale_order"
        || receipt.payload_fingerprint != fingerprint
        || draft.state != SaleState::Draft
        || !draft.picking_ids.is_empty()
        || !draft.invoice_ids.is_empty()
        || draft.amount_paid != 0.0
        || draft.order_line.len() != 1
    {
        return Err("expected exactly one unconfirmed, unpaid exchange quotation".into());
    }
    expect_close("replacement quotation", draft.amount_total, total)
}
