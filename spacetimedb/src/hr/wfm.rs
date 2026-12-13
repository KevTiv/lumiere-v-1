/// Workforce planning — labor cost snapshots, shift optimization jobs and capacity.
/// HR and project planning share employee schedules, holidays and approved leave.
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::reference::require_active_currency_by_id;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::hr::attendance::hr_attendance;
use crate::hr::employees::hr_employee;
use crate::projects::capacity::{scheduled_and_leave_hours, MICROS_PER_DAY};

// ── Tables ────────────────────────────────────────────────────────────────────

/// Point-in-time labor cost view (metadata for dashboards / export hooks).
#[spacetimedb::table(
    accessor = hr_labor_cost_snapshot,
    public,
    index(accessor = labor_cost_by_org, btree(columns = [organization_id])),
    index(accessor = labor_cost_by_company, btree(columns = [company_id])),
    index(accessor = labor_cost_by_employee, btree(columns = [employee_id]))
)]
pub struct HrLaborCostSnapshot {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    /// `None` = company-level rollup snapshot.
    pub employee_id: Option<u64>,
    pub period_start: Timestamp,
    pub period_end: Timestamp,
    pub total_labor_cost: f64,
    pub currency_id: u64,
    /// Immutable display snapshot captured from the canonical currency row.
    pub currency_code_snapshot: String,
    /// draft | computed | stale
    pub status: String,
    pub metadata: Option<String>,
    pub created_at: Timestamp,
}

/// Async shift-optimization job hook (external engine consumes metadata).
#[spacetimedb::table(
    accessor = hr_shift_opt_job,
    public,
    index(accessor = shift_opt_by_org, btree(columns = [organization_id])),
    index(accessor = shift_opt_by_company, btree(columns = [company_id])),
    index(accessor = shift_opt_by_status, btree(columns = [status]))
)]
pub struct HrShiftOptJob {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    /// queued | running | done | failed
    pub status: String,
    /// Human-readable scope label (team, site, week, …).
    pub scope: String,
    pub metadata: Option<String>,
    pub result_summary: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

/// Leave- and attendance-aware capacity snapshot for PSA adjacency.
#[spacetimedb::table(
    accessor = hr_capacity_forecast,
    public,
    index(accessor = hr_capacity_by_org, btree(columns = [organization_id])),
    index(accessor = hr_capacity_by_company, btree(columns = [company_id])),
    index(accessor = hr_capacity_by_employee, btree(columns = [employee_id]))
)]
pub struct HrCapacityForecast {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub employee_id: u64,
    pub period_start: Timestamp,
    pub period_end: Timestamp,
    pub scheduled_hours: f64,
    pub leave_hours: f64,
    pub attendance_hours: f64,
    pub available_hours: f64,
    pub metadata: Option<String>,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateHrLaborCostSnapshotParams {
    pub employee_id: Option<u64>,
    pub period_start: Timestamp,
    pub period_end: Timestamp,
    pub total_labor_cost: f64,
    pub currency_id: u64,
    pub status: String,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateHrShiftOptJobParams {
    pub scope: String,
    pub status: String,
    pub metadata: Option<String>,
    pub result_summary: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RefreshHrCapacityForecastParams {
    pub employee_id: Option<u64>,
    pub period_start: Timestamp,
    pub period_end: Timestamp,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn assert_employee_in_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) -> Result<(), String> {
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .ok_or("Employee not found")?;
    if employee.organization_id != organization_id || employee.company_id != company_id {
        return Err("Employee does not belong to this company".to_string());
    }
    Ok(())
}

fn validate_period(period_start: Timestamp, period_end: Timestamp) -> Result<(), String> {
    if period_end < period_start {
        return Err("period_end must be on or after period_start".to_string());
    }
    Ok(())
}

fn normalize_labor_cost_status(status: &str) -> Result<String, String> {
    let s = status.trim().to_lowercase();
    match s.as_str() {
        "draft" | "computed" | "stale" => Ok(s),
        _ => Err("status must be draft, computed, or stale".to_string()),
    }
}

fn normalize_shift_opt_status(status: &str) -> Result<String, String> {
    let s = status.trim().to_lowercase();
    match s.as_str() {
        "queued" | "running" | "done" | "failed" => Ok(s),
        _ => Err("status must be queued, running, done, or failed".to_string()),
    }
}

fn attendance_hours_in_period(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    period_start: Timestamp,
    period_end: Timestamp,
) -> f64 {
    // All capacity periods include both UTC dates. Punch intervals are half-open
    // and may straddle either boundary (for example an overnight shift).
    let start = period_start
        .to_micros_since_unix_epoch()
        .div_euclid(MICROS_PER_DAY)
        .saturating_mul(MICROS_PER_DAY);
    let end = (period_end
        .to_micros_since_unix_epoch()
        .div_euclid(MICROS_PER_DAY)
        + 1)
    .saturating_mul(MICROS_PER_DAY);
    ctx.db
        .hr_attendance()
        .attendance_by_employee()
        .filter(&employee_id)
        .filter(|p| p.organization_id == organization_id && p.company_id == company_id)
        .filter_map(|p| {
            let from = p.check_in.to_micros_since_unix_epoch().max(start);
            let to = p.check_out?.to_micros_since_unix_epoch().min(end);
            Some(to.saturating_sub(from).max(0) as f64 / 3_600_000_000.0)
        })
        .sum()
}

fn write_hr_forecast(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    period_start: Timestamp,
    period_end: Timestamp,
    existing_id: Option<u64>,
) {
    let Some(employee) = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .filter(|e| e.organization_id == organization_id && e.company_id == company_id)
    else {
        return;
    };
    let (scheduled_hours, leave_hours) = scheduled_and_leave_hours(
        ctx,
        organization_id,
        company_id,
        employee_id,
        employee.resource_id,
        period_start,
        period_end,
    );
    let attendance_hours = attendance_hours_in_period(
        ctx,
        organization_id,
        company_id,
        employee_id,
        period_start,
        period_end,
    );
    let row = HrCapacityForecast {
        id: existing_id.unwrap_or(0),
        organization_id,
        company_id,
        employee_id,
        period_start,
        period_end,
        scheduled_hours,
        leave_hours,
        attendance_hours,
        available_hours: scheduled_hours - leave_hours,
        metadata: Some(
            serde_json::json!({
                "source": "working_calendar",
                "psa_adjacent": true,
                "attendance_hours": attendance_hours,
            })
            .to_string(),
        ),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
    };
    if existing_id.is_some() {
        ctx.db.hr_capacity_forecast().id().update(row);
    } else {
        ctx.db.hr_capacity_forecast().insert(row);
    }
}

pub fn refresh_hr_capacity_forecast_for_employee(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    period_start: Timestamp,
    period_end: Timestamp,
) {
    let existing = ctx
        .db
        .hr_capacity_forecast()
        .hr_capacity_by_employee()
        .filter(&employee_id)
        .find(|f| {
            f.organization_id == organization_id
                && f.company_id == company_id
                && f.period_start == period_start
                && f.period_end == period_end
        });
    write_hr_forecast(
        ctx,
        organization_id,
        company_id,
        employee_id,
        period_start,
        period_end,
        existing.map(|f| f.id),
    );
}

/// HR keeps more than one selected period per employee. Refresh every saved
/// window in place, without inventing a default forecast on each attendance punch.
pub(crate) fn refresh_existing_hr_forecasts(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) {
    let windows: Vec<_> = ctx
        .db
        .hr_capacity_forecast()
        .hr_capacity_by_employee()
        .filter(&employee_id)
        .filter(|f| f.organization_id == organization_id && f.company_id == company_id)
        .map(|f| (f.id, f.period_start, f.period_end))
        .collect();
    for (id, start, end) in windows {
        write_hr_forecast(
            ctx,
            organization_id,
            company_id,
            employee_id,
            start,
            end,
            Some(id),
        );
    }
}

// ── Reducers ──────────────────────────────────────────────────────────────────

#[reducer]
pub fn create_hr_labor_cost_snapshot(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateHrLaborCostSnapshotParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_labor_cost_snapshot", "create")?;
    validate_period(params.period_start, params.period_end)?;

    if let Some(employee_id) = params.employee_id {
        assert_employee_in_company(ctx, organization_id, company_id, employee_id)?;
    }

    let currency = require_active_currency_by_id(ctx, params.currency_id)?;

    let status = normalize_labor_cost_status(&params.status)?;

    let row = ctx.db.hr_labor_cost_snapshot().insert(HrLaborCostSnapshot {
        id: 0,
        organization_id,
        company_id,
        employee_id: params.employee_id,
        period_start: params.period_start,
        period_end: params.period_end,
        total_labor_cost: params.total_labor_cost,
        currency_id: currency.id,
        currency_code_snapshot: currency.code,
        status,
        metadata: params.metadata,
        created_at: ctx.timestamp,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "hr_labor_cost_snapshot",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "employee_id": params.employee_id,
                    "total_labor_cost": params.total_labor_cost,
                })
                .to_string(),
            ),
            changed_fields: vec!["total_labor_cost".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn create_hr_shift_opt_job(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateHrShiftOptJobParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_shift_opt_job", "create")?;

    if params.scope.trim().is_empty() {
        return Err("scope cannot be empty".to_string());
    }

    let status = normalize_shift_opt_status(&params.status)?;

    let row = ctx.db.hr_shift_opt_job().insert(HrShiftOptJob {
        id: 0,
        organization_id,
        company_id,
        status,
        scope: params.scope,
        metadata: params.metadata,
        result_summary: params.result_summary,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "hr_shift_opt_job",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn refresh_hr_capacity_forecast(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: RefreshHrCapacityForecastParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "hr_capacity_forecast", "write")?;
    crate::core::organization::company_id_from_scope(ctx, organization_id, Some(company_id))?;
    validate_period(params.period_start, params.period_end)?;

    let employee_ids: Vec<u64> = if let Some(employee_id) = params.employee_id {
        assert_employee_in_company(ctx, organization_id, company_id, employee_id)?;
        vec![employee_id]
    } else {
        ctx.db
            .hr_employee()
            .employee_by_company()
            .filter(&company_id)
            .filter(|e| e.organization_id == organization_id)
            .map(|e| e.id)
            .collect()
    };

    let employee_count = employee_ids.len();

    for employee_id in employee_ids {
        refresh_hr_capacity_forecast_for_employee(
            ctx,
            organization_id,
            company_id,
            employee_id,
            params.period_start,
            params.period_end,
        );
    }

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "hr_capacity_forecast",
            record_id: 0,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: Some(
                serde_json::json!({
                    "employee_count": employee_count,
                })
                .to_string(),
            ),
        },
    );
    Ok(())
}
