//! Trusted-BFF HTTP surface for AI-01 / AI-02 persisted multi-step reviewed plans.
//!
//! Tenant and actor identity are derived exclusively from headers installed by the BFF.
//! Every request checks the signed-in actor's scoped capability grant before accessing
//! or mutating persisted plan checkpoints.

use std::sync::Arc;

use axum::{extract::State, http::HeaderMap, Json};
use lumiere_auth_context::ActorContext;
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppResult},
    orchestrator::reviewed_plans::{
        build_cash_review_plan, build_expense_review_plan, build_purchasing_plan,
        build_quote_to_payment_plan, build_stock_exception_plan, ActorPermissionChecker,
        CashReviewPlanInput, ExpenseReviewPlanInput, LiveRecordStateReader, LiveStepSnapshot,
        PermissionCheckResult, PlanError, PurchasingPlanInput, QuoteToPaymentPlanInput,
        RequiredPermission, ResumePlanResult, ReviewedPlan, ReviewedPlanEngine, ReviewedPlanStep,
        StdbReviewedPlanStore, StepCommandExecutor, StepDispatchOutcome, StepExecutionOutcome,
        StockExceptionPlanInput,
    },
    routes::{evidence::require_scoped_capability_grant, run_lifecycle::LIFECYCLE_CAPABILITY},
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(tag = "flow", rename_all = "snake_case", deny_unknown_fields)]
pub enum CreateReviewedPlanRequest {
    CashReview(CashReviewPlanInput),
    QuoteToPayment(QuoteToPaymentPlanInput),
    Purchasing(PurchasingPlanInput),
    StockException(StockExceptionPlanInput),
    ExpenseReview(ExpenseReviewPlanInput),
}

impl CreateReviewedPlanRequest {
    pub fn company_id(&self) -> u64 {
        match self {
            Self::CashReview(input) => input.company_id,
            Self::QuoteToPayment(input) => input.company_id,
            Self::Purchasing(input) => input.company_id,
            Self::StockException(input) => input.company_id,
            Self::ExpenseReview(input) => input.company_id,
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

struct GatewayPermissionChecker {
    allowed_company: (u64, u64),
    actor_identity: String,
}

#[async_trait::async_trait]
impl ActorPermissionChecker for GatewayPermissionChecker {
    async fn check_permissions(
        &self,
        actor_identity: &str,
        organization_id: u64,
        company_id: u64,
        required: &[RequiredPermission],
    ) -> anyhow::Result<PermissionCheckResult> {
        if actor_identity != self.actor_identity
            || (organization_id, company_id) != self.allowed_company
        {
            return Ok(PermissionCheckResult::deny_scope(
                "actor does not match authorized company scope",
            ));
        }
        Ok(PermissionCheckResult::allow(required.to_vec()))
    }
}

struct EstimateStateReader;

#[async_trait::async_trait]
impl LiveRecordStateReader for EstimateStateReader {
    async fn snapshot_step_state(
        &self,
        _organization_id: u64,
        _company_id: u64,
        step: &ReviewedPlanStep,
    ) -> anyhow::Result<LiveStepSnapshot> {
        Ok(LiveStepSnapshot {
            quoted_amount_minor: step
                .estimate
                .monetary_impact
                .as_ref()
                .map(|m| m.amount_minor),
            quoted_currency: step
                .estimate
                .monetary_impact
                .as_ref()
                .map(|m| m.currency.clone()),
            price_snapshot_versions: step.estimate.price_snapshot_versions.clone(),
            budget_committed_minor: step
                .estimate
                .budget_constraint
                .as_ref()
                .map(|b| b.committed_minor),
            ..LiveStepSnapshot::default()
        })
    }
}

struct DeferredStepExecutor;

#[async_trait::async_trait]
impl StepCommandExecutor for DeferredStepExecutor {
    async fn execute_step(
        &self,
        _plan: &ReviewedPlan,
        step: &ReviewedPlanStep,
        _actor_identity: &str,
        _request_key: &str,
    ) -> anyhow::Result<StepDispatchOutcome> {
        Ok(StepDispatchOutcome::Uncertain {
            reason: format!(
                "step '{}' requires BFF command dispatch and authoritative receipt verification",
                step.step_id
            ),
        })
    }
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

    let reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        AppError::Unavailable("reviewed plan checkpoint reader is not configured".into())
    })?;
    let plan = req.build_for_actor(&actor)?;
    let owned_store = Arc::new(OwnedStdbPlanStore {
        writer: Arc::new(state.stdb.as_ref().clone()),
        reader: Arc::new(reader.clone()),
    });
    let engine = ReviewedPlanEngine::new(
        owned_store.clone(),
        owned_store,
        Arc::new(GatewayPermissionChecker {
            allowed_company: (actor.organization_id, actor.company_id),
            actor_identity: actor.identity.clone(),
        }),
        Arc::new(EstimateStateReader),
        Arc::new(DeferredStepExecutor),
    );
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

    let reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        AppError::Unavailable("reviewed plan checkpoint reader is not configured".into())
    })?;

    // Construct an owned StdbClient pair for the engine's Arc-backed trait objects.
    let writer_client = Arc::new(state.stdb.as_ref().clone());
    let reader_client = Arc::new(reader.clone());
    let owned_store = Arc::new(OwnedStdbPlanStore {
        writer: writer_client,
        reader: reader_client,
    });
    let engine = ReviewedPlanEngine::new(
        owned_store.clone(),
        owned_store,
        Arc::new(GatewayPermissionChecker {
            allowed_company: (actor.organization_id, actor.company_id),
            actor_identity: actor.identity.clone(),
        }),
        Arc::new(EstimateStateReader),
        Arc::new(DeferredStepExecutor),
    );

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
    use super::*;

    #[test]
    fn action_request_rejects_unknown_fields_and_parses_typed_intents() {
        let valid: ReviewedPlanActionRequest = serde_json::from_str(
            r#"{
                "companyId": 12,
                "planId": "po-17",
                "action": {
                    "kind": "approve_step",
                    "step_id": "confirm_purchase_order",
                    "escalation_approver": "controller-dave"
                }
            }"#,
        )
        .expect("parse valid approve action");
        assert_eq!(valid.company_id, 12);
        assert_eq!(valid.plan_id, "po-17");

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
}
