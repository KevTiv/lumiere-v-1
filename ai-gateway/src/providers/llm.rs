//! LLM chat completions via Kong AI Gateway (optional) or direct provider HTTP.

use anyhow::{Context, Result};
use async_trait::async_trait;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;

use crate::config::{mistral_model_requires_reasoning, Config, MistralReasoningEffort};

#[derive(Clone, Debug, PartialEq)]
pub enum LlmMessage {
    Text {
        role: String,
        content: String,
    },
    AssistantToolCalls {
        content: Option<String>,
        tool_calls: Vec<ToolCallRequest>,
    },
    MistralAssistant(MistralAssistantReplay),
    ToolResult {
        tool_call_id: Option<String>,
        name: String,
        content: String,
    },
}

/// Ephemeral native assistant state. Deliberately has no serde implementation:
/// signatures and private thinking must never enter persisted chat history.
#[derive(Clone, PartialEq)]
pub struct MistralAssistantReplay {
    requested_model: String,
    resolved_model: String,
    native: serde_json::Value,
    bytes: usize,
    visible: Box<LlmMessage>,
}

impl std::fmt::Debug for MistralAssistantReplay {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MistralAssistantReplay")
            .field("bytes", &self.bytes)
            .finish_non_exhaustive()
    }
}

const MAX_MISTRAL_REPLAY_BYTES: usize = 1024 * 1024;
const MAX_COMPLETION_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

async fn bounded_response(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    anyhow::ensure!(
        response
            .content_length()
            .is_none_or(|bytes| bytes <= limit as u64),
        "provider response exceeded its byte limit"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        anyhow::ensure!(
            chunk.len() <= limit.saturating_sub(bytes.len()),
            "provider response exceeded its byte limit"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn bounded_completion<T: DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    let bytes = bounded_response(response, MAX_COMPLETION_RESPONSE_BYTES)
        .await
        .map_err(|_| anyhow::anyhow!("could not read bounded provider completion"))?;
    // A JSON type error can quote a provider-controlled value in its message.
    serde_json::from_slice(&bytes)
        .map_err(|_| anyhow::anyhow!("invalid provider completion envelope"))
}

impl LlmMessage {
    /// Bytes of opaque native history included in a matching direct request.
    /// Callers must include these bytes in prompt admission/spend estimation.
    pub fn mistral_replay_bytes(&self, provider: &str, model: &str) -> Result<usize> {
        match self {
            Self::MistralAssistant(replay) => {
                anyhow::ensure!(normalize_provider(provider) == "mistral" && replay.requested_model == model,
                    "Mistral assistant replay requires its original direct provider and requested model");
                Ok(replay.bytes)
            }
            _ => Ok(0),
        }
    }

    pub fn text(role: impl Into<String>, content: impl Into<String>) -> Self {
        Self::Text {
            role: role.into(),
            content: content.into(),
        }
    }
}

/// Provider-neutral description of a function that a model may call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

/// A function call returned by an LLM provider.
///
/// Providers may return JSON arguments as a string or an object, with an
/// optional call id. Both argument forms normalize to this representation so
/// the orchestrator does not need provider-specific parsing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ToolCallRequest {
    pub id: Option<String>,
    pub name: String,
    pub arguments: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arguments_error: Option<String>,
}

#[derive(Clone, Debug)]
pub struct LlmRequest {
    pub provider: String,
    pub model: String,
    pub system: String,
    pub messages: Vec<LlmMessage>,
    pub max_tokens: u32,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    pub tools: Vec<ToolSpec>,
    /// Allow one exact schema response without native provider tool calls.
    /// Typed intelligence adapters opt in; agent-loop requests do not.
    pub single_shot_tool: bool,
    /// Provider-visible thinking control. Only transports with an explicit
    /// control apply it; other transports leave their request unchanged.
    pub thinking: ThinkingMode,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ThinkingMode {
    #[default]
    ProviderDefault,
    Enabled,
    Disabled,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CompletionTermination {
    Complete,
    Length,
    ToolCall,
    Filtered,
    #[default]
    Unknown,
}

#[derive(Clone, Debug)]
pub struct LlmResponse {
    pub text: String,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub model: String,
    pub provider: String,
    pub tool_calls: Vec<ToolCallRequest>,
    /// Provider-neutral terminal classification plus the provider's bounded
    /// reason label. Neither field contains model-authored reasoning text.
    pub termination: CompletionTermination,
    pub provider_done_reason: Option<String>,
    /// Whether the provider returned a nonempty thinking channel. Private native
    /// content is retained only in bounded, ephemeral Mistral replay.
    pub thinking_observed: bool,
    pub mistral_replay: Option<MistralAssistantReplay>,
}

impl LlmResponse {
    /// Preserve native Mistral assistant state for an in-memory continuation.
    pub fn to_assistant_message(&self) -> LlmMessage {
        if let Some(replay) = &self.mistral_replay {
            // Public normalized response fields may have been transformed by a
            // caller. Fall back to visible history rather than replay stale
            // native calls/content; resolved aliases are compared separately
            // from the requested model used for continuation binding.
            if normalize_provider(&self.provider) == "mistral"
                && self.model == replay.resolved_model
                && matches!(
                    self.termination,
                    CompletionTermination::Complete | CompletionTermination::ToolCall
                )
                && self.visible_assistant_message() == *replay.visible
            {
                return LlmMessage::MistralAssistant(replay.clone());
            }
        }
        self.visible_assistant_message()
    }

    fn visible_assistant_message(&self) -> LlmMessage {
        if self.tool_calls.is_empty() {
            LlmMessage::text("assistant", self.text.clone())
        } else {
            LlmMessage::AssistantToolCalls {
                content: (!self.text.is_empty()).then(|| self.text.clone()),
                tool_calls: self.tool_calls.clone(),
            }
        }
    }

    pub fn exhausted_before_content(&self) -> bool {
        self.termination == CompletionTermination::Length
            && self.text.trim().is_empty()
            && !self
                .tool_calls
                .iter()
                .any(|call| call.arguments_error.is_none())
    }

    pub fn thinking_exhausted_before_content(&self) -> bool {
        self.exhausted_before_content() && self.thinking_observed
    }
}

/// Routes chat completion to Kong (when configured) or direct Mistral/Gemini/Ollama APIs.
pub struct LlmClient {
    http: reqwest::Client,
    kong_url: Option<String>,
    kong_token: Option<String>,
    mistral_api_key: Option<String>,
    mistral_reasoning_effort: Option<MistralReasoningEffort>,
    mistral_reasoning_models: Vec<String>,
    google_api_key: Option<String>,
    ollama_url: String,
    ollama_llm_model: String,
}

#[async_trait]
pub trait LlmCompletion: Send + Sync {
    fn validate_request(&self, _req: &LlmRequest) -> Result<()> {
        Ok(())
    }
    async fn complete(&self, req: LlmRequest) -> Result<LlmResponse>;
}

#[async_trait]
impl LlmCompletion for LlmClient {
    fn validate_request(&self, req: &LlmRequest) -> Result<()> {
        LlmClient::validate_request(self, req)
    }
    async fn complete(&self, req: LlmRequest) -> Result<LlmResponse> {
        LlmClient::complete(self, req).await
    }
}

impl LlmClient {
    pub fn from_config(config: &Config) -> Result<Self> {
        Ok(LlmClient {
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            kong_url: config.kong_llm_url.clone(),
            kong_token: config.kong_llm_service_token.clone(),
            mistral_api_key: config.mistral_api_key.clone(),
            mistral_reasoning_effort: config.mistral_reasoning_effort,
            mistral_reasoning_models: config.mistral_reasoning_models.clone(),
            google_api_key: config.google_api_key.clone(),
            ollama_url: config.ollama_url.clone(),
            ollama_llm_model: config.ollama_llm_model.clone(),
        })
    }

    pub fn validate_request(&self, req: &LlmRequest) -> Result<()> {
        let mut replay_bytes = 0usize;
        for message in &req.messages {
            replay_bytes = replay_bytes
                .checked_add(message.mistral_replay_bytes(&req.provider, &req.model)?)
                .context("Mistral assistant replay history exceeds its byte limit")?;
            anyhow::ensure!(
                replay_bytes <= MAX_MISTRAL_REPLAY_BYTES,
                "Mistral assistant replay history exceeds its byte limit"
            );
            anyhow::ensure!(
                self.kong_url.is_none() || !matches!(message, LlmMessage::MistralAssistant(_)),
                "Mistral assistant replay cannot be sent through Kong"
            );
        }
        if self.kong_url.is_none() && normalize_provider(&req.provider) == "mistral" {
            anyhow::ensure!(
                req.thinking != ThinkingMode::Enabled
                    || self
                        .mistral_reasoning_models
                        .iter()
                        .any(|model| model == &req.model),
                "Mistral reasoning is not enabled for this exact model ID"
            );
        }
        Ok(())
    }

    pub async fn complete(&self, req: LlmRequest) -> Result<LlmResponse> {
        self.validate_request(&req)?;
        if self.kong_url.is_some() {
            return self.complete_via_kong(&req).await;
        }
        self.complete_direct(&req).await
    }

    async fn complete_via_kong(&self, req: &LlmRequest) -> Result<LlmResponse> {
        let base = self
            .kong_url
            .as_deref()
            .context("KONG_LLM_URL not configured")?
            .trim_end_matches('/');
        let url = format!("{base}/v1/chat/completions");

        let provider = normalize_provider(&req.provider);
        let mut request = self.http.post(&url).json(&self.kong_payload(req));
        if !provider.is_empty() {
            let header_value = reqwest::header::HeaderValue::from_str(&provider)
                .context("invalid LLM provider header value")?;
            request = request.header("x-lumiere-llm-provider", header_value);
        }
        if let Some(token) = &self.kong_token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }

        let resp = request
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Kong LLM request failed"))?;
        if !resp.status().is_success() {
            anyhow::bail!("Kong LLM error {}", resp.status());
        }

        let body: OpenAiChatResponse = bounded_completion(resp)
            .await
            .context("parse Kong LLM response")?;
        Ok(self.from_openai_response(body, &req.provider, &req.model))
    }

    async fn complete_direct(&self, req: &LlmRequest) -> Result<LlmResponse> {
        let provider = normalize_provider(&req.provider);
        match provider.as_str() {
            "mistral" => self.complete_mistral(req).await,
            "gemini" => self.complete_gemini(req).await,
            "ollama" => self.complete_ollama(req).await,
            other => {
                anyhow::bail!("Unsupported LLM provider '{other}'. Use Mistral, Gemini, or Ollama.")
            }
        }
    }

    fn openai_payload(&self, req: &LlmRequest) -> serde_json::Value {
        let mut messages = vec![json!({"role": "system", "content": req.system})];
        messages.extend(req.messages.iter().map(openai_message));
        let mut payload = json!({
            "model": req.model,
            "max_tokens": req.max_tokens,
            "temperature": req.temperature.unwrap_or(0.7),
            "top_p": req.top_p,
            "messages": messages,
        });

        // Keep the legacy plain-completion payload unchanged when no tools
        // are requested. Some Kong deployments reject an empty tools array.
        if !req.tools.is_empty() {
            payload["tools"] = json!(req
                .tools
                .iter()
                .map(|tool| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": tool.name,
                            "description": tool.description,
                            "parameters": tool.parameters,
                        }
                    })
                })
                .collect::<Vec<_>>());
            payload["tool_choice"] = json!("auto");
        }
        payload
    }

    fn kong_payload(&self, req: &LlmRequest) -> serde_json::Value {
        // Start from openai_payload so opaque MistralAssistant replay state is
        // never forwarded through Kong (matching validate_request's guard).
        let mut payload = self.openai_payload(req);
        if normalize_provider(&req.provider) == "mistral" {
            self.apply_mistral_controls(&mut payload, req);
        } else {
            let effort = match req.thinking {
                ThinkingMode::Enabled => Some("high"),
                ThinkingMode::Disabled => Some("none"),
                ThinkingMode::ProviderDefault => None,
            };
            if let Some(effort) = effort {
                payload["reasoning_effort"] = json!(effort);
            }
            Self::apply_single_shot_tool(&mut payload, req);
        }
        payload
    }

    fn mistral_payload(&self, req: &LlmRequest) -> serde_json::Value {
        let mut payload = self.openai_payload(req);
        let mut messages = vec![json!({"role": "system", "content": req.system})];
        messages.extend(req.messages.iter().map(|message| match message {
            LlmMessage::MistralAssistant(replay) if replay.requested_model == req.model => {
                replay.native.clone()
            }
            _ => openai_message(message),
        }));
        payload["messages"] = json!(messages);
        self.apply_mistral_controls(&mut payload, req);
        payload
    }

    fn apply_mistral_controls(&self, payload: &mut serde_json::Value, req: &LlmRequest) {
        if self
            .mistral_reasoning_models
            .iter()
            .any(|model| model == &req.model)
        {
            let effort = match req.thinking {
                ThinkingMode::Enabled => Some(MistralReasoningEffort::High),
                ThinkingMode::Disabled => Some(if mistral_model_requires_reasoning(&req.model) {
                    MistralReasoningEffort::Low
                } else {
                    MistralReasoningEffort::None
                }),
                ThinkingMode::ProviderDefault => self.mistral_reasoning_effort,
            };
            if let Some(effort) = effort {
                payload["reasoning_effort"] = json!(effort.as_str());
            }
        }
        Self::apply_single_shot_tool(payload, req);
    }

    fn apply_single_shot_tool(payload: &mut serde_json::Value, req: &LlmRequest) {
        if req.single_shot_tool && !req.tools.is_empty() {
            // Typed decision/reasoning adapters require exactly one outcome.
            // Mistral's default "auto" may return prose or multiple calls.
            payload["tool_choice"] = json!("any");
            payload["parallel_tool_calls"] = json!(false);
        }
    }

    async fn complete_mistral(&self, req: &LlmRequest) -> Result<LlmResponse> {
        anyhow::ensure!(
            req.thinking != ThinkingMode::Enabled
                || self
                    .mistral_reasoning_models
                    .iter()
                    .any(|model| model == &req.model),
            "Mistral reasoning is not enabled for this exact model ID"
        );
        let key = self
            .mistral_api_key
            .as_deref()
            .context("MISTRAL_API_KEY required for Mistral agent")?;

        let resp = self
            .http
            .post("https://api.mistral.ai/v1/chat/completions")
            .bearer_auth(key)
            .json(&self.mistral_payload(req))
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Mistral chat request failed"))?;

        // Error bodies may echo signed/private history. Never read or attach
        // them to errors: the spend layer persists provider error messages.
        check_mistral_response(
            resp.status(),
            resp.headers().get(reqwest::header::RETRY_AFTER),
        )?;
        let body = bounded_completion(resp)
            .await
            .map_err(|_| anyhow::anyhow!("invalid Mistral response envelope"))?;
        decode_mistral_response(body, &req.model)
    }

    async fn complete_ollama(&self, req: &LlmRequest) -> Result<LlmResponse> {
        // Native tool calling is admitted only through the model profile's
        // explicit OLLAMA_SUPPORTS_TOOL_CALLING opt-in; the transport itself
        // serves both native tools and the single-shot schema path.
        if req.single_shot_tool && req.tools.is_empty() {
            anyhow::bail!("Ollama single-shot completion requires at least one output schema");
        }

        let url = format!("{}/api/chat", self.ollama_url.trim_end_matches('/'));
        let model = if req.model.trim().is_empty() {
            self.ollama_llm_model.clone()
        } else {
            req.model.clone()
        };

        let body = self.ollama_payload(req, &model);

        let resp = self
            .http
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Ollama chat request failed"))?;

        if !resp.status().is_success() {
            anyhow::bail!("Ollama error {}", resp.status());
        }

        let parsed: OllamaChatResponse = bounded_completion(resp)
            .await
            .context("parse Ollama response")?;
        Ok(Self::from_ollama_response(parsed, req, model))
    }

    fn ollama_payload(&self, req: &LlmRequest, model: &str) -> serde_json::Value {
        let mut messages = vec![json!({"role": "system", "content": req.system})];
        messages.extend(req.messages.iter().map(ollama_message));
        let mut body = json!({
            "model": model,
            "stream": false,
            "messages": messages,
            "options": {
                "temperature": req.temperature.unwrap_or(0.7),
                "num_predict": req.max_tokens,
            }
        });
        match req.thinking {
            ThinkingMode::ProviderDefault => {}
            ThinkingMode::Enabled => body["think"] = json!(true),
            ThinkingMode::Disabled => body["think"] = json!(false),
        }
        if req.single_shot_tool {
            body["format"] = ollama_output_schema(&req.tools);
        } else if !req.tools.is_empty() {
            body["tools"] = json!(req
                .tools
                .iter()
                .map(|tool| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": tool.name,
                            "description": tool.description,
                            "parameters": tool.parameters,
                        }
                    })
                })
                .collect::<Vec<_>>());
        }
        body
    }

    fn from_ollama_response(
        parsed: OllamaChatResponse,
        req: &LlmRequest,
        model: String,
    ) -> LlmResponse {
        let (text, thinking_observed, native_tool_calls) = parsed
            .message
            .map(|message| {
                (
                    message.content.unwrap_or_default(),
                    message
                        .thinking
                        .is_some_and(|thinking| !thinking.trim().is_empty()),
                    message.tool_calls.unwrap_or_default(),
                )
            })
            .unwrap_or_default();
        let tool_calls = if req.single_shot_tool {
            ollama_tool_calls(&req.tools, &text)
        } else {
            native_tool_calls
                .into_iter()
                .map(|call| ToolCallRequest {
                    id: call.id,
                    name: call.function.name,
                    arguments: call.function.arguments,
                    arguments_error: None,
                })
                .collect()
        };
        let (termination, provider_done_reason) = completion_termination(parsed.done_reason);
        LlmResponse {
            text,
            input_tokens: parsed.prompt_eval_count.unwrap_or(0) as u32,
            output_tokens: parsed.eval_count.unwrap_or(0) as u32,
            model,
            provider: "ollama".to_string(),
            tool_calls,
            termination,
            provider_done_reason,
            thinking_observed,
            mistral_replay: None,
        }
    }

    async fn complete_gemini(&self, req: &LlmRequest) -> Result<LlmResponse> {
        let key = self
            .google_api_key
            .as_deref()
            .context("GOOGLE_API_KEY required for Gemini agent")?;

        let model = if req.model.trim().is_empty() {
            "gemini-2.0-flash".to_string()
        } else {
            req.model.clone()
        };

        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        );

        let body = self.gemini_payload(req);

        let resp = self
            .http
            .post(&url)
            .header("x-goog-api-key", key)
            .json(&body)
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Gemini chat request failed"))?;

        if !resp.status().is_success() {
            anyhow::bail!("Gemini error {}", resp.status());
        }

        let parsed: GeminiGenerateResponse = bounded_completion(resp)
            .await
            .context("parse Gemini response")?;
        Ok(Self::from_gemini_response(parsed, model))
    }

    fn gemini_payload(&self, req: &LlmRequest) -> serde_json::Value {
        let contents = req.messages.iter().map(gemini_message).collect::<Vec<_>>();
        let mut body = json!({
            "systemInstruction": {
                "parts": [{ "text": req.system }]
            },
            "contents": contents,
            "generationConfig": {
                "maxOutputTokens": req.max_tokens,
                "temperature": req.temperature.unwrap_or(0.7),
                "topP": req.top_p,
            }
        });

        if !req.tools.is_empty() {
            body["tools"] = json!([{
                "functionDeclarations": req.tools.iter().map(|tool| {
                    json!({
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    })
                }).collect::<Vec<_>>()
            }]);
        }

        body
    }

    fn from_gemini_response(body: GeminiGenerateResponse, model: String) -> LlmResponse {
        let first_candidate = body
            .candidates
            .as_ref()
            .and_then(|candidates| candidates.first());
        let text = first_candidate
            .and_then(|candidate| candidate.content.as_ref())
            .and_then(|content| content.parts.iter().find_map(|part| part.text.clone()))
            .unwrap_or_default();
        let usage = body.usage_metadata.unwrap_or_default();
        let tool_calls = first_candidate
            .into_iter()
            .flat_map(|candidate| candidate.content.as_ref())
            .flat_map(|content| content.parts.iter())
            .filter_map(|part| part.function_call.as_ref())
            .map(|call| ToolCallRequest {
                id: call.id.clone(),
                name: call.name.clone(),
                arguments: call.args.clone(),
                arguments_error: None,
            })
            .collect();
        let (termination, provider_done_reason) = completion_termination(
            first_candidate.and_then(|candidate| candidate.finish_reason.clone()),
        );

        LlmResponse {
            text,
            input_tokens: usage.prompt_token_count.unwrap_or(0) as u32,
            output_tokens: usage.candidates_token_count.unwrap_or(0) as u32,
            model,
            provider: "gemini".to_string(),
            tool_calls,
            termination,
            provider_done_reason,
            thinking_observed: false,
            mistral_replay: None,
        }
    }

    fn from_openai_response(
        &self,
        body: OpenAiChatResponse,
        provider: &str,
        model: &str,
    ) -> LlmResponse {
        normalize_openai_response(body, provider, model, false)
    }
}

/// An explicit provider rejection that did not produce a completion. Network,
/// server, response-decoding and timeout errors are deliberately not rejections.
#[derive(Debug, thiserror::Error)]
#[error("provider rejected completion with HTTP {status}")]
pub(crate) struct ProviderRejection {
    status: u16,
    /// Provider-supplied `Retry-After` delay in seconds, when it sent one.
    retry_after_secs: Option<u64>,
}

impl ProviderRejection {
    pub(crate) fn retryable(&self) -> bool {
        self.status == 429
    }

    /// The provider's own reset hint for a retryable rejection. Only the
    /// delta-seconds form is honoured; an HTTP-date is treated as absent.
    pub(crate) fn retry_after(&self) -> Option<std::time::Duration> {
        self.retry_after_secs.map(std::time::Duration::from_secs)
    }
}

/// Parse a `Retry-After` header value in delta-seconds form.
pub(crate) fn parse_retry_after(value: Option<&reqwest::header::HeaderValue>) -> Option<u64> {
    value?.to_str().ok()?.trim().parse::<u64>().ok()
}

/// Classify direct Mistral HTTP status without reading private error bodies.
pub(crate) fn check_mistral_status(status: reqwest::StatusCode) -> Result<()> {
    check_mistral_response(status, None)
}

/// As [`check_mistral_status`], carrying the provider's `Retry-After` hint.
pub(crate) fn check_mistral_response(
    status: reqwest::StatusCode,
    retry_after: Option<&reqwest::header::HeaderValue>,
) -> Result<()> {
    if status.is_success() {
        return Ok(());
    }
    // Only explicit request/auth/rate rejections prove that no completion ran.
    // In particular 408 and all server failures retain unknown-outcome handling.
    if matches!(status.as_u16(), 400 | 401 | 403 | 404 | 413 | 422 | 429) {
        return Err(ProviderRejection {
            status: status.as_u16(),
            retry_after_secs: parse_retry_after(retry_after),
        }
        .into());
    }
    anyhow::bail!("Mistral request failed with HTTP {status}")
}

/// Decode direct Mistral responses without exposing a constructor for native
/// replay. The requested model binds opaque state even when the API resolves an alias.
pub(crate) fn decode_mistral_response(
    body: serde_json::Value,
    requested_model: &str,
) -> Result<LlmResponse> {
    // serde error chains can quote offending provider-controlled values.
    let body = serde_json::from_value(body)
        .map_err(|_| anyhow::anyhow!("invalid Mistral response envelope"))?;
    Ok(normalize_openai_response(
        body,
        "mistral",
        requested_model,
        true,
    ))
}

fn normalize_openai_response(
    body: OpenAiChatResponse,
    provider: &str,
    model: &str,
    native_mistral: bool,
) -> LlmResponse {
    let first_message = body
        .choices
        .as_ref()
        .and_then(|choices| choices.first())
        .and_then(|choice| choice.message.as_ref());
    let (text, thinking_observed) = first_message
        .and_then(|message| message.content.as_ref())
        .map(OpenAiContent::visible_text)
        .unwrap_or_default();

    let tool_calls = first_message
        .into_iter()
        .flat_map(|message| message.tool_calls.as_ref())
        .flatten()
        .map(|call| {
            let (arguments, arguments_error) = match &call.function.arguments {
                OpenAiFunctionArguments::Json(encoded) => match serde_json::from_str(encoded) {
                    Ok(arguments) => (arguments, None),
                    Err(error) => (serde_json::Value::Null, Some(error.to_string())),
                },
                OpenAiFunctionArguments::Object(arguments) => {
                    (serde_json::Value::Object(arguments.clone()), None)
                }
            };
            ToolCallRequest {
                id: call.id.clone(),
                name: call.function.name.clone(),
                arguments,
                arguments_error,
            }
        })
        .collect();

    let native = first_message.map(|message| message.native.clone());
    let (input_tokens, output_tokens) = body
        .usage
        .map(|u| {
            (
                u.prompt_tokens.unwrap_or(0),
                u.completion_tokens.unwrap_or(0),
            )
        })
        .unwrap_or((0, 0));
    let (termination, provider_done_reason) = completion_termination(
        body.choices
            .as_ref()
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.finish_reason.clone()),
    );

    let mut response = LlmResponse {
        text,
        input_tokens,
        output_tokens,
        model: body.model.unwrap_or_else(|| model.to_string()),
        provider: provider.to_string(),
        tool_calls,
        termination,
        provider_done_reason,
        thinking_observed,
        mistral_replay: None,
    };
    // Native replay is needed only for thinking protocol state, including
    // signed/closed thinking chunks with no text. Ordinary/empty assistant
    // responses keep using the normalized history representation.
    let has_native_thinking = native
        .as_ref()
        .and_then(|message| message.get("content"))
        .and_then(serde_json::Value::as_array)
        .is_some_and(|chunks| {
            chunks.iter().any(|chunk| {
                chunk.get("type").and_then(serde_json::Value::as_str) == Some("thinking")
            })
        });
    if native_mistral
        && has_native_thinking
        && normalize_provider(provider) == "mistral"
        && matches!(
            termination,
            CompletionTermination::Complete | CompletionTermination::ToolCall
        )
        && response.tool_calls.iter().all(|call| {
            call.arguments_error.is_none()
                && call.arguments.is_object()
                && !call.name.trim().is_empty()
                && call.id.as_ref().is_some_and(|id| {
                    id.len() == 9 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
                })
        })
    {
        if let Some(mut native) = native {
            // Response arguments may be objects, but native assistant request
            // arguments are JSON strings in Mistral's SDK and OpenCode.
            if let Some(calls) = native
                .get_mut("tool_calls")
                .and_then(serde_json::Value::as_array_mut)
            {
                for call in calls {
                    if let Some(arguments) = call
                        .get_mut("function")
                        .and_then(|function| function.get_mut("arguments"))
                    {
                        if arguments.is_object() {
                            *arguments = json!(serde_json::to_string(arguments)
                                .unwrap_or_else(|_| "null".to_string()));
                        }
                    }
                }
            }
            // Omit the whole native message when oversized; never truncate
            // signed thinking blocks or replay partial/truncated responses.
            if let Ok(encoded) = serde_json::to_vec(&native) {
                if encoded.len() <= MAX_MISTRAL_REPLAY_BYTES {
                    response.mistral_replay = Some(MistralAssistantReplay {
                        requested_model: model.to_string(),
                        resolved_model: response.model.clone(),
                        bytes: encoded.len(),
                        native,
                        visible: Box::new(response.visible_assistant_message()),
                    });
                }
            }
        }
    }
    response
}

fn ollama_output_schema(tools: &[ToolSpec]) -> serde_json::Value {
    if let [tool] = tools {
        return tool.parameters.clone();
    }
    json!({
        "oneOf": tools.iter().map(|tool| json!({
            "type": "object",
            "properties": {
                "name": {"const": tool.name},
                "arguments": tool.parameters,
            },
            "required": ["name", "arguments"],
            "additionalProperties": false,
        })).collect::<Vec<_>>()
    })
}

fn ollama_tool_calls(tools: &[ToolSpec], text: &str) -> Vec<ToolCallRequest> {
    let parsed = serde_json::from_str::<serde_json::Value>(text);
    if let [tool] = tools {
        return vec![match parsed {
            Ok(arguments) => ToolCallRequest {
                id: None,
                name: tool.name.clone(),
                arguments,
                arguments_error: None,
            },
            Err(error) => invalid_ollama_tool_call(
                tool.name.clone(),
                format!("invalid single-shot JSON: {error}"),
            ),
        }];
    }
    let envelope = parsed
        .ok()
        .and_then(|value| value.as_object().cloned())
        .and_then(|object| {
            let name = object.get("name")?.as_str()?.to_string();
            let arguments = object.get("arguments")?.clone();
            Some((name, arguments))
        });
    match envelope {
        Some((name, arguments)) if tools.iter().any(|tool| tool.name == name) => {
            vec![ToolCallRequest {
                id: None,
                name,
                arguments,
                arguments_error: None,
            }]
        }
        Some((name, _)) => vec![invalid_ollama_tool_call(
            name,
            "single-shot outcome was not among the admitted schemas".to_string(),
        )],
        None => vec![invalid_ollama_tool_call(
            String::new(),
            "invalid multi-outcome single-shot JSON envelope".to_string(),
        )],
    }
}

fn invalid_ollama_tool_call(name: String, error: String) -> ToolCallRequest {
    ToolCallRequest {
        id: None,
        name,
        arguments: serde_json::Value::Null,
        arguments_error: Some(error),
    }
}

fn completion_termination(
    provider_reason: Option<String>,
) -> (CompletionTermination, Option<String>) {
    let provider_reason = provider_reason
        .map(|reason| reason.trim().chars().take(64).collect::<String>())
        .filter(|reason| !reason.is_empty());
    let termination = match provider_reason.as_deref().map(str::to_ascii_lowercase) {
        Some(reason) if matches!(reason.as_str(), "stop" | "end_turn") => {
            CompletionTermination::Complete
        }
        Some(reason) if matches!(reason.as_str(), "length" | "model_length" | "max_tokens") => {
            CompletionTermination::Length
        }
        Some(reason) if matches!(reason.as_str(), "tool_call" | "tool_calls") => {
            CompletionTermination::ToolCall
        }
        Some(reason)
            if matches!(
                reason.as_str(),
                "content_filter"
                    | "safety"
                    | "recitation"
                    | "blocked"
                    | "blocklist"
                    | "prohibited_content"
                    | "spii"
            ) =>
        {
            CompletionTermination::Filtered
        }
        _ => CompletionTermination::Unknown,
    };
    (termination, provider_reason)
}

fn openai_message(message: &LlmMessage) -> serde_json::Value {
    match message {
        // Generic transports see only the visible answer and normalized calls.
        LlmMessage::MistralAssistant(replay) => openai_message(&replay.visible),
        LlmMessage::Text { role, content } => json!({"role": role, "content": content}),
        LlmMessage::AssistantToolCalls {
            content,
            tool_calls,
        } => json!({
            "role": "assistant",
            "content": content,
            "tool_calls": tool_calls.iter().map(|call| json!({
                "id": call.id,
                "type": "function",
                "function": {
                    "name": call.name,
                    "arguments": serde_json::to_string(&call.arguments)
                        .unwrap_or_else(|_| "null".to_string()),
                }
            })).collect::<Vec<_>>()
        }),
        LlmMessage::ToolResult {
            tool_call_id,
            name,
            content,
        } => json!({
            "role": "tool",
            "tool_call_id": tool_call_id,
            "name": name,
            "content": content,
        }),
    }
}

/// Like `openai_message`, but Ollama's `/api/chat` takes tool-call arguments
/// as a native JSON object (not a stringified-JSON `arguments` field) and
/// keys tool results by `tool_name` rather than `tool_call_id`.
fn ollama_message(message: &LlmMessage) -> serde_json::Value {
    match message {
        // Generic transports see only the visible answer and normalized calls.
        LlmMessage::MistralAssistant(replay) => ollama_message(&replay.visible),
        LlmMessage::Text { role, content } => json!({"role": role, "content": content}),
        LlmMessage::AssistantToolCalls {
            content,
            tool_calls,
        } => json!({
            "role": "assistant",
            "content": content,
            "tool_calls": tool_calls.iter().map(|call| json!({
                "function": {
                    "name": call.name,
                    "arguments": call.arguments,
                }
            })).collect::<Vec<_>>()
        }),
        LlmMessage::ToolResult { name, content, .. } => json!({
            "role": "tool",
            "tool_name": name,
            "content": content,
        }),
    }
}

fn gemini_message(message: &LlmMessage) -> serde_json::Value {
    match message {
        // Generic transports see only the visible answer and normalized calls.
        LlmMessage::MistralAssistant(replay) => gemini_message(&replay.visible),
        LlmMessage::Text { role, content } => json!({
            "role": if role == "assistant" { "model" } else { "user" },
            "parts": [{ "text": content }]
        }),
        LlmMessage::AssistantToolCalls {
            content,
            tool_calls,
        } => {
            let mut parts = Vec::with_capacity(tool_calls.len() + usize::from(content.is_some()));
            if let Some(text) = content {
                parts.push(json!({"text": text}));
            }
            parts.extend(tool_calls.iter().map(|call| {
                json!({
                    "functionCall": {
                        "name": call.name,
                        "args": call.arguments,
                    }
                })
            }));
            json!({"role": "model", "parts": parts})
        }
        LlmMessage::ToolResult { name, content, .. } => {
            let response = serde_json::from_str::<serde_json::Value>(content)
                .unwrap_or_else(|_| json!({"result": content}));
            json!({
                "role": "user",
                "parts": [{
                    "functionResponse": {
                        "name": name,
                        "response": response,
                    }
                }]
            })
        }
    }
}

pub fn normalize_provider(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "mistral" => "mistral".to_string(),
        "google" | "gemini" | "google gemini" => "gemini".to_string(),
        "ollama" => "ollama".to_string(),
        other => other.to_string(),
    }
}

#[derive(Debug, Deserialize)]
struct OpenAiChatResponse {
    model: Option<String>,
    choices: Option<Vec<OpenAiChoice>>,
    usage: Option<OpenAiUsage>,
}

#[derive(Debug, Deserialize)]
struct OpenAiChoice {
    message: Option<OpenAiMessage>,
    finish_reason: Option<String>,
}

#[derive(Debug)]
struct OpenAiMessage {
    content: Option<OpenAiContent>,
    tool_calls: Option<Vec<OpenAiToolCall>>,
    native: serde_json::Value,
}

impl<'de> Deserialize<'de> for OpenAiMessage {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        let raw = serde_json::Value::deserialize(deserializer)?;
        let content = raw
            .get("content")
            .filter(|value| !value.is_null())
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(serde::de::Error::custom)?;
        let tool_calls = raw
            .get("tool_calls")
            .filter(|value| !value.is_null())
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(serde::de::Error::custom)?;
        // Only native assistant request fields are replayable; retain opaque
        // metadata inside their ordered content/tool-call trees verbatim.
        let mut native = json!({"role": "assistant"});
        for key in ["content", "tool_calls"] {
            if let Some(value) = raw.get(key) {
                native[key] = value.clone();
            }
        }
        Ok(Self {
            content,
            tool_calls,
            native,
        })
    }
}

/// Mistral returns either plain text or typed content chunks. Only answer
/// text enters the visible response; native thinking stays in opaque replay.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum OpenAiContent {
    Text(String),
    Chunks(Vec<OpenAiContentChunk>),
}

impl OpenAiContent {
    fn visible_text(&self) -> (String, bool) {
        match self {
            Self::Text(text) => (text.clone(), false),
            Self::Chunks(chunks) => {
                let mut text = String::new();
                let mut thinking_observed = false;
                for chunk in chunks {
                    match chunk {
                        OpenAiContentChunk::Text { text: part } => text.push_str(part),
                        OpenAiContentChunk::Thinking { thinking } => {
                            thinking_observed |= thinking.iter().any(|part| match part {
                                OpenAiThinkingChunk::Text { text } => !text.trim().is_empty(),
                                OpenAiThinkingChunk::Other => true,
                            });
                        }
                        OpenAiContentChunk::Other => {}
                    }
                }
                (text, thinking_observed)
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OpenAiContentChunk {
    Text {
        text: String,
    },
    Thinking {
        thinking: Vec<OpenAiThinkingChunk>,
    },
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OpenAiThinkingChunk {
    Text {
        text: String,
    },
    // References carry no answer text and must not invalidate a completion.
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
struct OpenAiToolCall {
    id: Option<String>,
    function: OpenAiFunctionCall,
}

#[derive(Debug, Deserialize)]
struct OpenAiFunctionCall {
    name: String,
    arguments: OpenAiFunctionArguments,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum OpenAiFunctionArguments {
    Json(String),
    Object(serde_json::Map<String, serde_json::Value>),
}

#[derive(Debug, Deserialize)]
struct OpenAiUsage {
    prompt_tokens: Option<u32>,
    completion_tokens: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct OllamaChatResponse {
    message: Option<OllamaMessage>,
    prompt_eval_count: Option<u64>,
    eval_count: Option<u64>,
    done_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaMessage {
    content: Option<String>,
    thinking: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<OllamaToolCall>>,
}

#[derive(Debug, Deserialize)]
struct OllamaToolCall {
    id: Option<String>,
    function: OllamaFunctionCall,
}

#[derive(Debug, Deserialize)]
struct OllamaFunctionCall {
    name: String,
    /// Ollama returns arguments as a native JSON object, unlike the
    /// OpenAI-compatible stringified-JSON `arguments` field.
    arguments: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct GeminiGenerateResponse {
    candidates: Option<Vec<GeminiCandidate>>,
    #[serde(rename = "usageMetadata")]
    usage_metadata: Option<GeminiUsageMetadata>,
}

#[derive(Debug, Deserialize)]
struct GeminiCandidate {
    content: Option<GeminiContent>,
    #[serde(rename = "finishReason")]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeminiContent {
    parts: Vec<GeminiPart>,
}

#[derive(Debug, Deserialize)]
struct GeminiPart {
    text: Option<String>,
    #[serde(rename = "functionCall")]
    function_call: Option<GeminiFunctionCall>,
}

#[derive(Debug, Deserialize)]
struct GeminiFunctionCall {
    id: Option<String>,
    name: String,
    #[serde(default)]
    args: serde_json::Value,
}

#[derive(Debug, Default, Deserialize)]
struct GeminiUsageMetadata {
    #[serde(rename = "promptTokenCount")]
    prompt_token_count: Option<u64>,
    #[serde(rename = "candidatesTokenCount")]
    candidates_token_count: Option<u64>,
}

#[cfg(test)]
#[path = "llm_tests.rs"]
mod tests;
