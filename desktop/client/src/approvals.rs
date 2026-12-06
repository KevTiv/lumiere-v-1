//! Finance approval tasks and actor-owned command receipts.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scope, Scoped, SessionSnapshot};

const BOARD: &str = "/api/query/workflow-human-tasks";
const EVENTS: &str = "/api/query/workflow-human-task-events";
const PAGE_LIMIT: usize = 50;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum ApprovalStatus {
    Open,
    Claimed,
    Approved,
    Rejected,
    Completed,
    Invalidated,
    Cancelled,
}

impl ApprovalStatus {
    fn parse(value: &Value) -> Option<Self> {
        match enum_tag(value)?.to_ascii_lowercase().as_str() {
            "open" => Some(Self::Open),
            "claimed" => Some(Self::Claimed),
            "approved" => Some(Self::Approved),
            "rejected" => Some(Self::Rejected),
            "completed" => Some(Self::Completed),
            "invalidated" => Some(Self::Invalidated),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }

    fn pending(self) -> bool {
        matches!(self, Self::Open | Self::Claimed)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum ApprovalAction {
    Claim,
    Approve,
    Reject,
    Complete,
    Comment,
}

impl ApprovalAction {
    fn key(self) -> &'static str {
        match self {
            Self::Claim => "claim",
            Self::Approve => "approve",
            Self::Reject => "reject",
            Self::Complete => "complete",
            Self::Comment => "comment",
        }
    }

    fn command_kind(self) -> &'static str {
        match self {
            Self::Claim => "claim",
            Self::Comment => "comment",
            Self::Approve | Self::Reject | Self::Complete => "decision",
        }
    }

    fn operation(self) -> &'static str {
        match self {
            Self::Claim => "/api/operations/erp.claim_workflow_human_task",
            Self::Comment => "/api/operations/erp.add_workflow_human_task_comment",
            Self::Approve | Self::Reject | Self::Complete => {
                "/api/operations/erp.decide_workflow_human_task"
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct ApprovalPrincipal {
    pub identity_hex: String,
    pub label: String,
    pub actions: Vec<ApprovalAction>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovalSubject {
    pub model: String,
    pub id: u64,
    pub title: Option<String>,
    pub revision_hash: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ApprovalTask {
    pub id: u64,
    pub company_id: u64,
    pub workflow_instance_id: u64,
    pub revision: u64,
    pub instance_revision: u64,
    pub status: ApprovalStatus,
    pub subject: ApprovalSubject,
    pub module: String,
    pub node_key: Option<String>,
    pub requires_rejection_reason: bool,
    pub directly_eligible: bool,
    pub delegates: Vec<ApprovalPrincipal>,
    direct_actions: Vec<ApprovalAction>,
    assignment: String,
}

impl ApprovalTask {
    pub fn actions_for(&self, acting_for: Option<&str>) -> Vec<ApprovalAction> {
        if !self.status.pending() {
            return Vec::new();
        }
        match acting_for {
            None if self.directly_eligible => self.direct_actions.clone(),
            Some(principal) => self
                .delegates
                .iter()
                .find(|option| option.identity_hex.eq_ignore_ascii_case(principal))
                .map_or_else(Vec::new, |option| option.actions.clone()),
            None => Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct ApprovalPage {
    pub tasks: Vec<ApprovalTask>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ApprovalReceipt {
    pub task_id: u64,
    pub event_id: u64,
    pub revision: u64,
    pub status: ApprovalStatus,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ApprovalError {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("the selected actor cannot perform this action on the request")]
    Ineligible,
    #[error("the approval changed since you reviewed it. Open the request again.")]
    TaskChanged,
    #[error("the approval attempt is invalid")]
    InvalidAttempt,
    #[error("enter a reason or comment")]
    ReasonRequired,
    #[error("the comment exceeds 8192 bytes")]
    CommentTooLong,
    #[error("the server rejected the approval action (HTTP {0})")]
    Rejected(u16),
    #[error("the approval action is unconfirmed. Keep the attempt and check its status.")]
    Unconfirmed,
}

/// The immutable, read-only identity of one attempted workflow action.
#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalCheckpoint {
    organization_id: u64,
    company_id: u64,
    task_id: u64,
    workflow_instance_id: u64,
    revision: u64,
    instance_revision: u64,
    status: ApprovalStatus,
    actor: String,
    acting_for: Option<String>,
    action: ApprovalAction,
    idempotency_key: String,
    correlation_id: String,
    input_hash: String,
}

impl ApprovalCheckpoint {
    pub fn task_id(&self) -> u64 {
        self.task_id
    }

    pub fn action(&self) -> ApprovalAction {
        self.action
    }

    pub fn organization_id(&self) -> u64 {
        self.organization_id
    }

    pub fn company_id(&self) -> u64 {
        self.company_id
    }

    pub fn actor_identity(&self) -> &str {
        &self.actor
    }
}

/// Holds one review and the exact operation key and input to reconcile.
pub struct ApprovalAttempt {
    reviewed: Option<ApprovalTask>,
    scope: Scope,
    checkpoint: ApprovalCheckpoint,
    comment: Option<String>,
    dispatched: bool,
}

impl ApprovalAttempt {
    pub fn task_id(&self) -> u64 {
        self.checkpoint.task_id
    }

    pub fn checkpoint(&self) -> ApprovalCheckpoint {
        self.checkpoint.clone()
    }

    pub fn was_dispatched(&self) -> bool {
        self.dispatched
    }

    fn check_session(&self, session: &SessionSnapshot) -> Result<(), ApprovalError> {
        if session.organization_id != self.checkpoint.organization_id
            || session.active_company_id != Some(self.checkpoint.company_id)
            || session.identity_hex != self.checkpoint.actor
        {
            return Err(ClientError::Stale.into());
        }
        Ok(())
    }

    fn params(&self) -> Value {
        let acting_for = self.checkpoint.acting_for.as_deref().map_or_else(
            || json!({"none": []}),
            |actor| json!({"some": {"__identity__": format!("0x{actor}")}}),
        );
        let mut params = json!({
            "company_id": self.checkpoint.company_id,
            "task_id": self.checkpoint.task_id,
            "idempotency_key": self.checkpoint.idempotency_key,
            "correlation_id": self.checkpoint.correlation_id,
        });
        match self.checkpoint.action {
            ApprovalAction::Claim => {
                params["expected_revision"] = json!(self.checkpoint.revision);
                params["acting_for"] = acting_for;
            }
            ApprovalAction::Comment => {
                params["expected_revision"] = json!(self.checkpoint.revision);
                params["comment"] = json!(self.comment);
            }
            decision => {
                params["expected_task_revision"] = json!(self.checkpoint.revision);
                params["expected_instance_revision"] = json!(self.checkpoint.instance_revision);
                params["decision"] = json!({ (decision.key()): [] });
                params["acting_for"] = acting_for;
                params["comment"] = self
                    .comment
                    .as_deref()
                    .map_or_else(|| json!({"none": []}), |comment| json!({"some": comment}));
                params["causation_id"] = json!({"none": []});
            }
        }
        json!({"params": params})
    }

    fn same_review(&self, current: &ApprovalTask) -> bool {
        let Some(reviewed) = &self.reviewed else {
            return false;
        };
        current.id == self.checkpoint.task_id
            && current.company_id == self.checkpoint.company_id
            && current.workflow_instance_id == self.checkpoint.workflow_instance_id
            && current.revision == self.checkpoint.revision
            && current.instance_revision == self.checkpoint.instance_revision
            && current.status == self.checkpoint.status
            && current.assignment == reviewed.assignment
            && current.subject.model == reviewed.subject.model
            && current.subject.id == reviewed.subject.id
            && current.subject.revision_hash == reviewed.subject.revision_hash
            && current.requires_rejection_reason == reviewed.requires_rejection_reason
            && current
                .actions_for(self.checkpoint.acting_for.as_deref())
                .contains(&self.checkpoint.action)
    }

    fn valid_result_status(&self, status: ApprovalStatus, all_candidates: bool) -> bool {
        match self.checkpoint.action {
            ApprovalAction::Claim => status == ApprovalStatus::Claimed,
            ApprovalAction::Reject => status == ApprovalStatus::Rejected,
            ApprovalAction::Approve => {
                status == ApprovalStatus::Approved
                    || (all_candidates && status == ApprovalStatus::Open)
            }
            ApprovalAction::Complete => {
                status == ApprovalStatus::Completed
                    || (all_candidates && status == ApprovalStatus::Open)
            }
            ApprovalAction::Comment => status == self.checkpoint.status,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BoardWire {
    data: Vec<Value>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    next_cursor: Option<String>,
    complete: Option<bool>,
    command_evidence: Option<Value>,
}

impl BoardWire {
    fn tasks(
        &self,
        session: &SessionSnapshot,
        company_id: u64,
    ) -> Result<Vec<ApprovalTask>, ClientError> {
        if self.complete == Some(false)
            || self.data.len() > PAGE_LIMIT
            || self
                .next_cursor
                .as_deref()
                .is_some_and(|cursor| !valid_cursor(cursor))
        {
            return Err(ClientError::InvalidResponse);
        }
        let mut ids = HashSet::new();
        self.data
            .iter()
            .map(|row| {
                let task = task_from_row(row, session, company_id)?;
                if !ids.insert(task.id) {
                    return Err(ClientError::InvalidResponse);
                }
                Ok(task)
            })
            .collect()
    }

    fn exact_task(
        &self,
        session: &SessionSnapshot,
        company_id: u64,
        id: u64,
    ) -> Result<Option<ApprovalTask>, ClientError> {
        if self.next_cursor.is_some() {
            return Err(ClientError::InvalidResponse);
        }
        let mut tasks = self.tasks(session, company_id)?;
        match tasks.len() {
            0 => Ok(None),
            1 if tasks[0].id == id => Ok(tasks.pop()),
            _ => Err(ClientError::InvalidResponse),
        }
    }
}

impl DesktopClient {
    pub async fn read_approvals(
        &self,
        cursor: Option<&str>,
    ) -> Result<Scoped<ApprovalPage>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let mut query = board_query(company_id);
        if let Some(cursor) = cursor {
            if !valid_cursor(cursor) {
                return Err(ClientError::InvalidResponse);
            }
            query.push(("cursor", cursor.to_owned()));
        }
        let result = self
            .get::<BoardWire>(&bearer, BOARD, &query)
            .await
            .and_then(|board| {
                let tasks = board
                    .tasks(&session, company_id)?
                    .into_iter()
                    .filter(|task| task.status.pending())
                    .collect();
                Ok(ApprovalPage {
                    tasks,
                    next_cursor: board.next_cursor,
                })
            });
        self.finish_read(session.scope, result)
    }

    pub async fn read_approval(&self, task_id: u64) -> Result<Scoped<ApprovalTask>, ClientError> {
        if task_id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let mut query = board_query(company_id);
        query.push(("taskId", task_id.to_string()));
        let result = self
            .get::<BoardWire>(&bearer, BOARD, &query)
            .await
            .and_then(|board| {
                board
                    .exact_task(&session, company_id, task_id)?
                    .ok_or(ClientError::Http(404))
            });
        self.finish_read(session.scope, result)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn prepare_approval(
        &self,
        task: &Scoped<ApprovalTask>,
        action: ApprovalAction,
        acting_for: Option<&str>,
        comment: Option<&str>,
        idempotency_key: String,
        correlation_id: String,
    ) -> Result<ApprovalAttempt, ApprovalError> {
        let (_, session) = self.request_session()?;
        if session.scope != task.scope || session.active_company_id != Some(task.data.company_id) {
            return Err(ClientError::Stale.into());
        }
        if !valid_command_key(&idempotency_key) || !valid_command_key(&correlation_id) {
            return Err(ApprovalError::InvalidAttempt);
        }
        let acting_for = acting_for
            .map(|identity| normalized_identity(identity).ok_or(ApprovalError::Ineligible))
            .transpose()?;
        if !task
            .data
            .actions_for(acting_for.as_deref())
            .contains(&action)
        {
            return Err(ApprovalError::Ineligible);
        }
        let comment = comment.map(str::trim).filter(|text| !text.is_empty());
        if comment.is_some_and(|text| text.len() > 8192) {
            return Err(ApprovalError::CommentTooLong);
        }
        if comment.is_none()
            && (action == ApprovalAction::Comment
                || (action == ApprovalAction::Reject && task.data.requires_rejection_reason))
        {
            return Err(ApprovalError::ReasonRequired);
        }
        let input_hash = command_hash(
            session.organization_id,
            &task.data,
            action,
            acting_for.as_deref(),
            comment,
        );
        Ok(ApprovalAttempt {
            reviewed: Some(task.data.clone()),
            scope: task.scope,
            checkpoint: ApprovalCheckpoint {
                organization_id: session.organization_id,
                company_id: task.data.company_id,
                task_id: task.data.id,
                workflow_instance_id: task.data.workflow_instance_id,
                revision: task.data.revision,
                instance_revision: task.data.instance_revision,
                status: task.data.status,
                actor: session.identity_hex,
                acting_for,
                action,
                idempotency_key,
                correlation_id,
                input_hash,
            },
            comment: comment.map(str::to_owned),
            dispatched: false,
        })
    }

    /// Restored attempts can read receipt evidence under the same signed-in actor and company.
    pub fn restore_approval_checkpoint(
        &self,
        checkpoint: ApprovalCheckpoint,
    ) -> Result<ApprovalAttempt, ApprovalError> {
        if checkpoint.task_id == 0
            || checkpoint.workflow_instance_id == 0
            || checkpoint.revision == 0
            || checkpoint.instance_revision == 0
            || !checkpoint.status.pending()
            || !valid_command_key(&checkpoint.idempotency_key)
            || !valid_command_key(&checkpoint.correlation_id)
            || !checkpoint
                .input_hash
                .strip_prefix("sha256:")
                .is_some_and(|hash| normalized_identity(hash).as_deref() == Some(hash))
            || checkpoint.acting_for.as_deref().is_some_and(|id| {
                checkpoint.action == ApprovalAction::Comment
                    || normalized_identity(id).as_deref() != Some(id)
            })
        {
            return Err(ApprovalError::InvalidAttempt);
        }
        let (_, session) = self.request_session()?;
        let attempt = ApprovalAttempt {
            reviewed: None,
            scope: session.scope,
            checkpoint,
            comment: None,
            dispatched: true,
        };
        attempt.check_session(&session)?;
        Ok(attempt)
    }

    /// Sends one confirmed action. An already dispatched attempt is only checked.
    pub async fn apply_approval(
        &self,
        attempt: &mut ApprovalAttempt,
    ) -> Result<Scoped<ApprovalReceipt>, ApprovalError> {
        if attempt.dispatched {
            return self.check_approval(attempt).await.and_then(require_receipt);
        }

        let (bearer, session) = self.request_session()?;
        attempt.check_session(&session)?;
        if attempt.scope != session.scope {
            return Err(ClientError::Stale.into());
        }
        let current = match self.read_approval(attempt.checkpoint.task_id).await {
            Err(ClientError::Http(404)) => return Err(ApprovalError::TaskChanged),
            result => result?,
        };
        if current.scope != session.scope || !self.is_current(session.scope) {
            return Err(ClientError::Stale.into());
        }
        if !attempt.same_review(&current.data) {
            return Err(ApprovalError::TaskChanged);
        }

        attempt.dispatched = true;
        let dispatch = self
            .post_operation(
                &bearer,
                attempt.checkpoint.action.operation(),
                &attempt.params(),
            )
            .await;
        if matches!(dispatch, Err(ClientError::Unauthenticated)) {
            self.finish_read(session.scope, Err::<(), _>(ClientError::Unauthenticated))?;
        }
        if !self.is_current(session.scope) {
            return Err(ClientError::Stale.into());
        }
        match self.check_approval(attempt).await.and_then(require_receipt) {
            Ok(receipt) => Ok(receipt),
            Err(
                error @ ApprovalError::Client(ClientError::Stale | ClientError::Unauthenticated),
            ) => Err(error),
            Err(_) => match dispatch {
                Err(ClientError::Denied) => Err(ApprovalError::Rejected(403)),
                Err(ClientError::Http(status @ (400 | 404 | 409 | 422))) => {
                    Err(ApprovalError::Rejected(status))
                }
                _ => Err(ApprovalError::Unconfirmed),
            },
        }
    }

    /// Reconciles the immutable action with current actor, company and receipt evidence.
    pub async fn check_approval(
        &self,
        attempt: &ApprovalAttempt,
    ) -> Result<Scoped<Option<ApprovalReceipt>>, ApprovalError> {
        let (bearer, session) = self.request_session()?;
        attempt.check_session(&session)?;
        let result = if attempt.checkpoint.action == ApprovalAction::Comment {
            self.read_comment_evidence(&bearer, &session, attempt).await
        } else {
            let mut query = board_query(attempt.checkpoint.company_id);
            query.extend([
                ("taskId", attempt.checkpoint.task_id.to_string()),
                (
                    "commandKind",
                    attempt.checkpoint.action.command_kind().to_owned(),
                ),
                ("idempotencyKey", attempt.checkpoint.idempotency_key.clone()),
                ("inputHash", attempt.checkpoint.input_hash.clone()),
            ]);
            if let Some(principal) = &attempt.checkpoint.acting_for {
                query.push(("actingFor", principal.clone()));
            }
            self.get::<BoardWire>(&bearer, BOARD, &query)
                .await
                .and_then(|board| {
                    let task = board.exact_task(
                        &session,
                        attempt.checkpoint.company_id,
                        attempt.checkpoint.task_id,
                    )?;
                    Ok(task
                        .as_ref()
                        .zip(board.command_evidence.as_ref())
                        .and_then(|(task, evidence)| command_evidence(attempt, task, evidence)))
                })
        };
        self.finish_read(session.scope, result).map_err(Into::into)
    }

    async fn read_comment_evidence(
        &self,
        bearer: &str,
        session: &SessionSnapshot,
        attempt: &ApprovalAttempt,
    ) -> Result<Option<ApprovalReceipt>, ClientError> {
        // The exact task endpoint accepts claim and decision evidence. Comment
        // readback first rechecks exact source visibility, then matches one event.
        let mut query = board_query(attempt.checkpoint.company_id);
        query.push(("taskId", attempt.checkpoint.task_id.to_string()));
        let board: BoardWire = self.get(bearer, BOARD, &query).await?;
        let Some(task) = board.exact_task(
            session,
            attempt.checkpoint.company_id,
            attempt.checkpoint.task_id,
        )?
        else {
            return Ok(None);
        };
        if !task.directly_eligible || !may_write_task(session) {
            return Ok(None);
        }
        let events: Data<Vec<Value>> = self
            .get(
                bearer,
                EVENTS,
                &[
                    (
                        "organizationId",
                        attempt.checkpoint.organization_id.to_string(),
                    ),
                    ("companyId", attempt.checkpoint.company_id.to_string()),
                ],
            )
            .await?;
        let mut matching = events.data.iter().filter(|row| {
            required_id(row, "organizationId", "organization_id")
                == Ok(attempt.checkpoint.organization_id)
                && required_id(row, "companyId", "company_id") == Ok(attempt.checkpoint.company_id)
                && required_id(row, "taskId", "task_id") == Ok(attempt.checkpoint.task_id)
                && required_text(row, "idempotencyKey", "idempotency_key")
                    == Ok(attempt.checkpoint.idempotency_key.as_str())
                && aliased(row, "commandKind", "command_kind")
                    .ok()
                    .flatten()
                    .and_then(enum_tag)
                    .is_some_and(|kind| kind.eq_ignore_ascii_case("Comment"))
        });
        let first = matching
            .next()
            .and_then(|row| comment_evidence(attempt, &task, row));
        if matching.next().is_some() {
            return Err(ClientError::InvalidResponse);
        }
        Ok(first)
    }
}

fn require_receipt(
    result: Scoped<Option<ApprovalReceipt>>,
) -> Result<Scoped<ApprovalReceipt>, ApprovalError> {
    Ok(Scoped {
        data: result.data.ok_or(ApprovalError::Unconfirmed)?,
        scope: result.scope,
    })
}

fn board_query(company_id: u64) -> Vec<(&'static str, String)> {
    vec![
        ("companyId", company_id.to_string()),
        ("workScope", "finance".into()),
        ("workView", "eligible".into()),
        ("limit", PAGE_LIMIT.to_string()),
    ]
}

fn valid_cursor(cursor: &str) -> bool {
    !cursor.is_empty() && cursor.len() <= 256 && !cursor.chars().any(char::is_control)
}

fn valid_command_key(key: &str) -> bool {
    !key.trim().is_empty() && key.len() <= 256 && !key.chars().any(char::is_control)
}

fn task_from_row(
    row: &Value,
    session: &SessionSnapshot,
    company_id: u64,
) -> Result<ApprovalTask, ClientError> {
    if required_id(row, "organizationId", "organization_id")? != session.organization_id
        || required_id(row, "companyId", "company_id")? != company_id
    {
        return Err(ClientError::InvalidResponse);
    }

    let status = row
        .get("status")
        .and_then(ApprovalStatus::parse)
        .ok_or(ClientError::InvalidResponse)?;
    let module = required_text(row, "workModule", "workModule")?;
    let model = required_text(row, "subjectModel", "subject_model")?;
    if !matches!(
        (module, model),
        ("accounting", "account_move" | "account_payment")
            | ("purchasing", "purchase_order")
            | ("sales", "sale_order")
            | ("expenses", "hr_expense_sheet")
    ) {
        return Err(ClientError::InvalidResponse);
    }
    let directly_eligible = row
        .get("directlyEligible")
        .and_then(Value::as_bool)
        .ok_or(ClientError::InvalidResponse)?;
    let mut direct_actions = task_actions(row.get("workActions"))?;
    if directly_eligible
        && status.pending()
        && may_write_task(session)
        && aliased(row, "requestedBy", "requested_by")?
            .and_then(identity_value)
            .is_some_and(|requester| requester != session.identity_hex)
    {
        direct_actions.push(ApprovalAction::Comment);
    }
    let mut principals = HashSet::new();
    let mut delegates = Vec::new();
    if let Some(options) = row.get("actingForOptions").filter(|value| !value.is_null()) {
        for option in options.as_array().ok_or(ClientError::InvalidResponse)? {
            let identity_hex = option
                .get("identityHex")
                .and_then(Value::as_str)
                .and_then(normalized_identity)
                .ok_or(ClientError::InvalidResponse)?;
            if identity_hex == session.identity_hex || !principals.insert(identity_hex.clone()) {
                return Err(ClientError::InvalidResponse);
            }
            let label = option
                .get("label")
                .and_then(Value::as_str)
                .ok_or(ClientError::InvalidResponse)?
                .trim();
            delegates.push(ApprovalPrincipal {
                label: if label.is_empty() {
                    identity_hex.clone()
                } else {
                    label.to_owned()
                },
                identity_hex,
                actions: task_actions(option.get("workActions"))?,
            });
        }
    }
    let reason = aliased(row, "requireCommentOnReject", "require_comment_on_reject")?
        .and_then(Value::as_bool)
        .unwrap_or(true);
    Ok(ApprovalTask {
        id: required_id(row, "id", "id")?,
        company_id,
        workflow_instance_id: required_id(row, "workflowInstanceId", "workflow_instance_id")?,
        revision: required_id(row, "revision", "revision")?,
        instance_revision: required_id(row, "instanceRevision", "instance_revision")?,
        status,
        subject: ApprovalSubject {
            model: model.to_owned(),
            id: required_id(row, "subjectId", "subject_id")?,
            title: optional_text(row, "workSourceTitle", "workSourceTitle")?,
            revision_hash: optional_text(row, "subjectRevisionHash", "subject_revision_hash")?,
        },
        module: module.to_owned(),
        node_key: optional_text(row, "nodeKey", "node_key")?,
        requires_rejection_reason: reason,
        directly_eligible,
        delegates,
        direct_actions,
        assignment: row
            .get("assignment")
            .and_then(enum_tag)
            .ok_or(ClientError::InvalidResponse)?
            .to_owned(),
    })
}

fn task_actions(value: Option<&Value>) -> Result<Vec<ApprovalAction>, ClientError> {
    let values = value
        .and_then(Value::as_array)
        .ok_or(ClientError::InvalidResponse)?;
    let mut actions = Vec::new();
    for value in values {
        let action = match value.as_str() {
            Some("claim") => ApprovalAction::Claim,
            Some("approve") => ApprovalAction::Approve,
            Some("reject") => ApprovalAction::Reject,
            Some("complete") => ApprovalAction::Complete,
            Some("resubmit") => continue,
            _ => return Err(ClientError::InvalidResponse),
        };
        if !actions.contains(&action) {
            actions.push(action);
        }
    }
    Ok(actions)
}

fn may_write_task(session: &SessionSnapshot) -> bool {
    let mut matching = session.org_permissions.iter().filter(|grant| {
        matches!(grant.resource.as_str(), "*" | "workflow_task")
            && matches!(grant.action.as_str(), "*" | "all" | "write")
    });
    if matching.clone().any(|grant| !grant.allow) {
        return false;
    }
    matching.any(|grant| grant.allow)
        || session.role_permissions.iter().any(|grant| {
            matches!(
                grant.as_str(),
                "*:*" | "workflow_task:*" | "workflow_task:write"
            )
        })
}

fn command_hash(
    org: u64,
    task: &ApprovalTask,
    action: ApprovalAction,
    acting_for: Option<&str>,
    comment: Option<&str>,
) -> String {
    let mut fields = vec![
        org.to_string(),
        task.company_id.to_string(),
        task.id.to_string(),
        task.revision.to_string(),
    ];
    match action {
        ApprovalAction::Claim => fields.push(acting_for.unwrap_or_default().into()),
        ApprovalAction::Comment => fields.push(comment.unwrap_or_default().into()),
        decision => fields.extend([
            task.instance_revision.to_string(),
            decision.key().into(),
            acting_for.unwrap_or_default().into(),
            comment.unwrap_or_default().into(),
        ]),
    }
    let mut hasher = Sha256::new();
    for field in fields {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    format!("sha256:{:x}", hasher.finalize())
}

fn command_evidence(
    attempt: &ApprovalAttempt,
    task: &ApprovalTask,
    evidence: &Value,
) -> Option<ApprovalReceipt> {
    let revision = required_id(evidence, "resultRevision", "resultRevision").ok()?;
    let event_id = required_id(evidence, "eventId", "eventId").ok()?;
    let status = ApprovalStatus::parse(evidence.get("resultStatus")?)?;
    let decision = if attempt.checkpoint.action == ApprovalAction::Claim {
        None
    } else {
        Some(attempt.checkpoint.action.key())
    };
    let expected_decision = decision.map_or(Value::Null, |value| json!(value));
    let expected_principal = attempt
        .checkpoint
        .acting_for
        .as_ref()
        .map_or(Value::Null, |value| json!(value));
    (receipt_matches(attempt, task, evidence, revision)
        && evidence.get("decision") == Some(&expected_decision)
        && evidence.get("actingForIdentityHex") == Some(&expected_principal)
        && evidence.get("actorIdentityHex").and_then(Value::as_str)
            == Some(attempt.checkpoint.actor.as_str())
        && evidence.get("commandKind").and_then(Value::as_str)
            == Some(attempt.checkpoint.action.command_kind())
        && attempt.valid_result_status(
            status,
            task.assignment.eq_ignore_ascii_case("AllCandidates"),
        ))
    .then_some(ApprovalReceipt {
        task_id: task.id,
        event_id,
        revision,
        status,
    })
}

fn comment_evidence(
    attempt: &ApprovalAttempt,
    task: &ApprovalTask,
    evidence: &Value,
) -> Option<ApprovalReceipt> {
    let revision = required_id(evidence, "nextRevision", "next_revision").ok()?;
    let event_id = required_id(evidence, "id", "id").ok()?;
    let status = ApprovalStatus::parse(aliased(evidence, "nextStatus", "next_status").ok()??)?;
    let prior_status =
        ApprovalStatus::parse(aliased(evidence, "priorStatus", "prior_status").ok()??)?;
    (receipt_matches(attempt, task, evidence, revision)
        && evidence.get("actor").and_then(identity_value).as_deref()
            == Some(attempt.checkpoint.actor.as_str())
        && aliased(evidence, "commandKind", "command_kind")
            .ok()
            .flatten()
            .and_then(enum_tag)
            .is_some_and(|kind| kind.eq_ignore_ascii_case("Comment"))
        && aliased(evidence, "correlationId", "correlation_id")
            .ok()
            .flatten()
            .and_then(Value::as_str)
            == Some(attempt.checkpoint.correlation_id.as_str())
        && evidence.get("decision") == Some(&Value::Null)
        && aliased(evidence, "actingFor", "acting_for").ok().flatten() == Some(&Value::Null)
        && prior_status == attempt.checkpoint.status
        && attempt.valid_result_status(status, false))
    .then_some(ApprovalReceipt {
        task_id: task.id,
        event_id,
        revision,
        status,
    })
}

fn receipt_matches(
    attempt: &ApprovalAttempt,
    task: &ApprovalTask,
    evidence: &Value,
    revision: u64,
) -> bool {
    task.workflow_instance_id == attempt.checkpoint.workflow_instance_id
        && attempt.checkpoint.revision.checked_add(1) == Some(revision)
        && task.revision >= revision
        && required_id(evidence, "organizationId", "organization_id")
            == Ok(attempt.checkpoint.organization_id)
        && required_id(evidence, "companyId", "company_id") == Ok(attempt.checkpoint.company_id)
        && required_id(evidence, "taskId", "task_id") == Ok(attempt.checkpoint.task_id)
        && required_id(evidence, "workflowInstanceId", "workflow_instance_id")
            == Ok(task.workflow_instance_id)
        && required_id(evidence, "priorRevision", "prior_revision")
            == Ok(attempt.checkpoint.revision)
        && aliased(evidence, "idempotencyKey", "idempotency_key")
            .ok()
            .flatten()
            .and_then(Value::as_str)
            == Some(attempt.checkpoint.idempotency_key.as_str())
        && aliased(evidence, "inputHash", "input_hash")
            .ok()
            .flatten()
            .and_then(Value::as_str)
            == Some(attempt.checkpoint.input_hash.as_str())
}

fn required_id(row: &Value, camel: &str, snake: &str) -> Result<u64, ClientError> {
    row_id(row, camel, snake)?.ok_or(ClientError::InvalidResponse)
}

fn required_text<'a>(row: &'a Value, camel: &str, snake: &str) -> Result<&'a str, ClientError> {
    aliased(row, camel, snake)?
        .and_then(Value::as_str)
        .ok_or(ClientError::InvalidResponse)
}

fn optional_text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    match aliased(row, camel, snake)? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        _ => Err(ClientError::InvalidResponse),
    }
}

fn enum_tag(value: &Value) -> Option<&str> {
    if let Some(tag) = value.as_str() {
        return Some(tag);
    }
    let fields = value.as_object()?;
    if fields
        .keys()
        .all(|key| matches!(key.as_str(), "tag" | "value"))
    {
        return fields.get("tag")?.as_str();
    }
    (fields.len() == 1)
        .then(|| fields.keys().next().map(String::as_str))
        .flatten()
}

fn normalized_identity(value: &str) -> Option<String> {
    let value = value
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    (value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| value.to_ascii_lowercase())
}

fn identity_value(value: &Value) -> Option<String> {
    let value = value.get("__identity__").unwrap_or(value);
    normalized_identity(value.as_str()?)
}
