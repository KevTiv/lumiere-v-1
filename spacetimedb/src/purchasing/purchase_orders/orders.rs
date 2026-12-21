use crate::core::business_changes::write_business_audit;
use crate::core::organization::company_id_from_scope;
use crate::crm::contacts::{contact, Contact};
use crate::helpers::{check_permission, next_doc_number, AuditLogParams};
use crate::inventory::product::product;
use crate::types::{IsQuantityCopy, PoInvoiceStatus, PoState};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::{
    request_guarded_action, GuardedActionGateOutcome, RequestGuardedActionParams,
};
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    confirm_po_exchange_rate_snapshot, merge_po_encumbrance_metadata,
    require_purchase_order_header_relations, validate_order_in_organization,
};
use super::params::CreatePurchaseOrderParams;
use super::tables::{purchase_order, purchase_order_line, PurchaseOrder};

// ── Reducers ──────────────────────────────────────────────────────────────────

/// Create a new purchase order (quotation)
#[reducer]
pub fn create_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePurchaseOrderParams,
) -> Result<(), String> {
    create_purchase_order_record(ctx, organization_id, params).map(|_| ())
}

/// Creates a purchase order and returns its id, so callers that build on the new order own its
/// identity instead of rediscovering it by scanning for the newest matching row.
pub(crate) fn create_purchase_order_record(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePurchaseOrderParams,
) -> Result<u64, String> {
    create_purchase_order_record_impl(ctx, organization_id, params, true, false)
}

/// Only the durable keyed owner may admit custom fields on a new purchase order.
pub(crate) fn create_keyed_purchase_order_record(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePurchaseOrderParams,
) -> Result<u64, String> {
    create_purchase_order_record_impl(ctx, organization_id, params, true, true)
}

pub(super) fn create_purchase_order_record_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePurchaseOrderParams,
    enforce_user_permission: bool,
    allow_custom_values: bool,
) -> Result<u64, String> {
    if enforce_user_permission {
        check_permission(ctx, organization_id, "purchase_order", "create")?;
    }

    if let Some(ref iqc) = params.is_quantity_copy {
        IsQuantityCopy::from_str(iqc)?;
    }

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;
    let custom_fields = crate::forms::record_creation::prepare_owned_custom_fields(
        ctx,
        organization_id,
        "purchasing",
        "new-purchase-order",
        params.metadata.as_deref(),
    )?;
    if !allow_custom_values && !custom_fields.is_empty() {
        return Err("custom-field purchase order creation requires the durable keyed owner".into());
    }
    require_purchase_order_header_relations(
        ctx,
        organization_id,
        company_id,
        params.partner_id,
        params.currency_id,
        params.payment_term_id,
        params.fiscal_position_id,
        params.incoterm_id,
    )?;

    // Invoice, picking, activity, and message collections are lifecycle-owned
    // reverse relations. They must be rebuilt from their authoritative child
    // tables rather than accepted from a create command.
    let invoice_count = 0;
    let picking_count = 0;
    let has_message = false;
    let is_quantity_copy = params
        .is_quantity_copy
        .unwrap_or_else(|| "none".to_string());

    let order = ctx.db.purchase_order().insert(PurchaseOrder {
        id: 0,
        organization_id,
        name: Some(next_doc_number(ctx, organization_id, "PO")),
        origin: params.origin,
        partner_ref: params.partner_ref,
        state: PoState::Draft,
        date_order: ctx.timestamp,
        date_approve: None,
        partner_id: params.partner_id,
        dest_address_id: None,
        currency_id: params.currency_id,
        payment_term_id: params.payment_term_id,
        fiscal_position_id: params.fiscal_position_id,
        date_planned: params.date_planned,
        date_calendar_start: None,
        date_calendar_done: None,
        company_id,
        // The PO owner/audit actor is authenticated server context. A command
        // must not impersonate an arbitrary identity through `user_id`.
        user_id: ctx.sender(),
        invoice_count,
        invoice_ids: Vec::new(),
        invoice_status: PoInvoiceStatus::No,
        picking_count,
        picking_ids: Vec::new(),
        effective_date: None,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        currency_rate: 0.0,
        match_qty_tolerance: None,
        match_price_tolerance: None,
        receipt_status: "nothing".to_string(),
        notes: params.notes,
        message_main_attachment_id: None,
        message_follower_ids: Vec::new(),
        message_ids: Vec::new(),
        has_message,
        activity_ids: Vec::new(),
        activity_state: None,
        activity_date_deadline: None,
        activity_type_id: None,
        activity_user_id: None,
        activity_summary: None,
        access_url: None,
        access_token: None,
        access_warning: None,
        is_locked: false,
        is_quantity_copy,
        incoterm_id: params.incoterm_id,
        incoterm_location: params.incoterm_location,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    crate::forms::record_creation::persist_new_record_fields(
        ctx,
        organization_id,
        company_id,
        "purchase_order",
        order.id,
        &custom_fields,
    );

    write_business_audit(
        ctx,
        organization_id,
        "create_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "id": order.id }).to_string()),
            changed_fields: vec!["id".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase order {} created", order.id);
    Ok(order.id)
}

/// Send purchase order to vendor (change state from Draft to Sent)
#[reducer]
pub fn send_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    send_purchase_order_impl(ctx, organization_id, order_id, false)
}

pub fn send_purchase_order_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    if !matches!(order.state, PoState::Draft) {
        return Err("Purchase order must be in Draft state to send".to_string());
    }

    if !skip_approval_check {
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: order.company_id,
                    action: GuardedActionKey::SendPurchaseOrder,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::SendPurchaseOrder { order_id },
                    idempotency_key: format!("send-purchase-order:{order_id}"),
                    correlation_id: format!("purchase-order:{order_id}:send"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
    }

    ctx.db.purchase_order().id().update(PurchaseOrder {
        state: PoState::Sent,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_business_audit(
        ctx,
        organization_id,
        "send_purchase_order",
        AuditLogParams {
            company_id: Some(order.company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some("Draft".to_string()),
            new_values: Some("Sent".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase order {} sent to vendor", order_id);
    Ok(())
}

/// Confirm purchase order (change state to Purchase)
#[reducer]
pub fn confirm_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    confirm_purchase_order_impl(ctx, organization_id, order_id, false)
}

pub fn confirm_purchase_order_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    if !matches!(
        order.state,
        PoState::Sent | PoState::ToApprove | PoState::Draft
    ) {
        return Err(
            "Purchase order must be in Sent, ToApprove, or Draft state to confirm".to_string(),
        );
    }

    if !skip_approval_check {
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: order.company_id,
                    action: GuardedActionKey::ConfirmPurchaseOrder,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::ConfirmPurchaseOrder { order_id },
                    idempotency_key: format!("confirm-purchase-order:{order_id}"),
                    correlation_id: format!("purchase-order:{order_id}:confirm"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
    }

    let (exchange_rate, fx_from, fx_to) =
        confirm_po_exchange_rate_snapshot(ctx, organization_id, &order)?;
    let fx_metadata = crate::accounting::fx_metadata::merge_exchange_rate_metadata(
        &order.metadata,
        exchange_rate,
        &fx_from,
        &fx_to,
        ctx.timestamp,
    );
    // Encumbrance MVP: commitment note in metadata (no budget-line mutation).
    let confirm_metadata =
        merge_po_encumbrance_metadata(&fx_metadata.or(order.metadata.clone()), order.amount_total);

    let partner_id = order.partner_id;
    let company_id = order.company_id;
    let amount_total = order.amount_total;

    ctx.db.purchase_order().id().update(PurchaseOrder {
        state: PoState::Purchase,
        date_approve: Some(ctx.timestamp),
        currency_rate: exchange_rate,
        metadata: confirm_metadata,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    // Increment supplier_rank on the partner contact
    if let Some(vendor) = ctx.db.contact().id().find(&partner_id) {
        ctx.db.contact().id().update(Contact {
            supplier_rank: vendor.supplier_rank + 1,
            ..vendor
        });
    }

    create_incoming_pickings_for_confirmed_order(ctx, organization_id, order_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "confirm_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some("Sent".to_string()),
            new_values: Some("Purchase".to_string()),
            changed_fields: vec![
                "state".to_string(),
                "date_approve".to_string(),
                "currency_rate".to_string(),
                "metadata".to_string(),
            ],
            metadata: Some(serde_json::json!({ "encumbrance": amount_total }).to_string()),
        },
    )?;

    crate::workflow::designer::events::dispatch(
        ctx,
        organization_id,
        company_id,
        order_id,
        crate::workflow::designer::events::RecordEvent::PurchaseConfirmed,
    )?;
    log::info!("Purchase order {} confirmed", order_id);
    Ok(())
}

/// Create one draft IN picking with moves for inventoriable PO lines (mirrors sales OUT confirm).
fn create_incoming_pickings_for_confirmed_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    use crate::inventory::stock::{
        create_stock_move, create_stock_picking, product_requires_stock,
        resolve_supplier_stock_location, resolve_warehouse_stock_location, stock_picking,
        CreateStockMoveParams, CreateStockPickingParams,
    };
    use crate::inventory::warehouse::warehouse;

    let order = ctx
        .db
        .purchase_order()
        .id()
        .find(&order_id)
        .ok_or("Purchase order not found for picking creation")?;

    if ctx.db.stock_picking().iter().any(|p| {
        p.organization_id == organization_id
            && p.purchase_id == Some(order_id)
            && !p.is_return
            && p.picking_code.as_deref() == Some("incoming")
    }) {
        return Ok(());
    }

    let order_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order_id)
        .filter(|l| l.display_type.is_none() && l.product_qty > 0.0)
        .collect();

    if order_lines.is_empty() {
        return Ok(());
    }

    // Service-only POs: no stock receipt picking.
    let has_stock_line = order_lines
        .iter()
        .any(|l| product_requires_stock(ctx, l.product_id));
    if !has_stock_line {
        return Ok(());
    }

    let company_id = order.company_id;
    let warehouse_id = ctx
        .db
        .warehouse()
        .iter()
        .find(|w| w.organization_id == organization_id && w.company_id == company_id && w.active)
        .map(|w| w.id)
        .ok_or_else(|| {
            format!(
                "No active warehouse for company {} — cannot create PO receipt picking",
                company_id
            )
        })?;

    let dest_location = resolve_warehouse_stock_location(ctx, warehouse_id);
    let src_location = resolve_supplier_stock_location(ctx, organization_id, company_id)?;
    let order_label = order
        .name
        .as_deref()
        .or(order.origin.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| order_id.to_string());

    let first_product = order_lines[0].product_id;
    let picking_name = format!("IN/{order_label}");

    create_stock_picking(
        ctx,
        organization_id,
        CreateStockPickingParams {
            company_id: Some(company_id),
            name: picking_name.clone(),
            picking_type_id: 0,
            location_id: src_location,
            location_dest_id: dest_location,
            move_type: "direct".to_string(),
            priority: "1".to_string(),
            partner_id: Some(order.partner_id),
            contact_id: None,
            scheduled_date: Some(ctx.timestamp),
            origin: Some(format!("PO/{order_label}")),
            note: order.notes.clone(),
            user_id: None,
            sale_id: None,
            purchase_id: Some(order_id),
            group_id: None,
            is_locked: false,
            immediate_transfer: false,
            is_printed: false,
            is_return: false,
            has_scrap_move: false,
            has_tracking: false,
            date: None,
            date_done: None,
            backorder_id: None,
            backorder_ids: vec![],
            show_operations: false,
            show_lots_text: false,
            show_reserved: false,
            show_check_availability: true,
            show_validate: false,
            show_mark_as_todo: true,
            show_set_qty_button: false,
            show_clear_qty_button: false,
            show_lots_m2o: false,
            product_id: Some(first_product),
            lot_id: None,
            package_id: None,
            result_package_id: None,
            owner_id: None,
            display_lot_id: None,
            location_id_name: None,
            location_dest_id_name: None,
            picking_code: Some("incoming".to_string()),
            product_tracking: None,
            product_barcode: None,
            move_line_exist: false,
            has_packages: false,
            has_move_lines: false,
            has_package: false,
            has_lot: false,
            has_owner: false,
            has_entire_package_src: false,
            has_entire_package_dest: false,
            package_level_ids: vec![],
            batch_id: None,
            metadata: Some(format!(r#"{{"purchase_order_id":{order_id}}}"#)),
        },
    )?;

    let picking = ctx
        .db
        .stock_picking()
        .iter()
        .find(|p| {
            p.organization_id == organization_id
                && p.purchase_id == Some(order_id)
                && !p.is_return
                && p.name == picking_name
        })
        .ok_or("Incoming picking not found after create")?;

    for (idx, line) in order_lines.iter().enumerate() {
        if !product_requires_stock(ctx, line.product_id) {
            continue;
        }
        let product = ctx
            .db
            .product()
            .id()
            .find(&line.product_id)
            .ok_or("Product not found for purchase order line")?;

        create_stock_move(
            ctx,
            organization_id,
            CreateStockMoveParams {
                company_id: Some(company_id),
                name: format!("{} x {}", line.product_qty, product.name),
                product_id: line.product_id,
                product_tmpl_id: line.product_id,
                product_uom: line.product_uom,
                product_uom_qty: line.product_qty,
                location_id: src_location,
                location_dest_id: dest_location,
                date_expected: ctx.timestamp,
                move_type: "incoming".to_string(),
                priority: "1".to_string(),
                reference: Some(format!("PO/{order_label}")),
                sequence: ((idx + 1) as i32) * 10,
                origin: Some(format!("PO/{order_label}")),
                note: order.notes.clone(),
                date: None,
                date_deadline: None,
                picking_id: Some(picking.id),
                picking_type_id: Some(0),
                partner_id: Some(order.partner_id),
                product_variant_id: None,
                group_id: None,
                rule_id: None,
                procure_method: "make_to_stock".to_string(),
                price_unit: line.price_unit,
                scrapped: false,
                to_refund: false,
                propagate_cancel: true,
                delay_alert: false,
                product_packaging_id: None,
                product_packaging_qty: 0.0,
                warehouse_id: Some(warehouse_id),
                production_id: None,
                raw_material_production_id: None,
                unbuild_id: None,
                consume_unbuild_id: None,
                cost_share: 0.0,
                is_subcontract: false,
                purchase_line_id: Some(line.id),
                need_release: false,
                release_ready: false,
                propagation_cancel: true,
                has_tracking: false,
                inventory_id: None,
                sale_line_id: None,
                lot_id: line.lot_id,
                serial_id: None,
                package_id: None,
                result_package_id: None,
                owner_id: None,
                package_level_id: None,
                product_type: line.product_type.clone(),
                metadata: None,
            },
        )?;
    }

    let mut picking_ids = order.picking_ids.clone();
    if !picking_ids.contains(&picking.id) {
        picking_ids.push(picking.id);
    }
    ctx.db.purchase_order().id().update(PurchaseOrder {
        picking_ids: picking_ids.clone(),
        picking_count: picking_ids.len() as u32,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    Ok(())
}
