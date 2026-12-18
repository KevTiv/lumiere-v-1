//! Admission for outbound payloads that can include tenant data.
//!
//! Existing tenants with no policy keep their configured routing. Configured
//! policies apply to the entire unstructured payload, including caller text,
//! native provider history, attachments and tool output.
use std::collections::BTreeSet;
use std::sync::OnceLock;

use anyhow::Result;
use async_trait::async_trait;
use lumiere_policy_core::tenant_privacy::{EffectivePrivacy, ProviderMode};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use stdb_client::StdbClient;

use super::{
    embed::EmbedBatchResult,
    llm::{normalize_provider, LlmCompletion, LlmMessage, LlmRequest, LlmResponse},
    vision::MeteredDocument,
};
use crate::{config::Config, harness::ActorCredentials, state::AppState, tenant_privacy};

#[derive(Debug, thiserror::Error)]
#[error(
    "The company's AI privacy policy blocks this external request. Use an approved private action."
)]
pub struct DisclosureDenied;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CoveredEndpoint {
    MistralChatCompletions,
    MistralEmbeddings,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CoveredFeature {
    ToolCalling,
    Reasoning,
    NativeHistory,
}

/// Platform deployment configuration. A trusted operator verifies the account,
/// endpoint, features, covered models and region against the provider agreement.
/// The digest binds that verification to the actual configured credential.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RetentionApproval {
    endpoint: CoveredEndpoint,
    credential_sha256: String,
    region: String,
    evidence_ref: String,
    valid_until_unix: i64,
    models: BTreeSet<String>,
    #[serde(default)]
    features: BTreeSet<CoveredFeature>,
}

impl RetentionApproval {
    fn covers(
        &self,
        endpoint: CoveredEndpoint,
        credential_digest: &str,
        model: &str,
        now: i64,
        features: &BTreeSet<CoveredFeature>,
    ) -> bool {
        self.endpoint == endpoint
            && self.credential_sha256 == credential_digest
            && !self.region.trim().is_empty()
            && !self.evidence_ref.trim().is_empty()
            && self.valid_until_unix > now
            && (self.models.contains(model) || self.models.contains("*"))
            && features.is_subset(&self.features)
    }
}

fn approved(
    endpoint: CoveredEndpoint,
    key: Option<&str>,
    model: &str,
    features: &BTreeSet<CoveredFeature>,
) -> bool {
    let Some(key) = key.filter(|key| !key.trim().is_empty()) else {
        return false;
    };
    if model.trim().is_empty() || model.ends_with("-latest") {
        return false;
    }
    static APPROVALS: OnceLock<Vec<RetentionApproval>> = OnceLock::new();
    let approvals = APPROVALS.get_or_init(|| {
        let Ok(raw) = std::env::var("AI_ZERO_RETENTION_APPROVALS_JSON") else {
            return Vec::new();
        };
        match serde_json::from_str(&raw) {
            Ok(approvals) => approvals,
            Err(_) => {
                tracing::error!(
                    "Invalid zero-retention approvals; no external endpoint is approved"
                );
                Vec::new()
            }
        }
    });
    let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
    let now = chrono::Utc::now().timestamp();
    approvals
        .iter()
        .any(|entry| entry.covers(endpoint, &digest, model, now, features))
}

fn require_external(policy: &EffectivePrivacy, verified_zero_retention: bool) -> Result<()> {
    anyhow::ensure!(
        policy.permits_unstructured_egress()
            && (policy.provider_mode != ProviderMode::ApprovedZeroRetention
                || verified_zero_retention),
        DisclosureDenied
    );
    Ok(())
}

pub(crate) struct PrivacyCheckedLlm<'a> {
    state: &'a AppState,
    organization_id: u64,
    company_id: u64,
    actor: Option<&'a ActorCredentials>,
}

impl<'a> PrivacyCheckedLlm<'a> {
    pub(crate) fn new(
        state: &'a AppState,
        organization_id: u64,
        company_id: u64,
        actor: &'a ActorCredentials,
    ) -> Self {
        Self::for_scope(state, organization_id, company_id, Some(actor))
    }

    pub(crate) fn for_scope(
        state: &'a AppState,
        organization_id: u64,
        company_id: u64,
        actor: Option<&'a ActorCredentials>,
    ) -> Self {
        Self {
            state,
            organization_id,
            company_id,
            actor,
        }
    }

    async fn policy(&self) -> Result<EffectivePrivacy> {
        resolve(
            self.state,
            self.organization_id,
            self.company_id,
            self.actor,
        )
        .await
    }

    /// Reject a free-form assistance turn before retrieval and run persistence
    /// if its field rules preclude exporting unclassified input.
    pub(crate) async fn require_generation(&self) -> Result<()> {
        anyhow::ensure!(
            self.policy().await?.permits_unstructured_egress(),
            DisclosureDenied
        );
        Ok(())
    }
}

async fn resolve(
    state: &AppState,
    organization_id: u64,
    company_id: u64,
    actor: Option<&ActorCredentials>,
) -> Result<EffectivePrivacy> {
    let result = match actor {
        Some(actor) => tenant_privacy::resolve(state, organization_id, company_id, actor).await,
        None => tenant_privacy::resolve_for_service(state.stdb.as_ref(), organization_id).await,
    };
    result.map_err(|_| DisclosureDenied.into())
}

#[async_trait]
impl LlmCompletion for PrivacyCheckedLlm<'_> {
    fn validate_request(&self, req: &LlmRequest) -> Result<()> {
        self.state.providers.llm.validate_request(req)
    }

    async fn complete(&self, req: LlmRequest) -> Result<LlmResponse> {
        let policy = self.policy().await?;
        let config = self.state.config.as_ref();
        let zero_retention = policy.provider_mode == ProviderMode::ApprovedZeroRetention
            && config.kong_llm_url.is_none()
            && normalize_provider(&req.provider) == "mistral"
            && approved(
                CoveredEndpoint::MistralChatCompletions,
                config.mistral_api_key.as_deref(),
                &req.model,
                &chat_features(config, &req),
            );
        require_external(&policy, zero_retention)?;
        self.state.providers.llm.complete(req).await
    }
}

fn chat_features(config: &Config, req: &LlmRequest) -> BTreeSet<CoveredFeature> {
    let mut features = BTreeSet::new();
    if !req.tools.is_empty()
        || req.messages.iter().any(|message| {
            matches!(
                message,
                LlmMessage::AssistantToolCalls { .. } | LlmMessage::ToolResult { .. }
            )
        })
    {
        features.insert(CoveredFeature::ToolCalling);
    }
    if config.mistral_reasoning_models.contains(&req.model) {
        features.insert(CoveredFeature::Reasoning);
    }
    if req
        .messages
        .iter()
        .any(|message| matches!(message, LlmMessage::MistralAssistant(_)))
    {
        features.insert(CoveredFeature::NativeHistory);
    }
    features
}

fn require_embedding_policy(policy: &EffectivePrivacy, config: &Config) -> Result<()> {
    let zero_retention = policy.provider_mode == ProviderMode::ApprovedZeroRetention
        && config.embedding_provider == "mistral"
        && approved(
            CoveredEndpoint::MistralEmbeddings,
            config.mistral_api_key.as_deref(),
            &config.embedding_model_name(),
            &BTreeSet::new(),
        );
    require_external(policy, zero_retention)
}

pub(crate) async fn require_embedding(
    state: &AppState,
    organization_id: u64,
    company_id: u64,
    actor: &ActorCredentials,
) -> Result<()> {
    let policy = resolve(state, organization_id, company_id, Some(actor)).await?;
    require_embedding_policy(&policy, &state.config)
}

/// Apply current policy again at the actual metered provider call.
pub(crate) async fn embed_for_actor(
    state: &AppState,
    organization_id: u64,
    company_id: u64,
    actor: &ActorCredentials,
    texts: &[String],
) -> Result<EmbedBatchResult> {
    require_embedding(state, organization_id, company_id, actor).await?;
    state.providers.embedder.embed_batch_with_usage(texts).await
}

pub(crate) async fn require_service_embedding(
    stdb: &StdbClient,
    config: &Config,
    organization_id: u64,
) -> Result<()> {
    let policy = tenant_privacy::resolve_for_service(stdb, organization_id)
        .await
        .map_err(|_| DisclosureDenied)?;
    require_embedding_policy(&policy, config)
}

pub(crate) async fn require_web(
    state: &AppState,
    organization_id: u64,
    company_id: u64,
    actor: Option<&ActorCredentials>,
) -> Result<()> {
    let policy = resolve(state, organization_id, company_id, actor).await?;
    anyhow::ensure!(policy.permits_external_web(), DisclosureDenied);
    Ok(())
}

/// OCR and other unstructured surfaces require separate endpoint coverage.
pub(crate) async fn require_unverified_endpoint(
    state: &AppState,
    organization_id: u64,
    company_id: u64,
    actor: &ActorCredentials,
) -> Result<()> {
    let policy = resolve(state, organization_id, company_id, Some(actor)).await?;
    require_external(&policy, false)
}

pub(crate) async fn extract_ocr_for_actor(
    state: &AppState,
    actor: &lumiere_auth_context::ActorContext,
    credentials: &ActorCredentials,
    bytes: &[u8],
    mime_type: &str,
    page_allowance: u32,
) -> Result<MeteredDocument> {
    require_unverified_endpoint(state, actor.organization_id, actor.company_id, credentials)
        .await?;
    state
        .providers
        .vision
        .extract_metered(bytes, mime_type, "document", page_allowance)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_policy_refuses_unclassified_input_when_any_field_is_protected() {
        let mut policy = lumiere_policy_core::tenant_privacy::PrivacyPolicyDocument::default()
            .for_actor(&[], "");
        assert!(require_external(&policy, false).is_ok());
        policy.configured = true;
        policy.provider_mode = ProviderMode::ApprovedZeroRetention;
        assert!(require_external(&policy, false).is_err());
        assert!(require_external(&policy, true).is_ok());
        policy
            .sensitive_fields
            .insert("product.standard_price".into());
        assert!(require_external(&policy, true).is_err());
        policy.sensitive_fields.clear();
        policy.provider_mode = ProviderMode::PrivateOnly;
        assert!(require_external(&policy, true).is_err());
    }

    #[tokio::test]
    async fn protected_payloads_stop_on_policy_change_or_authority_loss() {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex,
        };

        use axum::{routing::get, Json, Router};
        use lumiere_policy_core::tenant_privacy::PrivacyPolicyDocument;
        use serde_json::json;

        use crate::{
            providers::{
                embed::EmbedProvider,
                vision::{ExtractedDocument, VisionProvider},
                web_search::{WebSearchHit, WebSearchProvider, WebSearchRequest},
            },
            routes::harness_descriptor::test_support,
            tools::{types::ToolContext, web_search::execute_search},
        };

        #[derive(Default)]
        struct Spy(Mutex<Vec<String>>);

        #[async_trait]
        impl LlmCompletion for Spy {
            async fn complete(&self, req: LlmRequest) -> Result<LlmResponse> {
                self.0.lock().unwrap().push(req.system);
                anyhow::bail!("test LLM transport reached")
            }
        }

        #[async_trait]
        impl EmbedProvider for Spy {
            async fn embed(&self, text: &str) -> Result<Vec<f32>> {
                self.embed_batch(&[text.to_owned()]).await.map(|_| vec![])
            }

            async fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
                self.0.lock().unwrap().extend_from_slice(texts);
                anyhow::bail!("test embedding transport reached")
            }

            fn dimensions(&self) -> u64 {
                1024
            }
            fn name(&self) -> &'static str {
                "spy-embed"
            }
        }

        #[async_trait]
        impl VisionProvider for Spy {
            async fn extract(&self, _: &[u8], _: &str, _: &str) -> Result<ExtractedDocument> {
                unreachable!("metered extraction must be used")
            }

            async fn extract_metered(
                &self,
                bytes: &[u8],
                _: &str,
                _: &str,
                _: u32,
            ) -> Result<MeteredDocument> {
                self.0
                    .lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(bytes).into_owned());
                anyhow::bail!("test OCR transport reached")
            }

            fn name(&self) -> &'static str {
                "spy-ocr"
            }
        }

        #[async_trait]
        impl WebSearchProvider for Spy {
            async fn search(&self, req: WebSearchRequest) -> Result<Vec<WebSearchHit>> {
                self.0.lock().unwrap().push(req.query);
                anyhow::bail!("test search transport reached")
            }

            fn name(&self) -> &'static str {
                "spy-search"
            }
        }

        let strict = Arc::new(AtomicBool::new(false));
        let policy_switch = Arc::clone(&strict);
        let identity = "a".repeat(64);
        let response_identity = identity.clone();
        let authority = Router::new().route(
            "/v1/ai/harness/privacy-policy/effective",
            get(move || {
                let strict = policy_switch.load(Ordering::SeqCst);
                let mut policy = PrivacyPolicyDocument::default().for_actor(&[], "");
                if strict {
                    policy.configured = true;
                    policy.revision = 1;
                    policy.provider_mode = ProviderMode::PrivateOnly;
                }
                std::future::ready(Json(json!({
                    "organizationId": 7,
                    "companyId": 9,
                    "actorIdentity": response_identity,
                    "privacy": policy,
                })))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = test_support::config();
        config.openai_api_key = Some("fixture-project-key".into());
        config.api_server_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        let server = tokio::spawn(async move { axum::serve(listener, authority).await.unwrap() });
        let mut state = test_support::state(config).await;
        let transport = Arc::new(Spy::default());
        state.providers.llm = transport.clone();
        state.providers.embedder = transport.clone();
        state.providers.vision = transport.clone();
        state.providers.web_search = transport.clone();
        let actor = ActorCredentials::new("fixture-token", identity).unwrap();
        let actor_context =
            lumiere_auth_context::ActorContext::new(&actor.identity_hex, &actor.stdb_token, 7, 9)
                .unwrap();
        let guarded = PrivacyCheckedLlm::new(&state, 7, 9, &actor);
        let tool = ToolContext {
            stdb: state.stdb.clone(),
            state: state.clone(),
            org_id: 7,
            company_id: 9,
            run_id: 42,
            skill_key: "process_research".into(),
            config_json: json!({}),
            inputs: json!({}),
            allowed_action_drafts: vec![],
            actor: Some(actor.clone()),
        };
        let request = |marker: &str| LlmRequest {
            provider: "mistral".into(),
            model: "synthetic-model".into(),
            system: marker.into(),
            messages: vec![LlmMessage::text("user", marker)],
            max_tokens: 32,
            temperature: None,
            top_p: None,
            tools: Vec::new(),
            single_shot_tool: false,
            thinking: Default::default(),
        };

        let legacy = "allowed-unconfigured-tenant-fixture";
        assert_eq!(
            guarded
                .complete(request(legacy))
                .await
                .unwrap_err()
                .to_string(),
            "test LLM transport reached"
        );
        assert_eq!(
            embed_for_actor(&state, 7, 9, &actor, &[legacy.into()])
                .await
                .unwrap_err()
                .to_string(),
            "test embedding transport reached"
        );
        assert_eq!(
            extract_ocr_for_actor(
                &state,
                &actor_context,
                &actor,
                legacy.as_bytes(),
                "image/png",
                1
            )
            .await
            .unwrap_err()
            .to_string(),
            "test OCR transport reached"
        );
        assert_eq!(
            execute_search(&tool, &json!({ "query": legacy }))
                .await
                .unwrap_err()
                .to_string(),
            "test search transport reached"
        );
        strict.store(true, Ordering::SeqCst);
        for provider in ["mistral", "openai"] {
            for marker in ["protected-prompt", "protected-repair", "protected-review"] {
                let mut req = request(marker);
                req.provider = provider.into();
                let denied = guarded.complete(req).await.unwrap_err();
                assert!(denied.is::<DisclosureDenied>());
            }
        }
        let denied = embed_for_actor(&state, 7, 9, &actor, &["protected-question".into()])
            .await
            .unwrap_err();
        assert!(denied.is::<DisclosureDenied>());
        let denied = extract_ocr_for_actor(
            &state,
            &actor_context,
            &actor,
            b"protected-attachment",
            "image/png",
            1,
        )
        .await
        .unwrap_err();
        assert!(denied.is::<DisclosureDenied>());
        let denied = execute_search(&tool, &json!({ "query": "protected-search" }))
            .await
            .unwrap_err();
        assert!(denied.is::<DisclosureDenied>());
        server.abort();
        let _ = server.await;
        assert!(guarded
            .complete(request("protected-while-authority-offline"))
            .await
            .unwrap_err()
            .is::<DisclosureDenied>());
        assert_eq!(*transport.0.lock().unwrap(), vec![legacy; 4]);
    }

    #[test]
    fn approval_binds_endpoint_account_model_features_and_expiry() {
        let approval = RetentionApproval {
            endpoint: CoveredEndpoint::MistralChatCompletions,
            credential_sha256: "account-a".into(),
            region: "eu".into(),
            evidence_ref: "review-a".into(),
            valid_until_unix: 100,
            models: BTreeSet::from(["example-model".into()]),
            features: BTreeSet::from([CoveredFeature::ToolCalling]),
        };
        assert!(approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-a",
            "example-model",
            99,
            &BTreeSet::new()
        ));
        assert!(!approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-b",
            "example-model",
            99,
            &BTreeSet::new()
        ));
        assert!(!approval.covers(
            CoveredEndpoint::MistralEmbeddings,
            "account-a",
            "example-model",
            99,
            &BTreeSet::new()
        ));
        assert!(!approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-a",
            "other-model",
            99,
            &BTreeSet::new()
        ));
        assert!(!approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-a",
            "example-model",
            100,
            &BTreeSet::new()
        ));
        assert!(!approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-a",
            "example-model",
            99,
            &BTreeSet::from([CoveredFeature::NativeHistory])
        ));
        assert!(approval.covers(
            CoveredEndpoint::MistralChatCompletions,
            "account-a",
            "example-model",
            99,
            &BTreeSet::from([CoveredFeature::ToolCalling])
        ));
    }
}
