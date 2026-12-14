//! Keep the runtime wait and its checked continuation in the same transaction.
//! The private wait event binds proposals, never a caller-supplied "approved" flag.

use super::{
    ai_run_lifecycle_event, ai_run_lifecycle_state, command_hash, ensure_new_event, event_key,
    lifecycle_state_for_run_status, mutate_state, AiAgentRun, AiRunLifecycleState,
};
use crate::ai::action_drafts::{ai_action_draft, ai_action_draft_request, AiActionDraft};
use spacetimedb::ReducerContext;
use std::collections::BTreeMap;

const WAIT: &str = "runtime_wait";

fn approval_key(binding: &str) -> String {
    format!("runtime-approval:{binding}")
}

pub(in crate::ai) fn record_runtime_wait(
    ctx: &ReducerContext,
    run: &AiAgentRun,
    status: &str,
) -> Result<(), String> {
    let Some(mut state) = ctx.db.ai_run_lifecycle_state().run_id().find(run.id) else {
        // Old, non-governed runs do not have a checked continuation.
        return if status == "awaiting_approval" || run.status == "awaiting_approval" {
            Err("approval requires a checked run lifecycle".into())
        } else {
            Ok(())
        };
    };
    if status == "running" {
        return Err("use checked resume for a governed run".into());
    }
    if state.organization_id != run.organization_id
        || state.company_id != run.company_id
        || state.state != run.status
    {
        return Err("runtime wait does not match the current lifecycle".into());
    }
    let (key, hash) = if status == "awaiting_approval" {
        let (binding, _) = approval_binding(ctx, run, false)?;
        // A later wait needs a fresh proposal. Replaying a prior approval
        // cannot authorize a second pause, even at a newer checkpoint.
        let key = approval_key(&binding);
        ensure_new_event(ctx, &event_key(run.organization_id, run.id, &key))?;
        (key, binding)
    } else {
        (
            format!("runtime-wait:{}", state.concurrency_version),
            command_hash(WAIT, &status),
        )
    };
    mutate_state(ctx, &mut state, &key, WAIT, hash, None, |next| {
        next.state = lifecycle_state_for_run_status(status).into();
        Ok(())
    })
}

fn executed_record(draft: &AiActionDraft) -> Result<u64, String> {
    if draft.status != "approved"
        || draft.reviewed_by.is_none()
        || draft.reviewed_at.is_none()
        || draft.executed_at.is_none()
        || draft.execution_error.is_some()
        || (draft.elevated && draft.reviewed_by == Some(draft.proposed_by))
    {
        return Err("approval has no successful reviewed execution".into());
    }
    draft
        .execution_record_id
        .filter(|id| *id != 0)
        .ok_or_else(|| "approval execution record is missing".into())
}

// The immutable request link identifies the original proposal. Also bind the
// editable draft fields at the wait so later edits cannot authorize that wait.
fn approval_binding(
    ctx: &ReducerContext,
    run: &AiAgentRun,
    verify_execution: bool,
) -> Result<(String, BTreeMap<u64, u64>), String> {
    let mut proposals = BTreeMap::new();
    let mut records = BTreeMap::new();
    for link in ctx
        .db
        .ai_action_draft_request()
        .ai_action_draft_request_by_run()
        .filter(&run.id)
    {
        if link.organization_id != run.organization_id || link.company_id != run.company_id {
            return Err("approval request does not belong to this run".into());
        }
        let draft = ctx
            .db
            .ai_action_draft()
            .id()
            .find(link.draft_id)
            .filter(|row| {
                row.organization_id == run.organization_id && row.company_id == run.company_id
            })
            .ok_or("approval draft is missing from this company")?;
        if verify_execution {
            records.insert(draft.id, executed_record(&draft)?);
        }
        let binding = command_hash(
            "draft",
            &(
                link.request_key,
                link.creation_payload_hash,
                draft.reducer_name,
                draft.params_json,
                draft.summary,
                draft.elevated,
            ),
        );
        if proposals.insert(draft.id, binding).is_some() {
            return Err("approval draft has multiple request links".into());
        }
    }
    if proposals.is_empty()
        || proposals.len() != run.action_draft_ids.len()
        || run
            .action_draft_ids
            .iter()
            .any(|id| !proposals.contains_key(id))
    {
        return Err("approval wait requires all run-correlated drafts".into());
    }
    Ok((
        command_hash(
            WAIT,
            &(run.organization_id, run.company_id, run.id, proposals),
        ),
        records,
    ))
}

pub(super) fn verified_execution(
    ctx: &ReducerContext,
    run: &AiAgentRun,
    state: &AiRunLifecycleState,
) -> Result<String, String> {
    let (binding, records) = approval_binding(ctx, run, true)?;
    let key = event_key(run.organization_id, run.id, &approval_key(&binding));
    let matches = ctx
        .db
        .ai_run_lifecycle_event()
        .ai_run_lifecycle_event_by_key()
        .filter(&key)
        .any(|event| {
            event.organization_id == run.organization_id
                && event.company_id == run.company_id
                && event.run_id == run.id
                && event.event_kind == WAIT
                && event.to_version == state.concurrency_version
                && event.request_hash == binding
        });
    if !matches {
        return Err("approval execution does not match the saved wait".into());
    }
    Ok(serde_json::json!({"draft_execution_records":records}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use spacetimedb::{Identity, Timestamp};

    #[test]
    fn a_reviewed_execution_requires_a_real_record_and_distinct_elevated_reviewer() {
        let now = Timestamp::from_micros_since_unix_epoch(42);
        let mut draft = AiActionDraft {
            id: 8,
            organization_id: 1,
            company_id: 2,
            status: "approved".into(),
            reducer_name: "create_task".into(),
            params_json: "{}".into(),
            summary: "Task".into(),
            confidence: 1.,
            elevated: true,
            warnings_json: None,
            source_query: None,
            ui_context_json: None,
            proposed_by: Identity::from_byte_array([1; 32]),
            reviewed_by: Some(Identity::from_byte_array([2; 32])),
            reviewed_at: Some(now),
            reject_reason: None,
            executed_at: Some(now),
            execution_error: None,
            execution_record_id: Some(7),
            expires_at: None,
            create_date: now,
            write_date: now,
            metadata: None,
        };
        assert_eq!(executed_record(&draft), Ok(7));
        for status in ["pending", "failed", "expired", "rejected"] {
            draft.status = status.into();
            assert!(executed_record(&draft).is_err());
        }
        draft.status = "approved".into();
        draft.execution_record_id = None;
        assert!(executed_record(&draft).is_err());
        draft.execution_record_id = Some(7);
        draft.executed_at = None;
        assert!(executed_record(&draft).is_err());
        draft.executed_at = Some(now);
        draft.execution_error = Some("unsettled".into());
        assert!(executed_record(&draft).is_err());
        draft.execution_error = None;
        draft.reviewed_by = Some(draft.proposed_by);
        assert!(executed_record(&draft).is_err());
    }
}
