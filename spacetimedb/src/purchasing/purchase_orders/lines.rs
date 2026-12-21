use crate::accounting::relations::require_analytic_account;
use crate::core::business_changes::{history_fields, write_business_audit};
use crate::core::organization::require_company_in_organization;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::inventory::product::product_supplier_info;
use crate::types::{LineState, PoState};
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    load_order_in_organization, purchase_line_amounts, require_line_matches_order,
    require_lot_for_product_and_company, require_product_and_uom_in_organization,
    require_product_variant_for_product, require_purchase_taxes, validate_order_in_organization,
};
use super::orders::create_purchase_order_record_impl;
use super::params::{
    AddPurchaseOrderLineParams, CreatePurchaseOrderParams, ReplenishmentPurchaseDemandParams,
    UpdatePurchaseOrderLineParams,
};
use super::tables::{purchase_order, purchase_order_line, PurchaseOrder, PurchaseOrderLine};
use super::totals::{
    compute_purchase_order_line_totals, compute_purchase_order_totals, refresh_po_invoice_status,
    refresh_po_receipt_status, refresh_purchase_order_line_totals, refresh_purchase_order_totals,
    update_po_invoice_status, update_po_receipt_status,
};

/// Add a line to a purchase order
#[reducer]
pub fn add_purchase_order_line(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
    params: AddPurchaseOrderLineParams,
) -> Result<(), String> {
    add_purchase_order_line_impl(ctx, organization_id, order_id, params, true).map(|_| ())
}

fn add_purchase_order_line_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
    params: AddPurchaseOrderLineParams,
    enforce_user_permission: bool,
) -> Result<u64, String> {
    if enforce_user_permission {
        check_permission(ctx, organization_id, "purchase_order_line", "create")?;
    }

    let order = if enforce_user_permission {
        validate_order_in_organization(ctx, organization_id, order_id)?
    } else {
        load_order_in_organization(ctx, organization_id, order_id)?
    };

    if order.state != PoState::Draft {
        return Err("Can only add lines to draft purchase orders".to_string());
    }

    if !params.quantity.is_finite() || params.quantity <= 0.0 || !params.price_unit.is_finite() {
        return Err(
            "Purchase order line quantity must be positive and price must be finite".to_string(),
        );
    }

    require_product_and_uom_in_organization(
        ctx,
        organization_id,
        params.product_id,
        params.uom_id,
    )?;
    require_purchase_taxes(ctx, organization_id, order.company_id, &params.tax_ids)?;
    require_product_variant_for_product(
        ctx,
        organization_id,
        params.product_id,
        params.product_variant_id,
    )?;
    require_analytic_account(
        ctx,
        organization_id,
        order.company_id,
        params.account_analytic_id,
    )?;
    require_lot_for_product_and_company(
        ctx,
        organization_id,
        order.company_id,
        params.product_id,
        params.lot_id,
    )?;

    let (subtotal, tax, total) =
        purchase_line_amounts(ctx, &params.tax_ids, params.quantity * params.price_unit)?;
    let company_id = order.company_id;

    let line = ctx.db.purchase_order_line().insert(PurchaseOrderLine {
        id: 0,
        organization_id,
        sequence: params.sequence.unwrap_or(0),
        product_qty: params.quantity,
        product_uom_qty: params.quantity,
        date_planned: params.date_planned.or(order.date_planned),
        date_departure: None,
        date_arrival: None,
        product_uom: params.uom_id,
        product_id: params.product_id,
        product_type: None,
        product_variant_id: params.product_variant_id,
        product_template_id: None,
        price_unit: params.price_unit,
        price_subtotal: subtotal,
        price_total: total,
        price_tax: tax,
        order_id,
        account_analytic_id: params.account_analytic_id,
        analytic_tag_ids: Vec::new(),
        company_id,
        state: LineState::Draft,
        invoice_lines: Vec::new(),
        qty_invoiced: 0.0,
        qty_received_method: Vec::new(),
        qty_received: 0.0,
        qty_received_manual: 0.0,
        qty_to_invoice: 0.0,
        partner_id: order.partner_id,
        currency_id: order.currency_id,
        display_type: params.display_type,
        product_no_variant_attribute_value_ids: Vec::new(),
        product_custom_attribute_value_ids: Vec::new(),
        propagate_cancel: params.propagate_cancel.unwrap_or(true),
        sale_line_id: None,
        sale_order_id: None,
        move_dest_ids: Vec::new(),
        move_ids: Vec::new(),
        match_state: "pending".to_string(),
        lot_id: params.lot_id,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    ctx.db.purchase_order().id().update(PurchaseOrder {
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    // The line mutation above is already authorized: either by the public
    // reducer's create permission or by the narrow scheduled-replenishment
    // service boundary. Derived-state refreshes must not re-enter interactive
    // RBAC, because scheduled reducers execute as the scheduler identity.
    refresh_purchase_order_line_totals(ctx, organization_id, order_id)?;
    refresh_purchase_order_totals(ctx, organization_id, order_id)?;
    refresh_po_receipt_status(ctx, organization_id, order_id)?;
    refresh_po_invoice_status(ctx, organization_id, order_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "add_purchase_order_line",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order_line",
            record_id: line.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "line_id": line.id,
                    "order_id": order_id,
                    "product_id": line.product_id,
                    "quantity": line.product_qty,
                })
                .to_string(),
            ),
            changed_fields: vec!["id".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Line added to purchase order {}", order_id);
    Ok(line.id)
}

/// Create the exact draft PO and line authorized by an automatic replenishment
/// rule. This is deliberately one atomic, crate-internal operation: scheduled
/// reducers have no interactive membership, while the narrow input shape and
/// supplier relation below prevent the service path from becoming a generic
/// RBAC bypass. Audit ownership remains `ctx.sender()` (the scheduler actor).
pub(crate) fn create_replenishment_purchase_demand(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ReplenishmentPurchaseDemandParams,
) -> Result<(u64, u64), String> {
    crate::core::reconstruction::require_writes_unfenced(ctx, organization_id)?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;
    assert_inventory_writable(ctx, organization_id, params.company_id)?;

    if !params.quantity.is_finite() || params.quantity <= 0.0 {
        return Err("Replenishment purchase quantity must be positive and finite".to_string());
    }
    if !params.price_unit.is_finite() || params.price_unit < 0.0 {
        return Err("Replenishment purchase price must be non-negative and finite".to_string());
    }

    // Service authorization is bounded to a real active supplier relation for
    // this tenant/company/product/currency. Header and line helpers below then
    // revalidate vendor, product, UOM, currency, and every persisted relation.
    let supplier_authorized = ctx.db.product_supplier_info().iter().any(|info| {
        info.organization_id == organization_id
            && info.is_active
            && info.partner_id == params.partner_id
            && (info.product_id == Some(params.product_id)
                || info.product_tmpl_id == Some(params.product_id))
            && info.currency_id == params.currency_id
            && (info.company_id.is_none() || info.company_id == Some(params.company_id))
    });
    if !supplier_authorized {
        return Err(
            "No active company-compatible supplier relation authorizes this replenishment demand"
                .to_string(),
        );
    }

    let service_metadata = Some(
        serde_json::json!({
            "replenishment_rule_id": params.rule_id,
            "service_path": "scheduled_replenishment",
            "service_actor": ctx.sender().to_string(),
        })
        .to_string(),
    );
    let order_id = create_purchase_order_record_impl(
        ctx,
        organization_id,
        CreatePurchaseOrderParams {
            company_id: Some(params.company_id),
            partner_id: params.partner_id,
            currency_id: params.currency_id,
            origin: Some(format!("REPLENISH-{}", params.rule_id)),
            partner_ref: Some(format!("RPL-{}", params.rule_id)),
            notes: Some("Auto replenishment purchase demand".to_string()),
            date_planned: params.date_planned,
            payment_term_id: None,
            fiscal_position_id: None,
            incoterm_id: None,
            incoterm_location: None,
            user_id: None,
            invoice_ids: vec![],
            picking_ids: vec![],
            message_follower_ids: vec![],
            message_ids: vec![],
            activity_ids: vec![],
            is_quantity_copy: None,
            metadata: service_metadata.clone(),
        },
        false,
        false,
    )?;

    let line_id = add_purchase_order_line_impl(
        ctx,
        organization_id,
        order_id,
        AddPurchaseOrderLineParams {
            product_id: params.product_id,
            quantity: params.quantity,
            uom_id: params.uom_id,
            price_unit: params.price_unit,
            discount: 0.0,
            tax_ids: vec![],
            name: Some(format!("Replenish product {}", params.product_id)),
            sequence: Some(10),
            display_type: None,
            product_variant_id: None,
            account_analytic_id: None,
            date_planned: params.date_planned,
            propagate_cancel: Some(true),
            lot_id: None,
            metadata: service_metadata,
        },
        false,
    )?;

    Ok((order_id, line_id))
}

/// Remove a line from a purchase order
#[reducer]
pub fn remove_purchase_order_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order_line", "delete")?;

    let line = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase order line not found")?;

    let order = validate_order_in_organization(ctx, organization_id, line.order_id)?;
    require_line_matches_order(&line, &order)?;

    if order.state != PoState::Draft {
        return Err("Can only remove lines from draft purchase orders".to_string());
    }

    let order_id = line.order_id;
    ctx.db.purchase_order_line().id().delete(&line_id);

    compute_purchase_order_totals(ctx, organization_id, order_id)?;
    update_po_receipt_status(ctx, organization_id, order_id)?;
    update_po_invoice_status(ctx, organization_id, order_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "remove_purchase_order_line",
        AuditLogParams {
            company_id: Some(order.company_id),
            table_name: "purchase_order_line",
            record_id: line_id,
            action: "DELETE",
            old_values: Some(
                serde_json::json!({ "line_id": line_id, "action": "deleted" }).to_string(),
            ),
            new_values: None,
            changed_fields: vec!["id".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Line {} removed from purchase order {}", line_id, order.id);
    Ok(())
}

/// Update an existing draft purchase order line (quantity, price, product, UoM, etc.).
#[reducer]
pub fn update_purchase_order_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    params: UpdatePurchaseOrderLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order_line", "write")?;

    let line = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase order line not found")?;

    if line.organization_id != organization_id {
        return Err("Line does not belong to this organization".to_string());
    }

    let order = validate_order_in_organization(ctx, organization_id, line.order_id)?;
    require_line_matches_order(&line, &order)?;

    if order.is_locked {
        return Err("Purchase order is locked".to_string());
    }

    if order.state != PoState::Draft {
        return Err("Can only update lines on draft purchase orders".to_string());
    }

    let product_id = params.product_id.unwrap_or(line.product_id);
    let quantity = params.quantity.unwrap_or(line.product_qty);
    let uom_id = params.uom_id.unwrap_or(line.product_uom);
    let price_unit = params.price_unit.unwrap_or(line.price_unit);

    if !quantity.is_finite() || quantity <= 0.0 || !price_unit.is_finite() {
        return Err(
            "Purchase order line quantity must be positive and price must be finite".to_string(),
        );
    }

    require_product_and_uom_in_organization(ctx, organization_id, product_id, uom_id)?;
    if let Some(tax_ids) = &params.tax_ids {
        require_purchase_taxes(ctx, organization_id, order.company_id, tax_ids)?;
    }
    let product_variant_id = params.product_variant_id.or(line.product_variant_id);
    let account_analytic_id = params.account_analytic_id.or(line.account_analytic_id);
    let lot_id = params.lot_id.or(line.lot_id);
    require_product_variant_for_product(ctx, organization_id, product_id, product_variant_id)?;
    require_analytic_account(ctx, organization_id, order.company_id, account_analytic_id)?;
    require_lot_for_product_and_company(
        ctx,
        organization_id,
        order.company_id,
        product_id,
        lot_id,
    )?;

    // Tax identities are not retained on legacy PO lines. Repricing a taxed
    // line without explicit identities would manufacture new aggregate evidence.
    let (subtotal, tax, total) = match &params.tax_ids {
        Some(ids) => purchase_line_amounts(ctx, ids, quantity * price_unit)?,
        None if params.quantity.is_some() || params.price_unit.is_some() => {
            if line.price_tax.abs() > 1e-8 {
                return Err(
                    "Taxed PO line repricing requires explicit purchase tax identities".into(),
                );
            }
            let subtotal = quantity * price_unit;
            (subtotal, 0.0, subtotal)
        }
        None => (line.price_subtotal, line.price_tax, line.price_total),
    };

    let date_planned = params.date_planned.or(line.date_planned);
    let display_type = params.display_type.or(line.display_type.clone());
    let propagate_cancel = params.propagate_cancel.unwrap_or(line.propagate_cancel);
    let metadata = params.metadata.or(line.metadata.clone());
    let order_id = line.order_id;
    let company_id = order.company_id;
    let old_qty = line.product_qty;
    let old_price = line.price_unit;

    let history = |source: &PurchaseOrderLine| {
        history_fields!(
            source,
            product_id,
            product_qty,
            product_uom,
            price_unit,
            date_planned,
            price_subtotal,
            price_tax,
            price_total,
            qty_to_invoice
        )
    };
    let history_before = history(&line);
    ctx.db.purchase_order_line().id().update(PurchaseOrderLine {
        product_id,
        product_qty: quantity,
        product_uom_qty: quantity,
        product_uom: uom_id,
        price_unit,
        price_subtotal: subtotal,
        price_tax: tax,
        price_total: total,
        date_planned,
        product_variant_id,
        account_analytic_id,
        display_type,
        propagate_cancel,
        lot_id,
        metadata,
        qty_to_invoice: (quantity - line.qty_invoiced).max(0.0),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..line
    });

    compute_purchase_order_line_totals(ctx, organization_id, order_id)?;
    compute_purchase_order_totals(ctx, organization_id, order_id)?;
    update_po_receipt_status(ctx, organization_id, order_id)?;
    update_po_invoice_status(ctx, organization_id, order_id)?;

    let saved = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase line missing after totals")?;
    write_business_audit(
        ctx,
        organization_id,
        "update_purchase_order_line",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order_line",
            record_id: line_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "product_qty": old_qty,
                    "price_unit": old_price,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "product_qty": quantity,
                    "price_unit": price_unit,
                    "product_id": product_id,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "product_qty".to_string(),
                "price_unit".to_string(),
                "product_id".to_string(),
            ],
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    log::info!("Purchase order line {} updated", line_id);
    Ok(())
}

/// Explicitly clear one nullable purchase-order line relation/value.
#[reducer]
pub fn clear_purchase_order_line_field(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    field: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order_line", "write")?;
    let mut line = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&line_id)
        .ok_or("Purchase order line not found")?;
    if line.organization_id != organization_id {
        return Err("Line does not belong to this organization".to_string());
    }
    let order = validate_order_in_organization(ctx, organization_id, line.order_id)?;
    require_line_matches_order(&line, &order)?;
    if order.is_locked || order.state != PoState::Draft {
        return Err("Only lines on unlocked draft purchase orders can be cleared".to_string());
    }
    match field.trim() {
        "date_planned" => line.date_planned = None,
        "product_variant" => line.product_variant_id = None,
        "analytic_account" => line.account_analytic_id = None,
        "display_type" => line.display_type = None,
        "lot" => line.lot_id = None,
        "metadata" => line.metadata = None,
        _ => return Err("Unsupported purchase-order-line clear field".to_string()),
    }
    line.write_uid = ctx.sender();
    line.write_date = ctx.timestamp;
    ctx.db.purchase_order_line().id().update(line);
    write_business_audit(
        ctx,
        organization_id,
        "clear_purchase_order_line_field",
        AuditLogParams {
            company_id: Some(order.company_id),
            table_name: "purchase_order_line",
            record_id: line_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(format!(r#"{{"cleared":"{field:?}"}}"#)),
            changed_fields: vec![format!("{field:?}")],
            metadata: None,
        },
    )?;
    Ok(())
}
