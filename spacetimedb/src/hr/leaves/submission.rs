//! Immutable leave reviews. Only four request fields enter the private version store.

use serde::Deserialize;
use spacetimedb::{reducer, ReducerContext, Timestamp};

use super::{
    approve_leave_at, guard_leave_company, hr_employee, hr_leave, hr_leave_type, refuse_leave_at,
    reset_leave_to_draft_at, submit_draft, HrLeave, HrLeaveState,
};
use crate::helpers::check_permission;
use crate::submissions::{latest, Submission, SubmissionInput};
use crate::workflow::authorization::require_workflow_company_access;

pub(super) fn record(
    ctx: &ReducerContext,
    leave: &HrLeave,
    resubmitting: bool,
) -> Result<(), String> {
    let operation = if resubmitting {
        "erp.resubmit_leave"
    } else {
        "erp.submit_leave"
    };
    SubmissionInput {
        organization_id: leave.organization_id,
        company_id: leave.company_id,
        employee_id: leave.employee_id,
        subject_id: leave.id,
        container_id: leave.id,
        fields: submitted_fields(leave),
    }
    .commit_submission(ctx, operation)?;
    Ok(())
}

fn submitted_fields(leave: &HrLeave) -> serde_json::Value {
    serde_json::json!({
        "date_from": leave.date_from.to_micros_since_unix_epoch().to_string(),
        "date_to": leave.date_to.to_micros_since_unix_epoch().to_string(),
        "leave_type_id": leave.leave_type_id.to_string(),
        "number_of_days": leave.number_of_days,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resubmission {
    leave_id: String,
    expected_revision: String,
    correction: Option<Correction>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Correction {
    leave_type_id: String,
    date_from: String,
    date_to: String,
    number_of_days: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Decision {
    Approve,
    Refuse,
    Reset,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Review {
    leave_id: String,
    expected_revision: String,
    expected_state: String,
    decision: Decision,
}

fn id(value: &str) -> Result<u64, String> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && id.to_string() == value)
        .ok_or_else(|| "Invalid leave identifier".to_string())
}

fn current(ctx: &ReducerContext, leave: &HrLeave, expected: &str) -> Result<Submission, String> {
    let revision = id(expected)?;
    latest(ctx, "leave", leave.id)
        .filter(|snapshot| {
            snapshot.id == revision
                && snapshot.organization_id == leave.organization_id
                && snapshot.company_id == leave.company_id
                && snapshot.employee_id == leave.employee_id
                && snapshot.container_id == leave.id
                && snapshot.fields_json == submitted_fields(leave).to_string()
        })
        .ok_or_else(|| "Leave submission changed. Review the current request.".to_string())
}

/// Existing clients may decide first submissions only. Guarded workflows carry
/// the same revision through the material snapshot in the action registry.
pub(super) fn require_review(
    ctx: &ReducerContext,
    leave: &HrLeave,
    expected: Option<&Review>,
) -> Result<u64, String> {
    if let Some(review) = expected {
        if review.expected_state != format!("{:?}", leave.state) {
            return Err("Leave approval stage changed. Review the current request.".into());
        }
        return Ok(current(ctx, leave, &review.expected_revision)?.id);
    }
    match latest(ctx, "leave", leave.id) {
        Some(snapshot) if snapshot.previous_id.is_some() => {
            Err("Review this leave resubmission before continuing".into())
        }
        Some(snapshot) => Ok(snapshot.id),
        None => Ok(0),
    }
}

fn request_date(raw: &str) -> Result<Timestamp, String> {
    let micros = raw
        .parse::<i64>()
        .ok()
        .filter(|value| {
            *value >= 0
                && value.to_string() == raw
                && chrono::DateTime::from_timestamp_micros(*value).is_some()
        })
        .ok_or("Invalid leave date")?;
    Ok(Timestamp::from_micros_since_unix_epoch(micros))
}

/// Submit a returned draft, optionally correcting only the employee's dates,
/// duration and leave type. The employee and company can never be reassigned.
#[reducer]
pub fn resubmit_leave(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    payload_json: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_leave", "update")?;
    check_permission(ctx, organization_id, "hr_leave", "read")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let request: Resubmission =
        serde_json::from_str(&payload_json).map_err(|_| "Invalid leave resubmission")?;
    let mut leave = ctx
        .db
        .hr_leave()
        .id()
        .find(id(&request.leave_id)?)
        .filter(|row| row.organization_id == organization_id)
        .ok_or("Leave request not found")?;
    guard_leave_company(&leave, company_id)?;
    if leave.state != HrLeaveState::Draft {
        return Err("Only a returned draft can be resubmitted".into());
    }
    current(ctx, &leave, &request.expected_revision)?;
    let correcting = request.correction.is_some();
    if let Some(change) = request.correction {
        leave.leave_type_id = id(&change.leave_type_id)?;
        leave.date_from = request_date(&change.date_from)?;
        leave.date_to = request_date(&change.date_to)?;
        leave.number_of_days = change.number_of_days;
    }
    validate_draft(ctx, &leave, correcting)?;
    submit_draft(ctx, leave, true)
}

/// CSV imports can create drafts without going through create_leave_request.
/// Validate the employee, leave type and amount before any balance is reserved.
pub(super) fn validate_draft(
    ctx: &ReducerContext,
    leave: &HrLeave,
    correcting: bool,
) -> Result<(), String> {
    let (organization_id, company_id) = (leave.organization_id, leave.company_id);
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(leave.employee_id)
        .filter(|employee| {
            employee.organization_id == organization_id
                && employee.company_id == company_id
                && employee.is_active
                && employee.deleted_at.is_none()
        })
        .ok_or("Employee unavailable for this leave")?;
    if correcting && employee.user_id != Some(ctx.sender()) {
        return Err("Only the employee can correct this request".into());
    }
    if !leave.number_of_days.is_finite()
        || leave.number_of_days <= 0.0
        || leave.date_to < leave.date_from
    {
        return Err("Invalid leave duration or date range".into());
    }
    ctx.db
        .hr_leave_type()
        .id()
        .find(leave.leave_type_id)
        .filter(|kind| {
            kind.organization_id == organization_id
                && kind.company_id == company_id
                && kind.is_active
                && kind
                    .validity_start
                    .is_none_or(|start| start <= leave.date_from)
                && kind.validity_stop.is_none_or(|end| leave.date_to <= end)
        })
        .ok_or("Leave type unavailable for these dates")?;
    Ok(())
}

/// Apply a decision only to the same submission and approval stage the
/// reviewer checked. The ordinary permission, reservation and workflow paths
/// continue to own each transition.
#[reducer]
pub fn decide_leave_submission(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    payload_json: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_leave", "read")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let review: Review =
        serde_json::from_str(&payload_json).map_err(|_| "Invalid leave decision")?;
    let leave_id = id(&review.leave_id)?;
    match review.decision {
        Decision::Approve => approve_leave_at(
            ctx,
            organization_id,
            company_id,
            leave_id,
            false,
            Some(&review),
        ),
        Decision::Refuse => {
            refuse_leave_at(ctx, organization_id, company_id, leave_id, Some(&review))
        }
        Decision::Reset => {
            reset_leave_to_draft_at(ctx, organization_id, company_id, leave_id, Some(&review))
        }
    }
}
