//! Stock picking lifecycle implementations (create, confirm, assign, unreserve, cancel, update).

use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company_id_from_scope, CompanyScopeParams};
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::purchasing::purchase_orders::purchase_order;
use crate::sales::sales_core::sale_order;

use super::loaders::{
    product_requires_stock, require_active_partner_in_org, require_location_in_org,
};
use super::params::{
    AssignUserToPickingParams, CreateStockPickingParams, UpdateStockPickingParams,
};
use super::quant_ops::{reserve_quantity_at_location, unreserve_quantity_at_location};
use super::tables::{stock_move, stock_picking, StockPicking};

/// Native callers that must link the exact inserted picking retain the same
/// permission checks as the public reducer, without looking up a mutable name.
pub(in crate::inventory) fn create_stock_picking_for_user(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockPickingParams,
) -> Result<StockPicking, String> {
    create_stock_picking_internal(ctx, organization_id, params, true)
}

/// Scheduler-owned picking creation with all normal relation/company
/// validation and write-fence enforcement, but without user RBAC.
pub(in crate::inventory) fn create_stock_picking_system(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockPickingParams,
) -> Result<StockPicking, String> {
    crate::core::reconstruction::require_writes_unfenced(ctx, organization_id)?;
    create_stock_picking_internal(ctx, organization_id, params, false)
}

fn create_stock_picking_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockPickingParams,
    enforce_user_permission: bool,
) -> Result<StockPicking, String> {
    if enforce_user_permission {
        check_permission(ctx, organization_id, "stock_picking", "create")?;
    }

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    if params.name.is_empty() {
        return Err("Picking name cannot be empty".to_string());
    }

    require_location_in_org(ctx, organization_id, params.location_id)?;
    require_location_in_org(ctx, organization_id, params.location_dest_id)?;
    if let Some(sale_id) = params.sale_id {
        let so = ctx
            .db
            .sale_order()
            .id()
            .find(&sale_id)
            .ok_or_else(|| format!("sale order {} not found", sale_id))?;
        if so.organization_id != organization_id {
            return Err("sale order does not belong to this organization".to_string());
        }
        if so.company_id != company_id {
            return Err("sale order does not belong to this company".to_string());
        }
    }
    if let Some(purchase_id) = params.purchase_id {
        let po = ctx
            .db
            .purchase_order()
            .id()
            .find(&purchase_id)
            .ok_or_else(|| format!("purchase order {} not found", purchase_id))?;
        if po.organization_id != organization_id {
            return Err("purchase order does not belong to this organization".to_string());
        }
        if po.company_id != company_id {
            return Err("purchase order does not belong to this company".to_string());
        }
    }

    let picking = ctx.db.stock_picking().insert(StockPicking {
        id: 0,
        organization_id,
        name: params.name.clone(),
        origin: params.origin,
        note: params.note,
        state: "draft".to_string(),
        priority: params.priority,
        scheduled_date: params.scheduled_date,
        date: params.date,
        date_done: params.date_done,
        move_type: params.move_type,
        company_id,
        user_id: params.user_id,
        partner_id: params.partner_id,
        contact_id: params.contact_id,
        picking_type_id: params.picking_type_id,
        location_id: params.location_id,
        location_dest_id: params.location_dest_id,
        sale_id: params.sale_id,
        purchase_id: params.purchase_id,
        backorder_id: params.backorder_id,
        group_id: params.group_id,
        backorder_ids: params.backorder_ids,
        is_locked: params.is_locked,
        is_printed: params.is_printed,
        is_return: params.is_return,
        has_scrap_move: params.has_scrap_move,
        has_tracking: params.has_tracking,
        immediate_transfer: params.immediate_transfer,
        show_operations: params.show_operations,
        show_lots_text: params.show_lots_text,
        show_reserved: params.show_reserved,
        show_check_availability: params.show_check_availability,
        show_validate: params.show_validate,
        show_mark_as_todo: params.show_mark_as_todo,
        show_set_qty_button: params.show_set_qty_button,
        show_clear_qty_button: params.show_clear_qty_button,
        show_lots_m2o: params.show_lots_m2o,
        product_id: params.product_id,
        lot_id: params.lot_id,
        package_id: params.package_id,
        result_package_id: params.result_package_id,
        owner_id: params.owner_id,
        display_lot_id: params.display_lot_id,
        location_id_name: params.location_id_name,
        location_dest_id_name: params.location_dest_id_name,
        picking_code: params.picking_code,
        product_tracking: params.product_tracking,
        product_barcode: params.product_barcode,
        move_line_exist: params.move_line_exist,
        has_packages: params.has_packages,
        has_move_lines: params.has_move_lines,
        has_package: params.has_package,
        has_lot: params.has_lot,
        has_owner: params.has_owner,
        has_entire_package_src: params.has_entire_package_src,
        has_entire_package_dest: params.has_entire_package_dest,
        package_level_ids: params.package_level_ids,
        batch_id: params.batch_id,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "name": picking.name }).to_string()),
            changed_fields: vec!["name".to_string()],
            metadata: None,
        },
    )?;

    Ok(picking)
}

pub(super) fn confirm_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_picking", "write")?;
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    if picking.state != "draft" {
        return Err("Picking must be in draft state to confirm".to_string());
    }

    // Pre-flight: require at least one active product move and validate every child move belongs to this company before mutating any
    let mut active_move_count = 0usize;
    for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.organization_id != organization_id || move_record.company_id != company_id {
            return Err(format!(
                "Child move {} does not belong to this company; aborting confirm",
                move_record.id
            ));
        }
        if move_record.state != "cancel" {
            active_move_count += 1;
        }
    }

    if active_move_count == 0 {
        return Err("Add at least one product line before confirming this transfer".to_string());
    }

    ctx.db.stock_picking().id().update(StockPicking {
        state: "confirmed".to_string(),
        show_mark_as_todo: false,
        show_check_availability: true,
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    for mut move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.state == "draft" {
            move_record.state = "confirmed".to_string();
            move_record.is_initial_demand_editable = false;
            ctx.db.stock_move().id().update(move_record);
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "confirm_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": picking.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "confirmed" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn assign_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_picking", "write")?;
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    if picking.state != "confirmed" {
        return Err("Picking must be confirmed before assignment".to_string());
    }

    // Pre-flight: validate every child move belongs to the same company before reserving any stock
    for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.organization_id != organization_id || move_record.company_id != company_id {
            return Err(format!(
                "Child move {} does not belong to this company; aborting assign",
                move_record.id
            ));
        }
    }

    let is_incoming = picking.picking_code.as_deref() == Some("incoming");

    // Outgoing / internal: reserve ATP so "assigned" honestly means reserved.
    // Incoming receipts do not consume company ATP at assign time.
    if !is_incoming {
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if move_record.state == "cancel" || move_record.state == "done" {
                continue;
            }
            if !product_requires_stock(ctx, move_record.product_id) {
                continue;
            }
            let residual = (move_record.product_uom_qty - move_record.quantity_done).max(0.0);
            if residual <= 1e-9 {
                continue;
            }
            reserve_quantity_at_location(
                ctx,
                organization_id,
                company_id,
                move_record.product_id,
                move_record.location_id,
                residual,
            )?;
        }
    }

    ctx.db.stock_picking().id().update(StockPicking {
        state: "assigned".to_string(),
        show_check_availability: false,
        show_validate: true,
        show_reserved: true,
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    for mut move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.state == "confirmed" {
            move_record.state = "assigned".to_string();
            move_record.is_assigned = true;
            ctx.db.stock_move().id().update(move_record);
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "assign_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": picking.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "assigned" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Release the stock reserved by `assign_stock_picking` and return the picking and its
/// assigned moves to "confirmed". Reserving a picking is `assign_stock_picking`.
pub(super) fn unreserve_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_picking", "write")?;
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    if picking.state != "assigned" {
        return Err("Picking must be assigned to release its reservation".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    // Pre-flight: validate every child move belongs to the same company before releasing any stock
    for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.organization_id != organization_id || move_record.company_id != company_id {
            return Err(format!(
                "Child move {} does not belong to this company; aborting unreserve",
                move_record.id
            ));
        }
    }

    // `assign_stock_picking` reserves each outbound/internal move's quantity (receipts reserve
    // nothing) and marks the move "assigned"; only those moves hold a reservation.
    if picking.picking_code.as_deref() != Some("incoming") {
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if move_record.state == "assigned"
                && product_requires_stock(ctx, move_record.product_id)
            {
                unreserve_quantity_at_location(
                    ctx,
                    organization_id,
                    company_id,
                    move_record.product_id,
                    move_record.location_id,
                    move_record.product_uom_qty,
                )?;
            }
        }
    }

    ctx.db.stock_picking().id().update(StockPicking {
        state: "confirmed".to_string(),
        show_check_availability: true,
        show_validate: false,
        show_reserved: false,
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    for mut move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.state == "assigned" {
            move_record.state = "confirmed".to_string();
            move_record.is_assigned = false;
            ctx.db.stock_move().id().update(move_record);
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "unreserve_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": picking.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "confirmed" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn cancel_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    check_permission(ctx, organization_id, "stock_picking", "write")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    if picking.state == "done" {
        return Err("Cannot cancel a completed picking".to_string());
    }

    // `assign_stock_picking` reserves each outbound move's quantity and marks the move
    // "assigned", so only those moves hold a reservation. Release it here (as
    // `cancel_sale_order` does) or the stock stays committed to a picking that will never ship.
    // A move that was never assigned reserved nothing and must not release another picking's.
    if picking.picking_code.as_deref() != Some("incoming") {
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if move_record.state == "assigned"
                && product_requires_stock(ctx, move_record.product_id)
            {
                unreserve_quantity_at_location(
                    ctx,
                    organization_id,
                    company_id,
                    move_record.product_id,
                    move_record.location_id,
                    move_record.product_uom_qty,
                )?;
            }
        }
    }

    ctx.db.stock_picking().id().update(StockPicking {
        state: "cancel".to_string(),
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    for mut move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.state != "done" {
            move_record.state = "cancel".to_string();
            ctx.db.stock_move().id().update(move_record);
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "cancel_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": picking.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "cancel" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn assign_user_to_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: AssignUserToPickingParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    check_permission(ctx, organization_id, "stock_picking", "write")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    let user_id = params.user_id;

    ctx.db.stock_picking().id().update(StockPicking {
        user_id,
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "assign_user_to_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["user_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Edit the header of a draft picking (partner, scheduled date, origin, note).
pub(super) fn update_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: UpdateStockPickingParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_picking", "write")?;
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Picking not found")?;

    if picking.company_id != company_id {
        return Err("Picking does not belong to this company".to_string());
    }

    if picking.state != "draft" {
        return Err("Only draft pickings can be edited".to_string());
    }

    if let Some(partner_id) = params.partner_id {
        require_active_partner_in_org(ctx, organization_id, partner_id)?;
    }

    let mut changed_fields: Vec<String> = Vec::new();
    if params.partner_id.is_some() {
        changed_fields.push("partner_id".to_string());
    }
    if params.scheduled_date.is_some() {
        changed_fields.push("scheduled_date".to_string());
    }
    if params.origin.is_some() {
        changed_fields.push("origin".to_string());
    }
    if params.note.is_some() {
        changed_fields.push("note".to_string());
    }

    ctx.db.stock_picking().id().update(StockPicking {
        partner_id: params.partner_id.or(picking.partner_id),
        scheduled_date: params.scheduled_date.or(picking.scheduled_date),
        origin: params.origin.or_else(|| picking.origin.clone()),
        note: params.note.or_else(|| picking.note.clone()),
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields,
            metadata: None,
        },
    )?;

    Ok(())
}
