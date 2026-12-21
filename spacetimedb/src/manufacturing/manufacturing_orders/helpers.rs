use crate::core::organization::require_company_in_organization;
use crate::core::reference::convert_uom_quantity;
use crate::inventory::stock::{
    create_stock_move_internal, done_stock_move, ensure_lot_for_product, ensure_serial_usable,
    stock_move, stock_quant, CreateStockMoveParams, DoneStockMoveParams, StockMove,
};
use crate::inventory::tracking::{
    stock_production_lot, stock_production_serial, StockProductionSerial,
};
use crate::manufacturing::costing::validate_cost;
use crate::manufacturing::relations::{require_product_for_manufacturing, validate_positive_qty};
use crate::types::MoState;
use spacetimedb::{ReducerContext, Table};

use super::tables::{mrp_production, MrpProduction};

// ── Reducers ─────────────────────────────────────────────────────────────────

// ============================================================================
// INTERNAL HELPERS
// ============================================================================

pub(super) fn order_state_name(state: &MoState) -> &'static str {
    match state {
        MoState::Draft => "draft",
        MoState::Confirmed => "confirmed",
        MoState::Planned => "planned",
        MoState::Progress => "progress",
        MoState::ToClose => "to_close",
        MoState::Done => "done",
        MoState::Cancelled => "cancelled",
    }
}

pub(super) fn get_production_location(mo: &MrpProduction) -> u64 {
    mo.location_src_id
}

fn get_stock_location(mo: &MrpProduction) -> u64 {
    mo.location_dest_id
}

pub(super) fn finished_move_params(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    qty: f64,
) -> CreateStockMoveParams {
    CreateStockMoveParams {
        company_id: Some(mo.company_id),
        name: format!("MO {} finished product {}", mo.id, mo.product_id),
        product_id: mo.product_id,
        product_tmpl_id: mo.product_tmpl_id,
        product_uom: mo.product_uom_id,
        product_uom_qty: qty,
        location_id: mo.location_src_id,
        location_dest_id: get_stock_location(mo),
        date_expected: ctx.timestamp,
        move_type: "direct".to_string(),
        priority: "normal".to_string(),
        reference: Some(format!("MO/{}", mo.id)),
        sequence: 1,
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
        price_unit: 0.0,
        scrapped: false,
        to_refund: false,
        propagate_cancel: true,
        delay_alert: false,
        product_packaging_id: None,
        product_packaging_qty: 0.0,
        warehouse_id: Some(mo.warehouse_id),
        production_id: Some(mo.id),
        raw_material_production_id: None,
        unbuild_id: None,
        consume_unbuild_id: None,
        cost_share: 0.0,
        is_subcontract: false,
        purchase_line_id: None,
        need_release: false,
        release_ready: false,
        propagation_cancel: false,
        has_tracking: false,
        inventory_id: None,
        sale_line_id: None,
        lot_id: mo.lot_producing_id,
        serial_id: None,
        package_id: None,
        result_package_id: None,
        owner_id: None,
        package_level_id: None,
        product_type: None,
        metadata: None,
    }
}

pub(super) fn complete_output_move(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateStockMoveParams,
    quantity: f64,
) -> Result<u64, String> {
    let product_id = params.product_id;
    let destination_id = params.location_dest_id;
    let lot_id = params.lot_id;
    let product =
        require_product_for_manufacturing(ctx, organization_id, product_id, "manufactured output")?;
    let method = crate::inventory::costing::normalize_cost_method(&product.cost_method);
    let stock_quantity = convert_uom_quantity(
        ctx,
        organization_id,
        params.product_uom,
        product.uom_id,
        quantity,
        Some(product_id),
    )?;
    validate_positive_qty(stock_quantity, "output stock quantity")?;
    // A zero allocated cost is a real cost, not the inventory receipt fallback to standard.
    let unit_cost = if method == "standard" {
        product.standard_price
    } else {
        params.price_unit * quantity / stock_quantity
    };
    validate_cost(unit_cost, "output inventory unit cost")?;
    validate_cost(stock_quantity * unit_cost, "output inventory value")?;
    let destination_quants: Vec<_> = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|quant| {
            quant.organization_id == organization_id
                && quant.company_id == company_id
                && quant.location_id == destination_id
                && quant.owner_id.is_none()
                && quant.lot_id == lot_id
        })
        .collect();
    if destination_quants
        .iter()
        .any(|quant| quant.package_id.is_some())
        || ((method == "standard" || method == "average") && destination_quants.len() > 1)
    {
        return Err("manufacturing output quant identity is ambiguous or packaged".to_string());
    }
    for quant in &destination_quants {
        validate_cost(quant.quantity, "existing output stock quantity")?;
        validate_cost(quant.cost, "existing output quant unit cost")?;
        validate_cost(quant.value, "existing output quant value")?;
        validate_cost(
            quant.quantity + stock_quantity,
            "resulting output quant quantity",
        )?;
        validate_cost(
            quant.value + stock_quantity * unit_cost,
            "resulting output quant value",
        )?;
        if (quant.value - quant.quantity * quant.cost).abs() > 1e-9 * quant.value.max(1.0) {
            return Err("existing output quant value is inconsistent".to_string());
        }
        if method == "standard" && !crate::inventory::costing::costs_match(quant.cost, unit_cost) {
            return Err(
                "output standard cost changed; revalue existing stock before manufacturing close"
                    .to_string(),
            );
        }
    }
    let created = create_stock_move_internal(ctx, organization_id, params)?;
    let move_id = created.id;
    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..created
    });
    done_stock_move(
        ctx,
        organization_id,
        move_id,
        DoneStockMoveParams {
            company_id: Some(company_id),
            quantity_done: quantity,
        },
    )?;
    let completed = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("Output move disappeared")?;
    ctx.db.stock_move().id().update(StockMove {
        state: "done".to_string(),
        is_done: true,
        is_assigned: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..completed
    });
    crate::inventory::stock::increase_quant_at_location_owned(
        ctx,
        organization_id,
        company_id,
        product_id,
        destination_id,
        stock_quantity,
        unit_cost,
        None,
        lot_id,
        &method,
    )?;
    Ok(move_id)
}

pub(super) fn require_mo_in_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<MrpProduction, String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let mo = ctx
        .db
        .mrp_production()
        .id()
        .find(&mo_id)
        .ok_or("Manufacturing order not found")?;
    if mo.organization_id != organization_id {
        return Err("MO does not belong to this organization".to_string());
    }
    if mo.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    Ok(mo)
}

pub(super) fn validate_output_tracking(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    quantity: f64,
    lot_id: Option<u64>,
    serial_id: Option<u64>,
) -> Result<(), String> {
    let product = require_product_for_manufacturing(ctx, organization_id, product_id, "Output")?;
    match product.tracking.as_str() {
        "none" if lot_id.is_none() && serial_id.is_none() => Ok(()),
        "lot" if serial_id.is_none() => {
            let lot_id = lot_id.ok_or("Lot-tracked output requires an explicit lot")?;
            validate_manufacturing_output_lot(ctx, organization_id, company_id, product_id, lot_id)
        }
        "serial" => {
            if (quantity - 1.0).abs() > 1e-9 {
                return Err("Serial output requires exactly one unit per output move".to_string());
            }
            let serial_id = serial_id.ok_or("Serial output requires an explicit serial")?;
            let serial = ctx
                .db
                .stock_production_serial()
                .id()
                .find(&serial_id)
                .ok_or("Output serial not found")?;
            ensure_serial_usable(ctx, organization_id, company_id, product_id, &serial)?;
            if serial.lot_id != lot_id
                || serial.product_variant_id.is_some()
                || serial.package_id.is_some()
                || serial.owner_id.is_some()
                || serial.state != "free"
                || serial.is_scrap
                || serial.location_id.is_some()
            {
                return Err(
                    "Output serial must be new, free and match the exact stock identity"
                        .to_string(),
                );
            }
            if let Some(lot_id) = lot_id {
                validate_manufacturing_output_lot(
                    ctx,
                    organization_id,
                    company_id,
                    product_id,
                    lot_id,
                )?;
            }
            if ctx
                .db
                .stock_move()
                .iter()
                .any(|mv| mv.serial_id == Some(serial_id) && mv.is_done)
            {
                return Err("Output serial already has a completed stock effect".to_string());
            }
            Ok(())
        }
        _ => Err("Output tracking attributes do not match product tracking".to_string()),
    }
}

pub(super) fn validate_manufacturing_output_lot(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: u64,
) -> Result<(), String> {
    ensure_lot_for_product(ctx, organization_id, company_id, product_id, lot_id)?;
    let lot = ctx
        .db
        .stock_production_lot()
        .id()
        .find(&lot_id)
        .ok_or("Output lot disappeared")?;
    if lot.product_variant_id.is_some()
        || lot.package_id.is_some()
        || lot.owner_id.is_some()
        || lot.is_scrap
    {
        return Err(
            "Output lot must match an unpackaged, unowned, unscrapped product identity".to_string(),
        );
    }
    Ok(())
}

pub(super) fn place_output_serial(
    ctx: &ReducerContext,
    serial_id: Option<u64>,
    location_id: u64,
) -> Result<(), String> {
    if let Some(serial_id) = serial_id {
        let serial = ctx
            .db
            .stock_production_serial()
            .id()
            .find(&serial_id)
            .ok_or("Output serial disappeared")?;
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                location_id: Some(location_id),
                product_qty: 1.0,
                write_date: ctx.timestamp,
                ..serial
            });
    }
    Ok(())
}
