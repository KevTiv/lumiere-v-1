//! Exercise the real session, proposal and report HTTP handlers together.
//! The external peers are synthetic and never access a production database.
use super::*;
use lumiere_policy_core::symbolic::{
    Block, DesignV1, ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH,
};

const BASE: &str = "/reports/expense_posting_review_v1/symbolic/proposals";
const CALLBACK: &str = "/reports/internal/symbolic-expense";
const SECRET: &str = "x-lumiere-gateway-secret";

fn manifest() -> ManifestV2 {
    let order = [Block::Receipts, Block::Posting, Block::CountAndTotal];
    ManifestV2::new(
        "symbolic-synthetic",
        1,
        APPLICATION_CONTRACT,
        GRAPH_HASH,
        DesignV1::new(order).unwrap(),
    )
    .unwrap()
}

#[derive(Default)]
struct Machine {
    accepted: bool,
    declined: bool,
    fail_on_pin: bool,
    request_id: Value,
    run: Value,
}

// Native state is mocked at its checked reducer and procedure wire boundary.
// A second observe would be an error here even if no record were saved yet.
async fn native(
    State(machine): State<Arc<Mutex<Machine>>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> Response {
    let mut machine = machine.lock().unwrap();
    let writer = matches!(
        name.as_str(),
        "claim_ai_symbolic_run"
            | "pin_ai_symbolic_observation"
            | "register_ai_symbolic_report"
            | "fail_ai_symbolic_run"
    );
    assert_eq!(
        headers[header::AUTHORIZATION],
        if writer {
            "Bearer report-writer"
        } else {
            "Bearer report-actor"
        }
    );
    assert_eq!(args[0], 42);
    let params = &args[1];
    let design = manifest();
    match name.as_str() {
        "list_ai_symbolic_proposals" => {
            assert_eq!(params, 7);
            let accepted = machine.accepted;
            let mut rows = vec![json!({
                "proposalId":"9","clientId":"approved-client",
                "status":if accepted{"accepted"}else{"pending"},"design":design.design,
                "programVersionId":accepted.then_some("11"),
                "manifestJson":accepted.then(||design.canonical().unwrap()),
                "manifestHash":accepted.then(||design.content_hash().unwrap())
            })];
            if !machine.declined {
                rows.push(json!({"proposalId":"10","clientId":"second-client","design":design.design,"status":"pending"}))
            }
            return Json(serde_json::to_string(&rows).unwrap()).into_response();
        }
        "get_ai_symbolic_run" | "get_ai_symbolic_report_run" => {
            assert_eq!(params, 7);
            if name == "get_ai_symbolic_run" {
                assert_eq!(args[2], machine.request_id)
            } else {
                assert_eq!(args[2], machine.run["reportId"])
            }
            return Json(machine.run.to_string()).into_response();
        }
        "decide_ai_symbolic_proposal" => {
            if params["accept"] == true {
                assert_eq!(params["proposal_id"], 9);
                machine.accepted = true;
            } else {
                assert_eq!(params["proposal_id"], 10);
                machine.declined = true;
            }
        }
        "reserve_ai_symbolic_run" => {
            assert!(machine.accepted);
            assert_eq!(params["proposal_id"], json!({"some":9}));
            assert_eq!(params["program_version_id"], 11);
            assert_eq!(params["parent_run_id"], json!({"none":[]}));
            machine.request_id = params["request_id"].clone();
            machine.run = json!({
                "binding":{"organizationId":42,"companyId":7,"actorIdentity":ACTOR,"runId":88,
                    "manifestSha256":design.content_hash().unwrap(),"requestSha256":"a".repeat(64),
                    "observation":params["observation"],"placementGeneration":1,
                    "authorizationRevision":6,"privacyRevision":1,"expiresAtUnix":Utc::now().timestamp()+300},
                "manifestJson":design.canonical().unwrap(),"confirmed":false,"nonce":params["nonce"],
                "month":params["month"],"timezone":params["timezone"],"state":"reserved",
                "programVersionId":11,"proposalId":9
            });
        }
        "confirm_ai_symbolic_run" => {
            if params["request_sha_256"] != machine.run["binding"]["requestSha256"]
                || params["nonce"] != machine.run["nonce"]
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
            match machine.run["state"].as_str() {
                Some("reserved") => {
                    machine.run["state"] = json!("confirmed");
                    machine.run["confirmed"] = json!(true);
                }
                Some("confirmed" | "claimed" | "observed" | "completed") => {}
                _ => return StatusCode::BAD_REQUEST.into_response(),
            }
        }
        "claim_ai_symbolic_run" => {
            if machine.run["state"] != "confirmed"
                || params["request_sha_256"] != machine.run["binding"]["requestSha256"]
                || params["observation"] != machine.run["binding"]["observation"]
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
            machine.run["state"] = json!("claimed");
        }
        "pin_ai_symbolic_observation" => {
            if machine.fail_on_pin || machine.run["state"] != "claimed" {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            machine.run["state"] = json!("observed");
            machine.run["observationSha256"] = params["observation_sha_256"].clone();
        }
        "register_ai_symbolic_report" => {
            if machine.run["state"] != "observed"
                || machine.run["observationSha256"] != params["observation_sha_256"]
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
            machine.run["state"] = json!("completed");
            machine.run["reportId"] = params["report_id"].clone();
            machine.run["artifactSha256"] = params["artifact_sha_256"].clone();
        }
        "fail_ai_symbolic_run" => {
            if matches!(machine.run["state"].as_str(), Some("claimed" | "observed")) {
                machine.run["state"] = json!("uncertain");
            }
        }
        _ => panic!("unexpected native call {name}"),
    }
    assert_eq!(params["company_id"], 7);
    StatusCode::NO_CONTENT.into_response()
}

struct GatewayMock {
    api: String,
    lose_first_reply: bool,
}

async fn gateway(
    State(mock): State<Arc<GatewayMock>>,
    headers: HeaderMap,
    Json(mut body): Json<Value>,
) -> Response {
    assert_eq!(headers[SECRET], "test-gateway-secret");
    assert_eq!(headers["x-lumiere-actor-token"], "report-actor");
    assert_eq!(body.as_object().unwrap().len(), 5);
    assert_eq!(body["companyId"], 7);
    assert_eq!(body["organizationId"], 42);
    let fresh = body["action"] == "confirm";
    let client = reqwest::Client::new();
    for action in ["grant", "confirm", "observe", "verify"] {
        if !fresh && matches!(action, "confirm" | "observe") {
            continue;
        }
        body["action"] = json!(action);
        let response = client
            .post(format!("{}{CALLBACK}", mock.api))
            .header(SECRET, "test-gateway-secret")
            .header("x-stdb-identity", ACTOR)
            .bearer_auth("report-actor")
            .json(&body)
            .send()
            .await
            .unwrap();
        if response.status() != StatusCode::OK {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        let data: Value = response.json().await.unwrap();
        let text = data.to_string();
        for private in [
            "2026-07",
            "1234.125",
            "Expense 991",
            "%PDF-",
            "timeZone",
            "sourceRows",
        ] {
            assert!(!text.contains(private));
        }
        if action == "observe" {
            assert_eq!(data, json!({}))
        }
        if action == "verify" {
            // Simulate losing the response after registration when requested.
            // The second dispatch must verify the original without any further reads.
            if fresh && mock.lose_first_reply {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            return Json(
                json!({"reportId":data["reportId"],"artifactSha256":data["artifactSha256"]}),
            )
            .into_response();
        }
    }
    unreachable!()
}

#[tokio::test]
async fn symbolic_inbox_to_private_pdf_recovers_a_lost_gateway_reply() {
    exercise_pilot(None).await;
}

/// Run with scripts/tests/symbolic-paired.py. Only the native ledger,
/// source rows, identity service and PDF worker use synthetic fixtures.
#[tokio::test]
#[ignore = "requires a second process running the gateway pilot"]
async fn paired_symbolic_reports() {
    let dir = std::path::PathBuf::from(std::env::var_os("LUMIERE_TEST_PILOT_DIR").unwrap());
    exercise_pilot(Some(&dir)).await;
    std::fs::write(dir.join("done"), b"ok").unwrap();
}

async fn gateway_origin(dir: &std::path::Path, callback: &tokio::net::TcpListener) -> String {
    std::fs::write(
        dir.join("api.port"),
        callback.local_addr().unwrap().port().to_string(),
    )
    .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(60), async {
        loop {
            if let Some(port) = std::fs::read_to_string(dir.join("gateway.port"))
                .ok()
                .and_then(|v| v.trim().parse::<std::num::NonZeroU16>().ok())
            {
                return format!("http://127.0.0.1:{port}");
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("gateway pilot did not start")
}

async fn exercise_pilot(paired: Option<&std::path::Path>) {
    crate::install_rustls_crypto_provider();
    let fixture = Arc::new(Fixture {
        expected_summary: Some(
            "1 line lacks a receipt. No posting evidence is missing. 1 expense line totals 1234.",
        ),
        ..Default::default()
    });
    let machine = Arc::new(Mutex::new(Machine::default()));
    let callback = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(mock_stdb))
        .route(
            "/v1/database/test-module/call/record_generated_owner_report",
            post(mock_record),
        )
        .route("/v1/render/private-pdf", post(mock_pdf))
        .with_state(fixture.clone())
        .merge(
            Router::new()
                .route("/v1/database/test-module/call/:name", post(native))
                .with_state(machine.clone()),
        )
        .merge(
            Router::new()
                .route("/v1/internal/harness/symbolic-expense", post(gateway))
                .with_state(Arc::new(GatewayMock {
                    api: format!("http://{}", callback.local_addr().unwrap()),
                    lose_first_reply: true,
                })),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let directory = std::env::temp_dir().join(format!("expense-offer-{}", rand::random::<u64>()));
    let mut config = crate::session::test_support::test_config(Some("report-authority"));
    config.dev_mock_org_id = Some(42);
    config.stdb_host = base.clone();
    config.report_renderer_url = Some(base.clone());
    config.ai_gateway_url = match paired {
        Some(dir) => gateway_origin(dir, &callback).await,
        None => base,
    };
    config.report_artifact_store = crate::config::ReportArtifactStoreConfig::Local {
        root: directory.clone(),
    };
    let app = if paired.is_some() {
        proposals::router()
    } else {
        proposals::test_router()
    }
    .with_state(Arc::new(AppState::new(config)))
    .layer(CookieManagerLayer::new());
    let internal = if paired.is_some() {
        Router::new().nest("/v1", app.clone())
    } else {
        app.clone()
    };
    let peer = tokio::spawn(async move { axum::serve(callback, internal).await.unwrap() });
    let post = |action: &'static str, body: Value| {
        let path = format!("{BASE}/{action}");
        let router = app.clone();
        async move {
            request_with_scope(
                &router,
                Method::POST,
                &path,
                Some(body),
                "report-actor",
                Some(("42", ACTOR)),
            )
            .await
        }
    };
    let (status, headers, text) = post("list", json!({"companyId":7})).await;
    assert_eq!(status, StatusCode::OK, "{text}");
    assert!(headers[header::CACHE_CONTROL]
        .to_str()
        .unwrap()
        .contains("no-store"));
    let inbox: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(inbox["canRun"], true);
    assert_eq!(inbox["proposals"][0]["blocks"][0], "receipts");
    assert_eq!(inbox["proposals"][0].as_object().unwrap().len(), 5);
    let digest = manifest().design_digest;
    assert_eq!(
        post(
            "decline",
            json!({"companyId":7,"proposalId":"10","designDigest":digest})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert!(machine.lock().unwrap().declined);
    let mut input = json!({"companyId":7,"proposalId":"9","designDigest":"f".repeat(64),"date":"2026-07-01","timezone":"UTC"});
    assert_eq!(post("prepare", input.clone()).await.0, StatusCode::CONFLICT);
    assert!(!machine.lock().unwrap().accepted);
    input["designDigest"] = json!(digest);
    let (status, _, text) = post("prepare", input).await;
    assert_eq!(status, StatusCode::OK, "{text}");
    let offer: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(offer.as_object().unwrap().len(), 2);
    let confirm = json!({"companyId":7,"requestId":offer["requestId"],"nonce":offer["nonce"]});
    let mut wrong = confirm.clone();
    wrong["nonce"] = json!(uuid::Uuid::new_v4().to_string());
    assert_eq!(post("confirm", wrong).await.0, StatusCode::CONFLICT);
    assert_eq!(
        request(&app, Method::POST, CALLBACK, Some(confirm.clone()))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 0);
    assert_eq!(
        post("confirm", confirm.clone()).await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(fixture.saved.lock().unwrap().len(), 1);
    let (status, headers, pdf) = post("confirm", confirm.clone()).await;
    assert_eq!(status, StatusCode::OK, "{pdf}");
    assert_eq!(
        headers["x-lumiere-owner-report-id"],
        (u64::MAX - 1).to_string()
    );
    assert_eq!(pdf, "%PDF-1.7 reviewed fixture 1");
    fixture.revoked.store(true, Ordering::SeqCst);
    assert_eq!(post("confirm", confirm).await.0, StatusCode::FORBIDDEN);
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);
    peer.abort();
    server.abort();
    std::fs::remove_dir_all(directory).unwrap();
}

async fn setup_pilot_harness(
    lose_first_reply: bool,
) -> (
    Router,
    Arc<Fixture>,
    Arc<Mutex<Machine>>,
    tokio::task::JoinHandle<()>,
    tokio::task::JoinHandle<()>,
    std::path::PathBuf,
) {
    crate::install_rustls_crypto_provider();
    let fixture = Arc::new(Fixture {
        expected_summary: Some(
            "1 line lacks a receipt. No posting evidence is missing. 1 expense line totals 1234.",
        ),
        ..Default::default()
    });
    let machine = Arc::new(Mutex::new(Machine::default()));
    let callback = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(mock_stdb))
        .route(
            "/v1/database/test-module/call/record_generated_owner_report",
            post(mock_record),
        )
        .route("/v1/render/private-pdf", post(mock_pdf))
        .with_state(fixture.clone())
        .merge(
            Router::new()
                .route("/v1/database/test-module/call/:name", post(native))
                .with_state(machine.clone()),
        )
        .merge(
            Router::new()
                .route("/v1/internal/harness/symbolic-expense", post(gateway))
                .with_state(Arc::new(GatewayMock {
                    api: format!("http://{}", callback.local_addr().unwrap()),
                    lose_first_reply,
                })),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let directory = std::env::temp_dir().join(format!("expense-offer-{}", rand::random::<u64>()));
    let mut config = crate::session::test_support::test_config(Some("report-authority"));
    config.dev_mock_org_id = Some(42);
    config.stdb_host = base.clone();
    config.report_renderer_url = Some(base.clone());
    config.ai_gateway_url = base;
    config.report_artifact_store = crate::config::ReportArtifactStoreConfig::Local {
        root: directory.clone(),
    };
    let app = proposals::test_router()
        .with_state(Arc::new(AppState::new(config)))
        .layer(CookieManagerLayer::new());
    let callback_app = app.clone();
    let peer = tokio::spawn(async move { axum::serve(callback, callback_app).await.unwrap() });
    (app, fixture, machine, peer, server, directory)
}

async fn prepare_offer(app: &Router) -> Value {
    let digest = manifest().design_digest;
    let (status, _, text) = request_with_scope(
        app,
        Method::POST,
        &format!("{BASE}/prepare"),
        Some(json!({
            "companyId": 7,
            "proposalId": "9",
            "designDigest": digest,
            "date": "2026-07-01",
            "timezone": "UTC"
        })),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{text}");
    let offer: Value = serde_json::from_str(&text).unwrap();
    json!({
        "companyId": 7,
        "requestId": offer["requestId"],
        "nonce": offer["nonce"]
    })
}

#[tokio::test]
async fn concurrent_confirmations_observe_and_render_strictly_once() {
    let (app, fixture, _, peer, server, directory) = setup_pilot_harness(false).await;
    let confirm = prepare_offer(&app).await;
    let confirm_path = format!("{BASE}/confirm");
    let send = || {
        request_with_scope(
            &app,
            Method::POST,
            &confirm_path,
            Some(confirm.clone()),
            "report-actor",
            Some(("42", ACTOR)),
        )
    };
    let (first, second) = tokio::join!(send(), send());
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.saved.lock().unwrap().len(), 1);
    let successes: Vec<_> = [first, second]
        .into_iter()
        .filter(|(status, _, _)| *status == StatusCode::OK)
        .collect();
    assert!(!successes.is_empty(), "at least one confirm must succeed");
    for (_, headers, pdf) in successes {
        assert_eq!(
            headers["x-lumiere-owner-report-id"],
            (u64::MAX - 1).to_string()
        );
        assert_eq!(pdf, "%PDF-1.7 reviewed fixture 1");
    }
    peer.abort();
    server.abort();
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn interrupted_execution_before_receipt_blocks_retry_without_rereading_expenses() {
    let (app, fixture, machine, peer, server, directory) = setup_pilot_harness(false).await;
    let confirm = prepare_offer(&app).await;
    machine.lock().unwrap().fail_on_pin = true;

    let (status, _, body) = request_with_scope(
        &app,
        Method::POST,
        &format!("{BASE}/confirm"),
        Some(confirm.clone()),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(!body.contains("%PDF-"));
    assert_eq!(machine.lock().unwrap().run["state"], "uncertain");
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 0);

    // Re-enabling pin must NOT allow the interrupted reservation to re-read expenses.
    machine.lock().unwrap().fail_on_pin = false;
    let (status, _, body) = request_with_scope(
        &app,
        Method::POST,
        &format!("{BASE}/confirm"),
        Some(confirm),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(!body.contains("%PDF-"));
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 0);

    // Fresh confirmation succeeds with a new reservation.
    let fresh_confirm = prepare_offer(&app).await;
    let (status, _, pdf) = request_with_scope(
        &app,
        Method::POST,
        &format!("{BASE}/confirm"),
        Some(fresh_confirm),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pdf}");
    assert_eq!(pdf, "%PDF-1.7 reviewed fixture 1");
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 2);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);

    peer.abort();
    server.abort();
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn revoked_access_after_render_blocks_delivery_without_leak() {
    let (app, fixture, _, peer, server, directory) = setup_pilot_harness(false).await;
    let confirm = prepare_offer(&app).await;
    fixture.revoke_on_render.store(true, Ordering::SeqCst);

    let (status, headers, body) = request_with_scope(
        &app,
        Method::POST,
        &format!("{BASE}/confirm"),
        Some(confirm.clone()),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert!(!status.is_success());
    assert!(!headers.contains_key("x-lumiere-owner-report-id"));
    assert!(!body.contains("%PDF-"));
    assert!(!body.contains("1234"));
    assert!(fixture.saved.lock().unwrap().is_empty());

    let (status, _, body) = request_with_scope(
        &app,
        Method::POST,
        &format!("{BASE}/confirm"),
        Some(confirm),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!body.contains("%PDF-"));
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);

    peer.abort();
    server.abort();
    let _ = std::fs::remove_dir_all(directory);
}
