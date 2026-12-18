//! Advisory AI action draft generation. This route never executes reducers.
mod sales_selection;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::wire_decode::clean_json_response;
use crate::{
    ai_agent::{
        enforce_chargeable_limits, ensure_allowed_action, ensure_model_allowed,
        resolve_surface_agent, AgentLimitViolation,
    },
    ai_spend::{self, input_request_key, RequestKind, SpendReader},
    error::{AppError, AppResult},
    harness::snapshot::{
        fetch_authorized_live_snapshots, filter_entity_refs_by_allowed_types, ActorCredentials,
        EntityRef, LiveSnapshot,
    },
    harness::{
        manifest::Capability,
        policy_engine::{
            ExecutionMetadata, ExecutionPlan, PlannedToolCall, PolicyControlledRequest,
            PolicyEngine, PolicyExecutionRequest,
        },
        red_action_drafts::{self, validate_draft_selection, CREATE_SALE_ORDER},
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
            claim_generation_surface_run, complete_run, create_generation_surface_run,
            set_run_wait_state, GovernedRunRef,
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
    InvalidProposal(String),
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
    pub turn_id: Option<String>,
    #[serde(default)]
    pub recover_only: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovered_draft_id: Option<u64>,
    pub run_id: u64,
    pub drafts: Vec<ActionDraft>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grounding_snapshots: Option<Vec<LiveSnapshot>>,
}

enum DraftOutcome {
    Generated(GeneratedDraftBatch),
    Recovered(u64, u64),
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
            "partner_ref",
            "order_lines",
            "origin",
            "notes",
        ],
        keywords: &["purchase", "rfq", "vendor", "buy"],
    },
];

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
    let example_reducer = entries
        .first()
        .map_or("create_task", |entry| entry.reducer_name);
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
        "Organization id: {org_id}\nCompany id: {company_id}\n\nAllowed reducer catalog (only use reducers listed here):\n{schema}\n\nUI context:\n{ui_context}\n\nLive ERP snapshots (authoritative when present):\n{grounding}\n\nUser request:\n{query}\n\nReturn ONLY valid JSON matching this shape:\n{{\"drafts\":[{{\"reducer_name\":\"{example_reducer}\",\"params_json\":{{\"company_id\":{company_id}}},\"confidence\":0.0,\"warnings\":[\"note\"],\"summary\":\"short human summary\"}}]}}\nRules:\n- Include company_id in every params_json.\n- Use only record IDs supplied by the user or present in authorized live snapshots. Never guess a record ID or infer one from a name.\n- Sales orders require partner_id, pricelist_id, currency_id and warehouse_id. Purchase orders require partner_id and currency_id. Include at least one order_lines entry with product_id, uom_id and quantity. Use only product_id, uom_id and quantity on Sales lines. Never set prices, discounts, taxes or other terms. Return exactly one order with all selected lines. If a required ID is missing, return no drafts. Never supply metadata or internal request keys.\n- Drafts are advisory; do not claim execution.\n- Prefer one best draft unless the user clearly asks for multiple actions.",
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
        if entry.elevated {
            if raw_params
                .get("company_id")
                .is_some_and(|id| id.as_u64() != Some(req.company_id))
            {
                return Err("order belongs to another company".into());
            }
            red_action_drafts::validate_order_fields(entry.reducer_name, raw_params)?;
        }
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

fn turn_key(req: &ActionDraftRequest) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let id = req
        .turn_id
        .as_deref()
        .and_then(|v| uuid::Uuid::parse_str(v).ok())
        .filter(|id| !id.is_nil())
        .ok_or("order requests require a stable turn UUID")?;
    let actor = req.identity_hex.trim().to_ascii_lowercase();
    let scope = json!([
        req.org_id,
        req.company_id,
        actor.trim_start_matches("0x"),
        id.to_string()
    ]);
    Ok(format!(
        "chat-order:{:x}",
        Sha256::digest(scope.to_string().as_bytes())
    ))
}

fn order_effect_key(run_id: u64) -> anyhow::Result<String> {
    // One immutable order per turn. The module separately binds the entire
    // generated payload to this key and rejects a conflicting retry.
    input_request_key(
        RequestKind::Draft,
        run_id,
        &json!({"surface":"chat_order","index":0}),
    )
}

async fn draft_actions_llm(
    state: &AppState,
    req: &ActionDraftRequest,
    grounding_snapshots: Option<&[LiveSnapshot]>,
    skill_access: &ActorSkillAccess<'_>,
) -> Result<DraftOutcome, DraftActionsError> {
    let org_id = req
        .org_id
        .filter(|id| *id > 0)
        .ok_or_else(|| DraftActionsError::other("org_id is required for LLM draft generation"))?;
    let actor = ActorCredentials::new(req.stdb_token.clone(), req.identity_hex.clone())
        .map_err(DraftActionsError::from_generation)?;
    let mut entries =
        allowed_catalog_entries(&req.allowed_reducers).map_err(DraftActionsError::other)?;
    if req.allowed_reducers.is_empty() {
        entries.retain(|entry| !entry.elevated);
    }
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
    let order = entries.iter().any(|e| e.elevated);
    if order && req.allowed_reducers.len() != 1 || !order && req.recover_only {
        return Err(DraftActionsError::InvalidProposal(
            "Select one order command per turn.".into(),
        ));
    }
    let system = format!(
        "{}\n\nYou propose ERP action drafts from natural language. Return schema-constrained JSON only. Never execute reducers or claim mutations occurred.",
        agent.system_prompt
    );

    let spend_reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        DraftActionsError::other("spend_read_stdb is required for routed generation")
    })?;
    let run_inputs = json!({
        "approval_workflow": "draft_review_v1",
        "surface": "action_draft_generation",
        "query": req.query.clone(),
        "allowed_reducers": req.allowed_reducers.clone(),
        "allowed_entity_types": req.allowed_entity_types.clone(),
        "ui_context": req.ui_context,
        "requested_agent": req.agent_id,
    });
    let run = if order {
        let key = turn_key(req).map_err(DraftActionsError::InvalidProposal)?;
        let (run, fresh) = claim_generation_surface_run(
            state.stdb.as_ref(),
            org_id,
            req.company_id,
            "action_draft_generation",
            agent.agent_id,
            req.team_member_id,
            &key,
            &run_inputs.to_string(),
            &req.identity_hex,
            req.recover_only,
        )
        .await
        .map_err(DraftActionsError::from_generation)?;
        if !fresh {
            let effect =
                order_effect_key(run.run_id).map_err(DraftActionsError::from_generation)?;
            let request = SpendReader::new(spend_reader).draft_request(org_id, req.company_id, run.run_id, &effect)
                .await.map_err(DraftActionsError::from_generation)?
                .ok_or_else(|| DraftActionsError::InvalidProposal("No saved proposal is available for this turn yet. Check the original request before starting another.".into()))?;
            return Ok(DraftOutcome::Recovered(run.run_id, request.draft_id));
        }
        run
    } else {
        create_generation_surface_run(
            state.stdb.as_ref(),
            org_id,
            req.company_id,
            "action_draft_generation",
            agent.agent_id,
            req.team_member_id,
            &serde_json::to_string(&run_inputs)
                .map_err(|e| DraftActionsError::other(e.to_string()))?,
            &req.identity_hex,
        )
        .await
        .map_err(DraftActionsError::from_generation)?
    };
    let transport =
        crate::providers::privacy::PrivacyCheckedLlm::new(state, org_id, req.company_id, &actor);
    let preflight = async {
        transport
            .require_generation()
            .await
            .map_err(DraftActionsError::from_generation)?;
        let selection = if entries[0].reducer_name == CREATE_SALE_ORDER {
            if !crate::ai_agent::agent_allows_live_read(&agent) {
                return Err(DraftActionsError::InvalidProposal(
                    "This agent cannot read Sales records.".into(),
                ));
            }
            Some(
                sales_selection::resolve(state, req, &actor)
                    .await
                    .map_err(DraftActionsError::InvalidProposal)?,
            )
        } else {
            None
        };
        enforce_chargeable_limits(state.agent_rate_limiter.as_ref(), org_id, &agent)?;
        Ok(selection)
    }
    .await;
    let selection = match preflight {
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
                0,
                0,
                Some("Draft preflight failed".into()),
            )
            .await;
            return Err(error);
        }
    };
    let mut prompt = build_action_draft_prompt(req, &entries, grounding_snapshots);
    if let Some(selected) = &selection {
        prompt.push_str(&format!(
            "\nAuthoritative user selections. Use these exact fields and lines.\n{selected}"
        ));
    }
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
    let drafts = match parse_llm_drafts(req, &entries, &model_json).and_then(|drafts| {
        if order && drafts.len() != 1 {
            return Err("Request exactly one order per turn.".into());
        }
        if let Some(selected) = &selection {
            sales_selection::verify(selected, &drafts[0].params_json)?;
        }
        Ok(drafts)
    }) {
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
            return Err(DraftActionsError::InvalidProposal(error));
        }
    };
    Ok(DraftOutcome::Generated(GeneratedDraftBatch {
        drafts,
        run,
        step_count: program.trace.len() as u32,
        total_tokens,
    }))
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

fn review_generated_order(
    req: &ActionDraftRequest,
    draft: &ActionDraft,
    request_key: &str,
) -> Result<Value, String> {
    let manifest = match draft.reducer_name.as_str() {
        CREATE_SALE_ORDER => red_action_drafts::create_sale_order_draft_manifest(),
        "create_purchase_order" => red_action_drafts::create_purchase_order_draft_manifest(),
        _ => return Err("unsupported elevated draft".into()),
    };
    let result = PolicyEngine::default().execute_controlled(PolicyControlledRequest {
        execution: PolicyExecutionRequest {
            organization_id: req.org_id.ok_or("missing organization")?,
            company_id: req.company_id,
            skill: manifest.skill,
            correlation_id: request_key.into(),
            metadata: ExecutionMetadata {
                actor_id: Some(req.identity_hex.clone()),
                ..Default::default()
            },
            input: draft.params_json.clone(),
            plan: ExecutionPlan {
                named_resources: vec![],
                tool_calls: vec![PlannedToolCall {
                    tool_name: draft.reducer_name.clone(),
                    capability: Capability::ActionDraft,
                    named_resource: None,
                }],
                steps: 1,
                expected_rows: 0,
                output_type: manifest.output_type,
            },
        },
        candidate_output: Value::Null,
    });
    let proposal = result.action_draft.ok_or("order draft denied by policy")?;
    if !proposal.elevated
        || proposal.reducer_name != draft.reducer_name
        || serde_json::from_str::<Value>(&proposal.params_json).map_err(|e| e.to_string())?
            != draft.params_json
    {
        return Err("policy proposal differs from requested order".into());
    }
    super::action_draft_bridge::order_governance(
        &result.decision,
        &proposal.reducer_name,
        &draft.params_json,
    )
}

async fn persist_generated_drafts(
    state: &AppState,
    req: &ActionDraftRequest,
    batch: &mut GeneratedDraftBatch,
    access: &ActorSkillAccess<'_>,
) -> Result<(), String> {
    let run_id = batch.run.run_id;
    let drafts = &mut batch.drafts;
    let organization_id = req
        .org_id
        .filter(|id| *id > 0)
        .ok_or_else(|| "org_id is required for draft persistence".to_string())?;
    let reader = state
        .spend_read_stdb
        .as_deref()
        .ok_or_else(|| "spend_read_stdb is required for exact draft readback".to_string())?;
    let reader = SpendReader::new(reader);

    // Admit the entire batch before making the first durable proposal.
    let mut admitted = Vec::with_capacity(drafts.len());
    for (index, draft) in drafts.iter().enumerate() {
        let request_key = if draft.elevated {
            order_effect_key(run_id)
        } else {
            input_request_key(
                RequestKind::Draft,
                run_id,
                &draft_request_input(draft, index),
            )
        }
        .map_err(|error| format!("build stable draft request key: {error}"))?;
        let mut metadata = json!({
            "run_id": run_id,
            "request_key": request_key,
            "surface": "action_draft_generation",
            "review_batch_size": drafts.len(),
            "step_count": batch.step_count,
            "tokens_used": batch.total_tokens,
            "explanation_verification": draft.explanation_verification,
            "explanation_provenance": draft.explanation_provenance,
        });
        if draft.elevated {
            let governance = review_generated_order(req, draft, &request_key)?;
            access
                .require(
                    governance["skill_key"]
                        .as_str()
                        .ok_or("missing order skill")?,
                )
                .await
                .map_err(|e| e.to_string())?;
            metadata.as_object_mut().ok_or("invalid metadata")?.extend(
                governance
                    .as_object()
                    .ok_or("missing order governance")?
                    .clone(),
            );
        }
        admitted.push((request_key, metadata.to_string()));
    }
    // The generation service owns spend, never the actor’s ERP grants.
    let writer = state.stdb.with_token(req.stdb_token.clone());
    for (draft, (request_key, metadata)) in drafts.iter_mut().zip(admitted) {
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
            &writer,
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
    if let [reducer] = req.allowed_reducers.as_slice() {
        let skill = match reducer.as_str() {
            CREATE_SALE_ORDER => Some(red_action_drafts::CREATE_SALE_ORDER_DRAFT_SKILL_KEY),
            "create_purchase_order" => {
                Some(red_action_drafts::CREATE_PURCHASE_ORDER_DRAFT_SKILL_KEY)
            }
            _ => None,
        };
        if let Some(skill) = skill {
            skill_access.require(skill).await?;
        }
    }

    let grounding_snapshots = if req
        .allowed_reducers
        .iter()
        .any(|name| catalog_entry(name.trim()).is_some_and(|entry| entry.elevated))
    {
        None
    } else {
        fetch_grounding_snapshots(&state, &req).await?
    };

    let mut batch = match draft_actions_llm(
        &state,
        &req,
        grounding_snapshots.as_deref(),
        &skill_access,
    )
    .await
    {
        Ok(DraftOutcome::Generated(batch)) => batch,
        Ok(DraftOutcome::Recovered(run_id, draft_id)) => {
            return Ok(Json(ActionDraftResponse {
                recovered_draft_id: Some(draft_id),
                run_id,
                drafts: vec![],
                grounding_snapshots: None,
            }))
        }
        Err(DraftActionsError::Limit(violation)) => return Err(violation.into_app_error()),
        Err(DraftActionsError::AgentResolution(error)) => return Err(error),
        Err(DraftActionsError::InvalidProposal(message)) => {
            return Err(AppError::BadRequest(message))
        }
        Err(DraftActionsError::Other(err)) => {
            return Err(AppError::Internal(format!(
                "action draft generation failed before stable persistence: {err}"
            )));
        }
    };
    if let Err(reason) = require_generated_drafts(&batch.drafts) {
        fail_generated_run(&state, &req, &batch, reason.clone()).await;
        return Err(AppError::BadRequest(reason));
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
    if let Err(error) = persist_generated_drafts(&state, &req, &mut batch, &skill_access).await {
        fail_generated_run(&state, &req, &batch, error.clone()).await;
        return Err(AppError::Internal(error));
    }

    // The final draft and checked approval wait commit together. The run
    // becomes terminal only when every draft has a durable disposition.
    tracing::info!(
        company_id = req.company_id,
        draft_count = batch.drafts.len(),
        grounding_snapshot_count = grounding_snapshots.as_ref().map_or(0, Vec::len),
        "Generated advisory action drafts"
    );

    Ok(Json(ActionDraftResponse {
        recovered_draft_id: None,
        run_id: batch.run.run_id,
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
            turn_id: None,
            recover_only: false,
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
            turn_id: None,
            recover_only: false,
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
    fn stable_order_turn_is_scoped_and_rejects_missing_keys() {
        let mut req: ActionDraftRequest = serde_json::from_value(json!({
            "org_id":1,"company_id":2,"identity_hex":"abc","stdb_token":"first","query":"q"
        }))
        .unwrap();
        assert!(turn_key(&req).is_err());
        req.turn_id = Some(uuid::Uuid::new_v4().to_string());
        let key = turn_key(&req).unwrap();
        req.stdb_token = "refreshed".into();
        req.recover_only = true;
        assert_eq!(key, turn_key(&req).unwrap());
        req.company_id += 1;
        assert_ne!(key, turn_key(&req).unwrap());
        req.company_id -= 1;
        req.identity_hex = "def".into();
        assert_ne!(key, turn_key(&req).unwrap());
        assert_ne!(order_effect_key(1).unwrap(), order_effect_key(2).unwrap());
    }

    #[test]
    fn generated_orders_require_scoped_policy_and_exact_governance() {
        for reducer in [CREATE_SALE_ORDER, "create_purchase_order"] {
            let req = ActionDraftRequest {
                turn_id: None,
                recover_only: false,
                org_id: Some(1),
                company_id: 42,
                query: "order".into(),
                ui_context: None,
                allowed_reducers: vec![reducer.into()],
                allowed_entity_types: Vec::new(),
                agent_id: None,
                team_member_id: None,
                stdb_token: "token".into(),
                identity_hex: "actor".into(),
            };
            let entries = allowed_catalog_entries(&req.allowed_reducers).unwrap();
            let parse = |params: Value| {
                parse_llm_drafts(
                    &req,
                    &entries,
                    &json!({"drafts":[
                        {"reducer_name": reducer, "params_json": params, "elevated":false}
                    ]}),
                )
            };
            let input = json!({"partner_id":7,"currency_id":2,"pricelist_id":4,"warehouse_id":3,
                "order_lines":[{"product_id":6,"quantity":2,"uom_id":1}]});
            let mut draft = parse(input.clone()).unwrap().remove(0);
            assert!(draft.elevated);
            assert_eq!(draft.params_json["company_id"], 42);
            let meta = review_generated_order(&req, &draft, "request-1").unwrap();
            assert_eq!(meta["risk"], "red");
            assert_eq!(meta["skill_key"], format!("{reducer}_draft"));
            assert_eq!(meta["skill_version"], 1);
            assert_eq!(
                meta["required_approver_permission"],
                "ai_action_draft:write"
            );
            assert!(meta["correction_plan"]
                .as_str()
                .is_some_and(|s| !s.is_empty()));
            for key in ["diff_hash", "source_snapshot_hash", "policy_decision_hash"] {
                assert!(meta[key].as_str().is_some_and(|s| !s.is_empty()));
            }
            draft.params_json["partner_id"] = json!(8);
            let changed = review_generated_order(&req, &draft, "request-1").unwrap();
            assert_ne!(meta["diff_hash"], changed["diff_hash"]);
            assert_ne!(
                meta["policy_decision_hash"],
                changed["policy_decision_hash"]
            );
            draft.params_json["company_id"] = json!(99);
            assert!(review_generated_order(&req, &draft, "request-1").is_err());
            for (field, invalid) in [
                ("metadata", json!("forged")),
                ("partner_id", json!(0)),
                ("company_id", json!(10)),
                ("currency_id", Value::Null),
                (
                    "order_lines",
                    json!([{"product_id":1,"quantity":0,"uom_id":1}]),
                ),
            ] {
                let mut params = input.clone();
                params[field] = invalid;
                assert!(parse(params).is_err(), "{field}");
            }
        }
    }

    #[test]
    fn generated_sale_order_cannot_silently_discard_a_requested_state() {
        let req = ActionDraftRequest {
            turn_id: None,
            recover_only: false,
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
            turn_id: None,
            recover_only: false,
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
            turn_id: None,
            recover_only: false,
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
