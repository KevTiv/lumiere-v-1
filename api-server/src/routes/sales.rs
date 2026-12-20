//! `/v1/sales/*` — parity with `frontend/web/app/api/sales/*/route.ts`.

use std::sync::Arc;

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use tower_cookies::Cookies;

use crate::commands::dispatch_session_reducer;
use crate::error::ApiError;
use crate::query_exec::{execute_resource_query, resolve_sales_company_id};
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::{require_org, resolve_session};

mod creations;
mod custom_fields;

fn value_as_u64(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn find_order_by_id(rows: &[Value], order_id: u64) -> Option<Value> {
    rows.iter()
        .find(|o| value_as_u64(o.get("id").unwrap_or(&Value::Null)) == Some(order_id))
        .cloned()
}

async fn sale_order_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let order_id: u64 = id
        .parse()
        .map_err(|_| ApiError::BadRequest("Invalid order ID".into()))?;

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let orders = execute_resource_query(
        &client,
        "sale-orders",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;
    let order = find_order_by_id(&orders, order_id)
        .ok_or_else(|| ApiError::NotFound("Sale order not found".into()))?;
    Ok(Json(json!({ "data": order })))
}

async fn sale_order_put(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<String>,
    Json(params): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let order_id: u64 = id
        .parse()
        .map_err(|_| ApiError::BadRequest("Invalid order ID".into()))?;

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let rows = client
        .query_sql(&format!(
            "SELECT company_id FROM sale_order WHERE id = {order_id} AND organization_id = {org_id} LIMIT 1"
        ))
        .await
        .map_err(ApiError::internal)?;
    let order = rows
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::NotFound("Sale order not found".into()))?;
    let order_company_id = order
        .get("companyId")
        .or_else(|| order.get("company_id"))
        .and_then(value_as_u64)
        .ok_or_else(|| ApiError::Unprocessable("Sale order company is unavailable".into()))?;
    let company_id = resolve_sales_company_id(
        client,
        org_id,
        trusted.actor_identity(),
        Some(order_company_id),
    )
    .await?;

    let context = dispatch_session_reducer(
        &state,
        &session,
        "update_sale_order",
        json!([org_id, company_id, order_id, params]),
    )
    .await?;

    let orders = execute_resource_query(
        context.client(),
        "sale-orders",
        org_id,
        context.actor_identity(),
        Some(context.field_access()),
    )
    .await?;
    let updated = find_order_by_id(&orders, order_id);
    Ok(Json(json!({ "data": updated })))
}

async fn sale_order_delete(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let order_id: u64 = id
        .parse()
        .map_err(|_| ApiError::BadRequest("Invalid order ID".into()))?;

    let reason: Option<String> = if body.is_empty() {
        None
    } else {
        serde_json::from_slice::<Value>(&body).ok().and_then(|v| {
            v.get("reason")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
        })
    };

    dispatch_session_reducer(
        &state,
        &session,
        "cancel_sale_order",
        json!([org_id, order_id, reason]),
    )
    .await?;

    Ok(Json(
        json!({ "data": { "message": "Sale order cancelled successfully" } }),
    ))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/sales/order-creations/:receipt", get(creations::get))
        .route("/sales/order-custom-fields", post(custom_fields::read))
        .route(
            "/sales/orders/:id",
            get(sale_order_get)
                .put(sale_order_put)
                .delete(sale_order_delete),
        )
}
