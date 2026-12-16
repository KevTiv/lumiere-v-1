//! Opted-in, single-token programs. Each reducer runs through to a durable
//! wait or terminal token, so a failed command cannot strand half a step.

use super::*;
use crate::core::messaging::{mail_message, MailMessage};
use crate::types::MailMessageType;
use crate::workflow::authorization::require_actor_permission;
use crate::workflow::definitions::{
    WorkflowBranchKind, WorkflowEdge, WorkflowNode, WorkflowTimerKind, WorkflowTrigger,
    WorkflowVersion,
};
use crate::workflow::delivery::{create_workflow_timer_internal, CreateWorkflowTimerParams};

pub(in crate::workflow) const NOTIFY_STARTER: &str = "workflow.notify_starter";

fn is_notification(node: &WorkflowNode) -> bool {
    node.kind == WorkflowNodeKind::Action
        && node.action.as_ref().is_some_and(|action| {
            action.action_key == NOTIFY_STARTER
                && action.input_schema_version == 1
                && action.input.is_empty()
        })
}

/// Version metadata already participates in the canonical definition hash.
/// Legacy definitions have no execution mode and keep their signal semantics.
pub(in crate::workflow) fn enabled(version: &WorkflowVersion) -> bool {
    version
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .is_some_and(|metadata| {
            metadata
                .get("execution_mode")
                .and_then(|mode| mode.as_str())
                == Some("automatic_v1")
        })
}

/// Additional admission checks after the shared graph checks (DAG, references,
/// reachability, field types). Use the same edge order as simulation.
pub(in crate::workflow) fn validate(
    model: &str,
    version: &WorkflowVersion,
    nodes: &[WorkflowNode],
    edges: &[WorkflowEdge],
) -> Result<(), String> {
    let designer = crate::workflow::designer::design(version)?.is_some();
    if enabled(version) && designer {
        return Err("workflow cannot mix automatic and designer modes".into());
    }
    if !designer
        && nodes.iter().any(|node| {
            node.action.as_ref().is_some_and(|action| {
                action.action_key == crate::workflow::designer::external::RECORD_REFERENCE
            })
        })
    {
        return Err("workflow.record_reference requires a certified designer graph".into());
    }
    if !enabled(version) {
        if nodes.iter().any(is_notification) {
            return Err("workflow.notify_starter requires automatic_v1".into());
        }
        return Ok(());
    }
    ensure_supported_model(model)?;
    if version.trigger != WorkflowTrigger::Manual || version.company_id.is_none() {
        return Err("automatic_v1 requires a company-scoped Manual trigger".into());
    }
    if nodes.len() > MAX_TRANSITIONS_PER_COMMAND {
        return Err(format!(
            "automatic_v1 supports at most {MAX_TRANSITIONS_PER_COMMAND} nodes"
        ));
    }
    if edges.iter().any(|edge| edge.signal_key.is_some()) {
        return Err("automatic_v1 cannot contain signal edges".into());
    }
    for node in nodes {
        let outgoing = edges
            .iter()
            .filter(|edge| edge.from_node_key == node.node_key);
        let mut branches = outgoing.collect::<Vec<_>>();
        branches.sort_by_key(|edge| (edge.sequence, &edge.edge_key));
        if node.retry_policy.is_some()
            || node.join_kind != WorkflowBranchKind::None
            || !matches!(
                node.split_kind,
                WorkflowBranchKind::None | WorkflowBranchKind::Xor
            )
        {
            return Err(format!(
                "node '{}' declares an unsupported retry or branch policy",
                node.node_key
            ));
        }
        match node.kind {
            WorkflowNodeKind::End => continue,
            WorkflowNodeKind::Decision => {
                if branches.len() < 2
                    || branches.last().is_none_or(|edge| edge.condition.is_some())
                    || branches
                        .iter()
                        .filter(|edge| edge.condition.is_none())
                        .count()
                        != 1
                {
                    return Err(format!(
                        "decision '{}' requires guards and a final unconditional fallback",
                        node.node_key
                    ));
                }
                continue;
            }
            WorkflowNodeKind::Timer => {
                let policy = node
                    .timer_policy
                    .as_ref()
                    .ok_or("automatic timer policy missing")?;
                if policy.kind != WorkflowTimerKind::Delay || policy.calendar_key.is_some() {
                    return Err("automatic_v1 supports only elapsed delay timers".into());
                }
                delay_micros(policy.delay_seconds)?;
            }
            WorkflowNodeKind::Start => {}
            WorkflowNodeKind::Action if is_notification(node) => {}
            _ => return Err(format!("unsupported automatic_v1 node '{}'", node.node_key)),
        }
        if branches.len() != 1 || branches[0].condition.is_some() {
            return Err(format!(
                "node '{}' requires one unconditional exit",
                node.node_key
            ));
        }
    }
    Ok(())
}

/// The recipient and source are server owned. Only the step label is supplied
/// by the workflow author. No follower fan-out or external message is created.
fn notify_starter(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
    node: &WorkflowNode,
    token_id: u64,
) -> Result<String, String> {
    require_actor_permission(
        ctx,
        instance.organization_id,
        instance.started_by,
        "mail_message",
        "create",
    )?;
    let message = ctx.db.mail_message().insert(MailMessage {
        id: 0,
        organization_id: instance.organization_id,
        model: instance.subject_model.clone(),
        res_id: instance.subject_id,
        author_id: ctx.sender(),
        body: node.name.chars().take(200).collect(),
        message_type: MailMessageType::Notification,
        subtype: Some(NOTIFY_STARTER.into()),
        date: ctx.timestamp,
        parent_id: None,
        attachment_ids: vec![],
        metadata: Some(
            serde_json::json!({
                "recipient": instance.started_by.to_hex().to_string(),
                "event": NOTIFY_STARTER,
                "company_id": instance.company_id.to_string(),
                "workflow_instance_id": instance.id.to_string(),
                "workflow_token_id": token_id.to_string(),
            })
            .to_string(),
        ),
    });
    Ok(format!("mail_message:{}", message.id))
}

fn delay_micros(seconds: u64) -> Result<i64, String> {
    seconds
        .checked_mul(1_000_000)
        .and_then(|value| i64::try_from(value).ok())
        .filter(|value| *value > 0)
        .ok_or_else(|| "timer delay outside supported range".into())
}

/// Validate against the initiating actor, even when a service fires a timer.
pub(in crate::workflow) fn resume(
    ctx: &ReducerContext,
    instance: WorkflowInstance,
    command_key: &str,
    input_hash: &str,
) -> Result<WorkflowInstance, String> {
    let version = ctx
        .db
        .workflow_version()
        .id()
        .find(&instance.workflow_version_id)
        .ok_or("workflow version not found")?;
    if !enabled(&version) {
        return Ok(instance);
    }
    let subject = scoped_workflow_subject(
        ctx,
        instance.organization_id,
        instance.company_id,
        instance.started_by,
        &instance.subject_model,
        instance.subject_id,
    )?;
    let snapshot = current_snapshot(
        &instance.subject_model,
        instance.subject_id,
        &instance.subject_revision_hash,
        subject.as_ref(),
        &version,
    )?;
    advance(ctx, instance, &version, &snapshot, command_key, input_hash)
}

pub(super) fn advance(
    ctx: &ReducerContext,
    mut instance: WorkflowInstance,
    version: &WorkflowVersion,
    snapshot: &ConditionSnapshot,
    command_key: &str,
    input_hash: &str,
) -> Result<WorkflowInstance, String> {
    for _ in 0..MAX_TRANSITIONS_PER_COMMAND {
        if instance.state == WorkflowInstanceState::Completed {
            return Ok(instance);
        }
        if instance.state != WorkflowInstanceState::Active || instance.active_token_count != 1 {
            return Err("automatic workflow must have a single active token".into());
        }
        let token = ctx
            .db
            .workflow_token()
            .workflow_token_by_instance()
            .filter(&instance.id)
            .find(|token| token.state == WorkflowTokenState::Active)
            .ok_or("automatic workflow token missing")?;
        let node = ctx
            .db
            .workflow_node()
            .id()
            .find(&token.node_id)
            .ok_or("automatic workflow node missing")?;
        let mut candidates = ctx
            .db
            .workflow_edge()
            .workflow_edge_by_from()
            .filter(&token.node_key)
            .filter(|edge| edge.workflow_version_id == version.id)
            .collect::<Vec<_>>();
        candidates.sort_by(|a, b| {
            a.sequence
                .cmp(&b.sequence)
                .then(a.edge_key.cmp(&b.edge_key))
        });
        let mut selected = None;
        for edge in candidates {
            if let Some(program) = &edge.condition {
                if !evaluate_condition_program(program, &version.snapshot_fields, snapshot)
                    .map_err(|error| {
                        format!("edge '{}' condition failed: {error}", edge.edge_key)
                    })?
                {
                    continue;
                }
            }
            selected = Some(edge);
            break;
        }
        let edge = selected.ok_or("automatic workflow has no matching exit")?;
        if node.kind == WorkflowNodeKind::Timer {
            let policy = node.timer_policy.ok_or("automatic timer policy missing")?;
            let due = ctx
                .timestamp
                .to_micros_since_unix_epoch()
                .checked_add(delay_micros(policy.delay_seconds)?)
                .ok_or("timer due time overflow")?;
            create_workflow_timer_internal(
                ctx,
                instance.organization_id,
                CreateWorkflowTimerParams {
                    company_id: instance.company_id,
                    instance_id: instance.id,
                    token_id: token.id,
                    expected_token_revision: token.revision,
                    edge_id: edge.id,
                    due_at: Timestamp::from_micros_since_unix_epoch(due),
                    semantic_key: format!("delay:{}:{}", instance.id, token.id),
                    correlation_id: instance.correlation_id.clone(),
                    causation_id: Some(command_key.into()),
                },
            )?;
            return Ok(instance);
        }
        let (command_kind, action_key, receipt) = match node.kind {
            WorkflowNodeKind::Start | WorkflowNodeKind::Decision => {
                (WorkflowCommandKind::Branch, edge.edge_key, None)
            }
            WorkflowNodeKind::Action if is_notification(&node) => (
                WorkflowCommandKind::ActionResult,
                NOTIFY_STARTER.to_string(),
                Some(notify_starter(ctx, &instance, &node, token.id)?),
            ),
            _ => return Err("unimplemented automatic workflow node".into()),
        };
        instance = apply_runtime_event(
            ctx,
            &instance,
            RuntimeEventContext {
                command_kind,
                expected_instance_revision: instance.revision,
                idempotency_key: command_key.into(),
                input_hash: input_hash.into(),
                action_key: Some(action_key),
                condition_result: edge.condition.is_some().then_some(true),
                authorization_outcome: WorkflowAuthorizationOutcome::Allowed,
                acting_for: (ctx.sender() != instance.started_by).then_some(instance.started_by),
                matched_role_id: None,
                delegation_id: None,
                domain_receipt: receipt,
                reason: None,
                correlation_id: instance.correlation_id.clone(),
                causation_id: instance.causation_id.clone(),
                condition_snapshot: None,
            },
            RuntimeMutation::Transitions(vec![RuntimeTransition {
                token_id: token.id,
                expected_token_revision: token.revision,
                edge_id: edge.id,
            }]),
        )?;
    }
    Err("automatic workflow transition limit exceeded".into())
}
