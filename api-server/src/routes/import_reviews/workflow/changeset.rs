//! An opt-in comparison of a saved task. No transition or apply routes.
mod journals;
mod worker;

use super::super::{pg_pool, scope, tasks, ApiError, AppState, OrgSession, StorageScope};
use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use futures_util::{pin_mut, TryStreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio_postgres::{types::ToSql, Transaction};

static SLOTS: Semaphore = Semaphore::const_new(2);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewQuery {
    #[serde(alias = "companyId")]
    company_id: u64,
}

fn limit() -> ApiError {
    ApiError::Unprocessable("Comparison exceeds the supported size. Use a smaller task.".into())
}

// Stream bounded rows. Never report a new record based on a truncated target scan.
async fn collect(
    tx: &Transaction<'_>,
    sql: &str,
    params: &[&(dyn ToSql + Sync)],
    max: usize,
    budget: &mut usize,
) -> Result<Vec<Value>, ApiError> {
    let rows = tx
        .query_raw(sql, params.iter().copied())
        .await
        .map_err(ApiError::internal)?;
    pin_mut!(rows);
    let mut result = Vec::new();
    while let Some(row) = rows.try_next().await.map_err(ApiError::internal)? {
        if result.len() >= max {
            return Err(limit());
        }
        let value: Value = row.try_get(0).map_err(ApiError::internal)?;
        let bytes = serde_json::to_vec(&value)
            .map_err(ApiError::internal)?
            .len();
        *budget = budget.checked_sub(bytes).ok_or_else(limit)?;
        result.push(value);
    }
    Ok(result)
}

async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(request): Path<String>,
    Query(query): Query<PreviewQuery>,
) -> Result<Json<Value>, ApiError> {
    if !tasks::valid_request_id(&request) {
        return Err(ApiError::BadRequest(
            "Invalid import request identity".into(),
        ));
    }
    let ctx = scope(&state, &session, query.company_id).await?;
    let viewer = StorageScope {
        organization: ctx.organization_id(),
        company: query.company_id,
        actor: ctx.actor_identity(),
    };
    let _slot = SLOTS
        .try_acquire()
        .map_err(|_| ApiError::Unavailable("Import comparison is busy. Retry shortly.".into()))?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let (creator, task) = tasks::handoff::read_for(&pool, &ctx, viewer, &request).await?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    tx.batch_execute(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ; SET LOCAL statement_timeout = '10s'",
    )
    .await
    .map_err(ApiError::internal)?;
    tasks::handoff::lock_grant(
        &tx,
        StorageScope {
            actor: &creator,
            ..viewer
        },
        viewer.actor,
        &request,
    )
    .await?;
    let org = viewer.organization.to_string();
    let company = viewer.company.to_string();
    let params: &[&(dyn ToSql + Sync)] = &[&org, &company, &creator, &request];
    let mut budget = 32 * 1024 * 1024;
    let items = collect(
        &tx,
        include_str!("changeset/items.sql"),
        params,
        10_000,
        &mut budget,
    )
    .await?;
    if items.is_empty() {
        return Err(ApiError::Conflict(
            "No prepared review evidence is available".into(),
        ));
    }
    let records = collect(
        &tx,
        include_str!("changeset/records.sql"),
        &params[..2],
        10_000,
        &mut budget,
    )
    .await?;
    let links = collect(
        &tx,
        include_str!("changeset/links.sql"),
        params,
        256,
        &mut budget,
    )
    .await?;
    tx.commit().await.map_err(ApiError::internal)?;
    drop(client);

    let journals = journals::load(&ctx, viewer.company, links).await?;
    let input = json!({
        "version":1, "organizationId":org, "companyId":company, "taskId":request,
        "creator":creator, "handoffRevision":task["handoff"]["revision"],
        "items":items, "records":records, "journals":journals
    });
    let output = worker::compare(input).await?;

    // Authorization can change during ledger lookups or comparison.
    let latest = scope(&state, &session, viewer.company).await?;
    if latest.organization_id() != viewer.organization || latest.actor_identity() != viewer.actor {
        return Err(ApiError::Forbidden("Review scope changed".into()));
    }
    let (owner, current) = tasks::handoff::read_for(&pool, &latest, viewer, &request).await?;
    if owner != creator || task["handoff"]["revision"] != current["handoff"]["revision"] {
        return Err(ApiError::Conflict("Review assignment changed".into()));
    }
    Ok(Json(output))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new().route("/import-tasks/:request/changeset", get(read))
}
