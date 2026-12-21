//! Stock relation loaders, location resolvers, and quant lookup helpers.

use spacetimedb::{ReducerContext, Table};

use crate::crm::contacts::contact;
use crate::inventory::product::product;
use crate::inventory::warehouse::{stock_location, warehouse};

use super::tables::{stock_picking, stock_quant, StockQuant};

// ── Internal helpers (sales / picking integrity) ─────────────────────────────

/// On-hand location for a warehouse (`lot_stock_id` when set; else warehouse id).
pub(crate) fn resolve_warehouse_stock_location(ctx: &ReducerContext, warehouse_id: u64) -> u64 {
    if let Some(wh) = ctx.db.warehouse().id().find(&warehouse_id) {
        if wh.lot_stock_id > 0 {
            return wh.lot_stock_id;
        }
    }
    warehouse_id
}

/// Partner/supplier virtual location for returns and inbound source legs.
/// Fail-closed: never invent IDs via arithmetic on stock locations.
pub(crate) fn resolve_supplier_stock_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<u64, String> {
    ctx.db
        .stock_location()
        .iter()
        .find(|loc| {
            loc.organization_id == organization_id
                && loc.active
                && loc.usage == "supplier"
                && (loc.company_id.is_none() || loc.company_id == Some(company_id))
        })
        .map(|loc| loc.id)
        .ok_or_else(|| {
            format!(
                "No supplier stock location found for organization {} company {}",
                organization_id, company_id
            )
        })
}

/// Customer virtual location for outbound delivery legs.
/// Fail-closed: never invent IDs via arithmetic on stock locations.
pub(crate) fn resolve_customer_stock_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<u64, String> {
    ctx.db
        .stock_location()
        .iter()
        .find(|loc| {
            loc.organization_id == organization_id
                && loc.active
                && loc.usage == "customer"
                && (loc.company_id.is_none() || loc.company_id == Some(company_id))
        })
        .map(|loc| loc.id)
        .ok_or_else(|| {
            format!(
                "No customer stock location found for organization {} company {}",
                organization_id, company_id
            )
        })
}

/// Storable / consumable products need ATP; services do not.
pub(crate) fn product_requires_stock(ctx: &ReducerContext, product_id: u64) -> bool {
    ctx.db
        .product()
        .id()
        .find(&product_id)
        .map(|p| p.type_ != "service")
        .unwrap_or(true)
}

// ── Relation Loaders ─────────────────────────────────────────────────────────

/// Check that a product exists, belongs to the org, and has not been archived.
pub(crate) fn require_product_in_org(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
) -> Result<(), String> {
    let p = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or_else(|| format!("product {} not found", product_id))?;
    if p.organization_id != organization_id {
        return Err("product does not belong to this organization".to_string());
    }
    if !p.active {
        return Err(format!("product {} is archived", product_id));
    }
    Ok(())
}

/// Reject NaN and infinite quantity values before any stock mutation.
pub(super) fn require_finite_qty(qty: f64, label: &str) -> Result<(), String> {
    if !qty.is_finite() {
        return Err(format!("{label} must be a finite number, got {qty}"));
    }
    Ok(())
}

/// Check that a stock location exists, belongs to the org, and is active.
pub(crate) fn require_location_in_org(
    ctx: &ReducerContext,
    organization_id: u64,
    location_id: u64,
) -> Result<(), String> {
    let loc = ctx
        .db
        .stock_location()
        .id()
        .find(&location_id)
        .ok_or_else(|| format!("location {} not found", location_id))?;
    if loc.organization_id != organization_id {
        return Err("location does not belong to this organization".to_string());
    }
    if !loc.active {
        return Err(format!("location {} is not active", location_id));
    }
    Ok(())
}

/// Check that a warehouse exists, belongs to the org and company, and is active.
pub(crate) fn require_warehouse_in_org_and_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    warehouse_id: u64,
) -> Result<(), String> {
    let wh = ctx
        .db
        .warehouse()
        .id()
        .find(&warehouse_id)
        .ok_or_else(|| format!("warehouse {} not found", warehouse_id))?;
    if wh.organization_id != organization_id {
        return Err("warehouse does not belong to this organization".to_string());
    }
    if wh.company_id != company_id {
        return Err("warehouse does not belong to this company".to_string());
    }
    if !wh.is_active {
        return Err(format!("warehouse {} is not active", warehouse_id));
    }
    Ok(())
}

/// Check that a stock picking exists, belongs to the org and company, and is not cancelled.
pub(crate) fn require_picking_in_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    picking_id: u64,
) -> Result<(), String> {
    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or_else(|| format!("picking {} not found", picking_id))?;
    if picking.organization_id != organization_id {
        return Err("picking does not belong to this organization".to_string());
    }
    if picking.company_id != company_id {
        return Err("picking does not belong to this company".to_string());
    }
    if picking.state == "cancel" {
        return Err(format!("picking {} is cancelled", picking_id));
    }
    Ok(())
}

/// Check that a CRM contact exists in the org and has not been soft-deleted.
pub(crate) fn require_active_partner_in_org(
    ctx: &ReducerContext,
    organization_id: u64,
    partner_id: u64,
) -> Result<(), String> {
    let c = ctx
        .db
        .contact()
        .id()
        .find(&partner_id)
        .ok_or_else(|| format!("partner {} not found", partner_id))?;
    if c.organization_id != organization_id {
        return Err("partner does not belong to this organization".to_string());
    }
    if c.deleted_at.is_some() {
        return Err(format!("partner {} has been deleted", partner_id));
    }
    Ok(())
}

/// Company-owned ATP quant (`owner_id` is None). Vendor-consigned stock is excluded.
pub(super) fn find_quant_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
) -> Option<StockQuant> {
    find_quant_at_location_with_owner(
        ctx,
        organization_id,
        company_id,
        product_id,
        location_id,
        None,
    )
}

fn find_quant_at_location_with_owner(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    owner_id: Option<u64>,
) -> Option<StockQuant> {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .find(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.owner_id == owner_id
        })
}

pub(super) fn find_quant_at_location_with_owner_and_lot(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    owner_id: Option<u64>,
    lot_id: Option<u64>,
) -> Option<StockQuant> {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .find(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.owner_id == owner_id
                && q.lot_id == lot_id
        })
}

pub(super) fn find_quant_at_location_with_owner_lot_and_cost(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    owner_id: Option<u64>,
    lot_id: Option<u64>,
    cost: f64,
) -> Option<StockQuant> {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .find(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.owner_id == owner_id
                && q.lot_id == lot_id
                && crate::inventory::costing::costs_match(q.cost, cost)
        })
}

fn find_quant_at_location_with_owner_and_cost(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    owner_id: Option<u64>,
    cost: f64,
) -> Option<StockQuant> {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .find(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.owner_id == owner_id
                && crate::inventory::costing::costs_match(q.cost, cost)
        })
}
