use std::collections::HashMap;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::super::{
    decision_graph::{DecisionGraph, DecisionNode, GraphNode, StopReason},
    intelligence::{DecisionResponse, EvidenceRef},
};
use crate::{harness::action_draft_bridge::ActionDraftWait, tools::types::ToolOutput};

pub(super) const MAX_EVIDENCE_RERETRIEVALS: u32 = 2;
pub(super) const MAX_GENERATION_REPAIRS: u32 = 2;
pub(super) const MAX_REASON_REPLANS: u32 = 1;
pub(super) const MAX_POLL_ATTEMPTS: u32 = 4;
pub(super) const POLL_BASE_BACKOFF_MS: u64 = 50;
pub(super) const POLL_MAX_BACKOFF_MS: u64 = 400;

pub(super) fn evidence_reretrievals_used(acquisitions: u32) -> u32 {
    acquisitions.saturating_sub(1)
}

pub(super) fn evidence_acquisition_budget_exhausted(acquisitions: u32) -> bool {
    evidence_reretrievals_used(acquisitions) >= MAX_EVIDENCE_RERETRIEVALS
}

#[derive(Clone, Debug)]
pub(crate) struct GovernedProgramContext {
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub program_ref: String,
    pub objective: String,
    pub bounded_state: Value,
    pub evidence: Vec<EvidenceRef>,
    /// Trusted per-run generation instructions supplied by the runtime surface,
    /// not by the model. Generate nodes inherit this value.
    pub generation_instructions: Option<String>,
    /// Optional per-run generation ceiling applied in addition to the resolved
    /// immutable model profile limit.
    pub generation_max_tokens: Option<u32>,
}

impl GovernedProgramContext {
    pub(super) fn validate(&self) -> Result<()> {
        if self.organization_id == 0 || self.company_id == 0 || self.run_id == 0 {
            bail!("governed program requires nonzero organization, company and run ids");
        }
        if self.program_ref.trim().is_empty() || self.objective.trim().is_empty() {
            bail!("governed program requires program_ref and objective");
        }
        if !self.bounded_state.is_object() {
            bail!("governed program bounded_state must be a JSON object");
        }
        if self.generation_max_tokens == Some(0) {
            bail!("governed program generation_max_tokens must be positive when present");
        }
        for evidence in &self.evidence {
            evidence.validate()?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub(crate) enum GovernedProgramStop {
    Completed,
    EarlyStop(StopReason),
    Denied(String),
    PendingApproval {
        capability: String,
        reason: String,
        draft_id: Option<u64>,
    },
    Clarification {
        prompt: String,
        options: Vec<String>,
    },
    ReviewRequired(String),
    UnableToProgress(String),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct GovernedProgramTraceStep {
    pub node_id: String,
    pub kind: String,
    pub summary: String,
}

#[derive(Clone, Debug)]
pub(crate) struct GovernedProgramOutcome {
    pub stop: GovernedProgramStop,
    pub final_content: Option<String>,
    pub outputs: HashMap<String, Value>,
    pub trace: Vec<GovernedProgramTraceStep>,
    pub decision_calls: u32,
    pub capability_calls: u32,
    pub generation_provider: Option<String>,
    pub generation_model: Option<String>,
    pub generation_input_tokens: u32,
    pub generation_output_tokens: u32,
}

impl GovernedProgramOutcome {
    /// Content is releasable only after the governed answer gate completes.
    /// `final_content` may also retain a protected review candidate for later
    /// adjudication and must never be used directly by a route.
    pub(crate) fn released_content(&self) -> Option<&str> {
        matches!(&self.stop, GovernedProgramStop::Completed)
            .then(|| self.final_content.as_deref())
            .flatten()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) enum NodeValue {
    Json(Value),
    Decision(DecisionResponse),
    Tool(ToolOutput),
    Text(String),
}

impl NodeValue {
    pub(super) fn as_json(&self) -> Value {
        match self {
            NodeValue::Json(value) => value.clone(),
            NodeValue::Decision(value) => serde_json::to_value(value).unwrap_or(Value::Null),
            NodeValue::Tool(value) => serde_json::to_value(value).unwrap_or(Value::Null),
            NodeValue::Text(value) => Value::String(value.clone()),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct PendingApprovalCheckpoint {
    pub(super) node_id: String,
    pub(super) capability: String,
    pub(super) reason: String,
    #[serde(default)]
    pub(super) wait: Option<ActionDraftWait>,
    /// Kept only to decode checkpoints written before exact wait identity was
    /// persisted. Legacy checkpoints never auto-resume from this id alone.
    #[serde(default)]
    pub(super) draft_id: Option<u64>,
    pub(super) next_node: String,
}

pub(super) fn legacy_approval_migration_error(pending: &PendingApprovalCheckpoint) -> String {
    let draft = pending
        .draft_id
        .map(|draft_id| format!("draft #{draft_id}"))
        .unwrap_or_else(|| "an unknown draft".to_string());
    format!(
        "legacy awaiting-approval checkpoint for {draft} lacks exact request correlation; cancel this run and recreate the request"
    )
}

pub(super) fn legacy_approval_migration_stop(
    pending: &PendingApprovalCheckpoint,
) -> GovernedProgramStop {
    GovernedProgramStop::Denied(legacy_approval_migration_error(pending))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct ContinuationManifest {
    pub(super) bounded_state_hash: String,
    pub(super) dependency_refs: Vec<String>,
    pub(super) acquired_evidence_hash: String,
    pub(super) decision_state_hash: String,
    pub(super) decision_event_cursor: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct CompactionSummary {
    pub(super) current_node: String,
    pub(super) completed_nodes: Vec<String>,
    pub(super) event_step: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(in crate::orchestrator) struct GovernedProgramCheckpoint {
    pub(super) schema_version: u32,
    pub(super) program_ref: String,
    pub(super) graph_hash: String,
    pub(super) checkpoint_sequence: u64,
    pub(super) concurrency_version: u64,
    pub(super) parent_checkpoint_hash: Option<String>,
    pub(super) continuation_manifest: ContinuationManifest,
    pub(super) continuation_manifest_hash: String,
    pub(super) compaction_summary: CompactionSummary,
    pub(super) compaction_summary_hash: String,
    /// Hash from the durable event envelope, never serialized into the
    /// checkpoint itself. Parent links must use the exact persisted bytes,
    /// not a reserialization of maps with potentially different key order.
    #[serde(skip)]
    pub(super) persisted_hash: Option<String>,
    pub(super) current_node: String,
    pub(super) values: HashMap<String, NodeValue>,
    pub(super) trace: Vec<GovernedProgramTraceStep>,
    pub(super) event_step: u32,
    pub(super) decision_calls: u32,
    pub(super) capability_calls: u32,
    pub(super) reason_iterations: HashMap<String, u32>,
    #[serde(default)]
    pub(super) evidence_overlays: HashMap<String, Vec<Value>>,
    #[serde(default)]
    pub(super) evidence_acquisitions: HashMap<String, u32>,
    pub(super) pending_approval: Option<PendingApprovalCheckpoint>,
}

pub(in crate::orchestrator) fn graph_hash(graph: &DecisionGraph) -> String {
    let mut canonical = graph
        .nodes
        .iter()
        .map(|node| {
            format!(
                "{}|{}|{:?}|{:?}|{:?}",
                node.id,
                node.kind.label(),
                node.depends_on,
                node.next,
                node.kind
            )
        })
        .collect::<Vec<_>>();
    canonical.sort();
    format!("{:x}", Sha256::digest(canonical.join("\n").as_bytes()))
}

/// Whether any `Capability`/`AcquireEvidence` node in `graph` names a
/// capability the embedded generated-capability catalog advertises.
/// Resolve actor grants only when the typed graph actually references a
/// generated capability. Resolving actor grants
/// (`generated_read::resolve_actor_grants`) requires real actor
/// credentials and a live HTTP round-trip to the API server, so a graph
/// that never touches a generated capability should not have to pay for
/// (or require) either.
pub(in crate::orchestrator) fn graph_requests_generated_capabilities(
    graph: &DecisionGraph,
) -> Result<bool> {
    let catalog = crate::tools::generated::embedded_catalog()?;
    Ok(graph.nodes.iter().any(|node| match &node.kind {
        DecisionNode::Capability(capability) => catalog.advertises(&capability.capability),
        DecisionNode::AcquireEvidence(acquire) => catalog.advertises(&acquire.capability),
        _ => false,
    }))
}

pub(super) fn step(node: &GraphNode, summary: impl Into<String>) -> GovernedProgramTraceStep {
    GovernedProgramTraceStep {
        node_id: node.id.clone(),
        kind: node.kind.label().to_string(),
        summary: summary.into(),
    }
}

pub(super) fn next_or_complete(node: &GraphNode) -> Result<String> {
    if let Some(next) = &node.next {
        return Ok(next.clone());
    }
    bail!(
        "terminal node '{}' must be Generate, EarlyStop, or have a next successor",
        node.id
    )
}

pub(super) fn outcome(
    stop: GovernedProgramStop,
    final_content: Option<String>,
    values: HashMap<String, NodeValue>,
    trace: Vec<GovernedProgramTraceStep>,
    decision_calls: u32,
    capability_calls: u32,
) -> GovernedProgramOutcome {
    GovernedProgramOutcome {
        stop,
        final_content,
        outputs: values
            .into_iter()
            .map(|(id, value)| (id, value.as_json()))
            .collect(),
        trace,
        decision_calls,
        capability_calls,
        generation_provider: None,
        generation_model: None,
        generation_input_tokens: 0,
        generation_output_tokens: 0,
    }
}
