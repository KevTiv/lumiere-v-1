use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::{
    Json, Router,
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
};
use lumiere_desktop_client::{
    ClientError, DesktopClient,
    purchase_orders::{PurchaseOrderCheckpoint, PurchaseOrderError, PurchaseOrderInput},
};
use serde_json::{Value, json};
use tokio::net::TcpListener;

const ACTOR: &str = "ab0123456789abcdab0123456789abcdab0123456789abcdab0123456789abcd";
const VENDOR_ID: u64 = 9_007_199_254_740_993;
const ORDER_ID: u64 = 9_007_199_254_740_999;
const HASH: &str = "sha256:ec644d5c2c3fbacdf8bc439e4173425cae998878b7446f85af3027ffc778add5";

#[derive(Default)]
struct History {
    receipt: Option<Value>,
    calls: Vec<Value>,
    reads: usize,
    defer_receipt: bool,
    choice_changed: bool,
}

type Fixture = Arc<Mutex<History>>;

async fn fixture() -> (String, Fixture, DesktopClient) {
    let history = Fixture::default();
    let router = Router::new()
        .route("/api/session/field-access", get(access))
        .route("/api/query/companies", get(companies))
        .route("/api/query/user-organization", get(membership))
        .route("/api/query/contacts", get(vendors))
        .route("/api/query/pricelists", get(pricelists))
        .route("/api/query/account-payment-terms", get(terms))
        .route("/api/query/purchase-order-creations", get(read_receipt))
        .route(
            "/api/operations/erp.create_purchase_order_once",
            post(create),
        )
        .with_state(history.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let client = DesktopClient::new(&origin).unwrap();
    client.connect("order-fixture".into()).await.unwrap();
    (origin, history, client)
}

async fn access() -> Json<Value> {
    Json(json!({
        "identityHex": ACTOR, "organizationId": 7,
        "fieldAccess": {
            "identityHex": ACTOR, "organizationId": 7, "roleName": "Purchaser",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "orgPermissions": [], "fieldPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": 101, "name": "Primary", "organizationId": 7, "isParent": true},
        {"id": 102, "name": "Sibling", "organizationId": 7, "isParent": false},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [{"organizationId": 7, "isActive": true, "companyId": 101}]}))
}

async fn vendors() -> Json<Value> {
    Json(json!({"data": [
        {"id":VENDOR_ID,"organizationId":7,"companyId":null,"isVendor":true,"name":"Vendor"},
        {"id":2,"organizationId":7,"companyId":102,"isVendor":true,"name":"Other company"},
        {"id":3,"organizationId":7,"isVendor":true,"name":"Company withheld"},
        {"id":4,"organizationId":7,"companyId":null,"name":"Vendor type withheld"},
    ]}))
}

async fn pricelists(State(history): State<Fixture>) -> Json<Value> {
    let currency = if history.lock().unwrap().choice_changed {
        42
    } else {
        12
    };
    Json(json!({"data": [
        {"id":10,"organizationId":7,"companyId":101,"isActive":true,"name":"Main","currencyId":currency},
        {"id":11,"organizationId":7,"companyId":102,"isActive":true,"name":"Foreign","currencyId":12},
    ]}))
}

async fn terms() -> Json<Value> {
    Json(json!({"data": [
        {"id":19,"organizationId":7,"isActive":true,"name":"Net 30"},
        {"id":20,"organizationId":7,"isActive":false,"name":"Archived"},
    ]}))
}

async fn read_receipt(
    State(history): State<Fixture>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    assert_eq!(query.get("companyId").map(String::as_str), Some("101"));
    assert_eq!(
        query.get("operationKey").map(String::as_str),
        Some("draft-order-1")
    );
    let mut history = history.lock().unwrap();
    history.reads += 1;
    Json(json!({"data": history.receipt.iter().collect::<Vec<_>>()}))
}

fn receipt() -> Value {
    json!({
        "id":"7:101:draft-order-1", "organization_id":7, "company_id":"101",
        "operation_key":"draft-order-1", "payload_hash":HASH,
        "purchase_order_id":ORDER_ID.to_string(), "created_by":{"__identity__":format!("0x{ACTOR}")}
    })
}

async fn create(State(history): State<Fixture>, Json(command): Json<Value>) -> StatusCode {
    let mut history = history.lock().unwrap();
    history.calls.push(command);
    if !history.defer_receipt {
        history.receipt = Some(receipt());
    }
    StatusCode::BAD_GATEWAY
}

fn input() -> PurchaseOrderInput {
    PurchaseOrderInput {
        vendor_id: VENDOR_ID,
        pricelist_id: 10,
        payment_term_id: Some(19),
        vendor_reference: Some("V-29".into()),
        origin: Some("REQ-7".into()),
        notes: Some("Fixture notes".into()),
        expected_delivery: Some("2027-01-01".into()),
    }
}

async fn checkpoint(client: &DesktopClient) -> PurchaseOrderCheckpoint {
    let choices = client.load_purchase_order_choices().await.unwrap();
    assert_eq!(choices.data.vendors.len(), 1);
    assert_eq!(choices.data.pricelists.len(), 1);
    assert_eq!(choices.data.terms.len(), 1);
    client
        .prepare_purchase_order(&choices, "draft-order-1".into(), input())
        .unwrap()
}

#[tokio::test]
async fn verifies_lost_response_and_emits_one_exact_keyed_command() {
    let (_, history, client) = fixture().await;
    let checkpoint = checkpoint(&client).await;
    let scope = client.snapshot().unwrap().scope;
    assert_eq!(
        client
            .create_purchase_order(scope, &checkpoint)
            .await
            .unwrap()
            .data,
        ORDER_ID
    );
    assert_eq!(
        client
            .create_purchase_order(scope, &checkpoint)
            .await
            .unwrap()
            .data,
        ORDER_ID
    );
    let history = history.lock().unwrap();
    assert_eq!(history.calls.len(), 1);
    let command = &history.calls[0];
    assert_eq!(command["companyId"], 101);
    assert_eq!(command["params"]["operation_key"], "draft-order-1");
    assert_eq!(command["params"]["partner_id"].as_u64(), Some(VENDOR_ID));
    assert_eq!(command["params"]["payment_term_id"]["some"], 19);
    assert_eq!(
        command["params"]["date_planned"]["some"]["__timestamp_micros_since_unix_epoch__"],
        1_798_761_600_000_000_i64
    );
    assert!(command.get("organizationId").is_none());
}

#[tokio::test]
async fn restores_unconfirmed_attempt_and_checks_without_resending() {
    let (origin, history, client) = fixture().await;
    history.lock().unwrap().defer_receipt = true;
    let checkpoint = checkpoint(&client).await;
    let scope = client.snapshot().unwrap().scope;
    assert_eq!(
        client
            .create_purchase_order(scope, &checkpoint)
            .await
            .unwrap_err(),
        PurchaseOrderError::Unconfirmed
    );
    history.lock().unwrap().receipt = Some(receipt());
    let restored = DesktopClient::new(&origin).unwrap();
    let scope = restored
        .connect("order-fixture".into())
        .await
        .unwrap()
        .scope;
    let serialized = serde_json::to_string(&checkpoint).unwrap();
    let recovered = serde_json::from_str(&serialized).unwrap();
    assert_eq!(
        restored
            .check_purchase_order(scope, &recovered)
            .await
            .unwrap()
            .data,
        Some(ORDER_ID)
    );
    assert_eq!(history.lock().unwrap().calls.len(), 1);
}

#[tokio::test]
async fn changed_choices_stale_scope_and_wrong_receipt_cannot_dispatch() {
    let (_, history, client) = fixture().await;
    let checkpoint = checkpoint(&client).await;
    let scope = client.snapshot().unwrap().scope;
    history.lock().unwrap().choice_changed = true;
    assert_eq!(
        client
            .create_purchase_order(scope, &checkpoint)
            .await
            .unwrap_err(),
        PurchaseOrderError::ChoicesChanged
    );
    let mut changed = receipt();
    changed["payload_hash"] = json!(format!("sha256:{}", "a".repeat(64)));
    history.lock().unwrap().receipt = Some(changed);
    assert_eq!(
        client
            .create_purchase_order(scope, &checkpoint)
            .await
            .unwrap_err(),
        PurchaseOrderError::Client(ClientError::InvalidResponse)
    );
    let current = client.select_company(102).unwrap().scope;
    assert_eq!(
        client
            .check_purchase_order(scope, &checkpoint)
            .await
            .unwrap_err(),
        PurchaseOrderError::Client(ClientError::Stale)
    );
    assert_eq!(
        client
            .check_purchase_order(current, &checkpoint)
            .await
            .unwrap_err(),
        PurchaseOrderError::WrongScope
    );
    assert!(history.lock().unwrap().calls.is_empty());
}
