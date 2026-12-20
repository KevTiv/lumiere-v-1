//! Dev seed section: `accounting_tax_analytic`.

use super::state::{SeedRef, SeedState};
use crate::accounting::analytic_accounting::{
    account_analytic_account, account_analytic_distribution_model, account_analytic_line,
    AccountAnalyticAccount, AccountAnalyticDistributionModel, AccountAnalyticLine,
};
use crate::accounting::tax_management::{
    account_tax, account_tax_group, tax_deadline, tax_jurisdiction, tax_schedule, AccountTax,
    AccountTaxGroup, TaxDeadline, TaxJurisdiction, TaxSchedule,
};
use crate::types::{TaxAmountType, TaxDeadlineStatus, TaxDeadlineType, TaxTypeUse};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_accounting_tax_analytic(
    ctx: &ReducerContext,
    state: &mut SeedState,
) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let company_id = state.company_id;
    let contact_acme = state.contact_acme;
    let cat_electronics = state.cat_electronics;
    let product_laptop = &state.product_laptop;
    let acc_ar = &state.acc_ar;
    let acc_ap = state.acc_ap;
    let acc_revenue = &state.acc_revenue;
    let invoice1 = state.invoice1;
    let payment1 = state.payment1;

    // ── 5.6 Tax Management ────────────────────────────────────────────────────
    let tax_group_vat = ctx.db.account_tax_group().insert(AccountTaxGroup {
        id: 0,
        organization_id: org_id,
        name: "VAT".to_string(),
        sequence: 1,
        company_id: company_id,
        preceding_subtotal: None,
        tax_payable_account_id: Some(acc_ap.id),
        tax_receivable_account_id: Some(acc_ar.id),
        advance_tax_payment_account_id: None,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: None,
    });

    let tax_vat_sales = ctx.db.account_tax().insert(AccountTax {
        id: 0,
        organization_id: org_id,
        name: "VAT 20% (Sales)".to_string(),
        description: Some("Standard VAT for sales".to_string()),
        type_tax_use: TaxTypeUse::Sale,
        amount_type: TaxAmountType::Percent,
        amount: 20.0,
        active: true,
        price_include: false,
        include_base_amount: false,
        is_base_affected: true,
        sequence: 1,
        company_id: company_id,
        tax_group_id: Some(tax_group_vat.id),
        country_id: None,
        country_code: Some("US".to_string()),
        tags: vec![],
        has_negative_factor: false,
        invoice_repartition_line_ids: vec![],
        refund_repartition_line_ids: vec![],
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx.db.account_tax().insert(AccountTax {
        id: 0,
        organization_id: org_id,
        name: "VAT 20% (Purchase)".to_string(),
        description: Some("Standard VAT for purchases".to_string()),
        type_tax_use: TaxTypeUse::Purchase,
        amount_type: TaxAmountType::Percent,
        amount: 20.0,
        active: true,
        price_include: false,
        include_base_amount: false,
        is_base_affected: true,
        sequence: 2,
        company_id: company_id,
        tax_group_id: Some(tax_group_vat.id),
        country_id: None,
        country_code: Some("US".to_string()),
        tags: vec![],
        has_negative_factor: false,
        invoice_repartition_line_ids: vec![],
        refund_repartition_line_ids: vec![],
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let jurisdiction_us = ctx.db.tax_jurisdiction().insert(TaxJurisdiction {
        id: 0,
        organization_id: org_id,
        name: "United States".to_string(),
        code: "US".to_string(),
        country_code: "US".to_string(),
        state_code: None,
        county_code: None,
        city: None,
        zip_from: None,
        zip_to: None,
        is_active: true,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: None,
    });

    let _ = ctx.db.tax_schedule().insert(TaxSchedule {
        id: 0,
        organization_id: org_id,
        name: "Standard VAT Schedule".to_string(),
        description: Some("Standard VAT configuration".to_string()),
        jurisdiction_id: Some(jurisdiction_us.id),
        company_id: company_id,
        tax_ids: vec![tax_vat_sales.id],
        is_active: true,
        effective_from: Some(ctx.timestamp),
        effective_to: None,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: None,
    });

    let _ = ctx.db.tax_deadline().insert(TaxDeadline {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        tax_obligation_id: None,
        deadline_type: TaxDeadlineType::Filing,
        title: "Q1 2026 VAT Filing".to_string(),
        description: Some("Quarterly VAT return filing".to_string()),
        due_date: ctx.timestamp,
        fiscal_period_start: Some(ctx.timestamp),
        fiscal_period_end: Some(ctx.timestamp),
        status: TaxDeadlineStatus::Upcoming,
        completed_at: None,
        completed_by: None,
        reminder_days_before: vec![7, 3, 1],
        auto_generated: false,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: Some(seeder),
        updated_by: Some(seeder),
        deleted_at: None,
    });

    let _ = ctx.db.tax_deadline().insert(TaxDeadline {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        tax_obligation_id: None,
        deadline_type: TaxDeadlineType::Filing,
        title: "Q2 2026 VAT Filing".to_string(),
        description: Some("Quarterly VAT return filing - Q2".to_string()),
        due_date: ctx.timestamp + std::time::Duration::from_secs(75 * 86400), // 75 days out
        fiscal_period_start: Some(ctx.timestamp + std::time::Duration::from_secs(60 * 86400)),
        fiscal_period_end: Some(ctx.timestamp + std::time::Duration::from_secs(89 * 86400)),
        status: TaxDeadlineStatus::Upcoming,
        completed_at: None,
        completed_by: None,
        reminder_days_before: vec![14, 7, 3, 1],
        auto_generated: false,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: Some(seeder),
        updated_by: Some(seeder),
        deleted_at: None,
    });

    let _ = ctx.db.tax_deadline().insert(TaxDeadline {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        tax_obligation_id: None,
        deadline_type: TaxDeadlineType::Payment,
        title: "Annual Corporate Tax Payment".to_string(),
        description: Some("Annual corporate income tax payment due".to_string()),
        due_date: ctx.timestamp + std::time::Duration::from_secs(45 * 86400), // 45 days out
        fiscal_period_start: Some(ctx.timestamp - std::time::Duration::from_secs(180 * 86400)),
        fiscal_period_end: Some(ctx.timestamp),
        status: TaxDeadlineStatus::Upcoming,
        completed_at: None,
        completed_by: None,
        reminder_days_before: vec![30, 14, 7, 1],
        auto_generated: false,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: Some(seeder),
        updated_by: Some(seeder),
        deleted_at: None,
    });

    let _ = ctx.db.tax_deadline().insert(TaxDeadline {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        tax_obligation_id: None,
        deadline_type: TaxDeadlineType::Filing,
        title: "Monthly Payroll Tax Filing".to_string(),
        description: Some("Monthly payroll tax return and remittance".to_string()),
        due_date: ctx.timestamp + std::time::Duration::from_secs(15 * 86400), // 15 days out - approaching
        fiscal_period_start: Some(ctx.timestamp - std::time::Duration::from_secs(30 * 86400)),
        fiscal_period_end: Some(ctx.timestamp),
        status: TaxDeadlineStatus::Upcoming,
        completed_at: None,
        completed_by: None,
        reminder_days_before: vec![7, 3, 1],
        auto_generated: false,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: Some(seeder),
        updated_by: Some(seeder),
        deleted_at: None,
    });

    // ── 5.7 Analytic Accounting ───────────────────────────────────────────────
    let analytic_account_sales = ctx
        .db
        .account_analytic_account()
        .insert(AccountAnalyticAccount {
            id: 0,
            organization_id: org_id,
            name: "Sales Department".to_string(),
            code: Some("SALES".to_string()),
            active: true,
            company_id: company_id,
            partner_id: None,
            group_id: None,
            line_ids: vec![],
            balance: 0.0,
            debit: 0.0,
            credit: 0.0,
            currency_id: usd_currency_id,
            root_plan_id: None,
            plan_id: None,
            root_id: None,
            is_required_in_move_lines: false,
            is_required_in_distribution: false,
            color: Some(4),
            parent_id: None,
            child_ids: vec![],
            message_follower_ids: vec![],
            activity_ids: vec![],
            message_ids: vec![],
            is_company_root: true,
            is_root_plan: false,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    let analytic_account_marketing =
        ctx.db
            .account_analytic_account()
            .insert(AccountAnalyticAccount {
                id: 0,
                organization_id: org_id,
                name: "Marketing Campaigns".to_string(),
                code: Some("MKTG".to_string()),
                active: true,
                company_id: company_id,
                partner_id: None,
                group_id: None,
                line_ids: vec![],
                balance: 0.0,
                debit: 0.0,
                credit: 0.0,
                currency_id: usd_currency_id,
                root_plan_id: None,
                plan_id: None,
                root_id: None,
                is_required_in_move_lines: false,
                is_required_in_distribution: false,
                color: Some(2),
                parent_id: None,
                child_ids: vec![],
                message_follower_ids: vec![],
                activity_ids: vec![],
                message_ids: vec![],
                is_company_root: true,
                is_root_plan: false,
                create_uid: Some(seeder),
                create_date: Some(ctx.timestamp),
                write_uid: Some(seeder),
                write_date: Some(ctx.timestamp),
                metadata: Some("{\"seed\":true}".to_string()),
            });

    let _ = ctx.db.account_analytic_line().insert(AccountAnalyticLine {
        id: 0,
        organization_id: org_id,
        name: "Sales Commission Q1".to_string(),
        description: Some("Quarterly sales commission".to_string()),
        amount: 500.0,
        unit_amount: 500.0,
        product_id: None,
        product_uom_id: None,
        account_id: analytic_account_sales.id,
        partner_id: Some(contact_acme.id),
        user_id: Some(seeder),
        company_id: company_id,
        currency_id: usd_currency_id,
        general_account_id: Some(acc_revenue.id),
        move_id: Some(invoice1.id),
        move_line_id: None,
        payment_id: Some(payment1.id),
        category: Some("expense".to_string()),
        date: ctx.timestamp,
        tag_ids: vec![],
        project_id: None,
        task_id: None,
        employee_id: None,
        timesheet_invoice_id: None,
        timesheet_invoice_type: None,
        sheet_id: None,
        is_timesheet: false,
        analytic_ref: Some("SALES-Q1-2026".to_string()),
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx
        .db
        .account_analytic_distribution_model()
        .insert(AccountAnalyticDistributionModel {
            id: 0,
            organization_id: org_id,
            name: Some("Sales & Marketing Split".to_string()),
            partner_category_id: None,
            product_id: Some(product_laptop.id),
            product_categ_id: Some(cat_electronics.id),
            company_id: company_id,
            analytic_distribution: format!(
                r#"[{{"account_id":{},"percentage":60.0}},{{"account_id":{},"percentage":40.0}}]"#,
                analytic_account_sales.id, analytic_account_marketing.id
            ),
            analytic_precision: 2,
            is_active: true,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    state.analytic_account_sales = SeedRef {
        id: analytic_account_sales.id,
    };
    state.analytic_account_marketing = SeedRef {
        id: analytic_account_marketing.id,
    };

    Ok(())
}
