use std::collections::HashMap;

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use stdb_client::{ReducerCall, StdbClient};

use super::super::decision_graph::DecisionGraph;
use super::types::{
    graph_hash, CompactionSummary, ContinuationManifest, GovernedProgramCheckpoint,
    GovernedProgramContext, NodeValue,
};

#[async_trait]
pub(crate) trait ProgramCheckpointStore: Send + Sync {
    async fn load(
        &self,
        context: &GovernedProgramContext,
        graph_hash: &str,
    ) -> Result<Option<GovernedProgramCheckpoint>>;

    async fn save(
        &self,
        context: &GovernedProgramContext,
        checkpoint: &GovernedProgramCheckpoint,
        status: &str,
    ) -> Result<()>;
}

pub(crate) struct StdbProgramCheckpointStore<'a> {
    pub writer: &'a StdbClient,
    pub reader: &'a StdbClient,
}

fn latest_row_by_id(rows: Vec<Value>) -> Option<Value> {
    rows.into_iter().max_by_key(|row| {
        row.get("id")
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok()))
            .unwrap_or_default()
    })
}

pub(super) fn latest_checkpoint_row(rows: Vec<Value>, program_ref: &str) -> Option<Value> {
    latest_row_by_id(
        rows.into_iter()
            .filter(|row| {
                row.get("shadowProfileRef")
                    .or_else(|| row.get("shadow_profile_ref"))
                    .and_then(Value::as_str)
                    == Some(program_ref)
            })
            .collect(),
    )
}

impl StdbProgramCheckpointStore<'_> {
    /// Verify the latest continuation against the current graph, bounded
    /// inputs and freshly authorized dependency snapshot before a waiting run
    /// is transitioned back to `running`.
    pub(in crate::orchestrator) async fn validate_resume(
        &self,
        context: &GovernedProgramContext,
        graph: &DecisionGraph,
    ) -> Result<()> {
        self.load(context, &graph_hash(graph))
            .await?
            .context("resumable governed-program checkpoint was not found")?;
        Ok(())
    }
}

#[async_trait]
impl ProgramCheckpointStore for StdbProgramCheckpointStore<'_> {
    async fn load(
        &self,
        context: &GovernedProgramContext,
        graph_hash: &str,
    ) -> Result<Option<GovernedProgramCheckpoint>> {
        let rows = self
            .reader
            .query_sql(&format!(
                "SELECT * FROM ai_intelligence_event WHERE organization_id = {}                  AND run_id = {} AND event_kind = 'program_checkpoint'",
                context.organization_id, context.run_id
            ))
            .await
            .context("load governed program checkpoint")?;
        let Some(row) = latest_checkpoint_row(rows, &context.program_ref) else {
            return Ok(None);
        };
        let stored_graph_hash = row
            .get("model")
            .and_then(Value::as_str)
            .context("checkpoint graph hash missing")?;
        if stored_graph_hash != graph_hash {
            bail!(
                "governed program checkpoint graph hash mismatch: stored {stored_graph_hash}, current {graph_hash}"
            );
        }
        let raw = row
            .get("outputJson")
            .or_else(|| row.get("output_json"))
            .and_then(Value::as_str)
            .context("checkpoint output_json missing")?;
        let mut checkpoint: GovernedProgramCheckpoint =
            serde_json::from_str(raw).context("decode governed program checkpoint")?;
        let stored_checkpoint_hash = row
            .get("requestHash")
            .or_else(|| row.get("request_hash"))
            .and_then(Value::as_str)
            .context("checkpoint hash missing")?;
        let actual_checkpoint_hash = format!("{:x}", Sha256::digest(raw.as_bytes()));
        if stored_checkpoint_hash != actual_checkpoint_hash {
            bail!("governed program checkpoint payload hash mismatch");
        }
        checkpoint.persisted_hash = Some(stored_checkpoint_hash.to_string());
        if checkpoint.schema_version != 2
            || checkpoint.program_ref != context.program_ref
            || checkpoint.graph_hash != graph_hash
        {
            bail!("governed program checkpoint identity is invalid");
        }
        checkpoint.validate_continuation(context)?;
        Ok(Some(checkpoint))
    }

    async fn save(
        &self,
        context: &GovernedProgramContext,
        checkpoint: &GovernedProgramCheckpoint,
        status: &str,
    ) -> Result<()> {
        let mut checkpoint = checkpoint.clone();
        let previous = self.load(context, &checkpoint.graph_hash).await?;
        checkpoint.prepare_for_save(context, previous.as_ref())?;
        let checkpoint_json =
            serde_json::to_string(&checkpoint).context("serialize governed program checkpoint")?;
        let checkpoint_hash = format!("{:x}", Sha256::digest(checkpoint_json.as_bytes()));
        self.writer
            .call_reducer(ReducerCall::from_name(
                "record_ai_program_checkpoint",
                json!([
                    context.organization_id,
                    context.company_id,
                    context.run_id,
                    {
                        "program_ref": context.program_ref,
                        "graph_hash": checkpoint.graph_hash,
                        "checkpoint_hash": checkpoint_hash,
                        "checkpoint_json": checkpoint_json,
                        "status": status,
                    }
                ]),
            ))
            .await
            .context("persist governed program checkpoint")
    }
}

impl GovernedProgramCheckpoint {
    pub(super) fn prepare_for_save(
        &mut self,
        context: &GovernedProgramContext,
        previous: Option<&Self>,
    ) -> Result<()> {
        self.checkpoint_sequence =
            previous.map_or(1, |value| value.checkpoint_sequence.saturating_add(1));
        self.concurrency_version = self.checkpoint_sequence;
        self.parent_checkpoint_hash = previous.and_then(|value| value.persisted_hash.clone());
        self.continuation_manifest = continuation_manifest(
            context,
            self.event_step,
            &self.values,
            &self.evidence_overlays,
        )?;
        self.continuation_manifest_hash = hash_json(&self.continuation_manifest)?;
        self.compaction_summary = compaction_summary(self);
        self.compaction_summary_hash = hash_json(&self.compaction_summary)?;
        Ok(())
    }

    pub(super) fn validate_continuation(&self, context: &GovernedProgramContext) -> Result<()> {
        if self.checkpoint_sequence == 0
            || self.concurrency_version != self.checkpoint_sequence
            || self.continuation_manifest.decision_event_cursor != self.event_step
            || (self.checkpoint_sequence == 1 && self.parent_checkpoint_hash.is_some())
            || (self.checkpoint_sequence > 1 && self.parent_checkpoint_hash.is_none())
        {
            bail!("governed program checkpoint cursor/concurrency lineage is invalid");
        }
        let expected_manifest = continuation_manifest(
            context,
            self.event_step,
            &self.values,
            &self.evidence_overlays,
        )?;
        if self.continuation_manifest != expected_manifest
            || self.continuation_manifest_hash != hash_json(&expected_manifest)?
        {
            bail!("governed program continuation dependencies changed or were revoked");
        }
        let expected_summary = compaction_summary(self);
        if self.compaction_summary != expected_summary
            || self.compaction_summary_hash != hash_json(&expected_summary)?
        {
            bail!("governed program compaction summary does not match persisted state");
        }
        Ok(())
    }
}

pub(super) fn continuation_manifest(
    context: &GovernedProgramContext,
    decision_event_cursor: u32,
    values: &HashMap<String, NodeValue>,
    evidence_overlays: &HashMap<String, Vec<Value>>,
) -> Result<ContinuationManifest> {
    let mut dependency_refs = context
        .evidence
        .iter()
        .map(|evidence| format!("{}:{}", evidence.kind, evidence.id))
        .collect::<Vec<_>>();
    dependency_refs.sort();
    dependency_refs.dedup();
    let decision_state = values
        .iter()
        .filter_map(|(node_id, value)| match value {
            NodeValue::Decision(_) => Some((node_id.clone(), value.as_json())),
            _ => None,
        })
        .collect::<serde_json::Map<_, _>>();
    Ok(ContinuationManifest {
        bounded_state_hash: hash_json(&context.bounded_state)?,
        dependency_refs,
        acquired_evidence_hash: hash_json(evidence_overlays)?,
        decision_state_hash: hash_json(&decision_state)?,
        decision_event_cursor,
    })
}

pub(super) fn compaction_summary(checkpoint: &GovernedProgramCheckpoint) -> CompactionSummary {
    let mut completed_nodes = checkpoint.values.keys().cloned().collect::<Vec<_>>();
    completed_nodes.sort();
    CompactionSummary {
        current_node: checkpoint.current_node.clone(),
        completed_nodes,
        event_step: checkpoint.event_step,
    }
}

pub(super) fn hash_json(value: &impl Serialize) -> Result<String> {
    let canonical = serde_json::to_value(value).context("serialize checkpoint lineage value")?;
    let bytes = serde_json::to_vec(&canonical).context("encode checkpoint lineage value")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
