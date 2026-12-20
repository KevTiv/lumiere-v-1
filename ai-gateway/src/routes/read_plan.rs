//! Interpret the question. Only explicit skill offers need configuration reads.
//! No tool invocation, provider dispatch or mutation is possible on this route.
use axum::{extract::State, http::HeaderMap, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::AppResult,
    harness::read_plan::{plan, PlanUi, ReadPlan},
    orchestrator::chat_estimate,
    state::AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    query: String,
    locale: Option<String>,
    module: Option<String>,
    agent_id: Option<u64>,
    #[serde(default)]
    ui_action_offers: Vec<String>,
}

pub(crate) async fn post(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> AppResult<Json<Value>> {
    let actor = lumiere_auth_context::ActorContext::from_headers(&headers)?;
    let ui = PlanUi {
        module: request.module.as_deref(),
        ..Default::default()
    };
    let result = plan(&request.query, request.locale.as_deref(), &ui);
    Ok(Json(match result {
        // Never ask the browser to supply a parsed locator as evidence.
        ReadPlan::Record { .. } => json!({"plan": "record"}),
        ReadPlan::Handoff {
            skill: "finance_report_review",
            ..
        } if request
            .ui_action_offers
            .iter()
            .any(|a| a == "start_skill_run") =>
        {
            match chat_estimate::cash_review(&state, &actor, request.agent_id).await {
                Ok(estimate) => {
                    let mut offer = result.to_json();
                    offer["estimate"] = estimate;
                    offer
                }
                Err(error) => {
                    tracing::warn!(
                        org_id = actor.organization_id,
                        company_id = actor.company_id,
                        skill = "finance_report_review",
                        agent_id = request.agent_id,
                        error = %format!("{error:#}"),
                        "cash review estimate unavailable"
                    );
                    json!({"plan":"unavailable"})
                }
            }
        }
        ReadPlan::Handoff { .. } => json!({"plan":"unavailable"}),
        _ => result.to_json(),
    }))
}
