use std::collections::HashMap;

use anyhow::{bail, Context, Result};
use chrono::Utc;
use serde_json::{json, Value};

use super::super::{
    decision_graph::{
        validate_graph, DecisionGraph, DecisionNode, GateBranch, GateCondition, GraphNode,
    },
    decision_type::{admit_decision, DecisionTypeRegistry},
    governed_programs::{SYMBOLIC_EXPENSE_PROGRAM, SYMBOLIC_EXPENSE_READ},
    governed_services::{
        FinalAnswerAdmission, GovernedCapabilityService, VerificationOutcome, VerificationService,
    },
    graduation::{DecisionResolutionContext, GovernedDecisionResolver},
    intelligence::{
        decision_request_hash, DecisionKind, DecisionProvider, DecisionRequest, DecisionResponse,
        DecisionTypeRef, GenerationProvider, ReasoningProvider,
    },
    precedent::{
        summarize, DecisionCaseRecord, DecisionCaseStatus, PrecedentQuery, PrecedentStore,
    },
    probabilistic::{CalibrationProfileStore, Confidence},
};
use super::{
    persistence::{continuation_manifest, ProgramCheckpointStore},
    services::{ComputeService, IntelligenceEventRecorder},
    support::{
        decision_value, dependency_json, ensure_dependencies, json_fingerprint,
        state_for_node_with_evidence,
    },
    types::{
        graph_hash, next_or_complete, outcome, step, CompactionSummary, GovernedProgramCheckpoint,
        GovernedProgramContext, GovernedProgramOutcome, GovernedProgramStop,
        GovernedProgramTraceStep, NodeValue, PendingApprovalCheckpoint,
    },
};

pub(in crate::orchestrator) struct GovernedProgramExecutor<'a> {
    pub decision_provider: &'a dyn DecisionProvider,
    pub checkpoint_store: Option<&'a dyn ProgramCheckpointStore>,
    pub decision_resolver: Option<&'a GovernedDecisionResolver<'a>>,
    pub generation_provider: &'a dyn GenerationProvider,
    pub reasoning_provider: &'a dyn ReasoningProvider,
    pub decision_types: &'a dyn DecisionTypeRegistry,
    pub precedent: &'a dyn PrecedentStore,
    pub capabilities: &'a GovernedCapabilityService<'a>,
    pub verification: &'a dyn VerificationService,
    pub answer_admission: &'a dyn FinalAnswerAdmission,
    pub compute: &'a dyn ComputeService,
    pub recorder: &'a dyn IntelligenceEventRecorder,
    pub calibration: &'a dyn CalibrationProfileStore,
}

pub(super) struct DecisionExecution {
    pub(super) value: DecisionResponse,
    pub(super) review_reason: Option<String>,
}

pub(super) struct ExecutionState {
    pub(super) graph_hash: String,
    pub(super) values: HashMap<String, NodeValue>,
    pub(super) trace: Vec<GovernedProgramTraceStep>,
    pub(super) current: String,
    pub(super) event_step: u32,
    pub(super) decision_calls: u32,
    pub(super) capability_calls: u32,
    pub(super) reason_iterations: HashMap<String, u32>,
    pub(super) evidence_overlays: HashMap<String, Vec<Value>>,
    pub(super) evidence_acquisitions: HashMap<String, u32>,
}

impl ExecutionState {
    pub(super) fn take_outcome(
        &mut self,
        stop: GovernedProgramStop,
        final_content: Option<String>,
    ) -> GovernedProgramOutcome {
        outcome(
            stop,
            final_content,
            std::mem::take(&mut self.values),
            std::mem::take(&mut self.trace),
            self.decision_calls,
            self.capability_calls,
        )
    }
}

pub(super) enum StepControl {
    Next(String),
    Return(GovernedProgramOutcome),
}

impl GovernedProgramExecutor<'_> {
    pub async fn run(
        &self,
        graph: &DecisionGraph,
        context: &GovernedProgramContext,
    ) -> Result<GovernedProgramOutcome> {
        if context.program_ref == SYMBOLIC_EXPENSE_PROGRAM
            || graph.nodes.iter().any(|node| {
                matches!(
                    &node.kind,
                    DecisionNode::Capability(cap) if cap.capability == SYMBOLIC_EXPENSE_READ
                )
            })
        {
            bail!("private expense programs require the provider-free executor");
        }
        validate_graph(graph)?;
        context.validate()?;

        let graph_hash = graph_hash(graph);
        let restored = if let Some(store) = self.checkpoint_store {
            store.load(context, &graph_hash).await?
        } else {
            None
        };
        let (mut state, pending_approval) = if let Some(checkpoint) = restored {
            (
                ExecutionState {
                    graph_hash,
                    values: checkpoint.values,
                    trace: checkpoint.trace,
                    current: checkpoint.current_node,
                    event_step: checkpoint.event_step,
                    decision_calls: checkpoint.decision_calls,
                    capability_calls: checkpoint.capability_calls,
                    reason_iterations: checkpoint.reason_iterations,
                    evidence_overlays: checkpoint.evidence_overlays,
                    evidence_acquisitions: checkpoint.evidence_acquisitions,
                },
                checkpoint.pending_approval,
            )
        } else {
            (
                ExecutionState {
                    graph_hash,
                    values: HashMap::new(),
                    trace: Vec::new(),
                    current: graph.entry.clone(),
                    event_step: 0,
                    decision_calls: 0,
                    capability_calls: 0,
                    reason_iterations: HashMap::new(),
                    evidence_overlays: HashMap::new(),
                    evidence_acquisitions: HashMap::new(),
                },
                None,
            )
        };
        let max_steps = graph.nodes.len().saturating_mul(16).max(32);

        if let Some(pending) = pending_approval {
            if let Some(result) = self
                .resume_pending_approval(context, pending, &mut state)
                .await?
            {
                return Ok(result);
            }
        }

        for _ in 0..max_steps {
            let node = graph
                .get(&state.current)
                .with_context(|| format!("control flow reached unknown node '{}'", state.current))?
                .clone();
            ensure_dependencies(&node, &state.values)?;
            self.checkpoint_state(context, &state, None, "running")
                .await?;

            let control = match &node.kind {
                DecisionNode::Compute(compute) => {
                    let deps = dependency_json(&node, &state.values);
                    let program_state = state_for_node_with_evidence(
                        &node,
                        &state.values,
                        &context.bounded_state,
                        &state.evidence_overlays,
                    );
                    let value = self
                        .compute
                        .compute(&compute.function_ref, &program_state, &deps)
                        .await?;
                    state.values.insert(node.id.clone(), NodeValue::Json(value));
                    state
                        .trace
                        .push(step(&node, "deterministic compute completed"));
                    StepControl::Next(next_or_complete(&node)?)
                }
                DecisionNode::Choice(decision) => {
                    self.run_single_decision_node(
                        context,
                        &node,
                        decision.decision_type.clone(),
                        DecisionKind::Choice,
                        decision.question.clone(),
                        decision.candidates.clone(),
                        "typed choice completed",
                        &mut state,
                    )
                    .await?
                }
                DecisionNode::Score(decision) => {
                    self.run_single_decision_node(
                        context,
                        &node,
                        decision.decision_type.clone(),
                        DecisionKind::Score,
                        decision.question.clone(),
                        Vec::new(),
                        "typed score completed",
                        &mut state,
                    )
                    .await?
                }
                DecisionNode::Probability(decision) => {
                    self.run_single_decision_node(
                        context,
                        &node,
                        decision.decision_type.clone(),
                        DecisionKind::Probability,
                        decision.question.clone(),
                        Vec::new(),
                        "typed probability completed",
                        &mut state,
                    )
                    .await?
                }
                DecisionNode::Batch(batch) => {
                    self.run_batch_node(graph, context, &node, batch, &mut state)
                        .await?
                }
                DecisionNode::Gate(gate) => {
                    let source = state
                        .values
                        .get(&gate.source)
                        .with_context(|| format!("gate source '{}' has no output", gate.source))?;
                    let target = self
                        .select_gate_target(context.organization_id, &gate.branches, source)
                        .await?;
                    state.values.insert(
                        node.id.clone(),
                        NodeValue::Json(json!({"selected_target": target})),
                    );
                    state
                        .trace
                        .push(step(&node, "deterministic gate selected a branch"));
                    StepControl::Next(target)
                }
                DecisionNode::Capability(capability) => {
                    self.run_capability_node(context, &node, capability, &mut state)
                        .await?
                }
                DecisionNode::AcquireEvidence(acquire) => {
                    self.run_acquire_evidence_node(graph, context, &node, acquire, &mut state)
                        .await?
                }
                DecisionNode::Verify(verify) => {
                    let source = state.values.get(&verify.source).with_context(|| {
                        format!("verify source '{}' has no output", verify.source)
                    })?;
                    let NodeValue::Tool(tool) = source else {
                        bail!(
                            "verify node '{}' source must be a capability output",
                            node.id
                        );
                    };
                    match self.verification.verify(tool, &context.evidence).await? {
                        VerificationOutcome::Verified => {
                            state.values.insert(
                                node.id.clone(),
                                NodeValue::Json(json!({"verified": true})),
                            );
                            state.trace.push(step(&node, "verification passed"));
                            StepControl::Next(next_or_complete(&node)?)
                        }
                        VerificationOutcome::RequiresReview { reason } => StepControl::Return(
                            state.take_outcome(GovernedProgramStop::ReviewRequired(reason), None),
                        ),
                        VerificationOutcome::Failed { reason } => StepControl::Return(
                            state.take_outcome(GovernedProgramStop::Denied(reason), None),
                        ),
                    }
                }
                DecisionNode::Generate(generate) => {
                    self.run_generate_node(graph, context, &node, generate, &mut state)
                        .await?
                }
                DecisionNode::Reason(reason) => {
                    self.run_reason_node(graph, context, &node, reason, &mut state)
                        .await?
                }
                DecisionNode::EarlyStop(stop) => {
                    state.trace.push(step(&node, "deterministic early stop"));
                    StepControl::Return(
                        state.take_outcome(GovernedProgramStop::EarlyStop(stop.reason), None),
                    )
                }
                DecisionNode::RequireApproval(approval) => {
                    self.run_require_approval_node(context, &node, approval, &mut state)
                        .await?
                }
            };

            match control {
                StepControl::Next(next) => state.current = next,
                StepControl::Return(result) => return Ok(result),
            }
        }

        Ok(state.take_outcome(
            GovernedProgramStop::UnableToProgress("program step bound exhausted".to_string()),
            None,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_single_decision_node(
        &self,
        context: &GovernedProgramContext,
        node: &GraphNode,
        decision_type: DecisionTypeRef,
        kind: DecisionKind,
        question: String,
        candidates: Vec<String>,
        summary: &'static str,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        state.event_step += 1;
        state.decision_calls += 1;
        let execution = self
            .execute_decision(
                context,
                node,
                decision_type,
                kind,
                question,
                candidates,
                state.event_step,
                &state.values,
                &state.evidence_overlays,
            )
            .await?;
        let review = execution.review_reason.clone();
        state
            .values
            .insert(node.id.clone(), NodeValue::Decision(execution.value));
        state.trace.push(step(node, summary));
        if let Some(reason) = review {
            return Ok(StepControl::Return(
                state.take_outcome(GovernedProgramStop::ReviewRequired(reason), None),
            ));
        }
        Ok(StepControl::Next(next_or_complete(node)?))
    }

    pub(super) async fn checkpoint_state(
        &self,
        context: &GovernedProgramContext,
        state: &ExecutionState,
        pending_approval: Option<PendingApprovalCheckpoint>,
        status: &str,
    ) -> Result<()> {
        Self::checkpoint(
            self.checkpoint_store,
            context,
            &state.graph_hash,
            &state.current,
            &state.values,
            &state.trace,
            state.event_step,
            state.decision_calls,
            state.capability_calls,
            &state.reason_iterations,
            &state.evidence_overlays,
            &state.evidence_acquisitions,
            pending_approval,
            status,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn checkpoint(
        checkpoint_store: Option<&dyn ProgramCheckpointStore>,
        context: &GovernedProgramContext,
        graph_hash: &str,
        current_node: &str,
        values: &HashMap<String, NodeValue>,
        trace: &[GovernedProgramTraceStep],
        event_step: u32,
        decision_calls: u32,
        capability_calls: u32,
        reason_iterations: &HashMap<String, u32>,
        evidence_overlays: &HashMap<String, Vec<Value>>,
        evidence_acquisitions: &HashMap<String, u32>,
        pending_approval: Option<PendingApprovalCheckpoint>,
        status: &str,
    ) -> Result<()> {
        let Some(store) = checkpoint_store else {
            return Ok(());
        };
        store
            .save(
                context,
                &GovernedProgramCheckpoint {
                    schema_version: 2,
                    program_ref: context.program_ref.clone(),
                    graph_hash: graph_hash.to_string(),
                    checkpoint_sequence: 0,
                    concurrency_version: 0,
                    parent_checkpoint_hash: None,
                    continuation_manifest: continuation_manifest(
                        context,
                        event_step,
                        values,
                        evidence_overlays,
                    )?,
                    continuation_manifest_hash: String::new(),
                    compaction_summary: CompactionSummary {
                        current_node: current_node.to_string(),
                        completed_nodes: Vec::new(),
                        event_step,
                    },
                    compaction_summary_hash: String::new(),
                    persisted_hash: None,
                    current_node: current_node.to_string(),
                    values: values.clone(),
                    trace: trace.to_vec(),
                    event_step,
                    decision_calls,
                    capability_calls,
                    reason_iterations: reason_iterations.clone(),
                    evidence_overlays: evidence_overlays.clone(),
                    evidence_acquisitions: evidence_acquisitions.clone(),
                    pending_approval,
                },
                status,
            )
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn execute_decision(
        &self,
        context: &GovernedProgramContext,
        node: &GraphNode,
        decision_type: DecisionTypeRef,
        kind: DecisionKind,
        question: String,
        candidates: Vec<String>,
        step_no: u32,
        values: &HashMap<String, NodeValue>,
        evidence_overlays: &HashMap<String, Vec<Value>>,
    ) -> Result<DecisionExecution> {
        let definition = self
            .decision_types
            .get(&decision_type.name, decision_type.version)
            .await?
            .with_context(|| {
                format!(
                    "decision type '{}' v{} is not registered",
                    decision_type.name, decision_type.version
                )
            })?;
        let bounded_state =
            state_for_node_with_evidence(node, values, &context.bounded_state, evidence_overlays);
        let matches = self
            .precedent
            .retrieve(&PrecedentQuery {
                decision_type: decision_type.clone(),
                organization_id: context.organization_id,
                company_id: context.company_id,
                program_ref: context.program_ref.clone(),
                step_id: node.id.clone(),
                material_constraints: bounded_state.clone(),
                policy: definition.precedent_policy.clone(),
                now_micros: Utc::now().timestamp_micros(),
            })
            .await?;
        let precedent = summarize(&matches);
        let request = DecisionRequest {
            decision_type: decision_type.clone(),
            kind,
            question,
            bounded_state: bounded_state.clone(),
            candidates,
            precedent,
            evidence: context.evidence.clone(),
        };
        request.validate()?;
        let request_hash = decision_request_hash(&request)?;
        let response = if let Some(resolver) = self.decision_resolver {
            resolver
                .decide(
                    &DecisionResolutionContext {
                        organization_id: context.organization_id,
                        company_id: context.company_id,
                        run_id: context.run_id,
                        program_ref: context.program_ref.clone(),
                        step_id: node.id.clone(),
                    },
                    request.clone(),
                )
                .await?
        } else {
            self.decision_provider.decide(request.clone()).await?
        };
        response.validate_against(&request)?;
        let admission = admit_decision(&definition, &request, &response)?;

        let event_id = self
            .recorder
            .record_decision(context, step_no, &request_hash, &request, &response)
            .await?;

        let selected = decision_value(&response)?;
        let precedent_refs = request
            .precedent
            .iter()
            .filter_map(|item| item.decision_case_id.parse::<u64>().ok())
            .collect();
        self.precedent
            .record(DecisionCaseRecord {
                id: 0,
                organization_id: context.organization_id,
                company_id: context.company_id,
                run_id: context.run_id,
                step_no,
                request_hash: request_hash.clone(),
                context_fingerprint: json_fingerprint(&bounded_state)?,
                provider_attempt_id: None,
                precedent_refs,
                decision_type,
                program_ref: context.program_ref.clone(),
                step_id: node.id.clone(),
                material_constraints: bounded_state,
                selected,
                confidence: response.confidence,
                status: DecisionCaseStatus::Observed,
                correction_of: None,
                recorded_at_micros: Utc::now().timestamp_micros(),
            })
            .await?;

        if admission.verification_required {
            self.recorder
                .set_verification(
                    context,
                    event_id,
                    "requires_review",
                    Some("decision type requires independent verification".to_string()),
                )
                .await?;
        }
        let review_reason = if admission.escalation_required {
            let reason = admission
                .escalation_reason
                .unwrap_or_else(|| "decision requires escalation".to_string());
            self.recorder
                .set_escalation(context, event_id, "review_required", Some(reason.clone()))
                .await?;
            Some(reason)
        } else if admission.verification_required {
            Some("decision type requires independent verification".to_string())
        } else {
            None
        };
        if review_reason.is_none() {
            // Nothing stopped the graph from proceeding on this decision's
            // output — the governed program is about to act on it.
            self.recorder
                .set_acceptance(context, event_id, "accepted", None)
                .await?;
        }
        Ok(DecisionExecution {
            value: response,
            review_reason,
        })
    }

    /// Selects the branch target for one `Gate` node. `ThresholdPolicy`
    /// branches are the only ones that can require I/O (a calibration
    /// profile lookup), which is why this — unlike every other branch
    /// condition — needs `&self`/`.await` rather than being a pure
    /// function of `(branches, source)`.
    async fn select_gate_target(
        &self,
        organization_id: u64,
        branches: &[GateBranch],
        source: &NodeValue,
    ) -> Result<String> {
        let decision = match source {
            NodeValue::Decision(decision) => decision,
            _ => bail!("gate source must be a typed decision output"),
        };
        let default = branches
            .iter()
            .find(|branch| matches!(&branch.condition, GateCondition::Default))
            .context("gate has no default branch")?;
        for branch in branches {
            let matched = match &branch.condition {
                GateCondition::ProbabilityAtLeast(threshold) => decision
                    .probability
                    .is_some_and(|value| value >= *threshold),
                GateCondition::ProbabilityBelow(threshold) => {
                    decision.probability.is_some_and(|value| value < *threshold)
                }
                GateCondition::ScoreAtLeast(threshold) => {
                    decision.score.is_some_and(|value| value >= *threshold)
                }
                GateCondition::ScoreBelow(threshold) => {
                    decision.score.is_some_and(|value| value < *threshold)
                }
                GateCondition::ChoiceEquals(expected) => {
                    decision.choice.as_deref() == Some(expected.as_str())
                }
                GateCondition::ThresholdPolicy {
                    policy,
                    calibration_profile,
                    on,
                }
                | GateCondition::ProbabilityThresholdPolicy {
                    policy,
                    calibration_profile,
                    on,
                } => {
                    // No selected signal at all: this branch cannot
                    // match — try the remaining branches rather than
                    // failing the whole gate.
                    let signal = if matches!(
                        branch.condition,
                        GateCondition::ProbabilityThresholdPolicy { .. }
                    ) {
                        decision.probability
                    } else {
                        decision.confidence
                    };
                    let Some(raw) = signal else {
                        continue;
                    };
                    let mut confidence = Confidence::Raw(raw);
                    if let Some(profile_ref) = calibration_profile {
                        let profile = self
                            .calibration
                            .get(organization_id, profile_ref)
                            .await?
                            .with_context(|| {
                                format!(
                                    "calibration profile '{}' v{} not found",
                                    profile_ref.name, profile_ref.version
                                )
                            })?;
                        confidence = profile.calibrate(confidence)?;
                    }
                    policy.evaluate(confidence)? == *on
                }
                GateCondition::Default => false,
            };
            if matched {
                return Ok(branch.target.clone());
            }
        }
        Ok(default.target.clone())
    }
}
