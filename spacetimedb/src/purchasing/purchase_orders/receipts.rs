use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::product::product;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    merge_match_state_metadata, persist_line_match_state, qty_match_tolerance_for_order,
    validate_order_in_organization,
};
use super::tables::{purchase_order_line, PurchaseOrderLine};
use super::totals::{
    compute_purchase_order_totals, refresh_po_invoice_status, update_po_invoice_status,
    update_po_receipt_status,
};

/// Default quantity tolerance for PO three-way match (ordered / received / billed).
pub const DEFAULT_QTY_MATCH_TOLERANCE: f64 = 0.001;

/// Default absolute price variance tolerance for competitive 3-way match (bill unit vs PO).
/// Enforced on `post_invoice` for `InInvoice` lines linked via `invoice_origin = PO{id}`.
pub const DEFAULT_PRICE_MATCH_TOLERANCE: f64 = 0.01;

/// Compute three-way match state for a purchase order line.
///
/// Returns one of: `matched`, `pending`, `under_received`, `over_received`, `under_billed`, `over_billed`.
pub fn compute_line_match_state(line: &PurchaseOrderLine, tolerance: f64) -> String {
    let ordered = line.product_qty;
    let received = line.qty_received;
    let billed = line.qty_invoiced;

    if received <= tolerance && billed <= tolerance {
        return "pending".to_string();
    }
    if received > ordered + tolerance {
        return "over_received".to_string();
    }
    if billed > received + tolerance || billed > ordered + tolerance {
        return "over_billed".to_string();
    }
    if (received - billed).abs() <= tolerance && received <= ordered + tolerance {
        return "matched".to_string();
    }
    if billed < received - tolerance {
        return "under_billed".to_string();
    }
    if received < ordered - tolerance {
        return "under_received".to_string();
    }
    "pending".to_string()
}

/// Block vendor bill posting when billed quantity exceeds received (+ tolerance) on linked PO lines.
pub fn validate_three_way_match_po_lines(
    lines: &[PurchaseOrderLine],
    tolerance: f64,
) -> Result<(), String> {
    for line in lines {
        if line.qty_invoiced > line.qty_received + tolerance {
            return Err(format!(
                "three-way match failed: line {} billed {:.4} exceeds received {:.4}",
                line.id, line.qty_invoiced, line.qty_received
            ));
        }
        if line.qty_invoiced > line.product_qty + tolerance {
            return Err(format!(
                "three-way match failed: line {} billed {:.4} exceeds ordered {:.4}",
                line.id, line.qty_invoiced, line.product_qty
            ));
        }
    }
    Ok(())
}

/// Receive quantity on a PO line. When an open IN picking/move exists, advances
/// confirm→assign→validate (stock + `qty_received` atomically). Falls back to
/// qty-only for service lines or legacy POs without pickings.
///
/// `lot_id` is required when the product's tracking mode is `lot`.
#[reducer]
pub fn receive_po_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    qty: f64,
    lot_id: Option<u64>,
) -> Result<(), String> {
    use crate::core::organization::CompanyScopeParams;
    use crate::inventory::stock::{
        assign_stock_picking, confirm_stock_picking, product_requires_stock, stock_move,
        stock_picking, validate_stock_picking_backorder,
    };

    check_permission(ctx, organization_id, "purchase_order_line", "write")?;

    if !qty.is_finite() || qty <= 0.0 {
        return Err("Received quantity must be finite and greater than zero".to_string());
    }

    let line = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase order line not found")?;

    let order = validate_order_in_organization(ctx, organization_id, line.order_id)?;
    let qty_before = line.qty_received;
    let new_qty_received = qty_before + qty;
    if new_qty_received > line.product_qty + 1e-9 {
        return Err(format!(
            "Cannot receive {:.4}. Line {} would exceed ordered quantity {:.4} (current received: {:.4})",
            qty, line_id, line.product_qty, qty_before
        ));
    }

    let company_id = order.company_id;
    let order_id = order.id;
    let scope = CompanyScopeParams {
        company_id: Some(company_id),
    };

    // Lot-tracked products must receive into a concrete lot.
    if product_requires_stock(ctx, line.product_id) {
        let product = ctx
            .db
            .product()
            .id()
            .find(&line.product_id)
            .ok_or("Product not found for PO line")?;
        if product.tracking == "lot" {
            let Some(lot_id) = lot_id else {
                return Err(format!(
                    "Lot required to receive lot-tracked product {}",
                    line.product_id
                ));
            };
            crate::inventory::stock::ensure_lot_for_product(
                ctx,
                organization_id,
                company_id,
                line.product_id,
                lot_id,
            )?;
        }
    }

    // Resolve the one canonical open inbound move for this PO line. Never choose an
    // arbitrary/latest move when the relation is ambiguous: that would make the
    // consequential receipt effect impossible to correlate safely.
    let mut open_moves = ctx.db.stock_move().iter().filter(|m| {
        m.organization_id == organization_id
            && m.purchase_line_id == Some(line_id)
            && !m.is_done
            && m.state != "cancel"
            && m.state != "done"
    });
    let open_move = open_moves.next();
    if open_moves.next().is_some() {
        return Err(format!(
            "Multiple open receipt moves found for purchase order line {}",
            line_id
        ));
    }

    if let Some(mv) = open_move {
        let picking_id = mv
            .picking_id
            .ok_or("Purchase receipt move has no picking")?;
        let picking = ctx
            .db
            .stock_picking()
            .id()
            .find(&picking_id)
            .ok_or("Purchase receipt picking not found")?;

        if picking.state == "draft" {
            confirm_stock_picking(ctx, organization_id, picking_id, scope.clone())?;
        }
        let picking = ctx
            .db
            .stock_picking()
            .id()
            .find(&picking_id)
            .ok_or("Purchase receipt picking not found after confirm")?;
        if picking.state == "confirmed" {
            assign_stock_picking(ctx, organization_id, picking_id, scope.clone())?;
        }

        let mv = ctx
            .db
            .stock_move()
            .id()
            .find(&mv.id)
            .ok_or("Purchase receipt move not found after assign")?;
        let residual = (mv.product_uom_qty - mv.quantity_done).max(0.0);
        if qty > residual + 1e-9 {
            return Err(format!(
                "Cannot receive {:.4}. Open move residual is {:.4}",
                qty, residual
            ));
        }
        let target_done = mv.quantity_done + qty;
        ctx.db
            .stock_move()
            .id()
            .update(crate::inventory::stock::StockMove {
                quantity_done: target_done,
                product_uom_qty_done: target_done,
                lot_id: lot_id.or(mv.lot_id),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..mv
            });

        // Validate with backorder so sibling lines / residual stay open.
        validate_stock_picking_backorder(ctx, organization_id, picking_id, scope)?;

        let line_after = ctx
            .db
            .purchase_order_line()
            .id()
            .find(&line_id)
            .ok_or("Purchase order line not found after validate")?;
        let order_after = validate_order_in_organization(ctx, organization_id, order_id)?;
        let qty_received_after = line_after.qty_received;
        let match_state =
            compute_line_match_state(&line_after, qty_match_tolerance_for_order(&order_after));
        persist_line_match_state(ctx, &order_after, line_after);
        refresh_po_invoice_status(ctx, organization_id, order_id)?;

        write_business_audit(
            ctx,
            organization_id,
            "receive_po_line",
            AuditLogParams {
                company_id: Some(company_id),
                table_name: "purchase_order_line",
                record_id: line_id,
                action: "UPDATE",
                old_values: Some(
                    serde_json::json!({ "qty_received_before": qty_before }).to_string(),
                ),
                new_values: Some(
                    serde_json::json!({
                        "qty_received_after": qty_received_after,
                        "qty_delta": qty,
                        "via": "stock_picking_validate",
                        "match_state": match_state
                    })
                    .to_string(),
                ),
                changed_fields: vec!["qty_received".to_string(), "metadata".to_string()],
                metadata: None,
            },
        )?;
        return Ok(());
    }

    // Legacy / service path: qty-only when no stock move (or non-stock product).
    if product_requires_stock(ctx, line.product_id) {
        return Err(
            "No open receipt picking for this line. Confirm the purchase order to create an IN picking, then receive again."
                .to_string(),
        );
    }

    let updated = PurchaseOrderLine {
        qty_received: new_qty_received,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..line
    };
    let match_state = compute_line_match_state(&updated, qty_match_tolerance_for_order(&order));
    ctx.db.purchase_order_line().id().update(PurchaseOrderLine {
        match_state: match_state.clone(),
        metadata: merge_match_state_metadata(&updated.metadata, &match_state),
        ..updated
    });

    update_po_receipt_status(ctx, organization_id, order_id)?;
    compute_purchase_order_totals(ctx, organization_id, order_id)?;
    refresh_po_invoice_status(ctx, organization_id, order_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "receive_po_line",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order_line",
            record_id: line_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "qty_received_before": qty_before }).to_string()),
            new_values: Some(
                serde_json::json!({
                    "qty_received_after": new_qty_received,
                    "qty_delta": qty,
                    "via": "qty_only",
                    "match_state": match_state
                })
                .to_string(),
            ),
            changed_fields: vec![
                "qty_received".to_string(),
                "match_state".to_string(),
                "metadata".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Increment invoiced quantity on a purchase order line and refresh statuses/totals.
#[reducer]
pub fn invoice_po_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    qty: f64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order_line", "write")?;

    if !qty.is_finite() || qty <= 0.0 {
        return Err("Invoiced quantity must be finite and greater than zero".to_string());
    }

    let line = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase order line not found")?;

    let order = validate_order_in_organization(ctx, organization_id, line.order_id)?;
    let new_qty_invoiced = line.qty_invoiced + qty;
    if new_qty_invoiced > line.product_qty {
        return Err(format!(
            "Cannot invoice {:.4}. Line {} would exceed ordered quantity {:.4} (current invoiced: {:.4})",
            qty, line_id, line.product_qty, line.qty_invoiced
        ));
    }
    let qty_to_invoice = line.product_qty - new_qty_invoiced;
    let order_id = order.id;
    let company_id = line.company_id;
    let qty_invoiced_before = line.qty_invoiced;
    let qty_to_invoice_before = line.qty_to_invoice;

    let updated = PurchaseOrderLine {
        qty_invoiced: new_qty_invoiced,
        qty_to_invoice,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..line
    };
    let match_state = compute_line_match_state(&updated, qty_match_tolerance_for_order(&order));
    ctx.db.purchase_order_line().id().update(PurchaseOrderLine {
        match_state: match_state.clone(),
        metadata: merge_match_state_metadata(&updated.metadata, &match_state),
        ..updated
    });

    update_po_invoice_status(ctx, organization_id, order_id)?;
    compute_purchase_order_totals(ctx, organization_id, order_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "invoice_po_line",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order_line",
            record_id: line_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "qty_invoiced_before": qty_invoiced_before,
                    "qty_to_invoice_before": qty_to_invoice_before
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "qty_invoiced_after": new_qty_invoiced,
                    "qty_to_invoice_after": qty_to_invoice,
                    "qty_delta": qty,
                    "match_state": match_state
                })
                .to_string(),
            ),
            changed_fields: vec![
                "qty_invoiced".to_string(),
                "qty_to_invoice".to_string(),
                "match_state".to_string(),
                "metadata".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}
