use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const COMPANY: u64 = 9_007_199_254_740_993;
const DOCUMENT: u64 = 9_007_199_254_740_995;
const CURRENT_VERSION: u64 = 9_007_199_254_740_999;
const PAST_VERSION: u64 = 9_007_199_254_740_996;
const OTHER_COMPANY: u64 = 10;
const ORGANIZATION: u64 = 7;

const CURRENT: &str = "11111111111111111111111111111111";
const PAST: &str = "22222222222222222222222222222222";
const CURRENT_BYTES: &[u8] = b"Current file\n";
const PAST_BYTES: &[u8] = b"Past file\n";

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Normal,
    WrongDocument,
    WrongCompany,
    ForeignOrganization,
    Deleted,
    VersionDenied,
    WrongVersion,
    WrongCurrentVersionFlag,
    WrongHistoryOrganization,
    MaskedBytes,
    ForeignBlob,
    CorruptBytes,
    WrongMime,
    ReplacedDuringDownload,
    Replaced,
    WaitForBlob,
}

#[derive(Clone)]
struct Fixture {
    mode: Arc<Mutex<Mode>>,
    waiting: Arc<Semaphore>,
    release: Arc<Semaphore>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self {
            mode: Arc::new(Mutex::new(Mode::Normal)),
            waiting: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
        };
        let app = Router::new()
            .route("/api/session/field-access", get(session))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/documents", get(documents))
            .route("/api/query/document-versions", get(versions))
            .route("/api/authoritative/documents/:id", get(detail))
            .route(
                "/api/documents/blobs/object/:organization/:residency/:object",
                get(blob),
            )
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client =
            DesktopClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client.connect("fixture".to_owned()).await.unwrap();
        (fixture, client)
    }

    fn set_mode(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn mode(&self) -> Mode {
        *self.mode.lock().unwrap()
    }
}

async fn session(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": IDENTITY,
        "organizationId": ORGANIZATION,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": ORGANIZATION, "roleName": "Manager",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({ "data": [
        {"id": COMPANY, "organizationId": ORGANIZATION, "name": "First", "isParent": true},
        {"id": OTHER_COMPANY, "organizationId": ORGANIZATION, "name": "Second", "isParent": false},
    ] }))
}

async fn membership() -> Json<Value> {
    Json(json!({ "data": [
        {"organizationId": ORGANIZATION, "companyId": COMPANY, "isActive": true}
    ] }))
}

fn checksum(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn path(object: &str) -> String {
    format!("/api/documents/blobs/object/{ORGANIZATION}/eu/{object}")
}

fn document(mode: Mode) -> Value {
    let foreign_url = format!("/api/documents/blobs/object/8/eu/{CURRENT}");
    let mut row = json!({
        "id":DOCUMENT.to_string(),"organization_id":ORGANIZATION,
        "company_id":{"some":[COMPANY.to_string()]},
        "name":"File in selected company","file_name":"report.txt","mimetype":"text/plain",
        "file_size":CURRENT_BYTES.len(),"url":path(CURRENT),"checksum":checksum(CURRENT_BYTES),
        "version_count":2,"current_version_id":CURRENT_VERSION.to_string(),
        "fiscal_kind":"invoice","residency_region":"eu","retention_days":365,
        "is_deleted":false,"is_locked":false
    });
    match mode {
        Mode::Deleted => row["is_deleted"] = json!(true),
        Mode::MaskedBytes => {
            row.as_object_mut().unwrap().remove("checksum");
        }
        Mode::ForeignBlob => row["url"] = json!(foreign_url),
        Mode::Replaced => {
            row["file_name"] = json!("new.txt");
            row["url"] = json!(path(PAST));
            row["checksum"] = json!(checksum(PAST_BYTES));
            row["file_size"] = json!(PAST_BYTES.len());
            row["current_version_id"] = json!(PAST_VERSION);
        }
        _ => {}
    }
    row
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompanyQuery {
    organization_id: u64,
    company_id: u64,
}

fn check_list_request(query: CompanyQuery, headers: HeaderMap) {
    assert_eq!(query.organization_id, ORGANIZATION);
    assert_eq!(query.company_id, COMPANY);
    assert_eq!(headers["authorization"], "Bearer fixture");
}

async fn documents(
    State(fixture): State<Fixture>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Json<Value> {
    check_list_request(query, headers);
    let mut row = document(fixture.mode());
    if fixture.mode() == Mode::ForeignOrganization {
        row["organization_id"] = json!(8);
    }
    Json(json!({"data":[
        row,
        {"id":22,"organizationId":ORGANIZATION,"companyId":null,"name":"Shared"},
        {"id":23,"organizationId":ORGANIZATION,"companyId":OTHER_COMPANY,"name":"Other company"},
        {"id":24,"organizationId":ORGANIZATION,"name":"Company was masked"}
    ]}))
}

async fn versions(
    State(fixture): State<Fixture>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Response {
    check_list_request(query, headers);
    let mode = fixture.mode();
    if mode == Mode::VersionDenied {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut first = json!({
        "id":CURRENT_VERSION,"organization_id":ORGANIZATION,"document_id":DOCUMENT,
        "is_current":true,"version_number":2,"file_name":"report.txt","mimetype":"text/plain",
        "file_size":CURRENT_BYTES.len(),"url":path(CURRENT),"checksum":checksum(CURRENT_BYTES),
    });
    match mode {
        Mode::WrongVersion => first["checksum"] = json!(checksum(PAST_BYTES)),
        Mode::WrongHistoryOrganization => first["organization_id"] = json!(8),
        Mode::Replaced | Mode::WrongCurrentVersionFlag => first["is_current"] = json!(false),
        _ => {}
    }
    let past = json!({
        "id":PAST_VERSION.to_string(),"organizationId":ORGANIZATION,"documentId":DOCUMENT.to_string(),
        "isCurrent":mode == Mode::Replaced,"versionNumber":1,
        "fileName":if mode == Mode::Replaced { "new.txt" } else { "old.txt" },
        "mimetype":"text/plain","fileSize":PAST_BYTES.len(),"url":path(PAST),"checksum":checksum(PAST_BYTES),
    });
    Json(json!({"data":[
        past, first,
        {"id": 20, "organizationId": ORGANIZATION, "documentId": 999, "fileName":"Another parent"}
    ]}))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DetailQuery {
    company_id: u64,
}

async fn detail(
    Path(id): Path<u64>,
    State(fixture): State<Fixture>,
    Query(query): Query<DetailQuery>,
    headers: HeaderMap,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(id, DOCUMENT);
    assert_eq!(query.company_id, COMPANY);
    let mode = fixture.mode();
    let row = document(mode);
    Json(json!({"data":{
        "id":if mode == Mode::WrongDocument { json!(22) } else { row["id"].clone() },
        "organizationId":ORGANIZATION,
        "companyId":if mode == Mode::WrongCompany { json!(OTHER_COMPANY) } else { row["company_id"].clone() },
        "name":"Exact file name","fileName": row["file_name"],"mimetype":"text/plain",
        "fileSize":row["file_size"],
    }}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BlobQuery {
    sha256: String,
}

async fn blob(
    Path((organization, residency, object)): Path<(u64, String, String)>,
    State(fixture): State<Fixture>,
    Query(query): Query<BlobQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(headers["accept"], "text/plain");
    assert_eq!(organization, ORGANIZATION);
    assert_eq!(residency, "eu");
    let bytes = match object.as_str() {
        CURRENT => CURRENT_BYTES,
        PAST => PAST_BYTES,
        _ => panic!("Unexpected object ID"),
    };
    assert_eq!(query.sha256, checksum(bytes));
    let mode = fixture.mode();
    if mode == Mode::WaitForBlob {
        fixture.waiting.add_permits(1);
        fixture.release.acquire().await.unwrap().forget();
    } else if mode == Mode::ReplacedDuringDownload {
        fixture.set_mode(Mode::Replaced);
    }
    let body = if mode == Mode::CorruptBytes {
        vec![0; bytes.len()]
    } else {
        bytes.to_vec()
    };
    let content_type = if mode == Mode::WrongMime {
        "application/json"
    } else {
        "text/plain; charset=utf-8"
    };
    ([("content-type", content_type)], body).into_response()
}

#[tokio::test]
async fn list_and_exact_detail_obey_company_scope_and_preserve_ids() {
    let (_, client) = Fixture::start().await;
    let snapshot = client.load_documents().await.unwrap();
    assert!(client.is_current(snapshot.scope));
    assert!(snapshot.data.scope_withheld);
    assert_eq!(snapshot.data.documents.len(), 2);
    assert_eq!(snapshot.data.documents[0].id, DOCUMENT);
    assert_eq!(snapshot.data.documents[0].company_id, Some(COMPANY));
    assert_eq!(snapshot.data.documents[1].company_id, None);
    assert_eq!(snapshot.data.documents[1].is_locked, None);
    assert_eq!(snapshot.data.documents[0].retention_days, Some(365));

    let detail = client.load_document(DOCUMENT).await.unwrap();
    assert!(client.is_current(detail.scope));
    assert_eq!(
        detail.data.document.name.as_deref(),
        Some("Exact file name")
    );
    assert!(detail.data.current_file_available);
    let versions = detail.data.versions.unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].id, CURRENT_VERSION);
    assert_eq!(versions[1].id, PAST_VERSION);
    assert!(versions[0].file_available && versions[1].file_available);
}

#[tokio::test]
async fn foreign_and_deleted_records_and_mismatched_versions_are_rejected() {
    let (fixture, client) = Fixture::start().await;
    for mode in [
        Mode::WrongDocument,
        Mode::WrongCompany,
        Mode::ForeignOrganization,
        Mode::WrongVersion,
        Mode::WrongCurrentVersionFlag,
        Mode::WrongHistoryOrganization,
    ] {
        fixture.set_mode(mode);
        assert_eq!(
            client.load_document(DOCUMENT).await.unwrap_err(),
            ClientError::InvalidResponse
        );
    }
    fixture.set_mode(Mode::Deleted);
    assert_eq!(
        client.load_document(DOCUMENT).await.unwrap_err(),
        ClientError::Http(404)
    );
    fixture.set_mode(Mode::VersionDenied);
    let detail = client.load_document(DOCUMENT).await.unwrap().data;
    assert!(detail.current_file_available);
    assert!(detail.versions.is_none());
}

#[tokio::test]
async fn download_uses_current_and_historical_exact_file_metadata() {
    let (_, client) = Fixture::start().await;
    let current = client.download_document(DOCUMENT, None).await.unwrap();
    assert!(client.is_current(current.scope));
    assert_eq!(current.data.file_name, "report.txt");
    assert_eq!(current.data.bytes, CURRENT_BYTES);

    let past = client
        .download_document(DOCUMENT, Some(PAST_VERSION))
        .await
        .unwrap();
    assert_eq!(past.data.file_name, "old.txt");
    assert_eq!(past.data.mime_type, "text/plain");
    assert_eq!(past.data.bytes, PAST_BYTES);
    assert_eq!(
        client
            .download_document(DOCUMENT, Some(999))
            .await
            .err()
            .unwrap(),
        ClientError::Http(404)
    );
}

#[tokio::test]
async fn download_withholds_unprojected_paths_corrupt_bytes_and_changed_sources() {
    let (fixture, client) = Fixture::start().await;
    for mode in [Mode::MaskedBytes, Mode::ForeignBlob] {
        fixture.set_mode(mode);
        let detail = client.load_document(DOCUMENT).await.unwrap().data;
        assert!(!detail.current_file_available);
        assert!(!detail.versions.unwrap()[0].file_available);
        assert_eq!(
            client
                .download_document(DOCUMENT, None)
                .await
                .err()
                .unwrap(),
            ClientError::Http(404)
        );
    }
    for mode in [
        Mode::CorruptBytes,
        Mode::WrongMime,
        Mode::ReplacedDuringDownload,
    ] {
        fixture.set_mode(mode);
        assert_eq!(
            client
                .download_document(DOCUMENT, None)
                .await
                .err()
                .unwrap(),
            ClientError::InvalidResponse
        );
    }
}

#[tokio::test]
async fn selected_company_change_discards_download_bytes() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(Mode::WaitForBlob);
    let load = {
        let client = client.clone();
        tokio::spawn(async move { client.download_document(DOCUMENT, None).await })
    };
    tokio::time::timeout(Duration::from_secs(3), fixture.waiting.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    client.select_company(OTHER_COMPANY).unwrap();
    fixture.release.add_permits(1);
    assert_eq!(load.await.unwrap().err().unwrap(), ClientError::Stale);
}
