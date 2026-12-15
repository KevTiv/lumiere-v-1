//! Route a confirmed order's primary warehouse shortage to a purchasing task.
//! The sales reducer supplies the result of its authoritative warehouse selection.
//! No stock is reserved or changed here.

use super::{check_source, design, schedule::require_automation_publisher};
use crate::workflow::definitions::{
    workflow, workflow_version, WorkflowTrigger, WorkflowVersionStatus,
};
use crate::workflow::runtime::{start_workflow_internal, StartWorkflowParams};
use spacetimedb::ReducerContext;

/// Called synchronously after a successful confirmation using a resupply warehouse.
/// The sender already passed sales authorization. The current published version's
/// owner must separately retain the rights to run the automation and read stock.
pub(crate) fn on_sale_confirmed(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_id: u64,
) -> Result<(), String> {
    for definition in ctx
        .db
        .workflow()
        .workflow_by_org()
        .filter(&organization_id)
        .filter(|row| row.company_id == Some(company_id) && row.model == "sale_order")
    {
        for version in ctx
            .db
            .workflow_version()
            .workflow_version_by_workflow()
            .filter(&definition.id)
            .filter(|row| {
                row.organization_id == organization_id
                    && row.company_id == Some(company_id)
                    && row.status == WorkflowVersionStatus::Published
                    && row.trigger == WorkflowTrigger::RecordChanged
            })
        {
            if !design(&version)?.is_some_and(|spec| spec.sales_shortage) {
                continue;
            }

            let publisher = require_automation_publisher(
                ctx,
                &version,
                "sale_order",
                &[("stock_quant", "read")],
            )?;
            let revision = check_source(
                ctx,
                organization_id,
                company_id,
                "sale_order",
                publisher,
                order_id,
            )?;
            let key = format!("sale-shortage:{}:{order_id}", version.id);
            start_workflow_internal(
                ctx,
                organization_id,
                StartWorkflowParams {
                    company_id,
                    workflow_id: definition.id,
                    workflow_version_id: version.id,
                    subject_model: "sale_order".into(),
                    subject_id: order_id,
                    subject_revision_hash: revision,
                    idempotency_key: key.clone(),
                    singleton_trigger_key: None,
                    correlation_id: key,
                    causation_id: Some(format!("sales-order:{order_id}:confirm")),
                },
            )?;
        }
    }
    Ok(())
}
