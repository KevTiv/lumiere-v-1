//! Continue a published visual workflow through decisions and structured
//! fan-out. A wait is materialized in the same transaction as its active token.
//! Siblings retain their original assignment and deadline across completions.

use super::*;
use crate::core::permissions::role;
use crate::helpers::{write_audit_log_v2, AuditLogParams};
use crate::workflow::approvals::{
    append_event, workflow_human_task, WorkflowHumanTask, WorkflowHumanTaskCommandKind,
    WorkflowHumanTaskStatus,
};
use crate::workflow::delivery::{
    cancel_workflow_timer_internal, create_workflow_timer_internal, workflow_timer,
    CancelWorkflowTimerParams, CreateWorkflowTimerParams, FireWorkflowTimerParams, WorkflowTimer,
    WorkflowTimerStatus,
};
use crate::workflow::designer::{self, WorkflowDesign, WorkflowDesignStep};

fn execution_design(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
) -> Result<Option<WorkflowDesign>, String> {
    let Some(version) = ctx
        .db
        .workflow_version()
        .id()
        .find(&instance.workflow_version_id)
    else {
        return Ok(None);
    };
    Ok(designer::design(&version)?.filter(|d| d.purchase_gate.is_none()))
}

pub(super) fn is_designed(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
) -> Result<bool, String> {
    Ok(execution_design(ctx, instance)?.is_some())
}

pub(in crate::workflow) fn resume(
    ctx: &ReducerContext,
    mut instance: WorkflowInstance,
    command_key: &str,
    input_hash: &str,
) -> Result<WorkflowInstance, String> {
    let Some(design) = execution_design(ctx, &instance)? else {
        return Ok(instance);
    };
    for _ in 0..MAX_TRANSITIONS_PER_COMMAND {
        if instance.state != WorkflowInstanceState::Active {
            return Ok(instance);
        }
        let mut transition = None;
        for token in ctx
            .db
            .workflow_token()
            .workflow_token_by_instance()
            .filter(&instance.id)
            .filter(|t| t.state == WorkflowTokenState::Active)
        {
            let node = ctx
                .db
                .workflow_node()
                .id()
                .find(&token.node_id)
                .ok_or("missing designer node")?;
            match node.kind {
                WorkflowNodeKind::Start | WorkflowNodeKind::Join => {
                    let edge = ctx
                        .db
                        .workflow_edge()
                        .workflow_edge_by_from()
                        .filter(&token.node_key)
                        .find(|e| e.workflow_version_id == instance.workflow_version_id)
                        .ok_or("missing incoming transition to parallel tasks")?;
                    transition = Some((token, edge.id, None));
                }
                WorkflowNodeKind::Decision => {
                    let (edge, result) = designer::choose_transition(ctx, &instance, &token)?;
                    transition = Some((token, edge, Some(result)));
                }
                WorkflowNodeKind::HumanTask => {
                    if ctx
                        .db
                        .workflow_human_task()
                        .human_task_by_token()
                        .filter(&token.id)
                        .next()
                        .is_none()
                    {
                        designer::enter_wait(ctx, &instance, &token)?;
                        let step = task_step(&design, &token.node_key)?;
                        if step.escalate_after_minutes != 0 {
                            start_escalation(ctx, &instance, &token, step)?;
                        }
                    }
                }
                _ => designer::enter_wait(ctx, &instance, &token)?,
            }
        }
        let Some((token, edge_id, result)) = transition else {
            return Ok(instance);
        };
        if instance.active_token_count != 1 {
            return Err("finish all parallel assignments before advancing".into());
        }
        instance = apply_runtime_event(
            ctx,
            &instance,
            RuntimeEventContext {
                command_kind: WorkflowCommandKind::Branch,
                expected_instance_revision: instance.revision,
                idempotency_key: command_key.to_owned(),
                input_hash: input_hash.to_owned(),
                action_key: None,
                condition_result: result,
                authorization_outcome: WorkflowAuthorizationOutcome::NotApplicable,
                acting_for: None,
                matched_role_id: None,
                delegation_id: None,
                domain_receipt: None,
                reason: None,
                correlation_id: instance.correlation_id.clone(),
                causation_id: instance.causation_id.clone(),
                condition_snapshot: None,
            },
            RuntimeMutation::Transitions(vec![RuntimeTransition {
                token_id: token.id,
                expected_token_revision: token.revision,
                edge_id,
            }]),
        )?;
    }
    Err("workflow exceeded the automatic transition limit".into())
}

fn task_step<'a>(design: &'a WorkflowDesign, node: &str) -> Result<&'a WorkflowDesignStep, String> {
    let key = node.split_once(":role:").map_or(node, |(key, _)| key);
    design
        .steps
        .iter()
        .find(|step| step.key == key)
        .ok_or_else(|| "missing designer task policy".into())
}

fn escalation_key(instance_id: u64, token_id: u64) -> String {
    format!("design-escalation:{instance_id}:{token_id}")
}

/// No outgoing edge can represent escalation. In particular a due timer must
/// never traverse the task's approval or completion edge.
pub(in crate::workflow) fn require_escalation_key(
    instance: &WorkflowInstance,
    token_id: u64,
    key: &str,
) -> Result<(), String> {
    if key != escalation_key(instance.id, token_id) {
        return Err("timer without a transition must be a scoped escalation".into());
    }
    Ok(())
}

fn start_escalation(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
    token: &WorkflowToken,
    step: &WorkflowDesignStep,
) -> Result<(), String> {
    let due = ctx
        .timestamp
        .to_micros_since_unix_epoch()
        .checked_add(i64::from(step.escalate_after_minutes) * 60_000_000)
        .ok_or("escalation deadline out of range")?;
    create_workflow_timer_internal(
        ctx,
        instance.organization_id,
        CreateWorkflowTimerParams {
            company_id: instance.company_id,
            instance_id: instance.id,
            token_id: token.id,
            expected_token_revision: token.revision,
            edge_id: 0,
            due_at: Timestamp::from_micros_since_unix_epoch(due),
            semantic_key: escalation_key(instance.id, token.id),
            correlation_id: instance.correlation_id.clone(),
            causation_id: instance.causation_id.clone(),
        },
    )?;
    Ok(())
}

pub(in crate::workflow) fn cancel_escalation(
    ctx: &ReducerContext,
    task: &WorkflowHumanTask,
) -> Result<(), String> {
    let key = escalation_key(task.workflow_instance_id, task.token_id);
    if let Some(timer) = ctx
        .db
        .workflow_timer()
        .workflow_timer_by_instance()
        .filter(&task.workflow_instance_id)
        .find(|t| t.semantic_key == key && t.status == WorkflowTimerStatus::Pending)
    {
        cancel_workflow_timer_internal(
            ctx,
            task.organization_id,
            CancelWorkflowTimerParams {
                company_id: task.company_id,
                timer_id: timer.id,
                expected_timer_revision: timer.revision,
                idempotency_key: format!("close:{key}"),
                reason: "human task no longer pending".into(),
            },
        )?;
    }
    Ok(())
}

pub(in crate::workflow) fn escalate(
    ctx: &ReducerContext,
    instance: WorkflowInstance,
    timer: &WorkflowTimer,
    params: &FireWorkflowTimerParams,
    input_hash: &str,
) -> Result<WorkflowInstance, String> {
    require_escalation_key(&instance, timer.token_id, &timer.semantic_key)?;
    let design = execution_design(ctx, &instance)?.ok_or("missing escalation design")?;
    let task = ctx
        .db
        .workflow_human_task()
        .human_task_by_token()
        .filter(&timer.token_id)
        .find(|t| {
            t.workflow_instance_id == instance.id
                && t.organization_id == instance.organization_id
                && t.company_id == instance.company_id
                && t.workflow_version_id == instance.workflow_version_id
                && t.guarded_action.is_none()
                && matches!(
                    t.status,
                    WorkflowHumanTaskStatus::Open | WorkflowHumanTaskStatus::Claimed
                )
        })
        .ok_or("escalation requires an open assignment")?;
    let step = task_step(&design, &task.node_key)?;
    if step.escalate_after_minutes == 0
        || !ctx
            .db
            .role()
            .id()
            .find(&step.escalation_role_id)
            .is_some_and(|role| role.organization_id == instance.organization_id && role.is_active)
    {
        return Err("escalation requires an active role in this organization".into());
    }
    let mut candidates = task.candidate_role_ids.clone();
    candidates.push(step.escalation_role_id);
    candidates.sort_unstable();
    candidates.dedup();
    let updated = ctx.db.workflow_human_task().id().update(WorkflowHumanTask {
        candidate_role_ids: candidates,
        // A prior claim would otherwise block the escalation role.
        claimed_by: None,
        claimed_at: None,
        acting_for: None,
        status: WorkflowHumanTaskStatus::Open,
        updated_at: ctx.timestamp,
        revision: task
            .revision
            .checked_add(1)
            .ok_or("escalation revision overflow")?,
        ..task.clone()
    });
    let reason = format!("Escalated to role #{}", step.escalation_role_id);
    append_event(
        ctx,
        &updated,
        WorkflowHumanTaskCommandKind::Comment,
        Some(task.status),
        updated.status.clone(),
        None,
        ctx.sender(),
        None,
        None,
        None,
        task.revision,
        updated.revision,
        &params.idempotency_key,
        input_hash,
        Some(reason.clone()),
        None,
        &params.correlation_id,
    );
    let revision = instance
        .revision
        .checked_add(1)
        .ok_or("workflow instance revision overflow")?;
    let token = ctx
        .db
        .workflow_token()
        .id()
        .find(&task.token_id)
        .ok_or("escalation token missing")?;
    record_event(
        ctx,
        &instance,
        Some(&token),
        Some(&token),
        WorkflowCommandKind::Timer,
        Some(instance.state.clone()),
        instance.state.clone(),
        Some(token.state.clone()),
        Some(token.state.clone()),
        instance.revision,
        revision,
        &params.idempotency_key,
        input_hash,
        None,
        None,
        WorkflowAuthorizationOutcome::Allowed,
        None,
        None,
        None,
        None,
        Some(&reason),
        &params.correlation_id,
        params.causation_id.as_deref(),
    );
    write_audit_log_v2(ctx, instance.organization_id, AuditLogParams {
        company_id: Some(instance.company_id),
        table_name: "workflow_human_task",
        record_id: task.id,
        action: "ESCALATE",
        old_values: Some(serde_json::json!({"roles":task.candidate_role_ids, "claimed":task.claimed_by.is_some()}).to_string()),
        new_values: Some(serde_json::json!({"roles":updated.candidate_role_ids, "claimed":false}).to_string()),
        changed_fields: vec!["candidate_role_ids".into(), "status".into(), "claimed_by".into(), "claimed_at".into(), "revision".into()],
        metadata: Some(serde_json::json!({"timer_id":timer.id}).to_string()),
    });
    Ok(ctx.db.workflow_instance().id().update(WorkflowInstance {
        revision,
        ..instance
    }))
}
