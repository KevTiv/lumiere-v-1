use crate::core::business_changes::write_business_audit;
use crate::core::organization::require_company_in_organization;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{load_proposal_scoped, touch_proposal, validate_status_transition};
use super::params::{CreateProposalParams, RecordProposalBidDecisionParams, UpdateProposalParams};
use super::tables::{
    proposal, proposal_bid_decision, proposal_line_item, BidDecisionKind, Proposal,
    ProposalBidDecision, ProposalStatus,
};

// ============================================================================
// REDUCERS
// ============================================================================

#[reducer]
pub fn create_proposal(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateProposalParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    if params.title.trim().is_empty() {
        return Err("Title cannot be empty".to_string());
    }
    if params.currency_id == 0 {
        return Err("currency_id is required".to_string());
    }

    let row = ctx.db.proposal().insert(Proposal {
        id: 0,
        organization_id,
        company_id,
        currency_id: params.currency_id,
        title: params.title.clone(),
        client_name: params.client_name,
        status: ProposalStatus::Draft,
        value: params.value,
        deadline: params.deadline,
        description: params.description,
        owner_id: ctx.sender(),
        version_count: 0,
        template_id: params.template_id,
        partner_id: params.partner_id,
        document_folder_id: params.document_folder_id,
        award_approved_at: None,
        award_approved_by: None,
        sale_order_id: None,
        project_id: None,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_proposal",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({
                    "title": row.title,
                    "company_id": company_id,
                    "currency_id": row.currency_id,
                    "value": row.value,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "title".into(),
                "company_id".into(),
                "currency_id".into(),
                "value".into(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn update_proposal(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: UpdateProposalParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    let old = json!({
        "title": proposal.title,
        "client_name": proposal.client_name,
        "value": proposal.value,
        "currency_id": proposal.currency_id,
    })
    .to_string();

    let mut changed = Vec::new();
    let title = if let Some(t) = params.title {
        changed.push("title".into());
        t
    } else {
        proposal.title.clone()
    };
    let client_name = if let Some(c) = params.client_name {
        changed.push("client_name".into());
        c
    } else {
        proposal.client_name.clone()
    };
    let currency_id = if let Some(c) = params.currency_id {
        if c == 0 {
            return Err("currency_id is required".to_string());
        }
        changed.push("currency_id".into());
        c
    } else {
        proposal.currency_id
    };
    // Manual value only when no line items (lines own the total).
    let has_lines = ctx
        .db
        .proposal_line_item()
        .line_item_by_proposal()
        .filter(&proposal_id)
        .next()
        .is_some();
    let value = if let Some(v) = params.value {
        if has_lines {
            proposal.value
        } else {
            changed.push("value".into());
            v
        }
    } else {
        proposal.value
    };
    let deadline = if params.deadline.is_some() {
        changed.push("deadline".into());
        params.deadline
    } else {
        proposal.deadline
    };
    let description = if params.description.is_some() {
        changed.push("description".into());
        params.description
    } else {
        proposal.description.clone()
    };
    let template_id = if params.template_id.is_some() {
        changed.push("template_id".into());
        params.template_id
    } else {
        proposal.template_id
    };
    let partner_id = if params.partner_id.is_some() {
        changed.push("partner_id".into());
        params.partner_id
    } else {
        proposal.partner_id
    };
    let document_folder_id = if params.document_folder_id.is_some() {
        changed.push("document_folder_id".into());
        params.document_folder_id
    } else {
        proposal.document_folder_id
    };
    let metadata = if params.metadata.is_some() {
        changed.push("metadata".into());
        params.metadata
    } else {
        proposal.metadata.clone()
    };

    let updated = Proposal {
        title,
        client_name,
        currency_id,
        value,
        deadline,
        description,
        template_id,
        partner_id,
        document_folder_id,
        metadata,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    };
    ctx.db.proposal().id().update(updated.clone());

    write_business_audit(
        ctx,
        organization_id,
        "update_proposal",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: Some(old),
            new_values: Some(
                json!({
                    "title": updated.title,
                    "client_name": updated.client_name,
                    "value": updated.value,
                    "currency_id": updated.currency_id,
                })
                .to_string(),
            ),
            changed_fields: changed,
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn update_proposal_status(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    status: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let new_status = ProposalStatus::from_str(&status)?;
    validate_status_transition(ctx, &proposal, &proposal.status, &new_status)?;

    let old_status = proposal.status.as_str().to_string();
    // Clear award approval when leaving Submitted without awarding.
    let clear_approval = new_status != ProposalStatus::Awarded
        && new_status != ProposalStatus::Submitted
        && proposal.award_approved_at.is_some();

    ctx.db.proposal().id().update(Proposal {
        status: new_status.clone(),
        award_approved_at: if clear_approval {
            None
        } else {
            proposal.award_approved_at
        },
        award_approved_by: if clear_approval {
            None
        } else {
            proposal.award_approved_by
        },
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_proposal_status",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: Some(json!({ "status": old_status }).to_string()),
            new_values: Some(json!({ "status": new_status.as_str() }).to_string()),
            changed_fields: vec!["status".into()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// SoD gate: mark Submitted proposal approved for award.
#[reducer]
pub fn approve_proposal(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "approve")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    if proposal.status != ProposalStatus::Submitted {
        return Err("Only Submitted proposals can be approved for award".to_string());
    }
    if proposal.award_approved_at.is_some() {
        return Err("Proposal is already approved for award".to_string());
    }
    if proposal.create_uid == ctx.sender() {
        return Err("cannot approve your own proposal for award".to_string());
    }

    ctx.db.proposal().id().update(Proposal {
        award_approved_at: Some(ctx.timestamp),
        award_approved_by: Some(ctx.sender()),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });

    write_business_audit(
        ctx,
        organization_id,
        "approve_proposal",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "award_approved": true }).to_string()),
            changed_fields: vec!["award_approved_at".into(), "award_approved_by".into()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn record_proposal_bid_decision(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: RecordProposalBidDecisionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let decision = BidDecisionKind::from_str(&params.decision)?;
    if params.rationale.trim().is_empty() {
        return Err("Bid decision rationale is required".to_string());
    }

    let row = ctx.db.proposal_bid_decision().insert(ProposalBidDecision {
        id: 0,
        organization_id,
        company_id,
        proposal_id,
        decision: decision.clone(),
        rationale: params.rationale.clone(),
        decided_by: ctx.sender(),
        decided_at: ctx.timestamp,
    });

    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_bid_decision",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({
                    "proposal_id": proposal_id,
                    "decision": decision.as_str(),
                    "rationale": params.rationale,
                })
                .to_string(),
            ),
            changed_fields: vec!["decision".into(), "rationale".into()],
            metadata: None,
        },
    );

    Ok(())
}
