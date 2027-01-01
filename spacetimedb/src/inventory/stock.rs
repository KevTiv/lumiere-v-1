/// Stock Management — Tables and Reducers
///
/// Tables:
///   - StockQuant
///   - StockMove
///   - StockMoveLine
///   - StockPicking
use spacetimedb::{reducer, ReducerContext, Table};

use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use crate::core::organization::{company_id_from_scope, CompanyScopeParams};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::inventory::tracking::{stock_production_lot, StockProductionLot};
use crate::inventory::warehouse::stock_location;
use crate::manufacturing::material_reservation::reservation_floor;

mod loaders;
mod moves;
mod params;
mod picking_validation;
mod pickings;
mod quant_ops;
mod quants;
mod tables;
mod tracking;

pub use params::*;
pub use tables::*;

pub(crate) use loaders::{
    product_requires_stock, require_active_partner_in_org, require_location_in_org,
    require_picking_in_company, require_product_in_org, require_warehouse_in_org_and_company,
    resolve_customer_stock_location, resolve_supplier_stock_location,
    resolve_warehouse_stock_location,
};
pub(crate) use moves::create_stock_move_internal;
pub(super) use moves::create_stock_move_system;
pub(super) use pickings::{create_stock_picking_for_user, create_stock_picking_system};
pub(crate) use quant_ops::{
    apply_validated_move_to_quants, increase_quant_at_location, increase_quant_at_location_owned,
    reserve_quantity_at_location, to_product_stock_qty, unreserve_quantity_at_location,
};
pub(crate) use quants::unreserve_stock_quant_internal;
pub(crate) use tracking::{ensure_lot_for_product, ensure_serial_usable, location_blocks_atp};

use loaders::require_finite_qty;

/// Move qty into a quarantine/QC location and release reservations (removes from ATP).
pub(crate) fn quarantine_quantity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: Option<u64>,
    source_location_id: u64,
    quarantine_location_id: u64,
    qty: f64,
) -> Result<(), String> {
    if qty <= 0.0 {
        return Ok(());
    }
    if source_location_id == quarantine_location_id {
        return Err("Quarantine location must differ from source location".to_string());
    }

    let src = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .find(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == source_location_id
                && q.lot_id == lot_id
        })
        .ok_or_else(|| {
            format!(
                "No stock quant for product {} at location {} to quarantine",
                product_id, source_location_id
            )
        })?;

    if src.quantity + 1e-9 < qty {
        return Err(format!(
            "Cannot quarantine more than on-hand for product {} (have {}, need {})",
            product_id, src.quantity, qty
        ));
    }

    // Release reservation covering the quarantined qty so it leaves ATP.
    let floor = reservation_floor(ctx, &src, None)?;
    let new_reserved = (src.reserved_quantity - qty).max(floor);
    let new_qty = src.quantity - qty;
    if new_qty < floor {
        return Err("Cannot quarantine components reserved for manufacturing".into());
    }
    let new_available = (new_qty - new_reserved).max(0.0);

    if new_qty <= 1e-9 && new_reserved == 0.0 {
        ctx.db.stock_quant().id().delete(&src.id);
    } else {
        ctx.db.stock_quant().id().update(StockQuant {
            quantity: new_qty,
            reserved_quantity: new_reserved,
            available_quantity: new_available,
            value: new_qty * src.cost,
            ..src.clone()
        });
    }

    // Resolve at most one existing destination quant with the same stock identity.
    // Duplicate compatible quants are an invariant violation: never merge into
    // whichever one the iterator visits first.
    let mut matching_destinations = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == quarantine_location_id
                && q.lot_id == lot_id
        });
    let dest_id = matching_destinations.next().map(|q| q.id);
    if matching_destinations.next().is_some() {
        return Err(format!(
            "Multiple destination quants match product {} at quarantine location {}",
            product_id, quarantine_location_id
        ));
    }

    let destination_quant_id = match dest_id {
        Some(did) => {
            let dest = ctx
                .db
                .stock_quant()
                .id()
                .find(&did)
                .ok_or("Quarantine destination quant disappeared")?;
            let dq = dest.quantity + qty;
            // Quarantined stock is never ATP-available even if co-located.
            ctx.db.stock_quant().id().update(StockQuant {
                quantity: dq,
                available_quantity: 0.0,
                reserved_quantity: 0.0,
                value: dq * dest.cost,
                ..dest
            });
            did
        }
        None => {
            let inserted = ctx.db.stock_quant().insert(StockQuant {
                id: 0,
                organization_id,
                product_id,
                product_variant_id: src.product_variant_id,
                location_id: quarantine_location_id,
                lot_id,
                package_id: src.package_id,
                owner_id: src.owner_id,
                company_id,
                quantity: qty,
                reserved_quantity: 0.0,
                available_quantity: 0.0,
                in_date: Some(ctx.timestamp),
                inventory_quantity: qty,
                inventory_diff_quantity: 0.0,
                inventory_quantity_set: true,
                is_outdated: false,
                user_id: Some(ctx.sender()),
                inventory_date: Some(ctx.timestamp),
                cost: src.cost,
                value: qty * src.cost,
                cost_method: src.cost_method.clone(),
                accounting_date: None,
                currency_id: src.currency_id,
                accounting_entry_ids: vec![],
                metadata: Some(r#"{"quarantine":true}"#.to_string()),
            });
            inserted.id
        }
    };

    // Capture the exact quant outcomes: the source tombstone is retained when
    // the quarantine empties it, mirroring move_stock_quant's commit shape.
    let mut changed_quants: Vec<RowChange> = Vec::with_capacity(2);
    if let Some(source_after) = ctx.db.stock_quant().id().find(&src.id) {
        changed_quants.push(RowChange::upsert_stdb_row(
            "stock_quant",
            serde_json::json!({"id": source_after.id}),
            &source_after,
        )?);
    } else {
        changed_quants.push(RowChange::delete(
            "stock_quant",
            serde_json::json!({"id": src.id}),
        ));
    }
    let destination_after = ctx
        .db
        .stock_quant()
        .id()
        .find(&destination_quant_id)
        .ok_or("Quarantine destination quant disappeared before commit recording")?;
    changed_quants.push(RowChange::upsert_stdb_row(
        "stock_quant",
        serde_json::json!({"id": destination_after.id}),
        &destination_after,
    )?);

    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.fail_quality_check".to_string(),
            correlation_id: format!(
                "stock-quant:{}:quarantine-to:{}",
                src.id, quarantine_location_id
            ),
            changes: changed_quants,
        },
    )?;

    Ok(())
}

// ── Reducers ─────────────────────────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: STOCK QUANT
// ══════════════════════════════════════════════════════════════════════════════

#[reducer]
pub fn create_stock_quant(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockQuantParams,
) -> Result<(), String> {
    quants::create_stock_quant_impl(ctx, organization_id, params)
}

#[reducer]
pub fn update_stock_quant_quantity(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: UpdateStockQuantQuantityParams,
) -> Result<(), String> {
    quants::update_stock_quant_quantity_impl(ctx, organization_id, quant_id, params)
}

#[reducer]
pub fn reserve_stock_quant(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: StockQuantReserveParams,
) -> Result<(), String> {
    quants::reserve_stock_quant_impl(ctx, organization_id, quant_id, params)
}

#[reducer]
pub fn unreserve_stock_quant(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: StockQuantUnreserveParams,
) -> Result<(), String> {
    unreserve_stock_quant_internal(ctx, organization_id, quant_id, params, None)
}

#[reducer]
pub fn move_stock_quant(
    ctx: &ReducerContext,
    organization_id: u64,
    quant_id: u64,
    params: MoveStockQuantParams,
) -> Result<(), String> {
    let mut business_audit_changes = Vec::new();
    check_permission(ctx, organization_id, "stock_quant", "write")?;
    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;

    require_finite_qty(params.quantity, "quantity")?;
    if params.quantity <= 0.0 {
        return Err("Quantity must be positive".to_string());
    }

    let src = ctx
        .db
        .stock_quant()
        .id()
        .find(&quant_id)
        .ok_or("Quant not found")?;

    if src.organization_id != organization_id {
        return Err("Quant does not belong to this organization".to_string());
    }
    if src.company_id != company_id {
        return Err("Quant does not belong to this company".to_string());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;

    if params.dest_location_id == src.location_id {
        return Ok(());
    }

    // Validate destination location belongs to org and is active
    let dest_loc = ctx
        .db
        .stock_location()
        .id()
        .find(&params.dest_location_id)
        .ok_or("Destination location not found")?;
    if dest_loc.organization_id != organization_id {
        return Err("Destination location does not belong to this organization".to_string());
    }
    if !dest_loc.active {
        return Err(format!(
            "Destination location {} is not active",
            params.dest_location_id
        ));
    }

    if params.quantity > src.available_quantity {
        return Err("Cannot move more than available quantity (unreserve first)".to_string());
    }

    // A lot-tracked quant carries its lot's org/company/product/lock/expiry
    // integrity into every relocation, not just reservation and picking
    // validate — otherwise a locked or expired lot could be moved freely.
    if let Some(lot_id) = src.lot_id {
        ensure_lot_for_product(ctx, organization_id, company_id, src.product_id, lot_id)?;
    }

    let qty = params.quantity;
    let eps = 1e-9_f64;

    // Resolve at most one existing destination quant with the same stock identity.
    // Duplicate compatible quants are an invariant violation: never choose by iteration order.
    let mut matching_destinations = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&src.product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == params.dest_location_id
                && q.product_variant_id == src.product_variant_id
                && q.lot_id == src.lot_id
                && q.package_id == src.package_id
                && q.owner_id == src.owner_id
        });
    let dest_id = matching_destinations.next().map(|q| q.id);
    if matching_destinations.next().is_some() {
        return Err(format!(
            "Multiple destination quants match source quant {} at location {}",
            quant_id, params.dest_location_id
        ));
    }

    let is_emptying_src = src.reserved_quantity == 0.0 && (src.quantity - qty).abs() <= eps;
    let mut destination_quant_id = dest_id;

    match dest_id {
        Some(did) => {
            let dest = ctx
                .db
                .stock_quant()
                .id()
                .find(&did)
                .ok_or("Destination quant disappeared")?;
            // Guard: destination quant must belong to the same company
            if dest.company_id != company_id {
                return Err("Destination quant does not belong to this company".to_string());
            }
            let new_dest_qty = dest.quantity + qty;
            let new_dest_reserved = dest.reserved_quantity;
            let new_dest_available = new_dest_qty - new_dest_reserved;
            let new_dest_value = new_dest_qty * dest.cost;

            ctx.db.stock_quant().id().update(StockQuant {
                quantity: new_dest_qty,
                available_quantity: new_dest_available,
                value: new_dest_value,
                ..dest.clone()
            });

            if is_emptying_src {
                ctx.db.stock_quant().id().delete(&quant_id);
            } else {
                let new_src_qty = src.quantity - qty;
                let new_src_available = new_src_qty - src.reserved_quantity;
                let new_src_value = new_src_qty * src.cost;
                ctx.db.stock_quant().id().update(StockQuant {
                    quantity: new_src_qty,
                    available_quantity: new_src_available,
                    value: new_src_value,
                    ..src.clone()
                });
            }
        }
        None if is_emptying_src => {
            ctx.db.stock_quant().id().update(StockQuant {
                location_id: params.dest_location_id,
                ..src.clone()
            });
        }
        None => {
            let new_src_qty = src.quantity - qty;
            let new_src_available = new_src_qty - src.reserved_quantity;
            let new_src_value = new_src_qty * src.cost;
            ctx.db.stock_quant().id().update(StockQuant {
                quantity: new_src_qty,
                available_quantity: new_src_available,
                value: new_src_value,
                ..src.clone()
            });

            let inserted_destination = ctx.db.stock_quant().insert(StockQuant {
                id: 0,
                organization_id: src.organization_id,
                product_id: src.product_id,
                product_variant_id: src.product_variant_id,
                location_id: params.dest_location_id,
                lot_id: src.lot_id,
                package_id: src.package_id,
                owner_id: src.owner_id,
                company_id: src.company_id,
                quantity: qty,
                reserved_quantity: 0.0,
                available_quantity: qty,
                in_date: src.in_date,
                inventory_quantity: src.inventory_quantity,
                inventory_diff_quantity: src.inventory_diff_quantity,
                inventory_quantity_set: src.inventory_quantity_set,
                is_outdated: src.is_outdated,
                user_id: src.user_id,
                inventory_date: src.inventory_date,
                cost: src.cost,
                value: qty * src.cost,
                cost_method: src.cost_method.clone(),
                accounting_date: src.accounting_date,
                currency_id: src.currency_id,
                accounting_entry_ids: src.accounting_entry_ids.clone(),
                metadata: src.metadata.clone(),
            });
            destination_quant_id = Some(inserted_destination.id);
        }
    }

    if dest_id.is_none() && is_emptying_src {
        destination_quant_id = Some(quant_id);
    }

    // The lot's own denormalized location is only unambiguous when this move
    // empties the lot's entire presence at the source location. A partial
    // move leaves the lot present at both locations, so the field is left
    // untouched rather than overwritten with a guess.
    if is_emptying_src {
        if let Some(lot_id) = src.lot_id {
            if let Some(lot) = ctx.db.stock_production_lot().id().find(&lot_id) {
                ctx.db
                    .stock_production_lot()
                    .id()
                    .update(StockProductionLot {
                        location_id: Some(params.dest_location_id),
                        write_date: ctx.timestamp,
                        ..lot
                    });
            }
        }
    }

    business_audit_changes.extend(capture_business_audit(
        ctx,
        organization_id,
        "move_stock_quant",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "stock_quant",
            record_id: quant_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "location_id": src.location_id,
                    "quantity": src.quantity,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "dest_location_id": params.dest_location_id,
                    "moved_quantity": qty,
                })
                .to_string(),
            ),
            changed_fields: vec!["location_id".to_string(), "quantity".to_string()],
            metadata: None,
        },
    )?);

    // Capture the exact quant outcomes after the move. The source tombstone
    // is retained when the move empties it; all upserts use the generated SATS
    // serializer so the projection cannot drift to a partial row payload.
    let mut changed_quants: Vec<(u64, RowChange)> = Vec::new();
    if let Some(source_after) = ctx.db.stock_quant().id().find(&quant_id) {
        changed_quants.push((
            source_after.id,
            RowChange::upsert_stdb_row(
                "stock_quant",
                serde_json::json!({"id": source_after.id}),
                &source_after,
            )?,
        ));
    } else {
        changed_quants.push((
            quant_id,
            RowChange::delete("stock_quant", serde_json::json!({"id": quant_id})),
        ));
    }
    if let Some(destination_id) = destination_quant_id {
        if destination_id != quant_id {
            let destination_after = ctx
                .db
                .stock_quant()
                .id()
                .find(&destination_id)
                .ok_or("Destination quant disappeared before commit recording")?;
            changed_quants.push((
                destination_after.id,
                RowChange::upsert_stdb_row(
                    "stock_quant",
                    serde_json::json!({"id": destination_after.id}),
                    &destination_after,
                )?,
            ));
        }
    }
    changed_quants.sort_by_key(|(id, _)| *id);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.move_stock_quant".to_string(),
            correlation_id: format!("stock-quant:{quant_id}:move-to:{}", params.dest_location_id),
            changes: merge_business_audit_changes(
                changed_quants
                    .into_iter()
                    .map(|(_, change)| change)
                    .collect(),
                business_audit_changes,
            )?,
        },
    )?;

    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: STOCK MOVE
// ══════════════════════════════════════════════════════════════════════════════

#[reducer]
pub fn create_stock_move(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockMoveParams,
) -> Result<(), String> {
    create_stock_move_internal(ctx, organization_id, params).map(|_| ())
}

#[reducer]
pub fn confirm_stock_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    moves::confirm_stock_move_impl(ctx, organization_id, move_id, params)
}

#[reducer]
pub fn assign_stock_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    moves::assign_stock_move_impl(ctx, organization_id, move_id, params)
}

#[reducer]
pub fn done_stock_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: DoneStockMoveParams,
) -> Result<(), String> {
    moves::done_stock_move_impl(ctx, organization_id, move_id, params)
}

#[reducer]
pub fn cancel_stock_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    moves::cancel_stock_move_impl(ctx, organization_id, move_id, params)
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: STOCK PICKING
// ══════════════════════════════════════════════════════════════════════════════

#[reducer]
pub fn create_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateStockPickingParams,
) -> Result<(), String> {
    create_stock_picking_for_user(ctx, organization_id, params).map(|_| ())
}

#[reducer]
pub fn confirm_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    pickings::confirm_stock_picking_impl(ctx, organization_id, picking_id, params)
}

#[reducer]
pub fn assign_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    pickings::assign_stock_picking_impl(ctx, organization_id, picking_id, params)
}

/// Release the stock reserved by `assign_stock_picking` and return the picking and its
/// assigned moves to "confirmed". Reserving a picking is `assign_stock_picking`.
#[reducer]
pub fn unreserve_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    pickings::unreserve_stock_picking_impl(ctx, organization_id, picking_id, params)
}

#[reducer]
pub fn validate_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    picking_validation::validate_stock_picking_impl(ctx, organization_id, picking_id, params, false)
}

/// Validate an assigned picking and create a backorder for undelivered residual quantities.
#[reducer]
pub fn validate_stock_picking_backorder(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    picking_validation::validate_stock_picking_impl(ctx, organization_id, picking_id, params, true)
}

#[reducer]
pub fn cancel_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: CompanyScopeParams,
) -> Result<(), String> {
    pickings::cancel_stock_picking_impl(ctx, organization_id, picking_id, params)
}

#[reducer]
pub fn assign_user_to_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: AssignUserToPickingParams,
) -> Result<(), String> {
    pickings::assign_user_to_picking_impl(ctx, organization_id, picking_id, params)
}

/// Edit the header of a draft picking (partner, scheduled date, origin, note).
#[reducer]
pub fn update_stock_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    picking_id: u64,
    params: UpdateStockPickingParams,
) -> Result<(), String> {
    pickings::update_stock_picking_impl(ctx, organization_id, picking_id, params)
}
