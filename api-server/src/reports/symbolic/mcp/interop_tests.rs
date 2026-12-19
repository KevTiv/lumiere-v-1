//! External MCP client interoperability conformance suite (Claude Remote MCP
//! and ChatGPT MCP connectors), live HTTPS JWKS rotation/anti-storm tests, and
//! `SubjectDirectory` / `OAuthHostConfig` fail-closed validation.
//!
//! All tests run exclusively against in-process loopback HTTP servers and
//! synthetic RSA keys while MCP routes remain strictly unmounted.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicI64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::Engine as _;
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use lumiere_policy_core::tenant_privacy::{
    recipient::{RecipientGrant, RecipientProfile, RecipientScope},
    ProtectedOperation,
};
use rsa::{pkcs8::EncodePrivateKey as _, traits::PublicKeyParts as _, RsaPrivateKey};
use serde_json::{json, Value};

use super::{
    handle_native_delegated,
    jwks::{CachedJwksClient, JwksConfigError},
    oauth::{
        IntrospectionAuth, IntrospectionConfig, OAuthBackend, OAuthConfigError, OAuthHostConfig,
        SubjectDirectory, SubjectMapper,
    },
    protected_resource_metadata, Endpoint, MAX_RPC_BYTES, REQUIRED_SCOPE,
};
use crate::reports::symbolic::{
    fixtures::PROPOSAL,
    lifecycle::{ForbiddenTokens, IntakePrincipal},
};

const ISSUER: &str = "https://auth.example.com";
const RESOURCE: &str = "https://mcp.lumiere.example/v1/mcp/symbolic-expense";
const RESOURCE_PATH: &str = "/v1/mcp/symbolic-expense";
const METADATA_PATH: &str = "/.well-known/oauth-protected-resource/v1/mcp/symbolic-expense";
const METADATA_URL: &str =
    "https://mcp.lumiere.example/.well-known/oauth-protected-resource/v1/mcp/symbolic-expense";
const CLAUDE_CLIENT_ID: &str = "claude-remote-mcp-client";
const CHATGPT_CLIENT_ID: &str = "chatgpt-mcp-connector";
const ENDPOINT_ID: &str = "mcp-expense-pilot";
const EXTERNAL_SUB: &str = "idp-user-01J9INTEROP";
const INTAKE_TOKEN: &str = "stdb-interop-dedicated-intake-secret";
const INTROSPECT_SECRET: &str = "interop-introspect-secret";
const TOOL: &str = "lumiere_propose_expense_review";
const REQUEST_ID: &str = "31fd988c-312f-42f6-818a-ad8dc321bbd0";
const NOW_UNIX: i64 = 1_700_000_000;

fn actor_hex() -> String {
    "b".repeat(64)
}

fn call_payload(rpc_id: Value) -> Value {
    let proposal: Value = serde_json::from_slice(PROPOSAL).unwrap();
    json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "method": "tools/call",
        "params": {
            "name": TOOL,
            "arguments": {
                "requestId": REQUEST_ID,
                "proposal": proposal
            }
        }
    })
}

fn mcp_post_request(
    bearer: Option<&str>,
    protocol_version: Option<&str>,
    body: impl Into<Body>,
) -> Request {
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(RESOURCE_PATH)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::ACCEPT, "application/json, text/event-stream");
    if let Some(token) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    if let Some(version) = protocol_version {
        builder = builder.header("mcp-protocol-version", version);
    }
    builder.body(body.into()).unwrap()
}

struct RsaSigningMaterial {
    kid: String,
    encoding_key: EncodingKey,
    jwk_json: Value,
}

impl RsaSigningMaterial {
    fn generate(kid: &str) -> Self {
        let mut rng = rand::thread_rng();
        let private_key = RsaPrivateKey::new(&mut rng, 2048).unwrap();
        let pem = private_key
            .to_pkcs8_pem(rsa::pkcs8::LineEnding::LF)
            .unwrap();
        let encoding_key = EncodingKey::from_rsa_pem(pem.as_bytes()).unwrap();
        let n =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(private_key.n().to_bytes_be());
        let e =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(private_key.e().to_bytes_be());
        let jwk_json = json!({
            "kty": "RSA",
            "use": "sig",
            "alg": "RS256",
            "kid": kid,
            "n": n,
            "e": e
        });
        Self {
            kid: kid.to_owned(),
            encoding_key,
            jwk_json,
        }
    }

    fn sign_access_token(&self, claims: &Value) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.typ = Some("at+jwt".into());
        header.kid = Some(self.kid.clone());
        jsonwebtoken::encode(&header, claims, &self.encoding_key).unwrap()
    }
}

#[derive(Clone)]
enum JwksServerMode {
    ServeKeys,
    Redirect,
    PlainText,
    Oversized,
}

struct JwksMockState {
    keys: Mutex<Vec<Value>>,
    mode: Mutex<JwksServerMode>,
    fetch_count: AtomicUsize,
    redirect_hits: AtomicUsize,
}

impl JwksMockState {
    fn new(initial_keys: Vec<Value>) -> Arc<Self> {
        Arc::new(Self {
            keys: Mutex::new(initial_keys),
            mode: Mutex::new(JwksServerMode::ServeKeys),
            fetch_count: AtomicUsize::new(0),
            redirect_hits: AtomicUsize::new(0),
        })
    }

    fn set_keys(&self, keys: Vec<Value>) {
        *self.keys.lock().unwrap() = keys;
    }

    fn set_mode(&self, mode: JwksServerMode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn fetches(&self) -> usize {
        self.fetch_count.load(Ordering::SeqCst)
    }
}

async fn spawn_jwks_mock(state: Arc<JwksMockState>) -> (String, tokio::task::JoinHandle<()>) {
    let app = Router::new()
        .route(
            "/.well-known/jwks.json",
            get(|State(st): State<Arc<JwksMockState>>| async move {
                st.fetch_count.fetch_add(1, Ordering::SeqCst);
                let mode = st.mode.lock().unwrap().clone();
                match mode {
                    JwksServerMode::ServeKeys => {
                        let keys = st.keys.lock().unwrap().clone();
                        (StatusCode::OK, Json(json!({ "keys": keys }))).into_response()
                    }
                    JwksServerMode::Redirect => (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/leaked-jwks-redirect")],
                    )
                        .into_response(),
                    JwksServerMode::PlainText => (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/plain")],
                        r#"{"keys":[]}"#,
                    )
                        .into_response(),
                    JwksServerMode::Oversized => {
                        let body = json!({
                            "keys": [],
                            "padding": "x".repeat(70 * 1024)
                        });
                        (StatusCode::OK, Json(body)).into_response()
                    }
                }
            }),
        )
        .route(
            "/leaked-jwks-redirect",
            get(|State(st): State<Arc<JwksMockState>>| async move {
                st.redirect_hits.fetch_add(1, Ordering::SeqCst);
                (StatusCode::OK, Json(json!({ "keys": [] }))).into_response()
            }),
        )
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}/.well-known/jwks.json"), handle)
}

struct NativeMockState {
    now_unix: i64,
    grant: RecipientGrant,
    tenant_enabled: bool,
    resolve_calls: usize,
    submit_calls: usize,
    submitted: HashMap<String, String>,
}

impl NativeMockState {
    fn new(client_id: &str) -> Self {
        let grant = RecipientGrant {
            scope: RecipientScope {
                organization_id: 1,
                company_id: 1,
                actor_identity: actor_hex(),
                subject: actor_hex(),
                role_ids: [2].into(),
                issuer: ISSUER.into(),
                audience: RESOURCE.into(),
                client_id: client_id.into(),
                endpoint_id: ENDPOINT_ID.into(),
                placement_generation: 1,
                authorization_revision: 500,
                privacy_revision: 1,
                grant_revision: 1,
            },
            operation: ProtectedOperation::ExpensePostingReviewV1,
            profile: RecipientProfile::MonthlyExpenseReviewV1,
            expires_at_unix: NOW_UNIX + 86_400,
            revoked: false,
        };
        Self {
            now_unix: NOW_UNIX,
            grant,
            tenant_enabled: true,
            resolve_calls: 0,
            submit_calls: 0,
            submitted: HashMap::new(),
        }
    }

    fn to_json(&self) -> Value {
        let digest = self.grant.fingerprint().unwrap();
        json!({
            "nowUnix": self.now_unix,
            "grant": {
                "scope": {
                    "organizationId": self.grant.scope.organization_id,
                    "companyId": self.grant.scope.company_id,
                    "actorIdentity": self.grant.scope.actor_identity,
                    "subject": self.grant.scope.subject,
                    "roleIds": self.grant.scope.role_ids,
                    "issuer": self.grant.scope.issuer,
                    "audience": self.grant.scope.audience,
                    "clientId": self.grant.scope.client_id,
                    "endpointId": self.grant.scope.endpoint_id,
                    "placementGeneration": self.grant.scope.placement_generation,
                    "authorizationRevision": self.grant.scope.authorization_revision,
                    "privacyRevision": self.grant.scope.privacy_revision,
                    "grantRevision": self.grant.scope.grant_revision
                },
                "operation": "expense_posting_review_v1",
                "profile": "monthly_expense_review_v1",
                "expiresAtUnix": self.grant.expires_at_unix,
                "revoked": self.grant.revoked
            },
            "endpoint": {
                "endpointId": self.grant.scope.endpoint_id,
                "issuer": self.grant.scope.issuer,
                "audience": self.grant.scope.audience,
                "clientId": self.grant.scope.client_id,
                "placementGeneration": self.grant.scope.placement_generation,
                "validUntilUnix": NOW_UNIX + 172_800,
                "zeroRetention": true
            },
            "tenantEnabled": self.tenant_enabled,
            "policyRevision": self.grant.scope.privacy_revision,
            "authorizationRevision": self.grant.scope.authorization_revision,
            "activeRoleIds": self.grant.scope.role_ids,
            "activeCompanyIds": [self.grant.scope.company_id],
            "interactiveMember": true,
            "grantDigest": digest
        })
    }
}

async fn spawn_native_mock(
    state: Arc<Mutex<NativeMockState>>,
) -> (String, tokio::task::JoinHandle<()>) {
    let app = Router::new()
        .route(
            "/v1/database/lumiere_pilot/call/resolve_ai_symbolic_intake_grant",
            post(
                |headers: HeaderMap,
                 State(st): State<Arc<Mutex<NativeMockState>>>,
                 Json(_args): Json<Value>| async move {
                    let mut guard = st.lock().unwrap();
                    guard.resolve_calls += 1;
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    if auth != format!("Bearer {INTAKE_TOKEN}") {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    let encoded = guard.to_json().to_string();
                    (StatusCode::OK, Json(Value::String(encoded))).into_response()
                },
            ),
        )
        .route(
            "/v1/database/lumiere_pilot/call/submit_ai_symbolic_proposal",
            post(
                |headers: HeaderMap,
                 State(st): State<Arc<Mutex<NativeMockState>>>,
                 Json(args): Json<Value>| async move {
                    let mut guard = st.lock().unwrap();
                    guard.submit_calls += 1;
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    if auth != format!("Bearer {INTAKE_TOKEN}") {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    if guard.grant.revoked || !guard.tenant_enabled {
                        return (StatusCode::BAD_REQUEST, "symbolic proposal denied")
                            .into_response();
                    }
                    let params = &args[1];
                    let req_id = params["request_id"].as_str().unwrap().to_owned();
                    let design_json = params["design_json"].as_str().unwrap().to_owned();
                    let grant_digest = params["grant_digest"].as_str().unwrap().to_owned();
                    let key = format!("{grant_digest}:{req_id}");
                    match guard.submitted.get(&key) {
                        Some(prior) if prior == &design_json => StatusCode::OK.into_response(),
                        Some(_) => (
                            StatusCode::CONFLICT,
                            "symbolic proposal idempotency conflict",
                        )
                            .into_response(),
                        None => {
                            guard.submitted.insert(key, design_json);
                            StatusCode::OK.into_response()
                        }
                    }
                },
            ),
        )
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), handle)
}

fn subject_directory_bytes(client_id: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "entries": [
            {
                "issuer": ISSUER,
                "externalSubject": EXTERNAL_SUB,
                "clientId": client_id,
                "organizationId": 1,
                "companyId": 1,
                "endpointId": ENDPOINT_ID,
                "actorIdentity": actor_hex(),
                "expectedGrantRevision": 1
            }
        ]
    }))
    .unwrap()
}

fn intake_principal(native_url: &str, organization_id: u64) -> IntakePrincipal {
    IntakePrincipal::new(
        native_url,
        "lumiere_pilot",
        INTAKE_TOKEN,
        organization_id,
        1,
        &ForbiddenTokens {
            api_server_token: Some("api-admin-token"),
            report_writer_token: Some("report-writer-token"),
            browser_or_erp_tokens: &["browser-session-token"],
        },
    )
    .unwrap()
}

async fn assert_private_no_store_response(
    resp: axum::response::Response,
    grant_digest: &str,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-store");
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = to_bytes(resp.into_body(), MAX_RPC_BYTES)
        .await
        .unwrap()
        .to_vec();
    let text = String::from_utf8_lossy(&bytes);
    for forbidden in [
        "192.13",
        "Europe/Paris",
        "2026-03",
        &actor_hex(),
        grant_digest,
        INTAKE_TOKEN,
        INTROSPECT_SECRET,
        EXTERNAL_SUB,
    ] {
        assert!(
            !text.contains(forbidden),
            "response leaked sensitive value {forbidden:?}: {text}"
        );
    }
    (status, headers, bytes)
}

#[tokio::test]
async fn claude_remote_mcp_full_handshake_conformance() {
    let key_v1 = RsaSigningMaterial::generate("claude-key-v1");
    let jwks_state = JwksMockState::new(vec![key_v1.jwk_json.clone()]);
    let (jwks_url, jwks_server) = spawn_jwks_mock(jwks_state.clone()).await;

    let native_state = Arc::new(Mutex::new(NativeMockState::new(CLAUDE_CLIENT_ID)));
    let grant_digest = native_state.lock().unwrap().grant.fingerprint().unwrap();
    let (native_url, native_server) = spawn_native_mock(native_state.clone()).await;

    let jwks_client = Arc::new(
        CachedJwksClient::new_for_loopback_test(
            &jwks_url,
            Duration::from_secs(300),
            Duration::from_secs(10),
        )
        .unwrap(),
    );
    let directory =
        SubjectDirectory::from_json_bytes(&subject_directory_bytes(CLAUDE_CLIENT_ID)).unwrap();
    let host_cfg = OAuthHostConfig::new(
        RESOURCE,
        ISSUER,
        vec!["https://claude.ai".into()],
        OAuthBackend::LiveJwks {
            client: jwks_client,
            allowed_algorithms: vec![Algorithm::RS256],
        },
        directory,
        intake_principal(&native_url, 1),
    )
    .unwrap();
    // Default posture must be disabled until explicitly opted in.
    assert!(!host_cfg.is_enabled());
    let origin_strs = host_cfg.origin_strs();
    let disabled_ep = host_cfg.as_endpoint(&origin_strs);
    let disabled_meta = protected_resource_metadata(
        Request::builder()
            .method(Method::GET)
            .uri(METADATA_PATH)
            .body(Body::empty())
            .unwrap(),
        &disabled_ep,
    );
    assert_eq!(disabled_meta.status(), StatusCode::NOT_FOUND);
    assert_eq!(disabled_meta.headers()[header::CACHE_CONTROL], "no-store");

    let host_cfg = host_cfg.with_enabled(true);
    let origin_strs = host_cfg.origin_strs();
    let ep = host_cfg.as_endpoint(&origin_strs);
    let verifier = host_cfg.build_verifier().unwrap().with_clock(|| NOW_UNIX);
    let host = host_cfg.build_native_host().unwrap();

    // 1. Unauthenticated POST -> 401 with exact RFC 9728 WWW-Authenticate + Cache-Control: no-store
    let mut unauth_req = mcp_post_request(
        None,
        None,
        json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{
            "protocolVersion":"2025-11-25",
            "capabilities":{},
            "clientInfo":{"name":"claude-remote-mcp","version":"1.0"}
        }})
        .to_string(),
    );
    unauth_req.headers_mut().insert(
        header::COOKIE,
        HeaderValue::from_static("wos-session=must-be-ignored"),
    );
    let resp = handle_native_delegated(unauth_req, &ep, &verifier, &host).await;
    let (status, headers, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(bytes.is_empty());
    assert_eq!(
        headers[header::WWW_AUTHENTICATE].to_str().unwrap(),
        format!(r#"Bearer resource_metadata="{METADATA_URL}", scope="{REQUIRED_SCOPE}""#)
    );

    // 2. GET /.well-known/oauth-protected-resource<path> -> 200 with exact RFC 9728 metadata
    let meta_req = Request::builder()
        .method(Method::GET)
        .uri(METADATA_PATH)
        .body(Body::empty())
        .unwrap();
    let resp = protected_resource_metadata(meta_req, &ep);
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let meta_json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        meta_json,
        json!({
            "resource": RESOURCE,
            "authorization_servers": [ISSUER],
            "scopes_supported": [REQUIRED_SCOPE],
            "bearer_methods_supported": ["header"]
        })
    );

    let jwt = key_v1.sign_access_token(&json!({
        "iss": ISSUER,
        "aud": RESOURCE,
        "sub": EXTERNAL_SUB,
        "client_id": CLAUDE_CLIENT_ID,
        "scope": REQUIRED_SCOPE,
        "exp": NOW_UNIX + 600,
        "iat": NOW_UNIX - 30,
        "nbf": NOW_UNIX - 30,
        "grant_revision": 1
    }));

    // 3. Authenticated initialize (2025-11-25)
    let init_req = mcp_post_request(
        Some(&jwt),
        None,
        json!({
            "jsonrpc": "2.0",
            "id": "claude-init",
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "claude-remote-mcp", "version": "1.0.0" }
            }
        })
        .to_string(),
    );
    let resp = handle_native_delegated(init_req, &ep, &verifier, &host).await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let init_json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(init_json["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(
        init_json["result"]["capabilities"],
        json!({"tools": {"listChanged": false}})
    );

    // 4. Authenticated notifications/initialized -> 202 Accepted empty body
    let ready_req = mcp_post_request(
        Some(&jwt),
        Some("2025-11-25"),
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
    );
    let resp = handle_native_delegated(ready_req, &ep, &verifier, &host).await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(bytes.is_empty());

    // 5. Authenticated ping -> 200 {}
    let ping_req = mcp_post_request(
        Some(&jwt),
        Some("2025-11-25"),
        r#"{"jsonrpc":"2.0","id":"claude-ping","method":"ping"}"#,
    );
    let resp = handle_native_delegated(ping_req, &ep, &verifier, &host).await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let ping_json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        ping_json,
        json!({"jsonrpc": "2.0", "id": "claude-ping", "result": {}})
    );

    // 6. Authenticated tools/list -> exact public-tool-v1.json parity
    let list_req = mcp_post_request(
        Some(&jwt),
        Some("2025-11-25"),
        r#"{"jsonrpc":"2.0","id":"claude-list","method":"tools/list"}"#,
    );
    let resp = handle_native_delegated(list_req, &ep, &verifier, &host).await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let list_json: Value = serde_json::from_slice(&bytes).unwrap();
    let expected_tool: Value = serde_json::from_str(include_str!("public-tool-v1.json")).unwrap();
    assert_eq!(list_json["result"]["tools"], json!([expected_tool]));

    // 7. Authenticated tools/call + identical replay -> exact fixed acknowledgement
    let expected_ack =
        json!({"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]});
    for rpc_id in [json!("claude-call-1"), json!("claude-call-retry")] {
        let req = mcp_post_request(
            Some(&jwt),
            Some("2025-11-25"),
            call_payload(rpc_id.clone()).to_string(),
        );
        let resp = handle_native_delegated(req, &ep, &verifier, &host).await;
        let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let body_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            body_json,
            json!({"jsonrpc": "2.0", "id": rpc_id, "result": expected_ack})
        );
    }
    assert_eq!(native_state.lock().unwrap().submitted.len(), 1);

    // 8. Conflicting replay (same requestId, swapped block order) -> -32602 Request ID conflict
    let mut conflicting = call_payload(json!("claude-conflict"));
    conflicting["params"]["arguments"]["proposal"]["blocks"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    let resp = handle_native_delegated(
        mcp_post_request(Some(&jwt), Some("2025-11-25"), conflicting.to_string()),
        &ep,
        &verifier,
        &host,
    )
    .await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let conflict_json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        conflict_json,
        json!({"jsonrpc": "2.0", "id": "claude-conflict", "error": {"code": -32602, "message": "Request ID conflict"}})
    );

    // 9. Post-revocation: tools/list and tools/call both return 403 immediately
    let submits_before_revoke = native_state.lock().unwrap().submit_calls;
    native_state.lock().unwrap().grant.revoked = true;
    for body in [
        r#"{"jsonrpc":"2.0","id":"after-revoke-list","method":"tools/list"}"#.to_owned(),
        call_payload(json!("after-revoke-call")).to_string(),
    ] {
        let resp = handle_native_delegated(
            mcp_post_request(Some(&jwt), Some("2025-11-25"), body),
            &ep,
            &verifier,
            &host,
        )
        .await;
        let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(bytes.is_empty());
    }
    assert_eq!(
        native_state.lock().unwrap().submit_calls,
        submits_before_revoke
    );
    // Live JWKS cached key served all requests with only 1 HTTP fetch.
    assert_eq!(jwks_state.fetches(), 1);

    jwks_server.abort();
    native_server.abort();
}

#[tokio::test]
async fn chatgpt_mcp_connector_conformance() {
    let introspect_scope = Arc::new(Mutex::new(format!("openid {REQUIRED_SCOPE}")));
    let scope_state = introspect_scope.clone();
    let oauth_app = Router::new()
        .route(
            "/oauth/introspect",
            post(
                |headers: HeaderMap, State(scope): State<Arc<Mutex<String>>>, body: String| async move {
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    assert!(auth.starts_with("Basic "));
                    assert!(body.contains("token_type_hint=access_token"));
                    let current_scope = scope.lock().unwrap().clone();
                    (
                        StatusCode::OK,
                        Json(json!({
                            "active": true,
                            "iss": ISSUER,
                            "aud": [RESOURCE],
                            "sub": EXTERNAL_SUB,
                            "client_id": CHATGPT_CLIENT_ID,
                            "scope": current_scope,
                            "exp": NOW_UNIX + 600,
                            "iat": NOW_UNIX - 60,
                            "nbf": NOW_UNIX - 30,
                            "token_type": "Bearer",
                            "grant_revision": 1
                        })),
                    )
                        .into_response()
                },
            ),
        )
        .with_state(scope_state);

    let oauth_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let oauth_addr = oauth_listener.local_addr().unwrap();
    let oauth_server =
        tokio::spawn(async move { axum::serve(oauth_listener, oauth_app).await.unwrap() });

    let native_state = Arc::new(Mutex::new(NativeMockState::new(CHATGPT_CLIENT_ID)));
    let grant_digest = native_state.lock().unwrap().grant.fingerprint().unwrap();
    let (native_url, native_server) = spawn_native_mock(native_state.clone()).await;

    let introspect_cfg = IntrospectionConfig::new_for_loopback_test(
        &format!("http://{oauth_addr}/oauth/introspect"),
        IntrospectionAuth::ClientSecretBasic {
            client_id: "lumiere-chatgpt-mcp-rs".into(),
            client_secret: INTROSPECT_SECRET.into(),
        },
    )
    .unwrap();
    let directory =
        SubjectDirectory::from_json_bytes(&subject_directory_bytes(CHATGPT_CLIENT_ID)).unwrap();
    let host_cfg = OAuthHostConfig::new(
        RESOURCE,
        ISSUER,
        vec!["https://chatgpt.com".into()],
        OAuthBackend::Introspection(introspect_cfg),
        directory,
        intake_principal(&native_url, 1),
    )
    .unwrap()
    .with_enabled(true);

    let origin_strs = host_cfg.origin_strs();
    let ep = host_cfg.as_endpoint(&origin_strs);
    let verifier = host_cfg.build_verifier().unwrap().with_clock(|| NOW_UNIX);
    let host = host_cfg.build_native_host().unwrap();

    // 1. GET and DELETE on Streamable HTTP resource -> 405 Allow: POST
    for method in [Method::GET, Method::DELETE] {
        let req = Request::builder()
            .method(method)
            .uri(RESOURCE_PATH)
            .header(header::AUTHORIZATION, "Bearer chatgpt-opaque-token")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .body(Body::empty())
            .unwrap();
        let resp = handle_native_delegated(req, &ep, &verifier, &host).await;
        let (status, headers, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(headers[header::ALLOW], "POST");
        assert!(bytes.is_empty());
    }

    // 2. Accept without text/event-stream -> 406 Not Acceptable
    let bad_accept = Request::builder()
        .method(Method::POST)
        .uri(RESOURCE_PATH)
        .header(header::AUTHORIZATION, "Bearer chatgpt-opaque-token")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .body(Body::from(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"chatgpt","version":"1"}}}"#,
        ))
        .unwrap();
    let resp = handle_native_delegated(bad_accept, &ep, &verifier, &host).await;
    let (status, _, _) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::NOT_ACCEPTABLE);

    // 3. initialize version negotiation from both older and newer versions -> 2025-11-25
    for client_version in ["2025-06-18", "2026-04-01"] {
        let init_req = mcp_post_request(
            Some("chatgpt-opaque-token"),
            None,
            json!({
                "jsonrpc": "2.0",
                "id": format!("init-{client_version}"),
                "method": "initialize",
                "params": {
                    "protocolVersion": client_version,
                    "capabilities": {},
                    "clientInfo": { "name": "openai-mcp-connector", "version": "2.0" }
                }
            })
            .to_string(),
        );
        let resp = handle_native_delegated(init_req, &ep, &verifier, &host).await;
        let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let init_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(init_json["result"]["protocolVersion"], "2025-11-25");
        assert_eq!(
            init_json["result"]["capabilities"],
            json!({"tools": {"listChanged": false}})
        );
    }

    // 4. notifications/initialized -> 202 Accepted
    let ready_req = mcp_post_request(
        Some("chatgpt-opaque-token"),
        Some("2025-11-25"),
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
    );
    let resp = handle_native_delegated(ready_req, &ep, &verifier, &host).await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(bytes.is_empty());

    // 5. resources/list & prompts/list -> 404 + JSON-RPC -32601 Method not found
    for unsupported in ["resources/list", "prompts/list"] {
        let req = mcp_post_request(
            Some("chatgpt-opaque-token"),
            Some("2025-11-25"),
            json!({"jsonrpc":"2.0","id":unsupported,"method":unsupported}).to_string(),
        );
        let resp = handle_native_delegated(req, &ep, &verifier, &host).await;
        let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let err_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(err_json["error"]["code"], -32601);
    }

    // 6. Insufficient scope token -> 403 with exact error="insufficient_scope"
    *introspect_scope.lock().unwrap() = "openid profile".into();
    let resp = handle_native_delegated(
        mcp_post_request(
            Some("chatgpt-under-scoped"),
            Some("2025-11-25"),
            call_payload(json!("under-scoped")).to_string(),
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    let (status, headers, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(bytes.is_empty());
    assert_eq!(
        headers[header::WWW_AUTHENTICATE].to_str().unwrap(),
        format!(
            r#"Bearer resource_metadata="{METADATA_URL}", scope="{REQUIRED_SCOPE}", error="insufficient_scope""#
        )
    );

    // 7. Restored scope tools/call -> exact fixed text, zero ERP/internal data leaked
    *introspect_scope.lock().unwrap() = format!("openid {REQUIRED_SCOPE}");
    let resp = handle_native_delegated(
        mcp_post_request(
            Some("chatgpt-opaque-token"),
            Some("2025-11-25"),
            call_payload(json!("chatgpt-call-1")).to_string(),
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    let (status, _, bytes) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    let reply: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        reply,
        json!({
            "jsonrpc": "2.0",
            "id": "chatgpt-call-1",
            "result": {
                "content": [
                    { "type": "text", "text": "Request received. Open Reports in Lumière." }
                ]
            }
        })
    );

    oauth_server.abort();
    native_server.abort();
}

#[tokio::test]
async fn live_jwks_key_rotation_anti_storm_and_asymmetric_filtering() {
    // 1. Production constructor enforces HTTPS & bounded TTL / min_refresh_interval
    assert_eq!(
        CachedJwksClient::new(
            "http://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidUrl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://user:pass@auth.example.com/.well-known/jwks.json",
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidUrl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json?v=1",
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidUrl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json#frag",
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidUrl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(0),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidTtl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(3_601),
            Duration::from_secs(10),
        )
        .unwrap_err(),
        JwksConfigError::InvalidTtl
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(60),
            Duration::from_secs(0),
        )
        .unwrap_err(),
        JwksConfigError::InvalidRefreshInterval
    );
    assert_eq!(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(60),
            Duration::from_secs(301),
        )
        .unwrap_err(),
        JwksConfigError::InvalidRefreshInterval
    );
    let prod_jwks = CachedJwksClient::new(
        "https://auth.example.com/.well-known/jwks.json",
        Duration::from_secs(60),
        Duration::from_secs(10),
    )
    .unwrap();
    assert_eq!(
        prod_jwks.jwks_url(),
        "https://auth.example.com/.well-known/jwks.json"
    );
    assert!(format!("{prod_jwks:?}").contains("CachedJwksClient"));

    // 2. Live loopback JWKS key rotation + anti-storm + symmetric `oct` rejection
    let key_v1 = RsaSigningMaterial::generate("key-v1");
    let key_v2 = RsaSigningMaterial::generate("key-v2");
    let jwks_state = JwksMockState::new(vec![key_v1.jwk_json.clone()]);
    let (jwks_url, jwks_server) = spawn_jwks_mock(jwks_state.clone()).await;

    let native_state = Arc::new(Mutex::new(NativeMockState::new(CLAUDE_CLIENT_ID)));
    let grant_digest = native_state.lock().unwrap().grant.fingerprint().unwrap();
    let (native_url, native_server) = spawn_native_mock(native_state.clone()).await;

    let clock = Arc::new(AtomicI64::new(NOW_UNIX));
    let clock_for_verifier = clock.clone();

    let jwks_client = Arc::new(
        CachedJwksClient::new_for_loopback_test(
            &jwks_url,
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap(),
    );
    let directory =
        SubjectDirectory::from_json_bytes(&subject_directory_bytes(CLAUDE_CLIENT_ID)).unwrap();
    let host_cfg = OAuthHostConfig::new(
        RESOURCE,
        ISSUER,
        vec![],
        OAuthBackend::LiveJwks {
            client: jwks_client.clone(),
            allowed_algorithms: vec![Algorithm::RS256],
        },
        directory,
        intake_principal(&native_url, 1),
    )
    .unwrap()
    .with_enabled(true);
    let origin_strs = host_cfg.origin_strs();
    let ep = host_cfg.as_endpoint(&origin_strs);
    let verifier = host_cfg
        .build_verifier()
        .unwrap()
        .with_clock(move || clock_for_verifier.load(Ordering::SeqCst));
    let host = host_cfg.build_native_host().unwrap();

    let claims = json!({
        "iss": ISSUER,
        "aud": RESOURCE,
        "sub": EXTERNAL_SUB,
        "client_id": CLAUDE_CLIENT_ID,
        "scope": REQUIRED_SCOPE,
        "exp": NOW_UNIX + 3_600,
        "iat": NOW_UNIX - 10,
        "nbf": NOW_UNIX - 10,
        "grant_revision": 1
    });
    let jwt_v1 = key_v1.sign_access_token(&claims);
    let jwt_v2 = key_v2.sign_access_token(&claims);

    // Initial key-v1 passes and populates cache (fetch #1)
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v1),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(jwks_state.fetches(), 1);

    // Rotate loopback JWKS to key-v2 only (retiring key-v1)
    jwks_state.set_keys(vec![key_v2.jwk_json.clone()]);

    // Within cooldown (NOW_UNIX + 5 < NOW_UNIX + 10): key-v2 does not trigger refresh yet
    clock.store(NOW_UNIX + 5, Ordering::SeqCst);
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v2),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(jwks_state.fetches(), 1);

    // After cooldown (NOW_UNIX + 10): key-v2 triggers single refresh (fetch #2) and succeeds
    clock.store(NOW_UNIX + 10, Ordering::SeqCst);
    native_state.lock().unwrap().now_unix = NOW_UNIX + 10;
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v2),
            Some("2025-11-25"),
            call_payload(json!("v2-call")).to_string(),
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    let (status, _, _) = assert_private_no_store_response(resp, &grant_digest).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(jwks_state.fetches(), 2);

    // Retired key-v1 is immediately rejected
    clock.store(NOW_UNIX + 11, Ordering::SeqCst);
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v1),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":3,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(jwks_state.fetches(), 2);

    // Unknown kid flood within cooldown must NOT flood the JWKS endpoint
    for idx in 0..8 {
        clock.store(NOW_UNIX + 12 + (idx % 5), Ordering::SeqCst);
        let mut evil_header = Header::new(Algorithm::RS256);
        evil_header.typ = Some("at+jwt".into());
        evil_header.kid = Some(format!("key-evil-{idx}"));
        let evil_jwt = jsonwebtoken::encode(&evil_header, &claims, &key_v2.encoding_key).unwrap();
        let resp = handle_native_delegated(
            mcp_post_request(
                Some(&evil_jwt),
                Some("2025-11-25"),
                r#"{"jsonrpc":"2.0","id":4,"method":"ping"}"#,
            ),
            &ep,
            &verifier,
            &host,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }
    assert_eq!(jwks_state.fetches(), 2);

    // Even after cooldown, retired key-v1 triggers at most one refresh (fetch #3) and stays rejected
    clock.store(NOW_UNIX + 25, Ordering::SeqCst);
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v1),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":5,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(jwks_state.fetches(), 3);

    // Inject symmetric `oct` JWK alongside key-v2 -> must be filtered out even after refresh
    let oct_secret = b"0123456789abcdef0123456789abcdef";
    let oct_jwk = json!({
        "kty": "oct",
        "alg": "HS256",
        "kid": "key-oct-evil",
        "k": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(oct_secret)
    });
    jwks_state.set_keys(vec![key_v2.jwk_json.clone(), oct_jwk]);
    clock.store(NOW_UNIX + 40, Ordering::SeqCst);
    native_state.lock().unwrap().now_unix = NOW_UNIX + 40;

    // Direct lookup of symmetric `oct` key returns None after refresh (fetch #4)
    assert!(jwks_client
        .resolve_key("key-oct-evil", NOW_UNIX + 40)
        .await
        .is_none());
    assert_eq!(jwks_state.fetches(), 4);

    // HS256 JWT targeting the injected `oct` key is rejected
    let mut hs_header = Header::new(Algorithm::HS256);
    hs_header.typ = Some("at+jwt".into());
    hs_header.kid = Some("key-oct-evil".into());
    let hs_jwt =
        jsonwebtoken::encode(&hs_header, &claims, &EncodingKey::from_secret(oct_secret)).unwrap();
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&hs_jwt),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":6,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // RS256 JWT claiming the filtered `oct` kid is also rejected
    let mut rs_oct_header = Header::new(Algorithm::RS256);
    rs_oct_header.typ = Some("at+jwt".into());
    rs_oct_header.kid = Some("key-oct-evil".into());
    let rs_oct_jwt = jsonwebtoken::encode(&rs_oct_header, &claims, &key_v2.encoding_key).unwrap();
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&rs_oct_jwt),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":"6b","method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // Asymmetric key-v2 remains cached and usable (still fetch #4)
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v2),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":7,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(jwks_state.fetches(), 4);

    // Cache TTL expiry forces refresh (NOW_UNIX + 40 + 60 = NOW_UNIX + 100)
    jwks_state.set_keys(vec![]);
    clock.store(NOW_UNIX + 105, Ordering::SeqCst);
    native_state.lock().unwrap().now_unix = NOW_UNIX + 105;
    let resp = handle_native_delegated(
        mcp_post_request(
            Some(&jwt_v2),
            Some("2025-11-25"),
            r#"{"jsonrpc":"2.0","id":8,"method":"ping"}"#,
        ),
        &ep,
        &verifier,
        &host,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(jwks_state.fetches(), 5);

    // 3. Hardened JWKS transport: rejects redirect (never follows), text/plain, and > 64 KiB body
    for (mode, step_secs) in [
        (JwksServerMode::Redirect, 120),
        (JwksServerMode::PlainText, 135),
        (JwksServerMode::Oversized, 150),
    ] {
        jwks_state.set_mode(mode);
        assert!(jwks_client
            .resolve_key("key-v2", NOW_UNIX + step_secs)
            .await
            .is_none());
    }
    assert_eq!(jwks_state.redirect_hits.load(Ordering::SeqCst), 0);

    jwks_server.abort();
    native_server.abort();
}

#[tokio::test]
async fn subject_directory_and_oauth_host_config_fail_closed_validation() {
    // 1. Valid directory loads, maps cleanly, and redacts Debug output
    let valid_bytes = subject_directory_bytes(CLAUDE_CLIENT_ID);
    let dir = SubjectDirectory::from_json_bytes(&valid_bytes).unwrap();
    assert_eq!(dir.len(), 1);
    let mapped = dir
        .map_subject(ISSUER, EXTERNAL_SUB, CLAUDE_CLIENT_ID)
        .await
        .unwrap();
    assert_eq!(mapped.organization_id, 1);
    assert_eq!(mapped.company_id, 1);
    assert_eq!(mapped.actor_identity, actor_hex());
    let debug_text = format!("{dir:?}");
    assert!(!debug_text.contains(EXTERNAL_SUB));
    assert!(!debug_text.contains(&actor_hex()));

    // 2. Duplicate (issuer, externalSubject, clientId) fails closed at load time
    let duplicate_json = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "entries": [
            {
                "issuer": ISSUER,
                "externalSubject": EXTERNAL_SUB,
                "clientId": CLAUDE_CLIENT_ID,
                "organizationId": 1,
                "companyId": 1,
                "endpointId": ENDPOINT_ID,
                "actorIdentity": actor_hex()
            },
            {
                "issuer": ISSUER,
                "externalSubject": EXTERNAL_SUB,
                "clientId": CLAUDE_CLIENT_ID,
                "organizationId": 1,
                "companyId": 2,
                "endpointId": ENDPOINT_ID,
                "actorIdentity": actor_hex()
            }
        ]
    }))
    .unwrap();
    assert_eq!(
        SubjectDirectory::from_json_bytes(&duplicate_json).unwrap_err(),
        OAuthConfigError::DuplicateSubjectMapping
    );

    // 3. Invalid entry field matrix
    let invalid_entry_cases: Vec<Value> = vec![
        // Non-HTTPS issuer
        json!({
            "issuer": "http://auth.example.com",
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex()
        }),
        // Non-canonical actor identity (uppercase hex)
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": "A".repeat(64)
        }),
        // All-zero actor identity
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": "0".repeat(64)
        }),
        // Zero organizationId
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 0,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex()
        }),
        // Zero companyId
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 0,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex()
        }),
        // Wildcard externalSubject
        json!({
            "issuer": ISSUER,
            "externalSubject": "user-*",
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex()
        }),
        // Wildcard clientId
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": "*",
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex()
        }),
        // Zero expectedGrantRevision
        json!({
            "issuer": ISSUER,
            "externalSubject": EXTERNAL_SUB,
            "clientId": CLAUDE_CLIENT_ID,
            "organizationId": 1,
            "companyId": 1,
            "endpointId": ENDPOINT_ID,
            "actorIdentity": actor_hex(),
            "expectedGrantRevision": 0
        }),
    ];
    for entry in invalid_entry_cases {
        let payload = serde_json::to_vec(&json!({
            "schemaVersion": 1,
            "entries": [entry]
        }))
        .unwrap();
        assert_eq!(
            SubjectDirectory::from_json_bytes(&payload).unwrap_err(),
            OAuthConfigError::InvalidSubjectMapping
        );
    }

    // 4. Schema, unknown fields, empty, and oversized (> 256 KiB) JSON fail closed
    assert_eq!(
        SubjectDirectory::from_json_bytes(b"").unwrap_err(),
        OAuthConfigError::InvalidSubjectDirectory
    );
    let unknown_field = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "unexpected": true,
        "entries": []
    }))
    .unwrap();
    assert_eq!(
        SubjectDirectory::from_json_bytes(&unknown_field).unwrap_err(),
        OAuthConfigError::InvalidSubjectDirectory
    );
    let wrong_version = serde_json::to_vec(&json!({
        "schemaVersion": 2,
        "entries": []
    }))
    .unwrap();
    assert_eq!(
        SubjectDirectory::from_json_bytes(&wrong_version).unwrap_err(),
        OAuthConfigError::InvalidSubjectDirectory
    );
    let oversized = format!(
        r#"{{"schemaVersion":1,"entries":[]}}{}"#,
        " ".repeat(256 * 1024 + 1)
    );
    assert_eq!(
        SubjectDirectory::from_json_bytes(oversized.as_bytes()).unwrap_err(),
        OAuthConfigError::InvalidSubjectDirectory
    );

    // 5. OAuthHostConfig cohesion validation
    let jwks = Arc::new(
        CachedJwksClient::new(
            "https://auth.example.com/.well-known/jwks.json",
            Duration::from_secs(60),
            Duration::from_secs(10),
        )
        .unwrap(),
    );
    let valid_backend = OAuthBackend::LiveJwks {
        client: jwks.clone(),
        allowed_algorithms: vec![Algorithm::RS256, Algorithm::ES256],
    };
    let principal = intake_principal("https://stdb.internal.example", 1);

    // Empty subject directory rejected
    let empty_dir =
        SubjectDirectory::from_json_bytes(br#"{"schemaVersion":1,"entries":[]}"#).unwrap();
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            ISSUER,
            vec![],
            valid_backend.clone(),
            empty_dir,
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::EmptySubjectDirectory
    );

    // Issuer mismatch rejected
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            "https://other-issuer.example.com",
            vec![],
            valid_backend.clone(),
            dir.clone(),
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::IssuerMismatch
    );

    // Organization mismatch vs IntakePrincipal rejected
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            ISSUER,
            vec![],
            valid_backend.clone(),
            dir.clone(),
            intake_principal("https://stdb.internal.example", 99),
        )
        .unwrap_err(),
        OAuthConfigError::OrganizationMismatch
    );

    // Non-HTTPS resource / issuer rejected
    assert_eq!(
        OAuthHostConfig::new(
            "http://mcp.lumiere.example/v1/mcp",
            ISSUER,
            vec![],
            valid_backend.clone(),
            dir.clone(),
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::InvalidUrl
    );

    // Path-bearing or duplicate origin rejected
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            ISSUER,
            vec!["https://claude.ai/chat".into()],
            valid_backend.clone(),
            dir.clone(),
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::InvalidOrigin
    );
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            ISSUER,
            vec!["https://claude.ai".into(), "https://claude.ai".into()],
            valid_backend.clone(),
            dir.clone(),
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::InvalidOrigin
    );

    // Symmetric algorithm in LiveJwks rejected
    assert_eq!(
        OAuthHostConfig::new(
            RESOURCE,
            ISSUER,
            vec![],
            OAuthBackend::LiveJwks {
                client: jwks,
                allowed_algorithms: vec![Algorithm::HS256],
            },
            dir.clone(),
            principal.clone(),
        )
        .unwrap_err(),
        OAuthConfigError::UnsupportedAlgorithm
    );

    // Direct validate_cohesion and clock skew bounds + redacted Debug
    let cfg = OAuthHostConfig::new(
        RESOURCE,
        ISSUER,
        vec!["https://claude.ai".into()],
        valid_backend.clone(),
        dir.clone(),
        principal.clone(),
    )
    .unwrap();
    assert!(!cfg.is_enabled());
    let cfg_debug = format!("{cfg:?}");
    assert!(!cfg_debug.contains(INTAKE_TOKEN));
    assert!(!cfg_debug.contains(EXTERNAL_SUB));
    assert_eq!(
        cfg.with_clock_skew_secs(31).unwrap_err(),
        OAuthConfigError::InvalidClockSkew
    );
    let ep = Endpoint {
        enabled: false,
        resource: RESOURCE,
        issuer: ISSUER,
        origins: &["https://claude.ai"],
    };
    assert!(OAuthHostConfig::validate_cohesion(&ep, &valid_backend, &dir, &principal).is_ok());
}
