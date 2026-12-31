//! Compact shop-report facts for overview figures.
//!
//! These stay source observations: nothing here is a posted ERP document. One
//! read returns every relevant row, because a partial page would look like a
//! smaller, complete total.

use axum::{
    extract::{Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio_postgres::{IsolationLevel, Transaction};

use super::{
    history_data::{reauthorize, storage_error},
    scope,
};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};

/// Bounds the response. A larger company gets no figures rather than partial ones.
const MAX_ROWS: i64 = 20_000;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ShopRecordsQuery {
    company_id: u64,
}

/// Rows a reviewer excluded, and figures the import held back as misplaced, are left out.
const RECORDS: &str = "SELECT item.id, item.state, item.source_json->>'label' AS label,
        item.proposed_json->>'observation_kind' AS kind, item.proposed_json->>'source_text_1' AS note,
        item.proposed_json->>'category' AS category, item.proposed_json->>'reported_method' AS method,
        item.proposed_json->>'shop' AS shop, item.proposed_json->>'period_start' AS period_start,
        item.proposed_json->>'period_end' AS period_end, item.proposed_json->>'amount' AS amount,
        item.proposed_json->>'balance_kind' AS balance_kind, item.proposed_json->>'as_of' AS as_of,
        item.proposed_json->>'party_name' AS party, item.proposed_json->>'customer_name' AS customer
    FROM lumiere_platform.import_review_item item
    JOIN lumiere_platform.import_review_batch batch ON batch.id=item.batch_id
        AND batch.organization_id=item.organization_id AND batch.company_id=item.company_id
    WHERE item.organization_id=$1::text::numeric AND item.company_id=$2::text::numeric
        AND batch.target_entity='source_observation' AND item.state<>'excluded'
        AND nullif(btrim(item.proposed_json->>'amount'),'') IS NOT NULL
        AND coalesce(item.proposed_json->>'business_interpretation','') NOT LIKE 'HELD%'
        AND ((item.proposed_json->>'observation_kind' IN ('settlement_note','expense','note')
                AND nullif(item.proposed_json->>'shop','') IS NOT NULL
                AND nullif(item.proposed_json->>'period_start','') IS NOT NULL
                AND nullif(item.proposed_json->>'period_end','') IS NOT NULL)
            OR (nullif(item.proposed_json->>'balance_kind','') IS NOT NULL
                AND nullif(item.proposed_json->>'as_of','') IS NOT NULL)
            OR (nullif(item.proposed_json->>'customer_name','') IS NOT NULL
                AND nullif(item.proposed_json->>'period_start','') IS NOT NULL
                AND nullif(item.proposed_json->>'period_end','') IS NOT NULL))
    ORDER BY item.id LIMIT $3";

pub(super) async fn records_data(
    tx: &Transaction<'_>,
    org: &str,
    company: &str,
    max: i64,
) -> Result<Value, ApiError> {
    let rows = tx
        .query(RECORDS, &[&org, &company, &(max + 1)])
        .await
        .map_err(storage_error)?;
    if rows.len() as i64 > max {
        return Err(ApiError::Unavailable(
            "too many shop records to summarize completely".into(),
        ));
    }
    let (mut records, mut balances, mut customer_sales) = (Vec::new(), Vec::new(), Vec::new());
    for row in &rows {
        let text = |key: &str| row.get::<_, Option<String>>(key);
        let id = row.get::<_, i64>("id").to_string();
        let confirmed = row.get::<_, String>("state") == "confirmed";
        if let Some(kind) = text("balance_kind").filter(|kind| !kind.is_empty()) {
            balances.push(
                json!({"id":id,"kind":kind,"party":text("party"),"label":text("label"),
                "asOf":text("as_of"),"amount":text("amount"),"confirmed":confirmed}),
            );
        } else if let Some(customer) = text("customer").filter(|name| !name.is_empty()) {
            customer_sales.push(
                json!({"id":id,"customer":customer,"from":text("period_start"),
                "through":text("period_end"),"amount":text("amount"),"confirmed":confirmed}),
            );
        } else {
            records.push(
                json!({"id":id,"kind":text("kind"),"label":text("note").or_else(|| text("label")),
                "category":text("category"),"method":text("method"),"shop":text("shop"),
                "from":text("period_start"),"through":text("period_end"),"amount":text("amount"),
                "confirmed":confirmed}),
            );
        }
    }
    Ok(json!({"records":records,"balances":balances,"customerSales":customer_sales}))
}

pub(super) async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<ShopRecordsQuery>,
) -> Result<Json<Value>, ApiError> {
    if query.company_id == 0 {
        return Err(ApiError::BadRequest(
            "positive companyId is required".into(),
        ));
    }
    let context = scope(&state, &session, query.company_id).await?;
    let org = context.organization_id().to_string();
    let company = query.company_id.to_string();
    let pool = pg_pool::required_pool().map_err(storage_error)?;
    let mut client = pool.get().await.map_err(storage_error)?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await
        .map_err(storage_error)?;
    tx.batch_execute("SET LOCAL statement_timeout = '15s'; SET LOCAL jit = off")
        .await
        .map_err(storage_error)?;
    let mut value = records_data(&tx, &org, &company, MAX_ROWS).await?;
    tx.commit().await.map_err(storage_error)?;
    reauthorize(&state, &context, query.company_id).await?;
    value["organizationId"] = json!(org);
    value["companyId"] = json!(company);
    Ok(Json(value))
}
