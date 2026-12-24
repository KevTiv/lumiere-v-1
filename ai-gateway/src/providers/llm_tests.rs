use super::*;

#[tokio::test]
async fn provider_failures_never_return_echoed_tenant_content() {
    use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};

    const MARKER: &str = "protected-provider-response-fixture";
    let reply = |Json(request): Json<serde_json::Value>| async move {
        assert!(request.to_string().contains(MARKER));
        if request["model"] == "rejected-model" {
            (StatusCode::BAD_REQUEST, MARKER).into_response()
        } else {
            Json(json!({ "choices": MARKER, "message": MARKER })).into_response()
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route("/v1/chat/completions", post(reply))
        .route("/api/chat", post(reply));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let mut config = crate::routes::harness_descriptor::test_support::config();
    config.ollama_url = base.clone();
    for (provider, kong_url) in [("mistral", Some(base)), ("ollama", None)] {
        config.kong_llm_url = kong_url;
        let transport = LlmClient::from_config(&config).unwrap();
        for model in ["rejected-model", "malformed-model"] {
            let mut req = request(Vec::new());
            req.provider = provider.into();
            req.model = model.into();
            req.messages = vec![LlmMessage::text("user", MARKER)];
            let err = transport.complete(req).await.unwrap_err();
            let diagnostic = format!("{err:#}");
            assert!(
                !diagnostic.contains(MARKER),
                "provider echoed protected data"
            );
            if model == "rejected-model" {
                assert!(diagnostic.contains("400"));
            } else {
                assert!(diagnostic.contains("invalid provider completion envelope"));
            }
        }
    }
    server.abort();
}

fn native_fixture(reason: &str) -> OpenAiChatResponse {
    serde_json::from_value(json!({
        "model": "mistral-large-4-2609",
        "usage": {"prompt_tokens": 9, "completion_tokens": 12},
        "choices": [{"finish_reason": reason, "message": {
            "role": "assistant",
            "content": [
                {"type": "thinking", "thinking": [
                    {"type": "text", "text": "PRIVATE_THINKING"},
                    {"type": "reference", "reference_ids": [7], "future": true}
                ], "signature": "PRIVATE_SIGNATURE", "closed": true},
                {"type": "future_block", "opaque": {"secret": "PRIVATE_UNKNOWN"}},
                {"type": "text", "text": "Looking up stock."}
            ],
            "tool_calls": [{"id": "abcdefghi", "type": "function", "index": 0,
                "function": {"name": "stock", "arguments": "{\"sku\":\"A\"}"}}]
        }}]
    }))
    .unwrap()
}

#[test]
fn mistral_native_replay_roundtrips_ordered_opaque_blocks_and_tool_calls() {
    let client = client();
    let fixture = native_fixture("tool_calls");
    let native = fixture.choices.as_ref().unwrap()[0]
        .message
        .as_ref()
        .unwrap()
        .native
        .clone();
    let response = normalize_openai_response(fixture, "mistral", "mistral-large-4", true);
    assert_eq!(response.text, "Looking up stock.");
    let message = response.to_assistant_message();
    assert_eq!(
        message
            .mistral_replay_bytes("mistral", "mistral-large-4")
            .unwrap(),
        serde_json::to_vec(&native).unwrap().len()
    );
    assert!(message
        .mistral_replay_bytes("mistral", "mistral-large-4-2609")
        .is_err());
    let mut req = request(vec![]);
    req.model = "mistral-large-4".into();
    req.messages.push(message);
    req.messages.push(LlmMessage::ToolResult {
        tool_call_id: Some("abcdefghi".into()),
        name: "stock".into(),
        content: "42".into(),
    });
    assert!(client.validate_request(&req).is_ok());
    let payload = client.mistral_payload(&req);
    assert_eq!(payload["messages"][2], native);
    assert_eq!(payload["messages"][3]["tool_call_id"], "abcdefghi");
    assert_eq!(payload["messages"][3]["content"], "42");
    assert_eq!(response.model, "mistral-large-4-2609");
}

#[test]
fn mistral_replay_is_redacted_and_cannot_cross_provider_model_or_proxy() {
    let mut client = client();
    let response = normalize_openai_response(
        native_fixture("tool_calls"),
        "mistral",
        "mistral-large-4",
        true,
    );
    let message = response.to_assistant_message();
    let debug = format!("{response:?} {message:?}");
    for secret in ["PRIVATE_THINKING", "PRIVATE_SIGNATURE", "PRIVATE_UNKNOWN"] {
        assert!(!debug.contains(secret));
        for generic in [
            openai_message(&message),
            gemini_message(&message),
            ollama_message(&message),
        ] {
            assert!(!generic.to_string().contains(secret));
        }
    }
    let mut req = request(vec![]);
    req.messages.push(message);
    req.model = "mistral-large-4".into();
    for provider in ["gemini", "ollama", "kong"] {
        req.provider = provider.into();
        assert!(client.validate_request(&req).is_err());
    }
    req.provider = "mistral".into();
    req.model = "another-model".into();
    assert!(client.validate_request(&req).is_err());
    req.model = "mistral-large-4".into();
    client.kong_url = Some("http://unused.invalid".into());
    assert!(client.validate_request(&req).is_err());
    assert!(client
        .from_openai_response(native_fixture("tool_calls"), "kong", "mistral-large-4")
        .mistral_replay
        .is_none());
}

#[test]
fn mistral_replay_omits_partial_failed_and_oversized_native_messages() {
    for reason in ["length", "model_length", "content_filter", "unknown"] {
        let response =
            normalize_openai_response(native_fixture(reason), "mistral", "mistral-large-4", true);
        assert!(response.mistral_replay.is_none());
    }
    for reason in ["stop", "tool_calls"] {
        assert!(normalize_openai_response(
            native_fixture(reason),
            "mistral",
            "mistral-large-4",
            true
        )
        .mistral_replay
        .is_some());
    }
    let mut fixture = native_fixture("stop");
    fixture.choices.as_mut().unwrap()[0]
        .message
        .as_mut()
        .unwrap()
        .native["content"][0]["signature"] = json!("x".repeat(MAX_MISTRAL_REPLAY_BYTES));
    let response = normalize_openai_response(fixture, "mistral", "mistral-large-4", true);
    assert!(response.mistral_replay.is_none());
    assert_eq!(response.text, "Looking up stock.");
    assert_eq!(response.output_tokens, 12);
}

#[test]
fn mistral_replay_history_is_bounded_across_messages() {
    let client = client();
    let mut fixture = native_fixture("tool_calls");
    fixture.choices.as_mut().unwrap()[0]
        .message
        .as_mut()
        .unwrap()
        .native["content"][0]["signature"] = json!("x".repeat(MAX_MISTRAL_REPLAY_BYTES / 2));
    let response = normalize_openai_response(fixture, "mistral", "mistral-large-4", true);
    assert!(response.mistral_replay.is_some());
    let mut req = request(vec![]);
    req.model = "mistral-large-4".into();
    req.messages.push(response.to_assistant_message());
    assert!(client.validate_request(&req).is_ok());
    req.messages.push(response.to_assistant_message());
    assert!(client.validate_request(&req).is_err());
}

#[test]
fn mistral_response_mutation_falls_back_to_normalized_visible_history() {
    let original = normalize_openai_response(
        native_fixture("tool_calls"),
        "mistral",
        "mistral-large-4",
        true,
    );
    assert!(matches!(
        original.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
    let mut changed = original.clone();
    changed.text = "Changed visible text".into();
    assert!(!matches!(
        changed.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
    changed = original.clone();
    changed.tool_calls[0].arguments = json!({"sku": "B"});
    assert!(!matches!(
        changed.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
    changed = original.clone();
    changed.provider = "gemini".into();
    assert!(!matches!(
        changed.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
    changed = original.clone();
    changed.termination = CompletionTermination::Filtered;
    assert!(!matches!(
        changed.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
    changed = original;
    changed.model = "different-model".into();
    assert!(!matches!(
        changed.to_assistant_message(),
        LlmMessage::MistralAssistant(_)
    ));
}

#[test]
fn mistral_replay_requires_valid_complete_function_calls() {
    for arguments in ["{broken", "null", "[]", "42"] {
        let mut fixture = native_fixture("tool_calls");
        fixture.choices.as_mut().unwrap()[0]
            .message
            .as_mut()
            .unwrap()
            .tool_calls
            .as_mut()
            .unwrap()[0]
            .function
            .arguments = OpenAiFunctionArguments::Json(arguments.into());
        let response = normalize_openai_response(fixture, "mistral", "mistral-large-4", true);
        assert!(response.mistral_replay.is_none());
    }
    for id in [None, Some(""), Some("short"), Some("abc!efghi")] {
        let mut fixture = native_fixture("tool_calls");
        fixture.choices.as_mut().unwrap()[0]
            .message
            .as_mut()
            .unwrap()
            .tool_calls
            .as_mut()
            .unwrap()[0]
            .id = id.map(str::to_string);
        assert!(
            normalize_openai_response(fixture, "mistral", "mistral-large-4", true)
                .mistral_replay
                .is_none()
        );
    }
    let mut fixture = native_fixture("tool_calls");
    fixture.choices.as_mut().unwrap()[0]
        .message
        .as_mut()
        .unwrap()
        .tool_calls
        .as_mut()
        .unwrap()[0]
        .function
        .name
        .clear();
    assert!(
        normalize_openai_response(fixture, "mistral", "mistral-large-4", true)
            .mistral_replay
            .is_none()
    );
}

#[test]
fn mistral_object_arguments_are_strings_in_native_replay_requests() {
    let fixture = json!({"model": "resolved-model", "choices": [{"finish_reason": "tool_calls", "message": {
        "role": "assistant", "content": [{"type": "thinking", "thinking": [{"type": "text", "text": "private"}], "signature": "sig", "closed": true}],
        "tool_calls": [{"id": "abcdefghi", "type": "function", "future": "keep", "function": {"name": "stock", "arguments": {"sku": "A"}, "unknown": true}}]
    }}]});
    let response = decode_mistral_response(fixture.clone(), "mistral-large-4").unwrap();
    let mut req = request(vec![]);
    req.model = "mistral-large-4".into();
    req.messages.push(response.to_assistant_message());
    let payload = client().mistral_payload(&req);
    let native = &payload["messages"][2];
    assert_eq!(
        native["content"],
        fixture["choices"][0]["message"]["content"]
    );
    assert_eq!(
        native["tool_calls"][0]["function"]["arguments"],
        "{\"sku\":\"A\"}"
    );
    assert_eq!(native["tool_calls"][0]["future"], "keep");
    assert_eq!(native["tool_calls"][0]["function"]["unknown"], true);
    // A generic Kong response identifying itself as Mistral is still not
    // proof of the native protocol and must never create replay state.
    let generic = client().from_openai_response(
        serde_json::from_value(fixture).unwrap(),
        "mistral",
        "mistral-large-4",
    );
    assert!(generic.mistral_replay.is_none());
}

#[test]
fn mistral_errors_cannot_echo_provider_private_state() {
    let sentinel = "PRIVATE_SIGNATURE_FROM_PROVIDER_BODY";
    let malformed = json!({"choices": [{"message": {"content": [{"type": "text", "text": sentinel.chars().collect::<Vec<_>>() }], "tool_calls": sentinel}}]});
    let error = decode_mistral_response(malformed, "mistral-large-4").unwrap_err();
    assert!(!format!("{error} {error:?} {error:#}").contains(sentinel));
    // The status checker cannot receive or inspect the raw error body.
    let error = check_mistral_status(reqwest::StatusCode::BAD_REQUEST).unwrap_err();
    assert_eq!(
        error.to_string(),
        "provider rejected completion with HTTP 400"
    );
    assert!(!format!("{error:?} {error:#}").contains(sentinel));
}

#[test]
fn mistral_rejections_distinguish_retryable_rate_limits_from_unknown_outcomes() {
    for status in [400, 401, 403, 404, 413, 422, 429] {
        let error =
            check_mistral_status(reqwest::StatusCode::from_u16(status).unwrap()).unwrap_err();
        let rejection = error.downcast_ref::<ProviderRejection>().unwrap();
        assert_eq!(rejection.retryable(), status == 429);
    }
    for status in [408, 500, 502, 503, 504] {
        let error =
            check_mistral_status(reqwest::StatusCode::from_u16(status).unwrap()).unwrap_err();
        assert!(error.downcast_ref::<ProviderRejection>().is_none());
    }
}

#[test]
fn mistral_replay_requires_native_thinking_and_keeps_empty_signed_thinking() {
    for message in [
        json!({}),
        json!({"content": "Ordinary answer"}),
        json!({"content": [{"type": "text", "text": "Ordinary answer"}]}),
    ] {
        let response = decode_mistral_response(
            json!({"choices": [{"finish_reason": "stop", "message": message}]}),
            "mistral-large-4",
        )
        .unwrap();
        assert!(response.mistral_replay.is_none());
        assert!(!matches!(
            response.to_assistant_message(),
            LlmMessage::MistralAssistant(_)
        ));
    }
    let response = decode_mistral_response(json!({"choices": [{"finish_reason": "stop", "message": {
        "content": [{"type": "thinking", "thinking": [], "signature": "opaque", "closed": true}, {"type": "text", "text": "Answer"}]
    }}]}), "mistral-large-4").unwrap();
    assert!(response.mistral_replay.is_some());
    assert!(!response.thinking_observed);
    assert_eq!(response.text, "Answer");
}

#[test]
fn mistral_effort_is_explicit_exact_model_opt_in_and_transport_local() {
    let mut client = client();
    let mut req = request(vec![]);
    req.model = "mistral-5-nano".into();
    req.thinking = ThinkingMode::Enabled;
    assert!(client.validate_request(&req).is_err());
    client.mistral_reasoning_models = vec![
        "mistral-5-nano".into(),
        "mistral-5-flash".into(),
        "mistral-small-2603".into(),
    ];
    assert!(client.validate_request(&req).is_ok());
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "high");
    // Always-reasoning Mistral 5 models map Disabled to "low" (never "none", which HTTP-400s).
    req.thinking = ThinkingMode::Disabled;
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "low");
    req.thinking = ThinkingMode::ProviderDefault;
    assert!(client
        .mistral_payload(&req)
        .get("reasoning_effort")
        .is_none());
    client.mistral_reasoning_effort = Some(MistralReasoningEffort::Max);
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "max");
    client.mistral_reasoning_effort = Some(MistralReasoningEffort::Low);
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "low");
    client.mistral_reasoning_effort = Some(MistralReasoningEffort::High);
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "high");
    assert!(client
        .openai_payload(&req)
        .get("reasoning_effort")
        .is_none());
    assert!(client
        .ollama_payload(&req, &req.model)
        .get("reasoning_effort")
        .is_none());

    // Hybrid Mistral models that accept "none" retain Disabled -> "none".
    req.model = "mistral-small-2603".into();
    req.thinking = ThinkingMode::Disabled;
    assert_eq!(client.mistral_payload(&req)["reasoning_effort"], "none");

    // Case-sensitive exact-ID check still rejects mismatched casing.
    req.model = "MISTRAL-5-NANO".into();
    req.thinking = ThinkingMode::Enabled;
    assert!(client.validate_request(&req).is_err());
    req.thinking = ThinkingMode::Disabled;
    assert!(client.validate_request(&req).is_ok());
    assert!(client
        .mistral_payload(&req)
        .get("reasoning_effort")
        .is_none());
    client.kong_url = Some("http://unused.invalid".into());
    req.thinking = ThinkingMode::Enabled;
    assert!(client.validate_request(&req).is_ok());
    assert!(client
        .openai_payload(&req)
        .get("reasoning_effort")
        .is_none());
}

fn client() -> LlmClient {
    LlmClient {
        http: reqwest::Client::new(),
        kong_url: None,
        kong_token: None,
        mistral_api_key: None,
        mistral_reasoning_effort: None,
        mistral_reasoning_models: Vec::new(),
        google_api_key: None,
        ollama_url: "http://localhost:11434".to_string(),
        ollama_llm_model: "llama3".to_string(),
    }
}

fn request(tools: Vec<ToolSpec>) -> LlmRequest {
    LlmRequest {
        provider: "mistral".to_string(),
        model: "mistral-large-latest".to_string(),
        system: "Use tools when needed.".to_string(),
        messages: vec![LlmMessage::text("user", "Find the stock level.")],
        max_tokens: 256,
        temperature: Some(0.2),
        top_p: Some(0.9),
        tools,
        single_shot_tool: false,
        thinking: ThinkingMode::ProviderDefault,
    }
}

fn stock_tool() -> ToolSpec {
    ToolSpec {
        name: "erp_snapshot".to_string(),
        description: "Read an authorized ERP snapshot.".to_string(),
        parameters: json!({
            "type": "object",
            "properties": {
                "entity_id": { "type": "integer" }
            },
            "required": ["entity_id"]
        }),
    }
}

#[test]
fn empty_tools_preserve_plain_openai_payload() {
    let payload = client().openai_payload(&request(Vec::new()));

    assert!(payload.get("tools").is_none());
    assert!(payload.get("tool_choice").is_none());
    assert_eq!(payload["messages"][0]["role"], "system");
}

#[test]
fn openai_payload_declares_function_tools() {
    let payload = client().openai_payload(&request(vec![stock_tool()]));

    assert_eq!(payload["tool_choice"], "auto");
    assert_eq!(payload["tools"][0]["type"], "function");
    assert_eq!(payload["tools"][0]["function"]["name"], "erp_snapshot");
    assert_eq!(
        payload["tools"][0]["function"]["parameters"]["required"][0],
        "entity_id"
    );
}

#[test]
fn openai_payload_round_trips_tool_transcript() {
    let mut req = request(vec![stock_tool()]);
    req.messages.push(LlmMessage::AssistantToolCalls {
        content: None,
        tool_calls: vec![ToolCallRequest {
            id: Some("call_123".to_string()),
            name: "erp_snapshot".to_string(),
            arguments: json!({"entity_id": 42}),
            arguments_error: None,
        }],
    });
    req.messages.push(LlmMessage::ToolResult {
        tool_call_id: Some("call_123".to_string()),
        name: "erp_snapshot".to_string(),
        content: "{\"stock\":7}".to_string(),
    });

    let payload = client().openai_payload(&req);

    assert_eq!(payload["messages"][2]["role"], "assistant");
    assert_eq!(
        payload["messages"][2]["tool_calls"][0]["function"]["arguments"],
        "{\"entity_id\":42}"
    );
    assert_eq!(payload["messages"][3]["role"], "tool");
    assert_eq!(payload["messages"][3]["tool_call_id"], "call_123");
}

#[test]
fn mistral_single_shot_requires_one_structured_outcome() {
    let mut req = request(vec![stock_tool()]);
    req.single_shot_tool = true;

    let payload = client().mistral_payload(&req);

    assert_eq!(payload["tool_choice"], "any");
    assert_eq!(payload["parallel_tool_calls"], false);
    // Generic Kong payloads retain their existing compatibility behavior.
    assert_eq!(client().openai_payload(&req)["tool_choice"], "auto");

    req.single_shot_tool = false;
    let payload = client().mistral_payload(&req);
    assert_eq!(payload["tool_choice"], "auto");
    assert!(payload.get("parallel_tool_calls").is_none());

    req.tools.clear();
    req.single_shot_tool = true;
    let payload = client().mistral_payload(&req);
    assert!(payload.get("tool_choice").is_none());
    assert!(payload.get("parallel_tool_calls").is_none());
}

#[test]
fn kong_payload_preserves_thinking_and_single_shot_tool() {
    let mut client = client();
    client.mistral_reasoning_models = vec!["mistral-5-flash".into(), "mistral-small-2603".into()];
    let mut req = request(vec![stock_tool()]);
    req.model = "mistral-5-flash".into();
    req.thinking = ThinkingMode::Enabled;
    req.single_shot_tool = true;

    let payload = client.kong_payload(&req);
    assert_eq!(payload["reasoning_effort"], "high");
    assert_eq!(payload["tool_choice"], "any");
    assert_eq!(payload["parallel_tool_calls"], false);

    req.thinking = ThinkingMode::Disabled;
    assert_eq!(client.kong_payload(&req)["reasoning_effort"], "low");

    req.model = "mistral-small-2603".into();
    assert_eq!(client.kong_payload(&req)["reasoning_effort"], "none");
    req.model = "mistral-5-flash".into();

    req.thinking = ThinkingMode::ProviderDefault;
    assert!(client.kong_payload(&req).get("reasoning_effort").is_none());

    client.mistral_reasoning_effort = Some(MistralReasoningEffort::High);
    assert_eq!(client.kong_payload(&req)["reasoning_effort"], "high");

    // Non-allowlisted Mistral models omit reasoning_effort while keeping single_shot_tool.
    req.model = "mistral-small-latest".into();
    req.thinking = ThinkingMode::Enabled;
    let payload = client.kong_payload(&req);
    assert!(payload.get("reasoning_effort").is_none());
    assert_eq!(payload["tool_choice"], "any");
    assert_eq!(payload["parallel_tool_calls"], false);

    // Non-Mistral providers preserve explicit thinking and omit on ProviderDefault.
    req.provider = "gemini".into();
    req.model = "gemini-2.0-flash".into();
    req.thinking = ThinkingMode::Enabled;
    let payload = client.kong_payload(&req);
    assert_eq!(payload["reasoning_effort"], "high");
    assert_eq!(payload["tool_choice"], "any");
    assert_eq!(payload["parallel_tool_calls"], false);

    req.thinking = ThinkingMode::Disabled;
    assert_eq!(client.kong_payload(&req)["reasoning_effort"], "none");

    req.thinking = ThinkingMode::ProviderDefault;
    assert!(client.kong_payload(&req).get("reasoning_effort").is_none());

    // Empty tools omit tool_choice and parallel_tool_calls.
    req.tools.clear();
    let payload = client.kong_payload(&req);
    assert!(payload.get("tool_choice").is_none());
    assert!(payload.get("parallel_tool_calls").is_none());

    // Opaque Mistral native replay never leaks into Kong payloads.
    let replay = normalize_openai_response(
        native_fixture("tool_calls"),
        "mistral",
        "mistral-large-4",
        true,
    )
    .to_assistant_message();
    let mut replay_req = request(Vec::new());
    replay_req.model = "mistral-large-4".into();
    replay_req.messages.push(replay);
    assert!(!client
        .kong_payload(&replay_req)
        .to_string()
        .contains("PRIVATE_THINKING"));
}

#[tokio::test]
async fn complete_via_kong_forwards_provider_header_and_controls() {
    use axum::{extract::State, http::HeaderMap, routing::post, Json, Router};
    use std::sync::{Arc, Mutex};

    type Captured = Arc<Mutex<Option<(Option<String>, serde_json::Value)>>>;

    async fn capture(
        State(captured): State<Captured>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Json<serde_json::Value> {
        let provider = headers
            .get("x-lumiere-llm-provider")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        *captured.lock().unwrap() = Some((provider, body));
        Json(json!({
            "model": "mistral-large-4",
            "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1},
        }))
    }

    let captured: Captured = Arc::new(Mutex::new(None));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route("/v1/chat/completions", post(capture))
        .with_state(captured.clone());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let mut client = client();
    client.kong_url = Some(base);
    client.mistral_reasoning_models = vec!["mistral-large-4".into()];
    let mut req = request(vec![stock_tool()]);
    req.provider = "Mistral".into();
    req.model = "mistral-large-4".into();
    req.thinking = ThinkingMode::Enabled;
    req.single_shot_tool = true;

    client.complete(req).await.unwrap();
    server.abort();

    let (provider, body) = captured.lock().unwrap().take().unwrap();
    assert_eq!(provider.as_deref(), Some("mistral"));
    assert_eq!(body["reasoning_effort"], "high");
    assert_eq!(body["tool_choice"], "any");
    assert_eq!(body["parallel_tool_calls"], false);
}

#[test]
fn mistral_chunked_content_preserves_answer_and_usage_without_thinking_text() {
    let body: OpenAiChatResponse = serde_json::from_value(json!({
        "model": "mistral-medium-3-5",
        "choices": [{
            "finish_reason": "stop",
            "message": {
                "content": [
                    {"type": "thinking", "thinking": [
                        {"type": "text", "text": "private reasoning must not escape"}
                    ]},
                    {"type": "text", "text": "Stock: "},
                    {"type": "citation", "text": "not answer text"},
                    {"type": "text", "text": "7."}
                ]
            }
        }],
        "usage": {"prompt_tokens": 19, "completion_tokens": 37}
    }))
    .expect("valid Mistral chunked fixture");

    let response = client().from_openai_response(body, "mistral", "requested-model");

    assert_eq!(response.text, "Stock: 7.");
    assert!(response.thinking_observed);
    assert_eq!((response.input_tokens, response.output_tokens), (19, 37));
    assert_eq!(response.model, "mistral-medium-3-5");
    assert_eq!(response.termination, CompletionTermination::Complete);
    assert!(!format!("{response:?}").contains("private reasoning"));
}

#[test]
fn mistral_thinking_only_length_stop_is_not_a_final_answer() {
    let body: OpenAiChatResponse = serde_json::from_value(json!({
        "choices": [{
            "finish_reason": "length",
            "message": {"content": [
                {"type": "thinking", "thinking": [
                    {"type": "text", "text": "still thinking"}
                ]}
            ]}
        }],
        "usage": {"prompt_tokens": 20, "completion_tokens": 256}
    }))
    .expect("valid thinking-only fixture");

    let response = client().from_openai_response(body, "mistral", "model");

    assert!(response.text.is_empty());
    assert!(response.thinking_exhausted_before_content());
    assert_eq!(response.output_tokens, 256);
}

#[test]
fn mistral_chunked_answer_can_accompany_a_tool_call() {
    let body: OpenAiChatResponse = serde_json::from_value(json!({
        "choices": [{
            "finish_reason": "tool_calls",
            "message": {
                "content": [{"type": "text", "text": "Checking stock."}],
                "tool_calls": [{
                    "id": "Ab12Cd34E",
                    "function": {"name": "erp_snapshot", "arguments": "{\"entity_id\":42}"}
                }]
            }
        }]
    }))
    .expect("valid chunked tool-call fixture");

    let response = client().from_openai_response(body, "mistral", "model");

    assert_eq!(response.text, "Checking stock.");
    assert!(!response.thinking_observed);
    assert_eq!(response.tool_calls[0].arguments, json!({"entity_id": 42}));
    assert_eq!(response.termination, CompletionTermination::ToolCall);
}

#[test]
fn mistral_thinking_accepts_reference_chunks_without_exposing_them() {
    // Mistral's ThinkChunk schema permits TextChunk, ReferenceChunk and
    // ToolReferenceChunk; OpenCode retains these as native replay metadata.
    let body = serde_json::from_value(json!({
        "model": "mistral-large-4",
        "choices": [{
            "finish_reason": "stop",
            "message": {"content": [
                {"type": "thinking", "signature": "opaque-signature", "closed": true,
                 "thinking": [
                    {"type": "reference", "reference_ids": [17, "ref-1"]},
                    {"type": "tool_reference", "tool": "lookup", "title": "Private lookup",
                     "url": "https://example.test/private"},
                    {"type": "text", "text": "private reasoning"}
                 ]},
                {"type": "text", "text": "Visible answer."}
            ]}
        }]
    }))
    .expect("valid Mistral thinking union");

    let response = client().from_openai_response(body, "mistral", "mistral-large-4");

    assert_eq!(response.text, "Visible answer.");
    assert!(response.thinking_observed);
    let debug = format!("{response:?}");
    for private in [
        "private reasoning",
        "opaque-signature",
        "ref-1",
        "Private lookup",
        "example.test",
    ] {
        assert!(!debug.contains(private));
    }
}

#[test]
fn mistral_object_tool_arguments_normalize_and_replay_as_json_string() {
    // Both Mistral FunctionCall and OpenCode's native Mistral decoder admit
    // object-valued arguments as well as the common JSON-encoded string.
    let body = serde_json::from_value(json!({
        "model": "mistral-large-4",
        "choices": [{
            "finish_reason": "tool_calls",
            "message": {"content": null, "tool_calls": [{
                "id": "Ab12Cd34E", "type": "function",
                "function": {"name": "erp_snapshot", "arguments": {"entity_id": 42}}
            }]}
        }],
        "usage": {"prompt_tokens": 28, "completion_tokens": 12}
    }))
    .expect("valid object-valued Mistral arguments");

    let response = client().from_openai_response(body, "mistral", "mistral-large-4");

    assert_eq!(response.tool_calls[0].arguments, json!({"entity_id": 42}));
    assert!(response.tool_calls[0].arguments_error.is_none());
    assert_eq!(response.termination, CompletionTermination::ToolCall);
    assert_eq!((response.input_tokens, response.output_tokens), (28, 12));

    let mut req = request(vec![stock_tool()]);
    req.messages.push(LlmMessage::AssistantToolCalls {
        content: None,
        tool_calls: response.tool_calls,
    });
    let payload = client().mistral_payload(&req);
    assert_eq!(
        payload["messages"][2]["tool_calls"][0]["function"]["arguments"],
        "{\"entity_id\":42}"
    );
}

#[test]
fn mistral_model_length_is_an_exhausted_completion() {
    let body = serde_json::from_value(json!({
        "choices": [{"finish_reason": "model_length", "message": {"content": null}}]
    }))
    .expect("valid Mistral model-length stop");

    let response = client().from_openai_response(body, "mistral", "mistral-large-4");

    assert!(response.exhausted_before_content());
    assert_eq!(
        response.provider_done_reason.as_deref(),
        Some("model_length")
    );
}

#[test]
fn openai_plain_and_empty_content_keep_their_existing_meaning() {
    for (content, expected_text) in [
        (json!("Plain answer."), "Plain answer."),
        (json!(null), ""),
        (json!([]), ""),
        (json!([{"type": "thinking", "thinking": []}]), ""),
    ] {
        let body = serde_json::from_value(json!({
            "choices": [{"finish_reason": "stop", "message": {"content": content}}]
        }))
        .expect("valid content fixture");

        let response = client().from_openai_response(body, "kong", "model");

        assert_eq!(response.text, expected_text);
        assert!(!response.thinking_observed);
        assert!(response.tool_calls.is_empty());
    }
    assert!(serde_json::from_value::<OpenAiChatResponse>(json!({
        "choices": [{"message": {"content": [{"type": "text", "text": 123}]}}]
    }))
    .is_err());
}

#[test]
fn mistral_fixture_populates_tool_calls() {
    let body: OpenAiChatResponse = serde_json::from_value(json!({
        "model": "mistral-large-latest",
        "choices": [{
            "finish_reason": "tool_calls",
            "message": {
                "content": null,
                "tool_calls": [{
                    "id": "Ab12Cd34E",
                    "type": "function",
                    "function": {
                        "name": "erp_snapshot",
                        "arguments": "{\"entity_id\":42}"
                    }
                }]
            }
        }],
        "usage": { "prompt_tokens": 19, "completion_tokens": 7 }
    }))
    .expect("valid OpenAI-compatible fixture");

    let response = client().from_openai_response(body, "mistral", "mistral-large-latest");

    assert_eq!(response.text, "");
    assert_eq!(response.input_tokens, 19);
    assert_eq!(response.output_tokens, 7);
    assert_eq!(response.tool_calls.len(), 1);
    assert_eq!(response.tool_calls[0].id.as_deref(), Some("Ab12Cd34E"));
    assert_eq!(response.tool_calls[0].name, "erp_snapshot");
    assert_eq!(response.tool_calls[0].arguments, json!({ "entity_id": 42 }));
    assert_eq!(response.tool_calls[0].arguments_error, None);
    assert_eq!(response.termination, CompletionTermination::ToolCall);
    assert_eq!(response.provider_done_reason.as_deref(), Some("tool_calls"));
}

#[test]
fn malformed_openai_tool_arguments_remain_explicitly_invalid() {
    let body: OpenAiChatResponse = serde_json::from_value(json!({
        "choices": [{
            "message": {
                "tool_calls": [{
                    "id": "call_bad",
                    "function": {
                        "name": "erp_snapshot",
                        "arguments": "{not-json"
                    }
                }]
            }
        }]
    }))
    .expect("valid response envelope");

    let response = client().from_openai_response(body, "mistral", "model");

    assert_eq!(response.tool_calls[0].arguments, serde_json::Value::Null);
    assert!(response.tool_calls[0].arguments_error.is_some());
}

#[test]
fn gemini_fixture_populates_function_calls() {
    let body: GeminiGenerateResponse = serde_json::from_value(json!({
        "candidates": [{
            "finishReason": "STOP",
            "content": {
                "parts": [{
                    "functionCall": {
                        "id": "gemini-call-42",
                        "name": "erp_snapshot",
                        "args": { "entity_id": 42 }
                    }
                }]
            }
        }],
        "usageMetadata": {
            "promptTokenCount": 23,
            "candidatesTokenCount": 9
        }
    }))
    .expect("valid Gemini fixture");

    let response = LlmClient::from_gemini_response(body, "gemini-2.0-flash".to_string());

    assert_eq!(response.provider, "gemini");
    assert_eq!(response.input_tokens, 23);
    assert_eq!(response.output_tokens, 9);
    assert_eq!(response.tool_calls.len(), 1);
    assert_eq!(response.tool_calls[0].id.as_deref(), Some("gemini-call-42"));
    assert_eq!(response.tool_calls[0].name, "erp_snapshot");
    assert_eq!(response.tool_calls[0].arguments, json!({ "entity_id": 42 }));
    assert_eq!(response.termination, CompletionTermination::Complete);
}

#[test]
fn gemini_payload_declares_function_tools() {
    let req = request(vec![stock_tool()]);
    let body = client().gemini_payload(&req);

    assert_eq!(
        body["tools"][0]["functionDeclarations"][0]["name"],
        "erp_snapshot"
    );
    assert_eq!(
        body["tools"][0]["functionDeclarations"][0]["parameters"]["type"],
        "object"
    );
}

#[test]
fn gemini_payload_round_trips_tool_transcript() {
    let mut req = request(vec![stock_tool()]);
    req.messages.push(LlmMessage::AssistantToolCalls {
        content: None,
        tool_calls: vec![ToolCallRequest {
            id: None,
            name: "erp_snapshot".to_string(),
            arguments: json!({"entity_id": 42}),
            arguments_error: None,
        }],
    });
    req.messages.push(LlmMessage::ToolResult {
        tool_call_id: None,
        name: "erp_snapshot".to_string(),
        content: "{\"stock\":7}".to_string(),
    });

    let body = client().gemini_payload(&req);

    assert_eq!(
        body["contents"][1]["parts"][0]["functionCall"]["name"],
        "erp_snapshot"
    );
    assert_eq!(
        body["contents"][2]["parts"][0]["functionResponse"]["response"]["stock"],
        7
    );
}

#[test]
fn ollama_payload_omits_tools_and_applies_disabled_thinking() {
    let mut req = request(Vec::new());
    req.thinking = ThinkingMode::Disabled;
    let body = client().ollama_payload(&req, "gemma4:e2b-mlx");

    assert_eq!(body["model"], "gemma4:e2b-mlx");
    assert_eq!(body["think"], false);
    assert_eq!(body["stream"], false);
    assert!(body.get("tools").is_none());
    assert_eq!(body["messages"][0]["role"], "system");
}

#[test]
fn ollama_payload_declares_function_tools() {
    let body = client().ollama_payload(&request(vec![stock_tool()]), "gemma4:e2b-mlx");

    assert_eq!(body["tools"][0]["type"], "function");
    assert_eq!(body["tools"][0]["function"]["name"], "erp_snapshot");
    assert_eq!(
        body["tools"][0]["function"]["parameters"]["required"][0],
        "entity_id"
    );
    // Unlike the OpenAI/Kong path, Ollama never gets a `tool_choice` key.
    assert!(body.get("tool_choice").is_none());
}

#[test]
fn ollama_message_sends_native_json_arguments_not_a_string() {
    let call = ToolCallRequest {
        id: Some("call_1".to_string()),
        name: "erp_snapshot".to_string(),
        arguments: json!({"entity_id": 42}),
        arguments_error: None,
    };
    let assistant = LlmMessage::AssistantToolCalls {
        content: None,
        tool_calls: vec![call],
    };

    let body = ollama_message(&assistant);

    // Ollama takes structured JSON args, not a stringified-JSON field like
    // the OpenAI-compatible `openai_message` path.
    assert_eq!(
        body["tool_calls"][0]["function"]["arguments"]["entity_id"],
        42
    );
    assert!(body["tool_calls"][0]["function"]["arguments"].is_object());
}

#[test]
fn ollama_message_tool_result_uses_tool_name_not_tool_call_id() {
    let result = LlmMessage::ToolResult {
        tool_call_id: Some("call_1".to_string()),
        name: "erp_snapshot".to_string(),
        content: "{\"stock\":7}".to_string(),
    };

    let body = ollama_message(&result);

    assert_eq!(body["role"], "tool");
    assert_eq!(body["tool_name"], "erp_snapshot");
    assert_eq!(body["content"], "{\"stock\":7}");
}

#[test]
fn ollama_response_parses_native_json_tool_call_arguments() {
    let raw = json!({
        "message": {
            "role": "assistant",
            "content": "",
            "tool_calls": [{
                "id": "call_nq3sckva",
                "function": {
                    "name": "erp_snapshot",
                    "arguments": {"entity_id": 42}
                }
            }]
        },
        "prompt_eval_count": 26,
        "eval_count": 3
    });

    let parsed: OllamaChatResponse = serde_json::from_value(raw).unwrap();
    let message = parsed.message.expect("message present");
    let tool_calls = message.tool_calls.expect("tool_calls present");

    assert_eq!(tool_calls.len(), 1);
    assert_eq!(tool_calls[0].function.name, "erp_snapshot");
    assert_eq!(tool_calls[0].function.arguments["entity_id"], 42);
    assert_eq!(tool_calls[0].id.as_deref(), Some("call_nq3sckva"));
}

/// Live smoke check against a real local Ollama instance running a
/// tool-capable model (e.g. `gemma4:e2b-mlx`). Not run in CI — requires
/// `spacetime`-adjacent local infra this crate's test suite doesn't
/// otherwise depend on. Run manually with:
///   OLLAMA_SMOKE_MODEL=gemma4:e2b-mlx cargo test --bin gateway \
///     live_ollama_model_returns_a_real_tool_call -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn live_ollama_model_returns_a_real_tool_call() {
    let model =
        std::env::var("OLLAMA_SMOKE_MODEL").unwrap_or_else(|_| "gemma4:e2b-mlx".to_string());
    let mut llm_client = client();
    llm_client.ollama_llm_model = model.clone();

    let mut req = request(vec![ToolSpec {
        name: "get_stock".to_string(),
        description: "Get stock level for a SKU".to_string(),
        parameters: json!({
            "type": "object",
            "properties": {"sku": {"type": "string"}},
            "required": ["sku"]
        }),
    }]);
    req.messages = vec![LlmMessage::text(
        "user",
        "What is the stock level of product SKU-42?",
    )];
    req.model = model;

    let response = llm_client
        .complete_ollama(&req)
        .await
        .expect("local Ollama must be running with the smoke model pulled");

    assert_eq!(response.provider, "ollama");
    assert_eq!(response.tool_calls.len(), 1);
    assert_eq!(response.tool_calls[0].name, "get_stock");
    assert_eq!(response.tool_calls[0].arguments["sku"], "SKU-42");
}

#[test]
fn ollama_response_without_tool_calls_parses_plain_text() {
    let raw = json!({
        "message": {"role": "assistant", "content": "Hello there."},
        "prompt_eval_count": 10,
        "eval_count": 3
    });

    let parsed: OllamaChatResponse = serde_json::from_value(raw).unwrap();
    let message = parsed.message.expect("message present");

    assert_eq!(message.content.as_deref(), Some("Hello there."));
    assert!(message.tool_calls.is_none());
}

#[test]
fn ollama_payload_applies_explicit_thinking_and_multi_outcome_schema() {
    let mut req = request(vec![
        stock_tool(),
        ToolSpec {
            name: "unable_to_progress".to_string(),
            description: "Stop safely.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {"reason": {"type": "string"}},
                "required": ["reason"],
                "additionalProperties": false,
            }),
        },
    ]);
    req.single_shot_tool = true;
    req.thinking = ThinkingMode::Enabled;

    let payload = client().ollama_payload(&req, "gemma4:e2b-mlx");

    assert_eq!(payload["think"], true);
    assert_eq!(payload["options"]["num_predict"], 256);
    assert_eq!(payload["format"]["oneOf"].as_array().unwrap().len(), 2);
    assert_eq!(
        payload["format"]["oneOf"][0]["properties"]["name"]["const"],
        "erp_snapshot"
    );
}

#[test]
fn ollama_thinking_trace_is_reduced_to_safe_starvation_metadata() {
    let mut req = request(vec![stock_tool()]);
    req.single_shot_tool = true;
    req.thinking = ThinkingMode::Enabled;
    let parsed: OllamaChatResponse = serde_json::from_value(json!({
        "message": {
            "content": "",
            "thinking": "SECRET MODEL TRACE THAT MUST NOT SURVIVE"
        },
        "done_reason": "length",
        "prompt_eval_count": 41,
        "eval_count": 256
    }))
    .unwrap();

    let response = LlmClient::from_ollama_response(parsed, &req, "gemma4:e2b-mlx".into());

    assert_eq!(response.termination, CompletionTermination::Length);
    assert_eq!(response.provider_done_reason.as_deref(), Some("length"));
    assert!(response.thinking_observed);
    assert!(response.thinking_exhausted_before_content());
    assert!(!format!("{response:?}").contains("SECRET MODEL TRACE"));
}

#[test]
fn ollama_multi_outcome_envelope_becomes_one_admitted_tool_call() {
    let tools = vec![
        stock_tool(),
        ToolSpec {
            name: "unable_to_progress".to_string(),
            description: "Stop safely.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {"reason": {"type": "string"}},
                "required": ["reason"],
                "additionalProperties": false,
            }),
        },
    ];
    let calls = ollama_tool_calls(
        &tools,
        r#"{"name":"unable_to_progress","arguments":{"reason":"no evidence"}}"#,
    );

    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].name, "unable_to_progress");
    assert_eq!(calls[0].arguments, json!({"reason": "no evidence"}));
    assert!(calls[0].arguments_error.is_none());

    let rejected = ollama_tool_calls(&tools, r#"{"name":"unreviewed_action","arguments":{}}"#);
    assert!(rejected[0].arguments_error.is_some());
}

#[test]
fn provider_done_reason_is_bounded_and_unknown_values_stay_non_authoritative() {
    let raw = format!("vendor_reason_{}", "x".repeat(100));
    let (termination, reason) = completion_termination(Some(raw));
    assert_eq!(termination, CompletionTermination::Unknown);
    assert_eq!(reason.unwrap().chars().count(), 64);
}

#[tokio::test]
#[ignore = "requires GOV00A_OLLAMA_MODEL and a local Ollama service"]
async fn live_ollama_reports_starvation_and_accepts_closed_union_fallback() {
    let model = std::env::var("GOV00A_OLLAMA_MODEL")
        .expect("set GOV00A_OLLAMA_MODEL to an installed thinking-capable model");
    let tools = vec![
        stock_tool(),
        ToolSpec {
            name: "unable_to_progress".to_string(),
            description: "Stop safely when bounded evidence is insufficient.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {"reason": {"type": "string"}},
                "required": ["reason"],
                "additionalProperties": false,
            }),
        },
    ];
    let mut req = request(tools);
    req.provider = "ollama".to_string();
    req.model = model;
    req.system = "Return exactly one JSON object matching the supplied schema. Choose unable_to_progress because no evidence is available.".to_string();
    req.messages = vec![LlmMessage::text("user", "Resolve the bounded task.")];
    req.single_shot_tool = true;
    req.thinking = ThinkingMode::Enabled;
    req.max_tokens = 256;

    let first = client().complete_ollama(&req).await.unwrap();
    assert!(
        first.thinking_exhausted_before_content()
            || first
                .tool_calls
                .iter()
                .any(|call| call.arguments_error.is_none()),
        "thinking request must yield a valid outcome or the exact typed exhausted state: {first:?}"
    );

    req.thinking = ThinkingMode::Disabled;
    let fallback = client().complete_ollama(&req).await.unwrap();
    assert_eq!(fallback.termination, CompletionTermination::Complete);
    assert!(!fallback.thinking_observed);
    assert_eq!(fallback.tool_calls.len(), 1);
    assert_eq!(fallback.tool_calls[0].name, "unable_to_progress");
    assert!(fallback.tool_calls[0].arguments_error.is_none());
}
