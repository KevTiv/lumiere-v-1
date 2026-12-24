//! Immutable submitted values, guarded reviewer decisions and logger corrections.

use std::collections::BTreeMap;

use serde::Deserialize;
use spacetimedb::{reducer, ReducerContext, Timestamp};

use super::{
    apply_rejection, apply_validation, project_is_billable, project_project, project_task,
    project_timesheet, project_timesheet_approval, refresh_timesheet_projections,
    require_timesheet_employee, timesheet_mutation_blocked, ProjectTimesheet,
    RejectTimesheetsParams, ValidateTimesheetsParams,
};
use crate::accounting::fiscal_periods::account_period;
use crate::core::reference::require_active_currency_by_id;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::projects::rate_cards::resolve_timesheet_rates;
use crate::projects::tasks::ProjectTask;
use crate::submissions::{latest, Submission, SubmissionInput};
use crate::types::PeriodState;
use crate::workflow::authorization::require_workflow_company_access;

// Capture the unique non-adjustment accounting period when one exists. A company
// without a period calendar can still correct hours on the original work date.
fn timesheet_period(
    ctx: &ReducerContext,
    entry: &ProjectTimesheet,
    date: Timestamp,
    require_open: bool,
) -> Result<Option<u64>, String> {
    let mut period_id = None;
    for period in ctx
        .db
        .account_period()
        .period_by_company()
        .filter(&entry.company_id)
    {
        if period.organization_id != entry.organization_id
            || date < period.date_from
            || date > period.date_to
        {
            continue;
        }
        if require_open && period.state == PeriodState::Closed {
            return Err("Cannot correct a timesheet in a closed period".into());
        }
        if !period.is_adjustment {
            if (require_open && period.state != PeriodState::Open) || period_id.is_some() {
                return Err("Timesheet must be in a single open period".into());
            }
            period_id = Some(period.id);
        }
    }
    Ok(period_id)
}

fn submitted_values(entry: &ProjectTimesheet) -> serde_json::Value {
    serde_json::json!({
        "employee_id": entry.employee_id.to_string(),
        "project_id": entry.project_id.to_string(),
        "task_id": entry.task_id.map(|id| id.to_string()),
        "date": entry.date.to_micros_since_unix_epoch().to_string(),
        "unit_amount": entry.unit_amount,
        "currency_id": entry.currency_id.to_string(),
        "employee_cost": entry.employee_cost,
        "sell_rate": entry.sell_rate,
    })
}

impl SubmissionInput {
    pub(super) fn timesheet(
        ctx: &ReducerContext,
        entry: &ProjectTimesheet,
        rate_basis: &str,
        rejection_id: Option<u64>,
        reopened: bool,
    ) -> Self {
        let mut fields = submitted_values(entry);
        let period = timesheet_period(ctx, entry, entry.date, false)
            .ok()
            .flatten();
        fields["period_id"] = serde_json::json!(period.map(|id| id.to_string()));
        fields["rate_basis"] = serde_json::json!(rate_basis);
        fields["rejection_id"] = serde_json::json!(rejection_id.map(|id| id.to_string()));
        fields["reopened"] = serde_json::json!(reopened);
        Self {
            organization_id: entry.organization_id,
            company_id: entry.company_id,
            subject_id: entry.id,
            container_id: entry.id,
            employee_id: entry.employee_id,
            fields,
        }
    }

    pub(crate) fn logged_timesheet(
        ctx: &ReducerContext,
        entry: &ProjectTimesheet,
        rate_basis: &str,
    ) -> Self {
        adjust_task_hours(ctx, entry.task_id, entry.unit_amount);
        Self::timesheet(ctx, entry, rate_basis, None, false)
    }
}

fn adjust_task_hours(ctx: &ReducerContext, task_id: Option<u64>, delta: f64) {
    let Some(task) = task_id.and_then(|id| ctx.db.project_task().id().find(&id)) else {
        return;
    };
    let effective_hours = (task.effective_hours + delta).max(0.0);
    let total_hours_spent = (task.total_hours_spent + delta).max(0.0);
    let remaining_hours = (task.planned_hours - effective_hours).max(0.0);
    let progress = if task.planned_hours > 0.0 {
        (effective_hours / task.planned_hours * 100.0).min(100.0)
    } else {
        0.0
    };
    ctx.db.project_task().id().update(ProjectTask {
        effective_hours,
        total_hours_spent,
        remaining_hours,
        progress,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..task
    });
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TimesheetCorrection {
    subject_id: String,
    expected_submission_id: String,
    expected_rejection_id: String,
    unit_amount: f64,
    // Missing keeps the existing task. Explicit null removes it.
    #[serde(default, deserialize_with = "present_task")]
    task_id: Option<Option<String>>,
    date: Option<String>,
}

fn present_task<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

fn timesheet_id(value: &str) -> Result<u64, String> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && id.to_string() == value)
        .ok_or_else(|| "Expected a positive decimal ID".to_string())
}

fn corrected_date(original: Timestamp, input: Option<&str>) -> Result<Timestamp, String> {
    let Some(input) = input else {
        return Ok(original);
    };
    let date = chrono::NaiveDate::parse_from_str(input, "%Y-%m-%d")
        .ok()
        .filter(|date| input.len() == 10 && date.to_string() == input)
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .ok_or("Expected a valid work date (YYYY-MM-DD)")?;
    let micros = date.and_utc().timestamp_micros();
    const DAY: i64 = 86_400_000_000;
    if original.to_micros_since_unix_epoch().div_euclid(DAY) == micros.div_euclid(DAY) {
        Ok(original)
    } else {
        Ok(Timestamp::from_micros_since_unix_epoch(micros))
    }
}

fn current_timesheet_fields(
    entry: &ProjectTimesheet,
    submission: &Submission,
) -> Result<serde_json::Value, String> {
    let fields: serde_json::Value = serde_json::from_str(&submission.fields_json)
        .map_err(|_| "Cannot read timesheet submission")?;
    // Timer durations can require all 17 significant digits. Rebuild the
    // canonical snapshot with the live numbers rather than parsing the stored
    // text into rounded f64s for an equality check.
    let mut live = submitted_values(entry);
    for key in ["period_id", "rate_basis", "rejection_id", "reopened"] {
        live[key] = fields
            .get(key)
            .ok_or("Incomplete timesheet submission")?
            .clone();
    }
    if submission.organization_id != entry.organization_id
        || submission.company_id != entry.company_id
        || submission.employee_id != entry.employee_id
        || submission.subject_id != entry.id
        || submission.container_id != entry.id
        || live.to_string() != submission.fields_json
    {
        return Err("Timesheet no longer matches the reviewed submission".into());
    }
    Ok(fields)
}

/// Atomically return a corrected, rejected line to the existing draft queue.
/// The employee, project, currency, logger and financial links cannot be edited.
#[reducer]
pub fn resubmit_timesheet(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    payload_json: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "project_timesheet", "write")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let correction: TimesheetCorrection =
        serde_json::from_str(&payload_json).map_err(|_| "Invalid timesheet correction")?;
    let id = timesheet_id(&correction.subject_id)?;
    let entry = ctx
        .db
        .project_timesheet()
        .id()
        .find(&id)
        .filter(|row| row.organization_id == organization_id && row.company_id == company_id)
        .ok_or("Timesheet entry not found")?;
    if entry.user_id != ctx.sender() {
        return Err("Only the timesheet logger may resubmit it".into());
    }
    timesheet_mutation_blocked(&entry)?;
    if entry.validation_status != "rejected" || entry.is_timer_running {
        return Err("Only stopped, rejected timesheets can be resubmitted".into());
    }

    let expected = timesheet_id(&correction.expected_submission_id)?;
    let previous = latest(ctx, "timesheet", id)
        .filter(|row| row.id == expected)
        .ok_or("Timesheet submission changed or is unavailable")?;
    let fields = current_timesheet_fields(&entry, &previous)?;
    let rejection_id = timesheet_id(&correction.expected_rejection_id)?;
    ctx.db
        .project_timesheet_approval()
        .timesheet_approval_by_timesheet()
        .filter(&id)
        .max_by_key(|row| row.id)
        .filter(|row| {
            row.id == rejection_id
                && row.decision == "rejected"
                && row.organization_id == organization_id
                && row.company_id == company_id
        })
        .ok_or("Timesheet rejection changed or is unavailable")?;

    if !correction.unit_amount.is_finite() || correction.unit_amount <= 0.0 {
        return Err("Hours must be greater than 0".into());
    }
    let task_id = match correction.task_id {
        Some(value) => value.as_deref().map(timesheet_id).transpose()?,
        None => entry.task_id,
    };
    let date = corrected_date(entry.date, correction.date.as_deref())?;
    if date == entry.date && task_id == entry.task_id && correction.unit_amount == entry.unit_amount
    {
        return Err("Change hours, task or work date before resubmitting".into());
    }

    let period = timesheet_period(ctx, &entry, entry.date, true)?;
    if fields["period_id"] != serde_json::json!(period.map(|id| id.to_string()))
        || (date != entry.date
            && (period.is_none() || timesheet_period(ctx, &entry, date, true)? != period))
    {
        return Err("Correction must stay within the original open period".into());
    }
    let project = ctx
        .db
        .project_project()
        .id()
        .find(&entry.project_id)
        .filter(|project| {
            project.organization_id == organization_id
                && project.company_id == company_id
                && project.active
                && project.allow_timesheets
        })
        .ok_or("Project is not available for timesheets")?;
    for tid in [entry.task_id, task_id].into_iter().flatten() {
        ctx.db
            .project_task()
            .id()
            .find(&tid)
            .filter(|task| {
                task.organization_id == organization_id
                    && task.company_id == company_id
                    && task.project_id == Some(entry.project_id)
            })
            .ok_or("Task does not belong to this project and company")?;
    }
    require_timesheet_employee(ctx, organization_id, company_id, entry.employee_id)?;
    require_active_currency_by_id(ctx, entry.currency_id)?;
    let (employee_cost, sell_rate, basis) = resolve_timesheet_rates(
        ctx,
        organization_id,
        company_id,
        entry.project_id,
        entry.employee_id,
        task_id,
        entry.currency_id,
        date,
        project_is_billable(&project.bill_type),
        Some(entry.employee_cost),
        Some(entry.sell_rate),
    )?;
    // A prior card/import can supply fallback amounts when the new task
    // doesn't match a card. No rate was manually entered on the correction.
    let basis = if basis == "entry" && fields["rate_basis"] != "entry" {
        "recorded"
    } else {
        basis
    };
    let amount = correction.unit_amount * employee_cost;
    let revenue = correction.unit_amount * sell_rate;
    let amount_company = amount * entry.currency_rate;
    let timesheet_revenue_company = revenue * entry.currency_rate;
    if ![amount, revenue, amount_company, timesheet_revenue_company]
        .iter()
        .all(|n| n.is_finite())
    {
        return Err("Timesheet totals overflow".into());
    }
    let old_hours = entry.unit_amount;
    let old_task = entry.task_id;
    let updated = ctx.db.project_timesheet().id().update(ProjectTimesheet {
        validation_status: "draft".to_string(),
        validated_by: None,
        validated_at: None,
        unit_amount: correction.unit_amount,
        task_id,
        date,
        employee_cost,
        sell_rate,
        amount,
        amount_company,
        timesheet_revenue: revenue,
        timesheet_revenue_company,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..entry
    });
    let revision = SubmissionInput::timesheet(ctx, &updated, basis, Some(rejection_id), false)
        .commit_submission(ctx, "erp.resubmit_timesheet")?;
    if old_task == task_id {
        adjust_task_hours(ctx, task_id, correction.unit_amount - old_hours);
    } else {
        adjust_task_hours(ctx, old_task, -old_hours);
        adjust_task_hours(ctx, task_id, correction.unit_amount);
    }
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "project_timesheet",
            record_id: id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "validation_status": "rejected",
                    "submission_id": expected.to_string(),
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "validation_status": "draft",
                    "submission_id": revision.to_string(),
                    "rejection_id": rejection_id.to_string(),
                })
                .to_string(),
            ),
            changed_fields: vec!["resubmitted".into()],
            metadata: None,
        },
    );
    refresh_timesheet_projections(ctx, organization_id, company_id, &[id]);
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TimesheetDecision {
    decision: String,
    lines: Vec<ReviewedTimesheet>,
    reason: Option<String>,
    wip_journal_id: Option<String>,
    wip_account_id: Option<String>,
    wip_labor_account_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReviewedTimesheet {
    subject_id: String,
    expected_submission_id: Option<String>,
}

/// Existing callers may decide first submissions only. A reopened line also
/// gets a new revision, even when the manager has left the hours unchanged.
pub(super) fn check_review(
    ctx: &ReducerContext,
    entry: &ProjectTimesheet,
    reviewed: Option<&BTreeMap<u64, Option<u64>>>,
) -> Result<(), String> {
    if entry.is_timer_running {
        return Err("Stop the timer before deciding a timesheet".into());
    }
    let current = latest(ctx, "timesheet", entry.id);
    if let Some(revisions) = reviewed {
        if revisions.get(&entry.id) != Some(&current.as_ref().map(|row| row.id)) {
            return Err("Timesheet submission changed, review it again".into());
        }
    } else if current
        .as_ref()
        .is_some_and(|row| row.previous_id.is_some())
    {
        return Err("Review the latest timesheet submission first".into());
    }
    if let Some(submission) = current {
        current_timesheet_fields(entry, &submission)?;
    }
    Ok(())
}

#[reducer]
pub fn decide_timesheet_submissions(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    payload_json: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "project_timesheet", "validate")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let params: TimesheetDecision =
        serde_json::from_str(&payload_json).map_err(|_| "Invalid timesheet decision")?;
    if params.lines.is_empty() {
        return Err("Select timesheets to decide".into());
    }
    let mut revisions = BTreeMap::new();
    for line in params.lines {
        let id = timesheet_id(&line.subject_id)?;
        let revision = line
            .expected_submission_id
            .as_deref()
            .map(timesheet_id)
            .transpose()?;
        if revisions.insert(id, revision).is_some() {
            return Err("Duplicate timesheet in decision".into());
        }
    }
    let timesheet_ids = revisions.keys().copied().collect();
    match params.decision.as_str() {
        "validate" if params.reason.is_none() => apply_validation(
            ctx,
            organization_id,
            ValidateTimesheetsParams {
                company_id: Some(company_id),
                timesheet_ids,
                wip_journal_id: params
                    .wip_journal_id
                    .as_deref()
                    .map(timesheet_id)
                    .transpose()?,
                wip_account_id: params
                    .wip_account_id
                    .as_deref()
                    .map(timesheet_id)
                    .transpose()?,
                wip_labor_account_id: params
                    .wip_labor_account_id
                    .as_deref()
                    .map(timesheet_id)
                    .transpose()?,
            },
            Some(&revisions),
        ),
        "reject"
            if params.wip_journal_id.is_none()
                && params.wip_account_id.is_none()
                && params.wip_labor_account_id.is_none() =>
        {
            apply_rejection(
                ctx,
                organization_id,
                RejectTimesheetsParams {
                    company_id: Some(company_id),
                    timesheet_ids,
                    reason: params.reason.ok_or("Rejection reason is required")?,
                },
                Some(&revisions),
            )
        }
        _ => Err("Invalid timesheet decision".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn correction_cannot_replace_scope_or_rates() {
        let payload = serde_json::json!({
            "subjectId": "1", "expectedSubmissionId": "9",
            "expectedRejectionId": "8", "unitAmount": 2.5,
        });
        let decode = |row| serde_json::from_value::<TimesheetCorrection>(row);
        assert!(decode(payload.clone()).unwrap().task_id.is_none());
        let mut clear = payload.clone();
        clear["taskId"] = serde_json::Value::Null;
        assert_eq!(decode(clear).unwrap().task_id, Some(None));
        for key in [
            "projectId",
            "employeeId",
            "companyId",
            "employeeCost",
            "sellRate",
            "currencyId",
        ] {
            let mut invalid = payload.clone();
            invalid[key] = serde_json::json!("2");
            assert!(decode(invalid).is_err());
        }
        for id in ["0", "03", "+1", "1.5", "18446744073709551616"] {
            assert!(timesheet_id(id).is_err());
        }
    }

    #[test]
    fn retaining_a_work_date_preserves_original_timestamp() {
        let original = Timestamp::from_micros_since_unix_epoch(42_000_123);
        assert_eq!(corrected_date(original, Some("1970-01-01")), Ok(original));
        assert_eq!(corrected_date(original, None), Ok(original));
        assert!(corrected_date(original, Some("1970-02-29")).is_err());
        assert_eq!(
            corrected_date(original, Some("1970-01-02"))
                .unwrap()
                .to_micros_since_unix_epoch(),
            86_400_000_000
        );
    }
}
