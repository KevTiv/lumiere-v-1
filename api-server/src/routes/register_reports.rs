//! Append-only till worksheets. No reducer or ledger writes are made by this service.
mod history;
mod imported;
mod settlement;
mod source;

use crate::{
    error::ApiError, state::AppState, trusted_context::TrustedOperationContext, work_store,
};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderValue},
    routing::get,
    Json, Router,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::{has_resource_field_read_permission, permission_allowed, FieldAccessContext};
use tower_cookies::Cookies;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/register-reports/:session_id", get(load).post(save))
        .layer(DefaultBodyLimit::max(8192))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Scope {
    organization_id: u64,
    company_id: u64,
    config_id: u64,
    message_id: Option<source::MessageId>,
}

struct Register {
    session_id: u64,
    currency_id: u64,
    code: String,
    decimals: u32,
    opening_minor: i64,
    order_count: u32,
    order_ids: Vec<u64>,
    method_ids: Vec<u64>,
    net_cash: Option<i64>,
    open: bool,
    closed: bool,
    opener: bool,
}

fn forbidden() -> ApiError {
    ApiError::Forbidden("Register report access denied".into())
}

fn invalid() -> ApiError {
    ApiError::Unprocessable("Check register report amounts and currency".into())
}

fn stale() -> ApiError {
    ApiError::Conflict("Session or report changed. Refresh and verify the current revision.".into())
}

fn decode<T: DeserializeOwned>(rows: Vec<Value>) -> Option<Vec<T>> {
    rows.into_iter()
        .map(|row| serde_json::from_value(row).ok())
        .collect()
}

async fn one(ctx: &TrustedOperationContext, sql: &str) -> Result<Value, ApiError> {
    let mut rows = ctx
        .client()
        .query_sql(sql)
        .await
        .map_err(ApiError::internal)?;
    if rows.len() != 1 {
        return Err(forbidden());
    }
    rows.pop().ok_or_else(forbidden)
}

fn can_read(access: &FieldAccessContext) -> bool {
    [
        (
            "pos-sessions",
            &[
                "config_id",
                "state",
                "order_count",
                "cash_register_balance_start",
                "cash_register_balance_end_real",
            ][..],
        ),
        ("pos-configs", &["company_id", "currency_id"]),
    ]
    .iter()
    .all(|(resource, fields)| {
        fields
            .iter()
            .all(|field| has_resource_field_read_permission(Some(access), resource, field))
    })
}

fn can_review(access: &FieldAccessContext) -> bool {
    permission_allowed(access, "pos_session", "close")
}

fn can_save(access: &FieldAccessContext) -> bool {
    permission_allowed(access, "pos_session", "write") || can_review(access)
}

async fn register(
    ctx: &TrustedOperationContext,
    scope: &Scope,
    session_id: u64,
) -> Result<Register, ApiError> {
    if !can_read(ctx.field_access()) || session_id == 0 || scope.config_id == 0 {
        return Err(forbidden());
    }
    let org = ctx.organization_id();
    let company = scope.company_id;
    let config_id = scope.config_id;
    let tab = one(ctx, &format!(
        "SELECT state, user_id, cash_register_balance_start, order_count, order_ids FROM pos_session WHERE organization_id = {org} AND id = {session_id} AND config_id = {config_id}"
    )).await?;
    let config = one(ctx, &format!(
        "SELECT currency_id, payment_method_ids FROM pos_config WHERE organization_id = {org} AND company_id = {company} AND id = {config_id}"
    )).await?;
    let currency_id = config["currencyId"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or_else(invalid)?;
    let currency = one(ctx, &format!(
        "SELECT code, decimal_places FROM currency WHERE organization_id = {org} AND id = {currency_id} AND active = true"
    )).await?;
    let code = currency["code"]
        .as_str()
        .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
        .ok_or_else(invalid)?;
    let decimals = currency["decimalPlaces"]
        .as_u64()
        .filter(|d| *d <= 6)
        .ok_or_else(invalid)? as u32;
    let opening_minor = tab["cashRegisterBalanceStart"]
        .as_number()
        .and_then(|n| settlement::minor(n, decimals))
        .filter(|n| *n >= 0)
        .ok_or_else(invalid)?;
    let order_count = tab["orderCount"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(invalid)?;
    let mut register = Register {
        session_id,
        currency_id,
        code: code.into(),
        decimals,
        opening_minor,
        order_count,
        order_ids: serde_json::from_value(tab["orderIds"].clone()).map_err(ApiError::internal)?,
        method_ids: serde_json::from_value(config["paymentMethodIds"].clone())
            .map_err(ApiError::internal)?,
        closed: tab["state"] == "Closed",
        open: matches!(tab["state"].as_str(), Some("Opened" | "ClosingControl")),
        opener: tab["userId"].as_str().is_some_and(|identity| {
            let user = identity
                .strip_prefix("0x")
                .or_else(|| identity.strip_prefix("0X"))
                .unwrap_or(identity);
            user.eq_ignore_ascii_case(ctx.actor_identity())
        }),
        net_cash: None,
    };
    if register.open {
        register.net_cash = settlement::net_cash(ctx, scope, &register).await;
    }
    Ok(register)
}

type Response = (HeaderMap, Json<Value>);
fn private(data: Value) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    (headers, Json(data))
}

async fn load(
    State(state): State<Arc<AppState>>,
    Path(id): Path<u64>,
    Query(scope): Query<Scope>,
    headers: HeaderMap,
    cookies: Cookies,
) -> Result<Response, ApiError> {
    let ctx = work_store::authorize(
        &state,
        &headers,
        &cookies,
        scope.organization_id,
        scope.company_id,
    )
    .await?;
    let till = register(&ctx, &scope, id).await?;
    let source = source::lookup(&ctx, &scope, &till).await?;
    let client = work_store::connection().await?;
    let events = history::read(&client, &scope, id).await?;
    let imports = imported::read(&client, &scope, id).await?;
    let import = source.as_ref().and_then(|item| item.imported.as_ref());
    let writable = can_save(ctx.field_access()) && !import.is_some_and(|item| item.already_linked);
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(private(json!({
        "organizationId": scope.organization_id.to_string(), "companyId": scope.company_id.to_string(),
        "sessionId": id.to_string(), "configId": scope.config_id.to_string(),
        "currencyId": till.currency_id.to_string(), "code": till.code, "decimals": till.decimals,
        "openingMinor": till.opening_minor, "orderCount": till.order_count, "netCashMinor": till.net_cash,
        "canSave": till.open && writable, "canReview": can_review(ctx.field_access()),
        "canAttach": till.closed && import.is_some() && writable, "imports": imports,
        "canPrefill": import.is_none() && till.open && till.opener && can_review(ctx.field_access()) && permission_allowed(ctx.field_access(), "pos_session", "write"),
        "actorId": ctx.actor_identity(), "source": source, "events": events,
    })))
}

async fn save(
    State(state): State<Arc<AppState>>,
    Path(id): Path<u64>,
    Query(scope): Query<Scope>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(request): Json<history::Command>,
) -> Result<Response, ApiError> {
    let ctx = work_store::authorize(
        &state,
        &headers,
        &cookies,
        scope.organization_id,
        scope.company_id,
    )
    .await?;
    if !can_save(ctx.field_access()) || (request.is_review() && !can_review(ctx.field_access())) {
        return Err(forbidden());
    }
    let till = register(&ctx, &scope, id).await?;
    let source = source::lookup(&ctx, &scope, &till).await?;
    let mut client = work_store::connection().await?;
    let transaction = client.transaction().await.map_err(work_store::db_error)?;
    ctx.require_current_placement(&state.organization_placements)?;
    let revision = history::append(
        &transaction,
        &scope,
        &till,
        ctx.actor_identity(),
        source.as_ref(),
        request,
    )
    .await?;
    ctx.require_current_placement(&state.organization_placements)?;
    transaction.commit().await.map_err(work_store::db_error)?;
    Ok(private(json!({"revision":revision})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_history_entry_and_review_permissions() {
        let mut access = FieldAccessContext {
            organization_id: 1,
            role_permissions: vec!["pos_session:read".into(), "pos_config:read".into()],
            ..Default::default()
        };
        assert!(can_read(&access));
        assert!(!can_save(&access));
        access.role_permissions.push("pos_session:write".into());
        assert!(can_save(&access));
        assert!(!can_review(&access));
        access.role_permissions.push("pos_session:close".into());
        assert!(can_review(&access));
        access.role_permissions.remove(0);
        assert!(!can_read(&access));
    }
}
