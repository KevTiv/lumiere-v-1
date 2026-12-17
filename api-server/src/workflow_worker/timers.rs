//! Due-timer selection and revision-checked firing.
use super::{now_micros, BATCH_SIZE};
use crate::integration_worker::ScheduledService;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize, Clone)]
pub(super) struct TimerRow {
    pub(super) id: u64,
    #[serde(alias = "organizationId")]
    pub(super) organization_id: u64,
    #[serde(alias = "companyId")]
    pub(super) company_id: u64,
    pub(super) revision: u64,
    #[serde(alias = "instanceId")]
    pub(super) instance_id: u64,
    pub(super) status: String,
    #[serde(alias = "dueAt")]
    pub(super) due_at: Value,
}

#[derive(Debug, Deserialize, Clone)]
struct InstanceRow {
    revision: u64,
    state: String,
}

pub(super) async fn fire_due_timers(
    source_stdb: &stdb_client::StdbClient,
    service: &ScheduledService,
) -> anyhow::Result<()> {
    let organization_id = service.organization_id();
    let rows = source_stdb
        .query_sql(&format!(
            "SELECT id, organization_id, company_id, revision, instance_id, due_at, status \
             FROM workflow_timer WHERE organization_id = {organization_id}"
        ))
        .await?;
    let now = now_micros();
    let mut timers = Vec::with_capacity(rows.len());
    for row in rows {
        let timer = match serde_json::from_value::<TimerRow>(row) {
            Ok(t) => t,
            Err(error) => {
                tracing::warn!(%error, "skip malformed workflow_timer row");
                continue;
            }
        };
        timers.push(timer);
    }
    for timer in select_due_timers(timers, organization_id, now) {
        let Ok(instance_revision) = instance_revision(
            source_stdb,
            organization_id,
            timer.company_id,
            timer.instance_id,
        )
        .await
        else {
            tracing::warn!(timer_id = timer.id, "timer has no active workflow in scope");
            continue;
        };
        let idem = timer_fire_idempotency_key(timer.id, timer.revision);
        if let Err(error) = service
            .call(
                "fire_workflow_timer",
                json!([
                    organization_id,
                    {
                        "company_id": timer.company_id,
                        "timer_id": timer.id,
                        "expected_timer_revision": timer.revision,
                        "expected_instance_revision": instance_revision,
                        "idempotency_key": idem,
                        "correlation_id": format!("workflow-timer:{}", timer.id),
                        "causation_id": {"some": format!("workflow-timer:{}", timer.id)},
                    }
                ]),
            )
            .await
        {
            tracing::debug!(timer_id = timer.id, %error, "fire_workflow_timer skipped");
        }
    }
    Ok(())
}

pub(super) fn select_due_timers(
    mut rows: Vec<TimerRow>,
    organization_id: u64,
    now_micros: u64,
) -> Vec<TimerRow> {
    rows.retain(|row| {
        row.organization_id == organization_id
            && row.status == "Pending"
            && timestamp_value_micros(&row.due_at)
                .is_some_and(|due_at| timer_is_due(due_at, now_micros))
    });
    rows.sort_by_key(|row| (timestamp_value_micros(&row.due_at), row.id));
    rows.truncate(BATCH_SIZE);
    rows
}

pub(super) async fn instance_revision(
    client: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
    instance_id: u64,
) -> anyhow::Result<u64> {
    let rows = client
        .query_sql(&format!(
            "SELECT revision, state FROM workflow_instance WHERE id = {instance_id} \
             AND organization_id = {organization_id} AND company_id = {company_id} LIMIT 1"
        ))
        .await?;
    let row = rows
        .into_iter()
        .next()
        .ok_or_else(|| anyhow::anyhow!("workflow instance {instance_id} missing"))?;
    let instance: InstanceRow = serde_json::from_value(row)?;
    anyhow::ensure!(instance.state == "Active", "workflow instance is terminal");
    Ok(instance.revision)
}

/// True when a pending timer is eligible to fire at `now_micros` (WF-10 clock).
pub(super) fn timer_is_due(due_at_micros: u64, now_micros: u64) -> bool {
    due_at_micros <= now_micros
}

pub(super) fn timer_fire_idempotency_key(timer_id: u64, revision: u64) -> String {
    format!("timer-fire:{timer_id}:{revision}")
}

pub(super) fn timestamp_value_micros(value: &Value) -> Option<u64> {
    if let Some(micros) = value.as_u64() {
        return Some(micros);
    }
    if let Some(obj) = value.as_object() {
        if let Some(micros) = obj
            .get("__timestamp_micros_since_unix_epoch__")
            .and_then(|v| v.as_u64())
            .or_else(|| obj.get("microsSinceUnixEpoch").and_then(|v| v.as_u64()))
        {
            return Some(micros);
        }
    }
    None
}

/// A lost response leaves a short lease. The revision is also the fencing
/// token, so a second poller cannot finish a reclaimed claim.
pub(super) async fn run_formalities(
    source: &stdb_client::StdbClient,
    service: &ScheduledService,
) -> anyhow::Result<()> {
    let jobs = due_formalities(source, service).await?;
    dispatch_formalities(service, &jobs).await;
    Ok(())
}

pub(super) async fn due_formalities(
    source: &stdb_client::StdbClient,
    service: &ScheduledService,
) -> anyhow::Result<Vec<(u64, u64)>> {
    let org = service.organization_id();
    let now = now_micros();
    let rows = source
        .query_sql(&format!(
            "SELECT id, revision FROM formal_job WHERE organization_id = {org} \
         AND next_micros <= {now} LIMIT {BATCH_SIZE}"
        ))
        .await?;
    rows.into_iter()
        .map(|row| {
            let id = row["id"]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("missing formality job ID"))?;
            let revision = row["revision"]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("missing formality job revision"))?;
            Ok((id, revision))
        })
        .collect()
}

pub(super) async fn dispatch_formalities(service: &ScheduledService, jobs: &[(u64, u64)]) {
    let org = service.organization_id();
    for &(id, rev) in jobs {
        if service
            .call("run_formality_job", json!([org, id, rev, true]))
            .await
            .is_err()
        {
            continue;
        }
        if service
            .call("run_formality_job", json!([org, id, rev + 1, false]))
            .await
            .is_err()
        {
            tracing::warn!(org, id, "formality job deferred until lease expiry");
        }
    }
}
