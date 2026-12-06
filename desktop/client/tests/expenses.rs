use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use lumiere_desktop_client::expenses::{ExpenseError, StandardExpenseInput};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;

const ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdea";
const ORG: u64 = 7;
const COMPANY: u64 = 9_007_199_254_740_993;
const OTHER_COMPANY: u64 = 11;
const EMPLOYEE: u64 = 9_007_199_254_740_994;
const CURRENCY: u64 = 53;
const PRICE_LIST: u64 = 61;
const ID: u64 = 9_007_199_254_740_997;
const REQUEST_ID: &str = "expense-48a5f6df-4436-4efb-9886-31e7127d9207";
const DATE: i64 = 1_798_675_200_000_000;

#[derive(Clone, Default)]
struct Fixture {
    mode: Arc<AtomicU8>,
    submitted: Arc<Mutex<Vec<Value>>>,
    rows: Arc<Mutex<Vec<Value>>>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self::default();
        let routes = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/employees", get(employees))
            .route("/api/query/pricelists", get(pricelists))
            .route("/api/query/expenses", get(expenses))
            .route("/api/bootstrap/currencies", get(currencies))
            .route("/api/authoritative/expenses/:id", get(expense))
            .route("/api/operations/erp.create_expense", post(create))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect("owner".into()).await.unwrap();
        (fixture, client)
    }

    fn set_rows(&self, rows: Vec<Value>) {
        *self.rows.lock().unwrap() = rows;
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    organization_id: u64,
    company_id: u64,
}

fn request_scope(headers: &HeaderMap, query: CompanyQuery) {
    assert_eq!(query.organization_id, ORG);
    assert!(matches!(query.company_id, COMPANY | OTHER_COMPANY));
    assert!(matches!(
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok()),
        Some("Bearer owner" | "Bearer second")
    ));
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    let identity = match headers.get("authorization").unwrap().to_str().unwrap() {
        "Bearer owner" => ACTOR,
        "Bearer second" => OTHER_ACTOR,
        _ => panic!("fixture requires a bearer"),
    };
    Json(json!({
        "identityHex": identity, "organizationId": ORG,
        "fieldAccess": {
            "identityHex": identity, "organizationId": ORG, "roleName": "Owner",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "orgPermissions": [], "fieldPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": COMPANY.to_string(), "name": "Primary", "organizationId": ORG, "isParent": true},
        {"id": OTHER_COMPANY, "name": "Secondary", "organizationId": ORG, "isParent": false},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [
        {"organizationId": ORG, "isActive": true, "companyId": COMPANY.to_string()},
    ]}))
}

async fn employees(headers: HeaderMap, Query(query): Query<CompanyQuery>) -> Json<Value> {
    request_scope(&headers, query);
    Json(json!({"data": [
        {"id": EMPLOYEE.to_string(), "name": "Operator", "organizationId": ORG, "companyId": COMPANY.to_string()},
        {"id": 2, "name": "Other employee", "organizationId": ORG, "companyId": OTHER_COMPANY},
        {"id": 3, "name": "Foreign employee", "organizationId": 99, "companyId": COMPANY},
        {"id": 4, "name": "Masked company", "organizationId": ORG},
    ]}))
}

async fn pricelists(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<CompanyQuery>,
) -> Json<Value> {
    request_scope(&headers, query);
    let currency = if fixture.mode.load(Ordering::SeqCst) == 3 {
        99
    } else {
        CURRENCY
    };
    Json(json!({"data": [
        {"id": PRICE_LIST, "name": "Local price list", "organizationId": ORG, "companyId": COMPANY.to_string(), "currencyId": currency, "isActive": true},
        {"id": 62, "name": "Shared price list", "organization_id": ORG, "company_id": {"none":[]}, "currency_id": CURRENCY, "is_active": true},
        {"id": 63, "name": "Other company", "organizationId": ORG, "companyId": OTHER_COMPANY, "currencyId": CURRENCY, "isActive": true},
        {"id": 64, "name": "Inactive", "organizationId": ORG, "companyId": COMPANY, "currencyId": CURRENCY, "isActive": false},
        {"id": 65, "name": "Masked company", "organizationId": ORG, "currencyId": CURRENCY, "isActive": true},
    ]}))
}

async fn expenses(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<CompanyQuery>,
) -> Json<Value> {
    request_scope(&headers, query);
    Json(json!({"data": &*fixture.rows.lock().unwrap()}))
}

async fn currencies(State(fixture): State<Fixture>, headers: HeaderMap) -> Response {
    assert_eq!(headers["authorization"], "Bearer owner");
    if fixture.mode.load(Ordering::SeqCst) == 6 {
        return StatusCode::FORBIDDEN.into_response();
    }
    Json(json!({"data": [{"id": CURRENCY, "code": "RWF"}]})).into_response()
}

async fn expense(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<CompanyQuery>,
    Path(id): Path<u64>,
) -> Response {
    request_scope(&headers, query);
    if id != ID || fixture.mode.load(Ordering::SeqCst) == 4 {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut record = saved_row();
    if fixture.mode.load(Ordering::SeqCst) == 5 {
        record["unitAmount"] = json!(19.74);
    }
    Json(json!({"data": record})).into_response()
}

async fn create(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers.get("authorization").unwrap(), "Bearer owner");
    fixture.submitted.lock().unwrap().push(body);
    match fixture.mode.load(Ordering::SeqCst) {
        1 => StatusCode::BAD_GATEWAY.into_response(),
        2 => StatusCode::FORBIDDEN.into_response(),
        5 => {
            fixture.set_rows(vec![saved_row()]);
            StatusCode::OK.into_response()
        }
        _ => {
            fixture.set_rows(vec![saved_row()]);
            // Simulate a reply lost after commit. Only readback can verify success.
            StatusCode::BAD_GATEWAY.into_response()
        }
    }
}

fn input() -> StandardExpenseInput {
    StandardExpenseInput {
        request_id: REQUEST_ID.into(),
        employee_id: EMPLOYEE,
        pricelist_id: PRICE_LIST,
        name: "Transport".into(),
        date: "2026-12-31".into(),
        unit_amount: "19.73".into(),
        quantity: "2.5".into(),
    }
}

fn saved_row() -> Value {
    json!({
        "id": ID.to_string(),
        "organizationId": ORG,
        "companyId": COMPANY.to_string(),
        "employeeId": EMPLOYEE.to_string(),
        "currencyId": CURRENCY,
        "name": "Transport",
        "date": { "__timestamp_micros_since_unix_epoch__": DATE },
        "unitAmount": 19.73,
        "quantity": 2.5,
        "totalAmount": 49.325,
        "lineKind": {"standard":[]},
        "paymentMode": {"outOfPocket":[]},
        "clientRequestId": REQUEST_ID,
        "hasReceipt": false,
        "attachmentIds": [],
        "taxIds": [],
        "description": null,
        "merchantKey": null,
        "productId": null,
        "accountId": null,
        "analyticAccountId": null,
        "projectId": null,
        "mileageDistance": null,
        "mileageRateId": null,
        "perDiemDays": null,
        "perDiemRateId": null,
        "state": {"draft":[]},
    })
}

#[tokio::test]
async fn company_scope_and_field_masks_keep_lists_and_choices_precise() {
    let (fixture, client) = Fixture::start().await;
    let mut local = saved_row();
    local["totalAmount"] = serde_json::from_str("9999999999999.12345").unwrap();
    let mut sibling = local.clone();
    sibling["companyId"] = json!(OTHER_COMPANY);
    let masked = json!({"id": 81, "name": "Other visible row", "organizationId": ORG, "companyId": COMPANY });
    fixture.set_rows(vec![sibling, local, masked]);
    let list = client.read_expenses(2).await.unwrap();
    assert_eq!(
        list.data.iter().map(|row| row.id).collect::<Vec<_>>(),
        [ID, 81]
    );
    assert_eq!(
        list.data[0].total_amount.as_deref(),
        Some("9999999999999.12345")
    );
    assert_eq!(list.data[1].total_amount, None);
    assert_eq!(list.data[0].currency_code.as_deref(), Some("RWF"));
    assert!(list.data[1].currency_code.is_none());
    fixture.mode.store(6, Ordering::SeqCst);
    let without_catalog = client.read_expenses(2).await.unwrap();
    assert_eq!(without_catalog.data[0].currency_id, Some(CURRENCY));
    assert!(without_catalog.data[0].currency_code.is_none());
    fixture.mode.store(0, Ordering::SeqCst);
    let options = client.load_expense_options().await.unwrap();
    assert_eq!(
        options
            .data
            .employees
            .iter()
            .map(|row| row.id)
            .collect::<Vec<_>>(),
        [EMPLOYEE]
    );
    assert_eq!(
        options
            .data
            .pricelists
            .iter()
            .map(|row| row.id)
            .collect::<Vec<_>>(),
        [PRICE_LIST, 62]
    );

    client.select_company(OTHER_COMPANY).unwrap();
    assert_eq!(
        client.prepare_standard_expense(&options, input()).err(),
        Some(ExpenseError::Client(ClientError::Stale)),
    );
}

#[tokio::test]
async fn exact_saved_effect_confirms_lost_response_and_keeps_canonical_command() {
    let (fixture, client) = Fixture::start().await;
    let options = client.load_expense_options().await.unwrap();
    let mut attempt = client.prepare_standard_expense(&options, input()).unwrap();
    let confirmed = client.save_standard_expense(&mut attempt).await.unwrap();
    assert_eq!(confirmed.data, ID);
    assert!(attempt.was_dispatched());
    assert_eq!(
        client
            .save_standard_expense(&mut attempt)
            .await
            .unwrap()
            .data,
        ID
    );
    let requests = fixture.submitted.lock().unwrap();
    assert_eq!(requests.len(), 1);
    let payload = &requests[0]["params"];
    assert_eq!(requests[0].as_object().unwrap().len(), 1);
    assert_eq!(payload["company_id"], json!({"some": COMPANY}));
    assert_eq!(payload["employee_id"], EMPLOYEE);
    assert_eq!(payload["currency_id"], CURRENCY);
    assert_eq!(
        payload["date"],
        json!({"__timestamp_micros_since_unix_epoch__": DATE})
    );
    assert_eq!(payload["client_request_id"], json!({"some": REQUEST_ID}));
    assert_eq!(payload["attachment_ids"], json!([]));
    assert_eq!(payload["payment_mode"], json!({"outOfPocket": []}));
}

#[tokio::test]
async fn unknown_attempt_restores_check_only_and_stays_bound_to_original_actor() {
    let (fixture, client) = Fixture::start().await;
    fixture.mode.store(1, Ordering::SeqCst);
    let options = client.load_expense_options().await.unwrap();
    let mut attempt = client.prepare_standard_expense(&options, input()).unwrap();
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::Unconfirmed)
    );
    assert_eq!(
        client.check_standard_expense(&attempt).await.unwrap().data,
        None
    );
    // Persist the exact submitted envelope as the window does before restoring.
    let bytes = serde_json::to_vec(&attempt.checkpoint()).unwrap();
    let checkpoint = serde_json::from_slice(&bytes).unwrap();
    client.connect("second".into()).await.unwrap();
    assert_eq!(
        client.restore_standard_expense(checkpoint).err(),
        Some(ExpenseError::WrongScope)
    );
    client.connect("owner".into()).await.unwrap();
    let mut restored = client
        .restore_standard_expense(serde_json::from_slice(&bytes).unwrap())
        .unwrap();
    assert_eq!(
        client.save_standard_expense(&mut restored).await.err(),
        Some(ExpenseError::Unconfirmed)
    );
    fixture.set_rows(vec![saved_row()]);
    assert_eq!(
        client.check_standard_expense(&restored).await.unwrap().data,
        Some(ID)
    );
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn explicit_retry_recovers_checkpoint_persisted_before_dispatch() {
    let (fixture, client) = Fixture::start().await;
    let options = client.load_expense_options().await.unwrap();
    let prepared = client.prepare_standard_expense(&options, input()).unwrap();
    let checkpoint = prepared.checkpoint();
    client.sign_out();
    client.connect("owner".into()).await.unwrap();
    let restored = client.restore_standard_expense(checkpoint.clone()).unwrap();
    assert_eq!(
        client.check_standard_expense(&restored).await.unwrap().data,
        None
    );
    assert!(fixture.submitted.lock().unwrap().is_empty());

    assert_eq!(
        client
            .retry_standard_expense(checkpoint.clone())
            .await
            .unwrap()
            .data,
        ID
    );
    assert_eq!(
        client
            .retry_standard_expense(checkpoint)
            .await
            .unwrap()
            .data,
        ID
    );
    let requests = fixture.submitted.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0]["params"]["client_request_id"],
        json!({ "some": REQUEST_ID })
    );
}

#[tokio::test]
async fn explicit_retry_rechecks_and_reuses_an_expense_committed_since_status_check() {
    let (fixture, client) = Fixture::start().await;
    let options = client.load_expense_options().await.unwrap();
    let prepared = client.prepare_standard_expense(&options, input()).unwrap();
    let checkpoint = prepared.checkpoint();
    assert_eq!(
        client.check_standard_expense(&prepared).await.unwrap().data,
        None
    );

    fixture.set_rows(vec![saved_row()]);
    assert_eq!(
        client
            .retry_standard_expense(checkpoint)
            .await
            .unwrap()
            .data,
        ID
    );
    assert!(fixture.submitted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn masked_duplicate_and_mismatched_results_never_confirm() {
    let (fixture, client) = Fixture::start().await;
    let options = client.load_expense_options().await.unwrap();
    let mut attempt = client.prepare_standard_expense(&options, input()).unwrap();
    fixture.set_rows(vec![
        json!({"id": 2, "companyId": COMPANY, "organizationId": ORG}),
    ]);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::UnavailableReadback)
    );
    fixture.set_rows(vec![saved_row(), saved_row()]);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::AmbiguousReadback)
    );
    let mut sibling = saved_row();
    sibling["companyId"] = json!(OTHER_COMPANY);
    fixture.set_rows(vec![sibling]);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::WrongScope)
    );
    assert!(fixture.submitted.lock().unwrap().is_empty());

    fixture.set_rows(Vec::new());
    fixture.mode.store(5, Ordering::SeqCst);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::MismatchedReadback)
    );
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn invalid_input_or_changed_choices_cannot_send_and_rejection_is_explicit() {
    let (fixture, client) = Fixture::start().await;
    let options = client.load_expense_options().await.unwrap();
    let mut bad = input();
    bad.unit_amount = "1.2e8".into();
    assert_eq!(
        client.prepare_standard_expense(&options, bad).err(),
        Some(ExpenseError::InvalidAmount)
    );
    let mut bad = input();
    bad.date = "2026-02-29".into();
    assert_eq!(
        client.prepare_standard_expense(&options, bad).err(),
        Some(ExpenseError::InvalidDate)
    );
    let mut attempt = client.prepare_standard_expense(&options, input()).unwrap();

    fixture.mode.store(3, Ordering::SeqCst);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::UnavailableChoice)
    );
    assert!(fixture.submitted.lock().unwrap().is_empty());
    assert!(!attempt.was_dispatched());

    fixture.mode.store(2, Ordering::SeqCst);
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::Rejected(403))
    );
    assert_eq!(
        client.save_standard_expense(&mut attempt).await.err(),
        Some(ExpenseError::Unconfirmed)
    );
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
}
