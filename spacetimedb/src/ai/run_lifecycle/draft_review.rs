//! Single-stage generation surfaces end at the reviewed native effects.
//! Multi-step programs still resume through the governed graph executor.
use super::{
    ai_agent_run, ai_run_effect, ai_run_lifecycle_event, ai_run_lifecycle_state, ai_run_question,
    approval, command_hash, effect_blocks_resume, load_run, mutate_state, AiAgentRun,
};
use crate::ai::action_drafts::{ai_action_draft, ai_action_draft_request, AiActionDraft};
use crate::workflow::authorization::{require_actor_permission, require_workflow_company_access};
use serde_json::{json, Value};
use spacetimedb::{Identity, ReducerContext};
use std::collections::BTreeMap;

pub(in crate::ai) fn managed(run: &AiAgentRun) -> bool {
    serde_json::from_str::<Value>(&run.inputs_json)
        .is_ok_and(|v| v["approval_workflow"] == "draft_review_v1")
}

pub(in crate::ai) fn require_proposer(
    ctx: &ReducerContext,
    run: &AiAgentRun,
) -> Result<(), String> {
    if !managed(run) {
        return Ok(());
    }
    let raw = run.triggered_by_hex.trim();
    let actor = Identity::from_hex(raw.trim_start_matches("0x").trim_start_matches("0X"))
        .map_err(|_| "invalid run owner")?;
    if ctx.sender() != actor {
        return Err("only the user who requested this run may submit its drafts".into());
    }
    require_workflow_company_access(ctx, run.organization_id, run.company_id, actor)?;
    Ok(())
}

pub(in crate::ai) struct Batch {
    pub size: usize,
    pub steps: u32,
    pub tokens: u32,
}

pub(in crate::ai) fn batch(
    run: &AiAgentRun,
    metadata: Option<&str>,
) -> Result<Option<Batch>, String> {
    if !managed(run) {
        return Ok(None);
    }
    let data: Value = serde_json::from_str(metadata.ok_or("missing draft review metadata")?)
        .map_err(|_| "invalid draft review metadata")?;
    if data["run_id"].as_u64() != Some(run.id) {
        return Err("draft review run mismatch".into());
    }
    let size = data["review_batch_size"]
        .as_u64()
        .filter(|n| *n > run.action_draft_ids.len() as u64)
        .ok_or("invalid draft review batch size")?;
    Ok(Some(Batch {
        size: size as usize,
        steps: u32::try_from(data["step_count"].as_u64().unwrap_or(1))
            .map_err(|_| "invalid step count")?,
        tokens: u32::try_from(data["tokens_used"].as_u64().unwrap_or(0))
            .map_err(|_| "invalid token count")?,
    }))
}

/// Metadata only locates a candidate. Authority comes from the immutable
/// request row and the exact run-owned set, never from a saved card.
fn owner(ctx: &ReducerContext, draft: &AiActionDraft) -> Result<Option<AiAgentRun>, String> {
    let Some(id) = draft
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|m| m["run_id"].as_u64())
    else {
        return Ok(None);
    };
    let linked = ctx
        .db
        .ai_action_draft_request()
        .ai_action_draft_request_by_run()
        .filter(&id)
        .any(|link| {
            link.draft_id == draft.id
                && link.company_id == draft.company_id
                && link.organization_id == draft.organization_id
        });
    if !linked {
        return Ok(None);
    }
    let run = load_run(ctx, draft.organization_id, draft.company_id, id)?;
    if !managed(&run) {
        return Ok(None);
    }
    if !run.action_draft_ids.contains(&draft.id) {
        return Err("draft missing from review run".into());
    }
    Ok(Some(run))
}

pub(in crate::ai) fn require_editable(
    ctx: &ReducerContext,
    draft: &AiActionDraft,
) -> Result<(), String> {
    if owner(ctx, draft)?.is_some() {
        return Err("reject this proposal and submit a new draft to change reviewed fields".into());
    }
    Ok(())
}

pub(in crate::ai) fn require_review(
    ctx: &ReducerContext,
    draft: &AiActionDraft,
) -> Result<(), String> {
    let Some(run) = owner(ctx, draft)? else {
        return Ok(());
    };
    require_workflow_company_access(ctx, run.organization_id, run.company_id, ctx.sender())?;
    require_workflow_company_access(ctx, run.organization_id, run.company_id, draft.proposed_by)?;
    require_actor_permission(
        ctx,
        run.organization_id,
        draft.proposed_by,
        "ai_action_draft",
        "create",
    )?;
    let resource = match draft.reducer_name.as_str() {
        "create_sale_order" => "sale_order",
        "create_purchase_order" => "purchase_order",
        "create_task" => "project_task",
        _ => return Err("unknown review action".into()),
    };
    require_actor_permission(
        ctx,
        run.organization_id,
        draft.proposed_by,
        resource,
        "create",
    )?;
    let state = ctx
        .db
        .ai_run_lifecycle_state()
        .run_id()
        .find(run.id)
        .ok_or("missing review state")?;
    if run.status != "awaiting_approval"
        || run.completed_at.is_some()
        || state.state != "waiting_approval"
        || state.requires_revalidation
        || state.organization_id != run.organization_id
        || state.company_id != run.company_id
        || !ctx
            .db
            .ai_run_lifecycle_event()
            .ai_run_lifecycle_event_by_run()
            .filter(&run.id)
            .any(|e| {
                e.event_kind == "runtime_wait"
                    && e.to_version == state.concurrency_version
                    && e.checkpoint_hash == state.checkpoint_hash
                    && e.cursor == state.cursor
            })
        || ctx
            .db
            .ai_run_effect()
            .ai_run_effect_by_run()
            .filter(&run.id)
            .any(|e| effect_blocks_resume(&e.status))
        || ctx
            .db
            .ai_run_question()
            .ai_run_question_by_run()
            .filter(&run.id)
            .any(|q| q.required && q.status == "open")
    {
        return Err("draft has no current, reconciled approval wait".into());
    }
    Ok(())
}

/// The decision, native write, receipt and terminal transition share one
/// transaction. A lost response requires only a read of the original draft.
pub(in crate::ai) fn settle(ctx: &ReducerContext, draft: &AiActionDraft) -> Result<(), String> {
    let Some(run) = owner(ctx, draft)? else {
        return Ok(());
    };
    // If generation stopped between writes, no approval was ever possible.
    // Close the orphaned run once every saved request has expired.
    let incomplete =
        matches!(run.status.as_str(), "pending" | "running") && run.completed_at.is_none();
    if run.status != "awaiting_approval" && !incomplete {
        return Ok(());
    }
    let mut records = BTreeMap::new();
    let mut declined = BTreeMap::new();
    for id in &run.action_draft_ids {
        let row = ctx
            .db
            .ai_action_draft()
            .id()
            .find(id)
            .filter(|row| {
                row.organization_id == run.organization_id && row.company_id == run.company_id
            })
            .ok_or("missing draft in review batch")?;
        match row.status.as_str() {
            "pending" => return Ok(()),
            "approved" if row.executed_at.is_some() && row.execution_error.is_none() => {
                let record = row
                    .execution_record_id
                    .filter(|id| *id != 0)
                    .ok_or("missing native receipt")?;
                records.insert(row.id, record);
            }
            "rejected" | "expired" => {
                declined.insert(row.id, row.status);
            }
            _ => return Err("unresolved draft outcome".into()),
        }
    }
    let mut state = ctx
        .db
        .ai_run_lifecycle_state()
        .run_id()
        .find(run.id)
        .ok_or("missing review state")?;
    if incomplete && (!records.is_empty() || declined.is_empty() || state.state != run.status) {
        return Err("incomplete review has unexpected effects or lifecycle".into());
    }
    if (!incomplete && state.state != "waiting_approval")
        || state.organization_id != run.organization_id
        || state.company_id != run.company_id
    {
        return Err("review lifecycle mismatch".into());
    }
    let (status, receipt) = if declined.is_empty() {
        (
            "completed",
            approval::verified_execution(ctx, &run, &state)?,
        )
    } else {
        (
            "cancelled",
            json!({"draft_execution_records":records,"declined":declined}).to_string(),
        )
    };
    mutate_state(
        ctx,
        &mut state,
        "draft-review-result",
        "draft_review_result",
        command_hash(status, &receipt),
        Some(receipt.clone()),
        |s| {
            s.state = status.into();
            Ok(())
        },
    )?;
    ctx.db.ai_agent_run().id().update(AiAgentRun {
        status: status.into(),
        completed_at: Some(ctx.timestamp),
        write_date: ctx.timestamp,
        summary: Some(format!(
            "Draft review finished. {} executed, {} rejected or expired.",
            records.len(),
            declined.len()
        )),
        artifacts_json: Some(receipt),
        ..run
    });
    Ok(())
}
