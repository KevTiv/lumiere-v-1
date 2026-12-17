//! Exercise published designer graphs with a structured join and concurrent task deadlines.

use super::human_tasks_test::{seed_member, seed_role};
use crate::test_harness::OrgFixture;
use crate::workflow::designer::*;
use crate::workflow::*;
use spacetimedb::ReducerContext;

pub(super) fn test_parallel_escalation(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let order =
        super::subject_snapshot_test::seed_purchase_order(ctx, &fixture, "parallel-review")?;
    let make_role = || {
        seed_role(
            ctx,
            org,
            vec![
                "workflow_task:write",
                "workflow_task:complete",
                "purchase_order:read",
            ],
        )
    };
    let first = make_role();
    let second = make_role();
    let escalation = make_role();
    let one = seed_member(ctx, &fixture, first, None);
    let two = seed_member(ctx, &fixture, second, None);
    let lead = seed_member(ctx, &fixture, escalation, None);
    let params = SaveWorkflowDesignParams {
        name: "Parallel checks".into(),
        workflow_key: "parallel_checks".into(),
        model: "purchase_order".into(),
        design: WorkflowDesign {
            steps: vec![
                WorkflowDesignStep {
                    key: "checks".into(),
                    name: "Review order".into(),
                    kind: DesignStepKind::Task,
                    role_id: first,
                    parallel_role_ids: vec![second],
                    escalate_after_minutes: 60,
                    escalation_role_id: escalation,
                    ..Default::default()
                },
                WorkflowDesignStep {
                    key: "after".into(),
                    name: "Follow up".into(),
                    kind: DesignStepKind::Task,
                    role_id: first,
                    ..Default::default()
                },
            ],
            ..Default::default()
        },
    };
    save_workflow_design(ctx, org, company, None, 0, params.clone())?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_org()
        .filter(&org)
        .find(|v| v.name == params.name)
        .ok_or("parallel draft missing")?;
    publish_workflow_version(ctx, org, version.id, 1)?;
    let start = StartWorkflowParams {
        company_id: company,
        workflow_id: version.workflow_id,
        workflow_version_id: version.id,
        subject_model: "purchase_order".into(),
        subject_id: order,
        subject_revision_hash: canonical_condition_snapshot_hash(&ConditionSnapshot {
            subject_model: "purchase_order".into(),
            subject_id: order,
            subject_revision_hash: String::new(),
            fields: vec![],
        })
        .map_err(|e| e.to_string())?,
        singleton_trigger_key: None,
        idempotency_key: "start-parallel".into(),
        correlation_id: "parallel-review".into(),
        causation_id: None,
    };
    start_workflow(ctx, org, start.clone())?;
    start_workflow(ctx, org, start)?;
    let instances = || {
        ctx.db
            .workflow_instance()
            .instance_by_version()
            .filter(&version.id)
    };
    let instance = || instances().next().ok_or("missing parallel instance");
    let id = instance()?.id;
    let tasks = || {
        ctx.db
            .workflow_human_task()
            .human_task_by_instance()
            .filter(&id)
    };
    let timers = || {
        ctx.db
            .workflow_timer()
            .workflow_timer_by_instance()
            .filter(&id)
    };
    if instances().count() != 1
        || instance()?.active_token_count != 2
        || tasks().count() != 2
        || timers().count() != 2
        || timers().any(|t| {
            t.status != WorkflowTimerStatus::Pending
                || t.due_at.to_micros_since_unix_epoch()
                    - ctx.timestamp.to_micros_since_unix_epoch()
                    != 3_600_000_000
        })
    {
        return Err(
            "start must create exactly two independent tasks and elapsed-hour timers".into(),
        );
    }
    let task_for = |role| {
        tasks()
            .find(|t| t.candidate_role_ids == [role])
            .ok_or("missing role task")
    };
    let a = task_for(first)?;
    let b = task_for(second)?;
    let complete = |task: &WorkflowHumanTask, actor| {
        decide_workflow_human_task_for_actor(
            ctx,
            org,
            actor,
            DecideWorkflowHumanTaskParams {
                company_id: company,
                task_id: task.id,
                expected_task_revision: task.revision,
                expected_instance_revision: instance()?.revision,
                decision: WorkflowHumanTaskDecision::Complete,
                acting_for: None,
                comment: None,
                idempotency_key: format!("parallel-complete-{}-{}", task.id, task.revision),
                correlation_id: "parallel-review".into(),
                causation_id: None,
            },
        )
    };
    if complete(&b, lead).is_ok() {
        return Err("escalation role was authorized before the deadline".into());
    }
    complete(&a, one)?;
    if !ctx
        .db
        .workflow_decision_event()
        .workflow_event_by_instance()
        .filter(&id)
        .any(|e| {
            e.command_kind == WorkflowCommandKind::HumanDecision
                && e.token_id == Some(a.token_id)
                && e.result_token_id.is_none()
                && e.next_token_state == Some(WorkflowTokenState::Consumed)
        })
    {
        return Err("interim join arrival must record the human decision".into());
    }
    if instance()?.active_token_count != 1
        || tasks().count() != 2
        || !timers().any(|t| t.token_id == a.token_id && t.status == WorkflowTimerStatus::Cancelled)
    {
        return Err("first completion must cancel only its own timer and wait at the join".into());
    }
    let claimed = claim_workflow_human_task_for_actor(
        ctx,
        org,
        two,
        ClaimWorkflowHumanTaskParams {
            company_id: company,
            task_id: b.id,
            expected_revision: b.revision,
            acting_for: None,
            idempotency_key: "parallel-claim".into(),
            correlation_id: "parallel-review".into(),
        },
    )?;
    let timer = timers()
        .find(|t| t.token_id == b.token_id && t.status == WorkflowTimerStatus::Pending)
        .ok_or("missing sibling escalation")?;
    let fire = FireWorkflowTimerParams {
        company_id: company,
        timer_id: timer.id,
        expected_timer_revision: timer.revision,
        expected_instance_revision: instance()?.revision,
        idempotency_key: "parallel-escalate".into(),
        correlation_id: "parallel-review".into(),
        causation_id: None,
    };
    if fire_workflow_timer(ctx, org, fire.clone()).is_ok() {
        return Err("escalation fired before its deadline".into());
    }
    ctx.db.workflow_timer().id().update(WorkflowTimer {
        due_at: ctx.timestamp,
        ..timer
    });
    fire_workflow_timer(ctx, org, fire.clone())?;
    fire_workflow_timer(ctx, org, fire)?;
    let escalated = ctx
        .db
        .workflow_human_task()
        .id()
        .find(&b.id)
        .ok_or("missing escalated task")?;
    if escalated.revision != claimed.revision + 1
        || escalated.status != WorkflowHumanTaskStatus::Open
        || escalated.claimed_by.is_some()
        || !escalated.candidate_role_ids.contains(&second)
        || !escalated.candidate_role_ids.contains(&escalation)
        || instance()?.active_token_count != 1
        || tasks().count() != 2
    {
        return Err(
            "escalation must release the claim once, preserving the original task and join".into(),
        );
    }
    complete(&escalated, lead)?;
    let follow_up = tasks()
        .find(|t| t.node_key == "after")
        .ok_or("join did not advance")?;
    if tasks().count() != 3 || instance()?.active_token_count != 1 {
        return Err("the join must open exactly one follow-up task".into());
    }
    complete(&follow_up, one)?;
    if instance()?.state != WorkflowInstanceState::Completed
        || timers().any(|t| t.status == WorkflowTimerStatus::Pending)
    {
        return Err("parallel workflow must finish without pending timers".into());
    }
    Ok(())
}
