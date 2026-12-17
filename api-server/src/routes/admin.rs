//! Superuser admin routes — tenant suspend and export.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    http::HeaderMap,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use tower_cookies::Cookies;

use crate::cold_tier::projection_observability::ProjectionStatus;
use crate::cold_tier::{pg_pool, projection_observability};
use crate::commands::dispatch_superuser_reducer;
use crate::error::ApiError;
use crate::session::{normalize_identity_hex_for_sql, resolve_api_session};
use crate::state::AppState;
use crate::web_session::stdb_identity_hex_hint;

struct SuperuserSession {
    session: crate::session::ApiSession,
}

impl SuperuserSession {
    fn client(&self, state: &AppState) -> stdb_client::StdbClient {
        state.client_with_token(&self.session.stdb_token)
    }

    fn session(&self) -> &crate::session::ApiSession {
        &self.session
    }
}

async fn require_superuser(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
) -> Result<SuperuserSession, ApiError> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok());
    let id_hint = stdb_identity_hex_hint(headers, cookies);
    let cookie_tok = cookies.get("stdb_token").map(|c| c.value().to_string());
    let session = resolve_api_session(state, auth, cookie_tok.as_deref(), id_hint.as_deref())
        .await?
        .ok_or(ApiError::Unauthorized)?;

    let id = normalize_identity_hex_for_sql(&session.identity_hex);
    let sql = format!(
        "SELECT is_active, is_superuser, metadata FROM user_profile WHERE identity = 0x{id}"
    );
    let client = state.client_with_token(&session.stdb_token);
    let rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    let is_superuser = rows
        .first()
        .and_then(|r| r.get("isSuperuser").or_else(|| r.get("is_superuser")))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !is_superuser
        || !rows.first().is_some_and(|profile| {
            profile
                .get("isActive")
                .or_else(|| profile.get("is_active"))
                .and_then(serde_json::Value::as_bool)
                == Some(true)
                && stdb_auth::profile_allows_interactive_session(
                    profile,
                    chrono::Utc::now().timestamp_micros(),
                )
        })
    {
        return Err(ApiError::Forbidden("Superuser required".into()));
    }
    Ok(SuperuserSession { session })
}

async fn suspend_organization(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(org_id): Path<u64>,
) -> Result<Json<Value>, ApiError> {
    let authority = require_superuser(&state, &headers, &cookies).await?;
    let client = authority.client(&state);

    let billing_sql = format!("SELECT id FROM billing_account WHERE organization_id = {org_id}");
    let rows = client
        .query_sql(&billing_sql)
        .await
        .map_err(ApiError::internal)?;
    let billing_id = rows
        .first()
        .and_then(|row| row.get("id").and_then(|v| v.as_u64()))
        .ok_or_else(|| ApiError::NotFound("Billing account not found".into()))?;

    dispatch_superuser_reducer(
        &state,
        authority.session(),
        org_id,
        "set_billing_status",
        json!([org_id, billing_id, "suspended"]),
    )
    .await?;

    Ok(Json(
        json!({ "ok": true, "organizationId": org_id, "status": "suspended" }),
    ))
}

fn projection_status_response(
    result: anyhow::Result<Option<ProjectionStatus>>,
) -> Result<Json<ProjectionStatus>, ApiError> {
    result
        .map_err(ApiError::unavailable)?
        .map(Json)
        .ok_or_else(|| ApiError::NotFound("Projection status not found".into()))
}

async fn organization_projection_status(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(org_id): Path<u64>,
) -> Result<Json<ProjectionStatus>, ApiError> {
    require_superuser(&state, &headers, &cookies).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    projection_status_response(projection_observability::read_projection_status(pool, org_id).await)
}

async fn export_organization(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(org_id): Path<u64>,
) -> Result<impl IntoResponse, ApiError> {
    let authority = require_superuser(&state, &headers, &cookies).await?;
    let client = authority.client(&state);

    // Best-effort pilot DR subset — not full module export (see docs/PILOT_RUNBOOK.md §3.4).
    const EXPORT_TABLES: &[&str] = &[
        "company",
        "user_organization",
        "contact",
        "lead",
        "sale_order",
        "purchase_order",
        "account_account",
        "account_journal",
        "account_move",
        "account_payment",
        "product",
        "stock_picking",
        "stock_move",
    ];
    let mut bundle = json!({
        "organizationId": org_id,
        "exportedAt": chrono_now_rfc3339(),
        "exportTables": EXPORT_TABLES,
        "notes": "Partial tenant export; many tables (audit, settings, HR, etc.) are omitted. No restore API.",
        "tables": {},
    });
    let mut errors = serde_json::Map::new();
    for table in EXPORT_TABLES {
        let sql = format!("SELECT * FROM {table} WHERE organization_id = {org_id}");
        match client.query_sql(&sql).await {
            Ok(rows) => {
                bundle["tables"][table] = json!(rows);
            }
            Err(error) => {
                tracing::warn!(
                    organization_id = org_id,
                    table,
                    %error,
                    "organization export table query failed"
                );
                errors.insert((*table).to_string(), json!(error.to_string()));
            }
        }
    }
    bundle["errors"] = serde_json::Value::Object(errors);

    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "application/json"),
            (
                axum::http::header::CONTENT_DISPOSITION,
                "attachment; filename=\"org-export.json\"",
            ),
        ],
        bundle.to_string(),
    ))
}

fn chrono_now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/admin/organizations/:org_id/projection-status",
            get(organization_projection_status),
        )
        .route(
            "/admin/organizations/:org_id/suspend",
            post(suspend_organization),
        )
        .route(
            "/admin/organizations/:org_id/export",
            post(export_organization),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::test_support::test_config;
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        response::IntoResponse,
    };
    use serde_json::json;
    use tower::ServiceExt;

    fn status_fixture() -> ProjectionStatus {
        ProjectionStatus {
            organization_id: 42,
            stdb_head_sequence: 18,
            durable_sequence: 15,
            backlog_commits: 3,
            oldest_unprojected_at: Some(1_750_000_000_000_000),
            oldest_unprojected_age_seconds: Some(9),
            last_error: None,
            quarantined_sequence: None,
        }
    }

    #[tokio::test]
    async fn projection_status_route_requires_authentication() {
        let state = Arc::new(AppState::new(test_config(None)));
        let response = router()
            .layer(tower_cookies::CookieManagerLayer::new())
            .with_state(state)
            .oneshot(
                Request::builder()
                    .uri("/admin/organizations/42/projection-status")
                    .body(Body::empty())
                    .expect("build request"),
            )
            .await
            .expect("route response");

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn projection_status_response_preserves_typed_shape() {
        let Json(status) =
            projection_status_response(Ok(Some(status_fixture()))).expect("present status");
        let value = serde_json::to_value(status).expect("serialize projection status");

        assert_eq!(value["organizationId"], 42);
        assert_eq!(value["stdbHeadSequence"], 18);
        assert_eq!(value["durableSequence"], 15);
        assert_eq!(value["backlogCommits"], 3);
        assert!(value.get("organization_id").is_none());
    }

    #[test]
    fn projection_status_response_reports_missing_status() {
        let error = projection_status_response(Ok(None)).expect_err("missing status");
        assert!(matches!(error, ApiError::NotFound(_)));
    }

    #[tokio::test]
    async fn projection_status_response_fails_closed_when_postgres_is_unavailable() {
        let error = projection_status_response(Err(anyhow::anyhow!("database unavailable")))
            .expect_err("database failure");
        let response = error.into_response();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = to_bytes(response.into_body(), 1024)
            .await
            .expect("read response body");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).expect("decode response body"),
            json!({"error": "Service temporarily unavailable"})
        );
    }

    #[test]
    fn chrono_now_rfc3339_returns_utc_rfc3339() {
        let ts = chrono_now_rfc3339();
        assert!(ts.ends_with('Z'));
        chrono::DateTime::parse_from_rfc3339(&ts).expect("valid RFC 3339 timestamp");
    }
}
