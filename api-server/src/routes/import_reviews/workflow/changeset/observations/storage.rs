use super::model::{Claim, Facts};
use super::{digest, stale, ApiError, Apply, Extra, StorageScope, Transaction};
use serde::Serialize;
use serde_json::Value;
use tokio_postgres::Row;

pub(super) const MAX_OBSERVATIONS: usize = 2_000;

pub(super) async fn installed(tx: &Transaction<'_>) -> Result<bool, ApiError> {
    Ok(tx
        .query_one(
            "select to_regclass('lumiere_platform.import_changeset_observation') is not null",
            &[],
        )
        .await
        .map_err(ApiError::internal)?
        .get(0))
}

#[derive(Serialize)]
pub(super) struct Saved {
    pub id: i64,
    pub group: String,
    pub claim: Claim,
}

impl Saved {
    fn read(row: &Row) -> Option<Self> {
        let facts: Facts = serde_json::from_value(row.get::<_, Option<Value>>("facts")?).ok()?;
        let native = row.get::<_, Option<i64>>("native_record_id");
        let native_digest = row
            .get::<_, Option<Value>>("native")
            .as_ref()
            .map(digest)
            .transpose()
            .ok()?;
        if native.is_some() != native_digest.is_some()
            || facts.start != row.get::<_, &str>("start_day")
            || facts.end_exclusive != row.get::<_, &str>("end_exclusive")
        {
            return None;
        }
        let claim = Claim {
            source: row.get("source_key"),
            batch: row.get("batch_id"),
            item: row.get("item_id"),
            revision: row.get("source_revision"),
            adapter: row.get("adapter"),
            facts,
            native,
            native_digest,
        };
        if claim.operation().ok()? != row.get::<_, &str>("operation_id") {
            return None;
        }
        Some(Self {
            id: row.get("id"),
            group: row.get("group_id"),
            claim,
        })
    }

    fn verified(row: &Row) -> Option<Self> {
        let saved = Self::read(row)?;
        if saved.claim.adapter != row.get::<_, Option<&str>>("operation_type")?
            || saved.id.to_string() != row.get::<_, Option<&str>>("target_id")?
            || digest(&saved).ok()? != row.get::<_, Option<&str>>("readback")?
        {
            return None;
        }
        Some(saved)
    }
}

// Read full receipts before filtering. Any readback failure or excess row
// prevents a damaged projection being reported as a smaller verified total.
pub(super) async fn history(
    tx: &Transaction<'_>,
    viewer: StorageScope<'_>,
) -> Result<Option<Vec<Saved>>, ApiError> {
    let rows = tx
        .query(
            include_str!("saved.sql"),
            &[
                &viewer.organization.to_string(),
                &viewer.company.to_string(),
                &None::<&str>,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    if rows.len() > MAX_OBSERVATIONS {
        return Ok(None);
    }
    Ok(rows.iter().map(Saved::verified).collect())
}

pub(super) async fn store(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Vec<String>, ApiError> {
    let task = op.task;
    let claim: Claim = serde_json::from_value(extra.payload.clone()).map_err(|_| stale())?;
    if claim.adapter != extra.adapter
        || claim.adapter != op.adapter
        || claim.native.map(|n| n.to_string()) != extra.target
        || claim.facts.amount != extra.amount
        || claim.facts.currency != extra.currency
    {
        return Err(stale());
    }
    let operation = claim.operation()?;
    if let Some(native) = claim.native {
        tx.query_opt(
            "select id from lumiere_platform.module_backfill_record
             where organization_id=$1::text::numeric and company_id=$2::text::numeric and id=$3 for share",
            &[&task.org,&task.company,&native]).await.map_err(ApiError::internal)?.ok_or_else(stale)?;
    }
    let facts = serde_json::to_value(&claim.facts).map_err(ApiError::internal)?;
    let id: i64 = tx
        .query_opt(
            include_str!("insert.sql"),
            &[
                &task.org,
                &task.company,
                &task.creator,
                &task.request,
                &claim.batch,
                &claim.item,
                &claim.revision,
                &claim.source,
                &operation,
                &op.group,
                &op.adapter,
                &claim.facts.start,
                &claim.facts.end_exclusive,
                &facts,
                &claim.native,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(stale)?
        .get(0);
    let read = tx
        .query_one(
            include_str!("saved.sql"),
            &[&task.org, &task.company, &operation],
        )
        .await
        .map_err(ApiError::internal)?;
    let saved = Saved::read(&read).ok_or_else(stale)?;
    if saved.claim != claim || saved.id != id || saved.group != op.group {
        return Err(stale());
    }
    let target = id.to_string();
    super::super::receipt(tx, op, &operation, &target, &digest(&saved)?).await?;
    Ok(vec![target])
}
