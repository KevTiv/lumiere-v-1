use std::sync::{Arc, Mutex};

use axum::{extract::Path, middleware, Router};
use lumiere_policy_core::{
    symbolic::ManifestV2,
    tenant_privacy::{PrivacyPolicyDocument, ProtectedOperation},
};
use serde_json::Value;

use super::*;
use crate::{
    orchestrator::skill_loader::tests::sats_rows, routes::harness_descriptor::test_support,
};

mod paired;

const MANIFEST: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../crates/policy-core/src/symbolic/expense-v2.json"
));
const REQUEST: &str = "09ba702a-4bf8-4a56-b189-96f33bdace7f";
const NONCE: &str = "0e1e2954-9ace-4d4a-9bd6-b88087a49701";
const OBSERVATION: &str = "2ee28f8f-e533-46f8-b2f6-ceeedb218c86";

#[derive(Default)]
struct Fixture {
    paired: Option<paired::Run>,
    checkpoint: Option<Value>,
    execution: Option<Value>,
    confirmed: bool,
    observed: u32,
    revoked: bool,
    wrong_nonce: bool,
    wrong_placement: bool,
    lose_ack: bool,
    fail_observe: bool,
    redirect: bool,
    unexpected_redirect: bool,
    calls: Vec<String>,
}

impl Fixture {
    fn scope(&self) -> (u64, u64, u64) {
        if self.paired.is_some() {
            paired::SCOPE
        } else {
            (7, 42, 101)
        }
    }
}

type Shared = Arc<Mutex<Fixture>>;

fn request(action: &str) -> Value {
    json!({"organizationId":7,"companyId":42,"requestId":REQUEST,"nonce":NONCE,"action":action})
}

async fn reports(
    State(shared): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers[SECRET], "gateway-secret");
    assert_eq!(headers["x-stdb-identity"], "a".repeat(64));
    assert_eq!(headers[header::AUTHORIZATION], "Bearer actor-token");
    assert!(!headers.contains_key(header::COOKIE));
    assert!(!headers.contains_key("x-lumiere-actor-token"));
    let action = body["action"].as_str().unwrap();
    assert_eq!(body, request(action));
    let mut fixture = shared.lock().unwrap();
    fixture.calls.push(action.into());
    if fixture.redirect {
        return (
            StatusCode::TEMPORARY_REDIRECT,
            [(header::LOCATION, "/unexpected")],
        )
            .into_response();
    }
    let actor = "a".repeat(64);
    let mut policy = PrivacyPolicyDocument {
        revision: 3,
        ..Default::default()
    };
    policy
        .policy
        .operation_grants
        .insert(ProtectedOperation::ExpensePostingReviewV1, !fixture.revoked);
    let manifest = ManifestV2::parse(MANIFEST.as_bytes()).unwrap();
    let binding = json!({
        "organizationId":7,"companyId":42,"actorIdentity":actor,"runId":101,
        "manifestSha256":manifest.content_hash().unwrap(),"requestSha256":"c".repeat(64),
        "observation":OBSERVATION,"placementGeneration":2,"authorizationRevision":6,
        "privacyRevision":3,"expiresAtUnix":4_102_444_800i64,
    });
    let payload = match action {
        "grant" | "confirm" => {
            if action == "confirm" {
                if fixture.confirmed {
                    return StatusCode::CONFLICT.into_response();
                }
                fixture.confirmed = true;
            }
            json!({"binding":binding,"manifestJson":manifest.canonical().unwrap(),
                   "privacy":policy.for_actor(&[],&actor),"confirmed":fixture.confirmed,
                   "nonce":if fixture.wrong_nonce{REQUEST}else{NONCE}})
        }
        "observe" => {
            if !fixture.confirmed
                || fixture.checkpoint.is_none()
                || fixture
                    .execution
                    .as_ref()
                    .and_then(|e| e["status"].as_str())
                    != Some("claimed")
            {
                return StatusCode::CONFLICT.into_response();
            }
            fixture.observed += 1;
            if fixture.fail_observe {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            json!({})
        }
        "verify" => {
            if fixture.observed != 1 || fixture.fail_observe {
                return StatusCode::CONFLICT.into_response();
            }
            json!({"binding":binding,"reportId":9,"artifactSha256":"d".repeat(64)})
        }
        _ => panic!("unsupported callback"),
    };
    Json(payload).into_response()
}

async fn sql(State(shared): State<Shared>, headers: HeaderMap, statement: String) -> Json<Value> {
    let fixture = shared.lock().unwrap();
    let rows = if statement.contains("FROM ai_agent_run ") {
        assert_eq!(headers[header::AUTHORIZATION], "Bearer stdb-secret-token");
        let (org, company, run) = fixture.scope();
        assert!(statement.contains(&format!(
            "organization_id = {org} AND company_id = {company} AND id = {run}"
        )));
        let expected = fixture.paired.as_ref().map_or(
            "symbolic-c47e9600b9f5f2d7604fa0ac46c13b3920c18f840375a9705530c23bba01c834",
            |pair| pair.run_key.as_str(),
        );
        vec![json!({
            "runKey":if fixture.wrong_placement {"different-run"}else{expected},
            "status":if fixture.confirmed {"completed"}else{"pending"}
        })]
    } else if statement.contains("FROM ai_intelligence_event ") {
        assert_eq!(headers[header::AUTHORIZATION], "Bearer stdb-secret-token");
        fixture.checkpoint.iter().cloned().collect()
    } else {
        assert!(statement.contains("FROM ai_capability_execution_read "));
        assert_eq!(
            headers[header::AUTHORIZATION],
            "Bearer private-reader-token"
        );
        fixture.execution.iter().cloned().collect()
    };
    Json(sats_rows(rows))
}

async fn reduce(
    State(shared): State<Shared>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(args): Json<Value>,
) -> StatusCode {
    assert_eq!(headers[header::AUTHORIZATION], "Bearer stdb-secret-token");
    let mut fixture = shared.lock().unwrap();
    let (org, company, run) = fixture.scope();
    assert_eq!(args[0], org);
    if let Some(pair) = &fixture.paired {
        pair.assert_private(&args);
    }
    for marker in [
        OBSERVATION,
        NONCE,
        REQUEST,
        &"a".repeat(64),
        &"d".repeat(64),
        "actor-token",
        "manifestJson",
    ] {
        assert!(!args.to_string().contains(marker));
    }
    match name.as_str() {
        "record_ai_program_checkpoint" => {
            assert_eq!(args[1], company);
            assert_eq!(args[2], run);
            if fixture.checkpoint.is_some() {
                return StatusCode::CONFLICT;
            }
            let data = &args[3];
            fixture.checkpoint = Some(json!({"id":1,"shadowProfileRef":data["program_ref"],
                "outputJson":data["checkpoint_json"],"requestHash":data["checkpoint_hash"],"model":data["graph_hash"]}));
        }
        "claim_ai_capability_execution" => {
            assert!(fixture.checkpoint.is_some());
            if fixture.execution.is_some() {
                return StatusCode::CONFLICT;
            }
            assert_eq!(args[1]["capability"], SYMBOLIC_EXPENSE_READ);
            assert_eq!(args[1]["company_id"], company);
            assert_eq!(args[1]["run_id"], run);
            fixture.execution = Some(
                json!({"organizationId":org,"companyId":company,"runId":run,"status":"claimed",
                "recoveryKey":args[1]["recovery_key"],"capability":SYMBOLIC_EXPENSE_READ}),
            );
        }
        "record_ai_capability_execution_result" => {
            if fixture.lose_ack {
                // The gateway only attempts this write after observe returns.
                // At that point Reports has already completed the native run.
                fixture.confirmed = true;
                fixture.lose_ack = false;
                return StatusCode::SERVICE_UNAVAILABLE;
            }
            let row = fixture.execution.as_mut().unwrap();
            assert_eq!(args[1]["recovery_key"], row["recoveryKey"]);
            row["status"] = args[1]["status"].clone();
            row["outputJson"] = args[1]["output_json"]["some"].clone();
            row["outputHash"] = args[1]["output_hash"]["some"].clone();
            assert_eq!(
                row["outputJson"],
                serde_json::to_string(&acknowledgement()).unwrap()
            );
        }
        _ => panic!("unexpected private reducer"),
    }
    StatusCode::OK
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

fn ledger() -> Router<Shared> {
    Router::new()
        .route("/v1/database/tenant_module/sql", post(sql))
        .route("/v1/database/tenant_module/call/:name", post(reduce))
}

async fn gateway_state(api: String, stdb: String, secret: &str) -> AppState {
    let mut config = test_support::config();
    config.api_server_url = Some(api);
    config.stdb_host = stdb.clone();
    config.internal_secret = Some(secret.into());
    let mut state = test_support::state(config).await;
    state.spend_read_stdb = Some(Arc::new(StdbClient::new(
        stdb,
        "tenant_module".into(),
        "private-reader-token".into(),
    )));
    state
}

struct Pilot {
    origin: String,
    fixture: Shared,
}

impl Pilot {
    async fn start() -> Self {
        let fixture = Shared::default();
        let server = ledger()
            .route(CALLBACK, post(reports))
            .route(
                "/unexpected",
                post(|State(shared): State<Shared>| async move {
                    shared.lock().unwrap().unexpected_redirect = true;
                }),
            )
            .with_state(fixture.clone());
        let url = serve(server).await;
        let state = gateway_state(url.clone(), url, "gateway-secret").await;
        let app = Router::new()
            .route("/pilot", route(true))
            .route("/disabled", route(false))
            .route_layer(middleware::from_fn_with_state(
                state.clone(),
                crate::require_gateway_secret,
            ))
            .with_state(state);
        Self {
            origin: serve(app).await,
            fixture,
        }
    }

    fn send(&self, path: &str, action: &str) -> reqwest::RequestBuilder {
        let actor = ActorContext::new(&"a".repeat(64), "actor-token", 7, 42).unwrap();
        reqwest::Client::new()
            .post(format!("{}/{path}", self.origin))
            .header(SECRET, "gateway-secret")
            .headers(actor.headers().unwrap())
            .json(&request(action))
    }

    async fn invoke(&self, action: &str, expected: StatusCode) {
        let response = self.send("pilot", action).send().await.unwrap();
        assert_eq!(response.status(), expected);
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        if expected == StatusCode::OK {
            assert_eq!(
                response.json::<Value>().await.unwrap(),
                json!({"reportId":9,"artifactSha256":"d".repeat(64)})
            );
        } else {
            assert_eq!(response.bytes().await.unwrap().len(), 0);
        }
    }
}

#[test]
fn callback_destination_and_scope_are_not_request_controlled() {
    let actor = ActorContext::new(&"a".repeat(64), "actor-token", 7, 42).unwrap();
    let client = |origin: &str, company: u64| {
        let mut req: Request = serde_json::from_value(request("confirm")).unwrap();
        req.company_id = company;
        ReportsClient::new(origin, "gateway-secret", actor.clone(), req)
    };
    for origin in [
        "http://example.org",
        "http://api.railway.internal.example.org",
        "https://actor:secret@example.org",
        "https://example.org/other",
        "https://example.org/?other",
        "https://example.org/#other",
    ] {
        assert!(client(origin, 42).is_err());
    }
    assert!(client("https://example.org", 43).is_err());
    assert_eq!(
        client("http://api.railway.internal", 42)
            .unwrap()
            .url
            .path(),
        CALLBACK
    );
}

#[tokio::test]
async fn internal_route_replays_the_scoped_receipt_with_one_claim_and_no_model() {
    let pilot = Pilot::start().await;
    pilot
        .invoke("resume", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    pilot.invoke("confirm", StatusCode::OK).await;
    pilot.invoke("confirm", StatusCode::OK).await;
    pilot.invoke("resume", StatusCode::OK).await;
    pilot.fixture.lock().unwrap().revoked = true;
    pilot
        .invoke("resume", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    let fixture = pilot.fixture.lock().unwrap();
    assert_eq!(fixture.calls.iter().filter(|a| *a == "confirm").count(), 1);
    assert_eq!(fixture.observed, 1);
    // Pin the bytes accepted by the native symbolic checkpoint and claim guards.
    let execution = fixture.execution.as_ref().unwrap();
    assert_eq!(execution["status"], "succeeded");
    assert_eq!(
        fixture.checkpoint.as_ref().unwrap()["requestHash"],
        "f2bf9ae55bcea8fab5179f11088ad0446a54d158dbf02a573bfadc3f8095f942"
    );
    assert_eq!(
        execution["recoveryKey"],
        "gp03:capability:7352edbc565d16213f6125866d7a7896f7ea2eafbcffd13274b81d961394a202"
    );
    assert_eq!(
        execution["outputHash"],
        "1291ca002651f68c4f6d92b246dcd394f320870bc1d44e08dddd13df0e3f225d"
    );
}

#[tokio::test]
async fn lost_ledger_ack_is_settled_only_from_verified_existing_artifact() {
    let pilot = Pilot::start().await;
    pilot.fixture.lock().unwrap().lose_ack = true;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    assert_eq!(
        pilot.fixture.lock().unwrap().execution.as_ref().unwrap()["status"],
        "claimed"
    );
    pilot.fixture.lock().unwrap().execution.as_mut().unwrap()["companyId"] = json!(777);
    pilot
        .invoke("resume", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    pilot.fixture.lock().unwrap().execution.as_mut().unwrap()["companyId"] = json!(42);
    pilot.invoke("resume", StatusCode::OK).await;
    let fixture = pilot.fixture.lock().unwrap();
    assert_eq!(fixture.observed, 1);
    assert_eq!(fixture.execution.as_ref().unwrap()["status"], "succeeded");
}

#[tokio::test]
async fn pilot_rejects_bad_context_unsupported_actions_stale_grants_and_redirects() {
    let pilot = Pilot::start().await;
    pilot.invoke("observe", StatusCode::BAD_REQUEST).await;
    let missing = reqwest::Client::new().post(format!("{}/pilot", pilot.origin));
    assert_eq!(
        missing.try_clone().unwrap().send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        missing
            .header(SECRET, "gateway-secret")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let disabled = pilot.send("disabled", "confirm").send().await.unwrap();
    assert_eq!(disabled.status(), StatusCode::NOT_FOUND);
    for (field, value) in [
        ("requestId", json!(NONCE)),
        ("nonce", json!("not-a-uuid")),
        ("runId", json!(101)),
        ("manifestJson", json!(MANIFEST)),
    ] {
        let mut forged = request("confirm");
        forged[field] = value;
        let response = pilot
            .send("pilot", "confirm")
            .json(&forged)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    for (name, value) in [
        ("origin", "https://example.org"),
        ("sec-fetch-site", "same-origin"),
        ("cookie", "session=secret"),
        ("authorization", "Bearer extra-token"),
    ] {
        let response = pilot
            .send("pilot", "confirm")
            .header(name, value)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    assert!(pilot.fixture.lock().unwrap().calls.is_empty());
    pilot.fixture.lock().unwrap().wrong_nonce = true;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    pilot.fixture.lock().unwrap().wrong_nonce = false;
    pilot.fixture.lock().unwrap().wrong_placement = true;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    pilot.fixture.lock().unwrap().wrong_placement = false;
    pilot.fixture.lock().unwrap().redirect = true;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    let fixture = pilot.fixture.lock().unwrap();
    assert!(!fixture.unexpected_redirect && !fixture.confirmed);
    assert_eq!(fixture.observed, 0);
}

#[tokio::test]
async fn concurrent_gateway_confirmations_observe_strictly_once() {
    let pilot = Pilot::start().await;
    let (first, second) = tokio::join!(
        pilot.send("pilot", "confirm").send(),
        pilot.send("pilot", "confirm").send()
    );
    let statuses = [first.unwrap().status(), second.unwrap().status()];
    assert!(
        statuses.contains(&StatusCode::OK),
        "at least one concurrent confirm should succeed: {statuses:?}"
    );
    assert!(
        statuses
            .iter()
            .all(|status| *status == StatusCode::OK || *status == StatusCode::SERVICE_UNAVAILABLE),
        "unexpected statuses: {statuses:?}"
    );
    let fixture = pilot.fixture.lock().unwrap();
    assert_eq!(fixture.observed, 1);
    assert_eq!(fixture.execution.as_ref().unwrap()["status"], "succeeded");
}

#[tokio::test]
async fn interrupted_observation_cannot_retry_without_fresh_confirmation() {
    let pilot = Pilot::start().await;
    pilot.fixture.lock().unwrap().fail_observe = true;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    assert_eq!(pilot.fixture.lock().unwrap().observed, 1);
    assert_eq!(
        pilot.fixture.lock().unwrap().execution.as_ref().unwrap()["status"],
        "claimed"
    );

    // Retrying either resume or confirm must NOT call observe a second time.
    pilot
        .invoke("resume", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    pilot
        .invoke("confirm", StatusCode::SERVICE_UNAVAILABLE)
        .await;
    assert_eq!(pilot.fixture.lock().unwrap().observed, 1);
}

#[tokio::test]
async fn gateway_enforces_distinct_service_principals_and_matching_placement() {
    let fixture = Shared::default();
    let server = ledger()
        .route(CALLBACK, post(reports))
        .with_state(fixture.clone());
    let url = serve(server).await;

    for (reader_token, reader_module, actor_token) in [
        ("stdb-secret-token", "tenant_module", "actor-token"),
        ("gateway-secret", "tenant_module", "actor-token"),
        ("private-reader-token", "other_module", "actor-token"),
        ("private-reader-token", "tenant_module", "stdb-secret-token"),
        (
            "private-reader-token",
            "tenant_module",
            "private-reader-token",
        ),
        ("private-reader-token", "tenant_module", "gateway-secret"),
    ] {
        let mut config = test_support::config();
        config.api_server_url = Some(url.clone());
        config.stdb_host = url.clone();
        config.internal_secret = Some("gateway-secret".into());
        let mut state = test_support::state(config).await;
        state.spend_read_stdb = Some(Arc::new(StdbClient::new(
            url.clone(),
            reader_module.into(),
            reader_token.into(),
        )));
        let app = Router::new().route("/pilot", route(true)).with_state(state);
        let origin = serve(app).await;
        let actor = ActorContext::new(&"a".repeat(64), actor_token, 7, 42).unwrap();
        let response = reqwest::Client::new()
            .post(format!("{origin}/pilot"))
            .header(SECRET, "gateway-secret")
            .headers(actor.headers().unwrap())
            .json(&request("confirm"))
            .send()
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::SERVICE_UNAVAILABLE,
            "reader={reader_token} module={reader_module} actor={actor_token}"
        );
    }
    assert!(fixture.lock().unwrap().calls.is_empty());
}
