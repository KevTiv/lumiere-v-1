//! Map designer comparisons to the typed ERP evaluator. The browser never
//! supplies values for the record side of a comparison.
use super::*;
use crate::workflow::evaluator::evaluate_workflow_condition;
use std::collections::BTreeMap;

pub(super) fn fields(spec: &WorkflowDesign) -> Vec<ConditionFieldDefinition> {
    let mut keys = BTreeMap::new();
    for step in &spec.steps {
        if step.kind == DesignStepKind::Condition {
            keys.insert(
                step.condition_field.clone(),
                if step.condition_field == "state" {
                    ConditionValueType::Code
                } else {
                    ConditionValueType::Money
                },
            );
        }
    }
    keys.into_iter()
        .map(|(field_key, value_type)| ConditionFieldDefinition {
            field_key,
            value_type,
            nullable: false,
        })
        .collect()
}

pub(super) fn validate_source(
    ctx: &ReducerContext,
    org: u64,
    model: &str,
    step: &WorkflowDesignStep,
) -> Result<(), String> {
    let amount = if model == "account_payment" {
        "amount"
    } else {
        "amount_total"
    };
    if step.condition_field != "state" {
        if step.condition_field != amount {
            return Err("unsupported workflow comparison field for this model".into());
        }
        if !ctx
            .db
            .currency()
            .currency_by_organization()
            .filter(&org)
            .any(|c| c.active && c.code == step.condition_currency)
        {
            return Err("choose an active comparison currency".into());
        }
    }
    external::validate_reader(
        ctx,
        org,
        model,
        ctx.sender(),
        std::slice::from_ref(&step.condition_field),
    )?;
    program(step).map(|_| ())
}

pub(super) fn program(step: &WorkflowDesignStep) -> Result<ConditionProgram, String> {
    use ConditionComparison as C;
    let op = match step.condition_op.as_str() {
        "eq" => C::Equal,
        "ne" => C::NotEqual,
        "gt" => C::GreaterThan,
        "gte" => C::GreaterThanOrEqual,
        "lt" => C::LessThan,
        "lte" => C::LessThanOrEqual,
        _ => return Err("unsupported workflow comparison".into()),
    };
    let value = match step.condition_field.as_str() {
        "state"
            if matches!(op, C::Equal | C::NotEqual)
                && step.condition_currency.is_empty()
                && !step.condition_value.is_empty()
                && step.condition_value.len() <= 64
                && step
                    .condition_value
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_') =>
        {
            ConditionValue::Code(step.condition_value.clone())
        }
        "amount_total" | "amount" if !step.condition_currency.is_empty() => {
            let minor_units = step
                .condition_value
                .parse::<i64>()
                .map_err(|_| "invalid money comparison")?;
            if minor_units.unsigned_abs() > 9_007_199_254_740_991 {
                return Err("comparison exceeds the supported money range".into());
            }
            ConditionValue::Money(MoneyValue {
                minor_units,
                currency: step.condition_currency.clone(),
            })
        }
        _ => return Err("invalid state or money comparison".into()),
    };
    Ok(ConditionProgram {
        instructions: vec![
            ConditionInstruction::LoadField(step.condition_field.clone()),
            ConditionInstruction::PushValue(value),
            ConditionInstruction::Compare(op),
        ],
    })
}

/// A task or timer can outlive a role assignment or a record state. Resolve
/// both afresh inside the transition and use only the sealed graph's edges.
pub(in crate::workflow) fn choose_transition(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
    token: &WorkflowToken,
) -> Result<(u64, bool), String> {
    let org = instance.organization_id;
    let model = &instance.subject_model;
    let version = ctx
        .db
        .workflow_version()
        .id()
        .find(&instance.workflow_version_id)
        .filter(|v| {
            v.organization_id == org
                && v.company_id == Some(instance.company_id)
                && v.workflow_id == instance.workflow_id
        })
        .ok_or("missing condition version")?;
    let spec = design(&version)?.ok_or("missing workflow design")?;
    let step = spec
        .steps
        .iter()
        .find(|step| step.kind == DesignStepKind::Condition && step.key == token.node_key)
        .ok_or("missing condition step")?;
    let actor = if spec.record_event || spec.sales_shortage || spec.schedule.is_some() {
        schedule::require_automation_publisher(ctx, &version, model, &[])?
    } else {
        super::super::authorization::require_actor_permission(
            ctx,
            org,
            instance.started_by,
            "workflow_instance",
            "create",
        )?;
        instance.started_by
    };
    require_workflow_company_access(ctx, org, instance.company_id, actor)?;
    require_workflow_subject_read(ctx, org, actor, model)?;
    external::validate_reader(
        ctx,
        org,
        model,
        actor,
        std::slice::from_ref(&step.condition_field),
    )?;
    let row = load_subject_row(ctx, org, instance.company_id, model, instance.subject_id)?;
    let snapshot =
        build_condition_snapshot(model, instance.subject_id, &row, &version.snapshot_fields)?;
    let mut condition = None;
    let mut fallback = None;
    for edge in ctx
        .db
        .workflow_edge()
        .workflow_edge_by_version()
        .filter(&version.id)
        .filter(|e| {
            e.from_node_key == token.node_key
                && e.organization_id == org
                && e.company_id == Some(instance.company_id)
        })
    {
        if let Some(predicate) = edge.condition {
            condition = Some((edge.id, predicate));
        } else {
            fallback = Some(edge.id);
        }
    }
    let (edge, predicate) = condition.ok_or("missing condition edge")?;
    let other = fallback.ok_or("missing fallback edge")?;
    let matches = evaluate_workflow_condition(&predicate, &version, &snapshot)?;
    Ok((if matches { edge } else { other }, matches))
}
