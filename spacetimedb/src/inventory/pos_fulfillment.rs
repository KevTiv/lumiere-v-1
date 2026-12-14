//! Paid register orders use a single native, immediately validated picking.
//! Checkout owns idempotency, refund limits and the combined durable commit.
//! Stock moves carry historical unit cost. The POS journal owns COGS.

use super::costing::{normalize_cost_method, resolve_inbound_unit_cost};
use super::inventory_close::assert_inventory_writable;
use super::product::{product, Product};
use super::stock::{
    assign_stock_picking, confirm_stock_picking, create_stock_move_internal,
    create_stock_picking_for_user, location_blocks_atp, stock_move, stock_picking, stock_quant,
    validate_stock_picking, CreateStockMoveParams, CreateStockPickingParams, StockMove,
    StockPicking, StockQuant,
};
use super::warehouse::{stock_location, stock_rule, warehouse};
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::core::organization::{company, CompanyScopeParams};
use crate::core::persistence::RowChange;
use crate::core::reference::uom;
use crate::sales::pos_config::PosConfig;
use crate::sales::pos_transactions::{pos_order_line, PosOrder};
use crate::types::PosOrderState;
use serde_json::json;
use spacetimedb::ReducerContext;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(crate) struct PosFulfillment {
    pub(crate) picking_id: Option<u64>,
    /// Positive total cost per stock product, including explicit zero-cost items.
    pub(crate) cost_by_product: BTreeMap<u64, f64>,
    pub(crate) changes: Vec<RowChange>,
}

struct Movement {
    product_id: u64,
    uom_id: u64,
    quantity: f64,
    unit_cost: f64,
    original_move_id: Option<u64>,
    source: StockQuant,
    destination: Option<StockQuant>,
}

fn order_demand(
    ctx: &ReducerContext,
    order: &PosOrder,
    original: Option<&PosOrder>,
    delivered: &BTreeMap<u64, StockMove>,
) -> Result<BTreeMap<u64, (Product, f64)>, String> {
    let mut ids: BTreeSet<_> = order.lines.iter().copied().collect();
    if ids.len() != order.lines.len() || ids.is_empty() {
        return Err("Missing or repeated POS order lines".into());
    }
    let mut demand = BTreeMap::new();
    for line in ctx
        .db
        .pos_order_line()
        .pos_line_by_order()
        .filter(&order.id)
    {
        if line.organization_id != order.organization_id
            || !ids.remove(&line.id)
            || line.refunded_orderline_id.is_some() != original.is_some()
        {
            return Err("POS stock line does not belong to this operation".into());
        }
        let quantity = checks::stock_quantity(line.qty, original.is_some())?;
        if let (Some(sale), Some(id)) = (original, line.refunded_orderline_id) {
            let sold = ctx
                .db
                .pos_order_line()
                .id()
                .find(&id)
                .ok_or("Original POS line missing")?;
            if sold.organization_id != sale.organization_id
                || sold.order_id != sale.id
                || !sale.lines.contains(&sold.id)
                || sold.refunded_orderline_id.is_some()
                || sold.product_id != line.product_id
                || sold.product_uom_id != line.product_uom_id
                || !sold.qty.is_finite()
                || quantity > sold.qty
            {
                return Err("POS return does not match the original sale line".into());
            }
        }
        let item = ctx
            .db
            .product()
            .id()
            .find(&line.product_id)
            .ok_or("POS product missing")?;
        if item.organization_id != order.organization_id
            || !item.active
            || (original.is_none() && (!item.sale_ok || !item.available_in_pos))
        {
            return Err("POS product outside scope or unavailable for sale".into());
        }
        if item.type_ == "service" {
            if delivered.contains_key(&item.id) {
                return Err("A delivered POS product cannot be refunded as a service".into());
            }
            continue;
        }
        if !matches!(
            item.type_.as_str(),
            "product" | "storable" | "consumable" | "consu"
        ) || item.tracking != "none"
            || !line.attribute_value_ids.is_empty()
            || !item.route_ids.is_empty()
            || !item.route_from_categ_ids.is_empty()
        {
            return Err(
                "POS stock requires untracked products without variants or custom routes".into(),
            );
        }
        let unit = ctx
            .db
            .uom()
            .id()
            .find(&item.uom_id)
            .ok_or("POS stock unit missing")?;
        if unit.organization_id != order.organization_id
            || !unit.is_active
            || unit.id != line.product_uom_id
        {
            return Err("POS stock requires the product's active stock unit".into());
        }
        let (_, total) = demand.entry(item.id).or_insert((item, 0.0_f64));
        *total += quantity;
        if !total.is_finite() || *total > 9_007_199_254_740_991.0 {
            return Err("POS stock quantity overflow".into());
        }
    }
    if !ids.is_empty() {
        return Err("Missing POS stock line".into());
    }
    Ok(demand)
}

fn customer_location(
    ctx: &ReducerContext,
    config: &PosConfig,
    original: Option<&StockPicking>,
) -> Result<u64, String> {
    let wh = ctx
        .db
        .warehouse()
        .id()
        .find(&config.warehouse_id)
        .ok_or("POS warehouse missing")?;
    let stock = ctx
        .db
        .stock_location()
        .id()
        .find(&config.stock_location_id)
        .ok_or("POS stock location missing")?;
    if wh.organization_id != config.organization_id
        || wh.company_id != config.company_id
        || !wh.active
        || !wh.is_active
        || wh.lot_stock_id != stock.id
        || wh.delivery_steps != "one_step"
        || (original.is_some() && wh.reception_steps != "one_step")
        || stock.organization_id != config.organization_id
        || !stock.active
        || !stock.is_active
        || stock.company_id.is_some_and(|id| id != config.company_id)
        || stock.usage != "internal"
        || location_blocks_atp(ctx, stock.id)
    {
        return Err("POS requires a scoped one-step warehouse stock location".into());
    }
    if config.picking_type_id == 0
        || config.route_id.is_some()
        || ctx
            .db
            .stock_rule()
            .rule_by_picking_type()
            .filter(&config.picking_type_id)
            .any(|rule| {
                rule.organization_id == config.organization_id
                    && rule.active
                    && rule.is_active
                    && rule.company_id.is_none_or(|id| id == config.company_id)
            })
    {
        return Err("POS requires a picking type without custom stock rules".into());
    }
    let mut candidates = ctx
        .db
        .stock_location()
        .location_by_org()
        .filter(&config.organization_id)
        .filter(|loc| {
            loc.active
                && loc.is_active
                && loc.usage == "customer"
                && !loc.scrap_location
                && loc.company_id.is_none_or(|id| id == config.company_id)
                && original.is_none_or(|sale| sale.location_dest_id == loc.id)
        });
    let customer = candidates.next().ok_or("POS customer location missing")?;
    if candidates.next().is_some() {
        return Err("Ambiguous POS customer location".into());
    }
    Ok(customer.id)
}

fn original_delivery(
    ctx: &ReducerContext,
    config: &PosConfig,
    original: &PosOrder,
) -> Result<StockPicking, String> {
    let id = original
        .picking_id
        .ok_or("Original POS order has no delivery")?;
    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&id)
        .ok_or("Original POS delivery missing")?;
    if picking.organization_id != config.organization_id
        || picking.company_id != config.company_id
        || picking.origin != Some(format!("POS/{}", original.id))
        || picking.state != "done"
        || picking.is_return
        || picking.picking_code.as_deref() != Some("outgoing")
        || picking.location_id != config.stock_location_id
        || picking.picking_type_id != config.picking_type_id
    {
        return Err("POS restock requires the original completed register delivery".into());
    }
    Ok(picking)
}

fn original_moves(
    ctx: &ReducerContext,
    picking: &StockPicking,
) -> Result<BTreeMap<u64, StockMove>, String> {
    let mut moves = BTreeMap::new();
    for row in ctx.db.stock_move().move_by_picking().filter(&picking.id) {
        if row.organization_id != picking.organization_id
            || row.company_id != picking.company_id
            || row.picking_id != Some(picking.id)
            || row.origin != picking.origin
            || row.state != "done"
            || !row.is_done
            || row.scrapped
            || row.location_id != picking.location_id
            || row.location_dest_id != picking.location_dest_id
            || row.lot_id.is_some()
            || row.serial_id.is_some()
            || row.owner_id.is_some()
            || row.package_id.is_some()
            || row.product_variant_id.is_some()
            || moves.insert(row.product_id, row).is_some()
        {
            return Err("Invalid or ambiguous POS delivery moves".into());
        }
    }
    Ok(moves)
}

// The native assignment path picks one company-owned quant per location.
// Reject ambiguous or unsupported identities before it can select any row.
fn exact_quant(
    ctx: &ReducerContext,
    config: &PosConfig,
    product_id: u64,
    location_id: u64,
) -> Result<Option<StockQuant>, String> {
    let mut rows = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == config.organization_id
                && q.company_id == config.company_id
                && q.location_id == location_id
                && q.owner_id.is_none()
        });
    let Some(quant) = rows.next() else {
        return Ok(None);
    };
    if rows.next().is_some()
        || quant.lot_id.is_some()
        || quant.product_variant_id.is_some()
        || quant.package_id.is_some()
        || quant.is_outdated
        || quant.currency_id.is_some_and(|id| id != config.currency_id)
    {
        return Err(format!(
            "POS product {product_id} needs one current, unpackaged stock balance"
        ));
    }
    checks::balance(
        quant.quantity,
        quant.reserved_quantity,
        quant.available_quantity,
        quant.cost,
        quant.value,
    )?;
    Ok(Some(quant))
}

fn prepare(
    ctx: &ReducerContext,
    config: &PosConfig,
    item: Product,
    quantity: f64,
    source_id: u64,
    destination_id: u64,
    sold: Option<&StockMove>,
) -> Result<Movement, String> {
    if item.currency_id != config.currency_id
        || !matches!(
            item.cost_method.as_str(),
            "standard" | "average" | "avg" | "weighted_average"
        )
    {
        return Err("POS supports company-currency standard or average costs only".into());
    }
    let source = exact_quant(ctx, config, item.id, source_id)?
        .ok_or_else(|| format!("No POS stock for product {}", item.id))?;
    let destination = exact_quant(ctx, config, item.id, destination_id)?;
    let method = normalize_cost_method(&item.cost_method);
    for quant in std::iter::once(&source).chain(destination.iter()) {
        if quant
            .cost_method
            .as_ref()
            .is_some_and(|m| normalize_cost_method(m) != method)
        {
            return Err("POS product and quant cost methods disagree".into());
        }
    }
    let unit_cost = if let Some(delivered) = sold {
        if delivered.product_uom != item.uom_id
            || !delivered.quantity_done.is_finite()
            || quantity > delivered.quantity_done
            || delivered.warehouse_id != Some(config.warehouse_id)
            || !checks::same(
                resolve_inbound_unit_cost(&item, delivered.price_unit),
                delivered.price_unit,
            )
        {
            return Err("POS return exceeds original delivery or its valuation has changed".into());
        }
        delivered.price_unit
    } else {
        source.cost
    };
    checks::transfer(
        quantity,
        source.quantity,
        source.reserved_quantity,
        source.available_quantity,
        unit_cost,
    )?;
    if method == "standard"
        && destination
            .as_ref()
            .is_some_and(|q| q.quantity > 0.0 && !checks::same(q.cost, unit_cost))
    {
        return Err("POS transfer would revalue existing standard-cost stock".into());
    }
    Ok(Movement {
        product_id: item.id,
        uom_id: item.uom_id,
        quantity,
        unit_cost,
        original_move_id: sold.map(|row| row.id),
        source,
        destination,
    })
}

fn picking_params(
    config: &PosConfig,
    order: &PosOrder,
    source: u64,
    destination: u64,
    original: Option<u64>,
) -> CreateStockPickingParams {
    let origin = format!("POS/{}", order.id);
    CreateStockPickingParams {
        company_id: Some(config.company_id),
        name: origin.clone(),
        picking_type_id: config.picking_type_id,
        location_id: source,
        location_dest_id: destination,
        move_type: "direct".into(),
        priority: "1".into(),
        partner_id: order.partner_id,
        contact_id: None,
        scheduled_date: Some(order.date_order),
        origin: Some(origin),
        note: None,
        user_id: Some(order.user_id),
        sale_id: None,
        purchase_id: None,
        group_id: None,
        is_locked: false,
        immediate_transfer: true,
        is_printed: false,
        is_return: original.is_some(),
        has_scrap_move: false,
        has_tracking: false,
        date: Some(order.date_order),
        date_done: None,
        backorder_id: None,
        backorder_ids: vec![],
        show_operations: false,
        show_lots_text: false,
        show_reserved: false,
        show_check_availability: false,
        show_validate: false,
        show_mark_as_todo: true,
        show_set_qty_button: false,
        show_clear_qty_button: false,
        show_lots_m2o: false,
        product_id: None,
        lot_id: None,
        package_id: None,
        result_package_id: None,
        owner_id: None,
        display_lot_id: None,
        location_id_name: None,
        location_dest_id_name: None,
        picking_code: Some(
            if original.is_some() {
                "incoming"
            } else {
                "outgoing"
            }
            .into(),
        ),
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
            json!({"pos_order_id": order.id.to_string(), "original_picking_id": original.map(|id| id.to_string())}).to_string(),
        ),
    }
}

fn move_params(
    ctx: &ReducerContext,
    config: &PosConfig,
    picking: &StockPicking,
    movement: &Movement,
    sequence: i32,
) -> CreateStockMoveParams {
    CreateStockMoveParams {
        company_id: Some(config.company_id),
        name: format!("{} product {}", picking.name, movement.product_id),
        product_id: movement.product_id,
        product_tmpl_id: movement.product_id,
        product_uom: movement.uom_id,
        product_uom_qty: movement.quantity,
        location_id: picking.location_id,
        location_dest_id: picking.location_dest_id,
        date_expected: ctx.timestamp,
        move_type: if picking.is_return {
            "incoming"
        } else {
            "outgoing"
        }
        .into(),
        priority: picking.priority.clone(),
        reference: picking.origin.clone(),
        sequence,
        origin: picking.origin.clone(),
        note: None,
        date: None,
        date_deadline: None,
        picking_id: Some(picking.id),
        picking_type_id: Some(picking.picking_type_id),
        partner_id: picking.partner_id,
        product_variant_id: None,
        group_id: None,
        rule_id: None,
        procure_method: "make_to_stock".into(),
        price_unit: movement.unit_cost,
        scrapped: false,
        to_refund: picking.is_return,
        propagate_cancel: false,
        delay_alert: false,
        product_packaging_id: None,
        product_packaging_qty: 0.0,
        warehouse_id: Some(config.warehouse_id),
        production_id: None,
        raw_material_production_id: None,
        unbuild_id: None,
        consume_unbuild_id: None,
        cost_share: 0.0,
        is_subcontract: false,
        purchase_line_id: None,
        need_release: false,
        release_ready: false,
        propagation_cancel: false,
        has_tracking: false,
        inventory_id: None,
        sale_line_id: None,
        lot_id: None,
        serial_id: None,
        package_id: None,
        result_package_id: None,
        owner_id: None,
        package_level_id: None,
        product_type: None,
        metadata: None,
    }
}

/// Verify both sides and include exact stock identities, including source
/// tombstones, in the enclosing checkout commit.
fn capture_movement(
    ctx: &ReducerContext,
    config: &PosConfig,
    picking: &StockPicking,
    movement: &Movement,
    move_id: u64,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let row = ctx
        .db
        .stock_move()
        .id()
        .find(&move_id)
        .ok_or("POS stock move missing")?;
    if row.state != "done"
        || !row.is_done
        || row.picking_id != Some(picking.id)
        || row.product_id != movement.product_id
        || row.quantity_done != movement.quantity
    {
        return Err("POS stock move did not complete".into());
    }
    let row = ctx.db.stock_move().id().update(StockMove {
        is_assigned: false,
        origin_returned_move_id: movement.original_move_id,
        ..row
    });
    changes.push(RowChange::upsert_stdb_row(
        "stock_move",
        json!({"id": row.id}),
        &row,
    )?);
    let source = &movement.source;
    let remaining = source.quantity - movement.quantity;
    match ctx.db.stock_quant().id().find(&source.id) {
        Some(after)
            if checks::same(after.quantity, remaining)
                && checks::same(after.reserved_quantity, source.reserved_quantity) =>
        {
            changes.push(RowChange::upsert_stdb_row(
                "stock_quant",
                json!({"id": after.id}),
                &after,
            )?);
        }
        None if remaining == 0.0 && source.reserved_quantity == 0.0 => {
            changes.push(RowChange::delete("stock_quant", json!({"id": source.id})));
        }
        _ => return Err("POS source stock or unrelated reservations changed unexpectedly".into()),
    }
    let dest = exact_quant(ctx, config, movement.product_id, picking.location_dest_id)?
        .ok_or("POS destination stock missing")?;
    let before = movement.destination.as_ref();
    if before.is_some_and(|q| q.id != dest.id)
        || !checks::same(
            dest.quantity,
            before.map_or(0.0, |q| q.quantity) + movement.quantity,
        )
        || !checks::same(
            dest.reserved_quantity,
            before.map_or(0.0, |q| q.reserved_quantity),
        )
        || !checks::same(
            dest.value,
            before.map_or(0.0, |q| q.value) + movement.quantity * movement.unit_cost,
        )
    {
        return Err("POS destination stock or valuation does not reconcile".into());
    }
    changes.push(RowChange::upsert_stdb_row(
        "stock_quant",
        json!({"id": dest.id}),
        &dest,
    )?);
    Ok(())
}

pub(crate) fn fulfill_paid_order(
    ctx: &ReducerContext,
    config: &PosConfig,
    order: &PosOrder,
    original: Option<&PosOrder>,
) -> Result<PosFulfillment, String> {
    let org = config.organization_id;
    let company_id = config.company_id;
    let scoped = |row: &PosOrder| {
        row.organization_id == org
            && row.company_id == company_id
            && row.config_id == config.id
            && row.location_id == config.stock_location_id
            && row.picking_type_id == Some(config.picking_type_id)
    };
    if !config.is_active
        || !config.module_account
        || order.to_invoice
        || order.account_move.is_some()
        || !scoped(order)
        || order.state != PosOrderState::Paid
        || order.is_partially_paid
        || order.picking_id.is_some()
        || original.is_some_and(|sale| {
            !scoped(sale)
                || sale.id == order.id
                || sale.is_partially_paid
                || sale.to_invoice
                || sale.account_move.is_none()
                || !matches!(sale.state, PosOrderState::Paid | PosOrderState::Done)
        })
    {
        return Err(
            "POS fulfillment requires a scoped paid register order without a picking".into(),
        );
    }
    let delivery = original
        .filter(|sale| sale.picking_id.is_some())
        .map(|sale| original_delivery(ctx, config, sale))
        .transpose()?;
    let sold = delivery
        .as_ref()
        .map(|picking| original_moves(ctx, picking))
        .transpose()?
        .unwrap_or_default();
    let demand = order_demand(ctx, order, original, &sold)?;
    if demand.is_empty() {
        return Ok(PosFulfillment::default());
    }
    let entity = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("POS company missing")?;
    if entity.organization_id != org
        || entity.deleted_at.is_some()
        || entity.currency_id != config.currency_id
    {
        return Err("POS fulfillment requires company-currency stock".into());
    }
    assert_inventory_writable(ctx, org, company_id)?;
    ensure_accounting_period_open_for_date(ctx, company_id, order.date_order)?;
    if original.is_some() && delivery.is_none() {
        return Err("A POS stock return requires an earlier completed delivery".into());
    }
    let customer = customer_location(ctx, config, delivery.as_ref())?;
    let (source, destination) = if delivery.is_some() {
        (customer, config.stock_location_id)
    } else {
        (config.stock_location_id, customer)
    };
    let mut plan = Vec::with_capacity(demand.len());
    for (product_id, (item, quantity)) in demand {
        let prior = sold.get(&product_id);
        if delivery.is_some() && prior.is_none() {
            return Err("POS return product missing from original delivery".into());
        }
        plan.push(prepare(
            ctx,
            config,
            item,
            quantity,
            source,
            destination,
            prior,
        )?);
    }

    let picking = create_stock_picking_for_user(
        ctx,
        org,
        picking_params(
            config,
            order,
            source,
            destination,
            delivery.as_ref().map(|p| p.id),
        ),
    )?;
    let mut move_ids = Vec::with_capacity(plan.len());
    for (idx, movement) in plan.iter().enumerate() {
        let sequence = i32::try_from(idx + 1).map_err(|_| "Too many POS stock movements")?;
        let row = create_stock_move_internal(
            ctx,
            org,
            move_params(ctx, config, &picking, movement, sequence),
        )?;
        move_ids.push(row.id);
    }
    let scope = CompanyScopeParams {
        company_id: Some(company_id),
    };
    confirm_stock_picking(ctx, org, picking.id, scope.clone())?;
    assign_stock_picking(ctx, org, picking.id, scope.clone())?;
    validate_stock_picking(ctx, org, picking.id, scope)?;
    let done = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking.id)
        .filter(|p| p.state == "done" && p.date_done.is_some())
        .ok_or("POS stock picking did not complete")?;
    let mut result = PosFulfillment {
        picking_id: Some(done.id),
        changes: vec![RowChange::upsert_stdb_row(
            "stock_picking",
            json!({"id": done.id}),
            &done,
        )?],
        ..Default::default()
    };
    for (movement, move_id) in plan.iter().zip(move_ids) {
        capture_movement(ctx, config, &done, movement, move_id, &mut result.changes)?;
        result
            .cost_by_product
            .insert(movement.product_id, movement.quantity * movement.unit_cost);
    }
    Ok(result)
}

mod checks {
    pub(super) fn same(a: f64, b: f64) -> bool {
        a.is_finite()
            && b.is_finite()
            && (a - b).abs() <= 8.0 * f64::EPSILON * a.abs().max(b.abs()).max(1.0)
    }

    pub(super) fn stock_quantity(signed: f64, refund: bool) -> Result<f64, String> {
        let quantity = if refund { -signed } else { signed };
        if !quantity.is_finite()
            || quantity <= 0.0
            || quantity.fract() != 0.0
            || quantity > 9_007_199_254_740_991.0
        {
            return Err("Invalid POS stock quantity or direction".into());
        }
        Ok(quantity)
    }

    pub(super) fn balance(
        quantity: f64,
        reserved: f64,
        available: f64,
        cost: f64,
        value: f64,
    ) -> Result<(), String> {
        if [quantity, reserved, available, cost, value]
            .iter()
            .any(|q| !q.is_finite() || *q < 0.0)
            || reserved > quantity
            || !same(available, quantity - reserved)
            || !same(value, cost * quantity)
        {
            return Err("Invalid POS inventory balance, reservation or cost".into());
        }
        Ok(())
    }

    pub(super) fn transfer(
        qty: f64,
        quantity: f64,
        reserved: f64,
        available: f64,
        cost: f64,
    ) -> Result<(), String> {
        if qty > available
            || qty > quantity - reserved
            || !qty.is_finite()
            || qty <= 1e-9
            || !cost.is_finite()
            || cost < 0.0
            || !(qty * cost).is_finite()
        {
            return Err("Insufficient unreserved POS stock or invalid valuation".into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn sale_and_restock_have_opposite_directions() {
            assert_eq!(stock_quantity(2.0, false).unwrap(), 2.0);
            assert_eq!(stock_quantity(-1.0, true).unwrap(), 1.0);
            assert!(stock_quantity(-1.0, false).is_err());
            assert!(stock_quantity(1.0, true).is_err());
            assert!(stock_quantity(0.5, false).is_err());
            assert!(stock_quantity(f64::NAN, false).is_err());
        }

        #[test]
        fn native_transfer_cannot_use_another_reservation() {
            balance(100.0, 60.0, 40.0, 10.0, 1000.0).unwrap();
            transfer(40.0, 100.0, 60.0, 40.0, 10.0).unwrap();
            assert!(transfer(41.0, 100.0, 60.0, 100.0, 10.0).is_err());
            assert!(balance(100.0, 60.0, 100.0, 10.0, 1000.0).is_err());
        }

        #[test]
        fn invalid_or_overflowing_costs_are_rejected() {
            assert!(balance(100.0, 0.0, 100.0, 10.0, 999.0).is_err());
            assert!(balance(100.0, 0.0, 100.0, f64::NAN, 1000.0).is_err());
            assert!(transfer(2.0, 100.0, 0.0, 100.0, f64::MAX).is_err());
        }
    }
}
