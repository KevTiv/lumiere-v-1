use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::inventory::product::product;
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{line_subtotal, load_proposal_scoped, recompute_proposal_value};
use super::params::{AddProposalLineItemParams, UpdateProposalLineItemParams};
use super::tables::{
    proposal, proposal_comment, proposal_line_item, proposal_presence, proposal_section,
    ProposalComment, ProposalLineItem, ProposalPresence,
};

#[reducer]
pub fn add_proposal_line_item(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: AddProposalLineItemParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    // PRO-002: when section_id is provided, validate it exists and belongs to this proposal
    if let Some(sid) = params.section_id {
        let section = ctx
            .db
            .proposal_section()
            .id()
            .find(&sid)
            .ok_or_else(|| format!("Proposal section {} not found", sid))?;
        if section.proposal_id != proposal_id {
            return Err("Section does not belong to this proposal".to_string());
        }
    }

    // PRO-003: validate product_id exists in the org
    let prod = ctx
        .db
        .product()
        .id()
        .find(&params.product_id)
        .ok_or_else(|| format!("Product {} not found", params.product_id))?;
    if prod.organization_id != organization_id {
        return Err("Product does not belong to this organization".to_string());
    }
    // PRO-005: an archived product cannot be added to a proposal line.
    if !prod.active {
        return Err(format!("Product {} is archived", params.product_id));
    }

    let subtotal = line_subtotal(params.quantity, params.price_unit, params.discount);
    let sequence = ctx
        .db
        .proposal_line_item()
        .line_item_by_proposal()
        .filter(&proposal_id)
        .map(|item| item.sequence)
        .max()
        .unwrap_or(0)
        + 10;

    let row = ctx.db.proposal_line_item().insert(ProposalLineItem {
        id: 0,
        organization_id,
        proposal_id,
        section_id: params.section_id,
        product_id: params.product_id,
        product_name: params.product_name,
        product_variant_id: params.product_variant_id,
        description: params.description,
        quantity: params.quantity,
        price_unit: params.price_unit,
        subtotal,
        discount: params.discount,
        sequence,
        notes: params.notes,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
    });

    recompute_proposal_value(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_line_item",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({ "product_id": row.product_id, "subtotal": subtotal }).to_string(),
            ),
            changed_fields: vec!["product_id".into(), "quantity".into()],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn update_proposal_line_item(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    line_item_id: u64,
    params: UpdateProposalLineItemParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let item = ctx
        .db
        .proposal_line_item()
        .id()
        .find(&line_item_id)
        .ok_or_else(|| format!("Line item {} not found", line_item_id))?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, item.proposal_id)?;

    let quantity = params.quantity.unwrap_or(item.quantity);
    let price_unit = params.price_unit.unwrap_or(item.price_unit);
    let discount = params.discount.unwrap_or(item.discount);
    let notes = params.notes.or_else(|| item.notes.clone());
    let description = params.description.or_else(|| item.description.clone());
    let subtotal = line_subtotal(quantity, price_unit, discount);

    ctx.db.proposal_line_item().id().update(ProposalLineItem {
        quantity,
        price_unit,
        subtotal,
        discount,
        notes,
        description,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..item
    });

    recompute_proposal_value(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_line_item",
            record_id: line_item_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "subtotal": subtotal }).to_string()),
            changed_fields: vec!["quantity".into(), "price_unit".into(), "discount".into()],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn delete_proposal_line_item(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    line_item_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let item = ctx
        .db
        .proposal_line_item()
        .id()
        .find(&line_item_id)
        .ok_or_else(|| format!("Line item {} not found", line_item_id))?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, item.proposal_id)?;
    ctx.db.proposal_line_item().id().delete(&line_item_id);
    recompute_proposal_value(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_line_item",
            record_id: line_item_id,
            action: "DELETE",
            old_values: Some(json!({ "product_id": item.product_id }).to_string()),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn reorder_proposal_line_items(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    ordered_ids: Vec<u64>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    for (index, item_id) in ordered_ids.iter().enumerate() {
        if let Some(item) = ctx.db.proposal_line_item().id().find(item_id) {
            if item.proposal_id == proposal_id {
                ctx.db.proposal_line_item().id().update(ProposalLineItem {
                    sequence: (index as u32 + 1) * 10,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..item
                });
            }
        }
    }

    Ok(())
}

#[reducer]
pub fn update_proposal_presence(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    section_id: Option<u64>,
    user_name: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "read")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    let existing = ctx
        .db
        .proposal_presence()
        .presence_by_user()
        .filter(&ctx.sender())
        .find(|p| p.proposal_id == proposal_id);

    if let Some(row) = existing {
        ctx.db.proposal_presence().id().update(ProposalPresence {
            section_id,
            user_name,
            last_seen: ctx.timestamp,
            ..row
        });
    } else {
        ctx.db.proposal_presence().insert(ProposalPresence {
            id: 0,
            organization_id,
            proposal_id,
            section_id,
            user_id: ctx.sender(),
            user_name,
            cursor_position: None,
            last_seen: ctx.timestamp,
        });
    }

    Ok(())
}

#[reducer]
pub fn clear_proposal_presence(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "read")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    let ids: Vec<u64> = ctx
        .db
        .proposal_presence()
        .presence_by_user()
        .filter(&ctx.sender())
        .filter(|p| p.proposal_id == proposal_id)
        .map(|p| p.id)
        .collect();

    for id in ids {
        ctx.db.proposal_presence().id().delete(&id);
    }

    Ok(())
}

/// Remove stale presence rows older than `max_age_micros` (caller/worker driven).
#[reducer]
pub fn cleanup_stale_proposal_presence(
    ctx: &ReducerContext,
    organization_id: u64,
    max_age_micros: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let now = ctx
        .timestamp
        .to_duration_since_unix_epoch()
        .unwrap_or_default()
        .as_micros() as u64;
    let cutoff = now.saturating_sub(max_age_micros);

    let stale: Vec<u64> = ctx
        .db
        .proposal_presence()
        .iter()
        .filter(|p| p.organization_id == organization_id)
        .filter(|p| {
            let seen = p
                .last_seen
                .to_duration_since_unix_epoch()
                .unwrap_or_default()
                .as_micros() as u64;
            seen < cutoff
        })
        .map(|p| p.id)
        .collect();

    for id in stale {
        ctx.db.proposal_presence().id().delete(&id);
    }

    Ok(())
}

#[reducer]
pub fn add_proposal_comment(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    section_id: u64,
    content: String,
    parent_id: Option<u64>,
    author_name: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    if content.trim().is_empty() {
        return Err("Comment content cannot be empty".to_string());
    }
    // PRO-001: validate section_id exists and belongs to this proposal
    let section = ctx
        .db
        .proposal_section()
        .id()
        .find(&section_id)
        .ok_or_else(|| format!("Proposal section {} not found", section_id))?;
    if section.proposal_id != proposal_id {
        return Err("Section does not belong to this proposal".to_string());
    }
    // PRO-004: validate parent comment exists and belongs to this proposal
    if let Some(pid) = parent_id {
        let parent = ctx
            .db
            .proposal_comment()
            .id()
            .find(&pid)
            .ok_or_else(|| format!("Parent comment {} not found", pid))?;
        if parent.proposal_id != proposal_id {
            return Err("Parent comment does not belong to this proposal".to_string());
        }
    }

    let row = ctx.db.proposal_comment().insert(ProposalComment {
        id: 0,
        organization_id,
        proposal_id,
        section_id,
        author_id: ctx.sender(),
        author_name,
        content,
        parent_id,
        is_resolved: false,
        resolved_by: None,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_comment",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(json!({ "section_id": section_id }).to_string()),
            changed_fields: vec!["content".into()],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn resolve_proposal_comment(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    comment_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let comment = ctx
        .db
        .proposal_comment()
        .id()
        .find(&comment_id)
        .ok_or_else(|| format!("Comment {} not found", comment_id))?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, comment.proposal_id)?;

    ctx.db.proposal_comment().id().update(ProposalComment {
        is_resolved: true,
        resolved_by: Some(ctx.sender()),
        write_date: ctx.timestamp,
        ..comment
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_comment",
            record_id: comment_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "is_resolved": true }).to_string()),
            changed_fields: vec!["is_resolved".into()],
            metadata: None,
        },
    );

    Ok(())
}
