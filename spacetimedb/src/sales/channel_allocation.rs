//! SALES-01 — Channel & Warehouse Allocation with Stock Reservations,
//! Partial Fulfillment, and Backorders.
//!
//! Provides:
//! - Deterministic warehouse ranking per channel, route preference, priority,
//!   and `warehouse_id` tie-breaking.
//! - Atomic compare-and-reserve stock reservation ledger (`StockReservationLedger`
//!   and thread-safe `ConcurrentAllocationService`) that prevents overselling
//!   under concurrent races for the final available unit.
//! - Split / partial fulfillment across multiple warehouses plus bounded
//!   backorder allocations with strict quantity conservation
//!   (`allocated + backordered == requested`).
//! - Idempotent replay by `request_id` and exactly-once cancellation release.
//! - SpacetimeDB integration for `apply_omnichannel_allocation`,
//!   `confirm_sales_order`, and `cancel_sale_order`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use spacetimedb::{ReducerContext, Table};

use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::atp_promise::{available_qty_at_warehouse, warehouse_network};
use crate::inventory::stock::{
    create_stock_move, create_stock_picking, product_requires_stock, reserve_quantity_at_location,
    resolve_customer_stock_location, resolve_warehouse_stock_location, stock_picking,
    to_product_stock_qty, unreserve_quantity_at_location, CreateStockMoveParams,
    CreateStockPickingParams,
};
use crate::inventory::warehouse::{stock_rule, warehouse};
use crate::sales::oms_advanced::ApplyOmnichannelAllocationParams;
use crate::sales::sales_core::{sale_order, sale_order_line, SaleOrder, SaleOrderLine};
use crate::types::SaleState;

pub const ALLOCATION_METADATA_KEY: &str = "omnichannel_allocation";
pub const ALLOCATION_SCHEMA_VERSION: u32 = 1;
const QTY_EPSILON: f64 = 1e-9;

// ── Domain Types ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AllocationChannel {
    Direct,
    Web,
    Store,
    Pos,
    Marketplace,
    B2b,
    Custom(String),
}

impl AllocationChannel {
    pub fn parse(raw: Option<&str>) -> Self {
        let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self::Direct;
        };
        match value.to_ascii_lowercase().as_str() {
            "direct" | "default" => Self::Direct,
            "web" | "ecommerce" | "e-commerce" | "online" => Self::Web,
            "store" | "retail" | "bopis" => Self::Store,
            "pos" | "point_of_sale" => Self::Pos,
            "marketplace" | "market" => Self::Marketplace,
            "b2b" | "wholesale" => Self::B2b,
            other => Self::Custom(other.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::Direct => "direct",
            Self::Web => "web",
            Self::Store => "store",
            Self::Pos => "pos",
            Self::Marketplace => "marketplace",
            Self::B2b => "b2b",
            Self::Custom(name) => name.as_str(),
        }
    }

    fn prefers_hub_sequence(&self) -> bool {
        matches!(self, Self::Web | Self::Marketplace)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AllocationStatus {
    Preview,
    Reserved,
    Fulfilled,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WarehouseCandidate {
    pub warehouse_id: u64,
    pub warehouse_code: String,
    pub warehouse_name: String,
    pub location_id: u64,
    pub sequence: i32,
    pub is_primary: bool,
    pub is_route_preferred: bool,
    pub resupply_rank: Option<usize>,
    pub is_active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RankedWarehouse {
    pub warehouse_id: u64,
    pub warehouse_code: String,
    pub warehouse_name: String,
    pub location_id: u64,
    pub priority_rank: usize,
    pub routing_reason: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ChannelRoutingPolicy {
    pub channel: AllocationChannel,
    pub preferred_route_id: Option<u64>,
    /// Explicit per-warehouse priority overrides (lower value = higher priority).
    pub explicit_warehouse_priorities: BTreeMap<u64, u32>,
    pub allow_split: bool,
    pub allow_backorder: bool,
}

impl Default for ChannelRoutingPolicy {
    fn default() -> Self {
        Self {
            channel: AllocationChannel::Direct,
            preferred_route_id: None,
            explicit_warehouse_priorities: BTreeMap::new(),
            allow_split: true,
            allow_backorder: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AllocationDemandLine {
    pub line_id: u64,
    pub product_id: u64,
    pub product_name: String,
    pub requested_qty: f64,
    pub sequence: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AllocationRequest {
    pub request_id: String,
    pub order_id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub lines: Vec<AllocationDemandLine>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WarehouseSlice {
    pub warehouse_id: u64,
    pub warehouse_code: String,
    pub warehouse_name: String,
    pub location_id: u64,
    pub priority_rank: usize,
    pub reserved_qty: f64,
    pub available_before: f64,
    pub available_after: f64,
    pub rationale: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BackorderSlice {
    pub warehouse_id: u64,
    pub warehouse_code: String,
    pub warehouse_name: String,
    pub backordered_qty: f64,
    pub rationale: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LineAllocationResult {
    pub line_id: u64,
    pub product_id: u64,
    pub product_name: String,
    pub requested_qty: f64,
    pub allocated_qty: f64,
    pub backordered_qty: f64,
    pub splits: Vec<WarehouseSlice>,
    pub backorder: Option<BackorderSlice>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AllocationPlan {
    pub schema_version: u32,
    pub request_id: String,
    pub order_id: u64,
    pub channel: String,
    pub preferred_route_id: Option<u64>,
    pub primary_warehouse_id: u64,
    pub status: AllocationStatus,
    pub allow_split: bool,
    pub allow_backorder: bool,
    pub pickings_created: bool,
    pub total_requested_qty: f64,
    pub total_allocated_qty: f64,
    pub total_backordered_qty: f64,
    pub lines: Vec<LineAllocationResult>,
    pub routing_summary: Vec<String>,
    pub created_at_micros: i64,
    pub released_at_micros: Option<i64>,
}

impl AllocationPlan {
    /// Verifies strict quantity conservation across every line and overall totals:
    /// `allocated + backordered == requested` and sum of warehouse slices == allocated.
    pub fn assert_quantity_conservation(&self) -> Result<(), String> {
        let mut sum_requested = 0.0;
        let mut sum_allocated = 0.0;
        let mut sum_backordered = 0.0;

        for line in &self.lines {
            if !line.requested_qty.is_finite() || line.requested_qty < 0.0 {
                return Err(format!(
                    "Invalid requested_qty {} on line {}",
                    line.requested_qty, line.line_id
                ));
            }
            if !line.allocated_qty.is_finite() || line.allocated_qty < -QTY_EPSILON {
                return Err(format!(
                    "Negative allocated_qty {} on line {}",
                    line.allocated_qty, line.line_id
                ));
            }
            if !line.backordered_qty.is_finite() || line.backordered_qty < -QTY_EPSILON {
                return Err(format!(
                    "Negative backordered_qty {} on line {}",
                    line.backordered_qty, line.line_id
                ));
            }
            let slice_total: f64 = line.splits.iter().map(|s| s.reserved_qty).sum();
            if (slice_total - line.allocated_qty).abs() > QTY_EPSILON {
                return Err(format!(
                    "Warehouse slice sum {} does not match allocated_qty {} on line {}",
                    slice_total, line.allocated_qty, line.line_id
                ));
            }
            let bo_qty = line
                .backorder
                .as_ref()
                .map(|b| b.backordered_qty)
                .unwrap_or(0.0);
            if (bo_qty - line.backordered_qty).abs() > QTY_EPSILON {
                return Err(format!(
                    "Backorder slice {} does not match backordered_qty {} on line {}",
                    bo_qty, line.backordered_qty, line.line_id
                ));
            }
            let conserved = line.allocated_qty + line.backordered_qty;
            if (conserved - line.requested_qty).abs() > QTY_EPSILON {
                return Err(format!(
                    "Quantity conservation violated on line {}: allocated ({}) + backordered ({}) != requested ({})",
                    line.line_id, line.allocated_qty, line.backordered_qty, line.requested_qty
                ));
            }
            sum_requested += line.requested_qty;
            sum_allocated += line.allocated_qty;
            sum_backordered += line.backordered_qty;
        }

        if (sum_requested - self.total_requested_qty).abs() > QTY_EPSILON
            || (sum_allocated - self.total_allocated_qty).abs() > QTY_EPSILON
            || (sum_backordered - self.total_backordered_qty).abs() > QTY_EPSILON
            || ((self.total_allocated_qty + self.total_backordered_qty) - self.total_requested_qty)
                .abs()
                > QTY_EPSILON
        {
            return Err(format!(
                "Plan totals violate conservation: allocated ({}) + backordered ({}) != requested ({})",
                self.total_allocated_qty, self.total_backordered_qty, self.total_requested_qty
            ));
        }

        Ok(())
    }
}

/// Pure deterministic ranking of candidate warehouses for a channel & route policy.
/// Tie-breaking is strictly by `warehouse_id` ascending.
pub fn rank_warehouses(
    candidates: &[WarehouseCandidate],
    policy: &ChannelRoutingPolicy,
) -> Vec<RankedWarehouse> {
    let mut active: Vec<&WarehouseCandidate> = candidates.iter().filter(|c| c.is_active).collect();

    active.sort_by_key(|c| {
        let explicit_prio = policy
            .explicit_warehouse_priorities
            .get(&c.warehouse_id)
            .copied()
            .unwrap_or(u32::MAX);
        let route_rank: u8 = if c.is_route_preferred { 0 } else { 1 };
        let affinity_rank: usize = if policy.channel.prefers_hub_sequence() {
            if c.resupply_rank.is_some() || c.is_primary {
                0
            } else {
                1
            }
        } else if c.is_primary {
            0
        } else if let Some(idx) = c.resupply_rank {
            1usize.saturating_add(idx)
        } else {
            1_000
        };
        let sequence_rank = if policy.channel.prefers_hub_sequence() {
            c.sequence
        } else {
            // For primary-first channels, sequence orders peers within the same tier.
            c.sequence
        };
        (
            explicit_prio,
            route_rank,
            affinity_rank,
            sequence_rank,
            c.warehouse_id,
        )
    });

    active
        .into_iter()
        .enumerate()
        .map(|(idx, c)| {
            let priority_rank = idx + 1;
            let routing_reason =
                if let Some(prio) = policy.explicit_warehouse_priorities.get(&c.warehouse_id) {
                    format!(
                        "Channel '{}' explicit priority {} (rank #{})",
                        policy.channel.as_str(),
                        prio,
                        priority_rank
                    )
                } else if c.is_route_preferred {
                    format!(
                        "Preferred route warehouse for channel '{}' (rank #{})",
                        policy.channel.as_str(),
                        priority_rank
                    )
                } else if policy.channel.prefers_hub_sequence() {
                    format!(
                        "Channel '{}' fulfillment hub sequence {} (rank #{})",
                        policy.channel.as_str(),
                        c.sequence,
                        priority_rank
                    )
                } else if c.is_primary {
                    format!(
                        "Order primary warehouse for channel '{}' (rank #{})",
                        policy.channel.as_str(),
                        priority_rank
                    )
                } else if let Some(resupply_idx) = c.resupply_rank {
                    format!(
                        "Resupply network warehouse #{} for channel '{}' (rank #{})",
                        resupply_idx + 1,
                        policy.channel.as_str(),
                        priority_rank
                    )
                } else {
                    format!(
                        "Secondary company warehouse (sequence {}, id {}, rank #{})",
                        c.sequence, c.warehouse_id, priority_rank
                    )
                };

            RankedWarehouse {
                warehouse_id: c.warehouse_id,
                warehouse_code: c.warehouse_code.clone(),
                warehouse_name: c.warehouse_name.clone(),
                location_id: c.location_id,
                priority_rank,
                routing_reason,
            }
        })
        .collect()
}

// ── Pure Atomic Stock Reservation Ledger ──────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub struct StockSlot {
    pub on_hand: f64,
    pub reserved: f64,
}

impl StockSlot {
    pub fn new(on_hand: f64, reserved: f64) -> Self {
        Self {
            on_hand: on_hand.max(0.0),
            reserved: reserved.max(0.0),
        }
    }

    pub fn available(&self) -> f64 {
        (self.on_hand - self.reserved).max(0.0)
    }
}

/// Deterministic in-memory reservation ledger enforcing:
/// - No overselling (`reserved <= on_hand` at every warehouse/product slot)
/// - Idempotent replay by `request_id`
/// - Exactly-once cancellation release
/// - Split / partial fulfillment + bounded backorder conservation
#[derive(Clone, Debug, Default)]
pub struct StockReservationLedger {
    /// Keyed by `(warehouse_id, product_id)` in deterministic `BTreeMap` order.
    slots: BTreeMap<(u64, u64), StockSlot>,
    plans_by_request: BTreeMap<String, AllocationPlan>,
}

impl StockReservationLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_stock(&mut self, warehouse_id: u64, product_id: u64, on_hand: f64, reserved: f64) {
        self.slots.insert(
            (warehouse_id, product_id),
            StockSlot::new(on_hand, reserved),
        );
    }

    pub fn available(&self, warehouse_id: u64, product_id: u64) -> f64 {
        self.slots
            .get(&(warehouse_id, product_id))
            .map(StockSlot::available)
            .unwrap_or(0.0)
    }

    pub fn reserved(&self, warehouse_id: u64, product_id: u64) -> f64 {
        self.slots
            .get(&(warehouse_id, product_id))
            .map(|s| s.reserved)
            .unwrap_or(0.0)
    }

    pub fn on_hand(&self, warehouse_id: u64, product_id: u64) -> f64 {
        self.slots
            .get(&(warehouse_id, product_id))
            .map(|s| s.on_hand)
            .unwrap_or(0.0)
    }

    pub fn plan_for_request(&self, request_id: &str) -> Option<&AllocationPlan> {
        self.plans_by_request.get(request_id)
    }

    /// Computes an allocation plan without mutating reservations.
    pub fn preview_plan(
        &self,
        request: &AllocationRequest,
        candidates: &[WarehouseCandidate],
        policy: &ChannelRoutingPolicy,
        now_micros: i64,
    ) -> Result<AllocationPlan, String> {
        let mut working_slots = self.slots.clone();
        plan_against_slots(
            &mut working_slots,
            request,
            candidates,
            policy,
            now_micros,
            AllocationStatus::Preview,
        )
    }

    /// Atomically allocates and reserves stock for `request`.
    /// - Replaying the same `request_id` for the same order returns the existing
    ///   reserved plan without reserving stock a second time.
    /// - If `allow_backorder` is false and stock is insufficient, no slots are
    ///   mutated (atomic rollback).
    pub fn allocate_and_reserve(
        &mut self,
        request: &AllocationRequest,
        candidates: &[WarehouseCandidate],
        policy: &ChannelRoutingPolicy,
        now_micros: i64,
    ) -> Result<AllocationPlan, String> {
        let req_id = request.request_id.trim();
        if req_id.is_empty() {
            return Err("request_id is required for idempotent stock reservation".to_string());
        }
        if let Some(existing) = self.plans_by_request.get(req_id) {
            if existing.order_id != request.order_id {
                return Err(format!(
                    "request_id '{}' is already bound to order {}",
                    req_id, existing.order_id
                ));
            }
            if existing.status == AllocationStatus::Reserved
                || existing.status == AllocationStatus::Fulfilled
            {
                return Ok(existing.clone());
            }
            if existing.status == AllocationStatus::Cancelled {
                return Err(format!(
                    "request_id '{}' was previously cancelled; supply a new request_id to re-allocate",
                    req_id
                ));
            }
        }

        // Work on a staged copy so any validation/shortfall error leaves `self.slots` untouched.
        let mut staged_slots = self.slots.clone();
        let plan = plan_against_slots(
            &mut staged_slots,
            request,
            candidates,
            policy,
            now_micros,
            AllocationStatus::Reserved,
        )?;
        plan.assert_quantity_conservation()?;

        self.slots = staged_slots;
        self.plans_by_request
            .insert(req_id.to_string(), plan.clone());
        Ok(plan)
    }

    /// Cancels an active reservation and restores available stock **exactly once**.
    /// Replaying cancel on an already-cancelled `request_id` is an idempotent no-op.
    pub fn cancel_reservation(
        &mut self,
        request_id: &str,
        now_micros: i64,
    ) -> Result<AllocationPlan, String> {
        let existing = self
            .plans_by_request
            .get(request_id)
            .ok_or_else(|| format!("Allocation request '{}' not found", request_id))?
            .clone();

        if existing.status == AllocationStatus::Cancelled {
            return Ok(existing);
        }
        if existing.status == AllocationStatus::Fulfilled {
            return Err(format!(
                "Cannot cancel already fulfilled allocation '{}'",
                request_id
            ));
        }

        if existing.status == AllocationStatus::Reserved {
            for line in &existing.lines {
                for slice in &line.splits {
                    if let Some(slot) = self.slots.get_mut(&(slice.warehouse_id, line.product_id)) {
                        slot.reserved = (slot.reserved - slice.reserved_qty).max(0.0);
                    }
                }
            }
        }

        let cancelled = AllocationPlan {
            status: AllocationStatus::Cancelled,
            released_at_micros: Some(now_micros),
            ..existing
        };
        self.plans_by_request
            .insert(request_id.to_string(), cancelled.clone());
        Ok(cancelled)
    }
}

/// Thread-safe concurrency wrapper around `StockReservationLedger` for racing
/// concurrent channels/orders over shared inventory slots.
#[derive(Clone, Debug, Default)]
pub struct ConcurrentAllocationService {
    inner: Arc<Mutex<StockReservationLedger>>,
}

impl ConcurrentAllocationService {
    pub fn new(ledger: StockReservationLedger) -> Self {
        Self {
            inner: Arc::new(Mutex::new(ledger)),
        }
    }

    pub fn allocate_and_reserve(
        &self,
        request: &AllocationRequest,
        candidates: &[WarehouseCandidate],
        policy: &ChannelRoutingPolicy,
        now_micros: i64,
    ) -> Result<AllocationPlan, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Allocation ledger lock poisoned".to_string())?;
        guard.allocate_and_reserve(request, candidates, policy, now_micros)
    }

    pub fn cancel_reservation(
        &self,
        request_id: &str,
        now_micros: i64,
    ) -> Result<AllocationPlan, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Allocation ledger lock poisoned".to_string())?;
        guard.cancel_reservation(request_id, now_micros)
    }

    pub fn snapshot_available(&self, warehouse_id: u64, product_id: u64) -> Result<f64, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Allocation ledger lock poisoned".to_string())?;
        Ok(guard.available(warehouse_id, product_id))
    }

    pub fn snapshot_reserved(&self, warehouse_id: u64, product_id: u64) -> Result<f64, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Allocation ledger lock poisoned".to_string())?;
        Ok(guard.reserved(warehouse_id, product_id))
    }
}

fn plan_against_slots(
    slots: &mut BTreeMap<(u64, u64), StockSlot>,
    request: &AllocationRequest,
    candidates: &[WarehouseCandidate],
    policy: &ChannelRoutingPolicy,
    now_micros: i64,
    status: AllocationStatus,
) -> Result<AllocationPlan, String> {
    let ranked = rank_warehouses(candidates, policy);
    let primary_fallback = ranked
        .first()
        .ok_or_else(|| "No active eligible warehouse available for allocation".to_string())?;

    let mut ordered_lines = request.lines.clone();
    ordered_lines.sort_by_key(|l| (l.sequence, l.line_id));

    let mut line_results = Vec::with_capacity(ordered_lines.len());
    let mut routing_summary = Vec::new();
    let mut total_requested = 0.0;
    let mut total_allocated = 0.0;
    let mut total_backordered = 0.0;
    let mut first_allocated_wh: Option<u64> = None;

    for line in &ordered_lines {
        if !line.requested_qty.is_finite() || line.requested_qty <= 0.0 {
            return Err(format!(
                "Requested quantity must be positive on line {}",
                line.line_id
            ));
        }

        let mut remaining = line.requested_qty;
        let mut splits = Vec::new();

        if policy.allow_split {
            for wh in &ranked {
                if remaining <= QTY_EPSILON {
                    break;
                }
                let slot = slots
                    .entry((wh.warehouse_id, line.product_id))
                    .or_insert_with(|| StockSlot::new(0.0, 0.0));
                let avail_before = slot.available();
                if avail_before <= QTY_EPSILON {
                    continue;
                }
                let take = remaining.min(avail_before);
                slot.reserved += take;
                let avail_after = slot.available();
                remaining = (remaining - take).max(0.0);

                if first_allocated_wh.is_none() {
                    first_allocated_wh = Some(wh.warehouse_id);
                }

                let rationale = format!(
                    "{}: reserved {:.2} of {:.2} requested ({:.2} remaining available)",
                    wh.routing_reason, take, line.requested_qty, avail_after
                );
                splits.push(WarehouseSlice {
                    warehouse_id: wh.warehouse_id,
                    warehouse_code: wh.warehouse_code.clone(),
                    warehouse_name: wh.warehouse_name.clone(),
                    location_id: wh.location_id,
                    priority_rank: wh.priority_rank,
                    reserved_qty: take,
                    available_before: avail_before,
                    available_after: avail_after,
                    rationale,
                });
            }
        } else {
            // Single-warehouse mode: pick the highest-ranked warehouse that covers full demand,
            // or if backorders are allowed, the highest-ranked warehouse with any available stock.
            let full_wh = ranked.iter().find(|wh| {
                slots
                    .get(&(wh.warehouse_id, line.product_id))
                    .map(StockSlot::available)
                    .unwrap_or(0.0)
                    + QTY_EPSILON
                    >= remaining
            });
            let chosen = full_wh.or_else(|| {
                if policy.allow_backorder {
                    ranked.iter().find(|wh| {
                        slots
                            .get(&(wh.warehouse_id, line.product_id))
                            .map(StockSlot::available)
                            .unwrap_or(0.0)
                            > QTY_EPSILON
                    })
                } else {
                    None
                }
            });
            if let Some(wh) = chosen {
                let slot = slots
                    .entry((wh.warehouse_id, line.product_id))
                    .or_insert_with(|| StockSlot::new(0.0, 0.0));
                let avail_before = slot.available();
                let take = remaining.min(avail_before);
                if take > QTY_EPSILON {
                    slot.reserved += take;
                    let avail_after = slot.available();
                    remaining = (remaining - take).max(0.0);
                    if first_allocated_wh.is_none() {
                        first_allocated_wh = Some(wh.warehouse_id);
                    }
                    let rationale = format!(
                        "{} (single-warehouse mode): reserved {:.2} of {:.2}",
                        wh.routing_reason, take, line.requested_qty
                    );
                    splits.push(WarehouseSlice {
                        warehouse_id: wh.warehouse_id,
                        warehouse_code: wh.warehouse_code.clone(),
                        warehouse_name: wh.warehouse_name.clone(),
                        location_id: wh.location_id,
                        priority_rank: wh.priority_rank,
                        reserved_qty: take,
                        available_before: avail_before,
                        available_after: avail_after,
                        rationale,
                    });
                }
            }
        }

        let allocated_qty: f64 = splits.iter().map(|s| s.reserved_qty).sum();
        let backordered_qty = if remaining > QTY_EPSILON {
            if !policy.allow_backorder {
                return Err(format!(
                    "Insufficient available stock for product {} ({}): requested {:.2}, available {:.2}, backorders disabled",
                    line.product_id, line.product_name, line.requested_qty, allocated_qty
                ));
            }
            remaining
        } else {
            0.0
        };

        let backorder = if backordered_qty > QTY_EPSILON {
            let bo_rationale = if allocated_qty > QTY_EPSILON {
                format!(
                    "Partial fulfillment: {:.2} reserved across {} warehouse(s); {:.2} bounded backorder queued at {} ({})",
                    allocated_qty,
                    splits.len(),
                    backordered_qty,
                    primary_fallback.warehouse_name,
                    primary_fallback.warehouse_code
                )
            } else {
                format!(
                    "0 available across {} eligible warehouse(s); full {:.2} placed on bounded backorder at {} ({})",
                    ranked.len(),
                    backordered_qty,
                    primary_fallback.warehouse_name,
                    primary_fallback.warehouse_code
                )
            };
            Some(BackorderSlice {
                warehouse_id: primary_fallback.warehouse_id,
                warehouse_code: primary_fallback.warehouse_code.clone(),
                warehouse_name: primary_fallback.warehouse_name.clone(),
                backordered_qty,
                rationale: bo_rationale,
            })
        } else {
            None
        };

        let line_summary = if splits.len() > 1 && backordered_qty > QTY_EPSILON {
            format!(
                "{}: split across {} warehouses ({:.2} reserved) + {:.2} backordered",
                line.product_name,
                splits.len(),
                allocated_qty,
                backordered_qty
            )
        } else if splits.len() > 1 {
            format!(
                "{}: split across {} warehouses ({:.2} reserved)",
                line.product_name,
                splits.len(),
                allocated_qty
            )
        } else if backordered_qty > QTY_EPSILON {
            format!(
                "{}: {:.2} reserved, {:.2} backordered",
                line.product_name, allocated_qty, backordered_qty
            )
        } else if let Some(first) = splits.first() {
            format!(
                "{}: {:.2} reserved at {} ({})",
                line.product_name, allocated_qty, first.warehouse_name, first.warehouse_code
            )
        } else {
            format!("{}: {:.2} requested", line.product_name, line.requested_qty)
        };
        routing_summary.push(line_summary);

        total_requested += line.requested_qty;
        total_allocated += allocated_qty;
        total_backordered += backordered_qty;

        line_results.push(LineAllocationResult {
            line_id: line.line_id,
            product_id: line.product_id,
            product_name: line.product_name.clone(),
            requested_qty: line.requested_qty,
            allocated_qty,
            backordered_qty,
            splits,
            backorder,
        });
    }

    let plan = AllocationPlan {
        schema_version: ALLOCATION_SCHEMA_VERSION,
        request_id: request.request_id.trim().to_string(),
        order_id: request.order_id,
        channel: policy.channel.as_str().to_string(),
        preferred_route_id: policy.preferred_route_id,
        primary_warehouse_id: first_allocated_wh.unwrap_or(primary_fallback.warehouse_id),
        status,
        allow_split: policy.allow_split,
        allow_backorder: policy.allow_backorder,
        pickings_created: false,
        total_requested_qty: total_requested,
        total_allocated_qty: total_allocated,
        total_backordered_qty: total_backordered,
        lines: line_results,
        routing_summary,
        created_at_micros: now_micros,
        released_at_micros: None,
    };
    plan.assert_quantity_conservation()?;
    Ok(plan)
}

// ── Metadata Serialization Helpers ────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize)]
struct AllocationParamsMetadata {
    request_id: Option<String>,
    idempotency_key: Option<String>,
    action: Option<String>,
    allow_split: Option<bool>,
    allow_backorder: Option<bool>,
    warehouse_priorities: Option<BTreeMap<u64, u32>>,
}

pub(crate) fn parse_order_allocation_plan(metadata: &Option<String>) -> Option<AllocationPlan> {
    let raw = metadata.as_deref()?;
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    let alloc_value = value.get(ALLOCATION_METADATA_KEY)?;
    serde_json::from_value::<AllocationPlan>(alloc_value.clone()).ok()
}

pub(crate) fn merge_allocation_plan_into_metadata(
    existing: &Option<String>,
    plan: &AllocationPlan,
) -> Result<String, String> {
    let mut map = existing
        .as_deref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|val| val.as_object().cloned())
        .unwrap_or_default();
    let encoded = serde_json::to_value(plan)
        .map_err(|e| format!("Failed to serialize allocation plan: {e}"))?;
    map.insert(ALLOCATION_METADATA_KEY.to_string(), encoded);
    serde_json::to_string(&serde_json::Value::Object(map))
        .map_err(|e| format!("Failed to encode order metadata: {e}"))
}

// ── SpacetimeDB Reducer Wiring ────────────────────────────────────────────────

fn collect_company_warehouse_candidates(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    primary_warehouse_id: u64,
    preferred_route_id: Option<u64>,
) -> Vec<WarehouseCandidate> {
    let network = warehouse_network(ctx, primary_warehouse_id);
    let mut route_warehouse_ids = Vec::new();
    if let Some(route_id) = preferred_route_id {
        for rule in ctx.db.stock_rule().rule_by_org().filter(&organization_id) {
            if rule.route_id == Some(route_id) && rule.active && rule.is_active {
                if let Some(wh_id) = rule.warehouse_id {
                    if !route_warehouse_ids.contains(&wh_id) {
                        route_warehouse_ids.push(wh_id);
                    }
                }
            }
        }
    }

    let mut candidates = Vec::new();
    for wh in ctx
        .db
        .warehouse()
        .warehouse_by_org()
        .filter(&organization_id)
    {
        if wh.company_id != company_id {
            continue;
        }
        let is_primary = wh.id == primary_warehouse_id;
        let resupply_rank = network.iter().skip(1).position(|&id| id == wh.id);
        let location_id = resolve_warehouse_stock_location(ctx, wh.id);
        candidates.push(WarehouseCandidate {
            warehouse_id: wh.id,
            warehouse_code: wh.code.clone(),
            warehouse_name: wh.name.clone(),
            location_id,
            sequence: wh.sequence,
            is_primary,
            is_route_preferred: route_warehouse_ids.contains(&wh.id),
            resupply_rank,
            is_active: wh.active && wh.is_active,
        });
    }
    candidates.sort_by_key(|c| c.warehouse_id);
    candidates
}

fn release_plan_reservations_in_db(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    plan: &AllocationPlan,
) -> Result<(), String> {
    if plan.status != AllocationStatus::Reserved || plan.pickings_created {
        return Ok(());
    }
    for line in &plan.lines {
        if !product_requires_stock(ctx, line.product_id) {
            continue;
        }
        for slice in &line.splits {
            if slice.reserved_qty > QTY_EPSILON {
                unreserve_quantity_at_location(
                    ctx,
                    organization_id,
                    company_id,
                    line.product_id,
                    slice.location_id,
                    slice.reserved_qty,
                )?;
            }
        }
    }
    Ok(())
}

/// Executes omnichannel channel/warehouse allocation, reservation, or cancellation
/// for an existing `SaleOrder`. Wired into `oms_advanced::apply_omnichannel_allocation`.
pub(crate) fn execute_omnichannel_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_id: u64,
    params: ApplyOmnichannelAllocationParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "sale_order", "write")?;

    let order = ctx
        .db
        .sale_order()
        .id()
        .find(&order_id)
        .ok_or("Sale order not found")?;
    if order.organization_id != organization_id || order.company_id != company_id {
        return Err("Sale order does not belong to this company".to_string());
    }
    if order.is_locked {
        return Err("Sale order is locked".to_string());
    }
    match order.state {
        SaleState::Draft | SaleState::Sent | SaleState::ToApprove | SaleState::Sale => {}
        SaleState::Done | SaleState::Cancelled => {
            return Err("Cannot allocate stock for a completed or cancelled order".to_string());
        }
    }

    let meta_input: AllocationParamsMetadata = params
        .metadata
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|raw| {
            serde_json::from_str::<AllocationParamsMetadata>(raw)
                .map_err(|e| format!("Invalid omnichannel allocation metadata JSON: {e}"))
        })
        .transpose()?
        .unwrap_or_default();

    let action = meta_input
        .action
        .as_deref()
        .map(|a| a.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "allocate".to_string());

    let existing_plan = parse_order_allocation_plan(&order.metadata);
    let now_micros = ctx.timestamp.to_micros_since_unix_epoch();

    if action == "cancel" {
        let Some(plan) = existing_plan else {
            return Ok(());
        };
        if plan.status == AllocationStatus::Cancelled {
            return Ok(());
        }
        release_plan_reservations_in_db(ctx, organization_id, company_id, &plan)?;
        let cancelled = AllocationPlan {
            status: AllocationStatus::Cancelled,
            released_at_micros: Some(now_micros),
            ..plan
        };
        let new_metadata = merge_allocation_plan_into_metadata(&order.metadata, &cancelled)?;
        ctx.db.sale_order().id().update(SaleOrder {
            metadata: Some(new_metadata),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..order
        });
        write_business_audit(
            ctx,
            organization_id,
            "apply_omnichannel_allocation",
            AuditLogParams {
                company_id: Some(company_id),
                table_name: "sale_order",
                record_id: order_id,
                action: "ALLOCATION_CANCEL",
                old_values: None,
                new_values: Some(
                    serde_json::json!({
                        "request_id": cancelled.request_id,
                        "status": "cancelled",
                    })
                    .to_string(),
                ),
                changed_fields: vec!["metadata".to_string()],
                metadata: None,
            },
        )?;
        return Ok(());
    }

    if action != "allocate" && action != "preview" {
        return Err(format!(
            "Unsupported omnichannel allocation action '{action}'; expected 'allocate', 'preview', or 'cancel'"
        ));
    }

    let channel = AllocationChannel::parse(params.channel.as_deref());
    let request_id = meta_input
        .request_id
        .or(meta_input.idempotency_key)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "alloc:{organization_id}:{company_id}:{order_id}:{}:{}",
                channel.as_str(),
                params.preferred_route_id.unwrap_or(0)
            )
        });

    // Idempotent replay check: never reserve stock twice for the same request_id.
    if action == "allocate" {
        if let Some(ref prev) = existing_plan {
            if prev.request_id == request_id && prev.status == AllocationStatus::Reserved {
                return Ok(());
            }
            if prev.status == AllocationStatus::Reserved {
                if prev.pickings_created {
                    return Err(
                        "Cannot re-allocate order after outgoing pickings have already been created"
                            .to_string(),
                    );
                }
                release_plan_reservations_in_db(ctx, organization_id, company_id, prev)?;
            }
        }
    }

    let mut order_lines: Vec<SaleOrderLine> = ctx
        .db
        .sale_order_line()
        .order_line_by_order()
        .filter(&order_id)
        .filter(|l| l.display_type.is_none() && l.product_uom_qty > 0.0)
        .collect();
    order_lines.sort_by_key(|l| (l.sequence, l.id));

    let mut demand_lines = Vec::new();
    for line in &order_lines {
        if order.is_dropship || !product_requires_stock(ctx, line.product_id) {
            continue;
        }
        let stock_qty = to_product_stock_qty(
            ctx,
            organization_id,
            line.product_id,
            line.product_uom,
            line.product_uom_qty,
        )?;
        demand_lines.push(AllocationDemandLine {
            line_id: line.id,
            product_id: line.product_id,
            product_name: line.name.clone(),
            requested_qty: stock_qty,
            sequence: line.sequence,
        });
    }

    if demand_lines.is_empty() {
        return Err("Order has no storable lines requiring stock allocation".to_string());
    }

    let candidates = collect_company_warehouse_candidates(
        ctx,
        organization_id,
        company_id,
        order.warehouse_id,
        params.preferred_route_id,
    );
    if candidates.is_empty() {
        return Err("No active warehouses configured for this company".to_string());
    }

    let mut ledger = StockReservationLedger::new();
    for candidate in &candidates {
        for demand in &demand_lines {
            let avail = available_qty_at_warehouse(
                ctx,
                organization_id,
                company_id,
                demand.product_id,
                candidate.warehouse_id,
            );
            ledger.set_stock(candidate.warehouse_id, demand.product_id, avail, 0.0);
        }
    }

    let policy = ChannelRoutingPolicy {
        channel,
        preferred_route_id: params.preferred_route_id,
        explicit_warehouse_priorities: meta_input.warehouse_priorities.unwrap_or_default(),
        allow_split: meta_input.allow_split.unwrap_or(true),
        allow_backorder: meta_input.allow_backorder.unwrap_or(true),
    };
    let request = AllocationRequest {
        request_id: request_id.clone(),
        order_id,
        organization_id,
        company_id,
        lines: demand_lines,
    };

    let plan = if action == "preview" {
        ledger.preview_plan(&request, &candidates, &policy, now_micros)?
    } else {
        let reserved_plan =
            ledger.allocate_and_reserve(&request, &candidates, &policy, now_micros)?;
        for line in &reserved_plan.lines {
            for slice in &line.splits {
                if slice.reserved_qty > QTY_EPSILON {
                    reserve_quantity_at_location(
                        ctx,
                        organization_id,
                        company_id,
                        line.product_id,
                        slice.location_id,
                        slice.reserved_qty,
                    )?;
                }
            }
        }
        reserved_plan
    };

    // Reflect allocation summary onto lines & order metadata.
    for line_result in &plan.lines {
        if let Some(line) = ctx.db.sale_order_line().id().find(&line_result.line_id) {
            ctx.db.sale_order_line().id().update(SaleOrderLine {
                free_qty_today: line_result.allocated_qty,
                qty_at_date: line_result.allocated_qty,
                route_id: params.preferred_route_id.or(line.route_id),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..line
            });
        }
    }

    let new_metadata = merge_allocation_plan_into_metadata(&order.metadata, &plan)?;
    let updated_warehouse_id = if action == "allocate" && plan.total_allocated_qty > QTY_EPSILON {
        plan.primary_warehouse_id
    } else {
        order.warehouse_id
    };

    ctx.db.sale_order().id().update(SaleOrder {
        warehouse_id: updated_warehouse_id,
        metadata: Some(new_metadata),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_business_audit(
        ctx,
        organization_id,
        "apply_omnichannel_allocation",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "sale_order",
            record_id: order_id,
            action: if action == "preview" {
                "ALLOCATION_PREVIEW"
            } else {
                "ALLOCATION_RESERVE"
            },
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "request_id": plan.request_id,
                    "channel": plan.channel,
                    "primary_warehouse_id": plan.primary_warehouse_id,
                    "total_requested_qty": plan.total_requested_qty,
                    "total_allocated_qty": plan.total_allocated_qty,
                    "total_backordered_qty": plan.total_backordered_qty,
                    "status": plan.status,
                })
                .to_string(),
            ),
            changed_fields: vec!["warehouse_id".to_string(), "metadata".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Releases any unconsumed omnichannel reservations on `cancel_sale_order` and marks
/// the persisted allocation plan `Cancelled` so stock is restored exactly once.
pub(crate) fn release_omnichannel_reservations_on_order_cancel(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_metadata: &Option<String>,
) -> Result<Option<String>, String> {
    let Some(plan) = parse_order_allocation_plan(order_metadata) else {
        return Ok(order_metadata.clone());
    };
    if plan.status == AllocationStatus::Cancelled {
        return Ok(order_metadata.clone());
    }
    release_plan_reservations_in_db(ctx, organization_id, company_id, &plan)?;
    let cancelled = AllocationPlan {
        status: AllocationStatus::Cancelled,
        released_at_micros: Some(ctx.timestamp.to_micros_since_unix_epoch()),
        ..plan
    };
    let updated = merge_allocation_plan_into_metadata(order_metadata, &cancelled)?;
    Ok(Some(updated))
}

/// If a `SaleOrder` already has a reserved omnichannel `AllocationPlan` in its metadata,
/// materializes split outgoing `StockPicking` rows per allocated warehouse (using the
/// existing reservations without double-reserving) plus a bounded backorder picking for
/// any unallocated remainder.
///
/// Returns `Ok(Some(used_off_primary))` if handled via omnichannel plan, or `Ok(None)`
/// if the order has no active omnichannel plan (so callers fall back to legacy single-WH ATP).
pub(crate) fn create_pickings_from_omnichannel_plan(
    ctx: &ReducerContext,
    organization_id: u64,
    order: &SaleOrder,
    order_lines: &[SaleOrderLine],
    order_label: &str,
) -> Result<Option<bool>, String> {
    let Some(plan) = parse_order_allocation_plan(&order.metadata) else {
        return Ok(None);
    };
    if plan.status != AllocationStatus::Reserved || plan.pickings_created {
        return Ok(None);
    }
    plan.assert_quantity_conservation()?;

    let company_id = order.company_id;
    let dest_location = resolve_customer_stock_location(ctx, organization_id, company_id)?;

    // Group allocated slices deterministically by warehouse_id.
    let mut by_warehouse: BTreeMap<u64, Vec<(&SaleOrderLine, &WarehouseSlice)>> = BTreeMap::new();
    let mut backorder_items: Vec<(&SaleOrderLine, &BackorderSlice)> = Vec::new();
    let mut line_map: BTreeMap<u64, &SaleOrderLine> = BTreeMap::new();
    for line in order_lines {
        line_map.insert(line.id, line);
    }

    for line_res in &plan.lines {
        let Some(&so_line) = line_map.get(&line_res.line_id) else {
            continue;
        };
        for slice in &line_res.splits {
            if slice.reserved_qty > QTY_EPSILON {
                by_warehouse
                    .entry(slice.warehouse_id)
                    .or_default()
                    .push((so_line, slice));
            }
        }
        if let Some(ref bo) = line_res.backorder {
            if bo.backordered_qty > QTY_EPSILON {
                backorder_items.push((so_line, bo));
            }
        }
    }

    let mut picking_ids = order.picking_ids.clone();
    let mut primary_picking_id: Option<u64> = None;
    let mut used_off_primary = false;
    let warehouse_count = by_warehouse.len();

    for (warehouse_id, items) in &by_warehouse {
        if *warehouse_id != order.warehouse_id {
            used_off_primary = true;
        }
        let src_location = resolve_warehouse_stock_location(ctx, *warehouse_id);
        let picking_name = if warehouse_count == 1 && backorder_items.is_empty() {
            format!("OUT/{order_label}")
        } else {
            format!("OUT/{order_label}/WH{warehouse_id}")
        };
        let first_product = items.first().map(|(l, _)| l.product_id);

        create_stock_picking(
            ctx,
            organization_id,
            CreateStockPickingParams {
                company_id: Some(company_id),
                name: picking_name.clone(),
                picking_type_id: 1,
                location_id: src_location,
                location_dest_id: dest_location,
                move_type: "direct".to_string(),
                priority: "1".to_string(),
                partner_id: Some(order.partner_id),
                contact_id: None,
                scheduled_date: Some(ctx.timestamp),
                origin: Some(format!("SO/{order_label}")),
                note: order.note.clone(),
                user_id: None,
                sale_id: Some(order.id),
                purchase_id: None,
                group_id: None,
                is_locked: false,
                immediate_transfer: false,
                is_printed: false,
                is_return: false,
                has_scrap_move: false,
                has_tracking: false,
                date: None,
                date_done: None,
                backorder_id: None,
                backorder_ids: vec![],
                show_operations: false,
                show_lots_text: false,
                show_reserved: true,
                show_check_availability: false,
                show_validate: true,
                show_mark_as_todo: false,
                show_set_qty_button: false,
                show_clear_qty_button: false,
                show_lots_m2o: false,
                product_id: first_product,
                lot_id: None,
                package_id: None,
                result_package_id: None,
                owner_id: None,
                display_lot_id: None,
                location_id_name: None,
                location_dest_id_name: None,
                picking_code: Some("outgoing".to_string()),
                product_tracking: None,
                product_barcode: None,
                move_line_exist: false,
                has_packages: false,
                has_move_lines: false,
                has_package: false,
                has_lot: false,
                has_owner: false,
                has_entire_package_src: false,
                has_entire_package_dest: false,
                package_level_ids: vec![],
                batch_id: None,
                metadata: Some(
                    serde_json::json!({
                        "sale_order_id": order.id,
                        "allocation_request_id": plan.request_id,
                        "channel": plan.channel,
                        "fulfillment_warehouse_id": warehouse_id,
                        "primary_warehouse_id": order.warehouse_id,
                        "omnichannel_reserved": true,
                    })
                    .to_string(),
                ),
            },
        )?;

        let picking = ctx
            .db
            .stock_picking()
            .iter()
            .find(|p| {
                p.organization_id == organization_id
                    && p.sale_id == Some(order.id)
                    && !p.is_return
                    && p.name == picking_name
            })
            .ok_or("Allocated outgoing picking not found after create")?;

        if primary_picking_id.is_none() {
            primary_picking_id = Some(picking.id);
        }

        for (idx, (line, slice)) in items.iter().enumerate() {
            create_stock_move(
                ctx,
                organization_id,
                CreateStockMoveParams {
                    company_id: Some(company_id),
                    name: format!("{} x {}", slice.reserved_qty, line.name),
                    product_id: line.product_id,
                    product_tmpl_id: line.product_id,
                    product_uom: line.product_uom,
                    product_uom_qty: slice.reserved_qty,
                    location_id: src_location,
                    location_dest_id: dest_location,
                    date_expected: ctx.timestamp,
                    move_type: "outgoing".to_string(),
                    priority: "1".to_string(),
                    reference: Some(format!("SO/{order_label}")),
                    sequence: ((idx + 1) as i32) * 10,
                    origin: Some(format!("SO/{order_label}")),
                    note: Some(slice.rationale.clone()),
                    date: None,
                    date_deadline: None,
                    picking_id: Some(picking.id),
                    picking_type_id: Some(1),
                    partner_id: Some(order.partner_id),
                    product_variant_id: line.product_variant_id,
                    group_id: None,
                    rule_id: None,
                    procure_method: "make_to_stock".to_string(),
                    price_unit: line.price_unit,
                    scrapped: false,
                    to_refund: false,
                    propagate_cancel: true,
                    delay_alert: false,
                    product_packaging_id: None,
                    product_packaging_qty: 0.0,
                    warehouse_id: Some(*warehouse_id),
                    production_id: None,
                    raw_material_production_id: None,
                    unbuild_id: None,
                    consume_unbuild_id: None,
                    cost_share: 0.0,
                    is_subcontract: false,
                    purchase_line_id: None,
                    need_release: false,
                    release_ready: false,
                    propagation_cancel: true,
                    has_tracking: false,
                    inventory_id: None,
                    sale_line_id: Some(line.id),
                    lot_id: None,
                    serial_id: None,
                    package_id: None,
                    result_package_id: None,
                    owner_id: None,
                    package_level_id: None,
                    product_type: line.product_type.clone(),
                    metadata: Some(
                        serde_json::json!({
                            "allocation_request_id": plan.request_id,
                            "warehouse_id": warehouse_id,
                            "priority_rank": slice.priority_rank,
                        })
                        .to_string(),
                    ),
                },
            )?;
        }

        if !picking_ids.contains(&picking.id) {
            picking_ids.push(picking.id);
        }
    }

    if !backorder_items.is_empty() {
        let bo_wh_id = backorder_items
            .first()
            .map(|(_, bo)| bo.warehouse_id)
            .unwrap_or(order.warehouse_id);
        let bo_src_loc = resolve_warehouse_stock_location(ctx, bo_wh_id);
        let bo_name = format!("OUT/{order_label}/BO");
        let first_product = backorder_items.first().map(|(l, _)| l.product_id);

        create_stock_picking(
            ctx,
            organization_id,
            CreateStockPickingParams {
                company_id: Some(company_id),
                name: bo_name.clone(),
                picking_type_id: 1,
                location_id: bo_src_loc,
                location_dest_id: dest_location,
                move_type: "direct".to_string(),
                priority: "1".to_string(),
                partner_id: Some(order.partner_id),
                contact_id: None,
                scheduled_date: Some(ctx.timestamp),
                origin: Some(format!("SO/{order_label}")),
                note: Some("Omnichannel bounded backorder allocation".to_string()),
                user_id: None,
                sale_id: Some(order.id),
                purchase_id: None,
                group_id: None,
                is_locked: false,
                immediate_transfer: false,
                is_printed: false,
                is_return: false,
                has_scrap_move: false,
                has_tracking: false,
                date: None,
                date_done: None,
                backorder_id: primary_picking_id,
                backorder_ids: vec![],
                show_operations: false,
                show_lots_text: false,
                show_reserved: false,
                show_check_availability: true,
                show_validate: false,
                show_mark_as_todo: true,
                show_set_qty_button: false,
                show_clear_qty_button: false,
                show_lots_m2o: false,
                product_id: first_product,
                lot_id: None,
                package_id: None,
                result_package_id: None,
                owner_id: None,
                display_lot_id: None,
                location_id_name: None,
                location_dest_id_name: None,
                picking_code: Some("outgoing".to_string()),
                product_tracking: None,
                product_barcode: None,
                move_line_exist: false,
                has_packages: false,
                has_move_lines: false,
                has_package: false,
                has_lot: false,
                has_owner: false,
                has_entire_package_src: false,
                has_entire_package_dest: false,
                package_level_ids: vec![],
                batch_id: None,
                metadata: Some(
                    serde_json::json!({
                        "sale_order_id": order.id,
                        "allocation_request_id": plan.request_id,
                        "channel": plan.channel,
                        "omnichannel_backorder": true,
                    })
                    .to_string(),
                ),
            },
        )?;

        let bo_picking = ctx
            .db
            .stock_picking()
            .iter()
            .find(|p| {
                p.organization_id == organization_id
                    && p.sale_id == Some(order.id)
                    && !p.is_return
                    && p.name == bo_name
            })
            .ok_or("Backorder outgoing picking not found after create")?;

        for (idx, (line, bo)) in backorder_items.iter().enumerate() {
            create_stock_move(
                ctx,
                organization_id,
                CreateStockMoveParams {
                    company_id: Some(company_id),
                    name: format!("{} x {} (backorder)", bo.backordered_qty, line.name),
                    product_id: line.product_id,
                    product_tmpl_id: line.product_id,
                    product_uom: line.product_uom,
                    product_uom_qty: bo.backordered_qty,
                    location_id: bo_src_loc,
                    location_dest_id: dest_location,
                    date_expected: ctx.timestamp,
                    move_type: "outgoing".to_string(),
                    priority: "1".to_string(),
                    reference: Some(format!("SO/{order_label}")),
                    sequence: ((idx + 1) as i32) * 10,
                    origin: Some(format!("SO/{order_label}")),
                    note: Some(bo.rationale.clone()),
                    date: None,
                    date_deadline: None,
                    picking_id: Some(bo_picking.id),
                    picking_type_id: Some(1),
                    partner_id: Some(order.partner_id),
                    product_variant_id: line.product_variant_id,
                    group_id: None,
                    rule_id: None,
                    procure_method: "make_to_order".to_string(),
                    price_unit: line.price_unit,
                    scrapped: false,
                    to_refund: false,
                    propagate_cancel: true,
                    delay_alert: false,
                    product_packaging_id: None,
                    product_packaging_qty: 0.0,
                    warehouse_id: Some(bo.warehouse_id),
                    production_id: None,
                    raw_material_production_id: None,
                    unbuild_id: None,
                    consume_unbuild_id: None,
                    cost_share: 0.0,
                    is_subcontract: false,
                    purchase_line_id: None,
                    need_release: false,
                    release_ready: false,
                    propagation_cancel: true,
                    has_tracking: false,
                    inventory_id: None,
                    sale_line_id: Some(line.id),
                    lot_id: None,
                    serial_id: None,
                    package_id: None,
                    result_package_id: None,
                    owner_id: None,
                    package_level_id: None,
                    product_type: line.product_type.clone(),
                    metadata: Some(
                        serde_json::json!({
                            "allocation_request_id": plan.request_id,
                            "omnichannel_backorder": true,
                        })
                        .to_string(),
                    ),
                },
            )?;
        }

        if !picking_ids.contains(&bo_picking.id) {
            picking_ids.push(bo_picking.id);
        }
    }

    let updated_plan = AllocationPlan {
        pickings_created: true,
        ..plan
    };
    let updated_metadata = merge_allocation_plan_into_metadata(&order.metadata, &updated_plan)?;
    let fresh_order = ctx
        .db
        .sale_order()
        .id()
        .find(&order.id)
        .ok_or("Sale order not found after omnichannel picking create")?;
    ctx.db.sale_order().id().update(SaleOrder {
        delivery_count: picking_ids.len() as u32,
        picking_ids,
        metadata: Some(updated_metadata),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..fresh_order
    });

    Ok(Some(used_off_primary))
}

/// Returns true if a stock move represents an unreserved omnichannel backorder move
/// (so `cancel_sale_order` does not attempt to unreserve stock that was never reserved).
pub(crate) fn is_unreserved_omnichannel_backorder_move(metadata: &Option<String>) -> bool {
    let Some(raw) = metadata.as_deref() else {
        return false;
    };
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.get("omnichannel_backorder")?.as_bool())
        .unwrap_or(false)
}

// ── Unit Tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::thread;

    fn sample_candidates() -> Vec<WarehouseCandidate> {
        vec![
            WarehouseCandidate {
                warehouse_id: 20,
                warehouse_code: "KGL-HUB".to_string(),
                warehouse_name: "Kigali Hub".to_string(),
                location_id: 200,
                sequence: 10,
                is_primary: false,
                is_route_preferred: false,
                resupply_rank: Some(0),
                is_active: true,
            },
            WarehouseCandidate {
                warehouse_id: 10,
                warehouse_code: "MAIN".to_string(),
                warehouse_name: "Main Warehouse".to_string(),
                location_id: 100,
                sequence: 10,
                is_primary: true,
                is_route_preferred: false,
                resupply_rank: None,
                is_active: true,
            },
            WarehouseCandidate {
                warehouse_id: 30,
                warehouse_code: "NBO-OVF".to_string(),
                warehouse_name: "Nairobi Overflow".to_string(),
                location_id: 300,
                sequence: 20,
                is_primary: false,
                is_route_preferred: false,
                resupply_rank: Some(1),
                is_active: true,
            },
        ]
    }

    fn single_line_request(request_id: &str, order_id: u64, qty: f64) -> AllocationRequest {
        AllocationRequest {
            request_id: request_id.to_string(),
            order_id,
            organization_id: 1,
            company_id: 1,
            lines: vec![AllocationDemandLine {
                line_id: order_id * 10 + 1,
                product_id: 501,
                product_name: "Solar Inverter 5kW".to_string(),
                requested_qty: qty,
                sequence: 10,
            }],
        }
    }

    #[test]
    fn race_two_channels_for_final_unit_only_one_reserves_loser_routes_or_backorders() {
        let mut ledger = StockReservationLedger::new();
        // Primary warehouse 10 has exactly 1 final unit available (5 on hand, 4 reserved).
        ledger.set_stock(10, 501, 5.0, 4.0);
        // Overflow warehouse 20 has 1 unit available; warehouse 30 has 0.
        ledger.set_stock(20, 501, 1.0, 0.0);
        ledger.set_stock(30, 501, 0.0, 0.0);

        let service = ConcurrentAllocationService::new(ledger);
        let barrier = Arc::new(Barrier::new(2));
        let candidates = Arc::new(sample_candidates());

        let svc_web = service.clone();
        let bar_web = barrier.clone();
        let cand_web = candidates.clone();
        let t_web = thread::spawn(move || {
            let policy = ChannelRoutingPolicy {
                channel: AllocationChannel::Web,
                allow_split: true,
                allow_backorder: true,
                ..Default::default()
            };
            bar_web.wait();
            svc_web.allocate_and_reserve(
                &single_line_request("req-web-1", 101, 1.0),
                &cand_web,
                &policy,
                1_700_000_000_000_000,
            )
        });

        let svc_store = service.clone();
        let bar_store = barrier.clone();
        let cand_store = candidates.clone();
        let t_store = thread::spawn(move || {
            let policy = ChannelRoutingPolicy {
                channel: AllocationChannel::Store,
                allow_split: true,
                allow_backorder: true,
                ..Default::default()
            };
            bar_store.wait();
            svc_store.allocate_and_reserve(
                &single_line_request("req-store-1", 102, 1.0),
                &cand_store,
                &policy,
                1_700_000_000_000_001,
            )
        });

        let plan_web = t_web.join().expect("web thread").expect("web plan");
        let plan_store = t_store.join().expect("store thread").expect("store plan");

        assert!(plan_web.assert_quantity_conservation().is_ok());
        assert!(plan_store.assert_quantity_conservation().is_ok());

        let wh_web = plan_web.lines[0].splits[0].warehouse_id;
        let wh_store = plan_store.lines[0].splits[0].warehouse_id;
        // One order gets WH 10 (the final unit), the loser routes deterministically to WH 20.
        assert_ne!(wh_web, wh_store);
        assert!(
            (wh_web == 10 && wh_store == 20) || (wh_web == 20 && wh_store == 10),
            "expected split between WH 10 and WH 20, got {wh_web} and {wh_store}"
        );
        // Zero overselling across both warehouses.
        assert_eq!(service.snapshot_available(10, 501).expect("avail 10"), 0.0);
        assert_eq!(service.snapshot_available(20, 501).expect("avail 20"), 0.0);
        assert_eq!(service.snapshot_reserved(10, 501).expect("res 10"), 5.0);
        assert_eq!(service.snapshot_reserved(20, 501).expect("res 20"), 1.0);

        // Now race two more orders when ZERO units remain anywhere -> both get bounded backorders.
        let plan_bo = service
            .allocate_and_reserve(
                &single_line_request("req-bo-3", 103, 2.0),
                &candidates,
                &ChannelRoutingPolicy::default(),
                1_700_000_000_000_002,
            )
            .expect("backorder plan");
        assert_eq!(plan_bo.total_allocated_qty, 0.0);
        assert_eq!(plan_bo.total_backordered_qty, 2.0);
        assert_eq!(plan_bo.total_requested_qty, 2.0);
        assert!(plan_bo.lines[0].backorder.is_some());
    }

    #[test]
    fn race_for_single_final_unit_across_entire_network_produces_one_winner_and_one_backorder() {
        let mut ledger = StockReservationLedger::new();
        ledger.set_stock(10, 501, 1.0, 0.0);
        ledger.set_stock(20, 501, 0.0, 0.0);
        ledger.set_stock(30, 501, 0.0, 0.0);

        let service = ConcurrentAllocationService::new(ledger);
        let barrier = Arc::new(Barrier::new(2));
        let candidates = Arc::new(sample_candidates());

        let handles: Vec<_> = [(201u64, "race-a"), (202u64, "race-b")]
            .into_iter()
            .map(|(order_id, req_id)| {
                let svc = service.clone();
                let bar = barrier.clone();
                let cand = candidates.clone();
                thread::spawn(move || {
                    bar.wait();
                    svc.allocate_and_reserve(
                        &single_line_request(req_id, order_id, 1.0),
                        &cand,
                        &ChannelRoutingPolicy::default(),
                        1_700_000_000_000_010,
                    )
                })
            })
            .collect();

        let plans: Vec<AllocationPlan> = handles
            .into_iter()
            .map(|h| h.join().expect("thread").expect("plan"))
            .collect();

        let winners: Vec<_> = plans
            .iter()
            .filter(|p| p.total_allocated_qty == 1.0)
            .collect();
        let losers: Vec<_> = plans
            .iter()
            .filter(|p| p.total_backordered_qty == 1.0)
            .collect();
        assert_eq!(
            winners.len(),
            1,
            "exactly one order must win the final unit"
        );
        assert_eq!(
            losers.len(),
            1,
            "the losing order must receive a bounded backorder"
        );
        assert_eq!(service.snapshot_reserved(10, 501).expect("reserved"), 1.0);
        assert_eq!(service.snapshot_available(10, 501).expect("available"), 0.0);
    }

    #[test]
    fn deterministic_routing_respects_priority_and_tiebreaks_by_warehouse_id() {
        let candidates = vec![
            WarehouseCandidate {
                warehouse_id: 42,
                warehouse_code: "WH-42".to_string(),
                warehouse_name: "Warehouse 42".to_string(),
                location_id: 420,
                sequence: 10,
                is_primary: false,
                is_route_preferred: false,
                resupply_rank: None,
                is_active: true,
            },
            WarehouseCandidate {
                warehouse_id: 7,
                warehouse_code: "WH-07".to_string(),
                warehouse_name: "Warehouse 7".to_string(),
                location_id: 70,
                sequence: 10,
                is_primary: false,
                is_route_preferred: false,
                resupply_rank: None,
                is_active: true,
            },
            WarehouseCandidate {
                warehouse_id: 99,
                warehouse_code: "WH-99".to_string(),
                warehouse_name: "Warehouse 99".to_string(),
                location_id: 990,
                sequence: 5,
                is_primary: false,
                is_route_preferred: false,
                resupply_rank: None,
                is_active: false, // inactive must be excluded
            },
        ];

        let mut policy = ChannelRoutingPolicy {
            channel: AllocationChannel::Web,
            ..Default::default()
        };
        let ranked = rank_warehouses(&candidates, &policy);
        // Same sequence -> strictly tie-breaks by warehouse_id ascending (7 before 42); inactive 99 excluded.
        assert_eq!(
            ranked.iter().map(|r| r.warehouse_id).collect::<Vec<_>>(),
            vec![7, 42]
        );

        // Explicit priority override flips order deterministically.
        policy.explicit_warehouse_priorities.insert(42, 1);
        policy.explicit_warehouse_priorities.insert(7, 2);
        let ranked_override = rank_warehouses(&candidates, &policy);
        assert_eq!(
            ranked_override
                .iter()
                .map(|r| r.warehouse_id)
                .collect::<Vec<_>>(),
            vec![42, 7]
        );
    }

    #[test]
    fn cancellation_restores_stock_once_and_replay_never_double_reserves() {
        let mut ledger = StockReservationLedger::new();
        ledger.set_stock(10, 501, 10.0, 2.0); // 8 available

        let candidates = sample_candidates();
        let policy = ChannelRoutingPolicy::default();
        let req = single_line_request("idem-order-55", 55, 5.0);

        let first = ledger
            .allocate_and_reserve(&req, &candidates, &policy, 1000)
            .expect("first reserve");
        assert_eq!(first.total_allocated_qty, 5.0);
        assert_eq!(ledger.reserved(10, 501), 7.0);
        assert_eq!(ledger.available(10, 501), 3.0);

        // Idempotent replay with same request_id must NOT reserve again.
        let replayed = ledger
            .allocate_and_reserve(&req, &candidates, &policy, 2000)
            .expect("idempotent replay");
        assert_eq!(replayed, first);
        assert_eq!(ledger.reserved(10, 501), 7.0);
        assert_eq!(ledger.available(10, 501), 3.0);

        // Cancel restores available stock back to 8 (reserved back to 2) exactly once.
        let cancelled_first = ledger
            .cancel_reservation("idem-order-55", 3000)
            .expect("first cancel");
        assert_eq!(cancelled_first.status, AllocationStatus::Cancelled);
        assert_eq!(ledger.reserved(10, 501), 2.0);
        assert_eq!(ledger.available(10, 501), 8.0);

        // Second cancel is an idempotent no-op and must NOT underflow / double-unreserve.
        let cancelled_second = ledger
            .cancel_reservation("idem-order-55", 4000)
            .expect("second cancel");
        assert_eq!(cancelled_second, cancelled_first);
        assert_eq!(ledger.reserved(10, 501), 2.0);
        assert_eq!(ledger.available(10, 501), 8.0);
    }

    #[test]
    fn split_partial_fulfillment_and_backorder_conserves_exact_quantities() {
        let mut ledger = StockReservationLedger::new();
        ledger.set_stock(10, 501, 6.0, 2.0); // 4 available at primary WH 10
        ledger.set_stock(20, 501, 3.0, 0.0); // 3 available at WH 20
        ledger.set_stock(30, 501, 2.0, 1.0); // 1 available at WH 30

        let candidates = sample_candidates();
        let policy = ChannelRoutingPolicy {
            channel: AllocationChannel::Direct,
            allow_split: true,
            allow_backorder: true,
            ..Default::default()
        };
        let req = single_line_request("split-bo-req", 88, 11.0);

        let plan = ledger
            .allocate_and_reserve(&req, &candidates, &policy, 5000)
            .expect("split + backorder plan");
        assert!(plan.assert_quantity_conservation().is_ok());

        let line = &plan.lines[0];
        assert_eq!(line.requested_qty, 11.0);
        assert_eq!(line.allocated_qty, 8.0);
        assert_eq!(line.backordered_qty, 3.0);
        assert_eq!(line.splits.len(), 3);
        assert_eq!(line.splits[0].warehouse_id, 10);
        assert_eq!(line.splits[0].reserved_qty, 4.0);
        assert_eq!(line.splits[1].warehouse_id, 20);
        assert_eq!(line.splits[1].reserved_qty, 3.0);
        assert_eq!(line.splits[2].warehouse_id, 30);
        assert_eq!(line.splits[2].reserved_qty, 1.0);
        let bo = line.backorder.as_ref().expect("bounded backorder");
        assert_eq!(bo.warehouse_id, 10);
        assert_eq!(bo.backordered_qty, 3.0);

        // When backorders are disabled, shortfall fails closed with zero state mutation.
        let mut strict_ledger = StockReservationLedger::new();
        strict_ledger.set_stock(10, 501, 4.0, 0.0);
        let strict_policy = ChannelRoutingPolicy {
            allow_split: true,
            allow_backorder: false,
            ..Default::default()
        };
        let err = strict_ledger
            .allocate_and_reserve(
                &single_line_request("strict-fail", 89, 5.0),
                &candidates,
                &strict_policy,
                6000,
            )
            .expect_err("must fail closed");
        assert!(err.contains("backorders disabled"));
        assert_eq!(strict_ledger.reserved(10, 501), 0.0);
    }
}
