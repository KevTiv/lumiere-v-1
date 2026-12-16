use crate::ai::agents::{ai_agent, set_ai_agent_active};
use crate::ai::metered_spend::{
    ai_metered_price, configure_ai_metered_price, reserve_ai_metered_spend,
    ConfigureAiMeteredPriceParams, ReserveAiMeteredSpendParams,
};
use crate::ai::model_configuration::RegisterAiModelProfileParams;
use crate::ai::platform_defaults::*;
use crate::ai::skills::{ai_skill, ai_skill_config, AiSkill};
use crate::ai::spend::ai_spend_budget;
use crate::core::cold_tier_identity::{cold_tier_service_identity, ColdTierServiceIdentity};
use crate::core::organization::{company, Company};
use crate::core::permissions::{
    org_permission, role, OrgPermission, PermissionAction, PermissionEffect, PermissionSubject,
    Role,
};
use crate::core::users::{find_user_profile_for_organization, user_organization};
use crate::helpers::{resolve_permission, PermissionResolution};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use lumiere_policy_core::ai_skills::BUILTIN_SKILL_KEYS;
use spacetimedb::{ReducerContext, Table};

pub fn test_platform_defaults(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let original_default = ctx
        .db
        .ai_platform_default()
        .id()
        .find(1)
        .and_then(|row| row.template_id);
    set_ai_platform_default(ctx, None)?;
    let first = OrgFixture::seed_minimal(ctx)?;
    let second = OrgFixture::seed_minimal(ctx)?;
    let mut ids = Vec::new();
    for key in [
        "rag_generation",
        "form_suggestion",
        "action_draft_generation",
    ] {
        let existing = ctx
            .db
            .ai_skill()
            .ai_skill_by_org()
            .filter(&0u64)
            .find(|row| row.skill_key == key);
        let row = if let Some(row) = existing {
            row
        } else {
            ctx.db.ai_skill().insert(AiSkill {
                id: 0,
                organization_id: 0,
                skill_key: key.into(),
                name: key.into(),
                description: None,
                category: "generation".into(),
                prompt_template: "Use authorized ERP evidence".into(),
                required_tools: vec![],
                optional_tools: vec![],
                default_max_steps: 5,
                default_max_tool_calls: 5,
                output_schema: None,
                config_schema: None,
                dataset_specs: None,
                allowed_action_drafts: vec![],
                is_active: true,
                is_system: true,
                create_date: ctx.timestamp,
                write_date: ctx.timestamp,
                metadata: None,
            })
        };
        ids.push(row.id);
    }
    let profile = |model: &str, roles: Vec<String>| RegisterAiModelProfileParams {
        profile_key: "test".into(),
        profile_version: 1,
        provider: "mistral".into(),
        model: model.into(),
        allowed_roles: roles,
        temperature: Some(0.0),
        top_p: Some(1.0),
        max_tokens: 1024,
        context_window: 32000,
        timeout_ms: 30000,
        max_retries: 0,
        max_concurrency: 1,
        supports_tool_calling: true,
        supports_structured_output: true,
        supports_parallel_requests: false,
        input_cost_per_1k_microunits: Some(100),
        output_cost_per_1k_microunits: Some(200),
        per_request_cost_ceiling_microunits: None,
    };
    // Isolated fixture: the template is platform-owned; do not replace any
    // existing deployment reader bindings merely to run the native suite.
    let template = ctx.db.ai_platform_template().insert(AiPlatformTemplate {
        id: 0,
        template_key: format!("native-{}", first.organization_id),
        template_version: 1,
        generation_profile: profile(
            "mistral-small-2603",
            vec!["generation".into(), "decision".into(), "reasoning".into()],
        ),
        review_profile: profile("mistral-medium-3-5", vec!["review".into()]),
        skill_fingerprints: ids
            .iter()
            .map(|id| skill_fingerprint(&ctx.db.ai_skill().id().find(*id).expect("fixture skill")))
            .collect(),
        skill_ids: ids,
        currency: "USD".into(),
        monthly_limit_units: 5000000,
        rate_limit_per_minute: 10,
        max_enrolled_organizations: 1,
        spend_reader_identity: ctx.sender(),
        runtime_writer_identity: spacetimedb::Identity::from_byte_array([0xd7; 32]),
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });
    if set_ai_platform_default(ctx, Some(template.id)).is_ok() {
        return Err("activated Mistral without an embedding price".into());
    }
    configure_ai_metered_price(
        ctx,
        0,
        template.id,
        ConfigureAiMeteredPriceParams {
            model: "mistral-embed".into(),
            unit: "tokens".into(),
            currency: "USD".into(),
            units_per_1k: 111,
        },
    )?;
    set_ai_platform_default(ctx, Some(template.id))?;
    let catalog_snapshot = || {
        let mut rows: Vec<_> = ctx
            .db
            .ai_skill()
            .ai_skill_by_org()
            .filter(&0u64)
            .filter(|row| BUILTIN_SKILL_KEYS.contains(&row.skill_key.as_str()))
            .map(|row| (row.skill_key, row.id, row.is_active, row.is_system))
            .collect();
        rows.sort();
        rows
    };
    let catalog = catalog_snapshot();
    if !catalog
        .iter()
        .map(|(key, ..)| key.as_str())
        .eq(BUILTIN_SKILL_KEYS.iter().copied())
    {
        return Err("platform default did not provision every built-in skill exactly once".into());
    }
    set_ai_platform_default(ctx, Some(template.id))?;
    if catalog != catalog_snapshot() {
        return Err("platform default reconciliation changed existing built-in rows".into());
    }
    enroll_ai_company_defaults(ctx, first.organization_id, first.company_id)?;
    let enrollment = ctx
        .db
        .ai_managed_enrollment()
        .organization_id()
        .find(first.organization_id)
        .ok_or("enrollment missing")?;
    let agent = ctx
        .db
        .ai_agent()
        .id()
        .find(enrollment.agent_id)
        .ok_or("managed agent missing")?;
    if !agent
        .allowed_models
        .iter()
        .any(|model| model == "mistral-embed")
        || !["embedding_query", "embedding_index"]
            .iter()
            .all(|action| agent.allowed_actions.iter().any(|item| item == action))
        || !ctx
            .db
            .ai_metered_price()
            .ai_metered_price_by_org()
            .filter(&first.organization_id)
            .any(|price| {
                price.agent_id == agent.id
                    && price.model == "mistral-embed"
                    && price.unit == "tokens"
                    && price.currency == "USD"
                    && price.units_per_1k == 111
            })
    {
        return Err("fresh managed agent cannot reserve approved embeddings".into());
    }
    let writer = template.runtime_writer_identity;
    let membership = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&writer)
        .find(|row| row.organization_id == first.organization_id)
        .ok_or("writer membership missing")?;
    let writer_role = ctx
        .db
        .role()
        .id()
        .find(membership.role_id)
        .ok_or("writer role missing")?;
    let writer_profile = find_user_profile_for_organization(ctx, writer, first.organization_id)
        .ok_or("writer profile missing")?;
    if writer_profile.is_superuser
        || !writer_profile.email.is_empty()
        || !writer_profile.platform_user_id.is_empty()
    {
        return Err("runtime enrollment copied human identity or superuser authority".into());
    }
    for (resource, action, expected) in [
        ("ai_spend", "reserve", true),
        ("ai_spend", "settle", true),
        ("ai_agent_run", "write", true),
        ("ai_agent", "write", false),
        ("sale_order", "create", false),
        ("permission", "create", false),
        ("ai_spend", "reconcile", false),
    ] {
        let allowed = resolve_permission(
            ctx,
            first.organization_id,
            writer,
            writer_role.id,
            &writer_role.name,
            &writer_role.permissions,
            false,
            resource,
            action,
        ) == PermissionResolution::Allow;
        if allowed != expected {
            return Err(format!(
                "runtime writer unexpected authority: {resource}:{action}"
            ));
        }
    }
    if resolve_permission(
        ctx,
        second.organization_id,
        writer,
        writer_role.id,
        &writer_role.name,
        &writer_role.permissions,
        false,
        "ai_spend",
        "reserve",
    ) == PermissionResolution::Allow
    {
        return Err("writer authority leaked across organizations".into());
    }
    if !crate::ai::platform_runtime::can_enroll_writer(
        ctx,
        second.organization_id,
        writer,
        template.id,
    ) {
        return Err("foreign organization history blocked a fresh runtime identity".into());
    }
    ctx.db.org_permission().insert(OrgPermission {
        id: 0,
        organization_id: second.organization_id,
        subject: PermissionSubject::User(writer),
        role_id: None,
        resource: "sale_order".into(),
        action: PermissionAction::Create,
        effect: PermissionEffect::Allow,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });
    if crate::ai::platform_runtime::can_enroll_writer(
        ctx,
        second.organization_id,
        writer,
        template.id,
    ) {
        return Err("runtime enrollment would activate a dormant business grant".into());
    }
    let source = ctx
        .db
        .company()
        .id()
        .find(first.company_id)
        .ok_or("company missing")?;
    let sibling = ctx.db.company().insert(Company {
        id: 0,
        external_id: format!("managed-test-{}", first.organization_id),
        code: "managed-sibling".into(),
        ..source
    });
    enroll_ai_company_defaults(ctx, first.organization_id, sibling.id)?;
    enroll_ai_company_defaults(ctx, first.organization_id, first.company_id)?;
    let budgets: Vec<_> = ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_org()
        .filter(&first.organization_id)
        .collect();
    if budgets.len() != 1
        || ctx
            .db
            .ai_agent()
            .ai_agent_by_org()
            .filter(&first.organization_id)
            .count()
            != 1
    {
        return Err("company enrollment duplicated an agent or allowance".into());
    }
    if ctx
        .db
        .ai_skill_config()
        .ai_skill_config_by_org()
        .filter(&first.organization_id)
        .count()
        != 12
    {
        return Err("company bindings were missing or duplicated".into());
    }
    let mut budget = budgets[0].clone();
    budget.settled_units = 100;
    budget.outstanding_units = 200;
    ctx.db.ai_spend_budget().id().update(budget.clone());
    ensure_managed_period(ctx, first.organization_id, enrollment.agent_id)?;
    let after = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(budget.id)
        .ok_or("budget missing")?;
    if after.settled_units != 100 || after.outstanding_units != 200 {
        return Err("renewal reset spend".into());
    }
    // Simulate the first uncached embedding after rollover, before LLM spend
    // admission or the owner reconciliation screen has opened the new period.
    let previous_month =
        chrono::DateTime::from_timestamp_micros(ctx.timestamp.to_micros_since_unix_epoch())
            .and_then(|now| now.checked_sub_months(chrono::Months::new(1)))
            .ok_or("invalid rollover fixture timestamp")?
            .format("%Y-%m")
            .to_string();
    ctx.db
        .ai_spend_budget()
        .id()
        .update(crate::ai::spend::AiSpendBudget {
            billing_period: previous_month,
            ..after
        });
    let writer_binding = ctx
        .db
        .cold_tier_service_identity()
        .cold_tier_service_identity_by_name()
        .filter((&first.organization_id, &"ai_spend_writer".to_string()))
        .next()
        .ok_or("writer binding missing")?;
    ctx.db
        .cold_tier_service_identity()
        .platform_id()
        .update(ColdTierServiceIdentity {
            identity: ctx.sender(),
            ..writer_binding.clone()
        });
    reserve_ai_metered_spend(
        ctx,
        first.organization_id,
        ReserveAiMeteredSpendParams {
            company_id: first.company_id,
            agent_id: agent.id,
            run_id: 0,
            actor_identity: ctx.sender().to_hex().to_string(),
            request_key: format!("embedding:rollover:{}", first.organization_id),
            model: "mistral-embed".into(),
            unit: "tokens".into(),
            allowance: 1000,
        },
    )?;
    ctx.db
        .cold_tier_service_identity()
        .platform_id()
        .update(writer_binding);
    let current = ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_agent_period()
        .filter((&agent.id, &budget.billing_period))
        .next()
        .ok_or("new period was not opened")?;
    let previous = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(budget.id)
        .ok_or("previous month was lost")?;
    if current.outstanding_units != 111
        || current.settled_units != 0
        || previous.settled_units != 100
        || previous.outstanding_units != 200
    {
        return Err("embedding renewal changed prior spend or reserved the wrong amount".into());
    }
    ctx.db.role().id().update(Role {
        is_active: false,
        ..writer_role
    });
    enroll_ai_company_defaults(ctx, first.organization_id, first.company_id)?;
    if ctx
        .db
        .role()
        .id()
        .find(membership.role_id)
        .ok_or("writer role missing")?
        .is_active
    {
        return Err("enrollment retry restored revoked writer access".into());
    }
    set_ai_agent_active(ctx, first.organization_id, enrollment.agent_id, false)?;
    enroll_ai_company_defaults(ctx, second.organization_id, second.company_id)?;
    if ctx
        .db
        .ai_managed_enrollment()
        .organization_id()
        .find(second.organization_id)
        .is_some()
    {
        return Err("disabled enrollment freed the historical sponsored cap".into());
    }
    set_ai_platform_default(ctx, None)?;
    enroll_ai_company_defaults(ctx, second.organization_id, second.company_id)?;
    if ctx
        .db
        .ai_agent()
        .ai_agent_by_org()
        .filter(&second.organization_id)
        .next()
        .is_some()
    {
        return Err("missing default created an agent".into());
    }
    // Restore deployment selection, not its configuration or funding.
    set_ai_platform_default(ctx, original_default)?;
    Ok(())
}

/// Manually provisioned sponsored pools (like company-scoped alpha pool org 4097 /
/// agent 2 configured via `configure_ai_spend` without `ai_managed_enrollment`)
/// must roll over cleanly at UTC month boundaries while preserving all negative
/// security invariants (prepaid, inactive agent, unprovisioned pool, zero cap).
pub fn test_legacy_sponsored_pool_rollover(ctx: &ReducerContext) -> Result<(), String> {
    use crate::ai::agents::AiAgent;
    use crate::ai::owner_configuration::current_period;
    use crate::ai::prepaid::{ai_prepaid_account, AiPrepaidAccount};
    use crate::ai::skills::ai_agent_run;
    use crate::ai::spend::{
        ai_price_snapshot, configure_ai_spend, reserve_ai_spend, AiSpendBudget,
        ConfigureAiSpendParams, ReserveAiSpendParams,
    };

    ensure_test_superuser(ctx)?;
    let period = current_period(ctx.timestamp)?;
    let previous_month =
        chrono::DateTime::from_timestamp_micros(ctx.timestamp.to_micros_since_unix_epoch())
            .and_then(|now| now.checked_sub_months(chrono::Months::new(1)))
            .ok_or("invalid rollover fixture timestamp")?
            .format("%Y-%m")
            .to_string();

    // Helper: seed a company-scoped manually provisioned sponsored pool (no enrollment).
    let seed_legacy_pool = |label: &str| -> Result<(u64, u64, u64, u64, u64, u64), String> {
        let f = OrgFixture::seed_minimal(ctx)?;
        let run_id = super::decision_events_test::seed_run(
            ctx,
            f.organization_id,
            f.company_id,
            &format!("legacy-rollover-{label}-{}", f.organization_id),
        )?;
        let agent_id = ctx
            .db
            .ai_agent_run()
            .id()
            .find(run_id)
            .ok_or("fixture run missing")?
            .agent_id;
        let agent = ctx
            .db
            .ai_agent()
            .id()
            .find(agent_id)
            .ok_or("fixture agent missing")?;
        ctx.db.ai_agent().id().update(AiAgent {
            allowed_models: vec!["mistral-large-latest".into(), "mistral-embed".into()],
            allowed_actions: vec!["chat".into(), "embedding_query".into()],
            ..agent
        });
        configure_ai_spend(
            ctx,
            f.organization_id,
            agent_id,
            ConfigureAiSpendParams {
                billing_period: period.clone(),
                currency: "USD".into(),
                limit_units: 5_000_000,
                provider: "mistral".into(),
                model: "mistral-large-latest".into(),
                input_units_per_1k: 100,
                output_units_per_1k: 200,
            },
        )?;
        configure_ai_metered_price(
            ctx,
            f.organization_id,
            agent_id,
            ConfigureAiMeteredPriceParams {
                model: "mistral-embed".into(),
                unit: "tokens".into(),
                currency: "USD".into(),
                units_per_1k: 111,
            },
        )?;
        let budget = ctx
            .db
            .ai_spend_budget()
            .ai_spend_budget_by_agent_period()
            .filter((&agent_id, &period))
            .next()
            .ok_or("legacy fixture budget missing")?;
        // Move the budget to the previous month with recorded prior spend/holds.
        ctx.db.ai_spend_budget().id().update(AiSpendBudget {
            billing_period: previous_month.clone(),
            settled_units: 250_000,
            outstanding_units: 50_000,
            ..budget.clone()
        });
        let price_id = ctx
            .db
            .ai_price_snapshot()
            .ai_price_snapshot_by_agent()
            .filter(&agent_id)
            .next()
            .ok_or("legacy fixture price missing")?
            .id;
        Ok((
            f.organization_id,
            f.company_id,
            agent_id,
            run_id,
            budget.id,
            price_id,
        ))
    };

    // 1. Positive: metered embedding reservation rolls over a company-scoped legacy pool.
    let (org_m, company_m, agent_m, _run_m, old_budget_m, _price_m) = seed_legacy_pool("metered")?;
    let writer_key = format!("legacy-rollover-writer-{org_m}");
    ctx.db
        .cold_tier_service_identity()
        .insert(ColdTierServiceIdentity {
            platform_id: writer_key.clone(),
            organization_id: org_m,
            service_name: "ai_spend_writer".into(),
            identity: ctx.sender(),
            is_active: true,
            registered_by: ctx.sender(),
            registered_at: ctx.timestamp,
            retired_at: None,
        });
    reserve_ai_metered_spend(
        ctx,
        org_m,
        ReserveAiMeteredSpendParams {
            company_id: company_m,
            agent_id: agent_m,
            run_id: 0,
            actor_identity: ctx.sender().to_hex().to_string(),
            request_key: format!("legacy:embed:rollover:{org_m}"),
            model: "mistral-embed".into(),
            unit: "tokens".into(),
            allowance: 1_000,
        },
    )?;
    ctx.db
        .cold_tier_service_identity()
        .platform_id()
        .delete(writer_key);
    let current_m = ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_agent_period()
        .filter((&agent_m, &period))
        .next()
        .ok_or("legacy metered rollover did not create current period budget")?;
    let prior_m = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(old_budget_m)
        .ok_or("legacy metered prior budget lost")?;
    if current_m.limit_units != 5_000_000
        || current_m.currency != "USD"
        || current_m.settled_units != 0
        || current_m.outstanding_units != 111
        || prior_m.settled_units != 250_000
        || prior_m.outstanding_units != 50_000
    {
        return Err(
            "legacy metered rollover produced wrong cap/counters or altered prior month".into(),
        );
    }

    // 2. Positive: ordinary LLM reservation rolls over a company-scoped legacy pool.
    let (org_s, company_s, agent_s, run_s, old_budget_s, price_s) = seed_legacy_pool("spend")?;
    reserve_ai_spend(
        ctx,
        org_s,
        ReserveAiSpendParams {
            company_id: company_s,
            agent_id: agent_s,
            run_id: run_s,
            request_key: format!("legacy-spend-rollover-{org_s}"),
            provider: "mistral".into(),
            model: "mistral-large-latest".into(),
            billing_period: period.clone(),
            currency: "USD".into(),
            price_snapshot_id: price_s,
            input_token_allowance: 1_000,
            output_token_allowance: 1_000,
        },
    )?;
    let current_s = ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_agent_period()
        .filter((&agent_s, &period))
        .next()
        .ok_or("legacy spend rollover did not create current period budget")?;
    let prior_s = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(old_budget_s)
        .ok_or("legacy spend prior budget lost")?;
    if current_s.limit_units != 5_000_000
        || current_s.currency != "USD"
        || current_s.settled_units != 0
        || current_s.outstanding_units != 300
        || prior_s.settled_units != 250_000
        || prior_s.outstanding_units != 50_000
    {
        return Err(
            "legacy spend rollover produced wrong cap/counters or altered prior month".into(),
        );
    }

    // 3. Positive: ensure_ai_managed_allowance opens the new period with 0/0 counters
    //    and is idempotent without resetting spend.
    let (org_e, _company_e, agent_e, _run_e, _old_budget_e, _price_e) = seed_legacy_pool("ensure")?;
    ensure_ai_managed_allowance(ctx, org_e, agent_e)?;
    let current_e = ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_agent_period()
        .filter((&agent_e, &period))
        .next()
        .ok_or("ensure_ai_managed_allowance did not roll over legacy sponsored pool")?;
    if current_e.limit_units != 5_000_000
        || current_e.currency != "USD"
        || current_e.settled_units != 0
        || current_e.outstanding_units != 0
    {
        return Err("ensure_ai_managed_allowance initialized wrong rollover budget".into());
    }
    ctx.db.ai_spend_budget().id().update(AiSpendBudget {
        settled_units: 77,
        outstanding_units: 33,
        ..current_e.clone()
    });
    ensure_ai_managed_allowance(ctx, org_e, agent_e)?;
    let after_e = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(current_e.id)
        .ok_or("budget missing after idempotent ensure")?;
    if after_e.settled_units != 77 || after_e.outstanding_units != 33 {
        return Err("idempotent ensure_ai_managed_allowance reset spend counters".into());
    }

    // 4. Negative: prepaid-enabled pool must NOT auto-renew a sponsored budget.
    let (org_p, company_p, agent_p, run_p, _old_budget_p, price_p) = seed_legacy_pool("prepaid")?;
    ctx.db.ai_prepaid_account().insert(AiPrepaidAccount {
        id: 0,
        pool_key: format!("{org_p}:{agent_p}"),
        organization_id: org_p,
        agent_id: agent_p,
        currency: "USD".into(),
        is_enabled: true,
        opening_settled_units: 250_000,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
        enabled_by: Some(ctx.sender()),
        enabled_at: Some(ctx.timestamp),
    });
    ensure_ai_managed_allowance(ctx, org_p, agent_p)?;
    let prepaid_res = reserve_ai_spend(
        ctx,
        org_p,
        ReserveAiSpendParams {
            company_id: company_p,
            agent_id: agent_p,
            run_id: run_p,
            request_key: format!("legacy-prepaid-denied-{org_p}"),
            provider: "mistral".into(),
            model: "mistral-large-latest".into(),
            billing_period: period.clone(),
            currency: "USD".into(),
            price_snapshot_id: price_p,
            input_token_allowance: 1_000,
            output_token_allowance: 1_000,
        },
    );
    if prepaid_res.as_ref().err().map(String::as_str)
        != Some("current period allowance has not been provisioned")
        || ctx
            .db
            .ai_spend_budget()
            .ai_spend_budget_by_agent_period()
            .filter((&agent_p, &period))
            .next()
            .is_some()
    {
        return Err("prepaid-enabled pool unexpectedly auto-renewed sponsored allowance".into());
    }

    // 5. Negative: inactive agent must NOT auto-renew.
    let (org_i, _company_i, agent_i, _run_i, _old_budget_i, _price_i) =
        seed_legacy_pool("inactive")?;
    set_ai_agent_active(ctx, org_i, agent_i, false)?;
    ensure_ai_managed_allowance(ctx, org_i, agent_i)?;
    if ctx
        .db
        .ai_spend_budget()
        .ai_spend_budget_by_agent_period()
        .filter((&agent_i, &period))
        .next()
        .is_some()
    {
        return Err("inactive legacy agent auto-renewed a monthly budget".into());
    }

    // 6. Negative: pool with no prior budget/ceiling rejects with unprovisioned error.
    let (org_u, company_u, agent_u, run_u, old_budget_u, price_u) =
        seed_legacy_pool("unprovisioned")?;
    ctx.db.ai_spend_budget().id().delete(old_budget_u);
    ensure_ai_managed_allowance(ctx, org_u, agent_u)?;
    let unprovisioned_res = reserve_ai_spend(
        ctx,
        org_u,
        ReserveAiSpendParams {
            company_id: company_u,
            agent_id: agent_u,
            run_id: run_u,
            request_key: format!("legacy-unprovisioned-{org_u}"),
            provider: "mistral".into(),
            model: "mistral-large-latest".into(),
            billing_period: period.clone(),
            currency: "USD".into(),
            price_snapshot_id: price_u,
            input_token_allowance: 1_000,
            output_token_allowance: 1_000,
        },
    );
    if unprovisioned_res.as_ref().err().map(String::as_str)
        != Some("current period allowance has not been provisioned")
        || ctx
            .db
            .ai_spend_budget()
            .ai_spend_budget_by_agent_period()
            .filter((&agent_u, &period))
            .next()
            .is_some()
    {
        return Err("unprovisioned pool without prior budget unexpectedly rolled over".into());
    }

    // 7. Negative: prior budget with limit_units == 0 must NOT auto-renew.
    let (org_z, company_z, agent_z, run_z, old_budget_z, price_z) = seed_legacy_pool("zero")?;
    let zero_row = ctx
        .db
        .ai_spend_budget()
        .id()
        .find(old_budget_z)
        .ok_or("zero-limit fixture budget missing")?;
    ctx.db.ai_spend_budget().id().update(AiSpendBudget {
        limit_units: 0,
        ..zero_row
    });
    ensure_ai_managed_allowance(ctx, org_z, agent_z)?;
    let zero_res = reserve_ai_spend(
        ctx,
        org_z,
        ReserveAiSpendParams {
            company_id: company_z,
            agent_id: agent_z,
            run_id: run_z,
            request_key: format!("legacy-zero-limit-{org_z}"),
            provider: "mistral".into(),
            model: "mistral-large-latest".into(),
            billing_period: period.clone(),
            currency: "USD".into(),
            price_snapshot_id: price_z,
            input_token_allowance: 1_000,
            output_token_allowance: 1_000,
        },
    );
    if zero_res.as_ref().err().map(String::as_str)
        != Some("current period allowance has not been provisioned")
        || ctx
            .db
            .ai_spend_budget()
            .ai_spend_budget_by_agent_period()
            .filter((&agent_z, &period))
            .next()
            .is_some()
    {
        return Err("zero-limit prior budget unexpectedly rolled over".into());
    }

    Ok(())
}
