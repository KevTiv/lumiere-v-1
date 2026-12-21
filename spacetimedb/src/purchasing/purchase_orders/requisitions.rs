use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company_id_from_scope, require_company_in_organization};
use crate::helpers::{check_permission, AuditLogParams};
use crate::types::{ExclusiveMode, RequisitionState};
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    require_product_and_uom_in_organization, require_requisition_in_organization,
    require_requisition_relations, requisition_lines, resolve_requisition_line_price,
};
use super::lines::add_purchase_order_line;
use super::orders::create_purchase_order;
use super::params::{
    AddPurchaseOrderLineParams, AddPurchaseRequisitionLineParams, CreatePurchaseOrderParams,
    CreatePurchaseRequisitionParams,
};
use super::tables::{
    purchase_order, purchase_requisition, purchase_requisition_line, PurchaseRequisition,
    PurchaseRequisitionLine,
};

/// Create a new purchase requisition (RFQ)
#[reducer]
pub fn create_purchase_requisition(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePurchaseRequisitionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "create")?;

    let company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;
    require_requisition_relations(
        ctx,
        organization_id,
        company_id,
        params.department_id,
        params.vendor_id,
    )?;

    if let Some(ref excl) = params.exclusive {
        ExclusiveMode::from_str(excl)?;
    }

    for line in &params.lines {
        if line.product_uom_qty <= 0.0 {
            return Err("Requisition line quantity must be greater than zero".to_string());
        }
        require_product_and_uom_in_organization(
            ctx,
            organization_id,
            line.product_id,
            line.product_uom,
        )?;
    }

    // `line_ids`, `purchase_ids`, activities and messages are reverse
    // collections. Child/relation reducers own them; create intent cannot seed
    // arbitrary links.
    let order_count = 0;
    let exclusive = params.exclusive.unwrap_or_else(|| "multiple".to_string());
    let multiple_product = params.multiple_product || params.lines.len() > 1;

    let requisition = ctx.db.purchase_requisition().insert(PurchaseRequisition {
        id: 0,
        organization_id,
        origin: params.origin,
        ordering_date: params.ordering_date,
        date_end: params.date_end,
        schedule_date: params.schedule_date,
        user_id: ctx.sender(),
        company_id,
        department_id: params.department_id,
        description: params.description,
        state: RequisitionState::Draft,
        exclusive,
        account_analytic_id: None,
        picking_type_id: None,
        line_ids: vec![],
        purchase_ids: Vec::new(),
        order_count,
        vendor_id: params.vendor_id,
        multiple_product,
        activity_ids: Vec::new(),
        message_follower_ids: Vec::new(),
        message_ids: Vec::new(),
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    let mut line_ids = Vec::with_capacity(params.lines.len());
    for (idx, line) in params.lines.iter().enumerate() {
        let row = ctx
            .db
            .purchase_requisition_line()
            .insert(PurchaseRequisitionLine {
                id: 0,
                organization_id,
                company_id,
                requisition_id: requisition.id,
                product_id: line.product_id,
                product_uom: line.product_uom,
                product_uom_qty: line.product_uom_qty,
                name: line.name.clone(),
                sequence: line.sequence.unwrap_or(((idx + 1) as u32) * 10),
            });
        line_ids.push(row.id);
    }

    let requisition_id = requisition.id;
    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            line_ids: line_ids.clone(),
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "create_purchase_requisition",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "id": requisition_id,
                    "line_count": line_ids.len()
                })
                .to_string(),
            ),
            changed_fields: vec!["id".to_string(), "line_ids".to_string()],
            metadata: None,
        },
    )?;

    log::info!(
        "Purchase requisition {} created with {} lines",
        requisition_id,
        line_ids.len()
    );
    Ok(())
}

/// Add a product line to a draft purchase requisition.
#[reducer]
pub fn add_purchase_requisition_line(
    ctx: &ReducerContext,
    organization_id: u64,
    _company_id: u64,
    requisition_id: u64,
    params: AddPurchaseRequisitionLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "write")?;
    let company_id = _company_id;
    require_company_in_organization(ctx, organization_id, company_id)?;

    if !params.product_uom_qty.is_finite() || params.product_uom_qty <= 0.0 {
        return Err("Requisition line quantity must be greater than zero".to_string());
    }

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;
    if requisition.company_id != company_id {
        return Err("Purchase requisition does not belong to this company".to_string());
    }
    if !matches!(requisition.state, RequisitionState::Draft) {
        return Err("Can only add lines to draft purchase requisitions".to_string());
    }

    require_product_and_uom_in_organization(
        ctx,
        organization_id,
        params.product_id,
        params.product_uom,
    )?;

    let sequence = params.sequence.unwrap_or_else(|| {
        ((ctx
            .db
            .purchase_requisition_line()
            .purchase_requisition_line_by_req()
            .filter(&requisition_id)
            .count()
            + 1) as u32)
            * 10
    });

    let row = ctx
        .db
        .purchase_requisition_line()
        .insert(PurchaseRequisitionLine {
            id: 0,
            organization_id,
            company_id: requisition.company_id,
            requisition_id,
            product_id: params.product_id,
            product_uom: params.product_uom,
            product_uom_qty: params.product_uom_qty,
            name: params.name.clone(),
            sequence,
        });

    let mut line_ids = requisition.line_ids.clone();
    line_ids.push(row.id);
    let multiple_product = line_ids.len() > 1;
    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            line_ids,
            multiple_product,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "add_purchase_requisition_line",
        AuditLogParams {
            company_id: Some(requisition.company_id),
            table_name: "purchase_requisition_line",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "requisition_id": requisition_id,
                    "product_id": params.product_id,
                    "product_uom_qty": params.product_uom_qty
                })
                .to_string(),
            ),
            changed_fields: vec![
                "product_id".to_string(),
                "product_uom".to_string(),
                "product_uom_qty".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Submit purchase requisition for approval
#[reducer]
pub fn submit_purchase_requisition(
    ctx: &ReducerContext,
    organization_id: u64,
    requisition_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "write")?;

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;

    if !matches!(requisition.state, RequisitionState::Draft) {
        return Err("Purchase requisition must be in Draft state to submit".to_string());
    }

    if requisition_lines(ctx, requisition_id).is_empty() {
        return Err("Purchase requisition must have lines before submission".to_string());
    }

    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            state: RequisitionState::InProgress,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "submit_purchase_requisition",
        AuditLogParams {
            company_id: Some(requisition.company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "UPDATE",
            old_values: Some("Draft".to_string()),
            new_values: Some("InProgress".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase requisition {} submitted", requisition_id);
    Ok(())
}

/// Approve purchase requisition
#[reducer]
pub fn approve_purchase_requisition(
    ctx: &ReducerContext,
    organization_id: u64,
    requisition_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "approve")?;

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;

    if !matches!(requisition.state, RequisitionState::InProgress) {
        return Err("Purchase requisition must be in InProgress state to approve".to_string());
    }

    // A requisition is created on behalf of `user_id`; `create_uid` records
    // who inserted it. Neither actor may approve the spend they initiated.
    if requisition.user_id == ctx.sender() || requisition.create_uid == ctx.sender() {
        return Err("Purchase requisition requires an independent approver".to_string());
    }

    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            state: RequisitionState::Approved,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "approve_purchase_requisition",
        AuditLogParams {
            company_id: Some(requisition.company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "UPDATE",
            old_values: Some("InProgress".to_string()),
            new_values: Some("Approved".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase requisition {} approved", requisition_id);
    Ok(())
}

/// Convert an approved purchase requisition into a draft PO (vendor from `vendor_id`).
#[reducer]
pub fn convert_purchase_requisition_to_po(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    requisition_id: u64,
) -> Result<(), String> {
    use crate::core::organization::company;

    check_permission(ctx, organization_id, "purchase_order", "create")?;
    check_permission(ctx, organization_id, "purchase_requisition", "write")?;

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;
    if requisition.company_id != company_id {
        return Err("Purchase requisition does not belong to the requested company".to_string());
    }
    if !matches!(requisition.state, RequisitionState::Approved) {
        return Err("Purchase requisition must be Approved to convert to a PO".to_string());
    }
    let vendor_id = requisition
        .vendor_id
        .ok_or("Purchase requisition has no vendor_id — set a vendor before converting")?;

    let req_lines = requisition_lines(ctx, requisition_id);
    if req_lines.is_empty() {
        return Err(
            "Purchase requisition has no lines — add product lines before converting to a PO"
                .to_string(),
        );
    }

    let origin = format!("requisition:{requisition_id}");
    let existing_orders: Vec<_> = ctx
        .db
        .purchase_order()
        .iter()
        .filter(|order| {
            order.organization_id == organization_id
                && order.company_id == company_id
                && order.origin.as_deref() == Some(origin.as_str())
        })
        .collect();
    if existing_orders.len() > 1 {
        return Err(format!(
            "Multiple purchase orders already match requisition {}",
            requisition_id
        ));
    }
    if let Some(existing) = existing_orders.first() {
        if requisition.purchase_ids.contains(&existing.id) {
            // Lost-response retry: the canonical PO and owning relation already
            // committed, so return the original outcome without duplicating it.
            return Ok(());
        }
        return Err(format!(
            "Purchase order {} has requisition origin {} but is missing from the requisition relation",
            existing.id, requisition_id
        ));
    }

    let company_row = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    create_purchase_order(
        ctx,
        organization_id,
        CreatePurchaseOrderParams {
            company_id: Some(company_id),
            partner_id: vendor_id,
            currency_id: company_row.currency_id,
            origin: Some(origin.clone()),
            partner_ref: None,
            notes: requisition.description.clone(),
            date_planned: requisition.schedule_date,
            payment_term_id: None,
            fiscal_position_id: None,
            incoterm_id: None,
            incoterm_location: None,
            user_id: Some(requisition.user_id),
            invoice_ids: vec![],
            picking_ids: vec![],
            message_follower_ids: vec![],
            message_ids: vec![],
            activity_ids: vec![],
            is_quantity_copy: None,
            metadata: Some(format!(
                r#"{{"requisition_id":{requisition_id},"converted_from_requisition":true}}"#
            )),
        },
    )?;

    let mut created_orders = ctx.db.purchase_order().iter().filter(|p| {
        p.organization_id == organization_id
            && p.company_id == company_id
            && p.partner_id == vendor_id
            && p.origin.as_deref() == Some(origin.as_str())
    });
    let po = created_orders
        .next()
        .ok_or("Purchase order not found after requisition conversion")?;
    if created_orders.next().is_some() {
        return Err(format!(
            "Multiple purchase orders match requisition {} after conversion",
            requisition_id
        ));
    }

    for line in &req_lines {
        let price_unit =
            resolve_requisition_line_price(ctx, organization_id, vendor_id, line.product_id);
        add_purchase_order_line(
            ctx,
            organization_id,
            po.id,
            AddPurchaseOrderLineParams {
                product_id: line.product_id,
                quantity: line.product_uom_qty,
                uom_id: line.product_uom,
                price_unit,
                discount: 0.0,
                tax_ids: vec![],
                name: line.name.clone(),
                sequence: Some(line.sequence),
                display_type: None,
                product_variant_id: None,
                account_analytic_id: None,
                date_planned: requisition.schedule_date,
                propagate_cancel: None,
                lot_id: None,
                metadata: Some(format!(r#"{{"requisition_line_id":{}}}"#, line.id)),
            },
        )?;
    }

    let old_order_count = requisition.order_count;
    let mut purchase_ids = requisition.purchase_ids.clone();
    if !purchase_ids.contains(&po.id) {
        purchase_ids.push(po.id);
    }
    let order_count = purchase_ids.len() as u32;
    let po_id = po.id;

    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            purchase_ids,
            order_count,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "convert_purchase_requisition_to_po",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "order_count": old_order_count }).to_string()),
            new_values: Some(
                serde_json::json!({
                    "purchase_order_id": po_id,
                    "order_count": order_count
                })
                .to_string(),
            ),
            changed_fields: vec!["purchase_ids".to_string(), "order_count".to_string()],
            metadata: None,
        },
    )?;

    log::info!(
        "Purchase requisition {} converted to PO {}",
        requisition_id,
        po_id
    );
    Ok(())
}

/// Close purchase requisition
#[reducer]
pub fn close_purchase_requisition(
    ctx: &ReducerContext,
    organization_id: u64,
    requisition_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "write")?;

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;

    if matches!(
        requisition.state,
        RequisitionState::Cancelled | RequisitionState::Closed
    ) {
        return Err("Purchase requisition is already closed or cancelled".to_string());
    }

    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            state: RequisitionState::Closed,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "close_purchase_requisition",
        AuditLogParams {
            company_id: Some(requisition.company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "state": format!("{:?}", requisition.state) }).to_string(),
            ),
            new_values: Some("Closed".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase requisition {} closed", requisition_id);
    Ok(())
}

/// Cancel purchase requisition
#[reducer]
pub fn cancel_purchase_requisition(
    ctx: &ReducerContext,
    organization_id: u64,
    requisition_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_requisition", "write")?;

    let requisition = require_requisition_in_organization(ctx, organization_id, requisition_id)?;

    if matches!(
        requisition.state,
        RequisitionState::Closed | RequisitionState::Cancelled
    ) {
        return Err("Purchase requisition is already closed or cancelled".to_string());
    }

    ctx.db
        .purchase_requisition()
        .id()
        .update(PurchaseRequisition {
            state: RequisitionState::Cancelled,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..requisition
        });

    write_business_audit(
        ctx,
        organization_id,
        "cancel_purchase_requisition",
        AuditLogParams {
            company_id: Some(requisition.company_id),
            table_name: "purchase_requisition",
            record_id: requisition_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "state": format!("{:?}", requisition.state) }).to_string(),
            ),
            new_values: Some("Cancelled".to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    log::info!("Purchase requisition {} cancelled", requisition_id);
    Ok(())
}
