/// Project CSV Imports — ProjectProject, ProjectTask, ProjectTimesheet
use spacetimedb::{ReducerContext, Table};

use crate::accounting::relations::require_active_account;
use crate::core::organization::{company, require_company_in_organization};
use crate::core::reference::require_active_currency_for_organization;
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{
    begin_import_job, finish_import_job, record_import_error, record_import_receipt_row,
};
use crate::helpers::check_permission;
use crate::hr::relations::require_employee_in_scope;
use crate::inventory::stock::require_product_in_org;
use crate::manufacturing::relations::require_uom_in_org;
use crate::projects::projects::{project_project, ProjectProject};
use crate::projects::tasks::{project_task, ProjectTask};
use crate::projects::timesheets::{
    project_timesheet, timesheet_exchange_rate_snapshot, ProjectTimesheet,
};
use crate::submissions::SubmissionInput;
use crate::types::TaskState;

// ── ProjectProject ────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_project_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "project_project", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "project_project",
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

        let currency_id = parse_u64(col(&headers, row, "currency_id"));

        let saved = ctx.db.project_project().insert(ProjectProject {
            id: 0,
            organization_id,
            name,
            description: opt_str(col(&headers, row, "description")),
            active: true,
            sequence: parse_u32(col(&headers, row, "sequence")),
            company_id,
            currency_id,
            partner_id: opt_u64(col(&headers, row, "partner_id")),
            partner_email: None,
            partner_phone: None,
            partner_company_id: None,
            user_id: ctx.sender(),
            date_start: opt_timestamp(col(&headers, row, "date_start")),
            date: None,
            date_end: opt_timestamp(col(&headers, row, "date_end")),
            allow_subtasks: parse_bool(col(&headers, row, "allow_subtasks")),
            allow_recurring_tasks: false,
            allow_task_dependencies: false,
            allow_timesheets: parse_bool(col(&headers, row, "allow_timesheets")),
            allow_timesheet_timer: false,
            allow_material: false,
            allow_worksheets: false,
            allow_forecast: false,
            allow_wip_je: false,
            bill_type: {
                let v = col(&headers, row, "bill_type");
                if v.is_empty() {
                    "no_invoice".to_string()
                } else {
                    v.to_string()
                }
            },
            pricing_type: {
                let v = col(&headers, row, "pricing_type");
                if v.is_empty() {
                    "task_rate".to_string()
                } else {
                    v.to_string()
                }
            },
            rating_status: "no_rating".to_string(),
            rating_status_period: "monthly".to_string(),
            privacy_visibility: {
                let v = col(&headers, row, "privacy_visibility");
                if v.is_empty() {
                    "followers".to_string()
                } else {
                    v.to_string()
                }
            },
            access_instruction_message: None,
            task_count: 0,
            task_count_open: 0,
            task_count_closed: 0,
            task_count_in_progress: 0,
            task_count_blocked: 0,
            sale_order_id: None,
            sale_line_id: None,
            last_update_status: "on_track".to_string(),
            last_update_color: None,
            is_favorite: false,
            color: None,
            stage_id: opt_u64(col(&headers, row, "stage_id")),
            analytic_account_id: opt_u64(col(&headers, row, "analytic_account_id")),
            activity_ids: vec![],
            activity_state: None,
            activity_date_deadline: None,
            activity_type_id: None,
            activity_user_id: None,
            activity_summary: None,
            message_follower_ids: vec![],
            message_ids: vec![],
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        record_import_receipt_row(ctx, &job, saved.id, row_num);
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import project_project: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── ProjectTask ───────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_task_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "project_task", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "project_task",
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

        let saved = ctx.db.project_task().insert(ProjectTask {
            id: 0,
            organization_id,
            name,
            description: opt_str(col(&headers, row, "description")),
            priority: {
                let v = col(&headers, row, "priority");
                if v.is_empty() {
                    "0".to_string()
                } else {
                    v.to_string()
                }
            },
            sequence: parse_u32(col(&headers, row, "sequence")),
            stage_id: opt_u64(col(&headers, row, "stage_id")),
            state: TaskState::InProgress,
            kanban_state: "normal".to_string(),
            date_assign: None,
            date_deadline: opt_timestamp(col(&headers, row, "date_deadline")),
            date_start: opt_timestamp(col(&headers, row, "date_start")),
            date_end: None,
            color: None,
            company_id,
            project_id: opt_u64(col(&headers, row, "project_id")),
            user_ids: vec![],
            milestone_id: None,
            wbs_code: col(&headers, row, "wbs_code").to_string(),
            wbs_level: parse_u32(col(&headers, row, "wbs_level")),
            planned_hours: parse_f64(col(&headers, row, "planned_hours")),
            total_hours_spent: 0.0,
            effective_hours: 0.0,
            progress: 0.0,
            remaining_hours: parse_f64(col(&headers, row, "planned_hours")),
            sale_order_id: None,
            sale_line_id: None,
            partner_id: opt_u64(col(&headers, row, "partner_id")),
            partner_email: None,
            parent_id: opt_u64(col(&headers, row, "parent_id")),
            child_ids: vec![],
            subtask_count: 0,
            closed_subtask_count: 0,
            is_closed: false,
            is_blocked: false,
            allow_task_dependencies: false,
            depend_on_ids: vec![],
            dependent_ids: vec![],
            is_private: false,
            permitted_user_ids: vec![],
            activity_ids: vec![],
            activity_state: None,
            activity_date_deadline: None,
            activity_type_id: None,
            activity_user_id: None,
            activity_summary: None,
            message_follower_ids: vec![],
            message_ids: vec![],
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        record_import_receipt_row(ctx, &job, saved.id, row_num);
        imported += 1;
    }

    super::import_tracker::finish_assistant_import(ctx, job, imported, errors, &csv_data);
    log::info!(
        "Import project_task: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── ProjectTimesheet ──────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_timesheet_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    import_timesheet_csv_impl(ctx, organization_id, company_id, csv_data, false)
}

pub(super) fn import_timesheet_csv_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
    tracked: bool,
) -> Result<(), String> {
    let operation = if tracked {
        "erp.import_csv_tracked"
    } else {
        "erp.import_timesheet_csv"
    };
    check_permission(ctx, organization_id, "project_timesheet", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let default_company_currency_id = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .map(|c| c.currency_id)
        .ok_or("Company not found")?;
    if default_company_currency_id == 0 {
        return Err("Company currency is required for timesheet import".to_string());
    }
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "project_timesheet",
        None,
        rows.len() as u32,
    );
    let mut employees = std::collections::BTreeSet::new();
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let project_id = parse_u64(col(&headers, row, "project_id"));
        let employee_id = parse_u64(col(&headers, row, "employee_id"));

        if project_id == 0 || employee_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("project_id"),
                None,
                "project_id and employee_id are required",
            );
            errors += 1;
            continue;
        }

        // A CSV row has the same tenant boundary as a manually logged entry.
        if !ctx
            .db
            .project_project()
            .id()
            .find(&project_id)
            .is_some_and(|project| {
                project.organization_id == organization_id && project.company_id == company_id
            })
        {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("project_id"),
                Some(col(&headers, row, "project_id")),
                "project not available in this company",
            );
            errors += 1;
            continue;
        }
        if require_employee_in_scope(ctx, organization_id, company_id, employee_id).is_err() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("employee_id"),
                Some(col(&headers, row, "employee_id")),
                "employee not available in this company",
            );
            errors += 1;
            continue;
        }

        let raw_currency_id = col(&headers, row, "currency_id");
        let currency_id = match parse_import_id(raw_currency_id) {
            Ok(Some(id)) => {
                if let Err(err) = require_active_currency_for_organization(ctx, organization_id, id)
                {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("currency_id"),
                        Some(raw_currency_id),
                        &err,
                    );
                    errors += 1;
                    continue;
                }
                id
            }
            Ok(None) => default_company_currency_id,
            Err(err) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("currency_id"),
                    Some(raw_currency_id),
                    &err,
                );
                errors += 1;
                continue;
            }
        };

        let raw_task_id = col(&headers, row, "task_id");
        let task_id = match parse_import_id(raw_task_id) {
            Ok(Some(tid)) => {
                let Some(task) = ctx.db.project_task().id().find(&tid) else {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("task_id"),
                        Some(raw_task_id),
                        "task not found",
                    );
                    errors += 1;
                    continue;
                };
                if task.organization_id != organization_id {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("task_id"),
                        Some(raw_task_id),
                        "task does not belong to this organization",
                    );
                    errors += 1;
                    continue;
                }
                if task.company_id != company_id {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("task_id"),
                        Some(raw_task_id),
                        "task does not belong to this company",
                    );
                    errors += 1;
                    continue;
                }
                if task.project_id != Some(project_id) {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("task_id"),
                        Some(raw_task_id),
                        "task does not belong to this project",
                    );
                    errors += 1;
                    continue;
                }
                Some(tid)
            }
            Ok(None) => None,
            Err(err) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("task_id"),
                    Some(raw_task_id),
                    &err,
                );
                errors += 1;
                continue;
            }
        };

        let raw_product_id = col(&headers, row, "product_id");
        let product_id = match parse_import_id(raw_product_id) {
            Ok(Some(pid)) => {
                if let Err(err) = require_product_in_org(ctx, organization_id, pid) {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("product_id"),
                        Some(raw_product_id),
                        &err,
                    );
                    errors += 1;
                    continue;
                }
                Some(pid)
            }
            Ok(None) => None,
            Err(err) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("product_id"),
                    Some(raw_product_id),
                    &err,
                );
                errors += 1;
                continue;
            }
        };

        let raw_product_uom_id = col(&headers, row, "product_uom_id");
        let product_uom_id = match parse_import_id(raw_product_uom_id) {
            Ok(Some(uid)) => {
                if let Err(err) = require_uom_in_org(ctx, organization_id, uid, "Timesheet") {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("product_uom_id"),
                        Some(raw_product_uom_id),
                        &err,
                    );
                    errors += 1;
                    continue;
                }
                Some(uid)
            }
            Ok(None) => None,
            Err(err) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("product_uom_id"),
                    Some(raw_product_uom_id),
                    &err,
                );
                errors += 1;
                continue;
            }
        };

        let raw_account_id = col(&headers, row, "account_id");
        let account_id = match parse_import_id(raw_account_id) {
            Ok(Some(aid)) => {
                if let Err(err) =
                    require_active_account(ctx, organization_id, company_id, aid, "Timesheet")
                {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("account_id"),
                        Some(raw_account_id),
                        &err,
                    );
                    errors += 1;
                    continue;
                }
                Some(aid)
            }
            Ok(None) => None,
            Err(err) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("account_id"),
                    Some(raw_account_id),
                    &err,
                );
                errors += 1;
                continue;
            }
        };

        let encoding_uom_id = {
            let v = parse_u64(col(&headers, row, "encoding_uom_id"));
            if v == 0 {
                1
            } else {
                v
            }
        };
        let date = opt_timestamp(col(&headers, row, "date")).unwrap_or(ctx.timestamp);
        let unit_amount = parse_f64(col(&headers, row, "unit_amount"));
        if !unit_amount.is_finite() || unit_amount < 0.0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("unit_amount"),
                Some(col(&headers, row, "unit_amount")),
                "timesheet hours must be finite and nonnegative",
            );
            errors += 1;
            continue;
        }

        // Draft-only import policy — reject validated/billed CSV rows
        let status_col = col(&headers, row, "validation_status");
        if !status_col.is_empty() && status_col != "draft" && status_col != "0" {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("validation_status"),
                Some(status_col),
                "timesheet import is draft-only; validated/billed rows are rejected",
            );
            errors += 1;
            continue;
        }
        if opt_u64(col(&headers, row, "timesheet_invoice_id")).is_some() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("timesheet_invoice_id"),
                None,
                "cannot import billed timesheets",
            );
            errors += 1;
            continue;
        }

        let (currency_rate, company_currency_id) =
            match timesheet_exchange_rate_snapshot(ctx, organization_id, company_id, currency_id) {
                Ok(snapshot) => snapshot,
                Err(err) => {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("currency_id"),
                        Some(raw_currency_id),
                        &err,
                    );
                    errors += 1;
                    continue;
                }
            };

        let employee_cost = parse_f64(col(&headers, row, "employee_cost"));
        let sell_rate_raw = parse_f64(col(&headers, row, "sell_rate"));
        let sell_rate = if sell_rate_raw > 0.0 {
            sell_rate_raw
        } else {
            employee_cost
        };
        let amount = if unit_amount > 0.0 {
            unit_amount * employee_cost
        } else {
            parse_f64(col(&headers, row, "amount"))
        };
        let timesheet_revenue = unit_amount * sell_rate;

        let saved = ctx.db.project_timesheet().insert(ProjectTimesheet {
            id: 0,
            organization_id,
            name: col(&headers, row, "name").to_string(),
            project_id,
            task_id,
            employee_id,
            user_id: ctx.sender(),
            date,
            unit_amount,
            amount,
            product_id,
            product_uom_id,
            account_id,
            currency_id,
            company_id,
            is_timer_running: false,
            timer_start: None,
            timer_pause: None,
            employee_cost,
            sell_rate,
            timesheet_invoice_type: "non_billable".to_string(),
            timesheet_invoice_id: None,
            timesheet_revenue,
            currency_rate,
            company_currency_id,
            amount_company: amount * currency_rate,
            timesheet_revenue_company: timesheet_revenue * currency_rate,
            so_line: None,
            encoding_uom_id,
            validation_status: "draft".to_string(),
            validated_by: None,
            validated_at: None,
            department_id: None,
            manager_id: None,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        SubmissionInput::logged_timesheet(ctx, &saved, "recorded")
            .commit_submission(ctx, operation)?;
        employees.insert(saved.employee_id);
        record_import_receipt_row(ctx, &job, saved.id, row_num);
        imported += 1;
    }

    for employee_id in employees {
        crate::projects::capacity::refresh_employee_capacity(
            ctx,
            organization_id,
            company_id,
            employee_id,
        );
    }
    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import project_timesheet: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
