//! Transaction boundary for Sales operations which span more than one native
//! reducer. The caller supplies the reviewed facts and never an actor identity.
use super::bank_reconciliation::{
    account_bank_statement_line, reconcile_account_bank_statement_line,
    ReconcileAccountBankStatementLineParams,
};
use super::idempotency::{
    accounting_operation_receipt, receipt_id, record_result, replayed_result,
};
use super::journal_entries::{account_move, account_move_line, is_receivable_or_payable_line_type};
use super::money::pilot_money_minor_units;
use super::payments::{account_payment, AccountPayment, CreatePaymentParams};
use super::relations::require_active_currency_id;
use crate::core::organization::CompanyScopeParams;
use crate::helpers::check_permission;
use crate::inventory::stock::{
    done_stock_move, stock_move, stock_picking, validate_stock_picking_backorder,
    DoneStockMoveParams,
};
use crate::sales::return_orders::{
    create_return_order, return_order, return_order_creation, return_order_line,
    CreateReturnOrderLineParams, CreateReturnOrderParams,
};
use crate::sales::sales_core::{sale_order, sale_order_line, SaleOrder};
use crate::types::{AccountMoveState, MoveType, PartnerType, PaymentState, PaymentType, SaleState};
use serde::Deserialize;
use spacetimedb::{ReducerContext, Timestamp};
use std::collections::BTreeSet;

const COLLECTION: &str = "sales_collection";
const TARGET: &str = "sales_collection_target";
const DELIVERY: &str = "sales_delivery";
const RETURN: &str = "sales_return";
pub(crate) const EXCHANGE: &str = "sales_exchange";
const REFUND: &str = "sales_refund";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Share {
    order_id: String,
    sequence: u32,
    balances: Vec<(String, f64)>,
    // Omission means full settlement for pre-existing receipts. An explicit
    // null must never promote an invalid partial share to a full payment.
    #[serde(default, deserialize_with = "present_amount")]
    amount: Option<f64>,
}

fn present_amount<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    f64::deserialize(d).map(Some)
}

fn first_refund() -> u32 {
    1
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Delivery {
        picking_id: String,
        revision: i64,
        moves: Vec<Movement>,
    },
    Collection {
        sequence: u32,
        balances: Vec<(String, f64)>,
        amount: f64,
        journal_id: String,
        date_micros: i64,
        reference: String,
        deposit: bool,
    },
    Combined {
        orders: Vec<Share>,
        amount: f64,
        journal_id: String,
        date_micros: i64,
        reference: String,
    },
    Refund {
        sequence: u32,
        #[serde(default = "first_refund")]
        refund_sequence: u32,
        credit_id: String,
        #[serde(default, deserialize_with = "present_amount")]
        balance: Option<f64>,
        amount: f64,
        journal_id: String,
        date_micros: i64,
        reference: String,
    },
    Bank {
        sequence: u32,
        balances: Vec<(String, f64)>,
        line_id: String,
        amount: f64,
    },
    Return {
        sequence: u32,
        line_id: String,
        quantity: f64,
        reason: String,
    },
    Exchange(Exchange),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Exchange {
    sequence: u32,
    return_id: String,
    revision: i64,
    order_revision: i64,
    picking_id: String,
    line_id: String,
    product_id: String,
    uom_id: String,
    quantity: f64,
    price_unit: f64,
    total: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Movement {
    id: String,
    line_id: String,
    revision: i64,
    demand: f64,
    recorded: f64,
    quantity: f64,
}

fn number(value: &str) -> Result<u64, String> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == value)
        .ok_or("Invalid record ID".into())
}

fn key(id: u64, sequence: u32) -> Result<String, String> {
    if !(1..=64).contains(&sequence) {
        return Err("Invalid Sales sequence".into());
    }
    Ok(format!("sales-order:{id}:{sequence}"))
}

fn refund_key(id: u64, sequence: u32, refund_sequence: u32) -> Result<String, String> {
    let first = key(id, sequence)?;
    match refund_sequence {
        1 => Ok(first),
        2..=64 => Ok(format!("{first}:{refund_sequence}")),
        _ => Err("Invalid refund sequence".into()),
    }
}

#[spacetimedb::reducer]
pub fn execute_reviewed_sale_step(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    sale_order_id: u64,
    request_json: String,
) -> Result<(), String> {
    let org = organization_id;
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        org,
        company_id,
        ctx.sender(),
    )?;
    check_permission(ctx, org, "sale_order", "read")?;
    let order = ctx
        .db
        .sale_order()
        .id()
        .find(sale_order_id)
        .filter(|s| {
            s.organization_id == org
                && s.company_id == company_id
                && matches!(s.state, SaleState::Sale | SaleState::Done)
        })
        .ok_or("Select a confirmed order in the active company")?;
    if request_json.len() > 16384 {
        return Err("Reviewed step is too large".into());
    }
    let request: Request =
        serde_json::from_str(&request_json).map_err(|_| "Invalid reviewed sale step")?;
    match request {
        Request::Delivery {
            picking_id,
            revision,
            moves,
        } => deliver(
            ctx,
            &order,
            number(&picking_id)?,
            revision,
            moves,
            request_json,
        ),
        Request::Return {
            sequence,
            line_id,
            quantity,
            reason,
        } => start_return(
            ctx,
            &order,
            sequence,
            number(&line_id)?,
            quantity,
            reason,
            request_json,
        ),
        Request::Exchange(review) => exchange(ctx, &order, review, request_json),
        Request::Collection {
            sequence,
            balances,
            amount,
            journal_id,
            date_micros,
            reference,
            deposit,
        } => {
            check_permission(ctx, org, "payment", "create")?;
            let k = key(order.id, sequence)?;
            if replayed_result(ctx, org, company_id, COLLECTION, &k, &request_json)?.is_some() {
                return Ok(());
            }
            let reference = reference.trim();
            check_collection(
                ctx,
                &order,
                sequence,
                &balances,
                Some(amount),
                deposit,
                Some(reference),
            )?;
            save_payment(
                ctx,
                &order,
                COLLECTION,
                vec![k],
                amount,
                &journal_id,
                date_micros,
                reference,
                request_json,
            )
        }
        Request::Combined {
            orders,
            amount,
            journal_id,
            date_micros,
            reference,
        } => {
            check_permission(ctx, org, "payment", "create")?;
            let first = orders.first().ok_or("Missing orders")?;
            let k = key(order.id, first.sequence)?;
            if replayed_result(ctx, org, company_id, COLLECTION, &k, &request_json)?.is_some() {
                return Ok(());
            }
            let (keys, _) = combined_targets(ctx, &order, &orders, amount, reference.trim(), None)?;
            save_payment(
                ctx,
                &order,
                COLLECTION,
                keys,
                amount,
                &journal_id,
                date_micros,
                reference.trim(),
                request_json,
            )
        }
        Request::Refund {
            sequence,
            refund_sequence,
            credit_id,
            balance,
            amount,
            journal_id,
            date_micros,
            reference,
        } => {
            check_permission(ctx, org, "payment", "create")?;
            check_permission(ctx, org, "account_move", "read")?;
            check_permission(ctx, org, "payment", "read")?;
            let k = refund_key(order.id, sequence, refund_sequence)?;
            if replayed_result(ctx, org, company_id, REFUND, &k, &request_json)?.is_some() {
                return Ok(());
            }
            check_refund(
                ctx,
                &order,
                sequence,
                refund_sequence,
                number(&credit_id)?,
                balance.unwrap_or(amount),
                amount,
                reference.trim(),
                None,
            )?;
            save_payment(
                ctx,
                &order,
                REFUND,
                vec![k],
                amount,
                &journal_id,
                date_micros,
                reference.trim(),
                request_json,
            )
        }
        Request::Bank {
            sequence,
            balances,
            line_id,
            amount,
        } => settle_bank(
            ctx,
            &order,
            sequence,
            balances,
            number(&line_id)?,
            amount,
            request_json,
        ),
    }
}

fn deliver(
    ctx: &ReducerContext,
    order: &SaleOrder,
    picking_id: u64,
    revision: i64,
    moves: Vec<Movement>,
    fingerprint: String,
) -> Result<(), String> {
    let (org, company) = (order.organization_id, order.company_id);
    check_permission(ctx, org, "stock_picking", "write")?;
    check_permission(ctx, org, "stock_move", "read")?;
    let k = format!("{}:{picking_id}", order.id);
    let transfer = ctx
        .db
        .stock_picking()
        .id()
        .find(picking_id)
        .filter(|p| {
            p.organization_id == org
                && p.company_id == company
                && p.sale_id == Some(order.id)
                && order.picking_ids.contains(&picking_id)
                && p.picking_code.as_deref() == Some("outgoing")
                && !p.is_return
        })
        .ok_or("Wrong outbound transfer")?;
    if replayed_result(ctx, org, company, DELIVERY, &k, &fingerprint)?.is_some() {
        return if transfer.state == "done" {
            Ok(())
        } else {
            Err("Delivery was reversed".into())
        };
    }
    if transfer.state != "assigned"
        || transfer.updated_at.to_micros_since_unix_epoch() != revision
        || moves.is_empty()
        || ctx
            .db
            .stock_move()
            .move_by_picking()
            .filter(&picking_id)
            .count()
            != moves.len()
    {
        return Err("The delivery changed. Review it again".into());
    }
    let mut ids = BTreeSet::new();
    // The reviewed flow covers a single chain of backorders. Two moves for
    // the same line cannot independently consume its remaining quantity.
    let mut lines = BTreeSet::new();
    let mut changes = Vec::new();
    for row in moves {
        let id = number(&row.id)?;
        let line_id = number(&row.line_id)?;
        let mv = ctx
            .db
            .stock_move()
            .id()
            .find(id)
            .filter(|m| {
                m.organization_id == org
                    && m.company_id == company
                    && m.picking_id == Some(picking_id)
                    && m.state == "assigned"
                    && m.sale_line_id == Some(line_id)
            })
            .ok_or("Delivery line changed")?;
        let line = ctx
            .db
            .sale_order_line()
            .id()
            .find(line_id)
            .filter(|l| {
                l.organization_id == org
                    && l.company_id == company
                    && l.order_id == order.id
                    && l.product_id == mv.product_id
                    && l.product_uom == mv.product_uom
            })
            .ok_or("Sale line changed")?;
        if !ids.insert(id)
            || !lines.insert(line_id)
            || mv.write_date.to_micros_since_unix_epoch() != row.revision
            || mv.product_uom_qty != row.demand
            || mv.quantity_done != row.recorded
            || !row.quantity.is_finite()
            || row.quantity <= 0.0
            || row.quantity > row.demand
            || (row.recorded != 0.0 && row.quantity != row.recorded)
            || (row.demand + line.qty_delivered - line.product_uom_qty).abs() > 1e-9
        {
            return Err("Quantities changed. Reload the delivery".into());
        }
        if row.recorded == 0.0 && row.quantity < row.demand {
            changes.push((id, row.quantity));
        }
    }
    // No staging call escapes this transaction. A failure during reservation,
    // valuation, or backorder creation rolls back all recorded quantities.
    for (id, quantity_done) in changes {
        done_stock_move(
            ctx,
            org,
            id,
            DoneStockMoveParams {
                company_id: Some(company),
                quantity_done,
            },
        )?;
    }
    validate_stock_picking_backorder(
        ctx,
        org,
        picking_id,
        CompanyScopeParams {
            company_id: Some(company),
        },
    )?;
    record_result(
        ctx,
        org,
        company,
        DELIVERY,
        k,
        fingerprint,
        "stock_picking",
        picking_id,
    );
    Ok(())
}

fn open_invoices(ctx: &ReducerContext, order: &SaleOrder) -> Result<Vec<(String, f64)>, String> {
    let mut open = Vec::new();
    for id in &order.invoice_ids {
        let invoice = ctx
            .db
            .account_move()
            .id()
            .find(id)
            .filter(|i| {
                i.organization_id == order.organization_id
                    && i.company_id == order.company_id
                    && i.partner_id == Some(order.partner_invoice_id)
                    && i.currency_id == order.currency_id
                    && i.sale_order_id == Some(order.id)
                    && i.move_type == MoveType::OutInvoice
                    && i.state == AccountMoveState::Posted
            })
            .ok_or("Post and verify all linked invoices")?;
        if invoice.amount_residual > 0.0 {
            open.push((id.to_string(), invoice.amount_residual));
        }
    }
    Ok(open)
}

fn check_collection(
    ctx: &ReducerContext,
    order: &SaleOrder,
    sequence: u32,
    balances: &[(String, f64)],
    amount: Option<f64>,
    deposit: bool,
    reference: Option<&str>,
) -> Result<(), String> {
    let (org, company) = (order.organization_id, order.company_id);
    check_permission(ctx, org, "account_move", "read")?;
    check_permission(ctx, org, "payment", "read")?;
    let decimals = require_active_currency_id(ctx, order.currency_id, "payment")?.decimal_places;
    let minor = |n| pilot_money_minor_units(n, decimals);
    let open = open_invoices(ctx, order)?;
    if open != balances
        || (deposit && (!order.invoice_ids.is_empty() || sequence != 1))
        || (!deposit && open.is_empty())
    {
        return Err("Outstanding invoices changed".into());
    }
    let maximum = if deposit {
        minor(order.amount_total)?
    } else {
        open.iter().try_fold(0_i64, |sum, (_, n)| {
            sum.checked_add(minor(*n)?)
                .ok_or("Receipt amount overflow".to_string())
        })?
    };
    let paid = amount.map(minor).transpose()?.unwrap_or(maximum);
    if paid <= 0 || paid > maximum || (sequence == 64 && paid != maximum) {
        return Err("Receipt exceeds the available amount".into());
    }
    let check = |id: u64| {
        let p = ctx
            .db
            .account_payment()
            .id()
            .find(id)
            .filter(|p| {
                p.organization_id == org
                    && p.company_id == company
                    && p.partner_id == order.partner_invoice_id
                    && p.currency_id == order.currency_id
                    && p.state == PaymentState::Paid
                    && !p.reconciled_invoice_ids.is_empty()
                    && (p
                        .reconciled_invoice_ids
                        .iter()
                        .all(|i| order.invoice_ids.contains(i))
                        || applied_combined_receipt(ctx, order, p, decimals))
                    && p.reconciled_bill_ids.is_empty()
            })
            .ok_or("Apply the earlier receipt first")?;
        if reference.is_some() && reference == p.ref_.as_deref().map(str::trim) {
            return Err("Receipt reference already used");
        }
        Ok(())
    };
    for n in 1..sequence {
        let prior = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, company, COLLECTION, &key(order.id, n)?))
            .ok_or("Missing previous payment")?;
        check(prior.result_id)?;
    }
    for id in &order.invoice_ids {
        for n in 1..=64 {
            let k = super::sales_receipts::payment_key(*id, n);
            let Some(prior) = ctx.db.accounting_operation_receipt().id().find(&receipt_id(
                org,
                company,
                "create_payment",
                &k,
            )) else {
                break;
            };
            check(prior.result_id)?;
        }
    }
    Ok(())
}

// Each order spends only its reviewed share. Untouched trailing invoices
// remain in the snapshot but must never become payment links.
fn invoice_allocations(
    balances: &[(String, f64)],
    amount: Option<f64>,
    decimals: u8,
) -> Result<Vec<(u64, i64)>, String> {
    let mut remaining = amount
        .map(|a| pilot_money_minor_units(a, decimals))
        .transpose()?;
    let mut plan = vec![];
    for (invoice, balance) in balances {
        let available = pilot_money_minor_units(*balance, decimals)?;
        if available <= 0 {
            return Err("Invalid invoice balance".into());
        }
        let applied = remaining.unwrap_or(available).min(available);
        if applied > 0 {
            plan.push((number(invoice)?, applied));
            if let Some(left) = &mut remaining {
                *left -= applied;
            }
        }
    }
    if plan.is_empty() || remaining.is_some_and(|left| left != 0) {
        return Err("Receipt exceeds the available amount".into());
    }
    Ok(plan)
}

fn combined_allocations(
    orders: &[Share],
    amount: f64,
    decimals: u8,
) -> Result<Vec<(u64, i64)>, String> {
    let mut total = 0_i64;
    let mut plan = vec![];
    let mut seen = BTreeSet::new();
    for share in orders {
        for (id, paid) in invoice_allocations(&share.balances, share.amount, decimals)? {
            if !seen.insert(id) {
                return Err("Duplicate invoice in combined receipt".into());
            }
            total = total.checked_add(paid).ok_or("Payment amount overflow")?;
            plan.push((id, paid));
        }
    }
    if total <= 0 || total != pilot_money_minor_units(amount, decimals)? {
        return Err("A combined receipt must equal its reviewed shares".into());
    }
    Ok(plan)
}

fn applied_combined_receipt(
    ctx: &ReducerContext,
    order: &SaleOrder,
    p: &AccountPayment,
    decimals: u8,
) -> bool {
    let Some(target) = ctx.db.accounting_operation_receipt().id().find(&receipt_id(
        p.organization_id,
        p.company_id,
        TARGET,
        &p.id.to_string(),
    )) else {
        return false;
    };
    let Ok(Request::Combined { orders, amount, .. }) =
        serde_json::from_str::<Request>(&target.payload_fingerprint)
    else {
        return false;
    };
    amount == p.amount
        && orders.iter().any(|o| o.order_id == order.id.to_string())
        && combined_allocations(&orders, amount, decimals)
            .is_ok_and(|plan| plan.iter().map(|(id, _)| id).eq(&p.reconciled_invoice_ids))
}

/// Recheck the reviewed snapshot after approval and before allocation. The
/// returned amounts align exactly with the requested invoice IDs, in order.
pub(super) fn check_target(
    ctx: &ReducerContext,
    p: &AccountPayment,
    allocation: Option<(&[u64], bool)>,
) -> Result<Option<Vec<i64>>, String> {
    let Some(target) = ctx.db.accounting_operation_receipt().id().find(&receipt_id(
        p.organization_id,
        p.company_id,
        TARGET,
        &p.id.to_string(),
    )) else {
        return Ok(None);
    };
    let order = ctx
        .db
        .sale_order()
        .id()
        .find(target.result_id)
        .filter(|s| {
            s.organization_id == p.organization_id
                && s.company_id == p.company_id
                && s.partner_invoice_id == p.partner_id
                && s.currency_id == p.currency_id
                && matches!(s.state, SaleState::Sale | SaleState::Done)
        })
        .ok_or("Sales payment target changed")?;
    let request: Request =
        serde_json::from_str(&target.payload_fingerprint).map_err(|_| "Invalid payment target")?;
    let (amount, journal_id, date_micros, reference, direction, plan) = match request {
        Request::Collection {
            balances,
            deposit,
            amount,
            journal_id,
            date_micros,
            reference,
            ..
        } => {
            let open = open_invoices(ctx, &order)?;
            if !deposit && open != balances {
                return Err("Reviewed invoices changed".into());
            }
            // A deposit may post before the first invoice exists.
            let plan = if allocation.is_some() {
                let decimals =
                    require_active_currency_id(ctx, order.currency_id, "payment")?.decimal_places;
                invoice_allocations(&open, Some(amount), decimals)?
            } else {
                vec![]
            };
            (
                amount,
                journal_id,
                date_micros,
                reference,
                PaymentType::InBound,
                plan,
            )
        }
        Request::Combined {
            orders,
            amount,
            journal_id,
            date_micros,
            reference,
        } => {
            let (_, plan) =
                combined_targets(ctx, &order, &orders, amount, reference.trim(), Some(p.id))?;
            (
                amount,
                journal_id,
                date_micros,
                reference,
                PaymentType::InBound,
                plan,
            )
        }
        Request::Refund {
            sequence,
            refund_sequence,
            credit_id,
            balance,
            amount,
            journal_id,
            date_micros,
            reference,
        } => {
            let id = number(&credit_id)?;
            let paid = check_refund(
                ctx,
                &order,
                sequence,
                refund_sequence,
                id,
                balance.unwrap_or(amount),
                amount,
                reference.trim(),
                Some(p.id),
            )?;
            (
                amount,
                journal_id,
                date_micros,
                reference,
                PaymentType::OutBound,
                vec![(id, paid)],
            )
        }
        _ => return Err("Wrong receipt type".into()),
    };
    if p.amount != amount
        || p.payment_type != direction
        || p.partner_type != PartnerType::Customer
        || p.journal_id != number(&journal_id)?
        || p.date.to_micros_since_unix_epoch() != date_micros
        || p.ref_.as_deref() != Some(reference.trim())
        || !p.reconciled_invoice_ids.is_empty()
        || !p.reconciled_bill_ids.is_empty()
    {
        return Err("Payment or invoices changed".into());
    }
    if let Some((ids, is_bill)) = allocation {
        if is_bill || ids.is_empty() || !plan.iter().map(|(id, _)| id).eq(ids) {
            return Err("Apply to the reviewed invoices in order".into());
        }
        return Ok(Some(plan.into_iter().map(|(_, paid)| paid).collect()));
    }
    Ok(None)
}

pub(super) fn uses_collections(ctx: &ReducerContext, org: u64, company: u64, order: u64) -> bool {
    ctx.db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id(
            org,
            company,
            COLLECTION,
            &format!("sales-order:{order}:1"),
        ))
        .is_some()
}

pub(super) fn is_bound(ctx: &ReducerContext, p: &AccountPayment) -> bool {
    [TARGET, "sales_payment_target"].iter().any(|kind| {
        ctx.db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(
                p.organization_id,
                p.company_id,
                kind,
                &p.id.to_string(),
            ))
            .is_some()
    })
}

fn settle_bank(
    ctx: &ReducerContext,
    order: &SaleOrder,
    sequence: u32,
    balances: Vec<(String, f64)>,
    line_id: u64,
    amount: f64,
    fingerprint: String,
) -> Result<(), String> {
    let (org, company) = (order.organization_id, order.company_id);
    check_permission(ctx, org, "account_bank_statement_line", "write")?;
    let k = key(order.id, sequence)?;
    let prior = replayed_result(ctx, org, company, COLLECTION, &k, &fingerprint)?;
    let get = || {
        ctx.db
            .account_bank_statement_line()
            .id()
            .find(line_id)
            .filter(|l| {
                l.organization_id == org
                    && l.partner_id == Some(order.partner_invoice_id)
                    && l.amount == amount
                    && amount > 0.0
            })
            .ok_or("Check the customer and bank line amount")
    };
    let line = get()?;
    if let Some(payment) = prior {
        if line.payment_ids != [payment] {
            return Err("Bank payment changed".into());
        }
        if line.is_reconciled {
            return Ok(());
        }
    } else if line.is_reconciled || !line.payment_ids.is_empty() {
        return Err("This bank line already has a settlement".into());
    }
    check_collection(ctx, order, sequence, &balances, Some(amount), false, None)?;
    let mut move_ids = vec![];
    for (id, _) in balances {
        let invoice_id = number(&id)?;
        let mut found = false;
        for row in ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(&invoice_id)
        {
            if row.amount_residual > 0.0
                && is_receivable_or_payable_line_type(row.account_internal_type.as_deref())
            {
                move_ids.push(row.id);
                found = true;
            }
        }
        if !found {
            return Err("Missing receivable line".into());
        }
    }
    reconcile_account_bank_statement_line(
        ctx,
        org,
        company,
        line_id,
        ReconcileAccountBankStatementLineParams {
            move_ids,
            amount_residual: 0.0,
        },
    )?;
    let saved = get()?;
    let [payment] = saved.payment_ids.as_slice() else {
        return Err("Bank payment not confirmed".into());
    };
    if prior.is_none() {
        record_result(
            ctx,
            org,
            company,
            COLLECTION,
            k.clone(),
            fingerprint.clone(),
            "account_payment",
            *payment,
        );
        record_result(
            ctx,
            org,
            company,
            "sales_bank_line",
            k,
            fingerprint,
            "account_bank_statement_line",
            line_id,
        );
    }
    Ok(())
}

/// Native returns can have multiple exchanges. A return created by the
/// reviewed workflow has a single slot shared by chat and the native action.
/// Probe only this order's contiguous return keys, never all company receipts.
pub(crate) fn reviewed_exchange_key(
    ctx: &ReducerContext,
    order: &SaleOrder,
    return_id: u64,
) -> Result<Option<String>, String> {
    let (org, company) = (order.organization_id, order.company_id);
    for sequence in 1..=64 {
        let k = key(order.id, sequence)?;
        let Some(receipt) = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, company, RETURN, &k))
        else {
            break;
        };
        if receipt.result_id == return_id && receipt.result_table == "return_order" {
            if ctx
                .db
                .accounting_operation_receipt()
                .id()
                .find(&receipt_id(org, company, EXCHANGE, &k))
                .is_some()
            {
                return Err("A replacement order already exists for this return".into());
            }
            return Ok(Some(k));
        }
    }
    Ok(None)
}

/// A replacement is a new, priced quotation. The return's credit and any
/// refund remain separate operations against the original paid order.
fn exchange(
    ctx: &ReducerContext,
    order: &SaleOrder,
    review: Exchange,
    fingerprint: String,
) -> Result<(), String> {
    let (org, company) = (order.organization_id, order.company_id);
    check_permission(ctx, org, "sale_order", "create")?;
    check_permission(ctx, org, "stock_picking", "read")?;
    check_permission(ctx, org, "stock_move", "read")?;
    check_permission(ctx, org, "account_move", "read")?;
    let k = key(order.id, review.sequence)?;
    if replayed_result(ctx, org, company, EXCHANGE, &k, &fingerprint)?.is_some() {
        return Ok(());
    }

    let rid = number(&review.return_id)?;
    let transfer = number(&review.picking_id)?;
    let line_id = number(&review.line_id)?;
    let product = number(&review.product_id)?;
    let uom = number(&review.uom_id)?;
    let receipt = ctx
        .db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id(org, company, RETURN, &k))
        .filter(|r| r.result_table == "return_order" && r.result_id == rid)
        .ok_or("Exchange requires the exact reviewed return")?;
    let Request::Return {
        line_id: source,
        quantity,
        ..
    } = serde_json::from_str(&receipt.payload_fingerprint).map_err(|_| "Invalid return receipt")?
    else {
        return Err("Wrong return receipt".into());
    };
    if source != review.line_id
        || quantity != review.quantity
        || quantity <= 0.0
        || review.total <= 0.0
        || review.price_unit <= 0.0
        || order.write_date.to_micros_since_unix_epoch() != review.order_revision
        || order.invoice_ids.is_empty()
        || !open_invoices(ctx, order)?.is_empty()
        || !order.order_line.contains(&line_id)
    {
        return Err("Check the original settled order and returned quantity".into());
    }
    let rma = ctx
        .db
        .return_order()
        .id()
        .find(rid)
        .filter(|r| {
            r.organization_id == org
                && r.company_id == company
                && r.sale_order_id == Some(order.id)
                && r.partner_id == order.partner_id
                && r.state == "received"
                && r.credit_move_id.is_none()
                && r.write_date.to_micros_since_unix_epoch() == review.revision
                && r.picking_id == Some(transfer)
                && r.line_ids.len() == 1
        })
        .ok_or("Receive the matching return before exchanging it, prior to credit")?;
    let line = ctx
        .db
        .sale_order_line()
        .id()
        .find(line_id)
        .filter(|l| {
            l.organization_id == org
                && l.company_id == company
                && l.order_id == order.id
                && l.product_id == product
                && l.product_uom == uom
                && !l.is_service
                && l.discount == 0.0
                && l.price_unit == review.price_unit
                && l.product_uom_qty > 0.0
                && l.qty_invoiced >= quantity
                && (l.price_total * quantity / l.product_uom_qty - review.total).abs() < 1e-8
        })
        .ok_or("The original item or reviewed price changed")?;
    ctx.db
        .return_order_line()
        .id()
        .find(rma.line_ids[0])
        .filter(|l| {
            l.organization_id == org
                && l.company_id == company
                && l.return_order_id == rid
                && l.sale_order_line_id == Some(line.id)
                && l.to_refund
                && l.product_id == product
                && l.product_uom == uom
                && l.product_uom_qty == quantity
                && l.price_unit == review.price_unit
        })
        .ok_or("The returned item changed")?;
    ctx.db
        .stock_picking()
        .id()
        .find(transfer)
        .filter(|p| {
            p.organization_id == org
                && p.company_id == company
                && p.sale_id == Some(order.id)
                && p.is_return
                && p.picking_code.as_deref() == Some("incoming")
                && p.state == "done"
        })
        .ok_or("Incomplete inbound return transfer")?;
    let mut moves = ctx.db.stock_move().move_by_picking().filter(&transfer);
    if moves.next().is_none_or(|m| {
        m.organization_id != org
            || m.company_id != company
            || m.sale_line_id != Some(line.id)
            || m.product_id != product
            || m.product_uom != uom
            || m.state != "done"
            || !m.is_done
            || m.quantity_done != quantity
            || m.product_uom_qty != quantity
    }) || moves.next().is_some()
    {
        return Err("The received stock does not match the return".into());
    }

    let (replacement, reviewed_key) =
        crate::sales::oms_extensions::create_exchange_order_record(ctx, org, company, rid)?;
    if reviewed_key.as_ref() != Some(&k) {
        return Err("The reviewed return sequence changed".into());
    }
    // Pricing and fiscal rules can change since the original order. Abort
    // this transaction if the new quotation differs from the reviewed terms.
    let draft = ctx
        .db
        .sale_order()
        .id()
        .find(replacement)
        .filter(|o| {
            o.state == SaleState::Draft
                && o.origin_so_id == Some(order.id)
                && o.order_line.len() == 1
                && (o.amount_total - review.total).abs() < 1e-8
        })
        .ok_or("Replacement total changed. Review the current pricing")?;
    ctx.db
        .sale_order_line()
        .id()
        .find(draft.order_line[0])
        .filter(|l| l.tax_id == line.tax_id && l.product_variant_id == line.product_variant_id)
        .ok_or("Replacement taxes or product variant changed")?;
    record_result(
        ctx,
        org,
        company,
        EXCHANGE,
        k,
        fingerprint,
        "sale_order",
        replacement,
    );
    Ok(())
}

fn start_return(
    ctx: &ReducerContext,
    order: &SaleOrder,
    sequence: u32,
    line_id: u64,
    quantity: f64,
    reason: String,
    fingerprint: String,
) -> Result<(), String> {
    let (org, company) = (order.organization_id, order.company_id);
    check_permission(ctx, org, "sale_order", "create")?;
    check_permission(ctx, org, "account_move", "read")?;
    let k = key(order.id, sequence)?;
    if replayed_result(ctx, org, company, RETURN, &k, &fingerprint)?.is_some() {
        return Ok(());
    }
    let mut returned = std::collections::BTreeMap::<u64, f64>::new();
    for n in 1..sequence {
        credit_for_return(ctx, order, n)?;
        let prior = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, company, RETURN, &key(order.id, n)?))
            .ok_or("Missing return")?;
        let Request::Return {
            line_id, quantity, ..
        } = serde_json::from_str(&prior.payload_fingerprint).map_err(|_| "Invalid return")?
        else {
            return Err("Wrong return receipt".into());
        };
        *returned.entry(number(&line_id)?).or_default() += quantity;
    }
    if order.invoice_ids.is_empty()
        || order.order_line.iter().any(|id| {
            ctx.db.sale_order_line().id().find(id).is_none_or(|line| {
                line.organization_id != org
                    || line.company_id != company
                    || line.order_id != order.id
                    || (line.qty_invoiced - line.product_uom_qty).abs() > 1e-9
                    || (line.product_type.as_deref() != Some("service")
                        && (line.qty_delivered + returned.get(id).copied().unwrap_or_default()
                            - line.product_uom_qty)
                            .abs()
                            > 1e-9)
            })
        })
        || !open_invoices(ctx, order)?.is_empty()
        || !quantity.is_finite()
        || quantity <= 0.0
        || reason.trim().is_empty()
        || reason.len() > 240
    {
        return Err("Check the settled order, return quantity and reason".into());
    }
    let line = ctx
        .db
        .sale_order_line()
        .id()
        .find(line_id)
        .filter(|l| {
            l.order_id == order.id
                && l.organization_id == org
                && l.company_id == company
                && l.product_type.as_deref() != Some("service")
                && quantity <= l.qty_invoiced
                && quantity <= l.qty_delivered
        })
        .ok_or("Choose a delivered and billed item")?;
    let request_key = format!("reviewed-return:{k}");
    create_return_order(
        ctx,
        org,
        company,
        CreateReturnOrderParams {
            sale_order_id: Some(order.id),
            partner_id: order.partner_id,
            return_reason: Some(reason),
            lines: vec![CreateReturnOrderLineParams {
                sale_order_line_id: Some(line.id),
                product_id: line.product_id,
                product_uom: line.product_uom,
                product_uom_qty: quantity,
                price_unit: line.price_unit,
                to_refund: true,
                lot_id: None,
            }],
            idempotency_key: Some(request_key.clone()),
        },
    )?;
    let result = ctx
        .db
        .return_order_creation()
        .return_order_creation_by_key()
        .filter(&request_key)
        .find(|r| r.organization_id == org && r.company_id == company)
        .ok_or("Missing return receipt")?;
    record_result(
        ctx,
        org,
        company,
        RETURN,
        k,
        fingerprint,
        "return_order",
        result.return_order_id,
    );
    Ok(())
}

fn save_payment(
    ctx: &ReducerContext,
    order: &SaleOrder,
    kind: &str,
    keys: Vec<String>,
    amount: f64,
    journal_id: &str,
    date_micros: i64,
    reference: &str,
    request_json: String,
) -> Result<(), String> {
    let (org, company_id) = (order.organization_id, order.company_id);
    if reference.is_empty() || reference.len() > 120 || date_micros <= 0 {
        return Err("Check the payment date and reference".into());
    }
    let k = keys.first().ok_or("Missing allocation")?;
    let p = CreatePaymentParams {
        idempotency_key: if kind == REFUND {
            format!("reviewed-refund-{k}")
        } else {
            format!("reviewed-{k}")
        },
        company_id,
        payment_type: if kind == REFUND {
            PaymentType::OutBound
        } else {
            PaymentType::InBound
        },
        partner_type: PartnerType::Customer,
        partner_id: order.partner_invoice_id,
        currency_id: order.currency_id,
        amount,
        journal_id: number(journal_id)?,
        date: Some(Timestamp::from_micros_since_unix_epoch(date_micros)),
        ref_: Some(reference.into()),
        memo: None,
    };
    let payment_key = p.idempotency_key.clone();
    let fingerprint = format!("{p:?}");
    super::payments::create_order_payment(ctx, org, p)?;
    let payment = replayed_result(
        ctx,
        org,
        company_id,
        "create_payment",
        &payment_key,
        &fingerprint,
    )?
    .ok_or("Missing payment receipt")?;
    record_result(
        ctx,
        org,
        company_id,
        TARGET,
        payment.to_string(),
        request_json.clone(),
        "sale_order",
        order.id,
    );

    for key in keys {
        record_result(
            ctx,
            org,
            company_id,
            kind,
            key,
            request_json.clone(),
            "account_payment",
            payment,
        );
    }
    Ok(())
}

// The same payment occupies the next receipt position of every order.
fn combined_targets(
    ctx: &ReducerContext,
    order: &SaleOrder,
    orders: &[Share],
    amount: f64,
    reference: &str,
    payment: Option<u64>,
) -> Result<(Vec<String>, Vec<(u64, i64)>), String> {
    if !(2..=12).contains(&orders.len()) || number(&orders[0].order_id)? != order.id {
        return Err("Choose two to twelve orders, current order first".into());
    }
    let (org, company) = (order.organization_id, order.company_id);
    let decimals =
        require_active_currency_id(ctx, order.currency_id, "combined payment")?.decimal_places;
    let mut seen = BTreeSet::new();
    let mut keys = vec![];
    for part in orders {
        let id = number(&part.order_id)?;
        let other = ctx.db.sale_order().id().find(id).filter(|s| {
            seen.insert(id)
                && s.organization_id == org
                && s.company_id == company
                && s.partner_invoice_id == order.partner_invoice_id
                && s.partner_id == order.partner_id
                && s.currency_id == order.currency_id
                && matches!(s.state, SaleState::Sale | SaleState::Done)
        }).ok_or("All orders must be distinct confirmed sales for this customer, company and currency")?;
        let key = key(id, part.sequence)?;
        let saved = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, company, COLLECTION, &key));
        if saved.map(|s| s.result_id) != payment
            || part.balances.is_empty()
            || open_invoices(ctx, &other)? != part.balances
        {
            return Err("Order receipts or outstanding invoices changed".into());
        }
        if payment.is_none() {
            check_collection(
                ctx,
                &other,
                part.sequence,
                &part.balances,
                part.amount,
                false,
                Some(reference),
            )?;
        }
        keys.push(key);
    }
    Ok((keys, combined_allocations(orders, amount, decimals)?))
}

fn credit_for_return(
    ctx: &ReducerContext,
    order: &SaleOrder,
    sequence: u32,
) -> Result<super::journal_entries::AccountMove, String> {
    let receipt = ctx
        .db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id(
            order.organization_id,
            order.company_id,
            RETURN,
            &key(order.id, sequence)?,
        ))
        .ok_or("Missing prior return")?;
    let credit = ctx
        .db
        .return_order()
        .id()
        .find(receipt.result_id)
        .filter(|r| {
            r.organization_id == order.organization_id
                && r.company_id == order.company_id
                && r.sale_order_id == Some(order.id)
                && r.state == "refunded"
        })
        .and_then(|r| r.credit_move_id)
        .ok_or("Finish receiving and crediting the prior return")?;
    ctx.db
        .account_move()
        .id()
        .find(credit)
        .filter(|m| {
            m.organization_id == order.organization_id
                && m.company_id == order.company_id
                && m.sale_order_id == Some(order.id)
                && m.partner_id == Some(order.partner_invoice_id)
                && m.currency_id == order.currency_id
                && m.move_type == MoveType::OutRefund
                && m.state == AccountMoveState::Posted
        })
        .ok_or("Post the matching customer credit note first".into())
}

fn check_refund(
    ctx: &ReducerContext,
    order: &SaleOrder,
    sequence: u32,
    refund_sequence: u32,
    id: u64,
    balance: f64,
    amount: f64,
    reference: &str,
    payment: Option<u64>,
) -> Result<i64, String> {
    let credit = credit_for_return(ctx, order, sequence)?;
    let decimals =
        require_active_currency_id(ctx, order.currency_id, "customer refund")?.decimal_places;
    let minor = |n| pilot_money_minor_units(n, decimals);
    let paid = minor(amount)?;
    let reviewed = minor(balance)?;
    if credit.id != id
        || paid <= 0
        || paid > reviewed
        || minor(credit.amount_residual)? != reviewed
        || (refund_sequence == 64 && paid != reviewed)
        || !open_invoices(ctx, order)?.is_empty()
    {
        return Err("Review the outstanding customer credit on a settled sale".into());
    }
    // Each credit has its own contiguous payment sequence. All refunds on
    // this order share the duplicate-reference and pending-payment guard.
    let (org, company) = (order.organization_id, order.company_id);
    let mut expected = 1;
    let mut remaining = None;
    for n in 1..=64 {
        for ordinal in 1..=64 {
            let k = refund_key(order.id, n, ordinal)?;
            let saved = ctx
                .db
                .accounting_operation_receipt()
                .id()
                .find(&receipt_id(org, company, REFUND, &k));
            if n == sequence && ordinal == refund_sequence {
                if saved.map(|s| s.result_id) != payment {
                    return Err("Refund receipt changed".into());
                }
                break;
            }
            let Some(saved) = saved else { break };
            let Request::Refund {
                credit_id,
                amount,
                balance,
                ..
            } = serde_json::from_str::<Request>(&saved.payload_fingerprint)
                .map_err(|_| "Invalid prior refund")?
            else {
                return Err("Invalid prior refund".into());
            };
            let prior_credit = number(&credit_id)?;
            let prior = ctx
                .db
                .account_payment()
                .id()
                .find(saved.result_id)
                .ok_or("Refund unavailable")?;
            if prior.organization_id != org
                || prior.company_id != company
                || prior.partner_id != order.partner_invoice_id
                || prior.currency_id != order.currency_id
                || prior.partner_type != PartnerType::Customer
                || prior.payment_type != PaymentType::OutBound
                || prior.state != PaymentState::Paid
                || prior.amount != amount
                || prior.ref_.as_deref().map(str::trim) == Some(reference)
                || prior.reconciled_invoice_ids != [prior_credit]
                || !prior.reconciled_bill_ids.is_empty()
            {
                return Err("Use a new reference and complete earlier refunds".into());
            }
            if n == sequence {
                let before = minor(balance.unwrap_or(amount))?;
                if prior_credit != id || remaining.is_some_and(|left| left != before) {
                    return Err("Earlier refund balance changed".into());
                }
                remaining = Some(before - minor(amount)?);
                expected += 1;
            }
        }
    }
    if expected != refund_sequence || remaining.is_some_and(|left| left != reviewed) {
        return Err("Review the refund sequence and credit balance".into());
    }
    Ok(paid)
}

// An outbound customer refund debits the credit note's receivable account.
// Its bank/cash leg still has the opposite sign to an inbound payment.
pub(super) fn refund_account(
    ctx: &ReducerContext,
    p: &AccountPayment,
) -> Result<Option<u64>, String> {
    if p.payment_type != PaymentType::OutBound
        || p.partner_type != PartnerType::Customer
        || !is_bound(ctx, p)
    {
        return Ok(None);
    }
    let target = ctx
        .db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id(
            p.organization_id,
            p.company_id,
            TARGET,
            &p.id.to_string(),
        ))
        .ok_or("Missing refund target")?;
    let Request::Refund { credit_id, .. } =
        serde_json::from_str(&target.payload_fingerprint).map_err(|_| "Invalid refund target")?
    else {
        return Err("Wrong refund target".into());
    };
    let credit = number(&credit_id)?;
    let mut lines = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&credit)
        .filter(|l| {
            l.organization_id == p.organization_id
                && l.company_id == p.company_id
                && l.partner_id == Some(p.partner_id)
                && l.credit > 0.0
                && is_receivable_or_payable_line_type(l.account_internal_type.as_deref())
        });
    let line = lines.next().ok_or("Missing customer credit receivable")?;
    if lines.next().is_some() {
        return Err("Refund needs one receivable account".into());
    }
    Ok(Some(line.account_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combined_receipt_caps_each_order_and_preserves_full_share_default() {
        let orders: Vec<Share> = serde_json::from_str(
            r#"[
            {"orderId":"10","sequence":1,"balances":[["1",0.1],["2",0.2],["3",0.3]],"amount":0.101},
            {"orderId":"11","sequence":1,"balances":[["4",0.2],["5",0.3]]}
        ]"#,
        )
        .unwrap();
        assert_eq!(
            combined_allocations(&orders, 0.601, 3),
            Ok(vec![(1, 100), (2, 1), (4, 200), (5, 300)])
        );
        assert!(combined_allocations(&orders, 0.60, 2).is_err());
        assert!(combined_allocations(&orders, 0.60, 3).is_err());
        assert!(serde_json::from_str::<Share>(
            r#"{"orderId":"10","sequence":1,"balances":[["1",0.1]],"amount":null}"#
        )
        .is_err());
    }

    #[test]
    fn refund_keys_keep_the_original_receipt_for_each_return() {
        assert_eq!(refund_key(19, 2, 1), key(19, 2));
        assert_eq!(refund_key(19, 2, 64), Ok("sales-order:19:2:64".into()));
        for n in [0, 65] {
            assert!(refund_key(19, n, 1).is_err());
            assert!(refund_key(19, 1, n).is_err());
        }
    }
}
