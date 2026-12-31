use std::sync::Arc;
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::{ClientError, DesktopClient, RealtimeStatus};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const COMPANY: u64 = 9_007_199_254_740_993;
const OTHER: u64 = 11;

#[derive(Clone)]
struct Fixture {
    mode: Arc<AtomicU8>,
    read_started: Arc<Semaphore>,
    release_read: Arc<Semaphore>,
    socket_count: Arc<AtomicUsize>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self {
            mode: Arc::new(AtomicU8::new(0)),
            read_started: Arc::new(Semaphore::new(0)),
            release_read: Arc::new(Semaphore::new(0)),
            socket_count: Arc::new(AtomicUsize::new(0)),
        };
        let app = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/auth/profile", get(profile))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/account-move-lines", get(ledger))
            .route("/v1/realtime/native/ws", get(native_socket))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (fixture, DesktopClient::new(&origin).unwrap())
    }

    fn set_mode(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }

    fn mode(&self) -> u8 {
        self.mode.load(Ordering::SeqCst)
    }
}

async fn field_access(State(fixture): State<Fixture>, headers: HeaderMap) -> Response {
    let Some(credential) = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let (role_name, role_permissions) = match credential {
        "Bearer owner" if fixture.mode() != 4 => ("Owner", json!(["*:*"])),
        "Bearer owner" | "Bearer reader" => ("Accounting", json!(["account_move:read"])),
        "Bearer expired" => return StatusCode::UNAUTHORIZED.into_response(),
        _ => return StatusCode::FORBIDDEN.into_response(),
    };
    Json(json!({
        "identityHex": IDENTITY, "organizationId": 7,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": 7, "roleName": role_name,
            "roleIds": [5], "rolePermissions": role_permissions, "isSuperuser": false,
            "fieldPermissions": [{ "resource": "account_move_line", "action": "read", "allowedFields": ["id", "debit"] }],
            "orgPermissions": [],
        },
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Organization {
    organization_id: u64,
}

async fn companies(Query(query): Query<Organization>) -> Json<Value> {
    assert_eq!(query.organization_id, 7);
    Json(json!({ "data": [
        {"id": OTHER, "organization_id": 7, "name": "Second", "is_parent": false},
        {"id": COMPANY.to_string(), "organizationId": 7, "name": "First", "isParent": true},
    ] }))
}

async fn membership(
    State(fixture): State<Fixture>,
    Query(query): Query<Organization>,
) -> Json<Value> {
    assert_eq!(query.organization_id, 7);
    let company = match fixture.mode() {
        5 => json!({"organizationId": 7, "isActive": true}),
        9 => json!({"organizationId": 7, "companyId": null, "isActive": true}),
        _ => {
            json!({"organizationId": 7, "companyId": {"some": [COMPANY.to_string()]}, "isActive": true})
        }
    };
    Json(json!({ "data": [company] }))
}

async fn profile() -> Json<Value> {
    Json(json!({ "data": {
        "name": "Fixture Operator", "email": "operator@example.test",
        "language": "en", "timezone": "UTC",
    } }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerQuery {
    organization_id: u64,
    company_id: u64,
    limit: u32,
}

async fn ledger(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<LedgerQuery>,
) -> Response {
    assert_eq!(query.organization_id, 7);
    assert_eq!(query.limit, 20);
    assert!(matches!(query.company_id, COMPANY | OTHER));
    assert!(matches!(
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok()),
        Some("Bearer owner" | "Bearer reader")
    ));
    match fixture.mode() {
        1 => {
            fixture.read_started.add_permits(1);
            fixture.release_read.acquire().await.unwrap().forget();
        }
        2 => return StatusCode::UNAUTHORIZED.into_response(),
        3 => return Json(json!({"data": [{"id": 13, "organization_id": 9}]})).into_response(),
        6 => return StatusCode::FORBIDDEN.into_response(),
        _ => {}
    }
    Json(json!({"data": [{"id": COMPANY, "organization_id": 7, "debit": "12.34"}]})).into_response()
}

#[tokio::test]
async fn bearer_bootstrap_uses_authoritative_membership_and_exact_ids() {
    let (_, client) = Fixture::start().await;
    let session = client.connect("reader".into()).await.unwrap();
    assert_eq!(session.role_name, "Accounting");
    assert_eq!(session.field_permissions[0].allowed_fields, ["id", "debit"]);
    assert_eq!(session.active_company_id, Some(COMPANY));
    assert_eq!(session.companies.len(), 1);
    assert_eq!(
        client.select_company(OTHER).unwrap_err(),
        ClientError::InvalidCompany
    );

    assert_eq!(
        client.load_profile().await.unwrap().data.name,
        "Fixture Operator"
    );
    let ledger = client.read_ledger_lines(20).await.unwrap();
    assert_eq!(ledger.data[0]["id"].as_u64(), Some(COMPANY));
    assert_eq!(ledger.data[0]["debit"].as_str(), Some("12.34"));
    assert!(ledger.data[0].get("companyId").is_none());
    assert!(client.is_current(ledger.scope));
}

#[tokio::test]
async fn company_switch_and_sign_out_discard_delayed_results() {
    let (fixture, client) = Fixture::start().await;
    let session = client.connect("owner".into()).await.unwrap();
    assert_eq!(session.active_company_id, Some(COMPANY));
    assert_eq!(session.companies.len(), 2);

    for sign_out in [false, true] {
        fixture.set_mode(1);
        let pending = {
            let client = client.clone();
            tokio::spawn(async move { client.read_ledger_lines(20).await })
        };
        fixture.read_started.acquire().await.unwrap().forget();
        if sign_out {
            client.sign_out();
            assert!(client.snapshot().is_none());
        } else {
            assert_eq!(
                client.select_company(OTHER).unwrap().active_company_id,
                Some(OTHER)
            );
        }
        fixture.release_read.add_permits(1);
        assert_eq!(pending.await.unwrap().unwrap_err(), ClientError::Stale);
    }
    assert!(!client.is_current(session.scope));
}

#[tokio::test]
async fn refresh_rechecks_company_authority_and_unauthorized_reads_clear_the_session() {
    let (fixture, client) = Fixture::start().await;
    client.connect("owner".into()).await.unwrap();
    let old = client.select_company(OTHER).unwrap();
    fixture.set_mode(4);
    let refreshed = client.refresh().await.unwrap();
    assert_eq!(refreshed.active_company_id, Some(COMPANY));
    assert_eq!(refreshed.companies.len(), 1);
    assert!(!client.is_current(old.scope));

    fixture.set_mode(2);
    assert_eq!(
        client.read_ledger_lines(20).await.unwrap_err(),
        ClientError::Unauthenticated
    );
    assert!(client.snapshot().is_none());
    assert!(!client.is_current(refreshed.scope));
}

#[tokio::test]
async fn invalid_scope_and_permission_denial_never_return_rows() {
    let (fixture, client) = Fixture::start().await;
    client.connect("reader".into()).await.unwrap();
    fixture.set_mode(3);
    assert_eq!(
        client.read_ledger_lines(20).await.unwrap_err(),
        ClientError::InvalidResponse
    );
    fixture.set_mode(6);
    assert_eq!(
        client.read_ledger_lines(20).await.unwrap_err(),
        ClientError::Denied
    );
    fixture.set_mode(5);
    assert_eq!(client.refresh().await.unwrap().active_company_id, None);
    assert_eq!(
        client.read_ledger_lines(20).await.unwrap_err(),
        ClientError::NoCompany
    );
}

#[tokio::test]
async fn explicit_organization_membership_falls_back_to_parent_company() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(9);
    let session = client.connect("reader".into()).await.unwrap();
    assert_eq!(session.active_company_id, Some(COMPANY));
    assert_eq!(session.companies.len(), 1);
}

#[test]
fn api_origin_requires_https_outside_loopback_and_rejects_embedded_credentials() {
    for invalid in [
        "http://example.test",
        "http://localhost:3000",
        "https://person@example.test",
        "https://example.test/api",
        "https://example.test/?token=credential",
    ] {
        assert!(matches!(
            DesktopClient::new(invalid),
            Err(ClientError::InvalidOrigin)
        ));
    }
    for valid in [
        "https://example.test",
        "http://127.0.0.1:3000",
        "http://[::1]:3000",
    ] {
        assert!(DesktopClient::new(valid).is_ok());
    }
}

async fn native_socket(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    assert_eq!(headers.get("authorization").unwrap(), "Bearer owner");
    assert!(!headers.contains_key("origin"));
    assert!(!headers.contains_key("cookie"));
    if fixture.mode() == 8 {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let connection = fixture.socket_count.fetch_add(1, Ordering::SeqCst);
    ws.on_upgrade(move |mut ws| async move {
        let Some(Ok(Message::Text(subscribe))) = ws.recv().await else {
            panic!("unexpected ledger subscription");
        };
        let request: Value = serde_json::from_str(&subscribe).unwrap();
        assert_eq!(
            request,
            json!({
                "organizationId": 7, "activeCompanyId": COMPANY,
                "companyIds": [COMPANY], "resources": ["account-move-lines"]
            }),
        );

        for frame in [
            json!({"type": "subscribed", "resources": ["account-move-lines"]}),
            json!({"type": "change", "resources": ["account-moves"]}),
            json!({"type": "change", "resources": ["account-move-lines"]}),
        ] {
            ws.send(Message::Text(frame.to_string())).await.unwrap();
        }
        if connection != 0 {
            // Keep the second socket idle until the client's current scope changes.
            while let Some(Ok(message)) = ws.recv().await {
                if matches!(message, Message::Close(_)) {
                    break;
                }
            }
        }
    })
    .into_response()
}

#[tokio::test]
async fn ledger_invalidation_reconnects_and_closes_on_scope_change() {
    let (fixture, client) = Fixture::start().await;
    let session = client.connect("owner".into()).await.unwrap();
    let mut feed = client.watch_ledger().unwrap();
    let (_, resumed) = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            feed.changed().await.unwrap();
            let update = *feed.borrow_and_update();
            if update.status == RealtimeStatus::Live && update.revision >= 4 {
                return (update.scope, update.revision);
            }
        }
    })
    .await
    .unwrap();
    // Two subscription acknowledgments and two ledger changes. Unrelated
    // invalidations do not contribute to the count.
    assert_eq!(resumed, 4);
    assert_eq!(fixture.socket_count.load(Ordering::SeqCst), 2);

    let switched = client.select_company(OTHER).unwrap();
    assert_ne!(switched.scope, session.scope);
    assert!(
        tokio::time::timeout(Duration::from_secs(2), feed.changed())
            .await
            .unwrap()
            .is_err()
    );
}

#[tokio::test]
async fn realtime_expiry_invalidates_current_credentials() {
    let (fixture, client) = Fixture::start().await;
    let session = client.connect("owner".into()).await.unwrap();
    fixture.set_mode(8);
    let mut feed = client.watch_ledger().unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while feed.changed().await.is_ok() {}
    })
    .await
    .unwrap();
    assert_eq!(feed.borrow().status, RealtimeStatus::SessionExpired);
    assert!(client.snapshot().is_none());
    assert!(!client.is_current(session.scope));
}

#[tokio::test]
async fn token_rotation_preserves_only_the_current_verified_company_selection() {
    let (_, client) = Fixture::start().await;
    let session = client.connect("owner".into()).await.unwrap();
    let switched = client.select_company(OTHER).unwrap();
    assert_eq!(
        client
            .replace_bearer(session.scope, "owner".into())
            .await
            .unwrap_err(),
        ClientError::Stale
    );
    let refreshed = client
        .replace_bearer(switched.scope, "owner".into())
        .await
        .unwrap();
    assert_eq!(refreshed.active_company_id, Some(OTHER));
    client.sign_out();
    assert_eq!(
        client
            .replace_bearer(refreshed.scope, "owner".into())
            .await
            .unwrap_err(),
        ClientError::Stale
    );
}
