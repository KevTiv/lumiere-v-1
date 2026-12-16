//! Exercise record events through the real owning reducers and pinned versions.

use crate::accounting::journal_entries::post_account_move;
use crate::accounting_tests::helpers::{
    create_balanced_customer_invoice, create_balanced_customer_invoice_on_account,
    seed_sibling_company,
};
use crate::core::audit::audit_log;
use crate::core::permissions::role;
use crate::purchasing::purchase_orders::confirm_purchase_order;
use crate::sales::sales_core::confirm_sales_order;
use crate::sales_tests::gap_fixes_test::seed_so;
use crate::test_harness::{chart_keys, OrgFixture};
use crate::workflow::designer::{
    events::{dispatch, RecordEvent},
    save_workflow_design, DesignStepKind, SaveWorkflowDesignParams, WorkflowDesign,
    WorkflowDesignStep,
};
use crate::workflow::{
    publish_workflow_version, start_workflow, workflow_human_task, workflow_instance,
    workflow_version, StartWorkflowParams, WorkflowTrigger, WorkflowVersion,
};
use spacetimedb::{Identity, ReducerContext};

pub(super) fn test_record_events(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let role = ctx
        .db
        .role()
        .role_by_org()
        .filter(&org)
        .find(|row| row.is_active)
        .ok_or("missing events role")?;

    let publish = |model: &str| -> Result<WorkflowVersion, String> {
        let name = format!("Follow up {model}");
        let mut steps = vec![];
        if model == "account_move" {
            // The event snapshot must expose the committed state, not the
            // draft value that was loaded at the start of posting.
            steps.push(WorkflowDesignStep {
                key: "check".into(),
                kind: DesignStepKind::Condition,
                name: "Check invoice status".into(),
                condition_field: "state".into(),
                condition_op: "eq".into(),
                condition_value: "Posted".into(),
                reject_to: "end".into(),
                ..Default::default()
            });
        }
        steps.push(WorkflowDesignStep {
            key: "follow_up".into(),
            kind: DesignStepKind::Task,
            name: "Review record".into(),
            role_id: role.id,
            ..Default::default()
        });
        save_workflow_design(
            ctx,
            org,
            company,
            None,
            0,
            SaveWorkflowDesignParams {
                name: name.clone(),
                workflow_key: format!("{model}_event"),
                model: model.to_owned(),
                design: WorkflowDesign {
                    record_event: true,
                    steps,
                    ..Default::default()
                },
            },
        )?;
        let draft = ctx
            .db
            .workflow_version()
            .workflow_version_by_org()
            .filter(&org)
            .find(|version| {
                version.name == name && version.trigger == WorkflowTrigger::RecordChanged
            })
            .ok_or("missing record event draft")?;
        publish_workflow_version(ctx, org, draft.id, draft.draft_revision)?;
        ctx.db
            .workflow_version()
            .id()
            .find(&draft.id)
            .ok_or("missing published event".into())
    };
    let sale = publish("sale_order")?;
    let purchase = publish("purchase_order")?;
    let invoice = publish("account_move")?;
    let so_id = seed_so(
        ctx,
        &fixture,
        "Regular sale",
        2.0,
        10.0,
        None,
        fixture.currency_id,
    )?;
    let po_id = super::subject_snapshot_test::seed_purchase_order(ctx, &fixture, "event")?;
    let invoice_id = create_balanced_customer_invoice(ctx, &fixture, 100.0, false)?;
    let instances = |id: u64| ctx.db.workflow_instance().instance_by_version().filter(id);
    if [sale.id, purchase.id, invoice.id]
        .iter()
        .any(|id| instances(*id).next().is_some())
    {
        return Err("unconfirmed drafts started a follow-up".into());
    }
    confirm_sales_order(ctx, org, company, so_id)?;
    confirm_purchase_order(ctx, org, po_id)?;
    post_account_move(ctx, org, invoice_id)?;
    let ar = *fixture
        .chart_account_ids
        .get(chart_keys::AR)
        .ok_or("missing AR")?;
    let second_invoice = create_balanced_customer_invoice_on_account(
        ctx,
        &fixture,
        150.0,
        ar,
        "Direct invoice posting",
        true,
    )?;

    // A replay of this domain event must return the original result. A
    // sibling company cannot trigger this company's event with the same id.
    dispatch(ctx, org, company, po_id, RecordEvent::PurchaseConfirmed)?;
    let sibling = seed_sibling_company(ctx, &fixture)?;
    dispatch(ctx, org, sibling, po_id, RecordEvent::PurchaseConfirmed)?;
    for (version, mut expected) in [
        (&sale, vec![so_id]),
        (&purchase, vec![po_id]),
        (&invoice, vec![invoice_id, second_invoice]),
    ] {
        let mut actual = vec![];
        for instance in instances(version.id) {
            let tasks: Vec<_> = ctx
                .db
                .workflow_human_task()
                .human_task_by_instance()
                .filter(&instance.id)
                .collect();
            if instance.organization_id != org
                || instance.company_id != company
                || tasks.len() != 1
                || tasks[0].candidate_role_ids != [role.id]
                || tasks[0].subject_id != instance.subject_id
                || tasks[0].guarded_action.is_some()
            {
                return Err("incorrect event task scope or routing".into());
            }
            actual.push(instance.subject_id);
        }
        actual.sort_unstable();
        expected.sort_unstable();
        if actual != expected {
            return Err(format!(
                "unexpected {} follow-up subjects: {actual:?}",
                version.name
            ));
        }
    }

    let run = instances(purchase.id).next().ok_or("missing PO event")?;
    if start_workflow(
        ctx,
        org,
        StartWorkflowParams {
            company_id: company,
            workflow_id: purchase.workflow_id,
            workflow_version_id: purchase.id,
            subject_model: "purchase_order".into(),
            subject_id: po_id,
            subject_revision_hash: run.subject_revision_hash,
            idempotency_key: "forge-event".into(),
            singleton_trigger_key: None,
            correlation_id: "forge-event".into(),
            causation_id: None,
        },
    )
    .is_ok()
    {
        return Err("session forged an internal record event".into());
    }

    // Simulate an inaccessible publisher. The business confirmation must still
    // succeed, with a skipped-event audit entry instead of an unauthorized task.
    let version_id = purchase.id;
    ctx.db.workflow_version().id().update(WorkflowVersion {
        published_uid: Some(Identity::from_byte_array([0xA7; 32])),
        ..purchase
    });
    let other = super::subject_snapshot_test::seed_purchase_order(ctx, &fixture, "revoked")?;
    confirm_purchase_order(ctx, org, other)?;
    if instances(version_id).count() != 1
        || !ctx.db.audit_log().audit_by_org().filter(&org).any(|entry| {
            entry.company_id == Some(company)
                && entry.table_name == "workflow_version"
                && entry.record_id == version_id
                && entry.action == "EVENT_SKIPPED"
        })
    {
        return Err("inaccessible publisher must suppress follow-up and record skip".into());
    }
    Ok(())
}
