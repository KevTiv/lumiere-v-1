use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::imports::{ImportAssessmentPurpose, ImportAssessmentStatus};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const CREATOR: &str = "1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ORG: u64 = 7;
const COMPANY: u64 = 9_007_199_254_740_993;
const SIBLING: u64 = 12;
const JOB: u64 = 9_007_199_254_740_997;
const LEGACY: u64 = 65;
const NEWEST_ERROR: u64 = 9_007_199_254_741_015;
const ASSESSMENT: &str = "adefb1234567890aab1234567890aabc";
const RECEIVED_ASSESSMENT: &str = "adefb1234567890aab1234567890aabd";
const ASSESSMENT_CURSOR: &str = "page.secure.cursor";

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
        let app = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/import-jobs", get(jobs))
            .route("/api/query/import-job-errors", get(errors))
            .route("/api/import-tasks", get(assessments))
            .route("/api/import-tasks/:request_id", get(assessment_detail))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = DesktopClient::new(&base).unwrap();
        client.connect("fixture".into()).await.unwrap();
        (fixture, client)
    }

    fn mode(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": ACTOR, "organizationId": ORG,
        "fieldAccess": {
            "identityHex": ACTOR, "organizationId": ORG, "roleName": "Administrator",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": COMPANY, "name": "Primary", "organizationId": ORG, "isParent": true},
        {"id": SIBLING, "name": "Secondary", "organizationId": ORG},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [{"organizationId": ORG, "companyId": COMPANY, "isActive": true}]}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Parameters {
    organization_id: u64,
    company_id: u64,
    job_id: Option<u64>,
    before: Option<u64>,
    limit: u32,
}

fn assert_scope(headers: &HeaderMap, query: &Parameters) {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.organization_id, ORG);
    assert_eq!(query.company_id, COMPANY);
}

async fn jobs(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<Parameters>,
) -> Response {
    assert_scope(&headers, &query);
    assert_eq!(query.before, None);
    assert_eq!(query.limit, if query.job_id.is_some() { 1 } else { 100 });
    let mode = fixture.mode.load(Ordering::SeqCst);
    if mode == 1 {
        return StatusCode::FORBIDDEN.into_response();
    }
    if mode == 2 {
        fixture.waiting.add_permits(1);
        fixture.release.acquire().await.unwrap().forget();
    }
    let company = if mode == 3 { SIBLING } else { COMPANY };
    let company_job = json!({
        "id": if mode == 4 { (JOB + 1).to_string() } else { JOB.to_string() },
        "fileName": "December.csv", "tableName": "contact", "status": "partial",
        "totalRows": 7, "importedRows": 4, "errorRows": 3,
        "metadata": json!({"company_id": company, "correlation_version": 1}).to_string(),
    });
    let legacy_job = json!({
        "id": LEGACY.to_string(), "tableName": "product", "status": "success",
        "totalRows": 4, "importedRows": 4, "errorRows": 0,
    });
    let rows = match query.job_id {
        Some(JOB) => vec![company_job],
        Some(LEGACY) => vec![legacy_job],
        Some(_) => vec![],
        None => vec![company_job, legacy_job],
    };
    Json(json!({"data": rows})).into_response()
}

fn diagnostic(id: u64, row: u32, masked: bool) -> Value {
    json!({
        "id": id.to_string(), "jobId": JOB.to_string(), "rowNumber": row,
        "fieldName": (!masked).then_some("Email"), "rawValue": (!masked).then_some("invalid"),
        "errorMessage": if masked { "Import validation failed" } else { "Invalid email" },
    })
}

async fn errors(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<Parameters>,
) -> Response {
    assert_scope(&headers, &query);
    assert_eq!(query.job_id, Some(JOB));
    assert_eq!(query.limit, 2);
    let mut newest = diagnostic(NEWEST_ERROR, 3, false);
    let second = diagnostic(NEWEST_ERROR - 1, 2, true);
    let mut cursor = Some((NEWEST_ERROR - 1).to_string());
    match fixture.mode.load(Ordering::SeqCst) {
        1 => return StatusCode::FORBIDDEN.into_response(),
        3 => newest["jobId"] = json!(LEGACY.to_string()),
        4 => cursor = Some(NEWEST_ERROR.to_string()),
        5 => newest["id"] = second["id"].clone(),
        _ => {}
    }
    let rows = match query.before {
        None => vec![newest, second],
        Some(before) => {
            assert_eq!(before, NEWEST_ERROR - 1);
            cursor = None;
            vec![diagnostic(NEWEST_ERROR - 2, 1, true)]
        }
    };
    Json(json!({"data": rows, "nextCursor": cursor})).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssessmentQuery {
    company_id: u64,
    cursor: Option<String>,
}

fn assessment(id: &str) -> Value {
    let received = id == RECEIVED_ASSESSMENT;
    json!({
        "requestId": id, "organizationId": ORG.to_string(), "companyId": COMPANY.to_string(),
        "createdAt": "2026-11-18 07:10:00+00", "status": "inspection_ready",
        "files": [{"ordinal": 0, "fileName": "November.xlsx", "size": 701, "sha256": "a".repeat(64)}],
        "decision": {"id": format!("{id}:purpose"), "status": "approved", "selectedOptionId": "inspect_only"},
        "handoff": {"creator": if received { CREATOR } else { ACTOR },
            "recipient": received.then_some(ACTOR), "canManage": !received, "canReview": true},
        "reviews": [{"id": JOB.to_string(), "title": "Spreadsheet review", "targetEntity": "contact",
            "total": 8, "pending": 6, "confirmed": 1, "excluded": 1}],
        "warnings": ["One worksheet was held"], "error": null,
    })
}

async fn assessments(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<AssessmentQuery>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.company_id, COMPANY);
    if fixture.mode.load(Ordering::SeqCst) == 1 {
        return StatusCode::FORBIDDEN.into_response();
    }
    match query.cursor.as_deref() {
        None => Json(json!({"tasks": [assessment(ASSESSMENT)], "nextCursor": ASSESSMENT_CURSOR})),
        Some(ASSESSMENT_CURSOR) => {
            Json(json!({"tasks": [assessment(RECEIVED_ASSESSMENT)], "nextCursor": null}))
        }
        Some(_) => panic!("the client must forward the exact opaque cursor"),
    }
    .into_response()
}

async fn assessment_detail(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<AssessmentQuery>,
    Path(id): Path<String>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.company_id, COMPANY);
    assert_eq!(query.cursor, None);
    if id != ASSESSMENT && id != RECEIVED_ASSESSMENT {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut task = assessment(&id);
    match fixture.mode.load(Ordering::SeqCst) {
        3 => task["handoff"]["recipient"] = json!(CREATOR),
        4 => task["companyId"] = json!(SIBLING.to_string()),
        5 => task["requestId"] = json!(RECEIVED_ASSESSMENT),
        6 => task["organizationId"] = json!((ORG + 1).to_string()),
        _ => {}
    }
    Json(task).into_response()
}

#[tokio::test]
async fn import_history_and_exact_reads_preserve_scope_legacy_rows_and_integer_ids() {
    let (fixture, client) = Fixture::start().await;
    let snapshot = client.snapshot().unwrap();
    let jobs = client.read_import_jobs(100).await.unwrap();
    assert_eq!(jobs.scope, snapshot.scope);
    assert_eq!(jobs.data.len(), 2);
    assert_eq!(jobs.data[0].id, JOB);
    assert_eq!(jobs.data[0].company_id, Some(COMPANY));
    assert_eq!(jobs.data[0].file_name.as_deref(), Some("December.csv"));
    assert_eq!(jobs.data[0].imported_rows, 4);
    assert_eq!(jobs.data[1].id, LEGACY);
    assert_eq!(jobs.data[1].company_id, None);
    assert_eq!(jobs.data[1].file_name, None);

    let job = client.read_import_job(JOB).await.unwrap();
    assert_eq!(job.data.status, "partial");
    assert_eq!(job.data.table_name, "contact");
    assert_eq!(job.data.error_rows, 3);
    assert_eq!(
        client.read_import_job(99).await.err(),
        Some(ClientError::Http(404))
    );
    fixture.mode(1);
    assert_eq!(
        client.read_import_jobs(100).await.err(),
        Some(ClientError::Denied)
    );
    fixture.mode(3);
    assert_eq!(
        client.read_import_job(JOB).await.err(),
        Some(ClientError::InvalidResponse)
    );
    fixture.mode(4);
    assert_eq!(
        client.read_import_job(JOB).await.err(),
        Some(ClientError::InvalidResponse)
    );
}

#[tokio::test]
async fn diagnostics_page_by_exact_job_and_preserve_unauthorized_fields() {
    let (fixture, client) = Fixture::start().await;
    let first = client.read_import_job_errors(JOB, 2, None).await.unwrap();
    let first = first.data;
    assert_eq!(first.next_cursor, Some(NEWEST_ERROR - 1));
    assert_eq!(first.errors[0].id, NEWEST_ERROR);
    assert_eq!(first.errors[0].job_id, JOB);
    assert_eq!(first.errors[0].row_number, 3);
    assert_eq!(first.errors[0].field_name.as_deref(), Some("Email"));
    assert_eq!(first.errors[0].raw_value.as_deref(), Some("invalid"));
    assert_eq!(first.errors[1].field_name, None);
    assert_eq!(first.errors[1].raw_value, None);
    assert_eq!(first.errors[1].error_message, "Import validation failed");

    let last = client
        .read_import_job_errors(JOB, 2, first.next_cursor)
        .await
        .unwrap();
    assert_eq!(last.data.errors[0].id, NEWEST_ERROR - 2);
    assert_eq!(last.data.next_cursor, None);
    fixture.mode(1);
    assert_eq!(
        client.read_import_job_errors(JOB, 2, None).await.err(),
        Some(ClientError::Denied)
    );
    for mode in [3, 4, 5] {
        fixture.mode(mode);
        assert_eq!(
            client.read_import_job_errors(JOB, 2, None).await.err(),
            Some(ClientError::InvalidResponse)
        );
    }
}

#[tokio::test]
async fn import_job_read_finishing_after_company_switch_is_stale() {
    let (fixture, client) = Fixture::start().await;
    fixture.mode(2);
    let request = tokio::spawn({
        let client = client.clone();
        async move { client.read_import_job(JOB).await }
    });
    fixture.waiting.acquire().await.unwrap().forget();
    client.select_company(SIBLING).unwrap();
    fixture.release.add_permits(1);
    assert_eq!(request.await.unwrap().err(), Some(ClientError::Stale));
}

#[tokio::test]
async fn assessment_list_and_exact_detail_verify_company_actor_and_request() {
    let (fixture, client) = Fixture::start().await;
    let first = client.read_import_assessments(None).await.unwrap();
    assert_eq!(first.data.assessments[0].request_id, ASSESSMENT);
    let next = client
        .read_import_assessments(first.data.next_cursor.as_deref())
        .await
        .unwrap();
    assert_eq!(next.data.assessments[0].request_id, RECEIVED_ASSESSMENT);
    assert_eq!(next.data.next_cursor, None);
    let result = client
        .read_import_assessment(RECEIVED_ASSESSMENT)
        .await
        .unwrap();
    assert_eq!(result.scope, first.scope);
    assert_eq!(result.data.status, ImportAssessmentStatus::InspectionReady);
    assert_eq!(
        result.data.purpose,
        Some(ImportAssessmentPurpose::InspectOnly)
    );
    assert_eq!(result.data.files[0].file_name, "November.xlsx");
    assert_eq!(result.data.reviews[0].id, JOB);
    assert_eq!(result.data.reviews[0].pending, 6);
    assert_eq!(result.data.warnings, ["One worksheet was held"]);
    assert_eq!(
        client.read_import_assessment("bad/id").await.err(),
        Some(ClientError::InvalidRecordId)
    );
    assert_eq!(
        client.read_import_assessment(&"0".repeat(32)).await.err(),
        Some(ClientError::Http(404))
    );
    fixture.mode(1);
    assert_eq!(
        client.read_import_assessments(None).await.err(),
        Some(ClientError::Denied)
    );
    for (mode, id) in [
        (3, RECEIVED_ASSESSMENT),
        (4, ASSESSMENT),
        (5, ASSESSMENT),
        (6, ASSESSMENT),
    ] {
        fixture.mode(mode);
        assert_eq!(
            client.read_import_assessment(id).await.err(),
            Some(ClientError::InvalidResponse)
        );
    }
}
