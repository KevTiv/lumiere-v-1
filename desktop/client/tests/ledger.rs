use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::ledger::LedgerFilter;
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const COMPANY: u64 = 9_007_199_254_740_993;
const MOVE: u64 = 9_007_199_254_740_995;
const OTHER_COMPANY: u64 = 10;

#[derive(Clone)]
struct Fixture {
    mode: Arc<AtomicU8>,
    detail_waiting: Arc<Semaphore>,
    detail_release: Arc<Semaphore>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self {
            mode: Arc::new(AtomicU8::new(0)),
            detail_waiting: Arc::new(Semaphore::new(0)),
            detail_release: Arc::new(Semaphore::new(0)),
        };
        let app = Router::new()
            .route("/api/session/field-access", get(session))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/account-move-lines", get(ledger))
            .route("/api/query/account-accounts", get(account_references))
            .route("/api/bootstrap/currencies", get(currency_references))
            .route("/api/query/account-periods", get(periods))
            .route("/api/authoritative/account-moves/:id", get(detail))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client =
            DesktopClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client.connect("fixture".to_owned()).await.unwrap();
        (fixture, client)
    }

    fn set_mode(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }

    fn mode(&self) -> u8 {
        self.mode.load(Ordering::SeqCst)
    }
}

async fn session(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": IDENTITY,
        "organizationId": 7,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": 7, "roleName": "Accounting",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({ "data": [
        {"id": COMPANY, "organizationId": 7, "name": "First", "isParent": true},
        {"id": OTHER_COMPANY, "organizationId": 7, "name": "Second", "isParent": false},
    ] }))
}

async fn membership() -> Json<Value> {
    Json(json!({ "data": [{"organizationId": 7, "companyId": COMPANY, "isActive": true}] }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompanyQuery {
    organization_id: u64,
    company_id: u64,
}

async fn ledger(
    State(fixture): State<Fixture>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.organization_id, 7);
    assert_eq!(query.company_id, COMPANY);
    match fixture.mode() {
        1 => Json(json!({"data": [{"id": 13, "organization_id": 7, "company_id": OTHER_COMPANY}]})).into_response(),
        2 => Json(json!({"data": [{"id": 13, "organization_id": 8, "company_id": COMPANY}]})).into_response(),
        3 => Json(json!({"data": [{"id": 13, "organization_id": 7}, {"id": 13, "organization_id": 7}]})).into_response(),
        4 => StatusCode::FORBIDDEN.into_response(),
        // Literal floats and strings exercise retained lexical values. The last
        // row has valid scope but financial information was masked by the server.
        _ => r#"{"data":[
            {"id":21,"organization_id":7,"company_id":9007199254740993,"move_id":9007199254740995,"name":"Vendor fee","account_id":8,"company_currency_id":11,"currency_id":12,"date":{"microsSinceUnixEpoch":1796083200000000},"debit":9007199254740993.75,"credit":"0.00"},
            {"id":"9007199254740999","organizationId":7,"companyId":"9007199254740993","moveId":"9007199254740995","name":"Fee recovery","accountId":9,"date":"2026-12-03","balance":"-2.3400","ref_":"VN-007","companyCurrencyId":13},
            {"id":22,"organizationId":7,"companyId":9007199254740993}
        ]}"#.into_response(),
    }
}

async fn account_references(
    State(fixture): State<Fixture>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.organization_id, 7);
    assert_eq!(query.company_id, COMPANY);
    if fixture.mode() == 12 {
        fixture.detail_waiting.add_permits(1);
        fixture.detail_release.acquire().await.unwrap().forget();
    }
    if matches!(fixture.mode(), 10 | 12) {
        Json(json!({"data": [
            {"id": 8, "organization_id": 7, "company_id": COMPANY, "code": "61100", "name": "Fees"},
            {"id": 8, "organization_id": 7, "company_id": OTHER_COMPANY, "name": "Wrong company"},
            {"id": 9, "organization_id": 8, "company_id": COMPANY, "name": "Wrong organization"}
        ]}))
        .into_response()
    } else {
        StatusCode::FORBIDDEN.into_response()
    }
}

async fn currency_references(State(fixture): State<Fixture>, headers: HeaderMap) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    match fixture.mode() {
        10 | 12 => Json(json!({"data": [
            {"id": 11, "code": "RWF"},
            {"id": 12, "code": "USD", "organization_id": 8},
            {"id": 13, "code": "EUR", "company_id": OTHER_COMPANY}
        ]}))
        .into_response(),
        13 => StatusCode::UNAUTHORIZED.into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn periods(Query(query): Query<CompanyQuery>) -> Json<Value> {
    assert_eq!(query.organization_id, 7);
    assert_eq!(query.company_id, COMPANY);
    Json(json!({"data": [
        {"id": 6, "company_id": COMPANY, "name": "Masked dates"},
        {"id": 7, "organizationId": 7, "companyId": COMPANY, "name": "Dec 2026",
        "date_from": "2026-12-01", "date_to": {"__timestamp_micros_since_unix_epoch__": 1798675200000000i64}}
    ]}))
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
    Query(query): Query<DetailQuery>,
) -> Json<Value> {
    assert_eq!(id, MOVE);
    assert_eq!(query.company_id, COMPANY);
    assert!(query.include_relations);
    if fixture.mode() == 5 {
        fixture.detail_waiting.add_permits(1);
        fixture.detail_release.acquire().await.unwrap().forget();
    }

    let mut entry = json!({
        "data": {
            "id": if fixture.mode() == 6 { 21 } else { MOVE },
            "organization_id": 7,
            "company_id": COMPANY,
            "move_type": "Entry",
            "state": "Posted",
            "company_currency_code": "RWF",
            "amount_total": "123.00",
        }
    });
    let line = json!({
        "id": 21, "organizationId": 7, "companyId": COMPANY,
        "move_id": if fixture.mode() == 7 { 21 } else { MOVE },
        "account_code": "61100", "account_name": "Fees", "debit": "123.00",
    });
    if fixture.mode() != 8 {
        entry["relations"] =
            json!({"lines": if fixture.mode() == 9 { vec![] } else { vec![line] }});
    }
    Json(entry)
}

#[tokio::test]
async fn ledger_retains_decimal_text_masks_and_ids_while_filtering_and_paging() {
    let (_, client) = Fixture::start().await;
    let snapshot = client.load_ledger().await.unwrap();
    assert!(client.is_current(snapshot.scope));
    assert_eq!(snapshot.data.line_count(), 3);

    let filter = LedgerFilter::default();
    let first = snapshot.data.page(&filter, 0, 1);
    assert_eq!(first.total, 3);
    assert_eq!(first.next_offset, Some(1));
    assert_eq!(first.lines[0].id, 9_007_199_254_740_999);
    assert_eq!(first.lines[0].balance.as_deref(), Some("-2.3400"));
    let second = snapshot.data.page(&filter, 1, 1);
    assert_eq!(second.lines[0].id, 21);
    assert_eq!(second.lines[0].move_id, Some(MOVE));
    assert_eq!(second.lines[0].date.as_deref(), Some("2026-12-01"));
    assert_eq!(
        second.lines[0].debit.as_deref(),
        Some("9007199254740993.75")
    );
    let last = snapshot.data.page(&filter, 999, 1);
    assert_eq!(last.offset, 2);
    assert_eq!(last.next_offset, None);
    assert!(last.lines[0].description.is_none());
    assert!(last.lines[0].debit.is_none());

    let filtered = LedgerFilter {
        search: "  FEE  ".into(),
        from: Some("2026-12-01".into()),
        through: Some("2026-12-01".into()),
        account_id: Some(8),
    };
    assert!(filtered.valid_date_range());
    let page = snapshot.data.page(&filtered, 0, 25);
    assert_eq!(page.total, 1);
    assert_eq!(page.lines[0].move_id, Some(MOVE));
}

#[tokio::test]
async fn periods_provide_inclusive_dates_without_inventing_masked_bounds() {
    let (_, client) = Fixture::start().await;
    let periods = client.load_ledger_periods().await.unwrap().data;
    assert_eq!(periods[0].id, 7);
    assert_eq!(periods[0].date_from.as_deref(), Some("2026-12-01"));
    assert_eq!(periods[0].date_to.as_deref(), Some("2026-12-31"));
    assert!(periods[1].date_to.is_none());

    for filter in [
        LedgerFilter {
            from: Some("2026-02-29".into()),
            ..Default::default()
        },
        LedgerFilter {
            from: Some("2026-12-31".into()),
            through: Some("2026-12-01".into()),
            ..Default::default()
        },
    ] {
        assert!(!filter.valid_date_range());
    }
}

#[tokio::test]
async fn ledger_rejects_foreign_or_duplicate_rows_and_preserves_a_denial() {
    let (fixture, client) = Fixture::start().await;
    for mode in [1, 2, 3] {
        fixture.set_mode(mode);
        assert_eq!(
            client.load_ledger().await.unwrap_err(),
            ClientError::InvalidResponse
        );
    }
    fixture.set_mode(4);
    assert_eq!(client.load_ledger().await.unwrap_err(), ClientError::Denied);
    fixture.set_mode(13);
    assert_eq!(
        client.load_ledger().await.unwrap_err(),
        ClientError::Unauthenticated
    );
    assert!(client.snapshot().is_none());
}

#[tokio::test]
async fn journal_requires_exact_ids_and_preserves_unavailable_child_distinction() {
    let (fixture, client) = Fixture::start().await;
    let entry = client.load_journal_entry(MOVE).await.unwrap().data;
    assert_eq!(entry.id, MOVE);
    assert_eq!(entry.state.as_deref(), Some("Posted"));
    assert_eq!(entry.amount_total.as_deref(), Some("123.00"));
    assert_eq!(entry.company_currency_code.as_deref(), Some("RWF"));
    let lines = entry.lines.unwrap();
    assert_eq!(lines[0].account_code.as_deref(), Some("61100"));
    assert_eq!(lines[0].move_id, Some(MOVE));
    assert_eq!(
        client.load_journal_entry(0).await.unwrap_err(),
        ClientError::InvalidRecordId
    );
    for mode in [6, 7] {
        fixture.set_mode(mode);
        assert_eq!(
            client.load_journal_entry(MOVE).await.unwrap_err(),
            ClientError::InvalidResponse
        );
    }
    fixture.set_mode(8);
    assert!(
        client
            .load_journal_entry(MOVE)
            .await
            .unwrap()
            .data
            .lines
            .is_none()
    );
    fixture.set_mode(9);
    assert!(
        client
            .load_journal_entry(MOVE)
            .await
            .unwrap()
            .data
            .lines
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn detail_finishing_after_company_switch_is_stale() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(5);
    let load = {
        let client = client.clone();
        tokio::spawn(async move { client.load_journal_entry(MOVE).await })
    };
    tokio::time::timeout(Duration::from_secs(3), fixture.detail_waiting.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    client.select_company(OTHER_COMPANY).unwrap();
    fixture.detail_release.add_permits(1);
    assert_eq!(load.await.unwrap().unwrap_err(), ClientError::Stale);
}

#[tokio::test]
async fn optional_references_enrich_verified_ids_and_discard_stale_scope() {
    let (fixture, client) = Fixture::start().await;
    let without_references = client.load_ledger().await.unwrap().data;
    let filter = LedgerFilter::default();
    let fallback = without_references.page(&filter, 0, 25);
    assert_eq!(fallback.total, 3);
    assert_eq!(fallback.lines[1].account_id, Some(8));
    assert!(fallback.lines[1].account_name.is_none());
    assert!(fallback.lines[1].company_currency_code.is_none());

    fixture.set_mode(10);
    let enriched = client.load_ledger().await.unwrap().data;
    let page = enriched.page(&filter, 0, 25);
    assert_eq!(page.total, 3);
    assert!(page.lines[0].account_name.is_none());
    assert!(page.lines[0].company_currency_code.is_none());
    assert_eq!(page.lines[1].account_name.as_deref(), Some("Fees"));
    assert_eq!(page.lines[1].account_code.as_deref(), Some("61100"));
    assert_eq!(page.lines[1].company_currency_code.as_deref(), Some("RWF"));
    assert!(page.lines[1].currency_code.is_none());
    assert!(page.lines[2].account_name.is_none());

    fixture.set_mode(12);
    let load = {
        let client = client.clone();
        tokio::spawn(async move { client.load_ledger().await })
    };
    tokio::time::timeout(Duration::from_secs(2), fixture.detail_waiting.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    client.select_company(OTHER_COMPANY).unwrap();
    fixture.detail_release.add_permits(1);
    assert_eq!(load.await.unwrap().unwrap_err(), ClientError::Stale);
}
