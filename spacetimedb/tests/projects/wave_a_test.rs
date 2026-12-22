//! Wave A projects/PSA lifecycle: isolation, SoD, freeze, bill sell-rate, period lock.
use spacetimedb::{Identity, ReducerContext, Table};

use crate::accounting::chart_of_accounts::{
    account_journal, create_account_journal, CreateAccountJournalParams,
};
use crate::accounting::fiscal_periods::{account_period, close_account_period};
use crate::accounting::journal_entries::{
    account_move, account_move_line, bill_timesheets, BillTimesheetsParams,
};
use crate::core::audit::audit_log;
use crate::hr::employees::{create_employee, hr_employee, CreateEmployeeParams};
use crate::projects::projects::{create_project, project_project, CreateProjectParams};
use crate::projects::tasks::{create_task, project_task, CreateTaskParams};
use crate::projects::timesheets::{
    log_timesheet, project_timesheet, reject_timesheets, stop_timesheet_timer, validate_timesheets,
    LogTimesheetParams, ProjectTimesheet, RejectTimesheetsParams, ValidateTimesheetsParams,
};
use crate::test_harness::{chart_keys, ensure_test_superuser, OrgFixture};
use crate::types::{EmploymentType, JournalType, TaskState};

fn seed_sale_journal(ctx: &ReducerContext, fixture: &OrgFixture) -> Result<u64, String> {
    let org_id = fixture.organization_id;
    let company_id = fixture.company_id;
    let revenue_id = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("Harness missing revenue account")?;
    let journal_code = format!("PS{company_id}");
    if let Some(j) = ctx
        .db
        .account_journal()
        .iter()
        .find(|j| j.organization_id == org_id && j.code == journal_code)
    {
        return Ok(j.id);
    }
    create_account_journal(
        ctx,
        org_id,
        CreateAccountJournalParams {
            company_id: Some(company_id),
            name: format!("PSA Sale {company_id}"),
            code: journal_code.clone(),
            type_: JournalType::Sale,
            currency_id: Some(fixture.currency_id),
            default_account_id: Some(revenue_id),
            suspense_account_id: None,
            loss_account_id: None,
            profit_account_id: None,
            bank_account_id: None,
            payment_credit_account_id: None,
            payment_debit_account_id: None,
            invoice_reference_type: None,
            invoice_reference_model: None,
            sequence_id: None,
            refund_sequence_id: None,
            sequence_override_regex: None,
            secure_sequence_id: None,
            alias_name: None,
            alias_domain: None,
            sale_activity_type_id: None,
            sale_activity_user_id: None,
            sale_activity_note: None,
            sale_activity_date_deadline: None,
            restrict_mode_hash_table: false,
            active: true,
            at_least_one_inbound: true,
            at_least_one_outbound: true,
            dedicated_payment_method_ids: vec![],
            sale_activity_done: false,
            metadata: None,
        },
    )?;
    ctx.db
        .account_journal()
        .iter()
        .find(|j| j.organization_id == org_id && j.code == journal_code)
        .map(|j| j.id)
        .ok_or_else(|| "PSA sale journal not found".to_string())
}

fn seed_employee(ctx: &ReducerContext, fixture: &OrgFixture, name: &str) -> Result<u64, String> {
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

fn seed_billable_project(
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

fn seed_task(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    project_id: u64,
    name: &str,
) -> Result<u64, String> {
    create_task(
        ctx,
        fixture.organization_id,
        CreateTaskParams {
            company_id: Some(fixture.company_id),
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
            milestone_id: None,
            wbs_code: String::new(),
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
        },
    )?;
    ctx.db
        .project_task()
        .iter()
        .find(|t| {
            t.organization_id == fixture.organization_id
                && t.project_id == Some(project_id)
                && t.name == name
        })
        .map(|t| t.id)
        .ok_or_else(|| format!("task {name} missing"))
}

fn log_billable_hours(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    project_id: u64,
    task_id: u64,
    employee_id: u64,
    name: &str,
    hours: f64,
    cost: f64,
    sell_rate: f64,
) -> Result<u64, String> {
    log_timesheet(
        ctx,
        fixture.organization_id,
        LogTimesheetParams {
            company_id: Some(fixture.company_id),
            project_id,
            task_id: Some(task_id),
            employee_id,
            name: name.to_string(),
            date: ctx.timestamp,
            unit_amount: hours,
            currency_id: fixture.currency_id,
            employee_cost: Some(cost),
            sell_rate: Some(sell_rate),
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
    ctx.db
        .project_timesheet()
        .iter()
        .find(|t| {
            t.organization_id == fixture.organization_id
                && t.project_id == project_id
                && t.name == name
        })
        .map(|t| t.id)
        .ok_or_else(|| format!("timesheet {name} missing"))
}

/// Rewrite logger to a dummy identity so the test sender can validate (SoD).
fn reassign_logger_to_dummy(ctx: &ReducerContext, timesheet_id: u64) -> Result<(), String> {
    let entry = ctx
        .db
        .project_timesheet()
        .id()
        .find(&timesheet_id)
        .ok_or("timesheet for logger rewrite")?;
    ctx.db
        .project_timesheet()
        .id()
        .update(crate::projects::timesheets::ProjectTimesheet {
            user_id: Identity::__dummy(),
            ..entry
        });
    Ok(())
}

fn validate_as_manager(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    timesheet_id: u64,
) -> Result<(), String> {
    reassign_logger_to_dummy(ctx, timesheet_id)?;
    validate_timesheets(
        ctx,
        fixture.organization_id,
        ValidateTimesheetsParams {
            company_id: Some(fixture.company_id),
            timesheet_ids: vec![timesheet_id],
            wip_journal_id: None,
            wip_account_id: None,
            wip_labor_account_id: None,
        },
    )
}

/// Company B cannot validate company A's timesheet.
pub fn test_company_isolation_on_validate(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture_a, "Iso Emp")?;
    let project_id = seed_billable_project(ctx, &fixture_a, "Iso Project")?;
    let task_id = seed_task(ctx, &fixture_a, project_id, "Iso Task")?;
    let ts_id = log_billable_hours(
        ctx,
        &fixture_a,
        project_id,
        task_id,
        employee_id,
        "Iso Hours",
        2.0,
        50.0,
        100.0,
    )?;
    reassign_logger_to_dummy(ctx, ts_id)?;

    let err = validate_timesheets(
        ctx,
        fixture_a.organization_id,
        ValidateTimesheetsParams {
            company_id: Some(fixture_b.company_id),
            timesheet_ids: vec![ts_id],
            wip_journal_id: None,
            wip_account_id: None,
            wip_labor_account_id: None,
        },
    );
    if err.is_ok() {
        return Err("validate with foreign company_id should fail".into());
    }
    Ok(())
}

/// Logger cannot self-validate (SoD).
pub fn test_sod_logger_cannot_validate(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "SoD Emp")?;
    let project_id = seed_billable_project(ctx, &fixture, "SoD Project")?;
    let task_id = seed_task(ctx, &fixture, project_id, "SoD Task")?;
    let ts_id = log_billable_hours(
        ctx,
        &fixture,
        project_id,
        task_id,
        employee_id,
        "SoD Hours",
        1.0,
        40.0,
        80.0,
    )?;

    let sod = validate_timesheets(
        ctx,
        fixture.organization_id,
        ValidateTimesheetsParams {
            company_id: Some(fixture.company_id),
            timesheet_ids: vec![ts_id],
            wip_journal_id: None,
            wip_account_id: None,
            wip_labor_account_id: None,
        },
    );
    match sod {
        Ok(()) => Err("self-validate should fail SoD".into()),
        Err(msg) if msg.contains("self-validate") || msg.contains("validator equals logger") => {
            Ok(())
        }
        Err(msg) => Err(format!("unexpected SoD error: {msg}")),
    }
}

/// Validated timesheets reject stop-timer mutations.
pub fn test_freeze_validated_blocks_stop_timer(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Freeze Emp")?;
    let project_id = seed_billable_project(ctx, &fixture, "Freeze Project")?;
    let task_id = seed_task(ctx, &fixture, project_id, "Freeze Task")?;
    let ts_id = log_billable_hours(
        ctx,
        &fixture,
        project_id,
        task_id,
        employee_id,
        "Freeze Hours",
        3.0,
        60.0,
        120.0,
    )?;
    validate_as_manager(ctx, &fixture, ts_id)?;

    let blocked = stop_timesheet_timer(ctx, fixture.organization_id, ts_id);
    match blocked {
        Ok(()) => Err("stop timer on validated timesheet should fail".into()),
        Err(msg) if msg.contains("validated") || msg.contains("Cannot mutate") => Ok(()),
        Err(msg) => Err(format!("unexpected freeze error: {msg}")),
    }
}

/// Bill uses sell_rate, links invoice id, second bill fails.
pub fn test_bill_uses_sell_rate_and_links_invoice(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let journal_id = seed_sale_journal(ctx, &fixture)?;
    let income_id = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("missing REVENUE")?;
    let employee_id = seed_employee(ctx, &fixture, "Bill Emp")?;
    let project_id = seed_billable_project(ctx, &fixture, "Bill Project")?;
    let task_id = seed_task(ctx, &fixture, project_id, "Bill Task")?;
    let hours = 2.0;
    let cost = 50.0;
    let sell = 150.0;
    let ts_id = log_billable_hours(
        ctx,
        &fixture,
        project_id,
        task_id,
        employee_id,
        "Bill Hours",
        hours,
        cost,
        sell,
    )?;
    validate_as_manager(ctx, &fixture, ts_id)?;

    bill_timesheets(
        ctx,
        fixture.organization_id,
        BillTimesheetsParams {
            company_id: Some(fixture.company_id),
            timesheet_ids: vec![ts_id],
            journal_id,
            income_account_id: income_id,
            partner_id: fixture.partner_id,
            invoice_date: Some(ctx.timestamp),
            tax_ids: vec![],
            fiscal_position_id: None,
        },
    )?;

    let ts = ctx
        .db
        .project_timesheet()
        .id()
        .find(&ts_id)
        .ok_or("timesheet after bill")?;
    let invoice_id = ts
        .timesheet_invoice_id
        .ok_or("timesheet_invoice_id unset after bill")?;
    let mv = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_id)
        .ok_or("invoice missing")?;
    let expected_untaxed = hours * sell;
    if (mv.amount_untaxed - expected_untaxed).abs() > 0.01 {
        return Err(format!(
            "expected untaxed {expected_untaxed} from sell_rate, got {}",
            mv.amount_untaxed
        ));
    }
    // Line price should reflect sell rate, not employee cost
    let line = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice_id)
        .find(|l| l.price_unit > 0.0)
        .ok_or("invoice product line")?;
    if (line.price_unit - sell).abs() > 0.01 {
        return Err(format!(
            "expected line price_unit {sell} (sell_rate), got {}",
            line.price_unit
        ));
    }

    let second = bill_timesheets(
        ctx,
        fixture.organization_id,
        BillTimesheetsParams {
            company_id: Some(fixture.company_id),
            timesheet_ids: vec![ts_id],
            journal_id,
            income_account_id: income_id,
            partner_id: fixture.partner_id,
            invoice_date: Some(ctx.timestamp),
            tax_ids: vec![],
            fiscal_position_id: None,
        },
    );
    match second {
        Ok(()) => Err("second bill of same timesheet should fail".into()),
        Err(msg) if msg.contains("already invoiced") || msg.contains("already billed") => Ok(()),
        Err(msg) => Err(format!("unexpected second-bill error: {msg}")),
    }
}

/// Closed accounting period rejects bill_timesheets.
pub fn test_period_lock_rejects_bill(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let journal_id = seed_sale_journal(ctx, &fixture)?;
    let income_id = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("missing REVENUE")?;

    // OrgFixture::seed_minimal already opens a period spanning
    // [now-180d, now+180d] for this fiscal year — creating another period
    // covering "today" would overlap it and correctly reject. Close that
    // existing period directly instead of creating a redundant, colliding one.
    let period_id = ctx
        .db
        .account_period()
        .period_by_fiscal_year()
        .filter(&fixture.fiscal_year_id)
        .next()
        .map(|p| p.id)
        .ok_or("harness period missing")?;
    close_account_period(ctx, fixture.organization_id, fixture.company_id, period_id)?;

    let employee_id = seed_employee(ctx, &fixture, "Lock Emp")?;
    let project_id = seed_billable_project(ctx, &fixture, "Lock Project")?;
    let task_id = seed_task(ctx, &fixture, project_id, "Lock Task")?;
    let ts_id = log_billable_hours(
        ctx,
        &fixture,
        project_id,
        task_id,
        employee_id,
        "Lock Hours",
        1.0,
        40.0,
        90.0,
    )?;
    validate_as_manager(ctx, &fixture, ts_id)?;

    let result = bill_timesheets(
        ctx,
        fixture.organization_id,
        BillTimesheetsParams {
            company_id: Some(fixture.company_id),
            timesheet_ids: vec![ts_id],
            journal_id,
            income_account_id: income_id,
            partner_id: fixture.partner_id,
            invoice_date: Some(ctx.timestamp),
            tax_ids: vec![],
            fiscal_position_id: None,
        },
    );
    match result {
        Ok(()) => Err("bill in closed period should fail".into()),
        Err(msg)
            if msg.to_lowercase().contains("closed") || msg.to_lowercase().contains("period") =>
        {
            Ok(())
        }
        Err(msg) => Err(format!("unexpected period-lock error: {msg}")),
    }
}

fn timesheet_row(ctx: &ReducerContext, timesheet_id: u64) -> Result<ProjectTimesheet, String> {
    ctx.db
        .project_timesheet()
        .id()
        .find(&timesheet_id)
        .ok_or_else(|| format!("timesheet {timesheet_id} missing"))
}

/// Run `op`, require it to fail with `expected` in the message, and require
/// the timesheet row to be unchanged afterwards.
fn expect_timesheet_rejected_unchanged(
    ctx: &ReducerContext,
    timesheet_id: u64,
    label: &str,
    expected: &str,
    op: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let before = timesheet_row(ctx, timesheet_id)?;
    let effects = || {
        let mut audits: Vec<_> = ctx
            .db
            .audit_log()
            .iter()
            .filter(|row| {
                row.organization_id == before.organization_id
                    && row.table_name == "project_timesheet"
                    && row.record_id == timesheet_id
            })
            .map(|row| row.id)
            .collect();
        audits.sort_unstable();
        let mut moves: Vec<_> = ctx
            .db
            .account_move()
            .iter()
            .filter(|row| row.organization_id == before.organization_id)
            .map(|row| row.id)
            .collect();
        moves.sort_unstable();
        let mut lines: Vec<_> = ctx
            .db
            .account_move_line()
            .iter()
            .filter(|row| row.organization_id == before.organization_id)
            .map(|row| row.id)
            .collect();
        lines.sort_unstable();
        (audits, moves, lines)
    };
    let before_effects = effects();
    match op() {
        Ok(()) => return Err(format!("{label}: must be rejected")),
        Err(message) if message.contains(expected) => {}
        Err(message) => return Err(format!("{label}: unexpected rejection: {message}")),
    }
    if timesheet_row(ctx, timesheet_id)? != before {
        return Err(format!("{label}: rejected call mutated the timesheet"));
    }
    if effects() != before_effects {
        return Err(format!(
            "{label}: rejected call changed audit or accounting effects"
        ));
    }
    Ok(())
}

/// COV-10: validate / reject are exact one-way transitions. Replays,
/// cross-transitions, self-validation and an empty rejection reason are all
/// rejected and leave the row unchanged.
pub fn test_validate_reject_rejects_replay(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let employee_id = seed_employee(ctx, &fixture, "Cov10 Emp")?;
    let project_id = seed_billable_project(ctx, &fixture, "Cov10 Project")?;
    let task_id = seed_task(ctx, &fixture, project_id, "Cov10 Task")?;
    let log = |name: &str| {
        log_billable_hours(
            ctx,
            &fixture,
            project_id,
            task_id,
            employee_id,
            name,
            1.0,
            40.0,
            80.0,
        )
    };
    let validate = |id: u64| {
        validate_timesheets(
            ctx,
            org,
            ValidateTimesheetsParams {
                company_id: Some(company),
                timesheet_ids: vec![id],
                wip_journal_id: None,
                wip_account_id: None,
                wip_labor_account_id: None,
            },
        )
    };
    let reject = |id: u64, reason: &str| {
        reject_timesheets(
            ctx,
            org,
            RejectTimesheetsParams {
                company_id: Some(company),
                timesheet_ids: vec![id],
                reason: reason.to_string(),
            },
        )
    };

    // Validate, then replay and cross-transition.
    let validated = log("Cov10 Validate")?;
    reassign_logger_to_dummy(ctx, validated)?;
    validate(validated)?;
    let row = timesheet_row(ctx, validated)?;
    if row.validation_status != "validated" || row.validated_by != Some(ctx.sender()) {
        return Err("validate did not persist validated status and validator".into());
    }
    expect_timesheet_rejected_unchanged(
        ctx,
        validated,
        "validate replay",
        "must be draft",
        || validate(validated),
    )?;
    expect_timesheet_rejected_unchanged(
        ctx,
        validated,
        "reject validated",
        "must be draft or submitted",
        || reject(validated, "late rejection"),
    )?;

    // Reject, then replay and cross-transition.
    let rejected = log("Cov10 Reject")?;
    reassign_logger_to_dummy(ctx, rejected)?;
    expect_timesheet_rejected_unchanged(
        ctx,
        rejected,
        "empty reason",
        "reason is required",
        || reject(rejected, "  "),
    )?;
    reject(rejected, "wrong project")?;
    if timesheet_row(ctx, rejected)?.validation_status != "rejected" {
        return Err("reject did not persist rejected status".into());
    }
    expect_timesheet_rejected_unchanged(
        ctx,
        rejected,
        "reject replay",
        "must be draft or submitted",
        || reject(rejected, "wrong project"),
    )?;
    expect_timesheet_rejected_unchanged(
        ctx,
        rejected,
        "validate rejected",
        "must be draft",
        || validate(rejected),
    )?;

    // Separation of duties: the logger cannot validate their own entry.
    let own = log("Cov10 Own")?;
    expect_timesheet_rejected_unchanged(ctx, own, "self validation", "self-validate", || {
        validate(own)
    })?;
    Ok(())
}

/// A correction is bound to the exact rejection. The reviewed revision is
/// consumed on further rejection and resubmission or on manager reopen.
pub fn test_timesheet_resubmission(ctx: &ReducerContext) -> Result<(), String> {
    use crate::projects::timesheets::{
        decide_timesheet_submissions, project_timesheet_approval, reopen_timesheets,
        resubmit_timesheet, ReopenTimesheetsParams,
    };
    use crate::submissions::{latest, review_submission};

    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let employee = seed_employee(ctx, &fixture, "Correction Employee")?;
    let project = seed_billable_project(ctx, &fixture, "Correction Project")?;
    let task = seed_task(ctx, &fixture, project, "Original task")?;
    let replacement = seed_task(ctx, &fixture, project, "Replacement task")?;
    let id = log_billable_hours(
        ctx,
        &fixture,
        project,
        task,
        employee,
        "Correct me",
        1.0,
        40.0,
        80.0,
    )?;
    let current = || latest(ctx, "timesheet", id).ok_or("missing timesheet submission");
    let original = current()?;
    let reject = || {
        reject_timesheets(
            ctx,
            org,
            RejectTimesheetsParams {
                company_id: Some(company),
                timesheet_ids: vec![id],
                reason: "Wrong task".into(),
            },
        )
    };
    reject()?;
    let rejection = ctx
        .db
        .project_timesheet_approval()
        .timesheet_approval_by_timesheet()
        .filter(&id)
        .max_by_key(|row| row.id)
        .ok_or("missing rejection")?;
    let correct = |decision: u64, date: Option<&str>| {
        let payload = serde_json::json!({
            "subjectId": id.to_string(),
            "unitAmount": 2.5,
            "taskId": replacement.to_string(),
            "expectedSubmissionId": original.id.to_string(),
            "expectedRejectionId": decision.to_string(),
            "date": date,
        });
        resubmit_timesheet(ctx, org, company, payload.to_string())
    };
    let rejected = timesheet_row(ctx, id)?;
    reassign_logger_to_dummy(ctx, id)?;
    expect_timesheet_rejected_unchanged(ctx, id, "non-owner", "timesheet logger", || {
        correct(rejection.id, None)
    })?;
    ctx.db.project_timesheet().id().update(ProjectTimesheet {
        timesheet_invoice_id: Some(1),
        ..rejected.clone()
    });
    expect_timesheet_rejected_unchanged(ctx, id, "billed", "billed", || {
        correct(rejection.id, None)
    })?;
    ctx.db.project_timesheet().id().update(ProjectTimesheet {
        is_timer_running: true,
        ..rejected.clone()
    });
    expect_timesheet_rejected_unchanged(ctx, id, "running", "stopped", || {
        correct(rejection.id, None)
    })?;
    ctx.db.project_timesheet().id().update(rejected);
    expect_timesheet_rejected_unchanged(ctx, id, "stale rejection", "rejection changed", || {
        correct(rejection.id + 1, None)
    })?;
    expect_timesheet_rejected_unchanged(
        ctx,
        id,
        "period boundary",
        "original open period",
        || correct(rejection.id, Some("1970-01-01")),
    )?;
    correct(rejection.id, None)?;
    let corrected = current()?;
    let row = timesheet_row(ctx, id)?;
    let old = ctx
        .db
        .review_submission()
        .id()
        .find(&original.id)
        .ok_or("lost original")?;
    let fields: serde_json::Value =
        serde_json::from_str(&corrected.fields_json).map_err(|e| e.to_string())?;
    if old.fields_json != original.fields_json
        || corrected.previous_id != Some(original.id)
        || fields["rejection_id"] != rejection.id.to_string()
        || fields["unit_amount"] != 2.5
        || row.validation_status != "draft"
        || row.task_id != Some(replacement)
        || row.amount != 100.0
        || row.timesheet_revenue != 200.0
        || ctx
            .db
            .project_task()
            .id()
            .find(&task)
            .ok_or("old task")?
            .effective_hours
            != 0.0
        || ctx
            .db
            .project_task()
            .id()
            .find(&replacement)
            .ok_or("new task")?
            .effective_hours
            != 2.5
    {
        return Err("incorrect resubmission chain, values or task totals".into());
    }
    let validate = |revision: u64| {
        let payload = serde_json::json!({
            "decision": "validate",
            "lines": [{
                "subjectId": id.to_string(),
                "expectedSubmissionId": revision.to_string(),
            }],
        });
        decide_timesheet_submissions(ctx, org, company, payload.to_string())
    };
    expect_timesheet_rejected_unchanged(
        ctx,
        id,
        "replay correction",
        "rejected timesheets",
        || correct(rejection.id, None),
    )?;
    expect_timesheet_rejected_unchanged(
        ctx,
        id,
        "unguarded rejection",
        "latest timesheet",
        reject,
    )?;
    expect_timesheet_rejected_unchanged(ctx, id, "stale validation", "submission changed", || {
        validate(original.id)
    })?;
    expect_timesheet_rejected_unchanged(ctx, id, "self validation", "self-validate", || {
        validate(corrected.id)
    })?;
    reassign_logger_to_dummy(ctx, id)?;
    validate(corrected.id)?;
    reopen_timesheets(
        ctx,
        org,
        ReopenTimesheetsParams {
            company_id: Some(company),
            timesheet_ids: vec![id],
            reason: Some("Review again".into()),
        },
    )?;
    let reopened = current()?;
    let after_reopen: serde_json::Value =
        serde_json::from_str(&reopened.fields_json).map_err(|e| e.to_string())?;
    if reopened.previous_id != Some(corrected.id)
        || after_reopen["reopened"] != true
        || !after_reopen["rejection_id"].is_null()
        || after_reopen["rate_basis"] != fields["rate_basis"]
    {
        return Err("reopen did not preserve the reviewed values".into());
    }
    expect_timesheet_rejected_unchanged(ctx, id, "stale reopen", "submission changed", || {
        validate(corrected.id)
    })?;
    validate(reopened.id)
}

/// Invalid CSV relations must not create immutable evidence for another company.
pub fn test_imported_timesheet_scope(ctx: &ReducerContext) -> Result<(), String> {
    use crate::data_ops::project_imports::import_timesheet_csv;
    use crate::submissions::latest;

    ensure_test_superuser(ctx)?;
    let local = OrgFixture::seed_minimal(ctx)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;
    let project = seed_billable_project(ctx, &local, "Import project")?;
    let employee = seed_employee(ctx, &local, "Import employee")?;
    let foreign_project = seed_billable_project(ctx, &foreign, "Foreign project")?;
    let foreign_employee = seed_employee(ctx, &foreign, "Foreign employee")?;
    let csv = format!(
        "name,project_id,employee_id,unit_amount,employee_cost\nforeign-project,{foreign_project},{employee},2,40\nforeign-employee,{project},{foreign_employee},2,40\nlocal,{project},{employee},2,40\n"
    );
    import_timesheet_csv(ctx, local.organization_id, local.company_id, csv)?;
    let saved: Vec<_> = ctx
        .db
        .project_timesheet()
        .timesheet_by_company()
        .filter(&local.company_id)
        .collect();
    let [entry] = saved.as_slice() else {
        return Err("unscoped timesheet import".into());
    };
    let evidence = latest(ctx, "timesheet", entry.id).ok_or("missing imported submission")?;
    if entry.name != "local" || evidence.employee_id != employee || evidence.previous_id.is_some() {
        return Err("incorrect imported submission scope".into());
    }
    Ok(())
}
