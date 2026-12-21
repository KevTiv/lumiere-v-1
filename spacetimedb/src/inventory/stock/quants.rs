//! Stock quant reducer implementations (create, update quantity, reserve, unreserve).

use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::core::organization::company_id_from_scope;
use crate::core::reference::currency;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::manufacturing::material_availability::remaining_reserved;
use crate::manufacturing::material_reservation::reservation_floor;

use super::loaders::{require_finite_qty, require_location_in_org, require_product_in_org};
use super::params::{
    CreateStockQuantParams, StockQuantReserveParams, StockQuantUnreserveParams,
    UpdateStockQuantQuantityParams,
};
use super::tables::{stock_quant, StockQuant};
use super::tracking::{
    enforce_tracking_on_quant_reserve, ensure_lot_for_product, product_tracking_mode,
    release_reserved_serials, whole_unit_qty,
};

pub(super) fn create_stock_quant_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockQuantParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "stock_quant", "create")?;

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    assert_inventory_writable(ctx, organization_id, company_id)?;

    // Finite-input guard
    require_finite_qty(params.quantity, "quantity")?;
    require_finite_qty(params.reserved_quantity, "reserved_quantity")?;
    require_finite_qty(params.cost, "cost")?;

    // Reservation invariants
    if params.reserved_quantity < 0.0 {
        return Err("reserved_quantity cannot be negative".to_string());
    }
    if params.reserved_quantity > params.quantity {
        return Err(format!(
            "reserved_quantity ({:.4}) cannot exceed quantity ({:.4})",
            params.reserved_quantity, params.quantity
        ));
    }

    require_product_in_org(ctx, organization_id, params.product_id)?;
    require_location_in_org(ctx, organization_id, params.location_id)?;
    if let Some(lot_id) = params.lot_id {
        ensure_lot_for_product(ctx, organization_id, company_id, params.product_id, lot_id)?;
    }

    // Validate currency is active if provided
    if let Some(currency_id) = params.currency_id {
        let currency_active = ctx
            .db
            .currency()
            .id()
            .find(&currency_id)
            .map(|c| c.active)
            .unwrap_or(false);
        if !currency_active {
            return Err(format!("currency {} not found or not active", currency_id));
        }
    }

    // Recompute derived fields server-side; ignore caller-supplied projections
    let available_quantity = params.quantity - params.reserved_quantity;
    let value = params.quantity * params.cost;

    let quant = ctx.db.stock_quant().insert(StockQuant {
        id: 0,
        organization_id,
        product_id: params.product_id,
        product_variant_id: params.product_variant_id,
        location_id: params.location_id,
        lot_id: params.lot_id,
        package_id: params.package_id,
        owner_id: params.owner_id,
        company_id,
        quantity: params.quantity,
        reserved_quantity: params.reserved_quantity,
        available_quantity,
        in_date: params.in_date,
        inventory_quantity: params.inventory_quantity,
        inventory_diff_quantity: params.inventory_diff_quantity,
        inventory_quantity_set: params.inventory_quantity_set,
        is_outdated: params.is_outdated,
        user_id: params.user_id,
        inventory_date: params.inventory_date,
        cost: params.cost,
        value,
        cost_method: params.cost_method,
        accounting_date: params.accounting_date,
        currency_id: params.currency_id,
        accounting_entry_ids: params.accounting_entry_ids,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_stock_quant",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_quant",
            record_id: quant.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "product_id": quant.product_id,
                    "location_id": quant.location_id,
                    "quantity": quant.quantity,
                })
                .to_string(),
            ),
            changed_fields: vec!["quantity".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn update_stock_quant_quantity_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: UpdateStockQuantQuantityParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let quant = ctx
        .db
        .stock_quant()
        .id()
        .find(&quant_id)
        .ok_or("Quant not found")?;

    check_permission(ctx, organization_id, "stock_quant", "write")?;

    if quant.company_id != company_id {
        return Err("Quant does not belong to this company".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    require_finite_qty(params.quantity, "quantity")?;

    if params.quantity < quant.reserved_quantity {
        return Err(format!(
            "Cannot set quantity {:.4} below reserved quantity {:.4}",
            params.quantity, quant.reserved_quantity
        ));
    }

    let quantity = params.quantity;
    let available_quantity = quantity - quant.reserved_quantity;
    let value = quantity * quant.cost;

    ctx.db.stock_quant().id().update(StockQuant {
        quantity,
        available_quantity,
        value,
        ..quant.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_stock_quant_quantity",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_quant",
            record_id: quant_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "quantity": quant.quantity }).to_string()),
            new_values: Some(serde_json::json!({ "quantity": quantity }).to_string()),
            changed_fields: vec!["quantity".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(super) fn reserve_stock_quant_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: StockQuantReserveParams,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let quant = ctx
        .db
        .stock_quant()
        .id()
        .find(&quant_id)
        .ok_or("Quant not found")?;

    check_permission(ctx, organization_id, "stock_quant", "write")?;

    if quant.company_id != company_id {
        return Err("Quant does not belong to this company".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    let reserve_qty = params.reserve_qty;
    require_finite_qty(reserve_qty, "reserve_qty")?;
    if reserve_qty < 0.0 {
        return Err(
            "reserve_qty must be non-negative; use unreserve_stock_quant to reduce reservations"
                .to_string(),
        );
    }

    let new_reserved = quant.reserved_quantity + reserve_qty;
    if new_reserved > quant.quantity {
        return Err("Cannot reserve more than available quantity".to_string());
    }

    enforce_tracking_on_quant_reserve(
        ctx,
        organization_id,
        company_id,
        quant.product_id,
        quant.lot_id,
        quant.location_id,
        reserve_qty,
    )?;

    let available_quantity = quant.quantity - new_reserved;

    ctx.db.stock_quant().id().update(StockQuant {
        reserved_quantity: new_reserved,
        available_quantity,
        ..quant.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "reserve_stock_quant",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_quant",
            record_id: quant_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "reserved_quantity": quant.reserved_quantity }).to_string(),
            ),
            new_values: Some(serde_json::json!({ "reserved_quantity": new_reserved }).to_string()),
            changed_fields: vec!["reserved_quantity".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

pub(crate) fn unreserve_stock_quant_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: StockQuantUnreserveParams,
    releasing_mo: Option<u64>,
) -> Result<(), String> {
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    let quant = ctx
        .db
        .stock_quant()
        .id()
        .find(&quant_id)
        .ok_or("Quant not found")?;

    check_permission(ctx, organization_id, "stock_quant", "write")?;

    if quant.company_id != company_id {
        return Err("Quant does not belong to this company".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    let unreserve_qty = params.unreserve_qty;
    require_finite_qty(unreserve_qty, "unreserve_qty")?;
    if unreserve_qty < 0.0 {
        return Err("unreserve_qty must be non-negative".to_string());
    }

    let new_reserved = remaining_reserved(
        quant.reserved_quantity,
        unreserve_qty,
        reservation_floor(ctx, &quant, releasing_mo)?,
    )?;
    // Manufacturing never reserves serials. A tracking change after reservation
    // must not release somebody else's serial assignments on cancellation.
    if releasing_mo.is_none() && product_tracking_mode(ctx, quant.product_id)? == "serial" {
        let n = whole_unit_qty(unreserve_qty, quant.product_id)?;
        let _ = release_reserved_serials(ctx, organization_id, company_id, quant.product_id, n);
    }

    let available_quantity = quant.quantity - new_reserved;

    ctx.db.stock_quant().id().update(StockQuant {
        reserved_quantity: new_reserved,
        available_quantity,
        ..quant.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "unreserve_stock_quant",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_quant",
            record_id: quant_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "reserved_quantity": quant.reserved_quantity }).to_string(),
            ),
            new_values: Some(serde_json::json!({ "reserved_quantity": new_reserved }).to_string()),
            changed_fields: vec!["reserved_quantity".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}
