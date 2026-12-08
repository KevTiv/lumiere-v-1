use lumiere_policy_core::tenant_privacy::PrivacyPolicyDocument;
use serde_json::Value;

/// Parse the result of an organization-scoped feature flag query.
pub fn harness_privacy_document(rows: &[Value]) -> Result<PrivacyPolicyDocument, &'static str> {
    let document = match rows {
        [] => PrivacyPolicyDocument::default(),
        [row] => {
            let flags = row
                .get("featureFlags")
                .and_then(Value::as_array)
                .ok_or("Missing organization settings feature flags")?
                .iter()
                .map(|value| {
                    value
                        .as_str()
                        .map(str::to_owned)
                        .ok_or("Invalid organization settings feature flag")
                })
                .collect::<Result<Vec<_>, _>>()?;
            PrivacyPolicyDocument::from_flags(&flags)?
        }
        _ => return Err("Ambiguous harness privacy policy organization"),
    };
    crate::validate_harness_privacy_fields(&document.policy)?;
    Ok(document)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invalid_configured_policy_is_never_an_unconfigured_org() {
        assert_eq!(harness_privacy_document(&[]).unwrap().revision, 0);
        assert!(harness_privacy_document(&[json!({ "featureFlags": null })]).is_err());
        assert!(harness_privacy_document(&[json!({
            "featureFlags": ["ai_harness_privacy_v1:unparseable"]
        })])
        .is_err());
    }
}
