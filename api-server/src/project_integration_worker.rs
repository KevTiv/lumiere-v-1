//! Quarantines legacy project integration requests. No provider dispatch or receipt verification is configured.
//!
//! Configure with:
//! - `LUMIERE_PROJECT_WORKER_ORG_IDS` — optional comma-separated tenant restriction;
//!   unset/empty discovers active tenants bound to this worker on every poll
//! - `LUMIERE_PROJECT_WORKER_POLL_SECS` — poll interval (default 15)
//! - `LUMIERE_PROJECT_WORKER_PORT` — health port (default 8093)
//! - `LUMIERE_PROJECT_WORKER_BATCH` — max intents per org per tick (default 20)

use crate::integration_worker::{self, IntegrationWorkerSpec};

// Never include the manual provider probe in the deployed worker.
#[cfg(test)]
mod google_calendar_sandbox;

/// Start the project integration worker.
pub async fn serve() -> anyhow::Result<()> {
    integration_worker::serve(IntegrationWorkerSpec {
        env_prefix: "PROJECT",
        default_port: 8093,
        reducer_name: "apply_pending_project_integration_intents",
        service_name: crate::service_identity::PROJECT_WORKER_SERVICE,
        log_label: "project integration worker",
    })
    .await
}
