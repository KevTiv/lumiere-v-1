//! SATS values for nested reducer parameters. The HTTP transport handles top-level options.

use serde::Serialize;
use serde_json::{json, Value};

use crate::error::ApiError;

pub(crate) fn sats_option<T: Serialize>(value: Option<T>) -> Value {
    match value {
        Some(value) => json!({ "some": value }),
        None => json!({ "none": [] }),
    }
}

pub(crate) fn to_unit_enum(value: &Value) -> Result<Value, ApiError> {
    match value {
        Value::String(s) => {
            // The module's wire names are lower camel case ("directApi"), while
            // callers name the Rust variant ("DirectApi").
            let mut chars = s.chars();
            let wire: String = chars
                .next()
                .into_iter()
                .flat_map(char::to_lowercase)
                .chain(chars)
                .collect();
            Ok(json!({ wire: [] }))
        }
        _ => Err(ApiError::BadRequest("expected enum variant string".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_options_preserve_absence_and_value_type() {
        assert_eq!(sats_option(None::<&str>), json!({"none": []}));
        assert_eq!(sats_option(Some("")), json!({"some": ""}));
        assert_eq!(sats_option(Some(0)), json!({"some": 0}));
        let metadata = json!({"enabled": true});
        assert_eq!(sats_option(Some(&metadata)), json!({"some": metadata}));
    }

    #[test]
    fn unit_enums_use_wire_names_and_reject_non_strings() {
        for (variant, wire) in [
            ("Draft", json!({"draft": []})),
            ("DirectApi", json!({"directApi": []})),
            ("digitalWallet", json!({"digitalWallet": []})),
        ] {
            assert_eq!(to_unit_enum(&json!(variant)).unwrap(), wire);
        }
        for invalid in [Value::Null, json!(1), json!({"Draft": []})] {
            assert!(
                matches!(to_unit_enum(&invalid), Err(ApiError::BadRequest(message)) if message == "expected enum variant string")
            );
        }
    }
}
