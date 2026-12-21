use anyhow::{Context, Result};
use serde_json::Value;

use super::super::{
    answer_gate::{answer_reason_is_repairable, answer_reason_needs_retrieval},
    decision_graph::{DecisionGraph, GenerateNode, GraphNode, ReasonNode},
    governed_programs::governed_program_for_skill,
    governed_services::{
        qualified_content, AdmissionEvidence, AnswerAdmissionOutcome, CapabilityStepOutcome,
    },
    intelligence::{
        reasoning_request_hash, GenerationRequest, GenerationResponseFormat, ReasoningOutcome,
        ReasoningRequest,
    },
};
use super::{
    executor::{ExecutionState, GovernedProgramExecutor, StepControl},
    support::{
        data_figures_for_run, dependency_json, evidence_for_node, generated_draft,
        known_evidence_for_run, poll_backoff_ms, push_recovery_diagnostic, recovery_evidence_node,
        report_evidence_node, report_generation_instructions, reserve_recovery_attempt,
        state_for_node_with_evidence, validate_report_support,
    },
    types::{
        evidence_reretrievals_used, step, GovernedProgramContext, GovernedProgramStop,
        GovernedProgramTraceStep, NodeValue, PendingApprovalCheckpoint, MAX_EVIDENCE_RERETRIEVALS,
        MAX_GENERATION_REPAIRS, MAX_POLL_ATTEMPTS, MAX_REASON_REPLANS,
    },
};

impl GovernedProgramExecutor<'_> {
    pub(super) async fn run_generate_node(
        &self,
        graph: &DecisionGraph,
        context: &GovernedProgramContext,
        node: &GraphNode,
        generate: &GenerateNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        let response = self
            .generation_provider
            .generate(GenerationRequest {
                objective: context.objective.clone(),
                context: state_for_node_with_evidence(
                    node,
                    &state.values,
                    &Value::Object(dependency_json(node, &state.values).into_iter().collect()),
                    &state.evidence_overlays,
                ),
                format: generate.format.clone(),
                response_format: if report_evidence_node(context).is_some() {
                    GenerationResponseFormat::FinalDraft
                } else if governed_program_for_skill("rag_generation")
                    .is_some_and(|entry| entry.program_ref == context.program_ref)
                {
                    GenerationResponseFormat::RagAnswer
                } else {
                    GenerationResponseFormat::Text
                },
                instructions: report_generation_instructions(context),
                max_tokens: context.generation_max_tokens,
            })
            .await?;
        let draft = generated_draft(
            context,
            &response.content,
            evidence_for_node(node, &state.values, &context.evidence),
        )?;
        validate_report_support(context, &draft, &state.values)?;
        let known_evidence = known_evidence_for_run(context, &state.values);
        let data_figures = data_figures_for_run(&state.values);
        let report = self
            .answer_admission
            .admit_with_report(
                &draft,
                &AdmissionEvidence {
                    known: &known_evidence,
                    data_figures: &data_figures,
                },
            )
            .await?;
        let admitted = match report.outcome {
            AnswerAdmissionOutcome::Admitted => {
                Ok((draft.content.clone(), "generated answer admitted"))
            }
            AnswerAdmissionOutcome::Qualified { limitations } => Ok((
                qualified_content(&draft.content, &limitations),
                "generated answer admitted with limitations",
            )),
            AnswerAdmissionOutcome::RequiresReview { reason } => {
                if answer_reason_needs_retrieval(&reason) {
                    if let Some(acquire_node) = recovery_evidence_node(graph, &node.id) {
                        let acquisitions = state
                            .evidence_acquisitions
                            .get(&acquire_node)
                            .copied()
                            .unwrap_or_default();
                        let used = evidence_reretrievals_used(acquisitions);
                        if used < MAX_EVIDENCE_RERETRIEVALS {
                            push_recovery_diagnostic(
                                &mut state.evidence_overlays,
                                &node.id,
                                "re_retrieval",
                                used.saturating_add(1),
                                MAX_EVIDENCE_RERETRIEVALS,
                                &reason,
                            );
                            state.trace.push(GovernedProgramTraceStep {
                                node_id: node.id.clone(),
                                kind: "re_retrieval".to_string(),
                                summary: reason.clone(),
                            });
                            return Ok(StepControl::Next(acquire_node));
                        }
                    }
                }
                Err(reason)
            }
            AnswerAdmissionOutcome::Blocked { reason } => {
                if answer_reason_is_repairable(&reason) {
                    let key = format!("__repair__:{}", node.id);
                    if let Some(attempt) = reserve_recovery_attempt(
                        &mut state.reason_iterations,
                        key,
                        MAX_GENERATION_REPAIRS,
                    ) {
                        push_recovery_diagnostic(
                            &mut state.evidence_overlays,
                            &node.id,
                            "repair",
                            attempt,
                            MAX_GENERATION_REPAIRS,
                            &reason,
                        );
                        state.trace.push(GovernedProgramTraceStep {
                            node_id: node.id.clone(),
                            kind: "repair".to_string(),
                            summary: reason.clone(),
                        });
                        return Ok(StepControl::Next(node.id.clone()));
                    }
                }
                Err(reason)
            }
        };
        match admitted {
            Ok((content, summary)) => {
                state
                    .values
                    .insert(node.id.clone(), NodeValue::Text(content.clone()));
                state.trace.push(step(node, summary));
                if let Some(next) = &node.next {
                    Ok(StepControl::Next(next.clone()))
                } else {
                    let mut completed =
                        state.take_outcome(GovernedProgramStop::Completed, Some(content));
                    completed.generation_provider = Some(response.provider.clone());
                    completed.generation_model = Some(response.model.clone());
                    completed.generation_input_tokens = response.input_tokens;
                    completed.generation_output_tokens = response.output_tokens;
                    Ok(StepControl::Return(completed))
                }
            }
            Err(reason) => {
                let mut review = state.take_outcome(
                    GovernedProgramStop::ReviewRequired(reason),
                    Some(draft.content.clone()),
                );
                review.generation_provider = Some(response.provider.clone());
                review.generation_model = Some(response.model.clone());
                review.generation_input_tokens = response.input_tokens;
                review.generation_output_tokens = response.output_tokens;
                Ok(StepControl::Return(review))
            }
        }
    }

    pub(super) async fn run_reason_node(
        &self,
        graph: &DecisionGraph,
        context: &GovernedProgramContext,
        node: &GraphNode,
        reason: &ReasonNode,
        state: &mut ExecutionState,
    ) -> Result<StepControl> {
        let count = state.reason_iterations.entry(node.id.clone()).or_default();
        if reason.max_iterations == 0 || *count >= reason.max_iterations {
            return Ok(StepControl::Return(state.take_outcome(
                GovernedProgramStop::UnableToProgress(format!(
                    "reasoning node '{}' exhausted its bounded iterations",
                    node.id
                )),
                None,
            )));
        }
        *count += 1;
        let reasoning_attempt = *count;
        let request = ReasoningRequest {
            objective: context.objective.clone(),
            bounded_state: state_for_node_with_evidence(
                node,
                &state.values,
                &context.bounded_state,
                &state.evidence_overlays,
            ),
            precedent: Vec::new(),
            allowed_proposal_kinds: reason.allowed_proposal_kinds.clone(),
            remaining_rounds: reason.max_iterations - *count + 1,
        };
        state.event_step += 1;
        let reasoning_request_hash = reasoning_request_hash(&request)?;
        let reasoning_outcome = self.reasoning_provider.reason(request.clone()).await?;
        let reasoning_event_id = self
            .recorder
            .record_reasoning(
                context,
                state.event_step,
                &reasoning_request_hash,
                &request,
                &reasoning_outcome,
            )
            .await?;
        match reasoning_outcome {
            ReasoningOutcome::CapabilityProposal(proposal) => {
                if proposal.poll {
                    let key = format!("__poll__:{}", proposal.capability);
                    let Some(attempt) = reserve_recovery_attempt(
                        &mut state.reason_iterations,
                        key,
                        MAX_POLL_ATTEMPTS,
                    ) else {
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::UnableToProgress(format!(
                                "polling budget exhausted for capability '{}'",
                                proposal.capability
                            )),
                            None,
                        )));
                    };
                    let backoff_ms = poll_backoff_ms(attempt);
                    state.trace.push(GovernedProgramTraceStep {
                        node_id: node.id.clone(),
                        kind: "polling".to_string(),
                        summary: format!(
                            "poll attempt {attempt}/{MAX_POLL_ATTEMPTS}; backoff={backoff_ms}ms"
                        ),
                    });
                    if backoff_ms > 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                    }
                }
                state.capability_calls += 1;
                match self
                    .capabilities
                    .run(
                        context.run_id,
                        &proposal,
                        state.capability_calls.saturating_sub(1),
                    )
                    .await?
                {
                    CapabilityStepOutcome::Executed(output)
                    | CapabilityStepOutcome::Replayed(output) => {
                        state
                            .values
                            .insert(node.id.clone(), NodeValue::Tool(output));
                        state
                            .trace
                            .push(step(node, "reasoning capability proposal admitted"));
                    }
                    CapabilityStepOutcome::Denied(reason) => {
                        return Ok(StepControl::Return(
                            state.take_outcome(GovernedProgramStop::Denied(reason), None),
                        ));
                    }
                    CapabilityStepOutcome::PendingApproval(request) => {
                        let next_node = reason
                            .loop_back_to
                            .clone()
                            .or_else(|| node.next.clone())
                            .with_context(|| {
                            format!(
                                "reasoning node '{}' has no continuation after approval",
                                node.id
                            )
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
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::PendingApproval {
                                draft_id: request.draft_id(),
                                capability: request.capability,
                                reason: request.reason,
                            },
                            None,
                        )));
                    }
                }
            }
            ReasoningOutcome::DecisionProposal(proposal) => {
                proposal.validate()?;
                state.values.insert(
                    node.id.clone(),
                    NodeValue::Json(serde_json::to_value(proposal)?),
                );
                state.trace.push(step(
                    node,
                    "reasoning decision proposal returned to runtime",
                ));
            }
            ReasoningOutcome::ProgramPatchProposal(proposal) => {
                return Ok(StepControl::Return(state.take_outcome(
                    GovernedProgramStop::ReviewRequired(format!(
                        "program patch proposal requires governed validation: {}",
                        proposal.description
                    )),
                    None,
                )));
            }
            ReasoningOutcome::ClarificationRequest(request) => {
                return Ok(StepControl::Return(state.take_outcome(
                    GovernedProgramStop::Clarification {
                        prompt: request.prompt,
                        options: request.options,
                    },
                    None,
                )));
            }
            ReasoningOutcome::FinalDraft(draft) => {
                validate_report_support(context, &draft, &state.values)?;
                let known_evidence = known_evidence_for_run(context, &state.values);
                let data_figures = data_figures_for_run(&state.values);
                let report = self
                    .answer_admission
                    .admit_with_report(
                        &draft,
                        &AdmissionEvidence {
                            known: &known_evidence,
                            data_figures: &data_figures,
                        },
                    )
                    .await?;
                let (verification_status, verification_reason) = report.verification_record();
                let admission = report.outcome;
                self.recorder
                    .set_verification(
                        context,
                        reasoning_event_id,
                        verification_status,
                        verification_reason,
                    )
                    .await?;
                match admission {
                    AnswerAdmissionOutcome::Admitted => {
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::Completed,
                            Some(draft.content),
                        )));
                    }
                    AnswerAdmissionOutcome::Qualified { limitations } => {
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::Completed,
                            Some(qualified_content(&draft.content, &limitations)),
                        )));
                    }
                    AnswerAdmissionOutcome::RequiresReview { reason } => {
                        if answer_reason_needs_retrieval(&reason) {
                            if let Some(acquire_node) = recovery_evidence_node(graph, &node.id) {
                                let acquisitions = state
                                    .evidence_acquisitions
                                    .get(&acquire_node)
                                    .copied()
                                    .unwrap_or_default();
                                let used = evidence_reretrievals_used(acquisitions);
                                if used < MAX_EVIDENCE_RERETRIEVALS {
                                    push_recovery_diagnostic(
                                        &mut state.evidence_overlays,
                                        &node.id,
                                        "re_retrieval",
                                        used.saturating_add(1),
                                        MAX_EVIDENCE_RERETRIEVALS,
                                        &reason,
                                    );
                                    state.trace.push(GovernedProgramTraceStep {
                                        node_id: node.id.clone(),
                                        kind: "re_retrieval".to_string(),
                                        summary: reason,
                                    });
                                    return Ok(StepControl::Next(acquire_node));
                                }
                            }
                        }
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::ReviewRequired(reason),
                            Some(draft.content),
                        )));
                    }
                    AnswerAdmissionOutcome::Blocked {
                        reason: block_reason,
                    } => {
                        if answer_reason_is_repairable(&block_reason)
                            && reasoning_attempt < reason.max_iterations
                            && reasoning_attempt <= MAX_GENERATION_REPAIRS
                        {
                            push_recovery_diagnostic(
                                &mut state.evidence_overlays,
                                &node.id,
                                "repair",
                                reasoning_attempt,
                                MAX_GENERATION_REPAIRS.min(reason.max_iterations),
                                &block_reason,
                            );
                            state.trace.push(GovernedProgramTraceStep {
                                node_id: node.id.clone(),
                                kind: "repair".to_string(),
                                summary: block_reason,
                            });
                            return Ok(StepControl::Next(node.id.clone()));
                        }
                        return Ok(StepControl::Return(state.take_outcome(
                            GovernedProgramStop::ReviewRequired(block_reason),
                            Some(draft.content),
                        )));
                    }
                }
            }
            ReasoningOutcome::UnableToProgress(unable) => {
                let key = format!("__replan__:{}", node.id);
                if reasoning_attempt < reason.max_iterations {
                    if let Some(attempt) = reserve_recovery_attempt(
                        &mut state.reason_iterations,
                        key,
                        MAX_REASON_REPLANS,
                    ) {
                        push_recovery_diagnostic(
                            &mut state.evidence_overlays,
                            &node.id,
                            "replan",
                            attempt,
                            MAX_REASON_REPLANS,
                            &unable.reason,
                        );
                        state.trace.push(GovernedProgramTraceStep {
                            node_id: node.id.clone(),
                            kind: "replan".to_string(),
                            summary: unable.reason,
                        });
                        return Ok(StepControl::Next(node.id.clone()));
                    }
                }
                return Ok(StepControl::Return(state.take_outcome(
                    GovernedProgramStop::UnableToProgress(unable.reason),
                    None,
                )));
            }
        }
        let next = reason
            .loop_back_to
            .clone()
            .or_else(|| node.next.clone())
            .context("reasoning node completed without a successor")?;
        Ok(StepControl::Next(next))
    }
}
