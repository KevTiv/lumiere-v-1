//! Dispatch due rotation records independently of the workflow timer and outbox queues.
//! The private source read is only a hint. The reducer owns scope, time, permissions and receipts.
use super::{now_micros, AppState, ScheduledService, BATCH_SIZE};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Deserialize, Debug)]
struct Batch {
    id: u64,
    #[serde(alias = "organizationId")]
    organization_id: u64,
    #[serde(alias = "companyId")]
    company_id: u64,
    state: String,
    metadata: Value,
}

impl Batch {
    fn due(&self, now: u64) -> bool {
        let raw = self
            .metadata
            .as_str()
            .or_else(|| self.metadata.get("some")?.as_str())
            .or_else(|| self.metadata.get("value")?.as_str());
        let Some((request, state)) = raw
            .and_then(|s| s.strip_prefix("count-request:rotation-v1:"))
            .and_then(|s| s.split_once('\n'))
        else {
            return false;
        };
        let Ok(progress) = serde_json::from_str::<Value>(state) else {
            return false;
        };
        if progress["paused"] != false || progress.get("successor") != Some(&Value::Null) {
            return false;
        }
        if self.state == "posted" {
            return serde_json::from_str::<Value>(request)
                .ok()
                .and_then(|r| r["remaining"].as_u64())
                .is_some_and(|n| n > 1);
        }
        let Some(due) = progress["due"].as_u64() else {
            return false;
        };
        matches!(self.state.as_str(), "draft" | "in_progress")
            && now >= due
            && (progress.get("notified") == Some(&Value::Null)
                || (now - due >= 86_400_000_000 && progress.get("escalated") == Some(&Value::Null)))
    }
}

pub(super) async fn dispatch(
    state: &AppState,
    source: &stdb_client::StdbClient,
    stopping: &AtomicBool,
    cursor: &mut u64,
) -> anyhow::Result<()> {
    let now = now_micros();
    let allowed = &state.config.workflow_worker_org_ids;
    let rows = source
        .query_sql(
            "SELECT id, organization_id, company_id, state, metadata FROM stock_cycle_count \
             WHERE count_by = 'rotation' AND state != 'cancelled'",
        )
        .await?;
    let mut due: Vec<_> = rows
        .into_iter()
        .filter_map(|row| serde_json::from_value::<Batch>(row).ok())
        .filter(|row| {
            (allowed.is_empty() || allowed.contains(&row.organization_id)) && row.due(now)
        })
        .collect();
    // A denied or stale item must not starve the next page.
    due.sort_unstable_by_key(|row| (row.id <= *cursor, row.id));
    for batch in due.into_iter().take(BATCH_SIZE) {
        if stopping.load(Ordering::Relaxed) {
            break;
        }
        *cursor = batch.id;
        let result = async {
            let service = ScheduledService::authorize(
                state,
                batch.organization_id,
                crate::service_identity::WORKFLOW_WORKER_SERVICE,
            )
            .await?;
            service
                .call(
                    "dispatch_cycle_count_rotation",
                    json!([batch.organization_id, batch.company_id, batch.id]),
                )
                .await
        }
        .await;
        if let Err(error) = result {
            tracing::warn!(batch_id=batch.id, %error, "cycle count rotation deferred");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unfinished_opted_in_slots_are_due() {
        let mut row = Batch {
            id: 1,
            organization_id: 1,
            company_id: 2,
            state: "draft".into(),
            metadata: json!("count-request:a"),
        };
        assert!(!row.due(101));
        let meta = |paused, notified: Option<u64>, successor: Option<u64>| {
            let progress = json!({"paused":paused,"due":100,"notified":notified,"successor":successor,"escalated":null});
            json!({"some":format!("count-request:rotation-v1:{}\n{}", json!({"remaining":2}),progress)})
        };
        row.metadata = meta(false, None, None);
        assert!(!row.due(99));
        assert!(row.due(100));
        row.metadata = meta(true, None, None);
        assert!(!row.due(100));
        row.metadata = meta(false, Some(12), None);
        assert!(!row.due(100));
        assert!(row.due(86_400_000_100));
        row.state = "posted".into();
        assert!(row.due(101));
        row.metadata = meta(false, Some(12), Some(14));
        assert!(!row.due(101));
    }
}
