//! Dev seed section: `meta_workflow`.

use super::helpers::seed_published_workflow;
use super::state::{SeedRef, SeedState};
use crate::forms::{
    form_config, form_config_field, form_role_config, user_custom_field, FieldOption, FieldType,
    FieldValidation, FieldWidth, FormConfig, FormConfigField, FormRoleConfig, UserCustomField,
};
use crate::integrations::google_drive::{
    google_drive_connection, DriveConflictPolicy, GoogleDriveConnection, SyncDirection,
};
use crate::integrations::whatsapp_business::{
    whatsapp_business_account, VerificationLevel, VerificationStatus, WhatsAppBusinessAccount,
};
use crate::proposals::proposals::{
    proposal, proposal_comment, proposal_line_item, proposal_presence, proposal_section,
    proposal_source_doc, proposal_version, Proposal, ProposalComment, ProposalLineItem,
    ProposalPresence, ProposalSection, ProposalSourceDoc, ProposalStatus, ProposalVersion,
    SectionStatus,
};
use crate::types::{IntegrationStatus, SyncStatus};
use crate::workflow::definitions::{
    workflow_version, ConditionComparison, ConditionFieldDefinition, ConditionInstruction,
    ConditionProgram, ConditionValue, ConditionValueType, WorkflowVersionStatus,
};
use crate::workflow::evaluator::{canonical_condition_snapshot_hash, ConditionSnapshot};
use crate::workflow::runtime::{start_workflow, StartWorkflowParams};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_meta_workflow(
    ctx: &ReducerContext,
    state: &mut SeedState,
) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let owner_role = state.owner_role;
    let company_id = state.company_id;
    let contact_acme = state.contact_acme;
    let product_laptop = &state.product_laptop;
    let so1 = state.so1;
    let folder_contracts = state.folder_contracts;

    // ── 15.2 Forms / integrations / proposals / workflow ─────────────────────
    let form_config = ctx.db.form_config().insert(FormConfig {
        id: 0,
        organization_id: org_id,
        module_id: "crm".to_string(),
        form_id: "seed-lead-intake".to_string(),
        name: "Seed Lead Intake".to_string(),
        description: "Coverage seed form".to_string(),
        is_active: true,
        is_system_default: false,
        config_version: 1,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: seeder,
        updated_by: seeder,
    });
    ctx.db.form_config_field().insert(FormConfigField {
        id: 0,
        organization_id: form_config.organization_id,
        configuration_id: form_config.id,
        field_id: "budget_band".to_string(),
        name: "budget_band".to_string(),
        label: "Budget Band".to_string(),
        field_type: FieldType::Select,
        description: "Coverage seed field".to_string(),
        placeholder: "Select budget".to_string(),
        default_value: String::new(),
        options_json: serde_json::to_string(&vec![
            FieldOption {
                value: "small".to_string(),
                label: "Small".to_string(),
                color: Some("green".to_string()),
                icon: None,
            },
            FieldOption {
                value: "enterprise".to_string(),
                label: "Enterprise".to_string(),
                color: Some("blue".to_string()),
                icon: None,
            },
        ])
        .unwrap(),
        validation_json: serde_json::to_string(&FieldValidation {
            required: false,
            min_length: None,
            max_length: None,
            min: None,
            max: None,
            pattern: None,
            message: None,
        })
        .unwrap(),
        ai_suggestions_json: serde_json::to_string(&vec!["Ask about rollout timeline"]).unwrap(),
        order: 1,
        is_system: false,
        is_enabled: true,
        category: "seed".to_string(),
        show_in_list: true,
        width: FieldWidth::Half,
        section_id: "main".to_string(),
        visibility_json: String::new(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
    });
    ctx.db.form_role_config().insert(FormRoleConfig {
        id: 0,
        organization_id: form_config.organization_id,
        configuration_id: form_config.id,
        role_id: owner_role.id.to_string(),
        enabled_fields_json: serde_json::to_string(&vec!["budget_band"]).unwrap(),
        required_fields_json: serde_json::to_string(&Vec::<String>::new()).unwrap(),
        default_prompts_json: serde_json::to_string(&vec!["Capture budget context"]).unwrap(),
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
    });
    ctx.db.user_custom_field().insert(UserCustomField {
        id: 0,
        organization_id: org_id,
        user_id: seeder,
        configuration_id: form_config.id,
        field_id: "custom:vip_score".to_string(),
        field_data_json: "{\"name\":\"vip_score\",\"type\":\"Number\"}".to_string(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
    });

    ctx.db
        .google_drive_connection()
        .insert(GoogleDriveConnection {
            id: 0,
            organization_id: org_id,
            company_id: Some(company_id),
            name: "Demo Drive".to_string(),
            account_email: "docs@lumiere.demo".to_string(),
            account_id: "gd-demo-account".to_string(),
            credentials_reference: "vault://seed/google-drive".to_string(),
            root_folder_id: Some("root-demo".to_string()),
            shared_drive_id: None,
            sync_enabled: true,
            auto_sync_files: true,
            allowed_file_types: vec!["pdf".to_string(), "docx".to_string()],
            max_file_size_mb: 50,
            webhook_enabled: false,
            webhook_url: None,
            webhook_secret_reference: None,
            sync_direction: SyncDirection::Bidirectional,
            conflict_policy: DriveConflictPolicy::PreferRemote,
            sync_frequency_minutes: 30,
            last_sync_at: None,
            next_sync_at: None,
            status: IntegrationStatus::Active,
            sync_status: SyncStatus::Connected,
            last_error: None,
            error_count: 0,
            is_active: true,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            deleted_at: None,
            created_by: Some(seeder.to_hex().to_string()),
            metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
        });
    ctx.db
        .whatsapp_business_account()
        .insert(WhatsAppBusinessAccount {
            id: 0,
            organization_id: org_id,
            company_id: Some(company_id),
            name: "Demo WhatsApp".to_string(),
            phone_number: "+15550199".to_string(),
            phone_number_id: "wa-phone-id".to_string(),
            business_account_id: "wa-business-id".to_string(),
            display_name: "Lumiere Support".to_string(),
            credentials_reference: "vault://seed/whatsapp".to_string(),
            webhook_secret_reference: "vault://seed/whatsapp-webhook".to_string(),
            messaging_enabled: true,
            notifications_enabled: true,
            template_messaging_enabled: true,
            interactive_messaging_enabled: true,
            template_namespace: Some("lumiere_demo".to_string()),
            default_language: "en".to_string(),
            media_provider: Some("meta".to_string()),
            webhook_enabled: false,
            webhook_url: None,
            subscribed_webhook_events: vec!["messages".to_string()],
            daily_message_limit: 1000,
            messages_sent_today: 12,
            last_message_reset: Some(ctx.timestamp),
            verification_status: VerificationStatus::Approved,
            business_verification_level: VerificationLevel::BusinessVerified,
            quality_score: Some("GREEN".to_string()),
            quality_score_updated_at: Some(ctx.timestamp),
            status: IntegrationStatus::Active,
            sync_status: SyncStatus::Connected,
            last_health_check: Some(ctx.timestamp),
            last_error: None,
            error_count: 0,
            is_active: true,
            is_primary: true,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            deleted_at: None,
            created_by: Some(seeder.to_hex().to_string()),
            metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
        });

    let proposal = ctx.db.proposal().insert(Proposal {
        id: 0,
        organization_id: org_id,
        company_id,
        currency_id: usd_currency_id,
        title: "Acme Infrastructure Upgrade Proposal".to_string(),
        client_name: "Acme Corporation".to_string(),
        status: ProposalStatus::Draft,
        value: 125_000.0,
        deadline: Some(ctx.timestamp),
        description: Some("Coverage proposal record".to_string()),
        owner_id: seeder,
        version_count: 1,
        template_id: None,
        partner_id: Some(contact_acme.id),
        document_folder_id: Some(folder_contracts.id),
        award_approved_at: None,
        award_approved_by: None,
        sale_order_id: None,
        project_id: None,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    let proposal_section = ctx.db.proposal_section().insert(ProposalSection {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        title: "Executive Summary".to_string(),
        content: "We propose a phased infrastructure modernization program.".to_string(),
        status: SectionStatus::Draft,
        ai_suggestion: Some("Lead with ROI and implementation certainty.".to_string()),
        sequence: 10,
        word_count: 9,
        revision: 1,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
    });
    ctx.db.proposal_version().insert(ProposalVersion {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        version_number: 1,
        message: "Initial seeded draft".to_string(),
        sections_json:
            "[{\"title\":\"Executive Summary\",\"content\":\"We propose a phased infrastructure modernization program.\"}]"
                .to_string(),
        author_id: seeder,
        create_date: ctx.timestamp,
    });
    ctx.db.proposal_source_doc().insert(ProposalSourceDoc {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        name: "RFP.txt".to_string(),
        content: "Please provide implementation plan and pricing.".to_string(),
        doc_type: "uploaded".to_string(),
        word_count: 7,
        document_id: None,
        added_by: seeder,
        added_at: ctx.timestamp,
    });
    ctx.db.proposal_line_item().insert(ProposalLineItem {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        section_id: Some(proposal_section.id),
        product_id: product_laptop.id,
        product_name: product_laptop.name.clone(),
        product_variant_id: None,
        description: Some("Pilot hardware bundle".to_string()),
        quantity: 10.0,
        price_unit: 1200.0,
        subtotal: 12_000.0,
        discount: 0.0,
        sequence: 10,
        notes: Some("Coverage seed line item".to_string()),
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
    });
    ctx.db.proposal_presence().insert(ProposalPresence {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        section_id: Some(proposal_section.id),
        user_id: seeder,
        user_name: "Seed Admin".to_string(),
        cursor_position: Some(32),
        last_seen: ctx.timestamp,
    });
    ctx.db.proposal_comment().insert(ProposalComment {
        id: 0,
        organization_id: org_id,
        proposal_id: proposal.id,
        section_id: proposal_section.id,
        author_id: seeder,
        author_name: "Seed Admin".to_string(),
        content: "Expand this section with delivery milestones.".to_string(),
        parent_id: None,
        is_resolved: false,
        resolved_by: None,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
    });

    // Only orders explicitly flagged `ToApprove` route through the human
    // task; ordinary Draft/Sent confirmations (the entire e2e sales flow)
    // proceed directly. An unconditioned edge here would gate every
    // `confirm_sales_order` call in this org/company behind a human task
    // that no test ever resolves.
    let sales_gate_condition = ConditionProgram {
        instructions: vec![
            ConditionInstruction::LoadField("state".to_string()),
            ConditionInstruction::PushValue(ConditionValue::Code("ToApprove".to_string())),
            ConditionInstruction::Compare(ConditionComparison::Equal),
        ],
    };
    let sales_workflow_id = seed_published_workflow(
        ctx,
        org_id,
        company_id,
        "seed.sales-approval",
        "sale_order",
        "Seed Sales Approval",
        "Coverage workflow for sale orders",
        vec![
            ConditionFieldDefinition {
                field_key: "amount_total".to_string(),
                value_type: ConditionValueType::Money,
                nullable: false,
            },
            ConditionFieldDefinition {
                field_key: "max_discount_percent".to_string(),
                value_type: ConditionValueType::Decimal,
                nullable: false,
            },
            ConditionFieldDefinition {
                field_key: "state".to_string(),
                value_type: ConditionValueType::Code,
                nullable: false,
            },
        ],
        "confirm_sales_order",
        owner_role.id,
        Some(sales_gate_condition),
    )?;
    let sales_workflow_version = ctx
        .db
        .workflow_version()
        .workflow_version_by_workflow()
        .filter(&sales_workflow_id)
        .filter(|row| row.status == WorkflowVersionStatus::Published)
        .max_by_key(|row| row.version)
        .ok_or("seed sales workflow published version missing")?;
    let mut sales_snapshot = ConditionSnapshot {
        subject_model: "sale_order".to_string(),
        subject_id: so1.id,
        subject_revision_hash: String::new(),
        fields: Vec::new(),
    };
    sales_snapshot.subject_revision_hash = canonical_condition_snapshot_hash(&sales_snapshot)
        .map_err(|error| format!("cannot hash seed sales snapshot: {error}"))?;
    start_workflow(
        ctx,
        org_id,
        StartWorkflowParams {
            company_id,
            workflow_id: sales_workflow_id,
            workflow_version_id: sales_workflow_version.id,
            subject_model: "sale_order".to_string(),
            subject_id: so1.id,
            subject_revision_hash: sales_snapshot.subject_revision_hash,
            singleton_trigger_key: None,
            idempotency_key: format!("seed:sale-order:{}:start", so1.id),
            correlation_id: format!("seed:sale-order:{}", so1.id),
            causation_id: None,
        },
    )?;

    seed_published_workflow(
        ctx,
        org_id,
        company_id,
        "seed.ai-action-approval",
        "ai_action_draft",
        "AI Action Approval",
        "Human approval workflow for AI-proposed ERP mutations",
        vec![
            ConditionFieldDefinition {
                field_key: "params_json".to_string(),
                value_type: ConditionValueType::Text,
                nullable: false,
            },
            ConditionFieldDefinition {
                field_key: "reducer_name".to_string(),
                value_type: ConditionValueType::Code,
                nullable: false,
            },
            ConditionFieldDefinition {
                field_key: "summary".to_string(),
                value_type: ConditionValueType::Text,
                nullable: false,
            },
        ],
        "approve_ai_action_draft",
        owner_role.id,
        None,
    )?;

    state.proposal = SeedRef { id: proposal.id };

    Ok(())
}
