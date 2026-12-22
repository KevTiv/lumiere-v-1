//! Run one journal at a time under a savepoint. There is deliberately no
//! accounting, inventory, order or catalog writer in this adapter.
use super::{
    coverage_digest, digest,
    plan::{Bundle, Detail},
    stale, ApiError, CoverageRow, ShopSales, Task, Transaction,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Execution<'a> {
    pub task: &'a Task<'a>,
    pub owner: &'a ShopSales<'a>,
    pub platform_user: &'a str,
    pub selection: &'a str,
    pub key: &'a str,
}

impl Execution<'_> {
    pub async fn apply(
        &self,
        tx: &mut Transaction<'_>,
        group: &str,
        bundle: &Bundle,
    ) -> Result<Value, ApiError> {
        let savepoint = tx.transaction().await.map_err(ApiError::internal)?;
        match self.write(&savepoint, group, bundle).await {
            Ok(records) => {
                savepoint.commit().await.map_err(ApiError::internal)?;
                Ok(
                    json!({"groupId":group,"journalId":bundle.journal,"status":"verified","recordIds":records,"reason":null}),
                )
            }
            Err(ApiError::Conflict(_)) => {
                savepoint.rollback().await.map_err(ApiError::internal)?;
                Ok(
                    json!({"groupId":group,"journalId":bundle.journal,"status":"blocked","recordIds":[],"reason":"review_required"}),
                )
            }
            Err(error) => Err(error),
        }
    }

    async fn write(
        &self,
        tx: &Transaction<'_>,
        group: &str,
        bundle: &Bundle,
    ) -> Result<Vec<String>, ApiError> {
        let t = self.task;
        let operation = digest(&("posted-shop-sale", &t.org, &t.company, &bundle.journal))?;
        let ids = bundle.details.iter().map(|d| d.item).collect::<Vec<_>>();
        let claims=tx.query("SELECT c.item_id, EXISTS (
                SELECT FROM lumiere_platform.import_run_chunk k WHERE k.run_id=c.run_id
                AND k.status IN ('verified','partial') AND c.item_id=ANY(k.verified_item_ids))
            FROM lumiere_platform.import_run_source_claim c
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
            AND creator_identity=$3 AND task_id=$4 AND adapter='shop_sales' AND item_id=ANY($5::bigint[]) FOR SHARE",
            &[&t.org,&t.company,&t.creator,&t.request,&ids]).await.map_err(ApiError::internal)?;
        let mut prior = BTreeSet::new();
        for row in claims {
            if !row.get::<_, bool>(1) {
                return Err(stale());
            }
            prior.insert(row.get::<_, i64>(0));
        }
        let mut batches = BTreeMap::<i64, Vec<&Detail>>::new();
        for d in &bundle.details {
            if prior.contains(&d.item) && d.preview["recordId"].is_null() {
                return Err(stale());
            }
            batches.entry(d.batch).or_default().push(d);
        }
        let mut evidence = Vec::new();
        let mut results = Vec::new();
        for (batch, details) in batches {
            let rows = details
                .iter()
                .map(|d| {
                    (
                        d.item,
                        d.revision,
                        d.preview["digest"].as_str().map(str::to_owned),
                    )
                })
                .collect::<Vec<_>>();
            let response = self.owner.rows(tx, batch, &rows, false).await?;
            let saved = response["results"].as_array().ok_or_else(stale)?;
            if saved.len() != details.len() {
                return Err(stale());
            }
            for (detail, result) in details.into_iter().zip(saved) {
                evidence.push(self.readback(tx, detail, result).await?);
                if !prior.contains(&detail.item) {
                    results.push(result.clone())
                }
            }
        }
        evidence.sort_by_key(|row| row.record);
        if evidence.is_empty() || evidence.windows(2).any(|p| p[0].record == p[1].record) {
            return Err(stale());
        }
        let readback = coverage_digest(&bundle.journal, &evidence)?;
        if !results.is_empty() {
            let fresh = bundle
                .details
                .iter()
                .filter(|d| !prior.contains(&d.item))
                .collect::<Vec<_>>();
            self.record_run(tx, &operation, &fresh, results).await?;
        }
        let created=tx.execute("INSERT INTO lumiere_platform.import_changeset_receipt
            (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision,
            executor,request_key,operation_id,target_id,readback,verified_at)
            VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$5,$6,$7,$6,$8,$9,$10,$11,now()) ON CONFLICT DO NOTHING",
            &[&t.org,&t.company,&t.creator,&t.request,&self.selection,&t.viewer.actor,&t.grant,&self.key,&operation,&bundle.journal,&readback])
            .await.map_err(ApiError::internal)?;
        if created != 1 {
            return Err(stale());
        }
        let mut records = Vec::new();
        for CoverageRow {
            record,
            batch,
            item,
            product,
            revision,
            ..
        } in evidence
        {
            let inserted=tx.execute("INSERT INTO lumiere_platform.import_changeset_detail
                (organization_id,company_id,operation_id,group_id,journal_id,record_id,batch_id,item_id,product_id,source_revision)
                VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5::text::numeric,$6,$7,$8,$9::text::numeric,$10)
                ON CONFLICT DO NOTHING",&[&t.org,&t.company,&operation,&group,&bundle.journal,&record,&batch,&item,&product,&revision])
                .await.map_err(ApiError::internal)?;
            if inserted != 1 {
                return Err(stale());
            }
            records.push(record.to_string());
        }
        Ok(records)
    }

    async fn readback(
        &self,
        tx: &Transaction<'_>,
        detail: &Detail,
        result: &Value,
    ) -> Result<CoverageRow, ApiError> {
        if !matches!(result["status"].as_str(), Some("saved" | "matched"))
            || result["itemId"].as_str().and_then(|id| id.parse().ok()) != Some(detail.item)
            || (!detail.preview["recordId"].is_null()
                && result["recordId"] != detail.preview["recordId"])
        {
            return Err(stale());
        }
        let record = result["recordId"]
            .as_str()
            .and_then(|s| s.parse::<i64>().ok())
            .ok_or_else(stale)?;
        let row=tx.query_opt("SELECT period_start::text,facts FROM lumiere_platform.module_backfill_record
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND id=$3
            AND module='sales' AND period_start=period_end AND facts->>'kind'='shop_sale' FOR SHARE",
            &[&self.task.org,&self.task.company,&record]).await.map_err(ApiError::internal)?.ok_or_else(stale)?;
        let day: String = row.get(0);
        let facts: Value = row.get(1);
        if detail.preview["periodStart"] != day || detail.preview["facts"] != facts {
            return Err(stale());
        }
        let product = facts["productId"].as_str().ok_or_else(stale)?.to_owned();
        Ok(CoverageRow {
            record,
            batch: detail.batch,
            item: detail.item,
            revision: detail.revision,
            product,
            day,
            facts,
        })
    }

    // Only unclaimed items enter a new, terminal run. Never enqueue work which
    // could be picked up by a second executor after a connection loss.
    async fn record_run(
        &self,
        tx: &Transaction<'_>,
        operation: &str,
        details: &[&Detail],
        results: Vec<Value>,
    ) -> Result<(), ApiError> {
        let t = self.task;
        let ids = details.iter().map(|d| d.item).collect::<Vec<_>>();
        let rows=details.iter().map(|d|json!({"batchId":d.batch.to_string(),"itemId":d.item.to_string(),"revision":d.revision})).collect::<Vec<_>>();
        let config = json!({"rows":rows.iter().zip(details).map(|(row,d)|{
            let mut item=row.clone();
            item["expectedDigest"]=d.preview["digest"].clone();
            item
        }).collect::<Vec<_>>()});
        let sources = Value::Array(rows);
        let created=tx.execute("INSERT INTO lumiere_platform.import_run
            (id,organization_id,company_id,creator_identity,task_id,approved_by,platform_user_id,adapter,config,source_rows)
            VALUES ($1,$2::text::numeric,$3::text::numeric,$4,$5,$6,$7,'shop_sales',$8,$9) ON CONFLICT DO NOTHING",
            &[&operation,&t.org,&t.company,&t.creator,&t.request,&t.viewer.actor,&self.platform_user,&config,&sources])
            .await.map_err(ApiError::internal)?;
        if created != 1 {
            return Err(stale());
        }
        let claimed=tx.execute("INSERT INTO lumiere_platform.import_run_source_claim
            (organization_id,company_id,creator_identity,task_id,adapter,item_id,run_id)
            SELECT $1::text::numeric,$2::text::numeric,$3,$4,'shop_sales',item,$5 FROM unnest($6::bigint[]) AS item
            ON CONFLICT DO NOTHING",&[&t.org,&t.company,&t.creator,&t.request,&operation,&ids])
            .await.map_err(ApiError::internal)?;
        if claimed as usize != ids.len() {
            return Err(stale());
        }
        let receipt = json!({"module":"shop_sales","results":results,"verifiedItemIds":ids.iter().map(i64::to_string).collect::<Vec<_>>(),
            "failedRows":0,"heldRows":0});
        tx.execute("INSERT INTO lumiere_platform.import_run_chunk(id,run_id,ordinal,source_rows,status,receipt,verified_item_ids)
            VALUES ($1,$2,0,$3,'verified',$4,$5)",&[&&operation[..32],&operation,&sources,&receipt,&ids])
            .await.map_err(ApiError::internal)?;
        Ok(())
    }
}
