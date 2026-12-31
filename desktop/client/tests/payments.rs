use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::payments::PaymentStatus;
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const COMPANY: u64 = 9_007_199_254_740_993;
const PAYMENT: u64 = 9_007_199_254_740_995;

#[derive(Clone, Copy)]
#[repr(u8)]
enum Mode {
    Exact,
    Masked,
    WrongCompany,
    WrongAllocation,
    NoAllocations,
    AllocationsHidden,
}

#[derive(Clone)]
struct Fixture(Arc<AtomicU8>);

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self(Arc::new(AtomicU8::new(Mode::Exact as u8)));
        let routes = Router::new()
            .route("/api/session/field-access", get(session))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/:resource", get(query))
            .route("/api/authoritative/account-payments/:id", get(detail))
            .with_state(fixture.clone());
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", socket.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(socket, routes).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect("fixture".into()).await.unwrap();
        (fixture, client)
    }

    fn set(&self, mode: Mode) {
        self.0.store(mode as u8, Ordering::SeqCst);
    }

    fn is(&self, mode: Mode) -> bool {
        self.0.load(Ordering::SeqCst) == mode as u8
    }
}

async fn session(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": IDENTITY, "organizationId": 7,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": 7, "roleName": "Accounting",
            "roleIds": [5], "rolePermissions": ["account_payment:read"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(
        json!({"data": [{"id": COMPANY, "organizationId": 7, "name": "Fixture", "isParent": true}]}),
    )
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [{"organizationId": 7, "companyId": COMPANY, "isActive": true}]}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListQuery {
    organization_id: u64,
    company_id: u64,
}

async fn query(
    State(fixture): State<Fixture>,
    Path(resource): Path<String>,
    Query(scope): Query<ListQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(scope.organization_id, 7);
    assert_eq!(scope.company_id, COMPANY);
    let rows = match resource.as_str() {
        "account-payments" => vec![
            payment(&fixture),
            json!({"id": 8, "organizationId": 7, "companyId": 12, "name": "Sibling payment"}),
            json!({"id": 9, "organizationId": 7, "name": "Unscoped payment"}),
        ],
        "contacts" => vec![
            json!({"id": 10, "organizationId": 7, "companyId": {"none": []}, "displayName": "Fixture customer"}),
        ],
        "account-journals" => {
            vec![json!({"id": 11, "organizationId": 7, "companyId": 12, "name": "Sibling journal"})]
        }
        "currencies" if fixture.is(Mode::Masked) => return StatusCode::FORBIDDEN.into_response(),
        "currencies" => vec![json!({"id": 13, "organizationId": 7, "code": "RWF"})],
        _ => panic!("unexpected resource {resource}"),
    };
    Json(json!({"data": rows})).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DetailQuery {
    company_id: u64,
    include_relations: bool,
}

async fn detail(
    State(fixture): State<Fixture>,
    Path(id): Path<u64>,
    Query(scope): Query<DetailQuery>,
    headers: HeaderMap,
) -> Json<Value> {
    assert_eq!(id, PAYMENT);
    assert_eq!(scope.company_id, COMPANY);
    assert!(scope.include_relations);
    assert_eq!(headers["authorization"], "Bearer fixture");
    let mut row = payment(&fixture);
    if fixture.is(Mode::WrongCompany) {
        row["company_id"] = json!(12);
    }
    let mut allocation = json!({
        "id": 21, "organization_id": 7, "company_id": COMPANY, "account_payment_id": PAYMENT,
        "allocated_move_line_id": 22, "payment_transaction_id": 23, "allocated_amount": "0.00100",
        "currency_id": 13, "residual_before": "12.000", "residual_after": "11.999", "is_reversal": false,
    });
    if fixture.is(Mode::WrongAllocation) {
        allocation["account_payment_id"] = json!(25);
    }
    if fixture.is(Mode::Masked) {
        allocation
            .as_object_mut()
            .unwrap()
            .remove("allocated_amount");
        allocation.as_object_mut().unwrap().remove("currency_id");
        allocation["currency_code"] = json!("RWF");
    }
    let relations = if fixture.is(Mode::AllocationsHidden) {
        json!({})
    } else if fixture.is(Mode::NoAllocations) {
        json!({"allocations": []})
    } else {
        json!({"allocations": [allocation]})
    };
    Json(json!({"data": row, "relations": relations}))
}

fn payment(fixture: &Fixture) -> Value {
    let mut row: Value = serde_json::from_str(
        r#"{
            "id": "9007199254740995", "organization_id": 7, "company_id": 9007199254740993,
            "name": {"some": ["PAY-007"]}, "ref_": {"some": "RECEIPT-7"},
            "amount": 9007199254740993.75, "state": {"Paid": []}, "partner_id": 10,
            "journal_id": 11, "currency_id": 13, "date": {"microsSinceUnixEpoch": 1796083200000000}
        }"#,
    )
    .unwrap();
    if fixture.is(Mode::Masked) {
        for field in [
            "name",
            "ref_",
            "amount",
            "partner_id",
            "journal_id",
            "currency_id",
        ] {
            row.as_object_mut().unwrap().remove(field);
        }
        row["currency_code"] = json!("RWF");
    }
    row
}

#[tokio::test]
async fn payment_reads_preserve_exact_money_and_hide_sibling_company_labels() {
    let (_, client) = Fixture::start().await;
    let list = client.read_accounting_payments().await.unwrap().data;
    assert!(list.scope_withheld);
    assert_eq!(list.records.len(), 1);
    let record = &list.records[0];
    assert_eq!(record.id, PAYMENT);
    assert_eq!(record.amount.as_deref(), Some("9007199254740993.75"));
    assert_eq!(record.date.as_deref(), Some("2026-12-01"));
    assert_eq!(record.status, Some(PaymentStatus::Posted));
    assert_eq!(record.partner_label.as_deref(), Some("Fixture customer"));
    assert_eq!(record.journal_id, Some(11));
    assert_eq!(record.journal_label, None);
    assert_eq!(record.currency_label.as_deref(), Some("RWF"));

    let detail = client.read_accounting_payment(PAYMENT).await.unwrap().data;
    assert_eq!(detail.payment.reference.as_deref(), Some("RECEIPT-7"));
    let allocation = &detail.allocations.unwrap()[0];
    assert_eq!(allocation.amount.as_deref(), Some("0.00100"));
    assert_eq!(allocation.residual_after.as_deref(), Some("11.999"));
}

#[tokio::test]
async fn detail_requires_the_exact_company_and_preserves_allocation_availability() {
    let (fixture, client) = Fixture::start().await;
    fixture.set(Mode::WrongCompany);
    assert!(matches!(
        client.read_accounting_payment(PAYMENT).await,
        Err(ClientError::InvalidResponse)
    ));
    for (mode, expected) in [
        (Mode::WrongAllocation, None),
        (Mode::AllocationsHidden, None),
        (Mode::NoAllocations, Some(0)),
    ] {
        fixture.set(mode);
        let detail = client.read_accounting_payment(PAYMENT).await.unwrap().data;
        assert_eq!(detail.allocations.as_ref().map(Vec::len), expected);
    }
}

#[tokio::test]
async fn reference_lookups_never_restore_masked_payment_fields() {
    let (fixture, client) = Fixture::start().await;
    fixture.set(Mode::Masked);
    let list = client.read_accounting_payments().await.unwrap().data;
    let detail = client.read_accounting_payment(PAYMENT).await.unwrap().data;
    for row in [&list.records[0], &detail.payment] {
        assert_eq!(row.name, None);
        assert_eq!(row.reference, None);
        assert_eq!(row.amount, None);
        assert_eq!(row.partner_label, None);
        assert_eq!(row.journal_label, None);
        assert_eq!(row.currency_label, None);
        assert_eq!(row.status, Some(PaymentStatus::Posted));
    }
    let allocation = &detail.allocations.unwrap()[0];
    assert_eq!(allocation.amount, None);
    assert_eq!(allocation.currency_label, None);
}
