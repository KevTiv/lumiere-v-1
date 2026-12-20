use crate::accounting::payment_terms::account_payment_term;
use crate::accounting::tax_management::account_tax;
use crate::core::organization::require_company_in_organization;
use crate::core::reference::require_active_currency_by_id;
use crate::crm::contacts::{contact, Contact};
use crate::helpers::calculate_tax;
use crate::hr::employees::hr_department;
use crate::inventory::product::{product, product_supplier_info, product_variant, Product};
use crate::inventory::tracking::stock_production_lot;
use crate::manufacturing::relations::{require_uom_compatible, require_uom_in_org};
use crate::sales::oms_extensions::{account_fiscal_position, account_incoterm};
use crate::types::{TaxAmountType, TaxTypeUse};
use spacetimedb::{ReducerContext, Table};

use super::receipts::{
    compute_line_match_state, DEFAULT_PRICE_MATCH_TOLERANCE, DEFAULT_QTY_MATCH_TOLERANCE,
};
use super::tables::{
    purchase_order, purchase_order_line, purchase_requisition, purchase_requisition_line,
    PurchaseOrder, PurchaseOrderLine, PurchaseRequisition, PurchaseRequisitionLine,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

pub(super) fn validate_order_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<PurchaseOrder, String> {
    let order = load_order_in_organization(ctx, organization_id, order_id)?;
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        order.company_id,
        ctx.sender(),
    )?;
    Ok(order)
}

/// Load an order through its tenant-owned parent without applying interactive
/// company membership. Crate-internal service paths use this only after their
/// own narrow authorization and relation checks have established company
/// scope; user-facing reducers must continue to use
/// `validate_order_in_organization`.
pub(super) fn load_order_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<PurchaseOrder, String> {
    let order = ctx
        .db
        .purchase_order()
        .id()
        .find(&order_id)
        .ok_or("Purchase order not found")?;

    if order.organization_id != organization_id {
        return Err("Purchase order does not belong to this organization".to_string());
    }
    Ok(order)
}

/// Load a requisition through its tenant-owned parent scope.  Lifecycle reducers
/// deliberately take no caller company argument: the stored company is the
/// authoritative audit and mutation scope.
pub(super) fn require_requisition_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    requisition_id: u64,
) -> Result<PurchaseRequisition, String> {
    let requisition = ctx
        .db
        .purchase_requisition()
        .id()
        .find(&requisition_id)
        .ok_or("Purchase requisition not found")?;
    if requisition.organization_id != organization_id {
        return Err("Purchase requisition does not belong to this organization".to_string());
    }
    require_company_in_organization(ctx, organization_id, requisition.company_id)?;
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        requisition.company_id,
        ctx.sender(),
    )?;
    Ok(requisition)
}

fn require_vendor_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    partner_id: u64,
) -> Result<Contact, String> {
    let vendor = ctx
        .db
        .contact()
        .id()
        .find(&partner_id)
        .ok_or("Vendor contact not found")?;
    if vendor.organization_id != organization_id {
        return Err("Vendor does not belong to this organization".to_string());
    }
    if !vendor.is_vendor {
        return Err("Partner is not a vendor".to_string());
    }
    Ok(vendor)
}

fn require_vendor_for_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    partner_id: u64,
) -> Result<Contact, String> {
    let vendor = require_vendor_in_organization(ctx, organization_id, partner_id)?;
    if vendor.deleted_at.is_some() || vendor.merge_target_id.is_some() {
        return Err("Vendor is deleted or merged".to_string());
    }
    if let Some(vendor_company_id) = vendor.company_id {
        if vendor_company_id != company_id {
            return Err("Vendor does not belong to this company".to_string());
        }
    }
    Ok(vendor)
}

pub(super) fn require_product_and_uom_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    uom_id: u64,
) -> Result<Product, String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product not found")?;
    if product.organization_id != organization_id {
        return Err("Product does not belong to this organization".to_string());
    }
    if !product.active || !product.purchase_ok {
        return Err("Product is inactive or not purchasable".to_string());
    }
    let product_uom = require_uom_in_org(ctx, organization_id, product.uom_id, "Product")?;
    let requested_uom = require_uom_in_org(ctx, organization_id, uom_id, "Purchase")?;
    require_uom_compatible(&product_uom, &requested_uom, "Purchase product")?;
    Ok(product)
}

pub(super) fn require_purchase_taxes(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    tax_ids: &[u64],
) -> Result<(), String> {
    let mut seen = std::collections::HashSet::with_capacity(tax_ids.len());
    for tax_id in tax_ids {
        if !seen.insert(*tax_id) {
            return Err("Duplicate purchase tax relation".to_string());
        }
        let tax = ctx
            .db
            .account_tax()
            .id()
            .find(tax_id)
            .ok_or("Purchase tax not found")?;
        if tax.organization_id != organization_id || tax.company_id != company_id {
            return Err(
                "Purchase tax does not belong to this organization and company".to_string(),
            );
        }
        if !tax.active || !matches!(tax.type_tax_use, TaxTypeUse::Purchase | TaxTypeUse::None) {
            return Err("Purchase tax is inactive or incompatible".to_string());
        }
    }
    Ok(())
}

pub(super) fn purchase_line_amounts(
    ctx: &ReducerContext,
    tax_ids: &[u64],
    gross: f64,
) -> Result<(f64, f64, f64), String> {
    let taxes: Vec<_> = tax_ids
        .iter()
        .map(|tax_id| {
            ctx.db
                .account_tax()
                .id()
                .find(tax_id)
                .ok_or_else(|| "Purchase tax not found".to_string())
        })
        .collect::<Result<_, _>>()?;
    if taxes
        .iter()
        .all(|tax| tax.amount_type == TaxAmountType::Percent && tax.amount >= 0.0)
    {
        let rules: Vec<_> = taxes
            .iter()
            .map(|tax| crate::accounting::bill_economics::PercentageTax {
                id: tax.id,
                rate: tax.amount,
                included: tax.price_include,
            })
            .collect();
        let economics = crate::accounting::bill_economics::percentage_tax_amounts(gross, &rules)?;
        return Ok((
            economics.subtotal,
            economics.taxes.values().sum(),
            economics.total,
        ));
    }
    let tax = calculate_tax(ctx, tax_ids, gross);
    Ok((gross, tax, gross + tax))
}

pub(super) fn require_product_variant_for_product(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    product_variant_id: Option<u64>,
) -> Result<(), String> {
    let Some(product_variant_id) = product_variant_id else {
        return Ok(());
    };
    let variant = ctx
        .db
        .product_variant()
        .id()
        .find(&product_variant_id)
        .ok_or("Product variant not found")?;
    if variant.organization_id != organization_id || !variant.is_active {
        return Err("Product variant is inactive or outside this organization".to_string());
    }
    if variant.product_tmpl_id != product_id {
        return Err("Product variant does not belong to the supplied product".to_string());
    }
    Ok(())
}

pub(super) fn require_lot_for_product_and_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    lot_id: Option<u64>,
) -> Result<(), String> {
    let Some(lot_id) = lot_id else {
        return Ok(());
    };
    let lot = ctx
        .db
        .stock_production_lot()
        .id()
        .find(&lot_id)
        .ok_or("Production lot not found")?;
    if lot.organization_id != organization_id
        || lot.company_id != company_id
        || lot.product_id != product_id
    {
        return Err(
            "Production lot does not match this organization, company, and product".to_string(),
        );
    }
    if lot.is_locked || lot.is_scrap {
        return Err("Production lot is locked or scrapped".to_string());
    }
    Ok(())
}

pub(super) fn require_purchase_order_header_relations(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    partner_id: u64,
    currency_id: u64,
    payment_term_id: Option<u64>,
    fiscal_position_id: Option<u64>,
    incoterm_id: Option<u64>,
) -> Result<(), String> {
    require_vendor_for_company(ctx, organization_id, company_id, partner_id)?;
    require_active_currency_by_id(ctx, currency_id)?;
    if let Some(payment_term_id) = payment_term_id {
        let term = ctx
            .db
            .account_payment_term()
            .id()
            .find(&payment_term_id)
            .ok_or("Payment term not found")?;
        if term.organization_id != organization_id || !term.is_active {
            return Err("Payment term is inactive or outside this organization".to_string());
        }
    }
    if let Some(fiscal_position_id) = fiscal_position_id {
        let position = ctx
            .db
            .account_fiscal_position()
            .id()
            .find(&fiscal_position_id)
            .ok_or("Fiscal position not found")?;
        if position.organization_id != organization_id
            || !position.is_active
            || position.company_id.is_some_and(|id| id != company_id)
        {
            return Err(
                "Fiscal position is inactive or incompatible with this company".to_string(),
            );
        }
    }
    if let Some(incoterm_id) = incoterm_id {
        let incoterm = ctx
            .db
            .account_incoterm()
            .id()
            .find(&incoterm_id)
            .ok_or("Incoterm not found")?;
        if incoterm.organization_id != organization_id || !incoterm.is_active {
            return Err("Incoterm is inactive or outside this organization".to_string());
        }
    }
    Ok(())
}

pub(super) fn require_line_matches_order(
    line: &PurchaseOrderLine,
    order: &PurchaseOrder,
) -> Result<(), String> {
    if line.organization_id != order.organization_id || line.company_id != order.company_id {
        return Err("Purchase order line tenant scope does not match its parent order".to_string());
    }
    if line.partner_id != order.partner_id || line.currency_id != order.currency_id {
        return Err(
            "Purchase order line business scope does not match its parent order".to_string(),
        );
    }
    Ok(())
}

pub(super) fn require_requisition_relations(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    department_id: Option<u64>,
    vendor_id: Option<u64>,
) -> Result<(), String> {
    if let Some(department_id) = department_id {
        let department = ctx
            .db
            .hr_department()
            .id()
            .find(&department_id)
            .ok_or("Department not found")?;
        if department.organization_id != organization_id
            || department.company_id != company_id
            || !department.is_active
        {
            return Err(
                "Department is inactive or does not belong to this organization and company"
                    .to_string(),
            );
        }
    }
    if let Some(vendor_id) = vendor_id {
        require_vendor_for_company(ctx, organization_id, company_id, vendor_id)?;
    }
    Ok(())
}

/// Effective qty match tolerance for a PO (`match_qty_tolerance` or default).
pub fn qty_match_tolerance_for_order(order: &PurchaseOrder) -> f64 {
    order
        .match_qty_tolerance
        .filter(|t| *t >= 0.0)
        .unwrap_or(DEFAULT_QTY_MATCH_TOLERANCE)
}

/// Effective price match tolerance for a PO (`match_price_tolerance` or default).
pub fn price_match_tolerance_for_order(order: &PurchaseOrder) -> f64 {
    order
        .match_price_tolerance
        .filter(|t| *t >= 0.0)
        .unwrap_or(DEFAULT_PRICE_MATCH_TOLERANCE)
}

pub(super) fn merge_match_state_metadata(
    existing: &Option<String>,
    match_state: &str,
) -> Option<String> {
    let mut metadata = existing
        .as_ref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|parsed| parsed.as_object().cloned())
        .unwrap_or_default();
    metadata.insert(
        "match_state".to_string(),
        serde_json::Value::String(match_state.to_string()),
    );
    Some(serde_json::Value::Object(metadata).to_string())
}

pub(super) fn requisition_lines(
    ctx: &ReducerContext,
    requisition_id: u64,
) -> Vec<PurchaseRequisitionLine> {
    ctx.db
        .purchase_requisition_line()
        .purchase_requisition_line_by_req()
        .filter(&requisition_id)
        .collect()
}

/// Resolve unit price for convert: preferred vendor supplier info, else product standard/list, else 0.
pub(super) fn resolve_requisition_line_price(
    ctx: &ReducerContext,
    organization_id: u64,
    vendor_id: u64,
    product_id: u64,
) -> f64 {
    use crate::inventory::product::product_supplier_info;

    if let Some(info) = ctx.db.product_supplier_info().iter().find(|s| {
        s.organization_id == organization_id
            && s.partner_id == vendor_id
            && s.is_active
            && (s.product_id == Some(product_id) || s.product_tmpl_id == Some(product_id))
    }) {
        return info.price;
    }
    ctx.db
        .product()
        .id()
        .find(&product_id)
        .map(|p| {
            if p.standard_price > 0.0 {
                p.standard_price
            } else {
                p.list_price
            }
        })
        .unwrap_or(0.0)
}

/// Persist column + `metadata.match_state` from [`compute_line_match_state`] using the PO tolerance.
pub fn persist_line_match_state(
    ctx: &ReducerContext,
    order: &PurchaseOrder,
    mut line: PurchaseOrderLine,
) {
    let tolerance = qty_match_tolerance_for_order(order);
    let match_state = compute_line_match_state(&line, tolerance);
    line.match_state = match_state.clone();
    line.metadata = merge_match_state_metadata(&line.metadata, &match_state);
    line.write_uid = ctx.sender();
    line.write_date = ctx.timestamp;
    ctx.db.purchase_order_line().id().update(line);
}

/// Snapshots PO→company FX at confirm (fail closed if rate missing for multi-currency).
pub(super) fn confirm_po_exchange_rate_snapshot(
    ctx: &ReducerContext,
    organization_id: u64,
    order: &PurchaseOrder,
) -> Result<(f64, String, String), String> {
    use crate::core::organization::company;
    use crate::core::reference::{require_currency_by_id, resolve_currency_rate_as_of};

    let company_row = ctx
        .db
        .company()
        .id()
        .find(&order.company_id)
        .ok_or("Company not found for purchase order")?;
    let from = require_currency_by_id(ctx, order.currency_id)?.code;
    let to = require_currency_by_id(ctx, company_row.currency_id)?.code;
    if order.currency_id == company_row.currency_id {
        return Ok((1.0, from, to));
    }
    let rate = resolve_currency_rate_as_of(
        ctx,
        organization_id,
        order.company_id,
        order.currency_id,
        company_row.currency_id,
        ctx.timestamp,
    )?;
    Ok((rate, from, to))
}

/// Wave C encumbrance MVP: stamp commitment amount on PO metadata at confirm.
/// Does not mutate crossovered_budget / budget_post (actuals stay on journal post).
pub(super) fn merge_po_encumbrance_metadata(
    existing: &Option<String>,
    amount_total: f64,
) -> Option<String> {
    let mut metadata = existing
        .as_ref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|parsed| parsed.as_object().cloned())
        .unwrap_or_default();
    metadata.insert("encumbrance".to_string(), serde_json::json!(amount_total));
    metadata.insert(
        "encumbrance_note".to_string(),
        serde_json::Value::String(
            "PO commitment recorded in metadata only; budget actuals sync on journal post"
                .to_string(),
        ),
    );
    Some(serde_json::Value::Object(metadata).to_string())
}
