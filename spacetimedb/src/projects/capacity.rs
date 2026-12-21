//! PSA working calendars, public holidays, resource allocations, and capacity snapshots.
//!
//! # Capacity projection choice
//! SpacetimeDB live SQL cannot join calendar − leave − allocations − timesheets into a
//! single computed view. Remaining capacity is therefore materialised in
//! [`ResourceCapacitySnapshot`] and refreshed in-reducer (same txn) when bookings,
//! leave, timesheets or the working calendar change. The subscription key
//! `resource-capacity-by-employee` reads that table.
//!
//! # Tables
//! | Table | Description |
//! |-------|-------------|
//! | **WorkingCalendar** | Company working-hours calendar (pack-aware) |
//! | **PublicHoliday** | Pack-keyed holiday dates (org-scoped copies) |
//! | **ResourceAllocation** | Employee/resource booking onto project/task |
//! | **ResourceCapacitySnapshot** | Materialised remaining capacity per employee |

use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::organization::company_id_from_scope;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::hr::attendance::hr_work_schedule;
use crate::hr::employees::{hr_employee, hr_resource};
use crate::hr::leaves::hr_leave;
use crate::hr::wfm::{hr_capacity_forecast, refresh_existing_hr_forecasts};
use crate::projects::project_accounting::{
    refresh_employee_utilisation, resource_utilisation_snapshot,
};
use crate::projects::projects::project_project;
use crate::projects::psa_advanced::{
    capacity_forecast_snapshot, refresh_capacity_forecast_for_employee,
};
use crate::projects::tasks::project_task;
use crate::projects::timesheets::project_timesheet;
use crate::types::HrLeaveState;

mod calculation;
use calculation::{Actual, Booking, Calendar, Period, Projection};

// ── Tables ───────────────────────────────────────────────────────────────────

/// Company working calendar — hours/day and weekday mask (PSA-owned; not manufacturing).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = working_calendar,
    public,
    index(accessor = calendar_by_org, btree(columns = [organization_id])),
    index(accessor = calendar_by_company, btree(columns = [company_id])),
    index(accessor = calendar_by_pack, btree(columns = [pack_key]))
)]
pub struct WorkingCalendar {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub name: String,
    /// Country pack key (`au`, `nz`, `za`, `sg`, …). Empty string when unassigned.
    pub pack_key: String,
    pub hours_per_day: f64,
    pub work_monday: bool,
    pub work_tuesday: bool,
    pub work_wednesday: bool,
    pub work_thursday: bool,
    pub work_friday: bool,
    pub work_saturday: bool,
    pub work_sunday: bool,
    pub active: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Public holiday — pack-keyed, org-scoped (pilot seeds copy pack catalogs into the org).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = public_holiday,
    public,
    index(accessor = holiday_by_org, btree(columns = [organization_id])),
    index(accessor = holiday_by_pack, btree(columns = [pack_key])),
    index(accessor = holiday_by_calendar, btree(columns = [calendar_id]))
)]
pub struct PublicHoliday {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub calendar_id: Option<u64>,
    pub pack_key: String,
    pub name: String,
    pub holiday_date: Timestamp,
    pub is_recurring: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Resource allocation booking — employee and/or hr_resource onto project/task.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = resource_allocation,
    public,
    index(accessor = allocation_by_org, btree(columns = [organization_id])),
    index(accessor = allocation_by_company, btree(columns = [company_id])),
    index(accessor = allocation_by_employee, btree(columns = [employee_id])),
    index(accessor = allocation_by_resource, btree(columns = [resource_id])),
    index(accessor = allocation_by_project, btree(columns = [project_id]))
)]
pub struct ResourceAllocation {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub employee_id: Option<u64>,
    pub resource_id: Option<u64>,
    pub project_id: u64,
    pub task_id: Option<u64>,
    pub date_from: Timestamp,
    pub date_to: Timestamp,
    /// Absolute hours booked in the range (0 when using percent).
    pub allocated_hours: f64,
    /// Percent of available capacity (0–100); 0 when using absolute hours.
    pub allocation_percent: f64,
    pub name: Option<String>,
    pub notes: Option<String>,
    /// When true, create/update rejects if remaining capacity would go negative.
    pub enforce_capacity: bool,
    pub active: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Materialised remaining capacity for live `resource-capacity-by-employee` subscriptions.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = resource_capacity_snapshot,
    public,
    index(accessor = capacity_by_org, btree(columns = [organization_id])),
    index(accessor = capacity_by_company, btree(columns = [company_id])),
    index(accessor = capacity_by_employee, btree(columns = [employee_id])),
    index(accessor = capacity_by_resource, btree(columns = [resource_id]))
)]
pub struct ResourceCapacitySnapshot {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub employee_id: Option<u64>,
    pub resource_id: Option<u64>,
    pub period_start: Timestamp,
    pub period_end: Timestamp,
    pub available_hours: f64,
    pub leave_hours: f64,
    /// Outstanding confirmed and pipeline hours after matching actuals.
    pub allocated_hours: f64,
    pub actual_hours: f64,
    /// available − leave − allocations − actual timesheet hours
    pub remaining_hours: f64,
    pub calendar_id: Option<u64>,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateWorkingCalendarParams {
    pub name: String,
    pub pack_key: String,
    pub hours_per_day: f64,
    pub work_monday: bool,
    pub work_tuesday: bool,
    pub work_wednesday: bool,
    pub work_thursday: bool,
    pub work_friday: bool,
    pub work_saturday: bool,
    pub work_sunday: bool,
    pub active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateWorkingCalendarParams {
    pub name: Option<String>,
    pub pack_key: Option<String>,
    pub hours_per_day: Option<f64>,
    pub work_monday: Option<bool>,
    pub work_tuesday: Option<bool>,
    pub work_wednesday: Option<bool>,
    pub work_thursday: Option<bool>,
    pub work_friday: Option<bool>,
    pub work_saturday: Option<bool>,
    pub work_sunday: Option<bool>,
    pub active: Option<bool>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePublicHolidayParams {
    pub calendar_id: Option<u64>,
    pub pack_key: String,
    pub name: String,
    pub holiday_date: Timestamp,
    pub is_recurring: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdatePublicHolidayParams {
    pub calendar_id: Option<Option<u64>>,
    pub pack_key: Option<String>,
    pub name: Option<String>,
    pub holiday_date: Option<Timestamp>,
    pub is_recurring: Option<bool>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateResourceAllocationParams {
    pub employee_id: Option<u64>,
    pub resource_id: Option<u64>,
    pub project_id: u64,
    pub task_id: Option<u64>,
    pub date_from: Timestamp,
    pub date_to: Timestamp,
    pub allocated_hours: f64,
    pub allocation_percent: f64,
    pub name: Option<String>,
    pub notes: Option<String>,
    pub enforce_capacity: bool,
    pub active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateResourceAllocationParams {
    pub employee_id: Option<Option<u64>>,
    pub resource_id: Option<Option<u64>>,
    pub project_id: Option<u64>,
    pub task_id: Option<Option<u64>>,
    pub date_from: Option<Timestamp>,
    pub date_to: Option<Timestamp>,
    pub allocated_hours: Option<f64>,
    pub allocation_percent: Option<f64>,
    pub name: Option<Option<String>>,
    pub notes: Option<Option<String>>,
    pub enforce_capacity: Option<bool>,
    pub active: Option<bool>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct SeedPackHolidaysParams {
    /// Pack keys to seed (e.g. `au`, `nz`, `za`, `sg`). Empty = default pilot set.
    pub pack_keys: Vec<String>,
    pub calendar_id: Option<u64>,
}

// ── Helpers ──────────────────────────────────────────────────────────────────

pub(crate) const MICROS_PER_DAY: i64 = 86_400_000_000;
const DEFAULT_PERIOD_DAYS: i64 = 28;

fn dates(from: Timestamp, to: Timestamp) -> Period {
    Period {
        start: from.to_micros_since_unix_epoch().div_euclid(MICROS_PER_DAY),
        end: to.to_micros_since_unix_epoch().div_euclid(MICROS_PER_DAY),
    }
}

/// Default periods include the whole first and last UTC date.
pub(super) fn capacity_period(from: Timestamp, days: i64) -> (Timestamp, Timestamp) {
    let first = from.to_micros_since_unix_epoch().div_euclid(MICROS_PER_DAY);
    let start = first.saturating_mul(MICROS_PER_DAY);
    let end = (first + days)
        .saturating_mul(MICROS_PER_DAY)
        .saturating_sub(1);
    (
        Timestamp::from_micros_since_unix_epoch(start),
        Timestamp::from_micros_since_unix_epoch(end),
    )
}

fn working_dates(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
    window: Period,
) -> (Calendar, Option<u64>, f64) {
    let calendar = ctx
        .db
        .working_calendar()
        .calendar_by_company()
        .filter(&company_id)
        .filter(|c| c.organization_id == organization_id && c.active)
        .min_by_key(|c| c.id);
    let calendar_id = calendar.as_ref().map(|c| c.id);
    let efficiency = resource_id
        .and_then(|rid| ctx.db.hr_resource().id().find(&rid))
        .filter(|r| r.organization_id == organization_id && r.time_efficiency.is_finite())
        .map(|r| (r.time_efficiency / 100.0).clamp(0.0, 2.0))
        .unwrap_or(1.0);
    let weekly_hours = employee_id.and_then(|eid| {
        ctx.db
            .hr_work_schedule()
            .work_schedule_by_employee()
            .filter(&eid)
            .filter(|s| {
                s.organization_id == organization_id
                    && s.company_id == company_id
                    && s.is_active
                    && s.work_hours_per_week.is_finite()
                    && s.work_hours_per_week >= 0.0
            })
            .max_by_key(|s| (s.created_at, s.id))
            .map(|s| s.work_hours_per_week)
    });
    let holidays = ctx
        .db
        .public_holiday()
        .holiday_by_org()
        .filter(&organization_id)
        .filter(|h| {
            h.company_id == company_id
                && match h.calendar_id {
                    Some(id) => Some(id) == calendar_id,
                    None => calendar
                        .as_ref()
                        .is_some_and(|c| c.pack_key.eq_ignore_ascii_case(&h.pack_key)),
                }
        })
        .map(|h| {
            (
                h.holiday_date
                    .to_micros_since_unix_epoch()
                    .div_euclid(MICROS_PER_DAY),
                h.is_recurring,
            )
        });
    let weekdays = calendar
        .as_ref()
        .map(|c| {
            [
                c.work_monday,
                c.work_tuesday,
                c.work_wednesday,
                c.work_thursday,
                c.work_friday,
                c.work_saturday,
                c.work_sunday,
            ]
        })
        .unwrap_or([true, true, true, true, true, false, false]);
    let calendar = Calendar::new(
        weekdays,
        calendar.as_ref().map_or(8.0, |c| c.hours_per_day),
        weekly_hours,
        efficiency,
        holidays,
    );
    let leave = if let Some(eid) = employee_id {
        let approved = ctx
            .db
            .hr_leave()
            .leave_by_employee()
            .filter(&eid)
            .filter(|l| {
                l.organization_id == organization_id
                    && l.company_id == company_id
                    && l.state == HrLeaveState::Validated
                    && l.deleted_at.is_none()
            })
            .map(|l| (dates(l.date_from, l.date_to), l.number_of_days));
        calendar.leave_hours(window, approved)
    } else {
        0.0
    };
    (calendar, calendar_id, leave)
}

/// HR reports scheduled hours and approved leave without charging project commitments.
pub(crate) fn scheduled_and_leave_hours(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    resource_id: Option<u64>,
    period_start: Timestamp,
    period_end: Timestamp,
) -> (f64, f64) {
    let window = dates(period_start, period_end);
    let (calendar, _, leave) = working_dates(
        ctx,
        organization_id,
        company_id,
        Some(employee_id),
        resource_id,
        window,
    );
    let gross = calendar.hours(window);
    (gross, leave.min(gross))
}

fn resolve_employee_resource(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
) -> Result<(Option<u64>, Option<u64>), String> {
    if let Some(eid) = employee_id {
        let emp = ctx
            .db
            .hr_employee()
            .id()
            .find(&eid)
            .ok_or("Employee not found")?;
        if emp.organization_id != organization_id || emp.company_id != company_id {
            return Err("Employee does not belong to this company".to_string());
        }
        if resource_id.is_some() && resource_id != emp.resource_id {
            return Err("Resource does not belong to this employee".to_string());
        }
        return Ok((Some(eid), emp.resource_id));
    }
    let rid = resource_id.ok_or("allocation requires employee_id or resource_id")?;
    let res = ctx
        .db
        .hr_resource()
        .id()
        .find(&rid)
        .ok_or("HR resource not found")?;
    if res.organization_id != organization_id {
        return Err("HR resource does not belong to this organization".to_string());
    }
    // A user resource shares the employee's capacity, leave and timesheets.
    let employee = ctx
        .db
        .hr_employee()
        .employee_by_org()
        .filter(&organization_id)
        .find(|e| e.resource_id == Some(rid));
    if employee
        .as_ref()
        .is_some_and(|e| e.company_id != company_id)
    {
        return Err("Resource does not belong to this company".to_string());
    }
    Ok((employee.map(|e| e.id), Some(rid)))
}

pub(super) struct WorkingTime {
    calendar: Calendar,
    calendar_id: Option<u64>,
    window: Period,
    leave: f64,
    actuals: Vec<Actual>,
    pub billable: f64,
    pub non_billable: f64,
}

impl WorkingTime {
    pub fn available(&self) -> f64 {
        (self.calendar.hours(self.window) - self.leave).max(0.0)
    }
}

/// All consumers count approved leave and recorded work on the same UTC dates.
pub(super) fn working_time(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
    period: (Timestamp, Timestamp),
) -> WorkingTime {
    let mut billable = 0.0;
    let mut non_billable = 0.0;
    let window = dates(period.0, period.1);
    let (calendar, calendar_id, leave) = working_dates(
        ctx,
        organization_id,
        company_id,
        employee_id,
        resource_id,
        window,
    );
    let mut actuals = Vec::new();
    if let Some(eid) = employee_id {
        actuals = ctx
            .db
            .project_timesheet()
            .timesheet_by_employee()
            .filter(&eid)
            .filter(|t| {
                t.organization_id == organization_id
                    && t.company_id == company_id
                    && !t.is_timer_running
                    && t.validation_status != "rejected"
                    && t.unit_amount.is_finite()
                    && t.unit_amount > 0.0
            })
            .filter_map(|t| {
                let day = t
                    .date
                    .to_micros_since_unix_epoch()
                    .div_euclid(MICROS_PER_DAY);
                if !window.contains(day) {
                    return None;
                }
                if t.timesheet_invoice_type == "billable" {
                    billable += t.unit_amount;
                } else {
                    non_billable += t.unit_amount;
                }
                Some(Actual {
                    day,
                    project: t.project_id,
                    task: t.task_id,
                    hours: t.unit_amount,
                })
            })
            .collect();
    }
    WorkingTime {
        calendar,
        calendar_id,
        window,
        leave,
        actuals,
        billable,
        non_billable,
    }
}

/// Read-only projection shared by booking checks, the rolling snapshot and forecasts.
/// On update, substitute the proposed row instead of temporarily deactivating it.
pub(super) fn project_capacity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
    period: (Timestamp, Timestamp),
    proposed: Option<&ResourceAllocation>,
) -> (Projection, Option<u64>) {
    let WorkingTime {
        calendar,
        calendar_id,
        window,
        leave,
        actuals,
        ..
    } = working_time(
        ctx,
        organization_id,
        company_id,
        employee_id,
        resource_id,
        period,
    );
    let bookings = ctx
        .db
        .resource_allocation()
        .allocation_by_company()
        .filter(&company_id)
        .filter(|a| {
            a.organization_id == organization_id
                && a.active
                && (employee_id.is_some_and(|eid| a.employee_id == Some(eid))
                    || resource_id.is_some_and(|rid| a.resource_id == Some(rid)))
                && !proposed.is_some_and(|row| row.id == a.id)
        })
        .chain(proposed.cloned())
        .filter_map(|a| {
            let period = dates(a.date_from, a.date_to);
            let hours =
                calendar.booked_hours(window, period, a.allocated_hours, a.allocation_percent);
            if hours <= 0.0 || !hours.is_finite() {
                return None;
            }
            let pipeline = a
                .metadata
                .as_deref()
                .and_then(|m| serde_json::from_str::<serde_json::Value>(m).ok())
                .is_some_and(|m| m.get("pipeline").and_then(|v| v.as_bool()) == Some(true));
            Some(Booking {
                period,
                project: a.project_id,
                task: a.task_id,
                hours,
                pipeline,
            })
        })
        .collect();

    (
        calculation::project(calendar.hours(window), leave, bookings, actuals),
        calendar_id,
    )
}

/// Refresh just the rolling window when explicitly rebuilding a forecast.
pub(super) fn write_capacity_snapshot(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
) {
    let period = capacity_period(ctx.timestamp, DEFAULT_PERIOD_DAYS);
    let (hours, calendar_id) = project_capacity(
        ctx,
        organization_id,
        company_id,
        employee_id,
        resource_id,
        period,
        None,
    );
    let snapshots = ctx.db.resource_capacity_snapshot();
    let existing = snapshots
        .capacity_by_company()
        .filter(&company_id)
        .find(|s| {
            s.organization_id == organization_id
                && s.employee_id == employee_id
                && s.resource_id == resource_id
        });
    let snapshot = ResourceCapacitySnapshot {
        id: existing.as_ref().map_or(0, |s| s.id),
        organization_id,
        company_id,
        employee_id,
        resource_id,
        period_start: period.0,
        period_end: period.1,
        available_hours: hours.gross,
        leave_hours: hours.leave,
        allocated_hours: hours.committed + hours.pipeline,
        actual_hours: hours.actual,
        remaining_hours: hours.remaining(),
        calendar_id,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: Some(
            serde_json::json!({
                "formula": "available - leave - outstanding allocations - actual",
                "projection": "resource_capacity_snapshot",
                "pipeline_hours": hours.pipeline,
            })
            .to_string(),
        ),
    };
    if existing.is_some() {
        snapshots.id().update(snapshot);
    } else {
        snapshots.insert(snapshot);
    }
}

/// Recompute the rolling window and preserve any separately requested forecast dates.
pub fn recompute_resource_capacity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: Option<u64>,
    resource_id: Option<u64>,
) {
    write_capacity_snapshot(ctx, organization_id, company_id, employee_id, resource_id);
    if let Some(eid) = employee_id {
        if let Some(forecast) = ctx
            .db
            .capacity_forecast_snapshot()
            .forecast_by_company()
            .filter(&company_id)
            .find(|f| f.organization_id == organization_id && f.employee_id == Some(eid))
        {
            let selected = (forecast.period_start, forecast.period_end);
            let period = if selected == capacity_period(forecast.write_date, 90) {
                capacity_period(ctx.timestamp, 90)
            } else {
                selected
            };
            refresh_capacity_forecast_for_employee(
                ctx,
                organization_id,
                company_id,
                eid,
                period.0,
                period.1,
            );
        }
    }
}

pub(crate) fn refresh_employee_capacity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) {
    if let Some(employee) = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .filter(|e| e.organization_id == organization_id && e.company_id == company_id)
    {
        recompute_resource_capacity(
            ctx,
            organization_id,
            company_id,
            Some(employee_id),
            employee.resource_id,
        );
        refresh_employee_utilisation(ctx, organization_id, company_id, employee_id);
    }
}

pub(crate) fn refresh_employee_schedule(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) {
    refresh_employee_capacity(ctx, organization_id, company_id, employee_id);
    refresh_existing_hr_forecasts(ctx, organization_id, company_id, employee_id);
}

pub(crate) fn refresh_calendar_dependents(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) {
    let targets: std::collections::BTreeSet<_> = ctx
        .db
        .resource_capacity_snapshot()
        .capacity_by_company()
        .filter(&company_id)
        .filter(|s| s.organization_id == organization_id)
        .map(|s| (s.employee_id, s.resource_id))
        .collect();
    // A requested forecast or utilisation window may predate the first booking.
    let mut employees: std::collections::BTreeSet<_> = ctx
        .db
        .capacity_forecast_snapshot()
        .forecast_by_company()
        .filter(&company_id)
        .filter(|f| f.organization_id == organization_id)
        .filter_map(|f| f.employee_id)
        .collect();
    employees.extend(
        ctx.db
            .resource_utilisation_snapshot()
            .utilisation_by_company()
            .filter(&company_id)
            .filter(|s| s.organization_id == organization_id)
            .map(|s| s.employee_id),
    );
    employees.extend(
        ctx.db
            .hr_capacity_forecast()
            .hr_capacity_by_company()
            .filter(&company_id)
            .filter(|s| s.organization_id == organization_id)
            .map(|s| s.employee_id),
    );
    for (employee, resource) in targets {
        if let Some(eid) = employee {
            employees.insert(eid);
        } else {
            recompute_resource_capacity(ctx, organization_id, company_id, None, resource);
        }
    }
    for eid in employees {
        refresh_employee_schedule(ctx, organization_id, company_id, eid);
    }
}

fn validate_allocation_targets(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    project_id: u64,
    task_id: Option<u64>,
) -> Result<(), String> {
    let project = ctx
        .db
        .project_project()
        .id()
        .find(&project_id)
        .ok_or("Project not found")?;
    if project.organization_id != organization_id || project.company_id != company_id {
        return Err("Project does not belong to this company".to_string());
    }
    if let Some(tid) = task_id {
        let task = ctx
            .db
            .project_task()
            .id()
            .find(&tid)
            .ok_or("Task not found")?;
        if task.organization_id != organization_id || task.company_id != company_id {
            return Err("Task does not belong to this company".to_string());
        }
        if task.project_id.is_some_and(|pid| pid != project_id) {
            return Err("Task does not belong to the allocation project".to_string());
        }
    }
    Ok(())
}

fn validate_allocation(
    ctx: &ReducerContext,
    allocation: &ResourceAllocation,
) -> Result<(), String> {
    if allocation.date_to < allocation.date_from {
        return Err("date_to must be on or after date_from".to_string());
    }
    if !allocation.allocated_hours.is_finite()
        || allocation.allocated_hours < 0.0
        || !(0.0..=100.0).contains(&allocation.allocation_percent)
    {
        return Err(
            "Hours must be finite and nonnegative, percent must be between 0 and 100".into(),
        );
    }
    if allocation.allocated_hours == 0.0 && allocation.allocation_percent == 0.0 {
        return Err("provide allocated_hours or allocation_percent".to_string());
    }
    if allocation.enforce_capacity && allocation.active {
        let (hours, _) = project_capacity(
            ctx,
            allocation.organization_id,
            allocation.company_id,
            allocation.employee_id,
            allocation.resource_id,
            (allocation.date_from, allocation.date_to),
            Some(allocation),
        );
        if hours.remaining() < -0.001 {
            return Err(format!(
                "over-allocation rejected: {:.2}h over capacity for booking dates",
                -hours.remaining()
            ));
        }
    }
    Ok(())
}

fn micros_ymd(year: i32, month: u32, day: u32) -> i64 {
    // Approximate civil date → UTC midnight via days since 1970-01-01 (pilot seeds only).
    let (y, m) = if month <= 2 {
        (year - 1, month + 9)
    } else {
        (year, month - 3)
    };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u32;
    let doy = (153 * m + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = (era as i64) * 146097 + doe as i64 - 719468;
    days * MICROS_PER_DAY
}

fn holiday_seed_rows() -> Vec<(&'static str, &'static str, i64)> {
    // Sample pilot dates (not exhaustive statutory calendars).
    // AU/NZ (Oceania), ZA (Africa), SG (Asia). BR municipal overlays deferred.
    vec![
        ("au", "Australia Day", micros_ymd(2026, 1, 26)),
        ("au", "ANZAC Day", micros_ymd(2026, 4, 25)),
        ("au", "Christmas Day", micros_ymd(2026, 12, 25)),
        ("nz", "Waitangi Day", micros_ymd(2026, 2, 6)),
        ("nz", "ANZAC Day", micros_ymd(2026, 4, 25)),
        ("nz", "Christmas Day", micros_ymd(2026, 12, 25)),
        ("za", "Human Rights Day", micros_ymd(2026, 3, 21)),
        ("za", "Freedom Day", micros_ymd(2026, 4, 27)),
        ("za", "Day of Reconciliation", micros_ymd(2026, 12, 16)),
        ("sg", "Chinese New Year", micros_ymd(2026, 2, 17)),
        ("sg", "National Day", micros_ymd(2026, 8, 9)),
        ("sg", "Deepavali", micros_ymd(2026, 11, 8)),
        // Note: BR (LatAm) municipal overlays and SG region variants need pack metadata
        // beyond national samples — tracked for Wave C+ localization depth.
    ]
}

// ── Reducers ─────────────────────────────────────────────────────────────────

#[reducer]
pub fn create_working_calendar(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateWorkingCalendarParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "working_calendar", "create")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;
    if params.name.trim().is_empty() {
        return Err("Calendar name cannot be empty".to_string());
    }
    if !params.hours_per_day.is_finite() || params.hours_per_day <= 0.0 {
        return Err("hours_per_day must be positive".to_string());
    }

    let row = ctx.db.working_calendar().insert(WorkingCalendar {
        id: 0,
        organization_id,
        company_id,
        name: params.name,
        pack_key: params.pack_key,
        hours_per_day: params.hours_per_day,
        work_monday: params.work_monday,
        work_tuesday: params.work_tuesday,
        work_wednesday: params.work_wednesday,
        work_thursday: params.work_thursday,
        work_friday: params.work_friday,
        work_saturday: params.work_saturday,
        work_sunday: params.work_sunday,
        active: params.active,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "working_calendar",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": row.name,
                    "pack_key": row.pack_key,
                    "hours_per_day": row.hours_per_day,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "name".to_string(),
                "pack_key".to_string(),
                "hours_per_day".to_string(),
            ],
            metadata: None,
        },
    );
    refresh_calendar_dependents(ctx, organization_id, company_id);
    Ok(())
}

#[reducer]
pub fn update_working_calendar(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    calendar_id: u64,
    params: UpdateWorkingCalendarParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "working_calendar", "write")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;
    let existing = ctx
        .db
        .working_calendar()
        .id()
        .find(&calendar_id)
        .ok_or("Working calendar not found")?;
    if existing.organization_id != organization_id {
        return Err("Calendar does not belong to this organization".to_string());
    }
    if existing.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    let updated = WorkingCalendar {
        name: params.name.unwrap_or(existing.name.clone()),
        pack_key: params.pack_key.unwrap_or(existing.pack_key.clone()),
        hours_per_day: params.hours_per_day.unwrap_or(existing.hours_per_day),
        work_monday: params.work_monday.unwrap_or(existing.work_monday),
        work_tuesday: params.work_tuesday.unwrap_or(existing.work_tuesday),
        work_wednesday: params.work_wednesday.unwrap_or(existing.work_wednesday),
        work_thursday: params.work_thursday.unwrap_or(existing.work_thursday),
        work_friday: params.work_friday.unwrap_or(existing.work_friday),
        work_saturday: params.work_saturday.unwrap_or(existing.work_saturday),
        work_sunday: params.work_sunday.unwrap_or(existing.work_sunday),
        active: params.active.unwrap_or(existing.active),
        metadata: match params.metadata {
            Some(v) => v,
            None => existing.metadata.clone(),
        },
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..existing
    };
    if !updated.hours_per_day.is_finite() || updated.hours_per_day <= 0.0 {
        return Err("hours_per_day must be positive".to_string());
    }
    ctx.db.working_calendar().id().update(updated.clone());

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "working_calendar",
            record_id: calendar_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "name": updated.name }).to_string()),
            changed_fields: vec!["name".to_string()],
            metadata: None,
        },
    );
    refresh_calendar_dependents(ctx, organization_id, company_id);
    Ok(())
}

fn validate_holiday_calendar(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    calendar_id: Option<u64>,
) -> Result<(), String> {
    if let Some(cid) = calendar_id {
        let cal = ctx
            .db
            .working_calendar()
            .id()
            .find(&cid)
            .ok_or("Working calendar not found")?;
        if cal.organization_id != organization_id || cal.company_id != company_id {
            return Err("Calendar does not belong to this company".to_string());
        }
    }
    Ok(())
}

#[reducer]
pub fn create_public_holiday(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreatePublicHolidayParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "public_holiday", "create")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;
    if params.name.trim().is_empty() {
        return Err("Holiday name cannot be empty".to_string());
    }
    if params.pack_key.trim().is_empty() {
        return Err("pack_key is required".to_string());
    }
    validate_holiday_calendar(ctx, organization_id, company_id, params.calendar_id)?;

    let row = ctx.db.public_holiday().insert(PublicHoliday {
        id: 0,
        organization_id,
        company_id,
        calendar_id: params.calendar_id,
        pack_key: params.pack_key,
        name: params.name,
        holiday_date: params.holiday_date,
        is_recurring: params.is_recurring,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "public_holiday",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": row.name,
                    "pack_key": row.pack_key,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "pack_key".to_string()],
            metadata: None,
        },
    );
    refresh_calendar_dependents(ctx, organization_id, company_id);
    Ok(())
}

#[reducer]
pub fn update_public_holiday(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    holiday_id: u64,
    params: UpdatePublicHolidayParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "public_holiday", "write")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;
    let existing = ctx
        .db
        .public_holiday()
        .id()
        .find(&holiday_id)
        .ok_or("Public holiday not found")?;
    if existing.organization_id != organization_id {
        return Err("Holiday does not belong to this organization".to_string());
    }
    if existing.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    let updated = PublicHoliday {
        calendar_id: match params.calendar_id {
            Some(v) => v,
            None => existing.calendar_id,
        },
        pack_key: params.pack_key.unwrap_or(existing.pack_key.clone()),
        name: params.name.unwrap_or(existing.name.clone()),
        holiday_date: params.holiday_date.unwrap_or(existing.holiday_date),
        is_recurring: params.is_recurring.unwrap_or(existing.is_recurring),
        metadata: match params.metadata {
            Some(v) => v,
            None => existing.metadata.clone(),
        },
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..existing
    };
    validate_holiday_calendar(ctx, organization_id, company_id, updated.calendar_id)?;
    ctx.db.public_holiday().id().update(updated.clone());

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "public_holiday",
            record_id: holiday_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "name": updated.name }).to_string()),
            changed_fields: vec!["name".to_string()],
            metadata: None,
        },
    );
    refresh_calendar_dependents(ctx, organization_id, company_id);
    Ok(())
}

#[reducer]
pub fn seed_pack_holidays(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: SeedPackHolidaysParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "public_holiday", "create")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;

    validate_holiday_calendar(ctx, organization_id, company_id, params.calendar_id)?;
    let keys: Vec<String> = if params.pack_keys.is_empty() {
        vec!["au".into(), "nz".into(), "za".into(), "sg".into()]
    } else {
        params.pack_keys
    };

    let mut created = 0u32;
    for (pack, name, micros) in holiday_seed_rows() {
        if !keys.iter().any(|k| k.eq_ignore_ascii_case(pack)) {
            continue;
        }
        let already = ctx
            .db
            .public_holiday()
            .holiday_by_org()
            .filter(&organization_id)
            .any(|h| {
                h.company_id == company_id
                    && h.calendar_id == params.calendar_id
                    && h.pack_key.eq_ignore_ascii_case(pack)
                    && h.name == name
                    && h.holiday_date.to_micros_since_unix_epoch() == micros
            });
        if already {
            continue;
        }
        ctx.db.public_holiday().insert(PublicHoliday {
            id: 0,
            organization_id,
            company_id,
            calendar_id: params.calendar_id,
            pack_key: pack.to_string(),
            name: name.to_string(),
            holiday_date: Timestamp::from_micros_since_unix_epoch(micros),
            is_recurring: false,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: Some(
                serde_json::json!({
                    "seed": "pilot",
                    "coverage_notes": "AU/NZ Oceania, ZA Africa, SG Asia national samples; BR municipal overlays deferred",
                })
                .to_string(),
            ),
        });
        created += 1;
    }

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "public_holiday",
            record_id: 0,
            action: "CREATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "seeded": created }).to_string()),
            changed_fields: vec!["seed_pack_holidays".to_string()],
            metadata: None,
        },
    );
    if created > 0 {
        refresh_calendar_dependents(ctx, organization_id, company_id);
    }
    Ok(())
}

#[reducer]
pub fn create_resource_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateResourceAllocationParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "resource_allocation", "create")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;

    let (employee_id, resource_id) = resolve_employee_resource(
        ctx,
        organization_id,
        company_id,
        params.employee_id,
        params.resource_id,
    )?;
    validate_allocation_targets(
        ctx,
        organization_id,
        company_id,
        params.project_id,
        params.task_id,
    )?;

    let row = ResourceAllocation {
        id: 0,
        organization_id,
        company_id,
        employee_id,
        resource_id,
        project_id: params.project_id,
        task_id: params.task_id,
        date_from: params.date_from,
        date_to: params.date_to,
        allocated_hours: params.allocated_hours,
        allocation_percent: params.allocation_percent,
        name: params.name,
        notes: params.notes,
        enforce_capacity: params.enforce_capacity,
        active: params.active,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    };
    validate_allocation(ctx, &row)?;
    let row = ctx.db.resource_allocation().insert(row);
    recompute_resource_capacity(ctx, organization_id, company_id, employee_id, resource_id);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "resource_allocation",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "employee_id": row.employee_id,
                    "resource_id": row.resource_id,
                    "project_id": row.project_id,
                    "allocated_hours": row.allocated_hours,
                    "allocation_percent": row.allocation_percent,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "employee_id".to_string(),
                "project_id".to_string(),
                "allocated_hours".to_string(),
            ],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn update_resource_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    allocation_id: u64,
    params: UpdateResourceAllocationParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "resource_allocation", "write")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;

    let existing = ctx
        .db
        .resource_allocation()
        .id()
        .find(&allocation_id)
        .ok_or("Resource allocation not found")?;
    if existing.organization_id != organization_id {
        return Err("Allocation does not belong to this organization".to_string());
    }
    if existing.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    let project_id = params.project_id.unwrap_or(existing.project_id);
    let task_id = match params.task_id {
        Some(v) => v,
        None => existing.task_id,
    };
    validate_allocation_targets(ctx, organization_id, company_id, project_id, task_id)?;

    let (employee_id, resource_id) = resolve_employee_resource(
        ctx,
        organization_id,
        company_id,
        params.employee_id.unwrap_or(existing.employee_id),
        match params.resource_id {
            Some(v) => v,
            None if params.employee_id.flatten().is_some() => None,
            None => existing.resource_id,
        },
    )?;

    // Switching the booking unit must retire the old value when the caller
    // patches only hours or only percent.
    let (allocated_hours, allocation_percent) =
        match (params.allocated_hours, params.allocation_percent) {
            (Some(hours), None) if hours > 0.0 => (hours, 0.0),
            (None, Some(percent)) if percent > 0.0 => (0.0, percent),
            (hours, percent) => (
                hours.unwrap_or(existing.allocated_hours),
                percent.unwrap_or(existing.allocation_percent),
            ),
        };

    let updated = ResourceAllocation {
        employee_id,
        resource_id,
        project_id,
        task_id,
        date_from: params.date_from.unwrap_or(existing.date_from),
        date_to: params.date_to.unwrap_or(existing.date_to),
        allocated_hours,
        allocation_percent,
        name: match params.name {
            Some(v) => v,
            None => existing.name.clone(),
        },
        notes: match params.notes {
            Some(v) => v,
            None => existing.notes.clone(),
        },
        enforce_capacity: params.enforce_capacity.unwrap_or(existing.enforce_capacity),
        active: params.active.unwrap_or(existing.active),
        metadata: match params.metadata {
            Some(v) => v,
            None => existing.metadata.clone(),
        },
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..existing
    };

    validate_allocation(ctx, &updated)?;
    ctx.db.resource_allocation().id().update(updated.clone());
    if (existing.employee_id, existing.resource_id) != (employee_id, resource_id) {
        recompute_resource_capacity(
            ctx,
            organization_id,
            company_id,
            existing.employee_id,
            existing.resource_id,
        );
    }
    recompute_resource_capacity(ctx, organization_id, company_id, employee_id, resource_id);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "resource_allocation",
            record_id: allocation_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "allocated_hours": updated.allocated_hours,
                    "active": updated.active,
                })
                .to_string(),
            ),
            changed_fields: vec!["allocated_hours".to_string(), "active".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn delete_resource_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    allocation_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "resource_allocation", "delete")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;

    let existing = ctx
        .db
        .resource_allocation()
        .id()
        .find(&allocation_id)
        .ok_or("Resource allocation not found")?;
    if existing.organization_id != organization_id {
        return Err("Allocation does not belong to this organization".to_string());
    }
    if existing.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    let employee_id = existing.employee_id;
    let resource_id = existing.resource_id;
    ctx.db.resource_allocation().id().delete(&allocation_id);
    recompute_resource_capacity(ctx, organization_id, company_id, employee_id, resource_id);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "resource_allocation",
            record_id: allocation_id,
            action: "DELETE",
            old_values: Some(serde_json::json!({ "project_id": existing.project_id }).to_string()),
            new_values: None,
            changed_fields: vec!["deleted".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn refresh_resource_capacity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "resource_allocation", "read")?;
    let _ = company_id_from_scope(ctx, organization_id, Some(company_id))?;
    let emp = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .ok_or("Employee not found")?;
    if emp.organization_id != organization_id || emp.company_id != company_id {
        return Err("Employee does not belong to this company".to_string());
    }
    refresh_employee_schedule(ctx, organization_id, company_id, employee_id);
    Ok(())
}
