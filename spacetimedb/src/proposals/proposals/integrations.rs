use crate::core::cold_tier_identity::require_active_service_identity;
use crate::documents::documents::document;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    ensure_version_belongs_to_proposal, load_integration_intent_scoped, load_proposal_scoped,
    merge_json_object_metadata, PROPOSAL_INTEGRATION_WORKER_SERVICE,
};
use super::params::{
    AnswerProposalClarificationParams, CompleteProposalIntegrationIntentParams,
    CreateProposalClarificationParams, CreateProposalIntegrationIntentParams,
    FailProposalIntegrationIntentParams, LinkProposalVersionEsignParams,
};
use super::tables::{
    proposal, proposal_clarification, proposal_integration_intent, ProposalClarification,
    ProposalIntegrationIntent, ProposalIntentType, ProposalStatus,
};

#[reducer]
pub fn create_proposal_integration_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: CreateProposalIntegrationIntentParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let intent_type = ProposalIntentType::from_str(&params.intent_type)?;
    if params.idempotency_key.trim().is_empty() {
        return Err("idempotency_key is required".to_string());
    }

    if let Some(existing) = ctx
        .db
        .proposal_integration_intent()
        .proposal_intent_by_key()
        .filter(&params.idempotency_key)
        .find(|i| i.organization_id == organization_id)
    {
        if existing.proposal_id == proposal_id {
            return Ok(());
        }
        return Err("idempotency_key already used for another proposal".to_string());
    }

    if let Some(version_id) = params.proposal_version_id {
        ensure_version_belongs_to_proposal(ctx, proposal_id, version_id)?;
    }

    let row = ctx
        .db
        .proposal_integration_intent()
        .insert(ProposalIntegrationIntent {
            id: 0,
            organization_id,
            company_id,
            proposal_id,
            proposal_version_id: params.proposal_version_id,
            intent_type: intent_type.as_str().to_string(),
            status: "pending".to_string(),
            idempotency_key: params.idempotency_key,
            payload: params.payload,
            result_document_id: None,
            last_error: None,
            attempt_count: 0,
            applied_at: None,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: params.metadata,
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_integration_intent",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({ "intent_type": intent_type.as_str(), "status": "pending" }).to_string(),
            ),
            changed_fields: vec!["intent_type".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn complete_proposal_integration_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
    params: CompleteProposalIntegrationIntentParams,
) -> Result<(), String> {
    require_active_service_identity(ctx, organization_id, PROPOSAL_INTEGRATION_WORKER_SERVICE)?;
    let intent = load_integration_intent_scoped(ctx, organization_id, company_id, intent_id)?;
    if intent.status != "pending" {
        return Err(format!(
            "Proposal integration intent cannot be completed from status '{}'",
            intent.status
        ));
    }
    if let Some(doc_id) = params.result_document_id {
        let doc = ctx
            .db
            .document()
            .id()
            .find(&doc_id)
            .ok_or("Result document not found")?;
        if doc.organization_id != organization_id
            || doc.company_id.is_some_and(|cid| cid != company_id)
        {
            return Err("Result document does not belong to this company".to_string());
        }
    }

    ctx.db
        .proposal_integration_intent()
        .id()
        .update(ProposalIntegrationIntent {
            status: "completed".to_string(),
            result_document_id: params.result_document_id.or(intent.result_document_id),
            applied_at: Some(ctx.timestamp),
            attempt_count: intent.attempt_count.saturating_add(1),
            last_error: None,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: params.metadata.or(intent.metadata.clone()),
            ..intent
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_integration_intent",
            record_id: intent_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "status": "completed" }).to_string()),
            changed_fields: vec!["status".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn fail_proposal_integration_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
    params: FailProposalIntegrationIntentParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let intent = load_integration_intent_scoped(ctx, organization_id, company_id, intent_id)?;

    ctx.db
        .proposal_integration_intent()
        .id()
        .update(ProposalIntegrationIntent {
            status: "failed".to_string(),
            last_error: Some(params.last_error.clone()),
            attempt_count: intent.attempt_count.saturating_add(1),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: params.metadata.or(intent.metadata.clone()),
            ..intent
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_integration_intent",
            record_id: intent_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                json!({ "status": "failed", "last_error": params.last_error }).to_string(),
            ),
            changed_fields: vec!["status".into(), "last_error".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn create_proposal_clarification(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: CreateProposalClarificationParams,
) -> Result<(), String> {
    // Portal principals use write on submitted proposals only; internal staff use write always.
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    if params.is_portal_principal && proposal.status != ProposalStatus::Submitted {
        return Err("Portal clarifications are only allowed on Submitted proposals".to_string());
    }
    if params.question.trim().is_empty() {
        return Err("question is required".to_string());
    }

    let row = ctx
        .db
        .proposal_clarification()
        .insert(ProposalClarification {
            id: 0,
            organization_id,
            company_id,
            proposal_id,
            author_name: params.author_name,
            author_email: params.author_email,
            is_portal_principal: params.is_portal_principal,
            question: params.question,
            answer: None,
            answered_by: None,
            answered_at: None,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_clarification",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({ "is_portal_principal": params.is_portal_principal }).to_string(),
            ),
            changed_fields: vec!["question".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn answer_proposal_clarification(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    clarification_id: u64,
    params: AnswerProposalClarificationParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let row = ctx
        .db
        .proposal_clarification()
        .id()
        .find(&clarification_id)
        .ok_or("Clarification not found")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, row.proposal_id)?;
    if params.answer.trim().is_empty() {
        return Err("answer is required".to_string());
    }

    ctx.db
        .proposal_clarification()
        .id()
        .update(ProposalClarification {
            answer: Some(params.answer),
            answered_by: Some(ctx.sender()),
            answered_at: Some(ctx.timestamp),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..row
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_clarification",
            record_id: clarification_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "answered": true }).to_string()),
            changed_fields: vec!["answer".into()],
            metadata: None,
        },
    );
    Ok(())
}

/// Link a document e-sign request to a proposal version (stores ids in signature metadata + intent).
#[reducer]
pub fn link_proposal_version_esign(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: LinkProposalVersionEsignParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    ensure_version_belongs_to_proposal(ctx, proposal_id, params.proposal_version_id)?;

    let merged_meta = merge_json_object_metadata(
        json!({
            "proposal_id": proposal_id,
            "proposal_version_id": params.proposal_version_id,
            "linked_by": "link_proposal_version_esign",
        }),
        params.metadata.as_deref(),
    );

    crate::documents::esign::create_document_signature_request(
        ctx,
        organization_id,
        params.document_id,
        crate::documents::esign::CreateDocumentSignatureRequestParams {
            provider: params.provider,
            external_envelope_id: params.external_envelope_id,
            signers_json: params.signers_json,
            metadata: Some(merged_meta.clone()),
        },
    )?;

    // Also record an esign intent for worker observability.
    let key = format!(
        "esign-{}-{}-{}",
        proposal_id,
        params.proposal_version_id,
        ctx.timestamp
            .to_duration_since_unix_epoch()
            .unwrap_or_default()
            .as_micros()
    );
    create_proposal_integration_intent(
        ctx,
        organization_id,
        company_id,
        proposal_id,
        CreateProposalIntegrationIntentParams {
            proposal_version_id: Some(params.proposal_version_id),
            intent_type: "esign_request".to_string(),
            idempotency_key: key,
            payload: merged_meta,
            metadata: Some(json!({ "document_id": params.document_id }).to_string()),
        },
    )?;

    Ok(())
}
