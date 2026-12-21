//! Stock move reducer implementations (create, confirm, assign, done, cancel).

use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company_id_from_scope, CompanyScopeParams};
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::types::ProcureMethod;

use super::loaders::{
    require_active_partner_in_org, require_location_in_org, require_picking_in_company,
    require_product_in_org, require_warehouse_in_org_and_company,
};
use super::params::{CreateStockMoveParams, DoneStockMoveParams};
use super::quant_ops::to_product_stock_qty;
use super::tables::{stock_move, StockMove};
use super::tracking::ensure_lot_for_product;

/// Internal stock-move creation owner for reducers that need the exact inserted
/// row identity in the same transaction. Callers must use this returned row;
/// rediscovering a just-created move by "latest"/max id is forbidden.
pub(crate) fn create_stock_move_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockMoveParams,
) -> Result<StockMove, String> {
    create_stock_move_internal_impl(ctx, organization_id, params, true)
}

/// Scheduler-owned stock-move creation. The scheduled reducer has no user
/// membership, so it cannot pass RBAC; its caller must already own and validate
/// the organization/company rule that authorizes this exact move.
pub(in crate::inventory) fn create_stock_move_system(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockMoveParams,
) -> Result<StockMove, String> {
    crate::core::reconstruction::require_writes_unfenced(ctx, organization_id)?;
    create_stock_move_internal_impl(ctx, organization_id, params, false)
}

fn create_stock_move_internal_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockMoveParams,
    enforce_user_permission: bool,
) -> Result<StockMove, String> {
    if enforce_user_permission {
        check_permission(ctx, organization_id, "stock_move", "create")?;
    }

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    if params.name.is_empty() {
        return Err("Move name cannot be empty".to_string());
    }

    require_product_in_org(ctx, organization_id, params.product_id)?;
    require_location_in_org(ctx, organization_id, params.location_id)?;
    require_location_in_org(ctx, organization_id, params.location_dest_id)?;
    if let Some(picking_id) = params.picking_id {
        require_picking_in_company(ctx, organization_id, company_id, picking_id)?;
    }
    if let Some(warehouse_id) = params.warehouse_id {
        require_warehouse_in_org_and_company(ctx, organization_id, company_id, warehouse_id)?;
    }
    if let Some(lot_id) = params.lot_id {
        ensure_lot_for_product(ctx, organization_id, company_id, params.product_id, lot_id)?;
    }
    if let Some(partner_id) = params.partner_id {
        require_active_partner_in_org(ctx, organization_id, partner_id)?;
    }

    ProcureMethod::from_str(&params.procure_method)?;

    let product_qty = to_product_stock_qty(
        ctx,
        organization_id,
        params.product_id,
        params.product_uom,
        params.product_uom_qty,
    )?;

    let move_record = ctx.db.stock_move().insert(StockMove {
        id: 0,
        organization_id,
        name: Some(params.name.clone()),
        reference: params.reference,
        sequence: params.sequence,
        origin: params.origin,
        note: params.note,
        move_type: params.move_type,
        state: "draft".to_string(),
        priority: params.priority,
        date: params.date,
        date_expected: params.date_expected,
        date_deadline: params.date_deadline,
        product_id: params.product_id,
        product_variant_id: params.product_variant_id,
        product_uom_qty: params.product_uom_qty,
        product_uom: params.product_uom,
        product_qty,
        product_tmpl_id: params.product_tmpl_id,
        location_id: params.location_id,
        location_dest_id: params.location_dest_id,
        partner_id: params.partner_id,
        company_id,
        picking_id: params.picking_id,
        picking_key: params.picking_id.unwrap_or(0),
        picking_type_id: params.picking_type_id,
        origin_returned_move_id: None,
        procure_method: params.procure_method,
        created_purchase_line_id: None,
        price_unit: params.price_unit,
        scrapped: params.scrapped,
        group_id: params.group_id,
        rule_id: params.rule_id,
        propagate_cancel: params.propagate_cancel,
        delay_alert: params.delay_alert,
        picking_type_code: None,
        is_initial_demand_editable: true,
        is_locked: true,
        is_done: false,
        product_packaging_id: params.product_packaging_id,
        product_packaging_qty: params.product_packaging_qty,
        to_refund: params.to_refund,
        warehouse_id: params.warehouse_id,
        production_id: params.production_id,
        raw_material_production_id: params.raw_material_production_id,
        unbuild_id: params.unbuild_id,
        consume_unbuild_id: params.consume_unbuild_id,
        cost_share: params.cost_share,
        is_subcontract: params.is_subcontract,
        purchase_line_id: params.purchase_line_id,
        created_production_id: None,
        need_release: params.need_release,
        release_ready: params.release_ready,
        propagation_cancel: params.propagation_cancel,
        move_dest_ids: vec![],
        move_orig_ids: vec![],
        returned_move_ids: vec![],
        account_move_ids: vec![],
        valuation_line_ids: vec![],
        has_tracking: params.has_tracking,
        quantity_done: 0.0,
        product_uom_qty_done: 0.0,
        inventory_id: params.inventory_id,
        sale_line_id: params.sale_line_id,
        lot_id: params.lot_id,
        serial_id: params.serial_id,
        package_id: params.package_id,
        result_package_id: params.result_package_id,
        owner_id: params.owner_id,
        from_loc: None,
        to_loc: None,
        lots_visible: false,
        show_details_visible: false,
        show_operations: false,
        additional: false,
        has_move_lines: false,
        package_level_id: params.package_level_id,
        product_type: params.product_type,
        is_assigned: false,
        is_waiting: false,
        is_blocked: false,
        is_late: false,
        delay_hours: 0.0,
        delay_days: 0,
        created_uid: ctx.sender(),
        created_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_stock_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": move_record.name,
                    "product_id": move_record.product_id,
                    "product_uom_qty": move_record.product_uom_qty,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "product_uom_qty".to_string()],
            metadata: None,
        },
    )?;

    Ok(move_record)
}

pub(super) fn confirm_stock_move_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let move_record = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("Move not found")?;

    check_permission(ctx, organization_id, "stock_move", "write")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    if move_record.state != "draft" {
        return Err("Move must be in draft state to confirm".to_string());
    }

    ctx.db.stock_move().id().update(StockMove {
        state: "confirmed".to_string(),
        is_initial_demand_editable: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..move_record.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "confirm_stock_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_move",
            record_id: move_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": move_record.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "confirmed" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn assign_stock_move_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let move_record = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("Move not found")?;

    check_permission(ctx, organization_id, "stock_move", "write")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    if move_record.state != "confirmed" {
        return Err("Move must be confirmed before assignment".to_string());
    }

    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..move_record.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "assign_stock_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_move",
            record_id: move_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": move_record.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "assigned" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn done_stock_move_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: DoneStockMoveParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let move_record = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("Move not found")?;

    check_permission(ctx, organization_id, "stock_move", "write")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    if move_record.state != "assigned" {
        return Err("Move must be assigned before marking as done".to_string());
    }

    let quantity_done = params.quantity_done;
    if quantity_done < 0.0 {
        return Err("quantity_done cannot be negative".to_string());
    }
    if quantity_done > move_record.product_uom_qty + 1e-9 {
        return Err("quantity_done cannot exceed ordered quantity".to_string());
    }

    // Record demand for validate; keep assigned so validate applies inventory once.
    ctx.db.stock_move().id().update(StockMove {
        quantity_done,
        product_uom_qty_done: quantity_done,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..move_record.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "done_stock_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_move",
            record_id: move_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "quantity_done": move_record.quantity_done }).to_string(),
            ),
            new_values: Some(serde_json::json!({ "quantity_done": quantity_done }).to_string()),
            changed_fields: vec!["quantity_done".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn cancel_stock_move_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let move_record = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("Move not found")?;

    check_permission(ctx, organization_id, "stock_move", "write")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    if move_record.state == "done" {
        return Err("Cannot cancel a completed move".to_string());
    }

    ctx.db.stock_move().id().update(StockMove {
        state: "cancel".to_string(),
        is_done: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..move_record.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "cancel_stock_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_move",
            record_id: move_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": move_record.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "cancel" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}
