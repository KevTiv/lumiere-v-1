use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Mutex,
};

use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request},
};
use lumiere_policy_core::tenant_privacy::{PrivacyPolicyDocument, TenantPrivacyPolicy};
use serde_json::Value;
use tower::ServiceExt;
use tower_cookies::CookieManagerLayer;

use super::*;

#[path = "protected_expense_tests/program.rs"]
mod program;

#[path = "protected_expense_tests/pilot.rs"]
mod pilot;

#[path = "protected_expense_tests/consent.rs"]
mod consent;

const ACTOR: &str = "abababababababababababababababababababababababababababababababab";
const OTHER_ACTOR: &str = "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
const PREVIEW: &str = "/reports/expense_posting_review_v1/preview";
const EXPORT: &str = "/reports/expense_posting_review_v1/pdf";
const SYMBOLIC_PREVIEW: &str = "/reports/expense_posting_review_v1/symbolic/preview";
const SYMBOLIC_EXPORT: &str = "/reports/expense_posting_review_v1/symbolic/pdf";
const SUMMARY: &str =
    "No posting evidence is missing. 1 expense line totals 1234. 1 line lacks a receipt.";

#[derive(Default)]
struct Fixture {
    revoked: AtomicBool,
    revoke_on_read: AtomicBool,
    revoke_on_render: AtomicBool,
    revoke_on_save: AtomicBool,
    deny_export: AtomicBool,
    reads: AtomicUsize,
    renders: AtomicUsize,
    symbolic_renders: AtomicUsize,
    expected_summary: Option<&'static str>,
    completion: Mutex<Option<Value>>,
    saved: Mutex<Vec<Value>>,
}

fn sql_rows(rows: &[Value], identity: &str) -> Response {
    let keys = rows
        .first()
        .and_then(Value::as_object)
        .map(|first| first.keys().collect::<Vec<_>>())
        .unwrap_or_default();
    let columns = keys
        .iter()
        .map(|key| json!({"name":{"some":key},"algebraic_type":{"String":[]}}))
        .collect::<Vec<_>>();
    let rows = rows
        .iter()
        .map(|row| keys.iter().map(|key| row[*key].clone()).collect::<Vec<_>>())
        .collect::<Vec<_>>();
    (
        [("spacetime-identity", identity)],
        Json(json!([{"schema":{"elements":columns},"rows":rows}])),
    )
        .into_response()
}

async fn mock_stdb(
    State(fixture): State<Arc<Fixture>>,
    headers: HeaderMap,
    sql: String,
) -> Response {
    let sql = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    let rows = if sql.contains(" FROM organization_settings ") {
        let revoked = fixture.revoked.load(Ordering::SeqCst);
        let document = PrivacyPolicyDocument {
            revision: if revoked { 2 } else { 1 },
            policy: TenantPrivacyPolicy {
                operation_grants: [(EXPENSE_OPERATION, !revoked)].into(),
                ..Default::default()
            },
        };
        vec![json!({"featureFlags":[document.encode_flag().unwrap()]})]
    } else if sql.contains(" FROM user_organization ") {
        vec![json!({"organizationId":42,"companyId":7,"roleId":1,"isActive":true,"isDefault":true})]
    } else if sql.contains(" FROM user_profile ") {
        vec![json!({"isActive":true,"isSuperuser":false})]
    } else if sql.contains(" FROM role ") {
        let mut permissions = vec![
            "ai_agent_run:create",
            "report:read",
            "hr_expense:read",
            "expense_sheet:read",
            "account_move:read",
        ];
        if !fixture.deny_export.load(Ordering::SeqCst) {
            permissions.push("report:export");
        }
        vec![json!({"id":1,"organizationId":42,"isActive":true,"permissions":permissions})]
    } else if sql.contains(" FROM company ") {
        vec![json!({"id":7,"organizationId":42,"name":"Fixture","currencyId":3})]
    } else if sql.contains(" FROM currency ") {
        assert!(sql.contains("organization_id = 42 AND id = 3"));
        vec![json!({"id":3,"organizationId":42,"active":true,"decimalPlaces":0})]
    } else if sql.contains(" FROM hr_expense ") {
        assert_eq!(
            headers.get(header::AUTHORIZATION).unwrap(),
            "Bearer report-actor"
        );
        assert!(sql.contains("organization_id = 42 AND company_id = 7"));
        fixture.reads.fetch_add(1, Ordering::SeqCst);
        if fixture.revoke_on_read.swap(false, Ordering::SeqCst) {
            fixture.revoked.store(true, Ordering::SeqCst);
        }
        let date = DateTime::parse_from_rfc3339("2026-07-14T00:00:00Z").unwrap();
        vec![json!({
            "id":991,"organizationId":42,"companyId":7,
            "date":{"microsSinceUnixEpoch":date.timestamp_micros()},
            "state":"Posted","totalAmount":1234.125,"currencyId":3,"sheetId":922,
            "lineKind":"Standard","hasReceipt":false,"policyHold":false,"fraudHold":false
        })]
    } else if sql.contains(" FROM expense_sheet ") {
        assert!(sql.contains("id = 922"));
        vec![json!({"id":922,"organizationId":42,"companyId":7,"accountMoveId":933})]
    } else if sql.contains(" FROM account_move ") {
        assert!(sql.contains("id = 933"));
        vec![json!({"id":933,"organizationId":42,"companyId":7,"state":"Posted"})]
    } else if sql.contains(" FROM generated_owner_report ") {
        let saved = fixture.saved.lock().unwrap();
        if sql.contains("correlation_id = '") {
            saved
                .iter()
                .filter(|row| {
                    sql.contains(&format!(
                        "correlation_id = '{}'",
                        row["correlationId"].as_str().unwrap()
                    ))
                })
                .cloned()
                .collect()
        } else {
            if sql.contains(&format!("generated_by = 0x{ACTOR}")) {
                saved
                    .iter()
                    .filter(|row| sql.contains(&format!("AND id = {} ", row["id"])))
                    .cloned()
                    .collect()
            } else {
                assert!(sql.contains(&format!("generated_by = 0x{OTHER_ACTOR}")));
                vec![]
            }
        }
    } else {
        assert!(
            sql.contains(" FROM user_role_assignment ")
                || sql.contains(" FROM field_permission ")
                || sql.contains(" FROM org_permission ")
                || sql == "SELECT id FROM organization LIMIT 1",
            "{sql}"
        );
        vec![]
    };
    let identity = if headers
        .get(header::AUTHORIZATION)
        .is_some_and(|value| value == "Bearer report-other")
    {
        OTHER_ACTOR
    } else {
        ACTOR
    };
    sql_rows(&rows, identity)
}

async fn mock_record(
    State(fixture): State<Arc<Fixture>>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> StatusCode {
    assert_eq!(headers[header::AUTHORIZATION], "Bearer report-actor");
    assert_eq!(args[0], 42);
    assert_eq!(args[1], 7);
    let params = &args[2];
    let watermark: Value =
        serde_json::from_str(params["source_watermark_json"].as_str().unwrap()).unwrap();
    assert_eq!(watermark["sourceRows"], json!([]));
    if params["renderer_version"] == "private_expense_review_v1" {
        assert!(!watermark.to_string().contains("2026-07"));
        assert_eq!(params["metadata"], json!({"none":[]}));
    } else {
        let metadata: Value =
            serde_json::from_str(params["metadata"]["some"].as_str().unwrap()).unwrap();
        assert!(metadata.get("watermark").is_some());
    }
    let mut saved = fixture.saved.lock().unwrap();
    let id = (u64::MAX - 1) + saved.len() as u64;
    saved.push(json!({
        "id": id, "companyId": 7, "reportKey": params["report_key"],
        "schemaVersion": 1, "outputHash": params["output_hash"],
        "rendererVersion": params["renderer_version"], "documentId": 99,"artifactKey": params["artifact_key"],
        "parametersJson": params["parameters_json"], "correlationId": params["correlation_id"],
        "generatedAt": {"microsSinceUnixEpoch": 1_000_000}
    }));
    if fixture.revoke_on_save.swap(false, Ordering::SeqCst) {
        fixture.revoked.store(true, Ordering::SeqCst);
    }
    StatusCode::NO_CONTENT
}

async fn mock_pdf(State(fixture): State<Arc<Fixture>>, Json(request): Json<Value>) -> Response {
    let html = request["html"].as_str().unwrap();
    assert!(html.contains("Content-Security-Policy"));
    assert!(html.contains("default-src 'none'; style-src 'unsafe-inline'"));
    assert!(html.contains("Expense 991"));
    assert!(html.contains("Posted entry 933"));
    assert!(html.contains("Total: 1234"));
    let symbolic = request["filename"] == "monthly_expense_review_v1.pdf";
    assert_eq!(
        html.contains(fixture.expected_summary.unwrap_or(SUMMARY)),
        symbolic
    );
    if symbolic {
        assert!(html.contains("Source coverage"));
        assert!(html.contains("Expenses: 1 · Expense sheets: 1 · Journal entries: 1"));
        fixture.symbolic_renders.fetch_add(1, Ordering::SeqCst);
    }
    assert!(html.contains("Receipt checks apply to standard expense lines."));
    assert!(html.contains("Currency ID: 3"));
    if fixture.revoke_on_render.swap(false, Ordering::SeqCst) {
        fixture.revoked.store(true, Ordering::SeqCst);
    }
    let count = fixture.renders.fetch_add(1, Ordering::SeqCst) + 1;
    (
        [(header::CONTENT_TYPE, "application/pdf")],
        format!("%PDF-1.7 reviewed fixture {count}"),
    )
        .into_response()
}

async fn request(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, HeaderMap, String) {
    request_as(app, method, path, body, "report-actor").await
}

async fn request_as(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<Value>,
    actor_token: &str,
) -> (StatusCode, HeaderMap, String) {
    request_with_scope(app, method, path, body, actor_token, None).await
}

async fn request_with_scope(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<Value>,
    actor_token: &str,
    expected: Option<(&str, &str)>,
) -> (StatusCode, HeaderMap, String) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {actor_token}"))
        .header(header::CONTENT_TYPE, "application/json");
    if let Some((organization, actor)) = expected {
        request = request
            .header("x-lumiere-organization-id", organization)
            .header("x-lumiere-expected-actor", actor);
    }
    let response = app
        .clone()
        .oneshot(
            request
                .body(
                    body.map(|value| Body::from(value.to_string()))
                        .unwrap_or_default(),
                )
                .unwrap(),
        )
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, 64 * 1024).await.unwrap();
    (
        parts.status,
        parts.headers,
        String::from_utf8(bytes.to_vec()).unwrap(),
    )
}

async fn test_app(
    fixture: &Arc<Fixture>,
) -> (Router, tokio::task::JoinHandle<()>, std::path::PathBuf) {
    let (state, server, directory) = test_state(fixture).await;
    let app = router().with_state(state).layer(CookieManagerLayer::new());
    (app, server, directory)
}

async fn test_state(
    fixture: &Arc<Fixture>,
) -> (
    Arc<AppState>,
    tokio::task::JoinHandle<()>,
    std::path::PathBuf,
) {
    crate::install_rustls_crypto_provider();
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(mock_stdb))
        .route(
            "/v1/database/test-module/call/get_ai_symbolic_report_run",
            post(program::lookup_report),
        )
        .route(
            "/v1/database/test-module/call/record_generated_owner_report",
            post(mock_record),
        )
        .route("/v1/render/private-pdf", post(mock_pdf))
        .with_state(fixture.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let directory =
        std::env::temp_dir().join(format!("expense-report-routes-{}", rand::random::<u64>()));
    let mut config = crate::session::test_support::test_config(Some("report-authority"));
    config.dev_mock_org_id = Some(42);
    config.stdb_host = base.clone();
    config.report_renderer_url = Some(base);
    config.report_artifact_store = crate::config::ReportArtifactStoreConfig::Local {
        root: directory.clone(),
    };
    (Arc::new(AppState::new(config)), server, directory)
}

#[tokio::test]
async fn expense_report_routes_preserve_original_bytes_and_reauthorize_reruns() {
    let fixture = Arc::new(Fixture::default());
    let (app, server, directory) = test_app(&fixture).await;
    let args = || Some(json!({"companyId":7,"date":"2026-07-14","timezone":"UTC"}));

    let (status, _, body) = request(&app, Method::POST, PREVIEW, args()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let preview: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(preview["scope"]["dateFrom"], "2026-07-01");
    assert_eq!(
        preview["report"]["total"],
        json!({"minorUnits":1234,"scale":0})
    );
    assert_eq!(preview["report"]["evidence"][0]["postedMoveId"], "933");

    let (status, headers, original) = request(&app, Method::POST, EXPORT, args()).await;
    assert_eq!(status, StatusCode::OK, "{original}");
    let first = (u64::MAX - 1).to_string();
    assert_eq!(headers["x-lumiere-owner-report-id"], first);
    let reopen = format!("/reports/history/{first}/pdf");
    let rerun = format!("/reports/history/{first}/rerun");
    assert_eq!(request(&app, Method::GET, &reopen, None).await.2, original);
    for (method, path) in [(Method::GET, &reopen), (Method::POST, &rerun)] {
        assert_eq!(
            request_as(&app, method, path, None, "report-other").await.0,
            StatusCode::NOT_FOUND
        );
    }

    let (status, headers, revised) = request(&app, Method::POST, &rerun, None).await;
    assert_eq!(status, StatusCode::OK, "{revised}");
    let second = u64::MAX.to_string();
    assert_eq!(headers["x-lumiere-owner-report-id"], second);
    assert_ne!(original, revised);
    assert_eq!(request(&app, Method::GET, &reopen, None).await.2, original);
    let history = format!("/reports/history?companyId=7&preferredReportId={second}");
    let (_, _, body) = request(&app, Method::GET, &history, None).await;
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()[0]["idText"],
        second
    );

    fixture.revoked.store(true, Ordering::SeqCst);
    assert_eq!(
        request(&app, Method::POST, PREVIEW, args()).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(&app, Method::GET, &reopen, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(&app, Method::POST, &rerun, None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(request(&app, Method::GET, &history, None).await.2, "[]");
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 3);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 2);

    server.abort();
    tokio::fs::remove_dir_all(directory).await.unwrap();
}

fn monthly_request() -> Value {
    json!({"companyId":7,"date":"2026-07-14","timezone":"UTC"})
}

async fn monthly(app: &Router, path: &str, body: Value) -> (StatusCode, HeaderMap, String) {
    let response = request_with_scope(
        app,
        Method::POST,
        path,
        Some(body),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert!(response.1[header::CACHE_CONTROL]
        .to_str()
        .unwrap()
        .contains("no-store"));
    response
}

#[tokio::test]
async fn symbolic_expense_preview_save_reopen_and_rerun_keep_the_private_design() {
    let fixture = Arc::new(Fixture::default());
    let (app, server, directory) = test_app(&fixture).await;
    let (status, _, body) = monthly(&app, SYMBOLIC_PREVIEW, monthly_request()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let preview: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(preview["design"], "monthly_expense_review_v1");
    assert_eq!(preview["summary"], SUMMARY);
    let source = &preview["source"];
    assert_eq!(source["generatedBy"], ACTOR);
    assert_eq!(source["scope"]["organizationId"], 42);
    assert_eq!(source["scope"]["companyId"], 7);
    assert_eq!(source["scope"]["dateFrom"], "2026-07-01");
    assert_eq!(source["currency"]["currencyId"], 3);
    assert_eq!(source["caveats"].as_array().unwrap().len(), 4);
    assert_eq!(
        source["report"],
        json!({"holdCount":0, "postedEvidenceCount":1, "excludedOtherCurrencyCount":0, "evidenceOmittedCount":0})
    );
    for private_key in ["expenseId", "sheetId", "postedMoveId", "minorUnits"] {
        assert!(!body.contains(private_key));
    }
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 0);
    assert!(fixture.saved.lock().unwrap().is_empty());

    let (status, headers, original) = monthly(&app, SYMBOLIC_EXPORT, monthly_request()).await;
    assert_eq!(status, StatusCode::OK, "{original}");
    assert_eq!(headers[header::CONTENT_TYPE], "application/pdf");
    assert!(original.starts_with("%PDF-"));
    let first = (u64::MAX - 1).to_string();
    assert_eq!(headers["x-lumiere-owner-report-id"], first);
    let reopen = format!("/reports/history/{first}/pdf");
    let rerun = format!("/reports/history/{first}/rerun");
    for (method, path) in [(Method::GET, &reopen), (Method::POST, &rerun)] {
        assert_eq!(
            request_as(&app, method, path, None, "report-other").await.0,
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(request(&app, Method::GET, &reopen, None).await.2, original);
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 2);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);
    let (status, headers, revised) = request(&app, Method::POST, &rerun, None).await;
    assert_eq!(status, StatusCode::OK, "{revised}");
    assert_eq!(headers["x-lumiere-owner-report-id"], u64::MAX.to_string());
    assert_ne!(original, revised);
    assert_eq!(request(&app, Method::GET, &reopen, None).await.2, original);
    {
        let mut saved = fixture.saved.lock().unwrap();
        let parameters = |row: &Value| {
            assert_eq!(row["rendererVersion"], "private_expense_review_v1");
            let raw = row["parametersJson"].as_str().unwrap();
            assert!(!raw.contains(SUMMARY));
            assert!(!raw.contains("2026-07"));
            assert!(!raw.contains("parentReportId"));
            assert!(!raw.contains("scope"));
            serde_json::from_str::<Value>(raw).unwrap()
        };
        let mut original = parameters(&saved[0]);
        let revised = parameters(&saved[1]);
        let symbolic = &original["symbolic"];
        assert!(symbolic["design"].is_object());
        assert!(symbolic["designDigest"].is_string());
        assert!(symbolic["privateDigest"].is_string());
        assert!(revised["symbolic"]["privateDigest"].is_string());
        assert_ne!(
            revised["symbolic"]["privateDigest"],
            symbolic["privateDigest"]
        );
        assert_eq!(
            revised["symbolic"]["designDigest"],
            symbolic["designDigest"]
        );
        // A broken binding must never downgrade into a native report rerun.
        original.as_object_mut().unwrap().remove("symbolic");
        saved[0]["parametersJson"] = Value::String(original.to_string());
    }
    let (status, _, body) = request(&app, Method::POST, &rerun, None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(!body.contains("%PDF-"));
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 3);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 2);
    assert_eq!(fixture.symbolic_renders.load(Ordering::SeqCst), 2);
    server.abort();
    tokio::fs::remove_dir_all(directory).await.unwrap();
}

#[tokio::test]
async fn symbolic_expense_rejects_mismatched_accounts_and_untrusted_inputs_before_reading() {
    let fixture = Arc::new(Fixture::default());
    fixture.deny_export.store(true, Ordering::SeqCst);
    let (app, server, _) = test_app(&fixture).await;
    // An account hint cannot turn local dev's anonymous fallback into a session.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(SYMBOLIC_PREVIEW)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-lumiere-organization-id", "42")
                .header("x-lumiere-expected-actor", ACTOR)
                .body(Body::from(monthly_request().to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    for expected in [None, Some(("43", ACTOR)), Some(("42", OTHER_ACTOR))] {
        let (status, headers, _) = request_with_scope(
            &app,
            Method::POST,
            SYMBOLIC_PREVIEW,
            Some(monthly_request()),
            "report-actor",
            expected,
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    }
    for key in [
        "scenario",
        "proposal",
        "summary",
        "design",
        "parentReportId",
    ] {
        let mut input = monthly_request();
        input[key] = json!("private-marker");
        let (status, _, body) = monthly(&app, SYMBOLIC_PREVIEW, input).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(!body.contains("private-marker"));
    }
    let array = json!([7, "2026-07-14", "UTC"]);
    assert_eq!(
        monthly(&app, SYMBOLIC_EXPORT, array).await.0,
        StatusCode::BAD_REQUEST
    );
    let mut other_company = monthly_request();
    other_company["companyId"] = json!(8);
    assert_eq!(
        monthly(&app, SYMBOLIC_PREVIEW, other_company).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        monthly(&app, SYMBOLIC_EXPORT, monthly_request()).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 0);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 0);
    assert!(fixture.saved.lock().unwrap().is_empty());
    assert_eq!(
        monthly(&app, SYMBOLIC_PREVIEW, monthly_request()).await.0,
        StatusCode::OK
    );
    server.abort();
}

#[tokio::test]
async fn symbolic_expense_rechecks_after_source_render_and_save_before_release() {
    let fixture = Arc::new(Fixture::default());
    let (app, server, directory) = test_app(&fixture).await;
    for (trigger, endpoint, expected_saved) in [
        (&fixture.revoke_on_read, SYMBOLIC_PREVIEW, 0),
        (&fixture.revoke_on_render, SYMBOLIC_EXPORT, 0),
        (&fixture.revoke_on_save, SYMBOLIC_EXPORT, 1),
    ] {
        fixture.revoked.store(false, Ordering::SeqCst);
        trigger.store(true, Ordering::SeqCst);
        let (status, headers, body) = monthly(&app, endpoint, monthly_request()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert!(!headers.contains_key("x-lumiere-owner-report-id"));
        assert!(!body.contains(SUMMARY));
        assert!(!body.contains("%PDF-"));
        assert!(!body.contains("933"));
        assert_eq!(fixture.saved.lock().unwrap().len(), expected_saved);
    }
    let first = u64::MAX - 1;
    let history = format!("/reports/history?companyId=7&preferredReportId={first}");
    assert_eq!(request(&app, Method::GET, &history, None).await.2, "[]");
    for (method, suffix) in [(Method::GET, "pdf"), (Method::POST, "rerun")] {
        let path = format!("/reports/history/{first}/{suffix}");
        assert_eq!(
            request(&app, method, &path, None).await.0,
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 3);
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 2);
    server.abort();
    tokio::fs::remove_dir_all(directory).await.unwrap();
}
