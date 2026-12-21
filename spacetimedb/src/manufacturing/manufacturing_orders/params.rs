use spacetimedb::{Identity, SpacetimeType, Timestamp};

// ── Input Params ─────────────────────────────────────────────────────────────

/// Intent-shaped create params for manufacturing orders.
///
/// Server-managed projection fields are excluded — the server always derives:
/// `state` (always Draft), `availability`, `reservation_state`,
/// `components_availability`, `components_availability_state`, `is_planned`,
/// `is_locked`, `is_workorder`, `delay_alert`, `lot_producing_count`,
/// `qty_producing`, `qty_produced`, `product_uom_qty_producing`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateMrpProductionParams {
    pub company_id: Option<u64>,
    pub product_id: u64,
    pub product_qty: f64,
    pub product_uom_id: u64,
    pub date_planned_start: Timestamp,
    pub date_planned_finished: Timestamp,
    pub location_src_id: u64,
    pub location_dest_id: u64,
    pub warehouse_id: u64,
    pub picking_type_id: u64,
    pub consumption: Option<String>,
    pub bom_id: Option<u64>,
    pub routing_id: Option<u64>,
    pub proc_group_id: Option<u64>,
    pub procurement_group_id: Option<u64>,
    pub date_deadline: Option<Timestamp>,
    pub origin: Option<String>,
    pub responsible_user_id: Option<Identity>,
    pub metadata: Option<String>,
}

/// Update params for manufacturing orders (Draft only).
///
/// `None` preserves the stored value. Double-option fields use
/// `Some(None)` to clear and `Some(Some(v))` to set. State, company, product,
/// locations and server-managed projection fields are not editable here.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateManufacturingOrderParams {
    pub product_qty: Option<f64>,
    pub date_planned_start: Option<Timestamp>,
    pub date_planned_finished: Option<Timestamp>,
    pub date_deadline: Option<Option<Timestamp>>,
    pub origin: Option<Option<String>>,
    pub metadata: Option<Option<String>>,
}

/// Explicit tracking identity for one BOM-owned byproduct output.
#[derive(SpacetimeType, Clone, Debug)]
pub struct ManufacturingByproductTracking {
    pub bom_byproduct_id: u64,
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
}

/// Close attribution. Serial output is deliberately limited to one exact unit
/// per output move; multiple serials require a future split-output contract.
#[derive(SpacetimeType, Clone, Debug)]
pub struct FinishManufacturingTrackingParams {
    pub lot_id: Option<u64>,
    pub serial_id: Option<u64>,
    pub byproducts: Vec<ManufacturingByproductTracking>,
}

/// Intent-shaped create params for work orders.
///
/// Server-managed state fields are excluded — the server always derives:
/// `state` (always Pending), `production_availability`, `is_user_working`,
/// `is_produced`, `is_last_unfinished_wo`, `quality_check_todo`,
/// `quality_check_fail`, `quality_state`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateWorkorderParams {
    pub workcenter_id: u64,
    pub production_id: u64,
    pub duration_expected: f64,
    pub name: String,
    pub sequence: u32,
    pub capacity: Option<f64>,
    pub worksheet: Option<String>,
    pub worksheet_url: Option<String>,
    pub operation_note: Option<String>,
    pub operation_id: Option<u64>,
    pub blocked_by_workorder_id: Option<u64>,
    pub metadata: Option<String>,
}
