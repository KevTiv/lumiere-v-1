use anyhow::{bail, Context, Result};
use futures::future::join_all;
use serde_json::{json, Value};

use super::super::{
    decision_graph::{
        AcquireEvidenceNode, CapabilityNode, DecisionBatchNode, DecisionGraph, DecisionNode,
        GraphNode, RequireApprovalNode, StopReason,
    },
    governed_services::CapabilityStepOutcome,
    intelligence::{CapabilityProposal, DecisionKind},
};
use super::{
    executor::{ExecutionState, GovernedProgramExecutor, StepControl},
    support::{affected_closure, arguments_for_node, ensure_dependencies},
    types::{
        evidence_acquisition_budget_exhausted, legacy_approval_migration_stop, next_or_complete,
        step, GovernedProgramContext, GovernedProgramOutcome, GovernedProgramStop,
        GovernedProgramTraceStep, NodeValue, PendingApprovalCheckpoint,
    },
};
use crate::{
    harness::action_draft_bridge::{
        ActionDraftControlOutcome, ActionDraftRequestIdentity, ActionDraftResolution,
    },
    tools::types::ToolOutput,
};

impl GovernedProgramExecutor<'_> {
    pub(super) async fn resume_pending_approval(
        &self,
        context: &GovernedProgramContext,
        pending: PendingApprovalCheckpoint,
        state: &mut ExecutionState,
    ) -> Result<Option<GovernedProgramOutcome>> {
        let Some(wait) = pending.wait else {
            return Ok(Some(
                state.take_outcome(legacy_approval_migration_stop(&pending), None),
            ));
        };
        let draft_id = wait.draft_id;
        let current_identity = ActionDraftRequestIdentity::new(
            context.organization_id,
            context.company_id,
            context.run_id,
            &wait.identity.request_id,
        )
        .context("build current approval resume identity")?;
        match self
            .capabilities
            .approval_status(&wait, &current_identity)
            .await?
        {
            ActionDraftControlOutcome::Resume {
                resolution:
                    ActionDraftResolution::Approved {
                        execution_record_id,
                    },
                ..
            } => {
                state.values.insert(
                    pending.node_id.clone(),
                    NodeValue::Tool(ToolOutput {
                        summary: format!(
                            "approved capability '{}' executed via draft #{}",
                            pending.capability, draft_id
                        ),
                        data: json!({
                            "approved": true,
                            "draft_id": draft_id,
                            "capability": pending.capability,
                            "execution_record_id": execution_record_id,
                        }),
                        citations: Vec::new(),
                        row_count: Some(1),
                    }),
                );
                state.trace.push(GovernedProgramTraceStep {
                    node_id: pending.node_id,
                    kind: "require_approval".to_string(),
                    summary: "human approval completed; resuming governed program".to_string(),
                });
                state.current = pending.next_node;
                Ok(None)
            }
            ActionDraftControlOutcome::Wait { .. }
            | ActionDraftControlOutcome::Resume {
                resolution: ActionDraftResolution::Pending,
                ..
            } => Ok(Some(state.take_outcome(
                GovernedProgramStop::PendingApproval {
                    capability: pending.capability,
                    reason: pending.reason,
                    draft_id: Some(draft_id),
                },
                None,
            ))),
            ActionDraftControlOutcome::Resume {
                resolution: ActionDraftResolution::Rejected { reason },
                ..
            } => Ok(Some(
                state.take_outcome(GovernedProgramStop::Denied(reason), None),
            )),
        }
    }

    pub(super) async fn run_batch_node(
        &self,
        graph: &DecisionGraph,
        context: &GovernedProgramContext,
        node: &GraphNode,
        batch: &DecisionBatchNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        let mut work = Vec::with_capacity(batch.members.len());
        let values_ref = &state.values;
        let overlays_ref = &state.evidence_overlays;
        for member_id in &batch.members {
            let member = graph
                .get(member_id)
                .with_context(|| format!("batch member '{member_id}' missing"))?
                .clone();
            ensure_dependencies(&member, values_ref)?;
            state.event_step += 1;
            let step_no = state.event_step;
            let (decision_type, kind, question, candidates) = match &member.kind {
                DecisionNode::Choice(decision) => (
                    decision.decision_type.clone(),
                    DecisionKind::Choice,
                    decision.question.clone(),
                    decision.candidates.clone(),
                ),
                DecisionNode::Score(decision) => (
                    decision.decision_type.clone(),
                    DecisionKind::Score,
                    decision.question.clone(),
                    Vec::new(),
                ),
                DecisionNode::Probability(decision) => (
                    decision.decision_type.clone(),
                    DecisionKind::Probability,
                    decision.question.clone(),
                    Vec::new(),
                ),
                _ => bail!("batch member '{member_id}' is not a decision node"),
            };
            let member_id = member_id.clone();
            work.push(async move {
                let result = self
                    .execute_decision(
                        context,
                        &member,
                        decision_type,
                        kind,
                        question,
                        candidates,
                        step_no,
                        values_ref,
                        overlays_ref,
                    )
                    .await;
                (member_id, result)
            });
        }
        let results = join_all(work)
            .await
            .into_iter()
            .map(|(id, result)| result.map(|value| (id, value)))
            .collect::<Result<Vec<_>>>()?;
        let mut batch_json = serde_json::Map::new();
        for (id, execution) in results {
            state.decision_calls += 1;
            if let Some(reason) = execution.review_reason {
                return Ok(StepControl::Return(
                    state.take_outcome(GovernedProgramStop::ReviewRequired(reason), None),
                ));
            }
            batch_json.insert(id.clone(), serde_json::to_value(&execution.value)?);
            state
                .values
                .insert(id, NodeValue::Decision(execution.value));
        }
        state
            .values
            .insert(node.id.clone(), NodeValue::Json(Value::Object(batch_json)));
        state
            .trace
            .push(step(node, "parallel decision batch completed"));
        Ok(StepControl::Next(next_or_complete(node)?))
    }

    pub(super) async fn run_capability_node(
        &self,
        context: &GovernedProgramContext,
        node: &GraphNode,
        capability: &CapabilityNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        state.capability_calls += 1;
        let proposal = CapabilityProposal {
            capability: capability.capability.clone(),
            arguments: arguments_for_node(node, &state.values, &context.bounded_state),
            rationale: Some(format!(
                "declared capability node '{}' in {}",
                node.id, context.program_ref
            )),
            poll: false,
        };
        match self
            .capabilities
            .run(
                context.run_id,
                &proposal,
                state.capability_calls.saturating_sub(1),
            )
            .await?
        {
            CapabilityStepOutcome::Executed(output) | CapabilityStepOutcome::Replayed(output) => {
                state
                    .values
                    .insert(node.id.clone(), NodeValue::Tool(output));
                state
                    .trace
                    .push(step(node, "governed capability completed"));
                Ok(StepControl::Next(next_or_complete(node)?))
            }
            CapabilityStepOutcome::Denied(reason) => Ok(StepControl::Return(
                state.take_outcome(GovernedProgramStop::Denied(reason), None),
            )),
            CapabilityStepOutcome::PendingApproval(request) => {
                let next_node = node.next.clone().with_context(|| {
                    format!("pending capability node '{}' has no continuation", node.id)
                })?;
                self.checkpoint_state(
                    context,
                    state,
                    Some(PendingApprovalCheckpoint {
                        node_id: node.id.clone(),
                        capability: request.capability.clone(),
                        reason: request.reason.clone(),
                        wait: request.wait.clone(),
                        draft_id: request.draft_id(),
                        next_node,
                    }),
                    "awaiting_approval",
                )
                .await?;
                Ok(StepControl::Return(state.take_outcome(
                    GovernedProgramStop::PendingApproval {
                        draft_id: request.draft_id(),
                        capability: request.capability,
                        reason: request.reason,
                    },
                    None,
                )))
            }
        }
    }

    pub(super) async fn run_acquire_evidence_node(
        &self,
        graph: &DecisionGraph,
        context: &GovernedProgramContext,
        node: &GraphNode,
        acquire: &AcquireEvidenceNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        state.capability_calls += 1;
        let mut arguments = arguments_for_node(node, &state.values, &context.bounded_state);
        if let Some(object) = arguments.as_object_mut() {
            object.insert("max_rows".to_string(), acquire.max_rows.into());
        }
        let proposal = CapabilityProposal {
            capability: acquire.capability.clone(),
            arguments,
            rationale: Some("conditional evidence acquisition".to_string()),
            poll: false,
        };
        match self
            .capabilities
            .run(
                context.run_id,
                &proposal,
                state.capability_calls.saturating_sub(1),
            )
            .await?
        {
            CapabilityStepOutcome::Executed(output) | CapabilityStepOutcome::Replayed(output) => {
                let count = state
                    .evidence_acquisitions
                    .entry(node.id.clone())
                    .or_default();
                if evidence_acquisition_budget_exhausted(*count) {
                    return Ok(StepControl::Return(state.take_outcome(
                        GovernedProgramStop::EarlyStop(StopReason::InsufficientEvidence),
                        None,
                    )));
                }
                *count += 1;

                let evidence_value = serde_json::to_value(&output)
                    .context("serialize acquired evidence for re-evaluation")?;
                state
                    .values
                    .insert(node.id.clone(), NodeValue::Tool(output));
                state
                    .trace
                    .push(step(node, "conditional evidence acquired"));

                let invalidated = affected_closure(graph, &acquire.affects);
                for affected in &acquire.affects {
                    state
                        .evidence_overlays
                        .entry(affected.clone())
                        .or_default()
                        .push(evidence_value.clone());
                }
                for stale in &invalidated {
                    if stale != &node.id {
                        state.values.remove(stale);
                        state.reason_iterations.remove(stale);
                    }
                }
                state.trace.push(GovernedProgramTraceStep {
                    node_id: node.id.clone(),
                    kind: "acquire_evidence".to_string(),
                    summary: format!(
                        "invalidated {} affected/downstream node(s) for bounded re-evaluation",
                        invalidated.len()
                    ),
                });
                let next = acquire
                    .affects
                    .first()
                    .cloned()
                    .context("acquire evidence must declare at least one affected node")?;
                Ok(StepControl::Next(next))
            }
            CapabilityStepOutcome::Denied(reason) => Ok(StepControl::Return(
                state.take_outcome(GovernedProgramStop::Denied(reason), None),
            )),
            CapabilityStepOutcome::PendingApproval(request) => {
                let next_node = node.next.clone().with_context(|| {
                    format!("pending capability node '{}' has no continuation", node.id)
                })?;
                self.checkpoint_state(
                    context,
                    state,
                    Some(PendingApprovalCheckpoint {
                        node_id: node.id.clone(),
                        capability: request.capability.clone(),
                        reason: request.reason.clone(),
                        wait: request.wait.clone(),
                        draft_id: request.draft_id(),
                        next_node,
                    }),
                    "awaiting_approval",
                )
                .await?;
                Ok(StepControl::Return(state.take_outcome(
                    GovernedProgramStop::PendingApproval {
                        draft_id: request.draft_id(),
                        capability: request.capability,
                        reason: request.reason,
                    },
                    None,
                )))
            }
        }
    }

    pub(super) async fn run_require_approval_node(
        &self,
        context: &GovernedProgramContext,
        node: &GraphNode,
        approval: &RequireApprovalNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        let source = state
            .values
            .get(&approval.source)
            .with_context(|| format!("approval source '{}' has no output", approval.source))?;
        let proposal = CapabilityProposal {
            capability: approval.capability.clone(),
            arguments: source.as_json(),
            rationale: Some(format!(
                "explicit approval gate '{}' for capability '{}'",
                node.id, approval.capability
            )),
            poll: false,
        };
        let request = match self
            .capabilities
            .request_explicit_approval(context.run_id, &proposal, state.capability_calls)
            .await?
        {
            Ok(request) => request,
            Err(reason) => {
                return Ok(StepControl::Return(
                    state.take_outcome(GovernedProgramStop::Denied(reason), None),
                ));
            }
        };
        let next_node = node
            .next
            .clone()
            .with_context(|| format!("approval node '{}' has no continuation", node.id))?;
        let pending = PendingApprovalCheckpoint {
            node_id: node.id.clone(),
            capability: request.capability.clone(),
            reason: request.reason.clone(),
            wait: request.wait.clone(),
            draft_id: request.draft_id(),
            next_node,
        };
        self.checkpoint_state(context, state, Some(pending), "awaiting_approval")
            .await?;
        Ok(StepControl::Return(state.take_outcome(
            GovernedProgramStop::PendingApproval {
                draft_id: request.draft_id(),
                capability: request.capability,
                reason: request.reason,
            },
            None,
        )))
    }
}
