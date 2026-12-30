//! Trusted-BFF HTTP surface for AI-01 / AI-02 persisted multi-step reviewed plans.
//!
//! Tenant and actor identity are derived exclusively from headers installed by the BFF.
//! Every request checks the signed-in actor's scoped capability grant before accessing
//! or mutating persisted plan checkpoints, and delegates live permission checks,
//! record snapshots, command dispatch, and reconciliation to `api-server`.

use std::{collections::BTreeMap, sync::Arc, time::Duration};

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use lumiere_auth_context::{ActorContext, ORGANIZATION_HEADER};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    error::{AppError, AppResult},
    orchestrator::reviewed_plans::{
        build_cash_review_plan, build_document_triage_plan, build_expense_review_plan,
        build_purchasing_plan, build_quote_to_payment_plan, build_stock_exception_plan,
        ActorPermissionChecker, AuthoritativeRecordLink, CashReviewPlanInput,
        DocumentTriagePlanInput, ExpenseReviewPlanInput, LiveRecordStateReader, LiveStepSnapshot,
        PermissionCheckResult, PlanError, PurchasingPlanInput, QuoteToPaymentPlanInput,
        ReceiptOutcome, RequiredPermission, ResumePlanResult, ReviewedPlan, ReviewedPlanEngine,
        ReviewedPlanStep, StdbReviewedPlanStore, StepCommandExecutor, StepDispatchOutcome,
        StepExecutionOutcome, StepReceipt, StockExceptionPlanInput,
    },
    routes::{evidence::require_scoped_capability_grant, run_lifecycle::LIFECYCLE_CAPABILITY},
    state::AppState,
};

const GATEWAY_SECRET_HEADER: &str = "x-lumiere-gateway-secret";
const STDB_IDENTITY_HEADER: &str = "x-lumiere-stdb-identity";
const API_SERVER_PLAN_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Deserialize)]
#[serde(tag = "flow", rename_all = "snake_case", deny_unknown_fields)]
pub enum CreateReviewedPlanRequest {
    CashReview(CashReviewPlanInput),
    QuoteToPayment(QuoteToPaymentPlanInput),
    Purchasing(PurchasingPlanInput),
    StockException(StockExceptionPlanInput),
    ExpenseReview(ExpenseReviewPlanInput),
    DocumentTriage(DocumentTriagePlanInput),
}

impl CreateReviewedPlanRequest {
    pub fn company_id(&self) -> u64 {
        match self {
            Self::CashReview(input) => input.company_id,
            Self::QuoteToPayment(input) => input.company_id,
            Self::Purchasing(input) => input.company_id,
            Self::StockException(input) => input.company_id,
            Self::ExpenseReview(input) => input.company_id,
            Self::DocumentTriage(input) => input.company_id,
        }
    }

    pub fn build_for_actor(self, actor: &ActorContext) -> AppResult<ReviewedPlan> {
        let mut plan = match self {
            Self::CashReview(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_cash_review_plan(input)
            }
            Self::QuoteToPayment(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_quote_to_payment_plan(input)
            }
            Self::Purchasing(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_purchasing_plan(input)
            }
            Self::StockException(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_stock_exception_plan(input)
            }
            Self::ExpenseReview(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_expense_review_plan(input)
            }
            Self::DocumentTriage(mut input) => {
                input.organization_id = actor.organization_id;
                input.company_id = actor.company_id;
                input.actor_identity = actor.identity.clone();
                build_document_triage_plan(input)
            }
        };
        if plan.run_id == 0 {
            plan.run_id = 1;
        }
        plan.validate()
            .map_err(|err| AppError::BadRequest(err.to_string()))?;
        Ok(plan)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListReviewedPlansQuery {
    pub company_id: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListReviewedPlansResponse {
    pub plans: Vec<ReviewedPlan>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewedPlanActionRequest {
    pub company_id: u64,
    pub plan_id: String,
    pub action: ReviewedPlanAction,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReviewedPlanAction {
    View,
    Resume,
    SelectChoice {
        step_id: String,
        candidate_id: String,
    },
    ApproveStep {
        step_id: String,
        #[serde(default)]
        escalation_approver: Option<String>,
    },
    ExecuteStep {
        step_id: String,
    },
    Pause,
    Cancel {
        reason: String,
    },
    ReconcileStep {
        step_id: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReviewedPlanActionResponse {
    Plan { plan: ReviewedPlan },
    Resumed { result: ResumePlanResult },
    Execution { result: StepExecutionOutcome },
}

fn actor_from_headers(headers: &HeaderMap, company_id: u64) -> AppResult<ActorContext> {
    if company_id == 0 {
        return Err(AppError::BadRequest("companyId is required".into()));
    }
    let actor = ActorContext::from_headers(headers)?;
    actor.require_company(company_id)?;
    Ok(actor)
}

fn map_plan_error(error: PlanError) -> AppError {
    match error {
        PlanError::NotFound(msg) => AppError::NotFound(msg),
        PlanError::ScopeDenied(msg) => AppError::Forbidden(msg),
        PlanError::PermissionDenied { reason, .. } => AppError::Forbidden(reason),
        PlanError::BudgetEscalationRequired { .. } => AppError::BudgetExceeded(error.to_string()),
        PlanError::PlanCancelled(msg) | PlanError::PlanCompleted(msg) => AppError::BadRequest(msg),
        PlanError::InvalidTransition(msg) | PlanError::InvalidChoice(msg) => {
            AppError::BadRequest(msg)
        }
        PlanError::Internal(err) => AppError::Internal(err.to_string()),
    }
}

// ── Live api-server adapters ─────────────────────────────────────────────────

#[derive(Clone)]
struct ApiServerPlanClient {
    http: Arc<reqwest::Client>,
    base_url: String,
    internal_secret: String,
    actor: ActorContext,
}

impl ApiServerPlanClient {
    fn from_state(state: &AppState, actor: &ActorContext) -> AppResult<Self> {
        let base_url = state
            .config
            .api_server_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(|url| url.trim_end_matches('/').to_string())
            .ok_or_else(|| {
                AppError::Unavailable("api-server URL is not configured for reviewed plans".into())
            })?;
        let internal_secret = state
            .config
            .internal_secret
            .as_deref()
            .map(str::trim)
            .filter(|secret| !secret.is_empty())
            .map(str::to_string)
            .ok_or_else(|| {
                AppError::Unavailable(
                    "gateway internal secret is not configured for reviewed plans".into(),
                )
            })?;
        Ok(Self {
            http: state.http.clone(),
            base_url,
            internal_secret,
            actor: actor.clone(),
        })
    }

    fn post(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}{path}", self.base_url))
            .bearer_auth(&self.actor.token)
            .header(STDB_IDENTITY_HEADER, &self.actor.identity)
            .header(ORGANIZATION_HEADER, self.actor.organization_id.to_string())
            .header(GATEWAY_SECRET_HEADER, &self.internal_secret)
            .timeout(API_SERVER_PLAN_TIMEOUT)
    }

    fn matches_scope(&self, actor_identity: &str, organization_id: u64, company_id: u64) -> bool {
        self.actor.identity == actor_identity
            && self.actor.organization_id == organization_id
            && self.actor.company_id == company_id
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiServerPermissionsResponse {
    allowed: bool,
    company_authorized: bool,
    #[serde(default)]
    granted: Vec<RequiredPermission>,
    #[serde(default)]
    missing: Vec<RequiredPermission>,
    #[serde(default)]
    reason: Option<String>,
}

struct ApiServerPermissionChecker {
    client: ApiServerPlanClient,
}

#[async_trait::async_trait]
impl ActorPermissionChecker for ApiServerPermissionChecker {
    async fn check_permissions(
        &self,
        actor_identity: &str,
        organization_id: u64,
        company_id: u64,
        required: &[RequiredPermission],
    ) -> anyhow::Result<PermissionCheckResult> {
        if !self
            .client
            .matches_scope(actor_identity, organization_id, company_id)
        {
            return Ok(PermissionCheckResult::deny_scope(
                "actor does not match authorized company scope",
            ));
        }

        let response = self
            .client
            .post("/v1/internal/harness/plans/permissions/check")
            .json(&json!({
                "companyId": company_id,
                "required": required,
            }))
            .send()
            .await
            .map_err(|err| anyhow::anyhow!("api-server permission check failed: {err}"))?;

        let status = response.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Ok(PermissionCheckResult::deny_scope(
                "actor session or company authorization denied by api-server",
            ));
        }
        if !status.is_success() {
            anyhow::bail!("api-server permission check returned status {status}");
        }

        let body: ApiServerPermissionsResponse = response
            .json()
            .await
            .map_err(|err| anyhow::anyhow!("invalid api-server permission check body: {err}"))?;
        Ok(PermissionCheckResult {
            allowed: body.allowed,
            missing: body.missing,
            granted: body.granted,
            company_authorized: body.company_authorized,
            reason: body.reason,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiServerSnapshotResponse {
    #[serde(default)]
    record_versions: BTreeMap<String, String>,
    #[serde(default)]
    quoted_amount_minor: Option<i64>,
    #[serde(default)]
    quoted_currency: Option<String>,
    #[serde(default)]
    price_snapshot_versions: Vec<String>,
    #[serde(default)]
    budget_committed_minor: Option<i64>,
}

struct ApiServerStateReader {
    client: ApiServerPlanClient,
}

#[async_trait::async_trait]
impl LiveRecordStateReader for ApiServerStateReader {
    async fn snapshot_step_state(
        &self,
        organization_id: u64,
        company_id: u64,
        step: &ReviewedPlanStep,
    ) -> anyhow::Result<LiveStepSnapshot> {
        if self.client.actor.organization_id != organization_id
            || self.client.actor.company_id != company_id
        {
            anyhow::bail!("snapshot scope does not match authenticated actor");
        }
        let payload = json!({
            "companyId": company_id,
            "affectedRecords": step.estimate.affected_records,
            "budgetKey": step.estimate.budget_constraint.as_ref().map(|b| &b.budget_key),
            "quotedAmountMinor": step.estimate.monetary_impact.as_ref().map(|m| m.amount_minor),
            "quotedCurrency": step.estimate.monetary_impact.as_ref().map(|m| &m.currency),
            "priceSnapshotVersions": step.estimate.price_snapshot_versions,
        });
        let response = self
            .client
            .post("/v1/internal/harness/plans/snapshot")
            .json(&payload)
            .send()
            .await
            .map_err(|err| anyhow::anyhow!("api-server snapshot request failed: {err}"))?;
        let status = response.status();
        if !status.is_success() {
            anyhow::bail!("api-server snapshot returned status {status}");
        }
        let body: ApiServerSnapshotResponse = response
            .json()
            .await
            .map_err(|err| anyhow::anyhow!("invalid api-server snapshot body: {err}"))?;
        Ok(LiveStepSnapshot {
            record_versions: body.record_versions,
            quoted_amount_minor: body.quoted_amount_minor,
            quoted_currency: body.quoted_currency,
            price_snapshot_versions: body.price_snapshot_versions,
            budget_committed_minor: body.budget_committed_minor,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiServerStepReceipt {
    request_key: String,
    organization_id: u64,
    company_id: u64,
    plan_id: String,
    step_id: String,
    native_command: String,
    payload_hash: String,
    outcome: String,
    #[serde(default)]
    record_links: Vec<AuthoritativeRecordLink>,
    recorded_at_micros: i64,
    message: String,
}

impl ApiServerStepReceipt {
    fn into_step_receipt(self, actor_identity: &str) -> StepReceipt {
        let outcome = if self.outcome == "verified" {
            ReceiptOutcome::Verified
        } else {
            ReceiptOutcome::Rejected {
                reason: self.message.clone(),
            }
        };
        StepReceipt {
            request_key: self.request_key,
            organization_id: self.organization_id,
            company_id: self.company_id,
            plan_id: self.plan_id,
            step_id: self.step_id,
            actor_identity: actor_identity.to_string(),
            command_name: self.native_command,
            outcome,
            verified_at_micros: self.recorded_at_micros,
            record_links: self.record_links,
            summary: self.message,
            payload_hash: self.payload_hash,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ApiServerDispatchResponse {
    Verified { receipt: ApiServerStepReceipt },
    Denied { reason: String },
    Uncertain { reason: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiServerReconcileResponse {
    found: bool,
    receipt: Option<ApiServerStepReceipt>,
}

struct ApiServerStepExecutor {
    client: ApiServerPlanClient,
}

#[async_trait::async_trait]
impl StepCommandExecutor for ApiServerStepExecutor {
    async fn execute_step(
        &self,
        plan: &ReviewedPlan,
        step: &ReviewedPlanStep,
        actor_identity: &str,
        request_key: &str,
    ) -> anyhow::Result<StepDispatchOutcome> {
        if !self
            .client
            .matches_scope(actor_identity, plan.organization_id, plan.company_id)
        {
            return Ok(StepDispatchOutcome::Denied {
                reason: "actor scope mismatch before dispatch".into(),
            });
        }
        let Some(native_command) = step.native_command.as_deref() else {
            return Ok(StepDispatchOutcome::Denied {
                reason: format!("step '{}' has no native command to dispatch", step.step_id),
            });
        };
        let payload = json!({
            "companyId": plan.company_id,
            "planId": plan.plan_id,
            "stepId": step.step_id,
            "requestKey": request_key,
            "nativeCommand": native_command,
            "commandParams": step.command_params,
        });

        let response = match self
            .client
            .post("/v1/internal/harness/plans/dispatch")
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(err) => {
                tracing::warn!(
                    plan_id = %plan.plan_id,
                    step_id = %step.step_id,
                    error = %err,
                    "api-server plan dispatch transport error"
                );
                return Ok(StepDispatchOutcome::Uncertain {
                    reason: "dispatch transport interrupted; reconcile authoritative state before retrying".into(),
                });
            }
        };

        let status = response.status();
        if matches!(
            status,
            reqwest::StatusCode::BAD_REQUEST
                | reqwest::StatusCode::UNAUTHORIZED
                | reqwest::StatusCode::FORBIDDEN
                | reqwest::StatusCode::NOT_FOUND
                | reqwest::StatusCode::UNPROCESSABLE_ENTITY
        ) {
            let reason = response
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
                .unwrap_or_else(|| format!("api-server rejected dispatch with status {status}"));
            return Ok(StepDispatchOutcome::Denied { reason });
        }
        if !status.is_success() {
            return Ok(StepDispatchOutcome::Uncertain {
                reason: format!(
                    "api-server dispatch returned status {status}; reconcile before retrying"
                ),
            });
        }

        let parsed: ApiServerDispatchResponse = match response.json().await {
            Ok(body) => body,
            Err(err) => {
                tracing::warn!(
                    plan_id = %plan.plan_id,
                    step_id = %step.step_id,
                    error = %err,
                    "failed to decode api-server dispatch response"
                );
                return Ok(StepDispatchOutcome::Uncertain {
                    reason: "api-server dispatch response could not be decoded; reconcile before retrying".into(),
                });
            }
        };
        Ok(match parsed {
            ApiServerDispatchResponse::Verified { receipt } => {
                StepDispatchOutcome::Verified(receipt.into_step_receipt(actor_identity))
            }
            ApiServerDispatchResponse::Denied { reason } => StepDispatchOutcome::Denied { reason },
            ApiServerDispatchResponse::Uncertain { reason } => {
                StepDispatchOutcome::Uncertain { reason }
            }
        })
    }

    async fn reconcile_step(
        &self,
        plan: &ReviewedPlan,
        step: &ReviewedPlanStep,
        actor_identity: &str,
        request_key: &str,
    ) -> anyhow::Result<Option<StepReceipt>> {
        if !self
            .client
            .matches_scope(actor_identity, plan.organization_id, plan.company_id)
        {
            return Ok(None);
        }
        let Some(native_command) = step.native_command.as_deref() else {
            return Ok(None);
        };
        let payload = json!({
            "companyId": plan.company_id,
            "planId": plan.plan_id,
            "stepId": step.step_id,
            "requestKey": request_key,
            "nativeCommand": native_command,
            "commandParams": step.command_params,
        });
        let response = match self
            .client
            .post("/v1/internal/harness/plans/reconcile")
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(err) => {
                tracing::warn!(
                    plan_id = %plan.plan_id,
                    step_id = %step.step_id,
                    error = %err,
                    "api-server plan reconcile request failed"
                );
                return Ok(None);
            }
        };
        if !response.status().is_success() {
            return Ok(None);
        }
        let body: ApiServerReconcileResponse = match response.json().await {
            Ok(parsed) => parsed,
            Err(_) => return Ok(None),
        };
        if body.found {
            Ok(body
                .receipt
                .map(|receipt| receipt.into_step_receipt(actor_identity)))
        } else {
            Ok(None)
        }
    }
}

fn build_plan_engine(state: &AppState, actor: &ActorContext) -> AppResult<ReviewedPlanEngine> {
    let reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        AppError::Unavailable("reviewed plan checkpoint reader is not configured".into())
    })?;
    let api_client = ApiServerPlanClient::from_state(state, actor)?;
    let owned_store = Arc::new(OwnedStdbPlanStore {
        writer: Arc::new(state.stdb.as_ref().clone()),
        reader: Arc::new(reader.clone()),
    });
    Ok(ReviewedPlanEngine::new(
        owned_store.clone(),
        owned_store,
        Arc::new(ApiServerPermissionChecker {
            client: api_client.clone(),
        }),
        Arc::new(ApiServerStateReader {
            client: api_client.clone(),
        }),
        Arc::new(ApiServerStepExecutor { client: api_client }),
    ))
}

// ── HTTP handlers ────────────────────────────────────────────────────────────

/// GET `/v1/internal/harness/reviewed-plans?companyId=<u64>`
pub async fn get_list_plans(
    State(state): State<AppState>,
    Query(query): Query<ListReviewedPlansQuery>,
    headers: HeaderMap,
) -> AppResult<Json<ListReviewedPlansResponse>> {
    let actor = actor_from_headers(&headers, query.company_id)?;
    require_scoped_capability_grant(
        &state,
        &actor.identity,
        &actor.token,
        actor.organization_id,
        actor.company_id,
        LIFECYCLE_CAPABILITY,
    )
    .await?;

    let engine = build_plan_engine(&state, &actor)?;
    let plans = engine
        .list_plans_for_actor(actor.organization_id, actor.company_id, &actor.identity)
        .await
        .map_err(map_plan_error)?;
    Ok(Json(ListReviewedPlansResponse { plans }))
}

/// POST `/v1/internal/harness/reviewed-plans`
pub async fn post_create_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateReviewedPlanRequest>,
) -> AppResult<Json<ReviewedPlanActionResponse>> {
    let company_id = req.company_id();
    let actor = actor_from_headers(&headers, company_id)?;
    require_scoped_capability_grant(
        &state,
        &actor.identity,
        &actor.token,
        actor.organization_id,
        actor.company_id,
        LIFECYCLE_CAPABILITY,
    )
    .await?;

    let plan = req.build_for_actor(&actor)?;
    let engine = build_plan_engine(&state, &actor)?;
    let saved = engine.create_plan(plan).await.map_err(map_plan_error)?;

    Ok(Json(ReviewedPlanActionResponse::Plan { plan: saved }))
}

/// POST `/v1/internal/harness/reviewed-plans/action`
pub async fn post_plan_action(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ReviewedPlanActionRequest>,
) -> AppResult<Json<ReviewedPlanActionResponse>> {
    if req.plan_id.trim().is_empty() {
        return Err(AppError::BadRequest("planId is required".into()));
    }
    let actor = actor_from_headers(&headers, req.company_id)?;
    require_scoped_capability_grant(
        &state,
        &actor.identity,
        &actor.token,
        actor.organization_id,
        actor.company_id,
        LIFECYCLE_CAPABILITY,
    )
    .await?;

    let engine = build_plan_engine(&state, &actor)?;

    let response = match req.action {
        ReviewedPlanAction::View => {
            let plan = engine
                .load_plan(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Plan { plan }
        }
        ReviewedPlanAction::Resume => {
            let result = engine
                .resume_plan(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Resumed { result }
        }
        ReviewedPlanAction::SelectChoice {
            step_id,
            candidate_id,
        } => {
            let plan = engine
                .select_choice(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &step_id,
                    &candidate_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Plan { plan }
        }
        ReviewedPlanAction::ApproveStep {
            step_id,
            escalation_approver,
        } => {
            let plan = engine
                .approve_step(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &step_id,
                    &actor.identity,
                    escalation_approver.as_deref(),
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Plan { plan }
        }
        ReviewedPlanAction::ExecuteStep { step_id } => {
            let current = engine
                .load_plan(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            let active_step_id = current
                .current_step()
                .map(|step| step.step_id.as_str())
                .ok_or_else(|| AppError::BadRequest("plan has no active step to execute".into()))?;
            if active_step_id != step_id {
                return Err(AppError::BadRequest(format!(
                    "step '{step_id}' is not the active step '{active_step_id}'"
                )));
            }
            let result = engine
                .execute_current_step(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Execution { result }
        }
        ReviewedPlanAction::Pause => {
            let plan = engine
                .pause_plan(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Plan { plan }
        }
        ReviewedPlanAction::Cancel { reason } => {
            let plan = engine
                .cancel_plan(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &actor.identity,
                    reason,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Plan { plan }
        }
        ReviewedPlanAction::ReconcileStep { step_id } => {
            let result = engine
                .reconcile_step(
                    actor.organization_id,
                    actor.company_id,
                    &req.plan_id,
                    &step_id,
                    &actor.identity,
                )
                .await
                .map_err(map_plan_error)?;
            ReviewedPlanActionResponse::Execution { result }
        }
    };

    Ok(Json(response))
}

struct OwnedStdbPlanStore {
    writer: Arc<stdb_client::StdbClient>,
    reader: Arc<stdb_client::StdbClient>,
}

#[async_trait::async_trait]
impl crate::orchestrator::reviewed_plans::ReviewedPlanStore for OwnedStdbPlanStore {
    async fn load(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
    ) -> anyhow::Result<Option<ReviewedPlan>> {
        StdbReviewedPlanStore {
            writer: self.writer.as_ref(),
            reader: self.reader.as_ref(),
        }
        .load(organization_id, company_id, plan_id)
        .await
    }

    async fn save(&self, plan: &ReviewedPlan) -> anyhow::Result<ReviewedPlan> {
        StdbReviewedPlanStore {
            writer: self.writer.as_ref(),
            reader: self.reader.as_ref(),
        }
        .save(plan)
        .await
    }

    async fn list_for_actor(
        &self,
        organization_id: u64,
        company_id: u64,
        actor_identity: &str,
    ) -> anyhow::Result<Vec<ReviewedPlan>> {
        StdbReviewedPlanStore {
            writer: self.writer.as_ref(),
            reader: self.reader.as_ref(),
        }
        .list_for_actor(organization_id, company_id, actor_identity)
        .await
    }
}

#[async_trait::async_trait]
impl crate::orchestrator::reviewed_plans::StepReceiptStore for OwnedStdbPlanStore {
    async fn lookup_receipt(
        &self,
        organization_id: u64,
        company_id: u64,
        request_key: &str,
    ) -> anyhow::Result<Option<crate::orchestrator::reviewed_plans::StepReceipt>> {
        StdbReviewedPlanStore {
            writer: self.writer.as_ref(),
            reader: self.reader.as_ref(),
        }
        .lookup_receipt(organization_id, company_id, request_key)
        .await
    }

    async fn record_receipt(
        &self,
        receipt: &crate::orchestrator::reviewed_plans::StepReceipt,
    ) -> anyhow::Result<()> {
        StdbReviewedPlanStore {
            writer: self.writer.as_ref(),
            reader: self.reader.as_ref(),
        }
        .record_receipt(receipt)
        .await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::RwLock;

    use super::*;
    use crate::orchestrator::reviewed_plans::{
        InMemoryReviewedPlanStore, InMemoryStepReceiptStore, PlanFlowKind, PlanStatus, StepKind,
        StepReceiptStore, StepStatus,
    };

    struct AllowAllPermissions;

    #[async_trait::async_trait]
    impl ActorPermissionChecker for AllowAllPermissions {
        async fn check_permissions(
            &self,
            _actor_identity: &str,
            _organization_id: u64,
            _company_id: u64,
            required: &[RequiredPermission],
        ) -> anyhow::Result<PermissionCheckResult> {
            Ok(PermissionCheckResult::allow(required.to_vec()))
        }
    }

    struct StaticSnapshotReader;

    #[async_trait::async_trait]
    impl LiveRecordStateReader for StaticSnapshotReader {
        async fn snapshot_step_state(
            &self,
            _organization_id: u64,
            _company_id: u64,
            _step: &ReviewedPlanStep,
        ) -> anyhow::Result<LiveStepSnapshot> {
            Ok(LiveStepSnapshot::default())
        }
    }

    struct MockExecutor {
        exec_calls: AtomicUsize,
        reconcile_calls: AtomicUsize,
        first_step_links: RwLock<Vec<AuthoritativeRecordLink>>,
        uncertain_once: RwLock<bool>,
        reconciled_link: RwLock<Option<AuthoritativeRecordLink>>,
    }

    impl MockExecutor {
        fn new(first_step_links: Vec<AuthoritativeRecordLink>) -> Self {
            Self {
                exec_calls: AtomicUsize::new(0),
                reconcile_calls: AtomicUsize::new(0),
                first_step_links: RwLock::new(first_step_links),
                uncertain_once: RwLock::new(false),
                reconciled_link: RwLock::new(None),
            }
        }
    }

    #[async_trait::async_trait]
    impl StepCommandExecutor for MockExecutor {
        async fn execute_step(
            &self,
            plan: &ReviewedPlan,
            step: &ReviewedPlanStep,
            actor_identity: &str,
            request_key: &str,
        ) -> anyhow::Result<StepDispatchOutcome> {
            self.exec_calls.fetch_add(1, Ordering::SeqCst);
            if *self.uncertain_once.read().expect("lock") {
                return Ok(StepDispatchOutcome::Uncertain {
                    reason: "simulated lost response".into(),
                });
            }
            let links = if step.step_index == 0 {
                self.first_step_links.read().expect("lock").clone()
            } else {
                vec![AuthoritativeRecordLink::new(
                    "documents",
                    "document",
                    42,
                    plan.company_id,
                    "invoice.pdf",
                )]
            };
            Ok(StepDispatchOutcome::Verified(StepReceipt {
                request_key: request_key.to_string(),
                organization_id: plan.organization_id,
                company_id: plan.company_id,
                plan_id: plan.plan_id.clone(),
                step_id: step.step_id.clone(),
                actor_identity: actor_identity.to_string(),
                command_name: step.native_command.clone().unwrap_or_default(),
                outcome: ReceiptOutcome::Verified,
                verified_at_micros: chrono::Utc::now().timestamp_micros(),
                record_links: links,
                summary: "ok".into(),
                payload_hash: "abc".into(),
            }))
        }

        async fn reconcile_step(
            &self,
            plan: &ReviewedPlan,
            step: &ReviewedPlanStep,
            actor_identity: &str,
            request_key: &str,
        ) -> anyhow::Result<Option<StepReceipt>> {
            self.reconcile_calls.fetch_add(1, Ordering::SeqCst);
            let link = self.reconciled_link.read().expect("lock").clone();
            Ok(link.map(|link| StepReceipt {
                request_key: request_key.to_string(),
                organization_id: plan.organization_id,
                company_id: plan.company_id,
                plan_id: plan.plan_id.clone(),
                step_id: step.step_id.clone(),
                actor_identity: actor_identity.to_string(),
                command_name: step.native_command.clone().unwrap_or_default(),
                outcome: ReceiptOutcome::Verified,
                verified_at_micros: chrono::Utc::now().timestamp_micros(),
                record_links: vec![link],
                summary: "reconciled from api-server".into(),
                payload_hash: "abc".into(),
            }))
        }
    }

    fn test_actor() -> ActorContext {
        ActorContext::new(&"ab".repeat(32), "tok-1", 7, 12).expect("valid actor")
    }

    #[test]
    fn action_request_rejects_unknown_fields_and_parses_execute_step() {
        let valid: ReviewedPlanActionRequest = serde_json::from_str(
            r#"{
                "companyId": 12,
                "planId": "po-17",
                "action": {
                    "kind": "execute_step",
                    "step_id": "create_vendor_bill"
                }
            }"#,
        )
        .expect("parse valid execute_step action");
        assert_eq!(valid.company_id, 12);
        assert_eq!(valid.plan_id, "po-17");
        assert!(matches!(
            valid.action,
            ReviewedPlanAction::ExecuteStep { ref step_id } if step_id == "create_vendor_bill"
        ));

        let invalid = serde_json::from_str::<ReviewedPlanActionRequest>(
            r#"{
                "companyId": 12,
                "planId": "po-17",
                "unexpected": true,
                "action": { "kind": "resume" }
            }"#,
        );
        assert!(invalid.is_err());
    }

    #[test]
    fn document_triage_flow_creation_builds_expected_steps_for_each_target() {
        let actor = test_actor();

        let vendor_bill_req: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-bill-1",
                "companyId": 12,
                "target": "vendor_bill",
                "documentId": 42,
                "fileName": "supplier-inv.pdf",
                "primaryParams": { "journalId": 3, "moveType": "InInvoice" }
            }"#,
        )
        .expect("parse vendor_bill triage request");
        let bill_plan = vendor_bill_req
            .build_for_actor(&actor)
            .expect("build vendor_bill plan");
        assert_eq!(bill_plan.flow, PlanFlowKind::DocumentTriage);
        assert_eq!(bill_plan.steps.len(), 2);
        assert_eq!(bill_plan.steps[0].kind, StepKind::Write);
        assert_eq!(
            bill_plan.steps[0].native_command.as_deref(),
            Some("create_manual_invoice")
        );
        assert_eq!(bill_plan.steps[1].kind, StepKind::Write);
        assert_eq!(
            bill_plan.steps[1].native_command.as_deref(),
            Some("update_document")
        );
        assert_eq!(
            bill_plan.steps[1].command_params["resId"],
            json!("$from_step:create_vendor_bill.primary_record_id")
        );

        let expense_req: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-exp-1",
                "companyId": 12,
                "target": "employee_expense",
                "documentId": 55,
                "fileName": "taxi.jpg"
            }"#,
        )
        .expect("parse employee_expense triage request");
        let exp_plan = expense_req
            .build_for_actor(&actor)
            .expect("build employee_expense plan");
        assert_eq!(exp_plan.steps.len(), 2);
        assert_eq!(
            exp_plan.steps[0].native_command.as_deref(),
            Some("create_expense_with_receipt")
        );
        assert_eq!(
            exp_plan.steps[1].command_params["resId"],
            json!("$from_step:create_employee_expense.primary_record_id")
        );

        let attach_req: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-attach-1",
                "companyId": 12,
                "target": "attach_existing",
                "documentId": 66,
                "fileName": "contract.pdf",
                "linkParams": { "resModel": "purchase_order", "resId": 88 }
            }"#,
        )
        .expect("parse attach_existing triage request");
        let attach_plan = attach_req
            .build_for_actor(&actor)
            .expect("build attach_existing plan");
        assert_eq!(attach_plan.steps.len(), 1);
        assert_eq!(
            attach_plan.steps[0].native_command.as_deref(),
            Some("update_document")
        );
        assert_eq!(attach_plan.steps[0].command_params["resId"], json!(88));
    }

    #[tokio::test]
    async fn from_step_output_binding_resolves_record_id_and_recomputes_request_key() {
        let actor = test_actor();
        let req: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-bind-1",
                "companyId": 12,
                "target": "vendor_bill",
                "documentId": 42,
                "fileName": "bill.pdf"
            }"#,
        )
        .expect("parse triage plan");
        let plan = req.build_for_actor(&actor).expect("build plan");

        let plan_store = Arc::new(InMemoryReviewedPlanStore::new());
        let receipt_store = Arc::new(InMemoryStepReceiptStore::new());
        let executor = Arc::new(MockExecutor::new(vec![AuthoritativeRecordLink {
            module: "accounting".into(),
            entity_type: "account_move".into(),
            record_id: 901,
            company_id: 12,
            label: "BILL/2026/001".into(),
            href: "/accounting?tab=bills&recordId=901".into(),
        }]));
        let engine = ReviewedPlanEngine::new(
            plan_store,
            receipt_store,
            Arc::new(AllowAllPermissions),
            Arc::new(StaticSnapshotReader),
            executor,
        );

        let created = engine.create_plan(plan).await.expect("create plan");
        let initial_step2_key = created.steps[1].request_key.clone();

        engine
            .approve_step(
                7,
                12,
                "triage-bind-1",
                "create_vendor_bill",
                &actor.identity,
                None,
            )
            .await
            .expect("approve step 1");
        let outcome = engine
            .execute_current_step(7, 12, "triage-bind-1", &actor.identity)
            .await
            .expect("execute step 1");
        let StepExecutionOutcome::Completed {
            plan: after_step1, ..
        } = outcome
        else {
            panic!("expected step 1 completion");
        };

        assert_eq!(after_step1.current_step_index, 1);
        assert_eq!(after_step1.steps[1].command_params["resId"], json!(901));
        assert_ne!(after_step1.steps[1].request_key, initial_step2_key);
        assert_eq!(after_step1.steps[1].status, StepStatus::AwaitingApproval);

        // Step 2 fails closed if prior step completed with no verified record link.
        let req_empty: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-bind-empty",
                "companyId": 12,
                "target": "vendor_bill",
                "documentId": 42,
                "fileName": "bill.pdf"
            }"#,
        )
        .expect("parse second triage plan");
        let empty_engine = ReviewedPlanEngine::new(
            Arc::new(InMemoryReviewedPlanStore::new()),
            Arc::new(InMemoryStepReceiptStore::new()),
            Arc::new(AllowAllPermissions),
            Arc::new(StaticSnapshotReader),
            Arc::new(MockExecutor::new(Vec::new())),
        );
        empty_engine
            .create_plan(req_empty.build_for_actor(&actor).expect("build"))
            .await
            .expect("create");
        empty_engine
            .approve_step(
                7,
                12,
                "triage-bind-empty",
                "create_vendor_bill",
                &actor.identity,
                None,
            )
            .await
            .expect("approve");
        let err = empty_engine
            .execute_current_step(7, 12, "triage-bind-empty", &actor.identity)
            .await
            .expect_err("missing verified link must fail closed");
        assert!(matches!(err, PlanError::InvalidTransition(_)));
    }

    #[tokio::test]
    async fn reconcile_step_falls_back_to_executor_and_persists_receipt_without_duplicate_writes() {
        let actor = test_actor();
        let req: CreateReviewedPlanRequest = serde_json::from_str(
            r#"{
                "flow": "document_triage",
                "planId": "triage-reconcile-1",
                "companyId": 12,
                "target": "vendor_bill",
                "documentId": 42,
                "fileName": "bill.pdf"
            }"#,
        )
        .expect("parse plan");
        let plan = req.build_for_actor(&actor).expect("build plan");

        let plan_store = Arc::new(InMemoryReviewedPlanStore::new());
        let receipt_store = Arc::new(InMemoryStepReceiptStore::new());
        let executor = Arc::new(MockExecutor::new(Vec::new()));
        *executor.uncertain_once.write().expect("lock") = true;
        *executor.reconciled_link.write().expect("lock") = Some(AuthoritativeRecordLink {
            module: "accounting".into(),
            entity_type: "account_move".into(),
            record_id: 777,
            company_id: 12,
            label: "BILL/2026/777".into(),
            href: "/accounting?tab=bills&recordId=777".into(),
        });

        let engine = ReviewedPlanEngine::new(
            plan_store,
            receipt_store.clone(),
            Arc::new(AllowAllPermissions),
            Arc::new(StaticSnapshotReader),
            executor.clone(),
        );

        let created = engine.create_plan(plan).await.expect("create plan");
        let step1_key = created.steps[0].request_key.clone();
        engine
            .approve_step(
                7,
                12,
                "triage-reconcile-1",
                "create_vendor_bill",
                &actor.identity,
                None,
            )
            .await
            .expect("approve");
        let uncertain = engine
            .execute_current_step(7, 12, "triage-reconcile-1", &actor.identity)
            .await
            .expect("execute");
        assert!(matches!(
            uncertain,
            StepExecutionOutcome::ReconciliationRequired { .. }
        ));
        assert_eq!(executor.exec_calls.load(Ordering::SeqCst), 1);

        // Reconcile probes executor, persists receipt in store, and advances to step 2 with resId=777!
        let reconciled = engine
            .reconcile_step(
                7,
                12,
                "triage-reconcile-1",
                "create_vendor_bill",
                &actor.identity,
            )
            .await
            .expect("reconcile");
        let StepExecutionOutcome::RecoveredFromReceipt {
            plan: recovered, ..
        } = reconciled
        else {
            panic!("expected recovery from executor reconcile");
        };
        assert_eq!(executor.exec_calls.load(Ordering::SeqCst), 1);
        assert_eq!(executor.reconcile_calls.load(Ordering::SeqCst), 1);
        assert_eq!(recovered.current_step_index, 1);
        assert_eq!(recovered.status, PlanStatus::AwaitingApproval);
        assert_eq!(recovered.steps[1].command_params["resId"], json!(777));

        let persisted = receipt_store
            .lookup_receipt(7, 12, &step1_key)
            .await
            .expect("lookup receipt");
        assert!(persisted.is_some());
    }
}
