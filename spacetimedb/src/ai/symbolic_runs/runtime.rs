//! Constrain the two shared runtime writers only for protected report runs.
//! The sole checkpoint is before observation. The sole recorded output is an
//! empty tool acknowledgement after verified native receipt registration.
use super::*;
use crate::ai::{
    capability_execution::{
        ai_capability_execution, AiCapabilityExecution, ClaimAiCapabilityExecutionParams,
        RecordAiCapabilityExecutionResultParams,
    },
    decision_events::{ai_intelligence_event, RecordAiProgramCheckpointParams},
};
use lumiere_policy_core::symbolic::GRAPH_HASH;
use serde_json::Value;
use state::digest;

const PROGRAM: &str = "skill:symbolic_expense_review@1";
const CAPABILITY: &str = "symbolic_expense_read";
const ACK: &str = r#"{"summary":"","data":null,"citations":[],"row_count":null}"#;

fn bounded_state(row: &AiSymbolicRun) -> Value {
    let identity = json!([
        "lumiere.symbolic-expense.binding.v1",
        row.organization_id,
        row.company_id,
        row.owner_identity.to_hex().to_string(),
        row.run_id,
        row.manifest_sha_256,
        row.request_sha_256,
        row.observation,
        row.placement_generation,
        row.authorization_revision,
        row.privacy_revision,
        row.expires_at_unix
    ]);
    json!({"binding": digest(identity.to_string())})
}

pub(super) fn recovery_key(row: &AiSymbolicRun) -> String {
    let args = json!([row.run_id, CAPABILITY, bounded_state(row)]);
    format!("gp03:capability:{}", digest(args.to_string()))
}

fn checkpoint(row: &AiSymbolicRun) -> Value {
    let manifest = json!({
        "bounded_state_hash": digest(bounded_state(row).to_string()),
        "dependency_refs": [],
        "acquired_evidence_hash": digest("{}"),
        "decision_state_hash": digest("{}"),
        "decision_event_cursor": 0
    });
    let summary = json!({"current_node":"observe","completed_nodes":[],"event_step":0});
    json!({
        "schema_version":2, "program_ref":PROGRAM, "graph_hash":GRAPH_HASH,
        "checkpoint_sequence":1, "concurrency_version":1, "parent_checkpoint_hash":null,
        "continuation_manifest":manifest, "continuation_manifest_hash":digest(manifest.to_string()),
        "compaction_summary":summary, "compaction_summary_hash":digest(summary.to_string()),
        "current_node":"observe", "values":{}, "trace":[], "event_step":0, "decision_calls":0,
        "capability_calls":0, "reason_iterations":{}, "evidence_overlays":{},
        "evidence_acquisitions":{}, "pending_approval":null
    })
}

fn authorize(
    ctx: &ReducerContext,
    run_id: u64,
    org: u64,
    company: u64,
    phase: &str,
) -> Result<Option<AiSymbolicRun>, String> {
    let Some(row) = ctx.db.ai_symbolic_run().run_id().find(run_id) else {
        // Fail closed if a protected trace lost its private row.
        if ctx
            .db
            .ai_agent_run()
            .id()
            .find(run_id)
            .is_some_and(|run| crate::ai::skills::symbolic_run_key(&run.run_key))
        {
            return Err(DENIED.into());
        }
        return Ok(None);
    };
    writer(ctx, org)?;
    if row.organization_id != org || row.company_id != company || row.state != phase {
        return Err(DENIED.into());
    }
    reauthorize(ctx, &row)?;
    native_run(ctx, &row)?;
    Ok(Some(row))
}

pub(super) fn is_reserved_checkpoint(program_ref: &str, graph_hash: &str) -> bool {
    program_ref == PROGRAM || graph_hash == GRAPH_HASH
}

pub(super) fn is_reserved_capability(capability: &str) -> bool {
    capability == CAPABILITY
}

// The gateway serializes a struct, so key order differs from serde_json::Value.
// Equal size and shape of this ASCII-only compact object exclude hidden extra
// fields, duplicate keys and escape sequences.
pub(super) fn matches_checkpoint(row: &AiSymbolicRun, value: &Value, bytes: usize) -> bool {
    let expected = checkpoint(row);
    value == &expected && bytes == expected.to_string().len()
}

pub(in crate::ai) fn allow_checkpoint(
    ctx: &ReducerContext,
    run: &AiAgentRun,
    params: &RecordAiProgramCheckpointParams,
    value: &Value,
) -> Result<(), String> {
    let Some(row) = authorize(
        ctx,
        run.id,
        run.organization_id,
        run.company_id,
        "confirmed",
    )?
    else {
        if is_reserved_checkpoint(&params.program_ref, &params.graph_hash) {
            return Err(DENIED.into());
        }
        return Ok(());
    };
    if params.status != "running"
        || params.program_ref != PROGRAM
        || params.graph_hash != GRAPH_HASH
        || !matches_checkpoint(&row, value, params.checkpoint_json.len())
    {
        return Err(DENIED.into());
    }
    Ok(())
}

pub(in crate::ai) fn allow_claim(
    ctx: &ReducerContext,
    org: u64,
    params: &ClaimAiCapabilityExecutionParams,
) -> Result<(), String> {
    let Some(row) = authorize(ctx, params.run_id, org, params.company_id, "confirmed")? else {
        if is_reserved_capability(&params.capability) {
            return Err(DENIED.into());
        }
        return Ok(());
    };
    if params.capability != CAPABILITY
        || params.recovery_key != recovery_key(&row)
        || !ctx
            .db
            .ai_intelligence_event()
            .ai_intelligence_event_by_run()
            .filter(row.run_id)
            .any(|event| {
                event.organization_id == org
                    && event.company_id == row.company_id
                    && event.event_kind == "program_checkpoint"
                    && event.outcome_kind == "running"
                    && event.shadow_profile_ref.as_deref() == Some(PROGRAM)
                    && event.request_hash == digest(&event.output_json)
                    && serde_json::from_str::<Value>(&event.output_json).is_ok_and(|value| {
                        matches_checkpoint(&row, &value, event.output_json.len())
                    })
            })
    {
        return Err(DENIED.into());
    }
    Ok(())
}

pub(super) fn require_claim(ctx: &ReducerContext, row: &AiSymbolicRun) -> Result<(), String> {
    let key = recovery_key(row);
    let valid = ctx
        .db
        .ai_capability_execution()
        .ai_capability_execution_by_key()
        .filter((&row.organization_id, &key))
        .any(|claim| {
            claim.company_id == row.company_id
                && claim.run_id == row.run_id
                && claim.claimed_by == ctx.sender()
                && claim.status == "claimed"
                && claim.capability == CAPABILITY
        });
    if !valid {
        return Err(DENIED.into());
    }
    Ok(())
}

pub(super) fn valid_ack(params: &RecordAiCapabilityExecutionResultParams) -> bool {
    params.status == "succeeded"
        && params.output_json.as_deref() == Some(ACK)
        && params.output_hash.as_ref() == Some(&digest(ACK))
        && params.failure_reason.is_none()
}

pub(in crate::ai) fn allow_outcome(
    ctx: &ReducerContext,
    execution: &AiCapabilityExecution,
    params: &RecordAiCapabilityExecutionResultParams,
) -> Result<(), String> {
    let Some(row) = authorize(
        ctx,
        execution.run_id,
        execution.organization_id,
        execution.company_id,
        "completed",
    )?
    else {
        if is_reserved_capability(&execution.capability) {
            return Err(DENIED.into());
        }
        return Ok(());
    };
    if execution.claimed_by != ctx.sender()
        || execution.capability != CAPABILITY
        || params.recovery_key != recovery_key(&row)
        || !valid_ack(params)
    {
        return Err(DENIED.into());
    }
    Ok(())
}
