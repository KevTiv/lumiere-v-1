use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use lumiere_desktop_client::expense_reports::{ExpenseReportError, ExpenseReportSubmission};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;

const ORG: u64 = 7;
const COMPANY: u64 = 9_007_199_254_740_993;
const OTHER_COMPANY: u64 = 11;
const REPORT: u64 = 9_007_199_254_741_015;
const OTHER_REPORT: u64 = 9_007_199_254_741_017;
const ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdea";

#[derive(Clone, Copy, Default)]
enum Submit {
    #[default]
    LostReply,
    NoEffect,
    OtherActor,
    AlreadyApproved,
    Reject,
    DenyReadback,
    MaskReadback,
}

#[derive(Default)]
struct FixtureData {
    report: Option<Value>,
    submitted: usize,
    detail_reads: usize,
    submit: Submit,
}

#[derive(Clone, Default)]
struct Fixture(Arc<Mutex<FixtureData>>);

impl Fixture {
    async fn start(credential: &str) -> (Self, DesktopClient) {
        let fixture = Self::default();
        fixture.0.lock().unwrap().report = Some(report());
        let router = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/bootstrap/currencies", get(currencies))
            .route("/api/query/expense-sheets", get(list))
            .route("/api/authoritative/expense-sheets/:id", get(detail))
            .route("/api/operations/erp.submit_expense_sheet", post(submit))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect(credential.into()).await.unwrap();
        (fixture, client)
    }
}

fn report() -> Value {
    let amount: Value = serde_json::from_str("9999999999999.12345").unwrap();
    json!({
        "id": REPORT.to_string(),
        "organizationId": ORG,
        "companyId": COMPANY,
        "employeeId": 81,
        "name": "December travel",
        "currencyId": 12,
        "state": {"draft": []},
        "totalAmount": amount,
        "submittedBy": null,
        "notes": {"some": "Airport shuttle"},
        "accountingDate": {"some": {"__timestamp_micros_since_unix_epoch__": 1798675200000000_i64}},
        "accountMoveId": {"some": [REPORT.to_string()]},
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Parameters {
    organization_id: u64,
    company_id: u64,
}

fn request_scope(headers: &HeaderMap, query: Parameters) {
    assert_eq!(query.organization_id, ORG);
    assert_eq!(query.company_id, COMPANY);
    assert!(matches!(
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok()),
        Some("Bearer operator" | "Bearer reader" | "Bearer owner")
    ));
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    let permissions = match headers.get("authorization").unwrap().to_str().unwrap() {
        "Bearer operator" => json!(["hr_expense_sheet:update"]),
        "Bearer reader" => json!(["expense_sheet:read"]),
        "Bearer owner" => json!(["*:*"]),
        _ => panic!("unexpected fixture identity"),
    };
    Json(json!({
        "identityHex": ACTOR, "organizationId": ORG,
        "fieldAccess": {
            "identityHex": ACTOR, "organizationId": ORG, "roleName": "Operator",
            "roleIds": [5], "rolePermissions": permissions, "isSuperuser": false,
            "orgPermissions": [], "fieldPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": COMPANY, "name": "Primary", "organizationId": ORG, "isParent": true},
        {"id": OTHER_COMPANY, "name": "Secondary", "organizationId": ORG, "isParent": false},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(json!({"data": [
        {"organizationId": ORG, "isActive": true, "companyId": COMPANY},
    ]}))
}

async fn currencies() -> Json<Value> {
    Json(json!({"data": [{"id": 12, "code": "RWF"}]}))
}

async fn list(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<Parameters>,
) -> Json<Value> {
    request_scope(&headers, query);
    let primary = fixture.0.lock().unwrap().report.clone().unwrap();
    let mut sibling = primary.clone();
    sibling["id"] = json!(OTHER_REPORT);
    sibling["companyId"] = json!(OTHER_COMPANY);
    Json(json!({"data": [sibling, primary]}))
}

async fn detail(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<Parameters>,
    Path(id): Path<u64>,
) -> Response {
    request_scope(&headers, query);
    let mut data = fixture.0.lock().unwrap();
    data.detail_reads += 1;
    if data.submitted > 0 && matches!(data.submit, Submit::DenyReadback) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match &data.report {
        Some(report) if id == REPORT => Json(json!({"data": report})).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn submit(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers.get("authorization").unwrap(), "Bearer operator");
    assert_eq!(body, json!({"sheetId": REPORT}));
    let mut state = fixture.0.lock().unwrap();
    state.submitted += 1;
    let actor = match state.submit {
        Submit::LostReply
        | Submit::AlreadyApproved
        | Submit::DenyReadback
        | Submit::MaskReadback => ACTOR,
        Submit::OtherActor => OTHER_ACTOR,
        Submit::NoEffect => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Submit::Reject => return StatusCode::UNPROCESSABLE_ENTITY.into_response(),
    };
    let new_state = match state.submit {
        Submit::AlreadyApproved => "Approved",
        _ => "Submitted",
    };
    let mask_readback = matches!(state.submit, Submit::MaskReadback);
    let report = state.report.as_mut().unwrap();
    report["state"] = json!({"tag": new_state});
    report["submittedBy"] = json!({"some": {"__identity__": format!("0x{actor}")}});
    if mask_readback {
        report.as_object_mut().unwrap().remove("submittedBy");
    }
    StatusCode::BAD_GATEWAY.into_response()
}

#[tokio::test]
async fn existing_reports_preserve_company_scope_and_exact_projection() {
    let (_, client) = Fixture::start("operator").await;
    let reports = client.read_expense_reports(1).await.unwrap();
    let [report] = reports.data.as_slice() else {
        panic!("one scoped report");
    };
    assert_eq!(report.id, REPORT);
    assert_eq!(report.currency_code.as_deref(), Some("RWF"));
    assert_eq!(report.total_amount.as_deref(), Some("9999999999999.12345"));
    assert_eq!(report.state.as_deref(), Some("Draft"));
    assert_eq!(report.notes.as_deref(), Some("Airport shuttle"));
    assert!(report.can_submit);

    let detail = client.read_expense_report(REPORT).await.unwrap();
    assert_eq!(detail.data.accounting_date_micros, Some(1798675200000000));
    assert_eq!(detail.data.account_move_id, Some(REPORT));
    assert_eq!(
        client.read_expense_report(OTHER_REPORT).await.err(),
        Some(ClientError::Http(404))
    );
}

#[tokio::test]
async fn lost_submit_response_requires_exact_report_and_same_actor_before_success() {
    let (fixture, client) = Fixture::start("operator").await;
    let scope = client.snapshot().unwrap().scope;
    assert!(matches!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .unwrap()
            .data,
        ExpenseReportSubmission::Draft(report) if report.id == REPORT && report.can_submit
    ));
    let saved = client.submit_expense_report(REPORT, scope).await.unwrap();
    assert_eq!(saved.data.id, REPORT);
    assert_eq!(saved.data.state.as_deref(), Some("Submitted"));
    assert!(!saved.data.can_submit);
    assert!(matches!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .unwrap()
            .data,
        ExpenseReportSubmission::Confirmed(report) if report.id == REPORT
    ));
    assert_eq!(
        client
            .submit_expense_report(REPORT, scope)
            .await
            .unwrap()
            .data
            .id,
        REPORT
    );
    assert_eq!(fixture.0.lock().unwrap().submitted, 1);
}

#[tokio::test]
async fn later_report_states_preserve_authoritative_submission_proof() {
    let (fixture, client) = Fixture::start("operator").await;
    fixture.0.lock().unwrap().submit = Submit::AlreadyApproved;
    let scope = client.snapshot().unwrap().scope;
    let result = client.submit_expense_report(REPORT, scope).await.unwrap();
    assert_eq!(result.data.state.as_deref(), Some("Approved"));

    for state in ["Approved", "Refused", "Posted", "Done"] {
        fixture.0.lock().unwrap().report.as_mut().unwrap()["state"] = json!({"tag": state});
        let checked = client
            .check_expense_report_submission(REPORT, scope)
            .await
            .unwrap();
        assert!(matches!(
            checked.data,
            ExpenseReportSubmission::Confirmed(report) if report.state.as_deref() == Some(state)
        ));
        assert_eq!(
            client
                .submit_expense_report(REPORT, scope)
                .await
                .unwrap()
                .data
                .state
                .as_deref(),
            Some(state)
        );
    }
    assert_eq!(fixture.0.lock().unwrap().submitted, 1);
}

#[tokio::test]
async fn submit_has_bounded_readback_and_never_redispatches_on_unknown_response() {
    let (fixture, client) = Fixture::start("operator").await;
    fixture.0.lock().unwrap().submit = Submit::NoEffect;
    let scope = client.snapshot().unwrap().scope;
    assert_eq!(
        client.submit_expense_report(REPORT, scope).await.err(),
        Some(ExpenseReportError::Unconfirmed)
    );
    assert_eq!(fixture.0.lock().unwrap().detail_reads, 7);
    assert!(matches!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .unwrap()
            .data,
        ExpenseReportSubmission::Draft(report) if report.can_submit
    ));
    assert_eq!(fixture.0.lock().unwrap().submitted, 1);
}

#[tokio::test]
async fn unavailable_effect_after_dispatch_is_unknown_and_reducer_rejection_is_definitive() {
    for (behavior, expected) in [
        (Submit::DenyReadback, ExpenseReportError::Unconfirmed),
        (Submit::MaskReadback, ExpenseReportError::Unconfirmed),
        (Submit::Reject, ExpenseReportError::Rejected(422)),
    ] {
        let (fixture, client) = Fixture::start("operator").await;
        fixture.0.lock().unwrap().submit = behavior;
        let scope = client.snapshot().unwrap().scope;
        assert_eq!(
            client.submit_expense_report(REPORT, scope).await.err(),
            Some(expected)
        );
        assert_eq!(fixture.0.lock().unwrap().submitted, 1);
    }
}

#[tokio::test]
async fn report_bookings_for_a_different_actor_do_not_confirm_submission() {
    let (fixture, client) = Fixture::start("operator").await;
    fixture.0.lock().unwrap().submit = Submit::OtherActor;
    let scope = client.snapshot().unwrap().scope;
    assert_eq!(
        client.submit_expense_report(REPORT, scope).await.err(),
        Some(ExpenseReportError::Unconfirmed)
    );
    assert!(matches!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .unwrap()
            .data,
        ExpenseReportSubmission::Changed(report) if report.state.as_deref() == Some("Submitted")
    ));
    assert_eq!(
        client.submit_expense_report(REPORT, scope).await.err(),
        Some(ExpenseReportError::NotDraft)
    );
    assert_eq!(fixture.0.lock().unwrap().submitted, 1);
}

#[tokio::test]
async fn stale_scope_masked_actor_or_missing_permission_prevents_submit() {
    let (read_only, client) = Fixture::start("reader").await;
    let report = client.read_expense_report(REPORT).await.unwrap();
    assert!(!report.data.can_submit);
    assert_eq!(
        client
            .submit_expense_report(REPORT, report.scope)
            .await
            .err(),
        Some(ExpenseReportError::Client(ClientError::Denied))
    );
    assert_eq!(read_only.0.lock().unwrap().submitted, 0);

    let (fixture, client) = Fixture::start("owner").await;
    let scope = client.snapshot().unwrap().scope;
    client.select_company(OTHER_COMPANY).unwrap();
    assert_eq!(
        client.submit_expense_report(REPORT, scope).await.err(),
        Some(ExpenseReportError::Client(ClientError::Stale))
    );
    assert_eq!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .err(),
        Some(ExpenseReportError::Client(ClientError::Stale))
    );
    let scope = client.select_company(COMPANY).unwrap().scope;
    fixture
        .0
        .lock()
        .unwrap()
        .report
        .as_mut()
        .unwrap()
        .as_object_mut()
        .unwrap()
        .remove("submittedBy");
    assert_eq!(
        client.submit_expense_report(REPORT, scope).await.err(),
        Some(ExpenseReportError::ReadbackUnavailable)
    );
    assert_eq!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .err(),
        Some(ExpenseReportError::ReadbackUnavailable)
    );
    assert_eq!(fixture.0.lock().unwrap().submitted, 0);
}

#[tokio::test]
async fn recovery_classifies_one_scoped_snapshot_and_rejects_unknown_state() {
    let (fixture, client) = Fixture::start("operator").await;
    let scope = client.snapshot().unwrap().scope;
    let checked = client
        .check_expense_report_submission(REPORT, scope)
        .await
        .unwrap();
    assert_eq!(checked.scope, scope);
    assert!(matches!(checked.data, ExpenseReportSubmission::Draft(_)));

    {
        let mut data = fixture.0.lock().unwrap();
        assert_eq!(data.detail_reads, 1);
        let report = data.report.as_mut().unwrap();
        report["state"] = json!({"tag": "Submitted"});
        report["submittedBy"] = json!({"some": {"__identity__": format!("0x{ACTOR}")}});
    }
    let checked = client
        .check_expense_report_submission(REPORT, scope)
        .await
        .unwrap();
    assert!(matches!(
        checked.data,
        ExpenseReportSubmission::Confirmed(_)
    ));
    {
        let mut data = fixture.0.lock().unwrap();
        assert_eq!(data.detail_reads, 2);
        data.report.as_mut().unwrap()["state"] = json!({"tag": "Unknown"});
    }
    assert_eq!(
        client
            .check_expense_report_submission(REPORT, scope)
            .await
            .err(),
        Some(ExpenseReportError::Client(ClientError::InvalidResponse))
    );
    let data = fixture.0.lock().unwrap();
    assert_eq!(data.detail_reads, 3);
    assert_eq!(data.submitted, 0);
}
