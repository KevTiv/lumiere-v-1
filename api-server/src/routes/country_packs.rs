//! `/v1/country-packs/*` — global catalog + company-scoped locale pack activations.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::query_exec::resolve_membership_company_id;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::OrgSession;

async fn catalog_get(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let mut data = context
        .client()
        .query_sql(&format!(
            "SELECT pack_key, country_code, name, region, version, acceptance_status, \
             effective_from, effective_to, is_active, metadata \
             FROM country_pack_definition WHERE organization_id = {organization_id}"
        ))
        .await
        .map_err(ApiError::internal)?;
    data.sort_by(|left, right| {
        let left_name = left.get("name").and_then(Value::as_str).unwrap_or("");
        let right_name = right.get("name").and_then(Value::as_str).unwrap_or("");
        left_name.cmp(right_name)
    });
    Ok(Json(json!({ "data": data })))
}

async fn company_packs_get(
    State(state): State<Arc<AppState>>,
    Path(company_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(company_id),
        "country-pack company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    let data = context
        .client()
        .query_sql(&format!(
            "SELECT id, company_id, pack_key, pinned_pack_version, enabled, configuration, activated_at, updated_at \
             FROM company_country_pack WHERE organization_id = {organization_id} AND company_id = {company_id}"
        ))
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "data": data })))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/country-packs/catalog", get(catalog_get))
        .route("/country-packs/:company_id", get(company_packs_get))
}
