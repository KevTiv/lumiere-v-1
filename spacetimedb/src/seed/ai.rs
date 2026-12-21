//! Dev seed section: `ai`.

use super::helpers::{
    seed_ai_skill_certification_environment, seed_builtin_harness_skill, seed_system_skill,
};
use super::state::{SeedRef, SeedState};
use crate::ai::agents::{ai_agent, ai_team_member, AiAgent, AiTeamMember};
use crate::ai::skill_registry::{ai_skill_fixture, AiSkillFixture};
use crate::ai::skills::{ai_skill_config, ai_team_member_skill, AiSkillConfig, AiTeamMemberSkill};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_ai(ctx: &ReducerContext, state: &mut SeedState) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let company_id = state.company_id;

    // =========================================================================
    // TIER 14 — AI AGENTS
    // =========================================================================

    // ── 14.1 AI Agent Configuration ───────────────────────────────────────────
    let agent_ollama = ctx.db.ai_agent().insert(AiAgent {
        id: 0,
        organization_id: org_id,
        name: "Ollama Assistant".to_string(),
        description: Some("Local Ollama model for general ERP assistance".to_string()),
        model: "gemma4:e2b-mlx".to_string(),
        provider: "Ollama".to_string(),
        api_key_reference: None,
        temperature: 0.3,
        max_tokens: 4096,
        top_p: 1.0,
        frequency_penalty: 0.0,
        presence_penalty: 0.0,
        system_prompt: Some("You are a helpful AI assistant for Lumiere ERP.".to_string()),
        context_window: 128_000,
        is_active: true,
        is_default: true,
        allowed_models: vec!["gemma4:e2b-mlx".to_string()],
        allowed_actions: vec![
            "chat".to_string(),
            "live_read".to_string(),
            "summarize".to_string(),
            "form_suggest".to_string(),
            "action_draft".to_string(),
            "skill_run".to_string(),
            "analytics_read".to_string(),
            "analytics_run".to_string(),
            "web_search".to_string(),
        ],
        rate_limit_per_minute: 60,
        cost_per_1k_tokens: 0.0,
        monthly_budget: Some(500.0),
        monthly_spend: 0.0,
        company_id: Some(company_id),
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 14.2 AI Team Member ───────────────────────────────────────────────────
    let team_member = ctx.db.ai_team_member().insert(AiTeamMember {
        id: 0,
        organization_id: org_id,
        name: "Lumiere Assistant".to_string(),
        ai_agent_id: agent_ollama.id,
        role: "Assistant".to_string(),
        responsibilities: vec![
            "Answer user questions about Lumiere ERP".to_string(),
            "Help with data entry and navigation".to_string(),
            "Summarize reports and documents".to_string(),
        ],
        expertise_areas: vec![
            "ERP Navigation".to_string(),
            "Sales Process".to_string(),
            "Inventory Management".to_string(),
        ],
        is_active: true,
        avatar_url: Some("https://cdn.lumiere.demo/avatars/assistant.png".to_string()),
        greeting_message: Some(
            "Hello! I'm Lumiere Assistant. How can I help you today?".to_string(),
        ),
        personality: Some("Professional, helpful, and concise".to_string()),
        response_style: "Professional".to_string(),
        company_id: Some(company_id),
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 14.3 System AI skills + tenant config ─────────────────────────────────
    let report_analysis = seed_system_skill(
        ctx,
        "report_analysis",
        "Report Analysis",
        "Analyze ERP report and entity data using approved typed analytics, live snapshots, and semantic search.",
        "analytics",
        vec![
            "erp_snapshot".to_string(),
            "erp_search".to_string(),
            "analytics_summary".to_string(),
            "save_artifact".to_string(),
        ],
        vec![],
        r#"You are an ERP analytics assistant. Use approved typed analytics results, live ERP snapshots, and semantic search hits to produce concise factual summaries with cited sources.

Inputs may include:
- query or goal (required)
- entity_type + entity_id (optional focus)
- report_id / report_lines (optional report context)

Respond with grounded insights only. If data is insufficient, say so."#,
        None,
        vec![],
    );

    let process_research = seed_system_skill(
        ctx,
        "process_research",
        "Process Research",
        "Research operational process health using approved stock, purchasing, and workflow summaries.",
        "operations",
        vec![
            "erp_search".to_string(),
            "analytics_summary".to_string(),
            "save_artifact".to_string(),
        ],
        vec![],
        r#"You are an ERP operations analyst. Use approved operational summaries and semantic search to identify bottlenecks, delays, and anomalies.

Focus on state distributions, overdue items, and volume trends. Cite returned evidence in your summary."#,
        None,
        vec![],
    );

    let price_dataset_specs = r#"{"datasets":[
      {"source":"stdb_table","key":"products","table":"product","limit":1000},
      {"source":"stdb_table","key":"purchase_orders","table":"purchase_order","limit":1000},
      {"source":"stdb_table","key":"partners","table":"contact","limit":500}
    ]}"#;

    let price_search = seed_system_skill(
        ctx,
        "price_search",
        "Price Search",
        "Compare ERP product pricing with external supplier candidates and optionally draft a purchase order.",
        "procurement",
        vec![
            "erp_snapshot".to_string(),
            "erp_search".to_string(),
            "web_search".to_string(),
            "fetch_url".to_string(),
            "save_artifact".to_string(),
        ],
        vec!["action_draft".to_string()],
        r#"You are a procurement analyst. Compare internal product context with external web results.

Inputs:
- product_id (required)
- optional target_price, quantity, region, query

Rank external candidates by relevance and price signals. Cite web URLs. If confidence is high and tenant config allows, propose a purchase order draft."#,
        Some(price_dataset_specs.to_string()),
        vec!["create_purchase_order".to_string()],
    );

    let supplier_discovery = seed_system_skill(
        ctx,
        "supplier_discovery",
        "Supplier Discovery",
        "Research external suppliers for a category or product using web search and ERP vendor context.",
        "procurement",
        vec![
            "web_search".to_string(),
            "fetch_url".to_string(),
            "erp_search".to_string(),
            "save_artifact".to_string(),
        ],
        vec![],
        r#"You are a sourcing analyst. Use web search hits and ERP partner matches to recommend suppliers.

Focus on credibility, region fit, and category relevance. Always cite URLs from web results."#,
        None,
        vec![],
    );

    seed_system_skill(
        ctx,
        "daily_briefing",
        "Daily Briefing",
        "Summarize recent ERP activity, approvals, and notable changes for the operating company.",
        "operations",
        vec!["erp_search".to_string(), "save_artifact".to_string()],
        vec![],
        r#"You are an ERP operations assistant producing a daily briefing.

Use activity search results and semantic ERP hits. Group by module. Highlight items needing attention."#,
        None,
        vec![],
    );

    seed_system_skill(
        ctx,
        "import_mapping",
        "Import Mapping",
        "Suggest CSV column mappings and preview transformed rows before import execution.",
        "data",
        vec!["save_artifact".to_string()],
        vec![],
        r#"You are a data import assistant for Lumiere ERP.

Explain mapping confidence, unmapped columns, and validation warnings."#,
        None,
        vec![],
    );

    seed_system_skill(
        ctx,
        "insights_scan",
        "Insights Scan",
        "Run read-only anomaly detectors across ERP tables and summarize findings.",
        "analytics",
        vec!["erp_search".to_string(), "save_artifact".to_string()],
        vec![],
        r#"You are an ERP insights analyst. Review detector output and semantic search hits.

Prioritize high-severity findings and cite related records."#,
        None,
        vec![],
    );

    ctx.db.ai_skill_config().insert(AiSkillConfig {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        skill_id: report_analysis.id,
        is_enabled: true,
        config_json: "{\"default_limit\":10,\"max_snapshots\":3,\"max_output_rows\":500}"
            .to_string(),
        custom_instructions: None,
        tool_overrides: vec![],
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.ai_skill_config().insert(AiSkillConfig {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        skill_id: process_research.id,
        is_enabled: true,
        config_json: "{\"max_output_rows\":500}".to_string(),
        custom_instructions: None,
        tool_overrides: vec![],
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.ai_skill_config().insert(AiSkillConfig {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        skill_id: price_search.id,
        is_enabled: true,
        config_json: "{\"currency\":\"EUR\",\"max_price_delta_pct\":15,\"preferred_supplier_domains\":[],\"blocked_domains\":[],\"match_on\":[\"sku\",\"product_name\"],\"require_existing_vendor\":false,\"min_confidence\":0.7,\"max_web_results\":8}".to_string(),
        custom_instructions: None,
        tool_overrides: vec![],
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.ai_skill_config().insert(AiSkillConfig {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        skill_id: supplier_discovery.id,
        is_enabled: true,
        config_json:
            "{\"regions\":[],\"categories\":[],\"blocked_domains\":[],\"max_web_results\":8}"
                .to_string(),
        custom_instructions: None,
        tool_overrides: vec![],
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.ai_team_member_skill().insert(AiTeamMemberSkill {
        id: 0,
        organization_id: org_id,
        team_member_id: team_member.id,
        skill_id: report_analysis.id,
        is_default: true,
        module_hint: Some("reports".to_string()),
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
    });

    ctx.db.ai_team_member_skill().insert(AiTeamMemberSkill {
        id: 0,
        organization_id: org_id,
        team_member_id: team_member.id,
        skill_id: price_search.id,
        is_default: false,
        module_hint: Some("inventory".to_string()),
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
    });

    // ── Phase 1 harness skill registry (report_composer) ──────────────────────
    let report_composer = seed_system_skill(
        ctx,
        "report_composer",
        "Report Composer",
        "Compose typed owner-report summaries from catalog previews with policy enforcement.",
        "reporting",
        vec![
            "named_resource_read".to_string(),
            "save_artifact".to_string(),
        ],
        vec![],
        r#"You are a green read-only report composer. Fetch typed owner-report previews for the selected company/date/timezone and summarize totals with citations."#,
        None,
        vec![],
    );

    let report_composer_expected_output = serde_json::json!({
        "reportKey": "daily_business_summary_v1",
        "title": "Daily Business Summary",
        "items": [
            {
                "companyId": company_id,
                "label": "sales_gross",
                "valueMinorUnits": 1000,
                "currencyId": 1,
                "scale": 2
            },
            {
                "companyId": company_id,
                "label": "purchases_gross",
                "valueMinorUnits": 300,
                "currencyId": 1,
                "scale": 2
            },
            {
                "companyId": company_id,
                "label": "receipts",
                "valueMinorUnits": 900,
                "currencyId": 1,
                "scale": 2
            },
            {
                "companyId": company_id,
                "label": "disbursements",
                "valueMinorUnits": 200,
                "currencyId": 1,
                "scale": 2
            },
            {
                "companyId": company_id,
                "label": "fees_and_tax",
                "valueMinorUnits": 100,
                "currencyId": 1,
                "scale": 2
            },
            {
                "companyId": company_id,
                "label": "net_cash_flow",
                "valueMinorUnits": 700,
                "currencyId": 1,
                "scale": 2
            }
        ]
    })
    .to_string();
    let report_composer_fixture = ctx.db.ai_skill_fixture().insert(AiSkillFixture {
        id: 0,
        fixture_key: format!("{}:{}:daily-summary-smoke", org_id, report_composer.id),
        organization_id: org_id,
        skill_id: report_composer.id,
        name: "Daily summary smoke".to_string(),
        description: Some("Canonical report composer output shape for daily summary".to_string()),
        input_json: serde_json::json!({
            "companyId": company_id,
            "date": "2026-07-10",
            "reportKey": "daily_business_summary_v1",
            "timezone": "UTC"
        })
        .to_string(),
        expected_output_json: report_composer_expected_output,
        created_by: seeder,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    let report_preview = serde_json::json!({
        "organizationId": org_id,
        "companyId": company_id,
        "content": {
            "currency": {"currencyId": 1, "minorUnitScale": 2},
            "report": {
                "totals": {
                    "salesGross": {"minorUnits": 1000},
                    "purchasesGross": {"minorUnits": 300},
                    "receipts": {"minorUnits": 900},
                    "disbursements": {"minorUnits": 200},
                    "feesAndTax": {"minorUnits": 100},
                    "netCashFlow": {"minorUnits": 700}
                }
            }
        }
    })
    .to_string();
    let report_virtual_files = serde_json::json!({
        "reports/daily_business_summary_v1/preview.json": report_preview
    })
    .to_string();
    seed_ai_skill_certification_environment(
        ctx,
        org_id,
        report_composer.id,
        &report_composer_fixture,
        seeder,
        "report-composer-smoke-v1",
        "{}",
        &report_virtual_files,
        "synthetic-report-preview-v1",
    );

    // ── Phase 1 harness skill registry (low_stock) ──────────────────────────
    let low_stock = seed_system_skill(
        ctx,
        "low_stock",
        "Low Stock Scan",
        "Scan inventory for products at or below reorder threshold with policy enforcement.",
        "inventory",
        vec!["named_resource_read".to_string()],
        vec![],
        r#"You are a green read-only inventory scanner. List products with quantity on hand at or below the reorder threshold for the selected company."#,
        None,
        vec![],
    );

    let low_stock_expected_output = serde_json::json!({
        "items": [{
            "organization_id": org_id,
            "company_id": company_id,
            "product_id": 20,
            "sku": "W-20",
            "name": "Widget",
            "quantity_on_hand": 2.0,
            "reorder_level": 5.0
        }]
    })
    .to_string();
    let low_stock_fixture = ctx.db.ai_skill_fixture().insert(AiSkillFixture {
        id: 0,
        fixture_key: format!("{}:{}:low-stock-smoke", org_id, low_stock.id),
        organization_id: org_id,
        skill_id: low_stock.id,
        name: "Low stock smoke".to_string(),
        description: Some("Canonical low stock output shape for inventory scan".to_string()),
        input_json: r#"{"location_id":4,"threshold":5.0}"#.to_string(),
        expected_output_json: low_stock_expected_output,
        created_by: seeder,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    let low_stock_dataset = serde_json::json!({
        "inventory.low_stock.v1": {
            "organizationId": org_id,
            "companyId": company_id,
            "data": {
                "products": [{
                    "organizationId": org_id,
                    "companyId": company_id,
                    "id": 20,
                    "defaultCode": "W-20",
                    "name": "Widget",
                    "reorderingMinQty": 5.0
                }],
                "stockQuants": [{
                    "organizationId": org_id,
                    "companyId": company_id,
                    "productId": 20,
                    "locationId": 4,
                    "quantity": 2.0
                }]
            }
        }
    })
    .to_string();
    seed_ai_skill_certification_environment(
        ctx,
        org_id,
        low_stock.id,
        &low_stock_fixture,
        seeder,
        "low-stock-smoke-v1",
        &low_stock_dataset,
        "{}",
        "synthetic-low-stock-v1",
    );

    // ── Phase 5 distributor read-only controls ────────────────────────────
    seed_builtin_harness_skill(
        ctx,
        org_id,
        seeder,
        "credit_hold_summary",
        "Credit Exposure Review",
        "Summarize outstanding customer receivables for a human credit-hold review; it cannot release a hold or change an order.",
        r#"{"minimum_outstanding":0.01}"#,
        r#"{"items":[]}"#,
    );
    seed_builtin_harness_skill(
        ctx,
        org_id,
        seeder,
        "delivery_run_summary",
        "Delivery Run Review",
        "Summarize scoped outgoing pickings for a human delivery review; it cannot assign, validate, or cancel a picking.",
        r#"{"include_done":false}"#,
        r#"{"items":[]}"#,
    );

    state.agent_ollama = SeedRef {
        id: agent_ollama.id,
    };

    Ok(())
}
