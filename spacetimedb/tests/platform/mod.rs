//! Platform module smoke tests — helpdesk, HR, manufacturing, documents, workflow, subscriptions.
mod country_pack_test;
mod document_folders_test;
mod document_templates_test;
mod knowledge_guides_test;
mod platform_smoke;
pub(crate) mod record_creation_test;
mod cross_tenant_record_test;
mod tenant_isolation_test;

use spacetimedb::ReducerContext;

#[spacetimedb::reducer]
pub fn run_all_platform_tests(ctx: &ReducerContext) -> Result<(), String> {
    run_helpdesk_ticket_test(ctx)?;
    run_hr_leave_type_test(ctx)?;
    run_manufacturing_workcenter_test(ctx)?;
    run_documents_folder_test(ctx)?;
    run_documents_wave_a_tests(ctx)?;
    run_documents_wave_b_tests(ctx)?;
    run_documents_wave_c_tests(ctx)?;
    run_documents_wave_d_tests(ctx)?;
    run_documents_wave_e_tests(ctx)?;
    run_knowledge_guide_tests(ctx)?;
    run_workflow_definition_test(ctx)?;
    run_subscription_plan_test(ctx)?;
    run_forms_custom_field_test(ctx)?;
    run_forms_custom_field_record_existence_test(ctx)?;
    run_forms_custom_field_invalid_model_test(ctx)?;
    run_configured_record_creation_tests(ctx)?;
    run_tenant_isolation_tests(ctx)?;
    run_country_pack_test(ctx)?;
    log::info!("✅ run_all_platform_tests complete");
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_helpdesk_ticket_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_helpdesk_ticket_create(ctx).map_err(|e| format!("helpdesk: {e}"))?;
    platform_smoke::test_helpdesk_rejects_foreign_team(ctx)
        .map_err(|e| format!("helpdesk foreign team: {e}"))?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_hr_leave_type_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_hr_leave_type_create(ctx).map_err(|e| format!("hr: {e}"))
}

#[spacetimedb::reducer]
pub fn run_manufacturing_workcenter_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_manufacturing_workcenter_create(ctx)
        .map_err(|e| format!("manufacturing: {e}"))
}

#[spacetimedb::reducer]
pub fn run_documents_folder_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_folder_create(ctx).map_err(|e| format!("documents: {e}"))
}

#[spacetimedb::reducer]
pub fn run_documents_wave_a_tests(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_create_rejects_empty_blob(ctx)
        .map_err(|e| format!("documents empty blob: {e}"))?;
    platform_smoke::test_documents_create_and_lock(ctx)
        .map_err(|e| format!("documents create/lock: {e}"))?;
    platform_smoke::test_documents_submission_receipt_replay(ctx)
        .map_err(|e| format!("documents submission receipt: {e}"))?;
    platform_smoke::test_documents_folder_acl_blocks_write(ctx)
        .map_err(|e| format!("documents ACL: {e}"))?;
    platform_smoke::test_documents_company_isolation(ctx)
        .map_err(|e| format!("documents isolation: {e}"))?;
    document_templates_test::test_document_template_lifecycle(ctx)
        .map_err(|e| format!("document template lifecycle: {e}"))?;
    document_templates_test::test_document_template_rejections(ctx)
        .map_err(|e| format!("document template rejections: {e}"))?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_documents_wave_b_tests(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_wave_b_restore_and_folder_ops(ctx)
        .map_err(|e| format!("documents wave b: {e}"))?;
    document_folders_test::test_folder_tree_move_trash_restore(ctx)
        .map_err(|e| format!("document folder lifecycle: {e}"))?;
    document_folders_test::test_folder_scope_acl_and_collision(ctx)
        .map_err(|e| format!("document folder scope: {e}"))?;
    document_folders_test::test_historical_document_version_retry(ctx)
        .map_err(|e| format!("document version recovery: {e}"))?;
    document_folders_test::test_folder_trash_records_complete_evidence_outcome(ctx)
        .map_err(|e| format!("document folder evidence outcome: {e}"))
}

#[spacetimedb::reducer]
pub fn run_documents_wave_c_tests(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_wave_c_index_retention_fiscal(ctx)
        .map_err(|e| format!("documents wave c: {e}"))
}

#[spacetimedb::reducer]
pub fn run_documents_wave_d_tests(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_wave_d_hold_ocr_drive_esign_presence(ctx)
        .map_err(|e| format!("documents wave d: {e}"))
}

#[spacetimedb::reducer]
pub fn run_documents_wave_e_tests(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_documents_folder_fk_rejects_cross_org(ctx)
        .map_err(|e| format!("documents folder fk cross-org: {e}"))?;
    platform_smoke::test_documents_upload_rejects_oversized_and_disallowed_mimetype(ctx)
        .map_err(|e| format!("documents upload limits: {e}"))?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn run_workflow_definition_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_workflow_definition_create(ctx).map_err(|e| format!("workflow: {e}"))
}

#[spacetimedb::reducer]
pub fn run_subscription_plan_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_subscription_plan_create(ctx).map_err(|e| format!("subscriptions: {e}"))
}

#[spacetimedb::reducer]
pub fn run_forms_custom_field_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_forms_custom_field_eav(ctx).map_err(|e| format!("forms: {e}"))
}

#[spacetimedb::reducer]
pub fn run_forms_custom_field_record_existence_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_forms_custom_field_record_existence(ctx)
        .map_err(|e| format!("forms_record_existence: {e}"))
}

#[spacetimedb::reducer]
pub fn run_forms_custom_field_invalid_model_test(ctx: &ReducerContext) -> Result<(), String> {
    platform_smoke::test_forms_custom_field_rejects_invalid_model(ctx)
        .map_err(|e| format!("forms_invalid_model: {e}"))
}

#[spacetimedb::reducer]
pub fn run_tenant_isolation_tests(ctx: &ReducerContext) -> Result<(), String> {
    tenant_isolation_test::test_cross_tenant_company_scope_blocked(ctx)
        .map_err(|e| format!("cross_tenant_scope: {e}"))?;
    tenant_isolation_test::test_adversarial_tenant_command_matrix(ctx)
        .map_err(|e| format!("adversarial_command_matrix: {e}"))?;
    cross_tenant_record_test::test_foreign_record_ids_are_rejected(ctx)
        .map_err(|e| format!("foreign_record_ids: {e}"))?;
    tenant_isolation_test::test_audit_log_append_only(ctx)
        .map_err(|e| format!("audit_append_only: {e}"))?;
    tenant_isolation_test::test_platform_bindings_and_reference_isolation(ctx)
        .map_err(|e| format!("platform_bindings_isolation: {e}"))
}

#[spacetimedb::reducer]
pub fn run_country_pack_test(ctx: &ReducerContext) -> Result<(), String> {
    country_pack_test::test_country_pack_activation(ctx)
        .map_err(|e| format!("country_pack: {e}"))?;
    country_pack_test::test_document_pack_lookup_requires_accepted_effective_pin(ctx)
        .map_err(|e| format!("document pack resolution: {e}"))?;
    country_pack_test::test_document_fiscal_archive_requires_declared_kind(ctx)
        .map_err(|e| format!("document fiscal archive: {e}"))?;
    country_pack_test::test_fiscal_document_versions_revalidate_pack_and_mime(ctx)
        .map_err(|e| format!("fiscal document versions: {e}"))?;
    country_pack_test::test_fiscal_document_restore_revalidates_pack_without_writes(ctx)
        .map_err(|e| format!("fiscal document restore: {e}"))
}

#[spacetimedb::reducer]
pub fn run_knowledge_guide_tests(ctx: &ReducerContext) -> Result<(), String> {
    knowledge_guides_test::lifecycle(ctx)
}

#[spacetimedb::reducer]
pub fn run_configured_record_creation_tests(ctx: &ReducerContext) -> Result<(), String> {
    record_creation_test::selected_company_lead_lifecycle(ctx)?;
    record_creation_test::contact_lifecycle(ctx)?;
    record_creation_test::quotation_lifecycle(ctx)?;
    record_creation_test::purchase_order_lifecycle(ctx)
}
