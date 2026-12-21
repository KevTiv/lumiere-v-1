//! Read-only preview. Never create a run, reserve funds or call a provider here.
//! Admission repeats all checks and prices actual attempts independently.
use anyhow::{ensure, Context, Result};
use lumiere_auth_context::ActorContext;
use serde_json::{json, Value};

use super::{
    budget_park::required_units,
    governed_bootstrap::agent_company_matches,
    model_configuration::{
        IntelligenceRole, IntelligenceRouteResolver, StdbModelConfigurationStore,
    },
    skill_access::ActorSkillAccess,
    skill_loader,
    spend_admission::spend_binding_for_profile,
};
use crate::{
    ai_agent,
    ai_spend::{self, Allowance, SpendReader},
    state::AppState,
};

pub(crate) async fn cash_review(
    state: &AppState,
    actor: &ActorContext,
    requested: Option<u64>,
) -> Result<Value> {
    let key = "finance_report_review";
    let org = actor.organization_id;
    let company = actor.company_id;
    ActorSkillAccess::new(state, org, company, &actor.token, &actor.identity)?
        .require(key)
        .await?;
    let db = state.stdb.with_token(actor.token.clone());
    let skill = skill_loader::load_skill(&db, org, company, key).await?;
    ensure!(skill.enabled && skill.id != 0, "missing skill binding");
    let agent = ai_agent::resolve_agent(
        &db,
        org,
        skill_loader::skill_agent_id(&skill.config_json, requested, None)?,
        None,
        state.config.ollama_supports_tool_calling,
    )
    .await?;
    let id = agent.agent_id;
    let scope = db.query_sql(&format!("SELECT id, company_id FROM ai_agent WHERE organization_id = {org} AND id = {id} LIMIT 2")).await?;
    ensure!(
        scope.len() == 1 && agent_company_matches(&scope[0], company),
        "invalid agent scope"
    );
    ai_agent::ensure_allowed_action(&agent, "skill_run")?;
    ai_agent::ensure_model_allowed(&agent)?;
    ai_agent::ensure_within_budget(&agent)?;

    let store = StdbModelConfigurationStore { reader: &db };
    let policy = skill_loader::intelligence_policy_ref(&skill.config_json)?;
    let routes = IntelligenceRouteResolver::new_governed(&store, org, &agent, policy.as_deref())?;
    routes
        .validate_review_independence("RunReviewDisposition")
        .await?;
    let spend = SpendReader::new(
        state
            .spend_read_stdb
            .as_deref()
            .context("missing spend reader")?,
    );
    let period = ai_spend::billing_period(chrono::Utc::now());
    let budget = spend
        .budget(org, id, &period)
        .await?
        .context("missing budget")?;
    let mut total = 0u64;
    let mut prices = Vec::new();
    for (role, decision) in [
        (IntelligenceRole::Generation, None),
        (IntelligenceRole::Review, Some("RunReviewDisposition")),
    ] {
        let route = routes.resolve(role, decision).await?;
        let model = route.primary;
        ensure!(
            route.shadows.is_empty() && route.fallbacks.is_empty(),
            "variable routing"
        );
        // The resolver checks the agent's model allowlist and applies the same
        // token limits as dispatch. There is no run or reservation at preview.
        let binding = spend_binding_for_profile(&agent, &model, org, company, 0)?;
        let price = spend
            .latest_price_snapshot(org, id, &binding.provider, &binding.model, &budget.currency)
            .await?
            .context("unpriced model")?;
        let units = required_units(
            &price,
            &Allowance {
                input_tokens: binding
                    .context_window
                    .checked_sub(binding.agent_max_tokens)
                    .context("invalid token limit")?,
                output_tokens: binding.agent_max_tokens,
            },
        )?;
        total = total.checked_add(units).context("estimate overflow")?;
        prices.push(format!("{}.{}", price.id, price.version));
    }
    let committed = budget
        .settled_units
        .checked_add(budget.outstanding_units)
        .context("budget overflow")?;
    ensure!(
        committed
            .checked_add(total)
            .is_some_and(|v| v <= budget.limit_units),
        "budget unavailable"
    );
    Ok(
        json!({"agent_id":id,"estimated_units":total.to_string(),"currency":budget.currency,"prices":prices}),
    )
}
