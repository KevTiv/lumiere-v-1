//! Read the same company records and pricing used by Sales. A pending
//! proposal cannot silently acquire new terms at approval time.
use super::{build_create_sale_order_params, AiActionDraft};
use crate::accounting::tax_management::account_tax;
use crate::crm::contacts::contact;
use crate::inventory::product::product;
use crate::inventory::warehouse::warehouse;
use crate::sales::pricelists::product_pricelist;
use crate::sales::sales_core::{quote_sale_line, validate_order_parties};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use spacetimedb::ReducerContext;

fn snapshot_hash(snapshot: &Value) -> String {
    format!("{:x}", Sha256::digest(snapshot.to_string().as_bytes()))
}

pub(super) fn bind(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    input: &Value,
    raw: &mut Option<String>,
) -> Result<(), String> {
    let mut metadata: Value = serde_json::from_str(raw.as_deref().ok_or("missing order review")?)
        .map_err(|_| "invalid order review")?;
    let terms = snapshot(ctx, org, company, input)?;
    // Preserve the request-side policy hash separately. Only the module
    // can bind the live prices and records used by the native Sales writer.
    metadata["policy_input_hash"] = metadata["source_snapshot_hash"].take();
    metadata["source_snapshot_hash"] = Value::String(snapshot_hash(&terms));
    metadata["sales_review"] = terms;
    *raw = Some(metadata.to_string());
    Ok(())
}

// These are the only commercial inputs the harness accepts. In particular,
// an empty tax list or a price of zero supplied by a caller is not a default.
pub(super) fn prepare(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    input: &Value,
) -> Result<super::CreateSaleOrderParams, String> {
    let fields = input.as_object().ok_or("expected sales order fields")?;
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "company_id"
                | "partner_id"
                | "partner_invoice_id"
                | "partner_shipping_id"
                | "pricelist_id"
                | "currency_id"
                | "warehouse_id"
                | "order_lines"
                | "origin"
                | "client_order_ref"
                | "note"
        )
    }) {
        return Err("unsupported quotation terms".into());
    }
    let raw = input["order_lines"]
        .as_array()
        .filter(|lines| !lines.is_empty())
        .ok_or("select at least one product, unit and quantity")?;
    let mut order = build_create_sale_order_params(company, input)?;
    let mut stock_only = true;
    for (line, requested) in order.order_lines.iter_mut().zip(raw) {
        let keys = requested.as_object().ok_or("expected quotation line")?;
        if keys
            .keys()
            .any(|key| !matches!(key.as_str(), "product_id" | "uom_id" | "quantity"))
            || !requested["quantity"]
                .as_f64()
                .is_some_and(|q| q.is_finite() && q > 0.0)
        {
            return Err("provide only product, sales unit and positive quantity. Sales determines prices and taxes".into());
        }
        let item = ctx
            .db
            .product()
            .id()
            .find(line.product_id)
            .filter(|item| {
                item.organization_id == org
                    && item.active
                    && item.sale_ok
                    && item.uom_id == line.uom_id
            })
            .ok_or("select a saleable product and its sales unit")?;
        stock_only &= item.type_ != "service";
        line.tax_ids = item.taxes_id;
    }
    // Derive the policy before review. No caller-supplied policy may bypass it.
    order.invoice_policy = Some(if stock_only { "delivery" } else { "order" }.into());
    Ok(order)
}

fn snapshot(ctx: &ReducerContext, org: u64, company: u64, input: &Value) -> Result<Value, String> {
    let order = prepare(ctx, org, company, input)?;
    validate_order_parties(ctx, org, company, &order)?;
    let mut contacts = Vec::new();
    for id in [
        order.partner_id,
        order.partner_invoice_id,
        order.partner_shipping_id,
    ] {
        let row = ctx
            .db
            .contact()
            .id()
            .find(id)
            .filter(|c| {
                c.deleted_at.is_none()
                    && c.company_id.is_none_or(|id| id == company)
                    && (id != order.partner_id || c.is_customer)
            })
            .ok_or("select current contacts for this company")?;
        contacts.push(json!({"id":id, "name":row.name, "revision":row.updated_at.to_micros_since_unix_epoch()}));
    }
    let prices = ctx
        .db
        .product_pricelist()
        .id()
        .find(order.pricelist_id)
        .filter(|r| r.is_active)
        .ok_or("select an active pricelist")?;
    let warehouse = ctx
        .db
        .warehouse()
        .id()
        .find(order.warehouse_id)
        .filter(|r| r.active && r.organization_id == org)
        .ok_or("select an active warehouse")?;
    let mut lines = Vec::new();
    let mut subtotal = 0.0;
    let mut taxes = 0.0;
    for line in &order.order_lines {
        let quote = quote_sale_line(ctx, org, order.pricelist_id, order.fiscal_position_id, line)?;
        let product = quote.product;
        if !quote.price_unit.is_finite() || quote.price_unit < 0.0 {
            return Err("invalid pricelist price".into());
        }
        for id in &quote.tax_ids {
            ctx.db
                .account_tax()
                .id()
                .find(id)
                .filter(|t| {
                    t.organization_id == org
                        && t.company_id == company
                        && t.active
                        && t.type_tax_use == crate::types::TaxTypeUse::Sale
                })
                .ok_or("invalid sales tax")?;
        }
        subtotal += quote.price_subtotal;
        taxes += quote.price_tax;
        lines.push(json!({"product_id":product.id,"name":product.name,
            "revision":product.write_date.to_micros_since_unix_epoch(),
            "quantity":line.quantity,"uom_id":line.uom_id,"price_unit":quote.price_unit,
            "subtotal":quote.price_subtotal,"tax":quote.price_tax,"tax_ids":quote.tax_ids}));
    }
    let total = subtotal + taxes;
    if !total.is_finite() {
        return Err("invalid quotation total".into());
    }
    Ok(json!({
        "organization_id": org, "company_id": company, "contacts": contacts,
        "pricelist_id": prices.id, "pricelist": prices.name,
        "warehouse_id": warehouse.id, "warehouse": warehouse.name,
        "currency_id": order.currency_id, "invoice_policy":order.invoice_policy, "lines": lines, "total": total,
    }))
}

pub(super) fn revalidate(ctx: &ReducerContext, draft: &AiActionDraft) -> Result<(), String> {
    let metadata: Value =
        serde_json::from_str(draft.metadata.as_deref().ok_or("missing order review")?)
            .map_err(|_| "invalid order review")?;
    if metadata.get("sales_review").is_none() {
        return Err("request a new quotation with reviewed Sales terms".into());
    }
    let input: Value = serde_json::from_str(&draft.params_json).map_err(|_| "invalid order")?;
    let current = snapshot(ctx, draft.organization_id, draft.company_id, &input)?;
    if metadata["source_snapshot_hash"] != snapshot_hash(&current) {
        return Err(
            "Sales records or prices changed. Reject this proposal and request a new quotation."
                .into(),
        );
    }
    Ok(())
}
