use spacetimedb::{Identity, SpacetimeType, Timestamp};

// ── Input Params ──────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePurchaseOrderParams {
    pub company_id: Option<u64>,
    pub partner_id: u64,
    pub currency_id: u64,
    pub origin: Option<String>,
    pub partner_ref: Option<String>,
    pub notes: Option<String>,
    pub date_planned: Option<Timestamp>,
    pub payment_term_id: Option<u64>,
    pub fiscal_position_id: Option<u64>,
    pub incoterm_id: Option<u64>,
    pub incoterm_location: Option<String>,
    pub user_id: Option<Identity>,
    pub invoice_ids: Vec<u64>,
    pub picking_ids: Vec<u64>,
    pub message_follower_ids: Vec<u64>,
    pub message_ids: Vec<u64>,
    pub activity_ids: Vec<u64>,
    pub is_quantity_copy: Option<String>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AddPurchaseOrderLineParams {
    pub product_id: u64,
    pub quantity: f64,
    pub uom_id: u64,
    pub price_unit: f64,
    pub discount: f64,
    pub tax_ids: Vec<u64>,
    pub name: Option<String>,
    pub sequence: Option<u32>,
    pub display_type: Option<String>,
    pub product_variant_id: Option<u64>,
    pub account_analytic_id: Option<u64>,
    pub date_planned: Option<Timestamp>,
    pub propagate_cancel: Option<bool>,
    pub lot_id: Option<u64>,
    pub metadata: Option<String>,
}

/// Narrow service contract used only by automatic Inventory replenishment.
/// Unlike the interactive reducers, the caller cannot supply arbitrary reverse
/// relations, tax/accounting links, or impersonated audit identities.
pub(crate) struct ReplenishmentPurchaseDemandParams {
    pub company_id: u64,
    pub rule_id: u64,
    pub partner_id: u64,
    pub product_id: u64,
    pub uom_id: u64,
    pub quantity: f64,
    pub price_unit: f64,
    pub currency_id: u64,
    pub date_planned: Option<Timestamp>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdatePurchaseOrderParams {
    pub origin: Option<String>,
    pub partner_ref: Option<String>,
    pub notes: Option<String>,
    pub date_planned: Option<Timestamp>,
    pub payment_term_id: Option<u64>,
    pub fiscal_position_id: Option<u64>,
    pub incoterm_id: Option<u64>,
    pub incoterm_location: Option<String>,
    pub partner_id: Option<u64>,
    pub currency_id: Option<u64>,
    pub match_qty_tolerance: Option<f64>,
    pub match_price_tolerance: Option<f64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdatePurchaseOrderLineParams {
    pub product_id: Option<u64>,
    pub quantity: Option<f64>,
    pub uom_id: Option<u64>,
    pub price_unit: Option<f64>,
    pub tax_ids: Option<Vec<u64>>,
    pub date_planned: Option<Timestamp>,
    pub product_variant_id: Option<u64>,
    pub account_analytic_id: Option<u64>,
    pub display_type: Option<String>,
    pub propagate_cancel: Option<bool>,
    pub lot_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePurchaseRequisitionLineParams {
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub name: Option<String>,
    pub sequence: Option<u32>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AddPurchaseRequisitionLineParams {
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub name: Option<String>,
    pub sequence: Option<u32>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePurchaseRequisitionParams {
    pub company_id: Option<u64>,
    pub origin: Option<String>,
    pub description: Option<String>,
    pub ordering_date: Option<Timestamp>,
    pub date_end: Option<Timestamp>,
    pub schedule_date: Option<Timestamp>,
    pub department_id: Option<u64>,
    pub exclusive: Option<String>,
    pub multiple_product: bool,
    /// Legacy relation bookkeeping; prefer `lines` for product/qty.
    pub line_ids: Vec<u64>,
    pub lines: Vec<CreatePurchaseRequisitionLineParams>,
    pub purchase_ids: Vec<u64>,
    pub vendor_id: Option<u64>,
    pub activity_ids: Vec<u64>,
    pub message_follower_ids: Vec<u64>,
    pub message_ids: Vec<u64>,
    pub metadata: Option<String>,
}
