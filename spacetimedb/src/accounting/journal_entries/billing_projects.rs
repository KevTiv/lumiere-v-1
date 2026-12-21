//! Project timesheet and milestone billing reducers.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::accounting::relations::require_explicit_company_id;
use crate::accounting::tax_management::account_tax;
use crate::core::business_changes::write_business_audit;
use crate::core::organization::{company, require_company_in_organization};
use crate::helpers::{calculate_tax, check_permission, AuditLogParams};
use crate::projects::milestones::{project_milestone, ProjectMilestone};
use crate::projects::project_accounting::refresh_project_margin_for_projects;
use crate::projects::projects::project_project;
use crate::projects::timesheets::{
    ensure_timesheet_fx_snapshot, project_timesheet, ProjectTimesheet,
};
use crate::types::{AccountMoveState, MoveType, PaymentState, TaxTypeUse};

use super::manual_invoice::capture_invoice_metadata_for_move;
use super::params::{BillProjectMilestoneParams, BillTimesheetsParams};
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

/// Resolve sale tax IDs for T&M timesheet billing.
/// Explicit `tax_ids` win, but each must be an active tax owned by this
/// organization/company; otherwise the lowest-sequence active Sale tax for
/// the company (typically country-pack GST/VAT) is used so a non-zero tax
/// path is available when configured.
fn resolve_timesheet_bill_tax_ids(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    explicit: &[u64],
) -> Result<Vec<u64>, String> {
    if !explicit.is_empty() {
        for tax_id in explicit {
            let tax = ctx
                .db
                .account_tax()
                .id()
                .find(tax_id)
                .ok_or_else(|| format!("Tax {tax_id} not found"))?;
            if tax.organization_id != organization_id || tax.company_id != company_id {
                return Err(format!(
                    "Tax {tax_id} does not belong to this organization and company"
                ));
            }
            if !tax.active {
                return Err(format!("Tax {tax_id} is inactive"));
            }
        }
        return Ok(explicit.to_vec());
    }
    let mut sale_taxes: Vec<_> = ctx
        .db
        .account_tax()
        .tax_by_company()
        .filter(&company_id)
        .filter(|t| {
            t.organization_id == organization_id && t.active && t.type_tax_use == TaxTypeUse::Sale
        })
        .collect();
    sale_taxes.sort_by_key(|t| t.sequence);
    Ok(sale_taxes
        .into_iter()
        .next()
        .map(|t| vec![t.id])
        .unwrap_or_default())
}

/// Create a customer invoice from validated billable timesheets.
///
/// Validates each timesheet (must be validated, billable, not yet invoiced),
/// creates an OutInvoice AccountMove with one line per timesheet priced from
/// `sell_rate`, applies sale tax, enforces an open accounting period, then marks
/// each timesheet with the resulting invoice id in the same transaction.
#[spacetimedb::reducer]
pub fn bill_timesheets(
    ctx: &ReducerContext,
    organization_id: u64,
    params: BillTimesheetsParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let company_id =
        require_explicit_company_id(ctx, organization_id, params.company_id, "timesheet billing")?;

    if params.timesheet_ids.is_empty() {
        return Err("No timesheets provided".to_string());
    }

    let inv_date = params
        .invoice_date
        .ok_or_else(|| "invoice_date is required for timesheet billing".to_string())?;
    ensure_accounting_period_open_for_date(ctx, company_id, inv_date)?;

    // Fetch and validate all timesheets upfront
    let mut billable_sheets: Vec<ProjectTimesheet> = Vec::new();
    for ts_id in &params.timesheet_ids {
        let ts = ctx
            .db
            .project_timesheet()
            .id()
            .find(ts_id)
            .ok_or_else(|| format!("Timesheet {} not found", ts_id))?;
        if ts.company_id != company_id {
            return Err(format!(
                "Timesheet {} does not belong to this company",
                ts_id
            ));
        }
        if ts.validation_status != "validated" {
            return Err(format!(
                "Timesheet {} must be validated before billing",
                ts_id
            ));
        }
        if ts.timesheet_invoice_type != "billable" {
            return Err(format!("Timesheet {} is not billable", ts_id));
        }
        if ts.timesheet_invoice_id.is_some() {
            return Err(format!("Timesheet {} is already invoiced", ts_id));
        }
        // Snapshot FX at bill if validate did not (e.g. legacy rows)
        let ts = ensure_timesheet_fx_snapshot(ctx, organization_id, ts)?;
        billable_sheets.push(ts);
    }

    // Bill partner must match project partner when the project has one.
    for ts in &billable_sheets {
        let project = ctx
            .db
            .project_project()
            .id()
            .find(&ts.project_id)
            .ok_or_else(|| format!("Project for timesheet {} not found", ts.id))?;
        if let Some(project_partner) = project.partner_id {
            if project_partner != params.partner_id {
                return Err(format!(
                    "Bill partner does not match project {} partner",
                    project.id
                ));
            }
        }
    }

    // billable_sheets is guaranteed non-empty (checked above)
    let currency_id = billable_sheets[0].currency_id;
    if billable_sheets
        .iter()
        .any(|ts| ts.currency_id != currency_id)
    {
        return Err(
            "Mixed currencies across timesheet batch are not supported; bill separately per currency"
                .to_string(),
        );
    }

    let tax_ids =
        resolve_timesheet_bill_tax_ids(ctx, organization_id, company_id, &params.tax_ids)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let mut line_amounts: Vec<(f64, f64)> = Vec::with_capacity(billable_sheets.len());
    for ts in &billable_sheets {
        let line_untaxed = ts.unit_amount * ts.sell_rate;
        let line_tax = calculate_tax(ctx, &tax_ids, line_untaxed);
        amount_untaxed += line_untaxed;
        amount_tax += line_tax;
        line_amounts.push((line_untaxed, line_tax));
    }
    let amount_total = amount_untaxed + amount_tax;

    let invoice_metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        company_id,
        &MoveType::OutInvoice,
        Some(params.partner_id),
        None,
    )?;
    let move_row = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: None,
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: inv_date,
        invoice_date: Some(inv_date),
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some("Timesheets".to_string()),
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(params.partner_id),
        commercial_partner_id: Some(params.partner_id),
        partner_bank_id: None,
        fiscal_position_id: params.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: params.journal_id,
        currency_id,
        company_currency_id: company.currency_id,
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: invoice_metadata,
    });

    let move_id = move_row.id;

    // One AccountMoveLine per timesheet entry — priced from sell_rate (not cost)
    for (seq, ts) in billable_sheets.iter().enumerate() {
        let (line_untaxed, line_tax) = line_amounts[seq];
        let price_total = line_untaxed + line_tax;
        ctx.db.account_move_line().insert(AccountMoveLine {
            id: 0,
            organization_id,
            move_id,
            move_name: None,
            date: inv_date,
            ref_: None,
            parent_state: AccountMoveState::Draft,
            journal_id: params.journal_id,
            company_id,
            company_currency_id: company.currency_id,
            sequence: (seq + 1) as u32,
            name: ts.name.clone(),
            quantity: ts.unit_amount,
            price_unit: ts.sell_rate,
            price: line_untaxed,
            price_subtotal: line_untaxed,
            price_total,
            discount: 0.0,
            balance: line_untaxed,
            currency_id: ts.currency_id,
            amount_currency: line_untaxed,
            amount_residual: line_untaxed,
            amount_residual_currency: line_untaxed,
            debit: line_untaxed,
            credit: 0.0,
            debit_currency: line_untaxed,
            credit_currency: 0.0,
            tax_base_amount: line_untaxed,
            account_id: params.income_account_id,
            account_internal_type: None,
            account_internal_group: None,
            account_root_id: None,
            group_tax_id: None,
            tax_line_id: None,
            tax_group_id: None,
            tax_ids: tax_ids.clone(),
            tax_repartition_line_id: None,
            tax_audit: None,
            partner_id: Some(params.partner_id),
            commercial_partner_id: Some(params.partner_id),
            reconcile_model_id: None,
            payment_id: None,
            statement_line_id: None,
            currency_id_field: None,
            blocked: false,
            matching_number: None,
            matching_label: None,
            is_matching: false,
            expected_pay_date: None,
            expected_pay_date_currency_id: None,
            expected_pay_date_amount: 0.0,
            expected_pay_date_residual: 0.0,
            display_type: None,
            is_downpayment: false,
            exclude_from_invoice_tab: false,
            analytic_account_id: ts.account_id,
            analytic_tag_ids: vec![],
            product_id: ts.product_id,
            product_uom_id: ts.product_uom_id,
            product_category_id: None,
            cogs_amount: 0.0,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        });
    }

    // Mark each timesheet as invoiced (atomic with move create)
    let mut project_ids: Vec<u64> = Vec::new();
    for ts in billable_sheets {
        project_ids.push(ts.project_id);
        ctx.db.project_timesheet().id().update(ProjectTimesheet {
            timesheet_invoice_id: Some(move_id),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..ts
        });
    }

    write_business_audit(
        ctx,
        organization_id,
        "bill_timesheets",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "timesheet_count": params.timesheet_ids.len(),
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "amount_total": amount_total,
                    "currency_id": currency_id,
                    "tax_ids": tax_ids,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "amount_total".to_string(),
                "timesheet_invoice_id".to_string(),
            ],
            metadata: None,
        },
    )?;

    refresh_project_margin_for_projects(ctx, organization_id, company_id, project_ids);

    log::info!(
        "Created invoice {} from {} timesheets (untaxed: {}, tax: {}, total: {})",
        move_id,
        params.timesheet_ids.len(),
        amount_untaxed,
        amount_tax,
        amount_total
    );
    Ok(())
}

/// Create a draft OutInvoice from a project milestone (fixed-fee / % complete).
/// Reuses period lock + tax patterns from `bill_timesheets`; does not fork AR.
#[spacetimedb::reducer]
pub fn bill_project_milestone(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    milestone_id: u64,
    params: BillProjectMilestoneParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    let milestone = ctx
        .db
        .project_milestone()
        .id()
        .find(&milestone_id)
        .ok_or("Milestone not found")?;
    if milestone.organization_id != organization_id {
        return Err("Milestone does not belong to this organization".to_string());
    }
    if milestone.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    if milestone.invoice_move_id.is_some() {
        return Err("Milestone is already billed".to_string());
    }
    if !milestone.active {
        return Err("Milestone is inactive".to_string());
    }

    let project = ctx
        .db
        .project_project()
        .id()
        .find(&milestone.project_id)
        .ok_or("Project not found")?;
    if project.company_id != company_id {
        return Err("Project does not belong to this company".to_string());
    }

    let percent = params
        .percent_complete
        .unwrap_or(if milestone.percent_complete > 0.0 {
            milestone.percent_complete
        } else {
            100.0
        });
    if percent <= 0.0 || percent > 100.0 {
        return Err("percent_complete must be between 0 and 100".to_string());
    }

    let amount_untaxed = match params.amount {
        Some(a) if a > 0.0 => a,
        Some(_) => return Err("amount must be positive".to_string()),
        None => {
            if milestone.bill_amount <= 0.0 {
                return Err(
                    "Milestone bill_amount must be set (or pass amount in params)".to_string(),
                );
            }
            milestone.bill_amount * (percent / 100.0)
        }
    };

    let partner_id = params
        .partner_id
        .or(project.partner_id)
        .ok_or("Milestone bill requires partner_id (project or params)")?;
    if let (Some(param_partner), Some(project_partner)) = (params.partner_id, project.partner_id) {
        if param_partner != project_partner {
            return Err("Bill partner does not match project partner".to_string());
        }
    }

    let inv_date = params
        .invoice_date
        .ok_or_else(|| "invoice_date is required for milestone billing".to_string())?;
    ensure_accounting_period_open_for_date(ctx, company_id, inv_date)?;

    let tax_ids =
        resolve_timesheet_bill_tax_ids(ctx, organization_id, company_id, &params.tax_ids)?;
    let amount_tax = calculate_tax(ctx, &tax_ids, amount_untaxed);
    let amount_total = amount_untaxed + amount_tax;

    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let invoice_metadata = capture_invoice_metadata_for_move(ctx, organization_id, company_id, &MoveType::OutInvoice, Some(partner_id), Some(&serde_json::json!({ "kind": "project_milestone_bill", "milestone_id": milestone_id, "project_id": milestone.project_id, "percent_complete": percent }).to_string()))?;
    let move_row = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: Some(format!("MS-{}", milestone.id)),
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: inv_date,
        invoice_date: Some(inv_date),
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some(format!("Milestone: {}", milestone.name)),
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(partner_id),
        commercial_partner_id: Some(partner_id),
        partner_bank_id: None,
        fiscal_position_id: params.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: params.journal_id,
        currency_id: project.currency_id,
        company_currency_id: company.currency_id,
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: invoice_metadata,
    });
    let move_id = move_row.id;

    let price_total = amount_untaxed + amount_tax;
    ctx.db.account_move_line().insert(AccountMoveLine {
        id: 0,
        organization_id,
        move_id,
        move_name: None,
        date: inv_date,
        ref_: None,
        parent_state: AccountMoveState::Draft,
        journal_id: params.journal_id,
        company_id,
        company_currency_id: company.currency_id,
        sequence: 1,
        name: format!("{} ({:.0}%)", milestone.name, percent),
        quantity: 1.0,
        price_unit: amount_untaxed,
        price: amount_untaxed,
        price_subtotal: amount_untaxed,
        price_total,
        discount: 0.0,
        balance: amount_untaxed,
        currency_id: project.currency_id,
        amount_currency: amount_untaxed,
        amount_residual: amount_untaxed,
        amount_residual_currency: amount_untaxed,
        debit: amount_untaxed,
        credit: 0.0,
        debit_currency: amount_untaxed,
        credit_currency: 0.0,
        tax_base_amount: amount_untaxed,
        account_id: params.income_account_id,
        account_internal_type: None,
        account_internal_group: None,
        account_root_id: None,
        group_tax_id: None,
        tax_line_id: None,
        tax_group_id: None,
        tax_ids: tax_ids.clone(),
        tax_repartition_line_id: None,
        tax_audit: None,
        partner_id: Some(partner_id),
        commercial_partner_id: Some(partner_id),
        reconcile_model_id: None,
        payment_id: None,
        statement_line_id: None,
        currency_id_field: None,
        blocked: false,
        matching_number: None,
        matching_label: None,
        is_matching: false,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab: false,
        analytic_account_id: project.analytic_account_id,
        analytic_tag_ids: vec![],
        product_id: None,
        product_uom_id: None,
        product_category_id: None,
        cogs_amount: 0.0,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: None,
    });

    let project_id = milestone.project_id;
    ctx.db.project_milestone().id().update(ProjectMilestone {
        invoice_move_id: Some(move_id),
        billed_amount: amount_untaxed,
        percent_complete: percent,
        is_reached: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..milestone
    });

    write_business_audit(
        ctx,
        organization_id,
        "bill_project_milestone",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "kind": "project_milestone_bill",
                    "milestone_id": milestone_id,
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "percent_complete": percent,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "milestone_invoice".to_string(),
            ],
            metadata: None,
        },
    )?;

    refresh_project_margin_for_projects(ctx, organization_id, company_id, [project_id]);

    log::info!(
        "Created milestone invoice {} for milestone {} (untaxed: {}, tax: {})",
        move_id,
        milestone_id,
        amount_untaxed,
        amount_tax
    );
    Ok(())
}
