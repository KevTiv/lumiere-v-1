//! Exercise the same generated reconstruction dispatch as a cell restore.
use crate::{
    accounting::tax_management::{create_tax_deadline, tax_deadline, CreateTaxDeadlineParams},
    core::{
        persistence::organization_row_change,
        users::{add_user_to_organization, user_organization, AddUserToOrganizationParams},
    },
    formalities::{change_formality, formal_occurrence, formal_receipt},
    generated_reconstruction_apply::{apply_generated_reconstruction_row, GeneratedApplyOutcome},
    test_harness::OrgFixture,
    types::TaxDeadlineType,
};
use serde_json::json;
use spacetimedb::{Identity, ReducerContext};

pub fn recover(ctx: &ReducerContext) -> Result<(), String> {
    let f = OrgFixture::seed_minimal(ctx)?;
    let org = f.organization_id;
    let company = f.company_id;
    let reviewer = Identity::from_be_byte_array([31; 32]);
    let role = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(ctx.sender())
        .find(|m| m.organization_id == org)
        .ok_or("missing membership")?
        .role_id;
    add_user_to_organization(
        ctx,
        reviewer,
        org,
        AddUserToOrganizationParams {
            role_id: role,
            company_id: Some(company),
            job_title: None,
            department_id: None,
            employee_id: None,
            is_active: true,
            is_default: false,
            metadata: None,
        },
    )?;
    create_tax_deadline(
        ctx,
        org,
        CreateTaxDeadlineParams {
            company_id: Some(company),
            tax_obligation_id: None,
            deadline_type: TaxDeadlineType::Renewal,
            title: "Renewal".into(),
            description: None,
            due_date: ctx.timestamp,
            fiscal_period_start: None,
            fiscal_period_end: None,
            reminder_days_before: vec![],
            auto_generated: false,
        },
    )?;
    let tax = ctx
        .db
        .tax_deadline()
        .deadline_by_org()
        .filter(org)
        .next()
        .ok_or("missing deadline")?;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let action = json!({
        "kind": "Tax",
        "migration": { "deadline_id": tax.id, "updated_micros": now, "reopen": false },
        "action": { "Create": {
            "owner": ctx.sender().to_be_byte_array(),
            "reviewer": reviewer.to_be_byte_array(),
            "title": "Duty",
            "due_micros": now
        }}
    })
    .to_string();
    let import = || change_formality(ctx, org, company, 0, 0, "import".into(), action.clone());
    import()?;
    let row = ctx
        .db
        .formal_occurrence()
        .formal_occurrence_by_org()
        .filter(org)
        .next()
        .ok_or("missing obligation")?;
    let receipt = ctx
        .db
        .formal_receipt()
        .formal_receipt_by_org()
        .filter(org)
        .next()
        .ok_or("missing receipt")?;
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .organization_row_change_by_organization()
        .filter(org)
        .filter(|r| {
            matches!(
                r.table_name.as_str(),
                "formal_obligation" | "formal_occurrence" | "formal_receipt" | "tax_deadline"
            )
        })
        .collect();
    changes.sort_by_key(|r| (r.commit_sequence, r.ordinal));
    if changes.len() != 4 {
        return Err("incomplete register commit".into());
    }
    // In a populated cell only an exact retry may succeed. The integration
    // runner separately restores into a fresh cell with new ID sequences.
    for change in changes {
        let body = change.row_json.as_deref().ok_or("expected an upsert")?;
        let apply = |id| apply_generated_reconstruction_row(ctx, id, &change.table_name, body);
        if apply(org + 1).is_ok() || apply(org)? != GeneratedApplyOutcome::AlreadyPresent {
            return Err("scoped reconstruction replay failed".into());
        }
    }
    import()?;
    let current = ctx
        .db
        .formal_occurrence()
        .id()
        .find(row.id)
        .ok_or("missing restored projection")?;
    let event = ctx
        .db
        .formal_receipt()
        .id()
        .find(receipt.id)
        .ok_or("missing restored receipt")?;
    let linked = ctx
        .db
        .tax_deadline()
        .id()
        .find(tax.id)
        .ok_or("missing restored deadline")?;
    if current.snapshot_json != row.snapshot_json
        || event.receipt_json != receipt.receipt_json
        || linked.tax_obligation_id != Some(row.obligation_id)
        || linked.due_date != tax.due_date
        || ctx
            .db
            .formal_receipt()
            .formal_receipt_by_org()
            .filter(org)
            .count()
            != 1
    {
        return Err("restored occurrence, mapping or history drift".into());
    }
    Ok(())
}
