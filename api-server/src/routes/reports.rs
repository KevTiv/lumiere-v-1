use std::{str::FromStr, sync::Arc};

use axum::{
    extract::{Path, Query, State},
    http::{header::CACHE_CONTROL, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use lumiere_policy_core::tenant_privacy::ProtectedOperation;
use lumiere_report_schedule::ReportSchedule;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tower_cookies::Cookies;

use crate::{
    commands::dispatch_session_reducer,
    error::ApiError,
    query_exec::{resolve_membership_company_id, row_u64},
    reports::{
        artifacts::{
            is_symbolic_report, program_layout, read_artifact, record_generated_report,
            symbolic_rerun_request, verify_artifact_bytes, verify_artifact_key,
        },
        auth::{
            ensure_report_access, ensure_report_history_access, mask_report_preview, ReportAccess,
        },
        catalog::{report_catalog, ReportCatalogV1},
        common::{GeneratedOwnerReportArtifactRow, ReportKey, ReportPreviewRequest},
        execution_context::InteractiveReportContext,
        generation::{generate_owner_report, ReportExecutionContext},
        render::render_pdf,
        service::{preview_report, report_artifact, report_history, ReportPreview},
    },
    sats::sats_option,
    session::ApiSession,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::{presented_api_token, require_org, resolve_session},
};

use super::ai_privacy::{authorize_operation, reauthorize_operation};

const EXPENSE_REPORT: ReportKey = ReportKey::ExpensePostingReviewV1;
const EXPENSE_OPERATION: ProtectedOperation = ProtectedOperation::ExpensePostingReviewV1;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportHistoryQuery {
    company_id: u64,
    preferred_report_id: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScheduleQuery {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnerScheduleInput {
    name: String,
    company_id: u64,
    report_key: String,
    #[serde(flatten)]
    timing: OwnerScheduleTiming,
    recipient_identities: Vec<String>,
    is_active: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnerScheduleTiming {
    frequency: String,
    hour: u8,
    minute: u8,
    timezone: String,
}

impl OwnerScheduleTiming {
    fn first_run(&self, now: DateTime<Utc>) -> Result<DateTime<Utc>, ApiError> {
        let timezone = crate::reports::timezone::parse_timezone(&self.timezone)?;
        ReportSchedule::new(&self.frequency, self.hour, self.minute, timezone)
            .and_then(|schedule| schedule.first_run(now))
            .map_err(|error| ApiError::BadRequest(error.into()))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnerScheduleUpdateInput {
    name: Option<String>,
    frequency: Option<String>,
    hour: Option<u8>,
    minute: Option<u8>,
    timezone: Option<String>,
    recipient_identities: Option<Vec<String>>,
    is_active: Option<bool>,
    next_run: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OwnerScheduleList {
    schedules: Vec<serde_json::Value>,
    runs: Vec<serde_json::Value>,
}

async fn catalog_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
) -> Result<Json<ReportCatalogV1>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let _context = TrustedOperationContext::for_resource_read(&state, &session)?;

    Ok(Json(report_catalog()))
}

async fn preview_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_key): Path<String>,
    Json(request): Json<ReportPreviewRequest>,
) -> Result<Response, ApiError> {
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    let report_key = ReportKey::from_str(&report_key)
        .map_err(|_| ApiError::NotFound("Unknown report key".into()))?;
    if report_key == EXPENSE_REPORT {
        let (preview, _) =
            protected_expense_preview(&state, &mut session, request, ReportAccess::Preview).await?;
        return Ok(([(CACHE_CONTROL, "private, no-store")], Json(preview)).into_response());
    }
    ensure_report_access(
        session.field_access.as_ref(),
        report_key,
        ReportAccess::Preview,
    )?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(request.company_id),
        "owner-report preview company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    let client = state.stdb.clone();
    let preview = preview_report(
        &client,
        report_key,
        organization_id,
        context.actor_identity(),
        request,
    )
    .await?;
    let preview = mask_report_preview(preview, session.field_access.as_ref());

    Ok(Json(preview).into_response())
}

async fn history_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReportHistoryQuery>,
) -> Result<Response, ApiError> {
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    if query.company_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId must be greater than zero".into(),
        ));
    }
    ensure_report_history_access(session.field_access.as_ref())?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(query.company_id),
        "owner-report history company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    let mut rows = report_history(
        context.client(),
        organization_id,
        company_id,
        context.actor_identity(),
        query.preferred_report_id,
    )
    .await?;
    if rows
        .iter()
        .any(|row| row.report_key == EXPENSE_REPORT.as_str())
    {
        // History includes protected metadata. Refresh the same field and
        // report permissions as a preview before releasing these rows.
        let visible = async {
            presented_api_token(&headers, &cookies)?;
            let admission = ProtectedReportAdmission::for_expense(
                &state,
                &session,
                company_id,
                ReportAccess::Preview,
            )
            .await?;
            symbolic::work_program::filter_history(&state, &session, &admission, &mut rows).await;
            admission.recheck(&state, &mut session).await
        }
        .await;
        if visible.is_err() {
            rows.retain(|row| row.report_key != EXPENSE_REPORT.as_str());
        }
    }
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(rows)).into_response())
}

async fn owner_schedule_recipients_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
) -> Result<Json<Vec<serde_json::Value>>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let rows = context
        .client()
        .query_sql(&format!(
            "SELECT user_identity FROM user_organization WHERE organization_id = {organization_id} AND is_active = true"
        ))
        .await
        .map_err(|error| ApiError::Internal(format!("list owner-report recipients: {error}")))?;
    Ok(Json(rows))
}

async fn owner_schedules_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ScheduleQuery>,
) -> Result<Json<OwnerScheduleList>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    if query.company_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId must be greater than zero".into(),
        ));
    }
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(query.company_id),
        "owner-report schedule company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    // SpacetimeDB SQL cannot compare an Option<u64> column to a scalar. Keep
    // tenant restriction in SQL, then apply the authorized company scope to
    // the decoded option value before returning any row.
    let schedules = context
        .client()
        .query_sql(&format!(
            "SELECT * FROM scheduled_report WHERE organization_id = {organization_id}"
        ))
        .await
        .map_err(|error| ApiError::Internal(format!("list owner-report schedules: {error}")))?
        .into_iter()
        .filter(|schedule| {
            row_u64(schedule, "companyId", "company_id").is_ok_and(|id| id == Some(company_id))
                && schedule
                    .get("ownerReportKey")
                    .or_else(|| schedule.get("owner_report_key"))
                    .is_some_and(|value| !value.is_null())
        })
        .collect::<Vec<_>>();
    let schedule_ids: std::collections::HashSet<u64> = schedules
        .iter()
        .filter_map(|schedule| schedule.get("id").and_then(|value| value.as_u64()))
        .collect();
    let runs = context
        .client()
        .query_sql(&format!(
        "SELECT * FROM scheduled_report_run WHERE organization_id = {organization_id} LIMIT 100"
    ))
        .await
        .map_err(|error| ApiError::Internal(format!("list owner-report runs: {error}")))?
        .into_iter()
        .filter(|run| {
            run.get("scheduledReportId")
                .or_else(|| run.get("scheduled_report_id"))
                .and_then(|value| value.as_u64())
                .is_some_and(|id| schedule_ids.contains(&id))
        })
        .collect();
    Ok(Json(OwnerScheduleList { schedules, runs }))
}

async fn owner_schedule_preview(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(timing): Query<OwnerScheduleTiming>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    let next_run = timing.first_run(Utc::now())?;
    Ok(Json(
        json!({ "nextRun": next_run.to_rfc3339_opts(SecondsFormat::Secs, true) }),
    ))
}

async fn owner_schedule_create(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(input): Json<OwnerScheduleInput>,
) -> Result<StatusCode, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    let report_key = ReportKey::from_str(&input.report_key)
        .map_err(|_| ApiError::BadRequest("unknown owner report key".into()))?;
    if report_key == EXPENSE_REPORT {
        return Err(ApiError::Forbidden(
            "Expense Posting Review runs interactively".into(),
        ));
    }
    ensure_report_access(
        session.field_access.as_ref(),
        report_key,
        ReportAccess::Export,
    )?;
    // Keep the wire shape required by the reducer. Both layers compute the first
    // run from trusted clocks so legacy clients and rolling releases stay safe.
    let next_run = input.timing.first_run(Utc::now())?;
    let company_id = input.company_id;
    let params = build_create_scheduled_report_params(input, next_run);
    dispatch_session_reducer(
        &state,
        &session,
        "create_scheduled_report",
        json!([organization_id, company_id, params]),
    )
    .await?;
    Ok(StatusCode::CREATED)
}

fn build_create_scheduled_report_params(
    input: OwnerScheduleInput,
    next_run: DateTime<Utc>,
) -> serde_json::Value {
    json!({
        "name": input.name,
        "report_template_id": sats_option(None::<u64>),
        "owner_report_key": sats_option(Some(input.report_key)),
        "timezone": sats_option(Some(input.timing.timezone)),
        "model": "owner_report",
        "frequency": input.timing.frequency,
        "hour": input.timing.hour,
        "minute": input.timing.minute,
        "attachment_format": "PDF",
        "next_run": timestamp_json(next_run.timestamp_micros()),
        "is_active": input.is_active.unwrap_or(true),
        "recipients": [],
        "recipient_identities": input.recipient_identities,
        "description": sats_option(None::<&str>),
        "domain": sats_option(None::<&str>),
        "day_of_week": sats_option(None::<u8>),
        "day_of_month": sats_option(None::<u8>),
        "subject": sats_option(None::<&str>),
        "body": sats_option(None::<&str>),
        "metadata": sats_option(None::<&str>),
    })
}

async fn owner_schedule_update(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_id): Path<u64>,
    Json(input): Json<OwnerScheduleUpdateInput>,
) -> Result<StatusCode, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    let next_run = input
        .next_run
        .as_deref()
        .map(parse_schedule_timestamp)
        .transpose()?;
    let params = build_update_owner_report_schedule_params(input, next_run);
    dispatch_session_reducer(
        &state,
        &session,
        "update_owner_report_schedule",
        json!([organization_id, report_id, params]),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

fn build_update_owner_report_schedule_params(
    input: OwnerScheduleUpdateInput,
    next_run: Option<i64>,
) -> serde_json::Value {
    json!({
        "name": sats_option(input.name),
        "frequency": sats_option(input.frequency),
        "hour": sats_option(input.hour),
        "minute": sats_option(input.minute),
        "timezone": sats_option(input.timezone),
        "recipient_identities": sats_option(input.recipient_identities),
        "is_active": sats_option(input.is_active),
        "next_run": sats_option(next_run.map(timestamp_json)),
    })
}

async fn owner_schedule_run_now(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_id): Path<u64>,
) -> Result<StatusCode, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    dispatch_session_reducer(
        &state,
        &session,
        "run_owner_report_schedule",
        json!([organization_id, report_id]),
    )
    .await?;
    Ok(StatusCode::ACCEPTED)
}

fn parse_schedule_timestamp(value: &str) -> Result<i64, ApiError> {
    DateTime::parse_from_rfc3339(value.trim())
        .map(|timestamp| timestamp.with_timezone(&Utc).timestamp_micros())
        .map_err(|_| ApiError::BadRequest("nextRun must be an ISO-8601 timestamp".into()))
}

fn timestamp_json(micros: i64) -> serde_json::Value {
    json!({ "__timestamp_micros_since_unix_epoch__": micros })
}

async fn artifact_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_id): Path<u64>,
) -> Result<Response, ApiError> {
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let organization_id = require_org(&session)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let artifact = report_artifact(
        trusted.client(),
        organization_id,
        report_id,
        trusted.actor_identity(),
    )
    .await?;
    let admission = if artifact.report_key == EXPENSE_REPORT.as_str() {
        presented_api_token(&headers, &cookies)?;
        Some(
            ProtectedReportAdmission::for_expense(
                &state,
                &session,
                artifact.company_id,
                ReportAccess::Export,
            )
            .await?,
        )
    } else {
        resolve_membership_company_id(
            &state.stdb,
            organization_id,
            trusted.actor_identity(),
            Some(artifact.company_id),
            "owner-report artifact company scope mismatch",
        )
        .await?;
        None
    };
    verify_artifact_key(&artifact, organization_id, trusted.actor_identity())?;
    if is_symbolic_report(&artifact)? && program_layout(&artifact.parameters_json)? {
        return symbolic::work_program::reopen(
            &state,
            &mut session,
            artifact.company_id,
            report_id,
        )
        .await;
    }
    let bytes = read_artifact(&state.config.report_artifact_store, &artifact.artifact_key)
        .await?
        .ok_or_else(|| ApiError::NotFound("report artifact is unavailable".into()))?;
    verify_artifact_bytes(&artifact, &bytes)?;
    if let Some(admission) = admission {
        admission.recheck(&state, &mut session).await?;
    }
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "application/pdf"),
            (axum::http::header::CONTENT_DISPOSITION, "attachment"),
            (CACHE_CONTROL, "private, no-store"),
        ],
        bytes,
    )
        .into_response())
}

async fn pdf_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_key): Path<String>,
    Json(request): Json<ReportPreviewRequest>,
) -> Result<Response, ApiError> {
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    require_org(&session)?;
    let report_key = ReportKey::from_str(&report_key)
        .map_err(|_| ApiError::NotFound("Unknown report key".into()))?;
    if report_key == EXPENSE_REPORT {
        return protected_expense_export(&state, &mut session, request).await;
    }
    let context = InteractiveReportContext::from_session(&state, &session)?;
    let generated = generate_owner_report(
        &state,
        ReportExecutionContext::interactive(context),
        report_key,
        request,
    )
    .await?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "application/pdf")],
        generated.pdf,
    )
        .into_response())
}

struct ProtectedReportAdmission {
    context: TrustedOperationContext,
    company: u64,
    revision: u64,
    access: ReportAccess,
}

impl ProtectedReportAdmission {
    async fn for_expense(
        state: &AppState,
        session: &ApiSession,
        company: u64,
        access: ReportAccess,
    ) -> Result<Self, ApiError> {
        let (context, revision) =
            authorize_operation(state, session, company, EXPENSE_OPERATION).await?;
        ensure_report_access(Some(context.field_access()), EXPENSE_REPORT, access)?;
        Ok(Self {
            context,
            company,
            revision,
            access,
        })
    }

    async fn preview(
        &self,
        state: &AppState,
        session: &mut ApiSession,
        request: ReportPreviewRequest,
    ) -> Result<ReportPreview, ApiError> {
        self.context.require_company_scope(&[request.company_id])?;
        let preview = preview_report(
            self.context.client(),
            EXPENSE_REPORT,
            self.context.organization_id(),
            self.context.actor_identity(),
            request,
        )
        .await?;
        self.recheck(state, session).await?;
        Ok(preview)
    }

    async fn recheck(
        &self,
        state: &AppState,
        session: &mut ApiSession,
    ) -> Result<TrustedOperationContext, ApiError> {
        let fresh = reauthorize_operation(
            state,
            session,
            self.company,
            EXPENSE_OPERATION,
            &self.context,
            self.revision,
        )
        .await?;
        ensure_report_access(Some(fresh.field_access()), EXPENSE_REPORT, self.access)?;
        Ok(fresh)
    }
}

async fn protected_expense_preview(
    state: &AppState,
    session: &mut ApiSession,
    request: ReportPreviewRequest,
    access: ReportAccess,
) -> Result<(ReportPreview, ProtectedReportAdmission), ApiError> {
    let admission =
        ProtectedReportAdmission::for_expense(state, session, request.company_id, access).await?;
    let preview = admission.preview(state, session, request).await?;
    Ok((preview, admission))
}

async fn protected_expense_export(
    state: &AppState,
    session: &mut ApiSession,
    request: ReportPreviewRequest,
) -> Result<Response, ApiError> {
    let (preview, admission) =
        protected_expense_preview(state, session, request, ReportAccess::Export).await?;
    let bytes = render_pdf(state, &preview).await?;
    let current = admission.recheck(state, session).await?;
    let recorded = record_generated_report(
        state,
        current.client(),
        current.organization_id(),
        &preview,
        &bytes,
        Some(admission.context.correlation_id()),
    )
    .await?;
    admission.recheck(state, session).await?;
    Ok(expense_download(bytes, recorded.id))
}

fn expense_download(bytes: Vec<u8>, report_id: u64) -> Response {
    let mut response = (
        [
            (axum::http::header::CONTENT_TYPE, "application/pdf"),
            (CACHE_CONTROL, "private, no-store"),
        ],
        bytes,
    )
        .into_response();
    response.headers_mut().insert(
        "x-lumiere-owner-report-id",
        axum::http::HeaderValue::from(report_id),
    );
    response
}

#[derive(Deserialize)]
struct SavedExpenseReportParameters {
    scope: SavedExpenseReportScope,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedExpenseReportScope {
    organization_id: u64,
    company_id: u64,
    local_date: String,
    timezone: String,
}

fn expense_rerun_request(
    artifact: &GeneratedOwnerReportArtifactRow,
    organization: u64,
) -> Result<ReportPreviewRequest, ApiError> {
    if artifact.report_key != EXPENSE_REPORT.as_str() || artifact.schema_version != 1 {
        return Err(ApiError::Unprocessable(
            "This report version cannot be rerun".into(),
        ));
    }
    let parameters: SavedExpenseReportParameters = serde_json::from_str(&artifact.parameters_json)
        .map_err(|_| {
            ApiError::Unavailable("Saved expense report parameters are unavailable".into())
        })?;
    let scope = parameters.scope;
    if scope.organization_id != organization || scope.company_id != artifact.company_id {
        return Err(ApiError::Unavailable(
            "Saved expense report scope could not be verified".into(),
        ));
    }
    Ok(ReportPreviewRequest {
        company_id: scope.company_id,
        date: scope.local_date,
        timezone: scope.timezone,
        scenario: None,
    })
}

async fn artifact_rerun_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(report_id): Path<u64>,
) -> Result<Response, ApiError> {
    presented_api_token(&headers, &cookies)?;
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    ensure_report_history_access(session.field_access.as_ref())?;
    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let artifact = report_artifact(
        trusted.client(),
        trusted.organization_id(),
        report_id,
        trusted.actor_identity(),
    )
    .await?;
    verify_artifact_key(
        &artifact,
        trusted.organization_id(),
        trusted.actor_identity(),
    )?;
    if is_symbolic_report(&artifact)? {
        let admission = ProtectedReportAdmission::for_expense(
            &state,
            &session,
            artifact.company_id,
            ReportAccess::Export,
        )
        .await?;
        let request = symbolic_rerun_request(
            &state.config.report_artifact_store,
            &artifact,
            trusted.organization_id(),
            trusted.actor_identity(),
        )
        .await?;
        admission.recheck(&state, &mut session).await?;
        return symbolic::run(
            &state,
            &mut session,
            request,
            ReportAccess::Export,
            Some(report_id),
        )
        .await;
    }
    let request = expense_rerun_request(&artifact, trusted.organization_id())?;
    protected_expense_export(&state, &mut session, request).await
}

mod dashboard_publication;
mod proposals;
mod symbolic;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .merge(symbolic::router())
        .merge(proposals::router())
        .route(
            "/reports/dashboards/:company_id/:dashboard_id/publish",
            post(dashboard_publication::publish),
        )
        .route("/reports/catalog", get(catalog_get))
        .route("/reports/history", get(history_get))
        .route("/reports/history/:report_id/pdf", get(artifact_get))
        .route(
            "/reports/history/:report_id/rerun",
            post(artifact_rerun_post),
        )
        .route(
            "/reports/schedules/recipients",
            get(owner_schedule_recipients_get),
        )
        .route(
            "/reports/schedules",
            get(owner_schedules_get).post(owner_schedule_create),
        )
        .route("/reports/schedules/preview", get(owner_schedule_preview))
        .route(
            "/reports/schedules/:report_id",
            patch(owner_schedule_update),
        )
        .route(
            "/reports/schedules/:report_id/run",
            post(owner_schedule_run_now),
        )
        .route("/reports/:report_key/preview", post(preview_post))
        .route("/reports/:report_key/pdf", post(pdf_post))
}

#[cfg(test)]
mod owner_schedule_tests {
    use super::*;

    #[test]
    fn expense_report_rerun_uses_saved_company_date_timezone_and_exact_version() {
        let mut artifact = GeneratedOwnerReportArtifactRow {
            company_id: 7,
            report_key: EXPENSE_REPORT.to_string(),
            schema_version: 1,
            renderer_version: "chromium-worker-v1".into(),
            artifact_key: String::new(),
            output_hash: String::new(),
            parameters_json: json!({"scope": {
                "organizationId":42, "companyId":7,
                "localDate":"2026-07-01", "timezone":"Africa/Kigali"
            }})
            .to_string(),
        };
        let request = expense_rerun_request(&artifact, 42).unwrap();
        assert_eq!(request.company_id, 7);
        assert_eq!(request.date, "2026-07-01");
        assert_eq!(request.timezone, "Africa/Kigali");
        assert!(expense_rerun_request(&artifact, 41).is_err());
        artifact.company_id = 8;
        assert!(expense_rerun_request(&artifact, 42).is_err());
        artifact.company_id = 7;
        artifact.schema_version = 2;
        assert!(expense_rerun_request(&artifact, 42).is_err());
    }

    #[test]
    fn legacy_create_timestamp_does_not_override_the_server_calculation() {
        let input: OwnerScheduleInput = serde_json::from_value(json!({
            "name": "Daily owner report",
            "companyId": 11,
            "reportKey": "daily_business_summary_v1",
            "frequency": "daily",
            "hour": 14,
            "minute": 30,
            "timezone": "Africa/Kigali",
            "recipientIdentities": ["recipient"],
            "nextRun": "2026-11-15T10:01:00Z"
        }))
        .expect("legacy create request parses");
        let now: DateTime<Utc> = "2026-11-15T10:00:00Z".parse().unwrap();
        let expected: DateTime<Utc> = "2026-11-15T12:30:00Z".parse().unwrap();
        assert_eq!(input.timing.first_run(now).unwrap(), expected);
    }

    #[test]
    fn create_scheduled_report_params_encode_options_as_sats_json() {
        let input = OwnerScheduleInput {
            name: "Daily summary".into(),
            company_id: 11,
            report_key: "daily_business_summary_v1".into(),
            timing: OwnerScheduleTiming {
                frequency: "daily".into(),
                hour: 8,
                minute: 15,
                timezone: "Africa/Kigali".into(),
            },
            recipient_identities: vec!["c200".into()],
            is_active: Some(false),
        };
        let next_run: DateTime<Utc> = "2026-11-15T06:15:00Z".parse().unwrap();
        let params = build_create_scheduled_report_params(input, next_run);

        assert_eq!(params["name"], "Daily summary");
        assert_eq!(params["report_template_id"], json!({ "none": [] }));
        assert_eq!(
            params["owner_report_key"],
            json!({ "some": "daily_business_summary_v1" })
        );
        assert_eq!(params["timezone"], json!({ "some": "Africa/Kigali" }));
        assert_eq!(params["model"], "owner_report");
        assert_eq!(params["frequency"], "daily");
        assert_eq!(params["hour"], 8);
        assert_eq!(params["minute"], 15);
        assert_eq!(params["attachment_format"], "PDF");
        assert_eq!(
            params["next_run"],
            json!({ "__timestamp_micros_since_unix_epoch__": next_run.timestamp_micros() })
        );
        assert_eq!(params["is_active"], false);
        assert_eq!(params["recipients"], json!([]));
        assert_eq!(params["recipient_identities"], json!(["c200"]));
        for none_field in [
            "description",
            "domain",
            "day_of_week",
            "day_of_month",
            "subject",
            "body",
            "metadata",
        ] {
            assert_eq!(params[none_field], json!({ "none": [] }), "{none_field}");
        }
    }

    #[test]
    fn update_owner_report_schedule_params_encode_some_and_none_as_sats_json() {
        let none_input = OwnerScheduleUpdateInput {
            name: None,
            frequency: None,
            hour: None,
            minute: None,
            timezone: None,
            recipient_identities: None,
            is_active: None,
            next_run: None,
        };
        let none_params = build_update_owner_report_schedule_params(none_input, None);
        for field in [
            "name",
            "frequency",
            "hour",
            "minute",
            "timezone",
            "recipient_identities",
            "is_active",
            "next_run",
        ] {
            assert_eq!(none_params[field], json!({ "none": [] }), "{field}");
        }

        let some_input = OwnerScheduleUpdateInput {
            name: Some("Weekly".into()),
            frequency: Some("weekly".into()),
            hour: Some(9),
            minute: Some(45),
            timezone: Some("UTC".into()),
            recipient_identities: Some(vec!["id1".into(), "id2".into()]),
            is_active: Some(true),
            next_run: None,
        };
        let some_params =
            build_update_owner_report_schedule_params(some_input, Some(1_767_225_600_000_000));
        assert_eq!(some_params["name"], json!({ "some": "Weekly" }));
        assert_eq!(some_params["frequency"], json!({ "some": "weekly" }));
        assert_eq!(some_params["hour"], json!({ "some": 9 }));
        assert_eq!(some_params["minute"], json!({ "some": 45 }));
        assert_eq!(some_params["timezone"], json!({ "some": "UTC" }));
        assert_eq!(
            some_params["recipient_identities"],
            json!({ "some": ["id1", "id2"] })
        );
        assert_eq!(some_params["is_active"], json!({ "some": true }));
        assert_eq!(
            some_params["next_run"],
            json!({ "some": { "__timestamp_micros_since_unix_epoch__": 1_767_225_600_000_000i64 } })
        );
    }
}

#[cfg(test)]
#[path = "reports/protected_expense_tests.rs"]
mod protected_expense_tests;
