use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::{json, Value};

use super::super::{scope, StorageScope};
use super::{Module, ReadQuery};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};

pub(in crate::routes::import_reviews) async fn task_results(
    tx: &tokio_postgres::Transaction<'_>,
    scope: StorageScope<'_>,
    task: &str,
) -> Result<Vec<Value>, ApiError> {
    let rows = tx
        .query(
            "SELECT CASE WHEN record.facts->>'kind' = 'shop_sale' THEN 'shop_sales'
                      ELSE record.module END AS module, count(*)::bigint AS count
         FROM lumiere_platform.module_backfill_record record
         WHERE record.organization_id=$1::text::numeric AND record.company_id=$2::text::numeric
         AND EXISTS (SELECT 1 FROM lumiere_platform.import_task_review link
             JOIN lumiere_platform.module_backfill_review_record source USING (organization_id, company_id, batch_id)
             WHERE source.organization_id=record.organization_id AND source.company_id=record.company_id
             AND source.record_id=record.id AND link.actor_identity=$3 AND link.request_id=$4)
         GROUP BY 1 ORDER BY 1",
            &[
                &scope.organization.to_string(),
                &scope.company.to_string(),
                &scope.actor,
                &task,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(rows
        .into_iter()
        .map(|row| {
            json!({
                "module":row.get::<_,String>("module"), "count":row.get::<_,i64>("count"),
            })
        })
        .collect())
}

/// Scope durable module writes and replays to batches attached to this actor's task.
pub(in crate::routes::import_reviews) async fn workflow_results(
    tx: &tokio_postgres::Transaction<'_>,
    scope: StorageScope<'_>,
    task: &str,
) -> Result<Value, ApiError> {
    let rows = tx.query(
        "WITH batches AS (
            SELECT batch_id FROM lumiere_platform.import_task_review
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
              AND actor_identity=$3 AND request_id=$4
         ), receipts AS (
            SELECT record.id AS record_id, true AS created_here
            FROM lumiere_platform.module_backfill_record record JOIN batches USING (batch_id)
            WHERE record.organization_id=$1::text::numeric AND record.company_id=$2::text::numeric
            UNION ALL
            SELECT matched.record_id, false
            FROM lumiere_platform.module_backfill_review_match matched JOIN batches USING (batch_id)
            WHERE matched.organization_id=$1::text::numeric AND matched.company_id=$2::text::numeric
         ), scoped_records AS (
            SELECT record_id, bool_or(created_here) AS created_here FROM receipts GROUP BY record_id
         ), records AS (
            SELECT record.*, scoped.created_here
            FROM scoped_records scoped JOIN lumiere_platform.module_backfill_record record ON record.id=scoped.record_id
            WHERE record.organization_id=$1::text::numeric AND record.company_id=$2::text::numeric
         ), sale_amounts AS (
            SELECT facts->>'currency' AS currency,
                   CASE WHEN facts->>'amount' ~ '^[0-9]{1,12}([.][0-9]{1,6})?$'
                        THEN (facts->>'amount')::numeric END AS amount
            FROM records WHERE module='sales' AND facts->>'kind'='shop_sale'
         ), totals AS (
            SELECT currency, trim_scale(sum(amount))::text AS amount, count(*) AS count
            FROM sale_amounts WHERE currency ~ '^[A-Z]{3}$' AND amount > 0 GROUP BY currency
         ), reconciliation AS (
            SELECT CASE WHEN count(*) <= 20 AND coalesce(sum(count), 0) = (SELECT count(*) FROM sale_amounts)
                        THEN coalesce(jsonb_agg(to_jsonb(totals) ORDER BY currency), '[]'::jsonb) END AS sales_totals
            FROM totals
         )
         SELECT record.id, CASE WHEN record.facts->>'kind'='shop_sale' THEN 'shop_sales'
                           ELSE record.module END AS module,
                record.period_start::text, record.facts->>'product' AS product,
                count(*) OVER () AS verified,
                count(*) FILTER (WHERE NOT record.created_here) OVER () AS already_present, sales_totals
         FROM records record CROSS JOIN reconciliation
         ORDER BY record.period_start DESC, record.id DESC LIMIT 20",
        &[&scope.organization.to_string(), &scope.company.to_string(), &scope.actor, &task],
    ).await.map_err(ApiError::internal)?;
    let (verified, present) = rows.first().map_or((0i64, 0i64), |row| {
        (row.get("verified"), row.get("already_present"))
    });
    let records = rows
        .iter()
        .map(|row| {
            let mut record = json!({
                "id": row.get::<_, i64>("id").to_string(),
                "module": row.get::<_, String>("module"),
                "periodStart": row.get::<_, String>("period_start"),
            });
            if let Some(product) = row
                .get::<_, Option<&str>>("product")
                .filter(|name| !name.is_empty())
            {
                record["displayLabel"] = Value::String(product.chars().take(200).collect());
            }
            record
        })
        .collect::<Vec<_>>();
    let mut result = json!({
        "counts": {"verified": verified, "alreadyPresent": present},
        "more": verified > records.len() as i64,
        "records": records,
    });
    if let Some(totals) = rows.first().map_or(Some(json!([])), |row| {
        row.get::<_, Option<Value>>("sales_totals")
    }) {
        result["salesTotals"] = totals;
    }
    Ok(result)
}

pub(in crate::routes::import_reviews) async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(module): Path<Module>,
    Query(query): Query<ReadQuery>,
) -> Result<Json<Value>, ApiError> {
    query.validate()?;
    let ctx = scope(&state, &session, query.company_id).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let client = pool.get().await.map_err(ApiError::internal)?;
    let rows = client
        .query(
            "SELECT record.id, record.batch_id, record.source_file, record.source_row,
                    nullif(record.source_worksheet, '') AS source_worksheet,
                    record.period_start::text AS period_start, record.period_end::text AS period_end,
                    record.facts, record.item_id, record.source_revision,
                    to_char(record.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS saved_at
             FROM lumiere_platform.module_backfill_record record
             WHERE record.organization_id = $1::text::numeric
               AND record.company_id = $2::text::numeric
               AND record.module = $3 AND record.facts->>'kind' = $9
               AND ($10::bigint IS NULL OR record.id = $10)
               AND ($5::text IS NULL OR EXISTS (
                   SELECT 1 FROM lumiere_platform.import_task_review link
                   JOIN lumiere_platform.module_backfill_review_record source USING (organization_id, company_id, batch_id)
                   WHERE source.organization_id = record.organization_id AND source.company_id = record.company_id
                     AND source.record_id = record.id AND link.actor_identity = $8 AND link.request_id = $5
               ))
               AND ($6::text IS NULL OR record.period_end >= $6::text::date)
               AND ($7::text IS NULL OR record.period_start <= $7::text::date)
               AND ($4::bigint IS NULL OR (record.period_end, record.id) < (
                   SELECT cursor.period_end, cursor.id
                   FROM lumiere_platform.module_backfill_record cursor
                   WHERE cursor.id = $4 AND cursor.organization_id = $1::text::numeric
                     AND cursor.company_id = $2::text::numeric AND cursor.module = $3
                     AND cursor.facts->>'kind' = $9
               ))
             ORDER BY record.period_end DESC, record.id DESC
             LIMIT 101",
            &[
                &ctx.organization_id().to_string(),
                &query.company_id.to_string(),
                &module.storage_name(),
                &query.before_id,
                &query.task_id,
                &query.from,
                &query.through,
                &ctx.actor_identity(),
                &module.record_kind(),
                &query.record_id,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    let next = (rows.len() > 100).then(|| rows[99].get::<_, i64>("id").to_string());
    let data = rows.iter().take(100).map(|row| json!({
        "id":row.get::<_,i64>("id").to_string(),"batchId":row.get::<_,i64>("batch_id").to_string(),
        "sourceFile":row.get::<_,String>("source_file"),"sourceWorksheet":row.get::<_,Option<String>>("source_worksheet"),"sourceRow":row.get::<_,i64>("source_row"),
        "periodStart":row.get::<_,String>("period_start"),"periodEnd":row.get::<_,String>("period_end"),"facts":row.get::<_,Value>("facts"),
        "savedAt":row.get::<_,String>("saved_at"),
        "itemId":row.get::<_,i64>("item_id").to_string(),"sourceRevision":row.get::<_,i32>("source_revision"),
    })).collect::<Vec<_>>();
    Ok(Json(json!({"data":data,"nextBeforeId":next})))
}
