use crate::core::business_changes::write_business_audit;
use crate::core::organization::company_id_from_scope;
use crate::core::reference::convert_uom_quantity;
use crate::helpers::{check_permission, AuditLogParams};
use crate::manufacturing::bill_of_materials::ordered_bom_operations;
use crate::manufacturing::effects::{record_created_order, ManufacturingEffectSnapshot};
use crate::manufacturing::farm_processing::FarmProcessingInput;
use crate::manufacturing::material_reservation;
use crate::manufacturing::relations::{
    require_active_workcenter_in_company, require_bom_in_company,
    require_location_for_manufacturing, require_product_for_manufacturing,
    require_routing_workcenter_in_company, require_warehouse_for_manufacturing,
    validate_positive_duration, validate_positive_qty,
};
use crate::types::{ConsumptionMode, MoState};
use serde_json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{order_state_name, require_mo_in_company};
use super::params::{
    CreateMrpProductionParams, CreateWorkorderParams, UpdateManufacturingOrderParams,
};
use super::tables::{mrp_production, mrp_workorder, MrpProduction};
use super::workorders::create_workorder_internal;

// ============================================================================
// REDUCERS: MANUFACTURING ORDER
// ============================================================================

/// Create a new Manufacturing Order
#[reducer]
pub fn create_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateMrpProductionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "create")?;

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    // Validate consumption mode. The optional API field must default to a value
    // accepted by `ConsumptionMode`; `use_created` is not a supported mode.
    let consumption_str = params
        .consumption
        .clone()
        .unwrap_or_else(|| "flexible".to_string());
    ConsumptionMode::from_str(&consumption_str)?;

    validate_positive_qty(params.product_qty, "product_qty")?;

    // Validate and derive product fields — product_tmpl_id and product_tracking
    // come from the loaded product row, never from caller input.
    let product =
        require_product_for_manufacturing(ctx, organization_id, params.product_id, "MO product")?;

    require_warehouse_for_manufacturing(
        ctx,
        organization_id,
        company_id,
        params.warehouse_id,
        "MO warehouse",
    )?;

    // Validate optional BOM: must belong to same company and reference same product.
    if let Some(bom_id) = params.bom_id {
        let bom = require_bom_in_company(ctx, organization_id, company_id, bom_id, "MO BOM")?;
        if bom.product_id != params.product_id {
            return Err(
                "MO BOM product does not match the manufacturing order product".to_string(),
            );
        }
    }

    // MFG-001: Validate location FKs
    require_location_for_manufacturing(
        ctx,
        organization_id,
        params.location_src_id,
        "MO source location",
    )?;
    require_location_for_manufacturing(
        ctx,
        organization_id,
        params.location_dest_id,
        "MO destination location",
    )?;

    // MFG-003: Validate optional routing_id (MrpRoutingWorkcenter row)
    if let Some(routing_id) = params.routing_id {
        require_routing_workcenter_in_company(
            ctx,
            organization_id,
            company_id,
            routing_id,
            "MO routing",
        )?;
    }

    let mo = ctx.db.mrp_production().insert(MrpProduction {
        id: 0,
        organization_id,
        origin: params.origin,
        product_id: params.product_id,
        product_tmpl_id: product.id,
        product_qty: params.product_qty,
        product_uom_id: params.product_uom_id,
        product_uom_qty: params.product_qty,
        product_tracking: product.tracking.clone(),
        lot_producing_id: None,
        lot_producing_count: 0,
        qty_producing: 0.0,
        qty_produced: 0.0,
        product_uom_qty_producing: 0.0,
        company_id,
        state: MoState::Draft,
        availability: "none".to_string(),
        date_planned_start: params.date_planned_start,
        date_planned_finished: params.date_planned_finished,
        date_deadline: params.date_deadline,
        date_start: None,
        date_finished: None,
        bom_id: params.bom_id,
        routing_id: params.routing_id,
        location_src_id: params.location_src_id,
        location_dest_id: params.location_dest_id,
        location_finished_id: params.location_dest_id,
        warehouse_id: params.warehouse_id,
        picking_type_id: params.picking_type_id,
        proc_group_id: params.proc_group_id,
        move_raw_ids: Vec::new(),
        move_finished_ids: Vec::new(),
        finished_move_line_ids: Vec::new(),
        workorder_ids: Vec::new(),
        is_planned: false,
        is_locked: false,
        is_delayed: false,
        delay_alert_date: None,
        procurement_group_id: params.procurement_group_id,
        reservation_state: "none".to_string(),
        user_id: params.responsible_user_id.unwrap_or_else(|| ctx.sender()),
        activity_user_id: None,
        activity_date_deadline: None,
        activity_state: None,
        activity_type_id: None,
        activity_summary: None,
        delay_alert: false,
        message_follower_ids: Vec::new(),
        activity_ids: Vec::new(),
        message_ids: Vec::new(),
        is_workorder: false,
        mo_count: 0,
        move_raw_count: 0,
        move_finished_count: 0,
        check_to_done: false,
        unreserve_visible: false,
        post_visible: false,
        consumption: consumption_str,
        picking_ids: Vec::new(),
        delivery_count: 0,
        confirm_cancel_backorder: false,
        components_availability: "".to_string(),
        components_availability_state: "none".to_string(),
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    let audit = AuditLogParams {
        company_id: Some(company_id),
        table_name: "mrp_production",
        record_id: mo.id,
        action: "CREATE",
        old_values: None,
        new_values: Some(
            serde_json::json!({ "product_id": mo.product_id, "product_qty": mo.product_qty })
                .to_string(),
        ),
        changed_fields: vec!["product_id".to_string(), "product_qty".to_string()],
        metadata: None,
    };

    record_created_order(ctx, &mo, audit)?;
    log::info!("Manufacturing order created: id={}", mo.id);
    Ok(())
}

/// Update a Draft manufacturing order (quantity, planned dates, deadline, origin, metadata).
#[reducer]
pub fn update_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    params: UpdateManufacturingOrderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    if mo.state != MoState::Draft {
        return Err("Manufacturing order must be in Draft state to update".to_string());
    }

    if let Some(qty) = params.product_qty {
        validate_positive_qty(qty, "product_qty")?;
    }

    let date_planned_start = params.date_planned_start.unwrap_or(mo.date_planned_start);
    let date_planned_finished = params
        .date_planned_finished
        .unwrap_or(mo.date_planned_finished);
    if date_planned_finished < date_planned_start {
        return Err("date_planned_finished must not be before date_planned_start".to_string());
    }

    let product_qty = params.product_qty.unwrap_or(mo.product_qty);
    let date_deadline = match params.date_deadline {
        None => mo.date_deadline,
        Some(v) => v,
    };
    let origin = match params.origin {
        None => mo.origin.clone(),
        Some(v) => v,
    };
    let metadata = match params.metadata {
        None => mo.metadata.clone(),
        Some(v) => v,
    };

    let old_values = serde_json::json!({
        "product_qty": mo.product_qty,
        "origin": mo.origin,
        "metadata": mo.metadata,
    })
    .to_string();
    let new_values = serde_json::json!({
        "product_qty": product_qty,
        "origin": origin,
        "metadata": metadata,
    })
    .to_string();

    ctx.db.mrp_production().id().update(MrpProduction {
        product_qty,
        product_uom_qty: product_qty,
        date_planned_start,
        date_planned_finished,
        date_deadline,
        origin,
        metadata,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..mo
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_manufacturing_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_production",
            record_id: mo_id,
            action: "UPDATE",
            old_values: Some(old_values),
            new_values: Some(new_values),
            changed_fields: vec![
                "product_qty".to_string(),
                "date_planned_start".to_string(),
                "date_planned_finished".to_string(),
                "date_deadline".to_string(),
                "origin".to_string(),
                "metadata".to_string(),
            ],
            metadata: None,
        },
    )?;

    log::info!("Manufacturing order updated: id={}", mo_id);
    Ok(())
}

/// Confirm a manufacturing order (Draft -> Confirmed)
#[reducer]
pub fn confirm_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    match mo.state {
        MoState::Draft => {
            let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
            // Materialize the immutable BOM routing before confirmation. Never
            // merge manual rows into a generated routing or silently duplicate it.
            if let Some(bom_id) = mo.bom_id {
                let bom =
                    require_bom_in_company(ctx, organization_id, company_id, bom_id, "MO BOM")?;
                let operations = ordered_bom_operations(ctx, &bom, &bom.operation_ids)?;
                if !operations.is_empty() {
                    check_permission(ctx, organization_id, "mrp_workorder", "create")?;
                    if !mo.workorder_ids.is_empty()
                        || ctx
                            .db
                            .mrp_workorder()
                            .mrp_workorder_by_production()
                            .filter(&mo_id)
                            .next()
                            .is_some()
                    {
                        return Err(
                            "Routed MO must have no workorders before confirmation".to_string()
                        );
                    }
                    // Validate all numeric inputs before the first insert.
                    let mut planned = Vec::with_capacity(operations.len());
                    let routing_qty = convert_uom_quantity(
                        ctx,
                        organization_id,
                        mo.product_uom_id,
                        bom.product_uom_id,
                        mo.product_qty,
                        Some(mo.product_id),
                    )?;
                    validate_positive_qty(bom.product_qty, "routing BOM quantity")?;
                    validate_positive_qty(routing_qty, "routing product quantity")?;
                    for operation in operations {
                        let center = require_active_workcenter_in_company(
                            ctx,
                            organization_id,
                            company_id,
                            operation.workcenter_id,
                            "routing workcenter",
                        )?;
                        validate_positive_qty(center.capacity, "routing capacity")?;
                        validate_positive_qty(center.time_efficiency, "routing time efficiency")?;
                        let cycle = if operation.time_mode == "manual" {
                            operation.time_cycle_manual
                        } else {
                            operation.time_cycle
                        };
                        let duration = (routing_qty / bom.product_qty / center.capacity).ceil()
                            * cycle
                            * 100.0
                            / center.time_efficiency;
                        validate_positive_duration(duration, "routing expected duration")?;
                        planned.push((operation, duration));
                    }
                    let mut operation_workorders = std::collections::HashMap::new();
                    for (operation, duration) in planned {
                        let blocker = operation
                            .blocked_by_operation_ids
                            .last()
                            .and_then(|id| operation_workorders.get(id))
                            .copied();
                        create_workorder_internal(
                            ctx,
                            organization_id,
                            CreateWorkorderParams {
                                workcenter_id: operation.workcenter_id,
                                production_id: mo_id,
                                duration_expected: duration,
                                name: operation.name.clone(),
                                sequence: operation.sequence,
                                capacity: None,
                                worksheet: operation.worksheet.clone(),
                                worksheet_url: operation.worksheet_url.clone(),
                                operation_note: None,
                                operation_id: Some(operation.id),
                                blocked_by_workorder_id: blocker,
                                metadata: None,
                            },
                            true,
                        )?;
                        let row = ctx
                            .db
                            .mrp_workorder()
                            .mrp_workorder_by_production()
                            .filter(&mo_id)
                            .find(|row| row.operation_id == Some(operation.id))
                            .ok_or("Generated workorder missing")?;
                        operation_workorders.insert(operation.id, row.id);
                    }
                }
            }
            // Workorder insertion updated ownership: do not overwrite it with
            // the original Draft row when transitioning the parent.
            let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
            // MFG-005: Validate all workorder blocker FKs before confirming
            let workorders: Vec<_> = ctx
                .db
                .mrp_workorder()
                .mrp_workorder_by_production()
                .filter(&mo_id)
                .collect();
            let wo_ids: std::collections::HashSet<u64> =
                workorders.iter().map(|wo| wo.id).collect();
            for wo in &workorders {
                if let Some(blocker_id) = wo.blocked_by_workorder_id {
                    if !wo_ids.contains(&blocker_id) {
                        return Err(format!(
                            "Workorder {} references blocker {} which does not belong to this MO",
                            wo.id, blocker_id
                        ));
                    }
                }
            }

            ctx.db.mrp_production().id().update(MrpProduction {
                state: MoState::Confirmed,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mo
            });

            let effects = effects.with_order_audit(AuditLogParams {
                company_id: Some(company_id),
                table_name: "mrp_production",
                record_id: mo_id,
                action: "UPDATE",
                old_values: Some(serde_json::json!({ "state": "draft" }).to_string()),
                new_values: Some(serde_json::json!({ "state": "confirmed" }).to_string()),
                changed_fields: vec!["state".to_string()],
                metadata: None,
            });

            effects.record(ctx, "erp.confirm_manufacturing_order")?;
            log::info!("Manufacturing order confirmed: id={}", mo_id);
            Ok(())
        }
        _ => Err("Manufacturing order must be in Draft state to confirm".to_string()),
    }
}

/// Atomically check and reserve the complete BOM. Retries verify the original allocation.
#[reducer]
pub fn check_mo_availability(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    check_permission(ctx, organization_id, "stock_quant", "write")?;
    let mut mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if !matches!(
        mo.state,
        MoState::Confirmed | MoState::Planned | MoState::Progress | MoState::ToClose
    ) || !mo.move_raw_ids.is_empty()
        || mo.move_raw_count != 0
    {
        return Err("Only open, confirmed orders without raw moves can reserve materials".into());
    }
    let farm = FarmProcessingInput::for_order(ctx, &mo)?;
    let plan = material_reservation::plan(ctx, &mo, farm.as_ref())?;
    if mo.reservation_state == "reserved" {
        return Ok(());
    }

    let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
    plan.reserve(ctx, &mut mo)?;
    mo.write_uid = ctx.sender();
    mo.write_date = ctx.timestamp;
    ctx.db.mrp_production().id().update(mo);
    effects
        .with_order_audit(AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_production",
            record_id: mo_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({"reservation_state": "none"}).to_string()),
            new_values: Some(serde_json::json!({"reservation_state": "reserved"}).to_string()),
            changed_fields: vec![
                "reservation_state".into(),
                "availability".into(),
                "components_availability".into(),
                "components_availability_state".into(),
            ],
            metadata: None,
        })
        .record(ctx, "erp.check_mo_availability")
}

/// Start production (mark as in progress)
#[reducer]
pub fn start_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    match mo.state {
        MoState::Confirmed | MoState::Planned => {
            let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
            ctx.db.mrp_production().id().update(MrpProduction {
                state: MoState::Progress,
                date_start: Some(ctx.timestamp),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mo
            });

            let effects = effects.with_order_audit(AuditLogParams {
                company_id: Some(company_id),
                table_name: "mrp_production",
                record_id: mo_id,
                action: "UPDATE",
                old_values: Some(
                    serde_json::json!({ "state": order_state_name(&mo.state) }).to_string(),
                ),
                new_values: Some(serde_json::json!({ "state": "progress" }).to_string()),
                changed_fields: vec!["state".to_string(), "date_start".to_string()],
                metadata: None,
            });

            effects.record(ctx, "erp.start_manufacturing_order")?;
            log::info!("Manufacturing order started: id={}", mo_id);
            Ok(())
        }
        _ => Err("Manufacturing order must be Confirmed or Planned to start".to_string()),
    }
}

#[reducer]
pub fn cancel_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mut mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    match mo.state {
        MoState::Done => Err("Cannot cancel a completed manufacturing order".to_string()),
        MoState::Cancelled => Ok(()),
        _ => {
            let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
            let previous = serde_json::json!({
                "state": order_state_name(&mo.state), "reservation_state": mo.reservation_state
            });
            material_reservation::release(ctx, &mut mo, "released")?;
            let next = serde_json::json!({
                "state": "cancelled", "reservation_state": mo.reservation_state
            });
            ctx.db.mrp_production().id().update(MrpProduction {
                state: MoState::Cancelled,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mo
            });

            effects
                .with_order_audit(AuditLogParams {
                    company_id: Some(company_id),
                    table_name: "mrp_production",
                    record_id: mo_id,
                    action: "UPDATE",
                    old_values: Some(previous.to_string()),
                    new_values: Some(next.to_string()),
                    changed_fields: vec!["state".into(), "reservation_state".into()],
                    metadata: None,
                })
                .record(ctx, "erp.cancel_manufacturing_order")?;

            log::info!("Manufacturing order cancelled: id={}", mo_id);
            Ok(())
        }
    }
}
