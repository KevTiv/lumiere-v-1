//! Single provider-free graph for a human-confirmed WorkProgram revision.
//!
//! The protected Reports owner alone observes, binds, verifies and stores facts.
//! Capability recovery contains a constant acknowledgement. Checkpoints commit
//! to the scoped reservation by hash. Neither can reproduce the report.
//! No route, provider or production Reports adapter is registered in this build.

#![allow(dead_code)]

use std::num::NonZeroU64;

use anyhow::{anyhow, ensure, Result};
use async_trait::async_trait;
use chrono::Utc;
use lumiere_policy_core::{
    symbolic::DesignV1,
    tenant_privacy::{EffectivePrivacy, ProtectedOperation},
};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    hash_json, GovernedProgramCheckpoint, GovernedProgramContext, GovernedProgramExecutor,
    ProgramCheckpointStore,
};
use crate::{
    harness::{
        audit::{DecisionOutcome, PolicyDecision},
        manifest::SkillVersionRef,
    },
    orchestrator::{
        decision_graph::DecisionNode,
        governed_programs::{
            SYMBOLIC_EXPENSE_PROGRAM, SYMBOLIC_EXPENSE_READ, SYMBOLIC_EXPENSE_SKILL,
        },
        governed_services::{
            CapabilityAdmission, CapabilityExecutor, CapabilityStepOutcome, ExecutionRecovery,
            GovernedCapabilityService, RecordingApprovalCoordinator,
        },
        intelligence::CapabilityProposal,
        work_program::CompiledSymbolicProgram,
    },
    tools::types::ToolOutput,
    wire_decode::is_sha256_hex,
};

/// Resolved from an immutable, reserved run. A fresh run gets a new reservation.
/// The observation reference is assigned before the read and is never reusable.
#[derive(Clone, PartialEq, Eq)]
pub(in crate::orchestrator) struct RunBinding {
    pub organization_id: u64,
    pub company_id: u64,
    pub actor_identity: String,
    pub run_id: u64,
    pub manifest_sha256: String,
    pub request_sha256: String,
    pub observation: Uuid,
    pub placement_generation: u64,
    pub authorization_revision: u64,
    pub privacy_revision: u64,
    pub expires_at_unix: i64,
}

/// A capability to locate a verified report under a fresh actor grant. Never a
/// NodeValue, model input, generic run artifact, or serializable tool result.
pub(in crate::orchestrator) struct PrivateReportRef {
    pub binding: RunBinding,
    pub report_id: NonZeroU64,
    pub artifact_sha256: String,
}

/// Implemented by the trusted Reports boundary, independently of author input.
/// All reads enforce the scoped source permissions, field limits and live grant.
/// The adapter must hold the durable run lease and atomically claim the immutable
/// reservation before any read. Reopening must never implicitly refresh it.
#[async_trait]
pub(in crate::orchestrator) trait ProtectedReports:
    CapabilityAdmission
{
    async fn current_grant(&self, run_id: u64) -> Result<(RunBinding, EffectivePrivacy)>;
    /// Atomically confirm the exact current reservation for the signed-in actor.
    async fn confirm_once(&self, pin: &RunBinding, nonce: Uuid) -> Result<()>;
    async fn confirmed_run(&self, run_id: u64) -> Result<RunBinding>;
    async fn observe_once(&self, pin: &RunBinding, design: &DesignV1) -> Result<()>;
    /// Reopen only an already verified output for this exact observation.
    /// Check evidence, source lineage and artifact checksum at the owner.
    async fn verified_report(&self, pin: &RunBinding) -> Result<PrivateReportRef>;
}

/// Server-held, single-use Reports offer. Only the nonce is suitable for the
/// actor's confirmation control. It does not grant access by itself.
pub(in crate::orchestrator) struct ExpenseOffer {
    nonce: Uuid,
    pin: RunBinding,
    expires_at_unix: i64,
}

pub(in crate::orchestrator) struct ConfirmedRun {
    pin: RunBinding,
    resume_only: bool,
}

impl ExpenseOffer {
    pub(in crate::orchestrator) async fn prepare(
        program: &CompiledSymbolicProgram,
        pin: RunBinding,
        owner: &dyn ProtectedReports,
    ) -> Result<Self> {
        ensure!(cfg!(test), "private expense runtime awaiting admission");
        pin.context(program)?;
        pin.authorize(owner).await?;
        Ok(Self {
            nonce: Uuid::new_v4(),
            expires_at_unix: pin.expires_at_unix.min(Utc::now().timestamp() + 300),
            pin,
        })
    }

    pub(in crate::orchestrator) fn nonce(&self) -> Uuid {
        self.nonce
    }

    pub(in crate::orchestrator) async fn confirm(
        self,
        selected: Uuid,
        owner: &dyn ProtectedReports,
    ) -> Result<ConfirmedRun> {
        ensure!(selected == self.nonce, "invalid symbolic offer");
        self.pin.authorize(owner).await?;
        ensure!(
            Utc::now().timestamp() < self.expires_at_unix,
            "expired symbolic offer"
        );
        owner
            .confirm_once(&self.pin, self.nonce)
            .await
            .map_err(|_| anyhow!("private offer cannot be confirmed"))?;
        self.pin.authorize(owner).await?;
        Ok(ConfirmedRun {
            pin: self.pin,
            resume_only: false,
        })
    }
}

impl ConfirmedRun {
    pub(in crate::orchestrator) async fn restore(
        program: &CompiledSymbolicProgram,
        run_id: u64,
        owner: &dyn ProtectedReports,
    ) -> Result<Self> {
        ensure!(cfg!(test), "private expense runtime awaiting admission");
        let pin = owner
            .confirmed_run(run_id)
            .await
            .map_err(|_| anyhow!("private confirmation unavailable"))?;
        ensure!(pin.run_id == run_id, "private confirmation mismatch");
        pin.context(program)?;
        pin.authorize(owner).await?;
        Ok(Self {
            pin,
            resume_only: true,
        })
    }
}

impl RunBinding {
    fn context(&self, program: &CompiledSymbolicProgram) -> Result<GovernedProgramContext> {
        ensure!(
            self.organization_id != 0
                && self.company_id != 0
                && self.run_id != 0
                && is_sha256_hex(&self.actor_identity)
                && self.actor_identity.bytes().any(|b| b != b'0')
                && self.manifest_sha256 == program.manifest_sha256()
                && is_sha256_hex(&self.request_sha256)
                && !self.observation.is_nil()
                && self.placement_generation > 0
                && self.authorization_revision > 0
                && self.privacy_revision > 0,
            "invalid symbolic run binding"
        );
        let digest = hash_json(&(
            "lumiere.symbolic-expense.binding.v1",
            self.organization_id,
            self.company_id,
            &self.actor_identity,
            self.run_id,
            &self.manifest_sha256,
            &self.request_sha256,
            self.observation.to_string(),
            self.placement_generation,
            self.authorization_revision,
            self.privacy_revision,
            self.expires_at_unix,
        ))?;
        Ok(GovernedProgramContext {
            organization_id: self.organization_id,
            company_id: self.company_id,
            run_id: self.run_id,
            program_ref: SYMBOLIC_EXPENSE_PROGRAM.into(),
            objective: SYMBOLIC_EXPENSE_SKILL.into(),
            bounded_state: json!({"binding":digest}),
            evidence: vec![],
            generation_instructions: None,
            generation_max_tokens: None,
        })
    }

    async fn authorize(&self, owner: &dyn ProtectedReports) -> Result<()> {
        let (current, privacy) = owner
            .current_grant(self.run_id)
            .await
            .map_err(|_| anyhow!("symbolic run authority unavailable"))?;
        ensure!(
            &current == self
                && self.expires_at_unix > Utc::now().timestamp()
                && privacy.configured
                && privacy.revision == self.privacy_revision
                && privacy.allows(ProtectedOperation::ExpensePostingReviewV1),
            "symbolic run access denied"
        );
        Ok(())
    }
}

struct Observation<'a> {
    owner: &'a dyn ProtectedReports,
    program: &'a CompiledSymbolicProgram,
    pin: &'a RunBinding,
    resume: bool,
}

fn validate_ack(output: &ToolOutput) -> Result<()> {
    ensure!(
        output.summary.is_empty()
            && output.data.is_null()
            && output.citations.is_empty()
            && output.row_count.is_none(),
        "private report cannot enter capability recovery"
    );
    Ok(())
}

#[async_trait]
impl CapabilityAdmission for Observation<'_> {
    async fn admit(&self, proposal: &CapabilityProposal, completed: u32) -> Result<PolicyDecision> {
        self.pin.authorize(self.owner).await?;
        let decision = self.owner.admit(proposal, completed).await?;
        let scope = &decision.correlation;
        ensure!(
            decision.outcome == DecisionOutcome::Allow
                && decision.skill == SkillVersionRef::new(SYMBOLIC_EXPENSE_SKILL, 1)
                && scope.organization_id == self.pin.organization_id
                && scope.company_id == self.pin.company_id
                && scope.actor_id.as_deref() == Some(self.pin.actor_identity.as_str()),
            "private observation denied"
        );
        Ok(decision)
    }

    async fn protect_output(
        &self,
        proposal: &CapabilityProposal,
        completed: u32,
        output: ToolOutput,
    ) -> Result<ToolOutput> {
        let ack = self
            .owner
            .protect_output(proposal, completed, output)
            .await?;
        validate_ack(&ack)?;
        Ok(ack)
    }
}

#[async_trait]
impl CapabilityExecutor for Observation<'_> {
    async fn execute(&self, _: &CapabilityProposal) -> Result<ToolOutput> {
        // The shared service calls execute only on a recovery miss. An interrupted
        // read is uncertain, so a replay may never start another observation.
        ensure!(!self.resume, "private observation requires reconciliation");
        self.pin.authorize(self.owner).await?;
        self.owner
            .observe_once(self.pin, &self.program.manifest().design)
            .await?;
        Ok(ToolOutput {
            summary: String::new(),
            data: Value::Null,
            citations: vec![],
            row_count: None,
        })
    }
}

fn validate_checkpoint(
    saved: &GovernedProgramCheckpoint,
    context: &GovernedProgramContext,
    graph_hash: &str,
) -> Result<()> {
    saved.validate_continuation(context)?;
    ensure!(
        saved.schema_version == 2
            && saved.program_ref == context.program_ref
            && saved.graph_hash == graph_hash
            && matches!(
                (saved.current_node.as_str(), saved.capability_calls),
                ("observe", 0) | ("verify", 1)
            )
            && saved.values.is_empty()
            && saved.trace.is_empty()
            && saved.event_step == 0
            && saved.decision_calls == 0
            && saved.reason_iterations.is_empty()
            && saved.evidence_overlays.is_empty()
            && saved.evidence_acquisitions.is_empty()
            && saved.pending_approval.is_none(),
        "unexpected private report checkpoint"
    );
    Ok(())
}

impl GovernedProgramExecutor<'_> {
    /// This entry deliberately has no model dependency or general-purpose
    /// context parameter. An independent release decision is required to wire
    /// real adapters. The v1 WorkProgram switch cannot open this path. Consume
    /// the confirmation so all subsequent attempts must restore the durable run.
    pub(in crate::orchestrator) async fn run_symbolic(
        program: &CompiledSymbolicProgram,
        run: ConfirmedRun,
        owner: &dyn ProtectedReports,
        checkpoints: &dyn ProgramCheckpointStore,
        recovery: &dyn ExecutionRecovery,
    ) -> Result<PrivateReportRef> {
        ensure!(cfg!(test), "private expense runtime awaiting admission");
        let pin = &run.pin;
        let graph = program.graph();
        let [compute, read, verify] = graph.nodes.as_slice() else {
            anyhow::bail!("unexpected private report graph");
        };
        ensure!(
            matches!(&compute.kind, DecisionNode::Compute(node) if node.function_ref == "symbolic_expense_binding_v1")
                && matches!(&read.kind, DecisionNode::Capability(node) if node.capability == SYMBOLIC_EXPENSE_READ)
                && matches!(&verify.kind, DecisionNode::Verify(node) if node.source == read.id)
                && compute.next.as_ref() == Some(&read.id)
                && read.next.as_ref() == Some(&verify.id)
                && verify.next.is_none(),
            "private graph must contain exactly the reviewed provider-free sequence"
        );
        let context = pin.context(program)?;
        let graph_hash = &program.manifest().graph_hash;
        pin.authorize(owner).await?;
        let saved = checkpoints
            .load(&context, graph_hash)
            .await
            .map_err(|_| anyhow!("private report checkpoint unavailable"))?;
        if let Some(checkpoint) = &saved {
            validate_checkpoint(checkpoint, &context, graph_hash)?;
        } else {
            ensure!(
                !run.resume_only,
                "private observation requires reconciliation"
            );
            Self::private_checkpoint(checkpoints, &context, graph_hash, &read.id, 0).await?;
        }

        let observation = Observation {
            owner,
            program,
            pin,
            resume: saved.is_some(),
        };
        let service = GovernedCapabilityService::new(
            &observation,
            &observation,
            recovery,
            &RecordingApprovalCoordinator,
        );
        let proposal = CapabilityProposal {
            capability: SYMBOLIC_EXPENSE_READ.to_owned(),
            arguments: context.bounded_state.clone(),
            rationale: None,
            poll: false,
        };
        let result = service
            .run(pin.run_id, &proposal, 0)
            .await
            .map_err(|_| anyhow!("private observation unavailable or awaiting reconciliation"))?;
        match result {
            CapabilityStepOutcome::Executed(ack) | CapabilityStepOutcome::Replayed(ack) => {
                validate_ack(&ack)?
            }
            _ => anyhow::bail!("private observation denied"),
        }

        pin.authorize(owner).await?;
        if !saved.is_some_and(|checkpoint| checkpoint.current_node == verify.id) {
            Self::private_checkpoint(checkpoints, &context, graph_hash, &verify.id, 1).await?;
        }
        let receipt = owner
            .verified_report(pin)
            .await
            .map_err(|_| anyhow!("verified private report unavailable"))?;
        ensure!(
            receipt.binding == *pin && is_sha256_hex(&receipt.artifact_sha256),
            "private report does not match the confirmed run"
        );
        pin.authorize(owner).await?;
        Ok(receipt)
    }

    async fn private_checkpoint(
        store: &dyn ProgramCheckpointStore,
        context: &GovernedProgramContext,
        graph_hash: &str,
        current: &str,
        calls: u32,
    ) -> Result<()> {
        Self::checkpoint(
            Some(store),
            context,
            graph_hash,
            current,
            &Default::default(),
            &[],
            0,
            0,
            calls,
            &Default::default(),
            &Default::default(),
            &Default::default(),
            None,
            "running",
        )
        .await
        .map_err(|_| anyhow!("private report checkpoint unavailable"))
    }
}

#[cfg(test)]
mod tests;
