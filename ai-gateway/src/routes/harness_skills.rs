//! Dedicated harness skill routes (fenced off legacy `/v1/skills/run`).

use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json,
};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::{
    error::{AppError, AppResult},
    harness::{
        daily_briefing::{
            run_daily_briefing, DailyBriefingInput, DailyBriefingResult, DAILY_BRIEFING_SKILL_KEY,
            DAILY_BRIEFING_SKILL_VERSION,
        },
        data_scope_resolver::ResourceRegistry,
        governed_llm_skills::{
            run_governed_llm_skill, GovernedLlmSkillInput, GovernedLlmSkillResult,
            LLM_BUNDLED_SKILL_VERSION, PRICE_SEARCH_SKILL_KEY, PROCESS_RESEARCH_SKILL_KEY,
            REPORT_ANALYSIS_SKILL_KEY, SUPPLIER_DISCOVERY_SKILL_KEY,
        },
        import_mapping::{
            run_import_mapping, ImportMappingInput, ImportMappingResult, IMPORT_MAPPING_SKILL_KEY,
            IMPORT_MAPPING_SKILL_VERSION,
        },
        insights_scan::{
            run_insights_scan, InsightsScanHarnessResult, InsightsScanInput,
            INSIGHTS_SCAN_SKILL_KEY, INSIGHTS_SCAN_SKILL_VERSION,
        },
        manifest::OrgPrivacyPolicy,
        policy_engine::PolicyEngine,
        release_registry::load_builtin_execution_manifest,
        skill_registry::SkillRegistry,
        ActorCredentials,
    },
    orchestrator::governed_bootstrap::{bootstrap_governed_intelligence, GovernedBootstrapResult},
    orchestrator::skill_access::ActorSkillAccess,
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayGovernedBootstrapRequest {
    pub org_id: u64,
    pub intelligence_policy_ref: Option<String>,
}

pub async fn post_governed_bootstrap(
    State(state): State<AppState>,
    Json(req): Json<GatewayGovernedBootstrapRequest>,
) -> AppResult<Json<GovernedBootstrapResult>> {
    if req.org_id == 0 {
        return Err(AppError::BadRequest("org_id is required".into()));
    }
    let result = bootstrap_governed_intelligence(
        state.stdb.as_ref(),
        state.stdb.as_ref(),
        req.org_id,
        req.intelligence_policy_ref.as_deref(),
    )
    .await
    .map_err(|error| AppError::Internal(error.to_string()))?;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GatewayGovernedReadinessRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub agent_id: u64,
    pub intelligence_policy_ref: String,
}

/// Internal-secret protected metadata inspection; no model calls or writes.
pub async fn post_governed_readiness(
    State(state): State<AppState>,
    Json(req): Json<GatewayGovernedReadinessRequest>,
) -> AppResult<Json<Value>> {
    if state.config.kong_llm_url.is_some() {
        return Err(AppError::Unavailable(
            "Mistral pilot requires direct transport".into(),
        ));
    }
    let reader = state
        .spend_read_stdb
        .as_deref()
        .ok_or_else(|| AppError::Unavailable("gateway spend reader is not configured".into()))?;
    let readiness = crate::orchestrator::governed_bootstrap::inspect_governed_readiness(
        &state.stdb,
        reader,
        req.org_id,
        req.company_id,
        req.agent_id,
        &req.intelligence_policy_ref,
    )
    .await
    .map_err(|error| {
        let code = error
            .downcast_ref::<crate::orchestrator::governed_bootstrap::ReportReadinessBlocker>()
            .copied()
            .unwrap_or(
                crate::orchestrator::governed_bootstrap::ReportReadinessBlocker::ReadinessUnavailable,
            );
        let diagnostic =
            crate::orchestrator::governed_bootstrap::readiness_blocker_diagnostic(code, &error);
        tracing::warn!(
            org_id = req.org_id,
            company_id = req.company_id,
            agent_id = req.agent_id,
            blocker = ?code,
            reason = diagnostic.reason,
            stdb_status = diagnostic.stdb_status,
            detail = diagnostic.detail,
            "Governed readiness check blocked"
        );
        AppError::Unavailable(error.to_string())
    })?;
    Ok(Json(serde_json::json!({
        "configuration": readiness,
        "database": state.config.stdb_module,
        "providerKeyConfigured": state.config.mistral_api_key.as_ref().is_some_and(|key| !key.trim().is_empty()),
        "billableCalls": 0,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReportReadinessRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub agent_id: u64,
}

fn report_readiness_actor(
    headers: &HeaderMap,
    req: &ReportReadinessRequest,
) -> AppResult<lumiere_auth_context::ActorContext> {
    let actor = lumiere_auth_context::ActorContext::from_headers(headers)?;
    actor.require_company(req.company_id)?;
    if actor.organization_id != req.org_id {
        return Err(AppError::Forbidden(
            "readiness organization differs from actor scope".into(),
        ));
    }
    Ok(actor)
}

/// Session BFF supplies scope; internal gateway middleware authenticates the hop.
/// This handler only reads existing configuration. It never provisions or invokes AI.
pub async fn post_report_readiness(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ReportReadinessRequest>,
) -> AppResult<Json<crate::orchestrator::governed_bootstrap::ReportReadiness>> {
    use crate::orchestrator::governed_bootstrap::{
        inspect_report_readiness, ReportReadiness, ReportReadinessBlocker,
    };
    if req.org_id == 0 || req.company_id == 0 || req.agent_id == 0 {
        return Err(AppError::BadRequest(
            "organization, company and agent are required".into(),
        ));
    }
    let actor = report_readiness_actor(&headers, &req)?;
    ActorSkillAccess::new(
        &state,
        actor.organization_id,
        actor.company_id,
        &actor.token,
        &actor.identity,
    )?
    .require(REPORT_ANALYSIS_SKILL_KEY)
    .await?;
    let blocker = if state.config.kong_llm_url.is_some() {
        Some(ReportReadinessBlocker::ModelPolicy)
    } else if !state
        .config
        .mistral_api_key
        .as_ref()
        .is_some_and(|key| !key.trim().is_empty())
    {
        Some(ReportReadinessBlocker::ProviderUnavailable)
    } else if state.spend_read_stdb.is_none() {
        Some(ReportReadinessBlocker::ReadinessUnavailable)
    } else {
        None
    };
    if let Some(code) = blocker {
        return Ok(Json(ReportReadiness::blocked(
            req.company_id,
            req.agent_id,
            code,
        )));
    }
    let reader = state
        .spend_read_stdb
        .as_deref()
        .ok_or_else(|| AppError::Unavailable("readiness reader unavailable".into()))?;
    Ok(Json(
        inspect_report_readiness(
            &state.stdb,
            reader,
            req.org_id,
            req.company_id,
            req.agent_id,
        )
        .await,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayImportMappingRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub target_entity: String,
    pub csv_text: Option<String>,
    pub csv_delimiter: Option<lumiere_file_inspection::CsvDelimiter>,
    pub headers: Option<Vec<String>>,
    pub sample_rows: Option<Vec<Vec<String>>>,
    pub mapping: Option<Map<String, Value>>,
    pub prior_mappings: Option<Map<String, Value>>,
    pub bundle_key: Option<String>,
    pub max_rows: Option<usize>,
    pub stdb_token: String,
    pub identity_hex: Option<String>,
    #[serde(default)]
    pub org_privacy_policy: OrgPrivacyPolicy,
}

pub async fn post_import_mapping(
    State(state): State<AppState>,
    Json(req): Json<GatewayImportMappingRequest>,
) -> AppResult<Json<ImportMappingResult>> {
    validate_scope(req.org_id, req.company_id, &req.stdb_token)?;
    let identity_hex = req.identity_hex.unwrap_or_default();
    ActorSkillAccess::new(
        &state,
        req.org_id,
        req.company_id,
        &req.stdb_token,
        &identity_hex,
    )?
    .require(IMPORT_MAPPING_SKILL_KEY)
    .await?;
    let policy = policy_for(
        &state,
        req.org_id,
        req.company_id,
        IMPORT_MAPPING_SKILL_KEY,
        IMPORT_MAPPING_SKILL_VERSION,
        req.org_privacy_policy,
    )
    .await?;
    let result = run_import_mapping(
        req.org_id,
        &identity_hex,
        ImportMappingInput {
            target_entity: req.target_entity,
            csv_text: req.csv_text,
            csv_delimiter: req.csv_delimiter,
            headers: req.headers,
            sample_rows: req.sample_rows,
            mapping: req.mapping,
            prior_mappings: req.prior_mappings,
            bundle_key: req.bundle_key,
            max_rows: req.max_rows,
        },
        req.company_id,
        policy,
    )
    .map_err(AppError::BadRequest)?;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayInsightsScanRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub max_insights: Option<usize>,
    pub abnormal_amount_threshold: Option<f64>,
    pub stdb_token: String,
    pub identity_hex: Option<String>,
    #[serde(default)]
    pub org_privacy_policy: OrgPrivacyPolicy,
}

pub async fn post_insights_scan(
    State(state): State<AppState>,
    Json(req): Json<GatewayInsightsScanRequest>,
) -> AppResult<Json<InsightsScanHarnessResult>> {
    validate_scope(req.org_id, req.company_id, &req.stdb_token)?;
    let identity_hex = req.identity_hex.unwrap_or_default();
    ActorSkillAccess::new(
        &state,
        req.org_id,
        req.company_id,
        &req.stdb_token,
        &identity_hex,
    )?
    .require(INSIGHTS_SCAN_SKILL_KEY)
    .await?;
    let policy = policy_for(
        &state,
        req.org_id,
        req.company_id,
        INSIGHTS_SCAN_SKILL_KEY,
        INSIGHTS_SCAN_SKILL_VERSION,
        req.org_privacy_policy,
    )
    .await?;
    let result = run_insights_scan(
        &state,
        req.org_id,
        &identity_hex,
        InsightsScanInput {
            max_insights: req.max_insights,
            abnormal_amount_threshold: req.abnormal_amount_threshold,
        },
        req.company_id,
        policy,
    )
    .await
    .map_err(AppError::Internal)?;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayDailyBriefingRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub since_micros: Option<i64>,
    pub until_micros: Option<i64>,
    #[serde(default)]
    pub allowed_modules: Vec<String>,
    pub activity_query: Option<String>,
    pub top_k: Option<usize>,
    pub stdb_token: String,
    pub identity_hex: String,
    #[serde(default)]
    pub org_privacy_policy: OrgPrivacyPolicy,
}

pub async fn post_daily_briefing(
    State(state): State<AppState>,
    Json(req): Json<GatewayDailyBriefingRequest>,
) -> AppResult<Json<DailyBriefingResult>> {
    validate_scope(req.org_id, req.company_id, &req.stdb_token)?;
    let actor = ActorCredentials::new(req.stdb_token.clone(), req.identity_hex)
        .map_err(|error| AppError::Forbidden(error.to_string()))?;
    ActorSkillAccess::new(
        &state,
        req.org_id,
        req.company_id,
        &actor.stdb_token,
        &actor.identity_hex,
    )?
    .require(DAILY_BRIEFING_SKILL_KEY)
    .await?;
    let policy = policy_for(
        &state,
        req.org_id,
        req.company_id,
        DAILY_BRIEFING_SKILL_KEY,
        DAILY_BRIEFING_SKILL_VERSION,
        req.org_privacy_policy,
    )
    .await?;
    let result = run_daily_briefing(
        &state,
        &actor,
        req.org_id,
        &actor.identity_hex,
        DailyBriefingInput {
            since_micros: req.since_micros,
            until_micros: req.until_micros,
            allowed_modules: req.allowed_modules,
            activity_query: req.activity_query,
            top_k: req.top_k,
        },
        req.company_id,
        policy,
    )
    .await
    .map_err(AppError::Internal)?;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayGovernedLlmSkillRequest {
    pub org_id: u64,
    pub company_id: u64,
    #[serde(default)]
    pub inputs: Value,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub max_steps: Option<u32>,
    pub resume_run_id: Option<u64>,
    pub stdb_token: String,
    pub identity_hex: Option<String>,
    #[serde(default)]
    pub org_privacy_policy: OrgPrivacyPolicy,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TrustedGovernedLlmSkillRequest {
    #[serde(default)]
    pub inputs: Value,
    pub agent_id: Option<u64>,
    pub team_member_id: Option<u64>,
    pub max_steps: Option<u32>,
    pub resume_run_id: Option<u64>,
    #[serde(default)]
    pub org_privacy_policy: OrgPrivacyPolicy,
}

type TrustedActorContext = lumiere_auth_context::ActorContext;

pub async fn post_report_analysis(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TrustedGovernedLlmSkillRequest>,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    let actor = TrustedActorContext::from_headers(&headers)?;
    run_llm_with_context(
        &state,
        REPORT_ANALYSIS_SKILL_KEY,
        actor,
        GovernedLlmSkillInput {
            inputs: req.inputs,
            agent_id: req.agent_id,
            team_member_id: req.team_member_id,
            max_steps: req.max_steps,
            resume_run_id: req.resume_run_id,
        },
        req.org_privacy_policy,
    )
    .await
}

pub async fn post_finance_review(
    State(state): State<AppState>,
    Path(skill): Path<String>,
    headers: HeaderMap,
    Json(req): Json<TrustedGovernedLlmSkillRequest>,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    lumiere_finance_review_core::parse_input(&skill, &req.inputs)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let actor = TrustedActorContext::from_headers(&headers)?;
    run_llm_with_context(
        &state,
        &skill,
        actor,
        GovernedLlmSkillInput {
            inputs: req.inputs,
            agent_id: req.agent_id,
            team_member_id: req.team_member_id,
            max_steps: req.max_steps,
            resume_run_id: req.resume_run_id,
        },
        req.org_privacy_policy,
    )
    .await
}

pub async fn post_process_research(
    State(state): State<AppState>,
    Json(req): Json<GatewayGovernedLlmSkillRequest>,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    run_llm_route(&state, req, PROCESS_RESEARCH_SKILL_KEY).await
}

pub async fn post_price_search(
    State(state): State<AppState>,
    Json(req): Json<GatewayGovernedLlmSkillRequest>,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    run_llm_route(&state, req, PRICE_SEARCH_SKILL_KEY).await
}

pub async fn post_supplier_discovery(
    State(state): State<AppState>,
    Json(req): Json<GatewayGovernedLlmSkillRequest>,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    run_llm_route(&state, req, SUPPLIER_DISCOVERY_SKILL_KEY).await
}

async fn run_llm_route(
    state: &AppState,
    req: GatewayGovernedLlmSkillRequest,
    skill_key: &str,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    validate_scope(req.org_id, req.company_id, &req.stdb_token)?;
    let identity_hex = req.identity_hex.unwrap_or_default();
    run_llm_with_context(
        state,
        skill_key,
        TrustedActorContext::new(&identity_hex, &req.stdb_token, req.org_id, req.company_id)?,
        GovernedLlmSkillInput {
            inputs: req.inputs,
            agent_id: req.agent_id,
            team_member_id: req.team_member_id,
            max_steps: req.max_steps,
            resume_run_id: req.resume_run_id,
        },
        req.org_privacy_policy,
    )
    .await
}

async fn run_llm_with_context(
    state: &AppState,
    skill_key: &str,
    actor: TrustedActorContext,
    input: GovernedLlmSkillInput,
    org_privacy_policy: OrgPrivacyPolicy,
) -> AppResult<Json<GovernedLlmSkillResult>> {
    let org_id = actor.organization_id;
    let company_id = actor.company_id;
    tracing::info!(
        stage = "harness_admission_started",
        org_id,
        company_id,
        skill_key,
        resume_run_id = ?input.resume_run_id
    );
    let policy = policy_for(
        state,
        actor.organization_id,
        actor.company_id,
        skill_key,
        LLM_BUNDLED_SKILL_VERSION,
        org_privacy_policy,
    )
    .await?;
    let result = run_governed_llm_skill(
        state,
        skill_key,
        actor.organization_id,
        &actor.identity,
        &actor.token,
        input,
        actor.company_id,
        policy,
    )
    .await
    .map_err(AppError::from_generation)
    .inspect_err(|_| {
        tracing::warn!(
            stage = "harness_execution_failed",
            org_id,
            company_id,
            skill_key
        );
    })?;
    if let Some(run) = &result.run {
        tracing::info!(
            stage = "harness_run_returned",
            org_id,
            company_id,
            skill_key,
            run_id = run.run_id,
            status = run.status.as_str(),
            step_count = run.steps.len(),
            citation_count = run.citations.len()
        );
    } else {
        tracing::info!(
            stage = "harness_policy_denied",
            org_id,
            company_id,
            skill_key
        );
    }
    Ok(Json(result))
}

async fn policy_for(
    state: &AppState,
    org_id: u64,
    company_id: u64,
    skill_key: &str,
    skill_version: u32,
    org_privacy_policy: OrgPrivacyPolicy,
) -> AppResult<PolicyEngine> {
    let manifest =
        load_builtin_execution_manifest(&state.stdb, org_id, company_id, skill_key, skill_version)
            .await
            .map_err(AppError::Forbidden)?;
    Ok(
        PolicyEngine::new(SkillRegistry::exact(manifest), ResourceRegistry::built_in())
            .with_org_privacy(org_privacy_policy),
    )
}

fn validate_scope(org_id: u64, company_id: u64, stdb_token: &str) -> AppResult<()> {
    if org_id == 0 {
        return Err(AppError::BadRequest("org_id is required".into()));
    }
    if company_id == 0 {
        return Err(AppError::BadRequest("company_id is required".into()));
    }
    if stdb_token.trim().is_empty() {
        return Err(AppError::BadRequest("stdb_token is required".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trusted_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-lumiere-organization-id", "7".parse().unwrap());
        headers.insert("x-lumiere-company-id", "9".parse().unwrap());
        headers.insert(
            "x-lumiere-actor-identity",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                .parse()
                .unwrap(),
        );
        headers.insert("x-lumiere-actor-token", "session-token".parse().unwrap());
        headers
    }

    #[test]
    fn report_analysis_authority_is_resolved_only_from_trusted_headers() {
        let actor = TrustedActorContext::from_headers(&trusted_headers()).unwrap();
        assert_eq!(actor.organization_id, 7);
        assert_eq!(actor.company_id, 9);
        assert_eq!(actor.identity, "a".repeat(64));
        assert_eq!(actor.token, "session-token");

        let mut missing = trusted_headers();
        missing.remove("x-lumiere-actor-token");
        assert!(TrustedActorContext::from_headers(&missing).is_err());
    }

    #[test]
    fn report_analysis_json_rejects_tenant_or_actor_authority() {
        let accepted = serde_json::json!({
            "inputs": {"query": "revenue"},
            "agentId": 3,
            "teamMemberId": null,
            "maxSteps": 4,
            "resumeRunId": null,
            "orgPrivacyPolicy": {}
        });
        assert!(serde_json::from_value::<TrustedGovernedLlmSkillRequest>(accepted).is_ok());

        for field in [
            "orgId",
            "companyId",
            "identityHex",
            "stdbToken",
            "org_id",
            "company_id",
            "identity_hex",
            "stdb_token",
        ] {
            let mut forged = serde_json::json!({"inputs": {}});
            forged[field] = serde_json::json!(1);
            assert!(
                serde_json::from_value::<TrustedGovernedLlmSkillRequest>(forged).is_err(),
                "{field} must not be accepted in the request body"
            );
        }
    }
}

#[cfg(test)]
mod report_readiness_actor_tests {
    use super::*;

    #[tokio::test]
    async fn readiness_checks_the_same_skill_access_as_execution() {
        use crate::routes::harness_descriptor::test_support;
        use axum::{extract::Query, routing::get, Router};
        use std::collections::HashMap;

        let identity = "a".repeat(64);
        let stub_identity = identity.clone();
        let app = Router::new().route(
            "/v1/ai/skills/access/check",
            get(
                move |Query(query): Query<HashMap<String, String>>, headers: HeaderMap| {
                    let identity = stub_identity.clone();
                    async move {
                        assert_eq!(query["companyId"], "13");
                        assert_eq!(query["skillKey"], REPORT_ANALYSIS_SKILL_KEY);
                        assert_eq!(headers["x-stdb-identity"].to_str().unwrap(), identity);
                        Json(serde_json::json!({
                            "organizationId": 11,
                            "companyId": 13,
                            "actorIdentity": identity,
                            "skillKey": REPORT_ANALYSIS_SKILL_KEY,
                            "allowed": headers["authorization"] == "Bearer allowed",
                        }))
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = test_support::config();
        config.api_server_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = test_support::state(config).await;
        let request = || {
            Json(ReportReadinessRequest {
                org_id: 11,
                company_id: 13,
                agent_id: 7,
            })
        };
        let headers = |token| {
            lumiere_auth_context::ActorContext::new(&identity, token, 11, 13)
                .unwrap()
                .headers()
                .unwrap()
        };

        let denied =
            post_report_readiness(State(state.clone()), headers("revoked"), request()).await;
        assert!(matches!(denied, Err(AppError::Forbidden(_))));
        let allowed = post_report_readiness(State(state), headers("allowed"), request())
            .await
            .unwrap();
        // The actor can run the skill without a descriptor grant; configuration
        // still blocks this fixture before any paid dispatch.
        assert!(matches!(
            allowed.0.code,
            Some(crate::orchestrator::governed_bootstrap::ReportReadinessBlocker::ProviderUnavailable)
        ));
        assert_eq!(allowed.0.billable_calls, 0);
        server.abort();
    }

    #[test]
    fn readiness_rejects_missing_actor_and_foreign_requested_scope() {
        let req = ReportReadinessRequest {
            org_id: 11,
            company_id: 13,
            agent_id: 7,
        };
        assert!(report_readiness_actor(&HeaderMap::new(), &req).is_err());
        let actor = lumiere_auth_context::ActorContext::new(&"a".repeat(64), "actor-token", 11, 13)
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-lumiere-organization-id", "11".parse().unwrap());
        headers.insert("x-lumiere-company-id", "13".parse().unwrap());
        headers.insert("x-lumiere-actor-identity", actor.identity.parse().unwrap());
        headers.insert("x-lumiere-actor-token", "actor-token".parse().unwrap());
        assert!(report_readiness_actor(&headers, &req).is_ok());
        assert!(
            report_readiness_actor(&headers, &ReportReadinessRequest { org_id: 99, ..req })
                .is_err()
        );
        assert!(report_readiness_actor(
            &headers,
            &ReportReadinessRequest {
                org_id: 11,
                company_id: 14,
                agent_id: 7
            }
        )
        .is_err());
        headers.remove("x-lumiere-actor-token");
        assert!(report_readiness_actor(
            &headers,
            &ReportReadinessRequest {
                org_id: 11,
                company_id: 13,
                agent_id: 7
            }
        )
        .is_err());
    }
}
