//! Company-scoped expense report reads and authoritative submission readback.

use std::{collections::HashSet, time::Duration};

use lumiere_policy_core::{Grant, allows_in_module};
use serde_json::{Value, json};
use thiserror::Error;

use crate::expenses::{display_amount, enum_tag, option_value, row_in_company, timestamp_micros};
use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scope, Scoped, SessionSnapshot};

const REPORTS: &str = "/api/query/expense-sheets";
const SUBMIT: &str = "/api/operations/erp.submit_expense_sheet";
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
    pub can_submit: bool,
    submitter: Option<String>,
    submitter_visible: bool,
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
            let can_submit = can_submit_permission(&snapshot);
            // The generic organization list can include sibling company rows.
            for row in rows {
                if !row_in_company(&row, snapshot.organization_id, company_id)? {
                    continue;
                }
                let mut report = report_row(&row, can_submit)?;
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
            self.authoritative_report(&bearer, &snapshot, company_id, report_id),
            self.currency_codes(&bearer, snapshot.organization_id, company_id),
        )
        .map(|(mut report, currencies)| {
            report.currency_code = report
                .currency_id
                .and_then(|id| currencies.get(&id).cloned());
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

    async fn authoritative_report(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
        report_id: u64,
    ) -> Result<ExpenseReport, ClientError> {
        let path = format!("/api/authoritative/expense-sheets/{report_id}");
        let Data { data: row } = self
            .get::<Data<Value>>(bearer, &path, &report_scope(snapshot, company_id))
            .await?;
        if !row_in_company(&row, snapshot.organization_id, company_id)?
            || row_id(&row, "id", "id")? != Some(report_id)
        {
            return Err(ClientError::InvalidResponse);
        }
        report_row(&row, can_submit_permission(snapshot))
    }
}

fn report_scope(snapshot: &SessionSnapshot, company_id: u64) -> [(&'static str, String); 2] {
    [
        ("organizationId", snapshot.organization_id.to_string()),
        ("companyId", company_id.to_string()),
    ]
}

fn report_row(row: &Value, can_submit: bool) -> Result<ExpenseReport, ClientError> {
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
        Some(value) => (true, optional_submitter(value)?),
    };
    Ok(ExpenseReport {
        id: row_id(row, "id", "id")?.ok_or(ClientError::InvalidResponse)?,
        name: optional_text(row, "name", "name")?,
        can_submit: can_submit && state.as_deref() == Some("Draft") && submitter_visible,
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
        submitter,
        submitter_visible,
    })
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

fn optional_submitter(value: &Value) -> Result<Option<String>, ClientError> {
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

fn can_submit_permission(snapshot: &SessionSnapshot) -> bool {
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
        "hr_expense_sheet",
        "update",
        Some("expenses"),
    )
}
