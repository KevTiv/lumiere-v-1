//! Input parameter structs for Stock Management reducers.

use spacetimedb::{Identity, SpacetimeType, Timestamp};

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateStockQuantParams {
    pub company_id: Option<u64>,
    pub product_id: u64,
    pub product_variant_id: Option<u64>,
    pub location_id: u64,
    pub lot_id: Option<u64>,
    pub package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub quantity: f64,
    pub reserved_quantity: f64,
    pub in_date: Option<Timestamp>,
    pub inventory_quantity: f64,
    pub inventory_diff_quantity: f64,
    pub inventory_quantity_set: bool,
    pub is_outdated: bool,
    pub user_id: Option<Identity>,
    pub inventory_date: Option<Timestamp>,
    pub cost: f64,
    pub cost_method: Option<String>,
    pub accounting_date: Option<Timestamp>,
    pub currency_id: Option<u64>,
    pub accounting_entry_ids: Vec<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateStockMoveParams {
    pub company_id: Option<u64>,
    pub name: String,
    pub product_id: u64,
    pub product_tmpl_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub location_id: u64,
    pub location_dest_id: u64,
    pub date_expected: Timestamp,
    pub move_type: String,
    pub priority: String,
    pub reference: Option<String>,
    pub sequence: i32,
    pub origin: Option<String>,
    pub note: Option<String>,
    pub date: Option<Timestamp>,
    pub date_deadline: Option<Timestamp>,
    pub picking_id: Option<u64>,
    pub picking_type_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub product_variant_id: Option<u64>,
    pub group_id: Option<u64>,
    pub rule_id: Option<u64>,
    pub procure_method: String,
    pub price_unit: f64,
    pub scrapped: bool,
    pub to_refund: bool,
    pub propagate_cancel: bool,
    pub delay_alert: bool,
    pub product_packaging_id: Option<u64>,
    pub product_packaging_qty: f64,
    pub warehouse_id: Option<u64>,
    pub production_id: Option<u64>,
    pub raw_material_production_id: Option<u64>,
    pub unbuild_id: Option<u64>,
    pub consume_unbuild_id: Option<u64>,
    pub cost_share: f64,
    pub is_subcontract: bool,
    pub purchase_line_id: Option<u64>,
    pub need_release: bool,
    pub release_ready: bool,
    pub propagation_cancel: bool,
    pub has_tracking: bool,
    pub inventory_id: Option<u64>,
    pub sale_line_id: Option<u64>,
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
    pub package_id: Option<u64>,
    pub result_package_id: Option<u64>,
    pub owner_id: Option<u64>,
    pub package_level_id: Option<u64>,
    pub product_type: Option<String>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateStockPickingParams {
    pub company_id: Option<u64>,
    pub name: String,
    pub picking_type_id: u64,
    pub location_id: u64,
    pub location_dest_id: u64,
    pub move_type: String,
    pub priority: String,
    pub partner_id: Option<u64>,
    pub contact_id: Option<u64>,
    pub scheduled_date: Option<Timestamp>,
    pub origin: Option<String>,
    pub note: Option<String>,
    pub user_id: Option<Identity>,
    pub sale_id: Option<u64>,
    pub purchase_id: Option<u64>,
    pub group_id: Option<u64>,
    pub is_locked: bool,
    pub immediate_transfer: bool,
    pub is_printed: bool,
    pub is_return: bool,
    pub has_scrap_move: bool,
    pub has_tracking: bool,
    pub date: Option<Timestamp>,
    pub date_done: Option<Timestamp>,
    pub backorder_id: Option<u64>,
    pub backorder_ids: Vec<u64>,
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
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateStockQuantQuantityParams {
    pub company_id: Option<u64>,
    pub quantity: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct StockQuantReserveParams {
    pub company_id: Option<u64>,
    pub reserve_qty: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct StockQuantUnreserveParams {
    pub company_id: Option<u64>,
    pub unreserve_qty: f64,
}

/// Move available quantity from one stock location to another (internal transfer at quant level).
#[derive(SpacetimeType, Clone, Debug)]
pub struct MoveStockQuantParams {
    pub company_id: Option<u64>,
    pub dest_location_id: u64,
    pub quantity: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct DoneStockMoveParams {
    pub company_id: Option<u64>,
    pub quantity_done: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AssignUserToPickingParams {
    pub company_id: Option<u64>,
    pub user_id: Option<Identity>,
}

/// Editable header fields of a draft picking. Only `Some` values are applied.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateStockPickingParams {
    pub company_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub scheduled_date: Option<Timestamp>,
    pub origin: Option<String>,
    pub note: Option<String>,
}
