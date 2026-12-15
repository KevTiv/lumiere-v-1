//! Guarded-action workflow discovery and human-task creation.
//!
//! Domain reducers call [`request_guarded_action`] before direct execution. A
//! matching published workflow is simulated against the registered material
//! snapshot. If the selected path reaches its approval task, this function
//! starts (or reuses) the pinned instance and creates one task for its token.

use std::collections::{BTreeMap, BTreeSet};

use spacetimedb::{ReducerContext, SpacetimeType, Table};

use super::action_registry::{
    snapshot_guarded_action, GuardedActionInput, GuardedActionKey, GuardedActionSnapshot,
};
use super::approvals::{
    create_workflow_human_task_internal, workflow_human_task, CreateWorkflowHumanTaskParams,
    WorkflowHumanTask, WorkflowTaskGuardedAction,
};
use super::definitions::{
    workflow, workflow_edge, workflow_node, workflow_version, WorkflowEdge, WorkflowNode,
    WorkflowNodeKind, WorkflowVersion, WorkflowVersionStatus,
};
use super::evaluator::evaluate_condition_program;
use super::runtime::{
    apply_runtime_event, start_workflow_internal, workflow_command_receipt, workflow_instance,
    workflow_token, RuntimeEventContext, RuntimeMutation, RuntimeTransition, StartWorkflowParams,
    WorkflowAuthorizationOutcome, WorkflowCommandKind, WorkflowInstance, WorkflowToken,
    WorkflowTokenState,
};

const MAX_GATE_PATH_NODES: usize = 128;

#[derive(SpacetimeType, Clone, Debug)]
pub struct RequestGuardedActionParams {
    pub company_id: u64,
    pub action: GuardedActionKey,
    pub action_version: u32,
    pub input: GuardedActionInput,
    pub idempotency_key: String,
    pub correlation_id: String,
    pub causation_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GuardedActionGateOutcome {
    DirectExecutionAllowed {
        subject_revision_hash: String,
    },
    HumanTaskCreated {
        workflow_instance_id: u64,
        task_id: u64,
        subject_revision_hash: String,
    },
}

/// Resolve the registered action snapshot and apply the matching published
/// workflow. Unregistered actions cannot enter this path because the request is
/// typed. A missing workflow permits the caller's ordinary low-risk execution;
/// a selected approval path always defers through a human task.
pub fn request_guarded_action(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RequestGuardedActionParams,
) -> Result<GuardedActionGateOutcome, String> {
    request_guarded_action_internal(ctx, organization_id, params, None)
}

/// Start a fresh approval only after the recovery reducer has authorized and
/// revision-checked the cancelled predecessor. Normal requests cannot opt into
/// this distinct singleton trigger or change the original requester.
pub(super) fn resubmit_guarded_action(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RequestGuardedActionParams,
    previous: &WorkflowHumanTask,
) -> Result<GuardedActionGateOutcome, String> {
    request_guarded_action_internal(ctx, organization_id, params, Some(previous))
}

fn request_guarded_action_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RequestGuardedActionParams,
    previous: Option<&WorkflowHumanTask>,
) -> Result<GuardedActionGateOutcome, String> {
    let snapshot = snapshot_guarded_action(
        ctx,
        organization_id,
        params.company_id,
        params.action.clone(),
        params.action_version,
        params.input.clone(),
    )?;
    if previous.is_none() {
        if let Some(task) = super::recovery::resubmitted_guarded_task(ctx, &snapshot)? {
            return Ok(GuardedActionGateOutcome::HumanTaskCreated {
                workflow_instance_id: task.workflow_instance_id,
                task_id: task.id,
                subject_revision_hash: task.subject_revision_hash,
            });
        }
    }
    let Some(plan) = discover_gate_plan(ctx, organization_id, params.company_id, &snapshot)? else {
        if previous.is_some() {
            return Err(
                "resubmission requires a currently published approval workflow".to_string(),
            );
        }
        return Ok(GuardedActionGateOutcome::DirectExecutionAllowed {
            subject_revision_hash: snapshot.subject_revision_hash,
        });
    };
    let Some(task_node) = plan.task_node else {
        if previous.is_some() {
            return Err("resubmission must create a human approval task".to_string());
        }
        return Ok(GuardedActionGateOutcome::DirectExecutionAllowed {
            subject_revision_hash: snapshot.subject_revision_hash,
        });
    };

    let start_key = format!(
        "guarded:{}:{}:{}:{}",
        plan.version.id,
        snapshot.subject_id,
        params.action.as_str(),
        gate_start_digest(&params.idempotency_key, &snapshot.subject_revision_hash)
    );
    start_workflow_internal(
        ctx,
        organization_id,
        StartWorkflowParams {
            company_id: params.company_id,
            workflow_id: plan.version.workflow_id,
            workflow_version_id: plan.version.id,
            subject_model: snapshot.condition_snapshot.subject_model.clone(),
            subject_id: snapshot.subject_id,
            subject_revision_hash: snapshot.condition_snapshot.subject_revision_hash.clone(),
            singleton_trigger_key: version_requires_singleton(plan.version.metadata.as_deref())?
                .then(|| {
                    let key = format!(
                        "guarded:{}:{}:{}:{}",
                        plan.version.id,
                        snapshot.subject_id,
                        params.action.as_str(),
                        snapshot.subject_revision_hash
                    );
                    previous.map_or(key.clone(), |task| format!("{key}:resubmit:{}", task.id))
                }),
            idempotency_key: start_key.clone(),
            correlation_id: params.correlation_id.clone(),
            causation_id: params.causation_id.clone(),
        },
    )?;
    let mut instance = started_instance(ctx, organization_id, params.company_id, &start_key)?;
    if let Some(existing) = ctx
        .db
        .workflow_human_task()
        .human_task_by_instance()
        .filter(&instance.id)
        .find(|task| {
            task.guarded_action.as_ref().is_some_and(|action| {
                action.key == params.action && action.schema_version == params.action_version
            })
        })
    {
        if existing.subject_revision_hash != snapshot.subject_revision_hash {
            return Err(
                "guarded workflow replay resolved a task for a different subject revision"
                    .to_string(),
            );
        }
        return Ok(GuardedActionGateOutcome::HumanTaskCreated {
            workflow_instance_id: instance.id,
            task_id: existing.id,
            subject_revision_hash: existing.subject_revision_hash,
        });
    }
    let mut token = active_token(ctx, &instance)?;

    for (sequence, edge) in plan.path.iter().enumerate() {
        if token.node_key != edge.from_node_key {
            return Err("guarded workflow path diverged from its simulated route".to_string());
        }
        let transition_key = format!("{start_key}:route:{sequence}");
        instance = apply_runtime_event(
            ctx,
            &instance,
            RuntimeEventContext {
                command_kind: WorkflowCommandKind::Signal,
                expected_instance_revision: instance.revision,
                idempotency_key: transition_key.clone(),
                input_hash: gate_transition_hash(&start_key, edge.id, instance.revision),
                action_key: None,
                condition_result: edge.condition.as_ref().map(|_| true),
                authorization_outcome: WorkflowAuthorizationOutcome::NotApplicable,
                acting_for: None,
                matched_role_id: None,
                delegation_id: None,
                domain_receipt: None,
                reason: None,
                correlation_id: params.correlation_id.clone(),
                causation_id: params.causation_id.clone(),
                condition_snapshot: None,
            },
            RuntimeMutation::Transitions(vec![RuntimeTransition {
                token_id: token.id,
                expected_token_revision: token.revision,
                edge_id: edge.id,
            }]),
        )?;
        token = active_token(ctx, &instance)?;
    }
    if token.node_id != task_node.id || token.node_key != task_node.node_key {
        return Err("guarded workflow did not arrive at its planned human task".to_string());
    }
    let task = create_workflow_human_task_internal(
        ctx,
        organization_id,
        params.company_id,
        CreateWorkflowHumanTaskParams {
            instance_id: instance.id,
            token_id: token.id,
            guarded_action: Some(WorkflowTaskGuardedAction {
                key: params.action,
                schema_version: params.action_version,
            }),
            requested_by: previous.map_or(ctx.sender(), |task| task.requested_by),
            correlation_id: params.correlation_id,
            subject_revision_hash: Some(snapshot.subject_revision_hash.clone()),
        },
    )?;
    super::finance_persistence::record_payment_review(ctx, &task)?;
    Ok(GuardedActionGateOutcome::HumanTaskCreated {
        workflow_instance_id: instance.id,
        task_id: task.id,
        subject_revision_hash: snapshot.subject_revision_hash,
    })
}

/// Resolve the currently published guarded-action route without starting a
/// workflow instance or creating a human task.
///
/// Draft executors use this to stop when the domain action has an additional
/// approval requirement. The domain reducer still performs its ordinary gate
/// check immediately before execution, so this is a side-effect-free preflight
/// rather than an approval bypass.
pub(crate) fn guarded_action_requires_human_approval(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    action: GuardedActionKey,
    action_version: u32,
    input: GuardedActionInput,
) -> Result<bool, String> {
    let snapshot = snapshot_guarded_action(
        ctx,
        organization_id,
        company_id,
        action,
        action_version,
        input,
    )?;
    Ok(
        discover_gate_plan(ctx, organization_id, company_id, &snapshot)?
            .is_some_and(|plan| plan.task_node.is_some()),
    )
}

/// Validate workflow discovery and selected routing without creating an instance/task.
pub(crate) fn preflight_guarded_action_gate(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    snapshot: &GuardedActionSnapshot,
) -> Result<(), String> {
    discover_gate_plan(ctx, organization_id, company_id, snapshot).map(|_| ())
}

struct GatePlan {
    version: WorkflowVersion,
    task_node: Option<WorkflowNode>,
    path: Vec<WorkflowEdge>,
}

fn discover_gate_plan(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    snapshot: &GuardedActionSnapshot,
) -> Result<Option<GatePlan>, String> {
    let mut candidates = Vec::new();
    for definition in ctx.db.workflow().iter().filter(|definition| {
        definition.organization_id == organization_id
            && definition.model == snapshot.subject_kind.as_str()
            && definition
                .company_id
                .is_none_or(|scoped_company| scoped_company == company_id)
    }) {
        for version in ctx
            .db
            .workflow_version()
            .workflow_version_by_workflow()
            .filter(&definition.id)
            .filter(|version| version.status == WorkflowVersionStatus::Published)
        {
            let nodes: Vec<_> = ctx
                .db
                .workflow_node()
                .workflow_node_by_version()
                .filter(&version.id)
                .collect();
            if nodes.iter().any(|node| {
                node.action.as_ref().is_some_and(|action| {
                    action.action_key == snapshot.action.as_str()
                        && action.input_schema_version == snapshot.action_version
                })
            }) {
                let edges: Vec<_> = ctx
                    .db
                    .workflow_edge()
                    .workflow_edge_by_version()
                    .filter(&version.id)
                    .collect();
                let (task_node, path) = selected_task_path(&version, &nodes, &edges, snapshot)?;
                // A published definition can mention the guarded action while its
                // conditions route this subject directly to an end node. Such a
                // definition does not gate this request and must not conflict with
                // the one definition whose selected path reaches an approval task.
                if task_node.is_some() {
                    candidates.push(GatePlan {
                        version,
                        task_node,
                        path,
                    });
                }
            }
        }
    }
    candidates.sort_by_key(|plan| plan.version.id);
    if candidates.len() > 1 {
        return Err("multiple published workflows match this guarded action".to_string());
    }
    Ok(candidates.pop())
}

fn selected_task_path(
    version: &WorkflowVersion,
    nodes: &[WorkflowNode],
    edges: &[WorkflowEdge],
    snapshot: &GuardedActionSnapshot,
) -> Result<(Option<WorkflowNode>, Vec<WorkflowEdge>), String> {
    let nodes_by_key: BTreeMap<_, _> = nodes
        .iter()
        .map(|node| (node.node_key.as_str(), node))
        .collect();
    let mut starts = nodes
        .iter()
        .filter(|node| node.kind == WorkflowNodeKind::Start);
    let mut current = starts.next().ok_or("guarded workflow has no start node")?;
    if starts.next().is_some() {
        return Err("guarded workflow has multiple start nodes".to_string());
    }
    let mut path = Vec::new();
    let mut visited = BTreeSet::new();
    for _ in 0..MAX_GATE_PATH_NODES {
        if !visited.insert(current.node_key.as_str()) {
            return Err("guarded workflow selected path contains a cycle".to_string());
        }
        if current.kind == WorkflowNodeKind::HumanTask {
            let approved_edges: Vec<_> = edges
                .iter()
                .filter(|edge| {
                    edge.from_node_key == current.node_key
                        && edge.signal_key.as_deref() == Some("approved")
                })
                .collect();
            if approved_edges.len() != 1 {
                return Err("guarded approval task requires exactly one approved edge".to_string());
            }
            let target = nodes_by_key
                .get(approved_edges[0].to_node_key.as_str())
                .copied()
                .ok_or("guarded approval edge target is missing")?;
            let targets_action = target.kind == WorkflowNodeKind::Action
                && target.action.as_ref().is_some_and(|action| {
                    action.action_key == snapshot.action.as_str()
                        && action.input_schema_version == snapshot.action_version
                });
            if !targets_action {
                return Err(
                    "guarded approval task must lead directly to its registered action node"
                        .to_string(),
                );
            }
            return Ok((Some(current.clone()), path));
        }
        if matches!(
            current.kind,
            WorkflowNodeKind::Action | WorkflowNodeKind::End
        ) {
            return Ok((None, Vec::new()));
        }
        let mut selected = Vec::new();
        let mut outgoing: Vec<_> = edges
            .iter()
            .filter(|edge| edge.from_node_key == current.node_key)
            .collect();
        outgoing.sort_by(|a, b| {
            a.sequence
                .cmp(&b.sequence)
                .then_with(|| a.edge_key.cmp(&b.edge_key))
                .then_with(|| a.id.cmp(&b.id))
        });
        for edge in outgoing {
            if edge.signal_key.is_some() {
                continue;
            }
            let matches = edge
                .condition
                .as_ref()
                .map_or(Ok(true), |condition| {
                    evaluate_condition_program(
                        condition,
                        &version.snapshot_fields,
                        &snapshot.condition_snapshot,
                    )
                })
                .map_err(|error| {
                    format!("guarded workflow condition evaluation failed: {error}")
                })?;
            if matches {
                selected.push(edge);
                if current.kind == WorkflowNodeKind::Decision {
                    break;
                }
            }
        }
        if selected.len() != 1 {
            return Err(
                "guarded workflow path requires unsupported structured branching".to_string(),
            );
        }
        let edge = (*selected[0]).clone();
        current = nodes_by_key
            .get(edge.to_node_key.as_str())
            .copied()
            .ok_or("guarded workflow edge target is missing")?;
        path.push(edge);
    }
    Err("guarded workflow path exceeds the safety bound".to_string())
}

fn started_instance(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    start_key: &str,
) -> Result<WorkflowInstance, String> {
    let receipt = ctx
        .db
        .workflow_command_receipt()
        .iter()
        .find(|receipt| {
            receipt.organization_id == organization_id
                && receipt.company_id == company_id
                && receipt.command_kind == WorkflowCommandKind::Start
                && receipt.idempotency_key == start_key
        })
        .ok_or("guarded workflow start receipt not found")?;
    ctx.db
        .workflow_instance()
        .id()
        .find(&receipt.result_instance_id)
        .ok_or_else(|| "guarded workflow instance not found".to_string())
}

fn active_token(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
) -> Result<WorkflowToken, String> {
    let mut active: Vec<_> = ctx
        .db
        .workflow_token()
        .workflow_token_by_instance()
        .filter(&instance.id)
        .filter(|token| token.state == WorkflowTokenState::Active)
        .collect();
    active.sort_by_key(|token| token.id);
    if active.len() != 1 {
        return Err("guarded workflow requires exactly one active token before Wave 4".to_string());
    }
    Ok(active.remove(0))
}

fn gate_start_digest(key: &str, revision: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    for value in [key, revision] {
        hash.update((value.len() as u64).to_be_bytes());
        hash.update(value.as_bytes());
    }
    format!("{:x}", hash.finalize())
}

#[cfg(test)]
mod revision_key_tests {
    use super::gate_start_digest;
    #[test]
    fn a_revised_subject_can_request_fresh_approval_without_changing_the_callers_key() {
        assert_eq!(
            gate_start_digest("confirm:7", "revision-a"),
            gate_start_digest("confirm:7", "revision-a")
        );
        assert_ne!(
            gate_start_digest("confirm:7", "revision-a"),
            gate_start_digest("confirm:7", "revision-b")
        );
        assert_eq!(gate_start_digest(&"k".repeat(256), "revision-b").len(), 64);
    }
}

fn gate_transition_hash(start_key: &str, edge_id: u64, revision: u64) -> String {
    super::encoding::hash_fields(&[
        start_key.to_string(),
        edge_id.to_string(),
        revision.to_string(),
    ])
}

fn version_requires_singleton(metadata: Option<&str>) -> Result<bool, String> {
    let Some(metadata) = metadata else {
        return Ok(false);
    };
    let value: serde_json::Value = serde_json::from_str(metadata)
        .map_err(|error| format!("workflow version metadata is invalid JSON: {error}"))?;
    Ok(value
        .get("singleton_trigger")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false))
}

/// The activator needs normal Workflow create/write privileges for first use.
/// Publishing goes through the same graph validator and audit as manual setup.
pub(crate) fn formality_template(
    ctx: &ReducerContext,
    s: lumiere_policy_core::formalities::Scope,
    template: &lumiere_policy_core::formality_rules::Template,
) -> Result<u64, String> {
    use super::definitions::*;
    let org = s.organization_id;
    let key = format!("formalities.{template:?}.v1");
    let find = || {
        ctx.db
            .workflow()
            .workflow_by_key()
            .filter(&key)
            .find(|d| d.organization_id == org && d.company_id == Some(s.company_id))
    };
    let created = find().is_none();
    if created {
        create_workflow(
            ctx,
            org,
            Some(s.company_id),
            CreateWorkflowParams {
                workflow_key: key.clone(),
                model: "formal_occurrence".into(),
                name: key.clone(),
                description: None,
                trigger: WorkflowTrigger::RecordCreated,
                schema_version: 1,
                snapshot_fields: vec![],
                metadata: Some(r#"{"singleton_trigger":true}"#.into()),
            },
        )?;
    }
    let workflow = find().ok_or("Workflow unavailable")?;
    let v = ctx
        .db
        .workflow_version()
        .workflow_version_by_workflow()
        .filter(workflow.id)
        .find(|v| v.version == 1)
        .ok_or("Missing workflow version")?;
    if created {
        for (i, (name, kind)) in [
            ("prepare", WorkflowNodeKind::Start),
            ("resolved", WorkflowNodeKind::End),
        ]
        .into_iter()
        .enumerate()
        {
            upsert_workflow_node(
                ctx,
                org,
                v.id,
                1 + i as u64,
                UpsertWorkflowNodeParams {
                    node_key: name.into(),
                    name: name.into(),
                    kind,
                    sequence: i as u32 + 1,
                    split_kind: WorkflowBranchKind::None,
                    join_kind: WorkflowBranchKind::None,
                    action: None,
                    task_policy: None,
                    timer_policy: None,
                    retry_policy: None,
                    subflow: None,
                    metadata: None,
                },
            )?;
        }
        upsert_workflow_edge(
            ctx,
            org,
            v.id,
            3,
            UpsertWorkflowEdgeParams {
                edge_key: "decision".into(),
                from_node_key: "prepare".into(),
                to_node_key: "resolved".into(),
                sequence: 1,
                signal_key: None,
                condition: None,
                metadata: None,
            },
        )?;
        publish_workflow_version(ctx, org, v.id, 4)?;
    }
    super::simulation::formality_definition(ctx, s, v.id, template)?;
    Ok(v.id)
}
