//! Workflow runtime, outbox and migration projections.
use super::{enum_tag, row_u64};
use serde_json::{json, Value};
use std::collections::HashMap;

const MAX_ATTEMPTS_PER_OUTBOX: usize = 25;

fn cell<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    row.get(camel).or_else(|| row.get(snake))
}

fn optional_u64(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|s| s.parse().ok()))
        .or_else(|| {
            value
                .as_object()
                .and_then(|obj| obj.get("some"))
                .and_then(optional_u64)
        })
}

fn id_field(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row_u64(row, camel)
        .or_else(|| row_u64(row, snake))
        .or_else(|| cell(row, camel, snake).and_then(optional_u64))
}

fn optional_present(value: Option<&Value>) -> bool {
    value.is_some_and(|v| {
        if v.is_null() {
            return false;
        }
        if let Some(s) = v.as_str() {
            return !s.trim().is_empty();
        }
        if let Some(obj) = v.as_object() {
            if obj.contains_key("none") {
                return false;
            }
            if let Some(inner) = obj.get("some") {
                return optional_present(Some(inner));
            }
        }
        true
    })
}

fn optional_string<'a>(value: Option<&'a Value>) -> Option<&'a str> {
    let v = value?;
    if let Some(s) = v.as_str() {
        return Some(s);
    }
    v.as_object()
        .and_then(|obj| obj.get("some"))
        .and_then(Value::as_str)
}

pub(super) fn sanitize_delivery_error(summary: &str) -> String {
    if summary == "final lease expired without delivery confirmation" {
        return "Final lease expired without delivery confirmation".to_owned();
    }
    let code = summary
        .strip_prefix("webhook returned HTTP ")
        .map(|value| value.split_once(':').map_or(value, |(code, _)| code))
        .filter(|code| code.len() == 3)
        .and_then(|code| code.parse::<u16>().ok())
        .filter(|code| (100..600).contains(code));
    code.map_or_else(
        || "Delivery failed".to_owned(),
        |code| format!("Webhook HTTP {code}"),
    )
}

pub(super) fn project_outbox(mut row: Value) -> Value {
    if let Some(obj) = row.as_object_mut() {
        obj.remove("payload");
        // Adapter failures may contain provider response bodies and signed URLs.
        // Expose only a verified HTTP status or a generic failure category.
        let error = obj
            .remove("errorSummary")
            .or_else(|| obj.remove("error_summary"));
        obj.remove("error_summary");
        if let Some(summary) = optional_string(error.as_ref()) {
            obj.insert(
                "errorSummary".into(),
                Value::String(sanitize_delivery_error(summary)),
            );
        }
    }
    row
}

/// Attach exact step, queue job, attempt, outcome, and receipt evidence to
/// dead-lettered / reconciliation-required outbox rows without leaking
/// provider payloads, signed URLs, or raw receipt scope keys.
pub(super) fn enrich_dead_outbox_rows(
    rows: &mut [Value],
    queue_jobs: &[Value],
    tokens: &[Value],
    nodes: &[Value],
    attempts: &[Value],
    receipts: &[Value],
) {
    let jobs_by_id: HashMap<u64, &Value> = queue_jobs
        .iter()
        .filter_map(|row| Some((id_field(row, "id", "id")?, row)))
        .collect();
    let tokens_by_id: HashMap<u64, &Value> = tokens
        .iter()
        .filter_map(|row| Some((id_field(row, "id", "id")?, row)))
        .collect();
    let nodes_by_id: HashMap<u64, &Value> = nodes
        .iter()
        .filter_map(|row| Some((id_field(row, "id", "id")?, row)))
        .collect();

    let mut attempts_by_outbox: HashMap<u64, Vec<&Value>> = HashMap::new();
    for attempt in attempts {
        if enum_tag(attempt, "objectKind").as_deref() != Some("Outbox") {
            continue;
        }
        if let Some(object_id) = id_field(attempt, "objectId", "object_id") {
            attempts_by_outbox
                .entry(object_id)
                .or_default()
                .push(attempt);
        }
    }
    for list in attempts_by_outbox.values_mut() {
        list.sort_by(|a, b| id_field(b, "id", "id").cmp(&id_field(a, "id", "id")));
    }

    let mut receipts_by_outbox: HashMap<u64, Vec<&Value>> = HashMap::new();
    for receipt in receipts {
        if enum_tag(receipt, "objectKind").as_deref() != Some("Outbox") {
            continue;
        }
        if let Some(object_id) = id_field(receipt, "objectId", "object_id") {
            receipts_by_outbox
                .entry(object_id)
                .or_default()
                .push(receipt);
        }
    }
    for list in receipts_by_outbox.values_mut() {
        list.sort_by(|a, b| {
            id_field(b, "objectRevision", "object_revision").cmp(&id_field(
                a,
                "objectRevision",
                "object_revision",
            ))
        });
    }

    for row in rows.iter_mut() {
        let outbox_id = id_field(row, "id", "id");
        let company_id = id_field(row, "companyId", "company_id");
        let instance_id = id_field(row, "instanceId", "instance_id");
        let token_id = id_field(row, "tokenId", "token_id");
        let queue_job_id = id_field(row, "queueJobId", "queue_job_id");
        let status_tag = enum_tag(row, "status");
        let guarantee_tag = enum_tag(row, "deliveryGuarantee");

        let matched_token = token_id
            .and_then(|id| tokens_by_id.get(&id).copied())
            .filter(|token| {
                id_field(token, "companyId", "company_id") == company_id
                    && id_field(token, "instanceId", "instance_id") == instance_id
            });
        let node_key = matched_token
            .and_then(|token| cell(token, "nodeKey", "node_key"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let token_state = matched_token.and_then(|token| enum_tag(token, "state"));
        let step_name = matched_token
            .and_then(|token| id_field(token, "nodeId", "node_id"))
            .and_then(|node_id| nodes_by_id.get(&node_id).copied())
            .and_then(|node| cell(node, "name", "name"))
            .and_then(Value::as_str)
            .map(str::to_owned);

        let matched_job = queue_job_id
            .and_then(|id| jobs_by_id.get(&id).copied())
            .filter(|job| id_field(job, "companyId", "company_id") == company_id);
        let queue_status = matched_job.and_then(|job| enum_tag(job, "status"));
        let queue_revision = matched_job.and_then(|job| id_field(job, "revision", "revision"));
        let attempt_count =
            matched_job.and_then(|job| id_field(job, "attemptCount", "attempt_count"));
        let max_attempts = matched_job.and_then(|job| id_field(job, "maxAttempts", "max_attempts"));
        let has_operator_retry = matched_job
            .is_some_and(|job| optional_present(cell(job, "lastRetriedAt", "last_retried_at")));

        let projected_attempts: Vec<Value> = outbox_id
            .and_then(|id| attempts_by_outbox.get(&id))
            .map(|list| {
                list.iter()
                    .filter(|attempt| id_field(attempt, "companyId", "company_id") == company_id)
                    .take(MAX_ATTEMPTS_PER_OUTBOX)
                    .map(|attempt| {
                        let error_category =
                            optional_string(cell(attempt, "errorSummary", "error_summary"))
                                .map(sanitize_delivery_error);
                        json!({
                            "id": id_field(attempt, "id", "id"),
                            "attemptKind": enum_tag(attempt, "attemptKind"),
                            "objectRevision": id_field(attempt, "objectRevision", "object_revision"),
                            "queueJobId": id_field(attempt, "queueJobId", "queue_job_id"),
                            "workerId": id_field(attempt, "workerId", "worker_id"),
                            "errorCategory": error_category,
                            "hasResponseFingerprint": optional_present(
                                cell(attempt, "responseFingerprint", "response_fingerprint")
                            ),
                            "runtimeRevision": id_field(attempt, "runtimeRevision", "runtime_revision"),
                            "recordedAt": cell(attempt, "recordedAt", "recorded_at").cloned().unwrap_or(Value::Null),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let projected_receipts: Vec<Value> = outbox_id
            .and_then(|id| receipts_by_outbox.get(&id))
            .map(|list| {
                list.iter()
                    .filter(|receipt| id_field(receipt, "companyId", "company_id") == company_id)
                    .map(|receipt| {
                        json!({
                            "kind": enum_tag(receipt, "kind"),
                            "objectRevision": id_field(receipt, "objectRevision", "object_revision"),
                            "runtimeRevision": id_field(receipt, "runtimeRevision", "runtime_revision"),
                            "queueJobId": id_field(receipt, "queueJobId", "queue_job_id"),
                            "hasQueueEffectReceipt": optional_present(
                                cell(receipt, "queueEffectReceiptKey", "queue_effect_receipt_key")
                            ),
                            "createdAt": cell(receipt, "createdAt", "created_at").cloned().unwrap_or(Value::Null),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let can_retry = status_tag.as_deref() == Some("DeadLettered")
            && guarantee_tag.as_deref() == Some("ExternallyIdempotent")
            && queue_status.as_deref() == Some("DeadLettered")
            && queue_revision.is_some();
        let can_cancel = matches!(
            status_tag.as_deref(),
            Some("DeadLettered" | "ReconciliationRequired")
        ) && !matches!(queue_status.as_deref(), Some("Completed" | "Cancelled"))
            && queue_revision.is_some();

        if let Some(obj) = row.as_object_mut() {
            if let Some(tag) = status_tag {
                obj.insert("statusTag".into(), Value::String(tag));
            }
            if let Some(tag) = guarantee_tag {
                obj.insert("deliveryGuaranteeTag".into(), Value::String(tag));
            }
            if let Some(key) = node_key {
                obj.insert("nodeKey".into(), Value::String(key));
            }
            if let Some(name) = step_name {
                obj.insert("stepName".into(), Value::String(name));
            }
            if let Some(state) = token_state {
                obj.insert("tokenState".into(), Value::String(state));
            }
            if let Some(status) = queue_status {
                obj.insert("queueStatus".into(), Value::String(status));
            }
            if let Some(rev) = queue_revision {
                obj.insert("queueRevision".into(), json!(rev));
            }
            if let Some(count) = attempt_count {
                obj.insert("attemptCount".into(), json!(count));
            }
            if let Some(max) = max_attempts {
                obj.insert("maxAttempts".into(), json!(max));
            }
            obj.insert("hasOperatorRetry".into(), Value::Bool(has_operator_retry));
            obj.insert("receiptCount".into(), json!(projected_receipts.len()));
            obj.insert("attempts".into(), Value::Array(projected_attempts));
            obj.insert("receipts".into(), Value::Array(projected_receipts));
            obj.insert("canRetry".into(), Value::Bool(can_retry));
            obj.insert("canCancel".into(), Value::Bool(can_cancel));
        }
    }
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

    #[test]
    fn dead_outbox_inspection_attaches_step_attempt_receipt_and_enforces_non_idempotent_guard() {
        let mut rows = vec![
            project_outbox(json!({
                "id": 10,
                "organizationId": 1,
                "companyId": 7,
                "instanceId": 40,
                "tokenId": 100,
                "queueJobId": 200,
                "actionKey": "webhook.notify",
                "deliveryGuarantee": "ExternallyIdempotent",
                "status": "DeadLettered",
                "revision": 3,
                "payload": "secret-payload",
                "errorSummary": "webhook returned HTTP 503: secret-body"
            })),
            project_outbox(json!({
                "id": 11,
                "organizationId": 1,
                "companyId": 7,
                "instanceId": 41,
                "tokenId": 101,
                "queueJobId": 201,
                "actionKey": "bank.wire",
                "deliveryGuarantee": "NonIdempotent",
                "status": "ReconciliationRequired",
                "revision": 1,
                "payload": "secret-wire",
                "errorSummary": "final lease expired without delivery confirmation"
            })),
        ];
        let queue_jobs = vec![
            json!({"id": 200, "companyId": 7, "status": "DeadLettered", "revision": 6, "attemptCount": 3, "maxAttempts": 3, "lastRetriedAt": null}),
            json!({"id": 201, "companyId": 7, "status": "DeadLettered", "revision": 2, "attemptCount": 1, "maxAttempts": 1, "lastRetriedAt": null}),
        ];
        let tokens = vec![
            json!({"id": 100, "companyId": 7, "instanceId": 40, "nodeId": 300, "nodeKey": "notify_partner", "state": "Active"}),
            json!({"id": 101, "companyId": 7, "instanceId": 41, "nodeId": 301, "nodeKey": "wire_transfer", "state": "Active"}),
        ];
        let nodes = vec![
            json!({"id": 300, "name": "Notify Partner"}),
            json!({"id": 301, "name": "Wire Transfer"}),
        ];
        let attempts = vec![
            json!({"id": 1, "companyId": 7, "objectKind": "Outbox", "objectId": 10, "attemptKind": "OutboxRetryScheduled", "objectRevision": 1, "queueJobId": 200, "workerId": 5, "errorSummary": "webhook returned HTTP 502: token=abc", "responseFingerprint": null, "runtimeRevision": null, "recordedAt": 1000}),
            json!({"id": 2, "companyId": 7, "objectKind": "Outbox", "objectId": 10, "attemptKind": "OutboxDeadLettered", "objectRevision": 3, "queueJobId": {"some": 200}, "workerId": {"some": 5}, "errorSummary": "webhook returned HTTP 503", "responseFingerprint": null, "runtimeRevision": {"none": []}, "recordedAt": 2000}),
            json!({"id": 3, "companyId": 7, "objectKind": "Outbox", "objectId": 11, "attemptKind": "OutboxReconciliationRequired", "objectRevision": 1, "queueJobId": 201, "workerId": 5, "errorSummary": "final lease expired without delivery confirmation", "responseFingerprint": null, "runtimeRevision": null, "recordedAt": 3000}),
            // Cross-company attempt must never leak into company 7's outbox.
            json!({"id": 4, "companyId": 8, "objectKind": "Outbox", "objectId": 10, "attemptKind": "OutboxDeadLettered", "objectRevision": 9, "queueJobId": 200, "workerId": 9, "errorSummary": "other-tenant", "responseFingerprint": null, "runtimeRevision": null, "recordedAt": 4000}),
        ];
        let receipts = vec![
            json!({"companyId": 7, "objectKind": "Outbox", "objectId": 10, "kind": "OutboxCreated", "objectRevision": 0, "runtimeRevision": null, "queueJobId": 200, "queueEffectReceiptKey": null, "createdAt": 900}),
            json!({"companyId": 7, "objectKind": "Outbox", "objectId": 10, "kind": "OutboxResult", "objectRevision": 3, "runtimeRevision": null, "queueJobId": 200, "queueEffectReceiptKey": "secret-receipt-key", "createdAt": 2000}),
            json!({"companyId": 7, "objectKind": "Outbox", "objectId": 11, "kind": "OutboxResult", "objectRevision": 1, "runtimeRevision": null, "queueJobId": 201, "queueEffectReceiptKey": null, "createdAt": 3000}),
        ];

        enrich_dead_outbox_rows(
            &mut rows,
            &queue_jobs,
            &tokens,
            &nodes,
            &attempts,
            &receipts,
        );

        // ExternallyIdempotent DeadLettered outbox has full step/attempt/receipt evidence and allows safe retry or cancel.
        let idempotent = &rows[0];
        assert_eq!(idempotent["stepName"], json!("Notify Partner"));
        assert_eq!(idempotent["nodeKey"], json!("notify_partner"));
        assert_eq!(idempotent["queueStatus"], json!("DeadLettered"));
        assert_eq!(idempotent["queueRevision"], json!(6));
        assert_eq!(idempotent["attemptCount"], json!(3));
        assert_eq!(idempotent["maxAttempts"], json!(3));
        assert_eq!(idempotent["canRetry"], json!(true));
        assert_eq!(idempotent["canCancel"], json!(true));
        assert_eq!(idempotent["attempts"].as_array().map(Vec::len), Some(2));
        assert_eq!(
            idempotent["attempts"][0]["attemptKind"],
            json!("OutboxDeadLettered")
        );
        assert_eq!(idempotent["attempts"][0]["queueJobId"], json!(200));
        assert_eq!(idempotent["attempts"][0]["workerId"], json!(5));
        assert_eq!(idempotent["attempts"][0]["runtimeRevision"], Value::Null);
        assert_eq!(
            idempotent["attempts"][1]["errorCategory"],
            json!("Webhook HTTP 502")
        );
        assert_eq!(idempotent["receiptCount"], json!(2));
        assert_eq!(
            idempotent["receipts"][0]["hasQueueEffectReceipt"],
            json!(true)
        );
        assert!(!idempotent.to_string().contains("secret-receipt-key"));
        assert!(!idempotent.to_string().contains("token=abc"));
        assert!(!idempotent.to_string().contains("other-tenant"));

        // NonIdempotent ReconciliationRequired outbox NEVER allows retry, only explicit cancel/reconciliation.
        let non_idempotent = &rows[1];
        assert_eq!(non_idempotent["stepName"], json!("Wire Transfer"));
        assert_eq!(non_idempotent["statusTag"], json!("ReconciliationRequired"));
        assert_eq!(
            non_idempotent["deliveryGuaranteeTag"],
            json!("NonIdempotent")
        );
        assert_eq!(
            non_idempotent["errorSummary"],
            json!("Final lease expired without delivery confirmation")
        );
        assert_eq!(non_idempotent["canRetry"], json!(false));
        assert_eq!(non_idempotent["canCancel"], json!(true));
        assert_eq!(non_idempotent["attempts"].as_array().map(Vec::len), Some(1));
        assert_eq!(
            non_idempotent["attempts"][0]["attemptKind"],
            json!("OutboxReconciliationRequired")
        );
    }
}
