//! Private monthly expense reports. Direct requests select only the built-in
//! design. The confirmed WorkProgram path is internal to the Reports owner.

pub(super) mod work_program;

use axum::{
    extract::{rejection::JsonRejection, State},
    http::{header::CONTENT_DISPOSITION, HeaderMap, HeaderValue},
    middleware,
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tower_cookies::Cookies;

use super::{expense_download, protected_expense_preview};
use crate::{
    error::ApiError,
    reports::{
        artifacts::record_symbolic_report,
        auth::ReportAccess,
        common::ReportPreviewRequest,
        render::render_symbolic_pdf,
        service::ReportPreview,
        symbolic::{monthly_expense_review, Object},
    },
    routes::operations::require_expected_account,
    session::ApiSession,
    state::AppState,
    web_session::{presented_api_token, require_org, resolve_session},
};

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/reports/expense_posting_review_v1/symbolic/preview",
            post(generate).layer(Extension(ReportAccess::Preview)),
        )
        .route(
            "/reports/expense_posting_review_v1/symbolic/pdf",
            post(generate).layer(Extension(ReportAccess::Export)),
        )
        .route_layer(middleware::from_fn(crate::middleware::no_store))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MonthlyRequest {
    company_id: u64,
    date: String,
    timezone: String,
}

#[derive(Serialize)]
struct MonthlyPreview<'a, T> {
    design: &'static str,
    summary: &'a str,
    source: T,
}

async fn generate(
    State(state): State<Arc<AppState>>,
    Extension(access): Extension<ReportAccess>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Result<Json<Object<MonthlyRequest>>, JsonRejection>,
) -> Result<Response, ApiError> {
    // Anonymous local development can fall back to a configured service
    // token. This private operation always requires an interactive credential.
    presented_api_token(&headers, &cookies)?;
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    // Both headers narrow the authenticated account. Neither grants authority.
    require_expected_account(&headers, organization_id, &session.identity_hex)
        .map_err(|_| ApiError::Conflict("The selected report account changed".into()))?;
    let Json(Object(scope)) =
        body.map_err(|_| ApiError::BadRequest("Invalid monthly expense report request".into()))?;
    let request = ReportPreviewRequest {
        company_id: scope.company_id,
        date: scope.date,
        timezone: scope.timezone,
        scenario: None,
    };
    run(&state, &mut session, request, access, None).await
}

pub(super) async fn run(
    state: &AppState,
    session: &mut ApiSession,
    request: ReportPreviewRequest,
    access: ReportAccess,
    parent_report_id: Option<u64>,
) -> Result<Response, ApiError> {
    let (preview, admission) = protected_expense_preview(state, session, request, access).await?;
    let unavailable = || ApiError::Unavailable("Monthly expense review is unavailable".into());
    let ReportPreview::ExpensePostingReviewV1(source) = &preview else {
        return Err(unavailable());
    };
    if source.generated_by != admission.context.actor_identity()
        || source.scope.organization_id != admission.context.organization_id()
        || source.scope.company_id != admission.company
    {
        return Err(unavailable());
    }
    let binding = monthly_expense_review(source).ok_or_else(unavailable)?;
    if access == ReportAccess::Preview {
        admission.recheck(state, session).await?;
        return Ok(Json(MonthlyPreview {
            design: "monthly_expense_review_v1",
            summary: binding.summary(),
            source: binding.preview_context(),
        })
        .into_response());
    }

    let bytes = render_symbolic_pdf(state, &binding)
        .await
        .map_err(|_| unavailable())?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(unavailable());
    }
    let current = admission.recheck(state, session).await?;
    let recorded = record_symbolic_report(
        state,
        current.client(),
        current.organization_id(),
        &preview,
        &bytes,
        admission.context.correlation_id(),
        parent_report_id,
    )
    .await?;
    admission.recheck(state, session).await?;
    Ok(download_response(bytes, recorded.id))
}

fn download_response(bytes: Vec<u8>, report_id: u64) -> Response {
    let mut response = expense_download(bytes, report_id);
    response.headers_mut().insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"monthly_expense_review_v1.pdf\""),
    );
    response
}
