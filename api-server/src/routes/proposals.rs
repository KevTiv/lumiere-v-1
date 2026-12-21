//! `/v1/proposals/*` — parity with `frontend/web/app/api/proposals/analyze/route.ts`.

use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::query_exec::resolve_membership_company_id;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::OrgSession;

const GATEWAY_SECRET_HEADER: &str = "x-lumiere-gateway-secret";
const GATEWAY_SECRET_ENV: &str = "LUMIERE_AI_GATEWAY_INTERNAL_SECRET";
const MAX_QUERY_BYTES: usize = 8 * 1024;
const ANALYSIS_PROMPT_PREFIX: &str = "Analyse the following procurement document. Extract: 1) A concise executive summary (2-3 sentences), 2) Key findings with excerpts, 3) Mandatory and optional requirements, 4) Evaluation criteria and their weights, 5) Key technical concepts and definitions. Return as JSON matching the AIAnalysis schema. Document:\n\n";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeRequest {
    text: String,
    company_id: Option<u64>,
}

fn gateway_secret() -> Result<String, ApiError> {
    std::env::var(GATEWAY_SECRET_ENV)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::Unavailable("AI gateway is not configured".into()))
}

fn bad_gateway(message: &str) -> Response {
    (StatusCode::BAD_GATEWAY, Json(json!({ "error": message }))).into_response()
}

fn build_rag_query(text: &str) -> String {
    let max_doc_bytes = MAX_QUERY_BYTES.saturating_sub(ANALYSIS_PROMPT_PREFIX.len());
    let mut end = text.len().min(max_doc_bytes);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{ANALYSIS_PROMPT_PREFIX}{}", &text[..end])
}

fn strip_json_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("```") else {
        return trimmed;
    };
    let rest = rest
        .strip_prefix("json")
        .or_else(|| rest.strip_prefix("JSON"))
        .unwrap_or(rest);
    let rest = rest.trim_start_matches([' ', '\t', '\r', '\n']);
    rest.strip_suffix("```").map(str::trim).unwrap_or(trimmed)
}

fn parse_gateway_response(response_text: &str) -> Result<Value, &'static str> {
    let envelope: Value =
        serde_json::from_str(response_text).map_err(|_| "AI gateway returned invalid JSON")?;
    let parsed = match envelope.get("answer").and_then(Value::as_str) {
        Some(answer) if envelope.get("summary").is_none() => {
            serde_json::from_str::<Value>(strip_json_code_fence(answer))
                .map_err(|_| "AI gateway response did not contain valid JSON analysis")?
        }
        _ => envelope,
    };
    let obj = parsed
        .as_object()
        .ok_or("AI gateway analysis must be a JSON object")?;
    let summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or("AI gateway analysis is missing summary")?;

    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Ok(json!({
        "summary": summary,
        "keyFindings": obj.get("keyFindings").cloned().unwrap_or_else(|| json!([])),
        "requirements": obj.get("requirements").cloned().unwrap_or_else(|| json!([])),
        "evaluationCriteria": obj.get("evaluationCriteria").cloned().unwrap_or_else(|| json!([])),
        "concepts": obj.get("concepts").cloned().unwrap_or_else(|| json!([])),
        "suggestedSections": obj.get("suggestedSections").cloned().unwrap_or_else(|| json!([])),
        "analyzedAt": now,
    }))
}

async fn analyze_post(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(body): Json<AnalyzeRequest>,
) -> Result<Json<Value>, Response> {
    let text = body.text.trim();
    if text.is_empty() {
        return Err(ApiError::BadRequest("text is required".into()).into_response());
    }

    let base_url = state.config.ai_gateway_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err(ApiError::Unavailable("AI gateway is not configured".into()).into_response());
    }
    let secret = gateway_secret().map_err(IntoResponse::into_response)?;

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)
        .map_err(IntoResponse::into_response)?;
    let company_id = resolve_membership_company_id(
        trusted.client(),
        organization_id,
        trusted.actor_identity(),
        body.company_id,
        "Proposal analysis company scope mismatch",
    )
    .await
    .map_err(IntoResponse::into_response)?;

    let url = format!("{base_url}/v1/rag");
    let gateway_body = json!({
        "company_id": company_id,
        "org_id": organization_id,
        "query": build_rag_query(text),
        "limit": 5,
        "stdb_token": session.stdb_token,
        "identity_hex": session.identity_hex,
    });

    let resp = state
        .http
        .post(&url)
        .timeout(Duration::from_secs(30))
        .header(GATEWAY_SECRET_HEADER, secret)
        .json(&gateway_body)
        .send()
        .await
        .map_err(|error| {
            tracing::warn!(%error, organization_id, company_id, "proposal analysis gateway request failed");
            bad_gateway("AI gateway request failed")
        })?;

    let status = resp.status();
    if !status.is_success() {
        tracing::warn!(
            status = %status,
            organization_id,
            company_id,
            "proposal analysis gateway returned error status"
        );
        return Err(bad_gateway(
            "AI gateway rejected the proposal analysis request",
        ));
    }

    let response_text = resp.text().await.map_err(|error| {
        tracing::warn!(%error, organization_id, company_id, "failed to read AI gateway response body");
        bad_gateway("AI gateway returned an unreadable response")
    })?;

    let analysis = parse_gateway_response(&response_text).map_err(bad_gateway)?;
    Ok(Json(analysis))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/proposals/analyze", post(analyze_post))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_gateway_response_extracts_rag_answer_json() {
        let payload = json!({
            "answer": "```json\n{\"summary\":\"Concise summary\",\"keyFindings\":[{\"id\":\"f-1\"}]}\n```",
            "sources": []
        })
        .to_string();
        let parsed = parse_gateway_response(&payload).expect("valid wrapper");
        assert_eq!(parsed["summary"], "Concise summary");
        assert_eq!(parsed["keyFindings"], json!([{"id": "f-1"}]));
        assert_eq!(parsed["requirements"], json!([]));
        assert!(parsed["analyzedAt"].as_str().is_some());
    }

    #[test]
    fn parse_gateway_response_rejects_non_json_or_missing_summary() {
        assert!(parse_gateway_response("not json").is_err());
        assert!(parse_gateway_response(r#"{"answer":"plain text without json"}"#).is_err());
        assert!(parse_gateway_response(r#"{"answer":"{}"}"#).is_err());
    }

    #[test]
    fn build_rag_query_stays_within_gateway_byte_limit() {
        let input = "é".repeat(5000);
        let query = build_rag_query(&input);
        assert!(query.len() <= MAX_QUERY_BYTES);
    }
}
