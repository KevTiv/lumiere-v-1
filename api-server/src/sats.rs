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
        Value::String(s) => Ok(json!({ s: [] })),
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
    fn unit_enums_keep_the_callers_variant_and_reject_non_strings() {
        assert_eq!(to_unit_enum(&json!("Draft")).unwrap(), json!({"Draft": []}));
        for invalid in [Value::Null, json!(1), json!({"Draft": []})] {
            assert!(
                matches!(to_unit_enum(&invalid), Err(ApiError::BadRequest(message)) if message == "expected enum variant string")
            );
        }
    }
}
