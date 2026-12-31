//! AI-assisted ERP form suggestions and cheap read-only validation.
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::wire_decode::{clean_json_response, row_string_with_alias, row_u64};
use crate::{
    ai_agent::{
        enforce_chargeable_limits, ensure_allowed_action, ensure_model_allowed,
        resolve_surface_agent,
    },
    error::{AppError, AppResult},
    orchestrator::skill_access::ActorSkillAccess,
    orchestrator::{
        intelligence_router::run_catalogued_generation_surface,
        model_configuration::StdbModelConfigurationStore,
        skill_loader::{complete_run, create_generation_surface_run, set_run_wait_state},
        spend_admission::StdbSpendLedger,
    },
    state::AppState,
};

const FORM_SUGGEST_MAX_TOKENS: u32 = 2048;
const MAX_DOCUMENT_EXCERPT_CHARS: usize = 4_096;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FormOption {
    pub value: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct FormValidation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "minLength")]
    pub min_length_camel: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxLength")]
    pub max_length_camel: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FormField {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub field_type: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<FormOption>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub validation: Option<FormValidation>,
}

#[derive(Debug, Deserialize)]
pub struct FormSuggestRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub form_id: String,
    pub entity_type: String,
    pub fields: Vec<FormField>,
    pub raw_text: Option<String>,
    pub document_job_id: Option<Value>,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub identity_hex: String,
    pub stdb_token: String,
}

#[derive(Debug, Deserialize)]
pub struct FormValidateRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub form_id: String,
    pub entity_type: String,
    pub fields: Vec<FormField>,
    #[serde(default)]
    pub values: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormSuggestionSource {
    #[serde(rename = "type")]
    pub source_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationNote {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FormSuggestResponse {
    pub suggestions: Map<String, Value>,
    pub validation_notes: Vec<ValidationNote>,
    pub sources: Vec<FormSuggestionSource>,
}

#[derive(Debug, Serialize)]
pub struct FormValidateResponse {
    pub field_errors: Map<String, Value>,
    pub validation_notes: Vec<ValidationNote>,
}

fn non_empty(value: &str) -> bool {
    !value.trim().is_empty()
}

fn is_empty_value(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(Value::Array(values)) => values.is_empty(),
        _ => false,
    }
}

fn min_length(validation: Option<&FormValidation>) -> Option<usize> {
    validation.and_then(|v| v.min_length.or(v.min_length_camel))
}

fn max_length(validation: Option<&FormValidation>) -> Option<usize> {
    validation.and_then(|v| v.max_length.or(v.max_length_camel))
}

fn option_values(field: &FormField) -> Vec<&str> {
    field
        .options
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|option| option.disabled != Some(true))
        .map(|option| option.value.as_str())
        .collect()
}

fn validate_value(field: &FormField, value: Option<&Value>) -> Option<String> {
    if field.required && is_empty_value(value) {
        return Some("This field is required".to_string());
    }

    let Some(value) = value else {
        return None;
    };
    if value.is_null() {
        return None;
    }

    match field.field_type.as_str() {
        "select" | "radio" => {
            let allowed = option_values(field);
            if allowed.is_empty() {
                return None;
            }
            let selected = value.as_str().unwrap_or_default();
            if !selected.is_empty() && !allowed.iter().any(|allowed| allowed == &selected) {
                return Some("Value is not one of the allowed options".to_string());
            }
        }
        "checkbox" | "switch" => {
            if !value.is_boolean() {
                return Some("Value must be true or false".to_string());
            }
        }
        "number" => {
            let number = value.as_f64();
            let Some(number) = number else {
                return Some("Value must be a number".to_string());
            };
            if let Some(min) = field.validation.as_ref().and_then(|v| v.min) {
                if number < min {
                    return Some(format!("Value must be at least {}", min));
                }
            }
            if let Some(max) = field.validation.as_ref().and_then(|v| v.max) {
                if number > max {
                    return Some(format!("Value must be at most {}", max));
                }
            }
        }
        _ => {
            if let Some(text) = value.as_str() {
                if let Some(min) = min_length(field.validation.as_ref()) {
                    if text.chars().count() < min {
                        return Some(format!("Value must be at least {} characters", min));
                    }
                }
                if let Some(max) = max_length(field.validation.as_ref()) {
                    if text.chars().count() > max {
                        return Some(format!("Value must be at most {} characters", max));
                    }
                }
                if let Some(pattern) = field
                    .validation
                    .as_ref()
                    .and_then(|v| v.pattern.as_deref())
                    .filter(|pat| !pat.is_empty())
                {
                    match regex::RegexBuilder::new(pattern)
                        .size_limit(1 << 16)
                        .dfa_size_limit(1 << 16)
                        .build()
                    {
                        Ok(re) => {
                            if !re.is_match(text) {
                                return Some(
                                    "Value does not match the required pattern".to_string(),
                                );
                            }
                        }
                        Err(_) => {
                            return Some("Field validation pattern is invalid".to_string());
                        }
                    }
                }
            }
        }
    }

    None
}

fn validate_values(fields: &[FormField], values: &Map<String, Value>) -> Map<String, Value> {
    let mut errors = Map::new();
    for field in fields {
        if let Some(error) = validate_value(field, values.get(&field.name)) {
            errors.insert(field.name.clone(), Value::String(error));
        }
    }
    errors
}

fn coerce_suggestion_value(field: &FormField, value: Value) -> Option<Value> {
    match field.field_type.as_str() {
        "checkbox" | "switch" => value.as_bool().map(Value::Bool),
        "number" => value
            .as_f64()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number),
        "select" | "radio" => {
            let text = value.as_str()?.trim();
            let allowed = option_values(field);
            if allowed.is_empty() || allowed.iter().any(|allowed| allowed == &text) {
                Some(Value::String(text.to_string()))
            } else {
                None
            }
        }
        _ => match value {
            Value::String(s) => Some(Value::String(s)),
            Value::Number(n) => Some(Value::String(n.to_string())),
            Value::Bool(b) => Some(Value::String(b.to_string())),
            _ => None,
        },
    }
}

fn parse_positive_document_job_id(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    match value {
        Value::Number(n) => n.as_u64().filter(|id| *id > 0),
        Value::String(s) => s.trim().parse::<u64>().ok().filter(|id| *id > 0),
        _ => None,
    }
}

fn sanitize_bounded_excerpt(input: &str, max_chars: usize) -> Option<String> {
    let cleaned: String = input
        .chars()
        .filter(|&ch| {
            matches!(ch, '\n' | '\t')
                || (!ch.is_control()
                    && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        })
        .take(max_chars)
        .collect();
    let trimmed = cleaned.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Authorized, strictly company-scoped lookup of verified document processing
/// job output or evidence passages for `req.document_job_id`. Never leaks rows
/// belonging to another organization or company.
async fn resolve_document_job_excerpt(
    state: &AppState,
    org_id: u64,
    company_id: u64,
    document_job_id: Option<&Value>,
) -> Option<String> {
    let id = parse_positive_document_job_id(document_job_id)?;
    let mut parts: Vec<String> = Vec::new();
    let mut linked_document_id: Option<u64> = None;

    // 1. Check `ai_document_processing_job` strictly scoped to `(org_id, company_id)`.
    let job_sql = format!(
        "SELECT id, organization_id, company_id, document_id, document_type, extracted_data \
         FROM ai_document_processing_job \
         WHERE organization_id = {org_id} AND id = {id} LIMIT 2"
    );
    if let Ok(rows) = state.stdb.query_sql(&job_sql).await {
        if rows.len() == 1 {
            let row = &rows[0];
            let row_org = row_u64(row, "organizationId", "organization_id");
            let row_company = row_u64(row, "companyId", "company_id");
            if row_org == Some(org_id) && row_company == Some(company_id) {
                linked_document_id = row_u64(row, "documentId", "document_id").filter(|d| *d > 0);
                if let Some(extracted) =
                    row_string_with_alias(row, "extractedData", "extracted_data")
                {
                    if let Some(cleaned) =
                        sanitize_bounded_excerpt(&extracted, MAX_DOCUMENT_EXCERPT_CHARS)
                    {
                        parts.push(cleaned);
                    }
                }
            }
        }
    }

    // 2. Check verified `ai_evidence_passage_read` via `spend_read_stdb` strictly
    //    scoped to `(org_id, company_id)` for either the job's `document_id` or `id`.
    let candidate_doc_id = linked_document_id.unwrap_or(id);
    if let Some(reader) = state.spend_read_stdb.as_deref() {
        let passage_sql = format!(
            "SELECT organization_id, company_id, passage_text \
             FROM ai_evidence_passage_read \
             WHERE organization_id = {org_id} AND company_id = {company_id} \
             AND source_kind = 'document' AND source_key = 'document:{candidate_doc_id}' \
             LIMIT 4"
        );
        if let Ok(rows) = reader.query_sql_sats(&passage_sql).await {
            for row in rows {
                if row_u64(&row, "organizationId", "organization_id") != Some(org_id)
                    || row_u64(&row, "companyId", "company_id") != Some(company_id)
                {
                    continue;
                }
                if let Some(text) = row_string_with_alias(&row, "passageText", "passage_text") {
                    if let Some(cleaned) =
                        sanitize_bounded_excerpt(&text, MAX_DOCUMENT_EXCERPT_CHARS)
                    {
                        parts.push(cleaned);
                    }
                }
            }
        }
    }

    if parts.is_empty() {
        None
    } else {
        sanitize_bounded_excerpt(&parts.join("\n\n"), MAX_DOCUMENT_EXCERPT_CHARS)
    }
}

fn build_suggestion_prompt(req: &FormSuggestRequest, document_excerpt: Option<&str>) -> String {
    let schema = serde_json::to_string_pretty(&req.fields).unwrap_or_else(|_| "[]".to_string());
    let raw_text = req.raw_text.as_deref().unwrap_or("");
    let document_context = match (req.document_job_id.as_ref(), document_excerpt) {
        (Some(id), Some(excerpt)) => {
            format!("Verified document excerpt (id {id}):\n{excerpt}\n\n")
        }
        (Some(id), None) => format!("Document job id: {id}\n"),
        (None, _) => String::new(),
    };

    format!(
        "ERP form: {form_id}\nEntity type: {entity_type}\nOrganization id: {org_id}\nCompany id: {company_id}\n\nAllowed field schema:\n{schema}\n\n{document_context}User/source text:\n{raw_text}\n\nReturn ONLY valid JSON matching this shape:\n{{\"suggestions\":{{\"field_name\":{{\"value\":<schema-compatible value>,\"confidence\":0.0,\"note\":\"short reason\",\"sources\":[{{\"type\":\"text\",\"label\":\"source text\",\"value\":\"short quote\",\"field\":\"field_name\"}}]}}}},\"validation_notes\":[{{\"field\":\"field_name\",\"message\":\"note\",\"severity\":\"info\"}}],\"sources\":[{{\"type\":\"text\",\"label\":\"source text\",\"value\":\"short quote\"}}]}}\nOnly include fields from the allowed schema. Use option values, not option labels, for select and radio fields. Do not invent required identifiers.",
        form_id = req.form_id,
        entity_type = req.entity_type,
        org_id = req.org_id,
        company_id = req.company_id,
        schema = schema,
        document_context = document_context,
        raw_text = raw_text,
    )
}

pub(crate) fn sanitize_suggestions(fields: &[FormField], raw: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(raw_suggestions) = raw.get("suggestions").and_then(Value::as_object) else {
        return out;
    };

    for field in fields {
        let Some(suggestion) = raw_suggestions.get(&field.name).and_then(Value::as_object) else {
            continue;
        };
        let Some(value) = suggestion
            .get("value")
            .cloned()
            .and_then(|value| coerce_suggestion_value(field, value))
        else {
            continue;
        };

        let confidence = suggestion
            .get("confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.5)
            .clamp(0.0, 1.0) as f32;
        let note = suggestion
            .get("note")
            .and_then(Value::as_str)
            .map(str::to_string);
        let sources = suggestion
            .get("sources")
            .cloned()
            .unwrap_or(Value::Array(vec![]));

        out.insert(
            field.name.clone(),
            json!({
                "value": value,
                "confidence": confidence,
                "note": note,
                "sources": sources,
            }),
        );
    }

    out
}

fn parse_validation_notes(raw: &Value) -> Vec<ValidationNote> {
    raw.get("validation_notes")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter_map(|note| {
            let message = note.get("message")?.as_str()?.trim();
            if message.is_empty() {
                return None;
            }
            Some(ValidationNote {
                field: note
                    .get("field")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                message: message.to_string(),
                severity: note
                    .get("severity")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            })
        })
        .collect()
}

fn parse_sources(raw: &Value) -> Vec<FormSuggestionSource> {
    raw.get("sources")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter_map(|source| {
            let source_type = source.get("type")?.as_str()?.trim();
            if source_type.is_empty() {
                return None;
            }
            Some(FormSuggestionSource {
                source_type: source_type.to_string(),
                label: source
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                value: source
                    .get("value")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                field: source
                    .get("field")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            })
        })
        .collect()
}

fn validate_suggest_source_with_excerpt(
    raw_text: Option<&str>,
    document_job_id: Option<&Value>,
    document_excerpt: Option<&str>,
) -> AppResult<()> {
    let has_document_job_id = document_job_id
        .is_some_and(|value| !value.is_null() && value.as_str().map_or(true, non_empty));
    let has_excerpt = document_excerpt.is_some_and(non_empty);
    if !raw_text.is_some_and(non_empty) && !has_excerpt {
        if has_document_job_id {
            return Err(AppError::BadRequest(
                "document_job_id extraction is not supported yet; provide raw_text".into(),
            ));
        }
        return Err(AppError::BadRequest("raw_text is required".into()));
    }
    if has_document_job_id && !has_excerpt {
        tracing::warn!(
            "document_job_id had no verified excerpt in /v1/forms/suggest; using raw_text only"
        );
    }
    Ok(())
}

#[cfg(test)]
fn validate_suggest_source(
    raw_text: Option<&str>,
    document_job_id: Option<&Value>,
) -> AppResult<()> {
    validate_suggest_source_with_excerpt(raw_text, document_job_id, None)
}

pub async fn post_suggest(
    State(state): State<AppState>,
    Json(req): Json<FormSuggestRequest>,
) -> AppResult<Json<FormSuggestResponse>> {
    if req.company_id == 0 || req.org_id == 0 {
        return Err(AppError::BadRequest(
            "org_id and company_id are required".into(),
        ));
    }
    if req.identity_hex.trim().is_empty() {
        return Err(AppError::BadRequest("identity_hex is required".into()));
    }
    if !non_empty(&req.form_id) || !non_empty(&req.entity_type) {
        return Err(AppError::BadRequest(
            "form_id and entity_type are required".into(),
        ));
    }
    if req.fields.is_empty() {
        return Err(AppError::BadRequest("fields must not be empty".into()));
    }

    let skill_access = ActorSkillAccess::new(
        &state,
        req.org_id,
        req.company_id,
        &req.stdb_token,
        &req.identity_hex,
    )?;
    skill_access.require("form_suggestion").await?;
    let document_excerpt = resolve_document_job_excerpt(
        &state,
        req.org_id,
        req.company_id,
        req.document_job_id.as_ref(),
    )
    .await;
    validate_suggest_source_with_excerpt(
        req.raw_text.as_deref(),
        req.document_job_id.as_ref(),
        document_excerpt.as_deref(),
    )?;
    let actor =
        crate::harness::ActorCredentials::new(req.stdb_token.clone(), req.identity_hex.clone())
            .map_err(|error| AppError::Forbidden(error.to_string()))?;
    let transport = crate::providers::privacy::PrivacyCheckedLlm::new(
        &state,
        req.org_id,
        req.company_id,
        &actor,
    );
    transport
        .require_generation()
        .await
        .map_err(AppError::from_generation)?;
    let prompt = build_suggestion_prompt(&req, document_excerpt.as_deref());

    let agent = resolve_surface_agent(
        &state.stdb,
        req.org_id,
        req.company_id,
        "form_suggestion",
        req.agent_id,
        req.team_member_id,
        state.config.ollama_supports_tool_calling,
    )
    .await
    .map_err(AppError::from_agent_resolution)?;

    ensure_allowed_action(&agent, "form_suggest")
        .map_err(|e| AppError::Forbidden(e.to_string()))?;
    ensure_model_allowed(&agent).map_err(|e| AppError::BadRequest(e.to_string()))?;
    enforce_chargeable_limits(state.agent_rate_limiter.as_ref(), req.org_id, &agent)
        .map_err(|e| e.into_app_error())?;

    let system = format!(
        "{}\n\nYou suggest ERP form values from user-provided text. You must return schema-constrained JSON only. Never include fields outside the supplied schema. Suggestions are advisory and must not submit or mutate data.",
        agent.system_prompt
    );

    let spend_reader = state.spend_read_stdb.as_deref().ok_or_else(|| {
        AppError::Internal("spend_read_stdb is required for routed generation".into())
    })?;
    let run_inputs = json!({
        "surface": "form_suggestion",
        "form_id": req.form_id.clone(),
        "entity_type": req.entity_type.clone(),
        "document_job_id": req.document_job_id.clone(),
    });
    let run = create_generation_surface_run(
        state.stdb.as_ref(),
        req.org_id,
        req.company_id,
        "form_suggestion",
        agent.agent_id,
        req.team_member_id,
        &serde_json::to_string(&run_inputs).map_err(|e| AppError::Internal(e.to_string()))?,
        &req.identity_hex,
    )
    .await
    .map_err(AppError::from_generation)?;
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
        req.org_id,
        req.company_id,
        &run,
        &agent,
        &transport,
        "form_suggestion",
        prompt,
        json!({
            "form_id": req.form_id,
            "entity_type": req.entity_type,
            "field_count": req.fields.len(),
        }),
        Some(system),
        Some(agent.max_tokens.min(FORM_SUGGEST_MAX_TOKENS)),
        &skill_access,
    )
    .await;
    let program = match program {
        Ok(outcome) => outcome,
        Err(error) => {
            let _ = complete_run(
                state.stdb.as_ref(),
                req.org_id,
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
            return Err(AppError::from_generation(error));
        }
    };
    let total_tokens = program
        .generation_input_tokens
        .saturating_add(program.generation_output_tokens);
    let Some(generated) = program.released_content() else {
        set_run_wait_state(
            state.stdb.as_ref(),
            req.org_id,
            req.company_id,
            run.run_id,
            "agent_settled",
        )
        .await
        .map_err(|error| AppError::Internal(error.to_string()))?;
        return Err(AppError::Unavailable(
            "generated form suggestions require review before release".into(),
        ));
    };
    if let Err(error) = skill_access.require("form_suggestion").await {
        let _ = complete_run(
            state.stdb.as_ref(),
            req.org_id,
            req.company_id,
            run.run_id,
            "failed",
            None,
            None,
            None,
            program.trace.len() as u32,
            total_tokens,
            Some(error.to_string()),
        )
        .await;
        return Err(error.into());
    }
    let text = generated;
    let model_json: Value = match serde_json::from_str(clean_json_response(text)) {
        Ok(value) => value,
        Err(error) => {
            let _ = complete_run(
                state.stdb.as_ref(),
                req.org_id,
                req.company_id,
                run.run_id,
                "failed",
                None,
                None,
                None,
                1,
                total_tokens,
                Some(format!("invalid generated form JSON: {error}")),
            )
            .await;
            return Err(AppError::Internal(format!(
                "Failed to parse form suggestion JSON: {error}"
            )));
        }
    };

    let parsed = parse_generated_suggestions(&req.fields, req.raw_text.as_deref(), &model_json);

    complete_run(
        state.stdb.as_ref(),
        req.org_id,
        req.company_id,
        run.run_id,
        "completed",
        Some(format!(
            "generated {} form suggestions",
            parsed.suggestions.len()
        )),
        None,
        None,
        program.trace.len() as u32,
        total_tokens,
        None,
    )
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(Json(parsed))
}

/// The route's deterministic publication shape, shared with source certification.
pub(crate) fn parse_generated_suggestions(
    fields: &[FormField],
    raw_text: Option<&str>,
    model_json: &Value,
) -> FormSuggestResponse {
    let suggestions = sanitize_suggestions(fields, model_json);
    let validation_notes = parse_validation_notes(model_json);
    let mut sources = parse_sources(model_json);
    if sources.is_empty() && raw_text.is_some_and(|text| !text.trim().is_empty()) {
        sources.push(FormSuggestionSource {
            source_type: "text".to_string(),
            label: Some("Prompt text".to_string()),
            value: None,
            field: None,
        });
    }
    FormSuggestResponse {
        suggestions,
        validation_notes,
        sources,
    }
}

pub async fn post_validate(
    Json(req): Json<FormValidateRequest>,
) -> AppResult<Json<FormValidateResponse>> {
    if req.company_id == 0 || req.org_id == 0 {
        return Err(AppError::BadRequest(
            "org_id and company_id are required".into(),
        ));
    }
    if !non_empty(&req.form_id) || !non_empty(&req.entity_type) {
        return Err(AppError::BadRequest(
            "form_id and entity_type are required".into(),
        ));
    }
    if req.fields.is_empty() {
        return Err(AppError::BadRequest("fields must not be empty".into()));
    }

    let field_errors = validate_values(&req.fields, &req.values);
    let validation_notes = if field_errors.is_empty() {
        vec![]
    } else {
        vec![ValidationNote {
            field: None,
            message: "Some fields need review before submission".to_string(),
            severity: Some("warning".to_string()),
        }]
    };

    Ok(Json(FormValidateResponse {
        field_errors,
        validation_notes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_values_rejects_unknown_select_option() {
        let fields = vec![FormField {
            name: "status".to_string(),
            label: None,
            field_type: "select".to_string(),
            required: true,
            options: Some(vec![FormOption {
                value: "draft".to_string(),
                label: "Draft".to_string(),
                disabled: None,
            }]),
            validation: None,
        }];
        let values = Map::from_iter([("status".to_string(), Value::String("done".to_string()))]);

        let errors = validate_values(&fields, &values);

        assert_eq!(
            errors.get("status").and_then(Value::as_str),
            Some("Value is not one of the allowed options")
        );
    }

    #[test]
    fn sanitize_suggestions_omits_fields_not_in_schema() {
        let fields = vec![FormField {
            name: "name".to_string(),
            label: None,
            field_type: "text".to_string(),
            required: false,
            options: None,
            validation: None,
        }];
        let raw = json!({
            "suggestions": {
                "name": { "value": "Alice", "confidence": 0.9 },
                "admin": { "value": true, "confidence": 1.0 }
            }
        });

        let suggestions = sanitize_suggestions(&fields, &raw);

        assert!(suggestions.contains_key("name"));
        assert!(!suggestions.contains_key("admin"));
    }

    #[test]
    fn validate_values_enforces_regex_pattern() {
        let field = |pattern: &str| FormField {
            name: "code".to_string(),
            label: None,
            field_type: "text".to_string(),
            required: false,
            options: None,
            validation: Some(FormValidation {
                pattern: Some(pattern.to_string()),
                ..Default::default()
            }),
        };

        assert_eq!(
            validate_value(&field("^[A-Z]{2}-[0-9]{3}$"), Some(&json!("AB-123"))),
            None
        );
        assert_eq!(
            validate_value(&field("^[A-Z]{2}-[0-9]{3}$"), Some(&json!("invalid"))),
            Some("Value does not match the required pattern".to_string())
        );
        assert_eq!(
            validate_value(&field("[unclosed"), Some(&json!("AB-123"))),
            Some("Field validation pattern is invalid".to_string())
        );
    }

    #[test]
    fn validate_suggest_source_rejects_document_job_without_raw_text() {
        let job_id = json!(42);
        let err = validate_suggest_source(None, Some(&job_id)).expect_err("must reject");
        assert!(matches!(
            err,
            AppError::BadRequest(ref msg)
                if msg == "document_job_id extraction is not supported yet; provide raw_text"
        ));

        let err = validate_suggest_source(Some("   "), Some(&job_id)).expect_err("must reject");
        assert!(matches!(
            err,
            AppError::BadRequest(ref msg)
                if msg == "document_job_id extraction is not supported yet; provide raw_text"
        ));

        let err = validate_suggest_source(None, None).expect_err("must reject");
        assert!(matches!(err, AppError::BadRequest(ref msg) if msg == "raw_text is required"));

        assert!(validate_suggest_source(Some("Invoice #100"), None).is_ok());
        assert!(validate_suggest_source(Some("Invoice #100"), Some(&job_id)).is_ok());
        assert!(validate_suggest_source_with_excerpt(
            None,
            Some(&job_id),
            Some("Verified invoice text")
        )
        .is_ok());
    }

    #[test]
    fn build_suggestion_prompt_includes_bounded_verified_document_excerpt() {
        let req = FormSuggestRequest {
            org_id: 1,
            company_id: 2,
            form_id: "vendor-bill".into(),
            entity_type: "account_move".into(),
            fields: vec![FormField {
                name: "ref".into(),
                label: Some("Reference".into()),
                field_type: "text".into(),
                required: false,
                options: None,
                validation: None,
            }],
            raw_text: None,
            document_job_id: Some(json!(55)),
            agent_id: None,
            team_member_id: None,
            identity_hex: "a".repeat(64),
            stdb_token: "token".into(),
        };

        let with_excerpt = build_suggestion_prompt(&req, Some("INVOICE #INV-55 Total 25000 RWF"));
        assert!(with_excerpt.contains("Verified document excerpt (id 55):"));
        assert!(with_excerpt.contains("INVOICE #INV-55 Total 25000 RWF"));

        let without_excerpt = build_suggestion_prompt(&req, None);
        assert!(without_excerpt.contains("Document job id: 55"));

        let oversized = "x".repeat(MAX_DOCUMENT_EXCERPT_CHARS + 500);
        let bounded = sanitize_bounded_excerpt(&oversized, MAX_DOCUMENT_EXCERPT_CHARS).unwrap();
        assert_eq!(bounded.chars().count(), MAX_DOCUMENT_EXCERPT_CHARS);
    }
}
