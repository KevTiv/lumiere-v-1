use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::sync::Arc;
use uuid::Uuid;

use super::super::{
    intelligence::GenerationRequest,
    intelligence_router::generate_routed_for_run,
    model_configuration::StdbModelConfigurationStore,
    output_gate::{
        admit_structured_output, persist_or_withhold_generated_output, GeneratedOutputDraft,
        PublicationIdentity,
    },
    spend_admission::StdbSpendLedger,
    text_answer_gate::TextEvidence,
};
use super::{
    helpers::{
        build_web_search_query, extract_query, price_comparison_from_web,
        reject_legacy_analytics_sql, resolve_allowed_tools,
    },
    types::{RunSkillRequest, RunSkillResponse, RunSkillStepSummary, SkillArtifact},
};
use crate::{
    ai_agent::{
        enforce_chargeable_limits, ensure_allowed_action, ensure_model_allowed,
        ensure_within_budget, resolve_agent,
    },
    harness::ActorCredentials,
    orchestrator::skill_loader::{
        complete_run, create_run, intelligence_policy_ref, load_skill, LoadedSkill,
    },
    state::AppState,
    tools::{
        registry::ToolRegistry,
        types::{SkillCitation, ToolContext},
    },
};

pub async fn run_skill(state: &AppState, req: RunSkillRequest) -> Result<RunSkillResponse> {
    if req.org_id == 0 {
        anyhow::bail!("org_id is required");
    }
    if req.company_id == 0 {
        anyhow::bail!("company_id is required");
    }
    let skill_key = req.skill_key.trim();
    if skill_key.is_empty() {
        anyhow::bail!("skill_key is required");
    }
    crate::harness::legacy_fence::ensure_legacy_orchestrator_allowed(skill_key)
        .map_err(|message| anyhow::anyhow!(message))?;

    run_legacy_skill(state, req).await
}

/// Legacy bundled-skill runner. This is intentionally private so no harness
/// adapter can bypass the typed governed admission boundary.
async fn run_legacy_skill(state: &AppState, req: RunSkillRequest) -> Result<RunSkillResponse> {
    if req.org_id == 0 {
        anyhow::bail!("org_id is required");
    }
    if req.company_id == 0 {
        anyhow::bail!("company_id is required");
    }
    let skill_key = req.skill_key.trim();
    if skill_key.is_empty() {
        anyhow::bail!("skill_key is required");
    }

    let actor = req
        .stdb_token
        .as_ref()
        .zip(req.triggered_by_hex.as_ref())
        .and_then(|(token, identity)| ActorCredentials::new(token.clone(), identity.clone()).ok());
    let stdb = req
        .stdb_token
        .as_ref()
        .filter(|t| !t.trim().is_empty())
        .map(|token| state.stdb.with_token(token.clone()))
        .unwrap_or_else(|| state.stdb.as_ref().clone());

    let skill = load_skill(&stdb, req.org_id, req.company_id, skill_key).await?;
    if !skill.enabled {
        anyhow::bail!("skill '{skill_key}' is disabled for this company");
    }
    reject_legacy_analytics_sql(&req.inputs)?;

    let agent = resolve_agent(
        &stdb,
        req.org_id,
        req.agent_id,
        req.team_member_id,
        state.config.ollama_supports_tool_calling,
    )
    .await?;
    ensure_allowed_action(&agent, "skill_run")?;
    ensure_model_allowed(&agent)?;
    ensure_within_budget(&agent)?;

    let run_key = Uuid::new_v4().to_string();
    let inputs_json = serde_json::to_string(&req.inputs).context("serialize inputs")?;
    let triggered_by_hex = req
        .triggered_by_hex
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("0000000000000000000000000000000000000000000000000000000000000000")
        .to_string();

    let run_id = if skill.id > 0 {
        create_run(
            &stdb,
            req.org_id,
            req.company_id,
            &skill,
            agent.agent_id,
            req.team_member_id,
            &run_key,
            &inputs_json,
            &triggered_by_hex,
        )
        .await?
        .run_id
    } else {
        0
    };

    let registry = ToolRegistry::new();
    let allowed_tools = resolve_allowed_tools(&skill, &agent);

    let tool_ctx = ToolContext {
        state: state.clone(),
        stdb: Arc::new(stdb.clone()),
        org_id: req.org_id,
        company_id: req.company_id,
        run_id,
        skill_key: skill.skill_key.clone(),
        config_json: skill.config_json.clone(),
        inputs: req.inputs.clone(),
        allowed_action_drafts: skill.allowed_action_drafts.clone(),
        actor,
    };

    let max_steps = req
        .overrides
        .as_ref()
        .and_then(|o| o.max_steps)
        .unwrap_or(skill.default_max_steps)
        .min(12);

    let mut step_no = 0_u32;
    let mut steps: Vec<RunSkillStepSummary> = Vec::new();
    let mut citations: Vec<SkillCitation> = Vec::new();
    let mut tool_payloads: Vec<Value> = Vec::new();

    let query = extract_query(&req.inputs);

    let entity_type = req
        .inputs
        .get("entity_type")
        .or_else(|| req.inputs.get("entityType"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let entity_id = req
        .inputs
        .get("entity_id")
        .or_else(|| req.inputs.get("entityId"))
        .or_else(|| req.inputs.get("product_id"))
        .or_else(|| req.inputs.get("productId"))
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()));
    let entity_type = entity_type.or_else(|| {
        if req
            .inputs
            .get("product_id")
            .or_else(|| req.inputs.get("productId"))
            .is_some()
        {
            Some("product".to_string())
        } else {
            None
        }
    });

    if allowed_tools.iter().any(|t| t == "erp_snapshot")
        && step_no < max_steps
        && entity_type.is_some()
        && entity_id.is_some()
    {
        step_no += 1;
        let input = json!({
            "entity_type": entity_type,
            "entity_id": entity_id,
            "max_snapshots": skill.config_json.get("max_snapshots").and_then(|v| v.as_u64()).unwrap_or(3),
        });
        let output = registry
            .run_and_record(
                &stdb,
                req.org_id,
                req.company_id,
                run_id,
                step_no,
                "erp_snapshot",
                &tool_ctx,
                &input,
            )
            .await?;
        steps.push(RunSkillStepSummary {
            step_no,
            tool: "erp_snapshot".to_string(),
            duration_ms: 0,
            summary: output.summary.clone(),
        });
        citations.extend(output.citations.clone());
        tool_payloads.push(json!({ "tool": "erp_snapshot", "data": output.data }));
    }

    if allowed_tools.iter().any(|t| t == "erp_search") && step_no < max_steps && !query.is_empty() {
        step_no += 1;
        let input = json!({
            "query": query,
            "limit": skill.config_json.get("default_limit").and_then(|v| v.as_u64()).unwrap_or(8),
        });
        let output = registry
            .run_and_record(
                &stdb,
                req.org_id,
                req.company_id,
                run_id,
                step_no,
                "erp_search",
                &tool_ctx,
                &input,
            )
            .await?;
        steps.push(RunSkillStepSummary {
            step_no,
            tool: "erp_search".to_string(),
            duration_ms: 0,
            summary: output.summary.clone(),
        });
        citations.extend(output.citations.clone());
        tool_payloads.push(json!({ "tool": "erp_search", "data": output.data }));
    }

    let mut query_artifact: Option<SkillArtifact> = None;
    if allowed_tools.iter().any(|t| t == "analytics_summary") && step_no < max_steps {
        step_no += 1;
        let output = registry
            .run_and_record(
                &stdb,
                req.org_id,
                req.company_id,
                run_id,
                step_no,
                "analytics_summary",
                &tool_ctx,
                &json!({}),
            )
            .await?;
        steps.push(RunSkillStepSummary {
            step_no,
            tool: "analytics_summary".to_string(),
            duration_ms: 0,
            summary: output.summary.clone(),
        });
        tool_payloads.push(json!({ "tool": "analytics_summary", "data": output.data }));
        query_artifact = Some(SkillArtifact {
            kind: "table".to_string(),
            title: "Approved analytics summary".to_string(),
            content: output.data,
        });
    }

    let mut comparison_artifact: Option<SkillArtifact> = None;
    if allowed_tools.iter().any(|t| t == "web_search") && step_no < max_steps {
        if let Some(web_query) = build_web_search_query(&skill.skill_key, &req.inputs, &query) {
            step_no += 1;
            let output = registry
                .run_and_record(
                    &stdb,
                    req.org_id,
                    req.company_id,
                    run_id,
                    step_no,
                    "web_search",
                    &tool_ctx,
                    &json!({ "query": web_query }),
                )
                .await?;
            steps.push(RunSkillStepSummary {
                step_no,
                tool: "web_search".to_string(),
                duration_ms: 0,
                summary: output.summary.clone(),
            });
            citations.extend(output.citations.clone());
            tool_payloads.push(json!({ "tool": "web_search", "data": output.data }));
            if skill.skill_key == "price_search" {
                comparison_artifact = Some(SkillArtifact {
                    kind: "table".to_string(),
                    title: "External price candidates".to_string(),
                    content: price_comparison_from_web(&output.data),
                });
            }
        }
    }

    let (candidate_summary, tokens_used) = synthesize_summary(
        state,
        req.org_id,
        req.company_id,
        run_id,
        &agent,
        &skill,
        &query,
        &tool_payloads,
        tool_ctx.actor.as_ref(),
    )
    .await?;

    // The classic loop is also a publication boundary. Tool payloads are
    // server-produced; bind the generated prose explicitly to those exact
    // results, then persist the gate's claim assessments before exposing the
    // summary or its markdown artifact.
    let mut summary_evidence = TextEvidence::default();
    for (index, payload) in tool_payloads.iter().enumerate() {
        summary_evidence.add_ref(
            "run_tool_result",
            format!("run:{run_id}:result:{}", index + 1),
        );
        if let Some(data) = payload.get("data") {
            summary_evidence.add_json(data);
        }
    }
    let summary_draft =
        GeneratedOutputDraft::single_claim(candidate_summary, summary_evidence.refs.clone());
    let mut gated_summary = admit_structured_output(
        req.org_id,
        req.company_id,
        &summary_draft,
        &summary_evidence,
    )
    .await?;
    persist_or_withhold_generated_output(
        &mut gated_summary,
        state.stdb.as_ref(),
        state.spend_read_stdb.as_deref(),
        PublicationIdentity {
            organization_id: req.org_id,
            company_id: req.company_id,
            session_ref: format!("run:{run_id}:classic_summary"),
            event_ref: "classic_run_summary".to_string(),
            note: "classic run summary admitted by the publication gate".to_string(),
        },
    )
    .await;
    let summary = gated_summary
        .released
        .clone()
        .unwrap_or_else(|| gated_summary.withheld_notice());
    let evidence_claim_ids = gated_summary.provenance.claim_ids.clone();
    let verification = Some(gated_summary.verification.clone());
    let provenance = Some(gated_summary.provenance.clone());

    let artifact = SkillArtifact {
        kind: "markdown".to_string(),
        title: format!("{} summary", skill.name),
        content: Value::String(summary.clone()),
    };

    let mut artifacts = vec![artifact.clone()];
    if let Some(table) = query_artifact {
        artifacts.push(table);
    }
    if let Some(table) = comparison_artifact {
        artifacts.push(table);
    }

    if allowed_tools.iter().any(|t| t == "save_artifact") && step_no < max_steps {
        step_no += 1;
        let input = json!({
            "kind": "markdown",
            "title": artifact.title,
            "content": artifact.content,
        });
        let output = registry
            .run_and_record(
                &stdb,
                req.org_id,
                req.company_id,
                run_id,
                step_no,
                "save_artifact",
                &tool_ctx,
                &input,
            )
            .await?;
        steps.push(RunSkillStepSummary {
            step_no,
            tool: "save_artifact".to_string(),
            duration_ms: 0,
            summary: output.summary,
        });
    }

    let artifacts_json = serde_json::to_string(&artifacts).ok();
    let citations_json = serde_json::to_string(&citations).ok();

    if run_id > 0 {
        complete_run(
            &stdb,
            req.org_id,
            req.company_id,
            run_id,
            "completed",
            Some(summary.clone()),
            artifacts_json,
            citations_json,
            step_no,
            tokens_used,
            None,
        )
        .await?;
    }

    Ok(RunSkillResponse {
        run_id,
        run_key,
        status: "completed".to_string(),
        summary,
        artifacts,
        citations,
        steps,
        agent_id: agent.agent_id,
        skill_key: skill.skill_key,
        evidence_claim_ids,
        verification,
        provenance,
    })
}

async fn synthesize_summary(
    state: &AppState,
    org_id: u64,
    company_id: u64,
    run_id: u64,
    agent: &crate::ai_agent::ResolvedAgentConfig,
    skill: &LoadedSkill,
    query: &str,
    tool_payloads: &[Value],
    actor: Option<&ActorCredentials>,
) -> Result<(String, u32)> {
    if tool_payloads.is_empty() {
        return Ok((
            "No ERP data was retrieved for this skill run. Provide a query and/or entity focus."
                .to_string(),
            0,
        ));
    }

    enforce_chargeable_limits(state.agent_rate_limiter.as_ref(), org_id, agent)
        .map_err(|violation| anyhow::Error::new(violation))?;

    let tool_context = serde_json::to_string_pretty(tool_payloads).unwrap_or_default();
    let custom = skill
        .custom_instructions
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| format!("\nTenant instructions:\n{s}"))
        .unwrap_or_default();

    let system = format!(
        "{}\n\n{}\n{custom}\n\nUse only the tool results below. Be concise and cite entity ids when present.",
        agent.system_prompt, skill.prompt_template
    );

    let user = if query.is_empty() {
        format!("Skill: {}\n\nTool results:\n{}", skill.name, tool_context)
    } else {
        format!(
            "Skill: {}\nUser request: {}\n\nTool results:\n{}",
            skill.name, query, tool_context
        )
    };

    if run_id == 0 {
        anyhow::bail!(
            "classic skill synthesis requires a durable run; sync the bundled skill before execution"
        );
    }
    let spend_reader = state
        .spend_read_stdb
        .as_deref()
        .context("spend_read_stdb is required for routed generation")?;
    let model_store = StdbModelConfigurationStore {
        reader: state.stdb.as_ref(),
    };
    let ledger = StdbSpendLedger {
        writer: state.stdb.as_ref(),
        reader: spend_reader,
    };
    let intelligence_policy_ref = intelligence_policy_ref(&skill.config_json)?;
    let transport =
        crate::providers::privacy::PrivacyCheckedLlm::for_scope(state, org_id, company_id, actor);
    transport.require_generation().await?;
    let response = generate_routed_for_run(
        &model_store,
        &ledger,
        org_id,
        company_id,
        run_id,
        agent,
        intelligence_policy_ref.as_deref(),
        &transport,
        GenerationRequest {
            objective: user,
            context: json!({"tool_results": tool_payloads}),
            format: "concise grounded ERP skill summary".to_string(),
            response_format: crate::orchestrator::intelligence::GenerationResponseFormat::Text,
            instructions: Some(system),
            max_tokens: Some(agent.max_tokens.min(2048)),
        },
    )
    .await
    .context("skill synthesis LLM")?;

    let tokens_used = response.input_tokens.saturating_add(response.output_tokens);
    Ok((response.content.trim().to_string(), tokens_used))
}
