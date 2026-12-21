use crate::core::organization::require_company_in_organization;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::inventory::quality::quality_check;
use crate::manufacturing::effects::ManufacturingEffectSnapshot;
use crate::manufacturing::relations::{
    require_active_workcenter_in_company, require_bom_in_company,
    require_routing_workcenter_in_company, validate_positive_duration, validate_positive_qty,
};
use crate::manufacturing::work_centers::{
    mrp_workcenter, mrp_workcenter_productivity, MrpWorkcenter,
};
use crate::types::{MoState, WorkorderState};
use serde_json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::require_mo_in_company;
use super::params::CreateWorkorderParams;
use super::tables::{mrp_production, mrp_workorder, MrpProduction, MrpWorkorder};

fn require_workorder_parent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    wo: &MrpWorkorder,
) -> Result<MrpProduction, String> {
    let mo = require_mo_in_company(ctx, organization_id, company_id, wo.production_id)?;
    if !mo.workorder_ids.contains(&wo.id) {
        return Err(format!(
            "Manufacturing order {} does not own workorder {}",
            mo.id, wo.id
        ));
    }
    Ok(mo)
}

pub(crate) fn require_workorder_execution_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workorder_id: u64,
) -> Result<(MrpWorkorder, MrpProduction), String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let wo = ctx
        .db
        .mrp_workorder()
        .id()
        .find(&workorder_id)
        .ok_or("Work order not found")?;
    if wo.organization_id != organization_id {
        return Err("Work order does not belong to this organization".to_string());
    }
    if wo.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    let mo = require_workorder_parent(ctx, organization_id, company_id, &wo)?;
    if mo.state != MoState::Progress && mo.state != MoState::ToClose {
        return Err("Parent manufacturing order must be in Progress or ToClose".to_string());
    }
    Ok((wo, mo))
}

pub(crate) fn sync_workcenter_workorder_projection(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workcenter_id: u64,
) -> Result<(), String> {
    let wc = ctx
        .db
        .mrp_workcenter()
        .id()
        .find(&workcenter_id)
        .ok_or("Work center not found")?;
    if wc.organization_id != organization_id || wc.company_id != company_id {
        return Err("Work center does not match workorder scope".to_string());
    }

    let rows: Vec<_> = ctx
        .db
        .mrp_workorder()
        .mrp_workorder_by_workcenter()
        .filter(&workcenter_id)
        .collect();
    if rows
        .iter()
        .any(|wo| wo.organization_id != organization_id || wo.company_id != company_id)
    {
        return Err("Work center has cross-scope workorder rows".to_string());
    }

    let mut order_ids: Vec<u64> = rows.iter().map(|wo| wo.id).collect();
    order_ids.sort_unstable();
    let ready = rows
        .iter()
        .filter(|wo| wo.state == WorkorderState::Ready)
        .count() as u32;
    let progress = rows
        .iter()
        .filter(|wo| wo.state == WorkorderState::Progress)
        .count() as u32;
    let pending = rows
        .iter()
        .filter(|wo| wo.state == WorkorderState::Pending)
        .count() as u32;

    ctx.db.mrp_workcenter().id().update(MrpWorkcenter {
        order_ids,
        workorder_count: rows.len() as u32,
        workorder_ready_count: ready,
        workorder_progress_count: progress,
        workorder_pending_count: pending,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..wc
    });
    Ok(())
}

// ============================================================================
// REDUCERS: WORK ORDER
// ============================================================================

/// Create a work order for a manufacturing order
#[reducer]
pub fn create_workorder(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateWorkorderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_workorder", "create")?;
    create_workorder_internal(ctx, organization_id, params, false)
}

pub(super) fn create_workorder_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateWorkorderParams,
    materializing_routing: bool,
) -> Result<(), String> {
    let mo = ctx
        .db
        .mrp_production()
        .id()
        .find(&params.production_id)
        .ok_or("Manufacturing order not found")?;

    if mo.organization_id != organization_id {
        return Err("MO does not belong to this organization".to_string());
    }

    let company_id = mo.company_id;

    if mo.state == MoState::Done || mo.state == MoState::Cancelled {
        return Err("Cannot add workorders to a terminal manufacturing order".to_string());
    }
    if let Some(bom_id) = mo.bom_id {
        let bom =
            require_bom_in_company(ctx, organization_id, company_id, bom_id, "workorder BOM")?;
        if !bom.operation_ids.is_empty() {
            if mo.state != MoState::Draft || !materializing_routing {
                return Err(
                    "BOM routing workorders are generated only by MO confirmation".to_string(),
                );
            }
            if !params
                .operation_id
                .is_some_and(|id| bom.operation_ids.contains(&id))
            {
                return Err(
                    "Workorder operation must belong to the manufacturing order BOM".to_string(),
                );
            }
        }
    }

    validate_positive_duration(params.duration_expected, "duration_expected")?;

    // Validate workcenter belongs to the same company as the MO and is active.
    let wc = require_active_workcenter_in_company(
        ctx,
        organization_id,
        company_id,
        params.workcenter_id,
        "workorder workcenter",
    )?;

    // Validate routing operation if supplied.
    if let Some(op_id) = params.operation_id {
        let operation = require_routing_workcenter_in_company(
            ctx,
            organization_id,
            company_id,
            op_id,
            "workorder operation",
        )?;
        if operation.workcenter_id != params.workcenter_id {
            return Err("Workorder workcenter must match its routing operation".to_string());
        }
        if ctx
            .db
            .mrp_workorder()
            .mrp_workorder_by_production()
            .filter(&mo.id)
            .any(|row| row.operation_id == Some(op_id))
        {
            return Err("Manufacturing order already owns this routing operation".to_string());
        }
    }

    // MFG-005: Validate blocker workorder FK — blocker must exist in the same MO
    if let Some(blocker_id) = params.blocked_by_workorder_id {
        let blocker = ctx
            .db
            .mrp_workorder()
            .id()
            .find(&blocker_id)
            .ok_or_else(|| format!("Blocker workorder {} not found", blocker_id))?;
        if blocker.organization_id != organization_id {
            return Err("Blocker workorder does not belong to this organization".to_string());
        }
        if blocker.production_id != params.production_id {
            return Err(
                "Blocker workorder does not belong to the same manufacturing order".to_string(),
            );
        }
    }

    // Resolve capacity: use supplied value, fall back to validated workcenter capacity.
    let resolved_capacity = params.capacity.unwrap_or(wc.capacity);
    validate_positive_qty(resolved_capacity, "workorder capacity")?;

    let effects =
        ManufacturingEffectSnapshot::capture_with_workcenter(ctx, &mo, Some(params.workcenter_id))?;
    let wo = ctx.db.mrp_workorder().insert(MrpWorkorder {
        id: 0,
        organization_id,
        workcenter_id: params.workcenter_id,
        production_id: params.production_id,
        product_id: mo.product_id,
        product_tracking: mo.product_tracking.clone(),
        worksheet: params.worksheet,
        state: WorkorderState::Pending,
        date_start: None,
        date_finished: None,
        duration_expected: params.duration_expected,
        duration: 0.0,
        duration_percent: 0.0,
        progress: 0.0,
        is_user_working: false,
        time_ids: Vec::new(),
        is_produced: false,
        operation_id: params.operation_id,
        blocked_by_workorder_id: params.blocked_by_workorder_id,
        worksheet_url: params.worksheet_url,
        operation_note: params.operation_note,
        leave_ids: Vec::new(),
        capacity: resolved_capacity,
        production_availability: "none".to_string(),
        quality_check_todo: false,
        quality_check_fail: false,
        quality_state: None,
        quality_alert_count: 0,
        quality_alert_ids: Vec::new(),
        check_ids: Vec::new(),
        component_ids: Vec::new(),
        company_id,
        working_user_ids: Vec::new(),
        last_working_user_id: None,
        is_last_unfinished_wo: false,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    // Update MO with workorder ID
    let mut wo_ids = mo.workorder_ids.clone();
    wo_ids.push(wo.id);
    ctx.db.mrp_production().id().update(MrpProduction {
        workorder_ids: wo_ids,
        is_workorder: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..mo
    });
    sync_workcenter_workorder_projection(ctx, organization_id, company_id, wo.workcenter_id)?;

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_workorder",
            record_id: wo.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "production_id": wo.production_id,
                    "workcenter_id": wo.workcenter_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["production_id".to_string(), "workcenter_id".to_string()],
            metadata: None,
        },
    );

    effects.record(ctx, "erp.create_workorder")?;
    log::info!("Work order created: id={}", wo.id);
    Ok(())
}

/// Start a work order
#[reducer]
pub fn start_workorder(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workorder_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_workorder", "write")?;
    let (wo, _mo) =
        require_workorder_execution_scope(ctx, organization_id, company_id, workorder_id)?;
    require_active_workcenter_in_company(
        ctx,
        organization_id,
        company_id,
        wo.workcenter_id,
        "workorder workcenter",
    )?;
    let effects = ManufacturingEffectSnapshot::capture(ctx, &_mo)?;

    match wo.state {
        WorkorderState::Pending | WorkorderState::Ready => {
            // The singular blocker field is a compatibility projection; routing
            // definitions can declare several prerequisites, all of which must
            // be owned by this MO and Done before the dependent operation starts.
            if let Some(operation_id) = wo.operation_id {
                let operation = require_routing_workcenter_in_company(
                    ctx,
                    organization_id,
                    company_id,
                    operation_id,
                    "workorder operation",
                )?;
                if operation.workcenter_id != wo.workcenter_id {
                    return Err("Workorder routing workcenter relation is inconsistent".to_string());
                }
                for blocker_operation in operation.blocked_by_operation_ids {
                    let rows: Vec<_> = ctx
                        .db
                        .mrp_workorder()
                        .mrp_workorder_by_production()
                        .filter(&wo.production_id)
                        .filter(|row| row.operation_id == Some(blocker_operation))
                        .collect();
                    if rows.len() != 1
                        || rows[0].organization_id != organization_id
                        || rows[0].company_id != company_id
                        || rows[0].state != WorkorderState::Done
                    {
                        return Err(
                            "All routing predecessor workorders must be Done before start"
                                .to_string(),
                        );
                    }
                    require_workorder_parent(ctx, organization_id, company_id, &rows[0])?;
                }
            }
            if let Some(blocker_id) = wo.blocked_by_workorder_id {
                let blocker = ctx
                    .db
                    .mrp_workorder()
                    .id()
                    .find(&blocker_id)
                    .ok_or("Blocker workorder not found")?;
                if blocker.production_id != wo.production_id
                    || blocker.company_id != company_id
                    || blocker.state != WorkorderState::Done
                {
                    return Err("Blocking workorder must be Done before start".to_string());
                }
            }

            let workcenter_id = wo.workcenter_id;
            ctx.db.mrp_workorder().id().update(MrpWorkorder {
                state: WorkorderState::Progress,
                date_start: Some(ctx.timestamp),
                is_user_working: true,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..wo
            });
            sync_workcenter_workorder_projection(ctx, organization_id, company_id, workcenter_id)?;

            write_audit_log_v2(
                ctx,
                organization_id,
                AuditLogParams {
                    company_id: Some(company_id),
                    table_name: "mrp_workorder",
                    record_id: workorder_id,
                    action: "UPDATE",
                    old_values: None,
                    new_values: Some(serde_json::json!({ "state": "progress" }).to_string()),
                    changed_fields: vec!["state".to_string(), "date_start".to_string()],
                    metadata: None,
                },
            );

            effects.record(ctx, "erp.start_workorder")?;
            log::info!("Work order started: id={}", workorder_id);
            Ok(())
        }
        _ => Err("Work order must be Pending or Ready to start".to_string()),
    }
}

/// Finish a work order
#[reducer]
pub fn finish_workorder(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workorder_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_workorder", "write")?;
    let (wo, _mo) =
        require_workorder_execution_scope(ctx, organization_id, company_id, workorder_id)?;
    let effects = ManufacturingEffectSnapshot::capture(ctx, &_mo)?;

    if wo.state != WorkorderState::Progress {
        return Err("Work order must be in Progress state to finish".to_string());
    }

    let linked_checks: Vec<_> = ctx
        .db
        .quality_check()
        .iter()
        .filter(|check| {
            check.organization_id == organization_id
                && check.company_id == company_id
                && check.workorder_id == Some(workorder_id)
        })
        .collect();
    let mut linked_ids: Vec<_> = linked_checks.iter().map(|check| check.id).collect();
    linked_ids.sort_unstable();
    let mut owned_ids = wo.check_ids.clone();
    owned_ids.sort_unstable();
    if linked_ids != owned_ids {
        return Err("Work order quality relation is inconsistent".to_string());
    }
    if linked_checks.iter().any(|check| {
        check.production_id != Some(wo.production_id)
            || check.product_id != Some(wo.product_id)
            || check.status != "completed"
            || check.quality_state != "pass"
            || check.is_failed
    }) || wo.quality_check_todo
        || wo.quality_check_fail
    {
        return Err("Work order requires passing quality checks before finish".to_string());
    }

    let productivity_rows: Vec<_> = ctx
        .db
        .mrp_workcenter_productivity()
        .mrp_productivity_by_workorder()
        .filter(&workorder_id)
        .collect();
    if productivity_rows.iter().any(|row| {
        row.organization_id != organization_id
            || row.company_id != company_id
            || row.workcenter_id != wo.workcenter_id
    }) {
        return Err("Work order has invalid productivity scope".to_string());
    }

    let mut authoritative_ids: Vec<u64> = productivity_rows.iter().map(|row| row.id).collect();
    authoritative_ids.sort_unstable();
    let mut owned_ids = wo.time_ids.clone();
    owned_ids.sort_unstable();
    if authoritative_ids != owned_ids {
        return Err("Work order productivity relation is inconsistent".to_string());
    }

    let duration: f64 = productivity_rows.iter().map(|row| row.duration).sum();
    let duration_percent = if wo.duration_expected > 0.0 {
        (duration / wo.duration_expected * 100.0).min(100.0)
    } else {
        100.0
    };

    for productivity in productivity_rows {
        if productivity.date_end.is_none() {
            ctx.db.mrp_workcenter_productivity().id().update(
                crate::manufacturing::work_centers::MrpWorkcenterProductivity {
                    date_end: Some(ctx.timestamp),
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..productivity
                },
            );
        }
    }

    let workcenter_id = wo.workcenter_id;
    ctx.db.mrp_workorder().id().update(MrpWorkorder {
        state: WorkorderState::Done,
        date_finished: Some(ctx.timestamp),
        duration,
        duration_percent,
        progress: 100.0,
        is_user_working: false,
        is_produced: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..wo
    });
    sync_workcenter_workorder_projection(ctx, organization_id, company_id, workcenter_id)?;

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_workorder",
            record_id: workorder_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "state": "done", "duration": duration }).to_string(),
            ),
            changed_fields: vec![
                "state".to_string(),
                "date_finished".to_string(),
                "duration".to_string(),
                "progress".to_string(),
                "is_produced".to_string(),
            ],
            metadata: None,
        },
    );

    effects.record(ctx, "erp.finish_workorder")?;
    log::info!("Work order finished: id={}", workorder_id);
    Ok(())
}
