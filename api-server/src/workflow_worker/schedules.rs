//! Discover due schedule versions independently of existing instance timers.
//! Discovery is a hint only. The reducer checks the live version, local clock,
//! publisher permissions, company and receipt again inside one transaction.

use super::scan_enum_table_windows;
use chrono::{DateTime, Utc};
use lumiere_policy_core::workflow_schedule::WorkflowCron;
use serde_json::Value;
use std::collections::BTreeMap;

/// Maximum number of preceding minutes inspected when a worker cycle was delayed.
const MAX_CATCHUP_MINUTES: i64 = 5;

pub(super) async fn due_versions(
    source: &stdb_client::StdbClient,
    configured_orgs: &[u64],
    last_checked_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    cursor: &mut u64,
) -> anyhow::Result<BTreeMap<u64, Vec<u64>>> {
    let columns = "id, organization_id, status, metadata";
    let rows = if configured_orgs.is_empty() {
        scan_enum_table_windows(source, "workflow_version", columns, cursor).await?
    } else {
        let mut rows = Vec::new();
        for org in configured_orgs
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
        {
            rows.extend(
                source
                    .query_sql(&format!(
                        "SELECT {columns} FROM workflow_version WHERE organization_id = {org}"
                    ))
                    .await?,
            );
        }
        rows
    };
    Ok(select_in_window(
        rows,
        configured_orgs,
        last_checked_at,
        now,
    ))
}

#[cfg(test)]
fn select(
    rows: Vec<Value>,
    configured_orgs: &[u64],
    now: DateTime<Utc>,
) -> BTreeMap<u64, Vec<u64>> {
    select_in_window(rows, configured_orgs, None, now)
}

fn select_in_window(
    rows: Vec<Value>,
    configured_orgs: &[u64],
    last_checked_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> BTreeMap<u64, Vec<u64>> {
    let now_minute = now.timestamp().div_euclid(60);
    let earliest_minute = match last_checked_at {
        Some(prev) => {
            let prev_minute = prev.timestamp().div_euclid(60);
            if prev_minute >= now_minute {
                now_minute
            } else {
                (prev_minute + 1).max(now_minute - MAX_CATCHUP_MINUTES)
            }
        }
        None => now_minute,
    };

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
        let Ok(cron) = WorkflowCron::parse(expr) else {
            continue;
        };
        let matched = (earliest_minute..=now_minute).any(|minute| {
            DateTime::from_timestamp(minute * 60, 0)
                .is_some_and(|instant| cron.matches(instant.with_timezone(&zone)))
        });
        if matched {
            let entry = due.entry(org).or_default();
            if !entry.contains(&id) {
                entry.push(id);
            }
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

    #[test]
    fn catchup_window_recovers_recent_missed_minutes_and_caps_at_five() {
        let row = |id, expression: &str| {
            json!({
                "id": id, "organizationId": 5, "status": "Published",
                "metadata": json!({"automation_v1":{"schedule":{"cron":expression}}}).to_string()
            })
        };
        let rows = vec![
            row(1, "10 9 * * *"),
            row(2, "12 9 * * *"),
            row(3, "15 9 * * *"),
            row(4, "* * * * *"),
            row(5, "9 9 * * *"),
        ];
        // Last check was 09:00; now is 09:15 -> window is 09:10..=09:15 (5 min lookback + current).
        let prev = Utc.with_ymd_and_hms(2026, 3, 2, 9, 0, 10).unwrap();
        let now = Utc.with_ymd_and_hms(2026, 3, 2, 9, 15, 20).unwrap();
        assert_eq!(
            select_in_window(rows.clone(), &[], Some(prev), now),
            BTreeMap::from([(5, vec![1, 2, 3, 4])])
        );
        // Same-minute poll only evaluates current minute (09:15), not 09:12.
        let same_min = Utc.with_ymd_and_hms(2026, 3, 2, 9, 15, 5).unwrap();
        assert_eq!(
            select_in_window(rows.clone(), &[], Some(same_min), now),
            BTreeMap::from([(5, vec![3, 4])])
        );
        // Duplicate rows for the same version ID are deduplicated.
        let dup = vec![row(2, "12 9 * * *"), row(2, "12 9 * * *")];
        assert_eq!(
            select_in_window(dup, &[], Some(prev), now),
            BTreeMap::from([(5, vec![2])])
        );
    }

    #[test]
    fn decodes_native_sats_workflow_version_status_without_sql_enum_literals() {
        let sql = super::super::bounded_enum_window_sql(
            "workflow_version",
            "id, organization_id, status, metadata",
            0,
            1000,
            1000,
        );
        assert!(
            !sql.contains("status ="),
            "SQL must not compare sum-type enums to string literals: {sql}"
        );
        assert!(sql.contains("id > 0 AND id <= 1000 LIMIT 1000"));

        let variants = ["draft", "published", "retired"]
            .into_iter()
            .map(|name| json!({"name":{"some":name},"algebraic_type":{"Product":{"elements":[]}}}))
            .collect::<Vec<_>>();
        let response = json!([{
            "schema":{"elements":[
                {"name":{"some":"id"},"algebraic_type":{"U64":[]}},
                {"name":{"some":"organization_id"},"algebraic_type":{"U64":[]}},
                {"name":{"some":"status"},"algebraic_type":{"Sum":{"variants":variants}}},
                {"name":{"some":"metadata"},"algebraic_type":{"String":[]}}
            ]},
            "rows":[
                [1, 5, [0, []], "{\"automation_v1\":{\"schedule\":{\"cron\":\"* * * * *\"}}}"],
                [2, 5, [1, []], "{\"automation_v1\":{\"schedule\":{\"cron\":\"* * * * *\"}}}"],
                [3, 5, [2, []], "{\"automation_v1\":{\"schedule\":{\"cron\":\"* * * * *\"}}}"]
            ]
        }]);
        let rows = stdb_client::parse_sats_sql_response(&response.to_string()).unwrap();
        let now = Utc.with_ymd_and_hms(2026, 3, 2, 9, 15, 5).unwrap();
        assert_eq!(select(rows, &[], now), BTreeMap::from([(5, vec![2])]));
    }
}
