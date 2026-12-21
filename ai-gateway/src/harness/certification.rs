//! Trusted candidate-certification worker foundations.
//!
//! Certification is deliberately separate from active-release resolution, but
//! it uses the same immutable skill-version records. Only this worker receives
//! the dedicated certification SpacetimeDB identity. Browser callers may queue
//! work; they never provide actual output or a pass/fail result.
//!
//! Built-in adapters execute only against the exact immutable environment
//! pinned when a request is claimed. SQL-like reads use reviewed templates over
//! an in-memory dataset, and file reads use an in-memory virtual filesystem.
//! Neither broker can reach live tenant state or a host/desktop path.

use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result};
use async_trait::async_trait;
use serde_json::Value;
use sha2::{Digest, Sha256};
use stdb_client::StdbClient;
use thiserror::Error;
use uuid::Uuid;

use crate::config::Config;

use super::release_registry::{
    candidate_policy_manifest, load_candidate_certification_environment,
    load_candidate_certification_inputs, CandidateCertificationEnvironment,
    CandidateCertificationInputs, CandidateSkillVersion,
};
use super::{
    audit::DecisionOutcome,
    certification_fixtures::{
        scoped_sql, tenant_files, CapabilityEvidence, CertificationTenantScope,
        ImmutableCertificationDataset,
    },
    data_scope_resolver::ResourceRegistry,
    low_stock::{self, LowStockInput, LOW_STOCK_RESOURCE},
    manifest::{Capability, SkillVersionRef},
    policy_engine::{
        ExecutionMetadata, ExecutionPlan, PlannedToolCall, PolicyEngine, PolicyExecutionRequest,
    },
    privacy_guard::PrivacyGuard,
    report_composer::{self, ReportComposerInput, REPORT_COMPOSER_RESOURCE},
    skill_registry::SkillRegistry,
};

const MAX_CERTIFICATION_BATCH_SIZE: u32 = 100;
const MAX_EXECUTOR_RUN_ID_LEN: usize = 240;
const MAX_ERROR_CODE_LEN: usize = 120;
const MAX_FAILURE_REASON_LEN: usize = 8_000;
const MAX_METADATA_LEN: usize = 8_000;
const CERTIFICATION_TIMEOUT_REASON: &str =
    "certification adapter exceeded the configured execution deadline";
const FALLBACK_FAILURE_REASON: &str = "certification execution failed";
const FALLBACK_ERROR_CODE: &str = "certification_error";

#[derive(Clone, Debug, PartialEq, Eq)]
struct CertificationRequest {
    id: u64,
    organization_id: u64,
    company_id: u64,
    skill_id: u64,
    skill_version_id: u64,
    fixture_id: u64,
    runtime_profile_id: Option<u64>,
    certification_environment_id: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CertificationRuntimeProfile {
    id: u64,
    organization_id: u64,
    runtime_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CertificationEvidenceHashes {
    environment: String,
    policy_snapshot: String,
    execution: String,
}

/// Adapter input intentionally excludes the fixture's expected output.
///
/// The expected value remains available only to the persistence/assertion
/// layer, preventing adapters from copying it into `actual_output`.
#[derive(Clone, Debug, PartialEq)]
pub struct CandidateExecutionRequest {
    pub version: CandidateSkillVersion,
    pub fixture_id: u64,
    pub fixture_key: String,
    pub input: Value,
    pub scope: CertificationTenantScope,
    pub environment: CandidateCertificationEnvironment,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CandidateExecution {
    pub actual_output: Value,
    pub executor_run_id: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum CertificationExecutionError {
    #[error("no certification adapter supports skill '{skill_key}' version '{version}'")]
    UnsupportedSkill { skill_key: String, version: String },
    #[error("certification adapter failed: {0}")]
    Adapter(String),
    #[error("certification adapter exceeded the configured execution deadline")]
    Timeout,
}

#[async_trait]
pub trait CandidateCertificationAdapter: Send + Sync {
    /// Return true only for exact candidate versions this adapter can execute.
    fn supports(&self, version: &CandidateSkillVersion) -> bool;

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError>;
}

/// Closed registry of executable candidate adapters.
///
/// The default registry is empty and therefore fails closed. Production
/// contains only built-ins bound to an exact compiled bundle hash.
#[derive(Default)]
pub struct CandidateAdapterRegistry {
    adapters: Vec<Arc<dyn CandidateCertificationAdapter>>,
}

impl CandidateAdapterRegistry {
    pub fn new(adapters: Vec<Arc<dyn CandidateCertificationAdapter>>) -> Self {
        Self { adapters }
    }

    /// Production registry for candidate certification.
    ///
    /// Expected fixture output is assertion data and is never exposed to these
    /// adapters. Each adapter consumes only its pinned immutable environment.
    pub fn production() -> Self {
        Self::new(vec![
            Arc::new(LowStockCertificationAdapter),
            Arc::new(ReportComposerCertificationAdapter),
            Arc::new(ReportAnalysisCertificationAdapter),
            Arc::new(FinanceCertificationAdapter),
            Arc::new(GenerationSurfaceCertificationAdapter),
        ])
    }

    pub async fn execute(
        &self,
        candidate: CandidateCertificationInputs,
        environment: CandidateCertificationEnvironment,
        organization_id: u64,
        company_id: u64,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        let request = execution_request(&candidate, environment, organization_id, company_id)?;
        let adapter = self
            .adapters
            .iter()
            .find(|adapter| adapter.supports(&candidate.version))
            .ok_or_else(|| CertificationExecutionError::UnsupportedSkill {
                skill_key: candidate.version.skill_key.clone(),
                version: candidate.version.version.clone(),
            })?;

        adapter.execute(request).await
    }
}

fn execution_request(
    candidate: &CandidateCertificationInputs,
    environment: CandidateCertificationEnvironment,
    organization_id: u64,
    company_id: u64,
) -> Result<CandidateExecutionRequest, CertificationExecutionError> {
    if environment.organization_id != organization_id
        || environment.skill_id != candidate.version.skill_id
        || environment.fixture_id != candidate.fixture.id
    {
        return Err(CertificationExecutionError::Adapter(
            "pinned certification environment does not match the candidate request".to_string(),
        ));
    }
    let scope = CertificationTenantScope::new(organization_id, company_id)
        .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
    Ok(CandidateExecutionRequest {
        version: candidate.version.clone(),
        fixture_id: candidate.fixture.id,
        fixture_key: candidate.fixture.fixture_key.clone(),
        input: candidate.fixture.input.clone(),
        scope,
        environment,
    })
}

const REPORT_PREVIEW_FIXTURE_PATH: &str = "reports/daily_business_summary_v1/preview.json";
pub const REPORT_ANALYSIS_CERTIFICATION_VERSION: &str = "1.0.11";

struct LowStockCertificationAdapter;

#[async_trait]
impl CandidateCertificationAdapter for LowStockCertificationAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        version.skill_key == low_stock::LOW_STOCK_SKILL_KEY
            && super::release_registry::adapter_version_compatible(&version.version, 1)
            && version.source_hash == low_stock_certification_bundle_hash()
    }

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        if !request
            .version
            .resources
            .iter()
            .any(|resource| resource == LOW_STOCK_RESOURCE)
        {
            return Err(CertificationExecutionError::Adapter(
                "candidate does not declare the low-stock resource".to_string(),
            ));
        }
        let input: LowStockInput =
            serde_json::from_value(request.input.clone()).map_err(|error| {
                CertificationExecutionError::Adapter(format!(
                    "invalid low-stock fixture input: {error}"
                ))
            })?;
        (low_stock::resource_contract().validate_input)(&request.input)
            .map_err(CertificationExecutionError::Adapter)?;
        let dataset = ImmutableCertificationDataset::parse(
            request.scope,
            &request.version.resources,
            &request.environment,
        )
        .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
        let result = scoped_sql::execute_low_stock(&dataset, &input, 100)
            .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
        (low_stock::resource_contract().validate_output)(&result.output)
            .map_err(CertificationExecutionError::Adapter)?;
        let (output, policy_evidence) = execute_canonical_policy(
            &request,
            result.output,
            LOW_STOCK_RESOURCE,
            low_stock::LOW_STOCK_OUTPUT_TYPE,
            low_stock::NAMED_READ_TOOL,
        )?;
        Ok(execution_with_evidence(
            output,
            request.environment.id,
            result.evidence,
            policy_evidence,
        ))
    }
}

struct ReportComposerCertificationAdapter;

#[async_trait]
impl CandidateCertificationAdapter for ReportComposerCertificationAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        version.skill_key == report_composer::REPORT_COMPOSER_SKILL_KEY
            && super::release_registry::adapter_version_compatible(&version.version, 1)
            && version.source_hash == report_composer_certification_bundle_hash()
    }

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        if !request
            .version
            .resources
            .iter()
            .any(|resource| resource == REPORT_COMPOSER_RESOURCE)
        {
            return Err(CertificationExecutionError::Adapter(
                "candidate does not declare the report-composer resource".to_string(),
            ));
        }
        let input: ReportComposerInput =
            serde_json::from_value(request.input.clone()).map_err(|error| {
                CertificationExecutionError::Adapter(format!(
                    "invalid report-composer fixture input: {error}"
                ))
            })?;
        (report_composer::resource_contract().validate_input)(&request.input)
            .map_err(CertificationExecutionError::Adapter)?;
        if input.company_id != request.scope.company_id {
            return Err(CertificationExecutionError::Adapter(
                "report-composer input company does not match the claimed scope".to_string(),
            ));
        }
        let files = tenant_files::VirtualTenantFiles::parse(
            request.scope,
            [REPORT_PREVIEW_FIXTURE_PATH],
            &request.environment,
        )
        .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
        let file = files
            .read_scoped_json(REPORT_PREVIEW_FIXTURE_PATH)
            .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
        let output = report_composer::build_composer_output(
            &input.report_key,
            input.company_id,
            &file.content,
        )
        .map_err(CertificationExecutionError::Adapter)?;
        let output = serde_json::to_value(output)
            .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))?;
        (report_composer::resource_contract().validate_output)(&output)
            .map_err(CertificationExecutionError::Adapter)?;
        let (output, policy_evidence) = execute_canonical_policy(
            &request,
            output,
            REPORT_COMPOSER_RESOURCE,
            report_composer::REPORT_COMPOSER_OUTPUT_TYPE,
            report_composer::NAMED_READ_TOOL,
        )?;
        Ok(execution_with_evidence(
            output,
            request.environment.id,
            file.evidence,
            policy_evidence,
        ))
    }
}

/// Executes the real typed report program with immutable fixture brokers.
/// Replayed provider replies are labelled as fixtures and never count as a
/// live-provider acceptance or spend-settlement result.
struct ReportAnalysisCertificationAdapter;

struct FinanceCertificationAdapter;

struct GenerationSurfaceCertificationAdapter;

#[async_trait]
impl CandidateCertificationAdapter for GenerationSurfaceCertificationAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        crate::orchestrator::generation_surface_certification::bundle_hash(&version.skill_key)
            .is_ok_and(|hash| hash == version.source_hash)
            && super::release_registry::adapter_version_compatible(&version.version, 1)
    }

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        crate::orchestrator::generation_surface_certification::execute(request)
            .await
            .map_err(|error| CertificationExecutionError::Adapter(format!("{error:#}")))
    }
}

#[async_trait]
impl CandidateCertificationAdapter for FinanceCertificationAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        lumiere_finance_review_core::skill(&version.skill_key).is_ok()
            && super::release_registry::adapter_version_compatible(&version.version, 1)
            && version.source_hash == super::finance_skills::bundle_hash(&version.skill_key)
    }
    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        crate::orchestrator::candidate_certification::execute_finance(request)
            .await
            .map_err(|e| CertificationExecutionError::Adapter(e.to_string()))
    }
}

#[async_trait]
impl CandidateCertificationAdapter for ReportAnalysisCertificationAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        version.skill_key == super::governed_llm_skills::REPORT_ANALYSIS_SKILL_KEY
            && super::release_registry::adapter_version_compatible(&version.version, 1)
            && version.source_hash == report_analysis_certification_bundle_hash()
    }

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        crate::orchestrator::candidate_certification::execute_report_analysis(request)
            .await
            .map_err(|error| CertificationExecutionError::Adapter(error.to_string()))
    }
}

fn execute_canonical_policy(
    request: &CandidateExecutionRequest,
    candidate_output: Value,
    resource: &str,
    output_type: &str,
    tool_name: &str,
) -> Result<(Value, Value), CertificationExecutionError> {
    let expected_rows = candidate_output
        .get("items")
        .and_then(Value::as_array)
        .map_or(0, |items| items.len() as u32);
    let execution = PolicyExecutionRequest {
        skill: SkillVersionRef::new(request.version.skill_key.clone(), 1),
        organization_id: request.scope.organization_id,
        company_id: request.scope.company_id,
        correlation_id: format!(
            "certification:{}:{}",
            request.environment.id, request.fixture_id
        ),
        metadata: ExecutionMetadata {
            actor_id: Some("ai-gateway-certification".to_string()),
            causation_id: Some(request.environment.environment_fingerprint.clone()),
            ..Default::default()
        },
        input: request.input.clone(),
        plan: ExecutionPlan {
            named_resources: vec![resource.to_string()],
            tool_calls: vec![PlannedToolCall {
                tool_name: tool_name.to_string(),
                capability: Capability::NamedRead,
                named_resource: Some(resource.to_string()),
            }],
            steps: 1,
            expected_rows,
            output_type: output_type.to_string(),
        },
    };
    let manifest = candidate_policy_manifest(&request.version)
        .map_err(CertificationExecutionError::Adapter)?;
    let decision = PolicyEngine::new(
        SkillRegistry::exact(manifest.clone()),
        ResourceRegistry::built_in(),
    )
    .evaluate(&execution);
    if decision.outcome != DecisionOutcome::Allow {
        let reasons = decision
            .reasons
            .iter()
            .map(|reason| reason.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(CertificationExecutionError::Adapter(format!(
            "canonical policy denied certification execution: {reasons}"
        )));
    }

    let contract = match request.version.skill_key.as_str() {
        low_stock::LOW_STOCK_SKILL_KEY => low_stock::resource_contract(),
        report_composer::REPORT_COMPOSER_SKILL_KEY => report_composer::resource_contract(),
        _ => unreachable!("manifest match rejects unknown built-ins"),
    };
    let merged_privacy = manifest.privacy.merge_with_org(&Default::default());
    let (mut output, privacy) = PrivacyGuard
        .protect_output(
            &candidate_output,
            &contract.rows_field,
            request.scope.company_id,
            &merged_privacy,
        )
        .map_err(|error| CertificationExecutionError::Adapter(error.message()))?;
    let original = candidate_output.as_object().ok_or_else(|| {
        CertificationExecutionError::Adapter(
            "candidate output must be an object before privacy enforcement".to_string(),
        )
    })?;
    let protected = output.as_object_mut().ok_or_else(|| {
        CertificationExecutionError::Adapter(
            "privacy-protected output must be an object".to_string(),
        )
    })?;
    for (field, value) in original {
        if field != &contract.rows_field {
            protected.insert(field.clone(), value.clone());
        }
    }
    if privacy.rows_processed > manifest.limits.max_rows {
        return Err(CertificationExecutionError::Adapter(format!(
            "canonical policy row limit exceeded: {} > {}",
            privacy.rows_processed, manifest.limits.max_rows
        )));
    }
    (contract.validate_output)(&output).map_err(CertificationExecutionError::Adapter)?;

    let policy_evidence = serde_json::json!({
        "decisionHashes": &decision.hashes,
        "outcome": decision.outcome,
        "privacy": &privacy,
        "resultHash": hash_value(&serde_json::json!({
            "decision": &decision,
            "output": &output,
        })),
    });
    Ok((output, policy_evidence))
}

fn execution_with_evidence(
    actual_output: Value,
    certification_environment_id: u64,
    evidence: CapabilityEvidence,
    policy_evidence: Value,
) -> CandidateExecution {
    CandidateExecution {
        actual_output,
        executor_run_id: None,
        metadata: Some(serde_json::json!({
            "capabilityEvidence": [evidence],
            "certificationEnvironmentId": certification_environment_id,
            "policyEvidence": policy_evidence,
        })),
    }
}

pub fn low_stock_certification_bundle_hash() -> String {
    compiled_bundle_hash(&[
        include_bytes!("low_stock.rs"),
        include_bytes!("certification.rs"),
        include_bytes!("certification_fixtures.rs"),
        include_bytes!("../wire_decode.rs"),
        include_bytes!("data_scope_resolver.rs"),
        include_bytes!("manifest.rs"),
        include_bytes!("policy_engine.rs"),
        include_bytes!("../tools/scoped_sql.rs"),
    ])
}

pub fn report_composer_certification_bundle_hash() -> String {
    compiled_bundle_hash(&[
        include_bytes!("report_composer.rs"),
        include_bytes!("certification.rs"),
        include_bytes!("certification_fixtures.rs"),
        include_bytes!("../wire_decode.rs"),
        include_bytes!("data_scope_resolver.rs"),
        include_bytes!("manifest.rs"),
        include_bytes!("policy_engine.rs"),
        include_bytes!("../tools/tenant_files.rs"),
    ])
}

pub fn report_analysis_certification_bundle_hash() -> String {
    compiled_bundle_hash(&[
        include_bytes!("governed_llm_skills.rs"),
        include_bytes!("certification.rs"),
        include_bytes!("certification_fixtures.rs"),
        include_bytes!("../wire_decode.rs"),
        include_bytes!("data_scope_resolver.rs"),
        include_bytes!("manifest.rs"),
        include_bytes!("policy_engine.rs"),
        include_bytes!("privacy_guard.rs"),
        include_bytes!("../orchestrator/candidate_certification.rs"),
        include_bytes!("../orchestrator/governed_program.rs"),
        include_bytes!("../orchestrator/governed_programs.rs"),
        include_bytes!("../orchestrator/intelligence_adapters.rs"),
        include_bytes!("../orchestrator/run.rs"),
        include_bytes!("../providers/llm.rs"),
        include_bytes!("../providers/privacy.rs"),
        include_bytes!("../tenant_privacy.rs"),
        include_bytes!("../../../crates/policy-core/src/tenant_privacy.rs"),
        include_bytes!("../../../crates/stdb-auth/src/harness_privacy.rs"),
        include_bytes!("../../../api-server/src/routes/ai_privacy.rs"),
        include_bytes!("../../../api-server/src/middleware/mod.rs"),
        include_bytes!("../providers/embed.rs"),
        include_bytes!("../routes/context.rs"),
        include_bytes!("../non_llm_spend.rs"),
        include_bytes!("../providers/web_search.rs"),
        include_bytes!("../tools/web_search.rs"),
        include_bytes!("../orchestrator/governed_services.rs"),
        include_bytes!("../orchestrator/intelligence.rs"),
        include_bytes!("../orchestrator/decision_type.rs"),
        include_bytes!("../orchestrator/decision_graph.rs"),
        include_bytes!("../orchestrator/precedent.rs"),
        include_bytes!("release_registry.rs"),
        include_bytes!("skill_registry.rs"),
        include_bytes!("../orchestrator/probabilistic.rs"),
        include_bytes!("../orchestrator/invocation_policy.rs"),
        include_bytes!("../orchestrator/answer_gate.rs"),
        include_bytes!("../tools/analytics.rs"),
        include_bytes!("../skills/md_loader.rs"),
        include_bytes!("../skills/briefing.rs"),
        include_bytes!("../orchestrator/skill_loader.rs"),
        // BEGIN GENERATED ERP PROMPT INPUTS
        include_bytes!("../../../erp-skills/action_draft_generation/SKILL.md"),
        include_bytes!("../../../erp-skills/bank_reconciliation_review/SKILL.md"),
        include_bytes!("../../../erp-skills/daily_briefing/SKILL.md"),
        include_bytes!("../../../erp-skills/daily_briefing/references/briefing-format.md"),
        include_bytes!("../../../erp-skills/expense_evidence_review/SKILL.md"),
        include_bytes!("../../../erp-skills/finance_report_review/SKILL.md"),
        include_bytes!("../../../erp-skills/finance_report_review/references/response-example.md"),
        include_bytes!("../../../erp-skills/finance_variance_review/SKILL.md"),
        include_bytes!("../../../erp-skills/form_suggestion/SKILL.md"),
        include_bytes!("../../../erp-skills/import_mapping/SKILL.md"),
        include_bytes!("../../../erp-skills/import_mapping/references/csv-safety.md"),
        include_bytes!("../../../erp-skills/import_mapping/references/mapping-heuristics.md"),
        include_bytes!(
            "../../../erp-skills/import_mapping/references/spacetimedb-import-targets.md"
        ),
        include_bytes!("../../../erp-skills/insights_scan/SKILL.md"),
        include_bytes!("../../../erp-skills/period_close_review/SKILL.md"),
        include_bytes!("../../../erp-skills/price_search/SKILL.md"),
        include_bytes!("../../../erp-skills/price_search/references/procurement-policy.md"),
        include_bytes!("../../../erp-skills/process_research/SKILL.md"),
        include_bytes!("../../../erp-skills/rag_generation/SKILL.md"),
        include_bytes!("../../../erp-skills/report_analysis/SKILL.md"),
        include_bytes!("../../../erp-skills/report_analysis/references/analytics-rules.md"),
        include_bytes!("../../../erp-skills/report_analysis/references/response-example.md"),
        include_bytes!("../../../erp-skills/supplier_discovery/SKILL.md"),
        // END GENERATED ERP PROMPT INPUTS
    ])
}

fn compiled_bundle_hash(parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"lumiere.ai.certification.compiled_bundle.v1");
    for part in parts {
        hasher.update((part.len() as u64).to_be_bytes());
        hasher.update(part);
    }
    format!("sha256:{:x}", hasher.finalize())
}

pub async fn run(
    config: Arc<Config>,
    stdb: Arc<StdbClient>,
    adapters: Arc<CandidateAdapterRegistry>,
) {
    let Some(expected_runtime_hash) = config.ai_certification_runtime_hash.as_deref() else {
        tracing::error!(
            "AI certification worker refused to start without AI_CERTIFICATION_RUNTIME_HASH"
        );
        return;
    };
    let poll_interval = Duration::from_secs(config.ai_certification_poll_secs.max(1));
    let execution_timeout = Duration::from_secs(config.ai_certification_timeout_secs);
    let batch_size = config
        .ai_certification_batch_size
        .clamp(1, MAX_CERTIFICATION_BATCH_SIZE);
    let mut interval = tokio::time::interval(poll_interval);

    tracing::info!(
        poll_secs = poll_interval.as_secs(),
        batch_size,
        timeout_secs = execution_timeout.as_secs(),
        "AI certification worker started"
    );

    let mut scan_after_id = 0;
    loop {
        interval.tick().await;
        match process_batch(
            &stdb,
            adapters.as_ref(),
            expected_runtime_hash,
            batch_size,
            execution_timeout,
            &mut scan_after_id,
        )
        .await
        {
            Ok(processed) if processed > 0 => {
                tracing::info!(processed, "AI certification requests processed");
            }
            Ok(_) => {}
            Err(error) => {
                tracing::error!(error = %error, "AI certification worker poll failed");
            }
        }
    }
}

async fn process_batch(
    stdb: &StdbClient,
    adapters: &CandidateAdapterRegistry,
    expected_runtime_hash: &str,
    batch_size: u32,
    execution_timeout: Duration,
    scan_after_id: &mut u64,
) -> Result<usize> {
    let requests = load_claim_candidates(stdb, batch_size, scan_after_id).await?;
    let mut processed = 0;

    for queued in requests {
        if let Err(error) = claim_request(stdb, &queued).await {
            tracing::warn!(
                request_id = queued.id,
                organization_id = queued.organization_id,
                error = %error,
                "AI certification claim failed"
            );
            continue;
        }

        let request = match load_claimed_request(stdb, queued.organization_id, queued.id).await {
            Ok(request) => request,
            Err(error) => {
                tracing::error!(
                    request_id = queued.id,
                    organization_id = queued.organization_id,
                    error = %error,
                    "Claimed AI certification request could not be reloaded"
                );
                continue;
            }
        };

        match process_claimed_request(
            stdb,
            adapters,
            expected_runtime_hash,
            request.clone(),
            execution_timeout,
        )
        .await
        {
            Ok(()) => processed += 1,
            Err(error) => {
                tracing::error!(
                    request_id = request.id,
                    organization_id = request.organization_id,
                    error = %error,
                    "AI certification request processing failed"
                );
            }
        }
    }

    Ok(processed)
}

async fn process_claimed_request(
    stdb: &StdbClient,
    adapters: &CandidateAdapterRegistry,
    expected_runtime_hash: &str,
    request: CertificationRequest,
    execution_timeout: Duration,
) -> Result<()> {
    let certification_environment_id = request
        .certification_environment_id
        .context("claimed certification request has no pinned environment")?;
    let environment = load_candidate_certification_environment(
        stdb,
        request.organization_id,
        request.fixture_id,
        certification_environment_id,
    )
    .await
    .map_err(anyhow::Error::msg)?;
    let environment_hash = environment.environment_fingerprint.clone();

    let profile_id = request
        .runtime_profile_id
        .context("claimed certification request has no runtime profile")?;
    let profile = load_runtime_profile(stdb, request.organization_id, profile_id).await?;
    if profile.organization_id != request.organization_id {
        anyhow::bail!("certification runtime profile organization mismatch");
    }
    let executor_run_id = format!("certification:{}", Uuid::new_v4());
    if !runtime_profile_matches(&profile, expected_runtime_hash) {
        let reason = "claimed runtime profile does not match this executor build";
        let hashes = failure_hashes(
            &request,
            &environment_hash,
            "runtime_hash_mismatch",
            reason,
            &executor_run_id,
        );
        fail_request(
            stdb,
            &request,
            "runtime_hash_mismatch",
            reason,
            &executor_run_id,
            &hashes,
            None,
        )
        .await?;
        return Ok(());
    }

    let candidate = match load_candidate_certification_inputs(
        stdb,
        request.organization_id,
        request.skill_version_id,
        request.fixture_id,
    )
    .await
    {
        Ok(candidate) => candidate,
        Err(error) => {
            let reason = bounded_failure_reason(&error);
            let hashes = failure_hashes(
                &request,
                &environment_hash,
                "candidate_load_failed",
                &reason,
                &executor_run_id,
            );
            fail_request(
                stdb,
                &request,
                "candidate_load_failed",
                &reason,
                &executor_run_id,
                &hashes,
                None,
            )
            .await?;
            return Ok(());
        }
    };

    if candidate.version.skill_id != request.skill_id
        || environment.skill_id != request.skill_id
        || environment.fixture_id != request.fixture_id
        || environment.organization_id != request.organization_id
    {
        let reason =
            "claimed request, immutable candidate, and pinned environment scopes do not match";
        let hashes = failure_hashes(
            &request,
            &environment_hash,
            "candidate_scope_mismatch",
            reason,
            &executor_run_id,
        );
        fail_request(
            stdb,
            &request,
            "candidate_scope_mismatch",
            reason,
            &executor_run_id,
            &hashes,
            None,
        )
        .await?;
        return Ok(());
    }

    let base_policy_snapshot_hash = policy_snapshot_hash(&request, &candidate);
    let execution = match execute_with_timeout(
        adapters,
        candidate.clone(),
        environment,
        request.organization_id,
        request.company_id,
        execution_timeout,
    )
    .await
    {
        Ok(execution) => execution,
        Err(error) => {
            let (error_code, reason) = execution_failure(&error);
            let hashes = CertificationEvidenceHashes {
                environment: environment_hash,
                policy_snapshot: denied_policy_snapshot_hash(
                    &request,
                    &candidate,
                    &base_policy_snapshot_hash,
                    error_code,
                    &reason,
                ),
                execution: hash_value(&serde_json::json!({
                    "error_code": error_code,
                    "failure_reason": reason,
                    "fixture_id": request.fixture_id,
                    "request_id": request.id,
                    "skill_version_id": request.skill_version_id,
                    "executor_run_id": executor_run_id,
                })),
            };
            fail_request(
                stdb,
                &request,
                error_code,
                &reason,
                &executor_run_id,
                &hashes,
                None,
            )
            .await?;
            return Ok(());
        }
    };

    let effective_run_id =
        trusted_executor_run_id(execution.executor_run_id.as_deref(), &executor_run_id);
    let enforced_policy_snapshot_hash =
        enforced_policy_snapshot_hash(&request, &candidate, &execution);
    let hashes = CertificationEvidenceHashes {
        environment: environment_hash,
        policy_snapshot: enforced_policy_snapshot_hash,
        execution: execution_hash(&request, &candidate, &execution, &effective_run_id),
    };
    let actual_output_json =
        serde_json::to_string(&execution.actual_output).context("serialize actual output")?;
    let metadata = bounded_adapter_metadata(execution.metadata.as_ref());

    if let Err(error) = complete_request(
        stdb,
        &request,
        &actual_output_json,
        &effective_run_id,
        &hashes,
        metadata.as_deref(),
    )
    .await
    {
        let reason = bounded_failure_reason(&format!("complete certification evidence: {error}"));
        fail_request(
            stdb,
            &request,
            "completion_failed",
            &reason,
            &effective_run_id,
            &hashes,
            None,
        )
        .await
        .with_context(|| reason)?;
    }

    Ok(())
}

async fn execute_with_timeout(
    adapters: &CandidateAdapterRegistry,
    candidate: CandidateCertificationInputs,
    environment: CandidateCertificationEnvironment,
    organization_id: u64,
    company_id: u64,
    execution_timeout: Duration,
) -> Result<CandidateExecution, CertificationExecutionError> {
    tokio::time::timeout(
        execution_timeout,
        adapters.execute(candidate, environment, organization_id, company_id),
    )
    .await
    .map_err(|_| CertificationExecutionError::Timeout)?
}

fn execution_failure(error: &CertificationExecutionError) -> (&'static str, String) {
    match error {
        CertificationExecutionError::UnsupportedSkill { .. } => (
            "unsupported_skill",
            bounded_failure_reason(&error.to_string()),
        ),
        CertificationExecutionError::Adapter(_) => (
            "adapter_execution_failed",
            bounded_failure_reason(&error.to_string()),
        ),
        CertificationExecutionError::Timeout => (
            "certification_timeout",
            CERTIFICATION_TIMEOUT_REASON.to_string(),
        ),
    }
}

fn trusted_executor_run_id(adapter_run_id: Option<&str>, worker_run_id: &str) -> String {
    adapter_run_id
        .filter(|run_id| valid_reducer_text(run_id, MAX_EXECUTOR_RUN_ID_LEN))
        .unwrap_or(worker_run_id)
        .to_string()
}

fn reducer_executor_run_id(run_id: &str) -> String {
    if valid_reducer_text(run_id, MAX_EXECUTOR_RUN_ID_LEN) {
        run_id.to_string()
    } else {
        format!("certification:{}", Uuid::new_v4())
    }
}

fn bounded_error_code(error_code: &str) -> String {
    let normalized = error_code
        .trim()
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '_' | '-')
            {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    let normalized = truncate_utf8(normalized.trim_matches('_'), MAX_ERROR_CODE_LEN);
    if normalized.is_empty() {
        FALLBACK_ERROR_CODE.to_string()
    } else {
        normalized
    }
}

fn bounded_failure_reason(reason: &str) -> String {
    let normalized = reason
        .trim()
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect::<String>();
    let normalized = truncate_utf8(normalized.trim(), MAX_FAILURE_REASON_LEN);
    if normalized.is_empty() {
        FALLBACK_FAILURE_REASON.to_string()
    } else {
        normalized
    }
}

fn bounded_adapter_metadata(metadata: Option<&Value>) -> Option<String> {
    metadata.map(|value| {
        let serialized = serde_json::to_string(value).unwrap_or_else(|_| "null".to_string());
        bounded_metadata_text(Some(&serialized)).unwrap_or_else(|| {
            serde_json::json!({
                "metadataOmitted": true,
                "metadataSha256": hash_value(value),
            })
            .to_string()
        })
    })
}

fn bounded_metadata_text(metadata: Option<&str>) -> Option<String> {
    let metadata = metadata?.trim();
    if metadata.is_empty() {
        return None;
    }
    if valid_reducer_text(metadata, MAX_METADATA_LEN) {
        return Some(metadata.to_string());
    }
    Some(
        serde_json::json!({
            "metadataOmitted": true,
            "metadataSha256": sha256_prefixed(metadata.as_bytes()),
        })
        .to_string(),
    )
}

fn valid_reducer_text(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value == value.trim()
        && value.len() <= max_len
        && !value.chars().any(char::is_control)
}

fn truncate_utf8(value: &str, max_len: usize) -> String {
    if value.len() <= max_len {
        return value.to_string();
    }
    let mut end = max_len;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].trim_end().to_string()
}

// Spacetime SQL cannot construct sum-type literals. Read bounded primary-key
// windows and inspect the decoded enum in Rust. Advancing the window even when
// claims fail prevents an old running request from starving newer requests.
async fn load_claim_candidates(
    stdb: &StdbClient,
    batch_size: u32,
    scan_after_id: &mut u64,
) -> Result<Vec<CertificationRequest>> {
    let through_id = scan_after_id.saturating_add(u64::from(MAX_CERTIFICATION_BATCH_SIZE));
    let rows = stdb
        .query_sql(&claim_candidate_sql(*scan_after_id, through_id))
        .await
        .context("load queued or reclaimable AI certification requests")?;
    let candidates = select_claim_candidates(&rows, batch_size)?;
    let has_later_rows = !stdb
        .query_sql(&format!(
            "SELECT id FROM ai_skill_certification_request WHERE id > {through_id} LIMIT 1"
        ))
        .await
        .context("locate next AI certification request window")?
        .is_empty();
    *scan_after_id = next_scan_cursor(through_id, has_later_rows);
    Ok(candidates)
}

fn next_scan_cursor(through_id: u64, has_later_rows: bool) -> u64 {
    if has_later_rows {
        through_id
    } else {
        0
    }
}

fn claim_candidate_sql(after_id: u64, through_id: u64) -> String {
    format!(
        "SELECT id, organization_id, company_id, skill_id, skill_version_id, fixture_id, runtime_profile_id, certification_environment_id, status \
         FROM ai_skill_certification_request \
         WHERE id > {after_id} AND id <= {through_id} LIMIT {MAX_CERTIFICATION_BATCH_SIZE}"
    )
}

fn select_claim_candidates(rows: &[Value], batch_size: u32) -> Result<Vec<CertificationRequest>> {
    let mut candidates = Vec::new();
    for row in rows {
        match row_string(row, "status", "status").as_deref() {
            Some("Queued" | "Running") => candidates.push(parse_request(row)?),
            Some("Completed" | "Errored") => {}
            _ => anyhow::bail!("certification request has an invalid status"),
        }
    }
    candidates.sort_unstable_by_key(|request| request.id);
    candidates.truncate(batch_size.clamp(1, MAX_CERTIFICATION_BATCH_SIZE) as usize);
    Ok(candidates)
}

async fn claim_request(stdb: &StdbClient, request: &CertificationRequest) -> Result<()> {
    stdb.call_reducer(stdb_client::reducer_call!(
        "claim_ai_skill_certification",
        serde_json::json!([request.organization_id, request.id]),
    ))
    .await
    .context("claim AI skill certification")
}

async fn load_claimed_request(
    stdb: &StdbClient,
    organization_id: u64,
    request_id: u64,
) -> Result<CertificationRequest> {
    let rows = stdb
        .query_sql(&format!(
            "SELECT id, organization_id, company_id, skill_id, skill_version_id, fixture_id, runtime_profile_id, certification_environment_id, status \
             FROM ai_skill_certification_request WHERE id = {request_id} AND organization_id = {organization_id} LIMIT 2"
        ))
        .await
        .context("reload claimed AI certification request")?;
    if rows.len() != 1 {
        anyhow::bail!("claimed certification request was not found exactly once");
    }
    if row_string(&rows[0], "status", "status").as_deref() != Some("Running") {
        anyhow::bail!("claimed certification request is not running");
    }
    parse_request(&rows[0])
}

async fn load_runtime_profile(
    stdb: &StdbClient,
    organization_id: u64,
    profile_id: u64,
) -> Result<CertificationRuntimeProfile> {
    let rows = stdb
        .query_sql(&format!(
            "SELECT id, organization_id, runtime_hash \
             FROM ai_skill_certification_runtime_profile WHERE id = {profile_id} AND organization_id = {organization_id} LIMIT 2"
        ))
        .await
        .context("load claimed AI certification runtime profile")?;
    if rows.len() != 1 {
        anyhow::bail!("certification runtime profile was not found exactly once");
    }
    parse_runtime_profile(&rows[0])
}

async fn complete_request(
    stdb: &StdbClient,
    request: &CertificationRequest,
    actual_output_json: &str,
    executor_run_id: &str,
    hashes: &CertificationEvidenceHashes,
    metadata: Option<&str>,
) -> Result<()> {
    let executor_run_id = reducer_executor_run_id(executor_run_id);
    let metadata = bounded_metadata_text(metadata);
    stdb.call_reducer(stdb_client::reducer_call!(
        "complete_ai_skill_certification",
        complete_reducer_args(
            request,
            actual_output_json,
            &executor_run_id,
            hashes,
            metadata.as_deref(),
        ),
    ))
    .await
    .context("complete AI skill certification")
}

#[allow(clippy::too_many_arguments)]
async fn fail_request(
    stdb: &StdbClient,
    request: &CertificationRequest,
    error_code: &str,
    failure_reason: &str,
    executor_run_id: &str,
    hashes: &CertificationEvidenceHashes,
    metadata: Option<&str>,
) -> Result<()> {
    let error_code = bounded_error_code(error_code);
    let failure_reason = bounded_failure_reason(failure_reason);
    let executor_run_id = reducer_executor_run_id(executor_run_id);
    let metadata = bounded_metadata_text(metadata);
    stdb.call_reducer(stdb_client::reducer_call!(
        "fail_ai_skill_certification",
        fail_reducer_args(
            request,
            &error_code,
            &failure_reason,
            &executor_run_id,
            hashes,
            metadata.as_deref(),
        ),
    ))
    .await
    .context("fail AI skill certification")
}

fn complete_reducer_args(
    request: &CertificationRequest,
    actual_output_json: &str,
    executor_run_id: &str,
    hashes: &CertificationEvidenceHashes,
    metadata: Option<&str>,
) -> Value {
    serde_json::json!([
        request.organization_id,
        {
            "request_id": request.id,
            "actual_output_json": actual_output_json,
            "environment_hash": hashes.environment,
            "policy_snapshot_hash": hashes.policy_snapshot,
            "execution_evidence_hash": hashes.execution,
            "executor_run_id": executor_run_id,
            "metadata": metadata
                .map(|value| serde_json::json!({ "some": value }))
                .unwrap_or_else(|| serde_json::json!({ "none": [] })),
        }
    ])
}

fn fail_reducer_args(
    request: &CertificationRequest,
    error_code: &str,
    failure_reason: &str,
    executor_run_id: &str,
    hashes: &CertificationEvidenceHashes,
    metadata: Option<&str>,
) -> Value {
    serde_json::json!([
        request.organization_id,
        {
            "request_id": request.id,
            "error_code": error_code,
            "failure_reason": failure_reason,
            "environment_hash": hashes.environment,
            "policy_snapshot_hash": hashes.policy_snapshot,
            "execution_evidence_hash": hashes.execution,
            "executor_run_id": executor_run_id,
            "metadata": metadata
                .map(|value| serde_json::json!({ "some": value }))
                .unwrap_or_else(|| serde_json::json!({ "none": [] })),
        }
    ])
}

fn parse_request(row: &Value) -> Result<CertificationRequest> {
    Ok(CertificationRequest {
        id: required_u64(row, "id", "id")?,
        organization_id: required_u64(row, "organizationId", "organization_id")?,
        company_id: required_u64(row, "companyId", "company_id")?,
        skill_id: required_u64(row, "skillId", "skill_id")?,
        skill_version_id: required_u64(row, "skillVersionId", "skill_version_id")?,
        fixture_id: required_u64(row, "fixtureId", "fixture_id")?,
        runtime_profile_id: row_u64(row, "runtimeProfileId", "runtime_profile_id"),
        certification_environment_id: row_u64(
            row,
            "certificationEnvironmentId",
            "certification_environment_id",
        ),
    })
}

fn parse_runtime_profile(row: &Value) -> Result<CertificationRuntimeProfile> {
    let runtime_hash = row_string(row, "runtimeHash", "runtime_hash")
        .filter(|value| valid_sha256(value))
        .context("runtime profile hash is missing or invalid")?;
    Ok(CertificationRuntimeProfile {
        id: required_u64(row, "id", "id")?,
        organization_id: required_u64(row, "organizationId", "organization_id")?,
        runtime_hash,
    })
}

fn policy_snapshot_hash(
    request: &CertificationRequest,
    candidate: &CandidateCertificationInputs,
) -> String {
    hash_value(&policy_snapshot_material(request, candidate))
}

fn policy_snapshot_material(
    request: &CertificationRequest,
    candidate: &CandidateCertificationInputs,
) -> Value {
    serde_json::json!({
        "company_id": request.company_id,
        "manifest": candidate.version.manifest_json,
        "max_steps": candidate.version.max_steps,
        "max_tool_calls": candidate.version.max_tool_calls,
        "organization_id": request.organization_id,
        "output_types": candidate.version.output_types,
        "permissions": candidate.version.permissions,
        "resources": candidate.version.resources,
        "risk": format!("{:?}", candidate.version.risk).to_ascii_lowercase(),
        "skill_version_id": candidate.version.id,
    })
}

fn enforced_policy_snapshot_hash(
    request: &CertificationRequest,
    candidate: &CandidateCertificationInputs,
    execution: &CandidateExecution,
) -> String {
    hash_value(&serde_json::json!({
        "candidate_policy": policy_snapshot_material(request, candidate),
        "policy_evidence": execution
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("policyEvidence")),
    }))
}

fn denied_policy_snapshot_hash(
    request: &CertificationRequest,
    candidate: &CandidateCertificationInputs,
    base_policy_snapshot_hash: &str,
    error_code: &str,
    failure_reason: &str,
) -> String {
    hash_value(&serde_json::json!({
        "base_policy_snapshot_hash": base_policy_snapshot_hash,
        "candidate_policy": policy_snapshot_material(request, candidate),
        "enforcement_failure": {
            "error_code": error_code,
            "failure_reason": failure_reason,
        },
    }))
}

fn execution_hash(
    request: &CertificationRequest,
    candidate: &CandidateCertificationInputs,
    execution: &CandidateExecution,
    executor_run_id: &str,
) -> String {
    hash_value(&serde_json::json!({
        "actual_output": execution.actual_output,
        "executor_run_id": executor_run_id,
        "fixture_id": request.fixture_id,
        "fixture_input": candidate.fixture.input,
        "metadata": execution.metadata,
        "request_id": request.id,
        "skill_source_hash": candidate.version.source_hash,
        "skill_version_id": request.skill_version_id,
    }))
}

fn failure_hashes(
    request: &CertificationRequest,
    environment_hash: &str,
    error_code: &str,
    failure_reason: &str,
    executor_run_id: &str,
) -> CertificationEvidenceHashes {
    CertificationEvidenceHashes {
        environment: environment_hash.to_string(),
        policy_snapshot: hash_value(&serde_json::json!({
            "company_id": request.company_id,
            "organization_id": request.organization_id,
            "skill_id": request.skill_id,
            "skill_version_id": request.skill_version_id,
        })),
        execution: hash_value(&serde_json::json!({
            "error_code": error_code,
            "executor_run_id": executor_run_id,
            "failure_reason": failure_reason,
            "fixture_id": request.fixture_id,
            "request_id": request.id,
            "skill_version_id": request.skill_version_id,
        })),
    }
}

use crate::wire_decode::{row_string_with_alias as row_string, row_u64, valid_sha256};

fn required_u64(row: &Value, camel: &str, snake: &str) -> Result<u64> {
    row_u64(row, camel, snake)
        .filter(|value| *value > 0)
        .with_context(|| format!("{snake} is missing or invalid"))
}

fn runtime_profile_matches(
    profile: &CertificationRuntimeProfile,
    expected_runtime_hash: &str,
) -> bool {
    valid_sha256(expected_runtime_hash) && profile.runtime_hash == expected_runtime_hash
}

pub fn hash_value(value: &Value) -> String {
    let canonical = crate::wire_decode::canonicalize(value);
    let bytes = serde_json::to_vec(&canonical).unwrap_or_else(|_| b"null".to_vec());
    sha256_prefixed(&bytes)
}

fn sha256_prefixed(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("sha256:{:x}", hasher.finalize())
}

#[cfg(test)]
#[path = "certification_tests.rs"]
mod tests;
