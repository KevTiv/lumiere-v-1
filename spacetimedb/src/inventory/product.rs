/// Product Management — Tables and Reducers
///
/// Tables:
///   - Product
///   - ProductAttribute
///   - ProductAttributeValue
///   - ProductAttributeLine
///   - ProductVariant
///   - ProductSupplierInfo
///   - ProductPackaging
///
/// Note: ProductCategory is defined in product_category.rs
use crate::core::business_changes::{
    capture_private_business_audit, native_row_snapshot, write_private_business_audit,
};
use crate::core::business_changes::{history_fields, write_business_audit};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use spacetimedb::{Identity, ReducerContext, SpacetimeType, Table, Timestamp};
use std::collections::HashSet;

use crate::core::reference::{require_active_currency_for_organization, uom};
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::product_category::product_category;
use crate::inventory::stock::{require_active_partner_in_org, require_product_in_org};
use lumiere_policy_core::catalog_sku::{self, Assignment};
use serde_json;

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.1: PRODUCT
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = product,
    public,
    index(accessor = product_by_org, btree(columns = [organization_id])),
    index(accessor = product_by_categ, btree(columns = [categ_id])),
    index(accessor = product_by_barcode, btree(columns = [barcode])),
    index(accessor = product_by_default_code, btree(columns = [default_code]))
)]
pub struct Product {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub display_name: Option<String>,
    pub code: Option<String>,
    pub default_code: Option<String>,
    pub barcode: Option<String>,
    pub categ_id: u64,
    pub type_: String,
    pub uom_id: u64,
    pub uom_po_id: u64,
    pub description: Option<String>,
    pub description_purchase: Option<String>,
    pub description_sale: Option<String>,
    pub cost_method: String,
    pub valuation: String,
    pub standard_price: f64,
    pub volume: f64,
    pub weight: f64,
    pub sale_ok: bool,
    pub purchase_ok: bool,
    pub can_be_expensed: bool,
    pub available_in_pos: bool,
    pub invoicing_policy: String,
    pub expense_policy: String,
    pub service_type: Option<String>,
    pub service_tracking: Option<String>,
    pub image_1920_url: Option<String>,
    pub image_128_url: Option<String>,
    pub color: Option<String>,
    pub priority: String,
    pub is_published: bool,
    pub active: bool,
    pub responsible_id: Option<Identity>,
    pub seller_ids: Vec<u64>,
    pub variant_count: i32,
    pub variant_attribute_ids: Vec<u64>,
    pub attribute_line_ids: Vec<u64>,
    pub value_extra_price_ids: Vec<u64>,
    pub product_variant_count: i32,
    pub product_variant_ids: Vec<u64>,
    pub currency_id: u64,
    pub public_price: f64,
    pub list_price: f64,
    pub lst_price: f64,
    pub price: f64,
    pub pricelist_id: Option<u64>,
    pub taxes_id: Vec<u64>,
    pub supplier_taxes_id: Vec<u64>,
    pub route_from_categ_ids: Vec<u64>,
    pub route_ids: Vec<u64>,
    pub tracking: String,
    pub description_picking: Option<String>,
    pub description_pickingout: Option<String>,
    pub description_pickingin: Option<String>,
    pub qty_available: f64,
    pub virtual_available: f64,
    pub incoming_qty: f64,
    pub outgoing_qty: f64,
    pub location_id: Option<u64>,
    pub warehouse_id: Option<u64>,
    pub has_configurable_attributes: bool,
    pub property_account_income_id: Option<u64>,
    pub property_account_expense_id: Option<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.3: PRODUCT ATTRIBUTE
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = product_attribute,
    public,
    index(accessor = attribute_by_org, btree(columns = [organization_id]))
)]
pub struct ProductAttribute {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub create_variant: String,
    pub display_type: String,
    pub sequence: i32,
    pub value_ids: Vec<u64>,
    pub product_tmpl_ids: Vec<u64>,
    pub attribute_line_ids: Vec<u64>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = product_attribute_value,
    public,
    index(accessor = attr_value_by_org, btree(columns = [organization_id])),
    index(accessor = attr_value_by_attr, btree(columns = [attribute_id]))
)]
pub struct ProductAttributeValue {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub sequence: i32,
    pub attribute_id: u64,
    pub color: Option<String>,
    pub html_color: Option<String>,
    pub is_custom: bool,
    pub display_type: String,
    pub ptav_active: bool,
    pub product_attribute_value_id: Option<u64>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = product_attribute_line,
    public,
    index(accessor = attr_line_by_org, btree(columns = [organization_id])),
    index(accessor = attr_line_by_tmpl, btree(columns = [product_tmpl_id]))
)]
pub struct ProductAttributeLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub product_tmpl_id: u64,
    pub attribute_id: u64,
    pub value_ids: Vec<u64>,
    pub active: bool,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.4: PRODUCT VARIANT
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = product_variant,
    public,
    index(accessor = variant_by_org, btree(columns = [organization_id])),
    index(accessor = variant_by_tmpl, btree(columns = [product_tmpl_id])),
    index(accessor = variant_by_barcode, btree(columns = [barcode]))
)]
pub struct ProductVariant {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub product_tmpl_id: u64,
    pub name: String,
    pub display_name: Option<String>,
    pub default_code: Option<String>,
    pub barcode: Option<String>,
    pub combination_indices: Option<String>,
    pub is_product_variant: bool,
    pub attribute_value_ids: Vec<u64>,
    pub volume: f64,
    pub weight: f64,
    pub standard_price: f64,
    pub lst_price: f64,
    pub price: f64,
    pub price_extra: f64,
    pub qty_available: f64,
    pub virtual_available: f64,
    pub incoming_qty: f64,
    pub outgoing_qty: f64,
    pub orderpoint_ids: Vec<u64>,
    pub nbr_reordering_rules: i32,
    pub reordering_min_qty: f64,
    pub reordering_max_qty: f64,
    pub product_template_attribute_value_ids: Vec<u64>,
    pub combination_indices_dict: Option<String>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.5: PRODUCT SUPPLIER INFO
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = product_supplier_info,
    public,
    index(accessor = supplier_info_by_org, btree(columns = [organization_id])),
    index(accessor = supplier_info_by_partner, btree(columns = [partner_id]))
)]
pub struct ProductSupplierInfo {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub product_tmpl_id: Option<u64>,
    pub product_id: Option<u64>,
    pub partner_id: u64,
    pub product_name: Option<String>,
    pub product_code: Option<String>,
    pub sequence: i32,
    pub min_qty: f64,
    pub price: f64,
    pub currency_id: u64,
    pub company_id: Option<u64>,
    pub date_start: Option<Timestamp>,
    pub date_end: Option<Timestamp>,
    pub delay: i32,
    pub is_active: bool,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3.6: PRODUCT PACKAGING
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = product_packaging,
    public,
    index(accessor = packaging_by_org, btree(columns = [organization_id])),
    index(accessor = packaging_by_product, btree(columns = [product_id]))
)]
pub struct ProductPackaging {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub sequence: i32,
    pub product_id: u64,
    pub qty: f64,
    pub uom_id: u64,
    pub barcode: Option<String>,
    pub company_id: Option<u64>,
    pub sales: bool,
    pub purchase: bool,
    pub route_ids: Vec<u64>,
    pub length: f64,
    pub width: f64,
    pub height: f64,
    pub weight: f64,
    pub max_weight: f64,
    pub volume: f64,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// ── Input Params ──────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProductCategoryParams {
    pub name: String,
    pub parent_id: Option<u64>,
    pub description: Option<String>,
    pub sequence: i32,
    pub color: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductCategoryParams {
    pub name: Option<String>,
    pub description: Option<String>,
    pub sequence: Option<i32>,
    pub color: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProductParams {
    // Required fields
    pub name: String,
    pub categ_id: u64,
    pub type_: String,
    pub uom_id: u64,
    pub uom_po_id: u64,
    pub standard_price: f64,
    pub list_price: f64,
    pub currency_id: u64,

    // Basic optional fields
    pub default_code: Option<String>,
    pub barcode: Option<String>,
    pub description: Option<String>,
    pub sale_ok: Option<bool>,
    pub purchase_ok: Option<bool>,

    // Product configuration
    pub display_name: Option<String>,
    pub cost_method: Option<String>,
    pub valuation: Option<String>,
    pub volume: Option<f64>,
    pub weight: Option<f64>,
    pub can_be_expensed: Option<bool>,
    pub available_in_pos: Option<bool>,
    pub invoicing_policy: Option<String>,
    pub expense_policy: Option<String>,
    pub priority: Option<String>,
    pub is_published: Option<bool>,

    // Descriptions
    pub description_purchase: Option<String>,
    pub description_sale: Option<String>,
    pub service_type: Option<String>,
    pub service_tracking: Option<String>,

    // Images
    pub image_1920_url: Option<String>,
    pub image_128_url: Option<String>,
    pub color: Option<String>,

    // Responsibility
    pub responsible_id: Option<Identity>,
    pub pricelist_id: Option<u64>,

    // Inventory
    pub description_picking: Option<String>,
    pub description_pickingout: Option<String>,
    pub description_pickingin: Option<String>,
    pub location_id: Option<u64>,
    pub warehouse_id: Option<u64>,

    // Inventory configuration
    pub tracking: Option<String>,
    pub has_configurable_attributes: Option<bool>,

    // Tax configuration
    pub taxes_id: Option<Vec<u64>>,
    pub supplier_taxes_id: Option<Vec<u64>>,

    // Route configuration
    pub route_ids: Option<Vec<u64>>,
    pub route_from_categ_ids: Option<Vec<u64>>,

    // Accounting
    pub property_account_income_id: Option<u64>,
    pub property_account_expense_id: Option<u64>,

    // Variants — always empty on create; populated via create_product_variant
    pub variant_attribute_ids: Option<Vec<u64>>,
    pub attribute_line_ids: Option<Vec<u64>>,

    // Metadata
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductParams {
    pub name: Option<String>,
    pub categ_id: Option<u64>,
    pub standard_price: Option<f64>,
    pub list_price: Option<f64>,
    pub description: Option<String>,
    pub sale_ok: Option<bool>,
    pub purchase_ok: Option<bool>,
    pub available_in_pos: Option<bool>,
    pub active: Option<bool>,
    pub is_published: Option<bool>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductPricingParams {
    pub standard_price: Option<f64>,
    pub list_price: Option<f64>,
    pub currency_id: Option<u64>,
    /// standard | average | fifo | lifo
    pub cost_method: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductInventoryDataParams {
    pub qty_available: Option<f64>,
    pub virtual_available: Option<f64>,
    pub incoming_qty: Option<f64>,
    pub outgoing_qty: Option<f64>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProductVariantParams {
    pub name: String,
    pub attribute_value_ids: Vec<u64>,
    pub standard_price: f64,
    pub lst_price: f64,
    pub default_code: Option<String>,
    pub barcode: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductVariantParams {
    pub name: Option<String>,
    pub standard_price: Option<f64>,
    pub lst_price: Option<f64>,
    pub default_code: Option<String>,
    pub barcode: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProductSupplierInfoParams {
    pub partner_id: u64,
    pub product_tmpl_id: Option<u64>,
    pub product_id: Option<u64>,
    pub min_qty: f64,
    pub price: f64,
    pub currency_id: u64,
    pub delay: i32,
    pub sequence: i32,
    pub product_name: Option<String>,
    pub product_code: Option<String>,
    pub date_start: Option<Timestamp>,
    pub date_end: Option<Timestamp>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductSupplierInfoParams {
    pub min_qty: Option<f64>,
    pub price: Option<f64>,
    pub delay: Option<i32>,
    pub date_start: Option<Timestamp>,
    pub date_end: Option<Timestamp>,
    pub is_active: Option<bool>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProductPackagingParams {
    pub name: String,
    pub qty: f64,
    pub uom_id: u64,
    pub barcode: Option<String>,
    pub length: f64,
    pub width: f64,
    pub height: f64,
    pub weight: f64,
    pub max_weight: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProductPackagingParams {
    pub name: Option<String>,
    pub qty: Option<f64>,
    pub barcode: Option<String>,
    pub length: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub weight: Option<f64>,
    pub max_weight: Option<f64>,
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: PRODUCT
// ══════════════════════════════════════════════════════════════════════════════

/// Organization-wide SKU reservations shared by catalog creates, edits, and imports.
pub(crate) struct CatalogSkus(HashSet<String>);

impl CatalogSkus {
    pub(crate) fn load(
        ctx: &ReducerContext,
        organization_id: u64,
        edited_variant_id: Option<u64>,
    ) -> Self {
        let products = ctx
            .db
            .product()
            .product_by_org()
            .filter(&organization_id)
            .flat_map(|product| [product.code, product.default_code].into_iter().flatten());
        let variants = ctx
            .db
            .product_variant()
            .variant_by_org()
            .filter(&organization_id)
            .filter(|variant| Some(variant.id) != edited_variant_id)
            .filter_map(|variant| variant.default_code);
        Self(
            products
                .chain(variants)
                .map(|sku| sku.trim().to_uppercase())
                .collect(),
        )
    }

    pub(crate) fn claim(&mut self, sku: &str) -> Result<Option<String>, &'static str> {
        let sku = sku.trim();
        if sku.is_empty() {
            return Ok(None);
        }
        if !catalog_sku::usable(sku) {
            return Err("Provide a valid operational SKU. HIST- references are reserved for historical evidence");
        }
        if !self.0.insert(sku.to_uppercase()) {
            return Err("SKU already exists in this organization's product catalog");
        }
        Ok(Some(sku.into()))
    }
}

fn sale_unit(
    ctx: &ReducerContext,
    organization_id: u64,
    uom_id: u64,
) -> Result<String, &'static str> {
    let unit = ctx
        .db
        .uom()
        .id()
        .find(&uom_id)
        .filter(|u| u.organization_id == organization_id && u.is_active)
        .ok_or("Choose an active sale unit in this organization")?;
    let label = if unit.symbol.trim().is_empty() {
        unit.name
    } else {
        unit.symbol
    };
    Ok(label.trim().to_owned())
}

/// Use only the approved label and native sale unit. A conflicting candidate is
/// an import error, never a request to silently append a sequence number.
pub(crate) fn creation_code(
    ctx: &ReducerContext,
    organization_id: u64,
    uom_id: u64,
    name: &str,
    variant: Option<&str>,
    supplied: Option<&str>,
) -> Result<String, &'static str> {
    if let Some(value) = supplied.filter(|s| !s.trim().is_empty()) {
        return Ok(value.to_string());
    }
    let unit = sale_unit(ctx, organization_id, uom_id)?;
    catalog_sku::candidate(name, variant, &unit)
        .ok_or("Provide an operational product name and sale unit or an explicit SKU")
}

fn new_catalog_sku(
    ctx: &ReducerContext,
    organization_id: u64,
    edited_variant_id: Option<u64>,
    sku: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(sku) = sku.filter(|sku| !sku.trim().is_empty()) else {
        return Ok(None);
    };
    Ok(CatalogSkus::load(ctx, organization_id, edited_variant_id).claim(sku)?)
}

pub(crate) fn archived_template(parent: &Product) -> bool {
    !catalog_sku::usable(&parent.name)
        || [
            parent.code.as_deref(),
            parent.default_code.as_deref(),
            parent.barcode.as_deref(),
        ]
        .into_iter()
        .flatten()
        .filter(|v| !v.trim().is_empty())
        .any(|v| !catalog_sku::usable(v))
}

/// Private reviewed command. `replay_only` probes the native receipt under
/// the same actor for recovery after a failed PostgreSQL receipt commit.
#[spacetimedb::reducer]
pub fn assign_import_sku(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    idempotency_key: String,
    review_json: String,
) -> Result<(), String> {
    use crate::accounting::idempotency::{record_result, replayed_result};
    use crate::workflow::authorization::require_workflow_company_access;
    use sha2::{Digest, Sha256};

    const ACTION: &str = "assign_import_sku";
    const STALE: &str = "sku_review_stale";
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    if review_json.len() > 2048
        || idempotency_key.len() != 64
        || !idempotency_key.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(STALE.into());
    }
    let (review, replay_only): (Assignment, bool) =
        serde_json::from_str(&review_json).map_err(|_| STALE)?;
    let table = if review.variant_id.is_some() {
        "product_variant"
    } else {
        "product"
    };
    check_permission(ctx, organization_id, "product", "read")?;
    check_permission(ctx, organization_id, table, "write")?;
    let fingerprint = hex::encode(Sha256::digest(
        serde_json::to_vec(&(ctx.sender().to_string(), &review)).map_err(|_| STALE)?,
    ));
    if replayed_result(
        ctx,
        organization_id,
        company_id,
        ACTION,
        &idempotency_key,
        &fingerprint,
    )?
    .is_some()
    {
        return Ok(());
    }
    if replay_only {
        return Err("sku_receipt_missing".into());
    }
    let product_id = review.product_id.parse::<u64>().map_err(|_| STALE)?;
    let mut parent = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .filter(|p| p.organization_id == organization_id && p.active && !archived_template(p))
        .ok_or(STALE)?;
    ctx.db
        .product_category()
        .id()
        .find(&parent.categ_id)
        .filter(|c| {
            c.organization_id == organization_id
                && c.deleted_at.is_none()
                && c.company_id.is_none_or(|id| id == company_id)
        })
        .ok_or(STALE)?;
    let unit = sale_unit(ctx, organization_id, parent.uom_id)?;
    let blank = |value: &Option<String>| value.as_deref().is_none_or(|s| s.trim().is_empty());
    let variant = match &review.variant_id {
        Some(id) => {
            let id = id.parse::<u64>().map_err(|_| STALE)?;
            Some(
                ctx.db
                    .product_variant()
                    .id()
                    .find(&id)
                    .filter(|v| {
                        v.organization_id == organization_id
                            && v.product_tmpl_id == product_id
                            && v.is_active
                            && blank(&v.default_code)
                            && (blank(&v.barcode)
                                || v.barcode.as_deref().is_some_and(catalog_sku::usable))
                    })
                    .ok_or(STALE)?,
            )
        }
        None if blank(&parent.code) && blank(&parent.default_code) => None,
        None => return Err(STALE.into()),
    };
    let mut codes = CatalogSkus::load(ctx, organization_id, None);
    let identity = catalog_sku::Identity {
        organization: organization_id,
        company: company_id,
        product: parent.id,
        name: parent.name.trim(),
        barcode: parent
            .barcode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        category: parent.categ_id,
        uom: parent.uom_id,
        unit: &unit,
        variant: variant.as_ref().map(|v| {
            (
                v.id,
                v.name.trim(),
                v.barcode
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            )
        }),
    };
    if identity.propose(|key| codes.0.contains(key)).as_ref() != Some(&review) {
        return Err(STALE.into());
    }
    let code = codes.claim(&review.sku)?.ok_or(STALE)?;
    let (id, before, after, row) = if let Some(mut item) = variant {
        let id = item.id;
        let before = variant_edit_snapshot(&item).to_string();
        item.default_code = Some(code);
        let after = variant_edit_snapshot(&item).to_string();
        let row =
            RowChange::upsert_stdb_row("product_variant", serde_json::json!({"id":id}), &item)?;
        ctx.db.product_variant().id().update(item);
        (id, before, after, row)
    } else {
        let before = native_row_snapshot(&parent)?;
        parent.code = Some(code.clone());
        parent.default_code = Some(code);
        parent.write_uid = ctx.sender();
        parent.write_date = ctx.timestamp;
        let after = native_row_snapshot(&parent)?;
        let row =
            RowChange::upsert_stdb_row("product", serde_json::json!({"id":product_id}), &parent)?;
        ctx.db.product().id().update(parent);
        (product_id, before, after, row)
    };
    let mut changes = capture_private_business_audit(
        ctx,
        organization_id,
        ACTION,
        AuditLogParams {
            company_id: None,
            table_name: table,
            record_id: id,
            action: "UPDATE",
            old_values: Some(before),
            new_values: Some(after),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    changes.insert(0, row);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.assign_import_sku".into(),
            correlation_id: format!("import-sku:{company_id}:{idempotency_key}"),
            changes,
        },
    )?;
    record_result(
        ctx,
        organization_id,
        company_id,
        ACTION,
        idempotency_key,
        fingerprint,
        table,
        id,
    );
    Ok(())
}

#[spacetimedb::reducer]
pub fn create_product(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateProductParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "product", "create")?;

    if params.name.is_empty() {
        return Err("Product name cannot be empty".to_string());
    }

    let category = ctx
        .db
        .product_category()
        .id()
        .find(&params.categ_id)
        .ok_or("Category not found")?;

    if category.deleted_at.is_some() || category.organization_id != organization_id {
        return Err("Choose an active category in this organization".to_string());
    }
    let code = creation_code(
        ctx,
        organization_id,
        params.uom_id,
        &params.name,
        None,
        params.default_code.as_deref(),
    )?;
    let sku = new_catalog_sku(ctx, organization_id, None, Some(&code))?;

    let product = ctx.db.product().insert(Product {
        id: 0,
        organization_id,
        name: params.name.clone(),
        display_name: params.display_name.or(Some(params.name.clone())),
        code: sku.clone(),
        default_code: sku,
        barcode: params.barcode.clone(),
        categ_id: params.categ_id,
        type_: params.type_.clone(),
        uom_id: params.uom_id,
        uom_po_id: params.uom_po_id,
        description: params.description,
        description_purchase: params.description_purchase,
        description_sale: params.description_sale,
        cost_method: params.cost_method.unwrap_or_else(|| "standard".to_string()),
        valuation: params
            .valuation
            .unwrap_or_else(|| "manual_periodic".to_string()),
        standard_price: params.standard_price,
        volume: params.volume.unwrap_or(0.0),
        weight: params.weight.unwrap_or(0.0),
        sale_ok: params.sale_ok.unwrap_or(true),
        purchase_ok: params.purchase_ok.unwrap_or(true),
        can_be_expensed: params.can_be_expensed.unwrap_or(false),
        available_in_pos: params.available_in_pos.unwrap_or(false),
        invoicing_policy: params
            .invoicing_policy
            .unwrap_or_else(|| "order".to_string()),
        expense_policy: params.expense_policy.unwrap_or_else(|| "no".to_string()),
        service_type: params.service_type,
        service_tracking: params.service_tracking,
        image_1920_url: params.image_1920_url,
        image_128_url: params.image_128_url,
        color: params.color,
        priority: params.priority.unwrap_or_else(|| "normal".to_string()),
        is_published: params.is_published.unwrap_or(false),
        active: true,
        responsible_id: params.responsible_id,
        seller_ids: vec![], // populated via create_product_supplier_info
        variant_count: 0,
        variant_attribute_ids: params.variant_attribute_ids.unwrap_or_default(),
        attribute_line_ids: params.attribute_line_ids.unwrap_or_default(),
        value_extra_price_ids: vec![], // populated via attribute value pricing reducers
        product_variant_count: 0,
        product_variant_ids: vec![], // populated via create_product_variant
        currency_id: params.currency_id,
        public_price: params.list_price,
        list_price: params.list_price,
        lst_price: params.list_price,
        price: params.list_price,
        pricelist_id: params.pricelist_id,
        taxes_id: params.taxes_id.unwrap_or_default(),
        supplier_taxes_id: params.supplier_taxes_id.unwrap_or_default(),
        route_from_categ_ids: params.route_from_categ_ids.unwrap_or_default(),
        route_ids: params.route_ids.unwrap_or_default(),
        tracking: params.tracking.unwrap_or_else(|| "none".to_string()),
        description_picking: params.description_picking,
        description_pickingout: params.description_pickingout,
        description_pickingin: params.description_pickingin,
        qty_available: 0.0,
        virtual_available: 0.0,
        incoming_qty: 0.0,
        outgoing_qty: 0.0,
        location_id: params.location_id,
        warehouse_id: params.warehouse_id,
        has_configurable_attributes: params.has_configurable_attributes.unwrap_or(false),
        property_account_income_id: params.property_account_income_id,
        property_account_expense_id: params.property_account_expense_id,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_product",
        AuditLogParams {
            company_id: None,
            table_name: "product",
            record_id: product.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": params.name,
                    "categ_id": params.categ_id,
                    "type": params.type_,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "categ_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    params: UpdateProductParams,
) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;

    if product.organization_id != organization_id {
        return Err("Product belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product", "write")?;

    let new_name = params.name.clone().unwrap_or_else(|| product.name.clone());
    let new_list_price = params.list_price.unwrap_or(product.list_price);

    let resolved_categ_id = if let Some(cid) = params.categ_id {
        let category = ctx
            .db
            .product_category()
            .id()
            .find(&cid)
            .ok_or("Category not found")?;
        if category.deleted_at.is_some() {
            return Err("Category is deleted".to_string());
        }
        cid
    } else {
        product.categ_id
    };

    let history_before = native_row_snapshot(&product)?;
    ctx.db.product().id().update(Product {
        name: new_name.clone(),
        display_name: Some(new_name),
        categ_id: resolved_categ_id,
        standard_price: params.standard_price.unwrap_or(product.standard_price),
        list_price: new_list_price,
        lst_price: new_list_price,
        price: new_list_price,
        public_price: new_list_price,
        description: params.description.or(product.description),
        sale_ok: params.sale_ok.unwrap_or(product.sale_ok),
        purchase_ok: params.purchase_ok.unwrap_or(product.purchase_ok),
        available_in_pos: params.available_in_pos.unwrap_or(product.available_in_pos),
        active: params.active.unwrap_or(product.active),
        is_published: params.is_published.unwrap_or(product.is_published),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..product
    });

    let history_after = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product missing after update")?;
    write_private_business_audit(
        ctx,
        organization_id,
        "update_product",
        AuditLogParams {
            company_id: None,
            table_name: "product",
            record_id: product_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product_pricing(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    params: UpdateProductPricingParams,
) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;

    if product.organization_id != organization_id {
        return Err("Product belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product", "write")?;

    let new_list_price = params.list_price.unwrap_or(product.list_price);
    let new_cost_method = if let Some(ref m) = params.cost_method {
        let normalized = crate::inventory::costing::normalize_cost_method(m);
        if !matches!(
            normalized.as_str(),
            "standard" | "average" | "fifo" | "lifo"
        ) {
            return Err(format!(
                "Invalid cost_method '{}'; expected standard|average|fifo|lifo",
                m
            ));
        }
        normalized
    } else {
        product.cost_method.clone()
    };

    let history_before = native_row_snapshot(&product)?;
    ctx.db.product().id().update(Product {
        standard_price: params.standard_price.unwrap_or(product.standard_price),
        list_price: new_list_price,
        lst_price: new_list_price,
        price: new_list_price,
        public_price: new_list_price,
        currency_id: params.currency_id.unwrap_or(product.currency_id),
        cost_method: new_cost_method.clone(),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..product
    });

    let history_after = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product missing after update")?;
    write_private_business_audit(
        ctx,
        organization_id,
        "update_product_pricing",
        AuditLogParams {
            company_id: None,
            table_name: "product",
            record_id: product_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product_inventory_data(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    params: UpdateProductInventoryDataParams,
) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;

    if product.organization_id != organization_id {
        return Err("Product belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product", "write")?;

    let history_before = native_row_snapshot(&product)?;
    ctx.db.product().id().update(Product {
        qty_available: params.qty_available.unwrap_or(product.qty_available),
        virtual_available: params
            .virtual_available
            .unwrap_or(product.virtual_available),
        incoming_qty: params.incoming_qty.unwrap_or(product.incoming_qty),
        outgoing_qty: params.outgoing_qty.unwrap_or(product.outgoing_qty),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..product
    });

    let history_after = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product missing after update")?;
    write_private_business_audit(
        ctx,
        organization_id,
        "update_product_inventory_data",
        AuditLogParams {
            company_id: None,
            table_name: "product",
            record_id: product_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn delete_product(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;

    if product.organization_id != organization_id {
        return Err("Product belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product", "delete")?;

    let product_name = product.name.clone();

    ctx.db.product().id().update(Product {
        active: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..product
    });

    write_business_audit(
        ctx,
        organization_id,
        "delete_product",
        AuditLogParams {
            company_id: None,
            table_name: "product",
            record_id: product_id,
            action: "DELETE",
            old_values: Some(serde_json::json!({ "name": product_name }).to_string()),
            new_values: None,
            changed_fields: vec!["active".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: PRODUCT VARIANT
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::reducer]
pub fn create_product_variant(
    ctx: &ReducerContext,
    organization_id: u64,
    product_tmpl_id: u64,
    params: CreateProductVariantParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "product_variant", "create")?;

    if params.name.is_empty() {
        return Err("Variant name cannot be empty".to_string());
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&product_tmpl_id)
        .ok_or("Product template not found")?;
    if product.organization_id != organization_id {
        return Err("Product template does not belong to this organization".to_string());
    }

    if params
        .default_code
        .as_deref()
        .is_none_or(|v| v.trim().is_empty())
        && (!product.active || archived_template(&product))
    {
        return Err("Choose an active operational template".into());
    }
    let code = creation_code(
        ctx,
        organization_id,
        product.uom_id,
        &product.name,
        Some(&params.name),
        params.default_code.as_deref(),
    )?;
    let sku = new_catalog_sku(ctx, organization_id, None, Some(&code))?;
    let variant = ctx.db.product_variant().insert(ProductVariant {
        id: 0,
        organization_id,
        product_tmpl_id,
        name: params.name.clone(),
        display_name: Some(params.name.clone()),
        default_code: sku,
        barcode: params.barcode,
        combination_indices: None,
        is_product_variant: true,
        attribute_value_ids: params.attribute_value_ids,
        volume: 0.0,
        weight: 0.0,
        standard_price: params.standard_price,
        lst_price: params.lst_price,
        price: params.lst_price,
        price_extra: 0.0,
        qty_available: 0.0,
        virtual_available: 0.0,
        incoming_qty: 0.0,
        outgoing_qty: 0.0,
        orderpoint_ids: vec![], // populated via reorder rule reducers
        nbr_reordering_rules: 0,
        reordering_min_qty: 0.0,
        reordering_max_qty: 0.0,
        product_template_attribute_value_ids: vec![], // populated via attribute line reducers
        combination_indices_dict: None,
        is_active: true,
        metadata: None,
    });

    // Maintain the denormalised product_variant_ids / variant_count on the template
    let template = ctx.db.product().id().find(&product_tmpl_id);
    if let Some(mut p) = template {
        p.product_variant_ids.push(variant.id);
        p.variant_count += 1;
        ctx.db.product().id().update(p);
    }

    write_business_audit(
        ctx,
        organization_id,
        "create_product_variant",
        AuditLogParams {
            company_id: None,
            table_name: "product_variant",
            record_id: variant.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": params.name,
                    "product_tmpl_id": product_tmpl_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product_variant(
    ctx: &ReducerContext,
    organization_id: u64,
    variant_id: u64,
    params: UpdateProductVariantParams,
) -> Result<(), String> {
    let variant = ctx
        .db
        .product_variant()
        .id()
        .find(&variant_id)
        .ok_or("Variant not found")?;

    if variant.organization_id != organization_id {
        return Err("Variant belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product_variant", "write")?;

    let sku = match params.default_code.as_deref() {
        Some(sku) if variant.default_code.as_deref() != Some(sku) => {
            new_catalog_sku(ctx, organization_id, Some(variant_id), Some(sku))?
        }
        _ => variant.default_code.clone(),
    };
    let (name, display_name) = match params.name {
        Some(name) => (name.clone(), Some(name)),
        None => (variant.name.clone(), variant.display_name.clone()),
    };
    let new_lst_price = params.lst_price.unwrap_or(variant.lst_price);
    let before = variant_edit_snapshot(&variant);
    let updated = ProductVariant {
        name,
        display_name,
        standard_price: params.standard_price.unwrap_or(variant.standard_price),
        lst_price: new_lst_price,
        price: params.lst_price.unwrap_or(variant.price),
        default_code: sku,
        barcode: params.barcode.or(variant.barcode),
        is_active: params.is_active.unwrap_or(variant.is_active),
        ..variant
    };
    let after = variant_edit_snapshot(&updated);
    let changed_fields: Vec<String> = before
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(field, value)| after.get(*field) != Some(*value))
        .map(|(field, _)| field.clone())
        .collect();
    if changed_fields.is_empty() {
        return Ok(());
    }

    let mut changes = capture_private_business_audit(
        ctx,
        organization_id,
        "update_product_variant",
        AuditLogParams {
            company_id: None,
            table_name: "product_variant",
            record_id: variant_id,
            action: "UPDATE",
            old_values: Some(before.to_string()),
            new_values: Some(after.to_string()),
            changed_fields,
            metadata: None,
        },
    )?;
    let history_id = changes
        .iter()
        .find(|change| change.table_name == "organization_business_change")
        .and_then(|change| change.row_identity.get("id"))
        .ok_or("product variant history identity missing")?;
    let correlation_id = format!("organization-business-change:{history_id}");
    changes.insert(
        0,
        RowChange::upsert_stdb_row(
            "product_variant",
            serde_json::json!({ "id": variant_id }),
            &updated,
        )?,
    );
    ctx.db.product_variant().id().update(updated);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.update_product_variant".into(),
            correlation_id,
            changes,
        },
    )?;
    Ok(())
}

fn variant_edit_snapshot(variant: &ProductVariant) -> serde_json::Value {
    serde_json::json!({
        "name": variant.name,
        "display_name": variant.display_name,
        "standard_price": variant.standard_price,
        "lst_price": variant.lst_price,
        "price": variant.price,
        "default_code": variant.default_code,
        "barcode": variant.barcode,
        "is_active": variant.is_active,
    })
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: PRODUCT SUPPLIER INFO
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::reducer]
pub fn create_product_supplier_info(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateProductSupplierInfoParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "product_supplier_info", "create")?;

    require_active_partner_in_org(ctx, organization_id, params.partner_id)?;
    for product_id in [params.product_tmpl_id, params.product_id]
        .into_iter()
        .flatten()
    {
        require_product_in_org(ctx, organization_id, product_id)?;
    }
    require_active_currency_for_organization(ctx, organization_id, params.currency_id)?;

    let supplier_info = ctx.db.product_supplier_info().insert(ProductSupplierInfo {
        id: 0,
        organization_id,
        product_tmpl_id: params.product_tmpl_id,
        product_id: params.product_id,
        partner_id: params.partner_id,
        product_name: params.product_name,
        product_code: params.product_code,
        sequence: params.sequence,
        min_qty: params.min_qty,
        price: params.price,
        currency_id: params.currency_id,
        company_id: None,
        date_start: params.date_start,
        date_end: params.date_end,
        delay: params.delay,
        is_active: true,
        metadata: None,
    });

    // Maintain the denormalised seller_ids list on the product template
    if let Some(ptid) = params.product_tmpl_id {
        let template = ctx.db.product().id().find(&ptid);
        if let Some(mut p) = template {
            p.seller_ids.push(supplier_info.id);
            ctx.db.product().id().update(p);
        }
    }

    write_business_audit(
        ctx,
        organization_id,
        "create_product_supplier_info",
        AuditLogParams {
            company_id: None,
            table_name: "product_supplier_info",
            record_id: supplier_info.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "partner_id": params.partner_id,
                    "price": params.price,
                })
                .to_string(),
            ),
            changed_fields: vec!["partner_id".to_string(), "price".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product_supplier_info(
    ctx: &ReducerContext,
    organization_id: u64,
    supplier_info_id: u64,
    params: UpdateProductSupplierInfoParams,
) -> Result<(), String> {
    let supplier_info = ctx
        .db
        .product_supplier_info()
        .id()
        .find(&supplier_info_id)
        .ok_or("Supplier info not found")?;

    if supplier_info.organization_id != organization_id {
        return Err("Supplier info belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product_supplier_info", "write")?;

    let history = |source: &ProductSupplierInfo| {
        history_fields!(source, price, min_qty, delay, date_start, date_end, is_active)
    };
    let history_before = history(&supplier_info);
    let saved = ctx
        .db
        .product_supplier_info()
        .id()
        .update(ProductSupplierInfo {
            min_qty: params.min_qty.unwrap_or(supplier_info.min_qty),
            price: params.price.unwrap_or(supplier_info.price),
            delay: params.delay.unwrap_or(supplier_info.delay),
            date_start: params.date_start.or(supplier_info.date_start),
            date_end: params.date_end.or(supplier_info.date_end),
            is_active: params.is_active.unwrap_or(supplier_info.is_active),
            ..supplier_info
        });

    write_business_audit(
        ctx,
        organization_id,
        "update_product_supplier_info",
        AuditLogParams {
            company_id: saved.company_id,
            table_name: "product_supplier_info",
            record_id: supplier_info_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "supplier_info_id": supplier_info_id }).to_string(),
            ),
            changed_fields: vec![
                "min_qty".to_string(),
                "price".to_string(),
                "delay".to_string(),
            ],
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: PRODUCT PACKAGING
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::reducer]
pub fn create_product_packaging(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    params: CreateProductPackagingParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "product_packaging", "create")?;

    if params.name.is_empty() {
        return Err("Packaging name cannot be empty".to_string());
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;
    if product.organization_id != organization_id {
        return Err("Product does not belong to this organization".to_string());
    }

    let volume = params.length * params.width * params.height;

    let packaging = ctx.db.product_packaging().insert(ProductPackaging {
        id: 0,
        organization_id,
        name: params.name.clone(),
        sequence: 10,
        product_id,
        qty: params.qty,
        uom_id: params.uom_id,
        barcode: params.barcode,
        company_id: None,
        sales: true,
        purchase: true,
        route_ids: vec![], // populated via route assignment reducers
        length: params.length,
        width: params.width,
        height: params.height,
        weight: params.weight,
        max_weight: params.max_weight,
        volume,
        metadata: None,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_product_packaging",
        AuditLogParams {
            company_id: None,
            table_name: "product_packaging",
            record_id: packaging.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": params.name,
                    "product_id": product_id,
                    "qty": params.qty,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "product_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_product_packaging(
    ctx: &ReducerContext,
    organization_id: u64,
    packaging_id: u64,
    params: UpdateProductPackagingParams,
) -> Result<(), String> {
    let packaging = ctx
        .db
        .product_packaging()
        .id()
        .find(&packaging_id)
        .ok_or("Packaging not found")?;

    if packaging.organization_id != organization_id {
        return Err("Packaging belongs to a different organization".to_string());
    }

    check_permission(ctx, organization_id, "product_packaging", "write")?;

    let new_length = params.length.unwrap_or(packaging.length);
    let new_width = params.width.unwrap_or(packaging.width);
    let new_height = params.height.unwrap_or(packaging.height);
    let volume = new_length * new_width * new_height;

    ctx.db.product_packaging().id().update(ProductPackaging {
        name: params.name.unwrap_or_else(|| packaging.name.clone()),
        qty: params.qty.unwrap_or(packaging.qty),
        barcode: params.barcode.or(packaging.barcode),
        length: new_length,
        width: new_width,
        height: new_height,
        weight: params.weight.unwrap_or(packaging.weight),
        max_weight: params.max_weight.unwrap_or(packaging.max_weight),
        volume,
        ..packaging
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_product_packaging",
        AuditLogParams {
            company_id: None,
            table_name: "product_packaging",
            record_id: packaging_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "packaging_id": packaging_id }).to_string()),
            changed_fields: vec![
                "name".to_string(),
                "qty".to_string(),
                "length".to_string(),
                "width".to_string(),
                "height".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}
