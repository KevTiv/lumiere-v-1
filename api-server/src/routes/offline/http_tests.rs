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
    warehouse_shell_access: AtomicBool,
    revoke_on_shell_snapshot: AtomicBool,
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
            if fixture.warehouse_shell_access.load(Ordering::SeqCst)
                && !fixture.revoked.load(Ordering::SeqCst)
            {
                permissions.extend([
                    "product:read",
                    "stock_location:read",
                    "stock_cycle_count:read",
                    "warehouse:read",
                ]);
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
        "product" => {
            if fixture.revoke_on_shell_snapshot.load(Ordering::SeqCst) {
                fixture.revoked.store(true, Ordering::SeqCst);
            }
            vec![
                json!({"id":101,"organization_id":7,"name":"Coffee Beans","default_code":{"some":"CB-01"},"barcode":{"some":"123456"},"categ_id":1,"uom_id":5,"active":true}),
                json!({"id":102,"organization_id":7,"name":"Archived SKU","default_code":{"none":[]},"barcode":{"none":[]},"categ_id":1,"uom_id":5,"active":false}),
            ]
        }
        "stock_location" => vec![
            json!({"id":201,"organization_id":7,"company_id":{"some":9},"name":"Bin A1","complete_name":{"some":"WH/Bin A1"},"usage":"internal","barcode":{"some":"LOC-A1"},"active":true}),
            json!({"id":202,"organization_id":7,"company_id":{"some":8},"name":"Foreign Bin","complete_name":{"some":"WH2/Bin"},"usage":"internal","barcode":{"none":[]},"active":true}),
            json!({"id":203,"organization_id":7,"company_id":{"none":[]},"name":"Shared Dock","complete_name":{"some":"Shared Dock"},"usage":"internal","barcode":{"none":[]},"active":true}),
        ],
        "stock_cycle_count" => vec![
            json!({"id":301,"organization_id":7,"company_id":9,"name":"Active Count","state":"in_progress","location_id":201,"updated_at":{"microsSinceUnixEpoch":1_700_000_000_000_000u64}}),
            json!({"id":302,"organization_id":7,"company_id":9,"name":"Closed Count","state":"posted","location_id":201,"updated_at":{"microsSinceUnixEpoch":1_700_000_000_000_000u64}}),
            json!({"id":303,"organization_id":7,"company_id":8,"name":"Foreign Company Count","state":"in_progress","location_id":202,"updated_at":{"microsSinceUnixEpoch":1_700_000_000_000_000u64}}),
        ],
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

#[tokio::test]
async fn warehouse_shell_enforces_company_scope_active_sessions_and_mid_read_revocation() {
    let (fixture, app, server) = fixture_app().await;
    // Without full warehouse reference permissions, shell scope fails closed.
    request(
        &app,
        "warehouse/shell/scope?companyId=9",
        StatusCode::FORBIDDEN,
    )
    .await;

    fixture.warehouse_shell_access.store(true, Ordering::SeqCst);
    request(
        &app,
        "warehouse/shell/scope?companyId=8",
        StatusCode::FORBIDDEN,
    )
    .await;
    request(
        &app,
        "warehouse/shell/scope?organizationId=8",
        StatusCode::BAD_REQUEST,
    )
    .await;

    let discovery = request(&app, "warehouse/shell/scope?companyId=9", StatusCode::OK).await;
    let discovery: Value = serde_json::from_slice(&discovery).unwrap();
    assert_eq!(discovery["resource"], "warehouse-shell");
    let scope = &discovery["scope"];
    assert_eq!(scope["companyId"], "9");
    let version = scope["authorizationVersion"].as_str().unwrap();
    let args = format!("companyId=9&authorizationVersion={version}");

    request(
        &app,
        &format!("warehouse/shell/grant?{args}"),
        StatusCode::NOT_FOUND,
    )
    .await;

    let snapshot_bytes = request(
        &app,
        &format!("warehouse/shell/snapshot?{args}"),
        StatusCode::OK,
    )
    .await;
    let snapshot: Value = serde_json::from_slice(&snapshot_bytes).unwrap();
    assert_eq!(snapshot["kind"], "warehouse_shell_snapshot");
    assert_eq!(snapshot["categories"].as_array().unwrap().len(), 2);
    assert_eq!(snapshot["products"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["products"][0]["id"], "101");
    assert_eq!(snapshot["locations"].as_array().unwrap().len(), 2);
    assert!(snapshot["locations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|loc| loc["id"] != "202"));
    let sessions = snapshot["activeSessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "301");
    assert_eq!(sessions[0]["state"], "in_progress");

    // Mid-read permission revocation fails closed with zero leaked data.
    fixture
        .revoke_on_shell_snapshot
        .store(true, Ordering::SeqCst);
    let denied = request(
        &app,
        &format!("warehouse/shell/snapshot?{args}"),
        StatusCode::FORBIDDEN,
    )
    .await;
    assert!(!String::from_utf8_lossy(&denied).contains("Coffee Beans"));
    server.abort();
}

#[tokio::test]
async fn warehouse_shell_grant_issues_signed_es256_grant_for_authorized_company() {
    use ring::{
        rand::SystemRandom,
        signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
    };
    let pkcs8 =
        EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
            .unwrap();
    let signer = Arc::new(
        crate::offline::grant::OfflineGrantSigner::new(
            pkcs8.as_ref(),
            "wh-k1".into(),
            "test-deployment".into(),
            "https://erp.example".into(),
            3600,
        )
        .unwrap(),
    );
    let fixture = Arc::new(Fixture::default());
    fixture.warehouse_shell_access.store(true, Ordering::SeqCst);
    let mock = Router::new()
        .route("/v1/database/test-module/sql", post(sql))
        .with_state(fixture.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let mut config = crate::session::test_support::test_config(Some("server-token"));
    config.stdb_host = format!("http://{address}");
    config.offline_grants = Some(signer);
    let app = router()
        .layer(tower_cookies::CookieManagerLayer::new())
        .with_state(Arc::new(AppState::new(config)));

    let discovery = request(&app, "warehouse/shell/scope?companyId=9", StatusCode::OK).await;
    let discovery: Value = serde_json::from_slice(&discovery).unwrap();
    let version = discovery["scope"]["authorizationVersion"].as_str().unwrap();
    let grant_bytes = request(
        &app,
        &format!("warehouse/shell/grant?companyId=9&authorizationVersion={version}"),
        StatusCode::OK,
    )
    .await;
    let grant: Value = serde_json::from_slice(&grant_bytes).unwrap();
    assert_eq!(grant["version"], 1);
    assert_eq!(grant["algorithm"], "ES256");
    assert_eq!(grant["keyId"], "wh-k1");
    assert!(grant["payload"].as_str().is_some_and(|p| !p.is_empty()));
    assert!(grant["signature"].as_str().is_some_and(|s| !s.is_empty()));
    server.abort();
}
