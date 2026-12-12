//! Exercise both report commands against native paid register sales.
use std::time::Duration;

use serde_json::Value;
use spacetimedb::{ReducerContext, Table, Timestamp};

use super::helpers::seed_sibling_company;
use crate::accounting::financial_statements::{
    financial_report, generate_eu_vat_report, generate_financial_report, FinancialReport,
    GenerateEuVatReportParams,
};
use crate::accounting::journal_entries::{account_move, AccountMove};
use crate::accounting::tax_management::{
    account_tax, account_tax_group, create_account_tax, create_account_tax_group,
    CreateAccountTaxGroupParams, CreateAccountTaxParams,
};
use crate::inventory::product::{product, Product};
use crate::sales::pos_transactions::{
    close_pos_session, create_pos_order, open_pos_session, pos_order, pos_session,
    CreatePosOrderParams,
};
use crate::test_harness::OrgFixture;
use crate::types::{
    AccountMoveState, MoveType, ReportState, SessionState, TaxAmountType, TaxTypeUse,
};

fn configure_tax(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    liability: u64,
) -> Result<(u64, Vec<u64>), String> {
    let org = fixture.organization_id;
    let company = fixture.company_id;
    create_account_tax_group(
        ctx,
        org,
        company,
        CreateAccountTaxGroupParams {
            name: "Register VAT".into(),
            sequence: 10,
            preceding_subtotal: None,
            tax_payable_account_id: Some(liability),
            tax_receivable_account_id: None,
            advance_tax_payment_account_id: None,
            metadata: None,
        },
    )?;
    let group = ctx
        .db
        .account_tax_group()
        .iter()
        .find(|row| {
            row.organization_id == org && row.company_id == company && row.name == "Register VAT"
        })
        .ok_or("VAT test tax group missing")?;
    create_account_tax(
        ctx,
        org,
        company,
        CreateAccountTaxParams {
            name: "POS 21%".into(),
            description: None,
            type_tax_use: TaxTypeUse::Sale,
            amount_type: TaxAmountType::Percent,
            amount: 21.0,
            active: true,
            price_include: false,
            include_base_amount: false,
            is_base_affected: false,
            sequence: 10,
            tax_group_id: Some(group.id),
            country_id: None,
            country_code: None,
            tags: vec![],
            has_negative_factor: false,
            invoice_repartition_line_ids: vec![],
            refund_repartition_line_ids: vec![],
            metadata: None,
        },
    )?;
    let tax = ctx
        .db
        .account_tax()
        .iter()
        .find(|row| {
            row.organization_id == org
                && row.company_id == company
                && row.tax_group_id == Some(group.id)
        })
        .ok_or("VAT test tax missing")?;
    let item = ctx
        .db
        .product()
        .id()
        .find(&fixture.product_id)
        .ok_or("Missing VAT product")?;
    let previous_taxes = item.taxes_id;
    ctx.db.product().id().update(Product {
        taxes_id: vec![tax.id],
        ..item
    });
    Ok((tax.id, previous_taxes))
}

fn report(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    company: u64,
    date: Timestamp,
) -> Result<FinancialReport, String> {
    generate_eu_vat_report(
        ctx,
        fixture.organization_id,
        company,
        GenerateEuVatReportParams {
            name: "Register return".into(),
            date_from: date - Duration::from_micros(1),
            date_to: date,
            currency_id: fixture.currency_id,
            locale: "EU".into(),
        },
    )?;
    ctx.db
        .financial_report()
        .financial_report_by_company()
        .filter(&company)
        .filter(|row| {
            row.organization_id == fixture.organization_id && row.name == "Register return"
        })
        .max_by_key(|row| row.id)
        .ok_or_else(|| "VAT report not generated".into())
}

fn check(row: &FinancialReport, base: f64, tax: f64) -> Result<(), String> {
    let data: Value = serde_json::from_str(row.report_data.as_deref().ok_or("No VAT report data")?)
        .map_err(|error| error.to_string())?;
    if data["boxes"]["box_01_taxable_supplies"] != base
        || data["boxes"]["box_02_vat_due_on_sales"] != tax
        || data["summary"]["net_vat"] != tax
    {
        return Err(format!(
            "Incorrect register VAT report, expected {base} and {tax}: {data}"
        ));
    }
    Ok(())
}

pub fn assert_pos_vat(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    config_id: u64,
    liability: u64,
    mut sale: CreatePosOrderParams,
    mut refund: CreatePosOrderParams,
) -> Result<(), String> {
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let current = || report(ctx, fixture, company, ctx.timestamp);
    // The existing fixture contains one net untaxed unit after a partial return.
    check(&current()?, 20.0, 0.0)?;
    let (tax, previous_taxes) = configure_tax(ctx, fixture, liability)?;
    open_pos_session(ctx, org, config_id, 40.0)?;
    let session = ctx
        .db
        .pos_session()
        .session_by_organization()
        .filter(&org)
        .find(|row| row.config_id == config_id && row.state == SessionState::Opened)
        .ok_or("VAT session missing")?;
    for params in [&mut sale, &mut refund] {
        params.session_id = session.id;
        let line = &mut params.lines[0];
        line.tax_ids = vec![tax];
        line.tax_amount = line.qty * 4.2;
        params.payments[0].amount = line.qty * 24.2;
    }
    create_pos_order(ctx, org, sale)?;
    let original = ctx
        .db
        .pos_order()
        .pos_order_by_session()
        .filter(&session.id)
        .next()
        .ok_or("VAT sale missing")?;
    check(&current()?, 60.0, 8.4)?;
    let entry = ctx
        .db
        .account_move()
        .id()
        .find(&original.account_move.ok_or("Missing VAT sale entry")?)
        .ok_or("Missing VAT sale journal")?;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Draft,
        ..entry.clone()
    });
    check(&current()?, 20.0, 0.0)?;
    ctx.db.account_move().id().update(entry.clone());
    refund.lines[0].refunded_orderline_id = original.lines.first().copied();
    create_pos_order(ctx, org, refund.clone())?;
    create_pos_order(ctx, org, refund)?;
    close_pos_session(ctx, org, session.id, 64.2)?;
    let item = ctx
        .db
        .product()
        .id()
        .find(&fixture.product_id)
        .ok_or("Missing VAT product")?;
    ctx.db.product().id().update(Product {
        taxes_id: previous_taxes,
        ..item
    });
    let net = current()?;
    check(&net, 40.0, 4.2)?;

    // Verify that the general financial-report command produces identical boxes.
    let draft = ctx.db.financial_report().insert(FinancialReport {
        id: 0,
        state: ReportState::Draft,
        report_data: None,
        generated_by: None,
        generated_at: None,
        ..net
    });
    generate_financial_report(ctx, org, company, draft.id)?;
    check(
        &ctx.db
            .financial_report()
            .id()
            .find(&draft.id)
            .ok_or("VAT report missing")?,
        40.0,
        4.2,
    )?;
    check(
        &report(
            ctx,
            fixture,
            company,
            ctx.timestamp - Duration::from_micros(1),
        )?,
        0.0,
        0.0,
    )?;
    check(
        &report(
            ctx,
            fixture,
            seed_sibling_company(ctx, fixture)?,
            ctx.timestamp,
        )?,
        0.0,
        0.0,
    )?;

    // A cooled order still has its original scoped checkout and journal receipts.
    ctx.db.pos_order().id().delete(&original.id);
    check(&current()?, 40.0, 4.2)?;
    ctx.db.pos_order().insert(original);

    // Copying a reference or metadata cannot turn a manual journal into a POS
    // sale. An invoice is included exactly once via its existing header path.
    let copied = ctx.db.account_move().insert(AccountMove {
        id: 0,
        ..entry.clone()
    });
    let invoice = ctx.db.account_move().insert(AccountMove {
        id: 0,
        move_type: MoveType::OutInvoice,
        amount_untaxed: 10.0,
        amount_tax: 1.0,
        ..entry
    });
    check(&current()?, 50.0, 5.2)?;
    ctx.db.account_move().id().delete(&copied.id);
    ctx.db.account_move().id().delete(&invoice.id);
    Ok(())
}
