//! Approved leave has its own terminal transition. Refusal and reset must never
//! release a reservation that has already been cancelled.
use serde_json::{json, Value};
use spacetimedb::{ReducerContext, Table, Timestamp};

use super::{
    hr_leave, hr_leave_allocation, hr_leave_type, period_year_from_timestamp,
    requires_dual_approval, HrLeave, HrLeaveAllocation,
};
use crate::accounting::fiscal_periods::account_period;
use crate::core::business_changes::{
    business_change, capture_business_change, BusinessChangeInput,
};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::hr::employees::hr_employee;
use crate::hr::payroll::hr_payslip;
use crate::projects::capacity::{refresh_employee_schedule, MICROS_PER_DAY};
use crate::types::{HrLeaveState, PayslipState, PeriodState};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::guarded_action_requires_human_approval;
use crate::workflow::approvals::workflow_human_task;

const OPERATION: &str = "cancel_approved_leave";

pub(super) fn cancel(ctx: &ReducerContext, leave: HrLeave, reason: &str) -> Result<(), String> {
    let reason = reason.trim();
    if reason.is_empty() || reason.chars().count() > 500 {
        return Err("A cancellation reason of 1 to 500 characters is required".into());
    }
    require_manager(ctx, &leave)?;
    if is_replay(ctx, &leave, reason)? {
        return Ok(());
    }
    if leave.state != HrLeaveState::Validated || leave.first_approver_id.is_none() {
        return Err("Only fully approved leave can be cancelled".into());
    }
    if !leave.number_of_days.is_finite()
        || leave.number_of_days <= 0.0
        || leave.date_to < leave.date_from
    {
        return Err("The approved leave duration is invalid".into());
    }
    require_single_manager_policy(ctx, &leave)?;
    require_open_payroll(ctx, &leave)?;
    let allocation = released_allocation(ctx, &leave)?;

    let saved = ctx.db.hr_leave().id().update(HrLeave {
        state: HrLeaveState::Cancelled,
        ..leave
    });
    let released = if allocation.is_some() {
        saved.number_of_days
    } else {
        0.0
    };
    let mut changes = vec![RowChange::upsert_stdb_row(
        "hr_leave",
        json!({"id":saved.id}),
        &saved,
    )?];
    if let Some(allocation) = allocation {
        let updated = ctx.db.hr_leave_allocation().id().update(allocation);
        changes.push(RowChange::upsert_stdb_row(
            "hr_leave_allocation",
            json!({"id":updated.id}),
            &updated,
        )?);
    }
    refresh_employee_schedule(
        ctx,
        saved.organization_id,
        saved.company_id,
        saved.employee_id,
    );

    // Keep the reason off the public leave, audit and activity feed. Only trusted
    // reducer-authored evidence can satisfy a retry.
    let captured = capture_business_change(ctx, BusinessChangeInput {
        organization_id: saved.organization_id,
        company_id: saved.company_id,
        resource: "hr_leave",
        record_id: saved.id,
        subject_resource: "hr_leave",
        subject_record_id: saved.id,
        operation: OPERATION,
        audit_action: "UPDATE",
        before: json!({"state":"Validated","cancellation_reason":null,"released_days":null}),
        after: json!({"state":"Cancelled","cancellation_reason":reason,"released_days":released.to_string()}),
        summary_only_changed_fields: vec![],
    })?.ok_or("Leave cancellation evidence missing")?;
    let evidence = captured
        .change
        .ok_or("Leave cancellation receipt missing")?;
    changes.push(RowChange::upsert_stdb_row(
        "business_change",
        json!({"id":evidence.id}),
        &evidence,
    )?);
    changes.push(RowChange::upsert_stdb_row(
        "audit_log",
        json!({"id":captured.audit.id}),
        &captured.audit,
    )?);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id: saved.organization_id,
            operation_id: "erp.cancel_approved_leave".to_string(),
            correlation_id: format!("cancel-approved-leave:{}", saved.id),
            changes,
        },
    )?;
    Ok(())
}

fn require_manager(ctx: &ReducerContext, leave: &HrLeave) -> Result<(), String> {
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(&leave.employee_id)
        .filter(|e| {
            e.organization_id == leave.organization_id
                && e.company_id == leave.company_id
                && e.deleted_at.is_none()
        })
        .ok_or("Employee is outside the leave company")?;
    if employee.user_id == Some(ctx.sender()) {
        return Err("Cannot cancel your own approved leave".into());
    }
    // manager_id on the request is caller-supplied. Use the reporting line,
    // falling back to the original approver only if no manager was assigned.
    let authorized = match employee.parent_id {
        Some(id) => ctx.db.hr_employee().id().find(&id).is_some_and(|manager| {
            manager.organization_id == leave.organization_id
                && manager.company_id == leave.company_id
                && manager.deleted_at.is_none()
                && manager.is_active
                && manager.user_id == Some(ctx.sender())
        }),
        None => leave.first_approver_id == Some(ctx.sender()),
    };
    if !authorized {
        return Err(
            "Only the employee's manager or designated approver can cancel approved leave".into(),
        );
    }
    Ok(())
}

fn is_replay(ctx: &ReducerContext, leave: &HrLeave, reason: &str) -> Result<bool, String> {
    let resource = String::from("hr_leave");
    let mut receipts = ctx
        .db
        .business_change()
        .business_change_by_record()
        .filter((&leave.organization_id, &resource, &leave.id))
        .filter(|r| r.company_id == leave.company_id && r.operation == OPERATION);
    let Some(receipt) = receipts.next() else {
        if leave.state == HrLeaveState::Cancelled {
            return Err("Cancelled leave has no matching receipt".into());
        }
        return Ok(false);
    };
    if leave.state != HrLeaveState::Cancelled || receipts.next().is_some() {
        return Err("Inconsistent leave cancellation history".into());
    }
    let changes: Vec<Value> = serde_json::from_str(&receipt.changes_json)
        .map_err(|_| "Invalid leave cancellation receipt")?;
    if receipt.actor_identity != ctx.sender()
        || !changes
            .iter()
            .any(|change| change["field"] == "cancellation_reason" && change["after"] == reason)
    {
        return Err(
            "Leave was already cancelled by a different actor or with a different reason".into(),
        );
    }
    Ok(true)
}

fn require_single_manager_policy(ctx: &ReducerContext, leave: &HrLeave) -> Result<(), String> {
    // A one-step cancellation must not bypass either the original approval
    // route or a stricter policy that now applies.
    if requires_dual_approval(leave)
        || leave.second_approver_id.is_some()
        || ctx
            .db
            .workflow_human_task()
            .human_task_by_company()
            .filter(&leave.company_id)
            .any(|task| {
                task.organization_id == leave.organization_id
                    && task.subject_model == "hr_leave"
                    && task.subject_id == leave.id
                    && task
                        .guarded_action
                        .is_some_and(|action| action.key == GuardedActionKey::ApproveLeave)
            })
        || guarded_action_requires_human_approval(
            ctx,
            leave.organization_id,
            leave.company_id,
            GuardedActionKey::ApproveLeave,
            GUARDED_ACTION_SCHEMA_VERSION,
            GuardedActionInput::ApproveLeave { leave_id: leave.id },
        )?
    {
        return Err("Leave subject to additional approval cannot be cancelled directly".into());
    }
    Ok(())
}

fn require_open_payroll(ctx: &ReducerContext, leave: &HrLeave) -> Result<(), String> {
    let day = |t: Timestamp| t.to_micros_since_unix_epoch().div_euclid(MICROS_PER_DAY);
    let overlaps = |from: Timestamp, to: Timestamp| {
        day(from) <= day(leave.date_to) && day(leave.date_from) <= day(to)
    };
    if ctx
        .db
        .hr_payslip()
        .payslip_by_employee()
        .filter(&leave.employee_id)
        .any(|p| {
            p.organization_id == leave.organization_id
                && p.company_id == leave.company_id
                && (matches!(p.state, PayslipState::Verify | PayslipState::Done)
                    || p.account_move_id.is_some()
                    || p.export_intent_id.is_some())
                && overlaps(p.date_from, p.date_to)
        })
        || ctx
            .db
            .account_period()
            .period_by_company()
            .filter(&leave.company_id)
            .any(|p| {
                p.organization_id == leave.organization_id
                    && p.state == PeriodState::Closed
                    && overlaps(p.date_from, p.date_to)
            })
    {
        return Err("Leave overlaps locked payroll or a closed accounting period".into());
    }
    Ok(())
}

fn released_allocation(
    ctx: &ReducerContext,
    leave: &HrLeave,
) -> Result<Option<HrLeaveAllocation>, String> {
    let kind = ctx
        .db
        .hr_leave_type()
        .id()
        .find(&leave.leave_type_id)
        .filter(|kind| {
            kind.organization_id == leave.organization_id && kind.company_id == leave.company_id
        })
        .ok_or("Leave type is outside the leave company")?;
    let year = period_year_from_timestamp(leave.date_from);
    let mut allocations = ctx
        .db
        .hr_leave_allocation()
        .leave_allocation_by_employee()
        .filter(&leave.employee_id)
        .filter(|a| a.leave_type_id == kind.id && a.period_year == year);
    let Some(allocation) = allocations.next() else {
        return if kind.allocation_type == "no" {
            Ok(None)
        } else {
            Err("Leave allocation is missing".into())
        };
    };
    if allocation.company_id != leave.company_id
        || allocation.organization_id != leave.organization_id
        || allocations.next().is_some()
        || kind.allocation_type == "no"
    {
        return Err("Leave allocation is inconsistent".into());
    }
    // A stale balance must never release days reserved by another request.
    let remaining: f64 = ctx
        .db
        .hr_leave()
        .leave_by_employee()
        .filter(&leave.employee_id)
        .filter(|r| {
            r.id != leave.id
                && r.organization_id == leave.organization_id
                && r.company_id == leave.company_id
                && r.leave_type_id == kind.id
                && r.deleted_at.is_none()
                && matches!(
                    r.state,
                    HrLeaveState::Confirm | HrLeaveState::ValidatedOne | HrLeaveState::Validated
                )
                && period_year_from_timestamp(r.date_from) == year
        })
        .map(|r| r.number_of_days)
        .sum();
    let used = allocation.used_days - leave.number_of_days;
    if !used.is_finite() || !remaining.is_finite() || used + 1e-9 < remaining.max(0.0) {
        return Err("Leave allocation does not cover the reserved days".into());
    }
    Ok(Some(HrLeaveAllocation {
        used_days: used.max(0.0),
        ..allocation
    }))
}
