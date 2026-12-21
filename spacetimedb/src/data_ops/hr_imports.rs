/// HR CSV Imports — HrResource, HrDepartment, HrJobPosition, HrEmployee,
///                  HrContract, HrLeaveType, HrLeave,
///                  HrPayrollStructure, HrSalaryRule, HrPayslip
use spacetimedb::{ReducerContext, Table};

use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{
    begin_import_job, finish_import_job, import_content_sha256, record_import_error,
    record_import_receipt_row, reject_committed_import_replay, stamp_import_sha256, ImportJob,
};
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::hr::contracts::{hr_contract, HrContract};
use crate::hr::employees::{
    hr_department, hr_employee, hr_job_position, hr_resource, HrDepartment, HrEmployee,
    HrJobPosition, HrResource,
};
use crate::hr::leaves::{hr_leave, hr_leave_type, HrLeave, HrLeaveType};
use crate::hr::payroll::{
    hr_payroll_structure, hr_payslip, hr_salary_rule, HrPayrollStructure, HrPayslip, HrSalaryRule,
};
use crate::hr::relations::require_employee_in_scope;
use crate::types::{ContractState, EmploymentType, HrLeaveState, PayslipState};

/// Legacy organization imports read the CSV company. A tracked submission
/// may omit that column, but cannot override its authorized operating company.
fn hr_import_company(field: &str, scope: Option<u64>) -> Result<u64, String> {
    let Some(company_id) = scope else {
        return Ok(parse_u64(field));
    };
    if parse_import_id(field)?.is_some_and(|id| id != company_id) {
        return Err("company_id must match the selected company".into());
    }
    Ok(company_id)
}

fn employee_import_company(
    ctx: &ReducerContext,
    job: &ImportJob,
    row: u32,
    field: &str,
    scope: Option<u64>,
    employee_id: u64,
) -> Option<u64> {
    let company_id = match hr_import_company(field, scope) {
        Ok(id) => id,
        Err(message) => {
            record_import_error(ctx, job.id, row, Some("company_id"), None, &message);
            return None;
        }
    };
    if scope.is_some()
        && require_employee_in_scope(ctx, job.organization_id, company_id, employee_id).is_err()
    {
        record_import_error(
            ctx,
            job.id,
            row,
            Some("employee_id"),
            None,
            "Employee is unavailable in the selected company",
        );
        return None;
    }
    Some(company_id)
}

// ── HrResource ────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_resource_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_resource", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "hr_resource", None, rows.len() as u32);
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

        let resource_type = {
            let t = col(&headers, row, "resource_type");
            if t == "material" {
                "material".to_string()
            } else {
                "user".to_string()
            }
        };

        ctx.db.hr_resource().insert(HrResource {
            id: 0,
            organization_id,
            name,
            resource_type,
            user_id: None,
            time_efficiency: {
                let e = parse_f64(col(&headers, row, "time_efficiency"));
                if e == 0.0 {
                    100.0
                } else {
                    e
                }
            },
            is_active: parse_bool(col(&headers, row, "is_active")),
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_resource: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrDepartment ──────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_department_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_department", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_department",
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

        ctx.db.hr_department().insert(HrDepartment {
            id: 0,
            organization_id,
            company_id,
            name,
            complete_name: opt_str(col(&headers, row, "complete_name")),
            parent_id: opt_u64(col(&headers, row, "parent_id")),
            manager_id: opt_u64(col(&headers, row, "manager_id")),
            note: opt_str(col(&headers, row, "note")),
            is_active: parse_bool(col(&headers, row, "is_active")),
            color: opt_u64(col(&headers, row, "color")).map(|v| v as u32),
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_department: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrJobPosition ─────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_job_position_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_job_position", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_job_position",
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
        let state = {
            let s = col(&headers, row, "state");
            if s == "open" {
                "open".to_string()
            } else {
                "recruit".to_string()
            }
        };

        ctx.db.hr_job_position().insert(HrJobPosition {
            id: 0,
            organization_id,
            company_id,
            name,
            department_id: opt_u64(col(&headers, row, "department_id")),
            expected_employees: parse_u32(col(&headers, row, "expected_employees")),
            no_of_employee: parse_u32(col(&headers, row, "no_of_employee")),
            description: opt_str(col(&headers, row, "description")),
            requirements: opt_str(col(&headers, row, "requirements")),
            state,
            is_active: parse_bool(col(&headers, row, "is_active")),
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_job_position: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrEmployee ────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_employee_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_employee", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "hr_employee", None, rows.len() as u32);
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
        let employment_type = match col(&headers, row, "employment_type") {
            "part_time" | "parttime" => EmploymentType::PartTime,
            "contract" => EmploymentType::Contract,
            "intern" => EmploymentType::Intern,
            _ => EmploymentType::FullTime,
        };

        ctx.db.hr_employee().insert(HrEmployee {
            id: 0,
            organization_id,
            company_id,
            user_id: None,
            resource_id: opt_u64(col(&headers, row, "resource_id")),
            name,
            employee_number: opt_str(col(&headers, row, "employee_number")),
            job_title: opt_str(col(&headers, row, "job_title")),
            job_id: opt_u64(col(&headers, row, "job_id")),
            department_id: opt_u64(col(&headers, row, "department_id")),
            parent_id: opt_u64(col(&headers, row, "parent_id")),
            coach_id: opt_u64(col(&headers, row, "coach_id")),
            work_email: opt_str(col(&headers, row, "work_email")),
            work_phone: opt_str(col(&headers, row, "work_phone")),
            mobile_phone: opt_str(col(&headers, row, "mobile_phone")),
            work_location: opt_str(col(&headers, row, "work_location")),
            work_contact_partner_id: opt_u64(col(&headers, row, "work_contact_partner_id")),
            date_hired: opt_timestamp(col(&headers, row, "date_hired")),
            date_terminated: opt_timestamp(col(&headers, row, "date_terminated")),
            employment_type,
            gender: opt_str(col(&headers, row, "gender")),
            birthday: opt_timestamp(col(&headers, row, "birthday")),
            marital: opt_str(col(&headers, row, "marital")),
            emergency_contact: opt_str(col(&headers, row, "emergency_contact")),
            emergency_phone: opt_str(col(&headers, row, "emergency_phone")),
            barcode: opt_str(col(&headers, row, "barcode")),
            pin: opt_str(col(&headers, row, "pin")),
            image_url: opt_str(col(&headers, row, "image_url")),
            color: opt_u64(col(&headers, row, "color")).map(|v| v as u32),
            is_active: parse_bool(col(&headers, row, "is_active")),
            created_at: ctx.timestamp,
            deleted_at: None,
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_employee: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrContract ────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_contract_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    import_hr_contract_for_company(ctx, organization_id, None, csv_data)
}

pub(super) fn import_hr_contract_for_company(
    ctx: &ReducerContext,
    organization_id: u64,
    scope: Option<u64>,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_contract", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "hr_contract", None, rows.len() as u32);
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

        let Some(company_id) = employee_import_company(
            ctx,
            &job,
            row_num,
            col(&headers, row, "company_id"),
            scope,
            employee_id,
        ) else {
            errors += 1;
            continue;
        };
        let state = match col(&headers, row, "state") {
            "open" => ContractState::Open,
            "expired" => ContractState::Expired,
            "cancelled" => ContractState::Cancelled,
            _ => ContractState::New,
        };

        let saved = ctx.db.hr_contract().insert(HrContract {
            id: 0,
            organization_id,
            company_id,
            name,
            employee_id,
            job_id: opt_u64(col(&headers, row, "job_id")),
            department_id: opt_u64(col(&headers, row, "department_id")),
            date_start: opt_timestamp(col(&headers, row, "date_start")).unwrap_or(ctx.timestamp),
            date_end: opt_timestamp(col(&headers, row, "date_end")),
            wage: parse_f64(col(&headers, row, "wage")),
            currency_id: parse_u64(col(&headers, row, "currency_id")),
            state,
            notes: opt_str(col(&headers, row, "notes")),
            created_at: ctx.timestamp,
        });
        if scope.is_some() {
            record_import_receipt_row(ctx, &job, saved.id, row_num);
        }
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_contract: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrLeaveType ───────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_leave_type_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_leave_type", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_leave_type",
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

        ctx.db.hr_leave_type().insert(HrLeaveType {
            id: 0,
            organization_id,
            company_id,
            name,
            code: opt_str(col(&headers, row, "code")),
            color: opt_u64(col(&headers, row, "color")).map(|v| v as u32),
            allocation_type: {
                let a = col(&headers, row, "allocation_type");
                if a.is_empty() {
                    "fixed".to_string()
                } else {
                    a.to_string()
                }
            },
            validity_start: opt_timestamp(col(&headers, row, "validity_start")),
            validity_stop: opt_timestamp(col(&headers, row, "validity_stop")),
            max_leaves: parse_f64(col(&headers, row, "max_leaves")),
            is_active: parse_bool(col(&headers, row, "is_active")),
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_leave_type: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrLeave ───────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_leave_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    import_hr_leave_for_company(ctx, organization_id, None, csv_data)
}

pub(super) fn import_hr_leave_for_company(
    ctx: &ReducerContext,
    organization_id: u64,
    scope: Option<u64>,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_leave", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "hr_leave", None, rows.len() as u32);
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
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

        let leave_type_id = parse_u64(col(&headers, row, "leave_type_id"));
        if leave_type_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("leave_type_id"),
                None,
                "leave_type_id is required",
            );
            errors += 1;
            continue;
        }

        let Some(company_id) = employee_import_company(
            ctx,
            &job,
            row_num,
            col(&headers, row, "company_id"),
            scope,
            employee_id,
        ) else {
            errors += 1;
            continue;
        };
        let state_raw = col(&headers, row, "state").trim().to_lowercase();
        if !state_raw.is_empty() && state_raw != "draft" {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("state"),
                Some(&state_raw),
                "CSV import creates Draft leave only — omit state or use draft",
            );
            errors += 1;
            continue;
        }

        let saved = ctx.db.hr_leave().insert(HrLeave {
            id: 0,
            organization_id,
            company_id,
            employee_id,
            leave_type_id,
            name: opt_str(col(&headers, row, "name")),
            state: HrLeaveState::Draft,
            date_from: opt_timestamp(col(&headers, row, "date_from")).unwrap_or(ctx.timestamp),
            date_to: opt_timestamp(col(&headers, row, "date_to")).unwrap_or(ctx.timestamp),
            number_of_days: parse_f64(col(&headers, row, "number_of_days")),
            notes: opt_str(col(&headers, row, "notes")),
            manager_id: opt_u64(col(&headers, row, "manager_id")),
            first_approver_id: None,
            second_approver_id: None,
            created_at: ctx.timestamp,
            deleted_at: None,
        });
        if scope.is_some() {
            record_import_receipt_row(ctx, &job, saved.id, row_num);
        }
        imported += 1;
    }

    let job_id = job.id;
    finish_import_job(ctx, job, imported, errors);
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "hr_leave",
            record_id: job_id,
            action: "IMPORT",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "imported": imported,
                    "errors": errors,
                    "policy": "draft_only",
                })
                .to_string(),
            ),
            changed_fields: vec!["csv".to_string()],
            metadata: Some(format!(r#"{{"import_job_id":{job_id}}}"#)),
        },
    );
    log::info!("Import hr_leave: imported={}, errors={}", imported, errors);
    Ok(())
}

// ── HrPayrollStructure ────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_payroll_structure_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_payroll", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_payroll_structure",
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

        let type_ = {
            let t = col(&headers, row, "type_");
            if t.is_empty() {
                "employee".to_string()
            } else {
                t.to_string()
            }
        };

        ctx.db.hr_payroll_structure().insert(HrPayrollStructure {
            id: 0,
            organization_id,
            name,
            type_,
            is_active: parse_bool(col(&headers, row, "is_active")),
            created_at: ctx.timestamp,
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_payroll_structure: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrSalaryRule ──────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_salary_rule_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_payroll", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "hr_salary_rule",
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

        let code = col(&headers, row, "code").to_string();
        if code.is_empty() {
            record_import_error(ctx, job.id, row_num, Some("code"), None, "code is required");
            errors += 1;
            continue;
        }

        let structure_id = parse_u64(col(&headers, row, "structure_id"));
        if structure_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("structure_id"),
                None,
                "structure_id is required",
            );
            errors += 1;
            continue;
        }

        let condition_type = {
            let c = col(&headers, row, "condition_type");
            if c.is_empty() {
                "none".to_string()
            } else {
                c.to_string()
            }
        };

        let amount_type = {
            let a = col(&headers, row, "amount_type");
            if a.is_empty() {
                "fix".to_string()
            } else {
                a.to_string()
            }
        };

        ctx.db.hr_salary_rule().insert(HrSalaryRule {
            id: 0,
            organization_id,
            name,
            code,
            structure_id,
            category: {
                let c = col(&headers, row, "category");
                if c.is_empty() {
                    "BASIC".to_string()
                } else {
                    c.to_string()
                }
            },
            condition_type,
            amount_type,
            amount_fix: parse_f64(col(&headers, row, "amount_fix")),
            amount_percentage: parse_f64(col(&headers, row, "amount_percentage")),
            sequence: parse_u32(col(&headers, row, "sequence")),
            is_active: parse_bool(col(&headers, row, "is_active")),
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import hr_salary_rule: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── HrPayslip ─────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_hr_payslip_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    csv_data: String,
) -> Result<(), String> {
    import_hr_payslip_for_company(ctx, organization_id, None, csv_data)
}

pub(super) fn import_hr_payslip_for_company(
    ctx: &ReducerContext,
    organization_id: u64,
    scope: Option<u64>,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_payroll", "create")?;
    let (headers, rows) = parse_csv(&csv_data)?;
    for required in ["employee_id", "struct_id"] {
        if !headers.iter().any(|header| header == required) {
            return Err(format!("CSV is missing required header '{required}'"));
        }
    }
    for (index, header) in headers.iter().enumerate() {
        if header.is_empty() {
            return Err("CSV contains an empty header".to_string());
        }
        if headers[..index].contains(header) {
            return Err(format!("CSV contains duplicate header '{header}'"));
        }
    }
    if rows.is_empty() {
        return Err("CSV contains no data rows".to_string());
    }
    let sha256 = import_content_sha256(&csv_data);
    reject_committed_import_replay(ctx, organization_id, "hr_payslip", &sha256)?;
    let job = begin_import_job(ctx, organization_id, "hr_payslip", None, rows.len() as u32);
    let job = stamp_import_sha256(ctx, job, &sha256);
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        if row.len() != headers.len() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                None,
                None,
                "row column count does not match the header; quote values containing commas",
            );
            errors += 1;
            continue;
        }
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

        let struct_id = parse_u64(col(&headers, row, "struct_id"));
        if struct_id == 0 {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("struct_id"),
                None,
                "struct_id is required",
            );
            errors += 1;
            continue;
        }

        let Some(company_id) = employee_import_company(
            ctx,
            &job,
            row_num,
            col(&headers, row, "company_id"),
            scope,
            employee_id,
        ) else {
            errors += 1;
            continue;
        };
        let name = {
            let n = col(&headers, row, "name").to_string();
            if n.is_empty() {
                format!("Payslip #{}", employee_id)
            } else {
                n
            }
        };
        let basic_wage_raw = col(&headers, row, "basic_wage");
        let basic_wage = match parse_import_money(basic_wage_raw) {
            Ok(value) => value.unwrap_or(0.0),
            Err(message) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("basic_wage"),
                    Some(basic_wage_raw),
                    message,
                );
                errors += 1;
                continue;
            }
        };
        let gross_wage = match parse_import_money(col(&headers, row, "gross_wage")) {
            Ok(value) => value.filter(|amount| *amount != 0.0).unwrap_or(basic_wage),
            Err(message) => {
                let raw = col(&headers, row, "gross_wage");
                record_import_error(ctx, job.id, row_num, Some("gross_wage"), Some(raw), message);
                errors += 1;
                continue;
            }
        };
        let net_wage = match parse_import_money(col(&headers, row, "net_wage")) {
            Ok(value) => value.filter(|amount| *amount != 0.0).unwrap_or(basic_wage),
            Err(message) => {
                let raw = col(&headers, row, "net_wage");
                record_import_error(ctx, job.id, row_num, Some("net_wage"), Some(raw), message);
                errors += 1;
                continue;
            }
        };
        let state_raw = col(&headers, row, "state").trim().to_lowercase();
        if !state_raw.is_empty() && state_raw != "draft" {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("state"),
                Some(&state_raw),
                "CSV import creates Draft payslip only — omit state or use draft",
            );
            errors += 1;
            continue;
        }

        let saved = ctx.db.hr_payslip().insert(HrPayslip {
            id: 0,
            organization_id,
            company_id,
            name,
            number: opt_str(col(&headers, row, "number")),
            employee_id,
            contract_id: opt_u64(col(&headers, row, "contract_id")),
            struct_id,
            date_from: opt_timestamp(col(&headers, row, "date_from")).unwrap_or(ctx.timestamp),
            date_to: opt_timestamp(col(&headers, row, "date_to")).unwrap_or(ctx.timestamp),
            basic_wage,
            gross_wage,
            net_wage,
            state: PayslipState::Draft,
            calculation_source: opt_str(col(&headers, row, "calculation_source")),
            calculation_metadata: opt_str(col(&headers, row, "calculation_metadata")),
            account_move_id: None,
            export_intent_id: None,
            notes: opt_str(col(&headers, row, "notes")),
            created_at: ctx.timestamp,
        });
        if scope.is_some() {
            record_import_receipt_row(ctx, &job, saved.id, row_num);
        }
        imported += 1;
    }

    let job_id = job.id;
    finish_import_job(ctx, job, imported, errors);
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "hr_payslip",
            record_id: job_id,
            action: "IMPORT",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "imported": imported,
                    "errors": errors,
                    "policy": "draft_only",
                })
                .to_string(),
            ),
            changed_fields: vec!["csv".to_string()],
            metadata: Some(format!(r#"{{"import_job_id":{job_id}}}"#)),
        },
    );
    log::info!(
        "Import hr_payslip: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

/// Import money is deliberately locale-neutral. Accepting commas here would
/// make `1,234` ambiguous between a decimal and a thousands separator and can
/// also shift columns in an unquoted CSV row. Callers must export a dot-decimal
/// value without grouping separators.
fn parse_import_money(raw: &str) -> Result<Option<f64>, &'static str> {
    let value = raw.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.contains(',') {
        return Err("use dot-decimal numbers without locale grouping separators");
    }
    let parsed = value
        .parse::<f64>()
        .map_err(|_| "must be a valid dot-decimal number")?;
    if !parsed.is_finite() {
        return Err("must be a finite number");
    }
    Ok(Some(parsed))
}

#[cfg(test)]
mod import_company_tests {
    use super::hr_import_company;

    #[test]
    fn tracked_hr_rows_inherit_or_confirm_the_authorized_company() {
        assert_eq!(hr_import_company("", Some(12)), Ok(12));
        assert_eq!(hr_import_company("12", Some(12)), Ok(12));
        for other in ["0", "11", "bad"] {
            assert!(hr_import_company(other, Some(12)).is_err());
        }
        assert_eq!(hr_import_company("11", None), Ok(11));
    }
}
