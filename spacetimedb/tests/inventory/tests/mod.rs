//! Inventory domain test suite — invoke via `run_all_inventory_tests` reducer.
pub mod gap_fixes_test;
pub mod inventory_adjustments_tests;
pub mod product_category_tests;
pub mod product_update_test;
pub mod relational_integrity_test;
mod reviewed_stock_tests;
pub mod stock_correction_tests;
pub mod stock_picking_quant_test;
pub mod stock_test;
mod warehouse_sync_test;

use spacetimedb::ReducerContext;

/// Run all inventory domain tests. Call from SpacetimeDB client or CLI:
/// `spacetime call <db> run_all_inventory_tests`
#[spacetimedb::reducer]
pub fn run_all_inventory_tests(ctx: &ReducerContext) -> Result<(), String> {
    run_inventory_product_category_test(ctx)?;
    run_inventory_product_update_test(ctx)?;
    run_inventory_stock_inventory_test(ctx)?;
    run_inventory_adjustment_test(ctx)?;
    run_inventory_stock_quant_test(ctx)?;
    run_inventory_receipt_quant_test(ctx)?;
    run_inventory_delivery_quant_test(ctx)?;
    run_inventory_company_isolation_test(ctx)?;
    run_inventory_atp_fail_closed_test(ctx)?;
    run_inventory_lot_reserve_test(ctx)?;
    run_inventory_serial_reserve_test(ctx)?;
    run_inventory_lot_validate_test(ctx)?;
    run_inventory_expired_lot_test(ctx)?;
    run_inventory_fefo_test(ctx)?;
    run_inventory_lot_move_test(ctx)?;
    run_inventory_serial_id_validate_test(ctx)?;
    run_inventory_replenishment_demand_test(ctx)?;
    run_inventory_qc_quarantine_test(ctx)?;
    run_inventory_wave_release_test(ctx)?;
    run_inventory_uom_conversion_test(ctx)?;
    run_inventory_close_lock_test(ctx)?;
    run_inventory_3pl_asn_test(ctx)?;
    run_inventory_cartonization_test(ctx)?;
    run_inventory_consignment_atp_test(ctx)?;
    run_inventory_cross_dock_test(ctx)?;
    run_inventory_warehouse_qc_location_test(ctx)?;
    run_inventory_directed_putaway_test(ctx)?;
    run_inventory_close_valuation_test(ctx)?;
    run_inventory_packing_workflow_test(ctx)?;
    run_inventory_exception_queues_test(ctx)?;
    run_inventory_receipt_average_costing_test(ctx)?;
    run_inventory_receipt_fifo_layers_test(ctx)?;
    run_inventory_warehouse_sync_test(ctx)?;
    run_inventory_multi_wh_promise_atp_test(ctx)?;
    run_inventory_server_owns_state_test(ctx)?;
    run_inventory_adjustment_company_derived_test(ctx)?;
    run_inventory_adjustment_process_idempotency_test(ctx)?;
    run_inventory_close_reopen_blocked_gl_test(ctx)?;
    run_inventory_replenishment_rule_not_found_test(ctx)?;
    run_inventory_integration_applied_guard_test(ctx)?;
    run_inventory_close_no_gl_on_create_test(ctx)?;
    run_inventory_adjustment_requires_valid_reason_test(ctx)?;
    run_inventory_replenishment_relation_negative_matrix_test(ctx)?;
    run_inventory_adjustment_reason_negative_matrix_test(ctx)?;
    run_inventory_adjustment_product_negative_matrix_test(ctx)?;
    run_inventory_integration_result_fk_relations_test(ctx)?;
    log::info!("✅ run_all_inventory_tests complete");
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_inventory_product_category_test(ctx: &ReducerContext) -> Result<(), String> {
    product_category_tests::test_product_category_lifecycle(ctx)
        .map_err(|e| format!("product_category: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_product_update_test(ctx: &ReducerContext) -> Result<(), String> {
    product_update_test::test_product_update_and_delete(ctx)
        .map_err(|e| format!("product_update: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_stock_inventory_test(ctx: &ReducerContext) -> Result<(), String> {
    inventory_adjustments_tests::test_stock_inventory_create(ctx)
        .map_err(|e| format!("stock_inventory: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_test(ctx: &ReducerContext) -> Result<(), String> {
    inventory_adjustments_tests::test_inventory_adjustment_create(ctx)
        .map_err(|e| format!("inventory_adjustment: {e}"))?;
    stock_correction_tests::test_stock_correction_regressions(ctx)
        .map_err(|e| format!("stock_correction: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_stock_quant_test(ctx: &ReducerContext) -> Result<(), String> {
    stock_test::test_stock_quant_create(ctx).map_err(|e| format!("stock_quant: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_receipt_quant_test(ctx: &ReducerContext) -> Result<(), String> {
    stock_picking_quant_test::test_receipt_increases_quant(ctx)
        .map_err(|e| format!("receipt_quant: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_delivery_quant_test(ctx: &ReducerContext) -> Result<(), String> {
    stock_picking_quant_test::test_delivery_decreases_reserved_or_moves_quant(ctx)
        .map_err(|e| format!("delivery_quant: {e}"))?;
    stock_picking_quant_test::test_picking_unreserve_and_update(ctx)
        .map_err(|e| format!("picking_unreserve: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_company_isolation_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_company_isolation_on_reserve(ctx)
        .map_err(|e| format!("company_isolation: {e}"))?;
    gap_fixes_test::test_company_stock_location_scope(ctx)
        .map_err(|e| format!("company_stock_location_scope: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_atp_fail_closed_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_atp_fail_closed_on_over_reserve(ctx)
        .map_err(|e| format!("atp_fail_closed: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_lot_reserve_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_lot_required_on_reserve(ctx).map_err(|e| format!("lot_reserve: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_serial_reserve_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_serial_required_on_reserve(ctx).map_err(|e| format!("serial_reserve: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_lot_validate_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_lot_required_on_validate(ctx).map_err(|e| format!("lot_validate: {e}"))?;
    gap_fixes_test::test_inbound_validate_stamps_lot_id(ctx)
        .map_err(|e| format!("inbound_lot_stamp: {e}"))?;
    gap_fixes_test::test_outbound_transfer_keeps_lot_id(ctx)
        .map_err(|e| format!("outbound_lot_keep: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_expired_lot_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_expired_lot_blocked_on_reserve(ctx)
        .map_err(|e| format!("expired_lot: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_fefo_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_fefo_prefers_earlier_expiry(ctx).map_err(|e| format!("fefo: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_lot_move_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_lot_tracked_quant_move(ctx).map_err(|e| format!("lot_move: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_serial_id_validate_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_serial_id_on_validate(ctx).map_err(|e| format!("serial_id_validate: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_replenishment_demand_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_replenishment_creates_draft_po(ctx)
        .map_err(|e| format!("replenishment_demand: {e}"))?;
    gap_fixes_test::test_replenishment_scheduled_run_reschedules(ctx)
        .map_err(|e| format!("replenishment_scheduled_run: {e}"))?;
    reviewed_stock_tests::reviewed_drafts(ctx).map_err(|e| format!("reviewed_stock: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_qc_quarantine_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_quality_fail_quarantines_from_atp(ctx)
        .map_err(|e| format!("qc_quarantine: {e}"))?;
    gap_fixes_test::test_quality_fail_ambiguous_source_rejected(ctx)
        .map_err(|e| format!("qc_ambiguous_source: {e}"))?;
    gap_fixes_test::test_quality_fail_ambiguous_destination_rejected(ctx)
        .map_err(|e| format!("qc_ambiguous_destination: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_wave_release_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_wave_release_orchestrates_tasks(ctx)
        .map_err(|e| format!("wave_release: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_uom_conversion_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_uom_conversion_on_move_and_reserve(ctx)
        .map_err(|e| format!("uom_conversion: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_close_lock_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_inventory_close_locks_stock(ctx)
        .map_err(|e| format!("inventory_close: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_3pl_asn_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_3pl_asn_inbound_posts_stock(ctx).map_err(|e| format!("3pl_asn: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_cartonization_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_cartonization_packs_moves(ctx).map_err(|e| format!("cartonization: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_consignment_atp_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_consignment_excluded_from_atp(ctx)
        .map_err(|e| format!("consignment_atp: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_cross_dock_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_cross_dock_creates_outbound(ctx).map_err(|e| format!("cross_dock: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_warehouse_qc_location_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_update_warehouse_qc_location(ctx)
        .map_err(|e| format!("warehouse_qc_location: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_directed_putaway_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_directed_putaway_moves_stock(ctx)
        .map_err(|e| format!("directed_putaway: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_close_valuation_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_inventory_close_posts_valuation_journal(ctx)
        .map_err(|e| format!("inventory_close_valuation: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_packing_workflow_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_packing_workflow(ctx).map_err(|e| format!("packing_workflow: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_exception_queues_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_inventory_exception_queues(ctx)
        .map_err(|e| format!("exception_queues: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_receipt_average_costing_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_receipt_average_costing(ctx)
        .map_err(|e| format!("receipt_average_costing: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_receipt_fifo_layers_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_receipt_fifo_layers(ctx).map_err(|e| format!("receipt_fifo_layers: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_warehouse_sync_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_warehouse_sync_intent(ctx).map_err(|e| format!("warehouse_sync: {e}"))?;
    warehouse_sync_test::test_warehouse_guards(ctx).map_err(|e| format!("warehouse_guards: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_multi_wh_promise_atp_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_multi_wh_promise_atp(ctx).map_err(|e| format!("multi_wh_promise_atp: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_server_owns_state_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_stock_inventory_server_owns_state(ctx)
        .map_err(|e| format!("server_owns_state: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_company_derived_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_adjustment_company_derived(ctx)
        .map_err(|e| format!("adjustment_company_derived: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_process_idempotency_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    gap_fixes_test::test_adjustment_process_idempotency(ctx)
        .map_err(|e| format!("adjustment_process_idempotency: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_close_reopen_blocked_gl_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_inventory_close_reopen_blocked_with_gl_move(ctx)
        .map_err(|e| format!("close_reopen_blocked_gl: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_replenishment_rule_not_found_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_replenishment_rule_not_found(ctx)
        .map_err(|e| format!("replenishment_rule_not_found: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_integration_applied_guard_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_integration_applied_guard(ctx)
        .map_err(|e| format!("integration_applied_guard: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_close_no_gl_on_create_test(ctx: &ReducerContext) -> Result<(), String> {
    gap_fixes_test::test_inventory_close_no_gl_on_create(ctx)
        .map_err(|e| format!("close_no_gl_on_create: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_requires_valid_reason_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    gap_fixes_test::test_adjustment_requires_valid_reason_id(ctx)
        .map_err(|e| format!("adjustment_requires_valid_reason: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_replenishment_relation_negative_matrix_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    relational_integrity_test::test_replenishment_relation_negative_matrix(ctx)
        .map_err(|e| format!("replenishment_relation_negative_matrix: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_reason_negative_matrix_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    relational_integrity_test::test_adjustment_reason_negative_matrix(ctx)
        .map_err(|e| format!("adjustment_reason_negative_matrix: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_adjustment_product_negative_matrix_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    relational_integrity_test::test_adjustment_product_negative_matrix(ctx)
        .map_err(|e| format!("adjustment_product_negative_matrix: {e}"))
}

#[spacetimedb::reducer]
pub fn run_inventory_integration_result_fk_relations_test(
    ctx: &ReducerContext,
) -> Result<(), String> {
    gap_fixes_test::test_integration_result_fk_relations(ctx)
        .map_err(|e| format!("integration_result_fk_relations: {e}"))
}
