//! An explicit, finite rotation. The user request stays intact on the first
//! line. Only the server can append progress, in the same transaction as each effect.
mod schedule;

use super::*;
use crate::core::cold_tier_identity::{require_active_service_identity, WORKFLOW_WORKER_SERVICE};
use crate::core::messaging::{mail_message, MailMessage};
use crate::core::permissions::effective_roles;
use crate::core::reconstruction::require_writes_unfenced;
use crate::core::users::find_user_profile_for_organization;
use crate::helpers::roles_allow_permission;
use crate::types::MailMessageType;
use crate::workflow::authorization::require_workflow_company_access;
use schedule::{Effect, Progress, Schedule, PREFIX};

fn authorize(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    actor: Identity,
    resource: &str,
    action: &str,
) -> Result<(), String> {
    require_workflow_company_access(ctx, org, company, actor)?;
    let user =
        find_user_profile_for_organization(ctx, actor, org).ok_or("rotation actor not found")?;
    let roles = effective_roles(ctx, org, actor)?;
    if !roles_allow_permission(ctx, org, actor, &roles, user.is_superuser, resource, action) {
        return Err(format!("rotation requires {resource} {action}"));
    }
    Ok(())
}

fn append_progress(request: &str, progress: &Progress) -> Result<String, String> {
    let json = serde_json::to_string(progress).map_err(|e| e.to_string())?;
    Ok(format!("{request}\n{json}"))
}

fn parse_request(request: &str) -> Result<Schedule, String> {
    let raw = request
        .strip_prefix(PREFIX)
        .ok_or("not a scheduled rotation")?;
    if raw.len() > 512 || raw.contains(['\n', '\r']) {
        return Err("invalid schedule".into());
    }
    serde_json::from_str(raw).map_err(|_| "invalid rotation request".into())
}

pub(super) fn prepare(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    actor: Identity,
    params: &mut CreateCycleCountPlanParams,
) -> Result<(), String> {
    let Some(request) = params.metadata.as_deref().filter(|v| v.starts_with(PREFIX)) else {
        return Ok(());
    };
    if params.count_by != "rotation" {
        return Err("automatic counts require rotation scope".into());
    }
    let assignee = params
        .user_id
        .ok_or("choose a person for rotation alerts")?;
    let spec = parse_request(request)?;
    let midnight = params
        .next_count_date
        .ok_or("rotation date missing")?
        .to_micros_since_unix_epoch();
    let progress = spec.first(&params.frequency, midnight)?;
    authorize(ctx, org, company, actor, "stock_cycle_count", "create")?;
    authorize(ctx, org, company, actor, "mail_message", "create")?;
    authorize(ctx, org, company, assignee, "stock_cycle_count", "read")?;
    params.metadata = Some(append_progress(request, &progress)?);
    Ok(())
}

fn load(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    id: u64,
) -> Result<(StockCycleCount, Schedule, Progress), String> {
    let row = ctx
        .db
        .stock_cycle_count()
        .id()
        .find(id)
        .filter(|row| {
            row.organization_id == org && row.company_id == company && row.count_by == "rotation"
        })
        .ok_or("rotation unavailable")?;
    let (request, progress) = row
        .metadata
        .as_deref()
        .and_then(|v| v.split_once('\n'))
        .ok_or("rotation inactive")?;
    let spec = parse_request(request)?;
    let state: Progress =
        serde_json::from_str(progress).map_err(|_| "invalid rotation progress")?;
    Ok((row, spec, state))
}

fn record(
    ctx: &ReducerContext,
    mut row: StockCycleCount,
    progress: Progress,
) -> Result<AuditLogParams, String> {
    let request = row
        .metadata
        .as_deref()
        .and_then(|v| v.split_once('\n'))
        .ok_or("rotation inactive")?
        .0;
    let old_values = serde_json::json!({ "metadata": row.metadata });
    row.metadata = Some(append_progress(request, &progress)?);
    row.updated_at = ctx.timestamp;
    let row = ctx.db.stock_cycle_count().id().update(row);
    Ok(AuditLogParams {
        company_id: Some(row.company_id),
        table_name: "stock_cycle_count",
        record_id: row.id,
        action: "UPDATE",
        old_values: Some(old_values.to_string()),
        new_values: Some(serde_json::json!({ "metadata": row.metadata }).to_string()),
        changed_fields: vec!["metadata".into()],
        metadata: None,
    })
}

#[spacetimedb::reducer]
pub fn set_cycle_count_rotation_paused(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    cycle_count_id: u64,
    paused: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_cycle_count", "write")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    let (row, _, mut progress) = load(ctx, organization_id, company_id, cycle_count_id)?;
    plan::require_location(ctx, organization_id, company_id, row.location_id)?;
    if progress.successor.is_some() || row.state == "cancelled" {
        return Err("select the latest active rotation".into());
    }
    if progress.paused == paused {
        return Ok(());
    }
    if !paused && ctx.sender() != row.created_by {
        return Err("only the scheduling user can resume this rotation".into());
    }
    progress.paused = paused;
    let change = record(ctx, row, progress)?;
    write_business_audit(
        ctx,
        organization_id,
        "set_cycle_count_rotation_paused",
        change,
    )
}

fn notification(
    ctx: &ReducerContext,
    row: &StockCycleCount,
    recipient: Identity,
    late: bool,
) -> Result<u64, String> {
    authorize(
        ctx,
        row.organization_id,
        row.company_id,
        row.created_by,
        "mail_message",
        "create",
    )?;
    authorize(
        ctx,
        row.organization_id,
        row.company_id,
        recipient,
        "stock_cycle_count",
        "read",
    )?;
    let (event, body) = if late {
        ("inventory.count_overdue", "Cycle count overdue")
    } else {
        ("inventory.count_due", "Cycle count due")
    };
    let metadata = serde_json::json!({
        "recipient": recipient.to_hex().to_string(),
        "company_id": row.company_id.to_string(),
        "event": event,
    });
    let message = ctx.db.mail_message().insert(MailMessage {
        id: 0,
        organization_id: row.organization_id,
        model: "stock_cycle_count".into(),
        res_id: row.id,
        author_id: ctx.sender(),
        body: format!("{body} · #{}", row.id),
        message_type: MailMessageType::Notification,
        subtype: Some(event.into()),
        date: ctx.timestamp,
        parent_id: None,
        attachment_ids: vec![],
        metadata: Some(metadata.to_string()),
    });
    Ok(message.id)
}

fn repeat(
    ctx: &ReducerContext,
    row: &StockCycleCount,
    mut spec: Schedule,
    previous: i64,
) -> Result<u64, String> {
    let next = spec.next_date(
        &row.frequency,
        previous,
        ctx.timestamp.to_micros_since_unix_epoch(),
    )?;
    spec.remaining = spec.remaining.checked_sub(1).ok_or("rotation expired")?;
    spec.request = format!("after-{}", row.id);
    let params = CreateCycleCountPlanParams {
        name: Some(format!("Cycle count · #{}", row.id)),
        count_by: "rotation".into(),
        frequency: row.frequency.clone(),
        tolerance_percentage: row.tolerance_percentage,
        tolerance_value: row.tolerance_value,
        next_count_date: Some(Timestamp::from_micros_since_unix_epoch(next)),
        user_id: row.user_id,
        team_id: None,
        product_ids: row.product_ids.clone(),
        product_category_ids: vec![],
        notes: None,
        reason: None,
        metadata: Some(format!(
            "{PREFIX}{}",
            serde_json::to_string(&spec).map_err(|e| e.to_string())?
        )),
    };
    insert_plan(
        ctx,
        row.organization_id,
        row.company_id,
        row.location_id,
        params,
        row.created_by,
    )
}

/// Discovery is advisory. Re-read all state and grants inside this transaction.
/// The worker cannot provide products, recipients, due times, or a stock mutation.
#[spacetimedb::reducer]
pub fn dispatch_cycle_count_rotation(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    cycle_count_id: u64,
) -> Result<(), String> {
    require_active_service_identity(ctx, organization_id, WORKFLOW_WORKER_SERVICE)?;
    require_writes_unfenced(ctx, organization_id)?;
    let (row, spec, mut progress) = load(ctx, organization_id, company_id, cycle_count_id)?;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let Some(effect) = progress.effect(&row.state, now, spec.remaining) else {
        return Ok(());
    };
    authorize(
        ctx,
        organization_id,
        company_id,
        row.created_by,
        "stock_cycle_count",
        "create",
    )?;
    plan::require_location(ctx, organization_id, company_id, row.location_id)?;
    match effect {
        Effect::Notify => {
            progress.notified = Some(notification(
                ctx,
                &row,
                row.user_id.ok_or("assignee unavailable")?,
                false,
            )?)
        }
        Effect::Escalate => {
            progress.escalated = Some(notification(ctx, &row, row.created_by, true)?)
        }
        Effect::Repeat => progress.successor = Some(repeat(ctx, &row, spec, progress.due)?),
    }
    let change = record(ctx, row, progress)?;
    write_business_audit(
        ctx,
        organization_id,
        "dispatch_cycle_count_rotation",
        change,
    )
}
