use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    build_server_snapshot, ensure_source_doc_size, load_proposal_scoped, touch_proposal,
};
use super::params::{UpdateProposalSourceDocParams, UpsertProposalSectionParams};
use super::tables::{
    proposal, proposal_line_item, proposal_section, proposal_source_doc, proposal_version,
    Proposal, ProposalSection, ProposalSourceDoc, ProposalVersion, SectionStatus,
};

#[reducer]
pub fn upsert_proposal_section(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    section_id: u64,
    expected_revision: u32,
    params: UpsertProposalSectionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let section_status = SectionStatus::from_str(&params.status)?;
    let word_count = params.content.split_whitespace().count() as u32;

    if section_id == 0 {
        let row = ctx.db.proposal_section().insert(ProposalSection {
            id: 0,
            organization_id,
            proposal_id,
            title: params.title.clone(),
            content: params.content,
            status: section_status,
            ai_suggestion: params.ai_suggestion,
            sequence: params.sequence,
            word_count,
            revision: 1,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
        });
        touch_proposal(ctx, proposal);
        write_audit_log_v2(
            ctx,
            organization_id,
            AuditLogParams {
                company_id: Some(company_id),
                table_name: "proposal_section",
                record_id: row.id,
                action: "CREATE",
                old_values: None,
                new_values: Some(json!({ "title": params.title, "revision": 1 }).to_string()),
                changed_fields: vec!["title".into(), "content".into()],
                metadata: None,
            },
        );
        return Ok(());
    }

    let section = ctx
        .db
        .proposal_section()
        .id()
        .find(&section_id)
        .ok_or_else(|| format!("Section {} not found", section_id))?;
    if section.proposal_id != proposal_id {
        return Err("Section does not belong to this proposal".to_string());
    }
    if section.revision != expected_revision {
        return Err(format!(
            "Section conflict: expected revision {}, found {}",
            expected_revision, section.revision
        ));
    }

    let new_revision = section.revision.saturating_add(1);
    ctx.db.proposal_section().id().update(ProposalSection {
        title: params.title,
        content: params.content,
        status: section_status,
        ai_suggestion: params.ai_suggestion,
        sequence: params.sequence,
        word_count,
        revision: new_revision,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..section
    });
    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_section",
            record_id: section_id,
            action: "UPDATE",
            old_values: Some(json!({ "revision": expected_revision }).to_string()),
            new_values: Some(json!({ "revision": new_revision }).to_string()),
            changed_fields: vec!["title".into(), "content".into(), "revision".into()],
            metadata: None,
        },
    );

    Ok(())
}

/// Explicit conflict resolve — force-write and bump revision (no expected_revision check).
#[reducer]
pub fn resolve_proposal_section_conflict(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    section_id: u64,
    params: UpsertProposalSectionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let section = ctx
        .db
        .proposal_section()
        .id()
        .find(&section_id)
        .ok_or_else(|| format!("Section {} not found", section_id))?;
    if section.proposal_id != proposal_id {
        return Err("Section does not belong to this proposal".to_string());
    }

    let section_status = SectionStatus::from_str(&params.status)?;
    let word_count = params.content.split_whitespace().count() as u32;
    let new_revision = section.revision.saturating_add(1);
    let old_rev = section.revision;

    ctx.db.proposal_section().id().update(ProposalSection {
        title: params.title,
        content: params.content,
        status: section_status,
        ai_suggestion: params.ai_suggestion,
        sequence: params.sequence,
        word_count,
        revision: new_revision,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..section
    });
    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_section",
            record_id: section_id,
            action: "UPDATE",
            old_values: Some(json!({ "revision": old_rev }).to_string()),
            new_values: Some(
                json!({ "revision": new_revision, "conflict_resolve": true }).to_string(),
            ),
            changed_fields: vec!["content".into(), "revision".into()],
            metadata: Some(r#"{"conflict_resolve":true}"#.to_string()),
        },
    );

    Ok(())
}

#[reducer]
pub fn delete_proposal_section(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    section_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let section = ctx
        .db
        .proposal_section()
        .id()
        .find(&section_id)
        .ok_or_else(|| format!("Section {} not found", section_id))?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, section.proposal_id)?;
    ctx.db.proposal_section().id().delete(&section_id);
    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_section",
            record_id: section_id,
            action: "DELETE",
            old_values: Some(json!({ "title": section.title }).to_string()),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn save_proposal_version(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    message: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let snapshot = build_server_snapshot(ctx, &proposal);
    let new_version_count = proposal.version_count + 1;

    ctx.db.proposal_version().insert(ProposalVersion {
        id: 0,
        organization_id,
        proposal_id,
        version_number: new_version_count,
        message,
        sections_json: snapshot,
        author_id: ctx.sender(),
        create_date: ctx.timestamp,
    });

    ctx.db.proposal().id().update(Proposal {
        version_count: new_version_count,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_version",
            record_id: proposal_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(json!({ "version_number": new_version_count }).to_string()),
            changed_fields: vec!["version_count".into()],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn restore_proposal_version(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    version_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let version = ctx
        .db
        .proposal_version()
        .id()
        .find(&version_id)
        .ok_or_else(|| format!("Version {} not found", version_id))?;
    if version.proposal_id != proposal_id {
        return Err("Version does not belong to this proposal".to_string());
    }

    let parsed: serde_json::Value = serde_json::from_str(&version.sections_json)
        .map_err(|e| format!("Invalid version snapshot JSON: {e}"))?;
    let sections = parsed
        .get("sections")
        .and_then(|s| s.as_array())
        .ok_or("Version snapshot missing sections array")?;

    // Delete current sections then recreate from snapshot.
    let existing: Vec<u64> = ctx
        .db
        .proposal_section()
        .proposal_section_by_proposal()
        .filter(&proposal_id)
        .map(|s| s.id)
        .collect();
    for id in existing {
        ctx.db.proposal_section().id().delete(&id);
    }

    for s in sections {
        let title = s
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Section")
            .to_string();
        let content = s
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let status =
            SectionStatus::from_str(s.get("status").and_then(|v| v.as_str()).unwrap_or("draft"))
                .unwrap_or(SectionStatus::Draft);
        let sequence = s.get("sequence").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let word_count = content.split_whitespace().count() as u32;
        ctx.db.proposal_section().insert(ProposalSection {
            id: 0,
            organization_id,
            proposal_id,
            title,
            content,
            status,
            ai_suggestion: s
                .get("ai_suggestion")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            sequence,
            word_count,
            revision: 1,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
        });
    }

    // Optionally restore value from snapshot when no line restore (lines kept as-is for MVP).
    if let Some(v) = parsed.get("value").and_then(|v| v.as_f64()) {
        let has_lines = ctx
            .db
            .proposal_line_item()
            .line_item_by_proposal()
            .filter(&proposal_id)
            .next()
            .is_some();
        if !has_lines {
            ctx.db.proposal().id().update(Proposal {
                value: v,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..proposal.clone()
            });
        } else {
            touch_proposal(ctx, proposal.clone());
        }
    } else {
        touch_proposal(ctx, proposal.clone());
    }

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                json!({
                    "restored_version_id": version_id,
                    "version_number": version.version_number,
                })
                .to_string(),
            ),
            changed_fields: vec!["sections".into()],
            metadata: Some(r#"{"action":"RESTORE_VERSION"}"#.to_string()),
        },
    );

    Ok(())
}

#[reducer]
pub fn add_proposal_source_doc(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    name: String,
    content: String,
    doc_type: String,
    word_count: u32,
    document_id: Option<u64>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    ensure_source_doc_size(&content)?;

    let row = ctx.db.proposal_source_doc().insert(ProposalSourceDoc {
        id: 0,
        organization_id,
        proposal_id,
        name,
        content,
        doc_type,
        word_count,
        document_id,
        added_by: ctx.sender(),
        added_at: ctx.timestamp,
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_source_doc",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(json!({ "name": row.name }).to_string()),
            changed_fields: vec!["name".into()],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn delete_proposal_source_doc(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    doc_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let doc = ctx
        .db
        .proposal_source_doc()
        .id()
        .find(&doc_id)
        .ok_or_else(|| format!("Source doc {} not found", doc_id))?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, doc.proposal_id)?;
    ctx.db.proposal_source_doc().id().delete(&doc_id);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_source_doc",
            record_id: doc_id,
            action: "DELETE",
            old_values: Some(json!({ "name": doc.name }).to_string()),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );

    Ok(())
}

#[reducer]
pub fn update_proposal_source_doc(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    doc_id: u64,
    params: UpdateProposalSourceDocParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let doc = ctx
        .db
        .proposal_source_doc()
        .id()
        .find(&doc_id)
        .ok_or_else(|| format!("Source doc {} not found", doc_id))?;
    let _proposal = load_proposal_scoped(ctx, organization_id, company_id, doc.proposal_id)?;

    let name = params.name.unwrap_or_else(|| doc.name.clone());
    let content = params.content.unwrap_or_else(|| doc.content.clone());
    ensure_source_doc_size(&content)?;
    let doc_type = params.doc_type.unwrap_or_else(|| doc.doc_type.clone());
    let word_count = params.word_count.unwrap_or(doc.word_count);
    let document_id = params.document_id.or(doc.document_id);

    let old_values_json = json!({ "name": doc.name, "word_count": doc.word_count }).to_string();
    let new_row = ProposalSourceDoc {
        name,
        content,
        doc_type,
        word_count,
        document_id,
        ..doc
    };
    let new_values_json =
        json!({ "name": new_row.name, "word_count": new_row.word_count }).to_string();
    ctx.db.proposal_source_doc().id().update(new_row);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_source_doc",
            record_id: doc_id,
            action: "UPDATE",
            old_values: Some(old_values_json),
            new_values: Some(new_values_json),
            changed_fields: vec![
                "name".into(),
                "content".into(),
                "doc_type".into(),
                "word_count".into(),
            ],
            metadata: None,
        },
    );

    Ok(())
}
