//! Persisted multi-step reviewed plan execution engine (AI-01 & AI-02).
//!
//! Enforces:
//! - explicit approval checkpoints before every write/charge step,
//! - company-scoped disambiguation candidate resolution,
//! - authoritative receipt lookup before dispatch (lost HTTP response recovery),
//! - live stale-approval invalidation (permissions, record version, price/amount, budget),
//! - budget limit & escalation-approver enforcement,
//! - uncertain side-effect hold (`reconciliation_required`) without blind retries,
//! - clean cancellation with terminal state persistence.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::Result;
use async_trait::async_trait;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    persistence::{ReviewedPlanStore, StepReceiptStore},
    types::{
        approval_fingerprint, permissions_fingerprint, step_request_key, ApprovalSnapshot,
        AuthoritativeRecordLink, CancellationRecord, PlanStatus, ReceiptOutcome,
        RequiredPermission, ReviewedPlan, ReviewedPlanStep, StepKind, StepReceipt, StepStatus,
    },
};

#[derive(Debug, thiserror::Error)]
pub enum PlanError {
    #[error("reviewed plan '{0}' was not found in this company scope")]
    NotFound(String),
    #[error("access denied: {0}")]
    ScopeDenied(String),
    #[error("permission denied: missing {missing:?}")]
    PermissionDenied {
        missing: Vec<String>,
        reason: String,
    },
    #[error("budget limit exceeded for '{budget_key}': projected {projected_minor} {currency} exceeds limit {limit_minor} {currency}; escalation approval required")]
    BudgetEscalationRequired {
        budget_key: String,
        projected_minor: i64,
        limit_minor: i64,
        currency: String,
        escalation_role: Option<String>,
    },
    #[error("plan '{0}' is cancelled and cannot execute further steps")]
    PlanCancelled(String),
    #[error("plan '{0}' is already completed")]
    PlanCompleted(String),
    #[error("invalid plan transition: {0}")]
    InvalidTransition(String),
    #[error("disambiguation choice invalid: {0}")]
    InvalidChoice(String),
    #[error("plan storage or execution error: {0}")]
    Internal(#[from] anyhow::Error),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PermissionCheckResult {
    pub allowed: bool,
    pub missing: Vec<RequiredPermission>,
    pub granted: Vec<RequiredPermission>,
    pub company_authorized: bool,
    pub reason: Option<String>,
}

impl PermissionCheckResult {
    pub fn allow(granted: Vec<RequiredPermission>) -> Self {
        Self {
            allowed: true,
            missing: Vec::new(),
            granted,
            company_authorized: true,
            reason: None,
        }
    }

    pub fn deny_missing(missing: Vec<RequiredPermission>, reason: impl Into<String>) -> Self {
        Self {
            allowed: false,
            missing,
            granted: Vec::new(),
            company_authorized: true,
            reason: Some(reason.into()),
        }
    }

    pub fn deny_scope(reason: impl Into<String>) -> Self {
        Self {
            allowed: false,
            missing: Vec::new(),
            granted: Vec::new(),
            company_authorized: false,
            reason: Some(reason.into()),
        }
    }
}

#[async_trait]
pub trait ActorPermissionChecker: Send + Sync {
    async fn check_permissions(
        &self,
        actor_identity: &str,
        organization_id: u64,
        company_id: u64,
        required: &[RequiredPermission],
    ) -> Result<PermissionCheckResult>;
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LiveStepSnapshot {
    pub record_versions: BTreeMap<String, String>,
    pub quoted_amount_minor: Option<i64>,
    pub quoted_currency: Option<String>,
    pub price_snapshot_versions: Vec<String>,
    pub budget_committed_minor: Option<i64>,
}

#[async_trait]
pub trait LiveRecordStateReader: Send + Sync {
    async fn snapshot_step_state(
        &self,
        organization_id: u64,
        company_id: u64,
        step: &ReviewedPlanStep,
    ) -> Result<LiveStepSnapshot>;
}

#[derive(Clone, Debug)]
pub enum StepDispatchOutcome {
    Verified(StepReceipt),
    Uncertain { reason: String },
    Denied { reason: String },
}

#[async_trait]
pub trait StepCommandExecutor: Send + Sync {
    async fn execute_step(
        &self,
        plan: &ReviewedPlan,
        step: &ReviewedPlanStep,
        actor_identity: &str,
        request_key: &str,
    ) -> Result<StepDispatchOutcome>;

    async fn reconcile_step(
        &self,
        _plan: &ReviewedPlan,
        _step: &ReviewedPlanStep,
        _actor_identity: &str,
        _request_key: &str,
    ) -> Result<Option<StepReceipt>> {
        Ok(None)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum StepExecutionOutcome {
    Completed {
        plan: ReviewedPlan,
        step_id: String,
        record_links: Vec<AuthoritativeRecordLink>,
    },
    RecoveredFromReceipt {
        plan: ReviewedPlan,
        step_id: String,
        receipt: StepReceipt,
    },
    StaleApprovalBlocked {
        plan: ReviewedPlan,
        step_id: String,
        reason: String,
    },
    ReconciliationRequired {
        plan: ReviewedPlan,
        step_id: String,
        reason: String,
    },
    Blocked {
        plan: ReviewedPlan,
        step_id: String,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumePlanResult {
    pub plan: ReviewedPlan,
    pub recovered_step_ids: Vec<String>,
    pub stale_approval_reason: Option<String>,
}

pub struct ReviewedPlanEngine {
    plan_store: Arc<dyn ReviewedPlanStore>,
    receipt_store: Arc<dyn StepReceiptStore>,
    permissions: Arc<dyn ActorPermissionChecker>,
    state_reader: Arc<dyn LiveRecordStateReader>,
    executor: Arc<dyn StepCommandExecutor>,
}

impl ReviewedPlanEngine {
    pub fn new(
        plan_store: Arc<dyn ReviewedPlanStore>,
        receipt_store: Arc<dyn StepReceiptStore>,
        permissions: Arc<dyn ActorPermissionChecker>,
        state_reader: Arc<dyn LiveRecordStateReader>,
        executor: Arc<dyn StepCommandExecutor>,
    ) -> Self {
        Self {
            plan_store,
            receipt_store,
            permissions,
            state_reader,
            executor,
        }
    }

    /// Persist a newly constructed multi-step plan with deterministic per-step
    /// request keys and initial checkpoint state.
    pub async fn create_plan(&self, mut plan: ReviewedPlan) -> Result<ReviewedPlan, PlanError> {
        plan.validate()?;
        for step in &mut plan.steps {
            step.request_key = step_request_key(
                plan.organization_id,
                plan.company_id,
                &plan.plan_id,
                &step.step_id,
                step.step_index,
                step.native_command.as_deref(),
                &step.command_params,
            )?;
            if step.step_index == 0 {
                step.status = initial_step_status(step);
            } else {
                step.status = StepStatus::Pending;
            }
        }
        plan.current_step_index = 0;
        plan.status = derive_plan_status(&plan);
        let saved = self.plan_store.save(&plan).await?;
        Ok(saved)
    }

    /// Load a plan enforcing strict organization, company, and signed-in actor scope.
    pub async fn load_plan(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        actor_identity: &str,
    ) -> Result<ReviewedPlan, PlanError> {
        if organization_id == 0 || company_id == 0 || actor_identity.trim().is_empty() {
            return Err(PlanError::ScopeDenied(
                "signed-in actor, organization, and company scope are required".to_string(),
            ));
        }
        let Some(plan) = self
            .plan_store
            .load(organization_id, company_id, plan_id)
            .await?
        else {
            return Err(PlanError::NotFound(plan_id.to_string()));
        };
        if plan.organization_id != organization_id || plan.company_id != company_id {
            return Err(PlanError::ScopeDenied(
                "plan belongs to a different organization or company".to_string(),
            ));
        }
        if plan.actor_identity != actor_identity {
            return Err(PlanError::ScopeDenied(
                "plan belongs to a different signed-in user".to_string(),
            ));
        }
        Ok(plan)
    }

    pub async fn list_plans_for_actor(
        &self,
        organization_id: u64,
        company_id: u64,
        actor_identity: &str,
    ) -> Result<Vec<ReviewedPlan>, PlanError> {
        if organization_id == 0 || company_id == 0 || actor_identity.trim().is_empty() {
            return Err(PlanError::ScopeDenied(
                "signed-in actor, organization, and company scope are required".to_string(),
            ));
        }
        Ok(self
            .plan_store
            .list_for_actor(organization_id, company_id, actor_identity)
            .await?)
    }

    /// Resolve a company-scoped name/entity disambiguation choice for a step.
    pub async fn select_choice(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        step_id: &str,
        candidate_id: &str,
        actor_identity: &str,
    ) -> Result<ReviewedPlan, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        ensure_plan_mutable(&plan)?;

        let current_idx = plan.current_step_index;
        let step = plan
            .steps
            .get(current_idx)
            .ok_or_else(|| PlanError::InvalidTransition("no active step to disambiguate".into()))?;
        if step.step_id != step_id {
            return Err(PlanError::InvalidTransition(format!(
                "step '{step_id}' is not the active step '{}'",
                step.step_id
            )));
        }
        let prompt = step
            .disambiguation
            .as_ref()
            .ok_or_else(|| PlanError::InvalidChoice("step has no disambiguation prompt".into()))?;
        let candidate = prompt
            .candidates
            .iter()
            .find(|c| c.candidate_id == candidate_id)
            .ok_or_else(|| {
                PlanError::InvalidChoice(format!(
                    "candidate '{candidate_id}' is not in the company-scoped options"
                ))
            })?
            .clone();

        if candidate.organization_id != organization_id || candidate.company_id != company_id {
            return Err(PlanError::ScopeDenied(format!(
                "candidate '{}' belongs to another company ({})",
                candidate.label, candidate.company_id
            )));
        }

        let read_perm = RequiredPermission::new(&candidate.entity_type, "read");
        let perm_check = self
            .permissions
            .check_permissions(
                actor_identity,
                organization_id,
                company_id,
                std::slice::from_ref(&read_perm),
            )
            .await?;
        enforce_permission_result(&perm_check)?;

        let field_name = prompt.field_name.clone();
        let step_mut = plan
            .steps
            .get_mut(current_idx)
            .ok_or_else(|| PlanError::InvalidTransition("active step vanished".into()))?;
        if let Some(disambiguation) = step_mut.disambiguation.as_mut() {
            disambiguation.selected_candidate_id = Some(candidate.candidate_id.clone());
        }
        if !step_mut.command_params.is_object() {
            step_mut.command_params = Value::Object(serde_json::Map::new());
        }
        if let Some(params) = step_mut.command_params.as_object_mut() {
            params.insert(field_name.clone(), Value::from(candidate.record_id));
            params.insert(
                format!("{field_name}_label"),
                Value::from(candidate.label.clone()),
            );
        }
        // Recompute deterministic request key with bound entity ID and invalidate any prior approval.
        step_mut.request_key = step_request_key(
            organization_id,
            company_id,
            &plan.plan_id,
            &step_mut.step_id,
            step_mut.step_index,
            step_mut.native_command.as_deref(),
            &step_mut.command_params,
        )?;
        step_mut.approval = None;
        step_mut.invalidation_reason = None;

        if step_mut.kind == StepKind::Disambiguate {
            step_mut.status = StepStatus::Completed;
            advance_to_next_step(&mut plan)?;
        } else if step_mut.kind.requires_explicit_approval() {
            step_mut.status = StepStatus::AwaitingApproval;
            plan.status = PlanStatus::AwaitingApproval;
        } else {
            step_mut.status = StepStatus::Pending;
            plan.status = PlanStatus::Draft;
        }

        let saved = self.plan_store.save(&plan).await?;
        Ok(saved)
    }

    /// Record an explicit approval checkpoint for the active write/charge step,
    /// binding the live record versions, quoted monetary amount, price snapshots,
    /// effective permissions, and optional budget escalation approver.
    #[allow(clippy::too_many_arguments)]
    pub async fn approve_step(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        step_id: &str,
        actor_identity: &str,
        escalation_approver: Option<&str>,
    ) -> Result<ReviewedPlan, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        ensure_plan_mutable(&plan)?;

        let current_idx = plan.current_step_index;
        resolve_step_output_bindings(&mut plan, current_idx)?;
        let step = plan
            .steps
            .get(current_idx)
            .ok_or_else(|| PlanError::InvalidTransition("no active step to approve".into()))?
            .clone();
        if step.step_id != step_id {
            return Err(PlanError::InvalidTransition(format!(
                "step '{step_id}' is not the active step '{}'",
                step.step_id
            )));
        }
        if matches!(
            step.status,
            StepStatus::ReconciliationRequired | StepStatus::UnderReview
        ) {
            return Err(PlanError::InvalidTransition(
                "step has an uncertain side effect and requires receipt reconciliation before any new approval"
                    .into(),
            ));
        }
        if step.status == StepStatus::AwaitingDisambiguation {
            return Err(PlanError::InvalidTransition(
                "resolve company-scoped entity disambiguation before approving this step".into(),
            ));
        }
        if step.status == StepStatus::Completed {
            return Err(PlanError::InvalidTransition(
                "step is already completed".into(),
            ));
        }

        let perm_check = self
            .permissions
            .check_permissions(
                actor_identity,
                organization_id,
                company_id,
                &step.estimate.required_permissions,
            )
            .await?;
        enforce_permission_result(&perm_check)?;

        let live = self
            .state_reader
            .snapshot_step_state(organization_id, company_id, &step)
            .await?;

        let validated_escalation =
            validate_budget_gate(&step, &live, actor_identity, escalation_approver)?;

        let perm_fp = permissions_fingerprint(&perm_check.granted)?;
        let quoted_amount = live.quoted_amount_minor.or_else(|| {
            step.estimate
                .monetary_impact
                .as_ref()
                .map(|m| m.amount_minor)
        });
        let quoted_currency = live.quoted_currency.clone().or_else(|| {
            step.estimate
                .monetary_impact
                .as_ref()
                .map(|m| m.currency.clone())
        });
        let price_versions = if live.price_snapshot_versions.is_empty() {
            step.estimate.price_snapshot_versions.clone()
        } else {
            live.price_snapshot_versions.clone()
        };

        let fp = approval_fingerprint(
            organization_id,
            company_id,
            &plan.plan_id,
            &step.step_id,
            step.native_command.as_deref(),
            &step.command_params,
            &live.record_versions,
            quoted_amount,
            quoted_currency.as_deref(),
            &price_versions,
            &perm_fp,
        )?;

        let snapshot = ApprovalSnapshot {
            approved_by: actor_identity.to_string(),
            approved_at_micros: Utc::now().timestamp_micros(),
            approval_fingerprint: fp,
            record_versions: live.record_versions,
            quoted_amount_minor: quoted_amount,
            quoted_currency,
            price_snapshot_versions: price_versions,
            permissions_fingerprint: perm_fp,
            escalation_approved_by: validated_escalation,
        };

        if let Some(step_mut) = plan.steps.get_mut(current_idx) {
            step_mut.approval = Some(snapshot);
            step_mut.invalidation_reason = None;
            step_mut.block_reason = None;
            step_mut.status = StepStatus::Approved;
        }
        plan.status = PlanStatus::Approved;
        let saved = self.plan_store.save(&plan).await?;
        Ok(saved)
    }

    /// Execute the current step.
    ///
    /// Order of checks (strict):
    /// 1. Plan scope, actor identity, and non-cancelled state.
    /// 2. Authoritative receipt lookup by deterministic `request_key` — if already
    ///    verified, recover and advance with ZERO duplicate writes.
    /// 3. Uncertain-outcome guard — if step is in `under_review` / `reconciliation_required`
    ///    with no receipt yet, refuse to blindly re-execute.
    /// 4. Explicit approval requirement for write/charge steps.
    /// 5. Fresh permission check + live state staleness check (permissions, record version,
    ///    quoted price/amount, price snapshot versions, budget limit). Any drift invalidates
    ///    approval and blocks with zero writes.
    /// 6. Dispatch native command; persist verified receipt + record links OR enter
    ///    `reconciliation_required` on uncertain transport/downstream error.
    pub async fn execute_current_step(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        actor_identity: &str,
    ) -> Result<StepExecutionOutcome, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        ensure_plan_mutable(&plan)?;

        let current_idx = plan.current_step_index;
        resolve_step_output_bindings(&mut plan, current_idx)?;
        let step = plan
            .steps
            .get(current_idx)
            .ok_or_else(|| PlanError::InvalidTransition("no active step to execute".into()))?
            .clone();

        if step.status == StepStatus::AwaitingDisambiguation {
            return Err(PlanError::InvalidTransition(
                "step requires scoped disambiguation before execution".into(),
            ));
        }

        // Step 1: Check authoritative receipt BEFORE any dispatch (lost HTTP response recovery).
        if let Some(receipt) = self
            .receipt_store
            .lookup_receipt(organization_id, company_id, &step.request_key)
            .await?
        {
            return self
                .apply_authoritative_receipt(plan, current_idx, receipt)
                .await;
        }

        // Step 2: Never blindly re-execute a step whose prior side effect is uncertain.
        if matches!(
            step.status,
            StepStatus::ReconciliationRequired | StepStatus::UnderReview
        ) {
            let reason = step.block_reason.clone().unwrap_or_else(|| {
                "previous write outcome is uncertain; awaiting authoritative receipt verification"
                    .to_string()
            });
            return Ok(StepExecutionOutcome::ReconciliationRequired {
                plan,
                step_id: step.step_id,
                reason,
            });
        }

        // Step 3: Enforce explicit approval checkpoint for write/charge steps.
        if step.kind.requires_explicit_approval() && step.status != StepStatus::Approved {
            return Err(PlanError::InvalidTransition(format!(
                "step '{}' requires explicit approval before execution (current status: {:?})",
                step.step_id, step.status
            )));
        }

        // Step 4: Fresh permission check at execution time.
        let perm_check = self
            .permissions
            .check_permissions(
                actor_identity,
                organization_id,
                company_id,
                &step.estimate.required_permissions,
            )
            .await?;
        if !perm_check.company_authorized {
            return Err(PlanError::ScopeDenied(
                perm_check
                    .reason
                    .unwrap_or_else(|| "company access revoked".to_string()),
            ));
        }
        if !perm_check.allowed {
            let missing: Vec<String> = perm_check
                .missing
                .iter()
                .map(RequiredPermission::key)
                .collect();
            let reason = perm_check.reason.unwrap_or_else(|| {
                format!(
                    "permissions changed or missing before execution: {}",
                    missing.join(", ")
                )
            });
            if step.approval.is_some() {
                return self.invalidate_approval(plan, current_idx, reason).await;
            }
            if let Some(step_mut) = plan.steps.get_mut(current_idx) {
                step_mut.status = StepStatus::Blocked;
                step_mut.block_reason = Some(reason.clone());
            }
            plan.status = PlanStatus::Blocked;
            let saved = self.plan_store.save(&plan).await?;
            return Ok(StepExecutionOutcome::Blocked {
                plan: saved,
                step_id: step.step_id,
                reason,
            });
        }

        // Step 5: Stale approval invalidation check against fresh live state.
        if let Some(approval) = &step.approval {
            let live = self
                .state_reader
                .snapshot_step_state(organization_id, company_id, &step)
                .await?;
            let current_perm_fp = permissions_fingerprint(&perm_check.granted)?;
            if let Some(stale_reason) = detect_stale_approval(
                &plan,
                &step,
                approval,
                &live,
                &current_perm_fp,
                actor_identity,
            )? {
                return self
                    .invalidate_approval(plan, current_idx, stale_reason)
                    .await;
            }
        } else if step.kind.requires_explicit_approval() {
            return Err(PlanError::InvalidTransition(
                "approved write step is missing its approval snapshot".into(),
            ));
        }

        // Step 6: Dispatch native command with deterministic request key.
        let dispatch = self
            .executor
            .execute_step(&plan, &step, actor_identity, &step.request_key)
            .await?;

        match dispatch {
            StepDispatchOutcome::Verified(receipt) => {
                validate_receipt_scope(&plan, &step, &receipt)?;
                self.receipt_store.record_receipt(&receipt).await?;
                let links = receipt.record_links.clone();
                if let Some(step_mut) = plan.steps.get_mut(current_idx) {
                    step_mut.receipt = Some(receipt);
                    step_mut.record_links = links.clone();
                    step_mut.status = StepStatus::Completed;
                    step_mut.block_reason = None;
                }
                advance_to_next_step(&mut plan)?;
                let saved = self.plan_store.save(&plan).await?;
                Ok(StepExecutionOutcome::Completed {
                    plan: saved,
                    step_id: step.step_id,
                    record_links: links,
                })
            }
            StepDispatchOutcome::Uncertain { reason } => {
                if let Some(step_mut) = plan.steps.get_mut(current_idx) {
                    step_mut.status = StepStatus::ReconciliationRequired;
                    step_mut.block_reason = Some(reason.clone());
                }
                plan.status = PlanStatus::ReconciliationRequired;
                let saved = self.plan_store.save(&plan).await?;
                Ok(StepExecutionOutcome::ReconciliationRequired {
                    plan: saved,
                    step_id: step.step_id,
                    reason,
                })
            }
            StepDispatchOutcome::Denied { reason } => {
                if let Some(step_mut) = plan.steps.get_mut(current_idx) {
                    step_mut.status = StepStatus::Blocked;
                    step_mut.block_reason = Some(reason.clone());
                }
                plan.status = PlanStatus::Blocked;
                let saved = self.plan_store.save(&plan).await?;
                Ok(StepExecutionOutcome::Blocked {
                    plan: saved,
                    step_id: step.step_id,
                    reason,
                })
            }
        }
    }

    /// Explicitly check authoritative receipts for a step held in `under_review`
    /// or `reconciliation_required` without blindly issuing another write.
    pub async fn reconcile_step(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        step_id: &str,
        actor_identity: &str,
    ) -> Result<StepExecutionOutcome, PlanError> {
        let plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        ensure_plan_mutable(&plan)?;

        let current_idx = plan.current_step_index;
        let step = plan
            .steps
            .get(current_idx)
            .ok_or_else(|| PlanError::InvalidTransition("no active step to reconcile".into()))?
            .clone();
        if step.step_id != step_id {
            return Err(PlanError::InvalidTransition(format!(
                "step '{step_id}' is not the active step '{}'",
                step.step_id
            )));
        }

        if let Some(receipt) = self
            .receipt_store
            .lookup_receipt(organization_id, company_id, &step.request_key)
            .await?
        {
            return self
                .apply_authoritative_receipt(plan, current_idx, receipt)
                .await;
        }

        if let Some(receipt) = self
            .executor
            .reconcile_step(&plan, &step, actor_identity, &step.request_key)
            .await?
        {
            validate_receipt_scope(&plan, &step, &receipt)?;
            self.receipt_store.record_receipt(&receipt).await?;
            return self
                .apply_authoritative_receipt(plan, current_idx, receipt)
                .await;
        }

        let reason = step.block_reason.clone().unwrap_or_else(|| {
            "no authoritative receipt found yet; step remains held for reconciliation".to_string()
        });
        Ok(StepExecutionOutcome::ReconciliationRequired {
            plan,
            step_id: step.step_id,
            reason,
        })
    }

    /// Resume a persisted plan after browser close, reload, or lost HTTP response.
    ///
    /// - Restores the exact persisted checkpoint and active step.
    /// - Automatically resolves any step whose authoritative receipt already exists
    ///   (without issuing a second write or charge).
    /// - Re-checks staleness on any currently `Approved` step so stale approvals
    ///   surface immediately upon reload.
    pub async fn resume_plan(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        actor_identity: &str,
    ) -> Result<ResumePlanResult, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        let mut recovered_step_ids = Vec::new();
        let mut stale_approval_reason = None;

        if plan.status.is_terminal() {
            return Ok(ResumePlanResult {
                plan,
                recovered_step_ids,
                stale_approval_reason,
            });
        }

        // Recover any active step whose write succeeded before a lost HTTP response.
        if let Some(step) = plan.current_step().cloned() {
            if matches!(
                step.status,
                StepStatus::Approved
                    | StepStatus::Executing
                    | StepStatus::UnderReview
                    | StepStatus::ReconciliationRequired
            ) {
                if let Some(receipt) = self
                    .receipt_store
                    .lookup_receipt(organization_id, company_id, &step.request_key)
                    .await?
                {
                    let step_id = step.step_id.clone();
                    match self
                        .apply_authoritative_receipt(plan, step.step_index as usize, receipt)
                        .await?
                    {
                        StepExecutionOutcome::RecoveredFromReceipt { plan: updated, .. } => {
                            plan = updated;
                            recovered_step_ids.push(step_id);
                        }
                        StepExecutionOutcome::Blocked { plan: updated, .. } => {
                            plan = updated;
                        }
                        _ => {
                            unreachable!("apply_authoritative_receipt returns recovered or blocked")
                        }
                    }
                }
            }
        }

        // If the active step is still Approved, verify its approval snapshot is still fresh.
        if let Some(step) = plan.current_step().cloned() {
            if step.status == StepStatus::Approved {
                if let Some(approval) = &step.approval {
                    let perm_check = self
                        .permissions
                        .check_permissions(
                            actor_identity,
                            organization_id,
                            company_id,
                            &step.estimate.required_permissions,
                        )
                        .await?;
                    if !perm_check.company_authorized {
                        return Err(PlanError::ScopeDenied(
                            perm_check
                                .reason
                                .unwrap_or_else(|| "company scope revoked".to_string()),
                        ));
                    }
                    if !perm_check.allowed {
                        let missing: Vec<String> = perm_check
                            .missing
                            .iter()
                            .map(RequiredPermission::key)
                            .collect();
                        let reason = format!(
                            "actor permissions changed since approval (missing: {})",
                            missing.join(", ")
                        );
                        let (updated, _) = self
                            .invalidate_approval_plan(
                                plan,
                                step.step_index as usize,
                                reason.clone(),
                            )
                            .await?;
                        plan = updated;
                        stale_approval_reason = Some(reason);
                    } else {
                        let live = self
                            .state_reader
                            .snapshot_step_state(organization_id, company_id, &step)
                            .await?;
                        let current_perm_fp = permissions_fingerprint(&perm_check.granted)?;
                        if let Some(reason) = detect_stale_approval(
                            &plan,
                            &step,
                            approval,
                            &live,
                            &current_perm_fp,
                            actor_identity,
                        )? {
                            let (updated, _) = self
                                .invalidate_approval_plan(
                                    plan,
                                    step.step_index as usize,
                                    reason.clone(),
                                )
                                .await?;
                            plan = updated;
                            stale_approval_reason = Some(reason);
                        }
                    }
                }
            }
        }

        Ok(ResumePlanResult {
            plan,
            recovered_step_ids,
            stale_approval_reason,
        })
    }

    /// Cleanly pause an active plan at its current checkpoint without cancelling it.
    pub async fn pause_plan(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        actor_identity: &str,
    ) -> Result<ReviewedPlan, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        ensure_plan_mutable(&plan)?;
        plan.status = PlanStatus::Paused;
        let saved = self.plan_store.save(&plan).await?;
        Ok(saved)
    }

    /// Cleanly cancel a plan, recording cancellation metadata and marking all
    /// uncompleted steps `Cancelled` so no further steps can execute.
    pub async fn cancel_plan(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
        actor_identity: &str,
        reason: impl Into<String>,
    ) -> Result<ReviewedPlan, PlanError> {
        let mut plan = self
            .load_plan(organization_id, company_id, plan_id, actor_identity)
            .await?;
        if plan.status == PlanStatus::Completed {
            return Err(PlanError::PlanCompleted(plan.plan_id));
        }
        if plan.status == PlanStatus::Cancelled {
            return Ok(plan);
        }
        let reason_text = reason.into();
        let trimmed = reason_text.trim();
        let final_reason = if trimmed.is_empty() {
            "cancelled by user".to_string()
        } else {
            trimmed.to_string()
        };
        for step in &mut plan.steps {
            if step.status != StepStatus::Completed {
                step.status = StepStatus::Cancelled;
                step.approval = None;
            }
        }
        plan.status = PlanStatus::Cancelled;
        plan.cancellation = Some(CancellationRecord {
            cancelled_by: actor_identity.to_string(),
            cancelled_at_micros: Utc::now().timestamp_micros(),
            reason: final_reason,
        });
        let saved = self.plan_store.save(&plan).await?;
        Ok(saved)
    }

    async fn invalidate_approval_plan(
        &self,
        mut plan: ReviewedPlan,
        step_index: usize,
        reason: String,
    ) -> Result<(ReviewedPlan, String), PlanError> {
        let step_id = plan
            .steps
            .get(step_index)
            .map(|s| s.step_id.clone())
            .unwrap_or_default();
        if let Some(step_mut) = plan.steps.get_mut(step_index) {
            step_mut.approval = None;
            step_mut.status = StepStatus::ApprovalInvalidated;
            step_mut.invalidation_reason = Some(reason);
        }
        plan.status = PlanStatus::AwaitingApproval;
        let saved = self.plan_store.save(&plan).await?;
        Ok((saved, step_id))
    }

    async fn invalidate_approval(
        &self,
        plan: ReviewedPlan,
        step_index: usize,
        reason: String,
    ) -> Result<StepExecutionOutcome, PlanError> {
        let (saved, step_id) = self
            .invalidate_approval_plan(plan, step_index, reason.clone())
            .await?;
        Ok(StepExecutionOutcome::StaleApprovalBlocked {
            plan: saved,
            step_id,
            reason,
        })
    }

    async fn apply_authoritative_receipt(
        &self,
        mut plan: ReviewedPlan,
        step_index: usize,
        receipt: StepReceipt,
    ) -> Result<StepExecutionOutcome, PlanError> {
        let step = plan
            .steps
            .get(step_index)
            .ok_or_else(|| PlanError::InvalidTransition("step missing during recovery".into()))?
            .clone();
        validate_receipt_scope(&plan, &step, &receipt)?;

        match &receipt.outcome {
            ReceiptOutcome::Verified => {
                let links = receipt.record_links.clone();
                if let Some(step_mut) = plan.steps.get_mut(step_index) {
                    step_mut.receipt = Some(receipt.clone());
                    step_mut.record_links = links;
                    step_mut.status = StepStatus::Completed;
                    step_mut.block_reason = None;
                }
                advance_to_next_step(&mut plan)?;
                let saved = self.plan_store.save(&plan).await?;
                Ok(StepExecutionOutcome::RecoveredFromReceipt {
                    plan: saved,
                    step_id: step.step_id,
                    receipt,
                })
            }
            ReceiptOutcome::Rejected { reason } => {
                let reason = reason.clone();
                if let Some(step_mut) = plan.steps.get_mut(step_index) {
                    step_mut.receipt = Some(receipt);
                    step_mut.status = StepStatus::Blocked;
                    step_mut.block_reason = Some(reason.clone());
                }
                plan.status = PlanStatus::Blocked;
                let saved = self.plan_store.save(&plan).await?;
                Ok(StepExecutionOutcome::Blocked {
                    plan: saved,
                    step_id: step.step_id,
                    reason,
                })
            }
        }
    }
}

fn ensure_plan_mutable(plan: &ReviewedPlan) -> Result<(), PlanError> {
    match plan.status {
        PlanStatus::Cancelled => Err(PlanError::PlanCancelled(plan.plan_id.clone())),
        PlanStatus::Completed => Err(PlanError::PlanCompleted(plan.plan_id.clone())),
        _ => Ok(()),
    }
}

fn enforce_permission_result(check: &PermissionCheckResult) -> Result<(), PlanError> {
    if !check.company_authorized {
        return Err(PlanError::ScopeDenied(check.reason.clone().unwrap_or_else(
            || "actor does not have access to this company".to_string(),
        )));
    }
    if !check.allowed {
        let missing: Vec<String> = check.missing.iter().map(RequiredPermission::key).collect();
        let reason = check
            .reason
            .clone()
            .unwrap_or_else(|| format!("missing required permissions: {}", missing.join(", ")));
        return Err(PlanError::PermissionDenied { missing, reason });
    }
    Ok(())
}

fn validate_budget_gate(
    step: &ReviewedPlanStep,
    live: &LiveStepSnapshot,
    actor_identity: &str,
    escalation_approver: Option<&str>,
) -> Result<Option<String>, PlanError> {
    let Some(constraint) = &step.estimate.budget_constraint else {
        return Ok(None);
    };
    let amount_minor = live
        .quoted_amount_minor
        .or_else(|| {
            step.estimate
                .monetary_impact
                .as_ref()
                .map(|m| m.amount_minor)
        })
        .unwrap_or(0);
    let committed_minor = live
        .budget_committed_minor
        .unwrap_or(constraint.committed_minor);
    let projected_minor = committed_minor.saturating_add(amount_minor);
    if projected_minor <= constraint.limit_minor {
        return Ok(None);
    }

    let valid_escalation = escalation_approver
        .map(str::trim)
        .filter(|approver| !approver.is_empty() && *approver != actor_identity);

    match valid_escalation {
        Some(approver) => Ok(Some(approver.to_string())),
        None => Err(PlanError::BudgetEscalationRequired {
            budget_key: constraint.budget_key.clone(),
            projected_minor,
            limit_minor: constraint.limit_minor,
            currency: constraint.currency.clone(),
            escalation_role: constraint.escalation_role.clone(),
        }),
    }
}

fn detect_stale_approval(
    plan: &ReviewedPlan,
    step: &ReviewedPlanStep,
    approval: &ApprovalSnapshot,
    live: &LiveStepSnapshot,
    current_perm_fp: &str,
    actor_identity: &str,
) -> Result<Option<String>, PlanError> {
    if approval.permissions_fingerprint != current_perm_fp {
        return Ok(Some(
            "actor permissions changed since approval; fresh decision required".to_string(),
        ));
    }
    if approval.record_versions != live.record_versions {
        return Ok(Some(
            "underlying ERP record version changed since approval; review updated state and re-approve"
                .to_string(),
        ));
    }
    let live_amount = live.quoted_amount_minor.or_else(|| {
        step.estimate
            .monetary_impact
            .as_ref()
            .map(|m| m.amount_minor)
    });
    if approval.quoted_amount_minor != live_amount {
        return Ok(Some(format!(
            "quoted amount changed since approval (approved: {:?}, current: {:?}); fresh decision required",
            approval.quoted_amount_minor, live_amount
        )));
    }
    let live_currency = live.quoted_currency.clone().or_else(|| {
        step.estimate
            .monetary_impact
            .as_ref()
            .map(|m| m.currency.clone())
    });
    if approval.quoted_currency != live_currency {
        return Ok(Some(
            "quoted currency changed since approval; fresh decision required".to_string(),
        ));
    }
    let live_prices = if live.price_snapshot_versions.is_empty() {
        step.estimate.price_snapshot_versions.clone()
    } else {
        live.price_snapshot_versions.clone()
    };
    if approval.price_snapshot_versions != live_prices {
        return Ok(Some(
            "price snapshot version changed since approval; fresh decision required".to_string(),
        ));
    }

    // Check if budget utilization drifted over limit after approval without escalation.
    if let Err(PlanError::BudgetEscalationRequired {
        budget_key,
        projected_minor,
        limit_minor,
        currency,
        ..
    }) = validate_budget_gate(
        step,
        live,
        actor_identity,
        approval.escalation_approved_by.as_deref(),
    ) {
        return Ok(Some(format!(
            "budget '{budget_key}' now exceeds limit ({projected_minor} > {limit_minor} {currency}); escalation approval required"
        )));
    }

    let recomputed = approval_fingerprint(
        plan.organization_id,
        plan.company_id,
        &plan.plan_id,
        &step.step_id,
        step.native_command.as_deref(),
        &step.command_params,
        &live.record_versions,
        live_amount,
        live_currency.as_deref(),
        &live_prices,
        current_perm_fp,
    )?;
    if recomputed != approval.approval_fingerprint {
        return Ok(Some(
            "step parameters or approval fingerprint changed since approval; fresh decision required"
                .to_string(),
        ));
    }
    Ok(None)
}

fn validate_receipt_scope(
    plan: &ReviewedPlan,
    step: &ReviewedPlanStep,
    receipt: &StepReceipt,
) -> Result<(), PlanError> {
    if receipt.organization_id != plan.organization_id
        || receipt.company_id != plan.company_id
        || receipt.plan_id != plan.plan_id
        || receipt.step_id != step.step_id
        || receipt.request_key != step.request_key
        || receipt.actor_identity != plan.actor_identity
    {
        return Err(PlanError::ScopeDenied(
            "authoritative receipt does not match this plan, step, actor, or company".to_string(),
        ));
    }
    for link in &receipt.record_links {
        if link.company_id != plan.company_id
            || link.record_id == 0
            || link.module.trim().is_empty()
        {
            return Err(PlanError::ScopeDenied(
                "authoritative receipt contains an out-of-scope or invalid record link".to_string(),
            ));
        }
    }
    Ok(())
}

fn initial_step_status(step: &ReviewedPlanStep) -> StepStatus {
    if step
        .disambiguation
        .as_ref()
        .is_some_and(|d| d.selected_candidate_id.is_none())
    {
        StepStatus::AwaitingDisambiguation
    } else if step.kind.requires_explicit_approval() {
        StepStatus::AwaitingApproval
    } else {
        StepStatus::Pending
    }
}

fn resolve_binding_value(
    value: &mut Value,
    prior_steps: &[ReviewedPlanStep],
) -> Result<bool, PlanError> {
    const PREFIX: &str = "$from_step:";
    const SUFFIX: &str = ".primary_record_id";

    match value {
        Value::String(text) => {
            if !text.starts_with(PREFIX) {
                return Ok(false);
            }
            let Some(rest) = text.strip_prefix(PREFIX) else {
                return Ok(false);
            };
            let Some(prior_step_id) = rest.strip_suffix(SUFFIX) else {
                return Err(PlanError::InvalidTransition(format!(
                    "unsupported step output binding '{text}'"
                )));
            };
            if prior_step_id.trim().is_empty() {
                return Err(PlanError::InvalidTransition(format!(
                    "empty prior step id in output binding '{text}'"
                )));
            }
            let prior = prior_steps
                .iter()
                .find(|candidate| candidate.step_id == prior_step_id)
                .ok_or_else(|| {
                    PlanError::InvalidTransition(format!(
                        "output binding '{text}' references unknown or later step '{prior_step_id}'"
                    ))
                })?;
            if prior.status != StepStatus::Completed {
                return Err(PlanError::InvalidTransition(format!(
                    "output binding '{text}' requires prior step '{prior_step_id}' to be completed"
                )));
            }
            let record_id = prior
                .record_links
                .first()
                .map(|link| link.record_id)
                .filter(|id| *id > 0)
                .ok_or_else(|| {
                    PlanError::InvalidTransition(format!(
                        "prior step '{prior_step_id}' has no verified record link for output binding '{text}'"
                    ))
                })?;
            *value = Value::from(record_id);
            Ok(true)
        }
        Value::Array(items) => {
            let mut changed = false;
            for item in items {
                if resolve_binding_value(item, prior_steps)? {
                    changed = true;
                }
            }
            Ok(changed)
        }
        Value::Object(map) => {
            let mut changed = false;
            for entry in map.values_mut() {
                if resolve_binding_value(entry, prior_steps)? {
                    changed = true;
                }
            }
            Ok(changed)
        }
        _ => Ok(false),
    }
}

fn resolve_step_output_bindings(
    plan: &mut ReviewedPlan,
    target_index: usize,
) -> Result<bool, PlanError> {
    if target_index >= plan.steps.len() {
        return Ok(false);
    }
    let (prior_steps, tail) = plan.steps.split_at_mut(target_index);
    let Some(target_step) = tail.first_mut() else {
        return Ok(false);
    };
    let changed = resolve_binding_value(&mut target_step.command_params, prior_steps)?;
    if changed {
        target_step.request_key = step_request_key(
            plan.organization_id,
            plan.company_id,
            &plan.plan_id,
            &target_step.step_id,
            target_step.step_index,
            target_step.native_command.as_deref(),
            &target_step.command_params,
        )?;
        target_step.approval = None;
        target_step.invalidation_reason = None;
    }
    Ok(changed)
}

fn advance_to_next_step(plan: &mut ReviewedPlan) -> Result<(), PlanError> {
    let next_index = plan.current_step_index.saturating_add(1);
    if next_index >= plan.steps.len() {
        plan.current_step_index = plan.steps.len();
        plan.status = PlanStatus::Completed;
        return Ok(());
    }
    plan.current_step_index = next_index;
    resolve_step_output_bindings(plan, next_index)?;
    if let Some(next_step) = plan.steps.get_mut(next_index) {
        next_step.status = initial_step_status(next_step);
    }
    plan.status = derive_plan_status(plan);
    Ok(())
}

fn derive_plan_status(plan: &ReviewedPlan) -> PlanStatus {
    let Some(step) = plan.current_step() else {
        return PlanStatus::Completed;
    };
    match step.status {
        StepStatus::AwaitingDisambiguation => PlanStatus::AwaitingDisambiguation,
        StepStatus::AwaitingApproval | StepStatus::ApprovalInvalidated => {
            PlanStatus::AwaitingApproval
        }
        StepStatus::Approved => PlanStatus::Approved,
        StepStatus::Executing => PlanStatus::Executing,
        StepStatus::UnderReview | StepStatus::ReconciliationRequired => {
            PlanStatus::ReconciliationRequired
        }
        StepStatus::Blocked => PlanStatus::Blocked,
        StepStatus::Cancelled => PlanStatus::Cancelled,
        StepStatus::Pending | StepStatus::Completed => PlanStatus::Draft,
    }
}
