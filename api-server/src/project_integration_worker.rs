//! Quarantine legacy project requests and process newly authorized deliveries.
//! Calendar and export bindings are disabled by default. See
//! docs/plans/project-calendar-worker.md and docs/project-export-bridge.md.
//!
//! Configure with:
//! - `LUMIERE_PROJECT_WORKER_ORG_IDS` — optional comma-separated tenant restriction;
//!   unset/empty discovers active tenants bound to this worker on every poll
//! - `LUMIERE_PROJECT_WORKER_POLL_SECS` — poll interval (default 15)
//! - `LUMIERE_PROJECT_WORKER_PORT` — health port (default 8095)
//! - `LUMIERE_PROJECT_WORKER_BATCH` — max intents per org per tick (default 20)

use anyhow::{anyhow, ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::integration_worker::{self, IntegrationWorkerSpec, ScheduledService};
use crate::service_identity::PROJECT_WORKER_SERVICE;
use crate::state::AppState;
use crate::worker_provisioning::{now_micros, sha256_hex, ExecutionTrigger, WorkerKind};

mod export_bridge;
mod google_calendar;

// Never include the manual provider probe in the deployed worker.
#[cfg(test)]
mod google_calendar_sandbox;

/// Start the project integration worker.
pub async fn serve() -> anyhow::Result<()> {
    integration_worker::serve(IntegrationWorkerSpec {
        env_prefix: "PROJECT",
        default_port: 8095,
        reducer_name: "apply_pending_project_integration_intents",
        service_name: crate::service_identity::PROJECT_WORKER_SERVICE,
        worker_kind: WorkerKind::ProjectIntegration,
        log_label: "project integration worker",
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    id: u64,
    organization_id: u64,
    company_id: u64,
    project_id: u64,
    intent_type: String,
    status: String,
    payload: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    #[serde(flatten)]
    intent: Delivery,
    attempt_count: u32,
    result_ref: Option<String>,
    create_date: Value,
    write_date: Value,
}

#[derive(Debug, PartialEq, Eq)]
enum Next {
    Claim,
    Lookup,
    Wait,
}

enum Provider {
    Calendar(google_calendar::GoogleCalendar),
    Export(export_bridge::ExportBridge),
}

#[derive(Clone, Copy)]
struct Scope {
    org: u64,
    company: u64,
    operation: &'static str,
    provider: &'static str,
}

impl Provider {
    fn scope(&self) -> Scope {
        match self {
            Self::Calendar(adapter) => Scope {
                org: adapter.organization_id(),
                company: adapter.company_id(),
                operation: "calendar_sync",
                provider: "google_calendar",
            },
            Self::Export(adapter) => Scope {
                org: adapter.organization_id(),
                company: adapter.company_id(),
                operation: adapter.intent_type(),
                provider: adapter.provider_key(),
            },
        }
    }

    fn delivery_id(&self, intent: &Delivery) -> String {
        match self {
            Self::Calendar(adapter) => adapter.delivery_id(intent),
            Self::Export(adapter) => adapter.delivery_id(intent),
        }
    }

    async fn dispatch_one(
        &self,
        state: &AppState,
        service: &ScheduledService,
        row: Candidate,
    ) -> Result<Next> {
        let scope = self.scope();
        let intent = &row.intent;
        let key = self.delivery_id(intent);
        let next = row.next(scope, &key, chrono::Utc::now().timestamp_micros())?;
        if next == Next::Wait {
            return Ok(next);
        }
        let trigger = if next == Next::Lookup {
            ExecutionTrigger::DowntimeRecovery
        } else {
            ExecutionTrigger::Scheduled
        };
        let job_key = format!(
            "project-delivery:{}:{}:{}:{key}",
            scope.org, scope.company, intent.id
        );
        let payload_hash = sha256_hex(intent.payload.as_bytes());
        let delivery_result = state
            .worker_provisioning
            .execute_once(
                scope.org,
                scope.company,
                WorkerKind::ProjectIntegration,
                trigger,
                &job_key,
                &payload_hash,
                now_micros(),
                |_grant| async {
                    if next == Next::Claim {
                        // An error or lost acknowledgement is never permission to send.
                        service
                            .call(
                                "claim_project_delivery",
                                json!([scope.org, scope.company, intent.id, scope.provider, key]),
                            )
                            .await
                            .map_err(|_| "project delivery claim unavailable".to_owned())?;
                    }
                    service
                        .revalidate()
                        .await
                        .map_err(|error| error.to_string())?;
                    let recovery = next == Next::Lookup;
                    let delivered = match self {
                        Self::Calendar(adapter) => adapter.deliver(intent, &key, recovery).await,
                        Self::Export(adapter) => adapter.deliver(intent, &key, recovery).await,
                    };
                    let (status, receipt) = match delivered {
                        Ok(reference) if !reference.trim().is_empty() => ("verified", reference),
                        _ => ("review_required", String::new()),
                    };
                    service
                        .call(
                            "record_project_delivery",
                            json!([
                                scope.org,
                                scope.company,
                                intent.id,
                                scope.provider,
                                key,
                                status,
                                receipt
                            ]),
                        )
                        .await
                        .map_err(|_| "project delivery recording unavailable".to_owned())?;
                    Ok(if receipt.is_empty() {
                        format!("{status}:{key}")
                    } else {
                        receipt
                    })
                },
            )
            .await;
        match delivery_result {
            Ok(_) => Ok(next),
            Err(error) => Err(anyhow!("{error}")),
        }
    }
}

impl Candidate {
    // The reducer is authoritative for expiry and the atomic claim. The worker
    // also checks the row before using credentials, including lookup-only recovery.
    fn next(&self, scope: Scope, key: &str, now: i64) -> Result<Next> {
        const QUEUE_TTL_MICROS: i64 = 15 * 60 * 1_000_000;
        const RECOVERY_DELAY_MICROS: i64 = 2 * 60 * 1_000_000;
        let intent = &self.intent;
        ensure!(
            intent.organization_id == scope.org
                && intent.company_id == scope.company
                && intent.intent_type == scope.operation
                && intent.project_id != 0
                && intent.id != 0,
            "project delivery scope mismatch"
        );
        let timestamp = if intent.status == "delivery_claimed" {
            &self.write_date
        } else {
            &self.create_date
        };
        let updated = crate::session::timestamp_micros(timestamp)
            .filter(|value| *value > 0)
            .ok_or_else(|| anyhow!("invalid project delivery timestamp"))?;
        let age = now.saturating_sub(updated);
        match (intent.status.as_str(), self.attempt_count) {
            ("delivery_queued", 0) if self.result_ref.is_none() => {
                Ok(if (0..QUEUE_TTL_MICROS).contains(&age) {
                    Next::Claim
                } else {
                    Next::Wait
                })
            }
            ("delivery_claimed", 1) if self.result_ref.as_deref() == Some(key) => {
                Ok(if age >= RECOVERY_DELAY_MICROS {
                    Next::Lookup
                } else {
                    Next::Wait
                })
            }
            _ => Err(anyhow!("invalid project delivery state")),
        }
    }
}

pub(crate) struct ProjectDeliveries(Vec<Provider>);

impl ProjectDeliveries {
    pub(crate) fn from_env() -> Result<Self> {
        let calendars = google_calendar::GoogleCalendar::from_env()?
            .into_iter()
            .map(Provider::Calendar);
        let exports = export_bridge::ExportBridge::from_env()?
            .into_iter()
            .map(Provider::Export);
        Ok(Self(calendars.chain(exports).collect()))
    }

    pub(crate) async fn dispatch(
        &self,
        state: &AppState,
        service: &ScheduledService,
        batch: u32,
    ) -> Result<()> {
        ensure!(
            service.service_name() == PROJECT_WORKER_SERVICE,
            "wrong project service identity"
        );
        let mut remaining = if batch == 0 { 20 } else { batch.min(100) };
        let mut failures = 0;
        for provider in &self.0 {
            let scope = provider.scope();
            if service.organization_id() != scope.org {
                continue;
            }
            let scope_key = format!(
                "project-scope:{}:{}:{}",
                scope.org, scope.company, scope.operation
            );
            if let Err(error) = state.worker_provisioning.authorize_execution(
                scope.org,
                scope.company,
                WorkerKind::ProjectIntegration,
                ExecutionTrigger::Scheduled,
                &scope_key,
                now_micros(),
            ) {
                tracing::warn!(
                    organization_id = scope.org,
                    company_id = scope.company,
                    provider = scope.provider,
                    %error,
                    "project integration company provisioning denied; skipping dispatch"
                );
                continue;
            }
            // Only numeric scope IDs and fixed adapter/status constants enter SQL.
            for status in ["delivery_claimed", "delivery_queued"] {
                if remaining == 0 {
                    break;
                }
                let rows = service.client().query_sql(&format!(
                    "SELECT id, organization_id, company_id, project_id, intent_type, status, payload, result_ref, attempt_count, create_date, write_date \
                     FROM project_integration_intent WHERE organization_id = {} AND company_id = {} \
                     AND intent_type = '{}' AND status = '{status}' LIMIT {remaining}",
                    scope.org, scope.company, scope.operation
                )).await.map_err(|_| anyhow!("project delivery query unavailable"))?;
                for value in rows.into_iter().take(remaining as usize) {
                    let row: Candidate = serde_json::from_value(value)
                        .map_err(|_| anyhow!("malformed project delivery row"))?;
                    ensure!(
                        row.intent.status == status,
                        "unexpected project delivery status"
                    );
                    let intent_id = row.intent.id;
                    let project_id = row.intent.project_id;
                    match provider.dispatch_one(state, service, row).await {
                        Ok(Next::Wait) => continue,
                        Ok(_) => (),
                        Err(error) => {
                            tracing::warn!(
                                intent_id,
                                project_id,
                                organization_id = scope.org,
                                company_id = scope.company,
                                provider = scope.provider,
                                operation = scope.operation,
                                %error,
                                "project integration dispatch failed"
                            );
                            failures += 1;
                        }
                    }
                    remaining = remaining.saturating_sub(1);
                }
            }
        }
        ensure!(failures == 0, "project delivery processing incomplete");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCOPE: Scope = Scope {
        org: 17,
        company: 9,
        operation: "calendar_sync",
        provider: "google_calendar",
    };

    fn candidate(status: &str, reference: Option<&str>, age_seconds: i64) -> Candidate {
        serde_json::from_value(json!({
            "id": 29, "organizationId":17, "companyId":9, "projectId":41,
            "intentType":"calendar_sync","status":status,"payload":"{}","resultRef": reference,
            "attemptCount":u32::from(status == "delivery_claimed"),
            "createDate": (2000 - age_seconds) * 1_000_000,
            "writeDate":{"__timestamp_micros_since_unix_epoch__": (2000 - age_seconds) * 1_000_000}
        }))
        .unwrap()
    }

    #[test]
    fn only_a_fresh_unclaimed_queue_row_can_request_dispatch() {
        let decide = |row: Candidate| row.next(SCOPE, "exact", 2_000_000_000);
        let mut already_attempted = candidate("delivery_queued", None, 1);
        already_attempted.attempt_count = 1;
        assert!(decide(already_attempted).is_err());
        let mut old = candidate("delivery_queued", None, 900);
        old.write_date = json!(2_000_000_000);
        assert_eq!(decide(old).unwrap(), Next::Wait);
        assert_eq!(
            decide(candidate("delivery_queued", None, 0)).unwrap(),
            Next::Claim
        );
        assert_eq!(
            decide(candidate("delivery_queued", None, 900)).unwrap(),
            Next::Wait
        );
        assert_eq!(
            decide(candidate("delivery_queued", None, -1)).unwrap(),
            Next::Wait
        );
        assert_eq!(
            decide(candidate("delivery_claimed", Some("exact"), 119)).unwrap(),
            Next::Wait
        );
        assert_eq!(
            decide(candidate("delivery_claimed", Some("exact"), 120)).unwrap(),
            Next::Lookup
        );
        for row in [
            candidate("delivery_claimed", Some("different"), 300),
            candidate("delivery_claimed", None, 300),
            candidate("delivery_queued", Some("exact"), 1),
            candidate("applied", Some("stub:legacy"), 1),
            candidate("pending", None, 1),
            candidate("review_required", Some("exact"), 300),
        ] {
            assert!(decide(row).is_err());
        }
    }

    #[test]
    fn reject_cross_tenant_or_wrong_provider_results_even_after_filtered_sql() {
        let row = candidate("delivery_queued", None, 10);
        for scope in [
            Scope { org: 18, ..SCOPE },
            Scope {
                company: 10,
                ..SCOPE
            },
            Scope {
                operation: "payroll_export",
                ..SCOPE
            },
        ] {
            assert!(row.next(scope, "exact", 2_000_000_000).is_err());
        }
    }
}
