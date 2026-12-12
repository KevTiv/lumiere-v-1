//! Bind normalized BOM demand to exact stock quants within the reducer transaction.
//! The existing server-managed components_availability field is never accepted
//! from create, update or import parameters. User metadata is not authority.

use super::bill_of_materials::mrp_bom_line;
use super::costing::material_cost_snapshot;
use super::farm_processing::FarmProcessingInput;
use super::manufacturing_orders::{mrp_production, MrpProduction};
use super::material_availability::{available, require_stock};
use super::relations::{
    require_bom_in_company, require_location_for_manufacturing, require_product_for_manufacturing,
    require_uom_in_org, validate_positive_qty,
};
use crate::core::reference::convert_uom_quantity;
use crate::inventory::stock::{
    location_blocks_atp, reserve_stock_quant, stock_quant, unreserve_stock_quant_internal,
    StockQuant, StockQuantReserveParams, StockQuantUnreserveParams,
};
use crate::inventory::tracking::stock_production_lot;
use serde::{Deserialize, Serialize};
use spacetimedb::{ReducerContext, Timestamp};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, PartialEq)]
struct Allocation {
    quant_id: u64,
    lot_id: Option<u64>,
    stock_uom_id: u64,
    // Preserve fractional stock quantities exactly on JSON round trips.
    quantity_bits: u64,
}

impl Allocation {
    fn quantity(&self) -> f64 {
        f64::from_bits(self.quantity_bits)
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Reservation {
    #[serde(rename = "mo_materials_v1")]
    allocations: BTreeMap<u64, Allocation>,
}

fn read_reservation(mo: &MrpProduction) -> Result<Option<Reservation>, String> {
    if mo.reservation_state != "reserved" {
        return Ok(None);
    }
    let reservation: Reservation = serde_json::from_str(&mo.components_availability)
        .map_err(|_| "Invalid manufacturing reservation payload")?;
    if reservation.allocations.is_empty() {
        return Err("Missing manufacturing reservation allocations".into());
    }
    for held in reservation.allocations.values() {
        validate_positive_qty(held.quantity(), "reserved component quantity")?;
    }
    Ok(Some(reservation))
}

/// Other inventory operations may only release reservations above this floor.
/// Filter by the existing company index, then look up only the matching product.
pub(crate) fn reservation_floor(
    ctx: &ReducerContext,
    quant: &StockQuant,
    releasing_mo: Option<u64>,
) -> Result<f64, String> {
    if quant.reserved_quantity == 0.0 {
        return Ok(0.0);
    }
    let mut total = 0.0;
    for mo in ctx
        .db
        .mrp_production()
        .mrp_production_by_company()
        .filter(&quant.company_id)
        .filter(|mo| {
            mo.organization_id == quant.organization_id
                && mo.location_src_id == quant.location_id
                && Some(mo.id) != releasing_mo
                && mo.reservation_state == "reserved"
        })
    {
        if let Some(reservation) = read_reservation(&mo)? {
            if let Some(held) = reservation.allocations.get(&quant.product_id) {
                if held.quant_id == quant.id {
                    total += held.quantity();
                }
            }
        }
    }
    Ok(total)
}

struct Demand {
    quantity: f64,
    stock_uom_id: u64,
    lot_tracked: bool,
    exact_lot: Option<u64>,
}

pub(super) struct MaterialLine {
    pub product_id: u64,
    pub product_tmpl_id: u64,
    pub stock_uom_id: u64,
    pub quantity: f64,
    pub lot_id: Option<u64>,
    pub unit_cost: f64,
    pub cost_metadata: String,
}

pub(super) struct MaterialPlan {
    reservation: Reservation,
    pub lines: Vec<MaterialLine>,
}

fn eligible_lot(ctx: &ReducerContext, mo: &MrpProduction, quant: &StockQuant) -> Option<i64> {
    let lot = ctx.db.stock_production_lot().id().find(&quant.lot_id?)?;
    let use_at = mo.date_planned_start.max(ctx.timestamp);
    if lot.organization_id != mo.organization_id
        || lot.company_id != mo.company_id
        || lot.product_id != quant.product_id
        || lot.is_locked
        || lot.is_scrap
        || lot.location_id.is_some_and(|id| id != mo.location_src_id)
        || lot.product_variant_id.is_some()
        || lot.package_id.is_some()
        || lot.owner_id.is_some()
        || lot.expiration_date.is_some_and(|date| date <= use_at)
        || lot.removal_date.is_some_and(|date| date <= use_at)
    {
        return None;
    }
    Some(
        lot.expiration_date
            .map_or(i64::MAX, Timestamp::to_micros_since_unix_epoch),
    )
}

fn source_matches(mo: &MrpProduction, q: &StockQuant) -> bool {
    q.organization_id == mo.organization_id
        && q.company_id == mo.company_id
        && q.location_id == mo.location_src_id
        && q.product_variant_id.is_none()
        && q.package_id.is_none()
        && q.owner_id.is_none()
}

// Each product is sourced from one unambiguous quant. For lot tracking the
// earliest eligible expiry that can cover the entire demand wins. Never split
// lots or silently substitute another lot on retry.
fn select_source(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    product_id: u64,
    demand: &Demand,
    held: Option<&Allocation>,
) -> Result<StockQuant, String> {
    let mut selected: Option<(i64, StockQuant)> = None;
    let mut best: f64 = 0.0;
    let mut seen = std::collections::BTreeSet::new();
    for q in ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            source_matches(mo, q)
                && !q.is_outdated
                && q.lot_id.is_some() == demand.lot_tracked
                && demand.exact_lot.is_none_or(|id| q.lot_id == Some(id))
        })
    {
        let expiry = if demand.lot_tracked {
            let Some(expiry) = eligible_lot(ctx, mo, &q) else {
                continue;
            };
            expiry
        } else {
            i64::MAX
        };
        if !seen.insert(q.lot_id) {
            return Err(format!("Ambiguous source quants for material {product_id}"));
        }
        if held.is_some_and(|h| h.quant_id != q.id || h.lot_id != q.lot_id) {
            continue;
        }
        let free = available(
            q.quantity,
            q.reserved_quantity,
            q.available_quantity,
            held.map_or(0.0, Allocation::quantity),
        )?;
        best = best.max(free);
        if free >= demand.quantity
            && selected.as_ref().is_none_or(|(date, current)| {
                (expiry, q.lot_id, q.id) < (*date, current.lot_id, current.id)
            })
        {
            selected = Some((expiry, q));
        }
    }
    require_stock(product_id, demand.quantity, best).map_err(|error| {
        if demand.lot_tracked {
            format!("{error} (one eligible lot required, split lots unsupported)")
        } else {
            error
        }
    })?;
    selected
        .map(|(_, q)| q)
        .ok_or_else(|| "No eligible source quant".into())
}

pub(super) fn plan(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    farm: Option<&FarmProcessingInput>,
) -> Result<MaterialPlan, String> {
    let organization_id = mo.organization_id;
    let company_id = mo.company_id;
    let bom_id = mo.bom_id.ok_or("A BOM is required to reserve materials")?;
    let source =
        require_location_for_manufacturing(ctx, organization_id, mo.location_src_id, "MO source")?;
    if source.company_id.is_some_and(|id| id != company_id)
        || !matches!(source.usage.as_str(), "internal" | "production")
        || location_blocks_atp(ctx, source.id)
    {
        return Err("MO source is outside the company or blocked for reservations".into());
    }
    let existing = read_reservation(mo)?;
    let bom = require_bom_in_company(
        ctx,
        organization_id,
        company_id,
        bom_id,
        "MO consumption BOM",
    )?;
    if bom.product_id != mo.product_id {
        return Err("MO BOM product does not match the manufacturing order product".into());
    }
    validate_positive_qty(bom.product_qty, "BOM base quantity")?;
    validate_positive_qty(mo.product_qty, "manufacturing order quantity")?;
    // The converter intentionally short-circuits equal unit IDs. Validate those
    // references too, including units archived after this order was confirmed.
    require_uom_in_org(ctx, organization_id, mo.product_uom_id, "MO output")?;
    let normalized_mo_qty = convert_uom_quantity(
        ctx,
        organization_id,
        mo.product_uom_id,
        bom.product_uom_id,
        mo.product_qty,
        Some(mo.product_id),
    )?;
    validate_positive_qty(normalized_mo_qty, "BOM normalized production quantity")?;
    let mut bom_lines: Vec<_> = ctx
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

    bom_lines.sort_by_key(|line| (line.sequence, line.id));
    let mut demands = BTreeMap::<u64, Demand>::new();
    let mut lines = Vec::new();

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
        require_uom_in_org(ctx, organization_id, component.uom_id, "Component stock")?;
        let (required_qty, lot_id) = if let Some(farm) = farm {
            let lot =
                farm.material_lot(ctx, mo, component.id, component.uom_id, &component.tracking)?;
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

        let lot_tracked = match component.tracking.to_ascii_lowercase().as_str() {
            "lot" => true,
            "serial" => return Err("Serial-tracked component allocation is unsupported".into()),
            "none" | "" => false,
            _ => return Err("Unsupported component tracking mode".into()),
        };
        let demand = demands.entry(component.id).or_insert(Demand {
            quantity: 0.0,
            stock_uom_id: component.uom_id,
            lot_tracked,
            exact_lot: lot_id,
        });
        demand.quantity += required_qty;
        validate_positive_qty(demand.quantity, "total component demand")?;
        lines.push((line, required_qty));
    }

    let mut reservation = Reservation {
        allocations: BTreeMap::new(),
    };
    let mut sources = BTreeMap::new();
    for (product_id, demand) in demands {
        let held = existing
            .as_ref()
            .and_then(|r| r.allocations.get(&product_id));
        let source = select_source(ctx, mo, product_id, &demand, held)?;
        reservation.allocations.insert(
            product_id,
            Allocation {
                quant_id: source.id,
                lot_id: source.lot_id,
                stock_uom_id: demand.stock_uom_id,
                quantity_bits: demand.quantity.to_bits(),
            },
        );
        sources.insert(product_id, source);
    }
    if existing.is_some_and(|r| r != reservation) {
        return Err(
            "BOM demand or source changed since reservation. Cancel the order to release stock."
                .into(),
        );
    }
    let mut result = Vec::with_capacity(lines.len());
    for (line, quantity) in lines {
        let source = &sources[&line.product_id];
        let (unit_cost, cost_metadata) = material_cost_snapshot(ctx, mo, source, quantity)?;
        result.push(MaterialLine {
            product_id: line.product_id,
            product_tmpl_id: line.product_tmpl_id,
            stock_uom_id: reservation.allocations[&line.product_id].stock_uom_id,
            lot_id: source.lot_id,
            quantity,
            unit_cost,
            cost_metadata,
        });
    }
    Ok(MaterialPlan {
        reservation,
        lines: result,
    })
}

impl MaterialPlan {
    pub(super) fn reserve(
        &self,
        ctx: &ReducerContext,
        mo: &mut MrpProduction,
    ) -> Result<(), String> {
        if self.lines.is_empty() {
            return Err("Cannot reserve an empty BOM".into());
        }
        if mo.reservation_state != "none"
            || !mo.components_availability.is_empty()
            || mo.components_availability_state != "none"
            || mo.availability != "none"
        {
            return Err("Order already has a conflicting material availability record".into());
        }
        mo.components_availability =
            serde_json::to_string(&self.reservation).map_err(|e| e.to_string())?;
        for allocation in self.reservation.allocations.values() {
            reserve_stock_quant(
                ctx,
                mo.organization_id,
                allocation.quant_id,
                StockQuantReserveParams {
                    company_id: Some(mo.company_id),
                    reserve_qty: allocation.quantity(),
                },
            )?;
        }
        mo.availability = "available".into();
        mo.components_availability_state = "available".into();
        mo.reservation_state = "reserved".into();
        Ok(())
    }

    /// Deduct each aggregate once, keeping a distinct costed raw move per BOM line.
    pub(super) fn consume_stock(&self, ctx: &ReducerContext) -> Result<(), String> {
        for allocation in self.reservation.allocations.values() {
            let source = ctx
                .db
                .stock_quant()
                .id()
                .find(&allocation.quant_id)
                .ok_or("Material quant disappeared")?;
            let quantity = source.quantity - allocation.quantity();
            let available_quantity = quantity - source.reserved_quantity;
            if !available_quantity.is_finite() || available_quantity < 0.0 {
                return Err("Consumption exceeds unreserved material stock".into());
            }
            ctx.db.stock_quant().id().update(StockQuant {
                quantity,
                available_quantity,
                value: quantity * source.cost,
                inventory_quantity: quantity,
                inventory_diff_quantity: source.available_quantity - available_quantity,
                user_id: Some(ctx.sender()),
                inventory_date: Some(ctx.timestamp),
                ..source
            });
        }
        Ok(())
    }
}

/// Cancellation uses the original IDs even if the BOM changed or the lot expired.
pub(super) fn release(
    ctx: &ReducerContext,
    mo: &mut MrpProduction,
    next_state: &str,
) -> Result<(), String> {
    let Some(reservation) = read_reservation(mo)? else {
        return Ok(());
    };
    for (&product_id, held) in &reservation.allocations {
        let quant = ctx
            .db
            .stock_quant()
            .id()
            .find(&held.quant_id)
            .ok_or("Missing reserved material quant")?;
        if !source_matches(mo, &quant)
            || quant.product_id != product_id
            || quant.lot_id != held.lot_id
            || quant.reserved_quantity < held.quantity()
        {
            return Err("Reserved material identity or balance changed".into());
        }
    }
    for held in reservation.allocations.values() {
        unreserve_stock_quant_internal(
            ctx,
            mo.organization_id,
            held.quant_id,
            StockQuantUnreserveParams {
                company_id: Some(mo.company_id),
                unreserve_qty: held.quantity(),
            },
            Some(mo.id),
        )?;
    }
    mo.reservation_state = next_state.into();
    mo.availability = "none".into();
    mo.components_availability_state = "none".into();
    mo.components_availability.clear();
    Ok(())
}
