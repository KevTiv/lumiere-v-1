//! Wave C — capacity calendars, over-allocation reject, WBS/milestone smoke.
use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::hr::employees::{create_employee, hr_employee, CreateEmployeeParams};
use crate::projects::capacity::{
    create_resource_allocation, create_working_calendar, resource_allocation,
    resource_capacity_snapshot, seed_pack_holidays, CreateResourceAllocationParams,
    CreateWorkingCalendarParams, SeedPackHolidaysParams,
};
use crate::projects::milestones::{
    create_project_milestone, project_milestone, CreateProjectMilestoneParams,
};
use crate::projects::projects::{create_project, project_project, CreateProjectParams};
use crate::projects::tasks::{create_task, project_task, CreateTaskParams};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::{EmploymentType, TaskState};

fn micros_days_from_now(ctx: &ReducerContext, days: i64) -> Timestamp {
    Timestamp::from_micros_since_unix_epoch(
        ctx.timestamp.to_micros_since_unix_epoch() + days * 86_400_000_000,
    )
}

pub(super) fn seed_employee(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
) -> Result<u64, String> {
    create_employee(
        ctx,
        fixture.organization_id,
        CreateEmployeeParams {
            company_id: Some(fixture.company_id),
            name: name.to_string(),
            job_id: None,
            department_id: None,
            employment_type: EmploymentType::FullTime,
            work_email: None,
            employee_number: None,
            job_title: None,
            parent_id: None,
            coach_id: None,
            work_phone: None,
            mobile_phone: None,
            work_location: None,
            work_contact_partner_id: None,
            date_hired: None,
            gender: None,
            birthday: None,
            marital: None,
            emergency_contact: None,
            emergency_phone: None,
            barcode: None,
            pin: None,
            image_url: None,
            color: None,
            is_active: true,
            metadata: None,
        },
    )?;
    ctx.db
        .hr_employee()
        .iter()
        .find(|e| e.organization_id == fixture.organization_id && e.name == name)
        .map(|e| e.id)
        .ok_or_else(|| format!("employee {name} missing"))
}

pub(super) fn seed_project(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
) -> Result<u64, String> {
    create_project(
        ctx,
        fixture.organization_id,
        CreateProjectParams {
            company_id: Some(fixture.company_id),
            name: name.to_string(),
            description: None,
            active: true,
            sequence: 1,
            currency_id: fixture.currency_id,
            partner_id: Some(fixture.partner_id),
            partner_email: None,
            partner_phone: None,
            partner_company_id: None,
            date_start: None,
            date: None,
            date_end: None,
            allow_subtasks: true,
            allow_recurring_tasks: false,
            allow_task_dependencies: false,
            allow_timesheets: true,
            allow_timesheet_timer: true,
            allow_material: false,
            allow_worksheets: false,
            allow_forecast: false,
            allow_wip_je: false,
            bill_type: "customer_project".into(),
            pricing_type: "fixed_rate".into(),
            rating_status: "off".into(),
            rating_status_period: "monthly".into(),
            privacy_visibility: "employees".into(),
            access_instruction_message: None,
            task_count: 0,
            task_count_open: 0,
            task_count_closed: 0,
            task_count_in_progress: 0,
            task_count_blocked: 0,
            sale_order_id: None,
            sale_line_id: None,
            last_update_status: "on_track".into(),
            last_update_color: None,
            is_favorite: false,
            color: None,
            stage_id: None,
            analytic_account_id: None,
            activity_ids: vec![],
            activity_state: None,
            activity_date_deadline: None,
            activity_type_id: None,
            activity_user_id: None,
            activity_summary: None,
            message_follower_ids: vec![],
            message_ids: vec![],
            metadata: None,
        },
    )?;
    ctx.db
        .project_project()
        .iter()
        .find(|p| p.organization_id == fixture.organization_id && p.name == name)
        .map(|p| p.id)
        .ok_or_else(|| format!("project {name} missing"))
}

pub(super) fn sample_task(
    company: u64,
    project_id: u64,
    name: &str,
    milestone_id: Option<u64>,
    wbs_code: &str,
) -> CreateTaskParams {
    CreateTaskParams {
        company_id: Some(company),
        project_id: Some(project_id),
        name: name.to_string(),
        description: None,
        priority: "1".into(),
        sequence: 1,
        stage_id: None,
        state: TaskState::InProgress,
        kanban_state: "normal".into(),
        date_deadline: None,
        date_start: None,
        date_end: None,
        color: None,
        user_ids: vec![],
        milestone_id,
        wbs_code: wbs_code.to_string(),
        wbs_level: 0,
        planned_hours: 8.0,
        total_hours_spent: 0.0,
        effective_hours: 0.0,
        progress: 0.0,
        remaining_hours: 8.0,
        sale_order_id: None,
        sale_line_id: None,
        partner_id: None,
        partner_email: None,
        parent_id: None,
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
        metadata: None,
    }
}

fn create_weekday_calendar(ctx: &ReducerContext, org: u64, company: u64) -> Result<(), String> {
    create_working_calendar(
        ctx,
        org,
        company,
        CreateWorkingCalendarParams {
            name: "AU Pilot".into(),
            pack_key: "au".into(),
            hours_per_day: 8.0,
            work_monday: true,
            work_tuesday: true,
            work_wednesday: true,
            work_thursday: true,
            work_friday: true,
            work_saturday: false,
            work_sunday: false,
            active: true,
            metadata: None,
        },
    )
}

/// Exercise HR and project windows without relying on today's weekday or local timezone.
pub fn test_capacity_after_leave_and_time(ctx: &ReducerContext) -> Result<(), String> {
    use crate::data_ops::project_imports::import_timesheet_csv;
    use crate::hr::attendance::{
        create_attendance_punch, create_work_schedule, CreateAttendancePunchParams,
        CreateWorkScheduleParams,
    };
    use crate::hr::leaves::{
        cancel_approved_leave, create_leave_request, create_leave_type, decide_leave_submission,
        hr_leave, hr_leave_type, reset_leave_to_draft, resubmit_leave, submit_leave,
        CreateLeaveRequestParams, CreateLeaveTypeParams,
    };
    use crate::hr::wfm::{
        hr_capacity_forecast, refresh_hr_capacity_forecast, RefreshHrCapacityForecastParams,
    };
    use crate::projects::capacity::{
        create_public_holiday, delete_resource_allocation, update_resource_allocation,
        CreatePublicHolidayParams, UpdateResourceAllocationParams,
    };
    use crate::projects::project_accounting::{
        refresh_resource_utilisation, resource_utilisation_snapshot,
        RefreshResourceUtilisationParams,
    };
    use crate::projects::psa_advanced::{
        capacity_forecast_snapshot, refresh_capacity_forecast, RefreshCapacityForecastParams,
    };
    use crate::projects::timesheets::{
        log_timesheet, project_timesheet, reject_timesheets, reopen_timesheets, LogTimesheetParams,
        RejectTimesheetsParams, ReopenTimesheetsParams,
    };

    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let employee_id = seed_employee(ctx, &fixture, "Forecast employee")?;
    let project_id = seed_project(ctx, &fixture, "Forecast project")?;
    let day = 86_400_000_000;
    let today = ctx.timestamp.to_micros_since_unix_epoch().div_euclid(day);
    // Include the preceding Friday and the entire following week in the rolling 28 days.
    let monday = today + (4 - today).rem_euclid(7) + 7;
    let date = |offset: i64| Timestamp::from_micros_since_unix_epoch((monday + offset) * day);
    create_weekday_calendar(ctx, org, company)?;
    refresh_capacity_forecast(
        ctx,
        org,
        company,
        RefreshCapacityForecastParams {
            employee_id: Some(employee_id),
            period_start: Some(date(0)),
            period_end: Some(date(6)),
            metadata: None,
        },
    )?;
    if !ctx
        .db
        .resource_capacity_snapshot()
        .capacity_by_company()
        .filter(&company)
        .any(|s| {
            s.organization_id == org
                && s.employee_id == Some(employee_id)
                && s.remaining_hours == 160.0
        })
    {
        return Err("forecast refresh should also restore the rolling capacity snapshot".into());
    }
    refresh_resource_utilisation(
        ctx,
        org,
        company,
        RefreshResourceUtilisationParams {
            employee_id: Some(employee_id),
            period_start: Some(date(0)),
            period_end: Some(date(6)),
        },
    )?;
    refresh_hr_capacity_forecast(
        ctx,
        org,
        company,
        RefreshHrCapacityForecastParams {
            employee_id: Some(employee_id),
            period_start: date(0),
            period_end: date(6),
        },
    )?;
    let hr = || {
        ctx.db
            .hr_capacity_forecast()
            .hr_capacity_by_employee()
            .filter(&employee_id)
            .find(|f| {
                f.organization_id == org
                    && f.company_id == company
                    && f.period_start == date(0)
                    && f.period_end == date(6)
            })
            .ok_or("missing HR window")
    };
    let hr_id = hr()?.id;
    let check = |net: f64, booked: f64, actual: f64, free: f64| -> Result<(), String> {
        let saved = hr()?;
        if saved.id != hr_id
            || saved.available_hours != net
            || saved.scheduled_hours - saved.leave_hours != net
        {
            return Err(format!(
                "expected {net} net scheduled HR hours, got {}",
                saved.available_hours
            ));
        }
        let f = ctx
            .db
            .capacity_forecast_snapshot()
            .forecast_by_company()
            .filter(&company)
            .find(|f| f.organization_id == org && f.employee_id == Some(employee_id))
            .ok_or("missing forecast")?;
        let u = ctx
            .db
            .resource_utilisation_snapshot()
            .utilisation_by_employee()
            .filter(&employee_id)
            .find(|u| u.organization_id == org && u.company_id == company)
            .ok_or("missing utilisation")?;
        let hours = (
            u.available_hours,
            f.allocated_hours,
            u.billable_hours + u.non_billable_hours,
            f.forecast_remaining_hours,
        );
        if hours != (net, booked, actual, free)
            || f.available_hours != net - actual
            || f.period_start != date(0)
            || f.period_end != date(6)
        {
            return Err(format!(
                "expected ({net},{booked},{actual},{free}) in forecast week, got {hours:?}"
            ));
        }
        Ok(())
    };
    check(40.0, 0.0, 0.0, 40.0)?;

    create_leave_type(
        ctx,
        org,
        company,
        CreateLeaveTypeParams {
            name: "Forecast leave".into(),
            allocation_type: "no".into(),
            max_leaves: 0.0,
            code: None,
            color: None,
            validity_start: None,
            validity_stop: None,
            is_active: true,
        },
    )?;
    let leave_type_id = ctx
        .db
        .hr_leave_type()
        .leave_type_by_org()
        .filter(&org)
        .find(|t| t.company_id == company && t.name == "Forecast leave")
        .ok_or("missing leave type")?
        .id;
    create_leave_request(
        ctx,
        org,
        company,
        CreateLeaveRequestParams {
            employee_id,
            leave_type_id,
            date_from: date(-3),
            date_to: date(0),
            number_of_days: 2.0,
            name: None,
            notes: None,
            manager_id: None,
        },
    )?;
    let leave_id = ctx
        .db
        .hr_leave()
        .leave_by_employee()
        .filter(&employee_id)
        .next()
        .ok_or("missing leave")?
        .id;
    submit_leave(ctx, org, company, leave_id)?;
    reset_leave_to_draft(ctx, org, company, leave_id)?;
    check(40.0, 0.0, 0.0, 40.0)?;
    let revision = || {
        crate::submissions::latest(ctx, "leave", leave_id)
            .map(|submission| submission.id.to_string())
            .ok_or("missing forecast leave submission")
    };
    resubmit_leave(
        ctx,
        org,
        company,
        serde_json::json!({
            "leaveId": leave_id.to_string(), "expectedRevision": revision()?
        })
        .to_string(),
    )?;
    decide_leave_submission(
        ctx,
        org,
        company,
        serde_json::json!({
            "leaveId": leave_id.to_string(), "expectedRevision": revision()?,
            "expectedState": "Confirm", "decision": "approve"
        })
        .to_string(),
    )?;
    if reset_leave_to_draft(ctx, org, company, leave_id).is_ok() {
        return Err("approved leave cannot be cancelled by resetting it to draft".into());
    }
    check(32.0, 0.0, 0.0, 32.0)?;

    let booking = CreateResourceAllocationParams {
        employee_id: Some(employee_id),
        resource_id: None,
        project_id,
        task_id: None,
        date_from: date(0),
        date_to: date(6),
        allocated_hours: 24.0,
        allocation_percent: 0.0,
        name: None,
        notes: None,
        enforce_capacity: true,
        active: true,
        metadata: None,
    };
    create_resource_allocation(ctx, org, company, booking.clone())?;
    check(32.0, 24.0, 0.0, 8.0)?;
    // Two days' capacity would fit in the rolling 28 days but not the requested week.
    let excess = create_resource_allocation(
        ctx,
        org,
        company,
        CreateResourceAllocationParams {
            allocated_hours: 0.0,
            allocation_percent: 40.0,
            ..booking
        },
    );
    if !excess.is_err_and(|e| e.contains("over-allocation")) {
        return Err("percentage check ignored booked dates".into());
    }
    log_timesheet(
        ctx,
        org,
        LogTimesheetParams {
            company_id: Some(company),
            project_id,
            task_id: None,
            employee_id,
            name: "Weekly actual".into(),
            date: date(1),
            unit_amount: 6.0,
            currency_id: fixture.currency_id,
            employee_cost: Some(10.0),
            sell_rate: Some(20.0),
            timesheet_invoice_type: Some("billable".into()),
            product_id: None,
            product_uom_id: None,
            account_id: None,
            encoding_uom_id: 1,
            so_line: None,
            department_id: None,
            manager_id: None,
            metadata: None,
        },
    )?;
    check(32.0, 18.0, 6.0, 8.0)?;
    let rolling = ctx
        .db
        .resource_capacity_snapshot()
        .capacity_by_company()
        .filter(&company)
        .find(|s| s.organization_id == org && s.employee_id == Some(employee_id))
        .ok_or("missing rolling capacity")?;
    if (
        rolling.available_hours,
        rolling.leave_hours,
        rolling.allocated_hours,
        rolling.actual_hours,
        rolling.remaining_hours,
    ) != (160.0, 16.0, 18.0, 6.0, 120.0)
    {
        return Err(
            "rolling capacity must include both leave days and count actual hours once".into(),
        );
    }
    let id = ctx
        .db
        .project_timesheet()
        .timesheet_by_employee()
        .filter(&employee_id)
        .next()
        .ok_or("missing timesheet")?
        .id;
    reject_timesheets(
        ctx,
        org,
        RejectTimesheetsParams {
            company_id: Some(company),
            timesheet_ids: vec![id],
            reason: "Correction".into(),
        },
    )?;
    check(32.0, 24.0, 0.0, 8.0)?;
    reopen_timesheets(
        ctx,
        org,
        ReopenTimesheetsParams {
            company_id: Some(company),
            timesheet_ids: vec![id],
            reason: None,
        },
    )?;
    check(32.0, 18.0, 6.0, 8.0)?;
    cancel_approved_leave(ctx, org, company, leave_id, "Employee rescheduled".into())?;
    check(40.0, 18.0, 6.0, 16.0)?;

    create_public_holiday(
        ctx,
        org,
        company,
        CreatePublicHolidayParams {
            calendar_id: None,
            pack_key: "au".into(),
            name: "Midweek holiday".into(),
            // One Gregorian cycle earlier, including if this Wednesday is 29 February.
            holiday_date: date(2 - 146_097),
            is_recurring: true,
            metadata: None,
        },
    )?;
    check(32.0, 18.0, 6.0, 8.0)?;
    let allocation = ctx
        .db
        .resource_allocation()
        .allocation_by_company()
        .filter(&company)
        .find(|a| a.employee_id == Some(employee_id))
        .ok_or("missing allocation")?;
    let change = UpdateResourceAllocationParams {
        employee_id: None,
        resource_id: None,
        project_id: None,
        task_id: None,
        date_from: None,
        date_to: None,
        allocated_hours: None,
        allocation_percent: Some(50.0),
        name: None,
        notes: None,
        enforce_capacity: None,
        active: None,
        metadata: None,
    };
    update_resource_allocation(ctx, org, company, allocation.id, change.clone())?;
    check(32.0, 10.0, 6.0, 16.0)?;
    let replacement = seed_employee(ctx, &fixture, "Replacement employee")?;
    update_resource_allocation(
        ctx,
        org,
        company,
        allocation.id,
        UpdateResourceAllocationParams {
            employee_id: Some(Some(replacement)),
            allocation_percent: None,
            ..change
        },
    )?;
    check(32.0, 0.0, 6.0, 26.0)?;
    let replacement_hours = || {
        ctx.db
            .resource_capacity_snapshot()
            .capacity_by_company()
            .filter(&company)
            .find(|s| s.employee_id == Some(replacement))
            .map(|s| s.allocated_hours)
    };
    if replacement_hours() != Some(16.0) {
        return Err("employee reassignment did not move the percentage booking".into());
    }
    delete_resource_allocation(ctx, org, company, allocation.id)?;
    if replacement_hours() != Some(0.0) {
        return Err("deleted allocation counted against capacity".into());
    }
    let csv = format!(
        "project_id,employee_id,date,unit_amount,currency_id\n{project_id},{employee_id},{},2,{}\n",
        date(3).to_micros_since_unix_epoch(),
        fixture.currency_id,
    );
    import_timesheet_csv(ctx, org, company, csv)?;
    check(32.0, 0.0, 8.0, 24.0)?;

    create_work_schedule(
        ctx,
        org,
        company,
        CreateWorkScheduleParams {
            employee_id,
            name: "Half time".into(),
            work_hours_per_week: 20.0,
            is_active: true,
        },
    )?;
    check(16.0, 0.0, 8.0, 8.0)?;
    let hour = 3_600_000_000;
    create_attendance_punch(
        ctx,
        org,
        company,
        CreateAttendancePunchParams {
            employee_id,
            check_in: Timestamp::from_micros_since_unix_epoch(monday * day - 2 * hour),
            check_out: Some(Timestamp::from_micros_since_unix_epoch(
                monday * day + 3 * hour,
            )),
            source: "manual".into(),
        },
    )?;
    if hr()?.attendance_hours != 3.0 {
        return Err("overnight punch should include only three hours from this week".into());
    }
    check(16.0, 0.0, 8.0, 8.0)
}

pub fn test_hr_holiday_seed_refreshes_saved_periods(ctx: &ReducerContext) -> Result<(), String> {
    use crate::hr::country_pack_hr::{
        seed_hr_country_pack_overlays, SeedHrCountryPackOverlaysParams,
    };
    use crate::hr::wfm::{
        hr_capacity_forecast, refresh_hr_capacity_forecast, RefreshHrCapacityForecastParams,
    };
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let employee_id = seed_employee(ctx, &fixture, "Calendar overlay")?;
    create_weekday_calendar(ctx, org, company)?;
    let date = |day| {
        Timestamp::from_micros_since_unix_epoch(
            i64::from(
                chrono::NaiveDate::from_ymd_opt(2026, 1, day)
                    .unwrap()
                    .to_epoch_days(),
            ) * 86_400_000_000,
        )
    };
    for day in [26, 27] {
        refresh_hr_capacity_forecast(
            ctx,
            org,
            company,
            RefreshHrCapacityForecastParams {
                employee_id: Some(employee_id),
                period_start: date(day),
                period_end: date(day),
            },
        )?;
    }
    let hours = |day| {
        ctx.db
            .hr_capacity_forecast()
            .hr_capacity_by_employee()
            .filter(&employee_id)
            .find(|row| row.period_start == date(day))
            .map(|row| row.scheduled_hours)
    };
    if hours(26) != Some(8.0) || hours(27) != Some(8.0) {
        return Err("expected two full working days before HR pack seeding".into());
    }
    seed_hr_country_pack_overlays(
        ctx,
        org,
        company,
        SeedHrCountryPackOverlaysParams {
            pack_keys: vec!["au".into()],
            seed_holidays: true,
            materialize_leave_types: false,
        },
    )?;
    if hours(26) != Some(0.0) || hours(27) != Some(8.0) {
        return Err("HR pack must remove only the holiday from saved windows".into());
    }
    Ok(())
}

/// Over-allocation with `enforce_capacity` must reject.
pub fn test_over_allocation_rejected(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;

    create_weekday_calendar(ctx, org, company)?;
    seed_pack_holidays(
        ctx,
        org,
        company,
        SeedPackHolidaysParams {
            pack_keys: vec!["au".into()],
            calendar_id: None,
        },
    )?;

    let employee_id = seed_employee(ctx, &fixture, "Wave C Allocator")?;
    let project_id = seed_project(ctx, &fixture, "Wave C Capacity Project")?;

    create_resource_allocation(
        ctx,
        org,
        company,
        CreateResourceAllocationParams {
            employee_id: Some(employee_id),
            resource_id: None,
            project_id,
            task_id: None,
            date_from: ctx.timestamp,
            date_to: micros_days_from_now(ctx, 27),
            allocated_hours: 150.0,
            allocation_percent: 0.0,
            name: Some("heavy".into()),
            notes: None,
            enforce_capacity: true,
            active: true,
            metadata: None,
        },
    )?;

    let snap = ctx
        .db
        .resource_capacity_snapshot()
        .iter()
        .find(|s| s.organization_id == org && s.employee_id == Some(employee_id))
        .ok_or("capacity snapshot missing after allocation")?;
    if snap.remaining_hours >= 150.0 {
        return Err(format!(
            "expected remaining < 150 after heavy booking, got {}",
            snap.remaining_hours
        ));
    }

    let over = create_resource_allocation(
        ctx,
        org,
        company,
        CreateResourceAllocationParams {
            employee_id: Some(employee_id),
            resource_id: None,
            project_id,
            task_id: None,
            date_from: ctx.timestamp,
            date_to: micros_days_from_now(ctx, 27),
            allocated_hours: 200.0,
            allocation_percent: 0.0,
            name: Some("overflow".into()),
            notes: None,
            enforce_capacity: true,
            active: true,
            metadata: None,
        },
    );
    if over.is_ok() {
        return Err("expected over-allocation to be rejected".into());
    }
    let msg = over.err().unwrap_or_default();
    if !msg.to_ascii_lowercase().contains("over-allocation") {
        return Err(format!("unexpected reject message: {msg}"));
    }

    let count = ctx
        .db
        .resource_allocation()
        .iter()
        .filter(|a| a.organization_id == org && a.employee_id == Some(employee_id))
        .count();
    if count != 1 {
        return Err(format!("expected 1 allocation row, got {count}"));
    }

    Ok(())
}

/// Milestone CRUD + task WBS/milestone_id FK validation.
pub fn test_milestone_and_wbs(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let project_id = seed_project(ctx, &fixture, "Wave C Milestone Project")?;

    create_project_milestone(
        ctx,
        org,
        company,
        CreateProjectMilestoneParams {
            project_id,
            name: "M1 Delivery".into(),
            description: None,
            deadline: None,
            sequence: 1,
            is_reached: false,
            bill_amount: 0.0,
            percent_complete: 0.0,
            active: true,
            metadata: None,
        },
    )?;
    let milestone_id = ctx
        .db
        .project_milestone()
        .iter()
        .find(|m| m.organization_id == org && m.name == "M1 Delivery")
        .map(|m| m.id)
        .ok_or("milestone missing")?;

    create_task(
        ctx,
        org,
        sample_task(company, project_id, "Root WBS", Some(milestone_id), "1"),
    )?;

    let task = ctx
        .db
        .project_task()
        .iter()
        .find(|t| t.organization_id == org && t.name == "Root WBS")
        .ok_or("task missing")?;
    if task.wbs_code != "1" || task.wbs_level != 0 {
        return Err(format!(
            "bad wbs: code={} level={}",
            task.wbs_code, task.wbs_level
        ));
    }
    if task.milestone_id != Some(milestone_id) {
        return Err("task milestone_id not set".into());
    }

    let bad = create_task(
        ctx,
        org,
        sample_task(company, project_id, "Bad milestone", Some(999_999_999), "2"),
    );
    if bad.is_ok() {
        return Err("expected invalid milestone_id to fail".into());
    }

    Ok(())
}
