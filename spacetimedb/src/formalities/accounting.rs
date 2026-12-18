use super::*;
use crate::{
    accounting::tax_management::{open_deadline_status, tax_deadline, TaxDeadline},
    core::permissions::FieldPermissionAction,
    helpers::check_permission,
};
use access::{fields, HIDDEN};
use lumiere_policy_core::formalities::{Scope, State};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Migration {
    pub deadline_id: u64,
    pub updated_micros: i64,
    // Existing terminal flags cannot stand in for proof. Reopening requires
    // both an explicit choice and the authority to reverse that outcome.
    pub reopen: bool,
}

fn load(ctx: &ReducerContext, scope: Scope, id: u64) -> Result<TaxDeadline, String> {
    for action in ["read", "write"] {
        check_permission(ctx, scope.organization_id, "tax_deadline", action)?;
    }
    fields(
        ctx,
        scope.organization_id,
        "tax_deadline",
        FieldPermissionAction::Read,
        &["title", "due_date", "status", "company_id", "updated_at"],
    )?;
    fields(
        ctx,
        scope.organization_id,
        "tax_deadline",
        FieldPermissionAction::Write,
        &[
            "tax_obligation_id",
            "status",
            "completed_at",
            "completed_by",
        ],
    )?;
    ctx.db
        .tax_deadline()
        .id()
        .find(id)
        .filter(|r| {
            r.organization_id == scope.organization_id
                && r.company_id == Some(scope.company_id)
                && r.deleted_at.is_none()
        })
        .ok_or_else(|| HIDDEN.into())
}

pub(super) fn previewed(
    ctx: &ReducerContext,
    scope: Scope,
    source: &Migration,
    due: i64,
) -> Result<TaxDeadline, String> {
    let row = load(ctx, scope, source.deadline_id)?;
    if row.tax_obligation_id.is_some()
        || row.updated_at.to_micros_since_unix_epoch() != source.updated_micros
        || row.due_date.to_micros_since_unix_epoch() != due
    {
        return Err("Conflict: refresh the deadline preview".into());
    }
    if matches!(
        row.status,
        TaxDeadlineStatus::Completed | TaxDeadlineStatus::Waived
    ) {
        check_permission(ctx, scope.organization_id, "tax_deadline", "admin")?;
        if !source.reopen {
            return Err("Reopening a historical outcome requires confirmation".into());
        }
    }
    Ok(row)
}

pub(super) fn project(
    ctx: &ReducerContext,
    scope: Scope,
    duty: &FormalObligation,
    state: State,
    creating: bool,
) -> Result<Option<TaxDeadline>, String> {
    let Some(id) = duty.tax_deadline_id else {
        return Ok(None);
    };
    let mut row = load(ctx, scope, id)?;
    if row.tax_obligation_id != (!creating).then_some(duty.id) {
        return Err("Conflict: deadline mapping changed".into());
    }
    row.tax_obligation_id = Some(duty.id);
    row.completed_at = None;
    row.completed_by = None;
    row.status = match state {
        State::Verified => {
            row.completed_at = Some(ctx.timestamp);
            row.completed_by = Some(ctx.sender());
            TaxDeadlineStatus::Completed
        }
        State::Waived => {
            check_permission(ctx, scope.organization_id, "tax_deadline", "admin")?;
            TaxDeadlineStatus::Waived
        }
        State::Cancelled => {
            check_permission(ctx, scope.organization_id, "tax_deadline", "admin")?;
            row.tax_obligation_id = None;
            row.completed_at = duty.original_completed_at;
            row.completed_by = duty.original_completed_by;
            duty.original_status.clone().ok_or(HIDDEN)?
        }
        State::Open | State::InReview => open_deadline_status(ctx.timestamp, row.due_date),
    };
    row.updated_at = ctx.timestamp;
    row.updated_by = Some(ctx.sender());
    Ok(Some(ctx.db.tax_deadline().id().update(row)))
}
