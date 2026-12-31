//! Company-scoped expense report reads and authoritative submission readback.

use std::{collections::HashSet, time::Duration};

use lumiere_policy_core::{Grant, allows_in_module};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::expenses::{display_amount, enum_tag, option_value, row_in_company, timestamp_micros};
use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scope, Scoped, SessionSnapshot};

const REPORTS: &str = "/api/query/expense-sheets";
const SUBMIT: &str = "/api/operations/erp.submit_expense_sheet";
const APPROVE: &str = "/api/operations/erp.approve_expense_sheet";
const REFUSE: &str = "/api/operations/erp.refuse_expense_sheet";
const HUMAN_TASKS: &str = "/api/query/workflow-human-tasks";
const MAX_REFUSAL_BYTES: usize = 2048;
const HISTORY_LIMIT: usize = 50;
const RELATED_LINE_LIMIT: usize = 20;
const READBACK_ATTEMPTS: usize = 6;
const READBACK_DELAY: Duration = Duration::from_millis(150);

#[derive(Clone, Debug)]
pub struct ExpenseReport {
    pub id: u64,
    pub name: Option<String>,
    pub state: Option<String>,
    pub employee_id: Option<u64>,
    pub currency_id: Option<u64>,
    pub currency_code: Option<String>,
    pub total_amount: Option<String>,
    pub notes: Option<String>,
    pub accounting_date_micros: Option<i64>,
    pub account_move_id: Option<u64>,
    pub reimbursement_move_id: Option<u64>,
    pub rebill_move_id: Option<u64>,
    /// Omitted when the server could not establish the authorized relation.
    pub lines: Option<Vec<ExpenseReportLine>>,
    pub can_submit: bool,
    pub can_approve: bool,
    pub can_refuse: bool,
    submitter: Option<String>,
    submitter_visible: bool,
    approver: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ExpenseReportLine {
    pub id: u64,
    pub name: Option<String>,
    pub state: Option<String>,
    pub date_micros: Option<i64>,
    pub total_amount: Option<String>,
    pub currency_id: Option<u64>,
    pub currency_code: Option<String>,
    pub has_receipt: Option<bool>,
}

impl ExpenseReport {
    fn submitted_by(&self, actor: &str) -> bool {
        // The workflow retains its submitter through later decisions and settlement.
        matches!(
            self.state.as_deref(),
            Some("Submitted" | "Approved" | "Refused" | "Posted" | "Done")
        ) && self.submitter.as_deref() == Some(actor)
    }
}

/// Submission recovery based on one authoritative report snapshot.
#[derive(Debug)]
pub enum ExpenseReportSubmission {
    Confirmed(ExpenseReport),
    Draft(ExpenseReport),
    Changed(ExpenseReport),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExpenseReportDecision {
    Approve,
    Refuse { reason: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExpenseReportDecisionCheckpoint {
    origin: String,
    organization_id: u64,
    company_id: u64,
    report_id: u64,
    actor: String,
    proof: DecisionProof,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum DecisionProof {
    Approval,
    Refusal { notes_sha256: String },
}

impl ExpenseReportDecisionCheckpoint {
    pub fn report_id(&self) -> u64 {
        self.report_id
    }
}

/// A report and decision reviewed under one active session scope.
pub struct ExpenseReportDecisionAttempt {
    checkpoint: ExpenseReportDecisionCheckpoint,
    scope: Scope,
    decision: ExpenseReportDecision,
}

impl ExpenseReportDecisionAttempt {
    pub fn checkpoint(&self) -> ExpenseReportDecisionCheckpoint {
        self.checkpoint.clone()
    }
}

#[derive(Debug)]
pub enum ExpenseReportDecisionEffect {
    Approved(ExpenseReport),
    Queued {
        report: ExpenseReport,
        task_id: u64,
    },
    Refused {
        report: ExpenseReport,
        event_id: u64,
    },
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ExpenseReportDecisionError {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("enter a refusal reason of 1 to 2048 bytes")]
    InvalidReason,
    #[error("the report changed before this decision could be sent")]
    Changed,
    #[error("required decision evidence is unavailable under the current access")]
    EvidenceUnavailable,
    #[error("the server rejected the expense report decision (HTTP {0})")]
    Rejected(u16),
    #[error("the expense report decision is unconfirmed. Check its status before continuing.")]
    Unconfirmed,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ExpenseReportError {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("select a valid expense report")]
    InvalidReport,
    #[error("only a draft expense report can be submitted")]
    NotDraft,
    #[error("the report's submitting actor is unavailable for readback")]
    ReadbackUnavailable,
    #[error("the server rejected expense report submission (HTTP {0})")]
    Rejected(u16),
    #[error("the expense report submission is unconfirmed. Reopen the report to check its status.")]
    Unconfirmed,
}

impl DesktopClient {
    pub async fn read_expense_reports(
        &self,
        limit: u32,
    ) -> Result<Scoped<Vec<ExpenseReport>>, ClientError> {
        if !(1..=500).contains(&limit) {
            return Err(ClientError::InvalidLimit);
        }
        let (bearer, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let parameters = report_scope(&snapshot, company_id);
        let result = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(&bearer, REPORTS, &parameters),
            self.currency_codes(&bearer, snapshot.organization_id, company_id),
        )
        .and_then(|(Data { data: rows }, currencies)| {
            let mut reports = Vec::new();
            let mut ids = HashSet::new();
            // The generic organization list can include sibling company rows.
            for row in rows {
                if !row_in_company(&row, snapshot.organization_id, company_id)? {
                    continue;
                }
                let mut report = report_row(&row, &snapshot)?;
                if !ids.insert(report.id) {
                    return Err(ClientError::InvalidResponse);
                }
                report.currency_code = report
                    .currency_id
                    .and_then(|id| currencies.get(&id).cloned());
                reports.push(report);
            }
            reports.sort_unstable_by_key(|report| std::cmp::Reverse(report.id));
            reports.truncate(limit as usize);
            Ok(reports)
        });
        self.finish_read(snapshot.scope, result)
    }

    pub async fn read_expense_report(
        &self,
        report_id: u64,
    ) -> Result<Scoped<ExpenseReport>, ClientError> {
        if report_id == 0 {
            return Err(ClientError::InvalidResponse);
        }
        let (bearer, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = tokio::try_join!(
            self.authoritative_report_detail(&bearer, &snapshot, company_id, report_id, true),
            self.currency_codes(&bearer, snapshot.organization_id, company_id),
        )
        .map(|(mut report, currencies)| {
            report.currency_code = report
                .currency_id
                .and_then(|id| currencies.get(&id).cloned());
            for line in report.lines.iter_mut().flatten() {
                line.currency_code = line.currency_id.and_then(|id| currencies.get(&id).cloned());
            }
            report
        });
        self.finish_read(snapshot.scope, result)
    }

    /// Checks the exact report without dispatching a submission.
    pub async fn check_expense_report_submission(
        &self,
        report_id: u64,
        scope: Scope,
    ) -> Result<Scoped<ExpenseReportSubmission>, ExpenseReportError> {
        if report_id == 0 {
            return Err(ExpenseReportError::InvalidReport);
        }
        let (bearer, snapshot) = self.request_session()?;
        if scope != snapshot.scope {
            return Err(ClientError::Stale.into());
        }
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let report = self
            .authoritative_report(&bearer, &snapshot, company_id, report_id)
            .await;
        let report = self.finish_read(scope, report)?.data;
        if !report.submitter_visible {
            return Err(ExpenseReportError::ReadbackUnavailable);
        }
        // The parser supplies a state only for recognized workflow states.
        let data = match report.state.as_deref() {
            Some("Draft") => ExpenseReportSubmission::Draft(report),
            Some(_) if report.submitted_by(&snapshot.identity_hex) => {
                ExpenseReportSubmission::Confirmed(report)
            }
            Some(_) => ExpenseReportSubmission::Changed(report),
            None => return Err(ClientError::InvalidResponse.into()),
        };
        Ok(Scoped { data, scope })
    }

    /// Sends one submit command after reading the exact report in the active company.
    pub async fn submit_expense_report(
        &self,
        report_id: u64,
        scope: Scope,
    ) -> Result<Scoped<ExpenseReport>, ExpenseReportError> {
        if report_id == 0 {
            return Err(ExpenseReportError::InvalidReport);
        }
        let (bearer, snapshot) = self.request_session()?;
        if scope != snapshot.scope {
            return Err(ClientError::Stale.into());
        }
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let before = self
            .authoritative_report(&bearer, &snapshot, company_id, report_id)
            .await;
        let before = self.finish_read(scope, before)?;
        if !before.data.submitter_visible {
            return Err(ExpenseReportError::ReadbackUnavailable);
        }
        if before.data.submitted_by(&snapshot.identity_hex) {
            return Ok(before);
        }
        if before.data.state.as_deref() != Some("Draft") {
            return Err(ExpenseReportError::NotDraft);
        }
        if !before.data.can_submit {
            return Err(ClientError::Denied.into());
        }
        if !self.is_current(scope) {
            return Err(ClientError::Stale.into());
        }

        let dispatch = self
            .post_operation(&bearer, SUBMIT, &json!({"sheetId": report_id}))
            .await;
        if matches!(dispatch, Err(ClientError::Unauthenticated)) {
            let _ = self.finish_read(scope, Err::<(), _>(ClientError::Unauthenticated));
            return Err(ExpenseReportError::Rejected(401));
        }
        let rejection = match dispatch {
            Err(ClientError::Denied) => Some(403),
            Err(ClientError::Http(status @ (400 | 422))) => Some(status),
            _ => None,
        };
        let attempts = if rejection.is_some() {
            1
        } else {
            READBACK_ATTEMPTS
        };
        for index in 0..attempts {
            if index != 0 {
                tokio::time::sleep(READBACK_DELAY).await;
            }
            if !self.is_current(scope) {
                break;
            }
            let after = self
                .authoritative_report(&bearer, &snapshot, company_id, report_id)
                .await;
            match self.finish_read(scope, after) {
                Ok(report) if report.data.submitted_by(&snapshot.identity_hex) => {
                    return Ok(report);
                }
                Ok(report)
                    if !report.data.submitter_visible
                        || report.data.state.as_deref() != Some("Draft") =>
                {
                    break;
                }
                Ok(_) | Err(ClientError::Transport | ClientError::Http(500..=599)) => {}
                Err(_) => break,
            }
        }
        Err(rejection.map_or(
            ExpenseReportError::Unconfirmed,
            ExpenseReportError::Rejected,
        ))
    }

    /// Validates a report decision before the caller persists its readback checkpoint.
    pub async fn prepare_expense_report_decision(
        &self,
        report_id: u64,
        scope: Scope,
        decision: ExpenseReportDecision,
    ) -> Result<ExpenseReportDecisionAttempt, ExpenseReportDecisionError> {
        let decision = match decision {
            ExpenseReportDecision::Refuse { reason } => {
                let reason = reason.trim();
                if reason.is_empty() || reason.len() > MAX_REFUSAL_BYTES || reason.contains('\0') {
                    return Err(ExpenseReportDecisionError::InvalidReason);
                }
                ExpenseReportDecision::Refuse {
                    reason: reason.into(),
                }
            }
            decision => decision,
        };
        let (bearer, snapshot) = self.request_session()?;
        if snapshot.scope != scope {
            return Err(ClientError::Stale.into());
        }
        if report_id == 0 {
            return Err(ClientError::InvalidRecordId.into());
        }
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let row = self
            .authoritative_report(&bearer, &snapshot, company_id, report_id)
            .await;
        let report = self.finish_read(scope, row)?.data;
        let proof = decision_proof(&report, &decision)?;
        if matches!(proof, DecisionProof::Refusal { .. }) {
            let history = self
                .expense_report_history(&bearer, company_id, report_id)
                .await;
            self.finish_read(scope, history)
                .map_err(history_preflight_error)?;
        }
        Ok(ExpenseReportDecisionAttempt {
            checkpoint: ExpenseReportDecisionCheckpoint {
                origin: self.origin.as_str().into(),
                organization_id: snapshot.organization_id,
                company_id,
                report_id,
                actor: snapshot.identity_hex,
                proof,
            },
            scope,
            decision,
        })
    }

    pub async fn apply_expense_report_decision(
        &self,
        attempt: ExpenseReportDecisionAttempt,
    ) -> Result<Scoped<ExpenseReportDecisionEffect>, ExpenseReportDecisionError> {
        let ExpenseReportDecisionAttempt {
            checkpoint,
            scope,
            decision,
        } = attempt;
        let (bearer, snapshot) = self.request_session()?;
        self.require_decision_scope(&checkpoint, &snapshot, scope)?;
        let row = self
            .authoritative_report(
                &bearer,
                &snapshot,
                checkpoint.company_id,
                checkpoint.report_id,
            )
            .await;
        let report = self.finish_read(scope, row)?.data;
        if let Ok(Some(effect)) = self
            .expense_report_decision_effect(&bearer, &snapshot, &checkpoint, report.clone())
            .await
        {
            return self.finish_read(scope, Ok(effect)).map_err(Into::into);
        }
        if decision_proof(&report, &decision)? != checkpoint.proof {
            return Err(ExpenseReportDecisionError::Changed);
        }
        if matches!(decision, ExpenseReportDecision::Refuse { .. }) {
            let history = self
                .expense_report_history(&bearer, checkpoint.company_id, checkpoint.report_id)
                .await;
            self.finish_read(scope, history)
                .map_err(history_preflight_error)?;
        }
        if !self.is_current(scope) {
            return Err(ClientError::Stale.into());
        }
        let id = checkpoint.report_id;
        let (path, body) = match decision {
            ExpenseReportDecision::Approve => (APPROVE, json!({"sheetId": id})),
            ExpenseReportDecision::Refuse { reason } => (
                REFUSE,
                json!({"sheetId": id, "params": {"reason": {"some": reason}}}),
            ),
        };
        let dispatch = self.post_operation(&bearer, path, &body).await;
        if matches!(dispatch, Err(ClientError::Unauthenticated)) {
            let _ = self.finish_read(scope, Err::<(), _>(ClientError::Unauthenticated));
            return Err(ExpenseReportDecisionError::Rejected(401));
        }
        let rejection = match dispatch {
            Err(ClientError::Denied) => Some(403),
            Err(ClientError::Http(status @ (400 | 422))) => Some(status),
            _ => None,
        };
        let attempts = if rejection.is_some() {
            1
        } else {
            READBACK_ATTEMPTS
        };
        for index in 0..attempts {
            if index != 0 {
                tokio::time::sleep(READBACK_DELAY).await;
            }
            match self.check_expense_report_decision(scope, &checkpoint).await {
                Ok(Scoped {
                    data: Some(data),
                    scope,
                }) => return Ok(Scoped { data, scope }),
                Ok(_)
                | Err(ExpenseReportDecisionError::Client(
                    ClientError::Transport | ClientError::Http(500..=599),
                )) => {}
                Err(_) => break,
            }
        }
        Err(rejection.map_or(
            ExpenseReportDecisionError::Unconfirmed,
            ExpenseReportDecisionError::Rejected,
        ))
    }

    /// Uses an authoritative report and decision evidence to reconcile a saved action without sending a command.
    pub async fn check_expense_report_decision(
        &self,
        scope: Scope,
        checkpoint: &ExpenseReportDecisionCheckpoint,
    ) -> Result<Scoped<Option<ExpenseReportDecisionEffect>>, ExpenseReportDecisionError> {
        let (bearer, snapshot) = self.request_session()?;
        self.require_decision_scope(checkpoint, &snapshot, scope)?;
        let row = self
            .authoritative_report(
                &bearer,
                &snapshot,
                checkpoint.company_id,
                checkpoint.report_id,
            )
            .await;
        let report = self.finish_read(scope, row)?.data;
        let effect = self
            .expense_report_decision_effect(&bearer, &snapshot, checkpoint, report)
            .await;
        self.finish_read(scope, effect).map_err(Into::into)
    }

    fn require_decision_scope(
        &self,
        checkpoint: &ExpenseReportDecisionCheckpoint,
        snapshot: &SessionSnapshot,
        scope: Scope,
    ) -> Result<(), ClientError> {
        if snapshot.scope != scope
            || snapshot.organization_id != checkpoint.organization_id
            || snapshot.active_company_id != Some(checkpoint.company_id)
            || snapshot.identity_hex != checkpoint.actor
            || self.origin.as_str() != checkpoint.origin
        {
            return Err(ClientError::Stale);
        }
        if checkpoint.report_id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        Ok(())
    }

    async fn expense_report_decision_effect(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        checkpoint: &ExpenseReportDecisionCheckpoint,
        report: ExpenseReport,
    ) -> Result<Option<ExpenseReportDecisionEffect>, ClientError> {
        match (&checkpoint.proof, report.state.as_deref()) {
            (DecisionProof::Approval, Some("Approved" | "Posted" | "Done"))
                if report.approver.as_deref() == Some(&checkpoint.actor) =>
            {
                Ok(Some(ExpenseReportDecisionEffect::Approved(report)))
            }
            (DecisionProof::Approval, Some("Submitted")) => {
                let tasks = self
                    .get::<Data<Vec<Value>>>(
                        bearer,
                        HUMAN_TASKS,
                        &report_scope(snapshot, checkpoint.company_id),
                    )
                    .await;
                match tasks {
                    Ok(Data { data }) => Ok(queued_approval(&data, checkpoint)?
                        .map(|task_id| ExpenseReportDecisionEffect::Queued { report, task_id })),
                    // Report permissions and workflow visibility are independent.
                    Err(ClientError::Denied | ClientError::Http(404)) => Ok(None),
                    Err(error) => Err(error),
                }
            }
            (DecisionProof::Refusal { notes_sha256 }, Some("Refused"))
                if report
                    .notes
                    .as_deref()
                    .is_some_and(|notes| hash_notes(notes) == *notes_sha256) =>
            {
                let history = self
                    .expense_report_history(bearer, checkpoint.company_id, checkpoint.report_id)
                    .await?;
                Ok(refusal_event(&history, checkpoint)?
                    .map(|event_id| ExpenseReportDecisionEffect::Refused { report, event_id }))
            }
            _ => Ok(None),
        }
    }

    async fn expense_report_history(
        &self,
        bearer: &str,
        company_id: u64,
        report_id: u64,
    ) -> Result<ExpenseReportHistory, ClientError> {
        let path = format!("/api/history/records/expense_sheet/{report_id}");
        let history: ExpenseReportHistory = self
            .get(
                bearer,
                &path,
                &[
                    ("companyId", company_id.to_string()),
                    ("limit", HISTORY_LIMIT.to_string()),
                ],
            )
            .await?;
        if history.schema_version != 1
            || history.resource != "expense_sheet"
            || history.company_id != company_id.to_string()
            || history.record_id != report_id.to_string()
            || history.data.len() > HISTORY_LIMIT
        {
            return Err(ClientError::InvalidResponse);
        }
        Ok(history)
    }

    async fn authoritative_report(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
        report_id: u64,
    ) -> Result<ExpenseReport, ClientError> {
        self.authoritative_report_detail(bearer, snapshot, company_id, report_id, false)
            .await
    }

    async fn authoritative_report_detail(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
        report_id: u64,
        include_lines: bool,
    ) -> Result<ExpenseReport, ClientError> {
        let path = format!("/api/authoritative/expense-sheets/{report_id}");
        let mut query = report_scope(snapshot, company_id).to_vec();
        if include_lines {
            query.push(("includeRelations", "true".into()));
        }
        let ReportDetailWire {
            data: row,
            relations,
        } = self.get(bearer, &path, &query).await?;
        if !row_in_company(&row, snapshot.organization_id, company_id)?
            || row_id(&row, "id", "id")? != Some(report_id)
        {
            return Err(ClientError::InvalidResponse);
        }
        let mut report = report_row(&row, snapshot)?;
        if include_lines && let Some(lines) = relations.lines {
            report.lines = Some(report_lines(
                lines,
                &report,
                snapshot.organization_id,
                company_id,
            )?);
        }
        Ok(report)
    }
}

fn report_scope(snapshot: &SessionSnapshot, company_id: u64) -> [(&'static str, String); 2] {
    [
        ("organizationId", snapshot.organization_id.to_string()),
        ("companyId", company_id.to_string()),
    ]
}

fn report_row(row: &Value, snapshot: &SessionSnapshot) -> Result<ExpenseReport, ClientError> {
    let state = aliased(row, "state", "state")?
        .and_then(enum_tag)
        .and_then(|actual| {
            [
                "Draft",
                "Submitted",
                "Approved",
                "Posted",
                "Done",
                "Refused",
            ]
            .into_iter()
            .find(|canonical| canonical.eq_ignore_ascii_case(actual))
            .map(str::to_owned)
        });
    let (submitter_visible, submitter) = match aliased(row, "submittedBy", "submitted_by")? {
        None => (false, None),
        Some(value) => (true, optional_identity(value)?),
    };
    let approver_field = aliased(row, "approverId", "approver_id")?;
    let approver = approver_field.map(optional_identity).transpose()?.flatten();
    let notes_visible = aliased(row, "notes", "notes")?.is_some();
    let can_decide = state.as_deref() == Some("Submitted")
        && submitter_visible
        && submitter.as_deref() != Some(&snapshot.identity_hex)
        && report_permission(snapshot, "hr_expense_sheet", "approve", Some("expenses"));
    Ok(ExpenseReport {
        id: row_id(row, "id", "id")?.ok_or(ClientError::InvalidResponse)?,
        name: optional_text(row, "name", "name")?,
        can_submit: state.as_deref() == Some("Draft")
            && submitter_visible
            && report_permission(snapshot, "hr_expense_sheet", "update", Some("expenses")),
        can_approve: can_decide && approver_field.is_some() && approver.is_none(),
        can_refuse: can_decide
            && notes_visible
            && report_permission(snapshot, "business_history", "read", None),
        state,
        employee_id: row_id(row, "employeeId", "employee_id")?,
        currency_id: row_id(row, "currencyId", "currency_id")?,
        currency_code: None,
        total_amount: display_amount(row, "totalAmount", "total_amount")?,
        notes: optional_text(row, "notes", "notes")?,
        accounting_date_micros: aliased(row, "accountingDate", "accounting_date")?
            .map(unwrapped)
            .transpose()?
            .flatten()
            .and_then(timestamp_micros),
        account_move_id: row_id(row, "accountMoveId", "account_move_id")?,
        reimbursement_move_id: row_id(row, "reimbursementMoveId", "reimbursement_move_id")?,
        rebill_move_id: row_id(row, "rebillMoveId", "rebill_move_id")?,
        lines: None,
        submitter,
        submitter_visible,
        approver,
    })
}

#[derive(Deserialize)]
struct ReportDetailWire {
    data: Value,
    #[serde(default)]
    relations: ReportRelations,
}

#[derive(Default, Deserialize)]
struct ReportRelations {
    lines: Option<Vec<Value>>,
}

fn report_lines(
    rows: Vec<Value>,
    report: &ExpenseReport,
    organization_id: u64,
    company_id: u64,
) -> Result<Vec<ExpenseReportLine>, ClientError> {
    let employee_id = report.employee_id.ok_or(ClientError::InvalidResponse)?;
    if rows.len() > RELATED_LINE_LIMIT {
        return Err(ClientError::InvalidResponse);
    }
    let mut ids = HashSet::new();
    let mut lines = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row_id(&row, "id", "id")?
            .filter(|id| *id != 0)
            .ok_or(ClientError::InvalidResponse)?;
        if !ids.insert(id)
            || !row_in_company(&row, organization_id, company_id)?
            || row_id(&row, "sheetId", "sheet_id")? != Some(report.id)
            || row_id(&row, "employeeId", "employee_id")? != Some(employee_id)
        {
            return Err(ClientError::InvalidResponse);
        }
        let has_receipt = aliased(&row, "hasReceipt", "has_receipt")?
            .map(|value| value.as_bool().ok_or(ClientError::InvalidResponse))
            .transpose()?;
        lines.push(ExpenseReportLine {
            id,
            name: optional_text(&row, "name", "name")?,
            state: aliased(&row, "state", "state")?
                .and_then(enum_tag)
                .map(str::to_owned),
            date_micros: aliased(&row, "date", "date")?.and_then(timestamp_micros),
            total_amount: display_amount(&row, "totalAmount", "total_amount")?,
            currency_id: row_id(&row, "currencyId", "currency_id")?,
            currency_code: None,
            has_receipt,
        });
    }
    lines.sort_unstable_by_key(|line| line.id);
    Ok(lines)
}

fn unwrapped(value: &Value) -> Result<Option<&Value>, ClientError> {
    option_value(value).map_err(|_| ClientError::InvalidResponse)
}

fn optional_text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    aliased(row, camel, snake)?
        .map(unwrapped)
        .transpose()?
        .flatten()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or(ClientError::InvalidResponse)
        })
        .transpose()
}

fn optional_identity(value: &Value) -> Result<Option<String>, ClientError> {
    let Some(value) = unwrapped(value)? else {
        return Ok(None);
    };
    let value = value.get("__identity__").unwrap_or(value);
    let raw_hex = value.as_str().ok_or(ClientError::InvalidResponse)?;
    let hex = raw_hex
        .strip_prefix("0x")
        .or_else(|| raw_hex.strip_prefix("0X"))
        .unwrap_or(raw_hex);
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ClientError::InvalidResponse);
    }
    Ok(Some(hex.to_ascii_lowercase()))
}

fn report_permission(
    snapshot: &SessionSnapshot,
    resource: &str,
    action: &str,
    module: Option<&str>,
) -> bool {
    let grants: Vec<_> = snapshot
        .org_permissions
        .iter()
        .map(|grant| Grant {
            resource: &grant.resource,
            action: &grant.action,
            allow: grant.allow,
        })
        .collect();
    allows_in_module(
        snapshot.is_superuser,
        &snapshot.role_permissions,
        &grants,
        resource,
        action,
        module,
    )
}

fn decision_proof(
    report: &ExpenseReport,
    decision: &ExpenseReportDecision,
) -> Result<DecisionProof, ExpenseReportDecisionError> {
    if report.state.as_deref() != Some("Submitted") {
        return Err(ExpenseReportDecisionError::Changed);
    }
    match decision {
        ExpenseReportDecision::Approve if report.can_approve => Ok(DecisionProof::Approval),
        ExpenseReportDecision::Refuse { reason } if report.can_refuse => {
            let notes = match &report.notes {
                Some(notes) => format!("{notes}\nRefused: {reason}"),
                None => format!("Refused: {reason}"),
            };
            Ok(DecisionProof::Refusal {
                notes_sha256: hash_notes(&notes),
            })
        }
        _ => Err(ClientError::Denied.into()),
    }
}

fn hash_notes(notes: &str) -> String {
    format!("{:x}", Sha256::digest(notes.as_bytes()))
}

fn history_preflight_error(error: ClientError) -> ExpenseReportDecisionError {
    match error {
        ClientError::Denied | ClientError::Http(404) | ClientError::InvalidResponse => {
            ExpenseReportDecisionError::EvidenceUnavailable
        }
        error => error.into(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpenseReportHistory {
    schema_version: u32,
    resource: String,
    record_id: String,
    company_id: String,
    data: Vec<ReportHistoryEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportHistoryEntry {
    id: String,
    operation: String,
    actor_identity: String,
    changed_resource: String,
    changed_record_id: String,
    changes: Vec<ReportHistoryChange>,
}

#[derive(Deserialize)]
struct ReportHistoryChange {
    field: String,
    before: Option<String>,
    after: Option<String>,
}

fn refusal_event(
    history: &ExpenseReportHistory,
    checkpoint: &ExpenseReportDecisionCheckpoint,
) -> Result<Option<u64>, ClientError> {
    let report_id = checkpoint.report_id.to_string();
    let mut matched = None;
    for event in &history.data {
        if event.changed_resource != "expense-sheets" || event.changed_record_id != report_id {
            return Err(ClientError::InvalidResponse);
        }
        if event.operation != "refuse_expense_sheet"
            || event.actor_identity != checkpoint.actor
            || !event.changes.iter().any(|change| {
                change.field == "state"
                    && change.before.as_deref() == Some("Submitted")
                    && change.after.as_deref() == Some("Refused")
            })
        {
            continue;
        }
        // An organization or summary event does not establish a company refusal.
        let id = event
            .id
            .parse::<u64>()
            .ok()
            .filter(|id| *id != 0 && id.to_string() == event.id)
            .ok_or(ClientError::InvalidResponse)?;
        if matched.replace(id).is_some() {
            return Err(ClientError::InvalidResponse);
        }
    }
    Ok(matched)
}

fn queued_approval(
    rows: &[Value],
    checkpoint: &ExpenseReportDecisionCheckpoint,
) -> Result<Option<u64>, ClientError> {
    let correlation = format!("expense-sheet:{}:approve", checkpoint.report_id);
    let mut matched = None;
    for row in rows {
        if !row_in_company(row, checkpoint.organization_id, checkpoint.company_id)?
            || optional_text(row, "subjectModel", "subject_model")?.as_deref()
                != Some("hr_expense_sheet")
            || row_id(row, "subjectId", "subject_id")? != Some(checkpoint.report_id)
            || optional_text(row, "correlationId", "correlation_id")?.as_deref()
                != Some(&correlation)
            || !matches!(
                aliased(row, "status", "status")?.and_then(enum_tag),
                Some("Open" | "Claimed" | "open" | "claimed")
            )
        {
            continue;
        }
        let requester = aliased(row, "requestedBy", "requested_by")?
            .map(optional_identity)
            .transpose()?
            .flatten();
        if requester.as_deref() != Some(&checkpoint.actor)
            || !aliased(row, "guardedAction", "guarded_action")?
                .is_some_and(is_expense_approval_guard)
        {
            continue;
        }
        let id = row_id(row, "id", "id")?
            .filter(|id| *id != 0)
            .ok_or(ClientError::InvalidResponse)?;
        if matched.replace(id).is_some() {
            return Err(ClientError::InvalidResponse);
        }
    }
    Ok(matched)
}

fn is_expense_approval_guard(guard: &Value) -> bool {
    let Ok(Some(guard)) = unwrapped(guard) else {
        return false;
    };
    let (key, version) = match guard.as_array().map(Vec::as_slice) {
        Some([key, version]) => (Some(key), Some(version)),
        _ => (guard.get("key"), guard.get("schema_version")),
    };
    version.and_then(Value::as_u64) == Some(1)
        && key.is_some_and(|key| {
            // Ordinal 5 is ApproveExpenseSheet in the pinned GuardedActionKey.
            key == &json!([5, []])
                || matches!(
                    enum_tag(key),
                    Some("approve_expense_sheet" | "ApproveExpenseSheet")
                )
        })
}
