//! Preflight the same mapped fields the native reducer will check at commit.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};
use stdb_auth::company_ids_equality_or_clause;

use crate::{error::ApiError, query_exec::row_u64, trusted_context::TrustedOperationContext};

use super::{changed, digest, key_digest, BoundRow};

fn field<'a>(row: &'a Value, camel: &str, snake: &str) -> &'a Value {
    row.get(camel)
        .or_else(|| row.get(snake))
        .unwrap_or(&Value::Null)
}

fn option(value: &Value) -> &Value {
    if value.get("none").is_some() || value.get("None").is_some() {
        return &Value::Null;
    }
    value
        .get("some")
        .or_else(|| value.get("Some"))
        .map(|inner| {
            inner
                .as_array()
                .and_then(|values| values.first())
                .unwrap_or(inner)
        })
        .unwrap_or(value)
}

fn micros(value: &Value) -> Value {
    let value = option(value);
    let raw = value
        .get("microsSinceUnixEpoch")
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(value);
    raw.as_i64()
        .or_else(|| raw.as_str()?.parse().ok())
        .map(|value| json!(value.to_string()))
        .unwrap_or(Value::Null)
}

fn order_field(row: &Value, key: &str) -> Value {
    let (camel, snake) = match key {
        "name" => ("reference", "reference"),
        "origin" => ("origin", "origin"),
        "client_order_ref" => ("clientOrderRef", "client_order_ref"),
        "note" => ("note", "note"),
        "date_order" => return micros(field(row, "dateOrder", "date_order")),
        "validity_date" => return micros(field(row, "validityDate", "validity_date")),
        "partner_id" => ("partnerId", "partner_id"),
        "currency_id" => ("currencyId", "currency_id"),
        "pricelist_id" => ("pricelistId", "pricelist_id"),
        "warehouse_id" => ("warehouseId", "warehouse_id"),
        "payment_term_id" => ("paymentTermId", "payment_term_id"),
        _ => return Value::Null,
    };
    let value = option(field(row, camel, snake));
    if key.ends_with("_id") {
        return value
            .as_u64()
            .map(|id| json!(id.to_string()))
            .unwrap_or(value.clone());
    }
    value.clone()
}

fn timestamp(value: &str) -> Option<String> {
    value
        .parse::<i64>()
        .ok()
        .or_else(|| {
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
                .map(|date| date.and_utc().timestamp_micros())
        })
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(value)
                .ok()
                .map(|date| date.timestamp_micros())
        })
        .map(|value| value.to_string())
}

fn agrees_with_erp(key: &str, proposed: &str, erp: &Value) -> bool {
    let trimmed = proposed.trim();
    if trimmed.is_empty() {
        return erp.is_null();
    }
    if matches!(key, "date_order" | "validity_date") {
        return timestamp(trimmed)
            .as_deref()
            .is_some_and(|value| erp == value);
    }
    if key.starts_with("custom:") {
        return match erp {
            Value::String(value) => value == proposed || value == trimmed,
            Value::Bool(value) => match trimmed.to_ascii_lowercase().as_str() {
                "1" | "true" => *value,
                "0" | "false" => !value,
                _ => false,
            },
            Value::Number(number) => trimmed
                .parse::<serde_json::Number>()
                .is_ok_and(|value| value == *number),
            _ => false,
        };
    }
    erp == trimmed
}

fn contains_values(row: &Value, camel: &str, snake: &str) -> bool {
    option(field(row, camel, snake))
        .as_array()
        .is_some_and(|items| !items.is_empty())
}

fn can_edit(row: &Value, key: &str) -> bool {
    field(row, "state", "state")
        .as_str()
        .is_some_and(|tag| tag.eq_ignore_ascii_case("Draft"))
        && field(row, "isLocked", "is_locked").as_bool() == Some(false)
        && !contains_values(row, "invoiceIds", "invoice_ids")
        && !contains_values(row, "pickingIds", "picking_ids")
        && (key != "date_order" || !contains_values(row, "orderLine", "order_line"))
}

type ValuesByOrder = BTreeMap<u64, BTreeMap<String, Value>>;

async fn live_orders(
    context: &TrustedOperationContext,
    company: u64,
    ids: &[u64],
    custom: bool,
) -> Result<(BTreeMap<u64, Value>, ValuesByOrder), ApiError> {
    let organization = context.organization_id();
    let scope = format!("organization_id = {organization} AND company_id = {company}");
    let mut orders = BTreeMap::new();
    let mut values: ValuesByOrder = BTreeMap::new();
    for batch in ids.chunks(100) {
        let clauses = company_ids_equality_or_clause("id", batch).map_err(ApiError::Internal)?;
        let rows = context.client().query_sql(&format!(
            "SELECT id, state, is_locked, invoice_ids, picking_ids, order_line, reference, origin,
                client_order_ref, note, date_order, validity_date, partner_id, currency_id,
                pricelist_id, warehouse_id, payment_term_id FROM sale_order WHERE {scope} AND ({clauses}) LIMIT 101"
        )).await.map_err(ApiError::internal)?;
        for row in rows {
            let id = row_u64(&row, "id", "id")
                .map_err(ApiError::Internal)?
                .ok_or_else(|| changed("A bound Sales order has an invalid identity"))?;
            if !batch.contains(&id) || orders.insert(id, row).is_some() {
                return Err(changed("Bound Sales order readback is ambiguous"));
            }
        }
        if !custom {
            continue;
        }
        let clauses =
            company_ids_equality_or_clause("record_id", batch).map_err(ApiError::Internal)?;
        let rows = context
            .client()
            .query_sql(&format!(
                "SELECT record_id, field_key, value_json FROM record_custom_field_value
            WHERE {scope} AND model = 'sale_order' AND ({clauses}) LIMIT 6401"
            ))
            .await
            .map_err(ApiError::internal)?;
        if rows.len() > 6400 {
            return Err(changed("Too many existing Sales custom fields to preview"));
        }
        for row in rows {
            let id = row_u64(&row, "recordId", "record_id")
                .map_err(ApiError::Internal)?
                .ok_or_else(|| changed("A Sales custom field has no record identity"))?;
            let key = field(&row, "fieldKey", "field_key")
                .as_str()
                .ok_or_else(|| changed("A Sales custom field has no field identity"))?;
            let value = field(&row, "valueJson", "value_json")
                .as_str()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .ok_or_else(|| changed("A Sales custom field value is invalid"))?;
            if !batch.contains(&id)
                || values
                    .entry(id)
                    .or_default()
                    .insert(key.into(), value)
                    .is_some()
            {
                return Err(changed("Custom Sales field readback is ambiguous"));
            }
        }
    }
    Ok((orders, values))
}

pub(super) async fn mark_conflicts(
    context: &TrustedOperationContext,
    company: u64,
    workbook: &str,
    review: &mut [Value],
    baseline: &[BoundRow],
) -> Result<(), ApiError> {
    let bound = |row: &Value| matches!(row["state"].as_str(), Some("changed" | "unchanged"));
    let ids: BTreeSet<u64> = review
        .iter()
        .filter(|row| bound(row))
        .map(|row| {
            row["orderId"]
                .as_str()
                .and_then(|id| id.parse().ok())
                .ok_or_else(|| changed("A reviewed order has no saved identity"))
        })
        .collect::<Result<_, _>>()?;
    if ids.is_empty() {
        return Ok(());
    }
    let custom = baseline.iter().any(|row| {
        row.field_digests
            .keys()
            .any(|key| key.starts_with("custom:"))
    });
    let (orders, values) = live_orders(
        context,
        company,
        &ids.into_iter().collect::<Vec<_>>(),
        custom,
    )
    .await?;
    let accepted: BTreeMap<_, _> = baseline
        .iter()
        .map(|row| (row.source.key.as_str(), row))
        .collect();
    for row in review.iter_mut().filter(|row| bound(row)) {
        let key = row["rowKey"]
            .as_str()
            .ok_or_else(|| changed("A reviewed row has no key"))?;
        let row_digest = key_digest(workbook, key);
        let base = accepted
            .get(key)
            .ok_or_else(|| changed("A reviewed key has no saved baseline"))?;
        let id = base.order_id.parse().map_err(ApiError::internal)?;
        let Some(order) = orders.get(&id) else {
            row["state"] = json!("conflict");
            row["message"] = json!("The bound Sales order is unavailable.");
            continue;
        };
        let current = |field: &str| {
            if field.starts_with("custom:") {
                values
                    .get(&id)
                    .and_then(|v| v.get(field))
                    .cloned()
                    .unwrap_or(Value::Null)
            } else {
                order_field(order, field)
            }
        };
        let hash_field = |field: &str, value: &Value| {
            digest(format!(
                "sales-workbook-field-v1\n{row_digest}\n{field}\n{value}"
            ))
        };
        if row["state"] == "unchanged" {
            let drift: Vec<_> = base
                .field_digests
                .iter()
                .filter_map(|(field, digest)| {
                    (hash_field(field, &current(field)) != *digest).then_some(field)
                })
                .collect();
            if !drift.is_empty() {
                row["erpDrift"] = json!(drift);
                row["message"] = json!("ERP values changed independently. This workbook revision leaves them in place.");
            }
            continue;
        }
        let mut message = None;
        for change in row["changes"]
            .as_array_mut()
            .ok_or_else(|| changed("Invalid reviewed field changes"))?
        {
            let field = change["field"]
                .as_str()
                .ok_or_else(|| changed("A reviewed change has no field"))?;
            let erp = current(field);
            let desired = change["after"].as_str().unwrap_or_default();
            if agrees_with_erp(field, desired, &erp) {
                continue;
            }
            let erp_digest = hash_field(field, &erp);
            if base.field_digests.get(field) != Some(&erp_digest) {
                change["erp"] = erp;
                message = Some(
                    "The workbook and ERP both changed this field. Review the current Sales order.",
                );
            } else if !field.starts_with("custom:")
                && !matches!(
                    field,
                    "name" | "client_order_ref" | "note" | "date_order" | "validity_date"
                )
            {
                message = Some("Change this linked value in the normal Sales workflow before submitting a revision.");
            } else if !can_edit(order, field) {
                message = Some("The Sales order needs to be an unlocked draft for this change.");
            }
        }
        if let Some(message) = message {
            row["state"] = json!("conflict");
            row["message"] = json!(message);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_values_align_date_and_draft_guards_with_native_sales() {
        let order = json!({
            "state":"Draft","isLocked":false,"invoiceIds":[],"pickingIds":[],"orderLine":[1],
            "validityDate":{"some":{"microsSinceUnixEpoch":1704067200000000_i64}},
            "partnerId":8,
        });
        assert!(can_edit(&order, "note"));
        assert!(!can_edit(&order, "date_order"));
        assert!(agrees_with_erp(
            "validity_date",
            "2024-01-01",
            &order_field(&order, "validity_date")
        ));
        assert_eq!(order_field(&order, "partner_id"), "8");
        assert!(agrees_with_erp("custom:reviewed", "1", &json!(true)));
        assert!(agrees_with_erp("custom:route", "0017", &json!("0017")));
    }
}
