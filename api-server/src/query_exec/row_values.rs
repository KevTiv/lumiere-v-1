//! Shared row JSON decoding and filtering primitives.

use serde_json::Value;
use stdb_auth::{has_resource_read_permission, FieldAccessContext};

pub(super) fn row_company_matches(row: &Value, company_id: u64, allow_shared: bool) -> bool {
    match row_u64(row, "companyId", "company_id") {
        Ok(Some(id)) => id == company_id,
        Ok(None) => allow_shared,
        Err(_) => false,
    }
}

/// Keep timestamp microseconds exact when query JSON is read by JavaScript.
///
/// Only direct, single-key timestamp wire objects are changed. Arbitrary nested
/// JSON (including metadata), scalar amounts, and record IDs retain their values.
pub(crate) fn preserve_query_timestamp_precision(rows: &mut [Value]) {
    const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

    for row in rows {
        let Some(fields) = row.as_object_mut() else {
            continue;
        };
        for (field, value) in fields {
            if matches!(
                field.as_str(),
                "metadata" | "metadataJson" | "metadata_json"
            ) {
                continue;
            }
            let Some(timestamp) = value.as_object_mut().filter(|object| object.len() == 1) else {
                continue;
            };
            let key = if timestamp.contains_key("microsSinceUnixEpoch") {
                "microsSinceUnixEpoch"
            } else {
                "__timestamp_micros_since_unix_epoch__"
            };
            let Some(micros) = timestamp.get_mut(key) else {
                continue;
            };
            if let Some(exact) = micros.as_i64() {
                if !(-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&exact) {
                    *micros = Value::String(exact.to_string());
                }
            }
        }
    }
}

pub(crate) fn row_not_soft_deleted(r: &Value) -> bool {
    match r.get("deletedAt").or_else(|| r.get("deleted_at")) {
        None | Some(Value::Null) => true,
        Some(Value::Object(obj)) if obj.contains_key("none") => true,
        Some(_) => false,
    }
}

pub(crate) fn has_iot_read_permission(
    field_access: Option<&FieldAccessContext>,
    resource: &str,
) -> bool {
    has_resource_read_permission(field_access, resource)
}

pub(crate) fn strip_soft_delete_fields(row: &mut Value) {
    if let Value::Object(map) = row {
        map.remove("deletedAt");
        map.remove("deleted_at");
    }
}

pub(crate) fn filter_and_strip_soft_deleted(rows: &mut Vec<Value>) {
    rows.retain(|r| row_not_soft_deleted(r));
    for row in rows.iter_mut() {
        strip_soft_delete_fields(row);
    }
}

pub(crate) fn row_not_archived(r: &Value) -> bool {
    match r.get("archivedAt").or_else(|| r.get("archived_at")) {
        None | Some(Value::Null) => true,
        Some(Value::Object(obj)) if obj.contains_key("none") => true,
        Some(_) => false,
    }
}

pub(crate) fn strip_archived_fields(row: &mut Value) {
    if let Value::Object(map) = row {
        map.remove("archivedAt");
        map.remove("archived_at");
    }
}

pub(crate) fn filter_and_strip_archived(rows: &mut Vec<Value>) {
    rows.retain(|r| row_not_archived(r));
    for row in rows.iter_mut() {
        strip_archived_fields(row);
    }
}

pub(crate) fn filter_resource_archived_rows(resource: &str, rows: &mut Vec<Value>) {
    match resource {
        // The generated payment-account read contract requires archive proof.
        "payment-accounts" => rows.retain(row_not_archived),
        "contact-phone-identities" => filter_and_strip_archived(rows),
        _ => {}
    }
}

/// Plain SQL scalars accept numbers and integer strings. SATS options use `optional_u64`.
pub(crate) fn plain_u64(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

pub(crate) fn plain_row_u64(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row.get(camel)
        .or_else(|| row.get(snake))
        .and_then(plain_u64)
}

pub(crate) fn row_id(row: &Value) -> Option<u64> {
    row.get("id").and_then(plain_u64)
}

/// Sort key with a zero fallback for missing or malformed IDs.
pub(crate) fn row_id_u64(row: &Value) -> u64 {
    row_id(row).unwrap_or_default()
}

/// Strict variant of `row_id_u64` that surfaces parse failures instead of
/// silently returning zero. Use this wherever the ID feeds a business
/// operation rather than a sort comparator.
pub(crate) fn row_id_u64_strict(row: &Value) -> Result<u64, String> {
    let v = row
        .get("id")
        .ok_or_else(|| "row missing id field".to_string())?;
    if v.is_null() {
        return Err("row id is null".to_string());
    }
    plain_u64(v).ok_or_else(|| format!("row id is not a valid u64: {v}"))
}

pub(crate) fn optional_u64(value: Option<&Value>) -> Result<Option<u64>, String> {
    let value = match value {
        None => return Ok(None),
        Some(v) => v,
    };
    if value.is_null() {
        return Ok(None);
    }
    // SpacetimeDB None encoding: {none: ...}
    if let Some(obj) = value.as_object() {
        if obj.contains_key("none") {
            return Ok(None);
        }
        // SpacetimeDB Some encoding: {some: [v]} or {Some: [v]}
        if let Some(some_val) = obj.get("some").or_else(|| obj.get("Some")) {
            let inner = some_val
                .as_array()
                .and_then(|arr| arr.first())
                .unwrap_or(some_val);
            let parsed = plain_u64(inner)
                .ok_or_else(|| format!("cannot parse Some value as u64: {inner}"))?;
            return Ok(Some(parsed));
        }
    }
    plain_u64(value)
        .ok_or_else(|| format!("cannot parse value as u64: {value}"))
        .map(Some)
}

pub(crate) fn row_u64(row: &Value, camel: &str, snake: &str) -> Result<Option<u64>, String> {
    optional_u64(row.get(camel).or_else(|| row.get(snake)))
}

pub(crate) fn row_enum_tag_is(row: &Value, column: &str, expected: &[&str]) -> bool {
    row.get(column)
        .and_then(Value::as_str)
        .is_some_and(|tag| expected.contains(&tag))
}

pub(crate) fn identity_value_is(value: &Value, target_hex: &str) -> bool {
    if let Some(hex) = value.as_str() {
        return hex
            .trim_start_matches("0x")
            .trim_start_matches("0X")
            .eq_ignore_ascii_case(target_hex);
    }
    if let Some(inner) = value.as_array().and_then(|items| items.first()) {
        return identity_value_is(inner, target_hex);
    }
    value
        .as_object()
        .and_then(|object| object.get("some").or_else(|| object.get("Some")))
        .is_some_and(|inner| identity_value_is(inner, target_hex))
}

pub(crate) fn row_identity_option_is(
    row: &Value,
    camel: &str,
    snake: &str,
    target_hex: &str,
) -> bool {
    row.get(camel)
        .or_else(|| row.get(snake))
        .is_some_and(|value| identity_value_is(value, target_hex))
}

pub(crate) fn sort_rows_by_id_desc(rows: &mut [Value]) {
    rows.sort_by(|a, b| row_id_u64(b).cmp(&row_id_u64(a)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn plain_rows_preserve_camel_case_precedence_and_exact_integer_strings() {
        let read = |row: &Value| plain_row_u64(row, "taskId", "task_id");
        assert_eq!(read(&json!({"taskId": 0, "task_id": 7})), Some(0));
        assert_eq!(
            read(&json!({"task_id": u64::MAX.to_string()})),
            Some(u64::MAX)
        );
        assert_eq!(read(&json!({"taskId": null, "task_id": 7})), None);
        let wrapped = json!({"taskId":{"some":["7"]}});
        assert_eq!(read(&wrapped), None);
        assert_eq!(row_u64(&wrapped, "taskId", "task_id"), Ok(Some(7)));
    }

    #[test]
    fn only_sorting_defaults_missing_ids_to_zero() {
        for row in [
            json!({}),
            json!({"id": null}),
            json!({"id": 2.5}),
            json!({"id": "18446744073709551616"}),
        ] {
            assert_eq!(row_id(&row), None);
            assert_eq!(row_id_u64(&row), 0);
            assert!(row_id_u64_strict(&row).is_err());
        }
        assert_eq!(row_id(&json!({"id":"07"})), Some(7));
    }

    #[test]
    fn query_timestamp_precision_preserves_exact_unsafe_i64_values() {
        for micros in [
            9_007_199_254_740_992_i64,
            -9_007_199_254_740_992_i64,
            19_912_435_200_000_001_i64,
            -19_912_435_200_000_001_i64,
            i64::MIN,
            i64::MAX,
        ] {
            let mut rows = vec![json!({"dateFrom": {"microsSinceUnixEpoch": micros}})];
            preserve_query_timestamp_precision(&mut rows);
            let wire = rows[0]["dateFrom"]["microsSinceUnixEpoch"]
                .as_str()
                .expect("unsafe timestamp must be an exact decimal string");
            assert_eq!(wire, micros.to_string());
            assert_eq!(wire.parse::<i64>().expect("valid i64 timestamp"), micros);
        }
    }

    #[test]
    fn query_timestamp_precision_keeps_safe_numbers_and_existing_strings() {
        for micros in [0_i64, 9_007_199_254_740_991, -9_007_199_254_740_991] {
            let mut rows = vec![json!({"dateTo": {"microsSinceUnixEpoch": micros}})];
            let original = rows.clone();
            preserve_query_timestamp_precision(&mut rows);
            assert_eq!(rows, original);
        }
        let mut rows = vec![json!({
            "dateTo": {"microsSinceUnixEpoch": "19912435200000001"}
        })];
        let original = rows.clone();
        preserve_query_timestamp_precision(&mut rows);
        assert_eq!(rows, original);
    }

    #[test]
    fn query_timestamp_precision_handles_canonical_timestamp_wrapper() {
        let mut rows = vec![json!({
            "dateFrom": {"__timestamp_micros_since_unix_epoch__": 19_912_435_200_000_001_i64}
        })];
        preserve_query_timestamp_precision(&mut rows);
        assert_eq!(
            rows[0]["dateFrom"]["__timestamp_micros_since_unix_epoch__"],
            "19912435200000001"
        );
    }

    #[test]
    fn query_timestamp_precision_does_not_rewrite_other_row_data() {
        let mut rows = vec![json!({
            "id": 19_912_435_200_000_001_i64,
            "amount": -19_912_435_200_000_001_i64,
            "metadata": {"microsSinceUnixEpoch": 19_912_435_200_000_001_i64},
            "metadataJson": {"microsSinceUnixEpoch": 19_912_435_200_000_001_i64},
            "metadata_json": {"microsSinceUnixEpoch": 19_912_435_200_000_001_i64},
            "details": {"dateFrom": {"microsSinceUnixEpoch": 19_912_435_200_000_001_i64}},
            "lines": [{"amount": 19_912_435_200_000_001_i64}],
            "custom": {"microsSinceUnixEpoch": 19_912_435_200_000_001_i64, "label": "custom"},
            "invalidDate": {"microsSinceUnixEpoch": 1.5},
            "dateFrom": null
        })];
        let original = rows.clone();
        preserve_query_timestamp_precision(&mut rows);
        assert_eq!(rows, original);
    }

    #[test]
    fn payment_account_archive_filter_keeps_live_proof_and_excludes_archived_rows() {
        let mut rows = vec![
            json!({"id": 1, "archivedAt": null}),
            json!({"id": 2, "archived_at": {"none": []}}),
            json!({"id": 3, "archivedAt": {"microsSinceUnixEpoch": 100}}),
            json!({"id": 4, "archived_at": {"some": {"microsSinceUnixEpoch": 100}}}),
        ];
        filter_resource_archived_rows("payment-accounts", &mut rows);
        assert_eq!(
            rows,
            vec![
                json!({"id": 1, "archivedAt": null}),
                json!({"id": 2, "archived_at": {"none": []}}),
            ]
        );
    }

    #[test]
    fn contact_phone_archive_filter_retains_existing_strip_behavior() {
        let mut rows = vec![
            json!({"id": 1, "archivedAt": null}),
            json!({"id": 2, "archivedAt": {"microsSinceUnixEpoch": 100}}),
        ];
        filter_resource_archived_rows("contact-phone-identities", &mut rows);
        assert_eq!(rows, vec![json!({"id": 1})]);
    }
}
