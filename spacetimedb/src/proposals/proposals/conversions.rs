use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::crm::contacts::{contact, Contact};
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::inventory::product::product;
use crate::projects::projects::{create_project, project_project, CreateProjectParams};
use crate::sales::sales_core::{
    create_sale_order, sale_order, sale_order_line, CreateSaleOrderLineParams,
    CreateSaleOrderParams,
};
use serde_json::json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::load_proposal_scoped;
use super::params::{ConvertProposalToProjectParams, ConvertProposalToSaleOrderParams};
use super::tables::{proposal, proposal_line_item, Proposal, ProposalStatus};

#[reducer]
pub fn convert_proposal_to_sale_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: ConvertProposalToSaleOrderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    if proposal.status != ProposalStatus::Awarded {
        return Err("Only Awarded proposals can convert to a sale order".to_string());
    }
    if proposal.sale_order_id.is_some() {
        return Err("Proposal already converted to a sale order".to_string());
    }

    let partner_id = proposal
        .partner_id
        .ok_or("Proposal has no partner_id — set a CRM partner before converting")?;

    let partner_needs_customer_flag = ctx
        .db
        .contact()
        .id()
        .find(&partner_id)
        .is_some_and(|partner| !partner.is_customer);
    if let Some(partner) = ctx.db.contact().id().find(&partner_id) {
        if !partner.is_customer {
            ctx.db.contact().id().update(Contact {
                is_customer: true,
                ..partner
            });
        }
    }

    let lines: Vec<_> = ctx
        .db
        .proposal_line_item()
        .line_item_by_proposal()
        .filter(&proposal_id)
        .collect();
    if lines.is_empty() {
        return Err("Proposal has no line items to convert".to_string());
    }

    let order_lines: Vec<CreateSaleOrderLineParams> = {
        let mut out = Vec::with_capacity(lines.len());
        for l in &lines {
            let Some(product) = ctx.db.product().id().find(&l.product_id) else {
                return Err(format!("Proposal line product {} not found", l.product_id));
            };
            if product.organization_id != organization_id {
                return Err(format!(
                    "Proposal line product {} does not belong to this organization",
                    l.product_id
                ));
            }
            // PRO-005: an archived product cannot convert to a sale order line.
            if !product.active {
                return Err(format!(
                    "Proposal line product {} is archived",
                    l.product_id
                ));
            }
            let uom_id = product.uom_id;
            if uom_id == 0 {
                return Err(format!("Proposal line product {} has no UoM", l.product_id));
            }
            out.push(CreateSaleOrderLineParams {
                product_id: l.product_id,
                quantity: l.quantity,
                uom_id,
                price_unit: Some(l.price_unit),
                discount: l.discount,
                tax_ids: vec![],
                name: Some(l.product_name.clone()),
                sequence: l.sequence,
                is_downpayment: false,
                display_type: None,
                product_variant_id: l.product_variant_id,
                packaging_id: None,
                route_id: None,
                analytic_tag_ids: vec![],
                customer_lead: None,
                metadata: None,
            });
        }
        out
    };

    let so_params = CreateSaleOrderParams {
        company_id: Some(company_id),
        partner_id,
        partner_invoice_id: partner_id,
        partner_shipping_id: partner_id,
        pricelist_id: params.pricelist_id,
        currency_id: proposal.currency_id,
        warehouse_id: params.warehouse_id,
        order_lines,
        origin: Some(format!("PROPOSAL/{}", proposal_id)),
        client_order_ref: None,
        payment_term_id: None,
        fiscal_position_id: None,
        team_id: None,
        opportunity_id: None,
        proposal_id: Some(proposal_id),
        note: proposal.description.clone(),
        terms_and_conditions: None,
        validity_days: None,
        shipping_policy: None,
        picking_policy: None,
        campaign_id: None,
        medium_id: None,
        source_id: None,
        commitment_date: None,
        expected_date: proposal.deadline,
        incoterm_id: None,
        incoterm: None,
        incoterm_location: None,
        carrier_id: None,
        customer_lead: None,
        analytic_account_id: None,
        user_id: Some(proposal.owner_id),
        is_printed: None,
        is_locked: None,
        is_dropship: None,
        invoice_policy: None,
        message_follower_ids: None,
        message_partner_ids: None,
        message_channel_ids: None,
        activity_ids: None,
        metadata: None,
    };

    create_sale_order(ctx, organization_id, so_params)?;

    let so_id = ctx
        .db
        .sale_order()
        .iter()
        .filter(|o| o.organization_id == organization_id && o.proposal_id == Some(proposal_id))
        .map(|o| o.id)
        .max()
        .ok_or("Sale order created but not found for proposal")?;

    ctx.db.proposal().id().update(Proposal {
        sale_order_id: Some(so_id),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..proposal
    });

    let evidence = capture_business_audit(
        ctx,
        organization_id,
        "convert_proposal_to_sale_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "proposal",
            record_id: proposal_id,
            action: "UPDATE",
            old_values: Some(json!({ "sale_order_id": null }).to_string()),
            new_values: Some(json!({ "sale_order_id": so_id }).to_string()),
            changed_fields: vec!["sale_order_id".into()],
            metadata: Some(r#"{"action":"CONVERT_TO_SALE_ORDER"}"#.to_string()),
        },
    )?;

    let proposal = ctx
        .db
        .proposal()
        .id()
        .find(&proposal_id)
        .ok_or("Proposal not found after conversion")?;
    let sale_order = ctx
        .db
        .sale_order()
        .id()
        .find(&so_id)
        .ok_or("Sale order not found after proposal conversion")?;
    let mut changes = Vec::new();
    if partner_needs_customer_flag {
        let contact = ctx
            .db
            .contact()
            .id()
            .find(&partner_id)
            .ok_or("Proposal partner not found after conversion")?;
        changes.push(RowChange::upsert_stdb_row(
            "contact",
            serde_json::json!({"id": contact.id}),
            &contact,
        )?);
    }
    changes.push(RowChange::upsert_stdb_row(
        "proposal",
        serde_json::json!({"id": proposal.id}),
        &proposal,
    )?);
    changes.push(RowChange::upsert_stdb_row(
        "sale_order",
        serde_json::json!({"id": sale_order.id}),
        &sale_order,
    )?);
    let mut sale_order_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .iter()
        .filter(|line| line.order_id == sale_order.id)
        .collect();
    sale_order_lines.sort_by_key(|line| line.id);
    for line in sale_order_lines {
        changes.push(RowChange::upsert_stdb_row(
            "sale_order_line",
            serde_json::json!({"id": line.id}),
            &line,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.convert_proposal_to_sale_order".to_string(),
            correlation_id: format!("proposal:{proposal_id}:sale-order:{so_id}"),
            changes: merge_business_audit_changes(changes, evidence)?,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn convert_proposal_to_project(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
    params: ConvertProposalToProjectParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "proposal", "write")?;
    let proposal = load_proposal_scoped(ctx, organization_id, company_id, proposal_id)?;

    if proposal.status != ProposalStatus::Awarded {
        return Err("Only Awarded proposals can convert to a project".to_string());
    }
    if proposal.project_id.is_some() {
        return Err("Proposal already converted to a project".to_string());
    }

    let project_params = CreateProjectParams {
        company_id: Some(company_id),
        name: proposal.title.clone(),
        description: proposal.description.clone(),
        active: true,
        sequence: 10,
        currency_id: proposal.currency_id,
        partner_id: proposal.partner_id,
        partner_email: None,
        partner_phone: None,
        partner_company_id: None,
        date_start: Some(ctx.timestamp),
        date: Some(ctx.timestamp),
        date_end: proposal.deadline,
        allow_subtasks: true,
        allow_recurring_tasks: false,
        allow_task_dependencies: true,
        allow_timesheets: true,
        allow_timesheet_timer: true,
        allow_material: true,
        allow_worksheets: false,
        allow_forecast: true,
        allow_wip_je: false,
        bill_type: params.bill_type,
        pricing_type: params.pricing_type,
        rating_status: "undefined".to_string(),
        rating_status_period: "month".to_string(),
        privacy_visibility: "employees".to_string(),
        access_instruction_message: None,
        task_count: 0,
        task_count_open: 0,
        task_count_closed: 0,
        task_count_in_progress: 0,
        task_count_blocked: 0,
        sale_order_id: proposal.sale_order_id,
        sale_line_id: None,
        last_update_status: "on_track".to_string(),
        last_update_color: None,
        is_favorite: false,
        color: None,
        stage_id: None,
        analytic_account_id: None,
        activity_ids: vec![],
        activity_state: None,
        activity_date_deadline: None,
        activity_type_id: None,
        activity_user_id: None,
        activity_summary: None,
        message_follower_ids: vec![],
        message_ids: vec![],
        metadata: Some(format!(r#"{{"proposal_id":{}}}"#, proposal_id)),
    };

    create_project(ctx, organization_id, project_params)?;

    let project_id = ctx
        .db
        .project_project()
        .iter()
        .filter(|p| {
            p.organization_id == organization_id
                && p.company_id == company_id
                && p.name == proposal.title
                && p.metadata
                    .as_ref()
                    .is_some_and(|m| m.contains(&format!("\"proposal_id\":{proposal_id}")))
        })
        .map(|p| p.id)
        .max()
        .ok_or("Project created but not found for proposal")?;

    ctx.db.proposal().id().update(Proposal {
        project_id: Some(project_id),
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
            new_values: Some(json!({ "project_id": project_id }).to_string()),
            changed_fields: vec!["project_id".into()],
            metadata: Some(r#"{"action":"CONVERT_TO_PROJECT"}"#.to_string()),
        },
    );

    Ok(())
}
