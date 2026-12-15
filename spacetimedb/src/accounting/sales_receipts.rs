//! Scoped checkpoints for billing a delivery and applying customer receipts.
//! A retry resolves its original record before considering any later balance.
use super::idempotency::{
    accounting_operation_receipt, receipt_id, record_result, replayed_result,
};
use super::journal_entries::{account_move, CreateInvoiceFromSaleOrderParams};
use super::money::pilot_money_minor_units;
use super::payments::{account_payment, AccountPayment, CreatePaymentParams};
use super::relations::require_active_currency_id;
use crate::sales::sales_core::{sale_order_line, SaleOrder};
use crate::types::{AccountMoveState, MoveType, PartnerType, PaymentState, PaymentType};
use serde::Deserialize;
use spacetimedb::ReducerContext;

const BILL: &str = "create_invoice_from_sale_order";
const TARGET: &str = "sales_payment_target";
const LIMIT: usize = 64;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BillingBaseline {
    company_id: String,
    order_id: String,
    invoice_ids: Vec<String>,
    picking_ids: Vec<String>,
    lines: Vec<(String, f64)>,
    quantities: Option<Vec<f64>>,
    basis_points: Option<u16>,
}

pub(super) enum Billing {
    Native,
    Replay,
    New {
        key: String,
        fingerprint: String,
        selection: std::collections::BTreeMap<u64, f64>,
    },
}

impl Billing {
    pub fn check(
        ctx: &ReducerContext,
        order: &SaleOrder,
        params: &CreateInvoiceFromSaleOrderParams,
    ) -> Result<Self, String> {
        let Some(marker) = params
            .metadata
            .as_deref()
            .and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok())
            .and_then(|v| v.get("salesBilling").cloned())
        else {
            return Ok(Self::Native);
        };
        let request: BillingBaseline =
            serde_json::from_value(marker).map_err(|_| "Invalid billing baseline")?;
        if request.order_id != order.id.to_string()
            || request.company_id != order.company_id.to_string()
        {
            return Err("Invoice request belongs to a different order".into());
        }
        let key = format!("sales-order:{}:{}", order.id, request.invoice_ids.len() + 1);
        let fingerprint = format!("{params:?}");
        if let Some(id) = replayed_result(
            ctx,
            order.organization_id,
            order.company_id,
            BILL,
            &key,
            &fingerprint,
        )? {
            if order.invoice_ids.get(request.invoice_ids.len()) != Some(&id) {
                return Err("Invoice receipt no longer matches the order".into());
            }
            return Ok(Self::Replay);
        }
        let ids = |values: &[u64]| values.iter().map(u64::to_string).collect::<Vec<_>>();
        if request.invoice_ids != ids(&order.invoice_ids)
            || request.picking_ids != ids(&order.picking_ids)
            || request.lines.len() != order.order_line.len()
        {
            return Err("Shipments or invoices changed. Review the order again".into());
        }
        if request
            .quantities
            .as_ref()
            .is_some_and(|q| q.len() != request.lines.len())
        {
            return Err("Supply one invoice quantity per order line".into());
        }
        if request
            .basis_points
            .is_some_and(|bp| bp == 0 || bp > 10000 || request.quantities.is_some())
        {
            return Err("Choose a percentage or quantities, not both".into());
        }
        let mut split_total = 0.0;
        let mut selection = std::collections::BTreeMap::new();
        for (index, (&id, (line_id, quantity))) in
            order.order_line.iter().zip(&request.lines).enumerate()
        {
            let line = ctx
                .db
                .sale_order_line()
                .id()
                .find(id)
                .filter(|l| {
                    l.order_id == order.id
                        && l.organization_id == order.organization_id
                        && l.company_id == order.company_id
                })
                .ok_or("Missing sales line")?;
            let due = if order.invoice_policy == "delivery" {
                (line.qty_delivered - line.qty_invoiced).max(0.0)
            } else {
                line.qty_to_invoice
            };
            let selected = if let Some(bp) = request.basis_points {
                let quantity = if bp == 10000 {
                    due
                } else {
                    due * f64::from(bp) / 10000.0
                };
                let subtotal = quantity * line.price_unit * (1.0 - line.discount / 100.0);
                split_total +=
                    subtotal + crate::helpers::calculate_tax(ctx, &line.tax_id, subtotal);
                quantity
            } else {
                request
                    .quantities
                    .as_ref()
                    .map_or(due, |values| values[index])
            };
            if !selected.is_finite()
                || selected < 0.0
                || selected > due
                || selection.insert(id, selected).is_some()
            {
                return Err("Invoice quantity exceeds the reviewed amount".into());
            }
            if id.to_string() != *line_id
                || *quantity != due
                || due < 0.0
                || due + line.qty_invoiced > line.product_uom_qty + 1e-9
            {
                return Err("Invoice quantities changed. Review the delivery again".into());
            }
        }
        if request.basis_points.is_some() {
            let places = super::relations::require_active_currency_id(
                ctx,
                order.currency_id,
                "percentage invoice",
            )?
            .decimal_places;
            if super::money::pilot_money_minor_units(split_total, places)? <= 0 {
                return Err("Percentage must yield a payable amount".into());
            }
        }
        if !selection.values().any(|qty| *qty > 0.0) {
            return Err("Select a positive quantity to invoice".into());
        }
        Ok(Self::New {
            key,
            fingerprint,
            selection,
        })
    }

    pub fn quantity(&self, line_id: u64, due: f64) -> f64 {
        match self {
            Self::New { selection, .. } => selection.get(&line_id).copied().unwrap_or(0.0),
            _ => due,
        }
    }

    pub fn save(self, ctx: &ReducerContext, org: u64, company: u64, id: u64) {
        if let Self::New {
            key, fingerprint, ..
        } = self
        {
            record_result(
                ctx,
                org,
                company,
                BILL,
                key,
                fingerprint,
                "account_move",
                id,
            );
        }
    }
}

pub(super) fn payment_key(id: u64, sequence: usize) -> String {
    if sequence == 1 {
        format!("sales-invoice:{id}")
    } else {
        format!("sales-invoice:{id}:{sequence}")
    }
}

pub(super) struct PaymentTarget {
    invoice_id: u64,
    outstanding: i64,
}

impl PaymentTarget {
    pub fn check(
        ctx: &ReducerContext,
        org: u64,
        p: &CreatePaymentParams,
    ) -> Result<Option<Self>, String> {
        let Some(raw) = p.idempotency_key.strip_prefix("sales-invoice:") else {
            return Ok(None);
        };
        let (id, number) = raw.split_once(':').unwrap_or((raw, "1"));
        let invoice_id = id.parse::<u64>().map_err(|_| "invalid sales invoice key")?;
        let sequence = number
            .parse::<usize>()
            .map_err(|_| "invalid sales receipt sequence")?;
        if !(1..=LIMIT).contains(&sequence)
            || p.idempotency_key != payment_key(invoice_id, sequence)
        {
            return Err("invalid sales receipt sequence".into());
        }
        let reference = p
            .ref_
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .ok_or("Missing payment reference")?;
        let inv = ctx
            .db
            .account_move()
            .id()
            .find(invoice_id)
            .filter(|m| {
                m.organization_id == org
                    && m.company_id == p.company_id
                    && m.move_type == MoveType::OutInvoice
                    && m.state == AccountMoveState::Posted
                    && m.sale_order_id.is_some()
                    && m.partner_id == Some(p.partner_id)
                    && m.currency_id == p.currency_id
                    && p.payment_type == PaymentType::InBound
                    && p.partner_type == PartnerType::Customer
            })
            .ok_or("Select a posted sales invoice for this customer and currency")?;
        if inv
            .sale_order_id
            .is_some_and(|id| super::reviewed_sales::uses_collections(ctx, org, p.company_id, id))
        {
            return Err("Use the order receipt sequence for this invoice".into());
        }
        let currency = require_active_currency_id(ctx, p.currency_id, "payment")?;
        let minor = |v| pilot_money_minor_units(v, currency.decimal_places);
        let outstanding = minor(inv.amount_residual)?;
        let amount = minor(p.amount)?;
        if amount <= 0 || amount > outstanding || (sequence == LIMIT && amount != outstanding) {
            return Err("Receipt must fit the current invoice balance".into());
        }
        let mut expected = minor(inv.amount_total)?;
        for n in 1..sequence {
            let key = receipt_id(
                org,
                p.company_id,
                "create_payment",
                &payment_key(invoice_id, n),
            );
            let prior = ctx
                .db
                .accounting_operation_receipt()
                .id()
                .find(&key)
                .filter(|r| r.result_table == "account_payment")
                .and_then(|r| ctx.db.account_payment().id().find(r.result_id))
                .filter(|r| {
                    r.organization_id == org
                        && r.company_id == p.company_id
                        && r.partner_id == p.partner_id
                        && r.currency_id == p.currency_id
                        && r.state == PaymentState::Paid
                        && r.reconciled_invoice_ids == [invoice_id]
                        && r.reconciled_bill_ids.is_empty()
                })
                .ok_or("Apply the previous receipt first")?;
            if prior.ref_.as_deref().map(str::trim) == Some(reference) {
                return Err("This invoice already has that receipt reference".into());
            }
            expected = expected
                .checked_sub(minor(prior.amount)?)
                .ok_or("Sales payment amount overflow")?;
        }
        if expected != outstanding {
            return Err("Invoice allocations changed. Review in Accounting".into());
        }
        Ok(Some(Self {
            invoice_id,
            outstanding,
        }))
    }

    pub fn save(self, ctx: &ReducerContext, org: u64, company: u64, payment_id: u64) {
        record_result(
            ctx,
            org,
            company,
            TARGET,
            payment_id.to_string(),
            self.outstanding.to_string(),
            "account_move",
            self.invoice_id,
        );
    }
}

// Recheck on posting (also after a workflow wait) and again on allocation.
// Ordinary general-ledger payments have no bound Sales target.
pub(super) fn check_payment_target(
    ctx: &ReducerContext,
    p: &AccountPayment,
    allocation: Option<(&[u64], bool)>,
) -> Result<Option<Vec<i64>>, String> {
    let plan = super::reviewed_sales::check_target(ctx, p, allocation)?;
    let key = receipt_id(p.organization_id, p.company_id, TARGET, &p.id.to_string());
    let Some(target) = ctx.db.accounting_operation_receipt().id().find(&key) else {
        return Ok(plan);
    };
    if allocation.is_some_and(|(ids, bill)| bill || ids != [target.result_id])
        || !p.reconciled_invoice_ids.is_empty()
        || !p.reconciled_bill_ids.is_empty()
    {
        return Err("Apply this Sales payment only once to its original invoice".into());
    }
    let inv = ctx
        .db
        .account_move()
        .id()
        .find(target.result_id)
        .filter(|i| {
            i.organization_id == p.organization_id
                && i.company_id == p.company_id
                && i.partner_id == Some(p.partner_id)
                && i.currency_id == p.currency_id
                && i.state == AccountMoveState::Posted
                && i.move_type == MoveType::OutInvoice
                && i.sale_order_id.is_some()
        })
        .ok_or("Sales invoice is no longer available")?;
    let decimals = require_active_currency_id(ctx, p.currency_id, "payment")?.decimal_places;
    if pilot_money_minor_units(inv.amount_residual, decimals)?.to_string()
        != target.payload_fingerprint
    {
        return Err("The invoice balance changed. Review the payment in Accounting".into());
    }
    Ok(plan)
}
