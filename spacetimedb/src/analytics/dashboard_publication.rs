//! Published geometry is scoped to one dashboard. A snapshot holds only bounded
//! placement data. Definitions, source values and audience identities stay out.
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub(super) const PREFIX: &str = "lumiere.dashboard-layout/v1:";
const MAX_HISTORY: usize = 20;
const MAX_WIDGETS: usize = 100;
const STALE: &str = "Dashboard changed. Review the current layout and audience before publishing.";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Placement {
    pub widget_id: String,
    pub width: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Publication {
    pub placements: Vec<Placement>,
    pub expected_users: Vec<String>,
    pub expected_groups: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    revision: u64,
    placements: Vec<Placement>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct History {
    original: Option<String>,
    #[serde(default)]
    role_audience: bool,
    versions: Vec<Snapshot>,
}

fn history(metadata: Option<&str>) -> Result<History, String> {
    match metadata.and_then(|m| m.strip_prefix(PREFIX)) {
        Some(raw) => {
            serde_json::from_str(raw).map_err(|_| "Invalid dashboard publication history".into())
        }
        None => Ok(History {
            original: metadata.map(str::to_owned),
            role_audience: false,
            versions: Vec::new(),
        }),
    }
}

fn encode(history: &History) -> Result<String, String> {
    let json = serde_json::to_string(history).map_err(|_| "Invalid dashboard publication")?;
    Ok(format!("{PREFIX}{json}"))
}

/// Legacy untyped group IDs are never silently reinterpreted as role grants.
pub(super) fn mark_role_audience(
    metadata: Option<String>,
    groups: &[u64],
) -> Result<Option<String>, String> {
    if groups.is_empty() {
        return Ok(metadata);
    }
    let mut entry = history(metadata.as_deref())?;
    entry.role_audience = true;
    encode(&entry).map(Some)
}

pub(super) fn initial_width(width: u32) -> u32 {
    match width {
        10.. => 12,
        8.. => 8,
        6.. => 6,
        _ => 4,
    }
}

pub(super) fn publish(
    metadata: Option<&str>,
    expected_revision: u64,
    defaults: Vec<Placement>,
    placements: Vec<Placement>,
) -> Result<String, String> {
    let ids = |rows: &[Placement]| {
        rows.iter()
            .map(|p| p.widget_id.clone())
            .collect::<BTreeSet<_>>()
    };
    if placements.len() != defaults.len() || ids(&placements) != ids(&defaults) {
        return Err(STALE.into());
    }
    if placements.is_empty()
        || placements.len() > MAX_WIDGETS
        || ids(&placements).len() != placements.len()
        || placements
            .iter()
            .any(|row| !matches!(row.width, 4 | 6 | 8 | 12))
    {
        return Err("Invalid dashboard placement or size".into());
    }
    let mut history = history(metadata)?;
    if history.versions.is_empty() {
        history.versions.push(Snapshot {
            revision: 0,
            placements: defaults,
        });
    }
    if history.versions.last().map(|entry| entry.revision) != Some(expected_revision) {
        return Err(STALE.into());
    }
    let revision = expected_revision
        .checked_add(1)
        .ok_or("Dashboard revision exhausted")?;
    history.versions.push(Snapshot {
        revision,
        placements,
    });
    if history.versions.len() > MAX_HISTORY {
        history.versions.remove(0);
    }
    encode(&history)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn placement(id: &str, width: u32) -> Placement {
        Placement {
            widget_id: id.into(),
            width,
        }
    }

    #[test]
    fn rollback_appends_a_new_revision_and_never_replaces_original_metadata() {
        let defaults = vec![placement("9007199254740993", 4), placement("1", 6)];
        let changed = vec![placement("1", 8), placement("9007199254740993", 12)];
        let first = publish(Some("legacy"), 0, defaults.clone(), changed.clone()).unwrap();
        assert!(publish(Some(&first), 0, defaults.clone(), defaults.clone()).is_err());
        let rollback = publish(Some(&first), 1, defaults.clone(), defaults.clone()).unwrap();
        let data: History = serde_json::from_str(rollback.strip_prefix(PREFIX).unwrap()).unwrap();
        assert_eq!(data.original.as_deref(), Some("legacy"));
        assert_eq!(data.versions[0].placements, defaults);
        assert_eq!(data.versions[1].placements, changed);
        assert_eq!(data.versions[2].placements, defaults);
        assert_eq!(data.versions[2].revision, 2);
    }

    #[test]
    fn layout_publication_does_not_confer_new_role_membership() {
        let rows = vec![placement("9", 4)];
        let old = publish(None, 0, rows.clone(), rows.clone()).unwrap();
        assert!(!history(Some(&old)).unwrap().role_audience);
        let explicit = mark_role_audience(Some(old), &[42]).unwrap();
        let latest = publish(explicit.as_deref(), 1, rows.clone(), rows).unwrap();
        assert!(history(Some(&latest)).unwrap().role_audience);
    }

    #[test]
    fn rejects_unknown_missing_duplicate_and_bad_width_placements() {
        let defaults = vec![placement("1", 4), placement("2", 6)];
        for rows in [
            vec![placement("1", 4)],
            vec![placement("1", 4), placement("3", 4)],
            vec![placement("2", 4), placement("2", 4)],
            vec![placement("1", 4), placement("2", 5)],
        ] {
            assert!(publish(None, 0, defaults.clone(), rows).is_err());
        }
    }
}
