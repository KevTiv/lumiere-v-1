//! Scoped relational loaders shared by HR mutation reducers.

use spacetimedb::ReducerContext;

use crate::hr::employees::hr_employee;

/// Validate that an employee belongs to the given organization and company.
///
/// Error text matches the former per-module `assert_employee_scope` copies
/// exactly so existing reducers retain identical rejection messages.
pub(crate) fn require_employee_in_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) -> Result<(), String> {
    check_employee_scope(
        ctx,
        organization_id,
        company_id,
        employee_id,
        "Employee belongs to a different organization",
    )
}

/// Attendance and workforce planning report the same error for either scope mismatch.
pub(super) fn assert_employee_in_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) -> Result<(), String> {
    check_employee_scope(
        ctx,
        organization_id,
        company_id,
        employee_id,
        "Employee does not belong to this company",
    )
}

fn check_employee_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    organization_error: &str,
) -> Result<(), String> {
    let emp = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .ok_or("Employee not found")?;
    if emp.organization_id != organization_id {
        return Err(organization_error.to_string());
    }
    if emp.company_id != company_id {
        return Err("Employee does not belong to this company".to_string());
    }
    Ok(())
}
