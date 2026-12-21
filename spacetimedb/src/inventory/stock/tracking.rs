//! Lot and serial tracking helpers and ATP quarantine checks.

use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::inventory::product::product;
use crate::inventory::tracking::{
    stock_production_lot, stock_production_serial, StockProductionSerial,
};
use crate::inventory::warehouse::{stock_location, warehouse};

use super::tables::{stock_quant, StockQuant};

/// Product tracking mode: `none` | `lot` | `serial`.
pub(super) fn product_tracking_mode(
    ctx: &ReducerContext,
    product_id: u64,
) -> Result<&'static str, String> {
    let tracking = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or_else(|| format!("Product {} not found", product_id))?
        .tracking
        .to_ascii_lowercase();
    Ok(match tracking.as_str() {
        "lot" => "lot",
        "serial" => "serial",
        _ => "none",
    })
}

pub(super) fn whole_unit_qty(qty: f64, product_id: u64) -> Result<usize, String> {
    if qty < 0.0 || (qty - qty.round()).abs() > 1e-9 {
        return Err(format!(
            "serial-tracked product {} requires a whole-number quantity (got {})",
            product_id, qty
        ));
    }
    Ok(qty.round() as usize)
}

fn timestamp_micros(ts: Timestamp) -> i64 {
    ts.to_micros_since_unix_epoch()
}

fn is_timestamp_due(ts: Option<Timestamp>, now: Timestamp) -> bool {
    ts.map(|t| timestamp_micros(t) <= timestamp_micros(now))
        .unwrap_or(false)
}

fn lot_expiry_sort_key(ctx: &ReducerContext, lot_id: Option<u64>) -> i64 {
    lot_id
        .and_then(|id| ctx.db.stock_production_lot().id().find(&id))
        .and_then(|lot| lot.expiration_date.or(lot.removal_date))
        .map(timestamp_micros)
        .unwrap_or(i64::MAX)
}

fn serial_expiry_sort_key(serial: &crate::inventory::tracking::StockProductionSerial) -> i64 {
    serial
        .expiration_date
        .or(serial.removal_date)
        .map(timestamp_micros)
        .unwrap_or(i64::MAX)
}

pub(super) fn find_lot_quant_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
    qty: f64,
) -> Result<StockQuant, String> {
    let mut candidates: Vec<_> = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
                && q.owner_id.is_none() // exclude vendor-consigned from general ATP
                && q.lot_id.is_some()
                && (q.quantity - q.reserved_quantity) + 1e-9 >= qty
        })
        .filter(|q| {
            q.lot_id
                .map(|lid| {
                    ensure_lot_for_product(ctx, organization_id, company_id, product_id, lid)
                        .is_ok()
                })
                .unwrap_or(false)
        })
        .collect();

    candidates.sort_by_key(|q| lot_expiry_sort_key(ctx, q.lot_id));

    candidates.into_iter().next().ok_or_else(|| {
        format!(
            "No non-expired lot-tracked stock quant for product {} at location {} — lot required",
            product_id, location_id
        )
    })
}

pub(crate) fn ensure_lot_for_product(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: u64,
) -> Result<(), String> {
    let lot = ctx
        .db
        .stock_production_lot()
        .id()
        .find(&lot_id)
        .ok_or_else(|| format!("Lot {} not found", lot_id))?;
    if lot.organization_id != organization_id {
        return Err("Lot does not belong to this organization".to_string());
    }
    if lot.company_id != company_id {
        return Err("Lot does not belong to this company".to_string());
    }
    if lot.product_id != product_id {
        return Err(format!(
            "Lot {} belongs to product {}, not {}",
            lot_id, lot.product_id, product_id
        ));
    }
    if lot.is_locked {
        return Err(format!("Lot {} is locked", lot_id));
    }
    if is_timestamp_due(lot.expiration_date, ctx.timestamp)
        || is_timestamp_due(lot.removal_date, ctx.timestamp)
    {
        return Err(format!("Lot {} is expired or past removal date", lot_id));
    }
    Ok(())
}

pub(crate) fn ensure_serial_usable(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    serial: &crate::inventory::tracking::StockProductionSerial,
) -> Result<(), String> {
    if serial.organization_id != organization_id {
        return Err("Serial does not belong to this organization".to_string());
    }
    if serial.company_id != company_id {
        return Err("Serial does not belong to this company".to_string());
    }
    if serial.product_id != product_id {
        return Err(format!(
            "Serial {} belongs to product {}, not {}",
            serial.id, serial.product_id, product_id
        ));
    }
    if serial.is_locked {
        return Err(format!("Serial {} is locked", serial.id));
    }
    if is_timestamp_due(serial.expiration_date, ctx.timestamp)
        || is_timestamp_due(serial.removal_date, ctx.timestamp)
    {
        return Err(format!(
            "Serial {} is expired or past removal date",
            serial.id
        ));
    }
    Ok(())
}

fn reserve_free_serials(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    qty: usize,
    location_id: Option<u64>,
) -> Result<(), String> {
    if qty == 0 {
        return Ok(());
    }
    let mut free: Vec<_> = ctx
        .db
        .stock_production_serial()
        .serial_by_product()
        .filter(&product_id)
        .filter(|s| {
            s.state == "free"
                && location_id
                    .map(|lid| s.location_id.is_none() || s.location_id == Some(lid))
                    .unwrap_or(true)
                && ensure_serial_usable(ctx, organization_id, company_id, product_id, s).is_ok()
        })
        .collect();
    free.sort_by_key(serial_expiry_sort_key);
    free.truncate(qty);
    if free.len() < qty {
        return Err(format!(
            "Insufficient free non-expired serials for product {} (need {}, have {})",
            product_id,
            qty,
            free.len()
        ));
    }
    for serial in free {
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                state: "reserved".to_string(),
                write_date: ctx.timestamp,
                ..serial
            });
    }
    Ok(())
}

fn consume_serial_by_id(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    serial_id: u64,
) -> Result<(), String> {
    let serial = ctx
        .db
        .stock_production_serial()
        .id()
        .find(&serial_id)
        .ok_or_else(|| format!("Serial {} not found", serial_id))?;
    ensure_serial_usable(ctx, organization_id, company_id, product_id, &serial)?;
    if serial.state != "reserved" && serial.state != "free" {
        return Err(format!(
            "Serial {} must be free or reserved before validate (current state: {})",
            serial_id, serial.state
        ));
    }
    ctx.db
        .stock_production_serial()
        .id()
        .update(StockProductionSerial {
            state: "in_use".to_string(),
            write_date: ctx.timestamp,
            ..serial
        });
    Ok(())
}

pub(super) fn release_reserved_serials(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    qty: usize,
) -> Result<(), String> {
    if qty == 0 {
        return Ok(());
    }
    let reserved: Vec<_> = ctx
        .db
        .stock_production_serial()
        .serial_by_product()
        .filter(&product_id)
        .filter(|s| {
            s.organization_id == organization_id
                && s.company_id == company_id
                && s.state == "reserved"
                && !s.is_locked
        })
        .take(qty)
        .collect();
    if reserved.len() < qty {
        return Err(format!(
            "Cannot release serials for product {} (need {}, have {})",
            product_id,
            qty,
            reserved.len()
        ));
    }
    for serial in reserved {
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                state: "free".to_string(),
                write_date: ctx.timestamp,
                ..serial
            });
    }
    Ok(())
}

fn consume_reserved_serials(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    qty: usize,
) -> Result<(), String> {
    if qty == 0 {
        return Ok(());
    }
    let mut reserved: Vec<_> = ctx
        .db
        .stock_production_serial()
        .serial_by_product()
        .filter(&product_id)
        .filter(|s| {
            s.state == "reserved"
                && ensure_serial_usable(ctx, organization_id, company_id, product_id, s).is_ok()
        })
        .collect();
    reserved.sort_by_key(serial_expiry_sort_key);
    reserved.truncate(qty);
    if reserved.len() < qty {
        return Err(format!(
            "Insufficient reserved non-expired serials for product {} (need {}, have {})",
            product_id,
            qty,
            reserved.len()
        ));
    }
    for serial in reserved {
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                state: "in_use".to_string(),
                write_date: ctx.timestamp,
                ..serial
            });
    }
    Ok(())
}

fn place_free_serials_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    qty: usize,
    location_id: u64,
) -> Result<(), String> {
    if qty == 0 {
        return Ok(());
    }
    let mut free: Vec<_> = ctx
        .db
        .stock_production_serial()
        .serial_by_product()
        .filter(&product_id)
        .filter(|s| {
            s.state == "free"
                && ensure_serial_usable(ctx, organization_id, company_id, product_id, s).is_ok()
        })
        .collect();
    free.sort_by_key(serial_expiry_sort_key);
    free.truncate(qty);
    if free.len() < qty {
        return Err(format!(
            "Insufficient free non-expired serials for inbound product {} (need {}, have {})",
            product_id,
            qty,
            free.len()
        ));
    }
    for serial in free {
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                location_id: Some(location_id),
                write_date: ctx.timestamp,
                ..serial
            });
    }
    Ok(())
}

pub(super) fn enforce_tracking_on_quant_reserve(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: Option<u64>,
    location_id: u64,
    qty: f64,
) -> Result<(), String> {
    match product_tracking_mode(ctx, product_id)? {
        "lot" => {
            let Some(lot_id) = lot_id else {
                return Err(format!(
                    "Lot required to reserve lot-tracked product {}",
                    product_id
                ));
            };
            ensure_lot_for_product(ctx, organization_id, company_id, product_id, lot_id)
        }
        "serial" => {
            let n = whole_unit_qty(qty, product_id)?;
            reserve_free_serials(
                ctx,
                organization_id,
                company_id,
                product_id,
                n,
                Some(location_id),
            )
        }
        _ => Ok(()),
    }
}

pub(super) fn enforce_tracking_on_move_validate(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: Option<u64>,
    serial_id: Option<u64>,
    location_dest_id: u64,
    qty_done: f64,
    is_inbound: bool,
) -> Result<(), String> {
    if qty_done <= 0.0 {
        return Ok(());
    }
    match product_tracking_mode(ctx, product_id)? {
        "lot" => {
            let Some(lot_id) = lot_id else {
                return Err(format!(
                    "Lot required to validate move for lot-tracked product {}",
                    product_id
                ));
            };
            ensure_lot_for_product(ctx, organization_id, company_id, product_id, lot_id)
        }
        "serial" => {
            let n = whole_unit_qty(qty_done, product_id)?;
            if let Some(serial_id) = serial_id {
                if n != 1 {
                    return Err(format!(
                        "Move serial_id requires quantity 1 for product {} (got {})",
                        product_id, qty_done
                    ));
                }
                if is_inbound {
                    let serial = ctx
                        .db
                        .stock_production_serial()
                        .id()
                        .find(&serial_id)
                        .ok_or_else(|| format!("Serial {} not found", serial_id))?;
                    ensure_serial_usable(ctx, organization_id, company_id, product_id, &serial)?;
                    if serial.state != "free" {
                        return Err(format!(
                            "Inbound serial {} must be free (current state: {})",
                            serial_id, serial.state
                        ));
                    }
                    ctx.db
                        .stock_production_serial()
                        .id()
                        .update(StockProductionSerial {
                            location_id: Some(location_dest_id),
                            write_date: ctx.timestamp,
                            ..serial
                        });
                    Ok(())
                } else {
                    consume_serial_by_id(ctx, organization_id, company_id, product_id, serial_id)
                }
            } else if is_inbound {
                place_free_serials_at_location(
                    ctx,
                    organization_id,
                    company_id,
                    product_id,
                    n,
                    location_dest_id,
                )
            } else {
                consume_reserved_serials(ctx, organization_id, company_id, product_id, n)
            }
        }
        _ => Ok(()),
    }
}

/// Locations that must not contribute to soft ATP (QC / quarantine / scrap).
pub(crate) fn location_blocks_atp(ctx: &ReducerContext, location_id: u64) -> bool {
    if let Some(loc) = ctx.db.stock_location().id().find(&location_id) {
        if loc.scrap_location {
            return true;
        }
        let usage = loc.usage.to_ascii_lowercase();
        if usage.contains("qc") || usage.contains("quarantine") {
            return true;
        }
    }
    ctx.db
        .warehouse()
        .iter()
        .any(|w| w.wh_qc_stock_loc_id == Some(location_id))
}
