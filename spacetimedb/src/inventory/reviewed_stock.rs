//! Explicit, user-authorized sourcing decisions. Recalculate both the shortage
//! and the selected option in the same transaction that writes the draft.
//! No rule execution, supplier substitution, confirmation or reservation.
mod availability;
mod review;

use spacetimedb::{ReducerContext, Timestamp};

use self::review::{day, Donor, Horizon, Offer, Review, Source, EPSILON, STALE};
use super::atp_promise::inter_wh_transfer_days;
use super::inventory_close::assert_inventory_writable;
use super::product::{product, product_supplier_info, product_variant, Product};
use super::replenishment::{replenishment_rule, transfer_draft_params, TransferDraft};
use super::stock::{create_stock_move_internal, create_stock_picking_for_user};
use super::warehouse::{warehouse, Warehouse};
use crate::accounting::idempotency::{record_result, replayed_result};
use crate::core::reference::require_active_currency_for_organization;
use crate::crm::contacts::contact;
use crate::helpers::check_permission;
use crate::manufacturing::relations::require_uom_in_org;
use crate::purchasing::purchase_orders::{
    add_purchase_order_line, create_purchase_order_record, AddPurchaseOrderLineParams,
    CreatePurchaseOrderParams,
};
use crate::workflow::authorization::require_workflow_company_access;

const ACTION: &str = "create_reviewed_stock_draft";

struct Stock<'a> {
    ctx: &'a ReducerContext,
    org: u64,
    company: u64,
    review: &'a Review,
    product: Product,
    horizon: Horizon,
}

fn authorize(ctx: &ReducerContext, org: u64, company: u64, source: &Source) -> Result<(), String> {
    require_workflow_company_access(ctx, org, company, ctx.sender())?;
    for resource in [
        "product",
        "stock_quant",
        "stock_move",
        "stock_picking",
        "stock_location",
        "warehouse",
    ] {
        check_permission(ctx, org, resource, "read")?;
    }
    match source {
        Source::Purchase(_) => {
            check_permission(ctx, org, "product_supplier_info", "read")?;
            check_permission(ctx, org, "contact", "read")?;
            check_permission(ctx, org, "purchase_order", "read")?;
            check_permission(ctx, org, "purchase_order_line", "read")?;
            check_permission(ctx, org, "purchase_order", "create")?;
            check_permission(ctx, org, "purchase_order_line", "create")
        }
        Source::Transfer(_) => {
            check_permission(ctx, org, "replenishment_rule", "read")?;
            check_permission(ctx, org, "stock_picking", "create")?;
            check_permission(ctx, org, "stock_move", "create")
        }
    }
}

#[spacetimedb::reducer]
pub fn create_reviewed_stock_draft(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    idempotency_key: String,
    review_json: String,
) -> Result<(), String> {
    let review = Review::parse(&review_json, &idempotency_key)?;
    authorize(ctx, organization_id, company_id, &review.source)?;

    // Reauthorize retries, but a response lost across midnight or after a
    // stock change must still resolve to the original document.
    let fingerprint = review.fingerprint(&ctx.sender().to_string())?;
    if replayed_result(
        ctx,
        organization_id,
        company_id,
        ACTION,
        &idempotency_key,
        &fingerprint,
    )
    .map_err(|_| "stock_review_conflict")?
    .is_some()
    {
        return Ok(());
    }

    assert_inventory_writable(ctx, organization_id, company_id)?;
    let horizon = review.horizon(ctx.timestamp)?;
    let product = ctx
        .db
        .product()
        .id()
        .find(&review.product_id.0)
        .filter(|p| {
            p.organization_id == organization_id
                && p.active
                && p.type_ != "service"
                && p.uom_id == review.uom_id.0
                && matches!(p.tracking.as_str(), "none" | "lot")
        })
        .ok_or(STALE)?;
    require_uom_in_org(ctx, organization_id, product.uom_id, "Stock").map_err(|_| STALE)?;
    if product.tracking == "lot" {
        check_permission(ctx, organization_id, "stock_production_lot", "read")?;
    }
    if let Some(variant) = review.variant_id {
        ctx.db
            .product_variant()
            .id()
            .find(&variant.0)
            .filter(|v| {
                v.organization_id == organization_id
                    && v.is_active
                    && v.product_tmpl_id == product.id
            })
            .ok_or(STALE)?;
    }
    let stock = Stock {
        ctx,
        org: organization_id,
        company: company_id,
        review: &review,
        product,
        horizon,
    };
    let shortage = stock
        .balance(review.location_id.0)?
        .shortfall(review.quantity, review.shortfall)?;
    let origin = format!("REVIEWED-{idempotency_key}");
    let (table, id) = match &review.source {
        Source::Purchase(offer) => ("purchase_order", stock.purchase(offer, shortage, origin)?),
        Source::Transfer(donor) => ("stock_picking", stock.transfer(donor, shortage, origin)?),
    };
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

impl Stock<'_> {
    fn variant(&self) -> Option<u64> {
        self.review.variant_id.map(|id| id.0)
    }

    fn metadata(&self) -> serde_json::Value {
        serde_json::json!({
            "destination_location_id": self.review.location_id,
            "stock_review": self.review,
        })
    }

    fn purchase(&self, offer: &Offer, shortage: f64, origin: String) -> Result<u64, String> {
        let terms = self
            .ctx
            .db
            .product_supplier_info()
            .id()
            .find(&offer.offer_id.0)
            .filter(|s| {
                s.organization_id == self.org
                    && s.is_active
                    && s.company_id.is_none_or(|id| id == self.company)
                    && s.product_id.or(s.product_tmpl_id) == Some(self.product.id)
                    && s.product_tmpl_id.is_none_or(|id| id == self.product.id)
                    && s.partner_id == offer.vendor_id.0
                    && s.currency_id == offer.currency_id.0
            })
            .ok_or(STALE)?;
        if !self.product.purchase_ok
            || self.product.uom_po_id != self.product.uom_id
            || terms
                .date_start
                .map(day)
                .transpose()?
                .is_some_and(|date| date > self.horizon.today)
            || terms
                .date_end
                .map(day)
                .transpose()?
                .is_some_and(|date| date < self.horizon.today)
            || terms.min_qty != offer.minimum
            || terms.price != offer.unit_price
        {
            return Err(STALE.into());
        }
        self.ctx
            .db
            .contact()
            .id()
            .find(&terms.partner_id)
            .filter(|vendor| {
                vendor.organization_id == self.org
                    && vendor.is_vendor
                    && vendor.company_id.is_none_or(|id| id == self.company)
                    && vendor.deleted_at.is_none()
                    && vendor.merge_target_id.is_none()
            })
            .ok_or(STALE)?;
        require_active_currency_for_organization(self.ctx, self.org, terms.currency_id)
            .map_err(|_| STALE)?;
        let arrival = self.horizon.delivery(terms.delay)?;
        let quantity = shortage.max(terms.min_qty);
        if (quantity - self.review.draft_quantity).abs() > EPSILON
            || !(quantity * terms.price).is_finite()
        {
            return Err(STALE.into());
        }
        self.write_purchase(offer, quantity, origin, arrival)
    }

    fn write_purchase(
        &self,
        offer: &Offer,
        quantity: f64,
        origin: String,
        arrival: Timestamp,
    ) -> Result<u64, String> {
        // The native PO has no destination column. Persist the exact location
        // and reviewed terms on both records for subsequent receiving review.
        let metadata = Some(self.metadata().to_string());
        let order = create_purchase_order_record(
            self.ctx,
            self.org,
            CreatePurchaseOrderParams {
                company_id: Some(self.company),
                partner_id: offer.vendor_id.0,
                currency_id: offer.currency_id.0,
                origin: Some(origin),
                partner_ref: None,
                notes: Some(format!(
                    "Stock replenishment for location {}",
                    self.review.location_id.0
                )),
                date_planned: Some(arrival),
                payment_term_id: None,
                fiscal_position_id: None,
                incoterm_id: None,
                incoterm_location: None,
                user_id: None,
                invoice_ids: vec![],
                picking_ids: vec![],
                message_follower_ids: vec![],
                message_ids: vec![],
                activity_ids: vec![],
                is_quantity_copy: None,
                metadata: metadata.clone(),
            },
        )?;
        add_purchase_order_line(
            self.ctx,
            self.org,
            order,
            AddPurchaseOrderLineParams {
                product_id: self.product.id,
                quantity,
                uom_id: self.product.uom_id,
                price_unit: offer.unit_price,
                discount: 0.0,
                tax_ids: vec![],
                name: Some(self.product.name.clone()),
                sequence: Some(10),
                display_type: None,
                product_variant_id: self.variant(),
                account_analytic_id: None,
                date_planned: Some(arrival),
                propagate_cancel: Some(true),
                lot_id: None,
                metadata,
            },
        )?;
        Ok(order)
    }

    fn warehouse(&self, location: u64) -> Result<Warehouse, String> {
        let table = self.ctx.db.warehouse();
        let mut rows = table.warehouse_by_org().filter(&self.org).filter(|w| {
            w.company_id == self.company && w.active && w.is_active && w.lot_stock_id == location
        });
        let warehouse = rows.next().ok_or(STALE)?;
        if rows.next().is_some() {
            return Err(STALE.into());
        }
        Ok(warehouse)
    }

    fn transfer(&self, donor: &Donor, shortage: f64, origin: String) -> Result<u64, String> {
        let arrival = self.horizon.delivery(inter_wh_transfer_days())?;
        let source = self.warehouse(donor.location_id.0)?;
        let target = self.warehouse(self.review.location_id.0)?;
        if !target.resupply_wh_ids.contains(&source.id) {
            return Err(STALE.into());
        }
        let mut minimum = 0.0_f64;
        for rule in self
            .ctx
            .db
            .replenishment_rule()
            .replenishment_by_location()
            .filter(&source.lot_stock_id)
        {
            if rule.organization_id != self.org
                || rule.company_id != self.company
                || rule.product_id != self.product.id
                || !rule.active
            {
                continue;
            }
            if rule.uom_id != self.product.uom_id
                || !rule.product_min_qty.is_finite()
                || rule.product_min_qty < 0.0
            {
                return Err(STALE.into());
            }
            minimum = minimum.max(rule.product_min_qty);
        }
        let balance = self.balance(source.lot_stock_id)?;
        // Never rely on a future incoming shipment to fund a transfer.
        let quantity = shortage.min(balance.available - balance.committed - minimum);
        if minimum != donor.minimum
            || (balance.available - donor.available).abs() > EPSILON
            || (balance.committed - donor.committed).abs() > EPSILON
            || quantity <= 0.0
            || (quantity - self.review.draft_quantity).abs() > EPSILON
        {
            return Err(STALE.into());
        }
        let (picking, mut movement) = transfer_draft_params(TransferDraft {
            company_id: self.company,
            product: &self.product,
            variant_id: self.variant(),
            uom_id: self.product.uom_id,
            quantity,
            source_location_id: source.lot_stock_id,
            destination_location_id: target.lot_stock_id,
            warehouse_id: Some(source.id),
            picking_type_id: Some(source.int_type_id),
            picking_name: format!("INT-{origin}"),
            origin,
            note: "Reviewed replenishment transfer".to_owned(),
            scheduled_date: arrival,
            metadata: self.metadata(),
        });
        let picking = create_stock_picking_for_user(self.ctx, self.org, picking)?;
        movement.picking_id = Some(picking.id);
        create_stock_move_internal(self.ctx, self.org, movement)?;
        Ok(picking.id)
    }
}
