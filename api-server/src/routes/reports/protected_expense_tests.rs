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

const ACTOR: &str = "abababababababababababababababababababababababababababababababab";
const OTHER_ACTOR: &str = "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
const PREVIEW: &str = "/reports/expense_posting_review_v1/preview";
const EXPORT: &str = "/reports/expense_posting_review_v1/pdf";

#[derive(Default)]
struct Fixture {
    revoked: AtomicBool,
    reads: AtomicUsize,
    renders: AtomicUsize,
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
        vec![
            json!({"id":1,"organizationId":42,"isActive":true,"permissions":[
                "report:read","report:export","hr_expense:read","expense_sheet:read","account_move:read"
            ]}),
        ]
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

async fn mock_record(State(fixture): State<Arc<Fixture>>, Json(args): Json<Value>) -> StatusCode {
    assert_eq!(args[0], 42);
    assert_eq!(args[1], 7);
    let params = &args[2];
    let watermark: Value =
        serde_json::from_str(params["source_watermark_json"].as_str().unwrap()).unwrap();
    assert_eq!(watermark["sourceRows"], json!([]));
    let mut saved = fixture.saved.lock().unwrap();
    let id = (u64::MAX - 1) + saved.len() as u64;
    saved.push(json!({
        "id": id, "companyId": 7, "reportKey": params["report_key"],
        "schemaVersion": 1, "outputHash": params["output_hash"],
        "rendererVersion": "test", "documentId": 99,"artifactKey": params["artifact_key"],
        "parametersJson": params["parameters_json"], "correlationId": params["correlation_id"],
        "generatedAt": {"microsSinceUnixEpoch": 1_000_000}
    }));
    StatusCode::NO_CONTENT
}

async fn mock_pdf(State(fixture): State<Arc<Fixture>>, Json(request): Json<Value>) -> Response {
    let html = request["html"].as_str().unwrap();
    assert!(html.contains("Content-Security-Policy"));
    assert!(html.contains("default-src 'none'; style-src 'unsafe-inline'"));
    assert!(html.contains("Expense 991"));
    assert!(html.contains("Posted entry 933"));
    assert!(html.contains("Total: 1234"));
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
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::AUTHORIZATION, format!("Bearer {actor_token}"))
                .header(header::CONTENT_TYPE, "application/json")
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

#[tokio::test]
async fn expense_report_routes_preserve_original_bytes_and_reauthorize_reruns() {
    crate::install_rustls_crypto_provider();
    let fixture = Arc::new(Fixture::default());
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(mock_stdb))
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
    config.stdb_host = base.clone();
    config.report_renderer_url = Some(base);
    config.report_artifact_store = crate::config::ReportArtifactStoreConfig::Local {
        root: directory.clone(),
    };
    let app = router()
        .with_state(Arc::new(AppState::new(config)))
        .layer(CookieManagerLayer::new());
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
