//! Operational state is separate from signed definitions. Pausing an automatic
//! start never cancels a decision, timer, or other work already in progress.

use super::{design, schedule};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::workflow::authorization::{
    require_workflow_company_access, require_workflow_subject_read,
};
use crate::workflow::definitions::{workflow, workflow_version, WorkflowVersionStatus};
use spacetimedb::{reducer, Identity, ReducerContext, Table, Timestamp};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = workflow_schedule_control,
    index(accessor = schedule_control_by_org, btree(columns = [organization_id]))
)]
pub struct WorkflowScheduleControl {
    #[primary_key]
    pub workflow_version_id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub paused: bool,
    pub revision: u64,
    pub updated_by: Identity,
    pub updated_at: Timestamp,
}

pub(super) fn is_paused(ctx: &ReducerContext, version: u64) -> bool {
    ctx.db
        .workflow_schedule_control()
        .workflow_version_id()
        .find(&version)
        .is_some_and(|c| c.paused)
}

/// Every request carries the revision seen by the operator. Even a manual
/// trigger increments it so a repeated click cannot silently launch a new job.
#[reducer]
pub fn control_workflow_schedule(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workflow_version_id: u64,
    expected_revision: u64,
    action: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "workflow", "write")?;
    check_permission(ctx, organization_id, "workflow_instance", "create")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let version = ctx
        .db
        .workflow_version()
        .id()
        .find(&workflow_version_id)
        .filter(|v| {
            v.organization_id == organization_id
                && v.company_id == Some(company_id)
                && v.status == WorkflowVersionStatus::Published
        })
        .ok_or("published workflow version not found in this company")?;
    if design(&version)?.and_then(|d| d.schedule).is_none() {
        return Err("this workflow has no recurring schedule".into());
    }
    let source = ctx
        .db
        .workflow()
        .id()
        .find(&version.workflow_id)
        .filter(|w| w.organization_id == organization_id && w.company_id == Some(company_id))
        .ok_or("scheduled workflow unavailable")?;
    require_workflow_subject_read(ctx, organization_id, ctx.sender(), &source.model)?;
    let table = ctx.db.workflow_schedule_control();
    let control = table.workflow_version_id().find(&workflow_version_id);
    if control
        .as_ref()
        .is_some_and(|r| r.organization_id != organization_id || r.company_id != company_id)
        || control.as_ref().map_or(0, |row| row.revision) != expected_revision
    {
        return Err("this schedule has changed, refresh before continuing".into());
    }
    let paused = control.as_ref().is_some_and(|c| c.paused);
    let next = match action.as_str() {
        "pause" if !paused => true,
        "resume" if paused => {
            schedule::require_automation_publisher(ctx, &version, &source.model, &[])?;
            false
        }
        "run_now" if !paused => {
            schedule::run_slot(ctx, &version, true)?;
            false
        }
        _ => return Err("the requested schedule action is not available".into()),
    };
    let revision = expected_revision
        .checked_add(1)
        .ok_or("schedule revision overflow")?;
    let row = WorkflowScheduleControl {
        workflow_version_id,
        organization_id,
        company_id,
        paused: next,
        revision,
        updated_by: ctx.sender(),
        updated_at: ctx.timestamp,
    };
    let saved = if control.is_some() {
        table.workflow_version_id().update(row)
    } else {
        table.insert(row)
    };
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.control_workflow_schedule".into(),
            correlation_id: format!("workflow-schedule:{workflow_version_id}:{revision}"),
            changes: vec![RowChange::upsert_stdb_row(
                "workflow_schedule_control",
                serde_json::json!({"workflow_version_id": workflow_version_id}),
                &saved,
            )?],
        },
    )?;
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "workflow_schedule_control",
            record_id: workflow_version_id,
            action: "UPDATE",
            old_values: Some(expected_revision.to_string()),
            new_values: Some(revision.to_string()),
            changed_fields: vec!["paused".into(), "revision".into()],
            metadata: Some(serde_json::json!({ "action": action }).to_string()),
        },
    );
    Ok(())
}
