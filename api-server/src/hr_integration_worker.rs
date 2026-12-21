//! Polls pending HR integration intents for **non-statutory internal payroll journal
//! handoffs ONLY** and applies verified company-provisioned intents.
//!
//! Regulatory compliance, statutory payroll filings/submissions (`stp`, `esocial`,
//! `cpf`, `sars`, `bank`, `rra`, `vsdc`, `ebm`, country tax rules, and IoT) are
//! strictly out of scope and are explicitly refused with a fail-closed denial audit.
//!
//! Configure with:
//! - `LUMIERE_HR_WORKER_ORG_IDS` — optional comma-separated tenant restriction;
//!   unset/empty discovers active tenants bound to this worker on every poll
//! - `LUMIERE_HR_WORKER_COMPANIES` — explicit `org:company` enablement pairs
//! - `LUMIERE_HR_WORKER_POLL_SECS` — poll interval (default 15)
//! - `LUMIERE_HR_WORKER_PORT` — health port (default 8094)
//! - `LUMIERE_HR_WORKER_BATCH` — max intents per org per tick (default 20)

use serde::Deserialize;
use serde_json::json;

use crate::{
    integration_worker::{self, IntegrationWorkerSpec, ScheduledService},
    state::AppState,
    worker_provisioning::{
        now_micros, validate_hr_non_statutory_handoff, ExecutionTrigger, VerifiedHrPayrollHandoff,
        WorkerKind,
    },
};

#[derive(Debug, Deserialize)]
struct PendingHrIntentRow {
    id: u64,
    #[serde(alias = "organizationId")]
    organization_id: u64,
    #[serde(alias = "companyId")]
    company_id: u64,
    #[serde(alias = "intentKind")]
    intent_kind: String,
    status: String,
    #[serde(alias = "idempotencyKey")]
    idempotency_key: String,
    payload: String,
}

/// Start the HR non-statutory payroll journal handoff worker.
pub async fn serve() -> anyhow::Result<()> {
    integration_worker::serve(IntegrationWorkerSpec {
        env_prefix: "HR",
        default_port: 8094,
        reducer_name: "apply_pending_hr_integration_intents",
        service_name: crate::service_identity::HR_WORKER_SERVICE,
        worker_kind: WorkerKind::HrPayrollHandoff,
        log_label: "hr payroll journal handoff worker",
    })
    .await
}

/// Inspect pending HR intents for one organization and apply ONLY those that:
/// 1. Pass strict non-statutory internal payroll journal handoff validation, AND
/// 2. Belong to a company explicitly provisioned with active permissions for `hr_payroll_handoff`.
///
/// Each admitted intent is executed individually via `apply_hr_integration_intent`
/// and recorded under one deterministic receipt so replays produce zero duplicate handoffs.
pub(crate) async fn process_org_batch(
    state: &AppState,
    service: &ScheduledService,
    batch: u32,
) -> anyhow::Result<usize> {
    let organization_id = service.organization_id();
    let cap = if batch == 0 { 20 } else { batch.min(100) };
    let rows = service
        .client()
        .query_sql(&format!(
            "SELECT id, organization_id, company_id, intent_kind, status, idempotency_key, payload \
             FROM hr_integration_intent \
             WHERE organization_id = {organization_id} AND status = 'pending' LIMIT {cap}"
        ))
        .await?
        .into_iter()
        .map(serde_json::from_value::<PendingHrIntentRow>)
        .collect::<Result<Vec<_>, _>>()?;

    let now = now_micros();
    let mut applied = 0usize;
    for row in rows {
        if row.organization_id != organization_id || row.status != "pending" {
            continue;
        }
        let job_key = hr_job_key(organization_id, &row);
        let verified = match admit_hr_intent(state, organization_id, &row, &job_key, now) {
            Some(verified) => verified,
            None => continue,
        };
        let intent_id = row.id;
        let journal_ref = verified.journal_batch_ref.clone();
        match state
            .worker_provisioning
            .execute_once(
                organization_id,
                row.company_id,
                WorkerKind::HrPayrollHandoff,
                ExecutionTrigger::Scheduled,
                &job_key,
                &verified.payload_sha256,
                now,
                |_grant| async move {
                    service
                        .revalidate()
                        .await
                        .map_err(|error| error.to_string())?;
                    service
                        .call(
                            "apply_hr_integration_intent",
                            json!([organization_id, intent_id]),
                        )
                        .await
                        .map_err(|error| error.to_string())?;
                    Ok(journal_ref)
                },
            )
            .await
        {
            Ok(outcome) if outcome.did_execute() => {
                applied += 1;
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(
                    organization_id,
                    company_id = row.company_id,
                    intent_id = row.id,
                    %error,
                    "HR payroll journal handoff skipped or denied"
                );
            }
        }
    }
    Ok(applied)
}

fn hr_job_key(organization_id: u64, row: &PendingHrIntentRow) -> String {
    format!(
        "hr-handoff:{organization_id}:{}:{}:{}",
        row.company_id, row.id, row.idempotency_key
    )
}

fn admit_hr_intent(
    state: &AppState,
    organization_id: u64,
    row: &PendingHrIntentRow,
    job_key: &str,
    now: u64,
) -> Option<VerifiedHrPayrollHandoff> {
    // Enforce non-statutory boundary first so statutory filings are explicitly
    // audited as StatutoryOperationForbidden even if a company is enabled.
    let verified =
        match validate_hr_non_statutory_handoff(&row.intent_kind, row.company_id, &row.payload) {
            Ok(verified) => verified,
            Err((reason, detail)) => {
                let _ = state.worker_provisioning.record_denial(
                    organization_id,
                    row.company_id,
                    WorkerKind::HrPayrollHandoff,
                    ExecutionTrigger::Scheduled,
                    job_key,
                    reason,
                    detail,
                    now,
                );
                return None;
            }
        };
    if state
        .worker_provisioning
        .authorize_execution(
            organization_id,
            row.company_id,
            WorkerKind::HrPayrollHandoff,
            ExecutionTrigger::Scheduled,
            job_key,
            now,
        )
        .is_err()
    {
        return None;
    }
    Some(verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worker_provisioning::{
        AuditOutcome, CompanyWorkerGrant, DenialReason, WorkerProvisioningRuntime,
    };
    use std::sync::Arc;

    #[test]
    fn hr_worker_admits_non_statutory_journal_and_rejects_statutory_filing() {
        let runtime = Arc::new(WorkerProvisioningRuntime::disabled());
        runtime
            .provision_company(
                CompanyWorkerGrant::enabled_for(7, 12, WorkerKind::HrPayrollHandoff, 300, 1_000)
                    .expect("grant"),
            )
            .expect("provision");
        let state = AppState::new(crate::session::test_support::test_config(None))
            .with_worker_provisioning(runtime.clone());

        let valid = PendingHrIntentRow {
            id: 41,
            organization_id: 7,
            company_id: 12,
            intent_kind: "partner_payroll".into(),
            status: "pending".into(),
            idempotency_key: "jrn-41".into(),
            payload: r#"{"company_id":12,"journal_batch_ref":"PAY-2026-12","gross_wage":5000,"net_wage":4100}"#.into(),
        };
        let admitted = admit_hr_intent(&state, 7, &valid, "hr-handoff:7:12:41:jrn-41", 2_000);
        assert!(admitted.is_some());

        let statutory = PendingHrIntentRow {
            id: 42,
            organization_id: 7,
            company_id: 12,
            intent_kind: "stp".into(),
            status: "pending".into(),
            idempotency_key: "stp-42".into(),
            payload: r#"{"company_id":12,"journal_batch_ref":"STP-2026-12"}"#.into(),
        };
        let rejected = admit_hr_intent(&state, 7, &statutory, "hr-handoff:7:12:42:stp-42", 2_500);
        assert!(rejected.is_none());
        let audits = runtime.audit_entries(7, 12, WorkerKind::HrPayrollHandoff);
        assert_eq!(audits.len(), 1);
        assert_eq!(
            audits[0].outcome,
            AuditOutcome::Denied {
                reason: DenialReason::StatutoryOperationForbidden
            }
        );
    }
}
