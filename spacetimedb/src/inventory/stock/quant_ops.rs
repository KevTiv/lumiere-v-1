//! Low-level stock quant mutation helpers (reserve, unreserve, increase, apply move).

use spacetimedb::{ReducerContext, Table};

use crate::core::reference::convert_uom_quantity;
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::inventory::product::product;
use crate::manufacturing::material_availability::remaining_reserved;
use crate::manufacturing::material_reservation::reservation_floor;

use super::loaders::{
    find_quant_at_location, find_quant_at_location_with_owner_and_lot,
    find_quant_at_location_with_owner_lot_and_cost, product_requires_stock,
};
use super::tables::{stock_quant, StockQuant};
use super::tracking::{
    enforce_tracking_on_quant_reserve, find_lot_quant_at_location, location_blocks_atp,
    product_tracking_mode, release_reserved_serials, whole_unit_qty,
};

/// Convert a quantity expressed in `from_uom_id` into the product's stock UoM.
pub(crate) fn to_product_stock_qty(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    from_uom_id: u64,
    qty: f64,
) -> Result<f64, String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found for UoM conversion")?;
    convert_uom_quantity(
        ctx,
        organization_id,
        from_uom_id,
        product.uom_id,
        qty,
        Some(product_id),
    )
}

/// Reserve qty at a location; fails closed when ATP is short.
/// `qty` must be in the product's stock UoM (`product.uom_id`).
pub(crate) fn reserve_quantity_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    qty: f64,
) -> Result<(), String> {
    if qty <= 0.0 {
        return Ok(());
    }
    assert_inventory_writable(ctx, organization_id, company_id)?;
    if location_blocks_atp(ctx, location_id) {
        return Err(format!(
            "Cannot reserve ATP from quarantine/QC location {}",
            location_id
        ));
    }
    let tracking = product_tracking_mode(ctx, product_id)?;
    let quant = if tracking == "lot" {
        find_lot_quant_at_location(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_id,
            qty,
        )?
    } else {
        find_quant_at_location(ctx, organization_id, company_id, product_id, location_id)
            .ok_or_else(|| {
                format!(
                    "No stock quant for product {} at location {} — cannot reserve",
                    product_id, location_id
                )
            })?
    };

    let new_reserved = quant.reserved_quantity + qty;
    if new_reserved > quant.quantity + 1e-9 {
        return Err(format!(
            "Insufficient available quantity for product {} (need {}, available {})",
            product_id,
            qty,
            (quant.quantity - quant.reserved_quantity).max(0.0)
        ));
    }

    enforce_tracking_on_quant_reserve(
        ctx,
        organization_id,
        company_id,
        product_id,
        quant.lot_id,
        location_id,
        qty,
    )?;

    let available_quantity = quant.quantity - new_reserved;
    ctx.db.stock_quant().id().update(StockQuant {
        reserved_quantity: new_reserved,
        available_quantity,
        ..quant
    });
    Ok(())
}

/// Release a prior reservation without moving on-hand qty.
pub(crate) fn unreserve_quantity_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    qty: f64,
) -> Result<(), String> {
    if qty <= 0.0 {
        return Ok(());
    }
    let Some(quant) =
        find_quant_at_location(ctx, organization_id, company_id, product_id, location_id)
    else {
        return Ok(());
    };

    if product_tracking_mode(ctx, product_id)? == "serial" {
        let n = whole_unit_qty(qty, product_id)?;
        // Best-effort: release what we can without failing cancel paths.
        let _ = release_reserved_serials(ctx, organization_id, company_id, product_id, n);
    }

    let new_reserved = remaining_reserved(
        quant.reserved_quantity,
        qty,
        reservation_floor(ctx, &quant, None)?,
    )?;
    let available_quantity = quant.quantity - new_reserved;
    ctx.db.stock_quant().id().update(StockQuant {
        reserved_quantity: new_reserved,
        available_quantity,
        ..quant
    });
    Ok(())
}

pub(crate) fn increase_quant_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    qty: f64,
    cost: f64,
) -> Result<(), String> {
    let method = crate::inventory::costing::product_for_costing(ctx, product_id)
        .map(|p| crate::inventory::costing::normalize_cost_method(&p.cost_method))
        .unwrap_or_else(|_| "standard".to_string());
    increase_quant_at_location_owned(
        ctx,
        organization_id,
        company_id,
        product_id,
        location_id,
        qty,
        cost,
        None,
        None,
        &method,
    )
}

/// Increase on-hand at a location, optionally under a vendor owner (consignment).
///
/// Cost-method behavior:
/// - `standard` / `average`: merge into an existing quant (average blends unit cost)
/// - `fifo` / `lifo`: merge only when unit cost matches; otherwise insert a new layer
pub(crate) fn increase_quant_at_location_owned(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    qty: f64,
    cost: f64,
    owner_id: Option<u64>,
    lot_id: Option<u64>,
    cost_method: &str,
) -> Result<(), String> {
    if qty <= 0.0 {
        return Ok(());
    }
    let method = crate::inventory::costing::normalize_cost_method(cost_method);
    let layered = method == "fifo" || method == "lifo";

    let merge_target = if layered {
        find_quant_at_location_with_owner_lot_and_cost(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_id,
            owner_id,
            lot_id,
            cost,
        )
    } else {
        find_quant_at_location_with_owner_and_lot(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_id,
            owner_id,
            lot_id,
        )
    };

    if let Some(quant) = merge_target {
        let new_qty = quant.quantity + qty;
        let (new_cost, new_value) = if method == "average" {
            let old_value = quant.value.max(0.0);
            let added = qty * cost;
            let blended = if new_qty > 1e-9 {
                (old_value + added) / new_qty
            } else {
                cost
            };
            (blended, new_qty * blended)
        } else if method == "standard" {
            (cost, new_qty * cost)
        } else {
            // Same-cost merge for fifo/lifo layers.
            (quant.cost, new_qty * quant.cost)
        };
        let available_quantity = if owner_id.is_some() {
            0.0
        } else {
            new_qty - quant.reserved_quantity
        };
        ctx.db.stock_quant().id().update(StockQuant {
            quantity: new_qty,
            available_quantity,
            cost: new_cost,
            value: new_value,
            cost_method: Some(method),
            ..quant
        });
    } else {
        let available_quantity = if owner_id.is_some() { 0.0 } else { qty };
        ctx.db.stock_quant().insert(StockQuant {
            id: 0,
            organization_id,
            product_id,
            product_variant_id: None,
            location_id,
            lot_id,
            package_id: None,
            owner_id,
            company_id,
            quantity: qty,
            reserved_quantity: 0.0,
            available_quantity,
            in_date: Some(ctx.timestamp),
            inventory_quantity: qty,
            inventory_diff_quantity: 0.0,
            inventory_quantity_set: true,
            is_outdated: false,
            user_id: Some(ctx.sender()),
            inventory_date: Some(ctx.timestamp),
            cost,
            value: qty * cost,
            cost_method: Some(method),
            accounting_date: None,
            currency_id: None,
            accounting_entry_ids: vec![],
            metadata: if owner_id.is_some() {
                Some(r#"{"consignment":true}"#.to_string())
            } else {
                None
            },
        });
    }
    Ok(())
}

/// Apply inventory consequences for a validated stock move (outbound consume or inbound receive).
pub(crate) fn apply_validated_move_to_quants(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    location_dest_id: u64,
    qty: f64,
    is_inbound: bool,
    move_price_unit: f64,
    lot_id: Option<u64>,
) -> Result<(), String> {
    if qty <= 0.0 || !product_requires_stock(ctx, product_id) {
        return Ok(());
    }

    if is_inbound {
        let product = crate::inventory::costing::product_for_costing(ctx, product_id)?;
        let method = crate::inventory::costing::normalize_cost_method(&product.cost_method);
        let cost = crate::inventory::costing::resolve_inbound_unit_cost(&product, move_price_unit);
        if let Some(src) =
            find_quant_at_location(ctx, organization_id, company_id, product_id, location_id)
        {
            let take = qty.min(src.quantity);
            if take > 0.0 {
                let new_qty = src.quantity - take;
                let new_reserved = src.reserved_quantity.min(new_qty);
                if new_reserved < reservation_floor(ctx, &src, None)? {
                    return Err("Cannot move components reserved for manufacturing".into());
                }
                ctx.db.stock_quant().id().update(StockQuant {
                    quantity: new_qty,
                    reserved_quantity: new_reserved,
                    available_quantity: new_qty - new_reserved,
                    value: new_qty * src.cost,
                    ..src
                });
            }
        }
        return increase_quant_at_location_owned(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_dest_id,
            qty,
            cost,
            None,
            lot_id,
            &method,
        );
    }

    // Outbound: consume reserved qty at source and transfer to dest.
    // Prefer a lot-matched source quant when the move carries a lot_id.
    let quant = if lot_id.is_some() {
        find_quant_at_location_with_owner_and_lot(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_id,
            None,
            lot_id,
        )
        .or_else(|| {
            find_quant_at_location(ctx, organization_id, company_id, product_id, location_id)
        })
    } else {
        find_quant_at_location(ctx, organization_id, company_id, product_id, location_id)
    }
    .ok_or_else(|| {
        format!(
            "No stock quant for product {} at location {} on validate",
            product_id, location_id
        )
    })?;

    if quant.quantity + 1e-9 < qty {
        return Err(format!(
            "Cannot deliver more than on-hand for product {} (have {}, need {})",
            product_id, quant.quantity, qty
        ));
    }

    let floor = reservation_floor(ctx, &quant, None)?;
    let new_qty = quant.quantity - qty;
    if new_qty < floor {
        return Err("Cannot deliver components reserved for manufacturing".into());
    }
    let new_reserved = (quant.reserved_quantity - qty).max(floor);
    let available_quantity = new_qty - new_reserved;
    let cost = quant.cost;

    if new_qty <= 1e-9 && new_reserved == 0.0 {
        ctx.db.stock_quant().id().delete(&quant.id);
    } else {
        ctx.db.stock_quant().id().update(StockQuant {
            quantity: new_qty,
            reserved_quantity: new_reserved,
            available_quantity,
            value: new_qty * cost,
            ..quant
        });
    }

    if location_dest_id != location_id {
        let method = crate::inventory::costing::product_for_costing(ctx, product_id)
            .map(|p| crate::inventory::costing::normalize_cost_method(&p.cost_method))
            .unwrap_or_else(|_| "standard".to_string());
        increase_quant_at_location_owned(
            ctx,
            organization_id,
            company_id,
            product_id,
            location_dest_id,
            qty,
            cost,
            None,
            lot_id,
            &method,
        )?;
    }
    Ok(())
}
