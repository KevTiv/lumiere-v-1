use crate::types::{LineState, PoInvoiceStatus, PoState, RequisitionState};
use spacetimedb::{Identity, Timestamp};

// ── Tables ───────────────────────────────────────────────────────────────────

/// Purchase Order — Quotations and Confirmed Purchase Orders
#[spacetimedb::table(
    accessor = purchase_order,
    public,
    index(accessor = purchase_order_by_org, btree(columns = [organization_id])),
    index(accessor = purchase_order_by_partner, btree(columns = [partner_id]))
)]
pub struct PurchaseOrder {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    /// Tenant isolation — always required
    pub organization_id: u64,
    pub name: Option<String>,
    pub origin: Option<String>,
    pub partner_ref: Option<String>,
    pub state: PoState,
    pub date_order: Timestamp,
    pub date_approve: Option<Timestamp>,
    pub partner_id: u64,
    pub dest_address_id: Option<u64>,
    pub currency_id: u64,
    pub payment_term_id: Option<u64>,
    pub fiscal_position_id: Option<u64>,
    pub date_planned: Option<Timestamp>,
    pub date_calendar_start: Option<Timestamp>,
    pub date_calendar_done: Option<Timestamp>,
    pub company_id: u64,
    pub user_id: Identity,
    pub invoice_count: u32,
    pub invoice_ids: Vec<u64>,
    pub invoice_status: PoInvoiceStatus,
    pub picking_count: u32,
    pub picking_ids: Vec<u64>,
    pub effective_date: Option<Timestamp>,
    pub amount_untaxed: f64,
    pub amount_tax: f64,
    pub amount_total: f64,
    /// FX snapshot at confirm (`1.0` when PO currency matches company currency).
    pub currency_rate: f64,
    /// Optional qty three-way match epsilon; `None` → [`DEFAULT_QTY_MATCH_TOLERANCE`].
    pub match_qty_tolerance: Option<f64>,
    /// Optional absolute price variance tolerance; `None` → [`DEFAULT_PRICE_MATCH_TOLERANCE`].
    pub match_price_tolerance: Option<f64>,
    pub receipt_status: String,
    pub notes: Option<String>,
    pub message_main_attachment_id: Option<u64>,
    pub message_follower_ids: Vec<u64>,
    pub message_ids: Vec<u64>,
    pub has_message: bool,
    pub activity_ids: Vec<u64>,
    pub activity_state: Option<String>,
    pub activity_date_deadline: Option<Timestamp>,
    pub activity_type_id: Option<u64>,
    pub activity_user_id: Option<Identity>,
    pub activity_summary: Option<String>,
    pub access_url: Option<String>,
    pub access_token: Option<String>,
    pub access_warning: Option<String>,
    pub is_locked: bool,
    pub is_quantity_copy: String,
    pub incoterm_id: Option<u64>,
    pub incoterm_location: Option<String>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Purchase Order Line — Products, quantities, and pricing for purchase orders
#[spacetimedb::table(
    accessor = purchase_order_line,
    public,
    index(accessor = purchase_order_line_by_org, btree(columns = [organization_id])),
    index(accessor = purchase_order_line_by_order, btree(columns = [order_id]))
)]
pub struct PurchaseOrderLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    /// Tenant isolation — always required
    pub organization_id: u64,
    pub sequence: u32,
    pub product_qty: f64,
    pub product_uom_qty: f64,
    pub date_planned: Option<Timestamp>,
    pub date_departure: Option<Timestamp>,
    pub date_arrival: Option<Timestamp>,
    pub product_uom: u64,
    pub product_id: u64,
    pub product_type: Option<String>,
    pub product_variant_id: Option<u64>,
    pub product_template_id: Option<u64>,
    pub price_unit: f64,
    pub price_subtotal: f64,
    pub price_total: f64,
    pub price_tax: f64,
    pub order_id: u64,
    pub account_analytic_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
    pub company_id: u64,
    pub state: LineState,
    pub invoice_lines: Vec<u64>,
    pub qty_invoiced: f64,
    pub qty_received_method: Vec<String>,
    pub qty_received: f64,
    pub qty_received_manual: f64,
    pub qty_to_invoice: f64,
    pub partner_id: u64,
    pub currency_id: u64,
    pub display_type: Option<String>,
    pub product_no_variant_attribute_value_ids: Vec<u64>,
    pub product_custom_attribute_value_ids: Vec<u64>,
    pub propagate_cancel: bool,
    pub sale_line_id: Option<u64>,
    pub sale_order_id: Option<u64>,
    pub move_dest_ids: Vec<u64>,
    pub move_ids: Vec<u64>,
    /// First-class three-way match label (`pending`, `matched`, `over_billed`, …).
    pub match_state: String,
    /// Optional production lot to stamp on inbound receipt moves.
    pub lot_id: Option<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Purchase Requisition — Internal requests for purchase (RFQ)
#[spacetimedb::table(
    accessor = purchase_requisition,
    public,
    index(accessor = purchase_requisition_by_org, btree(columns = [organization_id])),
    index(accessor = purchase_requisition_by_user, btree(columns = [user_id]))
)]
pub struct PurchaseRequisition {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    /// Tenant isolation — always required
    pub organization_id: u64,
    pub origin: Option<String>,
    pub ordering_date: Option<Timestamp>,
    pub date_end: Option<Timestamp>,
    pub schedule_date: Option<Timestamp>,
    pub user_id: Identity,
    pub company_id: u64,
    pub department_id: Option<u64>,
    pub description: Option<String>,
    pub state: RequisitionState,
    pub exclusive: String,
    pub account_analytic_id: Option<u64>,
    pub picking_type_id: Option<u64>,
    pub line_ids: Vec<u64>,
    pub purchase_ids: Vec<u64>,
    pub order_count: u32,
    pub vendor_id: Option<u64>,
    pub multiple_product: bool,
    pub activity_ids: Vec<u64>,
    pub message_follower_ids: Vec<u64>,
    pub message_ids: Vec<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Purchase requisition line — products/qty requested for conversion or RFQ.
#[spacetimedb::table(
    accessor = purchase_requisition_line,
    public,
    index(accessor = purchase_requisition_line_by_req, btree(columns = [requisition_id])),
    index(accessor = purchase_requisition_line_by_org, btree(columns = [organization_id]))
)]
pub struct PurchaseRequisitionLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub requisition_id: u64,
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub name: Option<String>,
    pub sequence: u32,
}
