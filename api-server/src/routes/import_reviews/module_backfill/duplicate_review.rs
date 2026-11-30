use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_postgres::Transaction;

use crate::error::ApiError;

use super::{reconciliation::SavedRecord, BackfillRow, Module};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DuplicateApproval {
    pub(super) record_ids: Vec<String>,
    pub(super) note: String,
}

impl DuplicateApproval {
    pub(super) fn valid(&self, module: Module) -> bool {
        let note = self.note.trim();
        matches!(module, Module::ShopSales)
            && !note.is_empty()
            && note.chars().count() <= 500
            && !note.chars().any(char::is_control)
            && (1..=20).contains(&self.record_ids.len())
            && self.record_ids.iter().all(|text| {
                text.parse::<i64>()
                    .is_ok_and(|id| id > 0 && id.to_string() == *text)
            })
    }
}

pub(super) fn saved_note<'a>(facts: &'a Value, record_ids: &[String]) -> Option<&'a str> {
    let expected = json!(record_ids);
    facts["duplicateApprovals"]
        .as_array()?
        .iter()
        .rev()
        .find(|approval| approval["recordIds"] == expected)?
        .get("note")?
        .as_str()
}

fn exact_group_note<'a>(facts: &'a Value, peer_id: i64, group: &[i64]) -> Option<&'a str> {
    let peer_set = group
        .iter()
        .filter(|&&id| id != peer_id)
        .map(i64::to_string)
        .collect::<Vec<_>>();
    saved_note(facts, &peer_set)
}

pub(super) async fn existing_note(
    tx: &Transaction<'_>,
    row: &BackfillRow<'_>,
    record: &SavedRecord,
    peer_ids: &[String],
) -> Result<Option<String>, ApiError> {
    if peer_ids.is_empty() {
        return Ok(None);
    }
    if let Some(note) = saved_note(&record.facts, peer_ids) {
        return Ok(Some(note.to_owned()));
    }
    let mut group = peer_ids
        .iter()
        .map(|id| id.parse::<i64>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(ApiError::internal)?;
    let peers = tx
        .query(
            "SELECT id, facts FROM lumiere_platform.module_backfill_record
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
               AND id=ANY($3::bigint[]) AND source_sha256=$4
               AND module='sales' AND facts->>'kind'='shop_sale' AND facts ? 'duplicateApprovals'
             ORDER BY id",
            &[&row.organization, &row.company, &group, &row.source.sha256],
        )
        .await
        .map_err(ApiError::internal)?;
    group.push(record.id);
    group.sort_unstable();
    Ok(peers.iter().find_map(|peer| {
        exact_group_note(&peer.get("facts"), peer.get("id"), &group).map(str::to_owned)
    }))
}

pub(super) async fn save_note(
    tx: &Transaction<'_>,
    row: &BackfillRow<'_>,
    record_id: i64,
    actor: &str,
    approval: &DuplicateApproval,
) -> Result<(), ApiError> {
    let audit = json!([{
        "recordIds": approval.record_ids,
        "note": approval.note.trim(),
        "approvedBy": actor,
        "approvedAt": chrono::Utc::now().to_rfc3339(),
    }]);
    let updated = tx
        .query_opt(
            "UPDATE lumiere_platform.module_backfill_record
             SET facts=jsonb_set(facts, '{duplicateApprovals}',
                 coalesce(facts->'duplicateApprovals', '[]'::jsonb) || $4::jsonb)
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
               AND id=$3 AND module='sales' AND facts->>'kind'='shop_sale'
             RETURNING facts",
            &[&row.organization, &row.company, &record_id, &audit],
        )
        .await
        .map_err(ApiError::internal)?;
    if updated
        .as_ref()
        .and_then(|row| {
            saved_note(&row.get::<_, Value>("facts"), &approval.record_ids).map(str::to_owned)
        })
        .as_deref()
        != Some(approval.note.trim())
    {
        return Err(ApiError::Conflict(
            "The duplicate approval could not be verified.".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_note_requires_the_exact_group() {
        let facts =
            json!({"duplicateApprovals":[{"recordIds":["2","21"],"note":"Verified three sales"}]});
        assert_eq!(
            exact_group_note(&facts, 12, &[2, 12, 21]),
            Some("Verified three sales")
        );
        assert!(exact_group_note(&facts, 12, &[2, 12, 21, 25]).is_none());
        assert!(exact_group_note(&facts, 12, &[2, 12]).is_none());
        assert!(exact_group_note(&facts, 21, &[2, 12, 21]).is_none());
    }
}
