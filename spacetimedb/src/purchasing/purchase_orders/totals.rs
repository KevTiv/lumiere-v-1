use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::types::PoInvoiceStatus;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{load_order_in_organization, validate_order_in_organization};
use super::tables::{purchase_order, purchase_order_line, PurchaseOrder, PurchaseOrderLine};

/// Recompute line-level totals for all lines in a purchase order.
#[reducer]
pub fn compute_purchase_order_line_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order_line", "write")?;
    validate_order_in_organization(ctx, organization_id, order_id)?;
    refresh_purchase_order_line_totals(ctx, organization_id, order_id)
}

pub(super) fn refresh_purchase_order_line_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    let order = load_order_in_organization(ctx, organization_id, order_id)?;
    let lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order_id)
        .collect();

    for line in lines {
        let subtotal = line.product_qty * line.price_unit;
        // tax_ids are not stored on the line; preserve the existing price_tax
        let tax = line.price_tax;
        let total = subtotal + tax;

        ctx.db.purchase_order_line().id().update(PurchaseOrderLine {
            price_subtotal: subtotal,
            price_tax: tax,
            price_total: total,
            qty_to_invoice: (line.product_qty - line.qty_invoiced).max(0.0),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..line
        });
    }

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(order.company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "COMPUTE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "computed": "purchase_order_line_totals" }).to_string(),
            ),
            changed_fields: vec![
                "price_subtotal".to_string(),
                "price_tax".to_string(),
                "price_total".to_string(),
                "qty_to_invoice".to_string(),
            ],
            metadata: None,
        },
    );

    Ok(())
}

/// Recompute purchase order totals from all order lines.
#[reducer]
pub fn compute_purchase_order_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;
    validate_order_in_organization(ctx, organization_id, order_id)?;
    refresh_purchase_order_totals(ctx, organization_id, order_id)
}

pub(super) fn refresh_purchase_order_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    let order = load_order_in_organization(ctx, organization_id, order_id)?;

    let lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order_id)
        .collect();

    let amount_untaxed: f64 = lines.iter().map(|l| l.price_subtotal).sum();
    let amount_tax: f64 = lines.iter().map(|l| l.price_tax).sum();
    let amount_total = amount_untaxed + amount_tax;
    let company_id = order.company_id;

    ctx.db.purchase_order().id().update(PurchaseOrder {
        amount_untaxed,
        amount_tax,
        amount_total,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "COMPUTE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "amount_total": amount_total
                })
                .to_string(),
            ),
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    );

    Ok(())
}

/// Update purchase order receipt status based on received quantities.
#[reducer]
pub fn update_po_receipt_status(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;
    validate_order_in_organization(ctx, organization_id, order_id)?;
    refresh_po_receipt_status(ctx, organization_id, order_id)
}

pub(super) fn refresh_po_receipt_status(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    let order = load_order_in_organization(ctx, organization_id, order_id)?;

    let lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order_id)
        .collect();

    let total_ordered: f64 = lines.iter().map(|l| l.product_qty).sum();
    let total_received: f64 = lines.iter().map(|l| l.qty_received).sum();

    let receipt_status = if lines.is_empty() || total_received <= 0.0 {
        "nothing".to_string()
    } else if total_received >= total_ordered && total_ordered > 0.0 {
        "full".to_string()
    } else {
        "partial".to_string()
    };

    let company_id = order.company_id;
    let old_receipt_status = order.receipt_status.clone();

    ctx.db.purchase_order().id().update(PurchaseOrder {
        receipt_status: receipt_status.clone(),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "receipt_status": old_receipt_status }).to_string(),
            ),
            new_values: Some(serde_json::json!({ "receipt_status": receipt_status }).to_string()),
            changed_fields: vec!["receipt_status".to_string()],
            metadata: None,
        },
    );

    Ok(())
}

/// Coverage of currently received quantities, not ordered fulfillment (receipt_status).
/// Per-line comparison prevents an overbilled line from hiding another unbilled line.
/// This derived status does not replace three-way-match/overbilling validation.
fn invoice_status_for_received_quantities(
    quantities: impl IntoIterator<Item = (f64, f64)>,
) -> PoInvoiceStatus {
    let mut any_invoiced = false;
    let mut all_received_covered = true;
    for (received, invoiced) in quantities {
        any_invoiced |= invoiced > 0.0;
        all_received_covered &= received <= invoiced;
    }
    if !any_invoiced {
        PoInvoiceStatus::No
    } else if all_received_covered {
        PoInvoiceStatus::Invoiced
    } else {
        PoInvoiceStatus::Partial
    }
}

#[cfg(test)]
mod invoice_status_tests {
    use super::{invoice_status_for_received_quantities, PoInvoiceStatus};

    #[test]
    fn later_receipt_reopens_current_cycle_invoice_coverage() {
        for (received, invoiced, expected) in [
            (0.0, 0.0, PoInvoiceStatus::No),
            (4.0, 0.0, PoInvoiceStatus::No),
            (4.0, 4.0, PoInvoiceStatus::Invoiced),
            (10.0, 4.0, PoInvoiceStatus::Partial),
            (10.0, 10.0, PoInvoiceStatus::Invoiced),
        ] {
            assert_eq!(
                invoice_status_for_received_quantities([(received, invoiced)]),
                expected
            );
        }
    }

    #[test]
    fn coverage_is_per_line_not_aggregate_netting() {
        assert_eq!(
            invoice_status_for_received_quantities([]),
            PoInvoiceStatus::No
        );
        assert_eq!(
            invoice_status_for_received_quantities([(4.0, 0.0), (6.0, 0.0)]),
            PoInvoiceStatus::No
        );
        assert_eq!(
            invoice_status_for_received_quantities([(4.0, 8.0), (4.0, 0.0)]),
            PoInvoiceStatus::Partial
        );
        assert_eq!(
            invoice_status_for_received_quantities([(4.0, 4.0), (0.0, 0.0)]),
            PoInvoiceStatus::Invoiced
        );
    }
}

/// Update purchase order invoice status based on currently received quantities.
#[reducer]
pub fn update_po_invoice_status(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;
    validate_order_in_organization(ctx, organization_id, order_id)?;

    refresh_po_invoice_status(ctx, organization_id, order_id)
}

/// Internal derived-state refresh after an already-authorized domain mutation.
pub(crate) fn refresh_po_invoice_status(
    ctx: &ReducerContext,
    organization_id: u64,
    order_id: u64,
) -> Result<(), String> {
    let order = load_order_in_organization(ctx, organization_id, order_id)?;

    let invoice_status = invoice_status_for_received_quantities(
        ctx.db
            .purchase_order_line()
            .purchase_order_line_by_order()
            .filter(&order_id)
            .map(|line| (line.qty_received, line.qty_invoiced)),
    );

    let company_id = order.company_id;
    let old_invoice_status = format!("{:?}", order.invoice_status);
    let new_invoice_status = format!("{:?}", invoice_status);

    ctx.db.purchase_order().id().update(PurchaseOrder {
        invoice_status,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..order
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_order",
            record_id: order_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({ "invoice_status": old_invoice_status }).to_string(),
            ),
            new_values: Some(
                serde_json::json!({ "invoice_status": new_invoice_status }).to_string(),
            ),
            changed_fields: vec!["invoice_status".to_string()],
            metadata: None,
        },
    );

    Ok(())
}
