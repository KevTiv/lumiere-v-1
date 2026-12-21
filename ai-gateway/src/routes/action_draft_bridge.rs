//! Harness action-draft bridge — persists red skill proposals as pending drafts.

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    ai_agent::{ensure_allowed_action, resolve_agent},
    ai_spend::{self, input_request_key, RequestKind, SpendReader},
    error::{AppError, AppResult},
    harness::{
        audit::{hash_serializable, hash_value, DecisionOutcome, PolicyDecision},
        data_scope_resolver::ResourceRegistry,
        policy_engine::{PolicyControlledRequest, PolicyEngine},
        red_action_drafts::{
            CREATE_PURCHASE_ORDER_DRAFT_SKILL_KEY, CREATE_SALE_ORDER_DRAFT_SKILL_KEY,
        },
        release_registry::load_builtin_execution_manifest,
        skill_registry::SkillRegistry,
    },
    orchestrator::skill_access::ActorSkillAccess,
    orchestrator::skill_loader::{complete_run, create_or_recover_generation_surface_run},
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayActionDraftBridgeRequest {
    pub execution: Value,
    pub candidate_output: Option<Value>,
    pub stdb_token: String,
    pub identity_hex: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayActionDraftBridgeResponse {
    pub decision: PolicyDecision,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub async fn post_bridge(
    State(state): State<AppState>,
    Json(req): Json<GatewayActionDraftBridgeRequest>,
) -> AppResult<Json<GatewayActionDraftBridgeResponse>> {
    if req.stdb_token.trim().is_empty() {
        return Err(AppError::BadRequest("stdb_token is required".into()));
    }

    let mut controlled_request: PolicyControlledRequest =
        serde_json::from_value(serde_json::json!({
            "execution": req.execution,
            "candidate_output": req.candidate_output.unwrap_or(Value::Null),
        }))
        .map_err(|e| AppError::BadRequest(format!("invalid policy request: {e}")))?;

    // Hash the same scoped input the action builder will persist.
    let company = controlled_request.execution.company_id;
    if let Some(input) = controlled_request.execution.input.as_object_mut() {
        if input
            .get("company_id")
            .is_some_and(|id| id.as_u64() != Some(company))
        {
            return Err(AppError::BadRequest(
                "order belongs to another company".into(),
            ));
        }
        input.insert("company_id".into(), Value::from(company));
    }
    let controlled_request_hash = hash_serializable(&controlled_request);
    let organization_id = controlled_request.execution.organization_id;
    let company_id = controlled_request.execution.company_id;
    let skill_key = controlled_request.execution.skill.skill_key.clone();
    let identity_hex = req.identity_hex.as_deref().unwrap_or_default();
    let skill_access = ActorSkillAccess::new(
        &state,
        organization_id,
        company_id,
        &req.stdb_token,
        identity_hex,
    )?;
    skill_access.require(&skill_key).await?;
    let skill_version = controlled_request.execution.skill.version;
    let correlation_id = controlled_request.execution.correlation_id.clone();
    let run_inputs = serde_json::to_string(&serde_json::json!({
        "surface": "harness_action_draft_bridge",
        "correlation_id": correlation_id,
        "skill_key": skill_key,
        "skill_version": skill_version,
        "controlled_request_hash": controlled_request_hash,
        "approval_workflow": "draft_review_v1",
    }))
    .map_err(|error| AppError::BadRequest(format!("invalid run inputs: {error}")))?;

    // Other built-in skills also check the effective tenant and company binding.
    let registry = if matches!(
        skill_key.as_str(),
        CREATE_SALE_ORDER_DRAFT_SKILL_KEY | CREATE_PURCHASE_ORDER_DRAFT_SKILL_KEY
    ) {
        SkillRegistry::built_in()
    } else {
        let manifest = load_builtin_execution_manifest(
            &state.stdb,
            organization_id,
            company_id,
            &skill_key,
            skill_version,
        )
        .await
        .map_err(AppError::Forbidden)?;
        SkillRegistry::exact(manifest)
    };

    let policy = PolicyEngine::new(registry, ResourceRegistry::built_in());
    let decision = policy.execute_controlled(controlled_request);

    let draft_id = if decision.decision.outcome == DecisionOutcome::DraftOnly {
        if let Some(proposal) = &decision.action_draft {
            let input: Value = serde_json::from_str(&proposal.params_json)
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            if let Err(message) = crate::harness::red_action_drafts::validate_order_fields(
                &proposal.reducer_name,
                &input,
            ) {
                return Ok(Json(GatewayActionDraftBridgeResponse {
                    decision: decision.decision,
                    draft_id: None,
                    error: Some(message),
                }));
            }
            if skill_key != "action_draft_generation" {
                skill_access.require("action_draft_generation").await?;
            }
            let draft_writer = state.stdb.with_token(req.stdb_token);
            let run_writer = state.stdb.as_ref();
            let reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
                AppError::Internal(
                    "spend_read_stdb is required for exact draft readback".to_string(),
                )
            })?;
            let agent = resolve_agent(
                run_writer,
                organization_id,
                None,
                None,
                state.config.ollama_supports_tool_calling,
            )
            .await
            .map_err(|error| AppError::Internal(error.to_string()))?;
            ensure_allowed_action(&agent, "action_draft")
                .map_err(|error| AppError::Forbidden(error.to_string()))?;
            let run_key = bridge_run_key(organization_id, company_id, &correlation_id)?;
            let run = create_or_recover_generation_surface_run(
                run_writer,
                organization_id,
                company_id,
                "action_draft_generation",
                agent.agent_id,
                None,
                &run_key,
                &run_inputs,
                identity_hex,
            )
            .await
            .map_err(|error| AppError::Internal(error.to_string()))?;
            match persist_draft(
                &draft_writer,
                reader,
                organization_id,
                company_id,
                run.run_id,
                identity_hex,
                proposal,
                &decision.decision,
            )
            .await
            {
                // The module parks this run atomically with the request link.
                Ok(id) => Some(id),
                Err(message) => {
                    let _ = complete_run(
                        run_writer,
                        organization_id,
                        company_id,
                        run.run_id,
                        "failed",
                        None,
                        None,
                        None,
                        1,
                        0,
                        Some(message.clone()),
                    )
                    .await;
                    return Ok(Json(GatewayActionDraftBridgeResponse {
                        decision: decision.decision.clone(),
                        draft_id: None,
                        error: Some(message),
                    }));
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    Ok(Json(GatewayActionDraftBridgeResponse {
        decision: decision.decision,
        draft_id,
        error: None,
    }))
}

fn bridge_run_key(
    organization_id: u64,
    company_id: u64,
    correlation_id: &str,
) -> AppResult<String> {
    if correlation_id.trim().is_empty() {
        return Err(AppError::BadRequest("correlation_id is required".into()));
    }
    Ok(format!(
        "harness-action-draft:{}",
        hash_value(&serde_json::json!({
            "surface": "harness_action_draft_bridge",
            "organization_id": organization_id,
            "company_id": company_id,
            "correlation_id": correlation_id,
        }))
    ))
}

/// The policy engine owns the decision and the canonical input. Never trust a
/// model-supplied risk classification, approver, or correction plan.
pub(super) fn order_governance(
    policy: &PolicyDecision,
    reducer: &str,
    input: &Value,
) -> Result<Value, String> {
    let correction = match (policy.skill.skill_key.as_str(), reducer) {
        (CREATE_SALE_ORDER_DRAFT_SKILL_KEY, "create_sale_order") => {
            "Use the standard sales-order cancellation workflow before fulfillment."
        }
        (CREATE_PURCHASE_ORDER_DRAFT_SKILL_KEY, "create_purchase_order") => {
            "Cancel the draft purchase order through Purchasing before confirmation or receipt."
        }
        _ => return Err("unreviewed order draft binding".into()),
    };
    if policy.outcome != DecisionOutcome::DraftOnly || policy.hashes.input_hash != hash_value(input)
    {
        return Err("the reviewed input does not match the proposed order".into());
    }
    Ok(serde_json::json!({
        "risk": "red",
        "skill_key": policy.skill.skill_key,
        "skill_version": policy.skill.version,
        "policy_decision_hash": policy.hashes.request_hash,
        "source_snapshot_hash": policy.hashes.input_hash,
        "diff_hash": hash_value(input),
        "required_approver_permission": "ai_action_draft:write",
        "correction_plan": correction,
    }))
}

async fn persist_draft(
    writer: &stdb_client::StdbClient,
    reader: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
    run_id: u64,
    identity_hex: &str,
    proposal: &crate::harness::audit::ActionDraftProposal,
    policy: &PolicyDecision,
) -> Result<u64, String> {
    let input = serde_json::from_str(&proposal.params_json)
        .map_err(|e| format!("invalid draft parameters: {e}"))?;
    let mut governance_metadata = order_governance(policy, &proposal.reducer_name, &input)?;
    governance_metadata["approval_channel"] = Value::from("harness_action_draft_bridge");
    governance_metadata["run_id"] = Value::from(run_id);
    governance_metadata["identity_hex"] = Value::from(identity_hex);
    governance_metadata["review_batch_size"] = Value::from(1);
    let params = serde_json::json!({
        "reducer_name": proposal.reducer_name,
        "params_json": proposal.params_json,
        "summary": proposal.summary,
        "confidence": 1.0,
        "elevated": proposal.elevated,
        "warnings_json": if proposal.warnings.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&proposal.warnings)
                .map_err(|error| format!("serialize action draft warnings: {error}"))?)
        },
        "source_query": Value::Null,
        "ui_context_json": Value::Null,
        "expires_at": Value::Null,
        "metadata": Some(governance_metadata.to_string()),
    });
    let request_key = bridge_draft_request_key(run_id, proposal, &policy.hashes.request_hash)?;

    ai_spend::create_run_action_draft(
        writer,
        organization_id,
        company_id,
        run_id,
        &request_key,
        params,
    )
    .await
    .map_err(|error| format!("create run-correlated action draft failed: {error}"))?;

    SpendReader::new(reader)
        .draft_request(organization_id, company_id, run_id, &request_key)
        .await
        .map_err(|error| format!("read exact action draft effect failed: {error}"))?
        .map(|request| request.draft_id)
        .ok_or_else(|| {
            format!("run-correlated action draft is not visible for request {request_key}")
        })
}

fn bridge_draft_request_key(
    run_id: u64,
    proposal: &crate::harness::audit::ActionDraftProposal,
    policy_decision_hash: &str,
) -> Result<String, String> {
    let request_input = serde_json::json!({
        "surface": "harness_action_draft_bridge",
        "reducer_name": proposal.reducer_name,
        "params_json": proposal.params_json,
        "summary": proposal.summary,
        "policy_decision_hash": policy_decision_hash,
    });
    input_request_key(RequestKind::Draft, run_id, &request_input)
        .map_err(|error| format!("build stable draft request key: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::audit::ActionDraftProposal;

    fn proposal() -> ActionDraftProposal {
        ActionDraftProposal {
            reducer_name: "create_sale_order".to_string(),
            params_json: r#"{"company_id":7,"customer_id":11}"#.to_string(),
            summary: "Create sale order draft".to_string(),
            elevated: true,
            warnings: vec!["requires approval".to_string()],
        }
    }

    #[test]
    fn replay_uses_the_same_run_scoped_request_key() {
        let draft = proposal();
        let first = bridge_draft_request_key(41, &draft, "policy-hash").expect("first key");
        let replay = bridge_draft_request_key(41, &draft, "policy-hash").expect("replay key");

        assert_eq!(first, replay);
    }

    #[test]
    fn replay_uses_the_same_durable_run_key() {
        let first = bridge_run_key(9, 7, "corr-41").expect("first run key");
        let replay = bridge_run_key(9, 7, "corr-41").expect("replay run key");

        assert_eq!(first, replay);
    }

    #[test]
    fn concurrent_replays_converge_on_one_durable_run_key() {
        let workers = (0..16)
            .map(|_| std::thread::spawn(|| bridge_run_key(9, 7, "corr-41").expect("run key")))
            .collect::<Vec<_>>();
        let keys = workers
            .into_iter()
            .map(|worker| worker.join().expect("worker result"))
            .collect::<std::collections::HashSet<_>>();

        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn durable_run_key_is_tenant_bound() {
        let first = bridge_run_key(9, 7, "corr-41").expect("first run key");
        let other_company = bridge_run_key(9, 8, "corr-41").expect("other company run key");

        assert_ne!(first, other_company);
    }

    #[test]
    fn concurrent_runs_do_not_share_request_identity() {
        let draft = proposal();
        let first = bridge_draft_request_key(41, &draft, "policy-hash").expect("first key");
        let second = bridge_draft_request_key(42, &draft, "policy-hash").expect("second key");

        assert_ne!(first, second);
    }

    #[test]
    fn changed_proposal_does_not_replay_an_existing_effect() {
        let first = proposal();
        let mut changed = proposal();
        changed.params_json = r#"{"company_id":7,"customer_id":12}"#.to_string();

        let first_key = bridge_draft_request_key(41, &first, "policy-hash").expect("first key");
        let changed_key =
            bridge_draft_request_key(41, &changed, "policy-hash").expect("changed key");

        assert_ne!(first_key, changed_key);
    }
}
