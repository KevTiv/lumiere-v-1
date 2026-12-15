//! Offline / intermittent remote warehouse sync — durable intents + apply.
//!
//! Clients queue ops with idempotency keys, flush when online, and apply once.
use crate::core::business_changes::write_business_audit;
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::permissions::caller_delegated_company_scope;
use crate::core::reference::uom;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::barcode::{record_barcode_scan, resolve_barcode, RecordBarcodeScanParams};
use crate::inventory::cycle_count::{
    prepare_cycle_count_line, stock_cycle_count, write_cycle_count_line, PreparedCountLine,
    RecordCycleCountLineParams,
};
use crate::inventory::inventory_close::assert_inventory_writable;
use crate::inventory::product::{product, product_packaging};
use crate::inventory::product_category::product_category;
use crate::inventory::stock::stock_picking;
use crate::inventory::tracking::stock_production_lot;
use crate::inventory::warehouse::{stock_location, warehouse, Warehouse};
use crate::workflow::authorization::require_workflow_company_access;
use serde::Deserialize;
use std::collections::HashSet;

mod review;
pub(super) use review::notify_posted_count;

// ── Tables ───────────────────────────────────────────────────────────────────

#[derive(Clone)]
#[spacetimedb::table(
    accessor = warehouse_sync_intent,
    public,
    index(accessor = warehouse_sync_intent_by_org, btree(columns = [organization_id])),
    index(accessor = warehouse_sync_intent_by_company, btree(columns = [company_id])),
    index(accessor = warehouse_sync_intent_by_status, btree(columns = [status])),
    index(accessor = warehouse_sync_intent_by_key, btree(columns = [idempotency_key]))
)]
pub struct WarehouseSyncIntent {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub warehouse_id: u64,
    /// barcode_scan | cycle_count_line
    pub op_type: String,
    pub status: String,
    pub idempotency_key: String,
    pub device_id: Option<String>,
    pub payload: String,
    pub last_error: Option<String>,
    pub attempt_count: u32,
    pub applied_at: Option<Timestamp>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateWarehouseSyncIntentParams {
    pub warehouse_id: u64,
    pub op_type: String,
    pub idempotency_key: String,
    pub device_id: Option<String>,
    pub payload: String,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct FailWarehouseSyncIntentParams {
    pub last_error: String,
    pub metadata: Option<String>,
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// JS clients send decimal strings for lossless u64 IDs. Older warehouse clients
// used JSON integers. Never turn an invalid optional lot/context ID into None.
#[derive(Deserialize)]
#[serde(try_from = "serde_json::Value")]
struct Id(u64);

impl TryFrom<serde_json::Value> for Id {
    type Error = &'static str;

    fn try_from(value: serde_json::Value) -> Result<Self, Self::Error> {
        let id = match value {
            serde_json::Value::String(raw) => {
                raw.parse::<u64>().ok().filter(|n| n.to_string() == raw)
            }
            other => other.as_u64(),
        };
        id.filter(|n| *n != 0)
            .map(Self)
            .ok_or("invalid warehouse resource ID")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScanPayload {
    barcode: String,
    barcode_type: Option<String>,
    context_type: Option<String>,
    context_id: Option<Id>,
    quantity: Option<f64>,
    uom_id: Option<Id>,
    session_id: Option<String>,
    device_id: Option<String>,
    metadata: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CountPayload {
    cycle_count_id: Id,
    product_id: Id,
    location_id: Id,
    lot_id: Option<Id>,
    qty_counted: f64,
    uom_id: Id,
    notes: Option<String>,
    metadata: Option<String>,
    base_cycle_updated_at_micros: Option<String>,
    base_expected_qty: Option<f64>,
}

enum Command {
    Scan(RecordBarcodeScanParams),
    Count {
        cycle_id: u64,
        params: RecordCycleCountLineParams,
        base_revision: Option<i64>,
        base_expected_qty: Option<f64>,
    },
}

fn valid_key(value: &str, max_len: usize) -> bool {
    !value.is_empty() && value.len() <= max_len && value.trim() == value
}

fn parse_command(op: &str, payload: &str, device_id: Option<&str>) -> Result<Command, String> {
    if payload.len() > 32 * 1024 || device_id.is_some_and(|id| !valid_key(id, 128)) {
        return Err("Invalid warehouse device or payload size".into());
    }
    match op {
        "barcode_scan" => {
            let scan: ScanPayload =
                serde_json::from_str(payload).map_err(|_| "Invalid barcode_scan payload")?;
            if !valid_key(&scan.barcode, 256)
                || scan
                    .quantity
                    .is_some_and(|qty| !qty.is_finite() || qty <= 0.0)
                || scan.device_id.as_deref().is_some_and(|id| {
                    !valid_key(id, 128) || device_id.is_some_and(|expected| id != expected)
                })
            {
                return Err("Invalid barcode, quantity or device".into());
            }
            Ok(Command::Scan(RecordBarcodeScanParams {
                barcode: scan.barcode,
                barcode_type: scan.barcode_type.unwrap_or_else(|| "unknown".into()),
                context_type: scan.context_type,
                context_id: scan.context_id.map(|id| id.0),
                quantity: scan.quantity,
                uom_id: scan.uom_id.map(|id| id.0),
                session_id: scan.session_id,
                device_id: scan.device_id.or_else(|| device_id.map(str::to_owned)),
                metadata: scan.metadata,
            }))
        }
        "cycle_count_line" => {
            let count: CountPayload =
                serde_json::from_str(payload).map_err(|_| "Invalid cycle_count_line payload")?;
            if !count.qty_counted.is_finite()
                || count.qty_counted < 0.0
                || count
                    .base_expected_qty
                    .is_some_and(|qty| !qty.is_finite() || qty < 0.0)
                || count.notes.as_ref().is_some_and(|notes| notes.len() > 4096)
            {
                return Err("Invalid cycle count quantity or notes".into());
            }
            let base_revision = count
                .base_cycle_updated_at_micros
                .map(|raw| {
                    raw.parse::<i64>()
                        .ok()
                        .filter(|n| n.to_string() == raw)
                        .ok_or("Invalid cycle count revision")
                })
                .transpose()?;
            Ok(Command::Count {
                cycle_id: count.cycle_count_id.0,
                params: RecordCycleCountLineParams {
                    product_id: count.product_id.0,
                    location_id: count.location_id.0,
                    lot_id: count.lot_id.map(|id| id.0),
                    qty_counted: count.qty_counted,
                    uom_id: count.uom_id.0,
                    notes: count.notes,
                    metadata: count.metadata,
                },
                base_revision,
                base_expected_qty: count.base_expected_qty,
            })
        }
        _ => Err("Unsupported warehouse sync operation".into()),
    }
}

fn authorize(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    warehouse_id: u64,
    op_type: &str,
) -> Result<Warehouse, String> {
    check_permission(ctx, organization_id, "stock_picking", "write")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    if caller_delegated_company_scope(ctx, organization_id).is_some_and(|id| id != company_id) {
        return Err("Warehouse is outside delegated company scope".into());
    }
    match op_type {
        "barcode_scan" => check_permission(ctx, organization_id, "barcode_scan", "create")?,
        "cycle_count_line" => {
            check_permission(ctx, organization_id, "stock_count_sheet", "create")?
        }
        _ => return Err("Unsupported warehouse sync operation".into()),
    }
    ctx.db
        .warehouse()
        .id()
        .find(warehouse_id)
        .filter(|wh| {
            wh.organization_id == organization_id
                && wh.company_id == company_id
                && wh.active
                && wh.is_active
        })
        .ok_or_else(|| "Warehouse unavailable in this company".into())
}

fn scoped_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
) -> Result<WarehouseSyncIntent, String> {
    ctx.db
        .warehouse_sync_intent()
        .id()
        .find(intent_id)
        .filter(|row| row.organization_id == organization_id && row.company_id == company_id)
        .ok_or_else(|| "Warehouse sync intent not found".into())
}

fn owned_warehouse(
    ctx: &ReducerContext,
    intent: &WarehouseSyncIntent,
) -> Result<Warehouse, String> {
    if intent.create_uid != ctx.sender() {
        return Err("Warehouse sync intent not found".into());
    }
    authorize(
        ctx,
        intent.organization_id,
        intent.company_id,
        intent.warehouse_id,
        &intent.op_type,
    )
}

/// A bin must reach one of this warehouse's locations through active, in-scope parents.
fn require_location(ctx: &ReducerContext, wh: &Warehouse, id: u64) -> Result<(), String> {
    let roots = [
        Some(wh.lot_stock_id),
        wh.wh_input_stock_loc_id,
        wh.wh_pack_stock_loc_id,
        wh.wh_output_stock_loc_id,
        wh.wh_qc_stock_loc_id,
        wh.wh_scrap_loc_id,
        wh.view_location_id,
    ];
    let mut next = Some(id);
    let mut visited = HashSet::new();
    while let Some(location_id) = next {
        if !visited.insert(location_id) {
            break;
        }
        let location = ctx
            .db
            .stock_location()
            .id()
            .find(location_id)
            .filter(|loc| {
                loc.organization_id == wh.organization_id
                    && loc.company_id.is_none_or(|id| id == wh.company_id)
                    && loc.active
                    && loc.is_active
            })
            .ok_or("Stock location unavailable in this company")?;
        if roots.contains(&Some(location.id)) {
            return Ok(());
        }
        next = location.location_id;
    }
    Err("Location outside this warehouse".into())
}

fn require_product(ctx: &ReducerContext, wh: &Warehouse, id: u64) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(id)
        .filter(|p| {
            p.organization_id == wh.organization_id
                && p.active
                && p.warehouse_id.is_none_or(|id| id == wh.id)
        })
        .ok_or("Product unavailable in this warehouse")?;
    ctx.db
        .product_category()
        .id()
        .find(product.categ_id)
        .filter(|c| {
            c.organization_id == wh.organization_id
                && c.deleted_at.is_none()
                && c.company_id.is_none_or(|id| id == wh.company_id)
        })
        .ok_or("Product category unavailable in this company")?;
    Ok(())
}

fn validate_scan(
    ctx: &ReducerContext,
    wh: &Warehouse,
    scan: &RecordBarcodeScanParams,
) -> Result<(), String> {
    if let Some(id) = scan.context_id {
        match scan.context_type.as_deref() {
            Some("warehouse") if id == wh.id => (),
            Some("location" | "stock_location") => require_location(ctx, wh, id)?,
            Some("cycle_count" | "stock_cycle_count") => {
                let cycle = ctx
                    .db
                    .stock_cycle_count()
                    .id()
                    .find(id)
                    .filter(|c| {
                        c.organization_id == wh.organization_id && c.company_id == wh.company_id
                    })
                    .ok_or("Cycle count unavailable in this company")?;
                require_location(ctx, wh, cycle.location_id)?;
            }
            Some("picking" | "stock_picking") => {
                let picking = ctx
                    .db
                    .stock_picking()
                    .id()
                    .find(id)
                    .filter(|p| {
                        p.organization_id == wh.organization_id && p.company_id == wh.company_id
                    })
                    .ok_or("Picking unavailable in this company")?;
                require_location(ctx, wh, picking.location_id)
                    .or_else(|_| require_location(ctx, wh, picking.location_dest_id))?;
            }
            _ => return Err("Invalid warehouse scan context".into()),
        }
    }
    if let Some(id) = scan.uom_id {
        ctx.db
            .uom()
            .id()
            .find(id)
            .filter(|unit| unit.organization_id == wh.organization_id && unit.is_active)
            .ok_or("Scan unit unavailable in this organization")?;
    }
    // Ordinary scans may be saved unresolved. An offline command must never
    // acknowledge an unresolved or foreign scan as successfully applied.
    let (product_id, lot_id, location_id, packaging_id, error) =
        resolve_barcode(ctx, wh.organization_id, &scan.barcode);
    if error.is_some() {
        return Err("Barcode unavailable in this warehouse".into());
    }
    if let Some(id) = product_id {
        require_product(ctx, wh, id)?;
    }
    if let Some(id) = lot_id {
        let lot = ctx
            .db
            .stock_production_lot()
            .id()
            .find(id)
            .filter(|lot| {
                lot.organization_id == wh.organization_id
                    && lot.company_id == wh.company_id
                    && Some(lot.product_id) == product_id
            })
            .ok_or("Scan lot unavailable in this company")?;
        if let Some(id) = lot.location_id {
            require_location(ctx, wh, id)?;
        }
    }
    if let Some(id) = location_id {
        require_location(ctx, wh, id)?;
    }
    if let Some(id) = packaging_id {
        ctx.db
            .product_packaging()
            .id()
            .find(id)
            .filter(|p| {
                p.organization_id == wh.organization_id
                    && p.company_id.is_none_or(|id| id == wh.company_id)
                    && Some(p.product_id) == product_id
            })
            .ok_or("Packaging unavailable in this company")?;
    }
    Ok(())
}

enum Prepared {
    Scan(RecordBarcodeScanParams),
    Count(PreparedCountLine),
}

fn prepare(
    ctx: &ReducerContext,
    wh: &Warehouse,
    intent: &WarehouseSyncIntent,
) -> Result<Prepared, String> {
    match parse_command(
        &intent.op_type,
        &intent.payload,
        intent.device_id.as_deref(),
    )? {
        Command::Scan(scan) => {
            validate_scan(ctx, wh, &scan)?;
            Ok(Prepared::Scan(scan))
        }
        Command::Count {
            cycle_id,
            params,
            base_revision,
            base_expected_qty,
        } => {
            require_location(ctx, wh, params.location_id)?;
            require_product(ctx, wh, params.product_id)?;
            let prepared =
                prepare_cycle_count_line(ctx, wh.organization_id, wh.company_id, cycle_id, params)
                    .map_err(|err| format!("conflict: {err}"))?;
            prepared.check_baseline(base_revision, base_expected_qty)?;
            Ok(Prepared::Count(prepared))
        }
    }
}

fn finish(
    ctx: &ReducerContext,
    mut intent: WarehouseSyncIntent,
    error: Option<String>,
    audit_metadata: Option<String>,
) -> AuditLogParams {
    let status = if error.is_some() { "failed" } else { "applied" };
    let audit = AuditLogParams {
        company_id: Some(intent.company_id),
        table_name: "warehouse_sync_intent",
        record_id: intent.id,
        action: "UPDATE",
        old_values: Some(serde_json::json!({"status": intent.status}).to_string()),
        new_values: Some(serde_json::json!({"status": status, "last_error": error}).to_string()),
        changed_fields: vec!["status".into(), "last_error".into(), "attempt_count".into()],
        metadata: audit_metadata,
    };
    let reviewed = intent.status == review::APPROVED;
    intent.status = status.into();
    intent.applied_at = error.is_none().then_some(ctx.timestamp);
    intent.last_error = error;
    intent.attempt_count = intent.attempt_count.saturating_add(1);
    intent.write_uid = ctx.sender();
    intent.write_date = ctx.timestamp;
    let saved = ctx.db.warehouse_sync_intent().id().update(intent);
    if reviewed {
        crate::ai::chat::append_count_receipt(ctx, &saved, None);
    }
    audit
}

// ── Reducers ─────────────────────────────────────────────────────────────────

#[reducer]
pub fn create_warehouse_sync_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateWarehouseSyncIntentParams,
) -> Result<(), String> {
    authorize(
        ctx,
        organization_id,
        company_id,
        params.warehouse_id,
        &params.op_type,
    )?;
    if !valid_key(&params.idempotency_key, 256) {
        return Err("Invalid idempotency key".into());
    }
    let command = parse_command(
        &params.op_type,
        &params.payload,
        params.device_id.as_deref(),
    )?;

    let existing = ctx
        .db
        .warehouse_sync_intent()
        .warehouse_sync_intent_by_key()
        .filter(&params.idempotency_key)
        .find(|i| i.organization_id == organization_id);
    if let Some(row) = existing {
        if row.company_id != company_id
            || row.warehouse_id != params.warehouse_id
            || row.create_uid != ctx.sender()
            || row.device_id != params.device_id
            || row.op_type != params.op_type
            || row.payload != params.payload
            || !review::same_request(row.metadata.as_deref(), params.metadata.as_deref())?
        {
            return Err(
                "conflict: idempotency key belongs to a different warehouse command".into(),
            );
        }
        return Ok(());
    }

    let review = review::assign(ctx, organization_id, company_id, &params, &command)?;
    let row = ctx.db.warehouse_sync_intent().insert(WarehouseSyncIntent {
        id: 0,
        organization_id,
        company_id,
        warehouse_id: params.warehouse_id,
        op_type: params.op_type,
        status: if review.is_some() {
            review::WAITING
        } else {
            "pending"
        }
        .into(),
        idempotency_key: params.idempotency_key,
        device_id: params.device_id,
        payload: params.payload,
        last_error: None,
        attempt_count: 0,
        applied_at: None,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: review.or(params.metadata),
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_warehouse_sync_intent",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "warehouse_sync_intent",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "op_type": row.op_type,
                    "status": row.status,
                    "idempotency_key": row.idempotency_key,
                })
                .to_string(),
            ),
            changed_fields: vec!["status".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn apply_warehouse_sync_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
) -> Result<(), String> {
    let mut intent = scoped_intent(ctx, organization_id, company_id, intent_id)?;
    if intent.create_uid != ctx.sender() {
        return review::decide(ctx, intent, true);
    }
    let wh = owned_warehouse(ctx, &intent)?;
    match intent.status.as_str() {
        "applied" => return Ok(()),
        review::APPROVED => {
            if review::current(ctx, &intent)? != intent.write_uid {
                return Err("Count approval is stale".into());
            }
        }
        "pending" => (),
        _ => return Err("Only pending warehouse intents can be applied".into()),
    }
    assert_inventory_writable(ctx, organization_id, company_id)?;

    // Only read-only validation errors may commit as a failed receipt. Once a
    // domain write begins, propagate every error to roll back the transaction,
    // including errors from its audit or the final receipt's audit.
    let failure = match prepare(ctx, &wh, &intent) {
        Err(err) => Some(err),
        Ok(Prepared::Scan(scan)) => {
            record_barcode_scan(ctx, organization_id, scan)?;
            None
        }
        Ok(Prepared::Count(line)) => {
            let audit = review::write_count_line(ctx, line, &mut intent);
            write_business_audit(ctx, organization_id, "record_cycle_count_line", audit)?;
            None
        }
    };
    let audit = finish(ctx, intent, failure, None);
    write_business_audit(ctx, organization_id, "apply_warehouse_sync_intent", audit)
}

#[reducer]
pub fn fail_warehouse_sync_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
    params: FailWarehouseSyncIntentParams,
) -> Result<(), String> {
    let intent = scoped_intent(ctx, organization_id, company_id, intent_id)?;
    if intent.create_uid != ctx.sender() {
        return review::decide(ctx, intent, false);
    }
    owned_warehouse(ctx, &intent)?;
    if params.last_error.trim().is_empty() || params.last_error.len() > 4096 {
        return Err("Invalid warehouse failure reason".into());
    }
    match intent.status.as_str() {
        "failed" if intent.last_error.as_ref() == Some(&params.last_error) => return Ok(()),
        "pending" => (),
        _ => return Err("Cannot overwrite a terminal warehouse receipt".into()),
    }
    let audit = finish(ctx, intent, Some(params.last_error), params.metadata);
    write_business_audit(ctx, organization_id, "fail_warehouse_sync_intent", audit)
}
