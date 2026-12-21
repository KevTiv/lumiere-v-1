//! Exercise the real version, schedule, timer and task tables in a single test transaction.

use crate::core::cold_tier_identity::{
    cold_tier_service_identity, ColdTierServiceIdentity, WORKFLOW_WORKER_SERVICE,
};
use crate::core::permissions::role;
use crate::test_harness::OrgFixture;
use crate::workflow::designer::*;
use crate::workflow::*;
use spacetimedb::{ReducerContext, Table};

pub(super) fn test_scheduled_design(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let record =
        super::subject_snapshot_test::seed_purchase_order(ctx, &fixture, "scheduled-review")?;
    let role = ctx
        .db
        .role()
        .role_by_org()
        .filter(&org)
        .find(|r| r.is_active)
        .ok_or("missing role")?;
    let currency = crate::core::reference::require_currency_by_id(ctx, fixture.currency_id)?;
    let params = SaveWorkflowDesignParams {
        name: "Scheduled purchase review".into(),
        workflow_key: "scheduled_review".into(),
        model: "purchase_order".into(),
        design: WorkflowDesign {
            layout: vec![],
            purchase_gate: None,
            sales_shortage: false,
            record_event: false,
            schedule: Some(WorkflowDesignSchedule {
                timezone: "UTC".into(),
                cron: "* * * * *".into(),
                subject_id: record,
            }),
            steps: vec![
                WorkflowDesignStep {
                    key: "amount".into(),
                    kind: DesignStepKind::Condition,
                    name: "Non-negative order total".into(),
                    condition_field: "amount_total".into(),
                    condition_op: "gte".into(),
                    condition_value: "0".into(),
                    condition_currency: currency.code,
                    reject_to: "end".into(),
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "wait".into(),
                    name: "Wait".into(),
                    kind: DesignStepKind::Delay,
                    role_id: 0,
                    delay_minutes: 1,
                    reject_to: String::new(),
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "status".into(),
                    kind: DesignStepKind::Condition,
                    name: "Is the order already confirmed?".into(),
                    condition_field: "state".into(),
                    condition_op: "eq".into(),
                    condition_value: "Purchase".into(),
                    reject_to: "check".into(),
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "already-confirmed".into(),
                    name: "Unexpected task".into(),
                    role_id: role.id,
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "check".into(),
                    name: "Check".into(),
                    kind: DesignStepKind::Approval,
                    role_id: role.id,
                    delay_minutes: 0,
                    reject_to: "end".into(),
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "follow_up".into(),
                    name: "Follow up".into(),
                    kind: DesignStepKind::Task,
                    role_id: role.id,
                    delay_minutes: 0,
                    reject_to: String::new(),
                    ..Default::default()
                },
            ],
        },
    };
    save_workflow_design(ctx, org, company, None, 0, params.clone())?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_org()
        .filter(&org)
        .find(|v| v.name == params.name)
        .ok_or("draft missing")?;
    save_workflow_design(ctx, org, company, Some(version.id), 1, params.clone())?;
    if save_workflow_design(ctx, org, company, Some(version.id), 1, params).is_ok() {
        return Err("stale edit accepted".into());
    }
    publish_workflow_version(ctx, org, version.id, 2)?;
    if run_workflow_schedule(ctx, org, version.id).is_ok() {
        return Err("ordinary session ran schedule".into());
    }
    use crate::workflow::designer::control::control_workflow_schedule;
    let control = |revision, action: &str| {
        control_workflow_schedule(ctx, org, company, version.id, revision, action.to_owned())
    };
    control(0, "pause")?;
    if control(0, "resume").is_ok() || control(1, "run_now").is_ok() {
        return Err("stale control or manual trigger of paused schedule accepted".into());
    }
    let binding = ctx
        .db
        .cold_tier_service_identity()
        .insert(ColdTierServiceIdentity {
            platform_id: format!("workflow-test-{org}"),
            organization_id: org,
            service_name: WORKFLOW_WORKER_SERVICE.into(),
            identity: ctx.sender(),
            is_active: true,
            registered_by: ctx.sender(),
            registered_at: ctx.timestamp,
            retired_at: None,
        });
    run_workflow_schedule(ctx, org, version.id)?;
    if ctx
        .db
        .workflow_instance()
        .instance_by_version()
        .filter(&version.id)
        .next()
        .is_some()
    {
        return Err("paused workflow started on worker poll".into());
    }
    control(1, "resume")?;
    control(2, "run_now")?;
    run_workflow_schedule(ctx, org, version.id)?;
    let mut instances = ctx
        .db
        .workflow_instance()
        .instance_by_version()
        .filter(&version.id);
    let instance = instances.next().ok_or("schedule did not start")?;
    if instances.next().is_some() || instance.subject_id != record {
        return Err("schedule slot replay or record mismatch".into());
    }
    let timer = ctx
        .db
        .workflow_timer()
        .workflow_timer_by_instance()
        .filter(&instance.id)
        .next()
        .ok_or("missing delay")?;
    if timer.due_at.to_micros_since_unix_epoch() - ctx.timestamp.to_micros_since_unix_epoch()
        != 60_000_000
    {
        return Err("incorrect delay".into());
    }
    let timer = ctx.db.workflow_timer().id().update(WorkflowTimer {
        due_at: ctx.timestamp,
        ..timer
    });
    fire_workflow_timer(
        ctx,
        org,
        FireWorkflowTimerParams {
            company_id: company,
            timer_id: timer.id,
            expected_timer_revision: timer.revision,
            expected_instance_revision: instance.revision,
            idempotency_key: "timer-1".into(),
            correlation_id: "scheduled-review".into(),
            causation_id: None,
        },
    )?;
    let task = ctx
        .db
        .workflow_human_task()
        .human_task_by_instance()
        .filter(&instance.id)
        .next()
        .ok_or("missing approval")?;
    if task.node_key != "check"
        || task.candidate_role_ids != [role.id]
        || task.guarded_action.is_some()
    {
        return Err("incorrect task routing".into());
    }
    retire_workflow_version(ctx, org, version.id, 2)?;
    if run_workflow_schedule(ctx, org, version.id).is_ok() {
        return Err("retired schedule accepted".into());
    }
    ctx.db
        .cold_tier_service_identity()
        .platform_id()
        .delete(&binding.platform_id);
    Ok(())
}

pub(super) fn test_purchase_gate(ctx: &ReducerContext) -> Result<(), String> {
    use crate::core::reference::require_currency_by_id;
    use crate::purchasing::purchase_orders::{
        confirm_purchase_order, purchase_order, PurchaseOrder,
    };
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let record = super::subject_snapshot_test::seed_purchase_order(ctx, &fixture, "threshold")?;
    let currency = require_currency_by_id(ctx, fixture.currency_id)?;
    let role = ctx
        .db
        .role()
        .role_by_org()
        .filter(&org)
        .find(|r| r.is_active)
        .ok_or("missing role")?;
    let params = SaveWorkflowDesignParams {
        name: "Purchase policy".into(),
        workflow_key: "confirm_above_limit".into(),
        model: "purchase_order".into(),
        design: WorkflowDesign {
            purchase_gate: Some(WorkflowPurchaseGate {
                currency: currency.code,
                amount_minor: 0,
            }),
            schedule: None,
            sales_shortage: false,
            record_event: false,
            layout: vec![WorkflowDesignPosition {
                key: "start".into(),
                x: -120,
                y: 30,
            }],
            steps: vec![WorkflowDesignStep {
                key: "manager".into(),
                name: "Manager approval".into(),
                kind: DesignStepKind::Approval,
                role_id: role.id,
                delay_minutes: 0,
                reject_to: "end".into(),
                ..Default::default()
            }],
        },
    };
    save_workflow_design(ctx, org, company, None, 0, params.clone())?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_org()
        .filter(&org)
        .find(|version| version.name == params.name)
        .ok_or("missing policy")?;
    publish_workflow_version(ctx, org, version.id, 1)?;
    let requires_approval = || {
        guarded_action_requires_human_approval(
            ctx,
            org,
            company,
            GuardedActionKey::ConfirmPurchaseOrder,
            GUARDED_ACTION_SCHEMA_VERSION,
            GuardedActionInput::ConfirmPurchaseOrder { order_id: record },
        )
    };
    if requires_approval()? {
        return Err("amount equal to threshold should pass".into());
    }
    let order = ctx
        .db
        .purchase_order()
        .id()
        .find(&record)
        .ok_or("missing PO")?;
    ctx.db.purchase_order().id().update(PurchaseOrder {
        amount_total: 1.0,
        ..order
    });
    if !requires_approval()? {
        return Err("positive total must require review".into());
    }
    confirm_purchase_order(ctx, org, record)?;
    confirm_purchase_order(ctx, org, record)?;
    let mut tasks = ctx
        .db
        .workflow_human_task()
        .iter()
        .filter(|task| task.workflow_version_id == version.id);
    let task = tasks
        .next()
        .ok_or("confirmation did not create an approval")?;
    if tasks.next().is_some()
        || task.node_key != "manager"
        || task.subject_id != record
        || !task
            .guarded_action
            .is_some_and(|action| action.key == GuardedActionKey::ConfirmPurchaseOrder)
    {
        return Err("purchase confirmation produced duplicate or unguarded approvals".into());
    }
    Ok(())
}
