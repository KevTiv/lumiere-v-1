//! Commit-time counterpart of erp-shared/stock-availability. Use confirmed
//! moves, never PO totals or draft documents, and do not deduct a hold twice.
use std::collections::BTreeSet;

use chrono::NaiveDate;

use super::review::{day, EPSILON, STALE};
use super::Stock;
use crate::inventory::stock::{
    location_blocks_atp, stock_move, stock_picking, stock_quant, StockMove,
};
use crate::inventory::tracking::stock_production_lot;
use crate::inventory::warehouse::stock_location;

#[derive(Default)]
pub(super) struct Balance {
    pub available: f64,
    held: f64,
    pub committed: f64,
    incoming: f64,
}

struct Schedule {
    date: NaiveDate,
    reserved: bool,
    pending_sale: bool,
}

impl Balance {
    pub fn shortfall(&self, demand: f64, expected: f64) -> Result<f64, String> {
        let short = demand - (self.available + self.incoming - self.committed);
        if !short.is_finite() || short <= EPSILON || (expected - short).abs() > EPSILON {
            return Err(STALE.into());
        }
        Ok(short)
    }
}

impl Stock<'_> {
    /// Return eligibility today and through the due date. A missing lot
    /// on a tracked row is an unverifiable balance, not zero available.
    fn eligibility(&self, lot_id: Option<u64>) -> Result<(bool, bool), String> {
        let Some(id) = lot_id else {
            return if self.product.tracking == "none" {
                Ok((true, true))
            } else {
                Err(STALE.into())
            };
        };
        // The untracked preview has no authority to read a lot history.
        if self.product.tracking != "lot" {
            return Err(STALE.into());
        }
        let lot = self
            .ctx
            .db
            .stock_production_lot()
            .id()
            .find(&id)
            .filter(|lot| {
                lot.organization_id == self.org
                    && lot.company_id == self.company
                    && lot.product_id == self.product.id
                    && lot.product_variant_id == self.variant()
            })
            .ok_or(STALE)?;
        if lot.is_locked || lot.is_scrap || lot.owner_id.is_some() {
            return Ok((false, false));
        }
        let cutoff = [lot.expiration_date, lot.removal_date]
            .into_iter()
            .flatten()
            .min()
            .map(day)
            .transpose()?;
        Ok((
            cutoff.is_none_or(|d| d > self.horizon.today),
            cutoff.is_none_or(|d| d > self.horizon.due),
        ))
    }

    fn position(&self, location: u64) -> Result<Balance, String> {
        self.ctx
            .db
            .stock_location()
            .id()
            .find(&location)
            .filter(|loc| {
                loc.organization_id == self.org
                    && loc.company_id == Some(self.company)
                    && loc.active
                    && loc.is_active
                    && loc.usage == "internal"
                    && !loc.scrap_location
                    && !location_blocks_atp(self.ctx, location)
            })
            .ok_or(STALE)?;

        let mut balance = Balance::default();
        for row in self
            .ctx
            .db
            .stock_quant()
            .quant_by_product()
            .filter(&self.product.id)
        {
            if row.organization_id != self.org
                || row.company_id != self.company
                || row.location_id != location
                || row.product_variant_id != self.variant()
                || row.owner_id.is_some()
            {
                continue;
            }
            let (usable, through_due_date) = self.eligibility(row.lot_id)?;
            if !usable {
                continue;
            }
            if row.is_outdated
                || [row.quantity, row.reserved_quantity, row.available_quantity]
                    .iter()
                    .any(|q| !q.is_finite() || *q < 0.0)
                || (row.quantity - row.reserved_quantity - row.available_quantity).abs() > EPSILON
            {
                return Err(STALE.into());
            }
            balance.held += row.reserved_quantity;
            if through_due_date {
                balance.available += row.available_quantity;
            }
        }

        Ok(balance)
    }

    /// The later of both dates controls inbound supply. For outbound
    /// commitments protect stock from the earlier date onward.
    fn schedule(&self, row: &StockMove, incoming: bool) -> Result<Option<Schedule>, String> {
        let mut date = day(row.date_expected)?;
        let mut pending_sale = false;
        let mut reserved = false;
        if let Some(id) = row.picking_id {
            let picking = self
                .ctx
                .db
                .stock_picking()
                .id()
                .find(&id)
                .filter(|p| p.organization_id == self.org && p.company_id == self.company)
                .ok_or(STALE)?;
            if matches!(picking.state.as_str(), "cancel" | "draft") {
                return Ok(None);
            }
            if !matches!(picking.state.as_str(), "confirmed" | "assigned")
                || picking.location_id != row.location_id
                || picking.location_dest_id != row.location_dest_id
            {
                return Err(STALE.into());
            }
            if let Some(scheduled) = picking.scheduled_date {
                date = if incoming {
                    date.max(day(scheduled)?)
                } else {
                    date.min(day(scheduled)?)
                };
            }
            // A standalone assigned move does not hold a reservation.
            reserved = !incoming && picking.state == "assigned";
            if reserved {
                if row.state != "assigned"
                    || !matches!(
                        picking.picking_code.as_deref(),
                        Some("internal" | "outgoing")
                    )
                {
                    return Err(STALE.into());
                }
            } else if !incoming && picking.sale_id.is_some() {
                pending_sale = true;
            }
        }

        Ok(Some(Schedule {
            date,
            reserved,
            pending_sale,
        }))
    }

    pub fn balance(&self, location: u64) -> Result<Balance, String> {
        let mut balance = self.position(location)?;
        let mut receipt_lines = BTreeSet::new();
        let mut assigned = 0.0;
        let mut pending_sale = false;
        for row in self
            .ctx
            .db
            .stock_move()
            .move_by_product()
            .filter(&self.product.id)
        {
            if row.organization_id != self.org
                || row.company_id != self.company
                || row.product_variant_id != self.variant()
                || row.owner_id.is_some()
                || matches!(row.state.as_str(), "done" | "cancel" | "draft")
                || row.location_id == row.location_dest_id
                || (row.location_id != location && row.location_dest_id != location)
            {
                continue;
            }
            if row.is_done || !matches!(row.state.as_str(), "confirmed" | "assigned") {
                return Err(STALE.into());
            }
            let incoming = row.location_dest_id == location;
            let Some(schedule) = self.schedule(&row, incoming)? else {
                continue;
            };
            pending_sale |= schedule.pending_sale;
            if schedule.reserved {
                assigned += row.product_uom_qty;
            }

            let qty = row.product_uom_qty;
            let staged = row.quantity_done;
            if row.is_blocked
                || row.scrapped
                || row.product_uom != self.product.uom_id
                || !qty.is_finite()
                || qty <= 0.0
                || !(0.0..=qty).contains(&staged)
            {
                return Err(STALE.into());
            }
            if incoming {
                if !self.eligibility(row.lot_id)?.1 {
                    continue;
                }
                if row
                    .purchase_line_id
                    .is_some_and(|id| !receipt_lines.insert(id))
                {
                    return Err(STALE.into());
                }
                if (self.horizon.today..=self.horizon.due).contains(&schedule.date) {
                    balance.incoming += if staged > 0.0 { staged } else { qty };
                }
            } else if !schedule.reserved && schedule.date <= self.horizon.due {
                balance.committed += qty;
            }
        }
        // Unlinked off-primary sales may already be included in the quant hold.
        if ![
            balance.held,
            assigned,
            balance.available,
            balance.incoming,
            balance.committed,
        ]
        .iter()
        .all(|q| q.is_finite())
            || assigned > balance.held + EPSILON
            || (pending_sale && balance.held - assigned > EPSILON)
        {
            return Err(STALE.into());
        }
        Ok(balance)
    }
}
