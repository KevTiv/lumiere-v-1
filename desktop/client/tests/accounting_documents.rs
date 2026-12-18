use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::accounting_documents::AccountingDocumentKind::{
    CustomerInvoice, VendorBill,
};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ORG: u64 = 7;
const COMPANY: u64 = 9_007_199_254_740_993;
const OTHER_COMPANY: u64 = 12;
const INVOICE: u64 = 9_007_199_254_740_995;
const BILL: u64 = 9_007_199_254_740_997;
const CURRENCY: u64 = 53;

#[derive(Clone)]
struct Fixture {
    mode: Arc<AtomicU8>,
    waiting: Arc<Semaphore>,
    release: Arc<Semaphore>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self {
            mode: Arc::new(AtomicU8::new(0)),
            waiting: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
        };
        let routes = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/account-moves", get(moves))
            .route("/api/bootstrap/currencies", get(currencies))
            .route("/api/authoritative/account-moves/:id", get(detail))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect("fixture".into()).await.unwrap();
        (fixture, client)
    }

    fn set_mode(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }

    fn mode(&self) -> u8 {
        self.mode.load(Ordering::SeqCst)
    }
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": IDENTITY, "organizationId": ORG,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": ORG, "roleName": "Accounting",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": COMPANY, "organizationId": ORG, "name": "First", "isParent": true},
        {"id": OTHER_COMPANY, "organization_id": ORG, "name": "Second"},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [{"organizationId": ORG, "companyId": COMPANY, "isActive": true}]}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompanyQuery {
    organization_id: u64,
    company_id: u64,
}

async fn moves(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<CompanyQuery>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.organization_id, ORG);
    assert_eq!(query.company_id, COMPANY);
    let mut invoice: Value = serde_json::from_str(
        r#"{
        "id":"9007199254740995", "organization_id":7, "company_id":9007199254740993,
        "move_type":"OutInvoice", "name":"INV-41", "invoice_partner_display_name":"Acme",
        "invoice_date":{"some":{"microsSinceUnixEpoch":1796083200000000}},
        "invoiceDateDue":"2026-12-31","currency_id":53,
        "amount_total":9007199254740993.75, "amount_residual":"0.00", "payment_state":"Paid"
    }"#,
    )
    .unwrap();
    if fixture.mode() == 1 {
        invoice["moveType"] = json!("InInvoice");
    }
    if fixture.mode() == 5 {
        return StatusCode::FORBIDDEN.into_response();
    }
    Json(json!({"data": [
        invoice,
        {"id": BILL, "organizationId": ORG, "companyId": COMPANY, "moveType": {"inInvoice":[]}, "name": "BILL-4", "currencyId": CURRENCY},
        {"id": 13, "organizationId": ORG, "companyId": COMPANY, "moveType": "OutRefund"},
        {"id": 14, "organizationId": ORG, "companyId": COMPANY, "moveType": "InRefund"},
        {"id": 15, "organizationId": ORG, "companyId": COMPANY, "moveType": "InReceipt"},
        {"id": 16, "organizationId": ORG, "companyId": COMPANY, "moveType": "Entry"},
        {"id": 17, "organizationId": ORG, "companyId": COMPANY, "name": "type hidden"},
        {"id": 18, "organizationId": ORG, "companyId": OTHER_COMPANY, "moveType": "OutInvoice"},
        {"id": 19, "organizationId": 99, "companyId": COMPANY, "moveType": "InInvoice"},
        {"id": 20, "organizationId": ORG, "moveType": "InInvoice"}
    ]})).into_response()
}

async fn currencies(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({"data": [{"id": CURRENCY, "code": "RWF"}]}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DetailQuery {
    company_id: u64,
    include_relations: bool,
}

async fn detail(
    Path(id): Path<u64>,
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<DetailQuery>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.company_id, COMPANY);
    assert!(query.include_relations);
    assert!(matches!(id, INVOICE | BILL));
    if fixture.mode() == 9 {
        fixture.waiting.add_permits(1);
        fixture.release.acquire().await.unwrap().forget();
    }
    let kind = if id == INVOICE {
        "OutInvoice"
    } else {
        "InInvoice"
    };
    let mut row = json!({
        "id": id, "organizationId": ORG, "companyId": COMPANY, "moveType":{"tag": kind},
        "currency_id": CURRENCY, "currency_code":"RWF", "state":"Posted", "amount_total":"28.5000"
    });
    let line = |id, sequence| {
        json!({
            "id": id, "organization_id": ORG, "companyId": COMPANY,
            "move_id": row["id"], "name":format!("Line {id}"), "sequence": sequence,
            "exclude_from_invoice_tab": false, "taxLineId": null, "display_type":{"none":[]},
            "quantity":"2.00", "price_unit":"12.50", "discount":"0", "price_subtotal":"25.00",
        })
    };
    let mut tax = line(12, 3);
    tax["taxLineId"] = json!(61);
    let mut receivable = line(13, 4);
    receivable["exclude_from_invoice_tab"] = json!(true);
    let mut section = line(14, 5);
    section["display_type"] = json!({"some":"section"});
    let mut lines = vec![line(16, 2), tax, receivable, section, line(15, 0)];
    match fixture.mode() {
        2 => row["companyId"] = json!(OTHER_COMPANY),
        3 => lines[0]["move_id"] = json!(if id == BILL { INVOICE } else { BILL }),
        4 => {
            lines[0].as_object_mut().unwrap().remove("display_type");
        }
        6 => return Json(json!({"data":row,"relations":{}})),
        7 => lines.clear(),
        8 => {
            row.as_object_mut().unwrap().remove("moveType");
        }
        10 => row["moveType"] = json!("OutRefund"),
        _ => {}
    }
    Json(json!({"data": row, "relations":{"lines":lines}}))
}

#[tokio::test]
async fn receivables_and_payables_use_exact_move_type_and_scope() {
    let (fixture, client) = Fixture::start().await;
    let invoices = client
        .read_accounting_documents(CustomerInvoice)
        .await
        .unwrap();
    assert_eq!(invoices.data.len(), 1);
    let invoice = &invoices.data[0];
    assert_eq!(invoice.id, INVOICE);
    assert_eq!(invoice.partner_name.as_deref(), Some("Acme"));
    assert_eq!(invoice.amount_total.as_deref(), Some("9007199254740993.75"));
    assert_eq!(invoice.amount_residual.as_deref(), Some("0.00"));
    assert_eq!(invoice.invoice_date.as_deref(), Some("2026-12-01"));
    assert_eq!(invoice.due_date.as_deref(), Some("2026-12-31"));
    assert_eq!(invoice.payment_state.as_deref(), Some("Paid"));
    assert_eq!(invoice.currency_code.as_deref(), Some("RWF"));

    let bills = client
        .read_accounting_documents(VendorBill)
        .await
        .unwrap()
        .data;
    assert_eq!(bills.len(), 1);
    assert_eq!(bills[0].id, BILL);
    assert!(bills[0].amount_total.is_none());
    assert!(bills[0].due_date.is_none());

    fixture.set_mode(1);
    assert_eq!(
        client
            .read_accounting_documents(VendorBill)
            .await
            .unwrap_err(),
        ClientError::InvalidResponse
    );
    fixture.set_mode(5);
    assert_eq!(
        client
            .read_accounting_documents(CustomerInvoice)
            .await
            .unwrap_err(),
        ClientError::Denied
    );
}

#[tokio::test]
async fn exact_document_does_not_open_another_company_or_document_kind() {
    let (fixture, client) = Fixture::start().await;
    for (id, kind) in [(INVOICE, CustomerInvoice), (BILL, VendorBill)] {
        let detail = client.read_linked_accounting_document(id).await.unwrap();
        assert_eq!(detail.data.document.kind, kind);
    }
    assert_eq!(
        client
            .read_accounting_document(CustomerInvoice, BILL)
            .await
            .unwrap_err(),
        ClientError::Http(404)
    );
    fixture.set_mode(8);
    assert_eq!(
        client
            .read_accounting_document(VendorBill, BILL)
            .await
            .unwrap_err(),
        ClientError::Http(404)
    );
    fixture.set_mode(2);
    assert_eq!(
        client
            .read_accounting_document(VendorBill, BILL)
            .await
            .unwrap_err(),
        ClientError::InvalidResponse
    );
    fixture.set_mode(10);
    assert_eq!(
        client
            .read_linked_accounting_document(INVOICE)
            .await
            .unwrap_err(),
        ClientError::Http(404)
    );
    assert_eq!(
        client
            .read_accounting_document(VendorBill, 0)
            .await
            .unwrap_err(),
        ClientError::InvalidRecordId
    );
}

#[tokio::test]
async fn exact_document_distinguishes_commercial_empty_masked_and_foreign_lines() {
    let (fixture, client) = Fixture::start().await;
    let detail = client
        .read_accounting_document(VendorBill, BILL)
        .await
        .unwrap()
        .data;
    assert_eq!(detail.document.amount_total.as_deref(), Some("28.5000"));
    let items = detail.lines.unwrap();
    assert_eq!(
        items.iter().map(|line| line.id).collect::<Vec<_>>(),
        [15, 16]
    );
    assert_eq!(items[0].unit_price.as_deref(), Some("12.50"));
    assert_eq!(items[0].amount.as_deref(), Some("25.00"));

    fixture.set_mode(3);
    assert_eq!(
        client
            .read_accounting_document(VendorBill, BILL)
            .await
            .unwrap_err(),
        ClientError::InvalidResponse
    );
    for mode in [4, 6] {
        fixture.set_mode(mode);
        assert!(
            client
                .read_accounting_document(VendorBill, BILL)
                .await
                .unwrap()
                .data
                .lines
                .is_none()
        );
    }
    fixture.set_mode(7);
    assert_eq!(
        client
            .read_accounting_document(VendorBill, BILL)
            .await
            .unwrap()
            .data
            .lines
            .unwrap()
            .len(),
        0
    );
}

#[tokio::test]
async fn document_read_finishing_after_company_switch_is_stale() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(9);
    let load = {
        let client = client.clone();
        tokio::spawn(async move {
            client
                .read_accounting_document(CustomerInvoice, INVOICE)
                .await
        })
    };
    tokio::time::timeout(Duration::from_secs(2), fixture.waiting.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    client.select_company(OTHER_COMPANY).unwrap();
    fixture.release.add_permits(1);
    assert_eq!(load.await.unwrap().unwrap_err(), ClientError::Stale);
}
