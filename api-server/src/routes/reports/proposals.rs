//! An authenticated user can review an unbound proposal, accept a pinned
//! revision and separately confirm a monthly run. Only the internal gateway
//! receives callbacks, and only Reports reads or releases private values.

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    middleware,
    response::Response,
    routing::post,
    Extension, Json, Router,
};
use chrono::{NaiveDate, Utc};
use lumiere_auth_context::ActorContext;
use lumiere_policy_core::symbolic::{DesignV1, ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_cookies::Cookies;
use uuid::Uuid;

use super::{symbolic::work_program, ProtectedReportAdmission, EXPENSE_OPERATION, EXPENSE_REPORT};
use crate::{
    error::ApiError,
    reports::{
        auth::{ensure_report_access, ReportAccess},
        common::ReportPreviewRequest,
        symbolic::{
            program::{digest_text, Receipt, RunBinding},
            Object,
        },
        timezone::month_window,
    },
    routes::{ai_privacy::resolve_effective, operations::require_expected_account},
    session::ApiSession,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::{presented_api_token, require_org, resolve_session},
};

#[path = "consent.rs"]
mod consent;
mod gateway;
mod native;
pub(super) use native::ReportWriter;
use native::{decide, lookup, Decision, Lookup, Run};

const GATEWAY_SECRET: &str = "x-lumiere-gateway-secret";

struct Pilot {
    gateway_secret: String,
    writer_token: String,
}

impl Pilot {
    fn check_distinct_principals(
        &self,
        state: &AppState,
        actor_token: &str,
    ) -> Result<(), ApiError> {
        let tokens = [
            self.gateway_secret.as_str(),
            self.writer_token.as_str(),
            state.stdb.token(),
            actor_token,
        ];
        let valid = tokens.iter().enumerate().all(|(index, token)| {
            !token.is_empty() && token.trim() == *token && !tokens[..index].contains(token)
        });
        if !valid {
            return Err(unavailable());
        }
        Ok(())
    }
}

pub(super) fn router() -> Router<Arc<AppState>> {
    if std::env::var("LUMIERE_SYMBOLIC_EXPENSE_PILOT").as_deref() != Ok("true") {
        return Router::new();
    }
    let secret = |name| {
        std::env::var(name)
            .ok()
            .filter(|s| !s.is_empty() && s.trim() == s)
    };
    let (Some(gateway_secret), Some(writer_token)) = (
        secret("LUMIERE_AI_GATEWAY_INTERNAL_SECRET"),
        secret("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN"),
    ) else {
        return Router::new();
    };
    if gateway_secret == writer_token {
        return Router::new();
    }
    pilot_router(Pilot {
        gateway_secret,
        writer_token,
    })
}

fn pilot_router(pilot: Pilot) -> Router<Arc<AppState>> {
    let base = "/reports/expense_posting_review_v1/symbolic/proposals";
    Router::new()
        .route(&format!("{base}/list"), post(list))
        .route(&format!("{base}/decline"), post(decline))
        .route(&format!("{base}/prepare"), post(prepare))
        .route(&format!("{base}/confirm"), post(confirm))
        .merge(consent::routes())
        .route(
            "/reports/internal/symbolic-expense",
            post(gateway::callback),
        )
        .layer(DefaultBodyLimit::max(2048))
        .layer(Extension(Arc::new(pilot)))
        .route_layer(middleware::from_fn(crate::middleware::no_store))
}

#[cfg(test)]
pub(super) fn test_router() -> Router<Arc<AppState>> {
    pilot_router(Pilot {
        gateway_secret: "test-gateway-secret".into(),
        writer_token: "report-writer".into(),
    })
}

fn unavailable() -> ApiError {
    ApiError::Unavailable("Private report unavailable".into())
}
fn stale() -> ApiError {
    ApiError::Conflict("Please refresh the private report offer".into())
}
fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid private report request".into())
}

type Body<T> = Result<Json<Object<T>>, JsonRejection>;
fn input<T>(body: Body<T>) -> Result<T, ApiError> {
    let Json(Object(value)) = body.map_err(|_| invalid())?;
    Ok(value)
}

async fn actor(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    company: u64,
    access: ReportAccess,
) -> Result<(ApiSession, ProtectedReportAdmission), ApiError> {
    presented_api_token(headers, cookies)?;
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    require_expected_account(headers, require_org(&session)?, &session.identity_hex)
        .map_err(|_| stale())?;
    if company == 0 {
        return Err(invalid());
    }
    let admission = ProtectedReportAdmission::for_expense(state, &session, company, access).await?;
    Ok((session, admission))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Company {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decline {
    company_id: u64,
    proposal_id: String,
    design_digest: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Prepare {
    company_id: u64,
    proposal_id: String,
    design_digest: String,
    date: String,
    timezone: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirm {
    company_id: u64,
    request_id: String,
    nonce: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proposal {
    proposal_id: String,
    client_id: String,
    design: DesignV1,
    status: String,
    program_version_id: Option<String>,
    manifest_hash: Option<String>,
    manifest_json: Option<String>,
}

fn id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|v| *v != 0 && v.to_string() == value)
        .ok_or_else(invalid)
}

fn check_offer(request: &str, nonce: &str) -> Result<(), ApiError> {
    if request == nonce
        || ![request, nonce].iter().all(|s| {
            Uuid::parse_str(s).is_ok_and(|v| {
                v.get_version() == Some(uuid::Version::Random)
                    && v.get_variant() == uuid::Variant::RFC4122
                    && v.to_string() == *s
            })
        })
    {
        return Err(invalid());
    }
    Ok(())
}

fn month(date: &str, timezone: &str) -> Result<String, ApiError> {
    let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| invalid())?;
    if date.len() != 10
        || date.starts_with("0000")
        || !date.ends_with("-01")
        || parsed.to_string() != date
        || timezone.len() > 64
    {
        return Err(invalid());
    }
    month_window(parsed, timezone).map_err(|_| invalid())?;
    Ok(parsed.format("%Y-%m").to_string())
}

async fn inbox(admission: &ProtectedReportAdmission) -> Result<Vec<Proposal>, ApiError> {
    let rows: Vec<Proposal> = lookup(&admission.context, admission.company, Lookup::Inbox).await?;
    let mut ids = std::collections::BTreeSet::new();
    if rows.len() > 50
        || rows.iter().any(|row| {
            !matches!(row.status.as_str(), "accepted" | "pending")
                || row.design.digest().is_err()
                || id(&row.proposal_id).is_err()
                || !ids.insert(&row.proposal_id)
                || row.client_id.is_empty()
                || row.client_id.len() > 512
                || !row.client_id.bytes().all(|b| b.is_ascii_graphic())
        })
    {
        return Err(unavailable());
    }
    Ok(rows)
}

async fn selected(
    admission: &ProtectedReportAdmission,
    proposal_id: &str,
    digest: &str,
) -> Result<Proposal, ApiError> {
    id(proposal_id)?;
    if !digest_text(digest) {
        return Err(invalid());
    }
    inbox(admission)
        .await?
        .into_iter()
        .find(|row| {
            row.proposal_id == proposal_id && row.design.digest().is_ok_and(|d| d == digest)
        })
        .ok_or_else(stale)
}

async fn list(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<Company>,
) -> Result<Json<Value>, ApiError> {
    let company = input(body)?.company_id;
    let (mut session, admission) =
        actor(&state, &headers, &cookies, company, ReportAccess::Preview).await?;
    let mut proposals = Vec::new();
    for row in inbox(&admission).await? {
        proposals.push(json!({
            "proposalId": row.proposal_id,
            "clientId": row.client_id,
            "status": row.status,
            "designDigest": row.design.digest().map_err(|_|unavailable())?,
            "blocks": row.design.blocks
        }));
    }
    let current = admission.recheck(&state, &mut session).await?;
    let access = current.field_access();
    let can_run = ensure_report_access(Some(access), EXPENSE_REPORT, ReportAccess::Export).is_ok()
        && stdb_auth::permission_allowed(access, "ai_agent_run", "create");
    Ok(Json(json!({
        "companyId": company,
        "proposals": proposals,
        "canRun": can_run
    })))
}

async fn decline(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<Decline>,
) -> Result<StatusCode, ApiError> {
    let req = input(body)?;
    let (mut session, admission) = actor(
        &state,
        &headers,
        &cookies,
        req.company_id,
        ReportAccess::Preview,
    )
    .await?;
    let proposal = selected(&admission, &req.proposal_id, &req.design_digest).await?;
    if proposal.status != "pending" {
        return Err(stale());
    }
    let current = admission.recheck(&state, &mut session).await?;
    decide(
        &state,
        &current,
        Decision::Decide,
        json!({
            "company_id": req.company_id,
            "proposal_id": id(&req.proposal_id)?,
            "accept": false
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn prepare(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<Prepare>,
) -> Result<Json<Value>, ApiError> {
    let req = input(body)?;
    let month = month(&req.date, &req.timezone)?;
    let (mut session, admission) = actor(
        &state,
        &headers,
        &cookies,
        req.company_id,
        ReportAccess::Export,
    )
    .await?;
    let proposal_id = id(&req.proposal_id)?;
    let mut proposal = selected(&admission, &req.proposal_id, &req.design_digest).await?;
    if proposal.status == "pending" {
        let current = admission.recheck(&state, &mut session).await?;
        if !stdb_auth::permission_allowed(current.field_access(), "ai_agent_run", "create") {
            return Err(stale());
        }
        decide(
            &state,
            &current,
            Decision::Decide,
            json!({
                "company_id": req.company_id,
                "proposal_id": proposal_id,
                "accept": true
            }),
        )
        .await?;
        proposal = selected(&admission, &req.proposal_id, &req.design_digest).await?;
    }
    if proposal.status != "accepted" {
        return Err(stale());
    }
    let version = id(proposal.program_version_id.as_deref().ok_or_else(stale)?)?;
    let observation = Uuid::new_v4().to_string();
    let request_id = Uuid::new_v4().to_string();
    let nonce = Uuid::new_v4().to_string();
    let current = admission.recheck(&state, &mut session).await?;
    decide(
        &state,
        &current,
        Decision::Reserve,
        json!({
            "company_id": req.company_id,
            "program_version_id": version,
            "proposal_id": {"some": proposal_id},
            "request_id": request_id,
            "month": month,
            "timezone": req.timezone,
            "parent_run_id": {"none": []},
            "placement_generation": current.placement_generation()?.get(),
            "observation": observation,
            "nonce": nonce
        }),
    )
    .await?;
    let run: Run = lookup(&current, req.company_id, Lookup::Request(&request_id)).await?;
    let manifest = run.authorize(&admission, &nonce)?;
    if run.confirmed
        || run.state != "reserved"
        || run.program_version_id != version
        || run.proposal_id != Some(proposal_id)
        || run.month != month
        || run.timezone != req.timezone
        || run.binding.observation != observation
        || proposal.manifest_hash.as_ref() != Some(&run.binding.manifest_sha256)
        || proposal.manifest_json.as_ref() != Some(&run.manifest_json)
        || manifest.design != proposal.design
    {
        return Err(stale());
    }
    admission.recheck(&state, &mut session).await?;
    Ok(Json(json!({
        "requestId": request_id,
        "nonce": nonce
    })))
}

async fn confirm(
    State(state): State<Arc<AppState>>,
    Extension(pilot): Extension<Arc<Pilot>>,
    headers: HeaderMap,
    cookies: Cookies,
    body: Body<Confirm>,
) -> Result<Response, ApiError> {
    let req = input(body)?;
    check_offer(&req.request_id, &req.nonce)?;
    let (mut session, admission) = actor(
        &state,
        &headers,
        &cookies,
        req.company_id,
        ReportAccess::Export,
    )
    .await?;
    let run: Run = lookup(
        &admission.context,
        req.company_id,
        Lookup::Request(&req.request_id),
    )
    .await?;
    run.authorize(&admission, &req.nonce)?;
    if !matches!(
        run.state.as_str(),
        "reserved" | "confirmed" | "claimed" | "observed" | "completed"
    ) {
        return Err(stale());
    }
    let token = presented_api_token(&headers, &cookies)?;
    pilot.check_distinct_principals(&state, &token)?;
    let actor = ActorContext::new(
        admission.context.actor_identity(),
        &token,
        admission.context.organization_id(),
        req.company_id,
    )
    .map_err(|_| ApiError::Unauthorized)?;
    let result = gateway::dispatch(&state, &pilot, actor, &req, run.confirmed).await?;
    // A gateway acknowledgement is never a read capability. Reload the exact
    // completed native run as the user, and verify the protected file again.
    let current = admission.recheck(&state, &mut session).await?;
    let done: Run = lookup(&current, req.company_id, Lookup::Request(&req.request_id)).await?;
    done.authorize(&admission, &req.nonce)?;
    let receipt = done.receipt()?;
    if done.binding != run.binding
        || result.report_id != receipt.report_id
        || result.artifact_sha256 != receipt.artifact_sha256
    {
        return Err(stale());
    }
    work_program::download(&state, &mut session, &done.binding, &receipt).await
}

/// History can reopen committed output beyond the short confirmation window.
/// This lookup never starts a new execution or needs a gateway writer.
pub(super) async fn completed_receipt(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    report_id: u64,
) -> Result<(RunBinding, Receipt), ApiError> {
    let context = TrustedOperationContext::for_resource_read(state, session)?;
    let run: Run = lookup(&context, company_id, Lookup::Report(report_id)).await?;
    let receipt = run.receipt()?;
    if receipt.report_id != report_id
        || !run.binding.valid()
        || run.binding.company_id != company_id
        || run.binding.organization_id != context.organization_id()
        || run.binding.actor_identity != context.actor_identity()
    {
        return Err(stale());
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok((run.binding, receipt))
}
