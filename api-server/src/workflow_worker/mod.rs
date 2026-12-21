//! Workflow delivery worker for published schedules, timers and optional external actions.
//!
//! Cycle: discover schedules and timers → authorize per organization → start due workflows → fire due timers → (if enabled)
//! claim workflow-external jobs → adapter → atomic queue and outbox receipt.
//!
//! External dispatch defaults **off** (`LUMIERE_WORKFLOW_EXTERNAL_DISPATCH_ENABLED`).
//! When on, optional company/action allowlists and `LUMIERE_WORKFLOW_EXTERNAL_WEBHOOK_URL`
//! gate real HTTP delivery (fail-closed action allowlist when webhook is set).

mod adapter;
mod cycle_counts;
mod outbox;
mod record_reference;
mod schedules;
#[cfg(test)]
mod tests;
mod timers;

use self::{outbox::dispatch_external_jobs, timers::fire_due_timers};
use crate::{config::Config, integration_worker::ScheduledService, state::AppState};
use axum::{http::StatusCode, routing::get, Router};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::BTreeSet,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
const QUEUE_NAME: &str = "workflow-external";
const JOB_TYPE: &str = "workflow.external_action";
const BATCH_SIZE: usize = 20;
const ORGANIZATION_SCAN_LIMIT: usize = 100;
pub(super) const DISCOVERY_SCAN_LIMIT: usize = 1000;
/// Cap per-cycle bounded primary-key windows so discovery stays bounded while
/// still covering dense tables without starving newer records.
pub(super) const MAX_DISCOVERY_WINDOWS_PER_CYCLE: usize = 16;

/// Build a bounded primary-key window query without SpacetimeDB sum-type SQL
/// literals. SpacetimeDB SQL cannot parse string literals into `SpacetimeType`
/// sum enums (such as `WorkflowTimerStatus`, `WorkflowOutboxStatus`, or
/// `WorkflowVersionStatus`), so callers must scan primary-key ranges and
/// inspect the decoded enum variant in Rust.
pub(super) fn bounded_enum_window_sql(
    table: &str,
    columns: &str,
    after_id: u64,
    through_id: u64,
    limit: usize,
) -> String {
    format!(
        "SELECT {columns} FROM {table} WHERE id > {after_id} AND id <= {through_id} LIMIT {limit}"
    )
}

pub(super) fn next_scan_cursor(through_id: u64, has_later_rows: bool) -> u64 {
    if has_later_rows {
        through_id
    } else {
        0
    }
}

/// Read bounded primary-key windows from a table whose status column is a
/// SpacetimeDB sum enum. Every window `(after_id, through_id]` holds at most
/// `DISCOVERY_SCAN_LIMIT` distinct primary keys, guaranteeing lossless scans
/// even over SpacetimeDB's unordered HTTP SQL interface.
pub(super) async fn scan_enum_table_windows(
    source_stdb: &stdb_client::StdbClient,
    table: &str,
    columns: &str,
    cursor: &mut u64,
) -> anyhow::Result<Vec<serde_json::Value>> {
    let mut collected = Vec::new();
    for _ in 0..MAX_DISCOVERY_WINDOWS_PER_CYCLE {
        let after_id = *cursor;
        let through_id = after_id.saturating_add(DISCOVERY_SCAN_LIMIT as u64);
        let sql =
            bounded_enum_window_sql(table, columns, after_id, through_id, DISCOVERY_SCAN_LIMIT);
        let rows = source_stdb.query_sql(&sql).await?;
        collected.extend(rows);
        let has_later_rows = !source_stdb
            .query_sql(&format!(
                "SELECT id FROM {table} WHERE id > {through_id} LIMIT 1"
            ))
            .await?
            .is_empty();
        *cursor = next_scan_cursor(through_id, has_later_rows);
        if *cursor == 0 {
            break;
        }
    }
    Ok(collected)
}

#[derive(Debug, Default)]
struct DiscoveryCursors {
    timers_after_id: u64,
    outbox_after_id: u64,
    queue_jobs_after_id: u64,
    schedules_after_id: u64,
}

#[derive(Debug, Deserialize)]
struct WorkerRow {
    id: u64,
}

#[derive(Debug, Deserialize)]
struct WorkOrganizationRow {
    #[serde(alias = "organizationId")]
    organization_id: u64,
    status: String,
}

#[derive(Debug, Deserialize)]
struct QueueJobDiscoveryRow {
    #[serde(alias = "organizationId")]
    organization_id: u64,
    #[serde(alias = "queueName")]
    queue_name: String,
    #[serde(alias = "jobType")]
    job_type: String,
    status: String,
}

/// Start the polling worker and its internal health endpoint.
pub async fn serve() -> anyhow::Result<()> {
    let config = Config::from_nonreporting_worker_env()?;
    let worker_token = config.require_dedicated_worker_token("STDB_WORKFLOW_WORKER_TOKEN")?;
    if config.stdb_server_token.is_none() {
        anyhow::bail!("STDB_SERVER_TOKEN is required for workflow worker private source reads");
    }
    let port = config.workflow_worker_port;
    let mut app_state = AppState::new(config);
    // Never forward an authorized projection to a redirect target.
    app_state.http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let source_stdb = app_state.stdb.clone();
    app_state.stdb = app_state.stdb.with_token(worker_token);
    let state = Arc::new(app_state);
    let ready = Arc::new(AtomicBool::new(false));
    let shutting_down = Arc::new(AtomicBool::new(false));
    let worker_state = state.clone();
    let worker_source_stdb = source_stdb.clone();
    let worker_ready = ready.clone();
    let worker_shutdown = shutting_down.clone();
    tokio::spawn(async move {
        let mut rotation_cursor = 0;
        let mut next_rotation_poll = 0;
        let mut last_schedule_check = None;
        let mut discovery_cursors = DiscoveryCursors::default();
        let mut cycle_count_healthy = true;
        loop {
            if worker_shutdown.load(Ordering::Relaxed) {
                break;
            }
            if now_micros() >= next_rotation_poll {
                next_rotation_poll = now_micros().saturating_add(60_000_000);
                match cycle_counts::dispatch(
                    &worker_state,
                    &worker_source_stdb,
                    &worker_shutdown,
                    &mut rotation_cursor,
                )
                .await
                {
                    Ok(()) => {
                        cycle_count_healthy = true;
                    }
                    Err(error) => {
                        cycle_count_healthy = false;
                        worker_ready.store(false, Ordering::Relaxed);
                        tracing::error!(%error, "cycle count discovery failed");
                    }
                }
            }
            match process_cycle(
                &worker_state,
                &worker_source_stdb,
                &worker_shutdown,
                &mut last_schedule_check,
                &mut discovery_cursors,
            )
            .await
            {
                Ok(_) => worker_ready.store(cycle_count_healthy, Ordering::Relaxed),
                Err(error) => {
                    worker_ready.store(false, Ordering::Relaxed);
                    tracing::error!(%error, "workflow worker cycle failed");
                }
            }
            tokio::time::sleep(Duration::from_secs(
                worker_state.config.workflow_worker_poll_secs,
            ))
            .await;
        }
    });

    let app = Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route(
            "/health/ready",
            get({
                let ready = ready.clone();
                move || {
                    let ready = ready.clone();
                    async move {
                        if ready.load(Ordering::Relaxed) {
                            StatusCode::OK
                        } else {
                            StatusCode::SERVICE_UNAVAILABLE
                        }
                    }
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await?;
    tracing::info!(
        port,
        dispatch_enabled = state.config.workflow_external_dispatch_enabled,
        "workflow worker listening"
    );
    axum::serve(listener, app).await?;
    shutting_down.store(true, Ordering::Relaxed);
    Ok(())
}

async fn process_cycle(
    state: &AppState,
    source_stdb: &stdb_client::StdbClient,
    shutting_down: &AtomicBool,
    last_schedule_check: &mut Option<chrono::DateTime<chrono::Utc>>,
    cursors: &mut DiscoveryCursors,
) -> anyhow::Result<()> {
    // Continue independent work after a tenant failure while surfacing a
    // degraded worker through the existing readiness probe.
    let mut failed = false;
    let mut org_ids = resolve_org_ids(state, source_stdb, cursors).await?;
    let schedule_now = chrono::Utc::now();
    let due = match schedules::due_versions(
        source_stdb,
        &state.config.workflow_worker_org_ids,
        *last_schedule_check,
        schedule_now,
        &mut cursors.schedules_after_id,
    )
    .await
    {
        Ok(due) => {
            *last_schedule_check = Some(schedule_now);
            due
        }
        Err(error) => {
            failed = true;
            tracing::error!(%error, "workflow schedule discovery failed");
            Default::default()
        }
    };
    org_ids.extend(due.keys().copied());
    org_ids.sort_unstable();
    org_ids.dedup();
    for organization_id in org_ids {
        if shutting_down.load(Ordering::Relaxed) {
            break;
        }
        let service = match ScheduledService::authorize(
            state,
            organization_id,
            crate::service_identity::WORKFLOW_WORKER_SERVICE,
        )
        .await
        {
            Ok(service) => service,
            Err(error) => {
                failed = true;
                tracing::warn!(%error, organization_id, "workflow worker authorization failed");
                continue;
            }
        };
        for version in due.get(&organization_id).into_iter().flatten() {
            if shutting_down.load(Ordering::Relaxed) {
                return Ok(());
            }
            if let Err(error) = service
                .call("run_workflow_schedule", json!([organization_id, version]))
                .await
            {
                failed = true;
                tracing::warn!(%error, organization_id, version, "scheduled workflow failed");
            }
        }
        if let Err(error) = fire_due_timers(source_stdb, &service).await {
            failed = true;
            tracing::warn!(%error, organization_id, "workflow timer polling failed");
        }
        if let Err(error) = timers::run_formalities(source_stdb, &service).await {
            failed = true;
            tracing::warn!(%error, organization_id, "formality worker polling failed");
        }
        if state.config.workflow_external_dispatch_enabled
            && state.config.workflow_external_webhook_url.is_some()
        {
            let outcome = async {
                let worker_id = ensure_worker_registration(state, &service).await?;
                dispatch_external_jobs(state, source_stdb, &service, worker_id, shutting_down).await
            }
            .await;
            if let Err(error) = outcome {
                failed = true;
                tracing::warn!(%error, organization_id, "workflow external dispatch failed");
            }
        }
    }
    anyhow::ensure!(!failed, "workflow cycle completed with errors");
    Ok(())
}

async fn resolve_org_ids(
    state: &AppState,
    source_stdb: &stdb_client::StdbClient,
    cursors: &mut DiscoveryCursors,
) -> anyhow::Result<Vec<u64>> {
    if !state.config.workflow_worker_org_ids.is_empty() {
        return Ok(state.config.workflow_worker_org_ids.clone());
    }
    let mut timers = scan_enum_table_windows(
        source_stdb,
        "workflow_timer",
        "organization_id, status",
        &mut cursors.timers_after_id,
    )
    .await?;
    let now = now_micros();
    timers.extend(source_stdb.query_sql(&format!("SELECT organization_id, status FROM formal_job WHERE next_micros <= {now} LIMIT 1000")).await?);
    let (outboxes, queue_jobs) = if state.config.workflow_external_dispatch_enabled
        && state.config.workflow_external_webhook_url.is_some()
    {
        let outboxes = scan_enum_table_windows(
            source_stdb,
            "workflow_outbox",
            "organization_id, status",
            &mut cursors.outbox_after_id,
        )
        .await?;
        let queue_jobs = scan_enum_table_windows(
            source_stdb,
            "queue_job",
            "organization_id, queue_name, job_type, status",
            &mut cursors.queue_jobs_after_id,
        )
        .await?;
        (outboxes, queue_jobs)
    } else {
        (Vec::new(), Vec::new())
    };
    let decode = |row| serde_json::from_value::<WorkOrganizationRow>(row);
    let mut org_ids = pending_organization_ids(
        timers
            .into_iter()
            .map(decode)
            .collect::<Result<Vec<_>, _>>()?,
        outboxes
            .into_iter()
            .map(decode)
            .collect::<Result<Vec<_>, _>>()?,
    );
    let retried_orgs = pending_external_queue_organization_ids(
        queue_jobs
            .into_iter()
            .map(serde_json::from_value::<QueueJobDiscoveryRow>)
            .collect::<Result<Vec<_>, _>>()?,
    );
    org_ids.extend(retried_orgs);
    Ok(org_ids
        .into_iter()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .take(ORGANIZATION_SCAN_LIMIT)
        .collect())
}

fn pending_external_queue_organization_ids(rows: Vec<QueueJobDiscoveryRow>) -> Vec<u64> {
    rows.into_iter()
        .filter(|row| {
            row.queue_name == QUEUE_NAME
                && row.job_type == JOB_TYPE
                && matches!(row.status.as_str(), "Pending" | "Leased")
        })
        .map(|row| row.organization_id)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .take(ORGANIZATION_SCAN_LIMIT)
        .collect()
}

fn pending_organization_ids(
    timers: Vec<WorkOrganizationRow>,
    outboxes: Vec<WorkOrganizationRow>,
) -> Vec<u64> {
    timers
        .into_iter()
        .filter(|row| matches!(row.status.as_str(), "Pending" | "Leased"))
        .chain(
            outboxes
                .into_iter()
                .filter(|row| row.status == "AwaitingDelivery"),
        )
        .map(|row| row.organization_id)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .take(ORGANIZATION_SCAN_LIMIT)
        .collect()
}

async fn ensure_worker_registration(
    state: &AppState,
    service: &ScheduledService,
) -> anyhow::Result<u64> {
    let organization_id = service.organization_id();
    let name = state.config.workflow_worker_name.replace('\'', "''");
    let rows = service
        .client()
        .query_sql(&format!(
            "SELECT id FROM queue_worker WHERE organization_id = {organization_id} \
             AND name = '{name}' AND is_active = true LIMIT 1"
        ))
        .await?;
    if let Some(row) = rows.into_iter().next() {
        let worker: WorkerRow = serde_json::from_value(row)?;
        service
            .call("worker_heartbeat", json!([organization_id, worker.id]))
            .await?;
        return Ok(worker.id);
    }
    service
        .call(
            "register_queue_worker",
            json!([
                organization_id,
                {
                    "company_id": {"none": []},
                    "name": state.config.workflow_worker_name,
                    "queues": [QUEUE_NAME],
                    "metadata": {"some": json!({ "service": "workflow-worker" }).to_string()},
                }
            ]),
        )
        .await?;
    let rows = service
        .client()
        .query_sql(&format!(
            "SELECT id FROM queue_worker WHERE organization_id = {organization_id} \
             AND name = '{name}' AND is_active = true LIMIT 1"
        ))
        .await?;
    let worker: WorkerRow = serde_json::from_value(
        rows.into_iter()
            .next()
            .ok_or_else(|| anyhow::anyhow!("workflow worker registration missing"))?,
    )?;
    Ok(worker.id)
}

fn now_micros() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_micros() as u64
}
