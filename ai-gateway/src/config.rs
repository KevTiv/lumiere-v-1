use crate::wire_decode::valid_sha256;
use anyhow::{Context, Result};
use stdb_config::{env_stdb_host_or_next_public, normalize_stdb_http_host, runtime_is_production};

/// Explicit Mistral reasoning effort, for models admitted by configuration.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MistralReasoningEffort {
    None,
    Low,
    Medium,
    High,
    Max,
}

impl MistralReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Max => "max",
        }
    }
}

/// Returns whether a Mistral model is always-reasoning and rejects
/// `reasoning_effort = "none"` (requiring at least `"low"`).
pub fn mistral_model_requires_reasoning(model: &str) -> bool {
    model.starts_with("mistral-5-")
        || model == "mistral-large-4"
        || model.starts_with("mistral-large-4-")
}

impl std::str::FromStr for MistralReasoningEffort {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim() {
            "none" => Ok(Self::None),
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            "max" => Ok(Self::Max),
            _ => anyhow::bail!("MISTRAL_REASONING_EFFORT must be none, low, medium, high, or max"),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    /// Shared secret required on non-health HTTP routes (`X-Lumiere-Gateway-Secret`).
    pub internal_secret: Option<String>,
    /// Server-only HMAC key for trusted execution envelopes.
    pub ai_execution_envelope_key: Option<String>,
    pub qdrant_url: String,
    pub qdrant_api_key: Option<String>,
    pub qdrant_collection: String,
    // SpacetimeDB connection
    pub stdb_host: String,
    pub stdb_module: String,
    pub stdb_token: String,
    /// Dedicated executor identity for server-owned AI certification runs.
    ///
    /// When absent, the certification worker is disabled. This token must not
    /// be shared with the HTTP gateway or browser-facing sessions.
    pub ai_certification_stdb_token: Option<String>,
    /// Dedicated read identity for private H5b spend and draft-request tables.
    ///
    /// Reads only; it must differ from `STDB_TOKEN` and the certification token.
    pub ai_spend_read_stdb_token: Option<String>,
    /// SHA-256 fingerprint of the certification executor build/profile.
    pub ai_certification_runtime_hash: Option<String>,
    /// How often the certification worker polls for queued requests (seconds).
    pub ai_certification_poll_secs: u64,
    /// Maximum certification requests claimed per poll cycle.
    pub ai_certification_batch_size: u32,
    /// Hard deadline for one candidate adapter execution (seconds).
    pub ai_certification_timeout_secs: u64,
    /// How often the queue worker polls for pending jobs (seconds)
    pub worker_poll_secs: u64,
    /// Max jobs to process per poll cycle
    pub worker_batch_size: u32,

    // ── Embeddings (unified Qdrant pipeline) ─────────────────────────────────
    /// Embedding provider: production defaults to Mistral; explicit disabled is respected.
    pub embedding_provider: String,
    pub ollama_url: String,
    pub ollama_embed_model: String,
    pub ollama_vision_model: String,
    pub ollama_llm_model: String,
    /// Explicit opt-in for Ollama tool calling in the reasoning/review/decision
    /// roles. Off by default: Ollama models otherwise stay on the legacy
    /// single-shot (no tools) path documented in
    /// `docs/plans/ai-harness-completion-issues.md`.
    pub ollama_supports_tool_calling: bool,
    pub mistral_api_key: Option<String>,
    /// Optional transport default, limited to `mistral_reasoning_models`.
    pub mistral_reasoning_effort: Option<MistralReasoningEffort>,
    /// Exact, case-sensitive model IDs supporting explicit reasoning controls.
    pub mistral_reasoning_models: Vec<String>,
    pub google_api_key: Option<String>,
    pub gemini_embed_model: String,

    // ── LLM (Kong internal route or direct provider HTTP) ────────────────────
    /// When set, chat completions go through Kong AI Gateway (OpenAI-compatible).
    pub kong_llm_url: Option<String>,
    pub kong_llm_service_token: Option<String>,
    /// Optional exact, non-generative endpoint used by `/health/ready`.
    pub kong_llm_readiness_url: Option<String>,

    // ── Context layer (vision / parser) ──────────────────────────────────────
    pub vision_provider: String,
    /// Reviewed exact OCR model ID. Rolling aliases are rejected.
    pub mistral_ocr_model: String,
    /// Upper bound on pages submitted for one OCR request.
    pub mistral_ocr_max_pages: u32,
    pub document_parser: String,
    pub unstructured_url: String,
    pub unstructured_api_key: Option<String>,
    pub activity_refs_collection: String,
    pub activity_ingest_interval_secs: u64,
    pub max_upload_bytes: usize,

    /// Web search provider: `tavily` (default) | `disabled`
    pub web_search_provider: String,
    pub web_search_api_key: Option<String>,
    pub web_fetch_max_bytes: usize,

    /// Rust api-server base URL for typed owner-report previews and other
    /// protected domain services. Optional — report-composer returns 503 when unset.
    pub api_server_url: Option<String>,
}

impl Config {
    /// Disabled embedding must not initialize collections or claim queued work.
    pub fn embedding_enabled(&self) -> bool {
        self.embedding_provider != "disabled"
    }

    pub fn embedding_model_name(&self) -> String {
        match self.embedding_provider.as_str() {
            "disabled" => "disabled".to_string(),
            "mistral" => "mistral-embed".to_string(),
            "gemini" => self.gemini_embed_model.clone(),
            _ => self.ollama_embed_model.clone(),
        }
    }

    pub fn from_env() -> Result<Self> {
        let (mistral_reasoning_effort, mistral_reasoning_models) = parse_mistral_reasoning(
            std::env::var("MISTRAL_REASONING_EFFORT").ok().as_deref(),
            std::env::var("MISTRAL_REASONING_MODELS").ok().as_deref(),
        )?;
        let google_api_key = std::env::var("GOOGLE_API_KEY")
            .ok()
            .or_else(|| std::env::var("GEMINI_API_KEY").ok())
            .filter(|v| !v.trim().is_empty());
        let stdb_token = std::env::var("STDB_TOKEN").context("STDB_TOKEN is required")?;
        let (ai_certification_stdb_token, ai_certification_runtime_hash) =
            validate_certification_identity(
                std::env::var("AI_CERTIFICATION_STDB_TOKEN").ok(),
                std::env::var("AI_CERTIFICATION_RUNTIME_HASH").ok(),
            )?;
        ensure_dedicated_certification_token(&stdb_token, ai_certification_stdb_token.as_deref())?;
        let ai_spend_read_stdb_token = std::env::var("AI_SPEND_READ_STDB_TOKEN")
            .ok()
            .filter(|value| !value.trim().is_empty());
        ensure_dedicated_spend_read_token(
            &stdb_token,
            ai_certification_stdb_token.as_deref(),
            ai_spend_read_stdb_token.as_deref(),
        )?;
        let ai_execution_envelope_key =
            validate_execution_envelope_key(std::env::var("AI_EXECUTION_ENVELOPE_KEY").ok())?;
        if runtime_is_production() && ai_execution_envelope_key.is_none() {
            anyhow::bail!("AI_EXECUTION_ENVELOPE_KEY is required in production");
        }

        let production = runtime_is_production();
        let embedding_provider = select_provider(
            std::env::var("EMBEDDING_PROVIDER")
                .ok()
                .or_else(|| std::env::var("CONTEXT_EMBEDDING_PROVIDER").ok()),
            production,
            &["disabled", "mistral", "ollama", "gemini"],
            "embedding",
        )?;
        let vision_provider = select_provider(
            std::env::var("VISION_PROVIDER").ok(),
            production,
            &["disabled", "mistral", "ollama"],
            "vision",
        )?;
        let mistral_ocr_model =
            validate_mistral_ocr_model(std::env::var("MISTRAL_OCR_MODEL").ok(), &vision_provider)?;
        let mistral_ocr_max_pages =
            parse_ocr_max_pages(std::env::var("MISTRAL_OCR_MAX_PAGES").ok())?;
        let activity_refs_collection = std::env::var("QDRANT_ACTIVITY_REFS_COLLECTION")
            .unwrap_or_else(|_| {
                if embedding_provider == "mistral" {
                    "lumiere_mistral_activity_refs_actor_v2".into()
                } else {
                    "lumiere_erp_activity_refs_v1".into()
                }
            });

        Ok(Config {
            port: std::env::var("PORT")
                .unwrap_or_else(|_| "8080".to_string())
                .parse()
                .context("PORT must be a valid number")?,
            internal_secret: std::env::var("LUMIERE_AI_GATEWAY_INTERNAL_SECRET")
                .ok()
                .filter(|value| !value.trim().is_empty()),
            ai_execution_envelope_key,
            qdrant_url: std::env::var("QDRANT_URL")
                .unwrap_or_else(|_| "http://localhost:6334".to_string()),
            qdrant_api_key: std::env::var("QDRANT_API_KEY").ok(),
            qdrant_collection: std::env::var("QDRANT_COLLECTION").unwrap_or_else(|_| {
                if embedding_provider == "mistral" {
                    "lumiere_mistral_embed_1024_v1".to_string()
                } else {
                    "lumiere_embeddings_org_v3".to_string()
                }
            }),
            stdb_host: normalize_stdb_http_host(
                &env_stdb_host_or_next_public()
                    .unwrap_or_else(|| "http://127.0.0.1:3000".to_string()),
            ),
            stdb_module: std::env::var("STDB_MODULE")
                .context("STDB_MODULE is required (e.g. lumiere-v1)")?,
            stdb_token,
            ai_certification_stdb_token,
            ai_spend_read_stdb_token,
            ai_certification_runtime_hash,
            ai_certification_poll_secs: std::env::var("AI_CERTIFICATION_POLL_SECS")
                .unwrap_or_else(|_| "5".to_string())
                .parse()
                .context("AI_CERTIFICATION_POLL_SECS must be a valid number")?,
            ai_certification_batch_size: std::env::var("AI_CERTIFICATION_BATCH_SIZE")
                .unwrap_or_else(|_| "10".to_string())
                .parse()
                .context("AI_CERTIFICATION_BATCH_SIZE must be a valid number")?,
            ai_certification_timeout_secs: parse_certification_timeout(
                std::env::var("AI_CERTIFICATION_TIMEOUT_SECS").ok(),
            )?,
            worker_poll_secs: std::env::var("WORKER_POLL_SECS")
                .unwrap_or_else(|_| "10".to_string())
                .parse()
                .context("WORKER_POLL_SECS must be a valid number")?,
            worker_batch_size: std::env::var("WORKER_BATCH_SIZE")
                .unwrap_or_else(|_| "20".to_string())
                .parse()
                .context("WORKER_BATCH_SIZE must be a valid number")?,

            embedding_provider,
            ollama_url: std::env::var("OLLAMA_URL")
                .unwrap_or_else(|_| "http://localhost:11434".to_string()),
            ollama_embed_model: std::env::var("OLLAMA_EMBED_MODEL")
                .unwrap_or_else(|_| "embeddinggemma:latest".to_string()),
            ollama_vision_model: std::env::var("OLLAMA_VISION_MODEL")
                .unwrap_or_else(|_| "llava".to_string()),
            ollama_llm_model: std::env::var("OLLAMA_LLM_MODEL")
                .unwrap_or_else(|_| "gemma4:e2b-mlx".to_string()),
            ollama_supports_tool_calling: std::env::var("OLLAMA_SUPPORTS_TOOL_CALLING")
                .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
                .unwrap_or(false),
            mistral_api_key: std::env::var("MISTRAL_API_KEY").ok(),
            mistral_reasoning_effort,
            mistral_reasoning_models,
            google_api_key,
            gemini_embed_model: std::env::var("GEMINI_EMBED_MODEL")
                .unwrap_or_else(|_| "text-embedding-004".to_string()),

            kong_llm_url: std::env::var("KONG_LLM_URL")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            kong_llm_service_token: std::env::var("KONG_LLM_SERVICE_TOKEN").ok(),
            kong_llm_readiness_url: std::env::var("KONG_LLM_READINESS_URL")
                .ok()
                .filter(|v| !v.trim().is_empty()),

            vision_provider,
            mistral_ocr_model,
            mistral_ocr_max_pages,
            document_parser: std::env::var("DOCUMENT_PARSER")
                .unwrap_or_else(|_| "plaintext".to_string()),
            unstructured_url: std::env::var("UNSTRUCTURED_URL")
                .unwrap_or_else(|_| "http://localhost:8000".to_string()),
            unstructured_api_key: std::env::var("UNSTRUCTURED_API_KEY").ok(),
            activity_refs_collection,
            activity_ingest_interval_secs: std::env::var("ACTIVITY_INGEST_INTERVAL_SECS")
                .unwrap_or_else(|_| "30".to_string())
                .parse()
                .context("ACTIVITY_INGEST_INTERVAL_SECS must be a valid number")?,
            max_upload_bytes: std::env::var("MAX_UPLOAD_BYTES")
                .unwrap_or_else(|_| "20971520".to_string())
                .parse()
                .context("MAX_UPLOAD_BYTES must be a valid number")?,

            web_search_provider: std::env::var("WEB_SEARCH_PROVIDER")
                .unwrap_or_else(|_| "tavily".to_string()),
            web_search_api_key: std::env::var("WEB_SEARCH_API_KEY")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            web_fetch_max_bytes: std::env::var("WEB_FETCH_MAX_BYTES")
                .unwrap_or_else(|_| "262144".to_string())
                .parse()
                .context("WEB_FETCH_MAX_BYTES must be a valid number")?,

            api_server_url: std::env::var("LUMIERE_API_SERVER_URL")
                .ok()
                .filter(|v| !v.trim().is_empty()),
        })
    }
}

fn select_provider(
    value: Option<String>,
    production: bool,
    allowed: &[&str],
    kind: &str,
) -> Result<String> {
    let value = value.unwrap_or_else(|| {
        if production {
            "mistral".into()
        } else {
            "ollama".into()
        }
    });
    if !allowed.contains(&value.as_str()) {
        anyhow::bail!("unsupported {kind} provider");
    }
    Ok(value)
}

fn validate_mistral_ocr_model(value: Option<String>, provider: &str) -> Result<String> {
    let value = value.unwrap_or_default();
    if provider != "mistral" && value.is_empty() {
        return Ok(value);
    }
    if value.is_empty()
        || value.len() > 128
        || value.contains("latest")
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        anyhow::bail!(
            "MISTRAL_OCR_MODEL must name an exact reviewed model without a rolling alias"
        );
    }
    Ok(value)
}

fn parse_ocr_max_pages(value: Option<String>) -> Result<u32> {
    let pages = value
        .unwrap_or_else(|| "20".into())
        .parse::<u32>()
        .context("invalid MISTRAL_OCR_MAX_PAGES")?;
    if !(1..=200).contains(&pages) {
        anyhow::bail!("MISTRAL_OCR_MAX_PAGES must be between 1 and 200");
    }
    Ok(pages)
}

fn parse_mistral_reasoning(
    effort: Option<&str>,
    models: Option<&str>,
) -> Result<(Option<MistralReasoningEffort>, Vec<String>)> {
    let effort = effort
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::parse)
        .transpose()?;
    let mut allowed_models = Vec::new();
    if let Some(models) = models.map(str::trim).filter(|value| !value.is_empty()) {
        for model in models.split(',').map(str::trim) {
            if model.is_empty() || model.contains('*') || model.chars().any(char::is_whitespace) {
                anyhow::bail!("MISTRAL_REASONING_MODELS must contain comma-separated exact model IDs without wildcards or whitespace");
            }
            if !allowed_models.iter().any(|allowed| allowed == model) {
                allowed_models.push(model.to_string());
            }
        }
    }
    if effort.is_some() && allowed_models.is_empty() {
        anyhow::bail!(
            "MISTRAL_REASONING_EFFORT requires a nonempty MISTRAL_REASONING_MODELS allowlist"
        );
    }
    if effort == Some(MistralReasoningEffort::None)
        && allowed_models
            .iter()
            .any(|model| mistral_model_requires_reasoning(model))
    {
        anyhow::bail!(
            "MISTRAL_REASONING_EFFORT=none is unsupported for always-reasoning Mistral models (use low, medium, high, or max)"
        );
    }
    Ok((effort, allowed_models))
}

fn validate_certification_identity(
    token: Option<String>,
    runtime_hash: Option<String>,
) -> Result<(Option<String>, Option<String>)> {
    let token = token.filter(|value| !value.trim().is_empty());
    let runtime_hash = runtime_hash.filter(|value| !value.trim().is_empty());

    match (token, runtime_hash) {
        (None, None) => Ok((None, None)),
        (Some(_), None) => anyhow::bail!(
            "AI_CERTIFICATION_RUNTIME_HASH is required when AI_CERTIFICATION_STDB_TOKEN is set"
        ),
        (None, Some(_)) => anyhow::bail!(
            "AI_CERTIFICATION_STDB_TOKEN is required when AI_CERTIFICATION_RUNTIME_HASH is set"
        ),
        (Some(token), Some(runtime_hash)) if valid_sha256(&runtime_hash) => {
            Ok((Some(token), Some(runtime_hash)))
        }
        (Some(_), Some(_)) => anyhow::bail!(
            "AI_CERTIFICATION_RUNTIME_HASH must be sha256: followed by 64 lowercase hex characters"
        ),
    }
}

fn validate_execution_envelope_key(value: Option<String>) -> Result<Option<String>> {
    let Some(value) = value.filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };
    if value.as_bytes().len() < 32 {
        anyhow::bail!("AI_EXECUTION_ENVELOPE_KEY must contain at least 32 bytes");
    }
    Ok(Some(value))
}

fn ensure_dedicated_certification_token(
    stdb_token: &str,
    certification_token: Option<&str>,
) -> Result<()> {
    if certification_token == Some(stdb_token) {
        anyhow::bail!(
            "AI_CERTIFICATION_STDB_TOKEN must use a dedicated identity distinct from STDB_TOKEN"
        );
    }
    Ok(())
}

fn ensure_dedicated_spend_read_token(
    stdb_token: &str,
    certification_token: Option<&str>,
    spend_read_token: Option<&str>,
) -> Result<()> {
    let Some(read_token) = spend_read_token else {
        return Ok(());
    };
    if read_token == stdb_token || Some(read_token) == certification_token {
        anyhow::bail!(
            "AI_SPEND_READ_STDB_TOKEN must use a dedicated identity distinct from STDB_TOKEN and AI_CERTIFICATION_STDB_TOKEN"
        );
    }
    Ok(())
}

fn parse_certification_timeout(value: Option<String>) -> Result<u64> {
    const DEFAULT_SECS: u64 = 30;
    const MIN_SECS: u64 = 1;
    const MAX_SECS: u64 = 300;

    let seconds = value
        .unwrap_or_else(|| DEFAULT_SECS.to_string())
        .parse::<u64>()
        .context("AI_CERTIFICATION_TIMEOUT_SECS must be a valid number")?;
    if !(MIN_SECS..=MAX_SECS).contains(&seconds) {
        anyhow::bail!("AI_CERTIFICATION_TIMEOUT_SECS must be between {MIN_SECS} and {MAX_SECS}");
    }
    Ok(seconds)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_selects_mistral_but_explicit_disablement_wins() {
        let allowed = ["disabled", "mistral", "ollama", "gemini"];
        assert_eq!(
            select_provider(None, true, &allowed, "embedding").unwrap(),
            "mistral"
        );
        assert_eq!(
            select_provider(None, false, &allowed, "embedding").unwrap(),
            "ollama"
        );
        assert_eq!(
            select_provider(Some("disabled".into()), true, &allowed, "embedding").unwrap(),
            "disabled"
        );
        assert!(select_provider(Some("mistarl".into()), true, &allowed, "embedding").is_err());
    }

    #[test]
    fn ocr_requires_reviewed_model_and_bounded_pages() {
        for model in [
            None,
            Some("".into()),
            Some("mistral-ocr-latest".into()),
            Some("*".into()),
        ] {
            assert!(validate_mistral_ocr_model(model, "mistral").is_err());
        }
        assert_eq!(
            validate_mistral_ocr_model(Some("mistral-ocr-2505".into()), "mistral").unwrap(),
            "mistral-ocr-2505"
        );
        assert!(validate_mistral_ocr_model(None, "disabled").is_ok());
        assert_eq!(parse_ocr_max_pages(None).unwrap(), 20);
        for value in ["0", "201", "-1", "invalid"] {
            assert!(parse_ocr_max_pages(Some(value.into())).is_err());
        }
    }

    #[test]
    fn mistral_reasoning_defaults_preserve_provider_behavior() {
        assert_eq!(parse_mistral_reasoning(None, None).unwrap(), (None, vec![]));
        assert_eq!(
            parse_mistral_reasoning(Some("  "), Some("  ")).unwrap(),
            (None, vec![])
        );
    }

    #[test]
    fn mistral_reasoning_effort_is_typed_and_requires_admitted_models() {
        for (wire, effort) in [
            ("none", MistralReasoningEffort::None),
            ("low", MistralReasoningEffort::Low),
            ("medium", MistralReasoningEffort::Medium),
            ("high", MistralReasoningEffort::High),
            ("max", MistralReasoningEffort::Max),
        ] {
            let (parsed, models) =
                parse_mistral_reasoning(Some(wire), Some("mistral-small-2603")).unwrap();
            assert_eq!(parsed, Some(effort));
            assert_eq!(effort.as_str(), wire);
            assert_eq!(models, ["mistral-small-2603"]);
            assert!(parse_mistral_reasoning(Some(wire), None).is_err());
            assert!(parse_mistral_reasoning(Some(wire), Some(" ")).is_err());
        }
        for model in ["mistral-5-nano", "mistral-5-flash", "mistral-large-4"] {
            assert!(parse_mistral_reasoning(Some("none"), Some(model)).is_err());
            for (wire, effort) in [
                ("low", MistralReasoningEffort::Low),
                ("high", MistralReasoningEffort::High),
                ("max", MistralReasoningEffort::Max),
            ] {
                let (parsed, models) = parse_mistral_reasoning(Some(wire), Some(model)).unwrap();
                assert_eq!(parsed, Some(effort));
                assert_eq!(models, [model]);
            }
        }
        for invalid in ["HIGH", "None", "LOW", "MAX", "true", "high,none"] {
            assert!(parse_mistral_reasoning(Some(invalid), Some("mistral-5-flash")).is_err());
        }
        assert_eq!(
            " high ".parse::<MistralReasoningEffort>().unwrap(),
            MistralReasoningEffort::High
        );
        assert_eq!(
            " max ".parse::<MistralReasoningEffort>().unwrap(),
            MistralReasoningEffort::Max
        );
        assert!("".parse::<MistralReasoningEffort>().is_err());
    }

    #[test]
    fn mistral_reasoning_allowlist_preserves_exact_ids_without_a_default() {
        let (effort, models) = parse_mistral_reasoning(
            None,
            Some(" mistral-5-nano, mistral-5-flash,mistral-5-nano,Mistral-5-Flash "),
        )
        .unwrap();
        assert_eq!(effort, None);
        assert_eq!(
            models,
            ["mistral-5-nano", "mistral-5-flash", "Mistral-5-Flash"]
        );
        for invalid in [
            "*",
            "mistral-*",
            ",",
            "mistral-5-flash,",
            "mistral 5",
            "mistral\n5",
        ] {
            assert!(parse_mistral_reasoning(None, Some(invalid)).is_err());
        }
    }

    #[test]
    fn certification_identity_must_be_configured_as_a_pair() {
        assert!(validate_certification_identity(None, None).is_ok());
        assert!(validate_certification_identity(Some("token".to_string()), None).is_err());
        assert!(
            validate_certification_identity(None, Some(format!("sha256:{}", "a".repeat(64))))
                .is_err()
        );
    }

    #[test]
    fn execution_envelope_key_requires_256_bits_of_server_material() {
        assert!(validate_execution_envelope_key(None).unwrap().is_none());
        assert!(validate_execution_envelope_key(Some("x".repeat(31))).is_err());
        assert_eq!(
            validate_execution_envelope_key(Some("x".repeat(32)))
                .expect("strong key")
                .expect("configured key")
                .len(),
            32
        );
    }

    #[test]
    fn certification_runtime_hash_is_strict_sha256() {
        let valid = format!("sha256:{}", "a".repeat(64));
        assert!(validate_certification_identity(Some("token".to_string()), Some(valid)).is_ok());
        assert!(validate_certification_identity(
            Some("token".to_string()),
            Some(format!("sha256:{}", "A".repeat(64)))
        )
        .is_err());
        assert!(
            validate_certification_identity(Some("token".to_string()), Some("a".repeat(64)))
                .is_err()
        );
    }

    #[test]
    fn certification_token_must_not_reuse_the_gateway_identity() {
        assert!(ensure_dedicated_certification_token("gateway", Some("certifier")).is_ok());
        assert!(ensure_dedicated_certification_token("gateway", None).is_ok());
        assert!(ensure_dedicated_certification_token("gateway", Some("gateway")).is_err());
    }

    #[test]
    fn spend_read_token_must_not_reuse_write_or_certification_identity() {
        assert!(ensure_dedicated_spend_read_token("gateway", Some("certifier"), None).is_ok());
        assert!(
            ensure_dedicated_spend_read_token("gateway", Some("certifier"), Some("reader")).is_ok()
        );
        assert!(ensure_dedicated_spend_read_token("gateway", None, Some("gateway")).is_err());
        assert!(
            ensure_dedicated_spend_read_token("gateway", Some("certifier"), Some("certifier"))
                .is_err()
        );
    }

    #[test]
    fn certification_timeout_has_a_safe_bounded_range() {
        assert_eq!(
            parse_certification_timeout(None).expect("default timeout should be valid"),
            30
        );
        assert_eq!(
            parse_certification_timeout(Some("1".to_string()))
                .expect("minimum timeout should be valid"),
            1
        );
        assert_eq!(
            parse_certification_timeout(Some("300".to_string()))
                .expect("maximum timeout should be valid"),
            300
        );
        assert!(parse_certification_timeout(Some("0".to_string())).is_err());
        assert!(parse_certification_timeout(Some("301".to_string())).is_err());
        assert!(parse_certification_timeout(Some("forever".to_string())).is_err());
    }
}
