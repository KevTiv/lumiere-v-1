use crate::core::reference::convert_uom_quantity;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::stock::{
    create_stock_move_internal, done_stock_move, stock_move, CreateStockMoveParams,
    DoneStockMoveParams, StockMove,
};
use crate::manufacturing::bill_of_materials::{mrp_bom, mrp_bom_byproduct, mrp_bom_line};
use crate::manufacturing::costing::{
    allocate_output_cost, production_cost_inputs, record_production_cost, validate_cost,
};
use crate::manufacturing::effects::ManufacturingEffectSnapshot;
use crate::manufacturing::farm_processing::FarmProcessingInput;
use crate::manufacturing::material_reservation;
use crate::manufacturing::relations::{require_product_for_manufacturing, validate_positive_qty};
use crate::types::{MoState, WorkorderState};
use serde_json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    complete_output_move, finished_move_params, get_production_location, order_state_name,
    place_output_serial, require_mo_in_company, validate_manufacturing_output_lot,
    validate_output_tracking,
};
use super::params::FinishManufacturingTrackingParams;
use super::tables::{mrp_production, mrp_workorder, MrpProduction};

/// Record production output
#[reducer]
pub fn produce_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    qty_producing: f64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    if mo.state != MoState::Progress {
        return Err("Manufacturing order must be in Progress state to record output".to_string());
    }
    if !qty_producing.is_finite() || qty_producing <= 0.0 {
        return Err("Quantity must be a finite number greater than 0".to_string());
    }

    let remaining_qty = (mo.product_qty - mo.qty_produced).max(0.0);
    if remaining_qty <= 1e-9 {
        return Err("Manufacturing order has no remaining quantity to produce".to_string());
    }
    if qty_producing > remaining_qty + 1e-9 {
        return Err(format!(
            "Quantity {} exceeds remaining manufacturing quantity {}",
            qty_producing, remaining_qty
        ));
    }

    let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
    let new_qty_produced = mo.qty_produced + qty_producing;
    let new_state = if (new_qty_produced - mo.product_qty).abs() <= 1e-9 {
        MoState::ToClose
    } else {
        MoState::Progress
    };
    let updated_state = order_state_name(&new_state);

    ctx.db.mrp_production().id().update(MrpProduction {
        qty_producing,
        qty_produced: new_qty_produced,
        state: new_state,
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
            serde_json::json!({
                "qty_producing": mo.qty_producing,
                "qty_produced": mo.qty_produced,
                "state": order_state_name(&mo.state),
            })
            .to_string(),
        ),
        new_values: Some(
            serde_json::json!({
                "qty_producing": qty_producing,
                "qty_produced": new_qty_produced,
                "state": updated_state,
            })
            .to_string(),
        ),
        changed_fields: vec![
            "qty_producing".to_string(),
            "qty_produced".to_string(),
            "state".to_string(),
        ],
        metadata: None,
    });

    effects.record(ctx, "erp.produce_manufacturing_order")?;
    log::info!(
        "Manufacturing order produced: id={}, qty={}",
        mo_id,
        qty_producing
    );
    Ok(())
}

/// Consume materials for a manufacturing order by creating/done-ing stock moves
#[reducer]
pub fn consume_mo_materials(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mut mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    if mo.state != MoState::Progress && mo.state != MoState::ToClose {
        return Err(
            "Manufacturing order must be in Progress or ToClose state to consume materials"
                .to_string(),
        );
    }

    let farm = FarmProcessingInput::for_order(ctx, &mo)?;
    // MFG-004: Idempotency guard — if all raw moves already exist, this is a no-op
    if !mo.move_raw_ids.is_empty() && mo.bom_id.is_some() {
        if let Some(farm) = &farm {
            farm.require_completed_consumption(ctx, &mo)?;
        }
        // Already consumed — avoid creating duplicate stock moves
        return Ok(());
    }

    let old_reservation = mo.reservation_state.clone();
    let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
    let source_location_id = get_production_location(&mo);

    let mut created_move_ids = mo.move_raw_ids.clone();

    if mo.bom_id.is_some() {
        let plan = material_reservation::plan(ctx, &mo, farm.as_ref())?;
        material_reservation::release(ctx, &mut mo, "consumed")?;
        for (seq_idx, line) in plan.lines.iter().enumerate() {
            let required_qty = line.quantity;
            let lot_id = line.lot_id;
            let created_move = create_stock_move_internal(
                ctx,
                organization_id,
                CreateStockMoveParams {
                    company_id: Some(company_id),
                    name: format!("MO {} consume component {}", mo.id, line.product_id),
                    product_id: line.product_id,
                    product_tmpl_id: line.product_tmpl_id,
                    product_uom: line.stock_uom_id,
                    product_uom_qty: required_qty,
                    location_id: source_location_id,
                    location_dest_id: source_location_id,
                    date_expected: ctx.timestamp,
                    move_type: "direct".to_string(),
                    priority: "normal".to_string(),
                    reference: Some(format!("MO/{}", mo.id)),
                    sequence: (seq_idx + 1) as i32,
                    origin: Some(format!("MO {}", mo.id)),
                    note: None,
                    date: Some(ctx.timestamp),
                    date_deadline: None,
                    picking_id: None,
                    picking_type_id: Some(mo.picking_type_id),
                    partner_id: None,
                    product_variant_id: None,
                    group_id: None,
                    rule_id: None,
                    procure_method: "make_to_stock".to_string(),
                    price_unit: line.unit_cost,
                    scrapped: false,
                    to_refund: false,
                    propagate_cancel: true,
                    delay_alert: false,
                    product_packaging_id: None,
                    product_packaging_qty: 0.0,
                    warehouse_id: Some(mo.warehouse_id),
                    production_id: Some(mo.id),
                    raw_material_production_id: Some(mo.id),
                    unbuild_id: None,
                    consume_unbuild_id: None,
                    cost_share: 0.0,
                    is_subcontract: false,
                    purchase_line_id: None,
                    need_release: false,
                    release_ready: false,
                    propagation_cancel: false,
                    has_tracking: lot_id.is_some(),
                    inventory_id: None,
                    sale_line_id: None,
                    lot_id,
                    serial_id: None,
                    package_id: None,
                    result_package_id: None,
                    owner_id: None,
                    package_level_id: None,
                    product_type: None,
                    metadata: Some(line.cost_metadata.clone()),
                },
            )?;
            let move_id = created_move.id;
            let move_row = created_move;
            if move_row.state == "draft" {
                ctx.db.stock_move().id().update(StockMove {
                    state: "assigned".to_string(),
                    is_assigned: true,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..move_row
                });
            }

            done_stock_move(
                ctx,
                organization_id,
                move_id,
                DoneStockMoveParams {
                    company_id: Some(company_id),
                    quantity_done: required_qty,
                },
            )?;

            // Manufacturing raw moves have no picking validation step. The
            // quantity effect is applied below in this reducer, so close the
            // exact move here instead of leaving consumed material "assigned".
            let consumed_move = ctx
                .db
                .stock_move()
                .id()
                .find(&move_id)
                .ok_or("Raw move disappeared before completion")?;
            ctx.db.stock_move().id().update(StockMove {
                state: "done".to_string(),
                is_done: true,
                is_assigned: false,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..consumed_move
            });

            created_move_ids.push(move_id);
        }
        plan.consume_stock(ctx)?;
    } else if mo.reservation_state == "reserved" {
        return Err("Reserved manufacturing order is missing its BOM".into());
    }

    let move_raw_count = created_move_ids.len() as u32;
    let new_reservation = mo.reservation_state.clone();
    ctx.db.mrp_production().id().update(MrpProduction {
        move_raw_count,
        move_raw_ids: created_move_ids,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..mo
    });

    let effects = effects.with_order_audit(AuditLogParams {
        company_id: Some(company_id),
        table_name: "mrp_production",
        record_id: mo_id,
        action: "UPDATE",
        old_values: Some(serde_json::json!({ "move_raw_count": mo.move_raw_count, "reservation_state": old_reservation }).to_string()),
        new_values: Some(serde_json::json!({ "move_raw_count": move_raw_count, "reservation_state": new_reservation }).to_string()),
        changed_fields: vec!["move_raw_ids".to_string(), "move_raw_count".into(), "reservation_state".into()],
        metadata: None,
    });

    effects.record(ctx, "erp.consume_mo_materials")?;
    Ok(())
}

/// Finish a manufacturing order
#[reducer]
pub fn finish_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    finish_manufacturing_order_internal(ctx, organization_id, company_id, mo_id, None)
}

/// Finish with caller-selected, validated lot/serial identity for each output.
#[reducer]
pub fn finish_manufacturing_order_with_tracking(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    params: FinishManufacturingTrackingParams,
) -> Result<(), String> {
    finish_manufacturing_order_internal(ctx, organization_id, company_id, mo_id, Some(params))
}

fn finish_manufacturing_order_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    tracking: Option<FinishManufacturingTrackingParams>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mut mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    if mo.state != MoState::ToClose {
        return Err("Manufacturing order must be in ToClose state to finish".to_string());
    }
    if (mo.qty_produced - mo.product_qty).abs() > 1e-9 {
        return Err(format!(
            "Produced quantity {} must equal planned quantity {} before finish",
            mo.qty_produced, mo.product_qty
        ));
    }
    if !mo.move_finished_ids.is_empty() {
        return Err("Manufacturing order already owns a finished-goods move".to_string());
    }
    if let Some(farm) = FarmProcessingInput::for_order(ctx, &mo)? {
        if tracking.as_ref().and_then(|values| values.lot_id) != Some(farm.output_lot_id()?) {
            return Err("Finish farm processing with the approved exact output lot".into());
        }
        validate_manufacturing_output_lot(
            ctx,
            organization_id,
            company_id,
            mo.product_id,
            farm.output_lot_id()?,
        )?;
        // Both stock sides use the native reducers in the same transaction.
        // A failure while creating outputs rolls back this consumption too.
        if mo.move_raw_ids.is_empty() {
            consume_mo_materials(ctx, organization_id, company_id, mo_id)?;
            mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
        }
        farm.require_completed_consumption(ctx, &mo)?;
    }

    if mo.reservation_state == "reserved" {
        return Err("Consume the reserved components before finishing the order".into());
    }

    let workorders: Vec<_> = ctx
        .db
        .mrp_workorder()
        .mrp_workorder_by_production()
        .filter(&mo.id)
        .collect();
    let mut authoritative_ids: Vec<_> = workorders.iter().map(|wo| wo.id).collect();
    authoritative_ids.sort_unstable();
    let mut owned_ids = mo.workorder_ids.clone();
    owned_ids.sort_unstable();
    if authoritative_ids != owned_ids
        || workorders.iter().any(|wo| {
            wo.organization_id != organization_id
                || wo.company_id != company_id
                || wo.state != WorkorderState::Done
                || wo.quality_check_todo
                || wo.quality_check_fail
        })
    {
        return Err("Manufacturing order has unfinished or quality-blocked workorders".to_string());
    }

    if let Some(bom_id) = mo.bom_id {
        let bom_line_count = ctx
            .db
            .mrp_bom_line()
            .mrp_bom_line_by_bom()
            .filter(&bom_id)
            .count();
        if bom_line_count > 0 && mo.move_raw_ids.is_empty() {
            return Err(
                "Manufacturing materials must be consumed before finishing this order".to_string(),
            );
        }
    }

    for raw_move_id in &mo.move_raw_ids {
        let raw_move = ctx
            .db
            .stock_move()
            .id()
            .find(raw_move_id)
            .ok_or_else(|| format!("Raw material move {} not found", raw_move_id))?;
        if raw_move.organization_id != organization_id
            || raw_move.company_id != company_id
            || raw_move.production_id != Some(mo.id)
            || raw_move.state != "done"
            || !raw_move.is_done
        {
            return Err(format!(
                "Raw material move {} is not a completed effect of this manufacturing order",
                raw_move_id
            ));
        }
    }

    let effects = ManufacturingEffectSnapshot::capture_for_tracking(ctx, &mo, tracking.as_ref())?;
    let close_operation = if tracking.is_some() {
        "erp.finish_manufacturing_order_with_tracking"
    } else {
        "erp.finish_manufacturing_order"
    };
    let cost_inputs = production_cost_inputs(ctx, &mo, &workorders)?;

    let finished_qty = mo.qty_produced;
    let output_product =
        require_product_for_manufacturing(ctx, organization_id, mo.product_id, "Primary output")?;
    if output_product.tracking != mo.product_tracking {
        return Err("Product tracking changed after manufacturing order creation".to_string());
    }
    let primary_lot_id = tracking
        .as_ref()
        .map_or(mo.lot_producing_id, |params| params.lot_id);
    let primary_serial_id = tracking.as_ref().and_then(|params| params.serial_id);
    validate_output_tracking(
        ctx,
        organization_id,
        company_id,
        mo.product_id,
        finished_qty,
        primary_lot_id,
        primary_serial_id,
    )?;
    let mut byproduct_tracking = tracking.map_or_else(Vec::new, |params| params.byproducts);
    let mut attribution_ids: Vec<_> = byproduct_tracking
        .iter()
        .map(|entry| entry.bom_byproduct_id)
        .collect();
    attribution_ids.sort_unstable();
    if attribution_ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("Duplicate byproduct tracking attribution".to_string());
    }
    let mut byproduct_outputs = Vec::new();
    if let Some(bom_id) = mo.bom_id {
        let bom = ctx
            .db
            .mrp_bom()
            .id()
            .find(&bom_id)
            .ok_or("Manufacturing BOM not found")?;
        if bom.organization_id != organization_id || bom.company_id != company_id {
            return Err("Manufacturing BOM does not match MO scope".to_string());
        }
        let rows: Vec<_> = ctx
            .db
            .mrp_bom_byproduct()
            .mrp_bom_byproduct_by_bom()
            .filter(&bom_id)
            .collect();
        let mut row_ids: Vec<_> = rows.iter().map(|row| row.id).collect();
        row_ids.sort_unstable();
        let mut owned_ids = bom.byproduct_ids.clone();
        owned_ids.sort_unstable();
        if row_ids != owned_ids
            || rows
                .iter()
                .any(|row| row.organization_id != organization_id || row.company_id != company_id)
        {
            return Err("BOM byproduct relation is inconsistent".to_string());
        }
        for row in rows {
            let product = require_product_for_manufacturing(
                ctx,
                organization_id,
                row.product_id,
                "BOM byproduct",
            )?;
            if product.currency_id != cost_inputs.currency_id {
                return Err("byproduct valuation currency must match company".to_string());
            }
            let normalized_mo_qty = convert_uom_quantity(
                ctx,
                organization_id,
                mo.product_uom_id,
                bom.product_uom_id,
                mo.product_qty,
                Some(mo.product_id),
            )?;
            validate_positive_qty(bom.product_qty, "BOM base quantity")?;
            let defined_quantity = row.product_qty * (normalized_mo_qty / bom.product_qty);
            let quantity = convert_uom_quantity(
                ctx,
                organization_id,
                row.product_uom_id,
                product.uom_id,
                defined_quantity,
                Some(product.id),
            )?;
            validate_positive_qty(quantity, "byproduct output quantity")?;
            let attribution = byproduct_tracking
                .iter()
                .position(|entry| entry.bom_byproduct_id == row.id)
                .map(|index| byproduct_tracking.remove(index));
            let lot_id = attribution.as_ref().and_then(|entry| entry.lot_id);
            let serial_id = attribution.as_ref().and_then(|entry| entry.serial_id);
            validate_output_tracking(
                ctx,
                organization_id,
                company_id,
                product.id,
                quantity,
                lot_id,
                serial_id,
            )?;
            byproduct_outputs.push((row, product, quantity, lot_id, serial_id));
        }
    }
    if !byproduct_tracking.is_empty() {
        return Err(
            "Tracking attribution references a byproduct outside the manufacturing BOM".to_string(),
        );
    }
    let mut serial_ids: Vec<_> = byproduct_outputs
        .iter()
        .filter_map(|(_, _, _, _, serial_id)| *serial_id)
        .collect();
    serial_ids.extend(primary_serial_id);
    serial_ids.sort_unstable();
    if serial_ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("A serial cannot identify multiple manufacturing outputs".to_string());
    }

    let shares: Vec<_> = byproduct_outputs
        .iter()
        .map(|(row, _, _, _, _)| row.cost_share)
        .collect();
    let (primary_value, byproduct_values) = allocate_output_cost(cost_inputs.total_value, &shares)?;
    let primary_product = require_product_for_manufacturing(
        ctx,
        organization_id,
        mo.product_id,
        "manufactured output",
    )?;
    if primary_product.currency_id != cost_inputs.currency_id {
        return Err("primary output valuation currency must match company".to_string());
    }
    let primary_unit_cost = primary_value / finished_qty;
    validate_cost(primary_unit_cost, "primary output allocated unit cost")?;
    let primary_stock_quantity = convert_uom_quantity(
        ctx,
        organization_id,
        mo.product_uom_id,
        primary_product.uom_id,
        finished_qty,
        Some(primary_product.id),
    )?;
    let primary_inventory_value =
        if crate::inventory::costing::normalize_cost_method(&primary_product.cost_method)
            == "standard"
        {
            primary_product.standard_price * primary_stock_quantity
        } else {
            primary_value
        };
    let primary_metadata = serde_json::json!({"manufacturing_output_cost": {
        "currency_id": cost_inputs.currency_id, "allocated_value": primary_value,
        "inventory_value": primary_inventory_value,
        "material_value": cost_inputs.material_value, "workcenter_value": cost_inputs.workcenter_value,
    }}).to_string();
    let finished_move_id = complete_output_move(
        ctx,
        organization_id,
        company_id,
        CreateStockMoveParams {
            price_unit: primary_unit_cost,
            cost_share: 100.0 - shares.iter().sum::<f64>(),
            metadata: Some(primary_metadata),
            lot_id: primary_lot_id,
            serial_id: primary_serial_id,
            has_tracking: mo.product_tracking != "none",
            ..finished_move_params(ctx, &mo, finished_qty)
        },
        finished_qty,
    )?;
    let mut finished_ids = vec![finished_move_id];
    place_output_serial(ctx, primary_serial_id, mo.location_dest_id)?;
    for ((row, product, quantity, lot_id, serial_id), allocated_value) in
        byproduct_outputs.into_iter().zip(byproduct_values)
    {
        let allocated_unit_cost = allocated_value / quantity;
        validate_cost(allocated_unit_cost, "byproduct allocated unit cost")?;
        let inventory_unit_cost =
            if crate::inventory::costing::normalize_cost_method(&product.cost_method) == "standard"
            {
                product.standard_price
            } else {
                allocated_unit_cost
            };
        let move_id = complete_output_move(
            ctx,
            organization_id,
            company_id,
            CreateStockMoveParams {
                name: format!("MO {} byproduct {}", mo.id, row.product_id),
                product_id: row.product_id,
                product_tmpl_id: row.product_tmpl_id,
                product_uom: product.uom_id,
                product_uom_qty: quantity,
                reference: Some(format!("MO/{}/BYPRODUCT/{}", mo.id, row.id)),
                sequence: row.sequence as i32,
                cost_share: row.cost_share,
                price_unit: allocated_unit_cost,
                has_tracking: product.tracking != "none",
                lot_id,
                serial_id,
                product_type: Some(product.type_.clone()),
                metadata: Some(
                    serde_json::json!({"bom_byproduct_id": row.id, "manufacturing_output_cost": {
                        "currency_id": cost_inputs.currency_id, "allocated_value": allocated_value,
                        "inventory_value": inventory_unit_cost * quantity,
                    }})
                    .to_string(),
                ),
                ..finished_move_params(ctx, &mo, quantity)
            },
            quantity,
        )?;
        finished_ids.push(move_id);
        place_output_serial(ctx, serial_id, mo.location_dest_id)?;
    }
    record_production_cost(ctx, &mo, cost_inputs, &finished_ids)?;
    ctx.db.mrp_production().id().update(MrpProduction {
        state: MoState::Done,
        lot_producing_id: primary_lot_id,
        lot_producing_count: u32::from(primary_lot_id.is_some()),
        date_finished: Some(ctx.timestamp),
        move_finished_count: finished_ids.len() as u32,
        move_finished_ids: finished_ids,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..mo
    });

    let effects = effects.with_order_audit(AuditLogParams {
        company_id: Some(company_id),
        table_name: "mrp_production",
        record_id: mo_id,
        action: "UPDATE",
        old_values: Some(serde_json::json!({ "state": "to_close" }).to_string()),
        new_values: Some(serde_json::json!({ "state": "done" }).to_string()),
        changed_fields: vec![
            "state".to_string(),
            "date_finished".to_string(),
            "move_finished_ids".to_string(),
        ],
        metadata: None,
    });

    effects.record(ctx, close_operation)?;
    log::info!("Manufacturing order finished: id={}", mo_id);
    Ok(())
}
