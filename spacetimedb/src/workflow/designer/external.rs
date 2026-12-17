//! Designer external actions have a fixed adapter contract. The private outbox
//! freezes the authorized record projection once, before the first attempt.
use super::{design, schedule::require_automation_publisher, DesignStepKind};
use crate::core::cold_tier_identity::{cold_tier_service_identity, WORKFLOW_WORKER_SERVICE};
use crate::core::permissions::build_policy_snapshot_row;
use crate::workflow::authorization::{
    require_actor_permission, require_workflow_company_access, require_workflow_subject_read,
};
use crate::workflow::definitions::{
    workflow_edge, workflow_version, ConditionFieldDefinition, ConditionValue, ConditionValueType,
    WorkflowActionReference, WorkflowNode, WorkflowRetryKind, WorkflowRetryPolicy,
};
use crate::workflow::delivery::{
    create_workflow_outbox_internal, CreateWorkflowOutboxParams, WorkflowDeliveryGuarantee,
};
use crate::workflow::evaluator::ConditionSnapshot;
use crate::workflow::runtime::{WorkflowInstance, WorkflowToken};
use crate::workflow::subject_snapshot::{build_condition_snapshot, load_subject_row};
use serde_json::{json, Value};
use spacetimedb::{Identity, ReducerContext};

pub(crate) const RECORD_REFERENCE: &str = "workflow.record_reference";
const MAX_ATTEMPTS: u32 = 3;

pub(super) fn configure(node: &mut WorkflowNode) {
    node.action = Some(WorkflowActionReference {
        action_key: RECORD_REFERENCE.into(),
        input_schema_version: 1,
        input: vec![],
    });
    node.retry_policy = Some(WorkflowRetryPolicy {
        kind: WorkflowRetryKind::Exponential,
        max_attempts: MAX_ATTEMPTS,
        initial_delay_seconds: 1,
        max_delay_seconds: 3600,
    });
}

fn mapping(model: &str, fields: &[String]) -> Result<Vec<ConditionFieldDefinition>, String> {
    let money_field = match model {
        "sale_order" | "purchase_order" | "account_move" => "amount_total",
        "account_payment" => "amount",
        _ => return Err("unsupported external workflow subject".into()),
    };
    if fields.len() > 2 || fields.len() == 2 && fields[0] == fields[1] {
        return Err("select each external field only once".into());
    }
    fields
        .iter()
        .map(|field| {
            let value_type = match field.as_str() {
                "state" => ConditionValueType::Code,
                key if key == money_field => ConditionValueType::Money,
                _ => return Err("external field unavailable for this model".into()),
            };
            Ok(ConditionFieldDefinition {
                field_key: field.clone(),
                value_type,
                nullable: false,
            })
        })
        .collect()
}

fn columns_allowed(fields: &[String], allowed: &[String]) -> bool {
    let contains = |key: &str| allowed.iter().any(|field| field == key);
    fields.iter().all(|field| {
        contains(field)
            && (!matches!(field.as_str(), "amount_total" | "amount") || contains("currency_id"))
    })
}

/// Match the four subject registries' read projections. Each has a mandatory
/// ID and supports state, currency and amount in its default projection.
/// Explicit role and user read grants are additive. A money projection needs
/// both the amount and its currency.
pub(super) fn validate_reader(
    ctx: &ReducerContext,
    org: u64,
    model: &str,
    actor: Identity,
    fields: &[String],
) -> Result<(), String> {
    require_workflow_subject_read(ctx, org, actor, model)?;
    let policy = build_policy_snapshot_row(ctx, org, actor)?;
    if fields.is_empty()
        || policy.is_superuser
        || policy.role_permissions.iter().any(|grant| grant == "*:*")
    {
        return Ok(());
    }
    let plural = format!("{model}s");
    let allowed: Vec<_> = policy
        .field_permissions
        .into_iter()
        .filter(|rule| {
            let resource = rule.resource.replace('-', "_");
            resource == "*" || resource == model || resource == plural
        })
        .flat_map(|rule| rule.fields)
        .collect();
    if !allowed.is_empty() && !columns_allowed(fields, &allowed) {
        return Err("workflow fields restricted by column read policy".into());
    }
    Ok(())
}

pub(super) fn validate_inputs(
    ctx: &ReducerContext,
    org: u64,
    model: &str,
    actor: Identity,
    fields: &[String],
) -> Result<(), String> {
    mapping(model, fields)?;
    require_actor_permission(ctx, org, actor, "workflow_outbox", "create")?;
    validate_reader(ctx, org, model, actor, fields)
}

fn record_payload(snapshot: ConditionSnapshot) -> Result<String, String> {
    let mut fields = serde_json::Map::new();
    for field in snapshot.fields {
        let value = match (field.field_key.as_str(), field.value) {
            ("state", ConditionValue::Code(code)) => Value::String(code),
            ("amount" | "amount_total", ConditionValue::Money(money)) => json!({
                "currency": money.currency,
                "minorUnits": money.minor_units.to_string(),
            }),
            _ => return Err("unsupported external field type".into()),
        };
        fields.insert(field.field_key, value);
    }
    Ok(json!({
        "subjectModel": snapshot.subject_model,
        "subjectId": snapshot.subject_id.to_string(),
        "fields": fields,
    })
    .to_string())
}

pub(super) fn enqueue(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
    token: &WorkflowToken,
) -> Result<(), String> {
    let org = instance.organization_id;
    let company = instance.company_id;
    let model = &instance.subject_model;
    let version = ctx
        .db
        .workflow_version()
        .id()
        .find(&instance.workflow_version_id)
        .filter(|v| {
            v.organization_id == org
                && v.company_id == Some(company)
                && v.workflow_id == instance.workflow_id
                && v.content_hash.as_ref() == Some(&instance.definition_hash)
        })
        .ok_or("external action requires the sealed workflow version")?;
    let spec = design(&version)?.ok_or("external action requires a workflow design")?;
    let step = spec
        .steps
        .iter()
        .find(|step| step.key == token.node_key && step.kind == DesignStepKind::External)
        .ok_or("unregistered external workflow step")?;
    let fields = &step.mapped_fields;
    let publisher =
        require_automation_publisher(ctx, &version, model, &[("workflow_outbox", "create")])?;
    validate_reader(ctx, org, model, publisher, fields)?;

    // An event starts under the originating ERP user's identity. Only a
    // registered scheduler can run a cron slot without a human starter.
    let starter = instance.started_by;
    let scheduled = spec.schedule.is_some()
        && ctx
            .db
            .cold_tier_service_identity()
            .cold_tier_service_identity_by_name()
            .filter((&org, &WORKFLOW_WORKER_SERVICE.to_string()))
            .any(|row| row.is_active && row.identity == starter);
    if starter != publisher && !scheduled {
        require_workflow_company_access(ctx, org, company, starter)?;
        if spec.record_event {
            validate_reader(ctx, org, model, starter, fields)?;
        } else {
            validate_inputs(ctx, org, model, starter, fields)?;
        }
    }

    let row = load_subject_row(ctx, org, company, model, instance.subject_id)?;
    let snapshot =
        build_condition_snapshot(model, instance.subject_id, &row, &mapping(model, fields)?)?;
    let edge = ctx
        .db
        .workflow_edge()
        .workflow_edge_by_version()
        .filter(&version.id)
        .find(|edge| {
            edge.from_node_key == token.node_key
                && edge.signal_key.is_none()
                && edge.condition.is_none()
        })
        .ok_or("missing external action transition")?;
    create_workflow_outbox_internal(
        ctx,
        org,
        CreateWorkflowOutboxParams {
            company_id: company,
            instance_id: instance.id,
            token_id: token.id,
            expected_token_revision: token.revision,
            edge_id: edge.id,
            action_key: RECORD_REFERENCE.into(),
            payload: record_payload(snapshot)?,
            semantic_key: format!("workflow-external:{}:{}", instance.id, token.id),
            delivery_guarantee: WorkflowDeliveryGuarantee::ExternallyIdempotent,
            queue_name: "workflow-external".into(),
            job_type: "workflow.external_action".into(),
            priority: 0,
            max_attempts: MAX_ATTEMPTS,
            available_at_micros: None,
            // The queue is public. Do not copy a caller's correlation text or
            // schedule key (which may contain an invoice id) into the queue.
            correlation_id: format!("workflow-instance:{}", instance.id),
            causation_id: Some(format!("workflow-token:{}", token.id)),
        },
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::definitions::MoneyValue;
    use crate::workflow::evaluator::ConditionSnapshotField;

    #[test]
    fn mapping_is_typed_and_model_specific() {
        let amount = ["amount".to_string()];
        let total = ["amount_total".to_string(), "state".to_string()];
        assert!(mapping("account_payment", &amount).is_ok());
        assert!(mapping("account_payment", &total).is_err());
        assert!(mapping("account_move", &amount).is_err());
        assert!(mapping("purchase_order", &total).is_ok());
        assert!(mapping("sale_order", &[]).is_ok());
        assert!(mapping("sale_order", &["state".into(), "state".into()]).is_err());
        assert!(mapping("sale_order", &["partner_id".into()]).is_err());
        assert!(mapping("sale_order", &["url".into()]).is_err());
        assert!(mapping("other", &[]).is_err());
    }

    #[test]
    fn field_policy_includes_identifier_and_money_currency() {
        let fields = ["amount_total".into()];
        assert!(columns_allowed(&[], &["state".into()]));
        assert!(!columns_allowed(&["state".into()], &["id".into()]));
        assert!(!columns_allowed(
            &fields,
            &["id".into(), "amount_total".into()]
        ));
        assert!(columns_allowed(
            &fields,
            &["currency_id".into(), "amount_total".into()]
        ));
    }

    #[test]
    fn only_selected_columns_and_exact_integers_leave_the_snapshot() {
        let body = record_payload(ConditionSnapshot {
            subject_id: u64::MAX,
            subject_model: "account_move".into(),
            subject_revision_hash: "private".into(),
            fields: vec![ConditionSnapshotField {
                field_key: "amount_total".into(),
                value: ConditionValue::Money(MoneyValue {
                    currency: "USD".into(),
                    minor_units: i64::MAX,
                }),
            }],
        })
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap(),
            json!({
                "subjectId": "18446744073709551615",
                "subjectModel": "account_move",
                "fields": {"amount_total": {"currency":"USD", "minorUnits":"9223372036854775807"}},
            })
        );
    }
}
