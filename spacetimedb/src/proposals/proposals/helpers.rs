use crate::core::organization::require_company_in_organization;
use serde_json::json;
use spacetimedb::{ReducerContext, Table};

use super::tables::{
    proposal, proposal_bid_decision, proposal_compliance_requirement, proposal_integration_intent,
    proposal_line_item, proposal_section, proposal_version, BidDecisionKind, Proposal,
    ProposalIntegrationIntent, ProposalStatus,
};

const MAX_SOURCE_DOC_CHARS: usize = 100_000;
pub(super) const PROPOSAL_INTEGRATION_WORKER_SERVICE: &str = "proposal_integration_worker";

// ============================================================================
// HELPERS
// ============================================================================

pub(crate) fn load_proposal_scoped(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
) -> Result<Proposal, String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let proposal = ctx
        .db
        .proposal()
        .id()
        .find(&proposal_id)
        .ok_or_else(|| format!("Proposal {} not found", proposal_id))?;
    if proposal.organization_id != organization_id {
        return Err("Proposal does not belong to this organization".to_string());
    }
    if proposal.company_id != company_id {
        return Err("Proposal does not belong to this company".to_string());
    }
    Ok(proposal)
}

pub(super) fn line_subtotal(quantity: f64, price_unit: f64, discount: f64) -> f64 {
    quantity * price_unit * (1.0 - discount / 100.0)
}

pub(super) fn recompute_proposal_value(ctx: &ReducerContext, proposal: Proposal) -> Proposal {
    let mut total = 0.0;
    let mut has_lines = false;
    for item in ctx
        .db
        .proposal_line_item()
        .line_item_by_proposal()
        .filter(&proposal.id)
    {
        has_lines = true;
        total += item.subtotal;
    }
    let value = if has_lines { total } else { proposal.value };
    let updated = Proposal {
        value,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    };
    ctx.db.proposal().id().update(updated.clone());
    updated
}

pub(super) fn validate_status_transition(
    ctx: &ReducerContext,
    proposal: &Proposal,
    from: &ProposalStatus,
    to: &ProposalStatus,
) -> Result<(), String> {
    let allowed = matches!(
        (from, to),
        (ProposalStatus::Draft, ProposalStatus::Review)
            | (ProposalStatus::Draft, ProposalStatus::Archived)
            | (ProposalStatus::Review, ProposalStatus::Draft)
            | (ProposalStatus::Review, ProposalStatus::Submitted)
            | (ProposalStatus::Review, ProposalStatus::Rejected)
            | (ProposalStatus::Submitted, ProposalStatus::Review)
            | (ProposalStatus::Submitted, ProposalStatus::Awarded)
            | (ProposalStatus::Submitted, ProposalStatus::Rejected)
            | (ProposalStatus::Awarded, ProposalStatus::Archived)
            | (ProposalStatus::Rejected, ProposalStatus::Archived)
            | (ProposalStatus::Rejected, ProposalStatus::Draft)
    );
    if !allowed {
        return Err(format!(
            "Invalid status transition {} → {}",
            from.as_str(),
            to.as_str()
        ));
    }

    if *to == ProposalStatus::Submitted {
        let decision = ctx
            .db
            .proposal_bid_decision()
            .bid_decision_by_proposal()
            .filter(&proposal.id)
            .max_by_key(|d| d.id);
        match decision.map(|d| d.decision) {
            Some(BidDecisionKind::Bid) => {}
            Some(BidDecisionKind::NoBid) => {
                return Err("Cannot submit proposal after a no-bid decision".to_string());
            }
            Some(BidDecisionKind::Undecided) | None => {
                return Err("Record a bid decision before submitting".to_string());
            }
        }
        assert_compliance_ready_for_submit(ctx, proposal.id)?;
    }

    if *to == ProposalStatus::Awarded && proposal.award_approved_at.is_none() {
        return Err("Proposal must be approved for award before Awarded status".to_string());
    }

    Ok(())
}

pub(super) fn build_server_snapshot(ctx: &ReducerContext, proposal: &Proposal) -> String {
    let sections: Vec<_> = ctx
        .db
        .proposal_section()
        .proposal_section_by_proposal()
        .filter(&proposal.id)
        .map(|s| {
            json!({
                "id": s.id,
                "title": s.title,
                "content": s.content,
                "status": s.status.as_str(),
                "sequence": s.sequence,
                "word_count": s.word_count,
                "revision": s.revision,
                "ai_suggestion": s.ai_suggestion,
            })
        })
        .collect();
    let line_items: Vec<_> = ctx
        .db
        .proposal_line_item()
        .line_item_by_proposal()
        .filter(&proposal.id)
        .map(|l| {
            json!({
                "id": l.id,
                "section_id": l.section_id,
                "product_id": l.product_id,
                "product_name": l.product_name,
                "quantity": l.quantity,
                "price_unit": l.price_unit,
                "discount": l.discount,
                "subtotal": l.subtotal,
                "sequence": l.sequence,
                "notes": l.notes,
                "description": l.description,
            })
        })
        .collect();
    json!({
        "sections": sections,
        "line_items": line_items,
        "value": proposal.value,
        "currency_id": proposal.currency_id,
        "company_id": proposal.company_id,
    })
    .to_string()
}

pub(super) fn ensure_source_doc_size(content: &str) -> Result<(), String> {
    if content.len() > MAX_SOURCE_DOC_CHARS {
        return Err(format!(
            "Source document content exceeds {} characters — store large files in documents and pass document_id",
            MAX_SOURCE_DOC_CHARS
        ));
    }
    Ok(())
}

pub(super) fn touch_proposal(ctx: &ReducerContext, proposal: Proposal) {
    ctx.db.proposal().id().update(Proposal {
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });
}

/// Blocks submit when any required compliance row is incomplete (waived rows OK).
fn assert_compliance_ready_for_submit(
    ctx: &ReducerContext,
    proposal_id: u64,
) -> Result<(), String> {
    let incomplete: Vec<String> = ctx
        .db
        .proposal_compliance_requirement()
        .compliance_by_proposal()
        .filter(&proposal_id)
        .filter(|r| r.is_required && !r.is_complete && !r.is_waived)
        .map(|r| r.requirement_key.clone())
        .collect();
    if incomplete.is_empty() {
        return Ok(());
    }
    Err(format!(
        "Compliance incomplete before submit: {}",
        incomplete.join(", ")
    ))
}

// ── Wave D/E helpers ─────────────────────────────────────────────────────────

pub(super) fn json_str_field(value: &serde_json::Value, keys: &[&str], default: &str) -> String {
    keys.iter()
        .find_map(|k| value.get(*k).and_then(|v| v.as_str()))
        .unwrap_or(default)
        .to_string()
}

pub(super) fn load_integration_intent_scoped(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    intent_id: u64,
) -> Result<ProposalIntegrationIntent, String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let intent = ctx
        .db
        .proposal_integration_intent()
        .id()
        .find(&intent_id)
        .ok_or("Integration intent not found")?;
    if intent.organization_id != organization_id || intent.company_id != company_id {
        return Err("Intent does not belong to this company".to_string());
    }
    Ok(intent)
}

pub(super) fn ensure_version_belongs_to_proposal(
    ctx: &ReducerContext,
    proposal_id: u64,
    version_id: u64,
) -> Result<(), String> {
    let version = ctx
        .db
        .proposal_version()
        .id()
        .find(&version_id)
        .ok_or("Proposal version not found")?;
    if version.proposal_id != proposal_id {
        return Err("Version does not belong to this proposal".to_string());
    }
    Ok(())
}

pub(super) fn merge_json_object_metadata(
    mut base: serde_json::Value,
    extra: Option<&str>,
) -> String {
    if let Some(raw) = extra {
        if let Ok(extra_val) = serde_json::from_str::<serde_json::Value>(raw) {
            if let (Some(base_obj), Some(extra_obj)) = (base.as_object_mut(), extra_val.as_object())
            {
                for (k, v) in extra_obj {
                    base_obj.insert(k.clone(), v.clone());
                }
            }
        }
    }
    base.to_string()
}
