//! Read verified shop history once, independently of live order and ledger totals.
mod coverage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::header,
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use stdb_auth::{has_resource_field_read_permission, permission_allowed, FieldAccessContext};

use crate::{
    cold_tier::pg_pool,
    error::ApiError,
    routes::import_reviews::{
        full_administrator, history_period::calendar_date, rollout_guard, task_company_scope,
        tasks, StorageScope,
    },
    session::load_field_access_context,
    state::AppState,
    web_session::OrgSession,
};

use super::super::storage_scope;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/changeset-insights", get(read))
        .route("/changeset-observations", get(observations))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Filter {
    #[serde(alias = "company_id")]
    company_id: u64,
    #[serde(alias = "task_id")]
    task_id: Option<String>,
    from: Option<String>,
    through: Option<String>,
}

impl Filter {
    fn validate(&self) -> Result<(), ApiError> {
        if self
            .task_id
            .as_deref()
            .is_some_and(|id| !tasks::valid_request_id(id))
        {
            return Err(ApiError::BadRequest("Invalid import task ID".into()));
        }
        for date in [&self.from, &self.through].into_iter().flatten() {
            calendar_date(date).map_err(ApiError::BadRequest)?;
        }
        if matches!((&self.from, &self.through), (Some(start), Some(end)) if start > end) {
            return Err(ApiError::BadRequest("Invalid coverage dates".into()));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Projection {
    Summary,
    Evidence,
    InternalComparison,
}

fn forbidden() -> ApiError {
    ApiError::Forbidden("Verified shop history is unavailable".into())
}

fn can_read_totals(access: &FieldAccessContext) -> bool {
    if full_administrator(access) {
        return true;
    }
    // Wildcard roles skip field projection. Never elevate a restricted wildcard.
    if access.is_superuser || access.role_permissions.iter().any(|grant| grant == "*:*") {
        return false;
    }
    // A total reveals both sales amounts and the count of verified journal links.
    permission_allowed(access, "module:sales", "read")
        && permission_allowed(access, "module:accounting", "read")
        && [
            ("sale-orders", "date_order"),
            ("sale-orders", "currency_id"),
            ("sale-order-lines", "price_subtotal"),
            ("account-moves", "amount_total"),
            ("account-moves", "date"),
            ("account-moves", "currency_id"),
            ("account-moves", "state"),
        ]
        .into_iter()
        .all(|(resource, column)| {
            has_resource_field_read_permission(Some(access), resource, column)
        })
}

fn projection(
    session: &FieldAccessContext,
    current: &FieldAccessContext,
    task: bool,
) -> Result<Projection, ApiError> {
    if full_administrator(session) && full_administrator(current) {
        Ok(Projection::Evidence)
    } else if !task && can_read_totals(session) && can_read_totals(current) {
        Ok(Projection::Summary)
    } else {
        Err(forbidden())
    }
}

pub(super) const COVERAGE_LIMIT: i64 = coverage::MAX_LINES;
pub(super) fn verified_details(company_id: u64, rows: &[tokio_postgres::Row]) -> serde_json::Value {
    coverage::report(
        &Filter {
            company_id,
            task_id: None,
            from: None,
            through: None,
        },
        Projection::InternalComparison,
        rows.iter().map(coverage::Line::read),
    )
}

async fn observations(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(filter): Query<Filter>,
) -> Result<impl IntoResponse, ApiError> {
    filter.validate()?;
    if filter.task_id.is_some() {
        return Err(ApiError::BadRequest(
            "Observations require company coverage".into(),
        ));
    }
    let ctx = task_company_scope(&state, &session, filter.company_id).await?;
    if !full_administrator(ctx.field_access()) {
        return Err(forbidden());
    }
    let viewer = storage_scope(&ctx, filter.company_id);
    super::current_access(&state, viewer).await?;
    if rollout_guard::refusal().await.is_some() {
        return Err(ApiError::Unavailable(
            "Observation history is temporarily unavailable".into(),
        ));
    }
    let mut client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    tx.batch_execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY; SET LOCAL statement_timeout='10s'").await.map_err(ApiError::internal)?;
    if !tx
        .query_one(
            "SELECT to_regclass('lumiere_platform.import_changeset_observation') IS NOT NULL",
            &[],
        )
        .await
        .map_err(ApiError::internal)?
        .get::<_, bool>(0)
    {
        return Err(ApiError::Unavailable(
            "Observation storage is not ready".into(),
        ));
    }
    let mut data = super::observations::summary(
        &tx,
        viewer,
        filter.from.as_deref(),
        filter.through.as_deref(),
    )
    .await?;
    data["version"] = 1.into();
    data["companyId"] = viewer.company.to_string().into();
    data["organizationId"] = viewer.organization.to_string().into();
    ctx.require_current_placement(&state.organization_placements)?;
    super::current_access(&state, viewer).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(data)))
}

async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(filter): Query<Filter>,
) -> Result<impl IntoResponse, ApiError> {
    filter.validate()?;
    let ctx = task_company_scope(&state, &session, filter.company_id).await?;
    let viewer = storage_scope(&ctx, filter.company_id);
    let access = load_field_access_context(&state.stdb, viewer.actor, viewer.organization)
        .await
        .map_err(ApiError::Internal)?
        .filter(|a| a.organization_id == viewer.organization && a.identity_hex == viewer.actor)
        .ok_or_else(forbidden)?;
    let allowed = projection(ctx.field_access(), &access, filter.task_id.is_some())?;
    let response = |mut data: serde_json::Value| {
        data["organizationId"] = viewer.organization.to_string().into();
        ([(header::CACHE_CONTROL, "private, no-store")], Json(data))
    };
    // During a rolling upgrade the detail table may not exist yet. Never
    // downgrade missing coverage to a verified zero or an empty history.
    if rollout_guard::refusal().await.is_some() {
        return Ok(response(coverage::incomplete(&filter)));
    }
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let creator = match filter.task_id.as_deref() {
        Some(id) => Some(tasks::handoff::read_for(pool, &ctx, viewer, id).await?.0),
        None => None,
    };
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let installed: bool = tx
        .query_one(
            "SELECT to_regclass('lumiere_platform.import_changeset_detail') IS NOT NULL",
            &[],
        )
        .await
        .map_err(ApiError::internal)?
        .get(0);
    if !installed {
        return Ok(response(coverage::incomplete(&filter)));
    }
    if let (Some(actor), Some(id)) = (creator.as_deref(), filter.task_id.as_deref()) {
        tasks::handoff::lock_grant(&tx, StorageScope { actor, ..viewer }, viewer.actor, id).await?;
    }
    ctx.require_current_placement(&state.organization_placements)?;
    let rows = tx
        .query(
            include_str!("insights/verified.sql"),
            &[
                &viewer.organization.to_string(),
                &viewer.company.to_string(),
                &creator,
                &filter.task_id,
                &filter.from,
                &filter.through,
                &(coverage::MAX_LINES + 1),
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    let data = coverage::report(&filter, allowed, rows.iter().map(coverage::Line::read));
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(response(data))
}
