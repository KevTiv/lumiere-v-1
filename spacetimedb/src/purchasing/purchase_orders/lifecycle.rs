use crate::core::business_changes::{history_fields, write_business_audit};
use crate::helpers::{check_permission, AuditLogParams};
use crate::types::PoState;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{require_purchase_order_header_relations, validate_order_in_organization};
use super::params::UpdatePurchaseOrderParams;
use super::tables::{purchase_order, PurchaseOrder};

/// Cancel purchase order
#[reducer]
pub fn cancel_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    if matches!(order.state, PoState::Done | PoState::Cancelled) {
        return Err("Cannot cancel a completed or already cancelled purchase order".to_string());
    }

    let history = |source: &PurchaseOrder| history_fields!(source, state);
    let history_before = history(&order);
    let saved = ctx.db.purchase_order().id().update(PurchaseOrder {
        state: PoState::Cancelled,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_business_audit(
        ctx,
        organization_id,
        "cancel_purchase_order",
        AuditLogParams {
            company_id: Some(order.company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "state": format!("{:?}", order.state) }).to_string(),
            ),
            new_values: Some("Cancelled".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    log::info!("Purchase order {} cancelled", order_id);
    Ok(())
}

fn order_header_history(source: &PurchaseOrder) -> String {
    history_fields!(
        source,
        origin,
        partner_ref,
        date_planned,
        partner_id,
        currency_id,
        payment_term_id
    )
}

/// Update header fields on a draft purchase order (company-scoped).
#[reducer]
pub fn update_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_id: u64,
    params: UpdatePurchaseOrderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    if order.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    if order.is_locked {
        return Err("Purchase order is locked".to_string());
    }

    if order.state != PoState::Draft {
        return Err("Only draft purchase orders can be updated".to_string());
    }

    require_purchase_order_header_relations(
        ctx,
        organization_id,
        company_id,
        params.partner_id.unwrap_or(order.partner_id),
        params.currency_id.unwrap_or(order.currency_id),
        params.payment_term_id.or(order.payment_term_id),
        params.fiscal_position_id.or(order.fiscal_position_id),
        params.incoterm_id.or(order.incoterm_id),
    )?;

    let history_before = order_header_history(&order);
    let mut updated = order;

    if let Some(ref o) = params.origin {
        updated.origin = Some(o.clone());
    }
    if let Some(ref pr) = params.partner_ref {
        updated.partner_ref = Some(pr.clone());
    }
    if let Some(ref n) = params.notes {
        updated.notes = Some(n.clone());
    }
    if let Some(d) = params.date_planned {
        updated.date_planned = Some(d);
    }
    if let Some(pt) = params.payment_term_id {
        updated.payment_term_id = Some(pt);
    }
    if let Some(fp) = params.fiscal_position_id {
        updated.fiscal_position_id = Some(fp);
    }
    if let Some(i) = params.incoterm_id {
        updated.incoterm_id = Some(i);
    }
    if let Some(ref il) = params.incoterm_location {
        updated.incoterm_location = Some(il.clone());
    }
    if let Some(pid) = params.partner_id {
        updated.partner_id = pid;
    }
    if let Some(cid) = params.currency_id {
        updated.currency_id = cid;
    }
    if let Some(tol) = params.match_qty_tolerance {
        if tol < 0.0 {
            return Err("match_qty_tolerance must be non-negative".to_string());
        }
        updated.match_qty_tolerance = Some(tol);
    }
    if let Some(tol) = params.match_price_tolerance {
        if tol < 0.0 {
            return Err("match_price_tolerance must be non-negative".to_string());
        }
        updated.match_price_tolerance = Some(tol);
    }
    if let Some(ref m) = params.metadata {
        updated.metadata = Some(m.clone());
    }

    updated.write_uid = ctx.sender();
    updated.write_date = ctx.timestamp;

    let saved = ctx.db.purchase_order().id().update(updated);

    write_business_audit(
        ctx,
        organization_id,
        "update_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "id": order_id }).to_string()),
            new_values: Some("updated".to_string()),
            changed_fields: vec!["write_date".to_string()],
            metadata: None,
        }
        .with_private_changes(history_before, order_header_history(&saved)),
    )?;

    Ok(())
}

/// Explicitly clear one nullable purchase-order header relation/value.
#[reducer]
pub fn clear_purchase_order_field(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_id: u64,
    field: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;
    let mut order = validate_order_in_organization(ctx, organization_id, order_id)?;
    if order.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    if order.is_locked || order.state != PoState::Draft {
        return Err("Only unlocked draft purchase orders can be cleared".to_string());
    }
    let history_before = order_header_history(&order);
    match field.trim() {
        "origin" => order.origin = None,
        "partner_ref" => order.partner_ref = None,
        "notes" => order.notes = None,
        "date_planned" => order.date_planned = None,
        "payment_term" => order.payment_term_id = None,
        "fiscal_position" => order.fiscal_position_id = None,
        "incoterm" => order.incoterm_id = None,
        "incoterm_location" => order.incoterm_location = None,
        "match_qty_tolerance" => order.match_qty_tolerance = None,
        "match_price_tolerance" => order.match_price_tolerance = None,
        "metadata" => order.metadata = None,
        _ => return Err("Unsupported purchase-order clear field".to_string()),
    }
    order.write_uid = ctx.sender();
    order.write_date = ctx.timestamp;
    let saved = ctx.db.purchase_order().id().update(order);
    write_business_audit(
        ctx,
        organization_id,
        "clear_purchase_order_field",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(format!(r#"{{"cleared":"{field:?}"}}"#)),
            changed_fields: vec![format!("{field:?}")],
            metadata: None,
        }
        .with_private_changes(history_before, order_header_history(&saved)),
    )?;
    Ok(())
}

#[reducer]
pub fn lock_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    if matches!(order.state, PoState::Done | PoState::Cancelled) {
        return Err("Cannot lock a completed or cancelled purchase order".to_string());
    }

    let company_id = order.company_id;
    ctx.db.purchase_order().id().update(PurchaseOrder {
        is_locked: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_business_audit(
        ctx,
        organization_id,
        "lock_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "is_locked": false }).to_string()),
            new_values: Some(serde_json::json!({ "is_locked": true }).to_string()),
            changed_fields: vec!["is_locked".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn unlock_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let order = validate_order_in_organization(ctx, organization_id, order_id)?;

    let company_id = order.company_id;
    ctx.db.purchase_order().id().update(PurchaseOrder {
        is_locked: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_business_audit(
        ctx,
        organization_id,
        "unlock_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "is_locked": true }).to_string()),
            new_values: Some(serde_json::json!({ "is_locked": false }).to_string()),
            changed_fields: vec!["is_locked".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}
