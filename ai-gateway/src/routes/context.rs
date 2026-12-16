//! Explicit actor-authorized indexing. Clients select identities, never text.
use super::evidence::RAG_EVIDENCE_RETRIEVE_CAPABILITY;
use crate::{
    ai_agent::{ensure_allowed_action, resolve_surface_agent, ResolvedAgentConfig},
    error::{AppError, AppResult},
    harness::{
        entity_registry::lookup_indexable_spec, fetch_authorized_live_snapshots,
        resolve_snapshot_candidates, ActorCredentials, EntityRef, LiveSnapshot,
    },
    non_llm_spend::{execute_metered, MeteredResult, MeteredScope, MeteredUnit},
    retrieval_policy::{optional_retrieval, RetrievalOutcome},
    rig_agent::{
        activity_fingerprint, activity_for_snapshot, company_reindex_activity, Activity, ContextHit,
    },
    state::AppState,
};
use anyhow::{Context, Result};
use axum::{extract::State, Json};
use lumiere_auth_context::CapabilityGrantBounds;
use lumiere_policy_core::ai_catalog::SHARED_CATALOG_READ;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
const MAX_REFERENCES: usize = 8;
const MAX_PROJECTION_BYTES: usize = 64 * 1024;
const INDEX_CAPABILITY: &str = "ai.context.index";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContextSearchRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub query: String,
    pub top_k: Option<usize>,
    pub stdb_token: String,
    pub identity_hex: String,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContextCoverageRequest {
    pub org_id: u64,
    pub company_id: u64,
    pub stdb_token: String,
    pub identity_hex: String,
}
#[derive(Debug, Serialize)]
pub struct ContextCoverageResponse {
    pub indexed_points: u64,
}
#[derive(Debug, Serialize)]
pub struct ContextSearchResponse {
    pub hits: Vec<ContextHit>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActivityReference {
    pub resource_kind: String,
    pub resource_id: String,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContextIngestRequest {
    pub org_id: u64,
    pub company_id: u64,
    #[serde(default)]
    pub resources: Vec<ActivityReference>,
    pub catalog: Option<CatalogIndexRequest>,
    pub stdb_token: String,
    pub identity_hex: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogIndexRequest {
    before: Option<String>,
    preview: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ContextIngestResponse {
    pub indexed: usize,
    pub unchanged: usize,
    pub withheld: usize,
    pub automatic_backfill: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog: Option<CatalogIndexResult>,
}

#[derive(Debug, Serialize)]
pub struct CatalogIndexResult {
    pub ready: usize,
    pub preview: Option<String>,
    pub next_before: Option<String>,
}
fn unavailable(message: &str) -> AppError {
    AppError::Unavailable(message.into())
}
pub(crate) fn request_digest(
    label: &str,
    org: u64,
    company: u64,
    actor: &str,
    model: &str,
    bytes: &[u8],
) -> String {
    let mut hasher = Sha256::new();
    for part in [
        label.as_bytes(),
        &org.to_le_bytes(),
        &company.to_le_bytes(),
        actor.as_bytes(),
        model.as_bytes(),
        bytes,
    ] {
        hasher.update((part.len() as u64).to_le_bytes());
        hasher.update(part);
    }
    format!("context:{label}:{:x}", hasher.finalize())
}
fn references(resources: &[ActivityReference]) -> Result<Vec<EntityRef>> {
    if resources.is_empty() || resources.len() > MAX_REFERENCES {
        anyhow::bail!("activity indexing requires one to eight references");
    }
    let mut seen = HashSet::new();
    resources
        .iter()
        .map(|r| {
            let spec = lookup_indexable_spec(&r.resource_kind)
                .context("unsupported activity resource kind")?;
            let id = r
                .resource_id
                .parse::<u64>()
                .context("invalid activity identity")?;
            if r.resource_kind != spec.entity_type || id == 0 || r.resource_id != id.to_string() {
                anyhow::bail!(
                    "activity references require canonical kind and positive u64 decimal identity"
                );
            }
            if !seen.insert((spec.entity_type, id)) {
                anyhow::bail!("duplicate activity identity");
            }
            Ok(EntityRef {
                entity_type: spec.entity_type.to_owned(),
                entity_id: id,
                priority: 1.0,
            })
        })
        .collect()
}
#[derive(Debug, thiserror::Error)]
#[error("query embedding failed at {0}")]
pub(crate) struct QueryEmbeddingStage(pub &'static str);

/// Sanitized, non-PII diagnostic summary for query embedding failures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct QueryEmbeddingDiagnostic {
    pub stage: &'static str,
    pub reason: &'static str,
    pub stdb_status: Option<u16>,
    pub detail: &'static str,
}

#[must_use]
pub(crate) fn query_embedding_diagnostic(error: &anyhow::Error) -> QueryEmbeddingDiagnostic {
    let stage = error
        .downcast_ref::<QueryEmbeddingStage>()
        .map_or("unknown", |stage| stage.0);
    let metered = crate::non_llm_spend::classify_metered_error(error);
    let (reason, stdb_status, detail) = match stage {
        "metered_execution" | "unknown" => (metered.reason, metered.stdb_status, metered.detail),
        "configuration_or_input_bound" => (
            "embedding_disabled_or_input_bound",
            None,
            "query is empty exceeds 8192 bytes or embedding is disabled",
        ),
        "search_authority" if metered.reason != "unknown" => {
            (metered.reason, metered.stdb_status, metered.detail)
        }
        "search_authority" => (
            "search_authority_unavailable",
            metered.stdb_status,
            "failed to resolve actor capability grants",
        ),
        "search_grant" => (
            "search_grant_denied",
            None,
            "actor lacks evidence retrieve and shared catalog search grants",
        ),
        "search_collections" => (
            "search_collections_unavailable",
            None,
            "both activity and document vector collections are unready",
        ),
        "embedding_agent" if metered.reason != "unknown" => {
            (metered.reason, metered.stdb_status, metered.detail)
        }
        "embedding_agent" => (
            "embedding_agent_unavailable",
            metered.stdb_status,
            "embedding_query surface agent could not be resolved",
        ),
        "agent_action" => (
            "agent_action_denied",
            None,
            "agent does not permit embedding_query action",
        ),
        "spend_reader" => (
            "spend_reader_unconfigured",
            None,
            "AI_SPEND_READ_STDB_TOKEN spend reader client is not configured",
        ),
        "skill_recheck" if metered.reason != "unknown" => {
            (metered.reason, metered.stdb_status, metered.detail)
        }
        "skill_recheck" => (
            "skill_recheck_failed",
            metered.stdb_status,
            "failed to verify enabled generation skill before paid embedding",
        ),
        _ => (metered.reason, metered.stdb_status, metered.detail),
    };
    QueryEmbeddingDiagnostic {
        stage,
        reason,
        stdb_status,
        detail,
    }
}

#[derive(Clone, Copy)]
struct SearchGrants {
    evidence: Option<CapabilityGrantBounds>,
    catalog: Option<CapabilityGrantBounds>,
}

impl SearchGrants {
    fn for_query(self, bytes: usize) -> Self {
        let fits = |bounds: &CapabilityGrantBounds| bounds.max_bytes >= bytes as u64;
        Self {
            evidence: self.evidence.filter(fits),
            catalog: self.catalog.filter(fits),
        }
    }
}

async fn search_grants(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
) -> AppResult<SearchGrants> {
    let actor = lumiere_auth_context::ActorContext::new(
        &actor.identity_hex,
        &actor.stdb_token,
        org,
        company,
    )?;
    let grants = super::evidence::current_actor_grants(state, &actor).await?;
    Ok(SearchGrants {
        evidence: grants.bounds_for(&actor, RAG_EVIDENCE_RETRIEVE_CAPABILITY),
        catalog: grants.bounds_for(&actor, SHARED_CATALOG_READ),
    })
}

#[derive(Clone, Copy)]
pub(crate) enum QueryPurpose {
    Chat,
    Erp,
    Activity,
    PrivateActivity,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum DocumentSearch {
    Skipped,
    Ready,
    Unavailable,
}

pub(crate) struct AdmittedQuery {
    pub vector: Vec<f32>,
    pub activity_ready: bool,
    pub documents: DocumentSearch,
    query_bytes: usize,
}

/// Reuses one settled vector for the same actor/model/query, including lost replies.
/// Callers may reuse it across document and activity ANN, but still reauthorize hits.
pub(crate) async fn admitted_query_vector(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    query: &str,
    purpose: QueryPurpose,
    agent: Option<&ResolvedAgentConfig>,
) -> Result<AdmittedQuery> {
    if query.trim().is_empty() || query.len() > 8192 || !state.config.embedding_enabled() {
        return Err(QueryEmbeddingStage("configuration_or_input_bound").into());
    }
    let grants = search_grants(state, actor, org, company)
        .await
        .context(QueryEmbeddingStage("search_authority"))?
        .for_query(query.len());
    let evidence_allowed = grants.evidence.is_some();
    let catalog_allowed =
        !matches!(purpose, QueryPurpose::PrivateActivity) && grants.catalog.is_some();
    if !evidence_allowed && !catalog_allowed {
        return Err(
            anyhow::Error::new(AppError::Forbidden("AI search is not permitted".into()))
                .context(QueryEmbeddingStage("search_grant")),
        );
    }
    crate::providers::privacy::require_embedding(state, org, company, actor)
        .await
        .context(QueryEmbeddingStage("provider_privacy"))?;
    let activity_ready = state.rig.check_ready().await.is_ok();
    let documents = if evidence_allowed && matches!(purpose, QueryPurpose::Chat | QueryPurpose::Erp)
    {
        if state.vector_store.check_ready().await.is_ok() {
            DocumentSearch::Ready
        } else {
            DocumentSearch::Unavailable
        }
    } else {
        DocumentSearch::Skipped
    };
    if !activity_ready && documents != DocumentSearch::Ready {
        return Err(QueryEmbeddingStage("search_collections").into());
    }
    let resolved;
    let agent = match agent {
        Some(agent) => agent,
        None => {
            resolved = resolve_surface_agent(
                state.stdb.as_ref(),
                org,
                company,
                "embedding_query",
                None,
                None,
                state.config.ollama_supports_tool_calling,
            )
            .await
            .context(QueryEmbeddingStage("embedding_agent"))?;
            &resolved
        }
    };
    ensure_allowed_action(agent, "embedding_query").context(QueryEmbeddingStage("agent_action"))?;
    let reader = state
        .spend_read_stdb
        .as_deref()
        .context(QueryEmbeddingStage("spend_reader"))?;
    let model = state.config.embedding_model_name();
    let scope = MeteredScope {
        organization_id: org,
        company_id: company,
        agent_id: agent.agent_id,
        run_id: 0,
        actor_identity: actor.identity_hex.clone(),
        request_key: request_digest(
            "query",
            org,
            company,
            &actor.identity_hex,
            &model,
            query.as_bytes(),
        ),
        model,
        unit: MeteredUnit::Tokens,
        allowance: u32::try_from(query.len() + 128)?,
    };
    let generation_skill_key = matches!(purpose, QueryPurpose::Chat).then_some("rag_generation");
    if let Some(key) = generation_skill_key {
        crate::orchestrator::skill_access::ActorSkillAccess::new(
            state,
            org,
            company,
            &actor.stdb_token,
            &actor.identity_hex,
        )?
        .require(key)
        .await?;
    }
    let vector = execute_query_embedding(
        state.stdb.as_ref(),
        reader,
        state.providers.embedder.as_ref(),
        scope,
        query,
        generation_skill_key,
        Some((state, actor)),
    )
    .await?;
    Ok(AdmittedQuery {
        vector,
        activity_ready,
        documents,
        query_bytes: query.len(),
    })
}

/// The paid embedding boundary; the skill key is supplied only by server code.
async fn execute_query_embedding(
    stdb: &stdb_client::StdbClient,
    reader: &stdb_client::StdbClient,
    embedder: &dyn crate::providers::EmbedProvider,
    scope: MeteredScope,
    query: &str,
    generation_skill_key: Option<&str>,
    privacy_scope: Option<(&AppState, &ActorCredentials)>,
) -> Result<Vec<f32>> {
    if let Some(key) = generation_skill_key {
        crate::orchestrator::skill_loader::require_enabled_skill(
            stdb,
            scope.organization_id,
            scope.company_id,
            key,
        )
        .await
        .context(QueryEmbeddingStage("skill_recheck"))?;
    }
    let organization_id = scope.organization_id;
    let company_id = scope.company_id;
    execute_metered(stdb, reader, scope, || async {
        let input = [query.to_owned()];
        let response = match privacy_scope {
            Some((state, actor)) => {
                crate::providers::privacy::embed_for_actor(
                    state,
                    organization_id,
                    company_id,
                    actor,
                    &input,
                )
                .await?
            }
            None => embedder.embed_batch_with_usage(&input).await?,
        };
        let units = response
            .input_tokens
            .context("embedding provider omitted actual token usage")?;
        let mut vectors = response.vectors;
        if vectors.len() != 1 {
            anyhow::bail!("embedding provider returned unexpected vector count");
        }
        Ok(MeteredResult {
            value: vectors.remove(0),
            units,
        })
    })
    .await
    .context(QueryEmbeddingStage("metered_execution"))
}

pub async fn post_search(
    State(state): State<AppState>,
    Json(req): Json<ContextSearchRequest>,
) -> AppResult<Json<ContextSearchResponse>> {
    let actor = ActorCredentials::new(req.stdb_token, req.identity_hex)
        .map_err(|_| AppError::Forbidden("authenticated actor required".into()))?;
    let query = admitted_query_vector(
        &state,
        &actor,
        req.org_id,
        req.company_id,
        &req.query,
        QueryPurpose::Activity,
        None,
    )
    .await
    .map_err(|error| {
        if !error.is::<AppError>() {
            let diagnostic = query_embedding_diagnostic(&error);
            tracing::warn!(
                org_id = req.org_id,
                company_id = req.company_id,
                stage = diagnostic.stage,
                reason = diagnostic.reason,
                stdb_status = diagnostic.stdb_status,
                detail = diagnostic.detail,
                "Context search query embedding unavailable"
            );
        }
        activity_search_error(error)
    })?;
    let outcome = search_authorized_activity(
        &state,
        &actor,
        req.org_id,
        req.company_id,
        query,
        req.top_k.unwrap_or(8).clamp(1, 50),
    )
    .await
    .map_err(activity_search_error)?;
    if outcome.degraded && outcome.value.is_empty() {
        return Err(unavailable("authorized activity retrieval unavailable"));
    }
    Ok(Json(ContextSearchResponse {
        hits: outcome.value,
    }))
}

fn activity_search_error(error: anyhow::Error) -> AppError {
    error
        .downcast::<AppError>()
        .unwrap_or_else(|_| unavailable("authorized activity retrieval unavailable"))
}

/// Search through the actor's existing grants and rank only reauthorized hits.
/// Each source has its own bounds. A dependency failure withholds its hits.
pub(crate) async fn search_authorized_activity(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    query: AdmittedQuery,
    top_k: usize,
) -> Result<RetrievalOutcome<Vec<ContextHit>>> {
    let grants = search_grants(state, actor, org, company)
        .await?
        .for_query(query.query_bytes);
    let max_bytes = [grants.evidence, grants.catalog]
        .into_iter()
        .flatten()
        .map(|bounds| bounds.max_bytes)
        .max()
        .ok_or_else(|| AppError::Forbidden("AI search is not permitted".into()))?;
    let top_k = top_k.clamp(1, 50);
    let vector = query.vector;
    let private_query = grants.evidence.map(|bounds| (bounds, vector.clone()));
    let private = async {
        let Some((bounds, vector)) = private_query else {
            return Ok(Vec::new());
        };
        let limit = bounds.max_rows.min(top_k as u64) as usize;
        let hits = state
            .rig
            .search_scope_with_vector(org, company, &actor.identity_hex, vector, limit)
            .await?;
        let mut hits =
            resolve_private_activity_hits(state, actor, org, company, hits, limit).await?;
        truncate_activity_bytes(&mut hits, bounds.max_bytes)?;
        Ok(hits)
    };
    let shared = async {
        let Some(bounds) = grants.catalog else {
            return Ok(Vec::new());
        };
        let limit = bounds.max_rows.min(top_k as u64) as usize;
        let hits = state
            .rig
            .search_company_reindex_with_vector(org, company, vector, limit)
            .await?;
        let mut hits = reauthorize_company_hits(state, actor, org, company, hits, limit).await?;
        truncate_activity_bytes(&mut hits, bounds.max_bytes)?;
        Ok(hits)
    };
    let (private, shared) = tokio::join!(private, shared);
    for (source, result) in [("actor_activity", &private), ("shared_catalog", &shared)] {
        if let Err(error) = result {
            tracing::warn!(org_id = org, company_id = company, source, %error, "Activity retrieval unavailable");
        }
    }
    merge_activity_hits(private, shared, top_k, max_bytes)
}

fn merge_activity_hits(
    private: Result<Vec<ContextHit>>,
    shared: Result<Vec<ContextHit>>,
    top_k: usize,
    max_bytes: u64,
) -> Result<RetrievalOutcome<Vec<ContextHit>>> {
    let private = optional_retrieval(private);
    let shared = optional_retrieval(shared);
    let degraded = private.degraded || shared.degraded;
    let mut hits = private.value;
    hits.extend(shared.value);
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut seen = HashSet::new();
    hits.retain(|hit| {
        seen.insert((
            hit.record.semantic.resource_kind.clone(),
            hit.record.semantic.resource_id.clone(),
        ))
    });
    hits.truncate(top_k);
    truncate_activity_bytes(&mut hits, max_bytes)?;
    Ok(RetrievalOutcome {
        value: hits,
        degraded,
    })
}

async fn reauthorize_company_hits(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    mut hits: Vec<ContextHit>,
    limit: usize,
) -> Result<Vec<ContextHit>> {
    let model = state.config.embedding_model_name();
    hits.retain(|hit| {
        hit.record.is_company_reindex()
            && hit.record.semantic.organization_id == org
            && hit.record.semantic.company_id == company
            && hit.record.semantic.embedding_model == model
    });
    hits.truncate(limit);
    if hits.is_empty() {
        return Ok(hits);
    }
    let refs = resolve_snapshot_candidates(None, &[], &hits, hits.len());
    let snapshots = fetch_authorized_live_snapshots(state, actor, org, company, &refs).await?;
    // A reader has no authority to remove or repair another principal's
    // shared point. Missing, redacted, and stale candidates simply disappear.
    hits.retain(|hit| {
        snapshots
            .iter()
            .any(|snapshot| shared_hit_matches_snapshot(hit, org, company, snapshot))
    });
    Ok(hits)
}

fn shared_hit_matches_snapshot(
    hit: &ContextHit,
    org: u64,
    company: u64,
    snapshot: &crate::harness::LiveSnapshot,
) -> bool {
    let record = &hit.record.semantic;
    record.resource_kind == snapshot.entity_type
        && record.resource_id == snapshot.entity_id.to_string()
        && company_reindex_activity(
            org,
            company,
            &snapshot.entity_type,
            snapshot.entity_id,
            &snapshot.row,
        )
        .is_some_and(|activity| activity_fingerprint(&activity) == record.source_fingerprint)
}

/// Resolve current owner data and require the exact actor-filtered source fingerprint.
/// Missing, revoked, deleted and changed references are excluded and removed.
pub(crate) async fn reauthorize_activity_hits(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    hits: Vec<ContextHit>,
) -> Result<Vec<ContextHit>> {
    if hits.is_empty() {
        return Ok(Vec::new());
    }
    let bounds = activity_read_bounds(state, actor, org, company).await?;
    let limit = (bounds.max_rows.min(50) as usize).min(hits.len());
    let mut hits = resolve_private_activity_hits(state, actor, org, company, hits, limit).await?;
    truncate_activity_bytes(&mut hits, bounds.max_bytes)?;
    Ok(hits)
}

async fn activity_read_bounds(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
) -> AppResult<CapabilityGrantBounds> {
    super::evidence::require_scoped_capability_grant(
        state,
        &actor.identity_hex,
        &actor.stdb_token,
        org,
        company,
        RAG_EVIDENCE_RETRIEVE_CAPABILITY,
    )
    .await
}

fn truncate_activity_bytes(hits: &mut Vec<ContextHit>, max_bytes: u64) -> Result<()> {
    while !hits.is_empty() && serde_json::to_vec(&hits)?.len() as u64 > max_bytes {
        hits.pop();
    }
    Ok(())
}

async fn resolve_private_activity_hits(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    mut hits: Vec<ContextHit>,
    limit: usize,
) -> Result<Vec<ContextHit>> {
    anyhow::ensure!(hits.len() <= 50, "activity candidate bound exceeded");
    let model = state.config.embedding_model_name();
    hits.retain(|hit| {
        hit.record.actor_identity == actor.identity_hex
            && !hit.record.is_company_reindex()
            && hit.record.semantic.organization_id == org
            && hit.record.semantic.company_id == company
            && hit.record.semantic.embedding_model == model
    });
    hits.truncate(limit);
    if hits.is_empty() {
        return Ok(hits);
    }
    let refs = resolve_snapshot_candidates(None, &[], &hits, limit);
    let snapshots = fetch_authorized_live_snapshots(state, actor, org, company, &refs).await?;
    let allowed: HashSet<_> = snapshots
        .iter()
        .filter_map(|snapshot| {
            let activity =
                activity_for_snapshot(org, company, &actor.identity_hex, snapshot).ok()?;
            Some((
                activity.entity_type.clone(),
                activity.entity_id.clone(),
                activity_fingerprint(&activity),
            ))
        })
        .collect();
    let mut accepted = Vec::with_capacity(hits.len());
    for hit in hits {
        let record = &hit.record.semantic;
        if allowed.contains(&(
            record.resource_kind.clone(),
            record.resource_id.clone(),
            record.source_fingerprint.clone(),
        )) {
            accepted.push(hit);
        } else {
            state
                .rig
                .delete_reference(
                    org,
                    company,
                    &actor.identity_hex,
                    &record.resource_kind,
                    &record.resource_id,
                )
                .await?;
        }
    }
    Ok(accepted)
}

/// Per-reference result of one ingest pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IngestOutcome {
    Indexed,
    Unchanged,
    Withheld,
}

#[derive(Debug, Default)]
pub(crate) struct IngestReport {
    pub indexed: usize,
    pub unchanged: usize,
    pub withheld: usize,
    /// `(resource kind, resource id, outcome)` for every requested reference.
    pub outcomes: Vec<(String, u64, IngestOutcome)>,
}

impl IngestReport {
    fn record(&mut self, kind: &str, id: u64, outcome: IngestOutcome) {
        match outcome {
            IngestOutcome::Indexed => self.indexed += 1,
            IngestOutcome::Unchanged => self.unchanged += 1,
            IngestOutcome::Withheld => self.withheld += 1,
        }
        self.outcomes.push((kind.to_owned(), id, outcome));
    }
}

/// Per-company indexed point count. The actor must hold the retrieval grant;
/// the number is a coverage signal and never an authorization.
pub async fn post_coverage(
    State(state): State<AppState>,
    Json(req): Json<ContextCoverageRequest>,
) -> AppResult<Json<ContextCoverageResponse>> {
    let actor = ActorCredentials::new(req.stdb_token, req.identity_hex)
        .map_err(|_| AppError::Forbidden("authenticated actor required".into()))?;
    super::evidence::require_scoped_capability_grant(
        &state,
        &actor.identity_hex,
        &actor.stdb_token,
        req.org_id,
        req.company_id,
        RAG_EVIDENCE_RETRIEVE_CAPABILITY,
    )
    .await?;
    let indexed_points = state
        .rig
        .count_company_points(req.org_id, req.company_id)
        .await
        .map_err(|_| unavailable("activity index unavailable"))?;
    Ok(Json(ContextCoverageResponse { indexed_points }))
}

pub async fn post_ingest(
    State(state): State<AppState>,
    Json(req): Json<ContextIngestRequest>,
) -> AppResult<Json<ContextIngestResponse>> {
    let actor = ActorCredentials::new(req.stdb_token, req.identity_hex)
        .map_err(|_| AppError::Forbidden("authenticated actor required".into()))?;
    if let Some(catalog) = req.catalog {
        if !req.resources.is_empty() {
            return Err(AppError::BadRequest("choose one indexing mode".into()));
        }
        return index_catalog(&state, &actor, req.org_id, req.company_id, catalog)
            .await
            .map(Json);
    }
    let refs = references(&req.resources).map_err(|e| AppError::BadRequest(e.to_string()))?;
    tracing::info!(
        stage = "activity_index_started",
        org_id = req.org_id,
        company_id = req.company_id,
        reference_count = refs.len()
    );
    let report = ingest_references(&state, &actor, req.org_id, req.company_id, &refs).await?;
    tracing::info!(
        stage = "activity_index_finished",
        org_id = req.org_id,
        company_id = req.company_id,
        indexed = report.indexed,
        unchanged = report.unchanged,
        withheld = report.withheld
    );
    Ok(Json(ContextIngestResponse {
        indexed: report.indexed,
        unchanged: report.unchanged,
        withheld: report.withheld,
        automatic_backfill: false,
        catalog: None,
    }))
}

async fn require_catalog_owner(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
) -> AppResult<()> {
    let context = lumiere_auth_context::ActorContext::new(
        &actor.identity_hex,
        &actor.stdb_token,
        org,
        company,
    )
    .map_err(|_| AppError::Forbidden("authenticated actor required".into()))?;
    // Verify the session and company with the same authority used by chat.
    super::evidence::current_actor_grants(state, &context).await?;
    let identity = stdb_auth::identity_sql_literal(&context.identity)
        .map_err(|_| AppError::Forbidden("authenticated actor required".into()))?;
    let rows = state
        .stdb
        .query_sql(&format!(
            "SELECT role_id FROM user_organization WHERE organization_id = {org} \
         AND user_identity = {identity} AND is_active = true LIMIT 2"
        ))
        .await
        .map_err(|_| unavailable("catalog owner could not be verified"))?;
    let denied =
        || AppError::Forbidden("only the tenant Owner can rebuild the shared catalog".into());
    let [membership] = rows.as_slice() else {
        return Err(denied());
    };
    let role = catalog_id(membership, "roleId", "role_id").ok_or_else(denied)?;
    let owners = state
        .stdb
        .query_sql(&format!(
            "SELECT id, name, permissions FROM role WHERE id = {role} AND organization_id = {org} \
         AND is_system = true AND is_active = true LIMIT 1"
        ))
        .await
        .map_err(|_| unavailable("catalog owner could not be verified"))?;
    if !matches!(owners.as_slice(), [row] if catalog_id(row, "id", "id") == Some(role)
    && row["name"].as_str().is_some_and(|name| name.eq_ignore_ascii_case("owner"))
    && row["permissions"].as_array().is_some_and(|values| {
        values.iter().any(|value| value.as_str() == Some("*:*"))
    })) {
        return Err(denied());
    }
    Ok(())
}

fn catalog_id(row: &serde_json::Value, camel: &str, snake: &str) -> Option<u64> {
    let value = row.get(camel).or_else(|| row.get(snake))?;
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|id| *id > 0)
}

fn catalog_activity(org: u64, company: u64, snapshot: &LiveSnapshot) -> Option<Activity> {
    company_reindex_activity(
        org,
        company,
        &snapshot.entity_type,
        snapshot.entity_id,
        &snapshot.row,
    )
}

fn catalog_preview_key(
    org: u64,
    company: u64,
    actor: &str,
    model: &str,
    ids: &[u64],
    activities: &[Activity],
) -> String {
    let mut parts = ids.iter().map(u64::to_string).collect::<Vec<_>>();
    parts.extend(activities.iter().map(activity_fingerprint));
    request_digest(
        "catalog-preview",
        org,
        company,
        actor,
        model,
        parts.join("\n").as_bytes(),
    )
}

async fn index_catalog(
    state: &AppState,
    actor: &ActorCredentials,
    org: u64,
    company: u64,
    request: CatalogIndexRequest,
) -> AppResult<ContextIngestResponse> {
    require_catalog_owner(state, actor, org, company).await?;
    if !state.config.embedding_enabled() {
        return Err(unavailable("embeddings disabled"));
    }
    let before = request
        .before
        .as_deref()
        .map(|raw| {
            raw.parse::<u64>()
                .ok()
                .filter(|id| *id > 0 && id.to_string() == raw)
                .ok_or_else(|| AppError::BadRequest("invalid catalog cursor".into()))
        })
        .transpose()?;
    // Products are organization-owned in the canonical ERP resource registry.
    // Every field projection still goes through the company-scoped actor read.
    let mut ids = state
        .stdb
        .query_newest_ids(
            "product",
            &format!("organization_id = {org}"),
            before,
            MAX_REFERENCES + 1,
        )
        .await
        .map_err(|_| unavailable("catalog records could not be listed"))?;
    let has_more = ids.len() > MAX_REFERENCES;
    ids.truncate(MAX_REFERENCES);
    let refs = ids
        .iter()
        .map(|id| EntityRef {
            entity_type: "product".into(),
            entity_id: *id,
            priority: 1.0,
        })
        .collect::<Vec<_>>();
    let snapshots = if refs.is_empty() {
        Vec::new()
    } else {
        fetch_authorized_live_snapshots(state, actor, org, company, &refs)
            .await
            .map_err(|_| unavailable("authorized catalog projection unavailable"))?
    };
    let mut activities = snapshots
        .iter()
        .filter_map(|row| catalog_activity(org, company, row))
        .collect::<Vec<_>>();
    activities.sort_unstable_by(|a, b| a.entity_id.cmp(&b.entity_id));
    let key = catalog_preview_key(
        org,
        company,
        &actor.identity_hex,
        &state.config.embedding_model_name(),
        &ids,
        &activities,
    );
    if request
        .preview
        .as_ref()
        .is_some_and(|preview| preview != &key)
    {
        return Err(AppError::BadRequest(
            "catalog changed; preview this batch again".into(),
        ));
    }
    state
        .rig
        .check_ready()
        .await
        .map_err(|_| unavailable("activity index unavailable"))?;
    let mut report = IngestReport {
        withheld: ids.len().saturating_sub(activities.len()),
        ..Default::default()
    };
    let mut ready = 0;
    if request.preview.is_some() && !activities.is_empty() {
        publish_activities(state, actor, org, company, activities, &mut report, true).await?;
    } else {
        for activity in activities {
            if state
                .rig
                .activity_is_current(&activity)
                .await
                .map_err(|_| unavailable("activity index read unavailable"))?
            {
                report.unchanged += 1;
            } else {
                ready += 1;
            }
        }
        if ready > 0 {
            indexing_authority(state, org, company).await?;
        }
    }
    tracing::info!(
        stage = "catalog_index_batch",
        org_id = org,
        company_id = company,
        preview = request.preview.is_none(),
        ready,
        indexed = report.indexed,
        unchanged = report.unchanged,
        withheld = report.withheld,
        has_more
    );
    Ok(ContextIngestResponse {
        indexed: report.indexed,
        unchanged: report.unchanged,
        withheld: report.withheld,
        automatic_backfill: false,
        catalog: Some(CatalogIndexResult {
            ready,
            preview: request.preview.is_none().then_some(key),
            next_before: ids.last().filter(|_| has_more).map(u64::to_string),
        }),
    })
}

/// The one indexing path, shared by the explicit endpoint and the queue drain:
/// `embedding_index` agent action, the actor's `ai.context.index` grant,
/// field-filtered projection, spend admission and settlement, publication
/// revalidation, then the Qdrant upsert. Callers bound `refs` to eight.
pub(crate) async fn ingest_references(
    state: &AppState,
    actor: &ActorCredentials,
    org_id: u64,
    company_id: u64,
    refs: &[EntityRef],
) -> AppResult<IngestReport> {
    if refs.is_empty() || refs.len() > MAX_REFERENCES {
        return Err(AppError::BadRequest(
            "activity indexing requires one to eight references".into(),
        ));
    }
    if !state.config.embedding_enabled() {
        return Err(unavailable("embeddings disabled"));
    }
    let bounds = super::evidence::require_scoped_capability_grant(
        state,
        &actor.identity_hex,
        &actor.stdb_token,
        org_id,
        company_id,
        INDEX_CAPABILITY,
    )
    .await?;
    if refs.len() as u64 > bounds.max_rows {
        return Err(AppError::Forbidden("activity row grant exceeded".into()));
    }
    let snapshots = fetch_authorized_live_snapshots(state, actor, org_id, company_id, refs)
        .await
        .map_err(|_| unavailable("authorized indexing projection unavailable"))?;
    let mut activities = Vec::new();
    let mut bytes = 0usize;
    for snapshot in &snapshots {
        let activity = activity_for_snapshot(org_id, company_id, &actor.identity_hex, snapshot)
            .map_err(|_| {
                AppError::BadRequest("activity projection outside its input bound".into())
            })?;
        bytes = bytes.saturating_add(activity.text.len());
        activities.push(activity);
    }
    if bytes > MAX_PROJECTION_BYTES || bytes as u64 > bounds.max_bytes {
        return Err(AppError::Forbidden("activity byte grant exceeded".into()));
    }
    state
        .rig
        .check_ready()
        .await
        .map_err(|_| unavailable("activity index unavailable"))?;
    let mut report = IngestReport::default();
    for reference in refs {
        if !activities.iter().any(|a| {
            a.entity_type == reference.entity_type && a.entity_id == reference.entity_id.to_string()
        }) {
            state
                .rig
                .delete_reference(
                    org_id,
                    company_id,
                    &actor.identity_hex,
                    &reference.entity_type,
                    &reference.entity_id.to_string(),
                )
                .await
                .map_err(|_| unavailable("activity index removal unavailable"))?;
            report.record(
                &reference.entity_type,
                reference.entity_id,
                IngestOutcome::Withheld,
            );
        }
    }
    publish_activities(
        state,
        actor,
        org_id,
        company_id,
        activities,
        &mut report,
        false,
    )
    .await?;
    Ok(report)
}

/// Read the same agent and model authority before offering or applying a batch.
/// The native ledger still authorizes and reserves each actual embedding.
async fn indexing_authority(
    state: &AppState,
    org_id: u64,
    company_id: u64,
) -> AppResult<(ResolvedAgentConfig, &stdb_client::StdbClient)> {
    let agent = resolve_surface_agent(
        state.stdb.as_ref(),
        org_id,
        company_id,
        "activity_indexing",
        None,
        None,
        state.config.ollama_supports_tool_calling,
    )
    .await
    .map_err(|_| unavailable("activity indexing agent not configured"))?;
    ensure_allowed_action(&agent, "embedding_index")
        .map_err(|_| AppError::Forbidden("activity indexing action not permitted".into()))?;
    let model = state.config.embedding_model_name();
    if !agent.provider.eq_ignore_ascii_case("mistral") || !agent.allowed_models.contains(&model) {
        return Err(AppError::Forbidden(
            "activity indexing model is not admitted for this company".into(),
        ));
    }
    let reader = state
        .spend_read_stdb
        .as_deref()
        .ok_or_else(|| unavailable("embedding spend reader unavailable"))?;
    Ok((agent, reader))
}

async fn publish_activities(
    state: &AppState,
    actor: &ActorCredentials,
    org_id: u64,
    company_id: u64,
    activities: Vec<Activity>,
    report: &mut IngestReport,
    shared_catalog: bool,
) -> AppResult<()> {
    let (agent, reader) = indexing_authority(state, org_id, company_id).await?;
    for activity in activities {
        let entity_id: u64 = activity
            .entity_id
            .parse()
            .map_err(|_| unavailable("invalid projection identity"))?;
        if state
            .rig
            .activity_is_current(&activity)
            .await
            .map_err(|_| unavailable("activity index read unavailable"))?
        {
            report.record(&activity.entity_type, entity_id, IngestOutcome::Unchanged);
            continue;
        }
        if shared_catalog {
            require_catalog_owner(state, actor, org_id, company_id).await?;
        }
        let model = state.config.embedding_model_name();
        let scope = MeteredScope {
            organization_id: org_id,
            company_id,
            agent_id: agent.agent_id,
            run_id: 0,
            actor_identity: actor.identity_hex.clone(),
            request_key: request_digest(
                if shared_catalog {
                    "catalog_index"
                } else {
                    "index"
                },
                org_id,
                company_id,
                &actor.identity_hex,
                &model,
                activity_fingerprint(&activity).as_bytes(),
            ),
            model,
            unit: MeteredUnit::Tokens,
            allowance: u32::try_from(activity.text.len() + 128)
                .map_err(|_| AppError::BadRequest("projection too large".into()))?,
        };
        crate::providers::privacy::require_embedding(state, org_id, company_id, actor)
            .await
            .map_err(AppError::from_generation)?;
        let vector: Vec<f32> = execute_metered(state.stdb.as_ref(), reader, scope, || async {
            let response = crate::providers::privacy::embed_for_actor(
                state,
                org_id,
                company_id,
                actor,
                std::slice::from_ref(&activity.text),
            )
            .await?;
            let units = response
                .input_tokens
                .context("embedding provider omitted actual token usage")?;
            let mut vectors = response.vectors;
            if vectors.len() != 1 {
                anyhow::bail!("embedding provider returned unexpected vector count");
            }
            Ok(MeteredResult {
                value: vectors.remove(0),
                units,
            })
        })
        .await
        .map_err(|error| {
            let diagnostic = crate::non_llm_spend::classify_metered_error(&error);
            tracing::warn!(
                org_id,
                company_id,
                agent_id = agent.agent_id,
                shared_catalog,
                reason = diagnostic.reason,
                stdb_status = diagnostic.stdb_status,
                detail = diagnostic.detail,
                "Activity indexing embedding unavailable"
            );
            unavailable("activity embedding admission or settlement unavailable")
        })?;
        if shared_catalog {
            require_catalog_owner(state, actor, org_id, company_id).await?;
        } else {
            super::evidence::require_scoped_capability_grant(
                state,
                &actor.identity_hex,
                &actor.stdb_token,
                org_id,
                company_id,
                INDEX_CAPABILITY,
            )
            .await?;
        }
        let current = fetch_authorized_live_snapshots(
            state,
            actor,
            org_id,
            company_id,
            &[EntityRef {
                entity_type: activity.entity_type.clone(),
                entity_id,
                priority: 1.0,
            }],
        )
        .await
        .map_err(|_| unavailable("publication revalidation unavailable"))?;
        let unchanged = current
            .first()
            .and_then(|snapshot| {
                if shared_catalog {
                    catalog_activity(org_id, company_id, snapshot)
                } else {
                    activity_for_snapshot(org_id, company_id, &actor.identity_hex, snapshot).ok()
                }
            })
            .is_some_and(|fresh| activity_fingerprint(&fresh) == activity_fingerprint(&activity));
        if !unchanged {
            if !shared_catalog {
                state
                    .rig
                    .delete_reference(
                        org_id,
                        company_id,
                        &actor.identity_hex,
                        &activity.entity_type,
                        &activity.entity_id,
                    )
                    .await
                    .map_err(|_| unavailable("activity index removal unavailable"))?;
            }
            report.record(&activity.entity_type, entity_id, IngestOutcome::Withheld);
            continue;
        }
        let kind = activity.entity_type.clone();
        state
            .rig
            .upsert_activities_with_vectors(&[activity], vec![vector])
            .await
            .map_err(|_| unavailable("activity publication unavailable"))?;
        report.record(&kind, entity_id, IngestOutcome::Indexed);
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn catalog_only_authority_cannot_dispatch_private_activity_queries() {
        use crate::routes::harness_descriptor::test_support;
        use axum::{routing::get, Router};

        let identity = "a".repeat(64);
        let stub_identity = identity.clone();
        let app = Router::new().route(
            "/v1/ai/capability-grants",
            get(move || {
                let identity = stub_identity.clone();
                async move {
                    Json(serde_json::json!({
                        "organizationId": 7, "companyId": 11, "actorIdentity": identity,
                        "grants": [{"capabilityKey": SHARED_CATALOG_READ, "maxRows": 20, "maxBytes": 65536}]
                    }))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = test_support::config();
        config.api_server_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        config.embedding_provider = "ollama".into();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = test_support::state(config).await;
        let actor = ActorCredentials::new("member", identity).unwrap();
        let grants = search_grants(&state, &actor, 7, 11).await.unwrap();
        assert!(grants.catalog.is_some());
        assert!(grants.evidence.is_none());
        let result = admitted_query_vector(
            &state,
            &actor,
            7,
            11,
            "Test product",
            QueryPurpose::PrivateActivity,
            None,
        )
        .await;
        assert!(matches!(result, Err(ref error) if error.is::<AppError>()));
        server.abort();
    }

    #[test]
    fn catalog_bounds_do_not_widen_an_explicit_evidence_grant() {
        let grants = SearchGrants {
            evidence: Some(CapabilityGrantBounds {
                max_rows: 2,
                max_bytes: 4,
            }),
            catalog: Some(CapabilityGrantBounds {
                max_rows: 20,
                max_bytes: 1024,
            }),
        };
        let grants = grants.for_query(5);
        assert!(grants.catalog.is_some());
        assert!(grants.evidence.is_none());
    }

    #[test]
    fn catalog_preview_is_bound_to_the_owner_company_and_current_projection() {
        let ids = [17, 5];
        let mut product = LiveSnapshot {
            entity_type: "product".into(),
            entity_id: 17,
            label: "Product #17".into(),
            snapshot_at: "now".into(),
            relations: Vec::new(),
            row: serde_json::json!({"name":"Test chicken", "private_note":"never embed"}),
        };
        let activity = catalog_activity(4097, 4097, &product).unwrap();
        assert!(!activity.text.contains("never embed"));
        let activities = [activity];
        let key = catalog_preview_key(4097, 4097, "owner-a", "embed", &ids, &activities);
        assert_ne!(
            key,
            catalog_preview_key(4097, 4098, "owner-a", "embed", &ids, &activities)
        );
        assert_ne!(
            key,
            catalog_preview_key(4097, 4097, "owner-b", "embed", &ids, &activities)
        );
        assert_ne!(
            key,
            catalog_preview_key(4097, 4097, "owner-a", "embed", &[17], &activities)
        );
        product.row = serde_json::json!({"name":"Renamed"});
        let updated = catalog_activity(4097, 4097, &product).unwrap();
        assert_ne!(
            key,
            catalog_preview_key(4097, 4097, "owner-a", "embed", &ids, &[updated])
        );
    }

    #[test]
    fn shared_candidate_requires_the_readers_current_exact_projection() {
        use crate::{
            harness::LiveSnapshot,
            qdrant_client::SemanticIndexRecord,
            rig_agent::{ActivityIndexRecord, COMPANY_REINDEX_SCOPE},
        };
        let activity = company_reindex_activity(
            7, 11, "sale_order", 42,
            &serde_json::json!({"reference":"SO-42","amountTotal":900,"privateNote":"do not embed"}),
        ).unwrap();
        assert!(!activity.text.contains("900"));
        assert!(!activity.text.contains("do not embed"));
        assert_eq!(activity.timestamp, 0);
        let hit = ContextHit {
            score: 0.9,
            record: ActivityIndexRecord {
                actor_identity: COMPANY_REINDEX_SCOPE.into(),
                activity_timestamp: 0,
                semantic: SemanticIndexRecord {
                    organization_id: 7,
                    company_id: 11,
                    resource_kind: "sale_order".into(),
                    resource_id: "42".into(),
                    source_fingerprint: activity_fingerprint(&activity),
                    resource_version: activity_fingerprint(&activity),
                    embedding_model: "mistral-embed".into(),
                    indexed_at: "t".into(),
                    tags: vec![COMPANY_REINDEX_SCOPE.into()],
                },
            },
        };
        let mut snapshot = LiveSnapshot {
            entity_type: "sale_order".into(),
            entity_id: 42,
            label: "Sale order #42".into(),
            snapshot_at: "now".into(),
            relations: Vec::new(),
            row: serde_json::json!({"reference":"SO-42"}),
        };
        assert!(shared_hit_matches_snapshot(&hit, 7, 11, &snapshot));
        assert!(!shared_hit_matches_snapshot(&hit, 7, 12, &snapshot));
        assert!(!shared_hit_matches_snapshot(&hit, 8, 11, &snapshot));
        snapshot.row = serde_json::json!({"id":42,"amountTotal":900});
        assert!(!shared_hit_matches_snapshot(&hit, 7, 11, &snapshot));
        snapshot.row = serde_json::json!({"reference":"renamed"});
        assert!(!shared_hit_matches_snapshot(&hit, 7, 11, &snapshot));
    }

    #[tokio::test]
    async fn shared_lookup_drops_hidden_fields_and_revoked_readers() {
        use crate::{
            providers,
            qdrant_client::VectorStore,
            rate_limit::AgentRateLimiter,
            rig_agent::{ActivityIndexRecord, RigContext, COMPANY_REINDEX_SCOPE},
        };
        use axum::{
            http::{HeaderMap, StatusCode},
            response::IntoResponse,
            routing::get,
            Router,
        };
        use serde_json::json;
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };

        let revoked = Arc::new(AtomicBool::new(false));
        let revoke = revoked.clone();
        let app = Router::new().route(
            "/v1/authoritative/sale-orders/42",
            get(move |headers: HeaderMap| {
                let revoke = revoke.clone();
                async move {
                    let token = headers.get("authorization").and_then(|v| v.to_str().ok());
                    let identity = headers.get("x-stdb-identity").and_then(|v| v.to_str().ok());
                    let data = match (token, identity) {
                        (Some("Bearer fixture-a"), Some("reader-a"))
                            if !revoke.load(Ordering::Relaxed) =>
                        {
                            json!({"id":42,"organizationId":7,"companyId":11,"reference":"SO-42"})
                        }
                        (Some("Bearer fixture-b"), Some("reader-b")) => {
                            json!({"id":42,"organizationId":7,"companyId":11})
                        }
                        _ => return StatusCode::FORBIDDEN.into_response(),
                    };
                    Json(json!({"data":data})).into_response()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = providers::readiness_tests::test_config();
        config.api_server_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::new();
        let providers = providers::build(&config).unwrap();
        let rig = RigContext::new(&config, providers.clone()).await.unwrap();
        let vectors = VectorStore::new(&config.qdrant_url, None, config.qdrant_collection.clone())
            .await
            .unwrap();
        let activity =
            company_reindex_activity(7, 11, "sale_order", 42, &json!({"reference":"SO-42"}))
                .unwrap();
        let hit = ContextHit {
            score: 0.9,
            record: ActivityIndexRecord {
                actor_identity: COMPANY_REINDEX_SCOPE.into(),
                activity_timestamp: 0,
                semantic: crate::qdrant_client::SemanticIndexRecord {
                    organization_id: 7,
                    company_id: 11,
                    resource_kind: "sale_order".into(),
                    resource_id: "42".into(),
                    source_fingerprint: activity_fingerprint(&activity),
                    resource_version: activity_fingerprint(&activity),
                    embedding_model: config.embedding_model_name(),
                    indexed_at: "t".into(),
                    tags: vec![COMPANY_REINDEX_SCOPE.into()],
                },
            },
        };
        let state = AppState {
            stdb: Arc::new(stdb_client::StdbClient::new(
                config.stdb_host.clone(),
                config.stdb_module.clone(),
                config.stdb_token.clone(),
            )),
            config: Arc::new(config),
            providers,
            vector_store: Arc::new(vectors),
            rig: Arc::new(rig),
            spend_read_stdb: None,
            http: Arc::new(http),
            analytics: lumiere_product_analytics::ProductAnalytics::default(),
            activity_watermarks: Default::default(),
            download_jobs: Default::default(),
            kaggle_search_cache: Default::default(),
            agent_rate_limiter: Arc::new(AgentRateLimiter::new()),
        };
        let alice = ActorCredentials::new("fixture-a", "reader-a").unwrap();
        let bob = ActorCredentials::new("fixture-b", "reader-b").unwrap();
        let shared = reauthorize_company_hits(&state, &alice, 7, 11, vec![hit.clone()], 1)
            .await
            .unwrap();
        let outcome = merge_activity_hits(
            Err(anyhow::anyhow!("private activity unavailable")),
            Ok(shared),
            1,
            64 * 1024,
        )
        .unwrap();
        assert!(outcome.degraded);
        assert_eq!(outcome.value.len(), 1);
        assert_eq!(outcome.value[0].record.semantic.resource_id, "42");
        assert!(
            reauthorize_company_hits(&state, &bob, 7, 11, vec![hit.clone()], 1)
                .await
                .unwrap()
                .is_empty()
        );
        revoked.store(true, Ordering::Relaxed);
        assert!(
            reauthorize_company_hits(&state, &alice, 7, 11, vec![hit], 1)
                .await
                .unwrap()
                .is_empty()
        );
        server.abort();
    }

    #[tokio::test]
    async fn disabled_rag_skill_blocks_embedding_before_spend_or_io() {
        use crate::orchestrator::skill_loader::tests::{sats_rows, skill_availability_rows};
        use axum::{extract::State, routing::post, Router};
        use std::sync::{Arc, Mutex};

        struct NeverEmbed;
        #[async_trait::async_trait]
        impl crate::providers::EmbedProvider for NeverEmbed {
            async fn embed(&self, _: &str) -> Result<Vec<f32>> {
                panic!("disabled skill must not embed")
            }
            async fn embed_batch(&self, _: &[String]) -> Result<Vec<Vec<f32>>> {
                panic!("disabled skill must not embed")
            }
            fn dimensions(&self) -> u64 {
                1
            }
            fn name(&self) -> &'static str {
                "never"
            }
        }
        async fn sql(
            State(case): State<Arc<Mutex<&'static str>>>,
            statement: String,
        ) -> Json<serde_json::Value> {
            Json(sats_rows(
                skill_availability_rows(&statement, "rag_generation", *case.lock().unwrap())
                    .expect("skill availability check must precede any spend SQL"),
            ))
        }
        let case = Arc::new(Mutex::new("active"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stdb = stdb_client::StdbClient::new(
            format!("http://{}", listener.local_addr().unwrap()),
            "fixture".into(),
            "gateway".into(),
        );
        let app = Router::new()
            .route("/v1/database/fixture/sql", post(sql))
            .with_state(case.clone());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        crate::orchestrator::skill_loader::require_enabled_skill(&stdb, 1, 3, "rag_generation")
            .await
            .unwrap();
        for changed in ["missing", "disabled"] {
            *case.lock().unwrap() = changed;
            let error = execute_query_embedding(
                &stdb,
                &stdb,
                &NeverEmbed,
                MeteredScope {
                    organization_id: 1,
                    company_id: 3,
                    agent_id: 42,
                    run_id: 0,
                    actor_identity: "actor".into(),
                    request_key: "query".into(),
                    model: "mistral-embed".into(),
                    unit: MeteredUnit::Tokens,
                    allowance: 128,
                },
                "answer",
                Some("rag_generation"),
                None,
            )
            .await
            .unwrap_err();
            assert!(error.is::<crate::error::SkillUnavailable>());
            assert_eq!(
                error.downcast_ref::<QueryEmbeddingStage>().unwrap().0,
                "skill_recheck"
            );
        }
        server.abort();
    }

    #[test]
    fn references_require_canonical_bounded_exact_identity() {
        let resource = |id: &str| ActivityReference {
            resource_kind: "sale_order".into(),
            resource_id: id.into(),
        };
        assert_eq!(
            references(&[resource("18446744073709551615")]).unwrap()[0].entity_id,
            u64::MAX
        );
        for id in ["0", "01", "-1", "1.0", "1e3", "18446744073709551616"] {
            assert!(references(&[resource(id)]).is_err());
        }
        assert!(references(&[]).is_err());
        assert!(references(&[resource("1"), resource("1")]).is_err());
        assert!(references(
            &(1..=9)
                .map(|id| resource(&id.to_string()))
                .collect::<Vec<_>>()
        )
        .is_err());
        assert!(references(&[ActivityReference {
            resource_kind: "private_table".into(),
            resource_id: "1".into()
        }])
        .is_err());
        assert!(serde_json::from_value::<ActivityReference>(
            serde_json::json!({"resource_kind":"sale_order", "resource_id":"1", "text":"forged"})
        )
        .is_err());
    }
    #[test]
    fn metering_key_is_stable_and_scope_model_content_bound() {
        let key = request_digest("index", 7, 9, "actor", "mistral-embed", b"content");
        assert_eq!(
            key,
            request_digest("index", 7, 9, "actor", "mistral-embed", b"content")
        );
        for other in [
            request_digest("index", 7, 10, "actor", "mistral-embed", b"content"),
            request_digest("index", 7, 9, "other", "mistral-embed", b"content"),
            request_digest("index", 7, 9, "actor", "different-model", b"content"),
            request_digest("index", 7, 9, "actor", "mistral-embed", b"changed"),
        ] {
            assert_ne!(key, other);
        }
        for label in ["index", "catalog_index", "query", "reindex"] {
            let generated = request_digest(label, 7, 9, "actor", "mistral-embed", b"content");
            assert!(
                crate::ai_spend::validate_request_key(&generated).is_ok(),
                "request_digest({label}) must satisfy validate_request_key: {generated}"
            );
        }
    }

    #[test]
    fn query_embedding_diagnostic_classifies_stages_and_sanitizes_details() {
        use stdb_client::StdbClientError;

        let budget_missing = anyhow::Error::new(StdbClientError::Http(
            "400 Bad Request".into(),
            "current period allowance has not been provisioned; query=top-secret-user-text".into(),
        ))
        .context("metered spend native operation failed")
        .context(QueryEmbeddingStage("metered_execution"));
        let diag = query_embedding_diagnostic(&budget_missing);
        assert_eq!(diag.stage, "metered_execution");
        assert_eq!(diag.reason, "budget_period_missing");
        assert_eq!(diag.stdb_status, Some(400));
        assert!(!diag.detail.contains("top-secret-user-text"));

        let missing_price = anyhow::Error::new(StdbClientError::Http(
            "400 Bad Request".into(),
            "metered price is not configured".into(),
        ))
        .context(QueryEmbeddingStage("metered_execution"));
        let diag = query_embedding_diagnostic(&missing_price);
        assert_eq!(diag.stage, "metered_execution");
        assert_eq!(diag.reason, "metered_price_missing");
        assert_eq!(diag.stdb_status, Some(400));

        let unconfigured_reader: anyhow::Error = QueryEmbeddingStage("spend_reader").into();
        let diag = query_embedding_diagnostic(&unconfigured_reader);
        assert_eq!(diag.stage, "spend_reader");
        assert_eq!(diag.reason, "spend_reader_unconfigured");
        assert_eq!(diag.stdb_status, None);

        let missing_collections: anyhow::Error = QueryEmbeddingStage("search_collections").into();
        let diag = query_embedding_diagnostic(&missing_collections);
        assert_eq!(diag.stage, "search_collections");
        assert_eq!(diag.reason, "search_collections_unavailable");

        let denied_action =
            anyhow::anyhow!("forbidden action").context(QueryEmbeddingStage("agent_action"));
        let diag = query_embedding_diagnostic(&denied_action);
        assert_eq!(diag.stage, "agent_action");
        assert_eq!(diag.reason, "agent_action_denied");
    }
}
