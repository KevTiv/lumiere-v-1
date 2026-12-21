//! Persisted Phase 1 proof for purchase returns, vendor credits, and integration intents.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::chart_of_accounts::{account_account, AccountAccount};
use crate::accounting::journal_entries::{
    account_move, account_move_line, create_bill_from_purchase_order, post_invoice,
    CreateBillFromPurchaseOrderParams,
};
use crate::accounting::line_params::blank_journal_line;
use crate::accounting::tax_management::{
    account_tax, account_tax_group, AccountTax, AccountTaxGroup,
};
use crate::core::organization::{organization_settings, OrganizationSettings};
use crate::purchasing::procurement_advanced::{
    create_consignment_agreement, create_purchasing_integration_intent,
    purchasing_integration_intent, record_purchasing_integration_result,
    CreateConsignmentAgreementParams, CreatePurchasingIntegrationIntentParams,
    RecordPurchasingIntegrationResultParams,
};
use crate::purchasing::purchase_orders::{
    add_purchase_order_line, confirm_purchase_order, create_purchase_order, purchase_order,
    purchase_order_line, receive_po_line, AddPurchaseOrderLineParams, CreatePurchaseOrderParams,
};
use crate::purchasing::purchase_returns::{
    confirm_purchase_return, create_purchase_return, create_vendor_credit_from_purchase_return,
    purchase_return, CreatePurchaseReturnLineParams, CreatePurchaseReturnParams,
    CreateVendorCreditFromPurchaseReturnParams,
};
use crate::purchasing::PURCHASING_RI_PHASE0_UNSAFE_ACTIONS_FLAG;
use crate::test_harness::{PurchasingIntegrityFixture, PurchasingIntegrityScope};
use crate::types::{AccountInternalGroup, TaxAmountType, TaxTypeUse};

fn enable_phase1_actions(ctx: &ReducerContext, scope: &PurchasingIntegrityScope) {
    match ctx
        .db
        .organization_settings()
        .organization_id()
        .find(&scope.organization_id)
    {
        Some(settings) => {
            let mut feature_flags = settings.feature_flags.clone();
            if !feature_flags
                .iter()
                .any(|flag| flag == PURCHASING_RI_PHASE0_UNSAFE_ACTIONS_FLAG)
            {
                feature_flags.push(PURCHASING_RI_PHASE0_UNSAFE_ACTIONS_FLAG.to_string());
            }
            ctx.db
                .organization_settings()
                .organization_id()
                .update(OrganizationSettings {
                    feature_flags,
                    updated_at: ctx.timestamp,
                    ..settings
                });
        }
        None => {
            ctx.db.organization_settings().insert(OrganizationSettings {
                organization_id: scope.organization_id,
                module_config: None,
                feature_flags: vec![PURCHASING_RI_PHASE0_UNSAFE_ACTIONS_FLAG.to_string()],
                integration_keys: None,
                updated_at: ctx.timestamp,
                metadata: Some(r#"{"test":"purchasing-phase1"}"#.to_string()),
            });
        }
    }
}

pub fn test_phase1_returns_credits_and_integrations(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = PurchasingIntegrityFixture::seed_for_posting(ctx)?;
    let scope = &fixture.primary;
    enable_phase1_actions(ctx, scope);

    let origin = format!("phase1-return-{}", scope.company_id);
    create_purchase_order(
        ctx,
        scope.organization_id,
        CreatePurchaseOrderParams {
            company_id: Some(scope.company_id),
            partner_id: scope.vendor_id,
            currency_id: scope.currency_id,
            origin: Some(origin.clone()),
            partner_ref: None,
            notes: None,
            date_planned: Some(ctx.timestamp),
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
            metadata: Some(r#"{"test":"phase1-return-source"}"#.to_string()),
        },
    )?;
    let order = ctx
        .db
        .purchase_order()
        .iter()
        .find(|order| {
            order.organization_id == scope.organization_id
                && order.company_id == scope.company_id
                && order.origin.as_deref() == Some(origin.as_str())
        })
        .ok_or("Phase 1 source PO not found")?;
    add_purchase_order_line(
        ctx,
        scope.organization_id,
        order.id,
        AddPurchaseOrderLineParams {
            product_id: scope.product_id,
            quantity: 5.0,
            uom_id: scope.uom_id,
            price_unit: 37.25,
            discount: 0.0,
            tax_ids: vec![],
            name: Some("distinctive received cartons".to_string()),
            sequence: Some(17),
            display_type: None,
            product_variant_id: None,
            account_analytic_id: None,
            date_planned: Some(ctx.timestamp),
            propagate_cancel: Some(true),
            lot_id: None,
            metadata: None,
        },
    )?;
    let line = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order.id)
        .next()
        .ok_or("Phase 1 source PO line not found")?;
    confirm_purchase_order(ctx, scope.organization_id, order.id)?;
    receive_po_line(ctx, scope.organization_id, line.id, 2.0, None)?;

    let substitution = create_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        CreatePurchaseReturnParams {
            purchase_order_id: Some(order.id),
            partner_id: scope.vendor_id,
            return_reason: Some("substitution rejection".to_string()),
            lines: vec![CreatePurchaseReturnLineParams {
                purchase_order_line_id: Some(line.id),
                product_id: fixture.foreign.product_id,
                product_uom: scope.uom_id,
                product_uom_qty: 1.0,
                price_unit: 37.25,
                to_refund: true,
            }],
        },
    );
    if substitution.is_ok() {
        return Err("Sourced return accepted a substituted foreign product".to_string());
    }

    let excessive = create_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        CreatePurchaseReturnParams {
            purchase_order_id: Some(order.id),
            partner_id: scope.vendor_id,
            return_reason: Some("quantity rejection".to_string()),
            lines: vec![CreatePurchaseReturnLineParams {
                purchase_order_line_id: Some(line.id),
                product_id: scope.product_id,
                product_uom: scope.uom_id,
                product_uom_qty: 3.0,
                price_unit: 37.25,
                to_refund: true,
            }],
        },
    );
    if excessive.is_ok() {
        return Err("Sourced return exceeded the received quantity".to_string());
    }

    create_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        CreatePurchaseReturnParams {
            purchase_order_id: Some(order.id),
            partner_id: scope.vendor_id,
            return_reason: Some("damaged cartons".to_string()),
            lines: vec![CreatePurchaseReturnLineParams {
                purchase_order_line_id: Some(line.id),
                product_id: scope.product_id,
                product_uom: scope.uom_id,
                product_uom_qty: 2.0,
                price_unit: 37.25,
                to_refund: true,
            }],
        },
    )?;
    let purchase_return = ctx
        .db
        .purchase_return()
        .iter()
        .find(|record| {
            record.organization_id == scope.organization_id
                && record.purchase_order_id == Some(order.id)
                && record.return_reason.as_deref() == Some("damaged cartons")
        })
        .ok_or("Phase 1 purchase return not found")?;
    confirm_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        purchase_return.id,
    )?;

    let credit_params = CreateVendorCreditFromPurchaseReturnParams {
        journal_id: scope.journal_id,
        expense_account_id: scope.expense_account_id,
        payable_account_id: scope.payable_account_id,
        metadata: Some(r#"{"test":"phase1-vendor-credit"}"#.to_string()),
    };
    // FIN-03 fail-closed: cannot create an automated vendor credit before a posted vendor bill exists.
    let unbilled_credit = create_vendor_credit_from_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        purchase_return.id,
        credit_params.clone(),
    );
    if unbilled_credit.is_ok() {
        return Err("Vendor credit succeeded without a posted source vendor bill".to_string());
    }

    // Create and post the canonical vendor bill for the 2 received cartons before issuing the credit.
    create_bill_from_purchase_order(
        ctx,
        scope.organization_id,
        order.id,
        CreateBillFromPurchaseOrderParams {
            journal_id: scope.journal_id,
            default_expense_account_id: scope.expense_account_id,
            invoice_date: ctx.timestamp,
            expense_line: blank_journal_line(scope.expense_account_id, String::new()),
            payable_line: blank_journal_line(scope.payable_account_id, String::new()),
            metadata: Some(r#"{"test":"phase1-vendor-bill"}"#.to_string()),
        },
    )?;
    let source_bill_id = ctx
        .db
        .purchase_order()
        .id()
        .find(&order.id)
        .and_then(|po| po.invoice_ids.last().copied())
        .ok_or("Phase 1 vendor bill was not linked to PO")?;
    post_invoice(
        ctx,
        scope.organization_id,
        source_bill_id,
        scope.expense_account_id,
        scope.expense_account_id,
    )?;

    create_vendor_credit_from_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        purchase_return.id,
        credit_params.clone(),
    )?;
    let credited = ctx
        .db
        .purchase_return()
        .id()
        .find(&purchase_return.id)
        .ok_or("Credited purchase return missing")?;
    let move_id = credited
        .credit_move_id
        .ok_or("Vendor credit was not linked")?;
    let lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .collect();
    let debit: f64 = lines.iter().map(|line| line.debit).sum();
    let credit: f64 = lines.iter().map(|line| line.credit).sum();
    if lines.len() != 2 || (debit - credit).abs() > 0.000_001 {
        return Err("Vendor credit lines are not exactly balanced".to_string());
    }
    let move_count_before = ctx
        .db
        .account_move()
        .iter()
        .filter(|record| {
            record.invoice_origin.as_deref() == Some(&format!("VRMA{}", purchase_return.id))
        })
        .count();
    create_vendor_credit_from_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        purchase_return.id,
        credit_params,
    )?;
    let move_count_after = ctx
        .db
        .account_move()
        .iter()
        .filter(|record| {
            record.invoice_origin.as_deref() == Some(&format!("VRMA{}", purchase_return.id))
        })
        .count();
    if move_count_before != 1 || move_count_after != 1 {
        return Err("Vendor-credit retry created a duplicate move".to_string());
    }

    let cross_company_consignment = create_consignment_agreement(
        ctx,
        scope.organization_id,
        fixture.cross_company_id,
        CreateConsignmentAgreementParams {
            name: "cross-company-consignment".to_string(),
            partner_id: scope.vendor_id,
            product_id: scope.product_id,
            warehouse_id: scope.warehouse_id,
            metadata: None,
        },
    );
    if cross_company_consignment.is_ok() {
        return Err("Advanced procurement accepted cross-company relations".to_string());
    }

    let intent_params = CreatePurchasingIntegrationIntentParams {
        provider: "DistinctiveProvider".to_string(),
        intent_type: "VendorCreditExport".to_string(),
        purchase_order_id: Some(order.id),
        idempotency_key: format!("phase1:{}:{}", scope.company_id, order.id),
        request_payload: Some(r#"{"credit":"distinctive"}"#.to_string()),
        metadata: None,
    };
    create_purchasing_integration_intent(
        ctx,
        scope.organization_id,
        scope.company_id,
        intent_params.clone(),
    )?;
    create_purchasing_integration_intent(
        ctx,
        scope.organization_id,
        scope.company_id,
        intent_params.clone(),
    )?;
    let intents: Vec<_> = ctx
        .db
        .purchasing_integration_intent()
        .iter()
        .filter(|intent| {
            intent.organization_id == scope.organization_id
                && intent.company_id == scope.company_id
                && intent.idempotency_key == intent_params.idempotency_key
        })
        .collect();
    if intents.len() != 1 {
        return Err("Integration-intent retry did not preserve one durable row".to_string());
    }
    let mut conflicting = intent_params;
    conflicting.request_payload = Some(r#"{"credit":"changed"}"#.to_string());
    if create_purchasing_integration_intent(
        ctx,
        scope.organization_id,
        scope.company_id,
        conflicting,
    )
    .is_ok()
    {
        return Err("Integration idempotency tuple accepted a conflicting payload".to_string());
    }
    record_purchasing_integration_result(
        ctx,
        scope.organization_id,
        scope.company_id,
        intents[0].id,
        RecordPurchasingIntegrationResultParams {
            status: "succeeded".to_string(),
            external_reference: Some("EXT-PHASE1-947".to_string()),
            last_error: None,
            metadata: None,
        },
    )?;
    if record_purchasing_integration_result(
        ctx,
        scope.organization_id,
        scope.company_id,
        intents[0].id,
        RecordPurchasingIntegrationResultParams {
            status: "failed".to_string(),
            external_reference: None,
            last_error: Some("late failure".to_string()),
            metadata: None,
        },
    )
    .is_ok()
    {
        return Err("Terminal integration intent accepted an illegal transition".to_string());
    }

    Ok(())
}

/// FIN-03 in-module proof: taxed vendor bill (100 + 18 tax) -> half return credit (50 + 9),
/// exact accounts from posted bill, repeat-return cap, and posting via `post_invoice`.
pub fn test_fin03_taxed_bill_linked_vendor_credit(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = PurchasingIntegrityFixture::seed_for_posting(ctx)?;
    let scope = &fixture.primary;
    enable_phase1_actions(ctx, scope);

    let input_tax_account = ctx.db.account_account().insert(AccountAccount {
        id: 0,
        code: format!("IT-FIN03-{}", scope.company_id),
        name: "Input VAT 18%".to_string(),
        internal_type: None,
        internal_group: Some(AccountInternalGroup::Asset),
        ..ctx
            .db
            .account_account()
            .id()
            .find(&scope.expense_account_id)
            .ok_or("expense account template missing")?
    });
    let tax_group = ctx.db.account_tax_group().insert(AccountTaxGroup {
        id: 0,
        organization_id: scope.organization_id,
        company_id: scope.company_id,
        name: "FIN03 Input VAT".to_string(),
        sequence: 1,
        preceding_subtotal: None,
        tax_payable_account_id: None,
        tax_receivable_account_id: Some(input_tax_account.id),
        advance_tax_payment_account_id: None,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: None,
        write_date: None,
        metadata: None,
    });
    let vat_tax = ctx.db.account_tax().insert(AccountTax {
        id: 0,
        organization_id: scope.organization_id,
        company_id: scope.company_id,
        name: "VAT 18%".to_string(),
        description: None,
        type_tax_use: TaxTypeUse::Purchase,
        amount_type: TaxAmountType::Percent,
        amount: 18.0,
        active: true,
        price_include: false,
        include_base_amount: false,
        is_base_affected: false,
        sequence: 1,
        tax_group_id: Some(tax_group.id),
        country_id: None,
        country_code: None,
        tags: vec![],
        has_negative_factor: false,
        invoice_repartition_line_ids: vec![],
        refund_repartition_line_ids: vec![],
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: None,
        write_date: None,
        metadata: None,
    });

    let origin = format!("fin03-taxed-{}", scope.company_id);
    create_purchase_order(
        ctx,
        scope.organization_id,
        CreatePurchaseOrderParams {
            company_id: Some(scope.company_id),
            partner_id: scope.vendor_id,
            currency_id: scope.currency_id,
            origin: Some(origin.clone()),
            partner_ref: Some("VINV-FIN03".to_string()),
            notes: None,
            date_planned: Some(ctx.timestamp),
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
            metadata: Some(r#"{"test":"fin03-taxed-po"}"#.to_string()),
        },
    )?;
    let order = ctx
        .db
        .purchase_order()
        .iter()
        .find(|po| {
            po.organization_id == scope.organization_id
                && po.company_id == scope.company_id
                && po.origin.as_deref() == Some(origin.as_str())
        })
        .ok_or("FIN-03 PO not found")?;
    add_purchase_order_line(
        ctx,
        scope.organization_id,
        order.id,
        AddPurchaseOrderLineParams {
            product_id: scope.product_id,
            quantity: 2.0,
            uom_id: scope.uom_id,
            price_unit: 50.0,
            discount: 0.0,
            tax_ids: vec![vat_tax.id],
            name: Some("FIN-03 taxed units".to_string()),
            sequence: Some(10),
            display_type: None,
            product_variant_id: None,
            account_analytic_id: None,
            date_planned: Some(ctx.timestamp),
            propagate_cancel: Some(true),
            lot_id: None,
            metadata: None,
        },
    )?;
    let po_line = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&order.id)
        .next()
        .ok_or("FIN-03 PO line not found")?;
    confirm_purchase_order(ctx, scope.organization_id, order.id)?;
    receive_po_line(ctx, scope.organization_id, po_line.id, 2.0, None)?;

    let mut bill_expense_line = blank_journal_line(scope.expense_account_id, String::new());
    bill_expense_line.tax_ids = vec![vat_tax.id];
    create_bill_from_purchase_order(
        ctx,
        scope.organization_id,
        order.id,
        CreateBillFromPurchaseOrderParams {
            journal_id: scope.journal_id,
            default_expense_account_id: scope.expense_account_id,
            invoice_date: ctx.timestamp,
            expense_line: bill_expense_line,
            payable_line: blank_journal_line(scope.payable_account_id, String::new()),
            metadata: Some(r#"{"test":"fin03-taxed-bill"}"#.to_string()),
        },
    )?;
    let bill_id = ctx
        .db
        .purchase_order()
        .id()
        .find(&order.id)
        .and_then(|po| po.invoice_ids.last().copied())
        .ok_or("FIN-03 bill not linked")?;
    post_invoice(
        ctx,
        scope.organization_id,
        bill_id,
        scope.expense_account_id,
        scope.expense_account_id,
    )?;

    // Half return: 1 of 2 units on a 100 + 18 tax bill -> expects 50 + 9 = 59 vendor credit.
    create_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        CreatePurchaseReturnParams {
            purchase_order_id: Some(order.id),
            partner_id: scope.vendor_id,
            return_reason: Some("fin03-half-return".to_string()),
            lines: vec![CreatePurchaseReturnLineParams {
                purchase_order_line_id: Some(po_line.id),
                product_id: scope.product_id,
                product_uom: scope.uom_id,
                product_uom_qty: 1.0,
                price_unit: 50.0,
                to_refund: true,
            }],
        },
    )?;
    let half_return = ctx
        .db
        .purchase_return()
        .iter()
        .find(|r| {
            r.organization_id == scope.organization_id
                && r.purchase_order_id == Some(order.id)
                && r.return_reason.as_deref() == Some("fin03-half-return")
        })
        .ok_or("FIN-03 half return missing")?;
    confirm_purchase_return(ctx, scope.organization_id, scope.company_id, half_return.id)?;
    create_vendor_credit_from_purchase_return(
        ctx,
        scope.organization_id,
        scope.company_id,
        half_return.id,
        CreateVendorCreditFromPurchaseReturnParams {
            journal_id: scope.journal_id,
            expense_account_id: scope.expense_account_id,
            payable_account_id: scope.payable_account_id,
            metadata: None,
        },
    )?;

    let credit_move_id = ctx
        .db
        .purchase_return()
        .id()
        .find(&half_return.id)
        .and_then(|r| r.credit_move_id)
        .ok_or("FIN-03 credit move not linked")?;
    let credit_move = ctx
        .db
        .account_move()
        .id()
        .find(&credit_move_id)
        .ok_or("FIN-03 credit move missing")?;
    if (credit_move.amount_untaxed - 50.0).abs() > 1e-6
        || (credit_move.amount_tax - 9.0).abs() > 1e-6
        || (credit_move.amount_total - 59.0).abs() > 1e-6
    {
        return Err(format!(
            "FIN-03 half credit totals incorrect: untaxed={}, tax={}, total={}",
            credit_move.amount_untaxed, credit_move.amount_tax, credit_move.amount_total
        ));
    }

    let credit_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&credit_move_id)
        .collect();
    let has_tax_account = credit_lines.iter().any(|line| {
        line.tax_line_id == Some(vat_tax.id)
            && line.account_id == input_tax_account.id
            && (line.credit - 9.0).abs() < 1e-6
    });
    let has_expense_credit = credit_lines.iter().any(|line| {
        line.product_id == Some(scope.product_id)
            && line.account_id == scope.expense_account_id
            && (line.credit - 50.0).abs() < 1e-6
    });
    let has_payable_debit = credit_lines.iter().any(|line| {
        line.account_id == scope.payable_account_id && (line.debit - 59.0).abs() < 1e-6
    });
    if credit_lines.len() != 3 || !has_tax_account || !has_expense_credit || !has_payable_debit {
        return Err(
            "FIN-03 credit lines did not preserve posted expense/tax/payable accounts and amounts"
                .to_string(),
        );
    }

    // Verify posting the generated vendor credit preserves exact totals and balance.
    post_invoice(
        ctx,
        scope.organization_id,
        credit_move_id,
        scope.expense_account_id,
        scope.expense_account_id,
    )?;
    let posted_credit = ctx
        .db
        .account_move()
        .id()
        .find(&credit_move_id)
        .ok_or("FIN-03 posted credit missing")?;
    if (posted_credit.amount_untaxed - 50.0).abs() > 1e-6
        || (posted_credit.amount_tax - 9.0).abs() > 1e-6
        || (posted_credit.amount_total - 59.0).abs() > 1e-6
    {
        return Err("FIN-03 posted credit totals drifted on post_invoice".to_string());
    }

    Ok(())
}
