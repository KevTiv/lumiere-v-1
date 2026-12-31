//! Internal, actor-scoped governed document triage route.
//!
//! Mounted at `POST /v1/internal/documents/triage`.
//! Authorizes the acting user via `ActorContext` + `require_scoped_capability_grant`,
//! enforces tenant privacy policy, invokes the company's provisioned LLM when
//! permitted (strictly clamping output to `allowedTargets`), and falls back to
//! deterministic multilingual extraction when LLM generation is unprovisioned
//! or blocked by local-only privacy policy.

use axum::{extract::State, http::HeaderMap, Json};
use lumiere_auth_context::ActorContext;

use crate::{
    ai_agent::{
        enforce_chargeable_limits, ensure_allowed_action, ensure_model_allowed,
        resolve_surface_agent,
    },
    error::{AppError, AppResult},
    harness::document_triage::{
        build_triage_prompt, classify_and_extract_deterministic, sanitize_triage_text,
        validate_and_clamp_proposal, DocumentTriageProposal, DocumentTriageRequest,
        DOCUMENT_TRIAGE_SKILL_KEY,
    },
    providers::{
        llm::{LlmCompletion, LlmMessage, LlmRequest, ThinkingMode},
        privacy::PrivacyCheckedLlm,
    },
    routes::evidence::require_scoped_capability_grant,
    state::AppState,
    wire_decode::{clean_json_response, is_sha256_hex},
};

const TRIAGE_CAPABILITY: &str = "ai.document.ocr";
const TRIAGE_MAX_TOKENS: u32 = 2048;

fn validate_request(req: &DocumentTriageRequest) -> AppResult<()> {
    if req.organization_id == 0
        || req.company_id == 0
        || req.document_id == 0
        || req.version_id == 0
    {
        return Err(AppError::BadRequest(
            "document triage requires exact organization, company, document, and version scope"
                .into(),
        ));
    }
    if !is_sha256_hex(&req.source_sha256) {
        return Err(AppError::BadRequest(
            "document triage requires an exact lowercase sha256 source checksum".into(),
        ));
    }
    if req.extracted_text.trim().is_empty() {
        return Err(AppError::BadRequest(
            "document triage requires non-empty extracted text".into(),
        ));
    }
    Ok(())
}

/// POST `/v1/internal/documents/triage`
pub async fn post_triage(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<DocumentTriageRequest>,
) -> AppResult<Json<DocumentTriageProposal>> {
    validate_request(&req)?;

    let actor = ActorContext::from_headers(&headers)?;
    actor.require_company(req.company_id)?;
    if actor.organization_id != req.organization_id {
        return Err(AppError::Forbidden(
            "document triage organization differs from actor scope".into(),
        ));
    }

    let grant = require_scoped_capability_grant(
        &state,
        &actor.identity,
        &actor.token,
        actor.organization_id,
        actor.company_id,
        TRIAGE_CAPABILITY,
    )
    .await?;

    if req.extracted_text.len() as u64 > grant.max_bytes {
        return Err(AppError::Forbidden(
            "document triage input exceeds the actor's granted byte bound".into(),
        ));
    }

    let (sanitized_text, _) = sanitize_triage_text(&req.extracted_text);
    if sanitized_text.trim().is_empty() {
        return Err(AppError::BadRequest(
            "document triage text is empty after sanitization".into(),
        ));
    }

    let credentials =
        crate::harness::ActorCredentials::new(actor.token.clone(), actor.identity.clone())
            .map_err(|error| AppError::Forbidden(error.to_string()))?;
    let transport = PrivacyCheckedLlm::new(
        &state,
        actor.organization_id,
        actor.company_id,
        &credentials,
    );

    // Check tenant privacy policy before attempting any outbound LLM call.
    // Local-only / private-only tenants cleanly use the deterministic extractor.
    if transport.require_generation().await.is_err() {
        tracing::info!(
            org_id = actor.organization_id,
            company_id = actor.company_id,
            document_id = req.document_id,
            "tenant privacy policy withholds external LLM triage; using deterministic fallback"
        );
        return Ok(Json(classify_and_extract_deterministic(&req)));
    }

    let agent = match resolve_surface_agent(
        state.stdb.as_ref(),
        actor.organization_id,
        actor.company_id,
        DOCUMENT_TRIAGE_SKILL_KEY,
        None,
        None,
        state.config.ollama_supports_tool_calling,
    )
    .await
    {
        Ok(agent) => agent,
        Err(error) => {
            tracing::info!(
                org_id = actor.organization_id,
                company_id = actor.company_id,
                document_id = req.document_id,
                reason = %error,
                "document_triage agent not provisioned; using deterministic fallback"
            );
            return Ok(Json(classify_and_extract_deterministic(&req)));
        }
    };

    if ensure_allowed_action(&agent, "document_triage")
        .or_else(|_| ensure_allowed_action(&agent, "triage"))
        .is_err()
        || ensure_model_allowed(&agent).is_err()
    {
        tracing::info!(
            org_id = actor.organization_id,
            company_id = actor.company_id,
            agent_id = agent.agent_id,
            "document_triage action or model not admitted for agent; using deterministic fallback"
        );
        return Ok(Json(classify_and_extract_deterministic(&req)));
    }

    if let Err(limit_err) = enforce_chargeable_limits(
        state.agent_rate_limiter.as_ref(),
        actor.organization_id,
        &agent,
    ) {
        return Err(limit_err.into_app_error());
    }

    let (system_prompt, user_prompt) = build_triage_prompt(&req, &sanitized_text);
    let llm_request = LlmRequest {
        provider: agent.provider.clone(),
        model: agent.model.clone(),
        system: format!("{}\n\n{}", agent.system_prompt, system_prompt),
        messages: vec![LlmMessage::text("user", user_prompt)],
        max_tokens: agent.max_tokens.min(TRIAGE_MAX_TOKENS),
        temperature: Some(0.0),
        top_p: Some(agent.top_p),
        tools: Vec::new(),
        single_shot_tool: true,
        thinking: ThinkingMode::Disabled,
    };

    match transport.complete(llm_request).await {
        Ok(response) => {
            let cleaned = clean_json_response(&response.text);
            let parsed_result = serde_json::from_str::<serde_json::Value>(cleaned)
                .map_err(|error| error.to_string())
                .and_then(|value| {
                    validate_and_clamp_proposal(value, &req, &response.model, None, "llm_governed")
                });
            match parsed_result {
                Ok(proposal) => Ok(Json(proposal)),
                Err(error) => {
                    tracing::warn!(
                        org_id = actor.organization_id,
                        company_id = actor.company_id,
                        document_id = req.document_id,
                        %error,
                        "LLM document triage returned invalid JSON; falling back to deterministic extractor"
                    );
                    Ok(Json(classify_and_extract_deterministic(&req)))
                }
            }
        }
        Err(error) => {
            tracing::warn!(
                org_id = actor.organization_id,
                company_id = actor.company_id,
                document_id = req.document_id,
                %error,
                "governed LLM document triage unavailable; falling back to deterministic extractor"
            );
            Ok(Json(classify_and_extract_deterministic(&req)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_validation_enforces_exact_scope_and_sha256() {
        let mut req = DocumentTriageRequest {
            organization_id: 1,
            company_id: 2,
            document_id: 3,
            version_id: 4,
            source_sha256: "b".repeat(64),
            file_name: "invoice.pdf".into(),
            content_type: "application/pdf".into(),
            extracted_text: "INVOICE #100\nTotal: 500 RWF".into(),
            pages: serde_json::Value::Null,
            ocr_diagnostics: None,
            allowed_targets: vec!["vendor_bill".into()],
        };
        assert!(validate_request(&req).is_ok());

        req.source_sha256 = "not-a-sha".into();
        assert!(matches!(
            validate_request(&req),
            Err(AppError::BadRequest(_))
        ));

        req.source_sha256 = "b".repeat(64);
        req.extracted_text = "   ".into();
        assert!(matches!(
            validate_request(&req),
            Err(AppError::BadRequest(_))
        ));

        req.extracted_text = "ok".into();
        req.version_id = 0;
        assert!(matches!(
            validate_request(&req),
            Err(AppError::BadRequest(_))
        ));
    }
}
