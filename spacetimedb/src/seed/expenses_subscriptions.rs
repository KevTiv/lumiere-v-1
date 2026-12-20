//! Dev seed section: `expenses_subscriptions`.

use super::state::SeedState;
use crate::expenses::expenses::{expense_sheet, hr_expense, HrExpense, HrExpenseSheet};
use crate::projects::rate_cards::{
    project_rate_card, project_rate_card_line, ProjectRateCard, ProjectRateCardLine,
};
use crate::projects::tasks::project_task;
use crate::projects::timesheets::{project_timesheet, ProjectTimesheet};
use crate::subscriptions::tables::{
    subscription, subscription_line, subscription_plan, Subscription, SubscriptionLine,
    SubscriptionPlan,
};
use crate::types::{ExpenseLineKind, ExpenseSheetState, ExpenseState};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_expenses_subscriptions(
    ctx: &ReducerContext,
    state: &SeedState,
) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let company_id = state.company_id;
    let uom_units = state.uom_units;
    let uom_hours = state.uom_hours;
    let contact_acme = state.contact_acme;
    let product_laptop = &state.product_laptop;
    let so1 = state.so1;
    let dept_eng = state.dept_eng;
    let emp_alex = state.emp_alex;
    let emp_jordan = state.emp_jordan;
    let emp_casey = state.emp_casey;
    let proj_crm = state.proj_crm;

    // =========================================================================
    // TIER 9 — EXPENSES
    // =========================================================================

    // ── 9.1 Expense Sheet ─────────────────────────────────────────────────────
    let exp_sheet = ctx.db.expense_sheet().insert(HrExpenseSheet {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Q1 Business Trips".to_string(),
        employee_id: emp_alex.id,
        state: ExpenseSheetState::Approved,
        total_amount: 830.0,
        currency_id: usd_currency_id,
        currency_rate: 1.0,
        company_currency_id: usd_currency_id,
        accounting_date: None,
        account_move_id: None,
        reimbursement_move_id: None,
        rebill_move_id: None,
        submitted_by: Some(seeder),
        approver_id: Some(seeder),
        notes: Some("Business travel expenses for Q1".to_string()),
        metadata: None,
        created_at: ctx.timestamp,
    });

    // ── 9.2 Expense Lines ─────────────────────────────────────────────────────
    ctx.db.hr_expense().insert(HrExpense {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Flight to NYC".to_string(),
        employee_id: emp_alex.id,
        product_id: None,
        date: ctx.timestamp,
        total_amount: 450.0,
        currency_id: usd_currency_id,
        quantity: 1.0,
        unit_amount: 450.0,
        tax_ids: vec![],
        account_id: None,
        analytic_account_id: None,
        project_id: None,
        line_kind: ExpenseLineKind::Standard,
        mileage_distance: None,
        mileage_rate_id: None,
        per_diem_days: None,
        per_diem_rate_id: None,
        sheet_id: Some(exp_sheet.id),
        state: ExpenseState::Approved,
        description: Some("Round trip flight for client meeting".to_string()),
        attachment_ids: vec![],
        has_receipt: false,
        client_request_id: None,
        payment_mode: crate::types::ExpensePaymentMode::OutOfPocket,
        merchant_key: None,
        fraud_hold: false,
        fraud_reason: None,
        duplicate_of_id: None,
        policy_hold: false,
        created_at: ctx.timestamp,
    });

    ctx.db.hr_expense().insert(HrExpense {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Hotel 2 nights".to_string(),
        employee_id: emp_alex.id,
        product_id: None,
        date: ctx.timestamp,
        total_amount: 380.0,
        currency_id: usd_currency_id,
        quantity: 2.0,
        unit_amount: 190.0,
        tax_ids: vec![],
        account_id: None,
        analytic_account_id: None,
        project_id: None,
        line_kind: ExpenseLineKind::Standard,
        mileage_distance: None,
        mileage_rate_id: None,
        per_diem_days: None,
        per_diem_rate_id: None,
        sheet_id: Some(exp_sheet.id),
        state: ExpenseState::Approved,
        description: Some("Accommodation in Manhattan".to_string()),
        attachment_ids: vec![],
        has_receipt: false,
        client_request_id: None,
        payment_mode: crate::types::ExpensePaymentMode::OutOfPocket,
        merchant_key: None,
        fraud_hold: false,
        fraud_reason: None,
        duplicate_of_id: None,
        policy_hold: false,
        created_at: ctx.timestamp,
    });

    // =========================================================================
    // TIER 10 — SUBSCRIPTIONS
    // =========================================================================

    // ── 10.1 Subscription Plan ────────────────────────────────────────────────
    let sub_plan = ctx.db.subscription_plan().insert(SubscriptionPlan {
        id: 0,
        organization_id: org_id,
        name: "Enterprise Monthly".to_string(),
        description: "Full platform access with premium support".to_string(),
        code: "ENT-MO".to_string(),
        active: true,
        company_id,
        currency_id: usd_currency_id,
        journal_id: 1,
        product_id: product_laptop.id,
        billing_period: "month".to_string(),
        billing_period_unit: 1,
        recurring_invoice_day: 1,
        trial_period: false,
        trial_duration: 0,
        trial_unit: "day".to_string(),
        auto_close_limit: 3,
        template_id: None,
        invoice_mail_template_id: None,
        user_id: Some(seeder),
        website_url: Some("https://lumiere.demo/plans/enterprise".to_string()),
        is_published: true,
        is_default: false,
        color: 3,
        image_1920_url: None,
        recurring_rule_count: 1,
        recurring_rule_min_unit: "month".to_string(),
        recurring_rule_max_unit: "year".to_string(),
        recurring_rule_min_count: 1,
        recurring_rule_max_count: 12,
        close_reason_id: None,
        payment_mode: "draft_invoice".to_string(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: "{\"seed\":true}".to_string(),
    });

    // ── 10.2 Subscription ─────────────────────────────────────────────────────
    let subscription_acme = ctx.db.subscription().insert(Subscription {
        id: 0,
        organization_id: org_id,
        code: "SUB-ACME-001".to_string(),
        description: "Acme Corp Enterprise Subscription".to_string(),
        plan_id: sub_plan.id,
        partner_id: contact_acme.id,
        partner_invoice_id: contact_acme.id,
        partner_shipping_id: contact_acme.id,
        company_id,
        currency_id: usd_currency_id,
        pricelist_id: 0,
        analytic_account_id: None,
        date_start: ctx.timestamp,
        date: ctx.timestamp,
        recurring_next_date: ctx.timestamp,
        recurring_invoice_day: 1,
        recurring_rule_type: "monthly".to_string(),
        recurring_interval: 1,
        close_reason_id: None,
        close_date: None,
        payment_token_id: None,
        payment_mode: "draft_invoice".to_string(),
        user_id: Some(seeder),
        team_id: None,
        health: "healthy".to_string(),
        stage_id: None,
        state: "active".to_string(),
        is_active: true,
        is_trial: false,
        invoice_count: 0,
        vendor_id: None,
        recurring_total: 2_500.0,
        recurring_monthly: 2_500.0,
        recurring_mrr: 2_500.0,
        recurring_mrr_local: 2_500.0,
        percentage_mrr: 0.0,
        kpi_1month_mrr: 2_500.0,
        kpi_3months_mrr: 7_500.0,
        kpi_12months_mrr: 30_000.0,
        rating_last_value: 0,
        invoice_ids: vec![],
        sale_order_ids: vec![so1.id],
        subscription_line_ids: vec![],
        activity_ids: vec![],
        message_follower_ids: vec![],
        message_ids: vec![],
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: "{\"seed\":true}".to_string(),
    });

    // ── 10.3 Subscription Line ────────────────────────────────────────────────
    let sub_line = ctx.db.subscription_line().insert(SubscriptionLine {
        id: 0,
        organization_id: org_id,
        name: "Platform Access".to_string(),
        subscription_id: subscription_acme.id,
        product_id: product_laptop.id,
        product_uom: uom_units.id,
        product_uom_qty: 1.0,
        price_unit: 2_500.0,
        price_subtotal: 2_500.0,
        discount: 0.0,
        price_tax: 0.0,
        price_total: 2_500.0,
        tax_ids: vec![],
        company_id,
        currency_id: usd_currency_id,
        analytic_account_id: None,
        analytic_tag_ids: vec![],
        recurring_rule_type: "monthly".to_string(),
        recurring_interval: 1,
        recurring_next_date: ctx.timestamp,
        recurring_last_date: None,
        line_is_recurring: true,
        line_is_prorated: false,
        line_is_start_date: true,
        line_is_end_date: false,
        line_is_trial: false,
        line_trial_duration: 0,
        line_trial_unit: "day".to_string(),
        line_parent_id: None,
        line_child_ids: vec![],
        line_is_downpayment: false,
        line_is_discount: false,
        line_is_gift: false,
        line_is_upgrade: false,
        line_is_downgrade: false,
        sale_order_line_id: None, // seed data has no originating SO line
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: "{\"seed\":true}".to_string(),
    });

    // Update subscription with line ID
    ctx.db.subscription().id().update(Subscription {
        subscription_line_ids: vec![sub_line.id],
        updated_at: ctx.timestamp,
        ..subscription_acme
    });

    // =========================================================================
    // TIER 11 — TIMESHEETS
    // =========================================================================

    // Get the first task from the CRM project for timesheet entries
    let task_api_contract = ctx
        .db
        .project_task()
        .iter()
        .find(|t| t.project_id == Some(proj_crm.id) && t.name == "Define API contract")
        .map(|t| t.id);

    let task_build_endpoint = ctx
        .db
        .project_task()
        .iter()
        .find(|t| t.project_id == Some(proj_crm.id) && t.name == "Build contact sync endpoint")
        .map(|t| t.id);

    // ── 11.1 Timesheet Entries ────────────────────────────────────────────────
    ctx.db.project_timesheet().insert(ProjectTimesheet {
        id: 0,
        organization_id: org_id,
        name: "API contract definition".to_string(),
        project_id: proj_crm.id,
        task_id: task_api_contract,
        employee_id: emp_jordan.id,
        user_id: seeder,
        date: ctx.timestamp,
        unit_amount: 4.0,
        amount: 400.0, // 4 hours × $100 cost
        product_id: None,
        product_uom_id: Some(uom_hours.id),
        account_id: None,
        currency_id: usd_currency_id,
        company_id,
        is_timer_running: false,
        timer_start: None,
        timer_pause: None,
        employee_cost: 100.0,
        sell_rate: 100.0,
        timesheet_invoice_type: "billable".to_string(),
        timesheet_invoice_id: None,
        timesheet_revenue: 400.0, // 4 hours × $100 sell
        currency_rate: 1.0,
        company_currency_id: usd_currency_id,
        amount_company: 400.0,
        timesheet_revenue_company: 400.0,
        so_line: None,
        encoding_uom_id: uom_hours.id,
        validation_status: "validated".to_string(),
        validated_by: Some(seeder),
        validated_at: Some(ctx.timestamp),
        department_id: Some(dept_eng.id),
        manager_id: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.project_timesheet().insert(ProjectTimesheet {
        id: 0,
        organization_id: org_id,
        name: "Endpoint development".to_string(),
        project_id: proj_crm.id,
        task_id: task_build_endpoint,
        employee_id: emp_jordan.id,
        user_id: seeder,
        date: ctx.timestamp,
        unit_amount: 6.0,
        amount: 600.0, // 6 hours × $100 cost
        product_id: None,
        product_uom_id: Some(uom_hours.id),
        account_id: None,
        currency_id: usd_currency_id,
        company_id,
        is_timer_running: false,
        timer_start: None,
        timer_pause: None,
        employee_cost: 100.0,
        sell_rate: 100.0,
        timesheet_invoice_type: "billable".to_string(),
        timesheet_invoice_id: None,
        timesheet_revenue: 600.0,
        currency_rate: 1.0,
        company_currency_id: usd_currency_id,
        amount_company: 600.0,
        timesheet_revenue_company: 600.0,
        so_line: None,
        encoding_uom_id: uom_hours.id,
        validation_status: "validated".to_string(),
        validated_by: Some(seeder),
        validated_at: Some(ctx.timestamp),
        department_id: Some(dept_eng.id),
        manager_id: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    ctx.db.project_timesheet().insert(ProjectTimesheet {
        id: 0,
        organization_id: org_id,
        name: "Testing and QA".to_string(),
        project_id: proj_crm.id,
        task_id: task_build_endpoint,
        employee_id: emp_casey.id,
        user_id: seeder,
        date: ctx.timestamp,
        unit_amount: 2.0,
        amount: 150.0, // 2 hours × $75 cost
        product_id: None,
        product_uom_id: Some(uom_hours.id),
        account_id: None,
        currency_id: usd_currency_id,
        company_id,
        is_timer_running: false,
        timer_start: None,
        timer_pause: None,
        employee_cost: 75.0,
        sell_rate: 75.0,
        timesheet_invoice_type: "billable".to_string(),
        timesheet_invoice_id: None,
        timesheet_revenue: 150.0,
        currency_rate: 0.0,
        company_currency_id: usd_currency_id,
        amount_company: 0.0,
        timesheet_revenue_company: 0.0,
        so_line: None,
        encoding_uom_id: uom_hours.id,
        validation_status: "draft".to_string(),
        validated_by: None,
        validated_at: None,
        department_id: Some(dept_eng.id),
        manager_id: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 11.2 Sample rate card (PSA Wave B) ────────────────────────────────────
    let rate_card = ctx.db.project_rate_card().insert(ProjectRateCard {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "CRM Delivery rates".to_string(),
        currency_id: usd_currency_id,
        project_id: Some(proj_crm.id),
        active: true,
        effective_from: None,
        effective_to: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    ctx.db.project_rate_card_line().insert(ProjectRateCardLine {
        id: 0,
        organization_id: org_id,
        company_id,
        rate_card_id: rate_card.id,
        scope: "employee".to_string(),
        employee_id: Some(emp_jordan.id),
        task_id: None,
        currency_id: usd_currency_id,
        cost_rate: 100.0,
        sell_rate: 175.0,
        active: true,
        effective_from: None,
        effective_to: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    Ok(())
}
