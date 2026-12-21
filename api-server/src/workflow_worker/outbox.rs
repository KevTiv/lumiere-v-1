//! Queue lease, external delivery, result recording and completion ordering.
use super::adapter::{
    dispatch_allowlisted, outbox_record_idempotency_key, run_external_adapter, OutboxPayload,
};
use super::record_reference::{projection, RECORD_REFERENCE};
use super::timers::{instance_revision, timestamp_value_micros};
use super::{now_micros, BATCH_SIZE, JOB_TYPE, QUEUE_NAME};
use crate::sats::sats_option;
use crate::{integration_worker::ScheduledService, state::AppState};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Deserialize, Clone)]
pub(super) struct QueueJobRow {
    pub(super) id: u64,
    #[serde(alias = "organizationId")]
    pub(super) organization_id: u64,
    pub(super) revision: u64,
    pub(super) payload: String,
    pub(super) status: String,
    #[serde(alias = "availableAt")]
    pub(super) available_at: serde_json::Value,
    #[serde(alias = "leaseExpiresAt")]
    pub(super) lease_expires_at: Option<serde_json::Value>,
    #[serde(alias = "lastRetriedAt", default)]
    pub(super) last_retried_at: Option<serde_json::Value>,
    #[serde(alias = "attemptCount")]
    pub(super) attempt_count: u32,
    #[serde(alias = "maxAttempts")]
    pub(super) max_attempts: u32,
}

pub(super) fn has_operator_retry(job: &QueueJobRow) -> bool {
    job.last_retried_at.as_ref().is_some_and(|value| {
        !value.is_null()
            && value
                .as_object()
                .is_none_or(|obj| !obj.contains_key("none"))
    })
}

pub(super) fn outbox_allows_dispatch(
    status: &str,
    delivery_guarantee: &str,
    attempt_count: u32,
    max_attempts: u32,
    operator_retried: bool,
) -> bool {
    match (status, delivery_guarantee) {
        ("AwaitingDelivery", "ExternallyIdempotent") => true,
        ("AwaitingDelivery", "NonIdempotent") => max_attempts == 1,
        ("DeadLettered", "ExternallyIdempotent") => {
            operator_retried && attempt_count < max_attempts
        }
        // Never blindly replay non-idempotent or reconciliation-required effects.
        _ => false,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    id: u64,
    revision: u64,
    company_id: u64,
    instance_id: u64,
    action_key: String,
    status: String,
    payload: String,
    delivery_guarantee: String,
}

impl Delivery {
    fn authorize(&self, job: &QueueJobRow, envelope: &mut OutboxPayload) -> bool {
        let operator_retried = has_operator_retry(job);
        let authorized = outbox_allows_dispatch(
            &self.status,
            &self.delivery_guarantee,
            job.attempt_count,
            job.max_attempts,
            operator_retried,
        ) && self.company_id == envelope.company_id
            && envelope.action_key.as_deref() == Some(self.action_key.as_str())
            && envelope.outbox_id.is_none_or(|id| id == self.id);
        if !authorized {
            return false;
        }
        if self.action_key != RECORD_REFERENCE {
            return self.payload == job.payload;
        }
        let valid_reference_attempts = (self.status == "AwaitingDelivery" && job.max_attempts == 3)
            || (self.status == "DeadLettered" && operator_retried && job.max_attempts > 3);
        if self.delivery_guarantee != "ExternallyIdempotent" || !valid_reference_attempts {
            return false;
        }
        let Some(body) = projection(&self.payload, &job.payload, self.instance_id) else {
            return false;
        };
        envelope.payload = Some(body);
        true
    }
}

pub(super) async fn dispatch_external_jobs(
    state: &AppState,
    source_stdb: &stdb_client::StdbClient,
    service: &ScheduledService,
    worker_id: u64,
    shutting_down: &AtomicBool,
) -> anyhow::Result<()> {
    let organization_id = service.organization_id();
    let rows = source_stdb
        .query_sql(&format!(
            "SELECT id, organization_id, revision, payload, status, available_at, lease_expires_at, last_retried_at, attempt_count, max_attempts FROM queue_job \
             WHERE organization_id = {organization_id} \
             AND queue_name = '{QUEUE_NAME}' AND job_type = '{JOB_TYPE}'"
        ))
        .await?;
    let mut jobs = Vec::with_capacity(rows.len());
    for row in rows {
        let job = match serde_json::from_value::<QueueJobRow>(row) {
            Ok(job) => job,
            Err(error) => {
                tracing::warn!(%error, "skip malformed queue_job row");
                continue;
            }
        };
        jobs.push(job);
    }
    // A disabled action must not occupy a batch slot ahead of eligible jobs.
    let batch = select_pending_jobs(jobs, organization_id, now_micros(), |job| {
        let preview: OutboxPayload = match serde_json::from_str(&job.payload) {
            Ok(p) => p,
            Err(error) => {
                tracing::warn!(job_id = job.id, %error, "skip unparsable outbox envelope");
                return None;
            }
        };
        if !dispatch_allowlisted(
            &state.config,
            preview.company_id,
            preview.action_key.as_deref(),
        ) {
            tracing::debug!(
                job_id = job.id,
                company_id = preview.company_id,
                action_key = ?preview.action_key,
                "defer outbox job: not on external dispatch allowlist"
            );
            return None;
        }
        Some(preview)
    });
    for (job, mut preview) in batch {
        if shutting_down.load(Ordering::Relaxed) {
            break;
        }
        // Never trust a queue envelope on its own. Only an authoritative,
        // company-scoped outbox can grant an external action its association.
        let delivery = resolve_delivery(source_stdb, &job, &mut preview).await?;
        let Some(delivery) = delivery else {
            continue;
        };
        let Ok(instance_revision) = instance_revision(
            source_stdb,
            organization_id,
            delivery.company_id,
            delivery.instance_id,
        )
        .await
        else {
            continue;
        };
        let lease_token = fresh_lease_token(job.id, worker_id);
        let lease_expires = now_micros().saturating_add(
            state
                .config
                .workflow_worker_lease_ttl_secs
                .saturating_mul(1_000_000),
        );
        if let Err(error) = service
            .call(
                "claim_queue_job",
                json!([
                    organization_id,
                    job.id,
                    {
                        "expected_revision": job.revision,
                        "worker_id": worker_id,
                        "lease_token": lease_token,
                        "lease_expires_at_micros": lease_expires,
                    }
                ]),
            )
            .await
        {
            tracing::debug!(job_id = job.id, %error, "claim_queue_job skipped");
            continue;
        }

        // A successful reclaim of an exhausted lease dead-letters the job.
        // In particular a non-idempotent remote request must never be replayed.
        if job.attempt_count >= job.max_attempts {
            continue;
        }
        service.revalidate().await?;
        let mut payload = preview;
        let outbox_id = delivery.id;
        payload.outbox_id = Some(outbox_id);
        let adapter_result = run_external_adapter(state, &payload).await;
        let (result_kind, fingerprint, error_summary) = match adapter_result {
            Ok(fp) => ("Succeeded", Some(fp), None),
            Err(error) => {
                let kind = if delivery.delivery_guarantee == "NonIdempotent" {
                    "Ambiguous"
                } else {
                    "RetryableFailure"
                };
                (kind, None, Some(error.to_string()))
            }
        };
        let record_key = outbox_record_idempotency_key(&payload);
        if let Err(error) = service
            .call(
                "record_workflow_outbox_result",
                json!([
                    organization_id,
                    {
                        "company_id": payload.company_id,
                        "outbox_id": outbox_id,
                        "expected_outbox_revision": delivery.revision,
                        "expected_instance_revision": instance_revision,
                        "queue_job_id": job.id,
                        "worker_id": worker_id,
                        "lease_token": lease_token,
                        "result": {(result_kind): []},
                        "response_fingerprint": sats_option(fingerprint),
                        "error_summary": sats_option(error_summary),
                        "idempotency_key": record_key,
                        "correlation_id": format!("workflow-outbox:{outbox_id}"),
                        "causation_id": {"some": format!("queue-job:{}", job.id)},
                    }
                ]),
            )
            .await
        {
            tracing::error!(job_id = job.id, %error, "record_workflow_outbox_result failed");
        }
    }
    Ok(())
}

pub(super) fn select_pending_jobs<T>(
    mut rows: Vec<QueueJobRow>,
    organization_id: u64,
    now: u64,
    eligible: impl Fn(&QueueJobRow) -> Option<T>,
) -> Vec<(QueueJobRow, T)> {
    rows.retain(|row| {
        row.organization_id == organization_id
            && match row.status.as_str() {
                "Pending" => timestamp_value_micros(&row.available_at).is_some_and(|at| at <= now),
                "Leased" => row
                    .lease_expires_at
                    .as_ref()
                    .and_then(timestamp_value_micros)
                    .is_some_and(|at| at <= now),
                _ => false,
            }
    });
    rows.sort_by_key(|row| row.id);
    rows.into_iter()
        .filter_map(|row| eligible(&row).map(|preview| (row, preview)))
        .take(BATCH_SIZE)
        .collect()
}

async fn resolve_delivery(
    client: &stdb_client::StdbClient,
    job: &QueueJobRow,
    envelope: &mut OutboxPayload,
) -> anyhow::Result<Option<Delivery>> {
    let rows = client.query_sql(&format!(
        "SELECT id, revision, company_id, instance_id, action_key, status, payload, delivery_guarantee \
         FROM workflow_outbox WHERE queue_job_id = {} AND organization_id = {} AND company_id = {} LIMIT 2",
        job.id, job.organization_id, envelope.company_id
    )).await?;
    if rows.len() != 1 {
        return Ok(None);
    }
    let delivery = rows
        .into_iter()
        .next()
        .map(serde_json::from_value::<Delivery>)
        .transpose()?;
    Ok(delivery.filter(|row| row.authorize(job, envelope)))
}

fn fresh_lease_token(job_id: u64, worker_id: u64) -> String {
    fresh_lease_token_at(job_id, worker_id, now_micros())
}

pub(super) fn fresh_lease_token_at(job_id: u64, worker_id: u64, now_micros: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(job_id.to_le_bytes());
    hasher.update(worker_id.to_le_bytes());
    hasher.update(now_micros.to_le_bytes());
    format!("lease:{:x}", hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_linked_awaiting_outbox_can_authorize_delivery() {
        let payload =
            json!({"company_id":7,"action_key":"notify","payload":{"record":73}}).to_string();
        let mut envelope = serde_json::from_str::<OutboxPayload>(&payload).unwrap();
        let mut job = QueueJobRow {
            id: 1,
            organization_id: 3,
            revision: 4,
            payload: payload.clone(),
            status: "Pending".into(),
            available_at: json!(0),
            lease_expires_at: None,
            last_retried_at: None,
            attempt_count: 0,
            max_attempts: 1,
        };
        let delivery = Delivery {
            id: 9,
            revision: 0,
            company_id: 7,
            instance_id: 34,
            action_key: "notify".into(),
            status: "AwaitingDelivery".into(),
            payload,
            delivery_guarantee: "NonIdempotent".into(),
        };
        assert!(delivery.authorize(&job, &mut envelope));
        job.max_attempts = 2;
        assert!(!delivery.authorize(&job, &mut envelope));
        job.max_attempts = 1;
        job.payload = "{}".into();
        assert!(!delivery.authorize(&job, &mut envelope));
        job.payload = delivery.payload.clone();
        let cancelled = Delivery {
            status: "Cancelled".into(),
            ..delivery
        };
        assert!(!cancelled.authorize(&job, &mut envelope));
    }

    #[test]
    fn retries_reuse_the_frozen_projection_and_key() {
        let body =
            json!({"subjectModel":"account_move","subjectId":"12345","fields":{"state":"Posted"}});
        let mut raw = json!({
            "action_key": RECORD_REFERENCE, "company_id": 7,
            "delivery_guarantee": "externally_idempotent", "edge_id": 3,
            "effective_max_attempts": 3, "expected_token_revision": 0,
            "instance_id": 5, "job_type": JOB_TYPE,
            "payload": body, "queue_name": QUEUE_NAME, "token_id": 2,
        });
        let mut delivery = Delivery {
            id: 9,
            revision: 0,
            company_id: 7,
            instance_id: 5,
            action_key: RECORD_REFERENCE.into(),
            status: "AwaitingDelivery".into(),
            payload: raw.to_string(),
            delivery_guarantee: "ExternallyIdempotent".into(),
        };
        raw["payload"] = serde_json::Value::Null;
        let mut job = QueueJobRow {
            id: 1,
            organization_id: 3,
            revision: 0,
            payload: raw.to_string(),
            status: "Pending".into(),
            available_at: json!(0),
            lease_expires_at: None,
            last_retried_at: None,
            attempt_count: 0,
            max_attempts: 3,
        };
        for attempt in 0..3 {
            job.attempt_count = attempt;
            delivery.revision = u64::from(attempt);
            let mut preview: OutboxPayload = serde_json::from_str(&job.payload).unwrap();
            assert!(preview.payload.is_none());
            assert!(delivery.authorize(&job, &mut preview));
            assert_eq!(preview.payload.as_ref(), Some(&body));
            preview.outbox_id = Some(delivery.id);
            assert_eq!(outbox_record_idempotency_key(&preview), "outbox-result:9");
        }
        let mut preview = serde_json::from_str(&job.payload).unwrap();
        delivery.status = "DeadLettered".into();
        assert!(!delivery.authorize(&job, &mut preview));
        assert!(preview.payload.is_none());

        // Explicit operator retry on an externally-idempotent dead-lettered job is allowed.
        job.attempt_count = 3;
        job.max_attempts = 4;
        job.last_retried_at = Some(json!({"some": {"microsSinceUnixEpoch": 5000}}));
        let mut retry_preview: OutboxPayload = serde_json::from_str(&job.payload).unwrap();
        assert!(delivery.authorize(&job, &mut retry_preview));
        assert_eq!(retry_preview.payload.as_ref(), Some(&body));

        // ReconciliationRequired is NEVER dispatched even if last_retried_at is set.
        delivery.status = "ReconciliationRequired".into();
        let mut reconcile_preview: OutboxPayload = serde_json::from_str(&job.payload).unwrap();
        assert!(!delivery.authorize(&job, &mut reconcile_preview));
        assert!(reconcile_preview.payload.is_none());
    }
}
