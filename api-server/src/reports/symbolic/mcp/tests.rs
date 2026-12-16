//! Exercise the full HTTP boundary without mounting a route or reading ERP data.
use std::sync::{Arc, Mutex};

use axum::body::Body;
use lumiere_policy_core::tenant_privacy::{
    recipient::{RecipientProfile, VerifiedEndpoint},
    PrivacyPolicyDocument, ProtectedOperation,
};
use serde_json::{json, Value};

use super::*;
use crate::reports::symbolic::{
    fixtures::PROPOSAL,
    lifecycle::{PendingOwner, PendingProposal, ProposalService, Write},
};

const TOOL: &str = "lumiere_propose_expense_review";
const ID: &str = "31fd988c-312f-42f6-818a-ad8dc321bbd0";

fn request(body: impl Into<Body>) -> Request {
    Request::builder()
        .method("POST")
        .uri("/mcp")
        .header(header::AUTHORIZATION, "Bearer synthetic")
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("mcp-protocol-version", "2025-11-25")
        .body(body.into())
        .unwrap()
}

fn call() -> Value {
    let proposal: Value = serde_json::from_slice(PROPOSAL).unwrap();
    json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":TOOL,"arguments":{"requestId":ID,"proposal":proposal}}})
}

struct Client {
    endpoint: Endpoint<'static>,
    token: VerifiedToken,
    grant: RecipientGrant,
    live: RecipientScope,
    policy: PrivacyPolicyDocument,
    unavailable: bool,
    revoke_at_commit: bool,
    accepted: Arc<Mutex<Vec<PendingProposal>>>,
}

impl Client {
    fn new() -> Self {
        let endpoint = Endpoint {
            enabled: true,
            resource: "https://mcp.test/mcp",
            issuer: "https://id.test",
            origins: &["https://trusted.test"],
        };
        let live = RecipientScope {
            organization_id: 7,
            company_id: 42,
            actor_identity: "a".repeat(64),
            role_ids: [2].into(),
            issuer: endpoint.issuer.into(),
            audience: endpoint.resource.into(),
            client_id: "client".into(),
            subject: "subject-1".into(),
            endpoint_id: "endpoint-v1".into(),
            placement_generation: 1,
            authorization_revision: 1,
            privacy_revision: 1,
            grant_revision: 1,
        };
        Self {
            endpoint,
            token: VerifiedToken {
                delegation: live.clone(),
                expires_at_unix: 200,
                scope: REQUIRED_SCOPE.into(),
            },
            grant: RecipientGrant {
                scope: live.clone(),
                operation: ProtectedOperation::ExpensePostingReviewV1,
                profile: RecipientProfile::MonthlyExpenseReviewV1,
                expires_at_unix: 200,
                revoked: false,
            },
            live,
            policy: PrivacyPolicyDocument {
                revision: 1,
                ..Default::default()
            },
            unavailable: false,
            revoke_at_commit: false,
            accepted: Arc::default(),
        }
    }

    fn current(&self) -> RecipientContext<'_> {
        RecipientContext {
            scope: &self.live,
            policy: &self.policy,
            now_unix: 100,
            active_human_member: true,
            proposal_enabled: true,
            may_author: true,
            endpoint: Some(VerifiedEndpoint {
                endpoint_id: "endpoint-v1",
                valid_until_unix: 200,
                zero_retention: false,
            }),
        }
    }

    async fn send(&self, req: Request) -> Response {
        let response = handle(
            req,
            &self.endpoint,
            self,
            &self.grant,
            &self.current(),
            &ProposalService(self),
        )
        .await;
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        response
    }

    async fn rpc(&self, body: Value) -> Value {
        let response = self.send(request(body.to_string())).await;
        assert_eq!(response.status(), StatusCode::OK);
        read_json(response).await
    }
}

async fn read_json(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), MAX_RPC_BYTES).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

impl TokenVerifier for Client {
    async fn verify(&self, bearer: &str) -> Option<VerifiedToken> {
        (bearer == "synthetic").then(|| self.token.clone())
    }
}

// The mutex stands in for a test-only transaction around the real S4 decision.
impl PendingOwner for &Client {
    async fn commit(
        &self,
        grant: &RecipientGrant,
        pending: PendingProposal,
    ) -> Result<(), IntakeError> {
        let mut accepted = self.accepted.lock().unwrap();
        let prior = accepted
            .iter()
            .find(|p| p.request_key == pending.request_key);
        let mut grant = grant.clone();
        grant.revoked |= self.revoke_at_commit;
        match pending.decide(&grant, &self.current(), prior)? {
            _ if self.unavailable => return Err(IntakeError::Unavailable),
            Write::Insert => accepted.push(pending),
            Write::Replay => {}
        }
        Ok(())
    }
}

#[tokio::test]
async fn initialize_and_discover_only_the_static_write_contract() {
    let client = Client::new();
    let mut init = request(
        json!({"jsonrpc":"2.0","method":"initialize","id":0,"params":{
            "protocolVersion":"2025-06-18","capabilities":{"sampling":{}},
            "clientInfo":{"name":"synthetic","version":"1"},"_meta":{}
        }})
        .to_string(),
    );
    init.headers_mut().remove("mcp-protocol-version");
    init.headers_mut().insert(
        header::ORIGIN,
        HeaderValue::from_static("https://trusted.test"),
    );
    let result = read_json(client.send(init).await).await;
    assert_eq!(result["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(
        result["result"]["capabilities"],
        json!({"tools":{"listChanged":false}})
    );
    let ready = client
        .send(request(
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        ))
        .await;
    assert_eq!(ready.status(), StatusCode::ACCEPTED);
    assert!(to_bytes(ready.into_body(), 1).await.unwrap().is_empty());
    let ping = client
        .rpc(json!({"jsonrpc":"2.0","id":"p","method":"ping"}))
        .await;
    assert_eq!(ping, json!({"jsonrpc":"2.0","id":"p","result":{}}));
    let list = client
        .rpc(json!({"jsonrpc":"2.0","method":"tools/list","id":1}))
        .await;
    let tools = list["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0]["name"], TOOL);
    assert_eq!(tools[0]["annotations"]["readOnlyHint"], false);
    let schema = &tools[0]["inputSchema"]["properties"]["proposal"]["properties"];
    let proposal: Value = serde_json::from_slice(PROPOSAL).unwrap();
    assert_eq!(schema["design"]["const"], proposal["design"]);
    assert_eq!(schema["schemaVersion"]["const"], proposal["schemaVersion"]);
    assert_eq!(schema["blocks"]["items"]["enum"], proposal["blocks"]);
    assert!(client.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn fixed_receipt_only_after_successful_handoff_and_reauthorization() {
    let mut client = Client::new();
    let mut body = call();
    let ack =
        json!({"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]});
    for id in [json!(1), json!("retry")] {
        body["id"] = id.clone();
        assert_eq!(
            client.rpc(body.clone()).await,
            json!({"jsonrpc":"2.0","id":id,"result":ack})
        );
    }
    body["params"]["arguments"]["proposal"]["blocks"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    assert_eq!(client.rpc(body).await["error"]["code"], -32602);
    client.grant.revoked = true;
    assert_eq!(
        client.send(request(call().to_string())).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(client.accepted.lock().unwrap().len(), 1);

    let mut other = Client::new();
    other.unavailable = true;
    let error = other.rpc(call()).await;
    assert!(error.get("result").is_none());
    assert_eq!(error["error"]["code"], -32603);
    other.unavailable = false;
    other.revoke_at_commit = true;
    assert_eq!(
        other.send(request(call().to_string())).await.status(),
        StatusCode::FORBIDDEN
    );
    assert!(other.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn idempotency_is_scoped_to_the_verified_client_and_rechecked_on_replay() {
    let first = Client::new();
    let mut second = Client::new();
    second.live.client_id = "second".into();
    second.token.delegation = second.live.clone();
    second.grant.scope = second.live.clone();
    second.accepted = first.accepted.clone();
    let first_ack = first.rpc(call()).await;
    assert!(first_ack.get("result").is_some());
    assert_eq!(second.rpc(call()).await, first_ack);
    assert_eq!(first.accepted.lock().unwrap().len(), 2);

    second.revoke_at_commit = true;
    assert_eq!(
        second.send(request(call().to_string())).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(first.rpc(call()).await, first_ack);
    assert_eq!(first.accepted.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_valid_replacement_grant_cannot_commit_or_replay_an_older_proposal() {
    let original = Client::new();
    assert!(original.rpc(call()).await.get("result").is_some());
    let inbox = original.accepted.lock().unwrap();
    let pending = &inbox[0];
    let mut replacement = Client::new();
    replacement.live.grant_revision += 1;
    replacement.grant.scope = replacement.live.clone();
    let current = replacement.current();
    assert!(authorize_proposal(&replacement.grant, &current).is_ok());
    for existing in [None, Some(pending)] {
        assert!(matches!(
            pending.decide(&replacement.grant, &current, existing),
            Err(IntakeError::Denied)
        ));
    }
}

#[tokio::test]
async fn no_normalization_of_duplicate_keys_invalid_values_or_oversize_proposals() {
    let client = Client::new();
    let body = call().to_string();
    for invalid in [
        body.replace(
            r#""schemaVersion":1"#,
            r#""schemaVersion":1,"schemaVersion":1"#,
        ),
        body.replace(r#""requestId":"#, r#""requestId":"extra","requestId":"#),
        body.replace(
            r#""schemaVersion":"#,
            &format!(r#""schemaVersion":{}"#, " ".repeat(16384)),
        ),
        body.replace("no_missing_posting", "private-value"),
        body.replace(TOOL, "get_expense_report"),
        body.replace(ID, "unguessable"),
        body.replace(ID, &ID.to_uppercase()),
        body.replace(r#""proposal":"#, r#""company":42,"proposal":"#),
        body.replace(r#""arguments":"#, r#""token":"client","arguments":"#),
    ] {
        assert_ne!(body, invalid);
        let reply = read_json(client.send(request(invalid)).await).await;
        assert_eq!(
            reply,
            json!({"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Invalid params"}})
        );
    }
    assert_eq!(
        client
            .send(request(" ".repeat(MAX_RPC_BYTES + 1)))
            .await
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert!(client.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn bad_envelopes_notifications_and_unpublished_operations_cannot_persist() {
    let client = Client::new();
    for invalid in [
        "[]".into(),
        "{".into(),
        call().to_string().replace(r#""id":1"#, r#""id":null"#),
        call().to_string().replace(r#""id":1"#, r#""id":1,"id":2"#),
        call().to_string().replace(r#""id":1,"#, ""),
        call().to_string().replace("2.0", "1.0"),
    ] {
        assert_eq!(
            client.send(request(invalid)).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let unknown = client
        .send(request(
            r#"{"jsonrpc":"2.0","id":1,"method":"resources/list"}"#,
        ))
        .await;
    assert_eq!(read_json(unknown).await["error"]["code"], -32601);
    let invalid = client
        .rpc(json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":null}))
        .await;
    assert_eq!(invalid["error"]["code"], -32602);
    assert!(client.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn public_resource_metadata_advertises_only_the_proposal_issuer_and_scope() {
    let mut client = Client::new();
    let metadata = || {
        Request::builder()
            .uri("/.well-known/oauth-protected-resource/mcp")
            .body(Body::empty())
            .unwrap()
    };
    let response = protected_resource_metadata(metadata(), &client.endpoint);
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        read_json(response).await,
        json!({
            "resource":"https://mcp.test/mcp",
            "authorization_servers":["https://id.test"],
            "scopes_supported":["reports.expense.propose"],
            "bearer_methods_supported":["header"]
        })
    );
    client.endpoint.enabled = false;
    assert_eq!(
        protected_resource_metadata(metadata(), &client.endpoint).status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn http_transport_rejects_bad_origins_credentials_methods_and_negotiation() {
    let client = Client::new();
    let valid = || request(call().to_string());
    let mut missing = valid();
    missing.headers_mut().remove(header::AUTHORIZATION);
    missing.headers_mut().insert(
        header::COOKIE,
        HeaderValue::from_static("session=synthetic"),
    );
    let denied = client.send(missing).await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert!(denied.headers()[header::WWW_AUTHENTICATE]
        .to_str()
        .unwrap()
        .contains(
            r#"resource_metadata="https://mcp.test/.well-known/oauth-protected-resource/mcp""#
        ));
    let mut duplicate = valid();
    duplicate.headers_mut().append(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer synthetic"),
    );
    assert_eq!(
        client.send(duplicate).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let mut get = valid();
    *get.method_mut() = Method::GET;
    assert_eq!(
        client.send(get).await.status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
    for (header, value, status) in [
        ("authorization", "Bearer other", StatusCode::UNAUTHORIZED),
        ("origin", "https://evil.test", StatusCode::FORBIDDEN),
        (
            "content-type",
            "text/plain",
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
        ),
        (
            "accept",
            "application/json, text/event-stream;q=0",
            StatusCode::NOT_ACCEPTABLE,
        ),
        (
            "mcp-protocol-version",
            "2025-06-18",
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let mut req = valid();
        req.headers_mut()
            .insert(header, HeaderValue::from_static(value));
        assert_eq!(client.send(req).await.status(), status);
    }
    assert!(client.accepted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn discovery_and_calls_require_exact_oauth_and_live_authority() {
    use StatusCode as S;
    for (edit, expected) in [
        (
            (|c: &mut Client| c.endpoint.enabled = false) as fn(&mut Client),
            S::NOT_FOUND,
        ),
        (
            |c| c.endpoint.issuer = "https://other.test",
            S::UNAUTHORIZED,
        ),
        (
            |c| c.endpoint.resource = "https://other.test/mcp",
            S::UNAUTHORIZED,
        ),
        (|c| c.token.expires_at_unix = 100, S::UNAUTHORIZED),
        (
            |c| c.token.delegation.client_id = "other".into(),
            S::UNAUTHORIZED,
        ),
        (
            |c| c.token.scope = "reports.expense.propose.extra".into(),
            S::FORBIDDEN,
        ),
        (|c| c.live.grant_revision += 1, S::FORBIDDEN),
        (|c| c.live.company_id += 1, S::FORBIDDEN),
        (|c| c.grant.revoked = true, S::FORBIDDEN),
    ] {
        let mut client = Client::new();
        edit(&mut client);
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        for operation in [list, call()] {
            assert_eq!(
                client.send(request(operation.to_string())).await.status(),
                expected
            );
        }
        assert!(client.accepted.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn receipt_round_trips_through_the_native_manifest_without_observing_private_results() {
    use crate::reports::symbolic::{binding::bind, fixtures};
    use lumiere_policy_core::symbolic::ManifestV2;
    let client = Client::new();
    let mut proposal = call();
    proposal["params"]["arguments"]["proposal"]["blocks"]
        .as_array_mut()
        .unwrap()
        .rotate_right(1);
    let response = client.rpc(proposal).await;
    assert_eq!(
        response["result"],
        json!({"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]})
    );

    // A private owner would wait for confirmation before saving the revision.
    // Use the same release vector as the gateway and the native reducer here.
    let release_bytes =
        include_bytes!("../../../../../crates/policy-core/src/symbolic/expense-v2.json");
    let release = ManifestV2::parse(release_bytes).unwrap();
    let receipts = client.accepted.lock().unwrap();
    let pending = &receipts[0];
    let manifest = ManifestV2::new(
        "monthly-expense-review",
        1,
        &release.application_contract,
        &release.graph_hash,
        pending.design.clone(),
    )
    .unwrap();
    let canonical = manifest.canonical().unwrap();
    let pin = manifest.content_hash().unwrap();
    let resolve = |bytes: &[u8], hash: &str| {
        pending.resolve_layout(&client.grant, &client.current(), bytes, hash)
    };
    assert!(resolve(release_bytes, &release.content_hash().unwrap()).is_err());
    assert!(resolve(canonical.as_bytes(), &"a".repeat(64)).is_err());
    let design = resolve(canonical.as_bytes(), &pin).ok().unwrap();
    let before = fixtures::missing();
    let after = fixtures::complete();
    let private = bind(&design, &before).unwrap();
    assert!(private
        .summary()
        .starts_with("2 lines lack receipts. 2 expenses lack posting evidence."));
    assert!(bind(&design, &after)
        .unwrap()
        .summary()
        .starts_with("2 lines lack receipts. No posting evidence is missing."));
    for secret in [
        "192.13",
        "Europe/Paris",
        "2026-03",
        "2 lines lack receipts.",
    ] {
        assert!(!canonical.contains(secret));
        assert!(!response.to_string().contains(secret));
    }
}

mod delegated_oauth_and_native_tests {
    use std::collections::HashMap;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };

    use axum::{
        body::{to_bytes, Body},
        extract::State,
        http::{header, HeaderMap, HeaderValue, StatusCode},
        response::IntoResponse,
        routing::post,
        Json, Router,
    };
    use base64::Engine as _;
    use jsonwebtoken::{
        jwk::{AlgorithmParameters, CommonParameters, Jwk, JwkSet, PublicKeyUse, RSAKeyParameters},
        Algorithm, EncodingKey, Header,
    };
    use lumiere_policy_core::tenant_privacy::{
        recipient::{RecipientGrant, RecipientProfile, RecipientScope},
        ProtectedOperation,
    };
    use rsa::{pkcs8::EncodePrivateKey as _, traits::PublicKeyParts as _, RsaPrivateKey};
    use serde_json::{json, Value};

    use super::{call, MAX_RPC_BYTES, TOOL};
    use crate::reports::symbolic::{
        lifecycle::{ForbiddenTokens, IntakePrincipal, NativeIntakeHost},
        mcp::{
            handle_native_delegated,
            oauth::{
                DelegatedTokenVerifier, IntrospectionAuth, IntrospectionConfig, JwtConfig,
                MappedSubject, OAuthBackend, OAuthConfigError, OAuthRejection, OAuthTokenVerifier,
                StaticSubjectMapper,
            },
            Endpoint, TokenVerifier, REQUIRED_SCOPE,
        },
    };

    const ISSUER: &str = "https://auth.example.com";
    const RESOURCE: &str = "https://mcp.lumiere.example/v1/mcp/symbolic-expense";
    const RESOURCE_PATH: &str = "/v1/mcp/symbolic-expense";
    const CLIENT_ID: &str = "claude-expense-client";
    const ENDPOINT_ID: &str = "mcp-expense-pilot";
    const EXTERNAL_SUB: &str = "idp-user-01J9XYZ";
    const INTAKE_TOKEN: &str = "stdb-dedicated-intake-secret-token";
    const NOW_UNIX: i64 = 1_700_000_000;

    fn actor_hex() -> String {
        "a".repeat(64)
    }

    fn endpoint() -> Endpoint<'static> {
        Endpoint {
            enabled: true,
            resource: RESOURCE,
            issuer: ISSUER,
            origins: &["https://claude.ai"],
        }
    }

    fn delegated_request(bearer: &str, body: impl Into<Body>) -> axum::extract::Request {
        axum::extract::Request::builder()
            .method("POST")
            .uri(RESOURCE_PATH)
            .header(header::AUTHORIZATION, format!("Bearer {bearer}"))
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-11-25")
            .body(body.into())
            .unwrap()
    }

    fn base_grant() -> RecipientGrant {
        RecipientGrant {
            scope: RecipientScope {
                organization_id: 1,
                company_id: 1,
                actor_identity: actor_hex(),
                subject: actor_hex(),
                role_ids: [2].into(),
                issuer: ISSUER.into(),
                audience: RESOURCE.into(),
                client_id: CLIENT_ID.into(),
                endpoint_id: ENDPOINT_ID.into(),
                placement_generation: 1,
                authorization_revision: 12_345,
                privacy_revision: 1,
                grant_revision: 1,
            },
            operation: ProtectedOperation::ExpensePostingReviewV1,
            profile: RecipientProfile::MonthlyExpenseReviewV1,
            expires_at_unix: 1_798_000_000,
            revoked: false,
        }
    }

    #[derive(Clone)]
    struct NativeMockState {
        grant: RecipientGrant,
        endpoint_client_id: String,
        endpoint_placement_generation: u64,
        endpoint_valid_until_unix: i64,
        endpoint_zero_retention: bool,
        tenant_enabled: bool,
        policy_revision: u64,
        authorization_revision: u64,
        active_role_ids: Vec<u64>,
        active_company_ids: Vec<u64>,
        interactive_member: bool,
        force_null: bool,
        tamper_digest: bool,
        resolve_calls: usize,
        submit_calls: usize,
        submitted: HashMap<String, String>,
        seen_auth_headers: Vec<String>,
    }

    impl NativeMockState {
        fn new() -> Self {
            let g = base_grant();
            Self {
                endpoint_client_id: g.scope.client_id.clone(),
                endpoint_placement_generation: g.scope.placement_generation,
                endpoint_valid_until_unix: 1_799_999_999,
                endpoint_zero_retention: true,
                tenant_enabled: true,
                policy_revision: g.scope.privacy_revision,
                authorization_revision: g.scope.authorization_revision,
                active_role_ids: g.scope.role_ids.iter().copied().collect(),
                active_company_ids: vec![g.scope.company_id],
                interactive_member: true,
                force_null: false,
                tamper_digest: false,
                resolve_calls: 0,
                submit_calls: 0,
                submitted: HashMap::new(),
                seen_auth_headers: Vec::new(),
                grant: g,
            }
        }

        fn to_json(&self) -> Value {
            let digest = if self.tamper_digest {
                "f".repeat(64)
            } else {
                self.grant.fingerprint().unwrap()
            };
            json!({
                "nowUnix": NOW_UNIX,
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
                    "clientId": self.endpoint_client_id,
                    "placementGeneration": self.endpoint_placement_generation,
                    "validUntilUnix": self.endpoint_valid_until_unix,
                    "zeroRetention": self.endpoint_zero_retention
                },
                "tenantEnabled": self.tenant_enabled,
                "policyRevision": self.policy_revision,
                "authorizationRevision": self.authorization_revision,
                "activeRoleIds": self.active_role_ids,
                "activeCompanyIds": self.active_company_ids,
                "interactiveMember": self.interactive_member,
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
                            .unwrap_or_default()
                            .to_owned();
                        guard.seen_auth_headers.push(auth.clone());
                        if auth != format!("Bearer {INTAKE_TOKEN}") {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        if guard.force_null {
                            return (StatusCode::OK, Json(Value::String("null".into())))
                                .into_response();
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
                            .unwrap_or_default()
                            .to_owned();
                        guard.seen_auth_headers.push(auth.clone());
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

    fn base_introspection_payload() -> Value {
        json!({
            "active": true,
            "iss": ISSUER,
            "aud": [RESOURCE],
            "sub": EXTERNAL_SUB,
            "client_id": CLIENT_ID,
            "scope": format!("openid {REQUIRED_SCOPE}"),
            "exp": NOW_UNIX + 600,
            "iat": NOW_UNIX - 60,
            "nbf": NOW_UNIX - 30,
            "token_type": "Bearer",
            "grant_revision": 1
        })
    }

    fn subject_mapper() -> StaticSubjectMapper {
        let mut mapper = StaticSubjectMapper::new();
        mapper
            .insert(
                ISSUER,
                EXTERNAL_SUB,
                CLIENT_ID,
                MappedSubject {
                    organization_id: 1,
                    company_id: 1,
                    endpoint_id: ENDPOINT_ID.into(),
                    actor_identity: actor_hex(),
                    expected_grant_revision: Some(1),
                },
            )
            .unwrap();
        // Cross-tenant & cross-company & cross-client mappings for replay tests
        mapper
            .insert(
                ISSUER,
                "other-tenant-user",
                CLIENT_ID,
                MappedSubject {
                    organization_id: 99,
                    company_id: 1,
                    endpoint_id: ENDPOINT_ID.into(),
                    actor_identity: actor_hex(),
                    expected_grant_revision: Some(1),
                },
            )
            .unwrap();
        mapper
            .insert(
                ISSUER,
                "other-company-user",
                CLIENT_ID,
                MappedSubject {
                    organization_id: 1,
                    company_id: 2,
                    endpoint_id: ENDPOINT_ID.into(),
                    actor_identity: actor_hex(),
                    expected_grant_revision: Some(1),
                },
            )
            .unwrap();
        mapper
            .insert(
                ISSUER,
                EXTERNAL_SUB,
                "other-client",
                MappedSubject {
                    organization_id: 1,
                    company_id: 1,
                    endpoint_id: ENDPOINT_ID.into(),
                    actor_identity: actor_hex(),
                    expected_grant_revision: Some(1),
                },
            )
            .unwrap();
        mapper
    }

    async fn assert_private_response(
        resp: axum::response::Response,
        grant_digest: &str,
    ) -> (StatusCode, Vec<u8>) {
        assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-store");
        let status = resp.status();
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
            "introspect-secret",
            EXTERNAL_SUB,
        ] {
            assert!(
                !text.contains(forbidden),
                "response leaked sensitive value {forbidden:?}: {text}"
            );
        }
        (status, bytes)
    }

    #[test]
    fn oauth_config_and_subject_mapper_reject_insecure_parameters() {
        assert_eq!(
            IntrospectionConfig::new(
                "http://auth.example.com/introspect",
                IntrospectionAuth::Bearer("secret".into()),
            )
            .err(),
            Some(OAuthConfigError::InvalidUrl)
        );
        assert_eq!(
            IntrospectionConfig::new(
                "https://user:pass@auth.example.com/introspect",
                IntrospectionAuth::Bearer("secret".into()),
            )
            .err(),
            Some(OAuthConfigError::InvalidUrl)
        );
        assert_eq!(
            IntrospectionConfig::new(
                "https://auth.example.com/introspect?foo=bar",
                IntrospectionAuth::Bearer("secret".into()),
            )
            .err(),
            Some(OAuthConfigError::InvalidUrl)
        );
        assert_eq!(
            IntrospectionConfig::new(
                "https://auth.example.com/introspect",
                IntrospectionAuth::ClientSecretBasic {
                    client_id: "id:with:colon".into(),
                    client_secret: "secret".into(),
                },
            )
            .err(),
            Some(OAuthConfigError::InvalidCredential)
        );
        assert_eq!(
            JwtConfig::new(JwkSet { keys: vec![] }, vec![Algorithm::HS256]).err(),
            Some(OAuthConfigError::UnsupportedAlgorithm)
        );
        let mut mapper = StaticSubjectMapper::new();
        assert_eq!(
            mapper
                .insert(
                    ISSUER,
                    EXTERNAL_SUB,
                    CLIENT_ID,
                    MappedSubject {
                        organization_id: 1,
                        company_id: 1,
                        endpoint_id: ENDPOINT_ID.into(),
                        actor_identity: "not-64-hex".into(),
                        expected_grant_revision: None,
                    },
                )
                .err(),
            Some(OAuthConfigError::InvalidSubjectMapping)
        );
    }

    #[tokio::test]
    async fn delegated_rfc7662_introspection_and_native_intake_full_security_matrix() {
        let introspect_mode = Arc::new(Mutex::new(String::from("valid")));
        let redirect_hits = Arc::new(AtomicUsize::new(0));
        let mode_state = introspect_mode.clone();
        let redirect_state = redirect_hits.clone();

        let oauth_app = Router::new()
            .route(
                "/oauth/introspect",
                post(
                    move |headers: HeaderMap,
                          State((mode, _hits)): State<(Arc<Mutex<String>>, Arc<AtomicUsize>)>,
                          body: String| async move {
                        // Verify RFC 7662 resource-server Basic auth is sent
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or_default();
                        assert!(auth.starts_with("Basic "));
                        assert!(body.contains("token_type_hint=access_token"));

                        let current = mode.lock().unwrap().clone();
                        let mut payload = base_introspection_payload();
                        match current.as_str() {
                            "valid" => (StatusCode::OK, Json(payload)).into_response(),
                            "inactive" => {
                                payload["active"] = json!(false);
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "wrong-issuer" => {
                                payload["iss"] = json!("https://evil-idp.example");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "wrong-audience" => {
                                payload["aud"] = json!(["https://other.example/mcp"]);
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "expired" => {
                                payload["exp"] = json!(NOW_UNIX);
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "future-nbf" => {
                                payload["nbf"] = json!(NOW_UNIX + 5);
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "future-iat" => {
                                payload["iat"] = json!(NOW_UNIX + 5);
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "missing-scope" => {
                                payload["scope"] = json!("openid profile");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "unmapped-sub" => {
                                payload["sub"] = json!("unknown-external-user");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "refresh-token-type" => {
                                payload["token_type"] = json!("refresh_token");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "cross-client" => {
                                payload["client_id"] = json!("other-client");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "cross-tenant" => {
                                payload["sub"] = json!("other-tenant-user");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "cross-company" => {
                                payload["sub"] = json!("other-company-user");
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "redirect" => (
                                StatusCode::FOUND,
                                [(header::LOCATION, "/leaked-redirect-target")],
                            )
                                .into_response(),
                            "oversized" => {
                                payload["padding"] = json!("x".repeat(70 * 1024));
                                (StatusCode::OK, Json(payload)).into_response()
                            }
                            "plain-text" => {
                                (StatusCode::OK, [(header::CONTENT_TYPE, "text/plain")], "{}")
                                    .into_response()
                            }
                            _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                        }
                    },
                ),
            )
            .route(
                "/leaked-redirect-target",
                post(move || {
                    let hits = redirect_state.clone();
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        StatusCode::OK
                    }
                }),
            )
            .with_state((mode_state, redirect_hits.clone()));

        let oauth_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let oauth_addr = oauth_listener.local_addr().unwrap();
        let oauth_server =
            tokio::spawn(async move { axum::serve(oauth_listener, oauth_app).await.unwrap() });

        let native_state = Arc::new(Mutex::new(NativeMockState::new()));
        let (native_url, native_server) = spawn_native_mock(native_state.clone()).await;

        let introspect_cfg = IntrospectionConfig::new_for_loopback_test(
            &format!("http://{oauth_addr}/oauth/introspect"),
            IntrospectionAuth::ClientSecretBasic {
                client_id: "lumiere-mcp-rs".into(),
                client_secret: "introspect-secret".into(),
            },
        )
        .unwrap();
        let verifier = OAuthTokenVerifier::new(
            ISSUER,
            RESOURCE,
            OAuthBackend::Introspection(introspect_cfg),
            subject_mapper(),
        )
        .unwrap()
        .with_clock(|| NOW_UNIX);

        let principal = IntakePrincipal::new(
            &native_url,
            "lumiere_pilot",
            INTAKE_TOKEN,
            1,
            1,
            &ForbiddenTokens {
                api_server_token: Some("api-admin"),
                report_writer_token: Some("writer"),
                browser_or_erp_tokens: &["browser-tok"],
            },
        )
        .unwrap();
        let host = NativeIntakeHost::new(principal).unwrap();
        let ep = endpoint();
        let grant_digest = base_grant().fingerprint().unwrap();

        // 1. Full valid flow: initialize -> tools/list -> tools/call -> identical replay -> conflict
        let mut init_req = delegated_request(
            "oauth-valid-token",
            json!({"jsonrpc":"2.0","method":"initialize","id":0,"params":{
                "protocolVersion":"2025-11-25","capabilities":{},
                "clientInfo":{"name":"claude","version":"1.0"}
            }})
            .to_string(),
        );
        init_req.headers_mut().remove("mcp-protocol-version");
        let resp = handle_native_delegated(init_req, &ep, &verifier, &host).await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let init_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(init_json["result"]["protocolVersion"], "2025-11-25");

        let list_req = delegated_request(
            "oauth-valid-token",
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}).to_string(),
        );
        let resp = handle_native_delegated(list_req, &ep, &verifier, &host).await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let list_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(list_json["result"]["tools"][0]["name"], TOOL);

        // First tools/call + identical replay both return the exact fixed reply
        let expected_ack = json!({"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]});
        for rpc_id in [json!(10), json!("retry-10")] {
            let mut body = call();
            body["id"] = rpc_id.clone();
            let req = delegated_request("oauth-valid-token", body.to_string());
            let resp = handle_native_delegated(req, &ep, &verifier, &host).await;
            let (status, bytes) = assert_private_response(resp, &grant_digest).await;
            assert_eq!(status, StatusCode::OK);
            let parsed: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                parsed,
                json!({"jsonrpc":"2.0","id":rpc_id,"result":expected_ack})
            );
        }

        // Conflicting replay (same requestId, different block order) -> opaque conflict
        let mut conflicting = call();
        conflicting["params"]["arguments"]["proposal"]["blocks"]
            .as_array_mut()
            .unwrap()
            .swap(0, 1);
        let resp = handle_native_delegated(
            delegated_request("oauth-valid-token", conflicting.to_string()),
            &ep,
            &verifier,
            &host,
        )
        .await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let conflict_json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            conflict_json,
            json!({"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Request ID conflict"}})
        );

        // Live grant resolution happened on EVERY request (init, tools/list, call, replay, conflict = 5)
        {
            let st = native_state.lock().unwrap();
            assert_eq!(st.resolve_calls, 5);
            assert_eq!(st.submit_calls, 3);
            assert_eq!(st.submitted.len(), 1);
            assert!(st
                .seen_auth_headers
                .iter()
                .all(|h| h == &format!("Bearer {INTAKE_TOKEN}")));
        }

        // 2. Presenting the dedicated intake token as an OAuth bearer is rejected (401)
        let replay_intake = delegated_request(INTAKE_TOKEN, call().to_string());
        let resp = handle_native_delegated(replay_intake, &ep, &verifier, &host).await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(bytes.is_empty());

        // 3. Browser cookie alone with no bearer is rejected (zero fallback)
        let mut cookie_only = delegated_request("unused", call().to_string());
        cookie_only.headers_mut().remove(header::AUTHORIZATION);
        cookie_only.headers_mut().insert(
            header::COOKIE,
            HeaderValue::from_static("wos-session=real-looking-cookie"),
        );
        let resp = handle_native_delegated(cookie_only, &ep, &verifier, &host).await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(bytes.is_empty());

        // 4. OAuth / Introspection rejection matrix (all opaque & empty body)
        for (mode_name, expected_status) in [
            ("inactive", StatusCode::UNAUTHORIZED),
            ("wrong-issuer", StatusCode::UNAUTHORIZED),
            ("wrong-audience", StatusCode::UNAUTHORIZED),
            ("expired", StatusCode::UNAUTHORIZED),
            ("future-nbf", StatusCode::UNAUTHORIZED),
            ("future-iat", StatusCode::UNAUTHORIZED),
            ("unmapped-sub", StatusCode::UNAUTHORIZED),
            ("refresh-token-type", StatusCode::UNAUTHORIZED),
            ("redirect", StatusCode::UNAUTHORIZED),
            ("oversized", StatusCode::UNAUTHORIZED),
            ("plain-text", StatusCode::UNAUTHORIZED),
            ("missing-scope", StatusCode::FORBIDDEN),
        ] {
            *introspect_mode.lock().unwrap() = mode_name.into();
            // Also verify direct TokenVerifier::verify returns None on every bad mode (including missing-scope)
            assert!(
                verifier.verify("oauth-test-token").await.is_none(),
                "TokenVerifier::verify must return None for {mode_name}"
            );
            let resp = handle_native_delegated(
                delegated_request("oauth-test-token", call().to_string()),
                &ep,
                &verifier,
                &host,
            )
            .await;
            if mode_name == "missing-scope" {
                let www = resp.headers()[header::WWW_AUTHENTICATE].to_str().unwrap();
                assert!(www.contains(r#"error="insufficient_scope""#));
            }
            let (status, bytes) = assert_private_response(resp, &grant_digest).await;
            assert_eq!(status, expected_status, "mode {mode_name}");
            assert!(
                bytes.is_empty(),
                "mode {mode_name} must have opaque empty body"
            );
        }
        assert_eq!(redirect_hits.load(Ordering::SeqCst), 0);

        // 5. Cross-client, cross-tenant, cross-company replay
        for (mode_name, expected_status) in [
            ("cross-client", StatusCode::UNAUTHORIZED),
            ("cross-tenant", StatusCode::FORBIDDEN),
            ("cross-company", StatusCode::FORBIDDEN),
        ] {
            *introspect_mode.lock().unwrap() = mode_name.into();
            let resp = handle_native_delegated(
                delegated_request("oauth-replay-token", call().to_string()),
                &ep,
                &verifier,
                &host,
            )
            .await;
            let (status, bytes) = assert_private_response(resp, &grant_digest).await;
            assert_eq!(status, expected_status, "replay {mode_name}");
            assert!(bytes.is_empty());
        }

        // 6. Live native grant invalidations (checked on BOTH tools/list and tools/call retries)
        *introspect_mode.lock().unwrap() = "valid".into();
        let mutations: Vec<(&str, Box<dyn Fn(&mut NativeMockState)>)> = vec![
            ("revoked-grant", Box::new(|s| s.grant.revoked = true)),
            (
                "stale-grant-revision",
                Box::new(|s| s.grant.scope.grant_revision = 2),
            ),
            (
                "placement-mismatch",
                Box::new(|s| {
                    s.grant.scope.placement_generation = 2;
                    s.endpoint_placement_generation = 2;
                }),
            ),
            ("tampered-digest", Box::new(|s| s.tamper_digest = true)),
            ("tenant-disabled", Box::new(|s| s.tenant_enabled = false)),
            (
                "non-interactive-member",
                Box::new(|s| s.interactive_member = false),
            ),
            (
                "company-access-lost",
                Box::new(|s| s.active_company_ids = vec![99]),
            ),
            ("role-drift", Box::new(|s| s.active_role_ids = vec![9])),
            ("policy-revision-drift", Box::new(|s| s.policy_revision = 9)),
            (
                "stale-endpoint-expired",
                Box::new(|s| s.endpoint_valid_until_unix = NOW_UNIX),
            ),
            ("native-null-denial", Box::new(|s| s.force_null = true)),
        ];
        for (label, mutate) in mutations {
            {
                let mut guard = native_state.lock().unwrap();
                *guard = NativeMockState::new();
                mutate(&mut guard);
            }
            for body in [
                json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}).to_string(),
                call().to_string(),
            ] {
                let resp = handle_native_delegated(
                    delegated_request("oauth-valid-token", body),
                    &ep,
                    &verifier,
                    &host,
                )
                .await;
                let (status, bytes) = assert_private_response(resp, &grant_digest).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "mutation {label}");
                assert!(bytes.is_empty(), "mutation {label} must return empty body");
            }
            assert_eq!(
                native_state.lock().unwrap().submit_calls,
                0,
                "mutation {label} must never invoke submit_ai_symbolic_proposal"
            );
        }

        oauth_server.abort();
        native_server.abort();
    }

    #[tokio::test]
    async fn delegated_asymmetric_rs256_jwt_verifies_end_to_end_and_rejects_forgeries() {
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
        let jwk = Jwk {
            common: CommonParameters {
                public_key_use: Some(PublicKeyUse::Signature),
                key_id: Some("rs256-key-1".into()),
                ..Default::default()
            },
            algorithm: AlgorithmParameters::RSA(RSAKeyParameters {
                key_type: jsonwebtoken::jwk::RSAKeyType::RSA,
                n,
                e,
            }),
        };
        let jwt_cfg = JwtConfig::new(JwkSet { keys: vec![jwk] }, vec![Algorithm::RS256]).unwrap();
        let verifier = OAuthTokenVerifier::new(
            ISSUER,
            RESOURCE,
            OAuthBackend::Jwt(jwt_cfg),
            subject_mapper(),
        )
        .unwrap()
        .with_clock(|| NOW_UNIX);

        let sign = |mut header: Header, claims: Value| -> String {
            header.kid = Some("rs256-key-1".into());
            jsonwebtoken::encode(&header, &claims, &encoding_key).unwrap()
        };

        let valid_claims = json!({
            "iss": ISSUER,
            "aud": RESOURCE,
            "sub": EXTERNAL_SUB,
            "client_id": CLIENT_ID,
            "scope": REQUIRED_SCOPE,
            "exp": NOW_UNIX + 300,
            "iat": NOW_UNIX - 10,
            "nbf": NOW_UNIX - 10,
            "grant_revision": 1
        });
        let mut at_header = Header::new(Algorithm::RS256);
        at_header.typ = Some("at+jwt".into());
        let valid_jwt = sign(at_header.clone(), valid_claims.clone());

        // End-to-end call through handle_native_delegated succeeds with RS256 JWT
        let native_state = Arc::new(Mutex::new(NativeMockState::new()));
        let (native_url, native_server) = spawn_native_mock(native_state.clone()).await;
        let principal = IntakePrincipal::new(
            &native_url,
            "lumiere_pilot",
            INTAKE_TOKEN,
            1,
            1,
            &ForbiddenTokens::default(),
        )
        .unwrap();
        let host = NativeIntakeHost::new(principal).unwrap();
        let ep = endpoint();
        let grant_digest = base_grant().fingerprint().unwrap();

        let resp = handle_native_delegated(
            delegated_request(&valid_jwt, call().to_string()),
            &ep,
            &verifier,
            &host,
        )
        .await;
        let (status, bytes) = assert_private_response(resp, &grant_digest).await;
        assert_eq!(status, StatusCode::OK);
        let reply: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            reply["result"],
            json!({"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]})
        );

        // Reject HS256 symmetric forgery
        let hs256_token = jsonwebtoken::encode(
            &Header::new(Algorithm::HS256),
            &valid_claims,
            &EncodingKey::from_secret(b"attacker-secret"),
        )
        .unwrap();
        assert_eq!(
            verifier.authenticate(&hs256_token).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        // Reject unknown kid
        let mut bad_kid = at_header.clone();
        bad_kid.kid = Some("unknown-kid".into());
        let unknown_kid_jwt = jsonwebtoken::encode(&bad_kid, &valid_claims, &encoding_key).unwrap();
        assert_eq!(
            verifier.authenticate(&unknown_kid_jwt).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        // Reject jku header injection
        let mut jku_header = at_header.clone();
        jku_header.jku = Some("https://evil.example/jwks.json".into());
        let jku_jwt = sign(jku_header, valid_claims.clone());
        assert_eq!(
            verifier.authenticate(&jku_jwt).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        // Reject non-access-token typ (e.g. id+jwt)
        let mut id_typ = at_header.clone();
        id_typ.typ = Some("id+jwt".into());
        let id_jwt = sign(id_typ, valid_claims.clone());
        assert_eq!(
            verifier.authenticate(&id_jwt).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        // Reject tampered signature
        let tampered = format!("{}X", &valid_jwt[..valid_jwt.len().saturating_sub(1)]);
        assert_eq!(
            verifier.authenticate(&tampered).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        // Reject missing scope with InsufficientScope (403)
        let mut no_scope = valid_claims.clone();
        no_scope["scope"] = json!("openid");
        let no_scope_jwt = sign(at_header.clone(), no_scope);
        assert_eq!(
            verifier.authenticate(&no_scope_jwt).await.err(),
            Some(OAuthRejection::InsufficientScope)
        );

        // Reject future nbf & expired exp
        let mut future_nbf = valid_claims.clone();
        future_nbf["nbf"] = json!(NOW_UNIX + 60);
        assert_eq!(
            verifier
                .authenticate(&sign(at_header.clone(), future_nbf))
                .await
                .err(),
            Some(OAuthRejection::Unauthorized)
        );
        let mut expired = valid_claims;
        expired["exp"] = json!(NOW_UNIX - 1);
        assert_eq!(
            verifier.authenticate(&sign(at_header, expired)).await.err(),
            Some(OAuthRejection::Unauthorized)
        );

        native_server.abort();
    }
}
