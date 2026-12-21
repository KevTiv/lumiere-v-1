//! Polls pending expense integration intents (OCR / email inbox / card_feed) and applies them
//! only for companies explicitly provisioned for `expense_integration`.
//!
//! # Worker contract (OCR / email)
//!
//! Upstream ingest (OCR pipeline, email parser) must **create**
//! `expense_integration_intent` rows with:
//!
//! | Field | Required | Notes |
//! |-------|----------|-------|
//! | `intent_type` | yes | `ocr_receipt` or `email_inbox` (also `card_feed` / `delayed_sync` / `fx_rate`) |
//! | `idempotency_key` | yes | Stable unique key per blob / message |
//! | `payload.employee_id` | yes | u64 |
//! | `payload.currency_id` | yes | u64 |
//! | `payload.storage_key` | **yes for OCR/email** | Opaque object-store key; apply rejects empty/missing |
//! | `payload.content_hash` | optional | Feeds duplicate / fraud_hold when shared across receipts |
//! | `payload.file_name` / `mime_type` | optional | Stored on `hr_expense_receipt` |
//! | `payload.unit_amount` / `quantity` / `name` | optional | Expense line fields |
//!
//! On apply (`apply_pending_expense_integration_intents` / `apply_expense_integration_intent`):
//! 1. Insert `hr_expense_receipt` with `storage_key` (+ optional `content_hash`)
//! 2. `create_expense` with that receipt id in `attachment_ids` — **never** stub id `1`
//!
//! This worker only flushes pending intents; it does not upload blobs.
//!
//! Configure with:
//! - `LUMIERE_EXPENSE_WORKER_ORG_IDS` — optional comma-separated tenant restriction;
//!   unset/empty discovers active tenants bound to this worker on every poll
//! - `LUMIERE_EXPENSE_WORKER_COMPANIES` — explicit `org:company` enablement pairs
//! - `LUMIERE_EXPENSE_WORKER_POLL_SECS` — poll interval (default 15)
//! - `LUMIERE_EXPENSE_WORKER_PORT` — health port (default 8092)
//! - `LUMIERE_EXPENSE_WORKER_BATCH` — max intents per org per tick (default 20)

use serde::Deserialize;
use serde_json::json;

use crate::{
    integration_worker::{self, IntegrationWorkerSpec, ScheduledService},
    state::AppState,
    worker_provisioning::{now_micros, sha256_hex, ExecutionTrigger, WorkerKind},
};

#[derive(Debug, Deserialize)]
struct PendingExpenseIntentRow {
    id: u64,
    #[serde(alias = "organizationId")]
    organization_id: u64,
    #[serde(alias = "companyId")]
    company_id: u64,
    #[serde(alias = "intentType")]
    intent_type: String,
    status: String,
    #[serde(alias = "idempotencyKey")]
    idempotency_key: String,
    payload: String,
}

#[derive(Debug, PartialEq, Eq)]
struct ExpenseBatchPlan {
    authorized: Vec<usize>,
    denied_companies: Vec<u64>,
}

/// Start the expense integration worker.
pub async fn serve() -> anyhow::Result<()> {
    integration_worker::serve(IntegrationWorkerSpec {
        env_prefix: "EXPENSE",
        default_port: 8092,
        reducer_name: "apply_pending_expense_integration_intents",
        service_name: crate::service_identity::EXPENSE_WORKER_SERVICE,
        worker_kind: WorkerKind::ExpenseIntegration,
        log_label: "expense integration worker",
    })
    .await
}

/// Evaluate pending expense intents for one organization under strict per-company
/// provisioning rules. Fails closed if any pending intent in the batch belongs
/// to an unprovisioned or revoked company so org-scoped batch apply never crosses
/// company enablement boundaries.
pub(crate) async fn process_org_batch(
    state: &AppState,
    service: &ScheduledService,
    batch: u32,
) -> anyhow::Result<usize> {
    let organization_id = service.organization_id();
    let cap = batch.clamp(1, 50);
    let rows = service
        .client()
        .query_sql(&format!(
            "SELECT id, organization_id, company_id, intent_type, status, idempotency_key, payload \
             FROM expense_integration_intent \
             WHERE organization_id = {organization_id} AND status = 'pending' LIMIT {cap}"
        ))
        .await?
        .into_iter()
        .map(serde_json::from_value::<PendingExpenseIntentRow>)
        .collect::<Result<Vec<_>, _>>()?;

    let now = now_micros();
    let plan = plan_company_scoped_expense_batch(state, organization_id, &rows, now);
    if !plan.denied_companies.is_empty() {
        tracing::warn!(
            organization_id,
            denied_companies = ?plan.denied_companies,
            "expense batch blocked: pending intents exist for unprovisioned or revoked companies"
        );
        return Ok(0);
    }
    if plan.authorized.is_empty() {
        return Ok(0);
    }

    let mut applied_count = 0usize;
    let mut reducer_invoked = false;
    for index in plan.authorized {
        let row = &rows[index];
        let job_key = expense_job_key(organization_id, row);
        let payload_hash = sha256_hex(row.payload.as_bytes());
        let batch_cap = cap;
        let outcome = state
            .worker_provisioning
            .execute_once(
                organization_id,
                row.company_id,
                WorkerKind::ExpenseIntegration,
                ExecutionTrigger::Scheduled,
                &job_key,
                &payload_hash,
                now,
                |_grant| async move {
                    if !reducer_invoked {
                        service
                            .revalidate()
                            .await
                            .map_err(|error| error.to_string())?;
                        service
                            .call(
                                "apply_pending_expense_integration_intents",
                                json!([organization_id, batch_cap]),
                            )
                            .await
                            .map_err(|error| error.to_string())?;
                    }
                    Ok(format!(
                        "expense-intent:{}:{}:{}",
                        row.company_id, row.id, row.intent_type
                    ))
                },
            )
            .await
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        if outcome.did_execute() {
            reducer_invoked = true;
            applied_count += 1;
        }
    }
    Ok(applied_count)
}

fn expense_job_key(organization_id: u64, row: &PendingExpenseIntentRow) -> String {
    format!(
        "expense-intent:{organization_id}:{}:{}:{}",
        row.company_id, row.id, row.idempotency_key
    )
}

fn plan_company_scoped_expense_batch(
    state: &AppState,
    organization_id: u64,
    rows: &[PendingExpenseIntentRow],
    now: u64,
) -> ExpenseBatchPlan {
    let mut authorized = Vec::new();
    let mut denied_companies = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        if row.organization_id != organization_id || row.status != "pending" {
            continue;
        }
        let job_key = expense_job_key(organization_id, row);
        match state.worker_provisioning.authorize_execution(
            organization_id,
            row.company_id,
            WorkerKind::ExpenseIntegration,
            ExecutionTrigger::Scheduled,
            &job_key,
            now,
        ) {
            Ok(_) => authorized.push(index),
            Err(_) => {
                if !denied_companies.contains(&row.company_id) {
                    denied_companies.push(row.company_id);
                }
            }
        }
    }
    ExpenseBatchPlan {
        authorized,
        denied_companies,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worker_provisioning::{CompanyWorkerGrant, DenialReason, WorkerProvisioningRuntime};
    use std::sync::Arc;

    fn intent_row(id: u64, company_id: u64) -> PendingExpenseIntentRow {
        PendingExpenseIntentRow {
            id,
            organization_id: 7,
            company_id,
            intent_type: "ocr_receipt".into(),
            status: "pending".into(),
            idempotency_key: format!("idem-{id}"),
            payload: r#"{"employee_id":1,"currency_id":1,"storage_key":"receipts/a.pdf"}"#.into(),
        }
    }

    #[test]
    fn expense_batch_blocks_when_unprovisioned_company_has_pending_intent() {
        let runtime = Arc::new(WorkerProvisioningRuntime::disabled());
        runtime
            .provision_company(
                CompanyWorkerGrant::enabled_for(7, 12, WorkerKind::ExpenseIntegration, 300, 1_000)
                    .expect("grant"),
            )
            .expect("provision");
        let state = AppState::new(crate::session::test_support::test_config(None))
            .with_worker_provisioning(runtime.clone());

        let only_provisioned =
            plan_company_scoped_expense_batch(&state, 7, &[intent_row(1, 12)], 2_000);
        assert_eq!(only_provisioned.authorized, vec![0]);
        assert!(only_provisioned.denied_companies.is_empty());

        let mixed = plan_company_scoped_expense_batch(
            &state,
            7,
            &[intent_row(1, 12), intent_row(2, 99)],
            2_000,
        );
        assert_eq!(mixed.denied_companies, vec![99]);
        let audits = runtime.audit_entries(7, 99, WorkerKind::ExpenseIntegration);
        assert_eq!(audits.len(), 1);
        assert_eq!(
            audits[0].outcome,
            crate::worker_provisioning::AuditOutcome::Denied {
                reason: DenialReason::NotProvisioned
            }
        );
    }
}
