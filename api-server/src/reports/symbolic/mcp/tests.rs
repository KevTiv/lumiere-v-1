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
