//! Shared helper functions for dev seed reducers (workflows, AI skills, posted payments).

use crate::accounting::journal_entries::{account_move, AccountMove};
use crate::accounting::payments::{
    account_payment, insert_balanced_payment_lines_and_post, AccountPayment,
};
use crate::ai::skill_registry::{
    ai_skill_certification_environment, ai_skill_fixture, certification_environment_fingerprint,
    AiSkillCertificationEnvironment, AiSkillFixture,
};
use crate::ai::skills::{ai_skill, AiSkill};
use crate::core::organization::company;
use crate::core::reference::{document_sequence, DocumentSequence};
use crate::types::{AccountMoveState, MoveType, PaymentState};
use crate::workflow::definitions::{
    create_workflow, publish_workflow_version, upsert_workflow_edge, upsert_workflow_node,
    workflow, workflow_version, ConditionFieldDefinition, ConditionInstruction, ConditionProgram,
    CreateWorkflowParams, UpsertWorkflowEdgeParams, UpsertWorkflowNodeParams,
    WorkflowActionReference, WorkflowBranchKind, WorkflowHumanTaskKind, WorkflowNodeKind,
    WorkflowTaskAssignment, WorkflowTaskPolicy, WorkflowTrigger, WorkflowVersionStatus,
};
use spacetimedb::{Identity, ReducerContext, Table};

pub(super) fn require_dev_reducers_enabled() -> Result<(), String> {
    let enabled = option_env!("LUMIERE_ENABLE_DEV_REDUCERS")
        .is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"));
    if enabled {
        Ok(())
    } else {
        Err("Dev seed reducers are disabled in this build".to_string())
    }
}

/// Insert an organization document counter only when missing (domain tests may create JRNL/PAY
/// before seed runs).
pub(super) fn ensure_document_sequence(
    ctx: &ReducerContext,
    organization_id: u64,
    doc_type: &str,
    next_number: u64,
) {
    let key = doc_type.to_string();
    if ctx
        .db
        .document_sequence()
        .document_sequence_by_organization_and_type()
        .filter((&organization_id, &key))
        .next()
        .is_none()
    {
        ctx.db.document_sequence().insert(DocumentSequence {
            sequence_key: format!("{organization_id}:{doc_type}"),
            organization_id,
            doc_type: key,
            next_number,
        });
    }
}

pub(super) fn seed_published_workflow(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workflow_key: &str,
    model: &str,
    name: &str,
    description: &str,
    snapshot_fields: Vec<ConditionFieldDefinition>,
    action_key: &str,
    candidate_role_id: u64,
    gate_condition: Option<ConditionProgram>,
) -> Result<u64, String> {
    create_workflow(
        ctx,
        organization_id,
        Some(company_id),
        CreateWorkflowParams {
            workflow_key: workflow_key.to_string(),
            model: model.to_string(),
            name: name.to_string(),
            description: Some(description.to_string()),
            trigger: WorkflowTrigger::Manual,
            schema_version: 1,
            snapshot_fields,
            metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
        },
    )?;
    let workflow = ctx
        .db
        .workflow()
        .workflow_by_org()
        .filter(&organization_id)
        .find(|row| row.company_id == Some(company_id) && row.workflow_key.as_str() == workflow_key)
        .ok_or("seed workflow missing after create")?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_workflow()
        .filter(&workflow.id)
        .find(|row| row.status == WorkflowVersionStatus::Draft)
        .ok_or("seed workflow draft missing")?;

    for (expected_revision, node_key, node_name, kind, sequence) in [
        (1_u64, "start", "Start", WorkflowNodeKind::Start, 1_u32),
        (
            2_u64,
            "approval",
            "Approval",
            WorkflowNodeKind::HumanTask,
            2_u32,
        ),
        (3_u64, "action", "Action", WorkflowNodeKind::Action, 3_u32),
        (4_u64, "approved", "Approved", WorkflowNodeKind::End, 4_u32),
        (5_u64, "rejected", "Rejected", WorkflowNodeKind::End, 5_u32),
    ] {
        upsert_workflow_node(
            ctx,
            organization_id,
            version.id,
            expected_revision,
            UpsertWorkflowNodeParams {
                node_key: node_key.to_string(),
                name: node_name.to_string(),
                kind: kind.clone(),
                sequence,
                split_kind: WorkflowBranchKind::None,
                join_kind: WorkflowBranchKind::None,
                action: (kind == WorkflowNodeKind::Action).then(|| WorkflowActionReference {
                    action_key: action_key.to_string(),
                    input_schema_version: 1,
                    input: Vec::new(),
                }),
                task_policy: (kind == WorkflowNodeKind::HumanTask).then(|| WorkflowTaskPolicy {
                    kind: WorkflowHumanTaskKind::ApproveReject,
                    assignment: WorkflowTaskAssignment::AnyCandidate,
                    candidate_role_ids: vec![candidate_role_id],
                    candidate_group_ids: Vec::new(),
                    candidate_unit_ids: Vec::new(),
                    require_comment_on_reject: true,
                }),
                timer_policy: None,
                retry_policy: None,
                subflow: None,
                metadata: Some("{\"seed\":true}".to_string()),
            },
        )?;
    }
    // When gated, "start" needs exactly one matching outgoing edge for every possible
    // subject state: the conditional edge to "approval", plus a bypass edge straight to
    // "action" with the negated condition — otherwise a non-matching state (e.g. Draft,
    // when the gate only fires for ToApprove) leaves zero matching edges and the gate
    // engine errors ("unsupported structured branching") instead of allowing direct
    // execution.
    let bypass_condition = gate_condition.clone().map(|mut program| {
        program.instructions.push(ConditionInstruction::Not);
        program
    });
    let mut edges = vec![
        (
            0_u32,
            "start-approval".to_string(),
            "start".to_string(),
            "approval".to_string(),
            None,
            gate_condition.clone(),
        ),
        (
            1_u32,
            "approval-action".to_string(),
            "approval".to_string(),
            "action".to_string(),
            Some("approved"),
            None,
        ),
        (
            2_u32,
            "approval-rejected".to_string(),
            "approval".to_string(),
            "rejected".to_string(),
            Some("rejected"),
            None,
        ),
        (
            3_u32,
            "action-approved".to_string(),
            "action".to_string(),
            "approved".to_string(),
            None,
            None,
        ),
    ];
    if let Some(bypass) = bypass_condition {
        edges.push((
            4_u32,
            "start-action-bypass".to_string(),
            "start".to_string(),
            "action".to_string(),
            None,
            Some(bypass),
        ));
    }
    let final_revision = edges.len() as u64 + 6;
    for (index, edge_key, from, to, signal, condition) in edges {
        upsert_workflow_edge(
            ctx,
            organization_id,
            version.id,
            u64::from(index) + 6,
            UpsertWorkflowEdgeParams {
                edge_key: edge_key.clone(),
                from_node_key: from,
                to_node_key: to,
                sequence: index + 1,
                signal_key: signal.map(str::to_string),
                condition,
                metadata: Some("{\"seed\":true}".to_string()),
            },
        )?;
    }
    publish_workflow_version(ctx, organization_id, version.id, final_revision)?;
    Ok(workflow.id)
}

pub(super) fn seed_system_skill(
    ctx: &ReducerContext,
    skill_key: &str,
    name: &str,
    description: &str,
    category: &str,
    required_tools: Vec<String>,
    optional_tools: Vec<String>,
    prompt_template: &str,
    dataset_specs: Option<String>,
    allowed_action_drafts: Vec<String>,
) -> AiSkill {
    if let Some(existing) = ctx
        .db
        .ai_skill()
        .ai_skill_by_org()
        .filter(&0_u64)
        .find(|row| row.skill_key == skill_key)
    {
        return existing;
    }

    ctx.db.ai_skill().insert(AiSkill {
        id: 0,
        organization_id: 0,
        skill_key: skill_key.to_string(),
        name: name.to_string(),
        description: Some(description.to_string()),
        category: category.to_string(),
        prompt_template: prompt_template.to_string(),
        required_tools,
        optional_tools,
        default_max_steps: 5,
        default_max_tool_calls: 12,
        output_schema: Some(
            r#"{"type":"object","properties":{"summary":{"type":"string"}}}"#.to_string(),
        ),
        config_schema: Some(
            r#"{"type":"object","properties":{"default_limit":{"type":"integer"},"max_snapshots":{"type":"integer"}}}"#
                .to_string(),
        ),
        dataset_specs,
        allowed_action_drafts,
        is_active: true,
        is_system: true,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"scope\":\"system\"}".to_string()),
    })
}

/// Register a repository-owned control and an offline example, never a tenant
/// version, certificate or release. Deployment supplies its executable policy.
pub(super) fn seed_builtin_harness_skill(
    ctx: &ReducerContext,
    org_id: u64,
    seeder: Identity,
    skill_key: &str,
    name: &str,
    description: &str,
    fixture_input: &str,
    fixture_output: &str,
) {
    let skill = seed_system_skill(
        ctx,
        skill_key,
        name,
        description,
        "operations",
        vec!["named_resource_read".to_string()],
        vec![],
        "You are a reviewed, green, read-only distributor control. Summarize only the scoped operational records and request human review; never mutate ERP records.",
        None,
        vec![],
    );
    let fixture = ctx.db.ai_skill_fixture().insert(AiSkillFixture {
        id: 0,
        fixture_key: format!("{org_id}:{}:{skill_key}-smoke", skill.id),
        organization_id: org_id,
        skill_id: skill.id,
        name: format!("{name} smoke"),
        description: Some("Canonical Phase 5 distributor control output".to_string()),
        input_json: fixture_input.to_string(),
        expected_output_json: fixture_output.to_string(),
        created_by: seeder,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    seed_ai_skill_certification_environment(
        ctx,
        org_id,
        skill.id,
        &fixture,
        seeder,
        &format!("{skill_key}-smoke-v1"),
        "{}",
        "{}",
        "synthetic-empty-v1",
    );
}

pub(super) fn seed_ai_skill_certification_environment(
    ctx: &ReducerContext,
    organization_id: u64,
    skill_id: u64,
    fixture: &AiSkillFixture,
    seeder: Identity,
    key: &str,
    dataset_json: &str,
    virtual_files_json: &str,
    environment_name: &str,
) {
    let environment_fingerprint = certification_environment_fingerprint(
        organization_id,
        skill_id,
        fixture.id,
        dataset_json,
        virtual_files_json,
    );
    let _ = ctx
        .db
        .ai_skill_certification_environment()
        .insert(AiSkillCertificationEnvironment {
            id: 0,
            environment_key: format!("{organization_id}:{}:{key}", fixture.id),
            organization_id,
            skill_id,
            fixture_id: fixture.id,
            dataset_json: dataset_json.to_string(),
            virtual_files_json: virtual_files_json.to_string(),
            environment_fingerprint,
            created_by: seeder,
            created_at: ctx.timestamp,
            metadata: Some(format!(
                r#"{{"seed":true,"environment":"{environment_name}"}}"#
            )),
        });
}

/// Materialize seed payments through the same balanced posting helper as real
/// payments. Allocation is performed separately by the real reconciliation
/// reducers; a Paid fixture must never imply an empty or already-cleared move.
pub(crate) fn seed_posted_payment(
    ctx: &ReducerContext,
    payment: AccountPayment,
) -> Result<AccountPayment, String> {
    if payment.state != PaymentState::NotPaid || payment.move_id.is_some() {
        return Err("seed payment must start as an unposted draft".to_string());
    }
    let company_currency_id = ctx
        .db
        .company()
        .id()
        .find(&payment.company_id)
        .ok_or("seed payment company not found")?
        .currency_id;
    let amount = payment.amount;
    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id: payment.organization_id,
        name: payment.name.clone().ok_or("seed payment needs a name")?,
        ref_: payment.ref_.clone(),
        move_type: MoveType::Entry,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: payment.date,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: None,
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: payment.memo.clone(),
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(payment.partner_id),
        commercial_partner_id: Some(payment.partner_id),
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_user_id: None,
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id: payment.company_id,
        journal_id: payment.journal_id,
        currency_id: payment.currency_id,
        company_currency_id,
        amount_untaxed: amount,
        amount_tax: 0.0,
        amount_total: amount,
        amount_residual: 0.0,
        amount_untaxed_signed: amount,
        amount_tax_signed: 0.0,
        amount_total_signed: amount,
        amount_total_in_currency_signed: amount,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::Paid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });
    let (move_record, _, _) = insert_balanced_payment_lines_and_post(ctx, &payment, move_record)?;
    Ok(ctx.db.account_payment().id().update(AccountPayment {
        move_id: Some(move_record.id),
        state: PaymentState::Paid,
        ..payment
    }))
}
