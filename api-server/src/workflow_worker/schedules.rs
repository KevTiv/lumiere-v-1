//! Discover due schedule versions independently of existing instance timers.
//! Discovery is a hint only. The reducer checks the live version, local clock,
//! publisher permissions, company and receipt again inside one transaction.

use chrono::{DateTime, Utc};
use lumiere_policy_core::workflow_schedule::WorkflowCron;
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) async fn due_versions(
    source: &stdb_client::StdbClient,
    configured_orgs: &[u64],
) -> anyhow::Result<BTreeMap<u64, Vec<u64>>> {
    let query = "SELECT id, organization_id, status, metadata FROM workflow_version";
    let rows = if configured_orgs.is_empty() {
        source.query_sql(query).await?
    } else {
        let mut rows = Vec::new();
        for org in configured_orgs
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
        {
            rows.extend(
                source
                    .query_sql(&format!("{query} WHERE organization_id = {org}"))
                    .await?,
            );
        }
        rows
    };
    Ok(select(rows, configured_orgs, Utc::now()))
}

fn select(
    rows: Vec<Value>,
    configured_orgs: &[u64],
    now: DateTime<Utc>,
) -> BTreeMap<u64, Vec<u64>> {
    let mut due = BTreeMap::<u64, Vec<u64>>::new();
    for row in rows {
        if row["status"] != "Published" {
            continue;
        }
        let (Some(org), Some(id), Some(raw)) = (
            row.get("organizationId")
                .or_else(|| row.get("organization_id"))
                .and_then(Value::as_u64),
            row["id"].as_u64(),
            row["metadata"].as_str(),
        ) else {
            continue;
        };
        if !configured_orgs.is_empty() && !configured_orgs.contains(&org) {
            continue;
        }
        let Ok(metadata) = serde_json::from_str::<Value>(raw) else {
            continue;
        };
        let schedule = &metadata["automation_v1"]["schedule"];
        let Some(expr) = schedule["cron"].as_str() else {
            continue;
        };
        let zone = match schedule.get("timezone") {
            None => chrono_tz::UTC,
            Some(name) => {
                let Some(zone) = name.as_str().and_then(|s| s.parse::<chrono_tz::Tz>().ok()) else {
                    continue;
                };
                zone
            }
        };
        if WorkflowCron::parse(expr).is_ok_and(|cron| cron.matches(now.with_timezone(&zone))) {
            due.entry(org).or_default().push(id);
        }
    }
    due
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;

    #[test]
    fn due_times_use_local_wall_clock_and_reject_unknown_zones() {
        let now = Utc.with_ymd_and_hms(2026, 3, 1, 18, 30, 30).unwrap();
        let row = |id, zone| {
            json!({
                "id": id, "organizationId": 5, "status": "Published",
                "metadata": json!({"automation_v1":{"schedule":{"cron":"15 0 * * 1","timezone":zone}}}).to_string()
            })
        };
        let rows = vec![
            row(1, "Asia/Kathmandu"),
            row(2, "UTC"),
            row(3, "Invalid/Zone"),
        ];
        assert_eq!(
            select(rows.clone(), &[], now),
            BTreeMap::from([(5, vec![1])])
        );
        let later = Utc.with_ymd_and_hms(2026, 3, 2, 0, 15, 30).unwrap();
        assert_eq!(select(rows, &[], later), BTreeMap::from([(5, vec![2])]));
    }

    #[test]
    fn daylight_saving_skips_gaps_and_fires_only_the_first_repeated_minute() {
        let runs = |cron: &str, now| {
            let row = json!({
                "id": 1, "organizationId": 5, "status": "Published",
                "metadata": json!({"automation_v1":{"schedule":{
                    "cron": cron, "timezone": "America/New_York"
                }}}).to_string()
            });
            !select(vec![row], &[], now).is_empty()
        };
        // Same local 01:30 twice, separated by one elapsed hour.
        let autumn = |hour| Utc.with_ymd_and_hms(2026, 11, 1, hour, 30, 15).unwrap();
        assert!(runs("30 1 * * *", autumn(5)));
        assert!(!runs("30 1 * * *", autumn(6)));
        let spring = |hour| Utc.with_ymd_and_hms(2026, 3, 8, hour, 30, 15).unwrap();
        assert!(!runs("30 2 * * *", spring(6)));
        assert!(!runs("30 2 * * *", spring(7)));
        assert!(runs("30 3 * * *", spring(7)));
    }

    #[test]
    fn published_due_schedules_respect_shards_even_without_timers() {
        let now = Utc.with_ymd_and_hms(2026, 3, 2, 9, 15, 5).unwrap();
        let row = |id, org, status: &str, expression: &str| {
            json!({
                "id": id, "organizationId": org, "status": status,
                "metadata": json!({"automation_v1":{"schedule":{"cron":expression}}}).to_string()
            })
        };
        let rows = vec![
            row(1, 5, "Draft", "* * * * *"),
            row(2, 5, "Published", "*/15 9 * * 1-5"),
            row(3, 5, "Retired", "* * * * *"),
            row(4, 6, "Published", "* * * * *"),
            row(5, 5, "Published", "bad"),
            row(6, 5, "Published", "30 9 * * *"),
            json!({"id":7,"organizationId":5,"status":"Published","metadata":"{}"}),
        ];
        assert_eq!(
            select(rows.clone(), &[5], now),
            BTreeMap::from([(5, vec![2])])
        );
        assert_eq!(
            select(rows, &[], now),
            BTreeMap::from([(5, vec![2]), (6, vec![4])])
        );
    }
}
