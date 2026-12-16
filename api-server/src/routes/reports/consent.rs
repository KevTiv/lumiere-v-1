//! Authenticated HTTP consent routes for symbolic expense proposals.
//!
//! Mounted under the gated `pilot_router` in `proposals.rs`. Authority splits
//! across three distinct principals enforced by the native reducers and
//! procedure:
//! - Platform operator (`configure_ai_symbolic_endpoint`)
//! - Tenant administrator (`set_ai_symbolic_endpoint_enabled`)
//! - Interactive organization member (`set_ai_symbolic_grant`, `list_ai_symbolic_consent`)
//!
//! Routes deliberately avoid requiring `hr_expense` / `account_move` export
//! permissions so platform operators and tenant admins can manage endpoints and
//! tenant activation without holding finance report permissions.

use std::sync::Arc;

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use stdb_client::{ReducerCall, StdbClientError};
use tower_cookies::Cookies;

use super::{
    input, invalid,
    native::{read_bounded, transport},
    stale, unavailable, Body,
};
use crate::{
    error::ApiError,
    query_exec::resolve_membership_company_id,
    routes::operations::require_expected_account,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::{presented_api_token, require_org, resolve_session},
};

const CONSENT_BASE: &str = "/reports/expense_posting_review_v1/symbolic/consent";
const MAX_CONSENT_LIST_BYTES: usize = 256 * 1024;
const DAY_SECS: i64 = 86_400;

pub(super) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(&format!("{CONSENT_BASE}/list"), post(list))
        .route(&format!("{CONSENT_BASE}/endpoint"), post(endpoint))
        .route(&format!("{CONSENT_BASE}/activation"), post(activation))
        .route(&format!("{CONSENT_BASE}/grant"), post(grant))
}

fn denied() -> ApiError {
    ApiError::Forbidden("Symbolic consent action denied".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsentListRequest {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EndpointConfigRequest {
    company_id: u64,
    endpoint_id: String,
    expected_revision: u64,
    issuer: String,
    audience: String,
    client_id: String,
    placement_generation: u64,
    valid_until_unix: i64,
    zero_retention: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EndpointActivationRequest {
    company_id: u64,
    endpoint_id: String,
    expected_revision: u64,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GrantRequest {
    company_id: u64,
    endpoint_id: String,
    endpoint_revision: u64,
    expected_revision: u64,
    expires_at_unix: i64,
    revoke: bool,
}

fn valid_endpoint_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
}

fn valid_reference(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'*')
}

fn valid_https_url(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("https://") else {
        return false;
    };
    if rest.is_empty()
        || rest.starts_with('/')
        || !valid_reference(value)
        || value.contains(['?', '#', '@', '\\'])
    {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(value) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.host_str().is_some_and(|host| !host.is_empty())
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.query().is_none()
        && parsed.fragment().is_none()
}

async fn consent_context(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    company_id: u64,
) -> Result<TrustedOperationContext, ApiError> {
    presented_api_token(headers, cookies)?;
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    require_expected_account(headers, organization_id, &session.identity_hex)
        .map_err(|_| stale())?;
    if company_id == 0 {
        return Err(invalid());
    }
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(context)
}

async fn call_consent_reducer(
    state: &AppState,
    context: &TrustedOperationContext,
    reducer_name: &'static str,
    params: Value,
) -> Result<(), ApiError> {
    context.require_current_placement(&state.organization_placements)?;
    let call = ReducerCall::from_name(reducer_name, json!([context.organization_id(), params]))
        .map_err(|_| unavailable())?;
    context
        .client()
        .clone()
        .with_http_client(transport()?)
        .call_reducer(call)
        .await
        .map_err(map_reducer_error)
}

fn map_reducer_error(error: anyhow::Error) -> ApiError {
    if let Some(StdbClientError::Http(status, _)) = error.downcast_ref::<StdbClientError>() {
        if status.starts_with("400") || status.starts_with("401") || status.starts_with("403") {
            return denied();
        }
    }
    unavailable()
}

async fn list(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<ConsentListRequest>,
) -> Result<Json<Value>, ApiError> {
    let req = input(body)?;
    let context = consent_context(&state, &headers, &cookies, req.company_id).await?;
    let client = context.client();
    let url = format!(
        "{}/v1/database/{}/call/list_ai_symbolic_consent",
        client.base_url(),
        client.module()
    );
    let response = transport()?
        .post(url)
        .bearer_auth(client.token())
        .json(&json!([context.organization_id(), req.company_id]))
        .send()
        .await
        .map_err(|_| unavailable())?;
    let encoded: String = read_bounded(response, MAX_CONSENT_LIST_BYTES).await?;
    let payload: Value = serde_json::from_str::<Option<Value>>(&encoded)
        .map_err(|_| unavailable())?
        .ok_or_else(denied)?;
    if !payload.is_object() && !payload.is_array() {
        return Err(unavailable());
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok(Json(payload))
}

async fn endpoint(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<EndpointConfigRequest>,
) -> Result<StatusCode, ApiError> {
    let req = input(body)?;
    let now = Utc::now().timestamp();
    if !valid_endpoint_id(&req.endpoint_id)
        || !valid_https_url(&req.issuer)
        || !valid_https_url(&req.audience)
        || !valid_reference(&req.client_id)
        || req.placement_generation == 0
        || req.valid_until_unix <= now
        || req.valid_until_unix > now.saturating_add(365 * DAY_SECS)
    {
        return Err(invalid());
    }
    let context = consent_context(&state, &headers, &cookies, req.company_id).await?;
    call_consent_reducer(
        &state,
        &context,
        "configure_ai_symbolic_endpoint",
        json!({
            "company_id": req.company_id,
            "endpoint_id": req.endpoint_id,
            "expected_revision": req.expected_revision,
            "issuer": req.issuer,
            "audience": req.audience,
            "client_id": req.client_id,
            "placement_generation": req.placement_generation,
            "valid_until_unix": req.valid_until_unix,
            "zero_retention": req.zero_retention,
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn activation(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<EndpointActivationRequest>,
) -> Result<StatusCode, ApiError> {
    let req = input(body)?;
    if !valid_endpoint_id(&req.endpoint_id) {
        return Err(invalid());
    }
    let context = consent_context(&state, &headers, &cookies, req.company_id).await?;
    call_consent_reducer(
        &state,
        &context,
        "set_ai_symbolic_endpoint_enabled",
        json!({
            "company_id": req.company_id,
            "endpoint_id": req.endpoint_id,
            "expected_revision": req.expected_revision,
            "enabled": req.enabled,
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn grant(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<GrantRequest>,
) -> Result<StatusCode, ApiError> {
    let req = input(body)?;
    if !valid_endpoint_id(&req.endpoint_id) {
        return Err(invalid());
    }
    if !req.revoke {
        let now = Utc::now().timestamp();
        if req.endpoint_revision == 0
            || req.expires_at_unix <= now
            || req.expires_at_unix > now.saturating_add(30 * DAY_SECS)
        {
            return Err(invalid());
        }
    }
    let context = consent_context(&state, &headers, &cookies, req.company_id).await?;
    let company_id = resolve_membership_company_id(
        context.client(),
        context.organization_id(),
        context.actor_identity(),
        Some(req.company_id),
        "Symbolic consent company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    call_consent_reducer(
        &state,
        &context,
        "set_ai_symbolic_grant",
        json!({
            "company_id": company_id,
            "endpoint_id": req.endpoint_id,
            "endpoint_revision": req.endpoint_revision,
            "expected_revision": req.expected_revision,
            "expires_at_unix": req.expires_at_unix,
            "revoke": req.revoke,
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_url_validation_rejects_credentials_queries_fragments_and_http() {
        for valid in [
            "https://id.example.org",
            "https://mcp.example.org/mcp",
            "https://auth.example.org:8443/v1/issuer",
        ] {
            assert!(valid_https_url(valid), "expected valid: {valid}");
        }
        for invalid_url in [
            "",
            "http://id.example.org",
            "http://127.0.0.1:8080",
            "https://user:pass@id.example.org",
            "https://user@id.example.org",
            "https://id.example.org?query=1",
            "https://id.example.org?",
            "https://id.example.org#fragment",
            "https://id.example.org#",
            "https://id.example.org/*",
            "https://id.example.org\\path",
            "https:///missing-host",
            "ftp://id.example.org",
        ] {
            assert!(
                !valid_https_url(invalid_url),
                "expected invalid: {invalid_url}"
            );
        }
    }
}
