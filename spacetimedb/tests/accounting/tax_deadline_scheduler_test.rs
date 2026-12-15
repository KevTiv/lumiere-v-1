//! C0 scheduler ownership tests for tax deadline status jobs.

use spacetimedb::ReducerContext;

use crate::accounting::tax_management::{schedule_tax_deadline_updates, tax_deadline_status_job};
use crate::test_harness::{ensure_test_superuser, OrgFixture};

/// Scheduling is per organization and replacing a schedule must not create a
/// second row or overwrite another organization's schedule.
pub fn test_tax_deadline_status_jobs_are_org_scoped_and_idempotent(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let first = OrgFixture::seed_minimal(ctx)?;
    let second = OrgFixture::seed_minimal(ctx)?;

    schedule_tax_deadline_updates(ctx, first.organization_id)?;
    schedule_tax_deadline_updates(ctx, second.organization_id)?;

    let first_job = ctx
        .db
        .tax_deadline_status_job()
        .organization_id()
        .find(&first.organization_id)
        .ok_or("first organization scheduler row missing")?;
    let second_job = ctx
        .db
        .tax_deadline_status_job()
        .organization_id()
        .find(&second.organization_id)
        .ok_or("second organization scheduler row missing")?;
    if first_job.organization_id != first.organization_id
        || second_job.organization_id != second.organization_id
    {
        return Err("scheduler row organization ownership mismatch".to_string());
    }

    let original_second_id = second_job.scheduled_id;
    schedule_tax_deadline_updates(ctx, first.organization_id)?;
    let first_job = ctx
        .db
        .tax_deadline_status_job()
        .organization_id()
        .find(&first.organization_id)
        .ok_or("first organization scheduler row missing after reschedule")?;
    let second_job = ctx
        .db
        .tax_deadline_status_job()
        .organization_id()
        .find(&second.organization_id)
        .ok_or("second organization scheduler row missing after reschedule")?;
    if second_job.scheduled_id != original_second_id {
        return Err("rescheduling replaced a foreign job".into());
    }
    if first_job.scheduled_id == second_job.scheduled_id {
        return Err("organization scheduler rows must have distinct primary keys".to_string());
    }

    Ok(())
}

/// Seed stale states relative to one reducer timestamp so the tests never sleep.
pub fn test_deadline_refresh(ctx: &ReducerContext) -> Result<(), String> {
    use crate::accounting::tax_management::{
        refresh_tax_deadline_statuses, run_tax_deadline_job, tax_deadline, TaxDeadline,
    };
    use crate::types::{
        TaxDeadlineStatus::{Completed, DueSoon, Overdue, Upcoming, Waived},
        TaxDeadlineType,
    };
    use spacetimedb::{Table, Timestamp};

    ensure_test_superuser(ctx)?;
    let owner = OrgFixture::seed_minimal(ctx)?;
    let other = OrgFixture::seed_minimal(ctx)?;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let week = 7 * 86_400_000_000_i64;
    let seed = |scope: &OrgFixture, offset, status, deleted: bool| {
        ctx.db.tax_deadline().insert(TaxDeadline {
            id: 0,
            organization_id: scope.organization_id,
            company_id: Some(scope.company_id),
            tax_obligation_id: None,
            deadline_type: TaxDeadlineType::Filing,
            title: "Deadline boundary fixture".into(),
            description: None,
            due_date: Timestamp::from_micros_since_unix_epoch(now + offset),
            fiscal_period_start: None,
            fiscal_period_end: None,
            status,
            completed_at: None,
            completed_by: None,
            reminder_days_before: vec![7],
            auto_generated: false,
            created_at: ctx.timestamp,
            updated_at: Timestamp::from_micros_since_unix_epoch(now - 100),
            created_by: Some(ctx.sender()),
            updated_by: Some(ctx.sender()),
            deleted_at: deleted.then_some(ctx.timestamp),
        })
    };
    let foreign = seed(&other, -1_i64, DueSoon, false);
    for scheduled in [false, true] {
        let cases = [
            (seed(&owner, -1, DueSoon, false), Overdue),
            (seed(&owner, -1, Upcoming, false), Overdue),
            (seed(&owner, week + 1, Upcoming, false), Upcoming),
            (seed(&owner, week, Upcoming, false), DueSoon),
            (seed(&owner, 0, Upcoming, false), DueSoon),
            (seed(&owner, 0, DueSoon, false), DueSoon),
            (seed(&owner, -1, Completed, false), Completed),
            (seed(&owner, -1, Waived, false), Waived),
            (seed(&owner, -1, DueSoon, true), DueSoon),
        ];
        schedule_tax_deadline_updates(ctx, owner.organization_id)?;
        for _ in 0..2 {
            if scheduled {
                let job = ctx
                    .db
                    .tax_deadline_status_job()
                    .organization_id()
                    .find(&owner.organization_id)
                    .ok_or("lost scheduled job")?;
                let previous_id = job.scheduled_id;
                run_tax_deadline_job(ctx, job);
                let next = ctx
                    .db
                    .tax_deadline_status_job()
                    .organization_id()
                    .find(&owner.organization_id)
                    .ok_or("lost successor job")?;
                if next.scheduled_id == previous_id
                    || !matches!(next.scheduled_at, spacetimedb::ScheduleAt::Time(at)
                        if at.to_micros_since_unix_epoch() == now + 86_400_000_000)
                {
                    return Err("daily successor must survive one-shot cleanup".into());
                }
            } else {
                refresh_tax_deadline_statuses(ctx, owner.organization_id)?;
            }
            for (original, expected) in &cases {
                let row = ctx
                    .db
                    .tax_deadline()
                    .id()
                    .find(&original.id)
                    .ok_or("lost deadline")?;
                if row.status != *expected {
                    return Err(format!(
                        "scheduled={scheduled}: {:?} expected {expected:?}, got {:?}",
                        original.status, row.status
                    ));
                }
                if original.status == *expected && row.updated_at != original.updated_at {
                    return Err("unnecessary update to unchanged deadline".into());
                }
            }
            let untouched = ctx
                .db
                .tax_deadline()
                .id()
                .find(&foreign.id)
                .ok_or("lost foreign deadline")?;
            if untouched.status != DueSoon || untouched.updated_at != foreign.updated_at {
                return Err("refresh crossed organization boundary".into());
            }
        }
    }
    Ok(())
}

/// Until the obligation writer is enabled, seed a linked projection directly.
/// These assertions exercise the legacy reducers, including direct callers.
pub fn test_linked_deadline_cannot_bypass_review(ctx: &ReducerContext) -> Result<(), String> {
    use crate::accounting::tax_management::{
        complete_tax_deadline, create_tax_deadline, delete_tax_deadline, tax_deadline,
        update_tax_deadline, waive_tax_deadline, CreateTaxDeadlineParams, UpdateTaxDeadlineParams,
    };
    use crate::types::{TaxDeadlineStatus, TaxDeadlineType};

    ensure_test_superuser(ctx)?;
    let owner = OrgFixture::seed_minimal(ctx)?;
    let org = owner.organization_id;
    for linked in [false, true] {
        let title = if linked {
            "linked fixture"
        } else {
            "manual fixture"
        };
        create_tax_deadline(
            ctx,
            org,
            CreateTaxDeadlineParams {
                company_id: Some(owner.company_id),
                tax_obligation_id: None,
                deadline_type: TaxDeadlineType::Filing,
                title: title.into(),
                description: None,
                due_date: ctx.timestamp,
                fiscal_period_start: None,
                fiscal_period_end: None,
                reminder_days_before: vec![],
                auto_generated: false,
            },
        )?;
        let mut row = ctx
            .db
            .tax_deadline()
            .deadline_by_org()
            .filter(&org)
            .find(|row| row.title == title)
            .ok_or("missing deadline")?;
        let id = row.id;
        if !linked {
            complete_tax_deadline(ctx, org, id)?;
            if !ctx
                .db
                .tax_deadline()
                .id()
                .find(&id)
                .is_some_and(|d| d.status == TaxDeadlineStatus::Completed)
            {
                return Err("manual deadline did not complete".into());
            }
            continue;
        }
        row.tax_obligation_id = Some(42);
        ctx.db.tax_deadline().id().update(row);
        for result in [
            update_tax_deadline(
                ctx,
                org,
                id,
                UpdateTaxDeadlineParams {
                    title: Some("changed".into()),
                    description: None,
                    due_date: None,
                    fiscal_period_start: None,
                    fiscal_period_end: None,
                    reminder_days_before: None,
                },
            ),
            complete_tax_deadline(ctx, org, id),
            waive_tax_deadline(ctx, org, id),
            delete_tax_deadline(ctx, org, id),
        ] {
            if !matches!(result, Err(error) if error.contains("linked obligation")) {
                return Err("expected linked deadline mutation to be denied".into());
            }
        }
        let current = ctx
            .db
            .tax_deadline()
            .id()
            .find(&id)
            .ok_or("lost linked deadline")?;
        if current.title != title
            || current.status != TaxDeadlineStatus::DueSoon
            || current.deleted_at.is_some()
            || current.completed_at.is_some()
        {
            return Err("legacy action mutated a linked deadline".into());
        }
    }
    Ok(())
}
