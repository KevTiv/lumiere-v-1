//! Internal record events. Only the owning domain calls these after its
//! business checks succeed. A workflow cannot raise arbitrary record events.

use super::{
    check_source, control, design, external, schedule::require_automation_publisher,
    DesignStepKind, WorkflowDesign,
};
use crate::helpers::{write_audit_log_v2, AuditLogParams};
use crate::workflow::authorization::{
    require_workflow_company_access, require_workflow_subject_read,
};
use crate::workflow::definitions::{
    workflow, workflow_version, WorkflowTrigger, WorkflowVersion, WorkflowVersionStatus,
};
use crate::workflow::runtime::{start_workflow_internal, StartWorkflowParams};
use spacetimedb::{Identity, ReducerContext};

#[derive(Clone, Copy)]
pub(crate) enum RecordEvent {
    SaleConfirmed { primary_shortfall: bool },
    PurchaseConfirmed,
    CustomerInvoicePosted,
}

impl RecordEvent {
    fn source(self) -> (&'static str, &'static str) {
        match self {
            Self::SaleConfirmed { .. } => ("sale_order", "confirm_sales_order"),
            Self::PurchaseConfirmed => ("purchase_order", "confirm_purchase_order"),
            Self::CustomerInvoicePosted => ("account_move", "post_customer_invoice"),
        }
    }

    fn includes_shortfall(self) -> bool {
        matches!(
            self,
            Self::SaleConfirmed {
                primary_shortfall: true
            }
        )
    }
}

/// Validate both the current publisher and the user who caused the business
/// event before any fields are read, compared, or exported.
fn authorize_event(
    ctx: &ReducerContext,
    version: &WorkflowVersion,
    model: &str,
    spec: &WorkflowDesign,
) -> Result<Identity, String> {
    let org = version.organization_id;
    let company = version.company_id.ok_or("event requires a company")?;
    let extra: &[(&str, &str)] = if spec.sales_shortage {
        &[("stock_quant", "read")]
    } else {
        &[]
    };
    let publisher = require_automation_publisher(ctx, version, model, extra)?;
    require_workflow_company_access(ctx, org, company, ctx.sender())?;
    require_workflow_subject_read(ctx, org, ctx.sender(), model)?;
    for step in &spec.steps {
        match step.kind {
            DesignStepKind::External => {
                external::validate_inputs(ctx, org, model, publisher, &step.mapped_fields)?;
                external::validate_reader(ctx, org, model, ctx.sender(), &step.mapped_fields)?;
            }
            DesignStepKind::Condition => {
                let fields = std::slice::from_ref(&step.condition_field);
                external::validate_reader(ctx, org, model, publisher, fields)?;
                external::validate_reader(ctx, org, model, ctx.sender(), fields)?;
            }
            _ => {}
        }
    }
    Ok(publisher)
}

/// Follow-ups run in the same transaction. An inaccessible or revoked
/// automation is skipped before any workflow writes. Errors *after* entering
/// the runtime must propagate so that a partial instance never commits.
pub(crate) fn dispatch(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    subject_id: u64,
    event: RecordEvent,
) -> Result<(), String> {
    let (model, operation) = event.source();
    for definition in ctx
        .db
        .workflow()
        .workflow_by_org()
        .filter(&organization_id)
        .filter(|row| row.company_id == Some(company_id) && row.model == model)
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
            let Some(spec) = design(&version)? else {
                continue;
            };
            let shortfall = spec.sales_shortage && event.includes_shortfall();
            if !(spec.record_event || shortfall) || control::is_paused(ctx, version.id) {
                continue;
            }

            let Ok(publisher) = authorize_event(ctx, &version, model, &spec) else {
                write_audit_log_v2(
                    ctx,
                    organization_id,
                    AuditLogParams {
                        company_id: Some(company_id),
                        table_name: "workflow_version",
                        record_id: version.id,
                        action: "EVENT_SKIPPED",
                        old_values: None,
                        new_values: None,
                        changed_fields: vec![],
                        metadata: Some(serde_json::json!({
                            "operation": operation, "subject_id": subject_id, "reason": "access_revoked"
                        }).to_string()),
                    },
                );
                continue;
            };
            let revision = check_source(
                ctx,
                organization_id,
                company_id,
                model,
                publisher,
                subject_id,
                &version.snapshot_fields,
            )?;
            // Keep the original shortfall receipt key for published designs.
            // Every version has exactly one model and one event type.
            let prefix = if shortfall {
                "sale-shortage"
            } else {
                "record-event"
            };
            let key = format!("{prefix}:{}:{subject_id}", version.id);
            start_workflow_internal(
                ctx,
                organization_id,
                StartWorkflowParams {
                    company_id,
                    workflow_id: definition.id,
                    workflow_version_id: version.id,
                    subject_model: model.into(),
                    subject_id,
                    subject_revision_hash: revision,
                    idempotency_key: key.clone(),
                    singleton_trigger_key: None,
                    correlation_id: key,
                    causation_id: Some(format!("{operation}:{subject_id}")),
                },
            )?;
        }
    }
    Ok(())
}
