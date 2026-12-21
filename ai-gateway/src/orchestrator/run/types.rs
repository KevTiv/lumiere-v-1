use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::{
    governed_services::CapabilityAdmission,
    intelligence::CapabilityProposal,
    security_envelope::{ExecutionEnvelopeAuthority, TrustedExecutionEnvelope},
    text_answer_gate::{TextAnswerProvenance, TextAnswerVerification},
};
use crate::{
    harness::{audit::PolicyDecision, policy_engine::PlannedToolCall},
    tools::{
        generated_read::resolve_actor_grants,
        types::{SkillCitation, ToolContext},
    },
};

#[allow(dead_code)]
pub(super) const DEFAULT_MAX_STEPS: u32 = 5;
pub(super) const EXECUTION_ENVELOPE_TTL_SECONDS: i64 = 15 * 60;

pub(super) struct EnvelopeCapabilityAdmission<'a> {
    pub(super) inner: &'a dyn CapabilityAdmission,
    pub(super) authority: &'a ExecutionEnvelopeAuthority,
    pub(super) envelope: &'a TrustedExecutionEnvelope,
    pub(super) context: &'a ToolContext,
}

impl EnvelopeCapabilityAdmission<'_> {
    async fn verify_child(&self) -> Result<()> {
        let snapshot = resolve_actor_grants(self.context).await?;
        let now = chrono::Utc::now().timestamp();
        self.authority
            .verify(self.envelope, &snapshot.authorization_generation, now)?;
        let child_scope = self
            .envelope
            .scope()
            .narrowed_to(self.envelope.scope().capabilities().iter().copied())?;
        let child_expiry = self
            .envelope
            .expires_at_epoch_seconds()
            .min(now.saturating_add(5 * 60));
        self.authority.derive_child(
            self.envelope,
            child_scope,
            &snapshot.authorization_generation,
            now,
            child_expiry,
        )?;
        Ok(())
    }
}

#[async_trait]
impl CapabilityAdmission for EnvelopeCapabilityAdmission<'_> {
    async fn admit(
        &self,
        proposal: &CapabilityProposal,
        completed_calls: u32,
    ) -> Result<PolicyDecision> {
        self.verify_child().await?;
        self.inner.admit(proposal, completed_calls).await
    }

    async fn protect_output(
        &self,
        proposal: &CapabilityProposal,
        completed_calls: u32,
        output: crate::tools::types::ToolOutput,
    ) -> Result<crate::tools::types::ToolOutput> {
        self.verify_child().await?;
        self.inner
            .protect_output(proposal, completed_calls, output)
            .await
    }
}

pub(super) async fn verify_current_execution_authority(
    authority: &ExecutionEnvelopeAuthority,
    envelope: &TrustedExecutionEnvelope,
    context: &ToolContext,
) -> Result<()> {
    let snapshot = resolve_actor_grants(context).await?;
    authority.verify(
        envelope,
        &snapshot.authorization_generation,
        chrono::Utc::now().timestamp(),
    )?;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct RunSkillRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub skill_key: String,
    pub inputs: Value,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub triggered_by_hex: Option<String>,
    pub stdb_token: Option<String>,
    pub overrides: Option<RunSkillOverrides>,
}

#[derive(Debug, Deserialize, Default)]
pub struct RunSkillOverrides {
    pub max_steps: Option<u32>,
}

#[derive(Debug, Serialize, Clone)]
pub struct SkillArtifact {
    pub kind: String,
    pub title: String,
    pub content: Value,
}

#[derive(Debug, Serialize, Clone)]
pub struct RunSkillStepSummary {
    pub step_no: u32,
    pub tool: String,
    pub duration_ms: u64,
    pub summary: String,
}

#[derive(Debug, Serialize)]
pub struct RunSkillResponse {
    pub run_id: u64,
    pub run_key: String,
    pub status: String,
    pub summary: String,
    pub artifacts: Vec<SkillArtifact>,
    pub citations: Vec<SkillCitation>,
    pub steps: Vec<RunSkillStepSummary>,
    pub agent_id: u64,
    pub skill_key: String,
    /// Ids of the `ai_evidence_claim` rows recorded for this run's answer
    /// (AIH-14), in order. Inspectable via `POST /v1/evidence/inspect`.
    /// Omitted when the run recorded none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub evidence_claim_ids: Vec<u64>,
    /// The §7.3 verdict on a free-text candidate answer (direct-execution
    /// loop). When present, `summary` is the gated text or a withheld notice,
    /// never the raw candidate.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verification: Option<TextAnswerVerification>,
    /// Claim-level support, calculations, and durable recording state for a
    /// direct-loop answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<TextAnswerProvenance>,
}

/// Request for a spend-admitted governed skill run.
///
/// The caller supplies pre-reviewed tool calls and the LLM request that drives
/// the loop. H5c will insert a durable accepted-intent row before each provider
/// dispatch; this entry point wires together the H5b spend layer, the H4 policy
/// engine, and the H3 invocation seam.
#[derive(Debug)]
pub struct AdmittedRunRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub skill_key: String,
    pub skill_version: u32,
    pub inputs: Value,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub triggered_by_hex: Option<String>,
    pub stdb_token: Option<String>,
    pub correlation_id: String,
    pub reviewed_calls: Vec<PlannedToolCall>,
    pub max_steps: Option<u32>,
    /// Resume an existing governed run/checkpoint instead of creating a new run.
    pub resume_run_id: Option<u64>,
}
