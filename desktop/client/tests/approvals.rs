use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use lumiere_desktop_client::approvals::{
    ApprovalAction, ApprovalAttempt, ApprovalError, ApprovalStatus, ApprovalTask,
};
use lumiere_desktop_client::{ClientError, DesktopClient, Scoped};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;

const ACTOR: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const DELEGATE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const REQUESTER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ORGANIZATION: u64 = 7;
const COMPANY: u64 = 9_007_199_254_740_993;
const OTHER_COMPANY: u64 = 11;
const TASK: u64 = 9_007_199_254_740_995;
const INSTANCE: u64 = 92;
const REVISION: u64 = 12;
const INSTANCE_REVISION: u64 = 8;
const EVENT: u64 = 99;
const KEY: &str = "attempt-123";
const CORRELATION: &str = "corr-455";

#[derive(Clone, Default)]
struct Fixture {
    mode: Arc<AtomicU8>,
    submitted: Arc<Mutex<Vec<Dispatch>>>,
}

#[derive(Clone, Debug)]
struct Dispatch {
    operation: String,
    params: Value,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self::default();
        let routes = Router::new()
            .route("/api/session/field-access", get(field_access))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/workflow-human-tasks", get(board))
            .route("/api/query/workflow-human-task-events", get(events))
            .route("/api/operations/:operation", post(operation))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let client = DesktopClient::new(&origin).unwrap();
        client.connect("owner".into()).await.unwrap();
        (fixture, client)
    }

    fn set_mode(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }

    fn mode(&self) -> u8 {
        self.mode.load(Ordering::SeqCst)
    }

    fn last_dispatch(&self) -> Option<Dispatch> {
        self.submitted.lock().unwrap().last().cloned()
    }
}

async fn field_access(headers: HeaderMap) -> Json<Value> {
    let identity = match headers["authorization"].to_str().unwrap() {
        "Bearer owner" => ACTOR,
        "Bearer other" => REQUESTER,
        _ => panic!("missing fixture credential"),
    };
    Json(json!({
        "identityHex": identity, "organizationId": ORGANIZATION,
        "fieldAccess": {
            "identityHex": identity, "organizationId": ORGANIZATION,
            "roleName": "Approver", "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({"data": [
        {"id": COMPANY, "organizationId": ORGANIZATION, "name": "First", "isParent": true},
        {"id": OTHER_COMPANY, "organization_id": ORGANIZATION, "name": "Second"},
    ]}))
}

async fn membership() -> Json<Value> {
    Json(
        json!({"data": [{"organizationId": ORGANIZATION, "companyId": COMPANY, "isActive": true}]}),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoardQuery {
    company_id: u64,
    work_scope: String,
    work_view: String,
    limit: u64,
    cursor: Option<String>,
    task_id: Option<u64>,
    command_kind: Option<String>,
    idempotency_key: Option<String>,
    input_hash: Option<String>,
    acting_for: Option<String>,
}

async fn board(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<BoardQuery>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer owner");
    assert_eq!(query.work_scope, "finance");
    assert_eq!(query.work_view, "eligible");
    assert_eq!(query.limit, 50);
    assert_eq!(query.company_id, COMPANY);
    let status = if fixture.mode() == 7 {
        "Open"
    } else {
        resulting_status(fixture.last_dispatch().as_ref())
    };
    let revision = REVISION + u64::from(fixture.last_dispatch().is_some() || fixture.mode() == 1);
    let mut row = task_row(status, revision);
    if fixture.mode() == 7 {
        row["assignment"] = json!("AllCandidates");
        row["workActions"] = json!(["approve"]);
    }
    if fixture.mode() == 2 {
        row["companyId"] = json!(OTHER_COMPANY);
    }
    if query.task_id.is_none() {
        let mut closed = task_row("Completed", REVISION);
        closed["id"] = json!((TASK + 1).to_string());
        return Json(if query.cursor.as_deref() == Some("approved-cursor") {
            json!({"data": [], "nextCursor": null})
        } else {
            json!({"data": [row, closed], "nextCursor": "approved-cursor"})
        });
    }

    assert_eq!(query.task_id, Some(TASK));
    assert!(query.cursor.is_none());
    let mut evidence = Value::Null;
    if let Some(kind) = query.command_kind.as_deref() {
        let dispatch = fixture.last_dispatch().unwrap();
        let decision = dispatch.params["decision"]
            .as_object()
            .and_then(|object| object.keys().next());
        let principal = dispatch.params["acting_for"]["some"]["__identity__"]
            .as_str()
            .map(|text| text.trim_start_matches("0x"));
        assert_eq!(query.acting_for.as_deref(), principal);
        assert_eq!(query.idempotency_key.as_deref(), Some(KEY));
        let hash = server_hash(&dispatch, principal);
        assert_eq!(query.input_hash.as_deref(), Some(hash.as_str()));
        if fixture.mode() != 4 {
            evidence = json!({
                "organizationId": ORGANIZATION.to_string(), "companyId": COMPANY.to_string(),
                "taskId": TASK.to_string(), "workflowInstanceId": INSTANCE.to_string(),
                "priorRevision": REVISION.to_string(), "resultRevision": revision.to_string(),
                "eventId": EVENT.to_string(), "actorIdentityHex": if fixture.mode() == 3 { REQUESTER } else { ACTOR },
                "actingForIdentityHex": principal, "commandKind": kind, "decision": decision,
                "idempotencyKey": KEY, "inputHash": hash, "resultStatus": status,
            });
        }
    }
    Json(json!({"data": [row], "nextCursor": null, "commandEvidence": evidence}))
}

fn task_row(status: &str, revision: u64) -> Value {
    // The deployed projection carries both exact instance revision spellings.
    json!({
        "id": TASK.to_string(), "companyId": COMPANY, "organization_id": ORGANIZATION,
        "workflow_instance_id": INSTANCE.to_string(), "revision": revision,
        "instanceRevision": INSTANCE_REVISION, "instance_revision": INSTANCE_REVISION,
        "assignment": {"tag": "AnyCandidate"}, "status": status, "workModule": "expenses",
        "subject_model": "hr_expense_sheet", "subject_id": "39",
        "subject_revision_hash": "source-revision", "node_key": "review",
        "workSourceTitle": "Expense batch", "requireCommentOnReject": true,
        "directlyEligible": true, "requested_by": {"__identity__": format!("0x{REQUESTER}")},
        "workActions": ["claim", "approve"], "workTeamRefs": [],
        "actingForOptions": [{"identityHex": DELEGATE, "label": "Temporary manager", "workActions": ["reject"]}],
    })
}

fn resulting_status(dispatch: Option<&Dispatch>) -> &'static str {
    match dispatch {
        Some(dispatch) if dispatch.operation == "erp.claim_workflow_human_task" => "Claimed",
        Some(dispatch) if dispatch.params["decision"].get("reject").is_some() => "Rejected",
        Some(dispatch) if dispatch.params["decision"].get("approve").is_some() => "Approved",
        _ => "Open",
    }
}

fn server_hash(dispatch: &Dispatch, principal: Option<&str>) -> String {
    let mut fields = [ORGANIZATION, COMPANY, TASK, REVISION]
        .map(|id| id.to_string())
        .to_vec();
    if let Some(decision) = dispatch.params["decision"].as_object() {
        fields.push(INSTANCE_REVISION.to_string());
        fields.push(decision.keys().next().unwrap().clone());
        fields.push(principal.unwrap_or_default().into());
        fields.push(
            dispatch.params["comment"]["some"]
                .as_str()
                .unwrap_or_default()
                .into(),
        );
    } else if let Some(comment) = dispatch.params["comment"].as_str() {
        fields.push(comment.into());
    } else {
        fields.push(principal.unwrap_or_default().into());
    }
    let bytes = fields
        .iter()
        .flat_map(|field| {
            (field.len() as u64)
                .to_be_bytes()
                .into_iter()
                .chain(field.bytes())
        })
        .collect::<Vec<_>>();
    format!("sha256:{:x}", Sha256::digest(bytes))
}

async fn operation(
    Path(operation): Path<String>,
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer owner");
    assert_eq!(body.as_object().unwrap().len(), 1);
    let params = &body["params"];
    assert_eq!(params["company_id"], COMPANY);
    assert_eq!(params["task_id"], TASK);
    assert_eq!(params["idempotency_key"], KEY);
    assert_eq!(params["correlation_id"], CORRELATION);
    match operation.as_str() {
        "erp.claim_workflow_human_task" | "erp.add_workflow_human_task_comment" => {
            assert_eq!(params["expected_revision"], REVISION);
        }
        "erp.decide_workflow_human_task" => {
            assert_eq!(params["expected_task_revision"], REVISION);
            assert_eq!(params["expected_instance_revision"], INSTANCE_REVISION);
            assert_eq!(params["causation_id"], json!({"none": []}));
        }
        _ => panic!("unexpected approval operation"),
    }
    fixture.submitted.lock().unwrap().push(Dispatch {
        operation,
        params: params.clone(),
    });
    // The service can commit before the public HTTP acknowledgement is available.
    if fixture.mode() != 5 {
        StatusCode::SERVICE_UNAVAILABLE.into_response()
    } else {
        StatusCode::OK.into_response()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventQuery {
    organization_id: u64,
    company_id: u64,
}

async fn events(
    State(fixture): State<Fixture>,
    headers: HeaderMap,
    Query(query): Query<EventQuery>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer owner");
    assert_eq!(query.organization_id, ORGANIZATION);
    assert_eq!(query.company_id, COMPANY);
    let dispatch = fixture.last_dispatch().unwrap();
    Json(json!({"data": [{
        "id": EVENT, "organization_id": ORGANIZATION, "company_id": COMPANY, "task_id": TASK,
        "workflow_instance_id": INSTANCE, "actor": {"__identity__": format!("0x{ACTOR}")},
        "acting_for": null, "prior_revision": REVISION, "next_revision": REVISION + 1,
        "prior_status": "Open", "next_status": "Open", "command_kind": "Comment", "decision": null,
        "idempotency_key": KEY, "correlation_id": CORRELATION, "input_hash": server_hash(&dispatch, None),
        "comment": dispatch.params["comment"]
    }]}))
}

fn prepare(
    client: &DesktopClient,
    task: &Scoped<ApprovalTask>,
    action: ApprovalAction,
    principal: Option<&str>,
    comment: Option<&str>,
) -> Result<ApprovalAttempt, ApprovalError> {
    client.prepare_approval(
        task,
        action,
        principal,
        comment,
        KEY.into(),
        CORRELATION.into(),
    )
}

#[tokio::test]
async fn inbox_keeps_pending_company_tasks_and_distinguishes_principal_actions() {
    let (fixture, client) = Fixture::start().await;
    let page = client.read_approvals(None).await.unwrap().data;
    assert_eq!(page.tasks.len(), 1);
    assert_eq!(page.tasks[0].id, TASK);
    assert_eq!(
        page.tasks[0].subject.title.as_deref(),
        Some("Expense batch")
    );
    assert_eq!(
        page.tasks[0].actions_for(None),
        [
            ApprovalAction::Claim,
            ApprovalAction::Approve,
            ApprovalAction::Comment
        ]
    );
    assert_eq!(
        page.tasks[0].actions_for(Some(DELEGATE)),
        [ApprovalAction::Reject]
    );
    assert!(
        client
            .read_approvals(page.next_cursor.as_deref())
            .await
            .unwrap()
            .data
            .tasks
            .is_empty()
    );
    fixture.set_mode(2);
    assert_eq!(
        client.read_approvals(None).await.unwrap_err(),
        ClientError::InvalidResponse
    );
}

#[tokio::test]
async fn delegated_rejection_requires_a_reason_and_proves_lost_ack_once() {
    let (fixture, client) = Fixture::start().await;
    let task = client.read_approval(TASK).await.unwrap();
    assert_eq!(
        prepare(&client, &task, ApprovalAction::Reject, None, Some("reason")).err(),
        Some(ApprovalError::Ineligible)
    );
    assert_eq!(
        prepare(
            &client,
            &task,
            ApprovalAction::Reject,
            Some(DELEGATE),
            Some(" ")
        )
        .err(),
        Some(ApprovalError::ReasonRequired)
    );
    let mut attempt = prepare(
        &client,
        &task,
        ApprovalAction::Reject,
        Some(DELEGATE),
        Some("\u{00a0} Vérifier la facture "),
    )
    .unwrap();
    let result = client.apply_approval(&mut attempt).await.unwrap();
    assert_eq!(result.data.event_id, EVENT);
    assert_eq!(result.data.task_id, TASK);
    assert_eq!(result.data.status, ApprovalStatus::Rejected);
    assert_eq!(
        client
            .apply_approval(&mut attempt)
            .await
            .unwrap()
            .data
            .event_id,
        EVENT
    );
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
    let dispatch = fixture.last_dispatch().unwrap();
    assert_eq!(dispatch.params["decision"], json!({"reject": []}));
    assert_eq!(
        dispatch.params["comment"],
        json!({"some": "Vérifier la facture"})
    );
    assert_eq!(
        dispatch.params["acting_for"],
        json!({"some": {"__identity__": format!("0x{DELEGATE}")}})
    );
}

#[tokio::test]
async fn changed_revision_stops_before_dispatch_and_old_scope_cannot_prepare() {
    let (fixture, client) = Fixture::start().await;
    let task = client.read_approval(TASK).await.unwrap();
    let mut attempt = prepare(&client, &task, ApprovalAction::Claim, None, None).unwrap();
    fixture.set_mode(1);
    assert_eq!(
        client.apply_approval(&mut attempt).await.unwrap_err(),
        ApprovalError::TaskChanged
    );
    assert!(!attempt.was_dispatched());
    assert!(fixture.last_dispatch().is_none());
    client.select_company(OTHER_COMPANY).unwrap();
    assert_eq!(
        prepare(&client, &task, ApprovalAction::Claim, None, None).err(),
        Some(ApprovalError::Client(ClientError::Stale))
    );
}

#[tokio::test]
async fn incorrect_evidence_stays_unconfirmed_until_same_actor_restores_and_checks() {
    let (fixture, client) = Fixture::start().await;
    let task = client.read_approval(TASK).await.unwrap();
    let mut attempt = prepare(
        &client,
        &task,
        ApprovalAction::Approve,
        None,
        Some("private review text"),
    )
    .unwrap();
    fixture.set_mode(3);
    assert_eq!(
        client.apply_approval(&mut attempt).await.unwrap_err(),
        ApprovalError::Unconfirmed
    );
    assert!(attempt.was_dispatched());
    let checkpoint = serde_json::to_string(&attempt.checkpoint()).unwrap();
    assert!(!checkpoint.contains("private review text"));
    assert!(!checkpoint.contains("Expense batch"));
    client.connect("other".into()).await.unwrap();
    assert_eq!(
        client
            .restore_approval_checkpoint(serde_json::from_str(&checkpoint).unwrap())
            .err(),
        Some(ApprovalError::Client(ClientError::Stale))
    );
    client.connect("owner".into()).await.unwrap();
    let mut restored = client
        .restore_approval_checkpoint(serde_json::from_str(&checkpoint).unwrap())
        .unwrap();
    fixture.set_mode(0);
    assert_eq!(
        client
            .apply_approval(&mut restored)
            .await
            .unwrap()
            .data
            .status,
        ApprovalStatus::Approved
    );
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn claim_and_evidence_comment_use_distinct_typed_commands() {
    for action in [ApprovalAction::Claim, ApprovalAction::Comment] {
        let (fixture, client) = Fixture::start().await;
        let task = client.read_approval(TASK).await.unwrap();
        let comment = (action == ApprovalAction::Comment).then_some("Attach reviewed evidence.");
        let mut attempt = prepare(&client, &task, action, None, comment).unwrap();
        let receipt = client.apply_approval(&mut attempt).await.unwrap().data;
        assert_eq!(receipt.event_id, EVENT);
        let dispatch = fixture.last_dispatch().unwrap();
        if action == ApprovalAction::Claim {
            assert_eq!(receipt.status, ApprovalStatus::Claimed);
            assert_eq!(dispatch.params["acting_for"], json!({"none": []}));
        } else {
            assert_eq!(receipt.status, ApprovalStatus::Open);
            assert_eq!(dispatch.params["comment"], "Attach reviewed evidence.");
            assert!(dispatch.params.get("acting_for").is_none());
        }
    }
}

#[tokio::test]
async fn partial_all_candidates_vote_confirms_an_open_result() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(7);
    let task = client.read_approval(TASK).await.unwrap();
    let mut attempt = prepare(&client, &task, ApprovalAction::Approve, None, None).unwrap();
    let receipt = client.apply_approval(&mut attempt).await.unwrap().data;
    assert_eq!(receipt.status, ApprovalStatus::Open);
    assert_eq!(receipt.revision, REVISION + 1);
    assert_eq!(fixture.submitted.lock().unwrap().len(), 1);
}
