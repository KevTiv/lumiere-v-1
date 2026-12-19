//! Analytics domain test suite — invoke via `run_all_analytics_tests` reducer.
pub mod relational_integrity_test;

use spacetimedb::ReducerContext;

#[spacetimedb::reducer]
pub fn run_analytics_dashboard_company_scope_test(ctx: &ReducerContext) -> Result<(), String> {
    relational_integrity_test::test_dashboard_company_scope(ctx)
        .map_err(|e| format!("dashboard_company_scope: {e}"))
}

#[spacetimedb::reducer]
pub fn run_analytics_cross_company_widget_add_test(ctx: &ReducerContext) -> Result<(), String> {
    relational_integrity_test::test_cross_company_widget_add_rejected(ctx)
        .map_err(|e| format!("cross_company_widget_add: {e}"))
}

#[spacetimedb::reducer]
pub fn run_analytics_dashboard_widget_idempotency_test(ctx: &ReducerContext) -> Result<(), String> {
    relational_integrity_test::test_dashboard_widget_create_request_is_idempotent(ctx)
        .map_err(|e| format!("dashboard_widget_idempotency: {e}"))
}

pub fn run_analytics_record_report_run_test(ctx: &ReducerContext) -> Result<(), String> {
    relational_integrity_test::test_record_report_run_is_exact_and_replay_safe(ctx)
        .map_err(|e| format!("record_report_run: {e}"))
}

pub fn run_analytics_widget_definition_validation_test(ctx: &ReducerContext) -> Result<(), String> {
    relational_integrity_test::test_dashboard_widget_definition_validated_at_write(ctx)
        .map_err(|e| format!("widget_definition_validation: {e}"))
}

#[spacetimedb::reducer]
pub fn run_all_analytics_tests(ctx: &ReducerContext) -> Result<(), String> {
    run_analytics_dashboard_company_scope_test(ctx)?;
    run_analytics_cross_company_widget_add_test(ctx)?;
    run_analytics_dashboard_widget_idempotency_test(ctx)?;
    run_analytics_widget_definition_validation_test(ctx)?;
    relational_integrity_test::test_generated_owner_report_records_ordered_commit(ctx)
        .map_err(|e| format!("generated_owner_report_ordered_commit: {e}"))?;
    run_analytics_record_report_run_test(ctx)?;
    relational_integrity_test::test_owner_schedule_company_scope(ctx)
        .map_err(|e| format!("owner_schedule_company_scope: {e}"))?;
    log::info!("✅ run_all_analytics_tests complete");
    Ok(())
}
