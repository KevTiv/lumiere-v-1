//! Advisory AI action draft generation. This route never executes reducers.
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::{
    ai_agent::{
        enforce_chargeable_limits, ensure_allowed_action, ensure_model_allowed,
        resolve_surface_agent, AgentLimitViolation,
    },
    ai_spend::{self, input_request_key, RequestKind, SpendReader},
    error::{AppError, AppResult},
    harness::red_action_drafts::{validate_draft_selection, CREATE_SALE_ORDER},
    harness::snapshot::{
        fetch_authorized_live_snapshots, filter_entity_refs_by_allowed_types, ActorCredentials,
        EntityRef, LiveSnapshot,
    },
    orchestrator::skill_access::ActorSkillAccess,
    orchestrator::{
        intelligence::EvidenceRef,
        intelligence_router::run_catalogued_generation_surface,
        model_configuration::StdbModelConfigurationStore,
        output_gate::{
            admit_structured_output, persist_or_withhold_generated_output, GeneratedOutputDraft,
            PublicationIdentity,
        },
        skill_loader::{
            complete_run, create_generation_surface_run, set_run_wait_state, GovernedRunRef,
        },
        spend_admission::StdbSpendLedger,
        text_answer_gate::{TextAnswerProvenance, TextAnswerVerification, TextEvidence},
    },
    state::AppState,
};

const ACTION_DRAFT_MAX_TOKENS: u32 = 2048;

#[derive(Debug)]
enum DraftActionsError {
    Limit(AgentLimitViolation),
    AgentResolution(AppError),
    Other(String),
}

impl DraftActionsError {
    fn other(message: impl Into<String>) -> Self {
        Self::Other(message.into())
    }

    fn from_agent_resolution(error: anyhow::Error) -> Self {
        Self::AgentResolution(AppError::from_agent_resolution(error))
    }

    fn from_generation(error: anyhow::Error) -> Self {
        Self::AgentResolution(AppError::from_generation(error))
    }
}

impl From<AgentLimitViolation> for DraftActionsError {
    fn from(value: AgentLimitViolation) -> Self {
        Self::Limit(value)
    }
}
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct ActionUiContext {
    pub route: Option<String>,
    pub module: Option<String>,
    pub entity_type: Option<String>,
    pub entity_id: Option<String>,
    pub selection_summary: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ActionDraftRequest {
    pub org_id: Option<u64>,
    pub company_id: u64,
    pub query: String,
    pub ui_context: Option<ActionUiContext>,
    #[serde(default)]
    pub allowed_reducers: Vec<String>,
    #[serde(default)]
    pub allowed_entity_types: Vec<String>,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub stdb_token: String,
    pub identity_hex: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ActionDraft {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_id: Option<u64>,
    pub reducer_name: String,
    pub params_json: Value,
    pub confidence: f32,
    pub warnings: Vec<String>,
    pub summary: String,
    pub elevated: bool,
    /// Admission for the human-facing explanation only. Params remain an
    /// advisory pending draft and are never execution authority.
    pub explanation_verification: TextAnswerVerification,
    /// Claim-level evidence selected for the explanation. This never grants
    /// execution authority to the pending draft.
    pub explanation_provenance: TextAnswerProvenance,
}

#[derive(Debug, Serialize)]
pub struct ActionDraftResponse {
    pub drafts: Vec<ActionDraft>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grounding_snapshots: Option<Vec<LiveSnapshot>>,
}

struct GeneratedDraftBatch {
    drafts: Vec<ActionDraft>,
    run: GovernedRunRef,
    step_count: u32,
    total_tokens: u32,
}

#[derive(Debug)]
pub(crate) struct ActionCatalogEntry {
    reducer_name: &'static str,
    elevated: bool,
    param_fields: &'static [&'static str],
    keywords: &'static [&'static str],
}

const ACTION_CATALOG: &[ActionCatalogEntry] = &[
    ActionCatalogEntry {
        reducer_name: "create_task",
        elevated: false,
        param_fields: &[
            "company_id",
            "name",
            "description",
            "priority",
            "state",
            "kanban_state",
            "project_id",
            "partner_id",
            "date_deadline",
            "metadata",
        ],
        keywords: &["task", "todo", "follow up", "follow-up", "remind"],
    },
    ActionCatalogEntry {
        reducer_name: CREATE_SALE_ORDER,
        elevated: true,
        param_fields: &[
            "company_id",
            "partner_id",
            "partner_invoice_id",
            "partner_shipping_id",
            "pricelist_id",
            "currency_id",
            "warehouse_id",
            "order_lines",
            "origin",
            "client_order_ref",
            "note",
            "metadata",
        ],
        keywords: &["quote", "quotation", "sale order", "sales order"],
    },
    ActionCatalogEntry {
        reducer_name: "create_purchase_order",
        elevated: true,
        param_fields: &[
            "company_id",
            "partner_id",
            "currency_id",
            "picking_type_id",
            "order_lines",
            "origin",
            "notes",
            "metadata",
        ],
        keywords: &["purchase", "rfq", "vendor", "buy"],
    },
];

fn clean_json_response(text: &str) -> &str {
    text.trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim()
}

fn catalog_schema_json(entries: &[&ActionCatalogEntry]) -> String {
    let schema: Vec<Value> = entries
        .iter()
        .map(|entry| {
            json!({
                "reducer_name": entry.reducer_name,
                "elevated": entry.elevated,
                "param_fields": entry.param_fields,
            })
        })
        .collect();
    serde_json::to_string_pretty(&schema).unwrap_or_else(|_| "[]".to_string())
}

fn build_action_draft_prompt(
    req: &ActionDraftRequest,
    entries: &[&ActionCatalogEntry],
    grounding_snapshots: Option<&[LiveSnapshot]>,
) -> String {
    let schema = catalog_schema_json(entries);
    let ui_context = req
        .ui_context
        .as_ref()
        .and_then(|ctx| serde_json::to_string_pretty(ctx).ok())
        .unwrap_or_else(|| "{}".to_string());
    let grounding = grounding_snapshots
        .map(|snapshots| {
            serde_json::to_string_pretty(snapshots).unwrap_or_else(|_| "[]".to_string())
        })
        .unwrap_or_else(|| "[]".to_string());

    format!(
        "Organization id: {org_id}\nCompany id: {company_id}\n\nAllowed reducer catalog (only use reducers listed here):\n{schema}\n\nUI context:\n{ui_context}\n\nLive ERP snapshots (authoritative when present):\n{grounding}\n\nUser request:\n{query}\n\nReturn ONLY valid JSON matching this shape:\n{{\"drafts\":[{{\"reducer_name\":\"create_task\",\"params_json\":{{\"company_id\":{company_id}}},\"confidence\":0.0,\"warnings\":[\"note\"],\"summary\":\"short human summary\"}}]}}\nRules:\n- Include company_id in every params_json.\n- Use numeric ids from live snapshots when available.\n- Never invent partner/product ids when snapshots lack them; add warnings instead.\n- order_lines must be JSON arrays when included.\n- Drafts are advisory; do not claim execution.\n- Prefer one best draft unless the user clearly asks for multiple actions.",
        org_id = req.org_id.unwrap_or(0),
        company_id = req.company_id,
        schema = schema,
        ui_context = ui_context,
        grounding = grounding,
        query = req.query.trim(),
    )
}

fn sanitize_draft_params(
    entry: &ActionCatalogEntry,
    company_id: u64,
    raw: &Value,
) -> Map<String, Value> {
    let mut params = Map::new();
    let Some(raw_obj) = raw.as_object() else {
        params.insert("company_id".to_string(), json!(company_id));
        return params;
    };

    for key in entry.param_fields {
        let Some(value) = raw_obj.get(*key) else {
            continue;
        };
        if *key == "order_lines" {
            if value.is_array() {
                params.insert(key.to_string(), value.clone());
            }
            continue;
        }
        params.insert(key.to_string(), value.clone());
    }

    params.insert("company_id".to_string(), json!(company_id));
    params
}

pub(crate) fn parse_llm_drafts(
    req: &ActionDraftRequest,
    entries: &[&ActionCatalogEntry],
    raw: &Value,
) -> Result<Vec<ActionDraft>, String> {
    let Some(raw_drafts) = raw.get("drafts").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };

    let mut drafts = Vec::new();
    for raw_draft in raw_drafts {
        let Some(reducer_name) = raw_draft
            .get("reducer_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        let Some(entry) = entries
            .iter()
            .copied()
            .find(|entry| entry.reducer_name == reducer_name)
        else {
            continue;
        };

        let raw_params = raw_draft.get("params_json").unwrap_or(&Value::Null);
        validate_draft_selection(entry.reducer_name, raw_params)?;
        let params = sanitize_draft_params(entry, req.company_id, raw_params);
        let mut warnings = raw_draft
            .get("warnings")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        warnings.extend(validate_params(entry, req.company_id, &params));

        let confidence = raw_draft
            .get("confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.5)
            .clamp(0.0, 1.0) as f32;
        let summary = raw_draft
            .get("summary")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!(
                    "Draft {} from the user request; no reducer was executed.",
                    entry.reducer_name
                )
            });

        drafts.push(ActionDraft {
            draft_id: None,
            reducer_name: entry.reducer_name.to_string(),
            params_json: Value::Object(params),
            confidence,
            warnings,
            summary,
            elevated: entry.elevated,
            explanation_verification: TextAnswerVerification {
                outcome: crate::orchestrator::text_answer_gate::TextAnswerOutcome::RequiresReview,
                methods: vec!["deterministic"],
                limitations: Vec::new(),
                reason: Some(
                    "explanation admission is performed at the output boundary".to_string(),
                ),
            },
            explanation_provenance: TextAnswerProvenance::withheld(
                "explanation admission is performed at the output boundary",
            ),
        });
    }

    Ok(drafts)
}

async fn draft_actions_llm(
    state: &AppState,
    req: &ActionDraftRequest,
    grounding_snapshots: Option<&[LiveSnapshot]>,
    skill_access: &ActorSkillAccess<'_>,
) -> Result<GeneratedDraftBatch, DraftActionsError> {
    let org_id = req
        .org_id
        .filter(|id| *id > 0)
        .ok_or_else(|| DraftActionsError::other("org_id is required for LLM draft generation"))?;
    let actor = ActorCredentials::new(req.stdb_token.clone(), req.identity_hex.clone())
        .map_err(DraftActionsError::from_generation)?;
    let transport =
        crate::providers::privacy::PrivacyCheckedLlm::new(state, org_id, req.company_id, &actor);
    transport
        .require_generation()
        .await
        .map_err(DraftActionsError::from_generation)?;
    let entries =
        allowed_catalog_entries(&req.allowed_reducers).map_err(DraftActionsError::other)?;
    if entries.is_empty() {
        return Err(DraftActionsError::other(
            "no action-draft reducers are available",
        ));
    }

    let agent = resolve_surface_agent(
        &state.stdb,
        org_id,
        req.company_id,
        "action_draft_generation",
        req.agent_id,
        req.team_member_id,
        state.config.ollama_supports_tool_calling,
    )
    .await
    .map_err(DraftActionsError::from_agent_resolution)?;

    ensure_allowed_action(&agent, "action_draft")
        .map_err(|e| DraftActionsError::other(e.to_string()))?;
    ensure_model_allowed(&agent).map_err(|e| DraftActionsError::other(e.to_string()))?;
    enforce_chargeable_limits(state.agent_rate_limiter.as_ref(), org_id, &agent)?;

    let prompt = build_action_draft_prompt(req, &entries, grounding_snapshots);
    let system = format!(
        "{}\n\nYou propose ERP action drafts from natural language. Return schema-constrained JSON only. Never execute reducers or claim mutations occurred.",
        agent.system_prompt
    );

    let spend_reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        DraftActionsError::other("spend_read_stdb is required for routed generation")
    })?;
    let run_inputs = json!({
        "surface": "action_draft_generation",
        "query": req.query.clone(),
        "allowed_reducers": req.allowed_reducers.clone(),
        "allowed_entity_types": req.allowed_entity_types.clone(),
    });
    let run = create_generation_surface_run(
        state.stdb.as_ref(),
        org_id,
        req.company_id,
        "action_draft_generation",
        agent.agent_id,
        req.team_member_id,
        &serde_json::to_string(&run_inputs).map_err(|e| DraftActionsError::other(e.to_string()))?,
        &req.identity_hex,
    )
    .await
    .map_err(DraftActionsError::from_generation)?;
    let model_store = StdbModelConfigurationStore {
        reader: state.stdb.as_ref(),
    };
    let ledger = StdbSpendLedger {
        writer: state.stdb.as_ref(),
        reader: spend_reader,
    };
    let program = run_catalogued_generation_surface(
        &model_store,
        &ledger,
        state.stdb.as_ref(),
        state.stdb.as_ref(),
        org_id,
        req.company_id,
        &run,
        &agent,
        &transport,
        "action_draft_generation",
        prompt,
        json!({
            "allowed_reducers": entries.iter().map(|entry| entry.reducer_name).collect::<Vec<_>>(),
            "grounded": grounding_snapshots.is_some(),
        }),
        Some(system),
        Some(agent.max_tokens.min(ACTION_DRAFT_MAX_TOKENS)),
        skill_access,
    )
    .await;
    let program = match program {
        Ok(outcome) => outcome,
        Err(error) => {
            let _ = complete_run(
                state.stdb.as_ref(),
                org_id,
                req.company_id,
                run.run_id,
                "failed",
                None,
                None,
                None,
                0,
                0,
                Some(error.to_string()),
            )
            .await;
            return Err(DraftActionsError::from_generation(error));
        }
    };
    let total_tokens = program
        .generation_input_tokens
        .saturating_add(program.generation_output_tokens);
    let Some(generated) = program.released_content() else {
        set_run_wait_state(
            state.stdb.as_ref(),
            org_id,
            req.company_id,
            run.run_id,
            "agent_settled",
        )
        .await
        .map_err(|error| DraftActionsError::other(error.to_string()))?;
        return Err(DraftActionsError::other(
            "generated action drafts require review before release",
        ));
    };
    let model_json: Value = match serde_json::from_str(clean_json_response(generated)) {
        Ok(value) => value,
        Err(error) => {
            let _ = complete_run(
                state.stdb.as_ref(),
                org_id,
                req.company_id,
                run.run_id,
                "failed",
                None,
                None,
                None,
                1,
                total_tokens,
                Some(format!("invalid generated action draft JSON: {error}")),
            )
            .await;
            return Err(DraftActionsError::other(format!(
                "failed to parse action draft JSON: {error}"
            )));
        }
    };
    let drafts = match parse_llm_drafts(req, &entries, &model_json) {
        Ok(drafts) => drafts,
        Err(error) => {
            let _ = complete_run(
                state.stdb.as_ref(),
                org_id,
                req.company_id,
                run.run_id,
                "failed",
                None,
                None,
                None,
                1,
                total_tokens,
                Some(error.clone()),
            )
            .await;
            return Err(DraftActionsError::other(error));
        }
    };
    Ok(GeneratedDraftBatch {
        drafts,
        run,
        step_count: program.trace.len() as u32,
        total_tokens,
    })
}

fn non_empty(value: &str) -> bool {
    !value.trim().is_empty()
}

fn catalog_entry(reducer_name: &str) -> Option<&'static ActionCatalogEntry> {
    ACTION_CATALOG
        .iter()
        .find(|entry| entry.reducer_name == reducer_name)
}

pub(crate) fn allowed_catalog_entries(
    allowed_reducers: &[String],
) -> Result<Vec<&'static ActionCatalogEntry>, String> {
    if allowed_reducers.is_empty() {
        return Ok(ACTION_CATALOG.iter().collect());
    }

    let mut entries = Vec::new();
    for reducer in allowed_reducers {
        let reducer = reducer.trim();
        let Some(entry) = catalog_entry(reducer) else {
            return Err(format!("unknown allowed reducer: {reducer}"));
        };
        if !entries
            .iter()
            .any(|existing: &&ActionCatalogEntry| existing.reducer_name == entry.reducer_name)
        {
            entries.push(entry);
        }
    }
    Ok(entries)
}

#[cfg(test)]
fn choose_catalog_entry<'a>(
    query: &str,
    ui_context: Option<&ActionUiContext>,
    entries: &'a [&'static ActionCatalogEntry],
) -> Option<&'a ActionCatalogEntry> {
    let haystack = format!(
        "{} {} {} {} {}",
        query,
        ui_context
            .and_then(|ctx| ctx.route.as_deref())
            .unwrap_or_default(),
        ui_context
            .and_then(|ctx| ctx.module.as_deref())
            .unwrap_or_default(),
        ui_context
            .and_then(|ctx| ctx.entity_type.as_deref())
            .unwrap_or_default(),
        ui_context
            .and_then(|ctx| ctx.selection_summary.as_deref())
            .unwrap_or_default()
    )
    .to_ascii_lowercase();

    entries
        .iter()
        .copied()
        .find(|entry| {
            entry
                .keywords
                .iter()
                .any(|keyword| haystack.contains(keyword))
        })
        .or_else(|| entries.first().copied())
}

fn add_if_allowed(
    params: &mut Map<String, Value>,
    entry: &ActionCatalogEntry,
    key: &str,
    value: Value,
) {
    if entry.param_fields.contains(&key) {
        params.insert(key.to_string(), value);
    }
}

fn title_from_query(query: &str) -> String {
    let trimmed = query.trim();
    let without_prefix = trimmed
        .strip_prefix("create")
        .or_else(|| trimmed.strip_prefix("Create"))
        .unwrap_or(trimmed)
        .trim();
    let title: String = without_prefix.chars().take(120).collect();
    if title.is_empty() {
        "Review AI-proposed action".to_string()
    } else {
        title
    }
}

fn build_params(
    entry: &ActionCatalogEntry,
    company_id: u64,
    query: &str,
    ui_context: Option<&ActionUiContext>,
) -> Map<String, Value> {
    let mut params = Map::new();
    add_if_allowed(&mut params, entry, "company_id", json!(company_id));
    add_if_allowed(
        &mut params,
        entry,
        "metadata",
        json!({ "source": "ai_gateway_action_draft" }),
    );

    match entry.reducer_name {
        "create_task" => {
            add_if_allowed(&mut params, entry, "name", json!(title_from_query(query)));
            add_if_allowed(&mut params, entry, "description", json!(query.trim()));
            add_if_allowed(&mut params, entry, "priority", json!("1"));
            add_if_allowed(&mut params, entry, "state", json!("InProgress"));
            add_if_allowed(&mut params, entry, "kanban_state", json!("normal"));
            if let Some(entity_type) = ui_context.and_then(|ctx| ctx.entity_type.as_deref()) {
                if entity_type == "project_project" {
                    if let Some(project_id) = ui_context
                        .and_then(|ctx| ctx.entity_id.as_deref())
                        .and_then(|id| id.parse::<u64>().ok())
                    {
                        add_if_allowed(&mut params, entry, "project_id", json!(project_id));
                    }
                }
            }
        }
        "create_sale_order" => {
            add_if_allowed(&mut params, entry, "origin", json!("AI action draft"));
            add_if_allowed(&mut params, entry, "note", json!(query.trim()));
            add_if_allowed(&mut params, entry, "order_lines", json!([]));
        }
        "create_purchase_order" => {
            add_if_allowed(&mut params, entry, "origin", json!("AI action draft"));
            add_if_allowed(&mut params, entry, "notes", json!(query.trim()));
            add_if_allowed(&mut params, entry, "order_lines", json!([]));
        }
        _ => {}
    }

    params
}

fn validate_params(
    entry: &ActionCatalogEntry,
    company_id: u64,
    params: &Map<String, Value>,
) -> Vec<String> {
    let mut warnings = Vec::new();

    for key in params.keys() {
        if !entry.param_fields.contains(&key.as_str()) {
            warnings.push(format!("removed unsupported param field: {key}"));
        }
    }

    match params.get("company_id").and_then(Value::as_u64) {
        Some(param_company_id) if param_company_id == company_id => {}
        Some(_) => warnings.push("draft company_id did not match request company_id".to_string()),
        None => warnings.push(
            "draft includes no company_id param; caller must keep company scope flat".to_string(),
        ),
    }

    if entry.elevated {
        warnings.push(
            "elevated reducer: requires explicit human approval before execution".to_string(),
        );
    }

    warnings
}

fn snapshot_candidates_from_ui_context(ui_context: Option<&ActionUiContext>) -> Vec<EntityRef> {
    let Some(ctx) = ui_context else {
        return Vec::new();
    };
    let Some(entity_type) = ctx.entity_type.as_deref().filter(|value| !value.is_empty()) else {
        return Vec::new();
    };
    let Some(entity_id) = ctx
        .entity_id
        .as_deref()
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|id| *id > 0)
    else {
        return Vec::new();
    };

    vec![EntityRef {
        entity_type: entity_type.to_string(),
        entity_id,
        priority: 1.0,
    }]
}

async fn fetch_grounding_snapshots(
    state: &AppState,
    req: &ActionDraftRequest,
) -> AppResult<Option<Vec<LiveSnapshot>>> {
    let Some(org_id) = req.org_id.filter(|id| *id > 0) else {
        return Ok(None);
    };
    let allowed =
        (!req.allowed_entity_types.is_empty()).then_some(req.allowed_entity_types.as_slice());
    let candidates = filter_entity_refs_by_allowed_types(
        snapshot_candidates_from_ui_context(req.ui_context.as_ref()),
        allowed,
    );
    if candidates.is_empty() {
        return Ok(None);
    }
    let actor = ActorCredentials::new(req.stdb_token.clone(), req.identity_hex.clone())
        .map_err(|error| AppError::Forbidden(error.to_string()))?;
    let snapshots =
        fetch_authorized_live_snapshots(state, &actor, org_id, req.company_id, &candidates)
            .await
            .map_err(|error| AppError::Internal(error.to_string()))?;
    Ok((!snapshots.is_empty()).then_some(snapshots))
}

fn enrich_drafts_with_grounding(drafts: &mut [ActionDraft], snapshots: &[LiveSnapshot]) {
    for draft in drafts.iter_mut() {
        draft.warnings.push(format!(
            "grounded against {} live snapshot(s) from current ERP state",
            snapshots.len()
        ));
        if let Some(snapshot) = snapshots.first() {
            draft.summary = format!(
                "{} (grounded on {} #{})",
                draft.summary.trim_end_matches('.'),
                snapshot.entity_type.replace('_', " "),
                snapshot.entity_id
            );
        }
    }
}

pub(crate) fn require_generated_drafts(drafts: &[ActionDraft]) -> Result<(), String> {
    if drafts.is_empty() {
        return Err("AI produced no admissible action draft. No draft was created.".into());
    }
    Ok(())
}

// Legacy deterministic fixtures are not a fallback from paid model generation.
#[cfg(test)]
fn draft_actions_stub(req: &ActionDraftRequest) -> Result<Vec<ActionDraft>, String> {
    let entries = allowed_catalog_entries(&req.allowed_reducers)?;
    let Some(entry) = choose_catalog_entry(&req.query, req.ui_context.as_ref(), &entries) else {
        return Ok(Vec::new());
    };

    let params = build_params(entry, req.company_id, &req.query, req.ui_context.as_ref());
    let warnings = validate_params(entry, req.company_id, &params);
    let confidence = if warnings
        .iter()
        .any(|w| w.contains("company_id did not match"))
    {
        0.0
    } else if entry.elevated {
        0.62
    } else {
        0.74
    };

    Ok(vec![ActionDraft {
        draft_id: None,
        reducer_name: entry.reducer_name.to_string(),
        params_json: Value::Object(params),
        confidence,
        warnings,
        summary: format!(
            "Draft {} from the user request; no reducer was executed.",
            entry.reducer_name
        ),
        elevated: entry.elevated,
        explanation_verification: TextAnswerVerification {
            outcome: crate::orchestrator::text_answer_gate::TextAnswerOutcome::RequiresReview,
            methods: vec!["deterministic"],
            limitations: Vec::new(),
            reason: Some("explanation admission is performed at the output boundary".to_string()),
        },
        explanation_provenance: TextAnswerProvenance::withheld(
            "explanation admission is performed at the output boundary",
        ),
    }])
}

fn draft_request_input(draft: &ActionDraft, index: usize) -> Value {
    json!({
        "surface": "action_draft_generation",
        "index": index,
        "reducer_name": draft.reducer_name,
        "params_json": draft.params_json,
        "summary": draft.summary,
        "confidence": draft.confidence,
        "elevated": draft.elevated,
        "warnings": draft.warnings,
    })
}

async fn persist_generated_drafts(
    state: &AppState,
    req: &ActionDraftRequest,
    run_id: u64,
    drafts: &mut [ActionDraft],
) -> Result<(), String> {
    let organization_id = req
        .org_id
        .filter(|id| *id > 0)
        .ok_or_else(|| "org_id is required for draft persistence".to_string())?;
    let reader = state
        .spend_read_stdb
        .as_deref()
        .ok_or_else(|| "spend_read_stdb is required for exact draft readback".to_string())?;
    let reader = SpendReader::new(reader);

    for (index, draft) in drafts.iter_mut().enumerate() {
        let request_input = draft_request_input(draft, index);
        let request_key = input_request_key(RequestKind::Draft, run_id, &request_input)
            .map_err(|error| format!("build stable draft request key: {error}"))?;
        let metadata = serde_json::to_string(&json!({
            "run_id": run_id,
            "request_key": request_key,
            "surface": "action_draft_generation",
            "explanation_verification": draft.explanation_verification,
            "explanation_provenance": draft.explanation_provenance,
        }))
        .map_err(|error| format!("serialize action draft metadata: {error}"))?;
        let params = json!({
            "reducer_name": draft.reducer_name,
            "params_json": serde_json::to_string(&draft.params_json)
                .map_err(|error| format!("serialize action draft params: {error}"))?,
            "summary": draft.summary,
            "confidence": draft.confidence,
            "elevated": draft.elevated,
            "warnings_json": if draft.warnings.is_empty() {
                None
            } else {
                Some(serde_json::to_string(&draft.warnings)
                    .map_err(|error| format!("serialize action draft warnings: {error}"))?)
            },
            "source_query": Some(req.query.clone()),
            "ui_context_json": req.ui_context.as_ref().map(|context| {
                serde_json::to_string(context).unwrap_or_else(|_| "{}".to_string())
            }),
            "expires_at": Value::Null,
            "metadata": Some(metadata),
        });
        ai_spend::create_run_action_draft(
            state.stdb.as_ref(),
            organization_id,
            req.company_id,
            run_id,
            &request_key,
            params,
        )
        .await
        .map_err(|error| format!("persist run-correlated action draft: {error}"))?;
        let request = reader
            .draft_request(organization_id, req.company_id, run_id, &request_key)
            .await
            .map_err(|error| format!("read exact action draft effect: {error}"))?
            .ok_or_else(|| {
                format!("run-correlated action draft is not visible for {request_key}")
            })?;
        draft.draft_id = Some(request.draft_id);
    }
    Ok(())
}

async fn fail_generated_run(
    state: &AppState,
    req: &ActionDraftRequest,
    batch: &GeneratedDraftBatch,
    reason: String,
) {
    if let Some(organization_id) = req.org_id.filter(|id| *id > 0) {
        let _ = complete_run(
            state.stdb.as_ref(),
            organization_id,
            req.company_id,
            batch.run.run_id,
            "failed",
            None,
            None,
            None,
            batch.step_count,
            batch.total_tokens,
            Some(reason),
        )
        .await;
    }
}

pub async fn post_draft(
    State(state): State<AppState>,
    Json(req): Json<ActionDraftRequest>,
) -> AppResult<Json<ActionDraftResponse>> {
    if req.company_id == 0 {
        return Err(AppError::BadRequest("company_id is required".into()));
    }
    if !non_empty(&req.query) {
        return Err(AppError::BadRequest("query must not be empty".into()));
    }
    let org_id = req
        .org_id
        .ok_or_else(|| AppError::BadRequest("org_id is required".into()))?;
    let skill_access = ActorSkillAccess::new(
        &state,
        org_id,
        req.company_id,
        &req.stdb_token,
        &req.identity_hex,
    )?;
    skill_access.require("action_draft_generation").await?;

    let grounding_snapshots = fetch_grounding_snapshots(&state, &req).await?;

    let mut batch = match draft_actions_llm(
        &state,
        &req,
        grounding_snapshots.as_deref(),
        &skill_access,
    )
    .await
    {
        Ok(batch) => batch,
        Err(DraftActionsError::Limit(violation)) => return Err(violation.into_app_error()),
        Err(DraftActionsError::AgentResolution(error)) => return Err(error),
        Err(DraftActionsError::Other(err)) => {
            return Err(AppError::Internal(format!(
                "action draft generation failed before stable persistence: {err}"
            )));
        }
    };
    if let Err(reason) = require_generated_drafts(&batch.drafts) {
        fail_generated_run(&state, &req, &batch, reason.clone()).await;
        return Err(AppError::Unavailable(reason));
    }
    let drafts = &mut batch.drafts;

    if let Some(ref snapshots) = grounding_snapshots {
        enrich_drafts_with_grounding(drafts, snapshots);
    }

    // Gate the prose before it can cross the BFF and be persisted by the
    // client as an action-draft explanation. Live snapshots are server-owned
    // evidence; the user/model request is not.
    let mut evidence = TextEvidence::default();
    evidence.add_user_text(&req.query);
    if let Some(snapshots) = grounding_snapshots.as_deref() {
        for snapshot in snapshots {
            evidence.add_ref(
                "live_snapshot",
                format!("{}:{}", snapshot.entity_type, snapshot.entity_id),
            );
            evidence.add_json(&snapshot.row);
            for relation in &snapshot.relations {
                for row in &relation.rows {
                    evidence.add_json(row);
                }
            }
        }
    }
    let support_refs: Vec<EvidenceRef> = evidence.refs.clone();
    let publication_id = uuid::Uuid::new_v4();
    for (index, draft) in drafts.iter_mut().enumerate() {
        let structured =
            GeneratedOutputDraft::single_claim(draft.summary.clone(), support_refs.clone());
        let mut gated = match admit_structured_output(
            req.org_id.unwrap_or_default(),
            req.company_id,
            &structured,
            &evidence,
        )
        .await
        {
            Ok(gated) => gated,
            Err(error) => {
                let reason = format!("action-draft explanation gate failed: {error}");
                fail_generated_run(&state, &req, &batch, reason.clone()).await;
                return Err(AppError::Internal(reason));
            }
        };
        persist_or_withhold_generated_output(
            &mut gated,
            state.stdb.as_ref(),
            state.spend_read_stdb.as_deref(),
            PublicationIdentity {
                organization_id: req.org_id.unwrap_or_default(),
                company_id: req.company_id,
                session_ref: format!("action-draft:{publication_id}:{}", index + 1),
                event_ref: "action_draft_explanation".to_string(),
                note: "action-draft explanation admitted by the publication gate".to_string(),
            },
        )
        .await;
        draft.explanation_verification = gated.verification.clone();
        draft.explanation_provenance = gated.provenance;
        if let Some(released) = gated.released {
            draft.summary = released;
        } else {
            draft.summary =
                "Action draft explanation withheld pending evidence review.".to_string();
        }
    }

    if let Err(error) = skill_access.require("action_draft_generation").await {
        fail_generated_run(&state, &req, &batch, error.to_string()).await;
        return Err(error.into());
    }
    if let Err(error) =
        persist_generated_drafts(&state, &req, batch.run.run_id, &mut batch.drafts).await
    {
        fail_generated_run(&state, &req, &batch, error.clone()).await;
        return Err(AppError::Internal(error));
    }

    let organization_id = req.org_id.unwrap_or_default();
    if let Err(error) = complete_run(
        state.stdb.as_ref(),
        organization_id,
        req.company_id,
        batch.run.run_id,
        "completed",
        Some(format!("generated {} action drafts", batch.drafts.len())),
        None,
        None,
        batch.step_count,
        batch.total_tokens,
        None,
    )
    .await
    {
        return Err(AppError::Internal(format!(
            "complete action-draft generation run: {error}"
        )));
    }

    tracing::info!(
        company_id = req.company_id,
        draft_count = batch.drafts.len(),
        grounding_snapshot_count = grounding_snapshots.as_ref().map_or(0, Vec::len),
        "Generated advisory action drafts"
    );

    Ok(Json(ActionDraftResponse {
        drafts: batch.drafts,
        grounding_snapshots,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_allowed_reducer() {
        let result = allowed_catalog_entries(&["drop_database".to_string()]);
        assert!(result.is_err());
    }

    #[test]
    fn invalid_model_batch_never_selects_the_first_allowed_action() {
        let req = ActionDraftRequest {
            org_id: Some(1),
            company_id: 42,
            query: "Hello".into(),
            ui_context: None,
            allowed_reducers: vec!["create_task".into()],
            allowed_entity_types: vec![],
            agent_id: None,
            team_member_id: None,
            stdb_token: "fixture-token".into(),
            identity_hex: "fixture-actor".into(),
        };
        let entries = allowed_catalog_entries(&req.allowed_reducers).unwrap();
        for raw in [
            json!({}),
            json!({"drafts": []}),
            json!({"drafts": "invalid"}),
            json!({"drafts": [{"reducer_name": "drop_database"}]}),
        ] {
            let drafts = parse_llm_drafts(&req, &entries, &raw).unwrap();
            assert!(require_generated_drafts(&drafts).is_err());
        }
    }

    #[test]
    fn task_draft_keeps_company_id_in_scope() {
        let req = ActionDraftRequest {
            org_id: Some(1),
            company_id: 42,
            query: "create task follow up with customer".to_string(),
            ui_context: None,
            allowed_reducers: vec!["create_task".to_string()],
            allowed_entity_types: Vec::new(),
            agent_id: None,
            team_member_id: None,
            stdb_token: "token".into(),
            identity_hex: "actor".into(),
        };

        let drafts = draft_actions_stub(&req).expect("drafts");
        assert_eq!(drafts[0].reducer_name, "create_task");
        assert_eq!(drafts[0].params_json["company_id"], json!(42));
        assert!(!drafts[0]
            .warnings
            .iter()
            .any(|warning| warning.contains("did not match")));
    }

    #[test]
    fn sanitize_draft_params_strips_unknown_fields() {
        let entry = catalog_entry("create_task").expect("entry");
        let params = sanitize_draft_params(
            entry,
            42,
            &json!({
                "company_id": 42,
                "name": "Follow up",
                "unexpected": true
            }),
        );
        assert_eq!(
            params.get("name").and_then(Value::as_str),
            Some("Follow up")
        );
        assert!(params.get("unexpected").is_none());
    }

    #[test]
    fn generated_sale_order_cannot_silently_discard_a_requested_state() {
        let req = ActionDraftRequest {
            org_id: Some(1),
            company_id: 42,
            query: "create an order".into(),
            ui_context: None,
            allowed_reducers: vec![CREATE_SALE_ORDER.into()],
            allowed_entity_types: Vec::new(),
            agent_id: None,
            team_member_id: None,
            stdb_token: "token".into(),
            identity_hex: "actor".into(),
        };
        let entries = allowed_catalog_entries(&req.allowed_reducers).unwrap();
        let raw = json!({"drafts": [{
            "reducer_name": CREATE_SALE_ORDER,
            "params_json": {"partner_id": 7, "state": "Confirmé"}
        }]});
        assert!(parse_llm_drafts(&req, &entries, &raw).is_err());
    }

    #[test]
    fn parse_llm_drafts_accepts_schema_constrained_output() {
        let req = ActionDraftRequest {
            org_id: Some(1),
            company_id: 42,
            query: "create task".to_string(),
            ui_context: None,
            allowed_reducers: vec!["create_task".to_string()],
            allowed_entity_types: Vec::new(),
            agent_id: None,
            team_member_id: None,
            stdb_token: "token".into(),
            identity_hex: "actor".into(),
        };
        let entries = allowed_catalog_entries(&req.allowed_reducers).expect("entries");
        let drafts = parse_llm_drafts(
            &req,
            &entries,
            &json!({
                "drafts": [{
                    "reducer_name": "create_task",
                    "params_json": { "company_id": 42, "name": "Call vendor" },
                    "confidence": 0.81,
                    "warnings": [],
                    "summary": "Create a follow-up task"
                }]
            }),
        )
        .expect("drafts");
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].params_json["name"], json!("Call vendor"));
    }

    #[test]
    fn generated_draft_request_identity_is_stable_and_effect_specific() {
        let req = ActionDraftRequest {
            org_id: Some(1),
            company_id: 42,
            query: "create task".to_string(),
            ui_context: None,
            allowed_reducers: vec!["create_task".to_string()],
            allowed_entity_types: Vec::new(),
            agent_id: None,
            team_member_id: None,
            stdb_token: "token".into(),
            identity_hex: "actor".into(),
        };
        let mut drafts = draft_actions_stub(&req).expect("drafts");
        let draft = drafts.first_mut().expect("draft");
        let first = draft_request_input(draft, 0);
        let replay = draft_request_input(draft, 0);
        let concurrent = draft_request_input(draft, 1);

        assert_eq!(
            input_request_key(RequestKind::Draft, 77, &first).expect("first key"),
            input_request_key(RequestKind::Draft, 77, &replay).expect("replay key")
        );
        assert_ne!(
            input_request_key(RequestKind::Draft, 77, &first).expect("first key"),
            input_request_key(RequestKind::Draft, 77, &concurrent).expect("concurrent key")
        );
    }
}
