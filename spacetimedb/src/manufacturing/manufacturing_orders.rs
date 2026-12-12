/// Manufacturing Orders Module — Production orders and work orders
///
/// # Tables
/// | Table | Description |
/// |-------|-------------|
/// | **MrpProduction** | Manufacturing orders |
/// | **MrpWorkorder** | Work order operations |
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company_id_from_scope, require_company_in_organization};
use crate::core::reference::convert_uom_quantity;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::inventory::product::product;
use crate::inventory::quality::quality_check;
use crate::inventory::stock::{
    create_stock_move_internal, done_stock_move, ensure_lot_for_product, ensure_serial_usable,
    move_stock_quant, stock_move, stock_quant, CreateStockMoveParams, DoneStockMoveParams,
    MoveStockQuantParams, StockMove, StockQuant,
};
use crate::inventory::tracking::{
    stock_production_lot, stock_production_serial, StockProductionSerial,
};
use crate::manufacturing::bill_of_materials::{
    mrp_bom, mrp_bom_byproduct, mrp_bom_line, ordered_bom_operations,
};
use crate::manufacturing::costing::{
    allocate_output_cost, material_cost_snapshot, production_cost_inputs, record_production_cost,
    validate_cost,
};
use crate::manufacturing::effects::{record_created_order, ManufacturingEffectSnapshot};
use crate::manufacturing::farm_processing::FarmProcessingInput;
use crate::manufacturing::relations::{
    require_active_workcenter_in_company, require_bom_in_company,
    require_location_for_manufacturing, require_product_for_manufacturing,
    require_routing_workcenter_in_company, require_warehouse_for_manufacturing,
    validate_positive_duration, validate_positive_qty,
};
use crate::manufacturing::work_centers::{
    mrp_workcenter, mrp_workcenter_productivity, MrpWorkcenter,
};
use crate::types::{ConsumptionMode, MoState, WorkorderState};
use serde_json;

// ============================================================================
// MANUFACTURING ORDER TABLES
// ============================================================================

/// Manufacturing Order — Production order for manufacturing products
#[derive(Clone)]
#[spacetimedb::table(
    accessor = mrp_production,
    public,
    index(accessor = mrp_production_by_org, btree(columns = [organization_id])),
    index(accessor = mrp_production_by_product, btree(columns = [product_id])),
    index(accessor = mrp_production_by_company, btree(columns = [company_id])),
    index(accessor = mrp_production_by_state, btree(columns = [state]))
)]
pub struct MrpProduction {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub origin: Option<String>,
    pub product_id: u64,
    pub product_tmpl_id: u64,
    pub product_qty: f64,
    pub product_uom_id: u64,
    pub product_uom_qty: f64,
    pub product_tracking: String,
    pub lot_producing_id: Option<u64>,
    pub lot_producing_count: u32,
    pub qty_producing: f64,
    pub qty_produced: f64,
    pub product_uom_qty_producing: f64,
    pub company_id: u64,
    pub state: MoState,
    pub availability: String,
    pub date_planned_start: Timestamp,
    pub date_planned_finished: Timestamp,
    pub date_deadline: Option<Timestamp>,
    pub date_start: Option<Timestamp>,
    pub date_finished: Option<Timestamp>,
    pub bom_id: Option<u64>,
    pub routing_id: Option<u64>,
    pub location_src_id: u64,
    pub location_dest_id: u64,
    pub location_finished_id: u64,
    pub warehouse_id: u64,
    pub picking_type_id: u64,
    pub proc_group_id: Option<u64>,
    pub move_raw_ids: Vec<u64>,
    pub move_finished_ids: Vec<u64>,
    pub finished_move_line_ids: Vec<u64>,
    pub workorder_ids: Vec<u64>,
    pub is_planned: bool,
    pub is_locked: bool,
    pub is_delayed: bool,
    pub delay_alert_date: Option<Timestamp>,
    pub procurement_group_id: Option<u64>,
    pub reservation_state: String,
    pub user_id: Identity,
    pub activity_user_id: Option<Identity>,
    pub activity_date_deadline: Option<Timestamp>,
    pub activity_state: Option<String>,
    pub activity_type_id: Option<u64>,
    pub activity_summary: Option<String>,
    pub delay_alert: bool,
    pub message_follower_ids: Vec<u64>,
    pub activity_ids: Vec<u64>,
    pub message_ids: Vec<u64>,
    pub is_workorder: bool,
    pub mo_count: u32,
    pub move_raw_count: u32,
    pub move_finished_count: u32,
    pub check_to_done: bool,
    pub unreserve_visible: bool,
    pub post_visible: bool,
    pub consumption: String,
    pub picking_ids: Vec<u64>,
    pub delivery_count: u32,
    pub confirm_cancel_backorder: bool,
    pub components_availability: String,
    pub components_availability_state: String,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Work Order — Individual operations within a manufacturing order
#[derive(Clone)]
#[spacetimedb::table(
    accessor = mrp_workorder,
    public,
    index(accessor = mrp_workorder_by_org, btree(columns = [organization_id])),
    index(name = "by_production", accessor = mrp_workorder_by_production, btree(columns = [production_id])),
    index(accessor = mrp_workorder_by_workcenter, btree(columns = [workcenter_id]))
)]
pub struct MrpWorkorder {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub workcenter_id: u64,
    pub production_id: u64,
    pub product_id: u64,
    pub product_tracking: String,
    pub worksheet: Option<String>,
    pub state: WorkorderState,
    pub date_start: Option<Timestamp>,
    pub date_finished: Option<Timestamp>,
    pub duration_expected: f64,
    pub duration: f64,
    pub duration_percent: f64,
    pub progress: f64,
    pub is_user_working: bool,
    pub time_ids: Vec<u64>,
    pub is_produced: bool,
    pub operation_id: Option<u64>,
    pub blocked_by_workorder_id: Option<u64>,
    pub worksheet_url: Option<String>,
    pub operation_note: Option<String>,
    pub leave_ids: Vec<u64>,
    pub capacity: f64,
    pub production_availability: String,
    pub quality_check_todo: bool,
    pub quality_check_fail: bool,
    pub quality_state: Option<String>,
    pub quality_alert_count: u32,
    pub quality_alert_ids: Vec<u64>,
    pub check_ids: Vec<u64>,
    pub component_ids: Vec<u64>,
    pub company_id: u64,
    pub working_user_ids: Vec<Identity>,
    pub last_working_user_id: Option<Identity>,
    pub is_last_unfinished_wo: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

// ── Input Params ─────────────────────────────────────────────────────────────

/// Intent-shaped create params for manufacturing orders.
///
/// Server-managed projection fields are excluded — the server always derives:
/// `state` (always Draft), `availability`, `reservation_state`,
/// `components_availability`, `components_availability_state`, `is_planned`,
/// `is_locked`, `is_workorder`, `delay_alert`, `lot_producing_count`,
/// `qty_producing`, `qty_produced`, `product_uom_qty_producing`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateMrpProductionParams {
    pub company_id: Option<u64>,
    pub product_id: u64,
    pub product_qty: f64,
    pub product_uom_id: u64,
    pub date_planned_start: Timestamp,
    pub date_planned_finished: Timestamp,
    pub location_src_id: u64,
    pub location_dest_id: u64,
    pub warehouse_id: u64,
    pub picking_type_id: u64,
    pub consumption: Option<String>,
    pub bom_id: Option<u64>,
    pub routing_id: Option<u64>,
    pub proc_group_id: Option<u64>,
    pub procurement_group_id: Option<u64>,
    pub date_deadline: Option<Timestamp>,
    pub origin: Option<String>,
    pub responsible_user_id: Option<Identity>,
    pub metadata: Option<String>,
}

/// Update params for manufacturing orders (Draft only).
///
/// `None` preserves the stored value. Double-option fields use
/// `Some(None)` to clear and `Some(Some(v))` to set. State, company, product,
/// locations and server-managed projection fields are not editable here.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateManufacturingOrderParams {
    pub product_qty: Option<f64>,
    pub date_planned_start: Option<Timestamp>,
    pub date_planned_finished: Option<Timestamp>,
    pub date_deadline: Option<Option<Timestamp>>,
    pub origin: Option<Option<String>>,
    pub metadata: Option<Option<String>>,
}

/// Explicit tracking identity for one BOM-owned byproduct output.
#[derive(SpacetimeType, Clone, Debug)]
pub struct ManufacturingByproductTracking {
    pub bom_byproduct_id: u64,
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
}

/// Close attribution. Serial output is deliberately limited to one exact unit
/// per output move; multiple serials require a future split-output contract.
#[derive(SpacetimeType, Clone, Debug)]
pub struct FinishManufacturingTrackingParams {
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
    pub byproducts: Vec<ManufacturingByproductTracking>,
}

/// Intent-shaped create params for work orders.
///
/// Server-managed state fields are excluded — the server always derives:
/// `state` (always Pending), `production_availability`, `is_user_working`,
/// `is_produced`, `is_last_unfinished_wo`, `quality_check_todo`,
/// `quality_check_fail`, `quality_state`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateWorkorderParams {
    pub workcenter_id: u64,
    pub production_id: u64,
    pub duration_expected: f64,
    pub name: String,
    pub sequence: u32,
    pub capacity: Option<f64>,
    pub worksheet: Option<String>,
    pub worksheet_url: Option<String>,
    pub operation_note: Option<String>,
    pub operation_id: Option<u64>,
    pub blocked_by_workorder_id: Option<u64>,
    pub metadata: Option<String>,
}

// ── Reducers ─────────────────────────────────────────────────────────────────

// ============================================================================
// INTERNAL HELPERS
// ============================================================================

fn order_state_name(state: &MoState) -> &'static str {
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

fn get_production_location(mo: &MrpProduction) -> u64 {
    mo.location_src_id
}

fn get_stock_location(mo: &MrpProduction) -> u64 {
    mo.location_dest_id
}

fn finished_move_params(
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

fn complete_output_move(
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

fn require_mo_in_company(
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

fn require_lot_when_tracked(
    tracking: &str,
    lot_id: Option<u64>,
    context: &str,
) -> Result<(), String> {
    match tracking {
        "lot" | "serial" => {
            if lot_id.is_none() {
                return Err(format!(
                    "{context}: lot_id is required when product tracking is '{tracking}'"
                ));
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_output_tracking(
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

fn validate_manufacturing_output_lot(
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

fn place_output_serial(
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

fn upsert_stock_quant(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    lot_id: Option<u64>,
    qty_delta: f64,
) -> Result<StockQuant, String> {
    let matches: Vec<_> = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.lot_id == lot_id
                && (lot_id.is_none() || q.product_variant_id.is_none())
                && q.package_id.is_none()
                && q.owner_id.is_none()
        })
        .collect();

    if matches.len() > 1 {
        return Err(format!(
            "Ambiguous stock quant identity for product {} at location {}: found {} rows",
            product_id,
            location_id,
            matches.len()
        ));
    }

    if let Some(existing) = matches.into_iter().next() {
        let new_quantity = existing.quantity + qty_delta;
        let new_available = new_quantity - existing.reserved_quantity;
        if lot_id.is_some() && (!new_available.is_finite() || new_available < 0.0) {
            return Err("Farm processing exceeds unreserved live stock".into());
        }
        let new_value = new_quantity * existing.cost;
        let inventory_diff_quantity = existing.available_quantity - new_available;

        let updated = StockQuant {
            quantity: new_quantity,
            available_quantity: new_available,
            value: new_value,
            inventory_quantity: new_quantity,
            inventory_diff_quantity,
            user_id: Some(ctx.sender()),
            inventory_date: Some(ctx.timestamp),
            ..existing
        };
        ctx.db.stock_quant().id().update(updated.clone());
        return Ok(updated);
    }
    if lot_id.is_some() {
        return Err("Farm live lot stock changed before consumption".into());
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found for quant upsert")?;

    let cost = product.standard_price;
    let quantity = qty_delta;
    let value = quantity * cost;

    Ok(ctx.db.stock_quant().insert(StockQuant {
        id: 0,
        organization_id,
        product_id,
        product_variant_id: None,
        location_id,
        lot_id: None,
        package_id: None,
        owner_id: None,
        company_id,
        quantity,
        reserved_quantity: 0.0,
        available_quantity: quantity,
        in_date: Some(ctx.timestamp),
        inventory_quantity: quantity,
        inventory_diff_quantity: 0.0,
        inventory_quantity_set: true,
        is_outdated: false,
        user_id: Some(ctx.sender()),
        inventory_date: Some(ctx.timestamp),
        cost,
        value,
        cost_method: Some(product.cost_method),
        accounting_date: None,
        currency_id: Some(product.currency_id),
        accounting_entry_ids: Vec::new(),
        metadata: None,
    }))
}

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

/// Check availability of components for a manufacturing order.
/// Stub removed: callers must not treat this as ATP until real reservation lands.
#[reducer]
pub fn check_mo_availability(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let _mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    Err(
        "MO availability check is not implemented — refusing to mark components available"
            .to_string(),
    )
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

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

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

    let effects = ManufacturingEffectSnapshot::capture(ctx, &mo)?;
    let source_location_id = get_production_location(&mo);

    let mut created_move_ids = mo.move_raw_ids.clone();

    if let Some(bom_id) = mo.bom_id {
        let bom = require_bom_in_company(
            ctx,
            organization_id,
            company_id,
            bom_id,
            "MO consumption BOM",
        )?;
        validate_positive_qty(bom.product_qty, "BOM base quantity")?;
        validate_positive_qty(mo.product_qty, "manufacturing order quantity")?;
        let normalized_mo_qty = convert_uom_quantity(
            ctx,
            organization_id,
            mo.product_uom_id,
            bom.product_uom_id,
            mo.product_qty,
            Some(mo.product_id),
        )?;
        validate_positive_qty(normalized_mo_qty, "BOM normalized production quantity")?;
        let bom_lines: Vec<_> = ctx
            .db
            .mrp_bom_line()
            .mrp_bom_line_by_bom()
            .filter(&bom_id)
            .collect();
        let mut authoritative_line_ids: Vec<_> = bom_lines.iter().map(|line| line.id).collect();
        authoritative_line_ids.sort_unstable();
        let mut owned_line_ids = bom.bom_line_ids.clone();
        owned_line_ids.sort_unstable();
        if authoritative_line_ids != owned_line_ids {
            return Err("BOM material line ownership is inconsistent".to_string());
        }
        if farm.is_some() && bom_lines.len() != 1 {
            return Err("Farm processing requires a single live-product BOM component".into());
        }

        let mut consumption_plan = Vec::new();
        let mut planned_quantities = std::collections::HashMap::<u64, f64>::new();

        for line in bom_lines {
            let line_required_qty = line.product_qty * (normalized_mo_qty / bom.product_qty);
            validate_positive_qty(line_required_qty, "required material quantity")?;
            // MFG-010: Re-validate the BOM line's component product still exists,
            // belongs to this organization, and is active before exploding the
            // BOM into consumption moves (defense in depth against stale/edited
            // rows since BOM line creation).
            let component = require_product_for_manufacturing(
                ctx,
                organization_id,
                line.product_id,
                "BOM component",
            )?;
            if line.organization_id != organization_id || line.company_id != company_id {
                return Err("BOM material line does not match manufacturing scope".to_string());
            }
            let (required_qty, lot_id) = if let Some(farm) = &farm {
                let lot = farm.material_lot(
                    ctx,
                    &mo,
                    component.id,
                    component.uom_id,
                    &component.tracking,
                )?;
                (f64::from(farm.headcount), Some(lot))
            } else {
                (
                    convert_uom_quantity(
                        ctx,
                        organization_id,
                        line.product_uom_id,
                        component.uom_id,
                        line_required_qty,
                        Some(component.id),
                    )?,
                    None,
                )
            };
            validate_positive_qty(required_qty, "required material stock quantity")?;
            require_lot_when_tracked(
                &component.tracking,
                lot_id,
                &format!("MO {} consume component {}", mo.id, line.product_id),
            )?;
            let (material_unit_cost, cost_metadata) = material_cost_snapshot(
                ctx,
                &mo,
                line.product_id,
                source_location_id,
                lot_id,
                required_qty,
            )?;
            let total_quantity = planned_quantities.entry(line.product_id).or_default();
            *total_quantity += required_qty;
            material_cost_snapshot(
                ctx,
                &mo,
                line.product_id,
                source_location_id,
                lot_id,
                *total_quantity,
            )?;
            consumption_plan.push((
                line,
                component,
                required_qty,
                lot_id,
                material_unit_cost,
                cost_metadata,
            ));
        }

        for (seq_idx, (line, component, required_qty, lot_id, material_unit_cost, cost_metadata)) in
            consumption_plan.into_iter().enumerate()
        {
            let created_move = create_stock_move_internal(
                ctx,
                organization_id,
                CreateStockMoveParams {
                    company_id: Some(company_id),
                    name: format!("MO {} consume component {}", mo.id, line.product_id),
                    product_id: line.product_id,
                    product_tmpl_id: line.product_tmpl_id,
                    product_uom: component.uom_id,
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
                    price_unit: material_unit_cost,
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
                    metadata: Some(cost_metadata),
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

            upsert_stock_quant(
                ctx,
                organization_id,
                company_id,
                line.product_id,
                source_location_id,
                lot_id,
                -required_qty,
            )?;

            created_move_ids.push(move_id);
        }
    }

    let move_raw_count = created_move_ids.len() as u32;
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
        old_values: Some(serde_json::json!({ "move_raw_count": mo.move_raw_count }).to_string()),
        new_values: Some(serde_json::json!({ "move_raw_count": move_raw_count }).to_string()),
        changed_fields: vec!["move_raw_ids".to_string()],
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

/// Scrap a bounded quantity of finished, untracked output from a completed MO.
/// The stock move is the durable MO-owned effect; quant relocation changes stock.
#[reducer]
pub fn scrap_finished_manufacturing_output(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Done {
        return Err(
            "Manufacturing order must be Done before scrapping finished output".to_string(),
        );
    }
    if mo.product_tracking != "none" {
        return Err(
            "Tracked finished output requires a separate lot/serial scrap path".to_string(),
        );
    }
    validate_positive_qty(quantity, "scrap quantity")?;
    let request_id = request_id.trim();
    if request_id.is_empty() {
        return Err("Scrap request id is required".to_string());
    }
    let scrap_location =
        require_location_for_manufacturing(ctx, organization_id, scrap_location_id, "Scrap")?;
    if !scrap_location.scrap_location
        || scrap_location.company_id.is_some_and(|id| id != company_id)
        || scrap_location_id == mo.location_dest_id
    {
        return Err(
            "Destination must be a different, company-compatible scrap location".to_string(),
        );
    }

    let primary_finished_ids: Vec<_> = mo
        .move_finished_ids
        .iter()
        .filter_map(|id| {
            ctx.db
                .stock_move()
                .id()
                .find(id)
                .filter(|mv| mv.product_id == mo.product_id && !mv.scrapped)
                .map(|_| *id)
        })
        .collect();
    let finished_id = match primary_finished_ids.as_slice() {
        [id] => *id,
        _ => {
            return Err(
                "Manufacturing order must own exactly one primary finished move".to_string(),
            )
        }
    };
    let finished = ctx
        .db
        .stock_move()
        .id()
        .find(&finished_id)
        .ok_or("Finished move missing")?;
    if finished.organization_id != organization_id
        || finished.company_id != company_id
        || finished.production_id != Some(mo_id)
        || finished.scrapped
        || !finished.is_done
        || finished.state != "done"
        || finished.product_id != mo.product_id
        || finished.location_dest_id != mo.location_dest_id
        || (finished.quantity_done - mo.qty_produced).abs() > 1e-9
    {
        return Err("Finished move does not match manufacturing output".to_string());
    }

    let reference = format!("MO/{mo_id}/SCRAP/{request_id}");
    let scrap_moves: Vec<_> = ctx
        .db
        .stock_move()
        .iter()
        .filter(|mv| {
            mv.organization_id == organization_id
                && mv.company_id == company_id
                && mv.production_id == Some(mo_id)
                && mv.scrapped
        })
        .collect();
    if scrap_moves
        .iter()
        .any(|mv| mv.reference.as_deref() == Some(reference.as_str()))
    {
        return Err("Scrap request has already been recorded".to_string());
    }
    if scrap_moves.iter().any(|mv| {
        !mv.is_done
            || mv.state != "done"
            || mv.product_id != mo.product_id
            || mv.location_id != mo.location_dest_id
            || !mv.quantity_done.is_finite()
            || mv.quantity_done <= 0.0
    }) {
        return Err("Manufacturing scrap effects are inconsistent".to_string());
    }
    let already_scrapped: f64 = scrap_moves.iter().map(|mv| mv.quantity_done).sum();
    if quantity > mo.qty_produced - already_scrapped + 1e-9 {
        return Err("Scrap quantity exceeds unscrapped manufacturing output".to_string());
    }

    let mut source_quants = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&mo.product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == mo.location_dest_id
                && q.product_variant_id.is_none()
                && q.lot_id.is_none()
                && q.package_id.is_none()
                && q.owner_id.is_none()
        });
    let source = source_quants
        .next()
        .ok_or("Finished output quant not found")?;
    if source_quants.next().is_some() {
        return Err("Finished output quant identity is ambiguous".to_string());
    }
    if source.available_quantity + 1e-9 < quantity {
        return Err("Not enough available finished output to scrap".to_string());
    }

    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[mo.product_id],
        &[mo.location_dest_id, scrap_location_id],
    )?;
    let created = create_stock_move_internal(
        ctx,
        organization_id,
        CreateStockMoveParams {
            name: format!("MO {mo_id} finished output scrap"),
            product_uom_qty: quantity,
            location_id: mo.location_dest_id,
            location_dest_id: scrap_location_id,
            reference: Some(reference),
            scrapped: true,
            ..finished_move_params(ctx, &mo, quantity)
        },
    )?;
    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..created.clone()
    });
    done_stock_move(
        ctx,
        organization_id,
        created.id,
        DoneStockMoveParams {
            company_id: Some(company_id),
            quantity_done: quantity,
        },
    )?;
    move_stock_quant(
        ctx,
        organization_id,
        source.id,
        MoveStockQuantParams {
            company_id: Some(company_id),
            dest_location_id: scrap_location_id,
            quantity,
        },
    )?;
    let completed = ctx
        .db
        .stock_move()
        .id()
        .find(&created.id)
        .ok_or("Scrap move disappeared")?;
    ctx.db.stock_move().id().update(StockMove {
        state: "done".to_string(),
        is_done: true,
        is_assigned: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..completed
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_production",
            record_id: mo_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({"scrap_move_id": created.id, "quantity": quantity}).to_string(),
            ),
            changed_fields: vec!["scrap_move".to_string()],
            metadata: None,
        },
    );
    effects.record(ctx, "erp.scrap_finished_manufacturing_output")?;
    Ok(())
}

/// Scrap an exact MO-owned tracked output, including a BOM byproduct. The
/// original output move bounds cumulative waste; lot and serial identity are
/// inherited from that move, never selected from unrelated stock.
#[reducer]
pub fn scrap_tracked_manufacturing_output(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    output_move_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Done || !mo.move_finished_ids.contains(&output_move_id) {
        return Err(
            "Tracked scrap requires an exact output move owned by a completed MO".to_string(),
        );
    }
    validate_positive_qty(quantity, "scrap quantity")?;
    let output = ctx
        .db
        .stock_move()
        .id()
        .find(&output_move_id)
        .ok_or("Output move not found")?;
    let product =
        require_product_for_manufacturing(ctx, organization_id, output.product_id, "Scrap output")?;
    if output.organization_id != organization_id
        || output.company_id != company_id
        || output.production_id != Some(mo_id)
        || output.scrapped
        || !output.is_done
        || output.state != "done"
        || output.location_dest_id != mo.location_dest_id
        || output.product_variant_id.is_some()
        || output.package_id.is_some()
        || output.owner_id.is_some()
        || !output.quantity_done.is_finite()
        || output.quantity_done <= 0.0
        || product.tracking == "none"
    {
        return Err("Output move does not match tracked manufacturing stock".to_string());
    }
    match product.tracking.as_str() {
        "lot" if output.serial_id.is_none() => {
            validate_manufacturing_output_lot(
                ctx,
                organization_id,
                company_id,
                product.id,
                output.lot_id.ok_or("Output move has no lot identity")?,
            )?;
        }
        "serial" => {
            let serial = ctx
                .db
                .stock_production_serial()
                .id()
                .find(
                    &output
                        .serial_id
                        .ok_or("Output move has no serial identity")?,
                )
                .ok_or("Output serial not found")?;
            ensure_serial_usable(ctx, organization_id, company_id, product.id, &serial)?;
            if (quantity - 1.0).abs() > 1e-9
                || (output.quantity_done - 1.0).abs() > 1e-9
                || serial.lot_id != output.lot_id
                || serial.location_id != Some(mo.location_dest_id)
                || serial.state != "free"
                || serial.is_scrap
                || serial.product_variant_id.is_some()
                || serial.package_id.is_some()
                || serial.owner_id.is_some()
            {
                return Err("Serial scrap requires one available exact output serial at the output location".to_string());
            }
            if let Some(lot_id) = output.lot_id {
                validate_manufacturing_output_lot(
                    ctx,
                    organization_id,
                    company_id,
                    product.id,
                    lot_id,
                )?;
            }
        }
        _ => return Err("Output tracking identity is inconsistent".to_string()),
    }
    let reference = scrap_reference(ctx, &mo, &request_id)?;
    require_scrap_destination(ctx, &mo, scrap_location_id, mo.location_dest_id)?;
    let effects: Vec<_> = ctx
        .db
        .stock_move()
        .iter()
        .filter(|mv| {
            mv.organization_id == organization_id
                && mv.company_id == company_id
                && mv.production_id == Some(mo_id)
                && mv.scrapped
                && mv.product_id == output.product_id
                && mv.lot_id == output.lot_id
                && mv.serial_id == output.serial_id
                && mv.raw_material_production_id.is_none()
        })
        .collect();
    let mut already_scrapped = 0.0;
    for effect in effects {
        let source_output = effect
            .metadata
            .as_deref()
            .and_then(|data| serde_json::from_str::<serde_json::Value>(data).ok())
            .and_then(|data| {
                data.get("source_output_move_id")
                    .and_then(|value| value.as_u64())
            });
        if source_output != Some(output_move_id)
            || !effect.is_done
            || effect.state != "done"
            || effect.location_id != mo.location_dest_id
            || !effect.quantity_done.is_finite()
            || effect.quantity_done <= 0.0
        {
            return Err("Tracked manufacturing scrap effects are inconsistent".to_string());
        }
        already_scrapped += effect.quantity_done;
    }
    if quantity > output.quantity_done - already_scrapped + 1e-9 {
        return Err("Scrap quantity exceeds this output move's remaining stock".to_string());
    }
    let source = require_exact_scrap_quant(
        ctx,
        &mo,
        output.product_id,
        output.lot_id,
        mo.location_dest_id,
        quantity,
    )?;
    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[source.product_id],
        &[source.location_id, scrap_location_id],
    )?;
    let move_id = post_manufacturing_scrap(ctx, &mo, &source, scrap_location_id, quantity,
        CreateStockMoveParams {
            name: format!("MO {mo_id} tracked output scrap"),
            product_id: output.product_id, product_tmpl_id: output.product_tmpl_id,
            product_uom: output.product_uom, product_uom_qty: quantity,
            lot_id: output.lot_id, serial_id: output.serial_id, has_tracking: true,
            price_unit: output.price_unit, reference: Some(reference),
            location_id: mo.location_dest_id, location_dest_id: scrap_location_id, scrapped: true,
            metadata: Some(serde_json::json!({"source_output_move_id": output_move_id, "source_quant_id": source.id}).to_string()),
            ..finished_move_params(ctx, &mo, quantity)
        })?;
    if let Some(serial_id) = output.serial_id {
        let serial = ctx
            .db
            .stock_production_serial()
            .id()
            .find(&serial_id)
            .ok_or("Scrap serial disappeared")?;
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                location_id: Some(scrap_location_id),
                state: "scrapped".to_string(),
                is_scrap: true,
                write_date: ctx.timestamp,
                ..serial
            });
    }
    audit_manufacturing_scrap(ctx, &mo, move_id, quantity);
    effects.record(ctx, "erp.scrap_tracked_manufacturing_output")?;
    Ok(())
}

fn scrap_reference(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    request_id: &str,
) -> Result<String, String> {
    let request_id = request_id.trim();
    if request_id.is_empty() {
        return Err("Scrap request id is required".to_string());
    }
    let reference = format!("MO/{}/SCRAP/{request_id}", mo.id);
    if ctx.db.stock_move().iter().any(|mv| {
        mv.organization_id == mo.organization_id
            && mv.company_id == mo.company_id
            && mv.production_id == Some(mo.id)
            && mv.reference.as_deref() == Some(reference.as_str())
    }) {
        return Err("Scrap request has already been recorded".to_string());
    }
    Ok(reference)
}

/// Record additional material wastage while manufacturing is in progress.
/// This relocates still-available, unconsumed BOM stock. It does not reduce the
/// BOM consumption requirement, credit production, or invent unposted WIP.
#[reducer]
pub fn scrap_manufacturing_material(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    source_quant_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Progress || !mo.move_raw_ids.is_empty() {
        return Err(
            "Material scrap requires an in-progress MO before material consumption".to_string(),
        );
    }
    validate_positive_qty(quantity, "material scrap quantity")?;
    let bom = require_bom_in_company(
        ctx,
        organization_id,
        company_id,
        mo.bom_id.ok_or("Material scrap requires a BOM")?,
        "Material scrap",
    )?;
    let lines: Vec<_> = ctx
        .db
        .mrp_bom_line()
        .mrp_bom_line_by_bom()
        .filter(&bom.id)
        .collect();
    let mut actual_ids: Vec<_> = lines.iter().map(|line| line.id).collect();
    actual_ids.sort_unstable();
    let mut owned_ids = bom.bom_line_ids.clone();
    owned_ids.sort_unstable();
    if actual_ids != owned_ids
        || lines
            .iter()
            .any(|line| line.organization_id != organization_id || line.company_id != company_id)
    {
        return Err("Manufacturing BOM material ownership is inconsistent".to_string());
    }
    let source = ctx
        .db
        .stock_quant()
        .id()
        .find(&source_quant_id)
        .ok_or("Material scrap source quant not found")?;
    if source.organization_id != organization_id
        || source.company_id != company_id
        || source.location_id != mo.location_src_id
        || source.product_variant_id.is_some()
        || source.package_id.is_some()
        || source.owner_id.is_some()
        || !lines
            .iter()
            .any(|line| line.product_id == source.product_id)
    {
        return Err(
            "Material scrap source must be exact available BOM stock at the MO source".to_string(),
        );
    }
    let product = require_product_for_manufacturing(
        ctx,
        organization_id,
        source.product_id,
        "Scrap material",
    )?;
    if product.tracking == "serial" {
        return Err(
            "Serial material scrap requires a separate explicit serial-consumption contract"
                .to_string(),
        );
    }
    if product.tracking == "lot" || source.lot_id.is_some() {
        ensure_lot_for_product(
            ctx,
            organization_id,
            company_id,
            product.id,
            source
                .lot_id
                .ok_or("Material scrap requires the exact source lot")?,
        )?;
    }
    let exact_source = require_exact_scrap_quant(
        ctx,
        &mo,
        product.id,
        source.lot_id,
        mo.location_src_id,
        quantity,
    )?;
    if exact_source.id != source_quant_id {
        return Err("Material scrap quant does not match requested identity".to_string());
    }
    let reference = scrap_reference(ctx, &mo, &request_id)?;
    require_scrap_destination(ctx, &mo, scrap_location_id, mo.location_src_id)?;
    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[source.product_id],
        &[source.location_id, scrap_location_id],
    )?;
    let move_id = post_manufacturing_scrap(ctx, &mo, &source, scrap_location_id, quantity,
        CreateStockMoveParams {
            name: format!("MO {mo_id} material wastage"), product_id: product.id,
            product_tmpl_id: product.id, product_uom: product.uom_id,
            product_uom_qty: quantity, location_id: mo.location_src_id,
            location_dest_id: scrap_location_id, reference: Some(reference),
            lot_id: source.lot_id, serial_id: None, has_tracking: product.tracking != "none",
            scrapped: true, raw_material_production_id: Some(mo_id), price_unit: source.cost,
            metadata: Some(serde_json::json!({"source_quant_id": source.id, "bom_id": bom.id, "wastage_kind": "additional_unconsumed_material"}).to_string()),
            ..finished_move_params(ctx, &mo, quantity)
        })?;
    audit_manufacturing_scrap(ctx, &mo, move_id, quantity);
    effects.record(ctx, "erp.scrap_manufacturing_material")?;
    Ok(())
}

fn require_scrap_destination(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    location_id: u64,
    source_location_id: u64,
) -> Result<(), String> {
    let location =
        require_location_for_manufacturing(ctx, mo.organization_id, location_id, "Scrap")?;
    if !location.scrap_location
        || location.company_id.is_some_and(|id| id != mo.company_id)
        || location_id == source_location_id
    {
        return Err(
            "Destination must be a different, company-compatible scrap location".to_string(),
        );
    }
    Ok(())
}

fn require_exact_scrap_quant(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    product_id: u64,
    lot_id: Option<u64>,
    location_id: u64,
    quantity: f64,
) -> Result<StockQuant, String> {
    let mut matches = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == mo.organization_id
                && q.company_id == mo.company_id
                && q.location_id == location_id
                && q.lot_id == lot_id
                && q.product_variant_id.is_none()
                && q.package_id.is_none()
                && q.owner_id.is_none()
        });
    let source = matches.next().ok_or("Scrap source quant not found")?;
    if matches.next().is_some()
        || !source.available_quantity.is_finite()
        || source.available_quantity + 1e-9 < quantity
    {
        return Err("Scrap stock identity is ambiguous or insufficient".to_string());
    }
    Ok(source)
}

fn post_manufacturing_scrap(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    source: &StockQuant,
    scrap_location_id: u64,
    quantity: f64,
    params: CreateStockMoveParams,
) -> Result<u64, String> {
    let created = create_stock_move_internal(ctx, mo.organization_id, params)?;
    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..created.clone()
    });
    done_stock_move(
        ctx,
        mo.organization_id,
        created.id,
        DoneStockMoveParams {
            company_id: Some(mo.company_id),
            quantity_done: quantity,
        },
    )?;
    move_stock_quant(
        ctx,
        mo.organization_id,
        source.id,
        MoveStockQuantParams {
            company_id: Some(mo.company_id),
            dest_location_id: scrap_location_id,
            quantity,
        },
    )?;
    let completed = ctx
        .db
        .stock_move()
        .id()
        .find(&created.id)
        .ok_or("Scrap move disappeared")?;
    ctx.db.stock_move().id().update(StockMove {
        state: "done".to_string(),
        is_done: true,
        is_assigned: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..completed
    });
    Ok(created.id)
}

fn audit_manufacturing_scrap(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    move_id: u64,
    quantity: f64,
) {
    write_audit_log_v2(
        ctx,
        mo.organization_id,
        AuditLogParams {
            company_id: Some(mo.company_id),
            table_name: "mrp_production",
            record_id: mo.id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({"scrap_move_id": move_id, "quantity": quantity}).to_string(),
            ),
            changed_fields: vec!["scrap_move".to_string()],
            metadata: None,
        },
    );
}

#[reducer]
pub fn cancel_manufacturing_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;

    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;

    match mo.state {
        MoState::Done => Err("Cannot cancel a completed manufacturing order".to_string()),
        _ => {
            ctx.db.mrp_production().id().update(MrpProduction {
                state: MoState::Cancelled,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mo
            });

            write_business_audit(
                ctx,
                organization_id,
                "cancel_manufacturing_order",
                AuditLogParams {
                    company_id: Some(company_id),
                    table_name: "mrp_production",
                    record_id: mo_id,
                    action: "UPDATE",
                    old_values: Some(
                        serde_json::json!({ "state": order_state_name(&mo.state) }).to_string(),
                    ),
                    new_values: Some(serde_json::json!({ "state": "cancelled" }).to_string()),
                    changed_fields: vec!["state".to_string()],
                    metadata: None,
                },
            )?;

            log::info!("Manufacturing order cancelled: id={}", mo_id);
            Ok(())
        }
    }
}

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

fn create_workorder_internal(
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
