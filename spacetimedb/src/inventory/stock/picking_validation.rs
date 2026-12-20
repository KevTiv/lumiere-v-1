//! Stock picking validation and backorder creation.

use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company_id_from_scope, CompanyScopeParams};
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::inventory::warehouse_operations::warehouse_task;
use crate::purchasing::purchase_orders::{purchase_order, purchase_order_line};
use crate::sales::return_orders::return_order;
use crate::sales::sales_core::{sale_order, sale_order_line};
use crate::types::{InvoiceStatus, LineInvoiceStatus};

use super::loaders::product_requires_stock;
use super::params::{CreateStockMoveParams, CreateStockPickingParams};
use super::quant_ops::{
    apply_validated_move_to_quants, to_product_stock_qty, unreserve_quantity_at_location,
};
use super::tables::{stock_move, stock_picking, StockMove, StockPicking};
use super::tracking::enforce_tracking_on_move_validate;
use super::{create_stock_move, create_stock_picking};

fn ensure_picking_tasks_allow_validate(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    picking_id: u64,
) -> Result<(), String> {
    // Option columns are not FilterableValue in STDB 2.0.1 — scan org index.
    let open_count = ctx
        .db
        .warehouse_task()
        .task_by_org()
        .filter(&organization_id)
        .filter(|t| {
            t.company_id == company_id
                && t.picking_id == Some(picking_id)
                && t.state != "done"
                && t.state != "cancelled"
        })
        .count();

    if open_count > 0 {
        return Err(format!(
            "Picking {} has {} open warehouse task(s) — complete or cancel them before validate",
            picking_id, open_count
        ));
    }
    Ok(())
}

pub(super) fn validate_stock_picking_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
    create_backorder: bool,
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
        return Err("Picking must be assigned before validation".to_string());
    }

    ensure_picking_tasks_allow_validate(ctx, organization_id, company_id, picking_id)?;
    assert_inventory_writable(ctx, organization_id, company_id)?;

    let is_inbound = picking.is_return || picking.picking_code.as_deref() == Some("incoming");
    // PO receipts require explicit `quantity_done` (0 means skip / not received).
    let po_receipt = picking.purchase_id.is_some()
        && picking.picking_code.as_deref() == Some("incoming")
        && !picking.is_return;

    struct ValidatedMove {
        move_id: u64,
        product_id: u64,
        location_id: u64,
        location_dest_id: u64,
        lot_id: Option<u64>,
        serial_id: Option<u64>,
        /// Quantity done in move UoM (for move row bookkeeping).
        qty_done: f64,
        /// Quantity done in product stock UoM (for quant mutations).
        stock_qty_done: f64,
        residual: f64,
        residual_stock: f64,
        product_uom: u64,
        sale_line_id: Option<u64>,
        purchase_line_id: Option<u64>,
        warehouse_id: Option<u64>,
        partner_id: Option<u64>,
        name: Option<String>,
        price_unit: f64,
    }

    let mut validated_moves: Vec<ValidatedMove> = Vec::new();

    for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
        if move_record.state != "assigned" {
            continue;
        }
        let qty_done = if po_receipt {
            move_record
                .quantity_done
                .min(move_record.product_uom_qty)
                .max(0.0)
        } else if move_record.quantity_done > 0.0 {
            move_record.quantity_done.min(move_record.product_uom_qty)
        } else {
            move_record.product_uom_qty
        };
        let residual = (move_record.product_uom_qty - qty_done).max(0.0);
        let stock_qty_done = to_product_stock_qty(
            ctx,
            organization_id,
            move_record.product_id,
            move_record.product_uom,
            qty_done,
        )?;
        let residual_stock = to_product_stock_qty(
            ctx,
            organization_id,
            move_record.product_id,
            move_record.product_uom,
            residual,
        )?;
        validated_moves.push(ValidatedMove {
            move_id: move_record.id,
            product_id: move_record.product_id,
            location_id: move_record.location_id,
            location_dest_id: move_record.location_dest_id,
            lot_id: move_record.lot_id,
            serial_id: move_record.serial_id,
            qty_done,
            stock_qty_done,
            residual,
            residual_stock,
            product_uom: move_record.product_uom,
            sale_line_id: move_record.sale_line_id,
            purchase_line_id: move_record.purchase_line_id,
            warehouse_id: move_record.warehouse_id,
            partner_id: move_record.partner_id,
            name: move_record.name.clone(),
            price_unit: move_record.price_unit,
        });
    }

    // Fail closed on lot/serial tracking before mutating moves or quants.
    for vm in &validated_moves {
        enforce_tracking_on_move_validate(
            ctx,
            organization_id,
            company_id,
            vm.product_id,
            vm.lot_id,
            vm.serial_id,
            vm.location_dest_id,
            vm.stock_qty_done,
            is_inbound,
        )?;
    }

    for vm in &validated_moves {
        if let Some(mv) = ctx.db.stock_move().id().find(&vm.move_id) {
            ctx.db.stock_move().id().update(StockMove {
                state: "done".to_string(),
                is_done: true,
                date: Some(ctx.timestamp),
                quantity_done: vm.qty_done,
                product_uom_qty_done: vm.qty_done,
                product_qty: vm.stock_qty_done,
                product_uom_qty: if create_backorder && vm.residual > 1e-9 {
                    vm.qty_done
                } else {
                    mv.product_uom_qty
                },
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mv
            });
        }
        if vm.stock_qty_done > 0.0 {
            apply_validated_move_to_quants(
                ctx,
                organization_id,
                company_id,
                vm.product_id,
                vm.location_id,
                vm.location_dest_id,
                vm.stock_qty_done,
                is_inbound,
                vm.price_unit,
                vm.lot_id,
            )?;
        }
        // Reservations belong to assigned pickings. The backorder picking is created
        // unassigned, so its residual is re-reserved (and re-checked against stock) by
        // `assign_stock_picking`; keeping it reserved here would double-count it.
        if vm.residual_stock > 1e-9 && !is_inbound {
            if product_requires_stock(ctx, vm.product_id) {
                unreserve_quantity_at_location(
                    ctx,
                    organization_id,
                    company_id,
                    vm.product_id,
                    vm.location_id,
                    vm.residual_stock,
                )?;
            }
        }
    }

    let mut backorder_picking_id: Option<u64> = None;
    if create_backorder && !picking.is_return {
        let residual_moves: Vec<&ValidatedMove> = validated_moves
            .iter()
            .filter(|vm| vm.residual > 1e-9)
            .collect();
        if !residual_moves.is_empty() {
            let bo_name = format!("{}-BO", picking.name);
            create_stock_picking(
                ctx,
                organization_id,
                CreateStockPickingParams {
                    company_id: Some(company_id),
                    name: bo_name.clone(),
                    picking_type_id: picking.picking_type_id,
                    location_id: picking.location_id,
                    location_dest_id: picking.location_dest_id,
                    move_type: picking.move_type.clone(),
                    priority: picking.priority.clone(),
                    partner_id: picking.partner_id,
                    contact_id: picking.contact_id,
                    scheduled_date: Some(ctx.timestamp),
                    origin: picking.origin.clone(),
                    note: picking.note.clone(),
                    user_id: picking.user_id,
                    sale_id: picking.sale_id,
                    purchase_id: picking.purchase_id,
                    group_id: picking.group_id,
                    is_locked: false,
                    immediate_transfer: false,
                    is_printed: false,
                    is_return: false,
                    has_scrap_move: false,
                    has_tracking: picking.has_tracking,
                    date: None,
                    date_done: None,
                    backorder_id: Some(picking_id),
                    backorder_ids: vec![],
                    show_operations: false,
                    show_lots_text: false,
                    show_reserved: true,
                    show_check_availability: true,
                    show_validate: false,
                    show_mark_as_todo: true,
                    show_set_qty_button: false,
                    show_clear_qty_button: false,
                    show_lots_m2o: false,
                    product_id: residual_moves.first().map(|m| m.product_id),
                    lot_id: None,
                    package_id: None,
                    result_package_id: None,
                    owner_id: None,
                    display_lot_id: None,
                    location_id_name: None,
                    location_dest_id_name: None,
                    picking_code: picking.picking_code.clone(),
                    product_tracking: None,
                    product_barcode: None,
                    move_line_exist: false,
                    has_packages: false,
                    has_move_lines: true,
                    has_package: false,
                    has_lot: false,
                    has_owner: false,
                    has_entire_package_src: false,
                    has_entire_package_dest: false,
                    package_level_ids: vec![],
                    batch_id: None,
                    metadata: Some(format!(r#"{{"backorder_of":{picking_id}}}"#)),
                },
            )?;

            let bo_picking = ctx
                .db
                .stock_picking()
                .iter()
                .find(|p| {
                    p.organization_id == organization_id
                        && p.backorder_id == Some(picking_id)
                        && p.name == bo_name
                })
                .ok_or("Backorder picking not found after create")?;
            backorder_picking_id = Some(bo_picking.id);

            let bo_move_type = if picking.picking_code.as_deref() == Some("incoming") {
                "incoming".to_string()
            } else {
                "outgoing".to_string()
            };
            for (idx, vm) in residual_moves.iter().enumerate() {
                create_stock_move(
                    ctx,
                    organization_id,
                    CreateStockMoveParams {
                        company_id: Some(company_id),
                        name: vm
                            .name
                            .clone()
                            .unwrap_or_else(|| format!("Backorder {}", vm.product_id)),
                        product_id: vm.product_id,
                        product_tmpl_id: vm.product_id,
                        product_uom: vm.product_uom,
                        product_uom_qty: vm.residual,
                        location_id: vm.location_id,
                        location_dest_id: vm.location_dest_id,
                        date_expected: ctx.timestamp,
                        move_type: bo_move_type.clone(),
                        priority: "1".to_string(),
                        reference: picking.origin.clone(),
                        sequence: ((idx + 1) as i32) * 10,
                        origin: picking.origin.clone(),
                        note: None,
                        date: None,
                        date_deadline: None,
                        picking_id: Some(bo_picking.id),
                        picking_type_id: Some(picking.picking_type_id),
                        partner_id: vm.partner_id,
                        product_variant_id: None,
                        group_id: None,
                        rule_id: None,
                        procure_method: "make_to_stock".to_string(),
                        price_unit: vm.price_unit,
                        scrapped: false,
                        to_refund: false,
                        propagate_cancel: true,
                        delay_alert: false,
                        product_packaging_id: None,
                        product_packaging_qty: 0.0,
                        warehouse_id: vm.warehouse_id,
                        production_id: None,
                        raw_material_production_id: None,
                        unbuild_id: None,
                        consume_unbuild_id: None,
                        cost_share: 0.0,
                        is_subcontract: false,
                        purchase_line_id: vm.purchase_line_id,
                        need_release: false,
                        release_ready: false,
                        propagation_cancel: true,
                        has_tracking: vm.lot_id.is_some(),
                        inventory_id: None,
                        sale_line_id: vm.sale_line_id,
                        lot_id: vm.lot_id,
                        serial_id: vm.serial_id,
                        package_id: None,
                        result_package_id: None,
                        owner_id: None,
                        package_level_id: None,
                        product_type: None,
                        metadata: None,
                    },
                )?;
            }
        }
    }

    let mut backorder_ids = picking.backorder_ids.clone();
    if let Some(bo_id) = backorder_picking_id {
        if !backorder_ids.contains(&bo_id) {
            backorder_ids.push(bo_id);
        }
    }

    ctx.db.stock_picking().id().update(StockPicking {
        state: "done".to_string(),
        date_done: Some(ctx.timestamp),
        show_validate: false,
        backorder_ids,
        updated_at: ctx.timestamp,
        ..picking.clone()
    });

    // Propagate delivered quantities back to SaleOrderLine
    if picking.is_return {
        let mut returned: std::collections::HashMap<u64, f64> = std::collections::HashMap::new();
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if !move_record.is_done {
                continue;
            }
            if let Some(sl_id) = move_record.sale_line_id {
                *returned.entry(sl_id).or_default() += move_record.quantity_done;
            }
        }

        for (sl_id, qty_returned) in &returned {
            if let Some(sol) = ctx.db.sale_order_line().id().find(sl_id) {
                let new_qty_delivered = (sol.qty_delivered - qty_returned).max(0.0);
                let new_qty_to_invoice = if sol.qty_invoiced > new_qty_delivered {
                    sol.qty_invoiced - new_qty_delivered
                } else {
                    0.0
                };
                ctx.db
                    .sale_order_line()
                    .id()
                    .update(crate::sales::sales_core::SaleOrderLine {
                        qty_delivered: new_qty_delivered,
                        is_delivered: new_qty_delivered >= sol.product_uom_qty,
                        qty_to_invoice: new_qty_to_invoice,
                        invoice_status: if new_qty_to_invoice > 0.0 {
                            LineInvoiceStatus::ToInvoice
                        } else {
                            sol.invoice_status.clone()
                        },
                        write_uid: ctx.sender(),
                        write_date: ctx.timestamp,
                        ..sol
                    });
            }
        }

        for mut return_order in ctx.db.return_order().iter() {
            if return_order.organization_id != picking.organization_id
                || return_order.company_id != company_id
            {
                continue;
            }
            if return_order.picking_id != Some(picking_id) {
                continue;
            }
            if return_order.state == "confirmed" {
                return_order.state = "received".to_string();
                return_order.write_uid = ctx.sender();
                return_order.write_date = ctx.timestamp;
                let ro_id = return_order.id;
                ctx.db.return_order().id().update(return_order);
                write_business_audit(
                    ctx,
                    organization_id,
                    "validate_stock_picking",
                    AuditLogParams {
                        company_id: Some(company_id),
                        table_name: "return_order",
                        record_id: ro_id,
                        action: "UPDATE",
                        old_values: Some(serde_json::json!({ "state": "confirmed" }).to_string()),
                        new_values: Some(serde_json::json!({ "state": "received" }).to_string()),
                        changed_fields: vec!["state".to_string()],
                        metadata: None,
                    },
                )?;
            }
        }
    } else if let Some(so_id) = picking.sale_id {
        if let Some(bo_id) = backorder_picking_id {
            crate::sales::sales_core::link_picking_to_sale_order(ctx, so_id, bo_id);
        }
        // Collect qty_done per sale_line_id
        let mut delivered: std::collections::HashMap<u64, f64> = std::collections::HashMap::new();
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if !move_record.is_done {
                continue;
            }
            if let Some(sl_id) = move_record.sale_line_id {
                *delivered.entry(sl_id).or_default() += move_record.quantity_done;
            }
        }

        for (sl_id, qty_done) in &delivered {
            if let Some(sol) = ctx.db.sale_order_line().id().find(sl_id) {
                let new_qty_delivered = sol.qty_delivered + qty_done;
                let new_qty_to_invoice = (new_qty_delivered - sol.qty_invoiced).max(0.0);
                let new_line_status = if new_qty_delivered >= sol.product_uom_qty {
                    LineInvoiceStatus::ToInvoice
                } else {
                    sol.invoice_status.clone()
                };

                ctx.db
                    .sale_order_line()
                    .id()
                    .update(crate::sales::sales_core::SaleOrderLine {
                        qty_delivered: new_qty_delivered,
                        is_delivered: new_qty_delivered >= sol.product_uom_qty,
                        qty_to_invoice: new_qty_to_invoice,
                        invoice_status: new_line_status,
                        write_uid: ctx.sender(),
                        write_date: ctx.timestamp,
                        ..sol
                    });
            }
        }

        // If all lines have qty_to_invoice > 0, mark SO as ToInvoice
        if !delivered.is_empty() {
            let all_to_invoice = ctx
                .db
                .sale_order_line()
                .order_line_by_order()
                .filter(&so_id)
                .all(|l| l.qty_to_invoice > 0.0 || l.invoice_status == LineInvoiceStatus::Invoiced);

            if all_to_invoice {
                if let Some(so) = ctx.db.sale_order().id().find(&so_id) {
                    if so.invoice_status != InvoiceStatus::Invoiced {
                        ctx.db
                            .sale_order()
                            .id()
                            .update(crate::sales::sales_core::SaleOrder {
                                invoice_status: InvoiceStatus::ToInvoice,
                                write_uid: ctx.sender(),
                                write_date: ctx.timestamp,
                                ..so
                            });
                    }
                }
            }
        }
    } else if let Some(po_id) = picking.purchase_id {
        let mut received: std::collections::HashMap<u64, f64> = std::collections::HashMap::new();
        for move_record in ctx.db.stock_move().move_by_picking().filter(&picking_id) {
            if !move_record.is_done {
                continue;
            }
            if let Some(pl_id) = move_record.purchase_line_id {
                *received.entry(pl_id).or_default() += move_record.quantity_done;
            }
        }

        for (pl_id, qty_done) in &received {
            if *qty_done <= 0.0 {
                continue;
            }
            if let Some(pol) = ctx.db.purchase_order_line().id().find(pl_id) {
                let new_qty_received = (pol.qty_received + qty_done).min(pol.product_qty);
                let updated = crate::purchasing::purchase_orders::PurchaseOrderLine {
                    qty_received: new_qty_received,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..pol
                };
                if let Some(order) = ctx.db.purchase_order().id().find(&updated.order_id) {
                    crate::purchasing::purchase_orders::persist_line_match_state(
                        ctx, &order, updated,
                    );
                } else {
                    ctx.db.purchase_order_line().id().update(updated);
                }
            }
        }

        if !received.is_empty() {
            let _ = crate::purchasing::purchase_orders::update_po_receipt_status(
                ctx,
                organization_id,
                po_id,
            );
            let _ = crate::purchasing::purchase_orders::compute_purchase_order_totals(
                ctx,
                organization_id,
                po_id,
            );
            if let Some(bo_id) = backorder_picking_id {
                if let Some(po) = ctx.db.purchase_order().id().find(&po_id) {
                    let mut picking_ids = po.picking_ids.clone();
                    if !picking_ids.contains(&bo_id) {
                        picking_ids.push(bo_id);
                        ctx.db.purchase_order().id().update(
                            crate::purchasing::purchase_orders::PurchaseOrder {
                                picking_ids: picking_ids.clone(),
                                picking_count: picking_ids.len() as u32,
                                write_uid: ctx.sender(),
                                write_date: ctx.timestamp,
                                ..po
                            },
                        );
                    }
                }
            }
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "validate_stock_picking",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_picking",
            record_id: picking_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": picking.state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "done" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}
