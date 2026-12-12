//! Refunds use the original receipt's immutable line and payment snapshots.
//! Validation runs inside the same transaction that writes the negative order.
use std::collections::{BTreeMap, BTreeSet};

use spacetimedb::ReducerContext;

use super::pos_tenders::{checkout_keys, LineAmounts, RegisterMoney, Settlement, Tenders};
use super::{
    cash_method, pos_order, pos_order_line, pos_payment, pos_session, CreatePosOrderParams,
    PosConfig, PosOrder, PosOrderLine,
};
use crate::accounting::idempotency::{accounting_operation_receipt, receipt_id};
use crate::accounting::journal_entries::account_move;
use crate::helpers::check_permission;
use crate::inventory::stock::stock_picking;
use crate::types::{AccountMoveState, PaymentStatus, PosOrderState};

fn in_refund_window(sold_at: i64, eligible_at: Option<i64>, now: i64) -> bool {
    sold_at <= now && eligible_at.is_some_and(|end| now < end)
}

fn whole_units(qty: f64) -> Result<i64, String> {
    if qty <= 0.0 || qty > 9_007_199_254_740_991.0 || qty.fract() != 0.0 {
        return Err("Refund quantities must be positive whole units".into());
    }
    Ok(qty as i64)
}

/// Round cumulative gross and tax independently. Returning the last unit
/// always exhausts the original amounts, regardless of earlier split sizes.
fn allocate(
    sold: i64,
    returned: &mut i64,
    requested: i64,
    gross: i64,
    tax: i64,
) -> Result<(i64, i64), String> {
    if sold <= 0 || *returned < 0 || requested <= 0 || requested > sold - *returned {
        return Err("Refund exceeds the remaining quantity on the original line".into());
    }
    if gross <= 0 || !(0..=gross).contains(&tax) {
        return Err("Invalid original POS line amounts".into());
    }
    let share = |amount: i64| {
        let rounded = |qty: i64| {
            ((i128::from(amount) * i128::from(qty) + i128::from(sold / 2)) / i128::from(sold))
                as i64
        };
        rounded(*returned + requested) - rounded(*returned)
    };
    let (gross, tax) = (share(gross), share(tax));
    if gross <= 0 || tax > gross {
        return Err("Return more units to obtain a valid refund at currency precision".into());
    }
    *returned += requested;
    Ok((gross, tax))
}

type Balances = BTreeMap<u64, i64>;

fn deduct(balances: &mut Balances, method_id: u64, amount: i64) -> Result<(), String> {
    let remaining = balances
        .get_mut(&method_id)
        .ok_or("Refund must use an original payment method")?;
    if amount <= 0 || amount > *remaining {
        return Err("Refund exceeds the remaining amount on this payment method".into());
    }
    *remaining -= amount;
    Ok(())
}

fn require_posted(
    ctx: &ReducerContext,
    config: &PosConfig,
    order: &PosOrder,
    money: &RegisterMoney,
    original_id: Option<u64>,
) -> Result<(), String> {
    let refund = original_id.is_some();
    if order.organization_id != config.organization_id
        || order.company_id != config.company_id
        || order.config_id != config.id
        || order.location_id != config.stock_location_id
        || !matches!(order.state, PosOrderState::Paid | PosOrderState::Done)
        || order.is_partially_paid
        || order.to_invoice
        || order.is_tipped
        || order.loyalty_points != 0.0
        || order.amount_discount != 0.0
        || order.amount_delivery != 0.0
    {
        return Err("Receipt is ineligible for a POS refund on this register".into());
    }
    // Previous refund lines must still be hot. An original receipt that was
    // rehydrated after its retention window cannot reopen that window.
    if !in_refund_window(
        order.date_order.to_micros_since_unix_epoch(),
        order
            .cold_eligible_at
            .map(|time| time.to_micros_since_unix_epoch()),
        ctx.timestamp.to_micros_since_unix_epoch(),
    ) || order.cold_eligible_at != Some(order.date_order + super::POS_ORDER_HOT_RETENTION)
    {
        return Err("Refunds require a receipt within its original 30-day window".into());
    }
    let metadata: serde_json::Value =
        serde_json::from_str(order.metadata.as_deref().unwrap_or_default())
            .map_err(|_| "Missing POS posting details")?;
    if metadata["posEffects"] != 1
        || metadata["kind"] != if refund { "refund" } else { "sale" }
        || metadata["currencyId"] != config.currency_id.to_string()
        || metadata["decimals"] != money.0
        || metadata["originalOrderId"] != serde_json::json!(original_id.map(|id| id.to_string()))
    {
        return Err("POS receipt lacks a matching integrated posting".into());
    }
    let session = ctx
        .db
        .pos_session()
        .id()
        .find(&order.session_id)
        .filter(|s| s.organization_id == config.organization_id && s.config_id == config.id)
        .ok_or("Missing original POS session")?;
    if !session.order_ids.contains(&order.id) {
        return Err("Original receipt is missing from its session".into());
    }
    order
        .account_move
        .and_then(|id| ctx.db.account_move().id().find(&id))
        .filter(|entry| {
            entry.organization_id == config.organization_id
                && entry.company_id == config.company_id
                && entry.currency_id == config.currency_id
                && entry.state == AccountMoveState::Posted
        })
        .ok_or("Receipt requires a posted journal entry in the register currency")?;
    match (metadata["stock"].as_str(), order.picking_id) {
        (Some("not_required"), None) => {}
        (Some(status), Some(id)) if status == if refund { "restocked" } else { "delivered" } => {
            let origin = format!("POS/{}", order.id);
            ctx.db
                .stock_picking()
                .id()
                .find(&id)
                .filter(|p| {
                    p.organization_id == config.organization_id
                        && p.company_id == config.company_id
                        && p.is_return == refund
                        && p.state.eq_ignore_ascii_case("done")
                        && p.origin.as_ref() == Some(&origin)
                })
                .ok_or("Receipt lacks its completed stock transfer")?;
        }
        _ => return Err("Receipt has an unresolved stock transfer".into()),
    }
    Ok(())
}

/// Credit only net receipts. Change already left the drawer during the sale.
fn apply_payments(
    ctx: &ReducerContext,
    config: &PosConfig,
    money: &RegisterMoney,
    order: &PosOrder,
    balances: &mut Balances,
    refund: bool,
) -> Result<(), String> {
    let direction = if refund { -1 } else { 1 };
    let mut tender = Tenders::default();
    let mut cash_method_id = None;
    let mut references = Vec::new();
    for id in &order.statement_ids {
        let p = ctx
            .db
            .pos_payment()
            .id()
            .find(id)
            .filter(|p| {
                p.order_id == order.id
                    && p.session_id == order.session_id
                    && p.organization_id == config.organization_id
                    && p.company_id == config.company_id
                    && p.currency_id == config.currency_id
                    && p.payment_status == PaymentStatus::Done
                    && !p.is_change
            })
            .ok_or("Missing or unresolved payment on POS receipt")?;
        references.push((p.payment_method_id, p.transaction_id));
        let amount = direction * money.units(p.amount)?;
        let cash = cash_method(ctx, config, p.payment_method_id, false)?;
        if cash && cash_method_id.replace(p.payment_method_id).is_some() {
            return Err("Cannot attribute change to multiple cash methods".into());
        }
        tender.add(amount, cash)?;
        if refund {
            deduct(balances, p.payment_method_id, amount)?;
        } else {
            balances.insert(p.payment_method_id, amount);
        }
    }
    let keys = checkout_keys(
        references
            .iter()
            .map(|(method, key)| (*method, key.as_deref())),
    )?;
    let key = keys
        .first()
        .filter(|key| key.starts_with("pos:") && Some(*key) == order.pos_reference.as_ref())
        .ok_or("Refunds require a keyed original POS receipt")?;
    let receipt_id = receipt_id(
        config.organization_id,
        config.company_id,
        "create_pos_order",
        key,
    );
    ctx.db
        .accounting_operation_receipt()
        .id()
        .find(&receipt_id)
        .filter(|receipt| {
            receipt.result_table == "pos_order"
                && receipt.result_id == order.id
                && receipt.created_by == order.user_id
                && receipt.idempotency_key == *key
        })
        .ok_or("Missing original POS checkout confirmation")?;
    let settlement = tender.settle(direction * money.units(order.amount_total)?)?;
    if settlement.paid != direction * money.units(order.amount_paid)?
        || settlement.change != money.units(order.amount_return)?
    {
        return Err("POS receipt does not reconcile with its payments".into());
    }
    if settlement.change > 0 {
        if refund {
            return Err("Prior refund includes unexpected change".into());
        }
        deduct(
            balances,
            cash_method_id.ok_or("Missing original cash tender")?,
            settlement.change,
        )?;
    }
    Ok(())
}

struct SoldLine {
    source: PosOrderLine,
    returned: i64,
}

impl SoldLine {
    fn allocate(&mut self, money: &RegisterMoney, qty: f64) -> Result<LineAmounts, String> {
        let (gross, tax) = allocate(
            whole_units(self.source.qty)?,
            &mut self.returned,
            whole_units(-qty)?,
            money.units(self.source.price_subtotal_incl)?,
            money.units(self.source.tax_amount)?,
        )?;
        Ok(LineAmounts {
            subtotal: tax - gross,
            tax: -tax,
            discount: 0,
        })
    }
}

/// Read previous negative receipts through their original line IDs. Checking
/// every line in the original order also accounts for shared payment budgets.
fn remaining_balances(
    ctx: &ReducerContext,
    config: &PosConfig,
    money: &RegisterMoney,
    sale: &PosOrder,
    sold: &mut BTreeMap<u64, SoldLine>,
) -> Result<Balances, String> {
    let mut balances = Balances::new();
    apply_payments(ctx, config, money, sale, &mut balances, false)?;
    let mut prior = BTreeMap::<u64, Vec<PosOrderLine>>::new();
    for line in ctx
        .db
        .pos_order_line()
        .pos_line_by_organization()
        .filter(config.organization_id)
    {
        if line
            .refunded_orderline_id
            .is_some_and(|id| sold.contains_key(&id))
        {
            prior.entry(line.order_id).or_default().push(line);
        }
    }
    for (id, lines) in prior {
        let order = ctx
            .db
            .pos_order()
            .id()
            .find(&id)
            .ok_or("Missing prior POS refund")?;
        require_posted(ctx, config, &order, money, Some(sale.id))?;
        if order.partner_id != sale.partner_id || order.date_order < sale.date_order {
            return Err("Prior POS refund does not match the original sale".into());
        }
        let mut seen = BTreeSet::new();
        let mut total = LineAmounts::default();
        for line in lines {
            let source_id = line
                .refunded_orderline_id
                .ok_or("Missing original POS line")?;
            let sold = sold
                .get_mut(&source_id)
                .ok_or("Unknown original POS line")?;
            let amounts = sold.allocate(money, line.qty)?;
            if !seen.insert(source_id)
                || !order.lines.contains(&line.id)
                || line.product_id != sold.source.product_id
                || line.product_uom_id != sold.source.product_uom_id
                || line.price_unit != sold.source.price_unit
                || line.tax_ids != sold.source.tax_ids
                || money.units(line.price_subtotal)? != amounts.subtotal
                || money.units(line.price_subtotal_incl)? != amounts.total()?
                || money.units(line.tax_amount)? != amounts.tax
            {
                return Err("Prior POS refund does not match the original receipt".into());
            }
            total.add(&amounts)?;
        }
        if seen.len() != order.lines.len()
            || total.total()? != money.units(order.amount_total)?
            || total.tax != money.units(order.amount_tax)?
        {
            return Err("Prior POS refund amounts do not reconcile".into());
        }
        apply_payments(ctx, config, money, &order, &mut balances, true)?;
    }
    Ok(balances)
}

pub(super) fn validate_refund(
    ctx: &ReducerContext,
    config: &PosConfig,
    params: &CreatePosOrderParams,
    money: &RegisterMoney,
) -> Result<(Vec<LineAmounts>, Settlement, PosOrder), String> {
    // The enclosing create_pos_order reducer also checks create access and session ownership.
    check_permission(ctx, config.organization_id, "pos_order", "write")?;
    if !super::integrated_register(config) {
        return Err("Refunds require an integrated POS register".into());
    }
    let keys = checkout_keys(
        params
            .payments
            .iter()
            .map(|p| (p.payment_method_id, p.transaction_id.as_deref())),
    )?;
    if params.to_invoice || !keys.first().is_some_and(|key| key.starts_with("pos:")) {
        return Err("A POS refund requires a checkout key and cannot be invoiced".into());
    }
    let sale = params
        .lines
        .first()
        .and_then(|line| line.refunded_orderline_id)
        .and_then(|id| ctx.db.pos_order_line().id().find(&id))
        .and_then(|line| ctx.db.pos_order().id().find(&line.order_id))
        .ok_or("Select an original sale line to refund")?;
    require_posted(ctx, config, &sale, money, None)?;
    if sale.partner_id != params.partner_id {
        return Err("The refund partner must match the sale".into());
    }

    let mut sold = BTreeMap::new();
    let mut total = LineAmounts::default();
    for id in &sale.lines {
        let source = ctx
            .db
            .pos_order_line()
            .id()
            .find(id)
            .filter(|line| {
                line.order_id == sale.id && line.organization_id == config.organization_id
            })
            .ok_or("Missing original POS line")?;
        if sold.contains_key(id)
            || source.refunded_orderline_id.is_some()
            || source.refunded_qty != 0.0
            || source.is_reward_line
            || source.reward_id.is_some()
            || source.coupon_id.is_some()
            || source.discount != 0.0
            || source.price_extra != 0.0
        {
            return Err("Original POS line cannot be refunded".into());
        }
        let amounts = LineAmounts {
            subtotal: money.units(source.price_subtotal)?,
            tax: money.units(source.tax_amount)?,
            discount: 0,
        };
        if amounts.total()? != money.units(source.price_subtotal_incl)? {
            return Err("Original POS line totals do not reconcile".into());
        }
        total.add(&amounts)?;
        sold.insert(
            *id,
            SoldLine {
                source,
                returned: 0,
            },
        );
    }
    if total.total()? != money.units(sale.amount_total)?
        || total.tax != money.units(sale.amount_tax)?
    {
        return Err("Original POS receipt totals do not reconcile".into());
    }
    let mut balances = remaining_balances(ctx, config, money, &sale, &mut sold)?;
    let mut seen = BTreeSet::new();
    let mut amounts = Vec::new();
    let mut due = LineAmounts::default();
    for line in &params.lines {
        let id = line
            .refunded_orderline_id
            .ok_or("Cannot mix sales and refunds")?;
        let sold = sold
            .get_mut(&id)
            .ok_or("Refund lines must belong to one original receipt")?;
        let source = &sold.source;
        if !seen.insert(id)
            || line.product_id != source.product_id
            || line.uom_id != source.product_uom_id
            || line.price_unit != source.price_unit
            || line.tax_ids != source.tax_ids
            || line.attribute_value_ids != source.attribute_value_ids
            || line.discount != 0.0
            || line.price_extra != 0.0
            || line.is_reward_line
            || line.reward_id.is_some()
            || line.coupon_id.is_some()
            || line.loyalty_points.is_some()
        {
            return Err("Duplicate or altered original POS line".into());
        }
        let allocation = sold.allocate(money, line.qty)?;
        if money.units(line.tax_amount)? != allocation.tax {
            return Err("Refund tax does not match the original receipt".into());
        }
        due.add(&allocation)?;
        amounts.push(allocation);
    }
    let mut tenders = Tenders::default();
    for payment in &params.payments {
        if payment.is_change || payment.is_tip {
            return Err("Refunds cannot include tips or change".into());
        }
        let amount = -money.units(payment.amount)?;
        let cash = cash_method(ctx, config, payment.payment_method_id, true)?;
        deduct(&mut balances, payment.payment_method_id, amount)?;
        tenders.add(amount, cash)?;
    }
    let settlement = tenders.settle(-due.total()?)?;
    if settlement.change != 0 {
        return Err("Refund tenders must equal the exact refund total".into());
    }
    Ok((
        amounts,
        Settlement {
            paid: -settlement.paid,
            change: 0,
            drawer: -settlement.drawer,
        },
        sale,
    ))
}

#[cfg(feature = "dev-module")]
pub(crate) fn assert_refund_validation(
    ctx: &ReducerContext,
    config: &PosConfig,
    params: &CreatePosOrderParams,
) -> Result<(), String> {
    let money = super::register_money(ctx, config, true)?;
    validate_refund(ctx, config, params, &money)?;
    let source_id = params.lines[0]
        .refunded_orderline_id
        .ok_or("Missing source line")?;
    let sold = ctx
        .db
        .pos_order_line()
        .id()
        .find(&source_id)
        .ok_or("Missing source line")?
        .qty;
    for change in 0..5 {
        let mut invalid = params.clone();
        match change {
            0 => invalid.lines.push(invalid.lines[0].clone()),
            1 => invalid.lines[0].qty = -(sold + 1.0),
            2 => invalid.lines[0].price_unit += 1.0,
            3 => invalid.lines[0].tax_amount -= 1.0,
            _ => invalid.payments[0].amount -= 1.0,
        }
        if validate_refund(ctx, config, &invalid, &money).is_ok() {
            return Err(format!(
                "Invalid POS refund variant {change} unexpectedly passed"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archived_or_future_receipts_are_ineligible() {
        assert!(in_refund_window(10, Some(40), 10));
        assert!(in_refund_window(10, Some(40), 39));
        assert!(!in_refund_window(10, Some(40), 9));
        assert!(!in_refund_window(10, Some(40), 40));
        assert!(!in_refund_window(10, Some(40), 41));
        assert!(!in_refund_window(10, None, 12));
    }

    #[test]
    fn splits_exhaust_the_original_receipt_without_rounding_drift() {
        let mut returned = 0;
        assert_eq!(allocate(3, &mut returned, 1, 1000, 101), Ok((333, 34)));
        assert_eq!(allocate(3, &mut returned, 1, 1000, 101), Ok((334, 33)));
        assert_eq!(allocate(3, &mut returned, 1, 1000, 101), Ok((333, 34)));
        assert!(allocate(3, &mut returned, 1, 1000, 101).is_err());
    }

    #[test]
    fn rounded_partial_refund_and_final_residual_use_exact_integers() {
        let mut returned = 0;
        assert_eq!(allocate(2, &mut returned, 1, 101, 5), Ok((51, 3)));
        assert_eq!(allocate(2, &mut returned, 1, 101, 5), Ok((50, 2)));
        let mut returned = 0;
        assert_eq!(
            allocate(5, &mut returned, 3, 10_000, 1_525),
            Ok((6_000, 915))
        );
        assert!(allocate(5, &mut returned, 3, 10_000, 1_525).is_err());
        assert_eq!(
            allocate(5, &mut returned, 2, 10_000, 1_525),
            Ok((4_000, 610))
        );
    }

    #[test]
    fn invalid_quantities_and_impossible_tax_are_rejected() {
        assert_eq!(whole_units(3.0), Ok(3));
        for qty in [0.0, -1.0, 0.5, f64::NAN, f64::INFINITY] {
            assert!(whole_units(qty).is_err());
        }
        let mut returned = 0;
        assert!(allocate(2, &mut returned, 1, 1, 2).is_err());
        assert!(allocate(2, &mut returned, 0, 100, 2).is_err());
        assert_eq!(returned, 0);
    }

    #[test]
    fn cumulative_tenders_respect_net_cash_and_wallet_limits() {
        let mut balances = Balances::from([(1, 14_000), (2, 18_000)]);
        deduct(&mut balances, 1, 2_000).unwrap(); // change
        deduct(&mut balances, 2, 18_000).unwrap();
        assert!(deduct(&mut balances, 2, 1).is_err());
        assert!(deduct(&mut balances, 3, 1).is_err());
        assert!(deduct(&mut balances, 1, 12_001).is_err());
        assert!(deduct(&mut balances, 1, -1).is_err());
        deduct(&mut balances, 1, 12_000).unwrap();
        assert_eq!(balances, Balances::from([(1, 0), (2, 0)]));
    }
}
