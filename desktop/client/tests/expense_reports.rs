use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use lumiere_desktop_client::expense_reports::{
    ExpenseReportDecision, ExpenseReportDecisionCheckpoint, ExpenseReportDecisionEffect,
    ExpenseReportDecisionError, ExpenseReportError, ExpenseReportSubmission,
};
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

#[derive(Clone, Copy, Default)]
enum Review {
    #[default]
    Approve,
    Queue,
    QueueWrongEvidence,
    Refuse,
    RefuseOtherActor,
    RefuseDifferentReason,
    RefuseHistoryDenied,
    RefuseHistoryWrongScope,
}

#[derive(Default)]
struct FixtureData {
    report: Option<Value>,
    report_lines: Option<Vec<Value>>,
    submitted: usize,
    detail_reads: usize,
    submit: Submit,
    review: Review,
    review_posts: Vec<Value>,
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
            .route(
                "/api/operations/erp.approve_expense_sheet",
                post(approve_report),
            )
            .route(
                "/api/operations/erp.refuse_expense_sheet",
                post(refuse_report),
            )
            .route(
                "/api/history/records/expense_sheet/:id",
                get(report_history),
            )
            .route("/api/query/workflow-human-tasks", get(report_tasks))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect(credential.into()).await.unwrap();
        (fixture, client)
    }

    async fn manager(review: Review) -> (Self, DesktopClient) {
        let (fixture, client) = Self::start("manager").await;
        {
            let mut data = fixture.0.lock().unwrap();
            data.review = review;
            let row = data.report.as_mut().unwrap();
            row["state"] = json!({"submitted": []});
            row["submittedBy"] = json!({"__identity__": format!("0x{OTHER_ACTOR}")});
            row["approverId"] = Value::Null;
        }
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
    #[serde(default)]
    include_relations: bool,
}

fn request_scope(headers: &HeaderMap, query: Parameters) {
    assert_eq!(query.organization_id, ORG);
    assert_eq!(query.company_id, COMPANY);
    assert!(matches!(
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok()),
        Some("Bearer operator" | "Bearer reader" | "Bearer owner" | "Bearer manager")
    ));
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    let permissions = match headers.get("authorization").unwrap().to_str().unwrap() {
        "Bearer operator" => json!(["hr_expense_sheet:update"]),
        "Bearer reader" => json!(["expense_sheet:read"]),
        "Bearer owner" => json!(["*:*"]),
        "Bearer manager" => json!([
            "hr_expense_sheet:approve",
            "business_history:read",
            "workflows:read"
        ]),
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
    let include_relations = query.include_relations;
    request_scope(&headers, query);
    let mut data = fixture.0.lock().unwrap();
    data.detail_reads += 1;
    if data.submitted > 0 && matches!(data.submit, Submit::DenyReadback) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match &data.report {
        Some(report) if id == REPORT && include_relations => {
            let relations = match &data.report_lines {
                Some(lines) => json!({"lines": lines}),
                None => json!({}),
            };
            Json(json!({"data": report, "relations": relations})).into_response()
        }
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

async fn approve_report(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer manager");
    assert_eq!(body, json!({"sheetId": REPORT}));
    let mut store = fixture.0.lock().unwrap();
    store.review_posts.push(body);
    if matches!(store.review, Review::Approve) {
        let report = store.report.as_mut().unwrap();
        report["state"] = json!({"tag": "Posted"});
        report["approverId"] = json!({"__identity__": format!("0x{ACTOR}")});
    }
    StatusCode::BAD_GATEWAY.into_response()
}

async fn refuse_report(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer manager");
    assert_eq!(
        body,
        json!({"sheetId": REPORT, "params": {"reason": {"some": "Missing invoice"}}})
    );
    let mut store = fixture.0.lock().unwrap();
    store.review_posts.push(body);
    let reason = match store.review {
        Review::RefuseDifferentReason => "Unexpected duplicate",
        _ => "Missing invoice",
    };
    let report = store.report.as_mut().unwrap();
    report["state"] = json!({"refused": []});
    report["notes"] = json!({"some": format!("Airport shuttle\nRefused: {reason}")});
    StatusCode::BAD_GATEWAY.into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryParameters {
    company_id: u64,
    limit: u32,
}

async fn report_history(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<HistoryParameters>,
    Path(id): Path<u64>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer manager");
    assert_eq!(query.company_id, COMPANY);
    assert_eq!(query.limit, 50);
    assert_eq!(id, REPORT);
    let store = fixture.0.lock().unwrap();
    if matches!(store.review, Review::RefuseHistoryDenied) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let events = if store.review_posts.is_empty() {
        vec![]
    } else {
        let actor = if matches!(store.review, Review::RefuseOtherActor) {
            OTHER_ACTOR
        } else {
            ACTOR
        };
        vec![
            json!({"id": "513", "operation": "refuse_expense_sheet", "actorIdentity": actor,
            "changedResource": "expense-sheets", "changedRecordId": REPORT.to_string(),
            "changes": [{"field": "state", "before": "Submitted", "after": "Refused"}]}),
        ]
    };
    let company = if !store.review_posts.is_empty()
        && matches!(store.review, Review::RefuseHistoryWrongScope)
    {
        OTHER_COMPANY
    } else {
        COMPANY
    };
    Json(
        json!({"schemaVersion": 1, "resource": "expense_sheet", "recordId": REPORT.to_string(),
        "companyId": company.to_string(), "data": events}),
    )
    .into_response()
}

async fn report_tasks(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<Parameters>,
) -> Json<Value> {
    request_scope(&headers, query);
    let store = fixture.0.lock().unwrap();
    if store.review_posts.is_empty()
        || !matches!(store.review, Review::Queue | Review::QueueWrongEvidence)
    {
        return Json(json!({"data": []}));
    }
    let mut task = json!({ "id": "9007199254741103", "organization_id": ORG, "company_id": COMPANY,
        "subject_model": "hr_expense_sheet", "subject_id": REPORT.to_string(),
        "requested_by": {"__identity__": format!("0x{ACTOR}")}, "status": {"open": []},
        "correlation_id": format!("expense-sheet:{REPORT}:approve"), "guarded_action": [[5, []], 1] });
    if matches!(store.review, Review::QueueWrongEvidence) {
        task["guarded_action"] = json!([[4, []], 1]);
    }
    let mut sibling = task.clone();
    sibling["id"] = json!("9007199254741104");
    sibling["company_id"] = json!(OTHER_COMPANY);
    Json(json!({"data": [sibling, task]}))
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

#[tokio::test]
async fn report_direct_approval_confirms_same_actor_after_posting() {
    let (fixture, client) = Fixture::manager(Review::Approve).await;
    let before = client.read_expense_report(REPORT).await.unwrap();
    assert!(before.data.can_approve);
    assert!(before.data.can_refuse);
    let attempt = client
        .prepare_expense_report_decision(REPORT, before.scope, ExpenseReportDecision::Approve)
        .await
        .unwrap();
    let checkpoint = attempt.checkpoint();
    assert_eq!(checkpoint.report_id(), REPORT);
    let outcome = client.apply_expense_report_decision(attempt).await.unwrap();
    assert!(
        matches!(outcome.data, ExpenseReportDecisionEffect::Approved(report) if report.state.as_deref() == Some("Posted"))
    );
    let checked = client
        .check_expense_report_decision(before.scope, &checkpoint)
        .await
        .unwrap();
    assert!(
        matches!(checked.data, Some(ExpenseReportDecisionEffect::Approved(report)) if report.id == REPORT)
    );
    assert_eq!(fixture.0.lock().unwrap().review_posts.len(), 1);
}

#[tokio::test]
async fn report_approval_separates_exact_guard_queue_from_committed_approval() {
    for (behavior, exact) in [(Review::Queue, true), (Review::QueueWrongEvidence, false)] {
        let (fixture, client) = Fixture::manager(behavior).await;
        let scope = client.snapshot().unwrap().scope;
        let attempt = client
            .prepare_expense_report_decision(REPORT, scope, ExpenseReportDecision::Approve)
            .await
            .unwrap();
        let checkpoint = attempt.checkpoint();
        let outcome = client.apply_expense_report_decision(attempt).await;
        let checked = client
            .check_expense_report_decision(scope, &checkpoint)
            .await
            .unwrap();
        if exact {
            assert!(
                matches!(outcome.unwrap().data, ExpenseReportDecisionEffect::Queued { report, task_id: 9_007_199_254_741_103 } if report.state.as_deref() == Some("Submitted"))
            );
            assert!(matches!(
                checked.data,
                Some(ExpenseReportDecisionEffect::Queued { .. })
            ));
        } else {
            assert_eq!(outcome.err(), Some(ExpenseReportDecisionError::Unconfirmed));
            assert!(checked.data.is_none());
        }
        assert_eq!(fixture.0.lock().unwrap().review_posts.len(), 1);
    }
}

#[tokio::test]
async fn report_refusal_checks_exact_reason_and_independent_actor_event() {
    for (behavior, exact) in [
        (Review::Refuse, true),
        (Review::RefuseOtherActor, false),
        (Review::RefuseDifferentReason, false),
        (Review::RefuseHistoryWrongScope, false),
    ] {
        let (fixture, client) = Fixture::manager(behavior).await;
        let scope = client.snapshot().unwrap().scope;
        let attempt = client
            .prepare_expense_report_decision(
                REPORT,
                scope,
                ExpenseReportDecision::Refuse {
                    reason: "  Missing invoice  ".into(),
                },
            )
            .await
            .unwrap();
        let serialized = serde_json::to_string(&attempt.checkpoint()).unwrap();
        assert!(!serialized.contains("Missing invoice"));
        assert!(!serialized.contains("Airport shuttle"));
        let checkpoint: ExpenseReportDecisionCheckpoint =
            serde_json::from_str(&serialized).unwrap();
        let outcome = client.apply_expense_report_decision(attempt).await;
        if exact {
            assert!(
                matches!(outcome.unwrap().data, ExpenseReportDecisionEffect::Refused { report, event_id: 513 } if report.state.as_deref() == Some("Refused"))
            );
            let checked = client
                .check_expense_report_decision(scope, &checkpoint)
                .await
                .unwrap();
            assert!(matches!(
                checked.data,
                Some(ExpenseReportDecisionEffect::Refused { event_id: 513, .. })
            ));
        } else {
            assert_eq!(outcome.err(), Some(ExpenseReportDecisionError::Unconfirmed));
        }
        assert_eq!(fixture.0.lock().unwrap().review_posts.len(), 1);
    }
}

#[tokio::test]
async fn report_decision_preflight_blocks_self_review_and_unreadable_history() {
    let (fixture, client) = Fixture::manager(Review::RefuseHistoryDenied).await;
    let scope = client.snapshot().unwrap().scope;
    assert_eq!(
        client
            .prepare_expense_report_decision(
                REPORT,
                scope,
                ExpenseReportDecision::Refuse {
                    reason: "Missing invoice".into()
                }
            )
            .await
            .err(),
        Some(ExpenseReportDecisionError::EvidenceUnavailable)
    );
    assert_eq!(
        client
            .prepare_expense_report_decision(
                REPORT,
                scope,
                ExpenseReportDecision::Refuse {
                    reason: "  ".into()
                }
            )
            .await
            .err(),
        Some(ExpenseReportDecisionError::InvalidReason)
    );
    fixture.0.lock().unwrap().report.as_mut().unwrap()["submittedBy"] = json!(ACTOR);
    let report = client.read_expense_report(REPORT).await.unwrap();
    assert!(!report.data.can_approve);
    assert!(!report.data.can_refuse);
    assert_eq!(
        client
            .prepare_expense_report_decision(REPORT, scope, ExpenseReportDecision::Approve)
            .await
            .err(),
        Some(ExpenseReportDecisionError::Client(ClientError::Denied))
    );
    assert!(fixture.0.lock().unwrap().review_posts.is_empty());
}

#[tokio::test]
async fn report_detail_distinguishes_empty_unavailable_and_exact_related_lines() {
    let (fixture, client) = Fixture::start("operator").await;
    assert!(
        client
            .read_expense_report(REPORT)
            .await
            .unwrap()
            .data
            .lines
            .is_none()
    );
    fixture.0.lock().unwrap().report_lines = Some(vec![]);
    assert_eq!(
        client
            .read_expense_report(REPORT)
            .await
            .unwrap()
            .data
            .lines
            .unwrap()
            .len(),
        0
    );
    let amount: Value = serde_json::from_str("9007199254740.012345").unwrap();
    let linked = json!({
        "id": "9007199254741110", "organization_id": ORG, "company_id": COMPANY,
        "employee_id": 81, "sheet_id": {"some": [REPORT.to_string()]},
        "name": "Transit fare", "date": {"__timestamp_micros_since_unix_epoch__": 1798675200000000_i64},
        "state": {"submitted": []}, "total_amount": amount, "currency_id": 12, "has_receipt": true,
    });
    fixture.0.lock().unwrap().report_lines = Some(vec![linked.clone()]);
    let lines = client
        .read_expense_report(REPORT)
        .await
        .unwrap()
        .data
        .lines
        .unwrap();
    let [line] = lines.as_slice() else {
        panic!("one verified related line");
    };
    assert_eq!(line.id, 9_007_199_254_741_110);
    assert_eq!(line.total_amount.as_deref(), Some("9007199254740.012345"));
    assert_eq!(line.currency_code.as_deref(), Some("RWF"));
    assert_eq!(line.date_micros, Some(1798675200000000));
    assert_eq!(line.has_receipt, Some(true));
    let scope = client.snapshot().unwrap().scope;
    let check = client
        .check_expense_report_submission(REPORT, scope)
        .await
        .unwrap();
    assert!(matches!(check.data, ExpenseReportSubmission::Draft(report) if report.lines.is_none()));

    for (field, other) in [
        ("company_id", json!(OTHER_COMPANY)),
        ("sheet_id", json!(OTHER_REPORT)),
        ("employee_id", json!(82)),
    ] {
        let mut wrong = linked.clone();
        wrong[field] = other;
        fixture.0.lock().unwrap().report_lines = Some(vec![wrong]);
        assert_eq!(
            client.read_expense_report(REPORT).await.err(),
            Some(ClientError::InvalidResponse)
        );
    }
    fixture.0.lock().unwrap().report_lines = Some(vec![linked.clone(), linked]);
    assert_eq!(
        client.read_expense_report(REPORT).await.err(),
        Some(ClientError::InvalidResponse)
    );
}

#[tokio::test]
async fn report_decision_preflight_detects_session_and_report_changes_before_dispatch() {
    let (fixture, client) = Fixture::manager(Review::Refuse).await;
    let scope = client.snapshot().unwrap().scope;
    let decision = ExpenseReportDecision::Refuse {
        reason: "Missing invoice".into(),
    };
    let attempt = client
        .prepare_expense_report_decision(REPORT, scope, decision.clone())
        .await
        .unwrap();
    let checkpoint = attempt.checkpoint();
    fixture.0.lock().unwrap().report.as_mut().unwrap()["notes"] = json!("New report notes");
    assert_eq!(
        client.apply_expense_report_decision(attempt).await.err(),
        Some(ExpenseReportDecisionError::Changed)
    );
    let attempt = client
        .prepare_expense_report_decision(REPORT, scope, decision)
        .await
        .unwrap();
    client.connect("manager".into()).await.unwrap();
    assert_eq!(
        client.apply_expense_report_decision(attempt).await.err(),
        Some(ExpenseReportDecisionError::Client(ClientError::Stale))
    );
    assert_eq!(
        client
            .check_expense_report_decision(scope, &checkpoint)
            .await
            .err(),
        Some(ExpenseReportDecisionError::Client(ClientError::Stale))
    );
    assert!(fixture.0.lock().unwrap().review_posts.is_empty());
}
