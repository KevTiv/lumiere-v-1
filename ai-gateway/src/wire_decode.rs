//! Shared wire-decode primitives for JSON row values and field-name conversion.
//!
//! These helpers cover the common pattern of extracting u64 values from
//! SpacetimeDB SQL rows (which may encode numbers as JSON numbers or strings)
//! and converting between snake_case and camelCase for field-name matching.
//!
//! Variant decoders that differ in error handling, null semantics, or
//! signed-unsigned coercion remain local to their callers.

use serde_json::{Map, Value};

/// Remove only the surrounding model fence. Each route still decodes its own JSON schema.
pub(crate) fn clean_json_response(text: &str) -> &str {
    text.trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim()
}

/// Strip the transport prefix only. Callers own comparisons and case handling.
pub(crate) fn unprefixed_identity(identity: &str) -> &str {
    identity
        .strip_prefix("0x")
        .or_else(|| identity.strip_prefix("0X"))
        .unwrap_or(identity)
}

/// SATS Options preserve the original JSON payload, including an explicit null.
pub(crate) fn sats_option(value: Option<Value>) -> Value {
    match value {
        Some(value) => serde_json::json!({ "some": value }),
        None => serde_json::json!({ "none": [] }),
    }
}

pub(crate) fn lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn is_sha256_hex(value: &str) -> bool {
    lower_hex(value, 64)
}

/// Runtime profile hashes require their algorithm prefix.
pub(crate) fn valid_sha256(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(is_sha256_hex)
}

/// Extract a u64 from a JSON row by trying camelCase then snake_case key.
///
/// Accepts JSON numbers (`as_u64`) and numeric strings (`parse`). Returns
/// `None` for missing keys, null, negatives, or malformed values.
pub(crate) fn row_u64(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row.get(camel).or_else(|| row.get(snake)).and_then(unsigned)
}

pub(crate) fn unsigned(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

/// Explicit aliases are used where the field names come from a caller's projection.
pub(crate) fn row_string_with_alias(row: &Value, camel: &str, snake: &str) -> Option<String> {
    row.get(camel)
        .or_else(|| row.get(snake))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// A present camelCase field wins even if its value is null or malformed.
/// Derive the snake_case alias only when the primary field is absent.
pub(crate) fn row_value<'a>(row: &'a Value, key: &str) -> Option<&'a Value> {
    row.get(key).or_else(|| row.get(camel_to_snake(key)))
}

pub(crate) fn row_string(row: &Value, key: &str) -> Option<String> {
    row_value(row, key)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

pub(crate) fn row_u64_by_key(row: &Value, key: &str) -> Option<u64> {
    row_value(row, key).and_then(unsigned)
}

pub(crate) fn row_f64(row: &Value, key: &str) -> Option<f64> {
    row_value(row, key).and_then(|value| value.as_f64().or_else(|| value.as_str()?.parse().ok()))
}

pub(crate) fn row_bool(row: &Value, key: &str) -> Option<bool> {
    row_value(row, key).and_then(Value::as_bool)
}

/// Orchestrator string lists ignore non-text entries and preserve empty strings.
pub(crate) fn row_string_list(row: &Value, key: &str) -> Vec<String> {
    row_value(row, key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

/// Consecutive uppercase ASCII letters each start a new segment.
fn camel_to_snake(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 4);
    for ch in value.chars() {
        if ch.is_ascii_uppercase() {
            out.push('_');
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

/// Convert a snake_case string to camelCase.
pub(crate) fn snake_to_camel(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut upper = false;
    for c in s.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// Recursively sort object keys in a JSON value to produce canonical JSON.
///
/// Used by both the UUID-v5 audit hash and the SHA-256 certification hash.
/// The hash algorithm is chosen by the caller; this function only handles
/// the canonical serialization that feeds into it.
pub(crate) fn canonicalize(value: &Value) -> Value {
    match value {
        Value::Object(object) => {
            let mut entries: Vec<_> = object.iter().collect();
            entries.sort_by(|(left, _), (right, _)| left.cmp(right));
            let mut canonical = Map::new();
            for (key, value) in entries {
                canonical.insert(key.clone(), canonicalize(value));
            }
            Value::Object(canonical)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonicalize).collect()),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn identity_prefix_removal_preserves_the_original_case() {
        for input in ["0xAb", "0XAb", "Ab"] {
            assert_eq!(unprefixed_identity(input), "Ab");
        }
        assert_eq!(unprefixed_identity("0x0xab"), "0xab");
    }

    #[test]
    fn json_fences_keep_literal_markdown_and_invalid_output_visible() {
        let json = r#"{"notes":"keep ```here```"}"#;
        for fence in ["```", "```json"] {
            let response = format!("  {fence}\n{json}\n```  ");
            assert_eq!(clean_json_response(&response), json);
        }
        assert_eq!(clean_json_response(json), json);
        assert!(
            serde_json::from_str::<Value>(clean_json_response("```json not-json ```")).is_err()
        );
    }

    #[test]
    fn sats_options_keep_some_distinct_from_none() {
        for value in [Value::Null, json!(0), json!(false), json!(""), json!([])] {
            assert_eq!(sats_option(Some(value.clone())), json!({"some":value}));
        }
        assert_eq!(sats_option(None), json!({"none":[]}));
    }

    #[test]
    fn lower_hex_respects_digest_length_and_required_prefixes() {
        let digest = "a0".repeat(32);
        assert!(is_sha256_hex(&digest));
        assert!(!valid_sha256(&digest));
        assert!(!is_sha256_hex(&format!("sha256:{digest}")));
        assert!(valid_sha256(&format!("sha256:{digest}")));
        assert!(!valid_sha256(&format!("SHA256:{digest}")));
        for bad in [
            "A".repeat(64),
            "g".repeat(64),
            "0".repeat(63),
            "0".repeat(65),
        ] {
            assert!(!is_sha256_hex(&bad));
            assert!(!valid_sha256(&format!("sha256:{bad}")));
        }
        assert!(lower_hex(&digest[..32], 32));
        assert!(!lower_hex(&digest, 32));
    }

    #[test]
    fn unsigned_scalars_preserve_existing_noncanonical_integer_forms() {
        assert_eq!(unsigned(&json!("007")), Some(7));
        assert_eq!(unsigned(&json!("+7")), Some(7));
        assert_eq!(unsigned(&json!(0)), Some(0));
        assert_eq!(unsigned(&json!(" 7")), None);
        assert_eq!(unsigned(&json!({"some":7})), None);
    }

    #[test]
    fn derived_aliases_follow_the_ascii_field_convention() {
        for (input, expected) in [
            ("runId", "run_id"),
            ("HTTPStatus", "_h_t_t_p_status"),
            ("line2SKU", "line2_s_k_u"),
            ("éTag", "é_tag"),
        ] {
            assert_eq!(camel_to_snake(input), expected);
        }
    }

    #[test]
    fn derived_aliases_never_override_present_camel_fields() {
        let row = json!({"runId": null, "run_id": 3, "taskId": "bad", "task_id": 4});
        assert_eq!(row_value(&row, "runId"), Some(&Value::Null));
        assert_eq!(row_u64_by_key(&row, "runId"), None);
        assert_eq!(row_u64_by_key(&row, "taskId"), None);
        assert_eq!(row_u64_by_key(&json!({"run_id":"3"}), "runId"), Some(3));
    }

    #[test]
    fn typed_projection_readers_preserve_nulls_and_coercion_rules() {
        let row = json!({
            "legacy_key": "text",
            "explicitNull": null,
            "readOnly": false,
            "read_only": true,
            "enabled": "true",
            "unit_cost": "0.5",
            "allowed_roles": ["decision", 7, null, "", "review"],
            "badList": false,
        });
        assert_eq!(
            row_string_with_alias(&row, "missing", "legacy_key").as_deref(),
            Some("text")
        );
        assert_eq!(
            row_string_with_alias(&row, "explicitNull", "legacy_key"),
            None
        );
        assert_eq!(row_bool(&row, "readOnly"), Some(false));
        assert_eq!(row_bool(&row, "enabled"), None);
        assert_eq!(row_f64(&row, "unitCost"), Some(0.5));
        assert_eq!(
            row_string_list(&row, "allowedRoles"),
            ["decision", "", "review"]
        );
        assert!(row_string_list(&row, "badList").is_empty());
    }

    #[test]
    fn canonical_bytes_preserve_unicode_escaping_and_array_order() {
        let value = json!({"z": false, "n": -7, "a": [3, 1, {"z": "é\n\"", "a": null}]});
        assert_eq!(
            serde_json::to_vec(&canonicalize(&value)).expect("JSON value"),
            r#"{"a":[3,1,{"a":null,"z":"é\n\""}],"n":-7,"z":false}"#.as_bytes()
        );
    }

    #[test]
    fn row_ids_preserve_alias_priority_and_unsigned_bounds() {
        for value in [json!(0), json!(u64::MAX), json!("18446744073709551615")] {
            assert!(row_u64(&json!({"company_id": value}), "companyId", "company_id").is_some());
        }
        for value in [
            json!(-1),
            json!(1.5),
            json!("18446744073709551616"),
            json!({}),
            Value::Null,
        ] {
            assert_eq!(
                row_u64(
                    &json!({"companyId": value, "company_id": 42}),
                    "companyId",
                    "company_id"
                ),
                None
            );
        }
        assert_eq!(
            row_u64(
                &json!({"companyId": 0, "company_id": 42}),
                "companyId",
                "company_id"
            ),
            Some(0)
        );
        assert_eq!(row_u64(&json!({}), "companyId", "company_id"), None);
    }
}
