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
    create_return_order, return_order_creation, CreateReturnOrderLineParams,
    CreateReturnOrderParams,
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
            if reference.is_empty() || reference.len() > 120 || date_micros <= 0 {
                return Err("Check the receipt date and reference".into());
            }
            check_collection(
                ctx,
                &order,
                sequence,
                &balances,
                amount,
                deposit,
                Some(reference),
            )?;
            let p = CreatePaymentParams {
                idempotency_key: format!("reviewed-{k}"),
                company_id,
                payment_type: PaymentType::InBound,
                partner_type: PartnerType::Customer,
                partner_id: order.partner_invoice_id,
                currency_id: order.currency_id,
                amount,
                journal_id: number(&journal_id)?,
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
            record_result(
                ctx,
                org,
                company_id,
                COLLECTION,
                k,
                request_json,
                "account_payment",
                payment,
            );
            Ok(())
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
    amount: f64,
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
        minor(open.iter().map(|(_, n)| n).sum())?
    };
    if minor(amount)? <= 0
        || minor(amount)? > maximum
        || (sequence == 64 && minor(amount)? != maximum)
    {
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
                    && p.reconciled_invoice_ids
                        .iter()
                        .all(|i| order.invoice_ids.contains(i))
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

/// A deposit is unallocated until enough posted receivables exist. Apply
/// each receipt once, oldest open invoice first, including a partial last one.
pub(super) fn check_target(
    ctx: &ReducerContext,
    p: &AccountPayment,
    allocation: Option<(&[u64], bool)>,
) -> Result<(), String> {
    let Some(target) = ctx.db.accounting_operation_receipt().id().find(&receipt_id(
        p.organization_id,
        p.company_id,
        TARGET,
        &p.id.to_string(),
    )) else {
        return Ok(());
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
    let Request::Collection {
        balances,
        deposit,
        amount,
        journal_id,
        date_micros,
        reference,
        ..
    } = serde_json::from_str(&target.payload_fingerprint).map_err(|_| "Invalid payment target")?
    else {
        return Err("Wrong receipt type".into());
    };
    let open = open_invoices(ctx, &order)?;
    if (!deposit && open != balances)
        || p.amount != amount
        || p.payment_type != PaymentType::InBound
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
        let decimals =
            require_active_currency_id(ctx, order.currency_id, "payment")?.decimal_places;
        let mut remaining = pilot_money_minor_units(p.amount, decimals)?;
        let mut wanted = Vec::new();
        for (id, balance) in &open {
            if remaining <= 0 {
                break;
            }
            wanted.push(number(id)?);
            remaining -= pilot_money_minor_units(*balance, decimals)?;
        }
        if is_bill || remaining > 0 || ids != wanted || ids.is_empty() {
            return Err("Apply to the reviewed invoices in order".into());
        }
    }
    Ok(())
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
    check_collection(ctx, order, sequence, &balances, amount, false, None)?;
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
    if sequence != 1
        || order.invoice_ids.is_empty()
        || order.order_line.iter().any(|id| {
            ctx.db.sale_order_line().id().find(id).is_none_or(|line| {
                line.organization_id != org
                    || line.company_id != company
                    || line.order_id != order.id
                    || (line.qty_invoiced - line.product_uom_qty).abs() > 1e-9
                    || (line.product_type.as_deref() != Some("service")
                        && (line.qty_delivered - line.product_uom_qty).abs() > 1e-9)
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
