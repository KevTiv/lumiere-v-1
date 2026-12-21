use crate::accounting::analytic_accounting::{account_analytic_account, AccountAnalyticAccount};
use crate::accounting::budgeting::{
    crossovered_budget, crossovered_budget_lines, CrossoveredBudget, CrossoveredBudgetLines,
};
use crate::accounting::relations::{require_analytic_account, require_contact_in_scope};
use crate::core::organization::require_company_in_organization;
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{begin_import_job, finish_import_job, record_import_error};
use crate::helpers::check_permission;
use crate::types::BudgetState;
use spacetimedb::{ReducerContext, Table};

use super::helpers::{
    company_currency_id, number_or_zero, optional_id, relation_result, required_date, required_id,
    validate_analytic_parent, validate_currency, validate_project,
};

// ── CrossoveredBudget ─────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_budget_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "crossovered_budget", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "crossovered_budget",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let name = col(&headers, row, "name").to_string();

        if name.is_empty() {
            record_import_error(ctx, job.id, row_num, Some("name"), None, "name is required");
            errors += 1;
            continue;
        }

        let date_from = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_date(&headers, row, "date_from")
        );
        let date_to = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_date(&headers, row, "date_to")
        );
        if date_to.to_micros_since_unix_epoch() < date_from.to_micros_since_unix_epoch() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("date_to"),
                Some(col(&headers, row, "date_to")),
                "date_to must be on or after date_from",
            );
            errors += 1;
            continue;
        }

        ctx.db.crossovered_budget().insert(CrossoveredBudget {
            id: 0,
            organization_id,
            name,
            description: opt_str(col(&headers, row, "description")),
            date_from,
            date_to,
            state: BudgetState::Draft,
            company_id,
            crossovered_budget_line: vec![],
            total_planned: 0.0,
            total_practical: 0.0,
            total_theoretical: 0.0,
            variance_percentage: 0.0,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import crossovered_budget: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── CrossoveredBudgetLines ────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_budget_line_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "crossovered_budget_lines", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "crossovered_budget_lines",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let general_budget_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_id(&headers, row, "general_budget_id")
        );
        let budget_in_scope = ctx
            .db
            .crossovered_budget()
            .id()
            .find(&general_budget_id)
            .is_some_and(|budget| {
                budget.organization_id == organization_id && budget.company_id == company_id
            });
        if !budget_in_scope {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("general_budget_id"),
                Some(col(&headers, row, "general_budget_id")),
                "general_budget_id does not reference a budget in this organization and company",
            );
            errors += 1;
            continue;
        }
        let date_from = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_date(&headers, row, "date_from")
        );
        let date_to = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_date(&headers, row, "date_to")
        );
        if date_to.to_micros_since_unix_epoch() < date_from.to_micros_since_unix_epoch() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("date_to"),
                Some(col(&headers, row, "date_to")),
                "date_to must be on or after date_from",
            );
            errors += 1;
            continue;
        }
        let planned_amount = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "planned_amount")
        );
        let analytic_account_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "analytic_account_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "analytic_account_id",
                col(&headers, row, "analytic_account_id"),
                require_analytic_account(ctx, organization_id, company_id, analytic_account_id,),
            )
        );
        let project_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "project_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "project_id",
                col(&headers, row, "project_id"),
                validate_project(ctx, organization_id, company_id, project_id),
            )
        );

        ctx.db
            .crossovered_budget_lines()
            .insert(CrossoveredBudgetLines {
                id: 0,
                organization_id,
                general_budget_id,
                analytic_account_id,
                project_id,
                date_from,
                date_to,
                paid_date: None,
                planned_amount,
                practical_amount: 0.0,
                theoretical_amount: 0.0,
                achieve_percentage: 0.0,
                company_id,
                is_above_budget: false,
                variance: 0.0,
                variance_percentage: 0.0,
                create_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                metadata: opt_str(col(&headers, row, "metadata")),
            });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import crossovered_budget_lines: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── AccountAnalyticAccount ────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_analytic_account_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_analytic_account", "create")?;
    let default_currency_id = company_currency_id(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "account_analytic_account",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let name = col(&headers, row, "name").to_string();

        if name.is_empty() {
            record_import_error(ctx, job.id, row_num, Some("name"), None, "name is required");
            errors += 1;
            continue;
        }

        let currency_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "currency_id")
        )
        .unwrap_or(default_currency_id);
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "currency_id",
                col(&headers, row, "currency_id"),
                validate_currency(ctx, organization_id, Some(currency_id)),
            )
        );
        let partner_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "partner_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "partner_id",
                col(&headers, row, "partner_id"),
                partner_id.map_or(Ok(()), |partner_id| {
                    require_contact_in_scope(ctx, organization_id, company_id, partner_id, "import")
                        .map(|_| ())
                }),
            )
        );
        let group_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "group_id")
        );
        let root_plan_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "root_plan_id")
        );
        let plan_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "plan_id")
        );
        let parent_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "parent_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "parent_id",
                col(&headers, row, "parent_id"),
                validate_analytic_parent(ctx, organization_id, company_id, parent_id),
            )
        );

        ctx.db
            .account_analytic_account()
            .insert(AccountAnalyticAccount {
                id: 0,
                organization_id,
                name,
                code: opt_str(col(&headers, row, "code")),
                active: true,
                company_id,
                partner_id,
                group_id,
                line_ids: vec![],
                balance: 0.0,
                debit: 0.0,
                credit: 0.0,
                currency_id,
                root_plan_id,
                plan_id,
                root_id: None,
                is_required_in_move_lines: false,
                is_required_in_distribution: false,
                color: None,
                parent_id,
                child_ids: vec![],
                message_follower_ids: vec![],
                activity_ids: vec![],
                message_ids: vec![],
                is_company_root: false,
                is_root_plan: false,
                create_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                metadata: opt_str(col(&headers, row, "metadata")),
            });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import account_analytic_account: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
