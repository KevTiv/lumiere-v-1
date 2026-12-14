//! Exercise the real user paths, document lines, stock rows and retry receipts
//! under the inventory replenishment gate.
use chrono::DateTime;
use serde_json::{json, Value};
use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::accounting::idempotency::accounting_operation_receipt;
use crate::core::reference::seed_currency_for_organization;
use crate::core::users::{find_user_profile_for_organization, user_profile};
use crate::crm::contacts::contact;
use crate::inventory::atp_promise::add_working_days;
use crate::inventory::product::{product, product_supplier_info, ProductSupplierInfo};
use crate::inventory::replenishment::{create_replenishment_rule, CreateReplenishmentRuleParams};
use crate::inventory::reviewed_stock::create_reviewed_stock_draft;
use crate::inventory::stock::{stock_move, stock_picking, stock_quant, StockMove, StockQuant};
use crate::inventory::warehouse::{stock_location, warehouse, StockLocation, Warehouse};
use crate::purchasing::purchase_orders::{purchase_order, purchase_order_line};
use crate::test_harness::OrgFixture;
use crate::types::PoState;

const PURCHASE: &str = "d23a3ca4-c3ea-49c7-8fd5-49e2443ba530";
const TRANSFER: &str = "d23a3ca4-c3ea-49c7-8fd5-49e2443ba531";

fn date(timestamp: Timestamp) -> String {
    DateTime::from_timestamp_micros(timestamp.to_micros_since_unix_epoch())
        .expect("fixture timestamp")
        .date_naive()
        .to_string()
}

fn rejected(result: Result<(), String>, expected: &str) -> Result<(), String> {
    match result {
        Err(code) if code == expected => Ok(()),
        result => Err(format!("expected {expected}, got {result:?}")),
    }
}

pub fn reviewed_drafts(ctx: &ReducerContext) -> Result<(), String> {
    let f = OrgFixture::seed_minimal(ctx)?;
    let org = f.organization_id;
    let company = f.company_id;
    let product = ctx.db.product().id().find(&f.product_id).ok_or("product")?;
    let stock = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&f.product_id)
        .find(|row| row.location_id == f.location_id)
        .ok_or("seed stock")?;
    let destination = StockQuant {
        quantity: 12.0,
        reserved_quantity: 4.0,
        available_quantity: 8.0,
        ..stock
    };
    ctx.db.stock_quant().id().update(destination.clone());

    let source = ctx.db.stock_location().insert(StockLocation {
        id: 0,
        name: "Donor".into(),
        ..ctx
            .db
            .stock_location()
            .id()
            .find(&f.location_id)
            .ok_or("location")?
    });
    let target = ctx
        .db
        .warehouse()
        .id()
        .find(&f.warehouse_id)
        .ok_or("warehouse")?;
    let donor = ctx.db.warehouse().insert(Warehouse {
        id: 0,
        name: "Donor".into(),
        code: "DON".into(),
        lot_stock_id: source.id,
        ..ctx
            .db
            .warehouse()
            .id()
            .find(&f.warehouse_id)
            .ok_or("warehouse")?
    });
    let spare = ctx.db.stock_quant().insert(StockQuant {
        id: 0,
        location_id: source.id,
        quantity: 6.0,
        reserved_quantity: 0.0,
        available_quantity: 6.0,
        ..destination.clone()
    });
    create_replenishment_rule(
        ctx,
        org,
        company,
        CreateReplenishmentRuleParams {
            product_id: f.product_id,
            location_id: source.id,
            warehouse_id: Some(donor.id),
            uom_id: product.uom_id,
            product_min_qty: 2.0,
            product_max_qty: 10.0,
            qty_multiple: 1.0,
            lead_days: 1,
            route_id: None,
            trigger: "manual".into(),
            group_id: None,
            active: true,
            last_run: None,
            next_run: None,
            metadata: None,
        },
    )?;

    let arrival = add_working_days(ctx.timestamp, 1);
    let transfer = json!({
        "productId": f.product_id.to_string(), "variantId": null,
        "uomId": product.uom_id.to_string(), "locationId": f.location_id.to_string(),
        "today": date(ctx.timestamp), "dueDate": date(arrival), "arrival": date(arrival),
        "quantity": 12, "shortfall": 4, "draftQuantity": 4,
        "source": {"kind":"transfer", "locationId": source.id.to_string(),
            "available":6, "committed":0, "minimum":2}
    });
    let submit = |key: &str, body: &Value| {
        create_reviewed_stock_draft(ctx, org, company, key.into(), body.to_string())
    };
    let receipt = |key: &str, table: &str| {
        ctx.db
            .accounting_operation_receipt()
            .iter()
            .find(|r| {
                r.organization_id == org
                    && r.company_id == company
                    && r.created_by == ctx.sender()
                    && r.action_kind == "create_reviewed_stock_draft"
                    && r.idempotency_key == key
                    && r.result_table == table
            })
            .map(|r| r.result_id)
            .ok_or_else(|| format!("missing {table} receipt"))
    };

    // No configured route, then a short donor. Neither attempt consumes the key.
    rejected(submit(TRANSFER, &transfer), "stock_review_stale")?;
    ctx.db.warehouse().id().update(Warehouse {
        resupply_wh_ids: vec![donor.id],
        ..target
    });
    ctx.db.stock_quant().id().update(StockQuant {
        quantity: 5.0,
        available_quantity: 5.0,
        ..spare.clone()
    });
    rejected(submit(TRANSFER, &transfer), "stock_review_stale")?;
    ctx.db.stock_quant().id().update(spare.clone());
    submit(TRANSFER, &transfer)?;
    submit(TRANSFER, &transfer)?;
    let picking_id = receipt(TRANSFER, "stock_picking")?;
    let pickings: Vec<_> = ctx
        .db
        .stock_picking()
        .iter()
        .filter(|p| p.organization_id == org)
        .collect();
    let moves: Vec<_> = ctx
        .db
        .stock_move()
        .move_by_product()
        .filter(&f.product_id)
        .collect();
    if pickings.len() != 1
        || pickings[0].id != picking_id
        || pickings[0].state != "draft"
        || pickings[0].origin != Some(format!("REVIEWED-{TRANSFER}"))
        || moves.len() != 1
        || moves[0].picking_id != Some(picking_id)
        || moves[0].state != "draft"
        || moves[0].location_id != source.id
        || moves[0].location_dest_id != f.location_id
        || moves[0].product_uom_qty != 4.0
        || moves[0].product_uom != product.uom_id
        || date(moves[0].date_expected) != date(arrival)
    {
        return Err("transfer did not produce exactly one linked draft move".into());
    }
    for original in [&destination, &spare] {
        let q = ctx
            .db
            .stock_quant()
            .id()
            .find(&original.id)
            .ok_or("missing stock")?;
        if q.quantity != original.quantity
            || q.reserved_quantity != original.reserved_quantity
            || q.available_quantity != original.available_quantity
        {
            return Err("review changed or reserved stock".into());
        }
    }

    // Incoming five miss this deadline. Extending it must invalidate the old shortage.
    let later = add_working_days(ctx.timestamp, 3);
    ctx.db.stock_move().insert(StockMove {
        id: 0,
        state: "confirmed".into(),
        picking_id: None,
        picking_key: 0,
        location_id: f.supplier_location_id,
        date_expected: later,
        product_uom_qty: 5.0,
        product_qty: 5.0,
        move_type: "incoming".into(),
        ..moves.into_iter().next().ok_or("draft move")?
    });
    let mut extended = transfer.clone();
    extended["dueDate"] = json!(date(later));
    rejected(submit(PURCHASE, &extended), "stock_review_stale")?;

    let mut partner = ctx.db.contact().id().find(&f.partner_id).ok_or("vendor")?;
    partner.is_vendor = true;
    ctx.db.contact().id().update(partner);
    let currency = seed_currency_for_organization(ctx, org, "RWF")?;
    let mut terms = ctx.db.product_supplier_info().insert(ProductSupplierInfo {
        id: 0,
        organization_id: org,
        company_id: Some(company),
        product_id: Some(f.product_id),
        product_tmpl_id: None,
        partner_id: f.partner_id,
        currency_id: currency.id,
        product_name: None,
        product_code: None,
        sequence: 1,
        min_qty: 1.0,
        price: 28_500.0,
        delay: 1,
        is_active: true,
        date_start: None,
        date_end: None,
        metadata: None,
    });
    let mut purchase = transfer.clone();
    purchase["source"] = json!({"kind":"purchase", "offerId":terms.id.to_string(),
        "vendorId":f.partner_id.to_string(), "currencyId":currency.id.to_string(),
        "unitPrice":28_500, "minimum":1});
    rejected(submit(TRANSFER, &purchase), "stock_review_conflict")?;
    terms.company_id = Some(company + 1);
    let mut terms = ctx.db.product_supplier_info().id().update(terms);
    rejected(submit(PURCHASE, &purchase), "stock_review_stale")?;
    terms.company_id = Some(company);
    terms.price += 1.0;
    let mut terms = ctx.db.product_supplier_info().id().update(terms);
    rejected(submit(PURCHASE, &purchase), "stock_review_stale")?;
    terms.price = 28_500.0;
    let mut terms = ctx.db.product_supplier_info().id().update(terms);
    submit(PURCHASE, &purchase)?;
    let order_id = receipt(PURCHASE, "purchase_order")?;
    // A lost response survives a later offer change. A disabled actor cannot replay it.
    terms.is_active = false;
    ctx.db.product_supplier_info().id().update(terms);
    submit(PURCHASE, &purchase)?;
    let mut actor = find_user_profile_for_organization(ctx, ctx.sender(), org).ok_or("actor")?;
    actor.is_active = false;
    let mut actor = ctx.db.user_profile().id().update(actor);
    if submit(PURCHASE, &purchase).is_ok() {
        return Err("inactive actor replayed receipt".into());
    }
    actor.is_active = true;
    ctx.db.user_profile().id().update(actor);

    let orders: Vec<_> = ctx
        .db
        .purchase_order()
        .purchase_order_by_org()
        .filter(&org)
        .collect();
    let lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .iter()
        .filter(|l| l.organization_id == org)
        .collect();
    if orders.len() != 1
        || orders[0].id != order_id
        || orders[0].state != PoState::Draft
        || orders[0].origin != Some(format!("REVIEWED-{PURCHASE}"))
        || orders[0].currency_id != currency.id
        || orders[0].partner_id != f.partner_id
        || orders[0].amount_total != 114_000.0
        || orders[0].date_planned.map(date) != Some(date(arrival))
        || lines.len() != 1
        || lines[0].order_id != order_id
        || lines[0].product_qty != 4.0
        || lines[0].price_unit != 28_500.0
        || lines[0].price_total != 114_000.0
    {
        return Err("expected one reviewed draft PO for four bags at 28,500 RWF".into());
    }
    Ok(())
}
