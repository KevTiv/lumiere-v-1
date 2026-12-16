//! Company publications and aggregate impact. No task identifiers, source
//! filenames, private recipes or original row contents leave this endpoint.
use super::{latest, term_key, Entry, StorageScope};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};
use axum::{
    extract::{Query, State},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio_postgres::{IsolationLevel, Row, Transaction};

use super::super::{scope, HistoryQuery};

const PAGE_SIZE: usize = 20;

pub(in crate::routes::import_reviews) async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<Value>, ApiError> {
    let context = scope(&state, &session, query.company_id).await?;
    let scoped = StorageScope {
        organization: context.organization_id(),
        company: query.company_id,
        actor: context.actor_identity(),
    };
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    // The revision, edit list and impact counts must describe the same snapshot.
    let tx = client
        .build_transaction()
        .read_only(true)
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(ApiError::internal)?;
    let result = load(&tx, scoped, query.before_revision).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(Json(result))
}

pub(super) async fn load(
    tx: &Transaction<'_>,
    scope: StorageScope<'_>,
    before: Option<i32>,
) -> Result<Value, ApiError> {
    if before.is_some_and(|cursor| cursor < 2) {
        return Err(ApiError::BadRequest("invalid history cursor".into()));
    }
    let org = scope.organization.to_string();
    let company = scope.company.to_string();
    let current = latest(tx, scope).await?;
    let page = tx
        .query(
            r#"SELECT v.revision, v.term, v.product_id IS NULL AS revoked,
                      v.actor_identity, v.reason,
                      to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp,
                      CASE WHEN v.product_id IS NULL THEN prior.entries ELSE v.entries END AS snapshot
               FROM lumiere_platform.import_product_vocabulary v
               LEFT JOIN lumiere_platform.import_product_vocabulary prior
                 ON prior.organization_id=v.organization_id AND prior.company_id=v.company_id
                AND prior.revision=v.revision-1 AND v.product_id IS NULL
               WHERE v.organization_id=$1::text::numeric AND v.company_id=$2::text::numeric
                 AND ($3::int IS NULL OR v.revision < $3)
               ORDER BY v.revision DESC LIMIT $4"#,
            &[&org, &company, &before, &(PAGE_SIZE as i64 + 1)],
        )
        .await
        .map_err(ApiError::internal)?;
    let changes = page
        .iter()
        .take(PAGE_SIZE)
        .map(change)
        .collect::<Result<Vec<_>, _>>()?;
    let next = (page.len() > PAGE_SIZE).then(|| page[PAGE_SIZE - 1].get::<_, i32>("revision"));
    let usage = if before.is_none() && !current.entries.is_empty() {
        tx.query(
            include_str!("usage.sql"),
            &[&org, &company, &current.revision],
        )
        .await
        .map_err(ApiError::internal)?
        .iter()
        .map(|row| {
            json!({
                "term": row.get::<_, &str>("term"),
                "productId": row.get::<_, &str>("product"),
                "reviewRows": row.get::<_, i64>("review_rows"),
                "draftRows": row.get::<_, i64>("draft_rows"),
            })
        })
        .collect()
    } else {
        Vec::new()
    };
    Ok(json!({
        "organizationId": org,
        "companyId": company,
        "revision": current.revision,
        "changes": changes,
        "nextBeforeRevision": next,
        "usage": usage,
    }))
}

fn change(row: &Row) -> Result<Value, ApiError> {
    // Use the immutable product label that was approved. Revocation may
    // have been requested with different capitalization or spacing.
    let key = term_key(row.get("term"));
    let snapshot: Value = row.try_get("snapshot").map_err(ApiError::internal)?;
    let entries: Vec<Entry> = serde_json::from_value(snapshot).map_err(ApiError::internal)?;
    let target = entries
        .iter()
        .find(|entry| term_key(&entry.term) == key)
        .ok_or_else(|| ApiError::Internal("missing vocabulary history target".into()))?;
    Ok(json!({
        "revision": row.get::<_, i32>("revision"),
        "action": if row.get::<_, bool>("revoked") { "revoke" } else { "publish" },
        "term": target.term,
        "productId": target.product_id,
        "label": target.label,
        "actor": row.get::<_, &str>("actor_identity"),
        "reason": row.get::<_, &str>("reason"),
        "createdAt": row.get::<_, &str>("stamp"),
    }))
}
