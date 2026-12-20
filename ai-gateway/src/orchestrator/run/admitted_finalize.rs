use anyhow::Result;

use super::super::{
    budget_park::{try_park, ParkPolicy, StdbParkStore},
    governed_program::{GovernedProgramOutcome, GovernedProgramStop},
    intelligence::DecisionProvider,
    run_review::{
        RunReviewDisposition, RunReviewProgram, RunReviewRecorder, StdbRunReviewRecorder,
    },
    security_envelope::{ExecutionEnvelopeAuthority, TrustedExecutionEnvelope},
    skill_access::ActorSkillAccess,
};
use super::{
    helpers::{load_run_step_count, load_run_tokens, persist_governed_trace},
    types::{verify_current_execution_authority, RunSkillResponse, RunSkillStepSummary},
};
use crate::{
    orchestrator::skill_loader::{complete_run, set_run_wait_state},
    state::AppState,
    tools::types::ToolContext,
};

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_admitted_execution_error(
    state: &AppState,
    spend_reader: &stdb_client::StdbClient,
    org_id: u64,
    company_id: u64,
    run_id: u64,
    run_key: String,
    agent_id: u64,
    skill_key: String,
    envelope_authority: &ExecutionEnvelopeAuthority,
    execution_envelope: &TrustedExecutionEnvelope,
    tool_ctx: &ToolContext,
    error: anyhow::Error,
) -> Result<RunSkillResponse> {
    // Budget-window exhaustion or a provider rate limit parks the
    // run instead of ending it (plan 7.2). The module refuses
    // unless no effect is dispatched or uncertain and no
    // reservation is held; any refusal falls through to failure.
    if let Some(parked) = try_park(
        &StdbParkStore {
            writer: state.stdb.as_ref(),
            reader: spend_reader,
        },
        org_id,
        company_id,
        run_id,
        &error,
        chrono::Utc::now(),
        &ParkPolicy::from_env(),
    )
    .await
    {
        verify_current_execution_authority(envelope_authority, execution_envelope, tool_ctx)
            .await?;
        return Ok(RunSkillResponse {
            run_id,
            run_key,
            status: "budget_parked".to_string(),
            summary: format!(
                "run parked ({}); expected to resume after {}",
                parked.reason,
                parked.window_resets_at.to_rfc3339()
            ),
            artifacts: Vec::new(),
            citations: Vec::new(),
            steps: Vec::new(),
            agent_id,
            skill_key,
            evidence_claim_ids: Vec::new(),
            verification: None,
            provenance: None,
        });
    }
    // A failed execution must not leave a synchronous request running.
    // Provider attempts and reservations keep their own durable states;
    // completing the run never releases uncertain provider spend.
    let steps = load_run_step_count(state.stdb.as_ref(), org_id, company_id, run_id).await?;
    let tokens = load_run_tokens(spend_reader, org_id, company_id, run_id).await?;
    complete_run(
        state.stdb.as_ref(),
        org_id,
        company_id,
        run_id,
        "failed",
        None,
        None,
        None,
        steps,
        tokens,
        Some(error.to_string()),
    )
    .await?;
    Err(error)
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn finalize_admitted_program(
    state: &AppState,
    spend_reader: &stdb_client::StdbClient,
    org_id: u64,
    company_id: u64,
    run_id: u64,
    run_key: String,
    agent_id: u64,
    requested_skill_key: &str,
    loaded_skill_key: String,
    program_ref: &str,
    objective: &str,
    actor_skill_access: &ActorSkillAccess<'_>,
    envelope_authority: &ExecutionEnvelopeAuthority,
    execution_envelope: &TrustedExecutionEnvelope,
    tool_ctx: &ToolContext,
    review_provider: &dyn DecisionProvider,
    evidence_claim_ids: Vec<u64>,
    program: GovernedProgramOutcome,
) -> Result<RunSkillResponse> {
    // Re-resolve immediately after execution and before any final content,
    // wait state or approval summary can be released to the caller.
    verify_current_execution_authority(envelope_authority, execution_envelope, tool_ctx).await?;
    if let Err(error) = actor_skill_access.require(requested_skill_key).await {
        let steps = load_run_step_count(state.stdb.as_ref(), org_id, company_id, run_id).await?;
        let tokens = load_run_tokens(spend_reader, org_id, company_id, run_id).await?;
        complete_run(
            state.stdb.as_ref(),
            org_id,
            company_id,
            run_id,
            "failed",
            None,
            None,
            None,
            steps,
            tokens,
            Some(error.to_string()),
        )
        .await?;
        return Err(error.into());
    }
    let trace_step_offset =
        load_run_step_count(state.stdb.as_ref(), org_id, company_id, run_id).await?;
    let durable_step_count = persist_governed_trace(
        state.stdb.as_ref(),
        org_id,
        company_id,
        run_id,
        program_ref,
        trace_step_offset,
        &program.trace,
    )
    .await?;

    let review = if matches!(&program.stop, GovernedProgramStop::Completed) {
        let result = RunReviewProgram::new(review_provider)
            .review(objective, &program)
            .await?;
        StdbRunReviewRecorder {
            writer: state.stdb.as_ref(),
        }
        .record(org_id, company_id, run_id, program_ref, &result)
        .await?;
        Some(result)
    } else {
        None
    };

    if let Some(review) = &review {
        if review.disposition != RunReviewDisposition::Healthy {
            set_run_wait_state(
                state.stdb.as_ref(),
                org_id,
                company_id,
                run_id,
                "agent_settled",
            )
            .await?;
            let rationale = review
                .rationale
                .clone()
                .unwrap_or_else(|| format!("independent review: {:?}", review.disposition));
            verify_current_execution_authority(envelope_authority, execution_envelope, tool_ctx)
                .await?;
            return Ok(RunSkillResponse {
                run_id,
                run_key,
                status: "agent_settled".to_string(),
                summary: rationale,
                artifacts: Vec::new(),
                citations: Vec::new(),
                steps: program
                    .trace
                    .into_iter()
                    .enumerate()
                    .map(|(index, step)| RunSkillStepSummary {
                        step_no: trace_step_offset + (index + 1) as u32,
                        tool: step.kind.to_string(),
                        duration_ms: 0,
                        summary: step.summary,
                    })
                    .collect(),
                agent_id,
                skill_key: loaded_skill_key,
                evidence_claim_ids,
                verification: None,
                provenance: None,
            });
        }
    }

    let (status, summary, terminal_error) = match &program.stop {
        GovernedProgramStop::Completed => (
            "completed".to_string(),
            program
                .final_content
                .clone()
                .unwrap_or_else(|| format!("governed {} completed", requested_skill_key)),
            None,
        ),
        GovernedProgramStop::EarlyStop(reason) => (
            "completed".to_string(),
            format!("governed program stopped deterministically: {reason:?}"),
            None,
        ),
        GovernedProgramStop::PendingApproval {
            capability,
            reason,
            draft_id,
        } => {
            set_run_wait_state(
                state.stdb.as_ref(),
                org_id,
                company_id,
                run_id,
                "awaiting_approval",
            )
            .await?;
            let summary = match draft_id {
                Some(id) => format!("{capability} awaits approval (draft #{id}): {reason}"),
                None => format!("{capability} awaits approval: {reason}"),
            };
            ("awaiting_approval".to_string(), summary, None)
        }
        GovernedProgramStop::Clarification { prompt, .. } => {
            set_run_wait_state(
                state.stdb.as_ref(),
                org_id,
                company_id,
                run_id,
                "agent_settled",
            )
            .await?;
            ("agent_settled".to_string(), prompt.clone(), None)
        }
        GovernedProgramStop::ReviewRequired(reason) => {
            set_run_wait_state(
                state.stdb.as_ref(),
                org_id,
                company_id,
                run_id,
                "agent_settled",
            )
            .await?;
            ("agent_settled".to_string(), reason.clone(), None)
        }
        GovernedProgramStop::Denied(reason) | GovernedProgramStop::UnableToProgress(reason) => {
            ("failed".to_string(), reason.clone(), Some(reason.clone()))
        }
    };

    if matches!(status.as_str(), "completed" | "failed") {
        complete_run(
            state.stdb.as_ref(),
            org_id,
            company_id,
            run_id,
            &status,
            Some(summary.clone()),
            None,
            None,
            durable_step_count,
            load_run_tokens(spend_reader, org_id, company_id, run_id).await?,
            terminal_error,
        )
        .await?;
    }

    verify_current_execution_authority(envelope_authority, execution_envelope, tool_ctx).await?;
    Ok(RunSkillResponse {
        run_id,
        run_key,
        status,
        summary,
        artifacts: Vec::new(),
        citations: Vec::new(),
        steps: program
            .trace
            .into_iter()
            .enumerate()
            .map(|(index, step)| RunSkillStepSummary {
                step_no: trace_step_offset + (index + 1) as u32,
                tool: step.kind.to_string(),
                duration_ms: 0,
                summary: step.summary,
            })
            .collect(),
        agent_id,
        skill_key: loaded_skill_key,
        evidence_claim_ids,
        verification: None,
        provenance: None,
    })
}
