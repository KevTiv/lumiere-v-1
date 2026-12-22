/// Expenses CSV Imports — HrExpense, HrExpenseSheet
use spacetimedb::{ReducerContext, Table};

use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{begin_import_job, finish_import_job, record_import_error};
use crate::expenses::expenses::{
    expense_sheet, hr_expense, validate_draft_expense_sheet, HrExpense, HrExpenseSheet,
};
use crate::helpers::check_permission;
use crate::types::{ExpenseLineKind, ExpenseSheetState, ExpenseState};

// ── HrExpense ─────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_expense_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_expense", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "hr_expense", None, rows.len() as u32);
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

        let company_id = parse_u64(col(&headers, row, "company_id"));
        let employee_id = parse_u64(col(&headers, row, "employee_id"));
        if employee_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("employee_id"),
                None,
                "employee_id is required",
            );
            errors += 1;
            continue;
        }

        // Draft-only by default — never allow Posted/Done without JE via CSV.
        // Break-glass: set allow_non_draft=true to import Submitted/Approved/Refused only.
        let allow_flag = col(&headers, row, "allow_non_draft");
        let allow_non_draft = allow_flag.eq_ignore_ascii_case("1")
            || allow_flag.eq_ignore_ascii_case("true")
            || allow_flag.eq_ignore_ascii_case("yes");
        let state_raw = col(&headers, row, "state");
        let state = if !allow_non_draft {
            match state_raw {
                "" | "draft" => ExpenseState::Draft,
                "submitted" | "approved" | "posted" | "done" | "refused" => {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("state"),
                        Some(state_raw),
                        "CSV import allows Draft expense lines only (set allow_non_draft=true for break-glass)",
                    );
                    errors += 1;
                    continue;
                }
                _ => ExpenseState::Draft,
            }
        } else {
            match state_raw {
                "" | "draft" => ExpenseState::Draft,
                "submitted" => ExpenseState::Submitted,
                "approved" => ExpenseState::Approved,
                "refused" => ExpenseState::Refused,
                "posted" | "done" => {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("state"),
                        Some(state_raw),
                        "CSV cannot import Posted/Done expense lines (no account_move_id on line)",
                    );
                    errors += 1;
                    continue;
                }
                _ => ExpenseState::Draft,
            }
        };
        let attachment_ids = vec_u64(col(&headers, row, "attachment_ids"));
        let has_receipt = !attachment_ids.is_empty();

        let expense = HrExpense {
            id: 0,
            organization_id,
            company_id,
            name,
            employee_id,
            product_id: opt_u64(col(&headers, row, "product_id")),
            date: opt_timestamp(col(&headers, row, "date")).unwrap_or(ctx.timestamp),
            total_amount: parse_f64(col(&headers, row, "total_amount")),
            currency_id: parse_u64(col(&headers, row, "currency_id")),
            quantity: {
                let q = parse_f64(col(&headers, row, "quantity"));
                if q == 0.0 {
                    1.0
                } else {
                    q
                }
            },
            unit_amount: parse_f64(col(&headers, row, "unit_amount")),
            tax_ids: vec_u64(col(&headers, row, "tax_ids")),
            account_id: opt_u64(col(&headers, row, "account_id")),
            analytic_account_id: opt_u64(col(&headers, row, "analytic_account_id")),
            project_id: opt_u64(col(&headers, row, "project_id")),
            line_kind: match col(&headers, row, "line_kind") {
                "mileage" => ExpenseLineKind::Mileage,
                "per_diem" | "perdiem" => ExpenseLineKind::PerDiem,
                _ => ExpenseLineKind::Standard,
            },
            mileage_distance: opt_f64(col(&headers, row, "mileage_distance")),
            mileage_rate_id: opt_u64(col(&headers, row, "mileage_rate_id")),
            per_diem_days: opt_f64(col(&headers, row, "per_diem_days")),
            per_diem_rate_id: opt_u64(col(&headers, row, "per_diem_rate_id")),
            sheet_id: opt_u64(col(&headers, row, "sheet_id")),
            state,
            description: opt_str(col(&headers, row, "description")),
            attachment_ids,
            has_receipt,
            client_request_id: opt_str(col(&headers, row, "client_request_id")),
            payment_mode: match col(&headers, row, "payment_mode") {
                "corporate_card" | "card" => crate::types::ExpensePaymentMode::CorporateCard,
                _ => crate::types::ExpensePaymentMode::OutOfPocket,
            },
            merchant_key: opt_str(col(&headers, row, "merchant_key")),
            fraud_hold: false,
            fraud_reason: None,
            duplicate_of_id: None,
            policy_hold: false,
            created_at: ctx.timestamp,
        };
        if let Some(sheet_id) = expense.sheet_id {
            if !matches!(expense.state, ExpenseState::Draft | ExpenseState::Submitted)
                || validate_draft_expense_sheet(ctx, &expense, sheet_id).is_err()
            {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("sheet_id"),
                    Some(col(&headers, row, "sheet_id")),
                    "Expense must be eligible for a matching draft report",
                );
                errors += 1;
                continue;
            }
        }
        ctx.db.hr_expense().insert(expense);
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_expense: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrExpenseSheet ────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_expense_sheet_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_expense_sheet", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_expense_sheet",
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

        let company_id = parse_u64(col(&headers, row, "company_id"));
        let employee_id = parse_u64(col(&headers, row, "employee_id"));
        if employee_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("employee_id"),
                None,
                "employee_id is required",
            );
            errors += 1;
            continue;
        }

        // Wave B: Draft-only by default — reject terminal states without break-glass.
        let state_raw = col(&headers, row, "state");
        let state = match state_raw {
            "" | "draft" => ExpenseSheetState::Draft,
            "submitted" | "approved" | "posted" | "done" | "refused" => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("state"),
                    Some(state_raw),
                    "CSV import allows Draft sheets only",
                );
                errors += 1;
                continue;
            }
            _ => ExpenseSheetState::Draft,
        };

        let currency_id = parse_u64(col(&headers, row, "currency_id"));
        ctx.db.expense_sheet().insert(HrExpenseSheet {
            id: 0,
            organization_id,
            company_id,
            name,
            employee_id,
            state,
            total_amount: parse_f64(col(&headers, row, "total_amount")),
            currency_id,
            currency_rate: 1.0,
            company_currency_id: currency_id,
            accounting_date: opt_timestamp(col(&headers, row, "accounting_date")),
            account_move_id: None,
            reimbursement_move_id: None,
            rebill_move_id: None,
            submitted_by: None,
            approver_id: None,
            notes: opt_str(col(&headers, row, "notes")),
            metadata: None,
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_expense_sheet: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
