//! Workflow runtime, outbox and migration projections.
use super::enum_tag;
use serde_json::{json, Value};

pub(super) fn project_outbox(mut row: Value) -> Value {
    if let Some(obj) = row.as_object_mut() {
        obj.remove("payload");
        // Adapter failures may contain provider response bodies and signed URLs.
        // Expose only a verified HTTP status or a generic failure category.
        let error = obj
            .remove("errorSummary")
            .or_else(|| obj.remove("error_summary"));
        obj.remove("error_summary");
        if let Some(summary) = error.as_ref().and_then(Value::as_str) {
            let code = summary
                .strip_prefix("webhook returned HTTP ")
                .map(|value| value.split_once(':').map_or(value, |(code, _)| code))
                .filter(|code| code.len() == 3)
                .and_then(|code| code.parse::<u16>().ok())
                .filter(|code| (100..600).contains(code));
            let safe = code.map_or_else(
                || "Delivery failed".to_owned(),
                |code| format!("Webhook HTTP {code}"),
            );
            obj.insert("errorSummary".into(), Value::String(safe));
        }
    }
    row
}

pub(super) fn project_decision_event(mut row: Value) -> Value {
    if let Some(obj) = row.as_object_mut() {
        // Queue receipts embed semantic keys. Use the immutable decision event
        // ID to refer to the receipt without exposing provider or input data.
        let receipt = obj
            .remove("domainReceipt")
            .or_else(|| obj.remove("domain_receipt"));
        obj.remove("domain_receipt");
        obj.insert(
            "hasDomainReceipt".into(),
            json!(receipt
                .as_ref()
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())),
        );
    }
    if let Some(tag) = enum_tag(&row, "commandKind") {
        if let Some(obj) = row.as_object_mut() {
            obj.insert("commandKindTag".into(), json!(tag));
        }
    }
    row
}

pub(super) fn project_migration_plan(mut row: Value) -> Value {
    if let Some(tag) = enum_tag(&row, "compatibility") {
        if let Some(obj) = row.as_object_mut() {
            obj.insert("compatibilityTag".into(), json!(tag));
        }
    }
    // Mapping vectors can be large; list view uses ids/status only.
    if let Some(obj) = row.as_object_mut() {
        obj.remove("nodeMappings");
        obj.remove("node_mappings");
        obj.remove("forkMappings");
        obj.remove("fork_mappings");
        obj.remove("edgeMappings");
        obj.remove("edge_mappings");
    }
    row
}

pub(super) fn project_migration_preflight(mut row: Value) -> Value {
    if let Some(tag) = enum_tag(&row, "compatibility") {
        if let Some(obj) = row.as_object_mut() {
            obj.insert("compatibilityTag".into(), json!(tag));
        }
    }
    row
}

pub(super) fn project_migration_result(mut row: Value) -> Value {
    if let Some(tag) = enum_tag(&row, "outcome") {
        if let Some(obj) = row.as_object_mut() {
            obj.insert("outcomeTag".into(), json!(tag));
        }
    }
    row
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_diagnostics_omit_provider_payloads_and_receipt_keys() {
        for (error, expected) in [
            ("webhook returned HTTP 429", "Webhook HTTP 429"),
            (
                "webhook returned HTTP 503: private payload",
                "Webhook HTTP 503",
            ),
            (
                "webhook request failed: https://provider/?key=private",
                "Delivery failed",
            ),
            (
                "webhook returned HTTP 404 private: extra",
                "Delivery failed",
            ),
        ] {
            let row = project_outbox(json!({"id":7,"payload":"private","error_summary":error}));
            assert_eq!(row, json!({"id":7,"errorSummary":expected}));
        }
        let row = project_decision_event(json!({"id":5,"domainReceipt":"private"}));
        assert_eq!(row, json!({"id":5,"hasDomainReceipt":true}));
    }
}
