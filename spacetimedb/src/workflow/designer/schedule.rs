//! The worker supplies only a candidate version. Resolve the schedule, current
//! company, publisher permissions, records and local time in one transaction.

use super::{check_source, design};
use crate::accounting::journal_entries::{account_move, AccountMove};
use crate::core::cold_tier_identity::{require_active_service_identity, WORKFLOW_WORKER_SERVICE};
use crate::core::permissions::effective_roles;
use crate::core::users::find_user_profile_for_organization;
use crate::helpers::{roles_allow_permission, write_audit_log_v2, AuditLogParams};
use crate::types::{AccountMoveState, MoveType, PaymentState};
use crate::workflow::authorization::{
    require_workflow_company_access, require_workflow_subject_read,
};
use crate::workflow::definitions::{
    workflow, workflow_version, Workflow, WorkflowVersion, WorkflowVersionStatus,
};
use crate::workflow::runtime::{
    receipt_scope_key, start_workflow_internal, workflow_command_receipt, workflow_instance,
    StartWorkflowParams, WorkflowCommandKind, WorkflowInstanceState,
};
use lumiere_policy_core::workflow_schedule::WorkflowCron;
use spacetimedb::{Identity, ReducerContext};

const MAX_STARTS_PER_TICK: usize = 32;

/// Recheck the authority that activated this automation, including revocations
/// since publication. The actual initiating worker or ERP user stays on record.
pub(super) fn require_automation_publisher(
    ctx: &ReducerContext,
    version: &WorkflowVersion,
    model: &str,
    extra_permissions: &[(&str, &str)],
) -> Result<Identity, String> {
    let org = version.organization_id;
    let company = version.company_id.ok_or("automation requires a company")?;
    let publisher = version.published_uid.ok_or("automation has no publisher")?;
    require_workflow_company_access(ctx, org, company, publisher)?;
    require_workflow_subject_read(ctx, org, publisher, model)?;
    let profile =
        find_user_profile_for_organization(ctx, publisher, org).ok_or("missing publisher")?;
    let roles = effective_roles(ctx, org, publisher)?;
    for (resource, action) in [("workflow", "write"), ("workflow_instance", "create")]
        .into_iter()
        .chain(extra_permissions.iter().copied())
    {
        if !roles_allow_permission(
            ctx,
            org,
            publisher,
            &roles,
            profile.is_superuser,
            resource,
            action,
        ) {
            return Err("publisher no longer has workflow access".into());
        }
    }
    Ok(publisher)
}

pub(super) fn run_workflow_schedule(
    ctx: &ReducerContext,
    organization_id: u64,
    workflow_version_id: u64,
) -> Result<(), String> {
    require_active_service_identity(ctx, organization_id, WORKFLOW_WORKER_SERVICE)?;
    crate::core::reconstruction::require_writes_unfenced(ctx, organization_id)?;
    let version = ctx
        .db
        .workflow_version()
        .id()
        .find(&workflow_version_id)
        .ok_or("missing schedule")?;
    if version.organization_id != organization_id
        || version.status != WorkflowVersionStatus::Published
    {
        return Err("workflow schedule is not published in this organization".into());
    }
    if super::control::is_paused(ctx, workflow_version_id) {
        return Ok(());
    }
    run_slot(ctx, &version, false)
}

/// Both worker ticks and permission-checked "Run now" use the same receipt and
/// overlap rules. Manual requests bypass only the scheduled minute check.
pub(super) fn run_slot(
    ctx: &ReducerContext,
    version: &WorkflowVersion,
    manual: bool,
) -> Result<(), String> {
    let organization_id = version.organization_id;
    let company = version.company_id.ok_or("missing schedule company")?;
    let schedule = design(version)?
        .and_then(|d| d.schedule)
        .ok_or("missing workflow schedule")?;
    let micros = ctx.timestamp.to_micros_since_unix_epoch();
    let now = chrono::DateTime::from_timestamp_micros(micros).ok_or("invalid workflow clock")?;
    let zone = schedule
        .timezone
        .parse::<chrono_tz::Tz>()
        .map_err(|_| "unknown workflow timezone")?;
    let local_now = now.with_timezone(&zone);
    let cron = WorkflowCron::parse(&schedule.cron)?;
    if !manual && !cron.matches(local_now) {
        return Ok(());
    }

    let workflow = ctx
        .db
        .workflow()
        .id()
        .find(&version.workflow_id)
        .ok_or("missing workflow")?;
    if workflow.organization_id != organization_id || workflow.company_id != Some(company) {
        return Err("scheduled workflow is outside this company".into());
    }
    let publisher = require_automation_publisher(ctx, version, &workflow.model, &[])?;
    let slot = format!("cron:{}:{}", version.id, micros.div_euclid(60_000_000));
    if schedule.subject_id != 0 {
        start_if_available(
            ctx,
            &workflow,
            version,
            publisher,
            schedule.subject_id,
            slot,
        )?;
        return Ok(());
    }

    // Only the explicit overdue receivables selector supports a record set.
    if workflow.model != "account_move" {
        return Err("overdue receivables require customer invoices".into());
    }
    // ERP due dates carry date labels at UTC midnight. Compare the label
    // directly to today's local date, without shifting the invoice date itself.
    let today = local_now.date_naive();
    let mut started = 0;
    for invoice in ctx.db.account_move().move_by_company().filter(&company) {
        if invoice.organization_id != organization_id || !overdue_invoice(&invoice, today) {
            continue;
        }
        let key = format!("{slot}:{}", invoice.id);
        if start_if_available(ctx, &workflow, version, publisher, invoice.id, key)? {
            started += 1;
            // Each worker poll within the minute can pick up the next batch.
            // Replayed and already-open records don't consume this budget.
            if started == MAX_STARTS_PER_TICK {
                break;
            }
        }
    }
    Ok(())
}

fn overdue_invoice(invoice: &AccountMove, today: chrono::NaiveDate) -> bool {
    invoice.move_type == MoveType::OutInvoice
        && invoice.state == AccountMoveState::Posted
        && matches!(
            invoice.payment_state,
            PaymentState::NotPaid | PaymentState::Partial
        )
        && invoice.amount_residual.is_finite()
        && invoice.amount_residual > 0.0
        && invoice
            .invoice_date_due
            .and_then(|due| {
                chrono::DateTime::from_timestamp_micros(due.to_micros_since_unix_epoch())
            })
            .is_some_and(|due| due.date_naive() < today)
}

fn start_if_available(
    ctx: &ReducerContext,
    workflow: &Workflow,
    version: &WorkflowVersion,
    publisher: Identity,
    subject_id: u64,
    key: String,
) -> Result<bool, String> {
    let version_id = version.id;
    let org = workflow.organization_id;
    let company = workflow.company_id.ok_or("missing schedule company")?;
    let scope = receipt_scope_key(org, &WorkflowCommandKind::Start, &key);
    if ctx
        .db
        .workflow_command_receipt()
        .scope_key()
        .find(&scope)
        .is_some()
    {
        return Ok(false);
    }
    // A previous version may still have an open task when its successor starts.
    if ctx
        .db
        .workflow_instance()
        .instance_by_subject()
        .filter(&subject_id)
        .any(|run| {
            run.organization_id == org
                && run.company_id == company
                && run.workflow_id == workflow.id
                && run.state == WorkflowInstanceState::Active
        })
    {
        return Ok(false);
    }
    let revision = check_source(
        ctx,
        org,
        company,
        &workflow.model,
        publisher,
        subject_id,
        &version.snapshot_fields,
    )?;
    start_workflow_internal(
        ctx,
        org,
        StartWorkflowParams {
            company_id: company,
            workflow_id: workflow.id,
            workflow_version_id: version_id,
            subject_model: workflow.model.clone(),
            subject_id,
            subject_revision_hash: revision,
            idempotency_key: key.clone(),
            singleton_trigger_key: None,
            correlation_id: key.clone(),
            causation_id: Some(key.clone()),
        },
    )?;
    write_audit_log_v2(
        ctx,
        org,
        AuditLogParams {
            company_id: Some(company),
            table_name: "workflow_version",
            record_id: version_id,
            action: "SCHEDULE_START",
            old_values: None,
            new_values: Some(key),
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(true)
}
