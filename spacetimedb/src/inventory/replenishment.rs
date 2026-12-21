/// Replenishment — Tables and Reducers
///
/// Tables:
///   - ReplenishmentRule
///   - StockReorderGroup
use crate::core::business_changes::write_business_audit;
use spacetimedb::{Identity, ReducerContext, ScheduleAt, SpacetimeType, Table, Timestamp};

use crate::accounting::idempotency::{record_result, replayed_result};
use crate::accounting::relations::require_active_currency_id;
use crate::core::organization::require_company_in_organization;
use crate::crm::contacts::contact;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::product::{product, product_supplier_info};
use crate::inventory::stock::{
    create_stock_move_system, create_stock_picking_system, require_location_in_org,
    require_product_in_org, require_warehouse_in_org_and_company, stock_picking, stock_quant,
    CreateStockMoveParams, CreateStockPickingParams,
};
use crate::inventory::warehouse::stock_route;
use crate::purchasing::purchase_orders::{
    create_replenishment_purchase_demand, purchase_order, ReplenishmentPurchaseDemandParams,
};
use crate::types::PoState;
use serde_json;

// ── Tables ───────────────────────────────────────────────────────────────────

/// Replenishment Rule
#[spacetimedb::table(
    accessor = replenishment_rule,
    public,
    index(accessor = replenishment_by_org, btree(columns = [organization_id])),
    index(accessor = replenishment_by_product, btree(columns = [product_id])),
    index(accessor = replenishment_by_location, btree(columns = [location_id]))
)]
pub struct ReplenishmentRule {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub product_id: u64,
    pub location_id: u64,
    pub warehouse_id: Option<u64>,
    pub uom_id: u64,
    pub product_min_qty: f64,
    pub product_max_qty: f64,
    pub qty_multiple: f64,
    pub qty_to_order: f64,
    pub lead_days: i32,
    pub route_id: Option<u64>,
    pub trigger: String,
    pub group_id: Option<u64>,
    pub company_id: u64,
    pub active: bool,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub last_run: Option<Timestamp>,
    pub next_run: Option<Timestamp>,
    pub metadata: Option<String>,
    /// `scheduled_id` of the rule's pending `ReplenishmentRunJob`, or `None` when
    /// the rule is not opted into automatic runs. Maintained only by
    /// `schedule_replenishment_run`, `cancel_replenishment_run` and
    /// `run_scheduled_replenishment`; it is the exact, queryable readback for the
    /// (private) job table.
    #[default(None::<u64>)]
    pub scheduled_run_job_id: Option<u64>,
}

/// Stock Reorder Group
#[spacetimedb::table(
    accessor = stock_reorder_group,
    public,
    index(accessor = reorder_group_by_org, btree(columns = [organization_id]))
)]
pub struct StockReorderGroup {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub rule_ids: Vec<u64>,
    pub active: bool,
    pub company_id: u64,
    pub lead_days: i32,
    pub trigger: String,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub metadata: Option<String>,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateReplenishmentRuleParams {
    pub product_id: u64,
    pub location_id: u64,
    pub warehouse_id: Option<u64>,
    pub uom_id: u64,
    pub product_min_qty: f64,
    pub product_max_qty: f64,
    pub qty_multiple: f64,
    pub lead_days: i32,
    pub route_id: Option<u64>,
    pub trigger: String,
    pub group_id: Option<u64>,
    pub active: bool,
    pub last_run: Option<Timestamp>,
    pub next_run: Option<Timestamp>,
    pub metadata: Option<String>,
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn available_qty_at_location(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    location_id: u64,
) -> f64 {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == location_id
        })
        .map(|q| (q.quantity - q.reserved_quantity).max(0.0))
        .sum()
}

/// Load and validate an optional route before it is persisted on a replenishment rule.
/// Organization-global routes have no company; company-specific routes must match the rule.
fn require_replenishment_route(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    route_id: u64,
) -> Result<(), String> {
    let route = ctx
        .db
        .stock_route()
        .id()
        .find(&route_id)
        .ok_or_else(|| format!("stock route {} not found", route_id))?;
    if route.organization_id != organization_id {
        return Err("stock route does not belong to this organization".to_string());
    }
    if let Some(route_company_id) = route.company_id {
        if route_company_id != company_id {
            return Err("stock route does not belong to this company".to_string());
        }
    }
    if !route.active || !route.is_active {
        return Err(format!("stock route {} is inactive", route_id));
    }
    if !route.product_selectable {
        return Err(format!(
            "stock route {} cannot be assigned to products",
            route_id
        ));
    }
    Ok(())
}

fn round_up_multiple(qty: f64, multiple: f64) -> f64 {
    if qty <= 0.0 {
        return 0.0;
    }
    let m = if multiple > 1e-9 { multiple } else { 1.0 };
    ((qty / m).ceil()) * m
}

fn compute_order_qty(rule: &ReplenishmentRule, available: f64) -> f64 {
    if available + 1e-9 >= rule.product_min_qty {
        return 0.0;
    }
    let target = if rule.product_max_qty > rule.product_min_qty {
        rule.product_max_qty
    } else {
        rule.product_min_qty
    };
    let raw = (target - available).max(rule.qty_to_order).max(0.0);
    round_up_multiple(raw, rule.qty_multiple)
}

fn find_supplier_for_product(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
) -> Result<Option<(u64, f64, u64)>, String> {
    // Returns (partner_id, price, currency_id)
    let mut infos: Vec<_> = ctx
        .db
        .product_supplier_info()
        .iter()
        .filter(|s| {
            s.organization_id == organization_id
                && s.is_active
                && s.product_id == Some(product_id)
                && (s.company_id.is_none() || s.company_id == Some(company_id))
        })
        .collect();
    infos.sort_by_key(|s| s.sequence);
    for info in infos {
        if let Some(partner) = ctx.db.contact().id().find(&info.partner_id) {
            if partner.is_vendor {
                require_active_currency_id(ctx, info.currency_id, "supplier")?;
                return Ok(Some((info.partner_id, info.price, info.currency_id)));
            }
        }
    }
    Ok(None)
}

fn find_source_location_with_stock(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    dest_location_id: u64,
    need_qty: f64,
) -> Option<u64> {
    ctx.db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id != dest_location_id
                && (q.quantity - q.reserved_quantity) + 1e-9 >= need_qty
        })
        .map(|q| q.location_id)
        .next()
}

fn create_buy_demand(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule: &ReplenishmentRule,
    order_qty: f64,
    partner_id: u64,
    price: f64,
    currency_id: u64,
) -> Result<(String, u64), String> {
    let origin_key = format!("REPLENISH-{}", rule.id);

    // Deduplication: return existing open PO with same origin to prevent duplicates on retry.
    if let Some(existing_po) = ctx.db.purchase_order().iter().find(|po| {
        po.organization_id == organization_id
            && po.company_id == company_id
            && po.origin.as_deref() == Some(&origin_key)
            && !matches!(po.state, PoState::Done | PoState::Cancelled)
    }) {
        return Ok(("buy".to_string(), existing_po.id));
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&rule.product_id)
        .ok_or("Product not found for replenishment")?;

    let (order_id, _line_id) = create_replenishment_purchase_demand(
        ctx,
        organization_id,
        ReplenishmentPurchaseDemandParams {
            company_id,
            rule_id: rule.id,
            partner_id,
            product_id: rule.product_id,
            uom_id: rule.uom_id,
            quantity: order_qty,
            price_unit: if price > 0.0 {
                price
            } else {
                product.standard_price
            },
            currency_id,
            date_planned: Some(
                ctx.timestamp
                    + std::time::Duration::from_secs((rule.lead_days.max(0) as u64) * 86400),
            ),
        },
    )?;

    Ok(("buy".to_string(), order_id))
}

fn create_transfer_demand(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule: &ReplenishmentRule,
    order_qty: f64,
    source_location_id: u64,
) -> Result<(String, u64), String> {
    let picking_name = format!("INT-RPL-{}", rule.id);

    // Deduplication: return existing open picking with same name to prevent duplicates on retry.
    if let Some(existing_picking) = ctx.db.stock_picking().iter().find(|p| {
        p.organization_id == organization_id
            && p.company_id == company_id
            && p.name == picking_name
            && p.state != "done"
            && p.state != "cancel"
    }) {
        return Ok(("transfer".to_string(), existing_picking.id));
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&rule.product_id)
        .ok_or("Product not found for replenishment transfer")?;

    let (picking, mut movement) = transfer_draft_params(TransferDraft {
        company_id,
        product: &product,
        variant_id: None,
        uom_id: rule.uom_id,
        quantity: order_qty,
        source_location_id,
        destination_location_id: rule.location_id,
        warehouse_id: rule.warehouse_id,
        picking_type_id: None,
        picking_name,
        origin: format!("REPLENISH-{}", rule.id),
        note: "Auto replenishment internal transfer".to_owned(),
        scheduled_date: ctx.timestamp,
        metadata: serde_json::json!({ "replenishment_rule_id": rule.id }),
    });
    let picking = create_stock_picking_system(ctx, organization_id, picking)?;
    movement.picking_id = Some(picking.id);
    create_stock_move_system(ctx, organization_id, movement)?;
    Ok(("transfer".to_string(), picking.id))
}

/// Shared document defaults only. Scheduled and reviewed transfers keep separate
/// authorization paths and use their own business keys.
pub(super) struct TransferDraft<'a> {
    pub company_id: u64,
    pub product: &'a crate::inventory::product::Product,
    pub variant_id: Option<u64>,
    pub uom_id: u64,
    pub quantity: f64,
    pub source_location_id: u64,
    pub destination_location_id: u64,
    pub warehouse_id: Option<u64>,
    pub picking_type_id: Option<u64>,
    pub picking_name: String,
    pub origin: String,
    pub note: String,
    pub scheduled_date: Timestamp,
    pub metadata: serde_json::Value,
}

pub(super) fn transfer_draft_params(
    draft: TransferDraft<'_>,
) -> (CreateStockPickingParams, CreateStockMoveParams) {
    let product = draft.product;
    let mut picking_metadata = draft.metadata.clone();
    picking_metadata["demand_type"] = serde_json::json!("transfer");
    (
        CreateStockPickingParams {
            company_id: Some(draft.company_id),
            name: draft.picking_name,
            picking_type_id: draft.picking_type_id.unwrap_or(0),
            location_id: draft.source_location_id,
            location_dest_id: draft.destination_location_id,
            move_type: "direct".to_string(),
            priority: "1".to_string(),
            partner_id: None,
            contact_id: None,
            scheduled_date: Some(draft.scheduled_date),
            origin: Some(draft.origin.clone()),
            note: Some(draft.note),
            user_id: None,
            sale_id: None,
            purchase_id: None,
            group_id: None,
            is_locked: false,
            immediate_transfer: false,
            is_printed: false,
            is_return: false,
            has_scrap_move: false,
            has_tracking: product.tracking != "none",
            date: None,
            date_done: None,
            backorder_id: None,
            backorder_ids: vec![],
            show_operations: true,
            show_lots_text: false,
            show_reserved: true,
            show_check_availability: true,
            show_validate: true,
            show_mark_as_todo: true,
            show_set_qty_button: false,
            show_clear_qty_button: false,
            show_lots_m2o: false,
            product_id: Some(product.id),
            lot_id: None,
            package_id: None,
            result_package_id: None,
            owner_id: None,
            display_lot_id: None,
            location_id_name: None,
            location_dest_id_name: None,
            picking_code: Some("internal".to_string()),
            product_tracking: Some(product.tracking.clone()),
            product_barcode: None,
            move_line_exist: false,
            has_packages: false,
            has_move_lines: true,
            has_package: false,
            has_lot: false,
            has_owner: false,
            has_entire_package_src: false,
            has_entire_package_dest: false,
            package_level_ids: vec![],
            batch_id: None,
            metadata: Some(picking_metadata.to_string()),
        },
        CreateStockMoveParams {
            company_id: Some(draft.company_id),
            name: format!("Replenish {}", product.name),
            product_id: product.id,
            product_tmpl_id: product.id,
            product_uom: draft.uom_id,
            product_uom_qty: draft.quantity,
            location_id: draft.source_location_id,
            location_dest_id: draft.destination_location_id,
            date_expected: draft.scheduled_date,
            move_type: "internal".to_string(),
            priority: "1".to_string(),
            reference: Some(draft.origin.clone()),
            sequence: 10,
            origin: Some(draft.origin),
            note: None,
            date: None,
            date_deadline: None,
            picking_id: None,
            picking_type_id: draft.picking_type_id,
            partner_id: None,
            product_variant_id: draft.variant_id,
            group_id: None,
            rule_id: None,
            procure_method: "make_to_stock".to_string(),
            price_unit: product.standard_price,
            scrapped: false,
            to_refund: false,
            propagate_cancel: true,
            delay_alert: false,
            product_packaging_id: None,
            product_packaging_qty: 0.0,
            warehouse_id: draft.warehouse_id,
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
            has_tracking: product.tracking != "none",
            inventory_id: None,
            sale_line_id: None,
            lot_id: None,
            serial_id: None,
            package_id: None,
            result_package_id: None,
            owner_id: None,
            package_level_id: None,
            product_type: Some(product.type_.clone()),
            metadata: Some(draft.metadata.to_string()),
        },
    )
}

// ── Reducers ─────────────────────────────────────────────────────────────────

/// Create a new replenishment rule
#[spacetimedb::reducer]
pub fn create_replenishment_rule(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateReplenishmentRuleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "replenishment_rule", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    require_product_in_org(ctx, organization_id, params.product_id)?;
    let product = ctx
        .db
        .product()
        .id()
        .find(&params.product_id)
        .ok_or_else(|| format!("product {} not found", params.product_id))?;
    if product.type_ == "service" {
        return Err("service products cannot be replenished".to_string());
    }
    if params.uom_id != product.uom_id {
        return Err(format!(
            "replenishment UOM {} does not match product {} stock UOM {}",
            params.uom_id, params.product_id, product.uom_id
        ));
    }
    require_location_in_org(ctx, organization_id, params.location_id)?;
    if let Some(wid) = params.warehouse_id {
        require_warehouse_in_org_and_company(ctx, organization_id, company_id, wid)?;
    }
    if let Some(route_id) = params.route_id {
        require_replenishment_route(ctx, organization_id, company_id, route_id)?;
    }

    // qty_to_order derived from min/max quantities
    let qty_to_order = if params.product_max_qty > params.product_min_qty {
        params.product_max_qty - params.product_min_qty
    } else {
        0.0
    };

    let rule = ctx.db.replenishment_rule().insert(ReplenishmentRule {
        id: 0,
        organization_id,
        product_id: params.product_id,
        location_id: params.location_id,
        warehouse_id: params.warehouse_id,
        uom_id: params.uom_id,
        product_min_qty: params.product_min_qty,
        product_max_qty: params.product_max_qty,
        qty_multiple: params.qty_multiple,
        qty_to_order,
        lead_days: params.lead_days,
        route_id: params.route_id,
        trigger: params.trigger.clone(),
        group_id: params.group_id,
        company_id,
        active: params.active,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        last_run: params.last_run,
        next_run: params.next_run,
        metadata: params.metadata,
        scheduled_run_job_id: None,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_replenishment_rule",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "replenishment_rule",
            record_id: rule.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "product_id": params.product_id,
                    "location_id": params.location_id,
                    "min_qty": params.product_min_qty,
                    "max_qty": params.product_max_qty,
                    "trigger": params.trigger,
                    "active": params.active,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "product_id".to_string(),
                "location_id".to_string(),
                "trigger".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Execute replenishment rule — creates draft buy (PO) or internal transfer demand when below min.
#[spacetimedb::reducer]
pub fn execute_replenishment_rule(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule_id: u64,
    idempotency_key: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "replenishment_rule", "execute")?;
    execute_replenishment_rule_impl(ctx, organization_id, company_id, rule_id, idempotency_key)
}

/// Shared body of `execute_replenishment_rule`, reusable by the scheduled
/// worker below without requiring a user permission grant — the scheduler
/// itself is the caller, not a user action.
fn execute_replenishment_rule_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule_id: u64,
    idempotency_key: String,
) -> Result<(), String> {
    require_company_in_organization(ctx, organization_id, company_id)?;

    let rule = ctx
        .db
        .replenishment_rule()
        .id()
        .find(&rule_id)
        .ok_or("Rule not found")?;

    if rule.organization_id != organization_id {
        return Err("Rule does not belong to this organization".to_string());
    }
    if rule.company_id != company_id {
        return Err("Rule does not belong to this company".to_string());
    }
    if !rule.active {
        return Err("Rule is not active".to_string());
    }

    let fingerprint = format!("{}:{}:{}", rule.id, rule.product_id, rule.product_min_qty);
    if let Some(existing_id) = replayed_result(
        ctx,
        organization_id,
        company_id,
        "replenishment_demand",
        &idempotency_key,
        &fingerprint,
    )? {
        log::info!(
            "Replenishment rule {} already executed, returning existing demand {}",
            rule.id,
            existing_id
        );
        return Ok(());
    }

    let available = available_qty_at_location(
        ctx,
        organization_id,
        company_id,
        rule.product_id,
        rule.location_id,
    );
    let order_qty = compute_order_qty(&rule, available);

    let mut demand_type = "none".to_string();
    let mut demand_id: Option<u64> = None;

    if order_qty > 1e-9 {
        if let Some((partner_id, price, currency_id)) =
            find_supplier_for_product(ctx, organization_id, company_id, rule.product_id)?
        {
            let (dtype, id) = create_buy_demand(
                ctx,
                organization_id,
                company_id,
                &rule,
                order_qty,
                partner_id,
                price,
                currency_id,
            )?;
            demand_type = dtype;
            demand_id = Some(id);
        } else if let Some(source_location_id) = find_source_location_with_stock(
            ctx,
            organization_id,
            company_id,
            rule.product_id,
            rule.location_id,
            order_qty,
        ) {
            let (dtype, id) = create_transfer_demand(
                ctx,
                organization_id,
                company_id,
                &rule,
                order_qty,
                source_location_id,
            )?;
            demand_type = dtype;
            demand_id = Some(id);
        } else {
            return Err(format!(
                "Cannot create replenishment demand for product {} (need {:.4}): no vendor supplier info and no source location with stock",
                rule.product_id, order_qty
            ));
        }
    }

    if let Some(did) = demand_id {
        let result_table = if demand_type == "buy" {
            "purchase_order"
        } else {
            "stock_picking"
        };
        record_result(
            ctx,
            organization_id,
            company_id,
            "replenishment_demand",
            idempotency_key,
            fingerprint,
            result_table,
            did,
        );
    }

    let last_run = ctx.timestamp;
    let next_run = ctx.timestamp + std::time::Duration::from_secs(86400);
    let metadata = Some(
        serde_json::json!({
            "last_available": available,
            "order_qty": order_qty,
            "demand_type": demand_type,
            "demand_id": demand_id,
        })
        .to_string(),
    );

    ctx.db.replenishment_rule().id().update(ReplenishmentRule {
        last_run: Some(last_run),
        next_run: Some(next_run),
        updated_at: ctx.timestamp,
        metadata,
        ..rule
    });

    write_business_audit(
        ctx,
        organization_id,
        "execute_replenishment_rule",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "replenishment_rule",
            record_id: rule_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "last_run": last_run.to_string(),
                    "next_run": next_run.to_string(),
                    "available": available,
                    "order_qty": order_qty,
                    "demand_type": demand_type,
                    "demand_id": demand_id,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "last_run".to_string(),
                "next_run".to_string(),
                "metadata".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

// ── Scheduled execution ─────────────────────────────────────────────────────
//
// `next_run` on `ReplenishmentRule` was, until this table existed, an inert
// timestamp: every execution stamped it but nothing ever consumed it, so a
// rule only ran when a user clicked "execute." `ReplenishmentRunJob` gives a
// rule an actual recurring schedule: `schedule_replenishment_run` opts a rule
// in, `run_scheduled_replenishment` fires it and reschedules the next run
// from the rule's freshly-updated `next_run`, and `cancel_replenishment_run`
// opts it back out.

#[derive(Clone)]
#[spacetimedb::table(
    accessor = replenishment_run_job,
    index(accessor = replenishment_run_job_by_organization, btree(columns = [organization_id])),
    index(accessor = replenishment_run_job_by_rule, btree(columns = [rule_id])),
    scheduled(run_scheduled_replenishment)
)]
pub struct ReplenishmentRunJob {
    #[primary_key]
    #[auto_inc]
    pub scheduled_id: u64,
    pub scheduled_at: ScheduleAt,
    pub organization_id: u64,
    pub company_id: u64,
    pub rule_id: u64,
}

fn rule_run_job_exists(ctx: &ReducerContext, rule_id: u64) -> bool {
    ctx.db
        .replenishment_run_job()
        .replenishment_run_job_by_rule()
        .filter(&rule_id)
        .next()
        .is_some()
}

fn replacement_run_job_exists(ctx: &ReducerContext, rule_id: u64, fired_scheduled_id: u64) -> bool {
    ctx.db
        .replenishment_run_job()
        .replenishment_run_job_by_rule()
        .filter(&rule_id)
        .any(|pending| pending.scheduled_id != fired_scheduled_id)
}

/// Opt an active rule into automatic recurring execution. Fails closed if the
/// rule already has a pending scheduled run — call `cancel_replenishment_run`
/// first rather than silently scheduling a duplicate.
#[spacetimedb::reducer]
pub fn schedule_replenishment_run(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "replenishment_rule", "write")?;

    let rule = ctx
        .db
        .replenishment_rule()
        .id()
        .find(&rule_id)
        .ok_or("Rule not found")?;
    if rule.organization_id != organization_id {
        return Err("Rule does not belong to this organization".to_string());
    }
    if rule.company_id != company_id {
        return Err("Rule does not belong to this company".to_string());
    }
    if !rule.active {
        return Err("Rule is not active".to_string());
    }
    if rule_run_job_exists(ctx, rule_id) {
        return Err(format!("Rule {} already has a scheduled run", rule_id));
    }

    let when = rule
        .next_run
        .unwrap_or(ctx.timestamp + std::time::Duration::from_secs(86400));
    let job = ctx.db.replenishment_run_job().insert(ReplenishmentRunJob {
        scheduled_id: 0,
        scheduled_at: ScheduleAt::Time(when),
        organization_id,
        company_id,
        rule_id,
    });
    ctx.db.replenishment_rule().id().update(ReplenishmentRule {
        scheduled_run_job_id: Some(job.scheduled_id),
        ..rule
    });

    write_business_audit(
        ctx,
        organization_id,
        "schedule_replenishment_run",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "replenishment_rule",
            record_id: rule_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "scheduled": true }).to_string()),
            changed_fields: vec!["scheduled".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Opt a rule back out of automatic execution by removing its pending job(s).
/// A rule with no scheduled run is a no-op success, not an error.
#[spacetimedb::reducer]
pub fn cancel_replenishment_run(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    rule_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "replenishment_rule", "write")?;

    let rule = ctx
        .db
        .replenishment_rule()
        .id()
        .find(&rule_id)
        .ok_or("Rule not found")?;
    if rule.organization_id != organization_id {
        return Err("Rule does not belong to this organization".to_string());
    }
    if rule.company_id != company_id {
        return Err("Rule does not belong to this company".to_string());
    }

    let jobs: Vec<u64> = ctx
        .db
        .replenishment_run_job()
        .replenishment_run_job_by_rule()
        .filter(&rule_id)
        .map(|job| job.scheduled_id)
        .collect();
    for scheduled_id in jobs {
        ctx.db
            .replenishment_run_job()
            .scheduled_id()
            .delete(&scheduled_id);
    }
    if rule.scheduled_run_job_id.is_some() {
        ctx.db.replenishment_rule().id().update(ReplenishmentRule {
            scheduled_run_job_id: None,
            ..rule
        });
    }

    write_business_audit(
        ctx,
        organization_id,
        "cancel_replenishment_run",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "replenishment_rule",
            record_id: rule_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "scheduled": false }).to_string()),
            changed_fields: vec!["scheduled".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Scheduled worker: executes the rule's demand check using a deterministic,
/// job-scoped idempotency key, then reschedules the next run from the rule's
/// freshly-updated `next_run`. If the rule was deleted or deactivated since
/// this job was scheduled, it runs once more as a no-op and does not
/// reschedule — the job row itself is auto-deleted by SpacetimeDB after this
/// reducer returns, regardless.
#[spacetimedb::reducer]
pub fn run_scheduled_replenishment(
    ctx: &ReducerContext,
    job: ReplenishmentRunJob,
) -> Result<(), String> {
    if ctx.sender() != ctx.database_identity() {
        return Err(
            "Scheduled replenishment can only be invoked by the database scheduler".to_string(),
        );
    }
    run_scheduled_replenishment_inner(ctx, job)
}

pub(crate) fn run_scheduled_replenishment_inner(
    ctx: &ReducerContext,
    job: ReplenishmentRunJob,
) -> Result<(), String> {
    let Some(rule) = ctx.db.replenishment_rule().id().find(&job.rule_id) else {
        return Ok(());
    };
    if !rule.active {
        // Deactivated since scheduling: this was the last run, so drop the
        // pointer to the (now fired) job instead of leaving it dangling.
        if rule.scheduled_run_job_id.is_some() {
            ctx.db.replenishment_rule().id().update(ReplenishmentRule {
                scheduled_run_job_id: None,
                ..rule
            });
        }
        return Ok(());
    }

    let idempotency_key = format!("scheduled:{}:{}", job.rule_id, job.scheduled_id);
    execute_replenishment_rule_impl(
        ctx,
        job.organization_id,
        job.company_id,
        job.rule_id,
        idempotency_key,
    )?;

    // A lost-response retry of the same scheduled invocation replays the
    // recorded demand result. Do not add another recurrence when the original
    // invocation already inserted its replacement job. The currently firing
    // scheduled row, when still visible, is ignored by exact id.
    if replacement_run_job_exists(ctx, job.rule_id, job.scheduled_id) {
        return Ok(());
    }

    let updated_rule = ctx
        .db
        .replenishment_rule()
        .id()
        .find(&job.rule_id)
        .ok_or("Rule disappeared mid-execution")?;
    let next_when = updated_rule
        .next_run
        .unwrap_or(ctx.timestamp + std::time::Duration::from_secs(86400));
    let next_job = ctx.db.replenishment_run_job().insert(ReplenishmentRunJob {
        scheduled_id: 0,
        scheduled_at: ScheduleAt::Time(next_when),
        organization_id: job.organization_id,
        company_id: job.company_id,
        rule_id: job.rule_id,
    });
    ctx.db.replenishment_rule().id().update(ReplenishmentRule {
        scheduled_run_job_id: Some(next_job.scheduled_id),
        ..updated_rule
    });

    Ok(())
}
