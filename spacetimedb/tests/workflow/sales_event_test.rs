//! Exercise the real sales availability check, event dispatch and resulting task.
use crate::core::permissions::role;
use crate::inventory::warehouse::{stock_location, warehouse, StockLocation, Warehouse};
use crate::sales::sales_core::confirm_sales_order;
use crate::sales_tests::gap_fixes_test::seed_so;
use crate::test_harness::OrgFixture;
use crate::workflow::designer::{
    sales::on_sale_confirmed, save_workflow_design, DesignStepKind, SaveWorkflowDesignParams,
    WorkflowDesign, WorkflowDesignStep,
};
use crate::workflow::{
    publish_workflow_version, retire_workflow_version, start_workflow, workflow_human_task,
    workflow_instance, workflow_version, StartWorkflowParams, WorkflowHumanTaskKind,
    WorkflowTrigger,
};
use spacetimedb::{ReducerContext, Table};

pub(super) fn test_sales_event(ctx: &ReducerContext) -> Result<(), String> {
    let mut fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let role = ctx
        .db
        .role()
        .role_by_org()
        .filter(&org)
        .find(|r| r.is_active)
        .ok_or("missing purchasing role")?;
    save_workflow_design(
        ctx,
        org,
        company,
        None,
        0,
        SaveWorkflowDesignParams {
            name: "Primary warehouse shortfall".into(),
            model: "sale_order".into(),
            workflow_key: "sales_shortfall".into(),
            design: WorkflowDesign {
                schedule: None,
                purchase_gate: None,
                sales_shortage: true,
                layout: vec![],
                steps: vec![WorkflowDesignStep {
                    key: "replenish".into(),
                    kind: DesignStepKind::Task,
                    name: "Review replenishment".into(),
                    role_id: role.id,
                    delay_minutes: 0,
                    reject_to: String::new(),
                }],
            },
        },
    )?;
    let version = ctx
        .db
        .workflow_version()
        .workflow_version_by_org()
        .filter(&org)
        .find(|v| {
            v.name == "Primary warehouse shortfall" && v.trigger == WorkflowTrigger::RecordChanged
        })
        .ok_or("sales trigger draft missing")?;
    publish_workflow_version(ctx, org, version.id, version.draft_revision)?;

    let confirm = |fixture: &OrgFixture, label: &str| -> Result<u64, String> {
        let id = seed_so(ctx, fixture, label, 2.0, 10.0, None, fixture.currency_id)?;
        confirm_sales_order(ctx, org, company, id)?;
        Ok(id)
    };
    confirm(&fixture, "In stock")?;
    let runs = || {
        ctx.db
            .workflow_instance()
            .instance_by_version()
            .filter(&version.id)
    };
    if runs().next().is_some() {
        return Err("a fully stocked order started a shortfall workflow".into());
    }

    // Use an empty primary that can resupply from the fixture's stocked warehouse.
    let backup = ctx
        .db
        .warehouse()
        .id()
        .find(&fixture.warehouse_id)
        .ok_or("fixture warehouse")?;
    let location = ctx
        .db
        .stock_location()
        .id()
        .find(&fixture.location_id)
        .ok_or("stock location")?;
    let empty = ctx.db.stock_location().insert(StockLocation {
        id: 0,
        name: "Empty primary stock".into(),
        ..location
    });
    let primary = ctx.db.warehouse().insert(Warehouse {
        id: 0,
        name: "Empty primary".into(),
        code: "EMPTY".into(),
        lot_stock_id: empty.id,
        resupply_wh_ids: vec![backup.id],
        ..backup
    });
    fixture.warehouse_id = primary.id;
    let short = confirm(&fixture, "Needs resupply")?;
    let run = runs().next().ok_or("missing shortfall run")?;
    let task = ctx
        .db
        .workflow_human_task()
        .human_task_by_instance()
        .filter(&run.id)
        .next()
        .ok_or("missing purchasing follow-up")?;
    if run.subject_id != short
        || task.subject_id != short
        || task.company_id != company
        || task.kind != WorkflowHumanTaskKind::Complete
        || task.candidate_role_ids != [role.id]
        || task.guarded_action.is_some()
    {
        return Err("incorrect purchasing follow-up".into());
    }

    // Event replay must not start another task. Manual starts cannot forge the event.
    on_sale_confirmed(ctx, org, company, short)?;
    if start_workflow(
        ctx,
        org,
        StartWorkflowParams {
            company_id: company,
            workflow_id: version.workflow_id,
            workflow_version_id: version.id,
            subject_model: "sale_order".into(),
            subject_id: short,
            subject_revision_hash: run.subject_revision_hash,
            idempotency_key: "manual-shortage".into(),
            singleton_trigger_key: None,
            correlation_id: "manual-shortage".into(),
            causation_id: None,
        },
    )
    .is_ok()
    {
        return Err("manual shortfall trigger accepted".into());
    }
    retire_workflow_version(ctx, org, version.id, version.draft_revision)?;
    confirm(&fixture, "After retirement")?;
    if runs().count() != 1 {
        return Err("replayed or retired shortfall trigger started a run".into());
    }
    Ok(())
}
