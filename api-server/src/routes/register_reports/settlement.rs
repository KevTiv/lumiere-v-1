//! Only accept a complete, exactly reconciled set of settled hot orders. Archived or
//! ambiguous rows require an operator to enter cash from the till slip instead.
use super::{Register, Scope};
use crate::trusted_context::TrustedOperationContext;
use serde::Deserialize;
use serde_json::Number;
use std::collections::{HashMap, HashSet};
use stdb_auth::{has_resource_field_projection_permission as projected, permission_allowed};

pub(super) const MAX_MINOR: i64 = 9_007_199_254_740_991;

/// ERP amounts arrive as JSON numbers. Reject excess precision instead of rounding
/// binary float arithmetic into a convincing but incorrect variance.
pub(super) fn minor(number: &Number, places: u32) -> Option<i64> {
    minor_text(&number.to_string(), places)
}

pub(super) fn minor_text(text: &str, places: u32) -> Option<i64> {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let fraction = fraction.trim_end_matches('0');
    if places > 6
        || fraction.len() > places as usize
        || !fraction.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let base = whole.parse::<i64>().ok()?.checked_mul(10_i64.pow(places))?;
    let decimal = if fraction.is_empty() {
        0
    } else {
        fraction.parse::<i64>().ok()? * 10_i64.pow(places - fraction.len() as u32)
    };
    let value = base.checked_add(decimal)?;
    (value <= MAX_MINOR).then_some(if text.starts_with('-') { -value } else { value })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Order {
    id: u64,
    state: String,
    amount_paid: Number,
    amount_total: Number,
    amount_return: Number,
    is_partially_paid: bool,
    is_tipped: bool,
    statement_ids: Vec<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payment {
    id: u64,
    order_id: u64,
    payment_method_id: u64,
    amount: Number,
    payment_status: String,
    currency_id: u64,
    is_change: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Method {
    id: u64,
    payment_method_type: String,
    is_cash_count: bool,
    is_card_payment: bool,
}

fn reconcile(
    register: &Register,
    orders: Vec<Order>,
    payments: Vec<Payment>,
    methods: Vec<Method>,
) -> Option<i64> {
    let ids: HashSet<_> = register.order_ids.iter().copied().collect();
    if ids.len() != register.order_count as usize
        || ids.len() != register.order_ids.len()
        || orders.len() != ids.len()
    {
        return None;
    }
    let mut tender = HashMap::new();
    for method in methods {
        if !register.method_ids.contains(&method.id) {
            continue;
        }
        let cash = match method.payment_method_type.as_str() {
            "Cash" if method.is_cash_count && !method.is_card_payment => true,
            "Bank" | "Card" | "DigitalWallet" | "LoyaltyPoints" if !method.is_cash_count => false,
            _ => continue,
        };
        if tender.insert(method.id, cash).is_some() {
            return None;
        }
    }
    let places = register.decimals;
    let mut remaining = HashMap::new();
    let mut expected_payments = HashMap::new();
    for order in orders {
        let total = minor(&order.amount_total, places)?;
        for id in order.statement_ids {
            if expected_payments.insert(id, order.id).is_some() {
                return None;
            }
        }
        if !ids.contains(&order.id)
            || order.state != "Paid"
            || order.is_partially_paid
            || order.is_tipped
            || minor(&order.amount_paid, places)? != total
            || minor(&order.amount_return, places)? != 0
            || remaining.insert(order.id, (total, false)).is_some()
        {
            return None;
        }
    }

    let mut cash = 0_i64;
    for payment in payments {
        if payment.is_change
            || payment.payment_status != "Done"
            || expected_payments.remove(&payment.id) != Some(payment.order_id)
            || payment.currency_id != register.currency_id
        {
            return None;
        }
        let amount = minor(&payment.amount, places)?;
        let (due, present) = remaining.get_mut(&payment.order_id)?;
        if amount != 0 && (amount.signum() != due.signum() || amount.abs() > due.abs()) {
            return None;
        }
        *due -= amount;
        *present = true;
        if *tender.get(&payment.payment_method_id)? {
            cash = cash.checked_add(amount)?;
        }
    }
    (expected_payments.is_empty()
        && remaining.values().all(|v| *v == (0, true))
        && cash.unsigned_abs() <= MAX_MINOR as u64)
        .then_some(cash)
}

pub(super) async fn net_cash(
    ctx: &TrustedOperationContext,
    scope: &Scope,
    register: &Register,
) -> Option<i64> {
    let access = ctx.field_access();
    if !["pos_order", "pos_payment", "pos_payment_method"]
        .iter()
        .all(|resource| permission_allowed(access, resource, "read"))
        || ![
            ("pos-sessions", &["order_ids"][..]),
            ("pos-configs", &["payment_method_ids"]),
            (
                "pos-payment-methods",
                &["payment_method_type", "is_cash_count", "is_card_payment"],
            ),
            (
                "pos_order",
                &[
                    "state",
                    "amount_total",
                    "amount_paid",
                    "amount_return",
                    "is_partially_paid",
                    "is_tipped",
                    "statement_ids",
                ],
            ),
            (
                "pos_payment",
                &[
                    "order_id",
                    "amount",
                    "payment_method_id",
                    "payment_status",
                    "currency_id",
                    "is_change",
                ],
            ),
        ]
        .iter()
        .all(|(resource, fields)| {
            fields
                .iter()
                .all(|field| projected(Some(access), resource, field))
        })
    {
        return None;
    }
    let filter = format!(
        "organization_id = {} AND company_id = {}",
        scope.organization_id, scope.company_id
    );
    let order_sql = format!("SELECT id, state, amount_paid, amount_total, amount_return, is_partially_paid, is_tipped, statement_ids FROM pos_order WHERE {filter} AND session_id = {} AND config_id = {}", register.session_id, scope.config_id);
    let payment_sql = format!("SELECT id, order_id, payment_method_id, amount, payment_status, currency_id, is_change FROM pos_payment WHERE {filter} AND session_id = {}", register.session_id);
    let method_sql = format!("SELECT id, payment_method_type, is_cash_count, is_card_payment FROM pos_payment_method WHERE {filter}");
    let client = ctx.client();
    let (orders, payments, methods) = tokio::try_join!(
        client.query_sql(&order_sql),
        client.query_sql(&payment_sql),
        client.query_sql(&method_sql)
    )
    .ok()?;
    reconcile(
        register,
        super::decode(orders)?,
        super::decode(payments)?,
        super::decode(methods)?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exact_minor_units_only() {
        assert_eq!(minor(json!(123.40).as_number().unwrap(), 2), Some(12340));
        assert_eq!(minor(json!(-1.25).as_number().unwrap(), 2), Some(-125));
        assert_eq!(minor(json!(0.001).as_number().unwrap(), 2), None);
        assert_eq!(minor(json!(2.0).as_number().unwrap(), 0), Some(2));
        assert_eq!(
            minor(json!(9007199254740992_u64).as_number().unwrap(), 0),
            None
        );
    }

    #[test]
    fn complete_payment_ids_and_unambiguous_settlement_required() {
        let till = Register {
            session_id: 1,
            currency_id: 2,
            code: "RWF".into(),
            decimals: 0,
            opening_minor: 50,
            order_count: 2,
            order_ids: vec![1, 2],
            method_ids: vec![3, 4],
            open: true,
            closed: false,
            opener: true,
            net_cash: None,
        };
        let orders = || {
            vec![
                Order {
                    id: 1,
                    state: "Paid".into(),
                    amount_paid: 100.into(),
                    amount_total: 100.into(),
                    amount_return: 0.into(),
                    is_partially_paid: false,
                    is_tipped: false,
                    statement_ids: vec![10, 11],
                },
                Order {
                    id: 2,
                    state: "Paid".into(),
                    amount_paid: (-20).into(),
                    amount_total: (-20).into(),
                    amount_return: 0.into(),
                    is_partially_paid: false,
                    is_tipped: false,
                    statement_ids: vec![12],
                },
            ]
        };
        let methods = || {
            vec![
                Method {
                    id: 3,
                    payment_method_type: "Cash".into(),
                    is_cash_count: true,
                    is_card_payment: false,
                },
                Method {
                    id: 4,
                    payment_method_type: "Card".into(),
                    is_cash_count: false,
                    is_card_payment: true,
                },
            ]
        };
        let payment = |id, order_id, payment_method_id, amount: i32| Payment {
            id,
            order_id,
            payment_method_id,
            amount: amount.into(),
            payment_status: "Done".into(),
            currency_id: 2,
            is_change: false,
        };
        let rows = || {
            vec![
                payment(10, 1, 3, 70),
                payment(11, 1, 4, 30),
                payment(12, 2, 3, -20),
            ]
        };
        assert_eq!(reconcile(&till, orders(), rows(), methods()), Some(50));
        for key in [
            "missing",
            "unknown",
            "changed",
            "cancelled",
            "other currency",
            "overpay",
            "wrong id",
        ] {
            let mut payments = rows();
            match key {
                "missing" => {
                    payments.pop();
                }
                "unknown" => payments[0].payment_method_id = 9,
                "changed" => payments[0].is_change = true,
                "cancelled" => payments[0].payment_status = "Cancelled".into(),
                "other currency" => payments[0].currency_id = 3,
                "overpay" => payments[0].amount = 71.into(),
                _ => payments[0].id = 13,
            }
            assert_eq!(
                reconcile(&till, orders(), payments, methods()),
                None,
                "{key}"
            );
        }
        let mut partial = orders();
        partial.pop();
        assert_eq!(reconcile(&till, partial, rows(), methods()), None);
    }
}
