//! Stock Management tables: `StockQuant`, `StockMove`, `StockMoveLine`, `StockPicking`.

use spacetimedb::{Identity, Timestamp};

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.11: STOCK QUANT
// ══════════════════════════════════════════════════════════════════════════════

#[derive(Clone)]
#[spacetimedb::table(
    accessor = stock_quant,
    public,
    index(accessor = quant_by_org, btree(columns = [organization_id])),
    index(accessor = quant_by_product, btree(columns = [product_id])),
    index(accessor = quant_by_location, btree(columns = [location_id])),
    index(accessor = quant_by_lot, btree(columns = [lot_id]))
)]
pub struct StockQuant {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub product_id: u64,
    pub product_variant_id: Option<u64>,
    pub location_id: u64,
    pub lot_id: Option<u64>,
    pub package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub company_id: u64,
    pub quantity: f64,
    pub reserved_quantity: f64,
    pub available_quantity: f64,
    pub in_date: Option<Timestamp>,
    pub inventory_quantity: f64,
    pub inventory_diff_quantity: f64,
    pub inventory_quantity_set: bool,
    pub is_outdated: bool,
    pub user_id: Option<Identity>,
    pub inventory_date: Option<Timestamp>,
    pub cost: f64,
    pub value: f64,
    pub cost_method: Option<String>,
    pub accounting_date: Option<Timestamp>,
    pub currency_id: Option<u64>,
    pub accounting_entry_ids: Vec<u64>,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.12: STOCK MOVE
// ══════════════════════════════════════════════════════════════════════════════

#[derive(Clone)]
#[spacetimedb::table(
    accessor = stock_move,
    public,
    index(accessor = move_by_org, btree(columns = [organization_id])),
    index(accessor = move_by_product, btree(columns = [product_id])),
    // picking_key = picking_id.unwrap_or(0); Option columns are not FilterableValue in STDB 2.0.1.
    index(accessor = move_by_picking, btree(columns = [picking_key])),
    index(accessor = move_by_state, btree(columns = [state])),
    index(accessor = move_by_date, btree(columns = [date_expected]))
)]
pub struct StockMove {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: Option<String>,
    pub reference: Option<String>,
    pub sequence: i32,
    pub origin: Option<String>,
    pub note: Option<String>,
    pub move_type: String,
    pub state: String,
    pub priority: String,
    pub date: Option<Timestamp>,
    pub date_expected: Timestamp,
    pub date_deadline: Option<Timestamp>,
    pub product_id: u64,
    pub product_variant_id: Option<u64>,
    pub product_uom_qty: f64,
    pub product_uom: u64,
    pub product_qty: f64,
    pub product_tmpl_id: u64,
    pub location_id: u64,
    pub location_dest_id: u64,
    pub partner_id: Option<u64>,
    pub company_id: u64,
    pub picking_id: Option<u64>,
    // Denormalized picking_id.unwrap_or(0) for indexed lookups.
    pub picking_key: u64,
    pub picking_type_id: Option<u64>,
    pub origin_returned_move_id: Option<u64>,
    pub procure_method: String,
    pub created_purchase_line_id: Option<u64>,
    pub price_unit: f64,
    pub scrapped: bool,
    pub group_id: Option<u64>,
    pub rule_id: Option<u64>,
    pub propagate_cancel: bool,
    pub delay_alert: bool,
    pub picking_type_code: Option<String>,
    pub is_initial_demand_editable: bool,
    pub is_locked: bool,
    pub is_done: bool,
    pub product_packaging_id: Option<u64>,
    pub product_packaging_qty: f64,
    pub to_refund: bool,
    pub warehouse_id: Option<u64>,
    pub production_id: Option<u64>,
    pub raw_material_production_id: Option<u64>,
    pub unbuild_id: Option<u64>,
    pub consume_unbuild_id: Option<u64>,
    pub cost_share: f64,
    pub is_subcontract: bool,
    pub purchase_line_id: Option<u64>,
    pub created_production_id: Option<u64>,
    pub need_release: bool,
    pub release_ready: bool,
    pub propagation_cancel: bool,
    pub move_dest_ids: Vec<u64>,
    pub move_orig_ids: Vec<u64>,
    pub returned_move_ids: Vec<u64>,
    pub account_move_ids: Vec<u64>,
    pub valuation_line_ids: Vec<u64>,
    pub has_tracking: bool,
    pub quantity_done: f64,
    pub product_uom_qty_done: f64,
    pub inventory_id: Option<u64>,
    pub sale_line_id: Option<u64>,
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
    pub package_id: Option<u64>,
    pub result_package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub from_loc: Option<String>,
    pub to_loc: Option<String>,
    pub lots_visible: bool,
    pub show_details_visible: bool,
    pub show_operations: bool,
    pub additional: bool,
    pub has_move_lines: bool,
    pub package_level_id: Option<u64>,
    pub product_type: Option<String>,
    pub is_assigned: bool,
    pub is_waiting: bool,
    pub is_blocked: bool,
    pub is_late: bool,
    pub delay_hours: f64,
    pub delay_days: i32,
    pub created_uid: Identity,
    pub created_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// SECTION 3.13: STOCK MOVE LINE
///
/// **QUARANTINED / SKIP (integrity readiness):** no production mutators create
/// `StockMoveLine` rows outside seed/coverage. Operational stock posts through
/// `StockMove` + `StockQuant` only. Do not wire FE or new reducers to this table
/// until a real pack/split line model is implemented.
// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.13: STOCK MOVE LINE (quarantined)
// ══════════════════════════════════════════════════════════════════════════════

#[derive(Clone)]
#[spacetimedb::table(
    accessor = stock_move_line,
    public,
    index(accessor = move_line_by_org, btree(columns = [organization_id])),
    index(accessor = move_line_by_move, btree(columns = [move_id])),
    index(accessor = move_line_by_product, btree(columns = [product_id]))
)]
pub struct StockMoveLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub move_id: Option<u64>,
    pub company_id: u64,
    pub product_id: u64,
    pub product_variant_id: Option<u64>,
    pub product_uom_id: u64,
    pub location_id: Option<u64>,
    pub location_dest_id: Option<u64>,
    pub lot_id: Option<u64>,
    pub package_id: Option<u64>,
    pub result_package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub qty_done: f64,
    pub product_uom_qty: f64,
    pub reserved_uom_qty: f64,
    pub reserved_qty: f64,
    pub quantity_done: f64,
    pub quantity_product_uom: f64,
    pub picking_id: Option<u64>,
    pub production_id: Option<u64>,
    pub lot_produced_id: Option<u64>,
    pub lot_produced_qty: f64,
    pub workorder_id: Option<u64>,
    pub description_picking: Option<String>,
    pub date: Option<Timestamp>,
    pub state: Option<String>,
    pub is_initial_demand_editable: bool,
    pub is_locked: bool,
    pub consume_subcontract: bool,
    pub is_done: bool,
    pub reference: Option<String>,
    pub origin: Option<String>,
    pub tracking: Option<String>,
    pub has_package: bool,
    pub display_lot_id: Option<u64>,
    pub location_dest_id_name: Option<String>,
    pub location_id_name: Option<String>,
    pub origin_location_id_name: Option<String>,
    pub origin_location_dest_id_name: Option<String>,
    pub product_tracking: Option<String>,
    pub picking_code: Option<String>,
    pub product_barcode: Option<String>,
    pub show_lots_text: bool,
    pub show_lots_m2o: bool,
    pub location_process_id: Option<u64>,
    pub location_process_dest_id: Option<u64>,
    pub created_uid: Identity,
    pub created_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.14: STOCK PICKING
// ══════════════════════════════════════════════════════════════════════════════

#[derive(Clone)]
#[spacetimedb::table(
    accessor = stock_picking,
    public,
    index(accessor = picking_by_org, btree(columns = [organization_id])),
    index(accessor = picking_by_state, btree(columns = [state])),
    index(accessor = picking_by_partner, btree(columns = [partner_id])),
    index(accessor = picking_by_date, btree(columns = [scheduled_date]))
)]
pub struct StockPicking {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub origin: Option<String>,
    pub note: Option<String>,
    pub state: String,
    pub priority: String,
    pub scheduled_date: Option<Timestamp>,
    pub date: Option<Timestamp>,
    pub date_done: Option<Timestamp>,
    pub move_type: String,
    pub company_id: u64,
    pub user_id: Option<Identity>,
    pub partner_id: Option<u64>,
    pub contact_id: Option<u64>,
    pub picking_type_id: u64,
    pub location_id: u64,
    pub location_dest_id: u64,
    pub sale_id: Option<u64>,
    pub purchase_id: Option<u64>,
    pub backorder_id: Option<u64>,
    pub group_id: Option<u64>,
    pub backorder_ids: Vec<u64>,
    pub is_locked: bool,
    pub is_printed: bool,
    pub is_return: bool,
    pub has_scrap_move: bool,
    pub has_tracking: bool,
    pub immediate_transfer: bool,
    pub show_operations: bool,
    pub show_lots_text: bool,
    pub show_reserved: bool,
    pub show_check_availability: bool,
    pub show_validate: bool,
    pub show_mark_as_todo: bool,
    pub show_set_qty_button: bool,
    pub show_clear_qty_button: bool,
    pub show_lots_m2o: bool,
    pub product_id: Option<u64>,
    pub lot_id: Option<u64>,
    pub package_id: Option<u64>,
    pub result_package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub display_lot_id: Option<u64>,
    pub location_id_name: Option<String>,
    pub location_dest_id_name: Option<String>,
    pub picking_code: Option<String>,
    pub product_tracking: Option<String>,
    pub product_barcode: Option<String>,
    pub move_line_exist: bool,
    pub has_packages: bool,
    pub has_move_lines: bool,
    pub has_package: bool,
    pub has_lot: bool,
    pub has_owner: bool,
    pub has_entire_package_src: bool,
    pub has_entire_package_dest: bool,
    pub package_level_ids: Vec<u64>,
    pub batch_id: Option<u64>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub metadata: Option<String>,
}
