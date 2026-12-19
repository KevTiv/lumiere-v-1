use spacetimedb::{Identity, ReducerContext, Table};

use crate::accounting::chart_of_accounts::{
    account_journal, create_account_journal, CreateAccountJournalParams,
};
use crate::ai::evidence_source::ai_evidence_passage;
use crate::ai::intelligence::{
    ai_document_processing_job, approve_document_processing_job, complete_document_processing_job,
    create_document_processing_job, CompleteDocumentProcessingJobParams,
    CreateDocumentProcessingJobParams,
};
use crate::core::country_pack::{
    country_pack_definition, set_company_country_pack, SetCompanyCountryPackParams,
};
use crate::documents::documents::{
    add_document_version, create_document, create_document_folder, delete_document,
    delete_document_folder, doc_folder, document, document_version, lock_document,
    restore_document, unlock_document, update_document, update_document_folder,
    AddDocumentVersionParams, CreateDocumentFolderParams, CreateDocumentParams, Document,
    DocumentFolder, UpdateDocumentFolderParams, UpdateDocumentParams,
};
use crate::documents::drive_sync::{
    document_external_ref, set_google_drive_conflict_policy, sync_external_file_to_document,
    SetDriveConflictPolicyParams, SyncExternalFileToDocumentParams,
};
use crate::documents::esign::{
    complete_document_signature_request, create_document_signature_request,
    document_signature_request, CompleteDocumentSignatureRequestParams,
    CreateDocumentSignatureRequestParams,
};
use crate::documents::legal_hold::{
    apply_document_legal_hold, document_legal_hold, release_document_legal_hold,
    ApplyDocumentLegalHoldParams, ReleaseDocumentLegalHoldParams,
};
use crate::documents::pack_locale::{
    document_search_analyzer_for_company, document_search_language_for_company,
};
use crate::documents::presence::{
    clear_document_presence, document_presence, update_document_presence,
};
use crate::documents::regional::{
    purge_expired_documents, purge_reviewed_expired_documents, set_document_retention,
    SetDocumentRetentionParams,
};
use crate::helpdesk::tickets::{
    create_helpdesk_stage, create_helpdesk_team, create_ticket, helpdesk_stage, helpdesk_team,
    helpdesk_ticket, update_ticket, CreateHelpdeskStageParams, CreateHelpdeskTeamParams,
    CreateTicketParams, UpdateTicketParams,
};
use crate::hr::leaves::{
    create_leave_type, hr_leave_type, update_leave_type, CreateLeaveTypeParams,
    UpdateLeaveTypeParams,
};
use crate::integrations::google_drive::{
    create_google_drive_connection, google_drive_connection, DriveConflictPolicy, SyncDirection,
};
use crate::manufacturing::work_centers::{
    create_workcenter, mrp_workcenter, CreateWorkcenterParams,
};
use crate::subscriptions::reducers::{create_subscription_plan, CreateSubscriptionPlanParams};
use crate::subscriptions::tables::subscription_plan;
use crate::test_harness::{chart_keys, ensure_test_superuser, OrgFixture};
use crate::types::{JournalType, TicketPriority};
use crate::workflow::definitions::{
    create_workflow, workflow, workflow_version, CreateWorkflowParams, WorkflowTrigger,
    WorkflowVersionStatus,
};

fn seed_helpdesk_team_and_stage(
    ctx: &ReducerContext,
    org_id: u64,
    team_name: &str,
    stage_name: &str,
) -> Result<(u64, u64), String> {
    create_helpdesk_team(
        ctx,
        org_id,
        CreateHelpdeskTeamParams {
            name: team_name.to_string(),
            description: Some("Domain test team".to_string()),
            is_active: true,
        },
    )?;

    let team_id = ctx
        .db
        .helpdesk_team()
        .iter()
        .find(|t| t.organization_id == org_id && t.name == team_name)
        .map(|t| t.id)
        .ok_or("Helpdesk team not found")?;

    create_helpdesk_stage(
        ctx,
        org_id,
        CreateHelpdeskStageParams {
            name: stage_name.to_string(),
            team_id: Some(team_id),
            sequence: 1,
            is_closed: false,
            description: None,
            template: None,
        },
    )?;

    let stage_id = ctx
        .db
        .helpdesk_stage()
        .iter()
        .find(|s| s.organization_id == org_id && s.name == stage_name && s.team_id == Some(team_id))
        .map(|s| s.id)
        .ok_or("Helpdesk stage not found")?;

    Ok((team_id, stage_id))
}

pub fn test_helpdesk_ticket_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    let (team_id, stage_id) = seed_helpdesk_team_and_stage(ctx, org_id, "Harness Support", "New")?;

    create_ticket(
        ctx,
        org_id,
        CreateTicketParams {
            team_id,
            stage_id,
            name: "Harness ticket".to_string(),
            description: Some("Created by domain harness".to_string()),
            priority: TicketPriority::Normal,
            partner_id: Some(fixture.partner_id),
            partner_name: None,
            partner_email: None,
            sla_id: None,
            sla_deadline: None,
        },
    )?;

    let ticket = ctx
        .db
        .helpdesk_ticket()
        .iter()
        .find(|t| t.organization_id == org_id && t.name == "Harness ticket")
        .ok_or("Helpdesk ticket not found after create")?;

    if ticket.team_id != team_id {
        return Err("Ticket team_id mismatch".to_string());
    }

    create_helpdesk_stage(
        ctx,
        org_id,
        CreateHelpdeskStageParams {
            name: "In Progress".to_string(),
            team_id: Some(team_id),
            sequence: 2,
            is_closed: false,
            description: None,
            template: None,
        },
    )?;

    let in_progress_stage_id = ctx
        .db
        .helpdesk_stage()
        .iter()
        .find(|s| s.organization_id == org_id && s.name == "In Progress")
        .map(|s| s.id)
        .ok_or("In Progress stage not found")?;

    update_ticket(
        ctx,
        org_id,
        ticket.id,
        UpdateTicketParams {
            name: None,
            description: None,
            stage_id: Some(in_progress_stage_id),
            priority: Some(TicketPriority::High),
        },
    )?;

    let updated = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket.id)
        .ok_or("Helpdesk ticket not found after update")?;

    if updated.stage_id != in_progress_stage_id {
        return Err("Ticket stage_id not updated".to_string());
    }
    if updated.priority != TicketPriority::High {
        return Err("Ticket priority not updated".to_string());
    }

    Ok(())
}

/// Soft-FK: ticket create must reject a team from another organization.
pub fn test_helpdesk_rejects_foreign_team(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;

    let (foreign_team_id, foreign_stage_id) = seed_helpdesk_team_and_stage(
        ctx,
        fixture_b.organization_id,
        "Foreign Org Team",
        "Foreign Stage",
    )?;

    let err = create_ticket(
        ctx,
        fixture_a.organization_id,
        CreateTicketParams {
            team_id: foreign_team_id,
            stage_id: foreign_stage_id,
            name: "Cross-org ticket".to_string(),
            description: None,
            priority: TicketPriority::Normal,
            partner_id: None,
            partner_name: None,
            partner_email: None,
            sla_id: None,
            sla_deadline: None,
        },
    )
    .expect_err("foreign team must be rejected");

    if !err.contains("does not belong") && !err.contains("not found") {
        return Err(format!("unexpected foreign-team error: {err}"));
    }
    Ok(())
}

pub fn test_hr_leave_type_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    let company_id = fixture.company_id;

    create_leave_type(
        ctx,
        org_id,
        company_id,
        CreateLeaveTypeParams {
            name: "Harness Paid Leave".to_string(),
            allocation_type: "fixed".to_string(),
            max_leaves: 20.0,
            code: Some("HPL".to_string()),
            color: None,
            validity_start: None,
            validity_stop: None,
            is_active: true,
        },
    )?;

    let leave_type = ctx
        .db
        .hr_leave_type()
        .iter()
        .find(|t| t.organization_id == org_id && t.name == "Harness Paid Leave")
        .ok_or("Leave type not found after create")?;

    if leave_type.max_leaves != 20.0 {
        return Err(format!(
            "Expected max_leaves 20, got {}",
            leave_type.max_leaves
        ));
    }

    update_leave_type(
        ctx,
        org_id,
        company_id,
        leave_type.id,
        UpdateLeaveTypeParams {
            name: Some("Harness Updated Leave".to_string()),
            max_leaves: Some(25.0),
            is_active: None,
        },
    )?;

    let updated = ctx
        .db
        .hr_leave_type()
        .id()
        .find(&leave_type.id)
        .ok_or("Leave type not found after update")?;

    if updated.name != "Harness Updated Leave" {
        return Err(format!(
            "Expected name 'Harness Updated Leave', got '{}'",
            updated.name
        ));
    }
    if updated.max_leaves != 25.0 {
        return Err(format!(
            "Expected max_leaves 25, got {}",
            updated.max_leaves
        ));
    }

    Ok(())
}

pub fn test_manufacturing_workcenter_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    create_workcenter(
        ctx,
        org_id,
        CreateWorkcenterParams {
            company_id: Some(fixture.company_id),
            name: "Harness Assembly".to_string(),
            active: true,
            code: Some("WC-ASM".to_string()),
            working_state: "normal".to_string(),
            oee_target: 85.0,
            time_efficiency: 100.0,
            capacity: 1.0,
            capacity_ids: vec![],
            alternative_workcenter_ids: vec![],
            color: None,
            resource_calendar_id: None,
            tag_ids: vec![],
            default_capacity_parent_id: None,
            default_time_efficiency: 100.0,
            default_oee_target: 85.0,
            sequence: 1,
            metadata: Some(r#"{"test":"workcenter"}"#.to_string()),
        },
    )?;

    let wc = ctx
        .db
        .mrp_workcenter()
        .iter()
        .find(|w| w.organization_id == org_id && w.code == Some("WC-ASM".to_string()))
        .ok_or("Workcenter not found after create")?;

    if !wc.active {
        return Err("Expected active workcenter".to_string());
    }

    Ok(())
}

pub fn test_documents_folder_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Harness Docs".to_string(),
            description: Some("Domain test folder".to_string()),
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 1,
            storage_id: None,
            residency_region: None,
            metadata: Some(r#"{"test":"folder"}"#.to_string()),
        },
    )?;

    let folder = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Harness Docs")
        .ok_or("Document folder not found after create")?;

    if folder.sequence != 1 {
        return Err("Unexpected folder sequence".to_string());
    }

    Ok(())
}

pub fn test_documents_create_rejects_empty_blob(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let err = create_document(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Empty".to_string(),
            description: None,
            file_name: "empty.pdf".to_string(),
            file_size: 0,
            mimetype: "application/pdf".to_string(),
            url: String::new(),
            checksum: String::new(),
            folder_id: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or("expected empty blob registration to fail")?;
    if !err.contains("url is required") && !err.contains("file_size") && !err.contains("checksum") {
        return Err(format!("unexpected error: {err}"));
    }
    Ok(())
}

fn assert_writer_cannot_restore(
    ctx: &ReducerContext,
    org: u64,
    document_id: u64,
) -> Result<(), String> {
    use crate::core::permissions::{role, Role};
    use crate::core::users::{
        find_user_profile_for_organization, user_organization, user_profile, UserProfile,
    };

    let profile =
        find_user_profile_for_organization(ctx, ctx.sender(), org).ok_or("test profile missing")?;
    let membership = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .find(|row| row.organization_id == org && row.is_active)
        .ok_or("test membership missing")?;
    let original_role = ctx
        .db
        .role()
        .id()
        .find(&membership.role_id)
        .ok_or("test role missing")?;
    let was_superuser = profile.is_superuser;
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: false,
        ..profile
    });
    ctx.db.role().id().update(Role {
        permissions: vec!["document:read".into(), "document:write".into()],
        ..original_role.clone()
    });
    let denied = restore_document(ctx, org, document_id);
    ctx.db.role().id().update(original_role);
    let profile =
        find_user_profile_for_organization(ctx, ctx.sender(), org).ok_or("test profile lost")?;
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: was_superuser,
        ..profile
    });
    if !denied.is_err_and(|error| error.contains("admin on document"))
        || !ctx
            .db
            .document()
            .id()
            .find(&document_id)
            .is_some_and(|doc| doc.is_deleted)
    {
        return Err("restore must require document admin permission".into());
    }
    Ok(())
}

fn private_document_changes(
    ctx: &ReducerContext,
    doc: &Document,
    operation: &str,
) -> Result<Vec<serde_json::Value>, String> {
    use crate::core::audit::audit_log;
    use crate::core::business_changes::business_change;

    let changes = ctx
        .db
        .business_change()
        .business_change_by_organization()
        .filter(&doc.organization_id)
        .filter(|row| {
            row.record_id == doc.id
                && row.resource == "document"
                && row.operation == operation
                && Some(row.company_id) == doc.company_id
        })
        .collect::<Vec<_>>();
    let [change] = changes.as_slice() else {
        return Err(format!("expected a single document event for {operation}"));
    };
    let audit = ctx
        .db
        .audit_log()
        .id()
        .find(&change.audit_log_id)
        .ok_or("missing document audit")?;
    if audit.old_values.is_some() || audit.new_values.is_some() {
        return Err("private file history leaked into public audit values".into());
    }
    serde_json::from_str(&change.changes_json).map_err(|error| error.to_string())
}

pub fn test_documents_create_and_lock(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let checksum = "a".repeat(64);
    let initial_metadata = r#"{"generatedQuotation":{"schemaVersion":1,"revision":"reviewed","templateSnapshot":{"name":"Original layout"}}}"#.to_string();

    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Wave A Folder".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 2,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let folder = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Wave A Folder")
        .ok_or("folder missing")?;

    create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Wave A Doc".to_string(),
            description: None,
            file_name: "wave-a.pdf".to_string(),
            file_size: 128,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/deadbeef".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(folder.id),
            // DOC-002 validates res_id against the real table for res_model — a
            // hardcoded id 42 predates that check and no longer exists. contact
            // is the simplest whitelisted model with a fixture-provided real row.
            res_model: Some("contact".to_string()),
            res_id: Some(fixture.partner_id),
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: Some(initial_metadata.clone()),
        },
    )?;

    let doc = ctx
        .db
        .document()
        .iter()
        .find(|d| d.organization_id == org_id && d.name == "Wave A Doc")
        .ok_or("document missing")?;
    if doc.checksum.as_deref() != Some(checksum.as_str()) {
        return Err("checksum not stored".to_string());
    }
    if doc.res_model.as_deref() != Some("contact") || doc.res_id != Some(fixture.partner_id) {
        return Err("res link not stored".to_string());
    }
    let version = ctx
        .db
        .document_version()
        .iter()
        .find(|v| v.document_id == doc.id && v.is_current)
        .ok_or("version missing")?;
    if version.organization_id != org_id {
        return Err("version organization_id mismatch".to_string());
    }
    if version.metadata.as_deref() != Some(initial_metadata.as_str()) {
        return Err("initial document version lost its captured provenance".to_string());
    }

    let created = private_document_changes(ctx, &doc, "create_document")?;
    if !created.contains(&serde_json::json!({
        "field": "current_version_id", "before": null, "after": version.id.to_string(),
    })) {
        return Err("creation history omitted the exact initial version".into());
    }

    update_document(
        ctx,
        org_id,
        doc.id,
        UpdateDocumentParams {
            name: None,
            description: Some("Approved \"terms\"".into()),
            folder_id: None,
            tag_ids: None,
            is_favorite: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            metadata: Some(r#"{"userNote":"A later document edit"}"#.to_string()),
        },
    )?;
    let edited_document = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("document gone after metadata edit")?;
    let preserved_version = ctx
        .db
        .document_version()
        .id()
        .find(&version.id)
        .ok_or("initial version gone after metadata edit")?;
    if edited_document.metadata == version.metadata
        || preserved_version.metadata.as_deref() != Some(initial_metadata.as_str())
        || preserved_version.checksum != version.checksum
        || preserved_version.url != version.url
    {
        return Err("editable document metadata changed its immutable initial version".to_string());
    }

    let edited = private_document_changes(ctx, &doc, "update_document")?;
    if edited
        != [serde_json::json!({
            "field": "description", "before": null, "after": "Approved \"terms\"",
        })]
    {
        return Err(
            "document edit history lost the comparison or included arbitrary metadata".into(),
        );
    }

    lock_document(ctx, org_id, doc.id, None)?;
    let locked = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after lock")?;
    if !locked.is_locked {
        return Err("expected locked".to_string());
    }
    if locked.locked_by != Some(ctx.sender()) || locked.locked_at.is_none() {
        return Err("lock holder/time not recorded".to_string());
    }

    // COV-18: a replayed lock is rejected and leaves the lock row untouched.
    let replay_lock = lock_document(ctx, org_id, doc.id, None)
        .err()
        .ok_or("expected replayed lock to be rejected")?;
    if !replay_lock.contains("already locked") {
        return Err(format!("unexpected replay lock error: {replay_lock}"));
    }
    let after_replay = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after replayed lock")?;
    if after_replay.locked_at != locked.locked_at || after_replay.write_date != locked.write_date {
        return Err("replayed lock changed the lock row".to_string());
    }

    unlock_document(ctx, org_id, doc.id)?;
    let unlocked = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after unlock")?;
    if unlocked.is_locked || unlocked.locked_by.is_some() || unlocked.locked_at.is_some() {
        return Err("expected unlocked with holder cleared".to_string());
    }

    // COV-18: a replayed unlock is rejected and leaves the row untouched.
    let replay_unlock = unlock_document(ctx, org_id, doc.id)
        .err()
        .ok_or("expected replayed unlock to be rejected")?;
    if !replay_unlock.contains("not locked") {
        return Err(format!("unexpected replay unlock error: {replay_unlock}"));
    }
    let after_unlock_replay = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after replayed unlock")?;
    if after_unlock_replay.write_date != unlocked.write_date {
        return Err("replayed unlock changed the row".to_string());
    }

    // COV-18: a new version becomes the single current version and bumps the count.
    let v2_url = "/api/documents/blobs/object/1/default/wave-a-v2".to_string();
    add_document_version(
        ctx,
        org_id,
        doc.id,
        AddDocumentVersionParams {
            restore_from_version_id: None,
            restore_base_version_id: None,
            file_name: "wave-a-v2.pdf".to_string(),
            file_size: 256,
            mimetype: "application/pdf".to_string(),
            url: v2_url.clone(),
            checksum: "C".repeat(64),
            changes_description: Some("COV-18 v2".to_string()),
        },
    )?;
    let versioned = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after version")?;
    if versioned.version_count != doc.version_count + 1 {
        return Err("version_count not incremented".to_string());
    }
    let versions: Vec<_> = ctx
        .db
        .document_version()
        .iter()
        .filter(|v| v.document_id == doc.id)
        .collect();
    let current: Vec<_> = versions.iter().filter(|v| v.is_current).collect();
    if current.len() != 1 || Some(current[0].id) != versioned.current_version_id {
        return Err("expected exactly one current version matching the document".to_string());
    }
    if current[0].url != v2_url || current[0].checksum.as_deref() != Some("c".repeat(64).as_str()) {
        return Err(
            "current version must carry the uploaded blob (checksum lowercased)".to_string(),
        );
    }
    if versioned.url.as_deref() != Some(v2_url.as_str()) {
        return Err("document must mirror the current version blob".to_string());
    }
    let original = versions
        .iter()
        .find(|candidate| candidate.id == version.id)
        .ok_or("initial version missing after new upload")?;
    if original.metadata.as_deref() != Some(initial_metadata.as_str())
        || original.url != version.url
        || original.checksum != version.checksum
        || original.is_current
    {
        return Err("new upload changed the initial output bytes or provenance".to_string());
    }

    let changes = private_document_changes(ctx, &doc, "add_document_version")?;
    if !changes.contains(&serde_json::json!({
        "field": "current_version_id",
        "before": version.id.to_string(),
        "after": current[0].id.to_string(),
    })) || changes.iter().any(|change| {
        !matches!(
            change["field"].as_str(),
            Some("file_name" | "file_size" | "version_count" | "current_version_id")
        )
    }) {
        return Err("version comparison lost its exact pair or exposed a storage reference".into());
    }

    // COV-18: a deleted document can be neither locked nor versioned.
    delete_document(ctx, org_id, doc.id)?;
    let lock_deleted = lock_document(ctx, org_id, doc.id, None)
        .err()
        .ok_or("expected lock on a deleted document to be rejected")?;
    if !lock_deleted.contains("deleted") {
        return Err(format!("unexpected lock-on-deleted error: {lock_deleted}"));
    }
    let version_deleted = add_document_version(
        ctx,
        org_id,
        doc.id,
        AddDocumentVersionParams {
            restore_from_version_id: None,
            restore_base_version_id: None,
            file_name: "wave-a-v3.pdf".to_string(),
            file_size: 300,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/wave-a-v3".to_string(),
            checksum: "d".repeat(64),
            changes_description: None,
        },
    )
    .err()
    .ok_or("expected version on a deleted document to be rejected")?;
    if !version_deleted.contains("deleted") {
        return Err(format!(
            "unexpected version-on-deleted error: {version_deleted}"
        ));
    }

    Ok(())
}

pub fn test_documents_folder_acl_blocks_write(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Restricted Folder".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: true,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 3,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let folder = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Restricted Folder")
        .ok_or("restricted folder missing")?;

    // Strip write ACL so even the creator fails subsequent writes (owner still allowed —
    // clear owner by pointing write list empty and using a different synthetic owner).
    // Owner always has write; simulate non-owner by clearing write_access and changing owner.
    let foreign = Identity::from_byte_array([9u8; 32]);
    ctx.db.doc_folder().id().update(DocumentFolder {
        owner_id: foreign,
        write_access_ids: vec![],
        read_access_ids: vec![],
        ..folder.clone()
    });

    let err = create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Blocked".to_string(),
            description: None,
            file_name: "blocked.pdf".to_string(),
            file_size: 10,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/aa".to_string(),
            checksum: "b".repeat(64),
            folder_id: Some(folder.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or("expected ACL denial")?;
    if !err.contains("write access") {
        return Err(format!("unexpected ACL error: {err}"));
    }
    Ok(())
}

pub fn test_documents_company_isolation(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;

    create_document_folder(
        ctx,
        fixture_a.organization_id,
        Some(fixture_a.company_id),
        CreateDocumentFolderParams {
            name: "Company A Folder".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 1,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let folder_a = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == fixture_a.organization_id && f.name == "Company A Folder")
        .ok_or("folder a missing")?;

    let company_mismatch = create_document(
        ctx,
        fixture_a.organization_id,
        Some(fixture_b.company_id),
        CreateDocumentParams {
            name: "Cross company".to_string(),
            description: None,
            file_name: "x.pdf".to_string(),
            file_size: 10,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/cc".to_string(),
            checksum: "c".repeat(64),
            folder_id: Some(folder_a.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or("expected company mismatch to fail")?;
    if !company_mismatch.to_lowercase().contains("company") {
        return Err(format!(
            "expected company isolation, got: {company_mismatch}"
        ));
    }

    let org_mismatch = create_document(
        ctx,
        fixture_b.organization_id,
        Some(fixture_b.company_id),
        CreateDocumentParams {
            name: "Cross org".to_string(),
            description: None,
            file_name: "y.pdf".to_string(),
            file_size: 10,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/dd".to_string(),
            checksum: "d".repeat(64),
            folder_id: Some(folder_a.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or("expected cross-org folder create to fail")?;
    if !org_mismatch.contains("organization") {
        return Err(format!("expected org isolation, got: {org_mismatch}"));
    }
    Ok(())
}

pub fn test_workflow_definition_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    create_workflow(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateWorkflowParams {
            workflow_key: "harness.sale-approval".to_string(),
            name: "Harness Approval".to_string(),
            model: "sale.order".to_string(),
            description: Some("Domain test workflow".to_string()),
            trigger: WorkflowTrigger::Manual,
            schema_version: 1,
            snapshot_fields: Vec::new(),
            metadata: Some(r#"{"test":"workflow"}"#.to_string()),
        },
    )?;

    let wf = ctx
        .db
        .workflow()
        .iter()
        .find(|w| w.organization_id == org_id && w.workflow_key == "harness.sale-approval")
        .ok_or("Workflow not found after create")?;

    if wf.model != "sale.order" {
        return Err("Workflow model mismatch".to_string());
    }

    let draft = ctx
        .db
        .workflow_version()
        .workflow_version_by_workflow()
        .filter(&wf.id)
        .find(|version| version.status == WorkflowVersionStatus::Draft)
        .ok_or("Workflow draft not found after create")?;
    if draft.name != "Harness Approval" || draft.draft_revision != 1 {
        return Err("Workflow draft header mismatch".to_string());
    }

    Ok(())
}

pub fn test_subscription_plan_create(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let company_id = fixture.company_id;

    let revenue_id = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("Harness missing revenue account")?;

    let journal_code = format!("SUB{company_id}");
    create_account_journal(
        ctx,
        org_id,
        CreateAccountJournalParams {
            company_id: Some(company_id),
            name: "Harness Subscription Journal".to_string(),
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

    let journal_id = ctx
        .db
        .account_journal()
        .iter()
        .find(|j| j.organization_id == org_id && j.code == journal_code)
        .map(|j| j.id)
        .ok_or("Subscription journal not found")?;

    create_subscription_plan(
        ctx,
        org_id,
        CreateSubscriptionPlanParams {
            company_id: Some(company_id),
            name: "Harness Monthly".to_string(),
            code: "H-MONTH".to_string(),
            description: Some("Domain test plan".to_string()),
            currency_id: fixture.currency_id,
            journal_id,
            product_id: fixture.product_id,
            billing_period: "month".to_string(),
            billing_period_unit: 1,
            recurring_invoice_day: 1,
            trial_period: false,
            trial_duration: 0,
            trial_unit: "day".to_string(),
            auto_close_limit: 0,
            payment_mode: "draft_invoice".to_string(),
            template_id: None,
            invoice_mail_template_id: None,
            website_url: None,
            is_published: false,
            is_default: false,
            color: 0,
            image_1920_url: None,
            active: true,
            recurring_rule_count: 1,
            recurring_rule_min_unit: "month".to_string(),
            recurring_rule_max_unit: "month".to_string(),
            recurring_rule_min_count: 1,
            recurring_rule_max_count: 12,
            metadata: Some(r#"{"test":"subscription_plan"}"#.to_string()),
        },
    )?;

    let plan = ctx
        .db
        .subscription_plan()
        .iter()
        .find(|p| p.organization_id == org_id && p.code == "H-MONTH")
        .ok_or("Subscription plan not found after create")?;

    if plan.product_id != fixture.product_id {
        return Err("Subscription plan product mismatch".to_string());
    }

    Ok(())
}

pub fn test_documents_wave_b_restore_and_folder_ops(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let checksum = "d".repeat(64);

    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Wave B Source".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 1,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Wave B Dest".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 2,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let source = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Wave B Source")
        .ok_or("source folder missing")?;
    let dest = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Wave B Dest")
        .ok_or("dest folder missing")?;

    update_document_folder(
        ctx,
        org_id,
        source.id,
        UpdateDocumentFolderParams {
            name: Some("Wave B Source Renamed".to_string()),
            description: None,
            parent_id: None,
            sequence: None,
            is_access_restricted: None,
            is_hidden: None,
            is_readonly: None,
            is_favorite: None,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let renamed = ctx
        .db
        .doc_folder()
        .id()
        .find(&source.id)
        .ok_or("folder gone after rename")?;
    if renamed.name != "Wave B Source Renamed" {
        return Err("folder rename failed".to_string());
    }

    create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Wave B Doc".to_string(),
            description: None,
            file_name: "wave-b.pdf".to_string(),
            file_size: 64,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/waveb".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(source.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let doc = ctx
        .db
        .document()
        .iter()
        .find(|d| d.organization_id == org_id && d.name == "Wave B Doc")
        .ok_or("wave b doc missing")?;

    let source_after_create = ctx
        .db
        .doc_folder()
        .id()
        .find(&source.id)
        .ok_or("source gone")?;
    if source_after_create.document_count != 1 {
        return Err(format!(
            "expected source count 1, got {}",
            source_after_create.document_count
        ));
    }

    update_document(
        ctx,
        org_id,
        doc.id,
        UpdateDocumentParams {
            name: None,
            description: None,
            folder_id: Some(dest.id),
            tag_ids: None,
            is_favorite: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            metadata: None,
        },
    )?;
    let source_after_move = ctx
        .db
        .doc_folder()
        .id()
        .find(&source.id)
        .ok_or("source gone after move")?;
    let dest_after_move = ctx
        .db
        .doc_folder()
        .id()
        .find(&dest.id)
        .ok_or("dest gone after move")?;
    if source_after_move.document_count != 0 || dest_after_move.document_count != 1 {
        return Err(format!(
            "folder counts after move: source={}, dest={}",
            source_after_move.document_count, dest_after_move.document_count
        ));
    }

    delete_document(ctx, org_id, doc.id)?;
    let deleted = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after soft-delete")?;
    if !deleted.is_deleted {
        return Err("expected soft-deleted".to_string());
    }
    let dest_after_delete = ctx
        .db
        .doc_folder()
        .id()
        .find(&dest.id)
        .ok_or("dest gone after delete")?;
    if dest_after_delete.document_count != 0 {
        return Err("dest count should be 0 after delete".to_string());
    }

    assert_writer_cannot_restore(ctx, org_id, doc.id)?;
    restore_document(ctx, org_id, doc.id)?;
    let restored = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after restore")?;
    if restored.is_deleted {
        return Err("expected restored".to_string());
    }
    let dest_after_restore = ctx
        .db
        .doc_folder()
        .id()
        .find(&dest.id)
        .ok_or("dest gone after restore")?;
    if dest_after_restore.document_count != 1 {
        return Err("dest count should be 1 after restore".to_string());
    }

    // Empty source folder can be deleted; dest still has a document.
    delete_document_folder(ctx, org_id, source.id)?;
    if ctx.db.doc_folder().id().find(&source.id).is_some() {
        return Err("source folder should be deleted".to_string());
    }
    let dest_delete_err = delete_document_folder(ctx, org_id, dest.id)
        .err()
        .ok_or("expected non-empty folder delete failure")?;
    if !dest_delete_err.contains("still contains documents") {
        return Err(format!("unexpected delete error: {dest_delete_err}"));
    }

    lock_document(ctx, org_id, doc.id, Some(3_600))?;
    let leased = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after lease lock")?;
    if leased.locked_until.is_none() {
        return Err("expected locked_until for leased lock".to_string());
    }

    Ok(())
}

pub fn test_documents_wave_c_index_retention_fiscal(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let checksum = "c".repeat(64);

    if ctx
        .db
        .country_pack_definition()
        .country_pack_by_pack_key()
        .filter((&org_id, &"au".to_string()))
        .next()
        .is_none()
    {
        return Err("au country pack missing — run migrations".into());
    }
    set_company_country_pack(
        ctx,
        org_id,
        fixture.company_id,
        SetCompanyCountryPackParams {
            pack_key: "au".into(),
            enabled: true,
            configuration: None,
        },
    )?;

    let lang = document_search_language_for_company(ctx, org_id, Some(fixture.company_id))
        .ok_or("expected au document_search_language")?;
    if lang != "en" {
        return Err(format!("expected au search language en, got {lang}"));
    }
    let analyzer = document_search_analyzer_for_company(ctx, org_id, Some(fixture.company_id))
        .ok_or("expected au document_search_analyzer")?;
    if analyzer != "english" {
        return Err(format!("expected au analyzer english, got {analyzer}"));
    }

    create_document_folder(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentFolderParams {
            name: "Wave C Folder".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 1,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let folder = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| f.organization_id == org_id && f.name == "Wave C Folder")
        .ok_or("wave c folder missing")?;
    if folder.residency_region.as_deref() != Some("au") {
        return Err(format!(
            "expected folder residency au from pack, got {:?}",
            folder.residency_region
        ));
    }

    let fiscal_err = create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Bad fiscal".to_string(),
            description: None,
            file_name: "nfe.pdf".to_string(),
            file_size: 32,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/au/badfiscal".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(folder.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: Some("nfe_xml".to_string()),
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or("expected fiscal MIME rejection")?;
    if !fiscal_err.contains("fiscal_kind") {
        return Err(format!("unexpected fiscal error: {fiscal_err}"));
    }

    let tax_invoice_mime_err = create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Wave C Indexed".to_string(),
            description: Some("searchable body phrase".to_string()),
            file_name: "wave-c.txt".to_string(),
            file_size: 48,
            mimetype: "text/plain".to_string(),
            url: "/api/documents/blobs/object/1/au/wavec".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(folder.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: Some(30),
            fiscal_kind: Some("tax_invoice_pdf".to_string()),
            residency_region: None,
            metadata: None,
        },
    )
    .err()
    .ok_or_else(|| "tax_invoice_pdf requires application/pdf".to_string())?;
    if !tax_invoice_mime_err.contains("MIME") && !tax_invoice_mime_err.contains("fiscal_kind") {
        return Err(format!(
            "unexpected tax_invoice error: {tax_invoice_mime_err}"
        ));
    }

    create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Wave C Indexed".to_string(),
            description: Some("searchable body phrase".to_string()),
            file_name: "wave-c.pdf".to_string(),
            file_size: 48,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/au/wavec".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(folder.id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: Some(30),
            fiscal_kind: Some("tax_invoice_pdf".to_string()),
            residency_region: None,
            metadata: None,
        },
    )?;

    let doc = ctx
        .db
        .document()
        .iter()
        .find(|d| d.organization_id == org_id && d.name == "Wave C Indexed")
        .ok_or("wave c doc missing")?;
    if doc.index_language.as_deref() != Some("en") {
        return Err(format!(
            "expected index_language en, got {:?}",
            doc.index_language
        ));
    }
    if doc.residency_region.as_deref() != Some("au") {
        return Err(format!(
            "expected residency au, got {:?}",
            doc.residency_region
        ));
    }
    if doc.fiscal_kind.as_deref() != Some("tax_invoice_pdf") {
        return Err(format!("expected fiscal_kind, got {:?}", doc.fiscal_kind));
    }
    if doc.retention_days != Some(30) {
        return Err(format!(
            "expected retention_days 30, got {:?}",
            doc.retention_days
        ));
    }

    set_document_retention(
        ctx,
        org_id,
        doc.id,
        SetDocumentRetentionParams {
            classification_id: None,
            retention_days: Some(7),
        },
    )?;
    if private_document_changes(ctx, &doc, "set_document_retention")?
        != [serde_json::json!({"field": "retention_days", "before": "30", "after": "7"})]
    {
        return Err("retention policy lost the original value".into());
    }
    delete_document(ctx, org_id, doc.id)?;
    let soft = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("doc gone after soft-delete")?;
    if soft.purge_after.is_none() {
        return Err("expected purge_after after soft-delete with retention".to_string());
    }

    // Force eligibility for purge (domain test can mutate rows).
    ctx.db.document().id().update(Document {
        purge_after: Some(ctx.timestamp),
        ..soft
    });
    purge_expired_documents(ctx, org_id)?;
    if ctx.db.document().id().find(&doc.id).is_some() {
        return Err("expected hard purge of expired document".to_string());
    }

    assert_purge_evidence(ctx, &doc)?;
    test_reviewed_document_purge_boundaries(ctx, &fixture)?;

    Ok(())
}

fn assert_purge_evidence(ctx: &ReducerContext, doc: &Document) -> Result<(), String> {
    use crate::core::audit::audit_log;
    use crate::core::business_changes::business_change;
    use crate::core::persistence::{organization_commit, organization_row_change};
    use serde_json::Value;

    let org = doc.organization_id;
    let version = doc.current_version_id.ok_or("fixture version missing")?;
    let event = ctx
        .db
        .business_change()
        .business_change_by_organization()
        .filter(&org)
        .find(|row| {
            row.operation == "purge_expired_documents"
                && row.resource == "document_version"
                && row.record_id == version
        })
        .ok_or("missing private version purge evidence")?;
    let deltas: Value = serde_json::from_str(&event.changes_json).map_err(|e| e.to_string())?;
    let intent: Value = serde_json::from_str(
        deltas[0]["before"]
            .as_str()
            .ok_or("missing cleanup intent")?,
    )
    .map_err(|e| e.to_string())?;
    let audit = ctx
        .db
        .audit_log()
        .id()
        .find(&event.audit_log_id)
        .ok_or("purge audit missing")?;
    if deltas[0]["field"] != "purge_intent"
        || intent["documentId"] != doc.id
        || intent["versionId"] != version
        || intent["organizationId"] != org
        || intent["url"].as_str() != doc.url.as_deref()
        || intent["sha256"].as_str() != doc.checksum.as_deref()
        || audit.old_values.is_some()
        || audit.new_values.is_some()
        || audit.metadata.is_some()
    {
        return Err("purge evidence lost its exact source or leaked into public audit".into());
    }
    let commit = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&org)
        .find(|row| {
            row.operation_id == "erp.purge_expired_documents"
                && row.correlation_id == format!("document:{}:purge", doc.id)
        })
        .ok_or("missing retention purge commit")?;
    for (table, kind, id) in [
        ("document_version", "delete", version),
        ("document", "delete", doc.id),
        ("business_change", "upsert", event.id),
    ] {
        if !ctx
            .db
            .organization_row_change()
            .organization_row_change_by_organization()
            .filter(&org)
            .any(|row| {
                row.commit_sequence == commit.sequence
                    && row.table_name == table
                    && row.change_kind == kind
                    && row.row_identity_json == serde_json::json!({"id": id}).to_string()
            })
        {
            return Err(format!("missing {table} {kind} in purge commit"));
        }
    }
    Ok(())
}

fn seed_reviewed_purge_document(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
    held: bool,
) -> Result<u64, String> {
    create_document(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: name.into(),
            description: None,
            file_name: format!("{name}.pdf"),
            file_size: 48,
            mimetype: "application/pdf".into(),
            url: format!(
                "/api/documents/blobs/object/{}/default/{name}",
                fixture.organization_id
            ),
            checksum: "e".repeat(64),
            folder_id: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: Some(7),
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let doc = ctx
        .db
        .document()
        .iter()
        .find(|doc| doc.organization_id == fixture.organization_id && doc.name == name)
        .ok_or("reviewed purge fixture document missing")?;
    if held {
        apply_document_legal_hold(
            ctx,
            fixture.organization_id,
            doc.id,
            ApplyDocumentLegalHoldParams {
                reason: "Reviewed purge hold regression".into(),
                metadata: None,
            },
        )?;
    } else {
        delete_document(ctx, fixture.organization_id, doc.id)?;
    }
    let doc = ctx
        .db
        .document()
        .id()
        .find(&doc.id)
        .ok_or("reviewed purge document disappeared before eligibility")?;
    let id = doc.id;
    ctx.db.document().id().update(Document {
        is_deleted: true,
        deleted_at: Some(ctx.timestamp),
        purge_after: Some(ctx.timestamp),
        ..doc
    });
    Ok(id)
}

fn test_reviewed_document_purge_boundaries(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
) -> Result<(), String> {
    let org = fixture.organization_id;
    let first = seed_reviewed_purge_document(ctx, fixture, "Reviewed purge first", false)?;
    let second =
        seed_reviewed_purge_document(ctx, fixture, "Reviewed purge newly eligible", false)?;
    let held = seed_reviewed_purge_document(ctx, fixture, "Reviewed purge legal hold", true)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;
    let foreign_doc = seed_reviewed_purge_document(ctx, &foreign, "Reviewed purge foreign", false)?;
    let versions = |document_id: u64| {
        ctx.db
            .document_version()
            .iter()
            .filter(|version| version.document_id == document_id)
            .map(|version| version.id)
            .collect::<Vec<_>>()
    };
    let first_versions = versions(first);
    let second_versions = versions(second);
    let held_versions = versions(held);
    let foreign_versions = versions(foreign_doc);
    if first_versions.is_empty()
        || second_versions.is_empty()
        || held_versions.is_empty()
        || foreign_versions.is_empty()
    {
        return Err("reviewed purge requires genuine saved document versions".into());
    }
    for (label, ids) in [
        ("stale", vec![first]),
        ("duplicate", vec![first, first, second]),
        ("foreign", vec![first, second, foreign_doc]),
        ("held", vec![first, second, held]),
        ("wrong", vec![u64::MAX]),
    ] {
        if purge_reviewed_expired_documents(ctx, org, ids).is_ok() {
            return Err(format!("{label} reviewed purge scope was accepted"));
        }
        for id in [first, second, held, foreign_doc] {
            if ctx.db.document().id().find(id).is_none() {
                return Err(format!(
                    "rejected {label} reviewed purge deleted document {id}"
                ));
            }
        }
        if versions(first) != first_versions
            || versions(second) != second_versions
            || versions(held) != held_versions
            || versions(foreign_doc) != foreign_versions
        {
            return Err(format!(
                "rejected {label} reviewed purge changed saved versions"
            ));
        }
    }
    purge_reviewed_expired_documents(ctx, org, vec![second, first])?;
    if [first, second]
        .iter()
        .any(|id| ctx.db.document().id().find(id).is_some())
        || !versions(first).is_empty()
        || !versions(second).is_empty()
    {
        return Err("exact reviewed purge did not delete its documents and versions".into());
    }
    if ctx.db.document().id().find(held).is_none()
        || ctx.db.document().id().find(foreign_doc).is_none()
        || versions(held) != held_versions
        || versions(foreign_doc) != foreign_versions
    {
        return Err("reviewed purge changed a held or foreign document".into());
    }
    Ok(())
}

pub fn test_documents_wave_d_hold_ocr_drive_esign_presence(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    use crate::core::persistence::{organization_commit, organization_row_change};
    set_company_country_pack(
        ctx,
        org_id,
        fixture.company_id,
        SetCompanyCountryPackParams {
            pack_key: "au".into(),
            enabled: true,
            configuration: None,
        },
    )?;
    let checksum = "d".repeat(64);

    create_document(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentParams {
            name: "Wave D Hold Doc".to_string(),
            description: None,
            file_name: "hold.pdf".to_string(),
            file_size: 64,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/hold".to_string(),
            checksum: checksum.clone(),
            folder_id: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: Some(7),
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let doc = ctx
        .db
        .document()
        .iter()
        .find(|d| d.organization_id == org_id && d.name == "Wave D Hold Doc")
        .ok_or("wave d doc missing")?;

    add_document_version(
        ctx,
        org_id,
        doc.id,
        AddDocumentVersionParams {
            restore_from_version_id: None,
            restore_base_version_id: None,
            file_name: "hold-v2.pdf".to_string(),
            file_size: 96,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/hold-v2".to_string(),
            checksum: "e".repeat(64),
            changes_description: Some("C2 version".to_string()),
        },
    )?;
    // COV-18: re-registering the current blob is rejected and adds no version.
    let versions_before = ctx
        .db
        .document_version()
        .iter()
        .filter(|v| v.document_id == doc.id)
        .count();
    let replay_version = add_document_version(
        ctx,
        org_id,
        doc.id,
        AddDocumentVersionParams {
            restore_from_version_id: None,
            restore_base_version_id: None,
            file_name: "hold-v2.pdf".to_string(),
            file_size: 96,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/hold-v2".to_string(),
            checksum: "e".repeat(64),
            changes_description: Some("C2 replay".to_string()),
        },
    )
    .err()
    .ok_or("expected conflicting version replay to be rejected")?;
    if !replay_version.contains("already registered with different version details") {
        return Err(format!("unexpected replay version error: {replay_version}"));
    }
    let versions_after = ctx
        .db
        .document_version()
        .iter()
        .filter(|v| v.document_id == doc.id)
        .count();
    if versions_after != versions_before {
        return Err("replayed version registration added a version row".to_string());
    }
    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == org_id
                && commit.operation_id == "erp.add_document_version"
                && commit.correlation_id == format!("document:{}:version:2", doc.id)
        })
        .collect();
    if commits.len() != 1 || commits[0].row_change_count != 5 {
        return Err(format!(
            "document version should emit one five-row organization commit, got {} / {:?}",
            commits.len(),
            commits.first().map(|commit| commit.row_change_count)
        ));
    }
    let commit = &commits[0];
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == org_id && change.commit_sequence == commit.sequence
        })
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let tables: Vec<_> = changes
        .iter()
        .map(|change| change.table_name.as_str())
        .collect();
    if tables
        != [
            "document",
            "document_version",
            "document_version",
            "audit_log",
            if doc.company_id.is_some() {
                "business_change"
            } else {
                "organization_business_change"
            },
        ]
    {
        return Err(format!(
            "document version commit row order mismatch: {tables:?}"
        ));
    }

    apply_document_legal_hold(
        ctx,
        org_id,
        doc.id,
        ApplyDocumentLegalHoldParams {
            reason: "litigation hold".to_string(),
            metadata: None,
        },
    )?;
    let doc_id = doc.id;
    let current_doc = ctx
        .db
        .document()
        .id()
        .find(&doc_id)
        .ok_or("wave d doc missing after version update")?;
    let doc_url = current_doc.url.clone().unwrap_or_default();
    let doc_version_id = current_doc.current_version_id;

    let del_err = delete_document(ctx, org_id, doc_id)
        .err()
        .ok_or("expected legal hold to block delete")?;
    if !del_err.contains("legal hold") {
        return Err(format!("unexpected delete error: {del_err}"));
    }

    // Soft-delete bypass for purge test: force deleted + purge_after while hold active.
    let held = ctx
        .db
        .document()
        .id()
        .find(&doc_id)
        .ok_or("doc missing before purge probe")?;
    ctx.db.document().id().update(Document {
        is_deleted: true,
        deleted_at: Some(ctx.timestamp),
        purge_after: Some(ctx.timestamp),
        ..held
    });
    purge_expired_documents(ctx, org_id)?;
    if ctx.db.document().id().find(&doc_id).is_none() {
        return Err("legal hold must block purge".to_string());
    }

    let hold = ctx
        .db
        .document_legal_hold()
        .iter()
        .find(|h| h.document_id == doc_id && h.is_active)
        .ok_or("active hold missing")?;
    release_document_legal_hold(
        ctx,
        org_id,
        hold.id,
        ReleaseDocumentLegalHoldParams { metadata: None },
    )?;

    // Restore for OCR / presence / e-sign paths.
    let after_hold = ctx
        .db
        .document()
        .id()
        .find(&doc_id)
        .ok_or("doc missing after hold release")?;
    ctx.db.document().id().update(Document {
        is_deleted: false,
        deleted_at: None,
        deleted_by: None,
        purge_after: None,
        ..after_hold
    });

    update_document_presence(ctx, org_id, doc_id, "Tester".to_string())?;
    if ctx
        .db
        .document_presence()
        .iter()
        .filter(|p| p.document_id == doc_id)
        .count()
        != 1
    {
        return Err("expected document presence row".to_string());
    }
    clear_document_presence(ctx, doc_id)?;

    create_document_processing_job(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateDocumentProcessingJobParams {
            document_type: "invoice".to_string(),
            job_type: "OCR".to_string(),
            ai_agent_id: None,
            input_data: Some(format!("{{\"url\":\"{doc_url}\"}}")),
            document_id: Some(doc_id),
            document_version_id: doc_version_id,
            metadata: None,
        },
    )?;
    let job = ctx
        .db
        .ai_document_processing_job()
        .iter()
        .filter(|j| j.document_id == Some(doc_id))
        .max_by_key(|j| j.id)
        .ok_or("ocr job missing")?;
    complete_document_processing_job(
        ctx,
        org_id,
        Some(fixture.company_id),
        job.id,
        CompleteDocumentProcessingJobParams {
            extracted_data: Some(r#"{"vendor":"Acme","total":12.5}"#.to_string()),
            confidence_score: Some(0.9),
            model_used: Some("text-extract".to_string()),
            tokens_used: Some(10),
            cost: Some(0.0),
            error_message: None,
        },
    )?;
    approve_document_processing_job(ctx, org_id, Some(fixture.company_id), job.id)?;
    let indexed = ctx
        .db
        .document()
        .id()
        .find(&doc_id)
        .ok_or("doc gone after OCR approve")?;
    if indexed.index_language.as_deref() != Some("en") {
        return Err("approved OCR should retain the derived index language".to_string());
    }
    let canonical_passage = ctx
        .db
        .ai_evidence_passage()
        .ai_evidence_passage_by_source()
        .filter((
            &org_id,
            &fixture.company_id,
            &"document".to_string(),
            &format!("document:{doc_id}"),
        ))
        .find(|passage| passage.status == "current" && passage.text_state == "present")
        .ok_or("approved OCR should create a canonical evidence passage")?;
    if !canonical_passage.passage_text.contains("Acme") {
        return Err("canonical OCR passage does not contain the approved text".to_string());
    }
    let approved_job = ctx
        .db
        .ai_document_processing_job()
        .id()
        .find(&job.id)
        .ok_or("approved OCR job disappeared")?;
    if approved_job.extracted_data.is_some() {
        return Err("approved OCR job retained duplicate extracted text".to_string());
    }

    create_document_signature_request(
        ctx,
        org_id,
        doc_id,
        CreateDocumentSignatureRequestParams {
            provider: "external_tsp".to_string(),
            external_envelope_id: "env-wave-d-1".to_string(),
            signers_json: Some(r#"[{"email":"a@example.com"}]"#.to_string()),
            metadata: None,
        },
    )?;
    let sig = ctx
        .db
        .document_signature_request()
        .iter()
        .find(|s| s.document_id == doc_id && s.status == "pending")
        .ok_or("signature request missing")?;
    let signed_checksum = "e".repeat(64);
    complete_document_signature_request(
        ctx,
        org_id,
        sig.id,
        CompleteDocumentSignatureRequestParams {
            file_name: "hold-signed.pdf".to_string(),
            file_size: 80,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/1/default/hold-signed".to_string(),
            checksum: signed_checksum,
            changes_description: None,
            metadata: None,
        },
    )?;
    let completed_sig = ctx
        .db
        .document_signature_request()
        .id()
        .find(&sig.id)
        .ok_or("sig gone")?;
    if completed_sig.status != "completed" || completed_sig.completed_version_id.is_none() {
        return Err("signature completion should set version".to_string());
    }

    create_google_drive_connection(
        ctx,
        org_id,
        Some(fixture.company_id),
        "Wave D Drive".to_string(),
        "drive@example.com".to_string(),
        "gd-acc-1".to_string(),
        "vault://test/drive".to_string(),
        None,
        None,
        true,
        false,
        None,
        None,
        SyncDirection::Bidirectional,
        None,
        60,
        vec!["pdf".to_string()],
        25,
    )?;
    let conn = ctx
        .db
        .google_drive_connection()
        .iter()
        .find(|c| c.organization_id == org_id && c.name == "Wave D Drive")
        .ok_or("drive connection missing")?;
    set_google_drive_conflict_policy(
        ctx,
        org_id,
        conn.id,
        SetDriveConflictPolicyParams {
            conflict_policy: DriveConflictPolicy::PreferRemote,
        },
    )?;

    use crate::integrations::update_integration_status;
    use crate::types::{IntegrationStatus, IntegrationType, SyncStatus};

    let initial = SyncExternalFileToDocumentParams {
        provider: "google_drive".into(),
        connection_id: Some(conn.id),
        external_id: "gfile-1".into(),
        etag: Some("etag-1".into()),
        name: "Imported Drive File".into(),
        file_name: "imported.pdf".into(),
        file_size: 100,
        mimetype: "application/pdf".into(),
        url: "/api/documents/blobs/object/1/default/imported".into(),
        checksum: "f".repeat(64),
        folder_id: None,
        company_id: Some(fixture.company_id),
        metadata: None,
    };
    let reject = |params| {
        if sync_external_file_to_document(ctx, org_id, params).is_ok() {
            return Err("invalid external document binding accepted".to_string());
        }
        Ok(())
    };
    // Connection creation alone cannot authorize an import.
    reject(initial.clone())?;
    update_integration_status(
        ctx,
        org_id,
        conn.id,
        IntegrationType::GoogleDrive,
        IntegrationStatus::Active,
        SyncStatus::Connected,
        None,
    )?;
    reject(SyncExternalFileToDocumentParams {
        provider: "sharepoint".into(),
        ..initial.clone()
    })?;
    reject(SyncExternalFileToDocumentParams {
        company_id: None,
        ..initial.clone()
    })?;
    let foreign = OrgFixture::seed_minimal(ctx)?;
    if sync_external_file_to_document(
        ctx,
        foreign.organization_id,
        SyncExternalFileToDocumentParams {
            company_id: Some(foreign.company_id),
            ..initial.clone()
        },
    )
    .is_ok()
    {
        return Err("foreign Drive connection accepted".into());
    }
    sync_external_file_to_document(ctx, org_id, initial.clone())?;
    let xref = ctx
        .db
        .document_external_ref()
        .iter()
        .find(|r| {
            r.organization_id == org_id
                && r.external_id == initial.external_id
                && r.connection_id == Some(conn.id)
        })
        .ok_or("external ref missing")?;
    reject(SyncExternalFileToDocumentParams {
        checksum: "c".repeat(64),
        ..initial.clone()
    })?;
    reject(SyncExternalFileToDocumentParams {
        etag: None,
        ..initial.clone()
    })?;

    // A rename must not overwrite the version that was just appended.
    let second = SyncExternalFileToDocumentParams {
        name: "Renamed Drive File".into(),
        etag: Some("etag-2".into()),
        file_name: "imported-v2.pdf".into(),
        url: "/api/documents/blobs/object/1/default/imported-v2".into(),
        file_size: 120,
        checksum: "a".repeat(64),
        ..initial.clone()
    };
    sync_external_file_to_document(ctx, org_id, second.clone())?;
    sync_external_file_to_document(ctx, org_id, second.clone())?;
    sync_external_file_to_document(
        ctx,
        org_id,
        SyncExternalFileToDocumentParams {
            etag: Some("metadata-only".into()),
            ..second.clone()
        },
    )?;
    let read = || {
        ctx.db
            .document()
            .id()
            .find(&xref.document_id)
            .ok_or("synced doc missing")
    };
    let synced_doc = read()?;
    if synced_doc.version_count != 2
        || synced_doc.name != second.name
        || synced_doc.checksum.as_ref() != Some(&second.checksum)
        || synced_doc.url.as_ref() != Some(&second.url)
    {
        return Err("rename or replay corrupted the new Drive version".into());
    }
    let latest = SyncExternalFileToDocumentParams {
        name: "Latest".into(),
        etag: Some("etag-3".into()),
        url: "/api/documents/blobs/object/1/default/imported-v3".into(),
        checksum: "b".repeat(64),
        ..second.clone()
    };
    sync_external_file_to_document(ctx, org_id, latest.clone())?;
    reject(second)?;
    let link = ctx
        .db
        .document_external_ref()
        .id()
        .find(&xref.id)
        .ok_or("missing link")?;
    if read()?.name != latest.name || read()?.version_count != 3 || link.etag != latest.etag {
        return Err("superseded replay changed the current Drive binding".into());
    }

    // Same external ID and bytes can occur in different credential-free scopes.
    for (provider, company_id) in [
        ("google_drive", initial.company_id),
        ("google_drive", None),
        ("sharepoint", initial.company_id),
    ] {
        let manual = SyncExternalFileToDocumentParams {
            provider: provider.into(),
            connection_id: None,
            company_id,
            etag: None,
            ..initial.clone()
        };
        sync_external_file_to_document(ctx, org_id, manual.clone())?;
        // A delayed copy without an ETag must not overwrite the current name.
        sync_external_file_to_document(
            ctx,
            org_id,
            SyncExternalFileToDocumentParams {
                name: "Stale name".into(),
                ..manual
            },
        )?;
    }
    let ids: std::collections::BTreeSet<_> = ctx
        .db
        .document_external_ref()
        .iter()
        .filter(|r| r.organization_id == org_id && r.external_id == initial.external_id)
        .map(|r| r.document_id)
        .collect();
    if ids.len() != 4
        || read()?.version_count != 3
        || ids.iter().any(|id| {
            ctx.db
                .document()
                .id()
                .find(id)
                .is_none_or(|d| d.name == "Stale name")
        })
    {
        return Err("manual imports were conflated with a connected source".into());
    }
    test_drive_deltas(ctx, org_id, &initial)?;
    // Fail closed on ambiguous historical bindings, including a no-op replay.
    let duplicate = ctx
        .db
        .document_external_ref()
        .insert(crate::documents::drive_sync::DocumentExternalRef { id: 0, ..link });
    reject(latest.clone())?;
    ctx.db.document_external_ref().id().delete(&duplicate.id);
    update_integration_status(
        ctx,
        org_id,
        conn.id,
        IntegrationType::GoogleDrive,
        IntegrationStatus::Suspended,
        SyncStatus::Error,
        None,
    )?;
    reject(latest)?;

    Ok(())
}

fn test_drive_deltas(
    ctx: &ReducerContext,
    org_id: u64,
    initial: &SyncExternalFileToDocumentParams,
) -> Result<(), String> {
    for (provider, connection_id, external_id) in [
        ("google_drive", initial.connection_id, "delta-file"),
        ("onedrive", None, "b!drive/item"),
        ("sharepoint", None, "b!drive/item"),
    ] {
        let bind = SyncExternalFileToDocumentParams {
            provider: provider.into(),
            connection_id,
            external_id: external_id.into(),
            metadata: Some(r#"{"driveDelta":{"op":"bind"}}"#.into()),
            ..initial.clone()
        };
        sync_external_file_to_document(ctx, org_id, bind.clone())?;
        sync_external_file_to_document(ctx, org_id, bind.clone())?;
        let read = || {
            let mut links = ctx
                .db
                .document_external_ref()
                .external_ref_by_external_id()
                .filter(&bind.external_id)
                .filter(|r| {
                    r.organization_id == org_id
                        && r.provider == provider
                        && r.connection_id == connection_id
                });
            let link = links.next().ok_or("missing staged link")?;
            if links.next().is_some() {
                return Err("duplicate staged link");
            }
            let doc = ctx
                .db
                .document()
                .id()
                .find(&link.document_id)
                .ok_or("missing staged document")?;
            Ok((link, doc))
        };
        let (link, doc) = read()?;
        let change = SyncExternalFileToDocumentParams {
            etag: Some("new-revision".into()),
            checksum: "c".repeat(64),
            url: format!("/api/documents/blobs/object/{org_id}/default/{:032x}", doc.id),
            metadata: Some(serde_json::json!({"driveDelta":{
                "op": "replace", "documentId": doc.id.to_string(),
                "versionId": doc.current_version_id.ok_or("missing staged version")?.to_string(),
                "baseName": doc.name, "baseEtag": link.etag,
            }}).to_string()),
            ..bind.clone()
        };
        sync_external_file_to_document(ctx, org_id, change.clone())?;
        sync_external_file_to_document(ctx, org_id, change.clone())?;
        let stale = SyncExternalFileToDocumentParams {
            etag: Some("stale-revision".into()),
            name: "Stale rename".into(),
            ..change.clone()
        };
        if sync_external_file_to_document(ctx, org_id, stale).is_ok() {
            return Err("a stale delta replaced the accepted revision".into());
        }
        let (latest, updated) = read()?;
        if latest.etag != change.etag
            || updated.version_count != 2
            || updated.name != doc.name
            || updated.checksum.as_ref() != Some(&change.checksum)
        {
            return Err(format!("invalid {provider} delta readback"));
        }
    }
    Ok(())
}

/// Forms platform: publish config, bind EAV values to defs, reject unknown keys.
pub fn test_forms_custom_field_eav(ctx: &ReducerContext) -> Result<(), String> {
    use crate::crm::leads::{create_lead, lead, CreateLeadParams};
    use crate::forms::{
        add_form_field, form_config, publish_form_configuration, record_custom_field_value,
        set_record_custom_field_values, CreateFormFieldParams, FieldType, FieldValidation,
        FieldWidth, PublishFormConfigurationParams, RecordCustomFieldEntry,
        SetRecordCustomFieldValuesParams,
    };

    fn text_field(
        field_id: &str,
        label: &str,
        order: u32,
        is_system: bool,
        validation: FieldValidation,
        width: FieldWidth,
        show_in_list: bool,
    ) -> CreateFormFieldParams {
        CreateFormFieldParams {
            field_id: field_id.to_string(),
            name: field_id.trim_start_matches("custom:").to_string(),
            label: label.to_string(),
            field_type: FieldType::Text,
            description: None,
            placeholder: None,
            default_value: None,
            options: vec![],
            validation,
            ai_suggestions: vec![],
            order,
            is_system,
            is_enabled: true,
            category: None,
            show_in_list,
            width,
            section_id: None,
            visibility_json: None,
        }
    }

    fn set_eav(
        ctx: &ReducerContext,
        org_id: u64,
        company_id: u64,
        lead_id: u64,
        field_key: &str,
        value_json: &str,
    ) -> Result<(), String> {
        set_record_custom_field_values(
            ctx,
            org_id,
            company_id,
            SetRecordCustomFieldValuesParams {
                model: "crm_lead".to_string(),
                record_id: lead_id,
                entries: vec![RecordCustomFieldEntry {
                    field_key: field_key.to_string(),
                    value_json: value_json.to_string(),
                }],
            },
        )
    }

    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let company_id = fixture.company_id;

    create_lead(
        ctx,
        org_id,
        CreateLeadParams {
            name: "EAV Test Lead".to_string(),
            priority: "normal".to_string(),
            state: "new".to_string(),
            expected_revenue: 0.0,
            probability: 0.0,
            tag_ids: vec![],
            email: None,
            phone: None,
            mobile: None,
            company_name: None,
            contact_name: None,
            title: None,
            street: None,
            city: None,
            zip: None,
            country_code: None,
            website: None,
            industry: None,
            source_id: None,
            campaign_id: None,
            medium_id: None,
            referred_by: None,
            description: None,
            user_id: None,
            stage_id: None,
            team_id: None,
            partner_id: None,
            date_deadline: None,
            metadata: None,
        },
    )?;
    let lead_id = ctx
        .db
        .lead()
        .iter()
        .find(|l| l.organization_id == org_id && l.name == "EAV Test Lead")
        .map(|l| l.id)
        .ok_or("EAV test lead missing after create")?;

    publish_form_configuration(
        ctx,
        org_id,
        PublishFormConfigurationParams {
            module_id: "crm".to_string(),
            form_id: "new-lead".to_string(),
            name: "New Lead".to_string(),
            description: Some("test".to_string()),
            is_system_default: false,
            fields: vec![text_field(
                "name",
                "Name",
                1,
                true,
                FieldValidation {
                    required: true,
                    ..FieldValidation::default()
                },
                FieldWidth::Full,
                true,
            )],
            role_configs: vec![],
            expected_updated_at_micros: None,
            replace_missing_fields: false,
        },
    )?;

    let config = ctx
        .db
        .form_config()
        .iter()
        .find(|c| c.organization_id == org_id && c.module_id == "crm" && c.form_id == "new-lead")
        .ok_or("published form_config missing")?;

    add_form_field(
        ctx,
        org_id,
        config.id,
        text_field(
            "custom:region_code",
            "Region",
            10,
            false,
            FieldValidation {
                required: true,
                min_length: Some(2),
                ..FieldValidation::default()
            },
            FieldWidth::Half,
            false,
        ),
    )?;

    use crate::core::persistence::{organization_commit, organization_row_change};
    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == org_id
                && commit.operation_id == "erp.publish_form_configuration"
                && commit
                    .correlation_id
                    .starts_with("form:crm/new-lead:config:")
        })
        .collect();
    if commits.len() != 1 || commits[0].row_change_count != 4 {
        return Err(format!(
            "form publish should emit one four-row organization commit, got {} / {:?}",
            commits.len(),
            commits.first().map(|commit| commit.row_change_count)
        ));
    }
    let commit = &commits[0];
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == org_id && change.commit_sequence == commit.sequence
        })
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let tables: Vec<_> = changes
        .iter()
        .map(|change| change.table_name.as_str())
        .collect();
    if tables
        != [
            "form_config",
            "form_config_field",
            "audit_log",
            "organization_business_change",
        ]
    {
        return Err(format!(
            "form publish commit row order mismatch: {tables:?}"
        ));
    }

    if set_eav(ctx, org_id, company_id, lead_id, "custom:unknown", "\"x\"").is_ok() {
        return Err("unknown custom field should be rejected".to_string());
    }
    if set_eav(
        ctx,
        org_id,
        company_id,
        lead_id,
        "custom:region_code",
        "\"\"",
    )
    .is_ok()
    {
        return Err("required custom field empty value should be rejected".to_string());
    }

    set_eav(
        ctx,
        org_id,
        company_id,
        lead_id,
        "custom:region_code",
        "\"APAC\"",
    )?;

    let row = ctx
        .db
        .record_custom_field_value()
        .iter()
        .find(|r| {
            r.organization_id == org_id
                && r.company_id == company_id
                && r.model == "crm_lead"
                && r.record_id == lead_id
                && r.field_key == "custom:region_code"
        })
        .ok_or("EAV row missing after upsert")?;
    if row.value_json != "\"APAC\"" {
        return Err(format!("unexpected value_json {}", row.value_json));
    }

    Ok(())
}

/// FRM-002: res_id existence/org checks now apply beyond account_move — proven
/// here against the "contact" model (missing and cross-org record_id rejected;
/// a real, same-org record succeeds).
pub fn test_forms_custom_field_record_existence(ctx: &ReducerContext) -> Result<(), String> {
    use crate::crm::contacts::{contact, create_contact, CreateContactParams};
    use crate::forms::{
        add_form_field, form_config, publish_form_configuration, record_custom_field_value,
        set_record_custom_field_values, CreateFormFieldParams, FieldType, FieldValidation,
        FieldWidth, PublishFormConfigurationParams, RecordCustomFieldEntry,
        SetRecordCustomFieldValuesParams,
    };

    fn set_eav(
        ctx: &ReducerContext,
        org_id: u64,
        company_id: u64,
        record_id: u64,
    ) -> Result<(), String> {
        set_record_custom_field_values(
            ctx,
            org_id,
            company_id,
            SetRecordCustomFieldValuesParams {
                model: "contact".to_string(),
                record_id,
                entries: vec![RecordCustomFieldEntry {
                    field_key: "custom:anything".to_string(),
                    value_json: "\"x\"".to_string(),
                }],
            },
        )
    }

    ensure_test_superuser(ctx)?;
    let local = OrgFixture::seed_minimal(ctx)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;

    publish_form_configuration(
        ctx,
        local.organization_id,
        PublishFormConfigurationParams {
            module_id: "crm".to_string(),
            form_id: "new-contact".to_string(),
            name: "New Contact".to_string(),
            description: None,
            is_system_default: false,
            fields: vec![],
            role_configs: vec![],
            expected_updated_at_micros: None,
            replace_missing_fields: false,
        },
    )?;
    let config = ctx
        .db
        .form_config()
        .iter()
        .find(|c| {
            c.organization_id == local.organization_id
                && c.module_id == "crm"
                && c.form_id == "new-contact"
        })
        .ok_or("published form_config missing")?;
    add_form_field(
        ctx,
        local.organization_id,
        config.id,
        CreateFormFieldParams {
            field_id: "custom:anything".to_string(),
            name: "custom:anything".to_string(),
            label: "Anything".to_string(),
            field_type: FieldType::Text,
            description: None,
            placeholder: None,
            default_value: None,
            options: vec![],
            validation: FieldValidation::default(),
            ai_suggestions: vec![],
            order: 1,
            is_system: false,
            is_enabled: true,
            category: None,
            show_in_list: false,
            width: FieldWidth::Full,
            section_id: None,
            visibility_json: None,
        },
    )?;

    let make_contact =
        |ctx: &ReducerContext, fixture: &OrgFixture, name: &str| -> Result<u64, String> {
            create_contact(
                ctx,
                fixture.organization_id,
                CreateContactParams {
                    name: name.to_string(),
                    type_: "contact".to_string(),
                    email: None,
                    phone: None,
                    mobile: None,
                    company_id: Some(fixture.company_id),
                    is_customer: true,
                    is_vendor: false,
                    is_employee: false,
                    is_prospect: false,
                    is_partner: false,
                    customer_rank: 0,
                    supplier_rank: 0,
                    display_name: None,
                    first_name: None,
                    last_name: None,
                    title: None,
                    email_secondary: None,
                    fax: None,
                    website: None,
                    street: None,
                    street2: None,
                    city: None,
                    state_code: None,
                    zip: None,
                    country_code: None,
                    tax_id: None,
                    company_registry: None,
                    industry: None,
                    employees_count: None,
                    annual_revenue: None,
                    description: None,
                    salesperson_id: None,
                    assigned_user_id: None,
                    parent_id: None,
                    user_id: None,
                    color: None,
                    metadata: None,
                },
            )?;
            ctx.db
                .contact()
                .iter()
                .find(|c| c.organization_id == fixture.organization_id && c.name == name)
                .map(|c| c.id)
                .ok_or_else(|| format!("contact {name} missing after create"))
        };

    let foreign_contact_id = make_contact(ctx, &foreign, "FRM-002 Foreign Contact")?;
    let missing_contact_id = ctx.db.contact().iter().map(|c| c.id).max().unwrap_or(0) + 1000;

    if set_eav(
        ctx,
        local.organization_id,
        local.company_id,
        missing_contact_id,
    )
    .is_ok()
    {
        return Err("missing contact record_id should be rejected".to_string());
    }
    if set_eav(
        ctx,
        local.organization_id,
        local.company_id,
        foreign_contact_id,
    )
    .is_ok()
    {
        return Err("cross-org contact record_id should be rejected".to_string());
    }

    let local_contact_id = make_contact(ctx, &local, "FRM-002 Local Contact")?;
    set_eav(
        ctx,
        local.organization_id,
        local.company_id,
        local_contact_id,
    )?;
    if !ctx.db.record_custom_field_value().iter().any(|r| {
        r.organization_id == local.organization_id
            && r.model == "contact"
            && r.record_id == local_contact_id
    }) {
        return Err("valid contact EAV write was not persisted".to_string());
    }

    Ok(())
}

/// FRM-004: the FRM-001 model whitelist rejects any model string outside
/// `ALLOWED_CUSTOM_FIELD_MODELS` — proven against a made-up model name on both
/// `set_record_custom_field_values` and `delete_record_custom_field_values`.
pub fn test_forms_custom_field_rejects_invalid_model(ctx: &ReducerContext) -> Result<(), String> {
    use crate::crm::contacts::{contact, create_contact, CreateContactParams};
    use crate::forms::{
        delete_record_custom_field_values, record_custom_field_value,
        set_record_custom_field_values, RecordCustomFieldEntry, SetRecordCustomFieldValuesParams,
    };

    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;

    create_contact(
        ctx,
        fixture.organization_id,
        CreateContactParams {
            name: "FRM-004 Contact".to_string(),
            type_: "contact".to_string(),
            email: None,
            phone: None,
            mobile: None,
            company_id: Some(fixture.company_id),
            is_customer: true,
            is_vendor: false,
            is_employee: false,
            is_prospect: false,
            is_partner: false,
            customer_rank: 0,
            supplier_rank: 0,
            display_name: None,
            first_name: None,
            last_name: None,
            title: None,
            email_secondary: None,
            fax: None,
            website: None,
            street: None,
            street2: None,
            city: None,
            state_code: None,
            zip: None,
            country_code: None,
            tax_id: None,
            company_registry: None,
            industry: None,
            employees_count: None,
            annual_revenue: None,
            description: None,
            salesperson_id: None,
            assigned_user_id: None,
            parent_id: None,
            user_id: None,
            color: None,
            metadata: None,
        },
    )?;
    let record_id = ctx
        .db
        .contact()
        .iter()
        .find(|c| c.organization_id == fixture.organization_id && c.name == "FRM-004 Contact")
        .map(|c| c.id)
        .ok_or("FRM-004 contact missing after create")?;

    let bogus_model = "not_a_real_erp_model";

    let set_err = set_record_custom_field_values(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        SetRecordCustomFieldValuesParams {
            model: bogus_model.to_string(),
            record_id,
            entries: vec![RecordCustomFieldEntry {
                field_key: "custom:anything".to_string(),
                value_json: "\"x\"".to_string(),
            }],
        },
    )
    .expect_err("non-whitelisted model must be rejected by set_record_custom_field_values");
    if !set_err.contains("not in the allowed ERP model set") {
        return Err(format!("unexpected error for invalid model set: {set_err}"));
    }

    if ctx
        .db
        .record_custom_field_value()
        .iter()
        .any(|r| r.organization_id == fixture.organization_id && r.model == bogus_model)
    {
        return Err("invalid-model write should not have persisted a row".to_string());
    }

    let delete_err = delete_record_custom_field_values(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        bogus_model.to_string(),
        record_id,
    )
    .expect_err("non-whitelisted model must be rejected by delete_record_custom_field_values");
    if !delete_err.contains("not in the allowed ERP model set") {
        return Err(format!(
            "unexpected error for invalid model delete: {delete_err}"
        ));
    }

    Ok(())
}

/// DOC-006: create_document already validates folder_id FK existence, org
/// match, and company scope — this proves the cross-org rejection path
/// specifically (no existing test covered it).
pub fn test_documents_folder_fk_rejects_cross_org(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let local = OrgFixture::seed_minimal(ctx)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;

    create_document_folder(
        ctx,
        foreign.organization_id,
        Some(foreign.company_id),
        CreateDocumentFolderParams {
            name: "DOC-006 Foreign Folder".to_string(),
            description: None,
            parent_id: None,
            is_access_restricted: false,
            is_hidden: false,
            is_readonly: false,
            is_favorite: false,
            sequence: 1,
            storage_id: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let foreign_folder_id = ctx
        .db
        .doc_folder()
        .iter()
        .find(|f| {
            f.organization_id == foreign.organization_id && f.name == "DOC-006 Foreign Folder"
        })
        .map(|f| f.id)
        .ok_or("foreign folder missing")?;

    let checksum = "b".repeat(64);
    let missing = create_document(
        ctx,
        local.organization_id,
        Some(local.company_id),
        CreateDocumentParams {
            name: "DOC-006 Missing Folder Doc".to_string(),
            description: None,
            file_name: "doc.pdf".to_string(),
            file_size: 128,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/2/default/deadbeef".to_string(),
            checksum: checksum.clone(),
            folder_id: Some(999_999_999),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    );
    if missing.is_ok() {
        return Err("missing folder_id should reject".to_string());
    }

    let cross_org = create_document(
        ctx,
        local.organization_id,
        Some(local.company_id),
        CreateDocumentParams {
            name: "DOC-006 Cross Org Doc".to_string(),
            description: None,
            file_name: "doc.pdf".to_string(),
            file_size: 128,
            mimetype: "application/pdf".to_string(),
            url: "/api/documents/blobs/object/3/default/deadbeef".to_string(),
            checksum,
            folder_id: Some(foreign_folder_id),
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    );
    if cross_org.is_ok() {
        return Err("cross-org folder_id should reject".to_string());
    }
    Ok(())
}

/// DOC-008: create_document rejects an oversized file and a disallowed
/// mimetype, and accepts a valid combination.
pub fn test_documents_upload_rejects_oversized_and_disallowed_mimetype(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;

    let base =
        |name: &str, file_size: u64, mimetype: &str, checksum: String| CreateDocumentParams {
            name: name.to_string(),
            description: None,
            file_name: "doc.bin".to_string(),
            file_size,
            mimetype: mimetype.to_string(),
            url: "/api/documents/blobs/object/4/default/deadbeef".to_string(),
            checksum,
            folder_id: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        };

    let oversized = create_document(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        base(
            "DOC-008 Oversized",
            51 * 1024 * 1024,
            "application/pdf",
            "c".repeat(64),
        ),
    );
    if oversized.is_ok() {
        return Err("oversized file_size should reject".to_string());
    }

    let disallowed = create_document(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        base(
            "DOC-008 Disallowed Mime",
            128,
            "application/x-msdownload",
            "d".repeat(64),
        ),
    );
    if disallowed.is_ok() {
        return Err("disallowed mimetype should reject".to_string());
    }

    create_document(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        base("DOC-008 Valid", 1024, "application/pdf", "e".repeat(64)),
    )?;
    if !ctx
        .db
        .document()
        .iter()
        .any(|d| d.organization_id == fixture.organization_id && d.name == "DOC-008 Valid")
    {
        return Err("valid document was not persisted".to_string());
    }
    Ok(())
}

/// Replay evidence must survive live metadata edits and removal of every document row.
pub fn test_documents_submission_receipt_replay(ctx: &ReducerContext) -> Result<(), String> {
    use crate::core::persistence::{organization_commit, organization_row_change};
    use crate::forms::record_creation::record_creation_receipt;
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let key = "a".repeat(32);
    let params = CreateDocumentParams {
        name: "Receipt source".into(),
        description: None,
        file_name: "farm.csv".into(),
        file_size: 4,
        mimetype: "text/csv".into(),
        url: format!(
            "/api/documents/blobs/object/{org}/default/{}",
            "b".repeat(32)
        ),
        checksum: "c".repeat(64),
        folder_id: None,
        res_model: None,
        res_id: None,
        partner_id: None,
        tag_ids: vec![],
        is_favorite: false,
        classification_id: None,
        retention_days: None,
        fiscal_kind: None,
        residency_region: None,
        metadata: Some(serde_json::json!({"uploadSubmissionId":key}).to_string()),
    };
    let before = ctx.db.document().document_by_org().filter(&org).count();
    create_document(ctx, org, Some(company), params.clone())?;
    let receipt_key = format!("{org}:{company}:document:{key}");
    let receipt = ctx
        .db
        .record_creation_receipt()
        .id()
        .find(&receipt_key)
        .ok_or("missing canonical document creation receipt")?;
    if receipt.created_by != ctx.sender() || receipt.payload_hash.is_empty() {
        return Err("invalid document receipt provenance".into());
    }
    create_document(ctx, org, Some(company), params.clone())?;
    if ctx.db.document().document_by_org().filter(&org).count() != before + 1 {
        return Err("document replay created another record".into());
    }
    let doc = ctx
        .db
        .document()
        .id()
        .find(&receipt.record_id)
        .ok_or("created document missing")?;
    ctx.db.document().id().update(Document {
        metadata: Some("{\"note\":\"later edit\"}".into()),
        ..doc
    });
    create_document(ctx, org, Some(company), params.clone())?;
    let mut changed = params.clone();
    changed.name = "Changed request".into();
    if create_document(ctx, org, Some(company), changed).is_ok() {
        return Err("changed submission request was accepted".into());
    }
    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&org)
        .filter(|row| row.correlation_id == receipt_key)
        .collect();
    if commits.len() != 1 {
        return Err("document receipt replay changed durable commit count".into());
    }
    let changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .organization_row_change_by_organization()
        .filter(&org)
        .filter(|row| row.commit_sequence == commits[0].sequence)
        .collect();
    for table in [
        "document",
        "document_version",
        "record_creation_receipt",
        "business_change",
        "audit_log",
    ] {
        if changes.iter().filter(|row| row.table_name == table).count() != 1 {
            return Err(format!("document save omitted durable {table}"));
        }
    }
    let versions: Vec<_> = ctx
        .db
        .document_version()
        .version_by_document()
        .filter(&receipt.record_id)
        .collect();
    for version in versions {
        ctx.db.document_version().id().delete(&version.id);
    }
    ctx.db.document().id().delete(&receipt.record_id);
    if create_document(ctx, org, Some(company), params).is_ok() {
        return Err("purged document freed its submission key".into());
    }
    if ctx.db.document().document_by_org().filter(&org).count() != before {
        return Err("purged submission was recreated".into());
    }
    Ok(())
}
