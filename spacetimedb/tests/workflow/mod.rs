//! Workflow foundation reducer tests.

mod action_registry_test;
mod authorization_test;
mod branches_test;
mod calendar_test;
mod cancellation_repair_test;
mod definitions_test;
mod delivery_test;
mod designer_test;
mod evaluator_simulation_test;
mod human_tasks_test;
mod migration_test;
mod parallel_test;
mod payment_review_test;
mod record_event_test;
mod recovery_test;
mod runtime_test;
mod sales_event_test;
mod schedule_test;
mod subject_snapshot_test;
mod task_mutation_authorization_test;

use spacetimedb::ReducerContext;

#[spacetimedb::reducer]
pub fn run_all_workflow_foundation_tests(ctx: &ReducerContext) -> Result<(), String> {
    definitions_test::test_workflow_definitions(ctx)?;
    designer_test::test_scheduled_design(ctx)?;
    designer_test::test_purchase_gate(ctx)?;
    parallel_test::test_parallel_escalation(ctx)?;
    schedule_test::test_overdue_receivables_schedule(ctx)?;
    sales_event_test::test_sales_event(ctx)?;
    record_event_test::test_record_events(ctx)?;
    calendar_test::test_foundation_asset_covers_pilot_markets()?;
    calendar_test::test_dst_gap_overlap_and_quarter_hour_zone()?;
    calendar_test::test_deadline_uses_observed_and_local_overlays()?;
    calendar_test::test_foundation_activation_is_idempotent(ctx)?;
    calendar_test::test_recompute_deadline_rewrites_due_at_evidence()?;
    log::info!("workflow foundation tests complete");
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_workflow_authorization_tests(ctx: &ReducerContext) -> Result<(), String> {
    authorization_test::test_workflow_authorization(ctx)?;
    task_mutation_authorization_test::test_task_mutation_authorization(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_evaluator_simulation_tests(ctx: &ReducerContext) -> Result<(), String> {
    evaluator_simulation_test::test_workflow_evaluator_and_simulation(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_runtime_tests(ctx: &ReducerContext) -> Result<(), String> {
    runtime_test::test_workflow_runtime(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_delivery_tests(ctx: &ReducerContext) -> Result<(), String> {
    delivery_test::test_workflow_delivery(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_action_registry_tests(ctx: &ReducerContext) -> Result<(), String> {
    action_registry_test::test_guarded_action_registry(ctx)?;
    recovery_test::test_workflow_recovery(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_human_task_tests(ctx: &ReducerContext) -> Result<(), String> {
    human_tasks_test::test_workflow_human_tasks(ctx)?;
    payment_review_test::joint_payment_review(ctx)
        .map_err(|error| format!("joint payment review: {error}"))?;
    cancellation_repair_test::test_cancelled_workflow_task_repair(ctx)?;
    task_mutation_authorization_test::test_task_mutation_authorization(ctx)?;
    recovery_test::test_workflow_recovery(ctx)
}

#[spacetimedb::reducer]
pub fn run_all_workflow_human_effect_tests(ctx: &ReducerContext) -> Result<(), String> {
    human_tasks_test::test_workflow_human_tasks(ctx)?;
    payment_review_test::joint_payment_review(ctx)
        .map_err(|error| format!("joint payment review: {error}"))?;
    cancellation_repair_test::test_cancelled_workflow_task_repair(ctx)?;
    task_mutation_authorization_test::test_task_mutation_authorization(ctx)?;
    recovery_test::test_workflow_recovery(ctx)?;
    action_registry_test::test_guarded_action_registry(ctx)?;
    delivery_test::test_workflow_delivery(ctx)?;
    log::info!("workflow human and durable effect tests complete");
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_workflow_migration_tests(ctx: &ReducerContext) -> Result<(), String> {
    migration_test::test_workflow_migration(ctx)
}

#[spacetimedb::reducer]
pub fn run_workflow_subject_snapshot_tests(ctx: &ReducerContext) -> Result<(), String> {
    subject_snapshot_test::test_workflow_subject_snapshots(ctx)
}

#[spacetimedb::reducer]
pub fn run_all_workflow_deterministic_core_tests(ctx: &ReducerContext) -> Result<(), String> {
    evaluator_simulation_test::test_workflow_evaluator_and_simulation(ctx)?;
    runtime_test::test_workflow_runtime(ctx)?;
    authorization_test::test_workflow_authorization(ctx)?;
    branches_test::test_workflow_branches(ctx)?;
    migration_test::test_workflow_migration(ctx)?;
    subject_snapshot_test::test_workflow_subject_snapshots(ctx)?;
    log::info!("workflow deterministic core tests complete");
    Ok(())
}
