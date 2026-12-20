/// Purchase returns (vendor RMA) — create → confirm (OUT picking) → bill-linked proportional AP vendor credit.
use std::collections::BTreeMap;

use crate::core::business_changes::write_business_audit;
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::journal_entries::{
    account_move, account_move_line, insert_draft_account_move_line, AccountMove, AccountMoveLine,
};
use crate::accounting::line_params::blank_journal_line;
use crate::accounting::relations::{
    require_active_account, require_active_currency_id, require_active_journal,
    require_contact_in_scope,
};
use crate::core::organization::{company, require_company_in_organization};
use crate::core::reference::uom;
use crate::crm::contacts::contact;
use crate::helpers::{check_permission, next_doc_number, AuditLogParams};
use crate::inventory::product::product;
use crate::inventory::stock::{
    create_stock_move, create_stock_picking, stock_picking, CreateStockMoveParams,
    CreateStockPickingParams,
};
use crate::inventory::warehouse::warehouse;
use crate::purchasing::purchase_orders::{purchase_order, purchase_order_line};
use crate::purchasing::vendor_return_credit::{
    extract_posted_bill_source, merge_credit_move_metadata, parse_credit_move_metadata,
    parse_legacy_credit_source_bill_id, parse_request_metadata, plan_vendor_credit_from_bills,
    BillMoveLineInput, PostedBillSnapshot, PostedBillSource, PriorCreditState, ReturnLineInput,
    SourcePoLineInput, VendorCreditBlockReason, VendorCreditMoveLineMetadata, VendorCreditPlan,
    VendorCreditRequestMetadata, VendorCreditTaxLineMetadata,
};
use crate::types::{
    AccountInternalGroup, AccountMoveState, AccountTypeInternal, JournalType, MoveType,
    PaymentState, PoState,
};

// ── Tables ───────────────────────────────────────────────────────────────────

#[spacetimedb::table(
    accessor = purchase_return,
    public,
    index(accessor = purchase_return_by_organization, btree(columns = [organization_id])),
    index(accessor = purchase_return_by_company, btree(columns = [company_id]))
)]
pub struct PurchaseReturn {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub name: String,
    pub purchase_order_id: Option<u64>,
    pub partner_id: u64,
    pub state: String,
    pub return_reason: Option<String>,
    pub picking_id: Option<u64>,
    pub credit_move_id: Option<u64>,
    pub line_ids: Vec<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

#[spacetimedb::table(
    accessor = purchase_return_line,
    public,
    index(accessor = purchase_return_line_by_organization, btree(columns = [organization_id])),
    index(accessor = purchase_return_line_by_return, btree(columns = [purchase_return_id]))
)]
pub struct PurchaseReturnLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub purchase_return_id: u64,
    pub purchase_order_line_id: Option<u64>,
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub price_unit: f64,
    pub to_refund: bool,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePurchaseReturnLineParams {
    pub purchase_order_line_id: Option<u64>,
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub price_unit: f64,
    pub to_refund: bool,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePurchaseReturnParams {
    pub purchase_order_id: Option<u64>,
    pub partner_id: u64,
    pub return_reason: Option<String>,
    pub lines: Vec<CreatePurchaseReturnLineParams>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateVendorCreditFromPurchaseReturnParams {
    pub journal_id: u64,
    pub expense_account_id: u64,
    pub payable_account_id: u64,
    pub metadata: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn load_purchase_return(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_return_id: u64,
) -> Result<PurchaseReturn, String> {
    let record = ctx
        .db
        .purchase_return()
        .id()
        .find(&purchase_return_id)
        .ok_or("Purchase return not found")?;
    if record.organization_id != organization_id {
        return Err("Purchase return does not belong to this organization".to_string());
    }
    if record.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    Ok(record)
}

fn return_lines_for(ctx: &ReducerContext, purchase_return_id: u64) -> Vec<PurchaseReturnLine> {
    ctx.db
        .purchase_return_line()
        .purchase_return_line_by_return()
        .filter(&purchase_return_id)
        .collect()
}

fn require_return_product_and_uom(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: u64,
    uom_id: u64,
) -> Result<(), String> {
    let product = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Return product not found")?;
    if product.organization_id != organization_id {
        return Err("Return product does not belong to this organization".to_string());
    }
    if !product.active || !product.purchase_ok {
        return Err("Return product is inactive or not purchasable".to_string());
    }
    let uom = ctx
        .db
        .uom()
        .id()
        .find(&uom_id)
        .ok_or("Return UoM not found")?;
    if uom.organization_id != organization_id || !uom.is_active {
        return Err("Return UoM is outside the organization or inactive".to_string());
    }
    if uom_id != product.uom_id && uom_id != product.uom_po_id {
        return Err("Return UoM is incompatible with the product".to_string());
    }
    Ok(())
}

fn already_returned_quantity(ctx: &ReducerContext, purchase_order_line_id: u64) -> f64 {
    ctx.db
        .purchase_return_line()
        .iter()
        .filter(|line| line.purchase_order_line_id == Some(purchase_order_line_id))
        .filter(|line| {
            ctx.db
                .purchase_return()
                .id()
                .find(&line.purchase_return_id)
                .is_some_and(|parent| parent.state != "cancelled")
        })
        .map(|line| line.product_uom_qty)
        .sum()
}

fn source_return_warehouse(
    ctx: &ReducerContext,
    purchase_return: &PurchaseReturn,
) -> Result<u64, String> {
    let purchase_order_id = purchase_return.purchase_order_id.ok_or(
        "Unsourced purchase returns cannot be confirmed until a warehouse selector is supported",
    )?;
    let order = ctx
        .db
        .purchase_order()
        .id()
        .find(&purchase_order_id)
        .ok_or("Source purchase order not found")?;
    if order.organization_id != purchase_return.organization_id
        || order.company_id != purchase_return.company_id
    {
        return Err("Source purchase order scope does not match the return".to_string());
    }
    let receipt = ctx
        .db
        .stock_picking()
        .iter()
        .find(|picking| {
            picking.organization_id == purchase_return.organization_id
                && picking.company_id == purchase_return.company_id
                && picking.purchase_id == Some(purchase_order_id)
                && picking.picking_code.as_deref() == Some("incoming")
        })
        .ok_or("Source purchase order has no scoped incoming picking")?;
    ctx.db
        .warehouse()
        .iter()
        .find(|warehouse| {
            warehouse.organization_id == purchase_return.organization_id
                && warehouse.company_id == purchase_return.company_id
                && warehouse.is_active
                && [
                    Some(warehouse.lot_stock_id),
                    warehouse.wh_input_stock_loc_id,
                    warehouse.wh_qc_stock_loc_id,
                ]
                .contains(&Some(receipt.location_dest_id))
        })
        .map(|warehouse| warehouse.id)
        .ok_or_else(|| "Source receipt does not resolve to an active warehouse".to_string())
}

fn create_outgoing_return_picking(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_return: &PurchaseReturn,
    lines: &[PurchaseReturnLine],
) -> Result<u64, String> {
    let warehouse_id = source_return_warehouse(ctx, purchase_return)?;

    let stock_location =
        crate::inventory::stock::resolve_warehouse_stock_location(ctx, warehouse_id);
    let vendor_location =
        crate::inventory::stock::resolve_supplier_stock_location(ctx, organization_id, company_id)?;
    let order_label = purchase_return.name.clone();

    create_stock_picking(
        ctx,
        organization_id,
        CreateStockPickingParams {
            company_id: Some(company_id),
            name: format!("PRET/{order_label}"),
            picking_type_id: 2,
            location_id: stock_location,
            location_dest_id: vendor_location,
            move_type: "direct".to_string(),
            priority: "1".to_string(),
            partner_id: Some(purchase_return.partner_id),
            contact_id: None,
            scheduled_date: Some(ctx.timestamp),
            origin: Some(format!("VRMA/{order_label}")),
            note: purchase_return.return_reason.clone(),
            user_id: None,
            sale_id: None,
            purchase_id: purchase_return.purchase_order_id,
            group_id: None,
            is_locked: false,
            immediate_transfer: false,
            is_printed: false,
            is_return: true,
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
            product_id: lines.first().map(|l| l.product_id),
            lot_id: None,
            package_id: None,
            result_package_id: None,
            owner_id: None,
            display_lot_id: None,
            location_id_name: None,
            location_dest_id_name: None,
            picking_code: Some("outgoing".to_string()),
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
            metadata: Some(format!(
                r#"{{"purchase_return_id":{}}}"#,
                purchase_return.id
            )),
        },
    )?;

    let picking = ctx
        .db
        .stock_picking()
        .iter()
        .find(|p| {
            p.organization_id == organization_id
                && p.is_return
                && p.metadata.as_deref().is_some_and(|m: &str| {
                    m.contains(&format!("\"purchase_return_id\":{}", purchase_return.id))
                })
        })
        .ok_or("Purchase return picking not found after create")?;

    for (idx, line) in lines.iter().enumerate() {
        let product = ctx
            .db
            .product()
            .id()
            .find(&line.product_id)
            .ok_or("Product not found for purchase return line")?;

        create_stock_move(
            ctx,
            organization_id,
            CreateStockMoveParams {
                company_id: Some(company_id),
                name: format!("{} x {}", line.product_uom_qty, product.name),
                product_id: line.product_id,
                product_tmpl_id: line.product_id,
                product_uom: line.product_uom,
                product_uom_qty: line.product_uom_qty,
                location_id: stock_location,
                location_dest_id: vendor_location,
                date_expected: ctx.timestamp,
                move_type: "outgoing".to_string(),
                priority: "1".to_string(),
                reference: Some(format!("VRMA/{order_label}")),
                sequence: ((idx + 1) as i32) * 10,
                origin: Some(format!("VRMA/{order_label}")),
                note: purchase_return.return_reason.clone(),
                date: None,
                date_deadline: None,
                picking_id: Some(picking.id),
                picking_type_id: Some(2),
                partner_id: Some(purchase_return.partner_id),
                product_variant_id: None,
                group_id: None,
                rule_id: None,
                procure_method: "make_to_stock".to_string(),
                price_unit: line.price_unit,
                scrapped: false,
                to_refund: line.to_refund,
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
                purchase_line_id: line.purchase_order_line_id,
                need_release: false,
                release_ready: false,
                propagation_cancel: true,
                has_tracking: false,
                inventory_id: None,
                sale_line_id: None,
                lot_id: None,
                serial_id: None,
                package_id: None,
                result_package_id: None,
                owner_id: None,
                package_level_id: None,
                product_type: Some("product".to_string()),
                metadata: None,
            },
        )?;
    }

    Ok(picking.id)
}

// ── Reducers ─────────────────────────────────────────────────────────────────

#[reducer]
pub fn create_purchase_return(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreatePurchaseReturnParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    if params.lines.is_empty() {
        return Err("Purchase return must have at least one line".to_string());
    }

    let vendor = require_contact_in_scope(
        ctx,
        organization_id,
        company_id,
        params.partner_id,
        "purchase return vendor",
    )?;
    if !vendor.is_vendor || vendor.deleted_at.is_some() || vendor.merge_target_id.is_some() {
        return Err("Partner is not an active vendor".to_string());
    }

    let source_order = if let Some(po_id) = params.purchase_order_id {
        let order = ctx
            .db
            .purchase_order()
            .id()
            .find(&po_id)
            .ok_or("Purchase order not found")?;
        if order.organization_id != organization_id {
            return Err("Purchase order does not belong to this organization".to_string());
        }
        if order.company_id != company_id {
            return Err("Record does not belong to this company".to_string());
        }
        if order.partner_id != params.partner_id {
            return Err("Partner does not match the source purchase order".to_string());
        }
        if !matches!(order.state, PoState::Purchase | PoState::Done) {
            return Err("Source purchase order is not confirmed".to_string());
        }
        Some(order)
    } else {
        None
    };

    let mut validated_lines = Vec::with_capacity(params.lines.len());
    let mut pending_returned_by_po_line: BTreeMap<u64, f64> = BTreeMap::new();
    for line in &params.lines {
        if !line.product_uom_qty.is_finite() || line.product_uom_qty <= 0.0 {
            return Err("Return quantity must be a positive finite number".to_string());
        }
        if !line.price_unit.is_finite() || line.price_unit < 0.0 {
            return Err("Return price must be a non-negative finite number".to_string());
        }
        let validated = if let Some(pol_id) = line.purchase_order_line_id {
            let order = source_order
                .as_ref()
                .ok_or("A sourced return line requires a source purchase order")?;
            let source = ctx
                .db
                .purchase_order_line()
                .id()
                .find(&pol_id)
                .ok_or("Purchase order line not found")?;
            if source.organization_id != organization_id
                || source.company_id != company_id
                || source.order_id != order.id
            {
                return Err("Purchase order line does not belong to the source order scope".into());
            }
            if line.product_id != source.product_id
                || line.product_uom != source.product_uom
                || (line.price_unit - source.price_unit).abs() > 0.000_001
            {
                return Err("Sourced return product, UoM, and price must match the PO line".into());
            }
            let pending = pending_returned_by_po_line
                .get(&source.id)
                .copied()
                .unwrap_or(0.0);
            let eligible =
                source.qty_received - already_returned_quantity(ctx, source.id) - pending;
            if line.product_uom_qty > eligible + 0.000_001 {
                return Err("Return quantity exceeds the eligible received quantity".into());
            }
            *pending_returned_by_po_line.entry(source.id).or_insert(0.0) += line.product_uom_qty;
            CreatePurchaseReturnLineParams {
                purchase_order_line_id: Some(source.id),
                product_id: source.product_id,
                product_uom: source.product_uom,
                product_uom_qty: line.product_uom_qty,
                price_unit: source.price_unit,
                to_refund: line.to_refund,
            }
        } else {
            require_return_product_and_uom(
                ctx,
                organization_id,
                line.product_id,
                line.product_uom,
            )?;
            line.clone()
        };
        validated_lines.push(validated);
    }

    let name = next_doc_number(ctx, organization_id, "VRMA");
    let purchase_return = ctx.db.purchase_return().insert(PurchaseReturn {
        id: 0,
        organization_id,
        company_id,
        name,
        purchase_order_id: params.purchase_order_id,
        partner_id: params.partner_id,
        state: "draft".to_string(),
        return_reason: params.return_reason.clone(),
        picking_id: None,
        credit_move_id: None,
        line_ids: vec![],
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
    });

    let mut line_ids = Vec::with_capacity(params.lines.len());
    for line in &validated_lines {
        let row = ctx.db.purchase_return_line().insert(PurchaseReturnLine {
            id: 0,
            organization_id,
            company_id,
            purchase_return_id: purchase_return.id,
            purchase_order_line_id: line.purchase_order_line_id,
            product_id: line.product_id,
            product_uom: line.product_uom,
            product_uom_qty: line.product_uom_qty,
            price_unit: line.price_unit,
            to_refund: line.to_refund,
        });
        line_ids.push(row.id);
    }

    let return_id = purchase_return.id;
    let return_name = purchase_return.name.clone();
    ctx.db.purchase_return().id().update(PurchaseReturn {
        line_ids,
        ..purchase_return
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_purchase_return",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_return",
            record_id: return_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": return_name,
                    "partner_id": params.partner_id,
                    "purchase_order_id": params.purchase_order_id,
                    "line_count": validated_lines.len(),
                })
                .to_string(),
            ),
            changed_fields: vec![
                "name".to_string(),
                "partner_id".to_string(),
                "state".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Confirm purchase return: create OUT picking to vendor (stock out).
#[reducer]
pub fn confirm_purchase_return(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_return_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "purchase_order", "write")?;

    let purchase_return =
        load_purchase_return(ctx, organization_id, company_id, purchase_return_id)?;
    if purchase_return.state != "draft" {
        return Err("Only draft purchase returns can be confirmed".to_string());
    }

    let lines = return_lines_for(ctx, purchase_return_id);
    if lines.is_empty() {
        return Err("Purchase return has no lines".to_string());
    }

    let picking_id =
        create_outgoing_return_picking(ctx, organization_id, company_id, &purchase_return, &lines)?;

    let old_state = purchase_return.state.clone();
    ctx.db.purchase_return().id().update(PurchaseReturn {
        picking_id: Some(picking_id),
        state: "confirmed".to_string(),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..purchase_return
    });

    write_business_audit(
        ctx,
        organization_id,
        "confirm_purchase_return",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_return",
            record_id: purchase_return_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": old_state }).to_string()),
            new_values: Some(
                serde_json::json!({
                    "state": "confirmed",
                    "picking_id": picking_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string(), "picking_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

fn is_payable_move_line(line: &AccountMoveLine) -> bool {
    line.account_internal_type
        .as_deref()
        .is_some_and(|kind| kind.eq_ignore_ascii_case("payable"))
}

fn load_posted_bills_for_po(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    partner_id: u64,
    invoice_ids: &[u64],
) -> Result<Vec<PostedBillSource>, VendorCreditBlockReason> {
    let mut posted_bills = Vec::new();
    let mut seen_bill_ids = std::collections::BTreeSet::new();

    for &bill_id in invoice_ids {
        if !seen_bill_ids.insert(bill_id) {
            continue;
        }
        let Some(bill) = ctx.db.account_move().id().find(&bill_id) else {
            continue;
        };
        if bill.organization_id != organization_id
            || bill.company_id != company_id
            || bill.move_type != MoveType::InInvoice
            || bill.state != AccountMoveState::Posted
            || bill.partner_id != Some(partner_id)
        {
            continue;
        }
        let doc_currency =
            require_active_currency_id(ctx, bill.currency_id, "vendor bill document currency")
                .map_err(|detail| VendorCreditBlockReason::InvalidNumericEvidence { detail })?;
        let company_currency = require_active_currency_id(
            ctx,
            bill.company_currency_id,
            "vendor bill company currency",
        )
        .map_err(|detail| VendorCreditBlockReason::InvalidNumericEvidence { detail })?;

        let raw_lines: Vec<AccountMoveLine> = ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(&bill.id)
            .collect();
        let line_inputs: Vec<BillMoveLineInput> = raw_lines
            .into_iter()
            .map(|ml| BillMoveLineInput {
                id: ml.id,
                account_id: ml.account_id,
                is_payable: is_payable_move_line(&ml),
                name: ml.name,
                quantity: ml.quantity,
                price_unit: ml.price_unit,
                discount: ml.discount,
                price_subtotal: ml.price_subtotal,
                price_total: ml.price_total,
                debit: ml.debit,
                credit: ml.credit,
                tax_base_amount: ml.tax_base_amount,
                tax_line_id: ml.tax_line_id,
                tax_group_id: ml.tax_group_id,
                tax_ids: ml.tax_ids,
                exclude_from_invoice_tab: ml.exclude_from_invoice_tab,
                product_id: ml.product_id,
                product_uom_id: ml.product_uom_id,
                analytic_account_id: ml.analytic_account_id,
                analytic_tag_ids: ml.analytic_tag_ids,
            })
            .collect();

        let snapshot = PostedBillSnapshot {
            bill_id: bill.id,
            bill_name: bill.name,
            bill_ref: bill.ref_,
            journal_id: bill.journal_id,
            partner_id,
            currency_id: bill.currency_id,
            company_currency_id: bill.company_currency_id,
            currency_decimals: doc_currency.decimal_places,
            company_currency_decimals: company_currency.decimal_places,
            amount_tax: bill.amount_tax,
            lines: line_inputs,
        };
        posted_bills.push(extract_posted_bill_source(&snapshot)?);
    }

    Ok(posted_bills)
}

fn load_prior_credits_for_bills(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_order_id: u64,
    posted_bill_ids: &[u64],
) -> Result<PriorCreditState, VendorCreditBlockReason> {
    let mut state = PriorCreditState::default();
    let posted_bill_set: std::collections::BTreeSet<u64> =
        posted_bill_ids.iter().copied().collect();

    // Collect credit moves linked via PurchaseReturn rows on the same PO so even legacy
    // pre-FIN-03 credits (which lacked `source_bill_id` / `line_allocations`) block safely.
    let po_return_credit_moves: std::collections::BTreeSet<u64> = ctx
        .db
        .purchase_return()
        .purchase_return_by_company()
        .filter(&company_id)
        .filter(|ret| {
            ret.organization_id == organization_id
                && ret.purchase_order_id == Some(purchase_order_id)
                && ret.state != "cancelled"
        })
        .filter_map(|ret| ret.credit_move_id)
        .collect();

    for mv in ctx
        .db
        .account_move()
        .move_by_company()
        .filter(&company_id)
        .filter(|mv| {
            mv.organization_id == organization_id
                && mv.move_type == MoveType::InRefund
                && mv.state != AccountMoveState::Cancelled
        })
    {
        if let Some(meta) = parse_credit_move_metadata(mv.metadata.as_deref()) {
            if posted_bill_set.contains(&meta.source_bill_id) {
                state
                    .record_allocations(&meta.line_allocations)
                    .map_err(|detail| VendorCreditBlockReason::InvalidNumericEvidence { detail })?;
            }
            continue;
        }

        if let Some(legacy_bill_id) = parse_legacy_credit_source_bill_id(mv.metadata.as_deref()) {
            if posted_bill_set.contains(&legacy_bill_id) {
                state.mark_ambiguous_bill(legacy_bill_id, mv.id);
            }
            continue;
        }

        if po_return_credit_moves.contains(&mv.id) {
            for &bill_id in &posted_bill_set {
                state.mark_ambiguous_bill(bill_id, mv.id);
            }
        }
    }

    Ok(state)
}

fn set_credit_line_amounts(
    line: &mut AccountMoveLine,
    document_amount: f64,
    ledger_amount: f64,
    is_debit: bool,
) {
    let sign = if is_debit { 1.0 } else { -1.0 };
    line.price = document_amount;
    line.price_subtotal = document_amount;
    line.price_total = document_amount;
    line.debit = if is_debit { ledger_amount } else { 0.0 };
    line.credit = if is_debit { 0.0 } else { ledger_amount };
    line.balance = sign * ledger_amount;
    line.amount_currency = sign * document_amount;
    line.amount_residual = sign * ledger_amount;
    line.amount_residual_currency = sign * document_amount;
    line.debit_currency = if is_debit { document_amount } else { 0.0 };
    line.credit_currency = if is_debit { 0.0 } else { document_amount };
}

/// Preview the exact proportional vendor credit for a confirmed purchase return.
///
/// Fails closed with a structured [`VendorCreditBlockReason`] whenever bill-line linkage,
/// posted tax splits, account identities, or prior-credit capacity cannot be uniquely resolved.
pub fn preview_vendor_credit_for_purchase_return(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_return: &PurchaseReturn,
    refund_lines: &[PurchaseReturnLine],
    request_metadata: &VendorCreditRequestMetadata,
) -> Result<VendorCreditPlan, VendorCreditBlockReason> {
    let Some(po_id) = purchase_return.purchase_order_id else {
        return Err(VendorCreditBlockReason::MissingSourcePurchaseOrder);
    };
    let source_order = ctx.db.purchase_order().id().find(&po_id).ok_or_else(|| {
        VendorCreditBlockReason::MissingBillLineProvenance {
            purchase_return_line_id: refund_lines.first().map_or(0, |line| line.id),
            detail: format!("source purchase order {po_id} not found"),
        }
    })?;
    if source_order.organization_id != organization_id
        || source_order.company_id != company_id
        || source_order.partner_id != purchase_return.partner_id
    {
        return Err(VendorCreditBlockReason::MissingBillLineProvenance {
            purchase_return_line_id: refund_lines.first().map_or(0, |line| line.id),
            detail: "source purchase order scope or partner disagrees with purchase return".into(),
        });
    }

    let po_lines: Vec<SourcePoLineInput> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&po_id)
        .filter(|line| line.organization_id == organization_id && line.company_id == company_id)
        .map(|line| SourcePoLineInput {
            id: line.id,
            product_id: line.product_id,
            product_uom: line.product_uom,
            price_unit: line.price_unit,
            invoice_lines: line.invoice_lines,
        })
        .collect();

    let posted_bills = load_posted_bills_for_po(
        ctx,
        organization_id,
        company_id,
        purchase_return.partner_id,
        &source_order.invoice_ids,
    )?;

    let posted_bill_ids: Vec<u64> = posted_bills.iter().map(|bill| bill.bill_id).collect();
    let prior_credits =
        load_prior_credits_for_bills(ctx, organization_id, company_id, po_id, &posted_bill_ids)?;

    let return_inputs: Vec<ReturnLineInput> = refund_lines
        .iter()
        .map(|line| ReturnLineInput {
            id: line.id,
            purchase_order_line_id: line.purchase_order_line_id,
            product_id: line.product_id,
            product_uom: line.product_uom,
            product_uom_qty: line.product_uom_qty,
            price_unit: line.price_unit,
        })
        .collect();

    plan_vendor_credit_from_bills(
        Some(po_id),
        &return_inputs,
        &po_lines,
        &posted_bills,
        &prior_credits,
        request_metadata,
    )
}

/// Create a balanced bill-linked proportional AP vendor credit (`InRefund` draft)
/// from a confirmed purchase return using posted bill amounts, tax splits, and accounts.
#[reducer]
pub fn create_vendor_credit_from_purchase_return(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    purchase_return_id: u64,
    params: CreateVendorCreditFromPurchaseReturnParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    let purchase_return =
        load_purchase_return(ctx, organization_id, company_id, purchase_return_id)?;
    if purchase_return.credit_move_id.is_some() {
        return Ok(());
    }
    if purchase_return.state != "confirmed" {
        return Err(
            "Purchase return must be confirmed before creating a vendor credit".to_string(),
        );
    }

    let refund_lines: Vec<_> = return_lines_for(ctx, purchase_return_id)
        .into_iter()
        .filter(|l| l.to_refund)
        .collect();
    if refund_lines.is_empty() {
        return Err("No purchase return lines marked for refund".to_string());
    }

    // Validate caller-supplied account/journal params in scope (prevents cross-tenant injection).
    let param_journal = require_active_journal(
        ctx,
        organization_id,
        company_id,
        params.journal_id,
        "vendor credit",
    )?;
    if param_journal.type_ != JournalType::Purchase {
        return Err("Vendor credit requires an active purchase journal".to_string());
    }
    let param_expense_account = require_active_account(
        ctx,
        organization_id,
        company_id,
        params.expense_account_id,
        "vendor credit expense",
    )?;
    if param_expense_account.internal_group != Some(AccountInternalGroup::Expense) {
        return Err("Vendor credit expense account must have the expense role".to_string());
    }
    let param_payable_account = require_active_account(
        ctx,
        organization_id,
        company_id,
        params.payable_account_id,
        "vendor credit payable",
    )?;
    if param_payable_account.internal_type != Some(AccountTypeInternal::Payable) {
        return Err("Vendor credit payable account must have the payable role".to_string());
    }

    let _company_row = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let request_metadata =
        parse_request_metadata(params.metadata.as_deref()).map_err(|err| err.to_string())?;
    let plan = preview_vendor_credit_for_purchase_return(
        ctx,
        organization_id,
        company_id,
        &purchase_return,
        &refund_lines,
        &request_metadata,
    )
    .map_err(|err| err.to_string())?;

    // Verify all resolved posted-bill accounts and journal are still active in scope.
    let bill_journal = require_active_journal(
        ctx,
        organization_id,
        company_id,
        plan.journal_id,
        "posted vendor bill journal",
    )?;
    if bill_journal.type_ != JournalType::Purchase {
        return Err("Posted vendor bill journal must be a purchase journal".to_string());
    }
    let bill_payable_account = require_active_account(
        ctx,
        organization_id,
        company_id,
        plan.payable_account_id,
        "posted vendor bill payable",
    )?;
    if bill_payable_account.internal_type != Some(AccountTypeInternal::Payable) {
        return Err("Posted vendor bill payable account must have the payable role".to_string());
    }
    for exp in &plan.expense_lines {
        let acct = require_active_account(
            ctx,
            organization_id,
            company_id,
            exp.expense_account_id,
            "posted vendor bill expense",
        )?;
        if matches!(
            acct.internal_type,
            Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
        ) {
            return Err(
                "Posted vendor bill expense account cannot be receivable or payable".to_string(),
            );
        }
    }
    for tax in &plan.tax_lines {
        let acct = require_active_account(
            ctx,
            organization_id,
            company_id,
            tax.tax_account_id,
            "posted vendor bill tax",
        )?;
        if matches!(
            acct.internal_type,
            Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
        ) {
            return Err(
                "Posted vendor bill tax account cannot be receivable or payable".to_string(),
            );
        }
    }

    let partner_display_name = ctx
        .db
        .contact()
        .id()
        .find(&purchase_return.partner_id)
        .map(|c| c.display_name.clone());

    let canonical_metadata =
        plan.build_move_metadata(purchase_return_id, purchase_return.purchase_order_id);
    let merged_metadata =
        merge_credit_move_metadata(params.metadata.as_deref(), &canonical_metadata)?;

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: plan
            .source_bill_ref
            .clone()
            .or_else(|| Some(plan.source_bill_name.clone())),
        move_type: MoveType::InRefund,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some(format!("VRMA{purchase_return_id}")),
        invoice_partner_display_name: partner_display_name.clone(),
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(purchase_return.partner_id),
        commercial_partner_id: Some(purchase_return.partner_id),
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: plan.journal_id,
        currency_id: plan.currency_id,
        company_currency_id: plan.company_currency_id,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: bill_journal.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some(merged_metadata),
    });

    let mut sequence = 0_u32;
    for planned_expense in &plan.expense_lines {
        let product = ctx
            .db
            .product()
            .id()
            .find(&planned_expense.product_id)
            .ok_or("Product not found")?;

        let line_meta = serde_json::to_string(&VendorCreditMoveLineMetadata {
            purchase_return_id,
            purchase_return_line_id: planned_expense.purchase_return_line_id,
            purchase_order_line_id: planned_expense.purchase_order_line_id,
            source_bill_id: plan.source_bill_id,
            source_bill_line_id: planned_expense.source_bill_line_id,
        })
        .map_err(|err| format!("failed to serialize credit expense line metadata: {err}"))?;

        let mut expense =
            blank_journal_line(planned_expense.expense_account_id, product.name.clone());
        // Vendor credit (InRefund): credit expense, credit input tax, debit payable.
        expense.credit = planned_expense.subtotal_ledger;
        expense.debit = 0.0;
        expense.sequence = sequence;
        expense.quantity = planned_expense.quantity;
        expense.price_unit = planned_expense.price_unit;
        expense.discount = planned_expense.discount;
        expense.tax_ids = planned_expense.tax_ids.clone();
        expense.partner_id = Some(purchase_return.partner_id);
        expense.product_id = Some(planned_expense.product_id);
        expense.product_uom_id = Some(planned_expense.product_uom_id);
        expense.analytic_account_id = planned_expense.analytic_account_id;
        expense.analytic_tag_ids = planned_expense.analytic_tag_ids.clone();
        expense.metadata = Some(line_meta);

        let mut created = insert_draft_account_move_line(ctx, &move_record, expense)?;
        set_credit_line_amounts(
            &mut created,
            planned_expense.subtotal_doc,
            planned_expense.subtotal_ledger,
            false,
        );
        created.price_total = planned_expense.total_doc;
        ctx.db.account_move_line().id().update(created);
        sequence += 1;
    }

    for planned_tax in &plan.tax_lines {
        let tax_meta = serde_json::to_string(&VendorCreditTaxLineMetadata {
            purchase_return_id,
            source_bill_id: plan.source_bill_id,
            source_tax_line_id: planned_tax.source_tax_line_id,
            tax_id: planned_tax.tax_id,
        })
        .map_err(|err| format!("failed to serialize credit tax line metadata: {err}"))?;

        let mut tax_line = blank_journal_line(planned_tax.tax_account_id, planned_tax.name.clone());
        tax_line.credit = planned_tax.amount_ledger;
        tax_line.debit = 0.0;
        tax_line.sequence = sequence;
        tax_line.quantity = 1.0;
        tax_line.price_unit = planned_tax.amount_doc;
        tax_line.partner_id = Some(purchase_return.partner_id);
        tax_line.tax_line_id = Some(planned_tax.tax_id);
        tax_line.tax_group_id = planned_tax.tax_group_id;
        tax_line.exclude_from_invoice_tab = true;
        tax_line.metadata = Some(tax_meta);

        let mut created = insert_draft_account_move_line(ctx, &move_record, tax_line)?;
        set_credit_line_amounts(
            &mut created,
            planned_tax.amount_doc,
            planned_tax.amount_ledger,
            false,
        );
        created.tax_base_amount = planned_tax.base_doc;
        ctx.db.account_move_line().id().update(created);
        sequence += 1;
    }

    let mut payable = blank_journal_line(
        plan.payable_account_id,
        partner_display_name
            .clone()
            .unwrap_or_else(|| "Accounts Payable".to_string()),
    );
    payable.debit = plan.amount_total_ledger;
    payable.credit = 0.0;
    payable.sequence = sequence;
    payable.quantity = 1.0;
    payable.price_unit = plan.amount_total_doc;
    payable.partner_id = Some(purchase_return.partner_id);
    payable.exclude_from_invoice_tab = true;
    let mut created_payable = insert_draft_account_move_line(ctx, &move_record, payable)?;
    set_credit_line_amounts(
        &mut created_payable,
        plan.amount_total_doc,
        plan.amount_total_ledger,
        true,
    );
    ctx.db.account_move_line().id().update(created_payable);

    ctx.db.account_move().id().update(AccountMove {
        amount_untaxed: plan.amount_untaxed_doc,
        amount_tax: plan.amount_tax_doc,
        amount_total: plan.amount_total_doc,
        amount_residual: plan.amount_total_doc,
        amount_untaxed_signed: plan.amount_untaxed_ledger,
        amount_tax_signed: plan.amount_tax_ledger,
        amount_total_signed: plan.amount_total_ledger,
        amount_total_in_currency_signed: plan.amount_total_doc,
        amount_residual_signed: plan.amount_total_ledger,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record.clone()
    });

    let old_state = purchase_return.state.clone();
    ctx.db.purchase_return().id().update(PurchaseReturn {
        credit_move_id: Some(move_record.id),
        state: "refunded".to_string(),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..purchase_return
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_vendor_credit_from_purchase_return",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "purchase_return",
            record_id: purchase_return_id,
            action: "UPDATE",
            old_values: Some(serde_json::json!({ "state": old_state }).to_string()),
            new_values: Some(
                serde_json::json!({
                    "state": "refunded",
                    "credit_move_id": move_record.id,
                    "source_bill_id": plan.source_bill_id,
                    "amount_untaxed": plan.amount_untaxed_doc,
                    "amount_tax": plan.amount_tax_doc,
                    "amount_total": plan.amount_total_doc,
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string(), "credit_move_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}
