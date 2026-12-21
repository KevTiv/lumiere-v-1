use crate::core::organization::require_company_in_organization;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{json_str_field, load_proposal_scoped, touch_proposal};
use super::params::{
    ApplyProposalAnalysisParams, CreateProposalClauseParams, CreateProposalTemplateParams,
    UpsertProposalComplianceRequirementParams, UpsertProposalProcurementScoreParams,
    UpsertProposalSectionParams,
};
use super::tables::{
    proposal, proposal_analysis, proposal_clause, proposal_compliance_requirement,
    proposal_procurement_score, proposal_template, Proposal, ProposalAnalysis, ProposalClause,
    ProposalComplianceRequirement, ProposalProcurementScore, ProposalTemplate,
};
use super::versions::upsert_proposal_section;

// ── Wave D/E reducers ────────────────────────────────────────────────────────

#[reducer]
pub fn create_proposal_template(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateProposalTemplateParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    if params.name.trim().is_empty() {
        return Err("Template name cannot be empty".to_string());
    }
    let _parsed: serde_json::Value = serde_json::from_str(&params.sections_json)
        .map_err(|e| format!("sections_json must be valid JSON: {e}"))?;

    let row = ctx.db.proposal_template().insert(ProposalTemplate {
        id: 0,
        organization_id,
        company_id,
        name: params.name.clone(),
        category: params.category,
        locale: params.locale,
        country_pack_key: params.country_pack_key,
        sections_json: params.sections_json,
        is_active: params.is_active,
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
            table_name: "proposal_template",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(json!({ "name": row.name, "locale": row.locale }).to_string()),
            changed_fields: vec!["name".into(), "sections_json".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn apply_proposal_template(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    template_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    let template = ctx
        .db
        .proposal_template()
        .id()
        .find(&template_id)
        .ok_or("Proposal template not found")?;
    if template.organization_id != organization_id || template.company_id != company_id {
        return Err("Template does not belong to this company".to_string());
    }
    if !template.is_active {
        return Err("Template is inactive".to_string());
    }

    let parsed: serde_json::Value = serde_json::from_str(&template.sections_json)
        .map_err(|e| format!("Invalid template sections_json: {e}"))?;
    let sections = parsed
        .as_array()
        .ok_or("Template sections_json must be a JSON array")?;

    for (i, s) in sections.iter().enumerate() {
        let title = json_str_field(s, &["title"], "Section");
        let content = json_str_field(s, &["content"], "");
        let sequence = s
            .get("sequence")
            .and_then(|v| v.as_u64())
            .unwrap_or((i as u64 + 1) * 10) as u32;
        upsert_proposal_section(
            ctx,
            organization_id,
            company_id,
            proposal_id,
            0,
            0,
            UpsertProposalSectionParams {
                title,
                content,
                status: "draft".to_string(),
                sequence,
                ai_suggestion: None,
            },
        )?;
    }

    ctx.db.proposal().id().update(Proposal {
        template_id: Some(template_id),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(json!({ "template_id": template_id }).to_string()),
            changed_fields: vec!["template_id".into()],
            metadata: Some(r#"{"action":"APPLY_TEMPLATE"}"#.to_string()),
        },
    );
    Ok(())
}

#[reducer]
pub fn create_proposal_clause(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateProposalClauseParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    if params.clause_key.trim().is_empty() || params.body.trim().is_empty() {
        return Err("clause_key and body are required".to_string());
    }

    let row = ctx.db.proposal_clause().insert(ProposalClause {
        id: 0,
        organization_id,
        company_id,
        clause_key: params.clause_key.clone(),
        title: params.title,
        body: params.body,
        locale: params.locale,
        country_pack_key: params.country_pack_key,
        is_active: params.is_active,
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
            table_name: "proposal_clause",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(json!({ "clause_key": row.clause_key }).to_string()),
            changed_fields: vec!["clause_key".into(), "body".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn upsert_proposal_compliance_requirement(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    requirement_id: u64,
    params: UpsertProposalComplianceRequirementParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    if params.is_waived
        && params
            .waiver_rationale
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
    {
        return Err("waiver_rationale is required when waiving a requirement".to_string());
    }

    if requirement_id == 0 {
        let row = ctx
            .db
            .proposal_compliance_requirement()
            .insert(ProposalComplianceRequirement {
                id: 0,
                organization_id,
                company_id,
                proposal_id,
                requirement_key: params.requirement_key.clone(),
                title: params.title,
                description: params.description,
                is_required: params.is_required,
                is_complete: params.is_complete,
                is_waived: params.is_waived,
                waiver_rationale: params.waiver_rationale,
                evidence_document_id: params.evidence_document_id,
                sequence: params.sequence,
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
                table_name: "proposal_compliance_requirement",
                record_id: row.id,
                action: "CREATE",
                old_values: None,
                new_values: Some(json!({ "requirement_key": params.requirement_key }).to_string()),
                changed_fields: vec!["requirement_key".into()],
                metadata: None,
            },
        );
        return Ok(());
    }

    let row = ctx
        .db
        .proposal_compliance_requirement()
        .id()
        .find(&requirement_id)
        .ok_or("Compliance requirement not found")?;
    if row.proposal_id != proposal_id {
        return Err("Compliance requirement does not belong to this proposal".to_string());
    }

    ctx.db
        .proposal_compliance_requirement()
        .id()
        .update(ProposalComplianceRequirement {
            requirement_key: params.requirement_key,
            title: params.title,
            description: params.description,
            is_required: params.is_required,
            is_complete: params.is_complete,
            is_waived: params.is_waived,
            waiver_rationale: params.waiver_rationale,
            evidence_document_id: params.evidence_document_id,
            sequence: params.sequence,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..row
        });
    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_compliance_requirement",
            record_id: requirement_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                json!({ "is_complete": params.is_complete, "is_waived": params.is_waived })
                    .to_string(),
            ),
            changed_fields: vec!["is_complete".into(), "is_waived".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn apply_proposal_analysis(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: ApplyProposalAnalysisParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    let row = ctx.db.proposal_analysis().insert(ProposalAnalysis {
        id: 0,
        organization_id,
        company_id,
        proposal_id,
        source: params.source.clone(),
        is_mock: params.is_mock,
        findings_json: params.findings_json,
        requirements_json: params.requirements_json.clone(),
        evaluation_criteria_json: params.evaluation_criteria_json,
        suggested_sections_json: params.suggested_sections_json,
        score_json: params.score_json,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
    });

    if params.materialize_compliance {
        if let Ok(reqs) = serde_json::from_str::<Vec<serde_json::Value>>(&params.requirements_json)
        {
            for (i, req) in reqs.iter().enumerate() {
                let key = json_str_field(req, &["id", "key"], &format!("req-{}", i + 1));
                let title = json_str_field(req, &["title", "text"], "Requirement");
                let description = req
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                upsert_proposal_compliance_requirement(
                    ctx,
                    organization_id,
                    company_id,
                    proposal_id,
                    0,
                    UpsertProposalComplianceRequirementParams {
                        requirement_key: key,
                        title,
                        description,
                        is_required: true,
                        is_complete: false,
                        is_waived: false,
                        waiver_rationale: None,
                        evidence_document_id: None,
                        sequence: ((i as u32) + 1) * 10,
                    },
                )?;
            }
        }
    }

    touch_proposal(ctx, proposal);

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_analysis",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                json!({ "source": params.source, "is_mock": params.is_mock }).to_string(),
            ),
            changed_fields: vec!["findings_json".into(), "requirements_json".into()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn upsert_proposal_procurement_score(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: UpsertProposalProcurementScoreParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;
    if params.country_pack_key.trim().is_empty() || params.score_kind.trim().is_empty() {
        return Err("country_pack_key and score_kind are required".to_string());
    }

    let existing = ctx
        .db
        .proposal_procurement_score()
        .procurement_score_by_proposal()
        .filter(&proposal_id)
        .find(|s| {
            s.score_kind == params.score_kind && s.country_pack_key == params.country_pack_key
        });

    if let Some(row) = existing {
        ctx.db
            .proposal_procurement_score()
            .id()
            .update(ProposalProcurementScore {
                score_value: params.score_value,
                max_value: params.max_value,
                notes: params.notes,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..row
            });
    } else {
        ctx.db
            .proposal_procurement_score()
            .insert(ProposalProcurementScore {
                id: 0,
                organization_id,
                company_id,
                proposal_id,
                country_pack_key: params.country_pack_key.clone(),
                score_kind: params.score_kind.clone(),
                score_value: params.score_value,
                max_value: params.max_value,
                notes: params.notes,
                create_uid: ctx.sender(),
                create_date: ctx.timestamp,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
            });
    }

    touch_proposal(ctx, proposal);
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal_procurement_score",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                json!({
                    "score_kind": params.score_kind,
                    "score_value": params.score_value,
                    "country_pack_key": params.country_pack_key,
                })
                .to_string(),
            ),
            changed_fields: vec!["score_value".into()],
            metadata: None,
        },
    );
    Ok(())
}
