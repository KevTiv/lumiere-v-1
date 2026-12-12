//! Register orchestration only. The inventory and accounting modules own the
//! transactions and their admission checks. No external payment is initiated.
use super::pos_tenders::{LineAmounts, RegisterMoney, Settlement, Tenders};
use super::{
    cash_method, pos_order, pos_order_line, pos_payment, CreatePosOrderParams, PosConfig, PosOrder,
    RowChange,
};
use serde_json::{json, Value};
use spacetimedb::ReducerContext;

fn marker(value: Option<&str>) -> Option<Value> {
    let details: Value = serde_json::from_str(value?).ok()?;
    (details["posEffects"] == 1).then_some(details)
}

pub(super) fn has_effects(value: Option<&str>) -> bool {
    marker(value).is_some()
}

pub(super) fn integrated_register(config: &PosConfig) -> bool {
    config.module_account && has_effects(config.metadata.as_deref())
}

pub(super) fn is_refund(order: &PosOrder) -> bool {
    marker(order.metadata.as_deref()).is_some_and(|details| details["kind"] == "refund")
}

pub(super) fn require_supported_checkout(
    ctx: &ReducerContext,
    config: &PosConfig,
    params: &CreatePosOrderParams,
    keys: &[String],
) -> Result<(), String> {
    if params.to_invoice || config.module_invoice || config.invoice_journal_id.is_some() {
        return Err("Direct POS posting cannot also issue an invoice".into());
    }
    if keys.len() != 1 || !keys[0].starts_with("pos:post:") {
        return Err("Reload the register to confirm stock and accounting posting".into());
    }
    if params.lines.is_empty()
        || params.lines.iter().any(|line| {
            line.is_reward_line
                || line.reward_id.is_some()
                || line.coupon_id.is_some()
                || line.loyalty_points.is_some()
                || line.discount != 0.0
                || line.price_extra != 0.0
                || !line.attribute_value_ids.is_empty()
                || line.qty.fract() != 0.0
                || line.qty.abs() > 9_007_199_254_740_991.0
        })
    {
        return Err("Integrated POS requires whole quantities at the product list price without rewards or variants".into());
    }
    let mut cash = false;
    for payment in &params.payments {
        if payment.is_tip
            || payment.is_change
            || payment.card_number.is_some()
            || payment.cardholder_name.is_some()
            || payment.card_type.is_some()
        {
            return Err("Only cashier-confirmed tenders without card details are supported".into());
        }
        if cash_method(ctx, config, payment.payment_method_id, true)? {
            if cash {
                return Err("Use one cash drawer per receipt".into());
            }
            cash = true;
        }
    }
    Ok(())
}

pub(super) fn sale_amounts(
    ctx: &ReducerContext,
    config: &PosConfig,
    params: &CreatePosOrderParams,
    money: &RegisterMoney,
) -> Result<(Vec<LineAmounts>, Settlement, f64), String> {
    let mut totals = LineAmounts::default();
    let mut lines = Vec::with_capacity(params.lines.len());
    let mut points = 0.0;
    for line in &params.lines {
        if line.price_extra != 0.0 {
            return Err("Register line surcharges are not supported".into());
        }
        let amounts = money.line(line.price_unit, line.qty, line.discount, line.tax_amount)?;
        totals.add(&amounts)?;
        lines.push(amounts);
        if line.is_reward_line {
            points += line.loyalty_points.unwrap_or(0.0);
        }
    }
    if !points.is_finite() {
        return Err("Invalid POS loyalty points".into());
    }
    let mut tenders = Tenders::default();
    for payment in &params.payments {
        if payment.is_change || payment.is_tip {
            return Err("POS tenders must exclude change and tips".into());
        }
        let cash = cash_method(ctx, config, payment.payment_method_id, true)?;
        tenders.add(money.units(payment.amount)?, cash)?;
    }
    Ok((lines, tenders.settle(totals.total()?)?, points))
}

/// The receipt carries only the quantities and economics needed for returns.
/// The reducer always validates against the authoritative rows again.
fn receipt_details(
    ctx: &ReducerContext,
    config: &PosConfig,
    order: &PosOrder,
    original: Option<&PosOrder>,
    money: &RegisterMoney,
    moved: bool,
) -> Result<String, String> {
    let mut items = Vec::with_capacity(order.lines.len());
    for id in &order.lines {
        let line = ctx
            .db
            .pos_order_line()
            .id()
            .find(id)
            .filter(|line| {
                line.order_id == order.id && line.organization_id == order.organization_id
            })
            .ok_or("Missing POS receipt line")?;
        items.push(json!({
            "id": id.to_string(),
            "productId": line.product_id.to_string(),
            "uomId": line.product_uom_id.to_string(),
            "priceUnit": line.price_unit,
            "taxIds": line.tax_ids.iter().map(u64::to_string).collect::<Vec<_>>(),
            "quantity": line.qty as i64,
            "grossMinor": money.units(line.price_subtotal_incl)?,
            "taxMinor": money.units(line.tax_amount)?,
            "originalLineId": line.refunded_orderline_id.map(|id| id.to_string()),
        }));
    }
    let mut payments = Vec::with_capacity(order.statement_ids.len());
    for id in &order.statement_ids {
        let payment = ctx
            .db
            .pos_payment()
            .id()
            .find(id)
            .filter(|payment| {
                payment.order_id == order.id
                    && payment.organization_id == order.organization_id
                    && payment.company_id == config.company_id
            })
            .ok_or("Missing POS receipt payment")?;
        let mut amount = money.units(payment.amount)?;
        if cash_method(ctx, config, payment.payment_method_id, false)? {
            amount -= money.units(order.amount_return)?;
        }
        payments
            .push(json!({"methodId": payment.payment_method_id.to_string(), "netMinor": amount}));
    }
    Ok(json!({
        "posEffects": 1,
        "kind": if original.is_some() { "refund" } else { "sale" },
        "originalOrderId": original.map(|sale| sale.id.to_string()),
        "stock": match (moved, original.is_some()) {
            (false, _) => "not_required",
            (true, false) => "delivered",
            (true, true) => "restocked",
        },
        "currencyId": config.currency_id.to_string(),
        "decimals": money.0,
        "items": items,
        "payments": payments,
    })
    .to_string())
}

pub(super) fn post(
    ctx: &ReducerContext,
    config: &PosConfig,
    order: &PosOrder,
    original: Option<&PosOrder>,
    money: &RegisterMoney,
) -> Result<Vec<RowChange>, String> {
    let stock =
        crate::inventory::pos_fulfillment::fulfill_paid_order(ctx, config, order, original)?;
    let entry = crate::accounting::pos_posting::post_paid_order(
        ctx,
        config,
        order,
        original,
        &stock.cost_by_product,
    )?;
    let details = receipt_details(
        ctx,
        config,
        order,
        original,
        money,
        stock.picking_id.is_some(),
    )?;
    ctx.db.pos_order().id().update(PosOrder {
        account_move: Some(entry),
        picking_id: stock.picking_id,
        metadata: Some(details),
        ..order.clone()
    });
    Ok(stock.changes)
}
