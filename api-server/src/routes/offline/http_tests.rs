//! Exercise the real credential, placement, membership and response boundaries.
use super::*;
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    routing::post,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tower::ServiceExt;

const ACTOR: &str = "abababababababababababababababababababababababababababababababab";

#[derive(Default)]
struct Fixture {
    revoke_on_snapshot: AtomicBool,
    revoked: AtomicBool,
    can_review: AtomicBool,
    revoke_on_review: AtomicBool,
}

async fn sql(
    State(fixture): State<Arc<Fixture>>,
    headers: HeaderMap,
    sql: String,
) -> ([(&'static str, &'static str); 1], Json<Value>) {
    let token = headers["authorization"].to_str().unwrap();
    let (selected, predicate) = sql
        .strip_prefix("SELECT ")
        .unwrap()
        .split_once(" FROM ")
        .unwrap();
    let table = predicate.split_whitespace().next().unwrap();
    if matches!(table, "organization" | "warehouse_sync_intent") {
        assert_eq!(token, "Bearer actor-token");
    } else {
        assert_eq!(token, "Bearer server-token");
    }
    let rows = match table {
        "organization" => vec![json!({"id":7})],
        "user_profile" => vec![
            json!({"identity":ACTOR, "organization_id":7,"is_active":true,"is_superuser":false}),
        ],
        "user_organization" => {
            assert!(sql.contains(ACTOR));
            vec![
                json!({"id":1,"organization_id":7,"company_id":9,"user_identity":ACTOR,"role_id":2,"is_active":true,"is_default":true}),
            ]
        }
        "role" => {
            let mut permissions = if fixture.revoked.load(Ordering::SeqCst) {
                vec![]
            } else {
                vec!["product_category:read", "warehouse_sync_intent:read"]
            };
            if fixture.can_review.load(Ordering::SeqCst) {
                permissions.extend(["stock_cycle_count:write", "stock_picking:write"]);
            }
            vec![
                json!({"id":2,"organization_id":7,"name":"Inventory","is_active":true,"permissions":permissions}),
            ]
        }
        "field_permission"
        | "user_role_assignment"
        | "org_permission"
        | "organization_reconstruction_fence" => vec![],
        "organization_commit_cursor" => vec![json!({"organization_id":7,"next_sequence":5})],
        "product_category" => {
            assert_eq!(
                predicate,
                "product_category WHERE organization_id = 7 LIMIT 10001"
            );
            assert!(!selected.contains("metadata"));
            if fixture.revoke_on_snapshot.load(Ordering::SeqCst) {
                fixture.revoked.store(true, Ordering::SeqCst);
            }
            vec![
                json!({"id":1,"organization_id":7,"company_id":{"some":9},"name":"Local","parent_id":null,"sequence":1,"deleted_at":null}),
                json!({"id":2,"organization_id":7,"company_id":{"some":8},"name":"Other","parent_id":null,"sequence":1,"deleted_at":null}),
                json!({"id":3,"organization_id":7,"company_id":{"none":[]},"name":"Shared","parent_id":null,"sequence":2,"deleted_at":null}),
                json!({"id":4,"organization_id":7,"company_id":9,"name":"Deleted","parent_id":null,"sequence":3,"deleted_at":{"some":123}}),
            ]
        }
        "warehouse_sync_intent" if predicate.contains("op_type = 'cycle_count_line'") => {
            let filter = predicate.strip_prefix("warehouse_sync_intent WHERE organization_id = 7 AND company_id = 9 AND op_type = 'cycle_count_line' AND ").unwrap();
            assert!(!selected.contains("device_id"));
            assert!(!selected.contains("idempotency_key"));
            if fixture.revoke_on_review.load(Ordering::SeqCst) {
                fixture.can_review.store(false, Ordering::SeqCst);
            }
            let proposal = |id: u64, reviewer: &str| {
                json!({
                    "id": id, "organization_id":7,"company_id":9,
                    "warehouse_id":3,"op_type":"cycle_count_line","create_uid":"cd".repeat(32),
                    "payload":"{\"qty_counted\":8}","status":"awaiting_approval",
                    "metadata":{"some":json!({"review":"manager","reviewer":reviewer,"private":"secret"}).to_string()}
                })
            };
            match filter {
                "status = 'awaiting_approval' LIMIT 200" => {
                    vec![proposal(10, &"ef".repeat(32)), proposal(11, ACTOR)]
                }
                "id = 10 LIMIT 2" => vec![proposal(10, &"ef".repeat(32))],
                "id = 11 LIMIT 2" => {
                    let mut row = proposal(11, ACTOR);
                    row["status"] = json!("approved");
                    vec![row]
                }
                other => panic!("unexpected review filter {other}"),
            }
        }
        "warehouse_sync_intent" => {
            assert!(predicate.contains(&format!(
                "organization_id = 7 AND company_id = 9 AND create_uid = 0x{ACTOR} AND idempotency_key = 'scan:123' LIMIT 2"
            )));
            assert!(selected.contains("metadata"));
            vec![json!({
                "id": u64::MAX,"organization_id":7,"company_id":9,
                "warehouse_id":3,"op_type":"barcode_scan","create_uid":ACTOR,
                "idempotency_key":"scan:123","device_id":{"some":"phone-1"},
                "payload":"{}","status":"pending","last_error":null,
                "metadata":{"some":"unrelated metadata"}
            })]
        }
        other => panic!("unexpected SQL table {other}"),
    };
    let columns: Vec<_> = if selected == "*" {
        rows.first()
            .and_then(Value::as_object)
            .map(|row| row.keys().map(String::as_str).collect())
            .unwrap_or_default()
    } else {
        selected.split(", ").collect()
    };
    let elements: Vec<_> = columns
        .iter()
        .map(|name| json!({"name":{"some":name}}))
        .collect();
    let cells: Vec<_> = rows
        .iter()
        .map(|row| columns.iter().map(|name| &row[*name]).collect::<Vec<_>>())
        .collect();
    (
        [("spacetime-identity", ACTOR)],
        Json(json!([{"schema":{"elements":elements},"rows":cells}])),
    )
}

async fn request(app: &Router, path: &str, expected: StatusCode) -> Vec<u8> {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/offline/{path}"))
                .header("authorization", "Bearer actor-token")
                .header("x-lumiere-expected-actor", ACTOR)
                .header("x-lumiere-organization-id", "7")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(status, expected, "{}", String::from_utf8_lossy(&bytes));
    bytes.to_vec()
}

async fn fixture_app() -> (Arc<Fixture>, Router, tokio::task::JoinHandle<()>) {
    let fixture = Arc::new(Fixture::default());
    let mock = Router::new()
        .route("/v1/database/test-module/sql", post(sql))
        .with_state(fixture.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let mut config = crate::session::test_support::test_config(Some("server-token"));
    config.stdb_host = format!("http://{address}");
    let app = router()
        .layer(tower_cookies::CookieManagerLayer::new())
        .with_state(Arc::new(AppState::new(config)));

    (fixture, app, server)
}

#[tokio::test]
async fn warehouse_receipts_require_verified_membership_and_device() {
    let (fixture, app, server) = fixture_app().await;
    let path = "warehouse/receipts?companyId=9&deviceId=phone-1&idempotencyKey=scan:123";
    let receipt = request(&app, path, StatusCode::OK).await;
    let receipt: Value = serde_json::from_slice(&receipt).unwrap();
    assert_eq!(receipt[0]["id"], u64::MAX.to_string());
    assert_eq!(receipt[0]["createUid"], ACTOR);
    assert!(receipt[0].get("metadata").is_none());
    request(
        &app,
        &path.replace("phone-1", "phone-2"),
        StatusCode::CONFLICT,
    )
    .await;
    request(
        &app,
        &path.replace("companyId=9", "companyId=8"),
        StatusCode::FORBIDDEN,
    )
    .await;
    request(
        &app,
        &format!("{path}&actorId={ACTOR}"),
        StatusCode::BAD_REQUEST,
    )
    .await;
    fixture.revoked.store(true, Ordering::SeqCst);
    request(&app, path, StatusCode::FORBIDDEN).await;
    server.abort();
}

#[tokio::test]
async fn warehouse_reviews_require_current_grants_and_exact_assignment() {
    let (fixture, app, server) = fixture_app().await;
    let path = "warehouse/reviews?companyId=9";
    request(&app, path, StatusCode::FORBIDDEN).await;
    fixture.can_review.store(true, Ordering::SeqCst);
    request(&app, "warehouse/reviews?companyId=8", StatusCode::FORBIDDEN).await;
    request(
        &app,
        "warehouse/reviews?companyId=09",
        StatusCode::BAD_REQUEST,
    )
    .await;
    request(
        &app,
        &format!("{path}&reviewer={ACTOR}"),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let response = request(&app, path, StatusCode::OK).await;
    assert_eq!(
        serde_json::from_slice::<Value>(&response).unwrap(),
        json!([{
            "id":"11","warehouseId":"3","organizationId":"7","companyId":"9",
            "payload":"{\"qty_counted\":8}","createUid":"cd".repeat(32),"status":"awaiting_approval"
        }])
    );
    request(
        &app,
        &format!("{path}&intentId=01"),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let other = request(&app, &format!("{path}&intentId=10"), StatusCode::OK).await;
    assert_eq!(other, b"[]");
    let exact = request(&app, &format!("{path}&intentId=11"), StatusCode::OK).await;
    let exact: Value = serde_json::from_slice(&exact).unwrap();
    assert_eq!(exact[0]["id"], "11");
    assert_eq!(exact[0]["status"], "approved");
    assert!(exact[0].get("metadata").is_none());
    fixture.revoke_on_review.store(true, Ordering::SeqCst);
    let response = request(&app, path, StatusCode::FORBIDDEN).await;
    assert!(!String::from_utf8_lossy(&response).contains("qty_counted"));
    server.abort();
}

#[tokio::test]
async fn authenticated_scope_snapshot_and_mid_read_revocation() {
    let (fixture, app, server) = fixture_app().await;
    request(
        &app,
        "product-categories/scope?organizationId=8",
        StatusCode::BAD_REQUEST,
    )
    .await;
    request(
        &app,
        "product-categories/scope?companyId=8",
        StatusCode::FORBIDDEN,
    )
    .await;
    let discovery = request(&app, "product-categories/scope?companyId=9", StatusCode::OK).await;
    let discovery: Value = serde_json::from_slice(&discovery).unwrap();
    let scope = &discovery["scope"];
    assert_eq!(scope["actorId"], ACTOR);
    assert_eq!(scope["companyId"], "9");
    let version = scope["authorizationVersion"].as_str().unwrap();
    let args = format!("companyId=9&authorizationVersion={version}");
    request(
        &app,
        &format!("product-categories/grant?{args}"),
        StatusCode::NOT_FOUND,
    )
    .await;
    let snapshot = format!("product-categories/snapshot?{args}");
    let read = request(&app, &snapshot, StatusCode::OK).await;
    let read: Value = serde_json::from_slice(&read).unwrap();
    let rows = read["rows"].as_array().unwrap();
    assert_eq!(read["cursor"], "4");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["name"], "Local");
    assert_eq!(rows[1]["name"], "Shared");
    assert!(rows[1]["company_id"].is_null());
    assert!(rows.iter().all(|row| row.get("deleted_at").is_none()));

    fixture.revoke_on_snapshot.store(true, Ordering::SeqCst);
    let response = request(&app, &snapshot, StatusCode::FORBIDDEN).await;
    assert!(!String::from_utf8_lossy(&response).contains("Local"));
    server.abort();
}
