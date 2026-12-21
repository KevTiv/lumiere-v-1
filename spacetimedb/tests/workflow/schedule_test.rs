//! Exercise the overdue selector on accounting fixtures, including more than
//! one worker batch. A replay must not recreate a cancelled follow-up.

use std::collections::BTreeSet;

use crate::accounting::journal_entries::{account_move, AccountMove};
use crate::accounting_tests::helpers::{create_balanced_customer_invoice, seed_sibling_company};
use crate::core::cold_tier_identity::{
    cold_tier_service_identity, ColdTierServiceIdentity, WORKFLOW_WORKER_SERVICE,
};
use crate::core::permissions::role;
use crate::test_harness::OrgFixture;
use crate::types::{AccountMoveState, MoveType, PaymentState};
use crate::workflow::designer::*;
use crate::workflow::*;
use spacetimedb::{ReducerContext, Table, Timestamp};

pub(super) fn test_overdue_receivables_schedule(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let role = ctx
        .db
        .role()
        .role_by_org()
        .filter(&org)
        .find(|r| r.is_active)
        .ok_or("missing collections role")?;
    let params = SaveWorkflowDesignParams {
        name: "Overdue receivables".into(),
        workflow_key: "overdue_receivables".into(),
        model: "account_move".into(),
        design: WorkflowDesign {
            layout: vec![],
            purchase_gate: None,
            sales_shortage: false,
            record_event: false,
            schedule: Some(WorkflowDesignSchedule {
                timezone: "UTC".into(),
                cron: "* * * * *".into(),
                subject_id: 0,
            }),
            steps: vec![WorkflowDesignStep {
                key: "collect".into(),
                name: "Follow up".into(),
                kind: DesignStepKind::Task,
                role_id: role.id,
                delay_minutes: 0,
                reject_to: String::new(),
                ..Default::default()
            }],
        },
    };
    let unsupported = SaveWorkflowDesignParams {
        model: "sale_order".into(),
        ..params.clone()
    };
    if save_workflow_design(ctx, org, company, None, 0, unsupported).is_ok() {
        return Err("unsupported dynamic record selector accepted".into());
    }
    save_workflow_design(ctx, org, company, None, 0, params)?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_org()
        .filter(&org)
        .find(|v| v.name == "Overdue receivables")
        .ok_or("schedule draft missing")?;
    publish_workflow_version(ctx, org, version.id, 1)?;
    // Created after publication, so only a live lookup can find these records.
    let subjects = seed_receivables(ctx, &fixture)?;
    let binding = ctx
        .db
        .cold_tier_service_identity()
        .insert(ColdTierServiceIdentity {
            platform_id: format!("collections-test-{org}"),
            organization_id: org,
            service_name: WORKFLOW_WORKER_SERVICE.into(),
            identity: ctx.sender(),
            is_active: true,
            registered_by: ctx.sender(),
            registered_at: ctx.timestamp,
            retired_at: None,
        });

    run_workflow_schedule(ctx, org, version.id)?;
    let instances = || {
        ctx.db
            .workflow_instance()
            .instance_by_version()
            .filter(&version.id)
    };
    if instances().count() != 32 {
        return Err("expected 32 scheduled starts in the first tick".into());
    }
    run_workflow_schedule(ctx, org, version.id)?;
    let actual: BTreeSet<_> = instances().map(|instance| instance.subject_id).collect();
    if actual != subjects || instances().count() != subjects.len() {
        return Err("scheduled starts did not match outstanding overdue customer invoices".into());
    }
    for instance in instances() {
        let task = ctx
            .db
            .workflow_human_task()
            .human_task_by_instance()
            .filter(&instance.id)
            .next()
            .ok_or("missing collections task")?;
        if task.subject_id != instance.subject_id
            || task.candidate_role_ids != [role.id]
            || task.kind != WorkflowHumanTaskKind::Complete
            || task.guarded_action.is_some()
        {
            return Err("incorrect collections task".into());
        }
    }

    let run = instances().next().ok_or("missing run to cancel")?;
    cancel_workflow(
        ctx,
        org,
        CancelWorkflowParams {
            company_id: company,
            instance_id: run.id,
            expected_revision: run.revision,
            reason: "Test cancelled follow-up".into(),
            idempotency_key: "cancel-follow-up".into(),
            correlation_id: "cancel-follow-up".into(),
            causation_id: None,
        },
    )?;
    run_workflow_schedule(ctx, org, version.id)?;
    if instances().count() != subjects.len() {
        return Err("replayed schedule duplicated a follow-up".into());
    }
    ctx.db
        .cold_tier_service_identity()
        .platform_id()
        .delete(&binding.platform_id);
    retire_workflow_version(ctx, org, version.id, 1)?;
    Ok(())
}

fn seed_receivables(ctx: &ReducerContext, fixture: &OrgFixture) -> Result<BTreeSet<u64>, String> {
    const DAY: i64 = 86_400_000_000;
    let midnight = ctx.timestamp.to_micros_since_unix_epoch().div_euclid(DAY) * DAY;
    let id = create_balanced_customer_invoice(ctx, fixture, 100.0, true)?;
    let original = ctx
        .db
        .account_move()
        .id()
        .find(&id)
        .ok_or("invoice missing")?;
    let overdue = ctx.db.account_move().id().update(AccountMove {
        invoice_date_due: Some(Timestamp::from_micros_since_unix_epoch(midnight - 1)),
        ..original
    });
    let template = AccountMove { id: 0, ..overdue };
    let mut subjects = BTreeSet::from([id]);
    for i in 1..=32 {
        let invoice = ctx.db.account_move().insert(AccountMove {
            name: format!("PARTIAL-{i}"),
            payment_state: PaymentState::Partial,
            amount_residual: 25.0,
            ..template.clone()
        });
        subjects.insert(invoice.id);
    }
    let sibling = seed_sibling_company(ctx, fixture)?;
    for excluded in [
        AccountMove {
            company_id: sibling,
            ..template.clone()
        },
        AccountMove {
            state: AccountMoveState::Draft,
            ..template.clone()
        },
        AccountMove {
            move_type: MoveType::InInvoice,
            ..template.clone()
        },
        AccountMove {
            amount_residual: 0.0,
            ..template.clone()
        },
        AccountMove {
            payment_state: PaymentState::Paid,
            ..template.clone()
        },
        AccountMove {
            invoice_date_due: None,
            ..template.clone()
        },
        AccountMove {
            invoice_date_due: Some(Timestamp::from_micros_since_unix_epoch(midnight)),
            ..template
        },
    ] {
        ctx.db.account_move().insert(excluded);
    }
    Ok(subjects)
}
