//! Atomic authoring and execution of company-scoped task, approval and delay flows.
//! Only the designer's closed graph subset opts in to automatic node entry.

pub mod control;
pub(crate) mod sales;
mod schedule;

use super::approvals::{create_workflow_human_task_internal, CreateWorkflowHumanTaskParams};
use super::authorization::{require_workflow_company_access, require_workflow_subject_read};
use super::definitions::*;
use super::delivery::{create_workflow_timer_internal, CreateWorkflowTimerParams};
use super::runtime::*;
use super::subject_snapshot::{build_condition_snapshot, load_subject_row};
use crate::core::cold_tier_identity::WORKFLOW_WORKER_SERVICE;
use crate::core::permissions::role;
use crate::core::reference::currency;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use lumiere_policy_core::workflow_schedule::WorkflowCron;
use serde::{Deserialize, Serialize};
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

/// A review records a decision. It never directly posts or confirms an ERP record.
#[derive(SpacetimeType, Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum DesignStepKind {
    Task,
    Approval,
    Delay,
}

/// Stable keys keep the rejection target attached to the same step after reordering.
#[derive(SpacetimeType, Clone, Debug, Serialize, Deserialize)]
pub struct WorkflowDesignStep {
    pub key: String,
    pub name: String,
    pub kind: DesignStepKind,
    pub role_id: u64,
    pub delay_minutes: u32,
    pub reject_to: String,
}

/// Record zero denotes a live overdue customer invoice search.
#[derive(SpacetimeType, Clone, Debug, Serialize, Deserialize)]
pub struct WorkflowDesignSchedule {
    pub cron: String,
    #[serde(default = "utc")]
    pub timezone: String,
    pub subject_id: u64,
}

#[derive(SpacetimeType, Clone, Debug, Serialize, Deserialize)]
pub struct WorkflowDesignPosition {
    pub key: String,
    pub x: i32,
    pub y: i32,
}

#[derive(SpacetimeType, Clone, Debug, Serialize, Deserialize)]
pub struct WorkflowPurchaseGate {
    pub currency: String,
    pub amount_minor: i64,
}

fn utc() -> String {
    "UTC".into()
}

/// Ordered steps follow the success path. Rejection can branch forward or finish.
#[derive(SpacetimeType, Clone, Debug, Serialize, Deserialize)]
pub struct WorkflowDesign {
    pub steps: Vec<WorkflowDesignStep>,
    pub schedule: Option<WorkflowDesignSchedule>,
    #[serde(default)]
    pub layout: Vec<WorkflowDesignPosition>,
    pub purchase_gate: Option<WorkflowPurchaseGate>,
    #[serde(default)]
    pub sales_shortage: bool,
}

/// The workflow key and model are immutable after initial creation.
#[derive(SpacetimeType, Clone, Debug)]
pub struct SaveWorkflowDesignParams {
    pub workflow_key: String,
    pub model: String,
    pub name: String,
    pub design: WorkflowDesign,
}

pub(super) fn design(version: &WorkflowVersion) -> Result<Option<WorkflowDesign>, String> {
    let Some(metadata) = version.metadata.as_deref() else {
        return Ok(None);
    };
    let Ok(mut object) = serde_json::from_str::<serde_json::Value>(metadata) else {
        return Ok(None);
    };
    let Some(value) = object.get_mut("automation_v1") else {
        return Ok(None);
    };
    serde_json::from_value(value.take())
        .map(Some)
        .map_err(|_| "invalid workflow design".into())
}

impl WorkflowDesign {
    fn trigger(&self) -> WorkflowTrigger {
        if self.purchase_gate.is_some() {
            WorkflowTrigger::Signal
        } else if self.sales_shortage {
            WorkflowTrigger::RecordChanged
        } else {
            WorkflowTrigger::Manual
        }
    }

    fn fields(&self) -> Vec<ConditionFieldDefinition> {
        if self.purchase_gate.is_none() {
            return vec![];
        }
        // Exactly the fields produced by the purchase confirmation adapter.
        vec![
            ConditionFieldDefinition {
                field_key: "amount_total".into(),
                value_type: ConditionValueType::Money,
                nullable: false,
            },
            ConditionFieldDefinition {
                field_key: "state".into(),
                value_type: ConditionValueType::Code,
                nullable: false,
            },
        ]
    }
}

fn validate_design(design: &WorkflowDesign) -> Result<(), String> {
    if !(1..=32).contains(&design.steps.len()) {
        return Err("include 1 to 32 workflow steps".into());
    }
    let mut keys = std::collections::BTreeSet::from(["start", "end"]);
    if let Some(gate) = &design.purchase_gate {
        if design.sales_shortage
            || design.schedule.is_some()
            || design.steps.len() != 1
            || design.steps[0].kind != DesignStepKind::Approval
            || design.steps[0].reject_to != "end"
            || !(0..=9_007_199_254_740_991).contains(&gate.amount_minor)
        {
            return Err("purchase confirmation requires one approval and a valid threshold".into());
        }
        keys.extend(["condition", "confirm"]);
    }
    if design.sales_shortage
        && (design.schedule.is_some()
            || design.steps.len() != 1
            || design.steps[0].kind != DesignStepKind::Task)
    {
        return Err("a sales shortfall creates one assigned task".into());
    }
    for step in design.steps.iter().rev() {
        if step.name.trim().is_empty() || step.name.len() > 160 || step.key.len() > 80 {
            return Err("invalid step name or key".into());
        }
        match step.kind {
            DesignStepKind::Delay
                if !(1..=525600).contains(&step.delay_minutes) || step.role_id != 0 =>
            {
                return Err("delay must be between one minute and one year".into())
            }
            DesignStepKind::Task | DesignStepKind::Approval
                if step.role_id == 0 || step.delay_minutes != 0 =>
            {
                return Err("select a role for each task or approval".into())
            }
            _ => {}
        }
        if step.kind == DesignStepKind::Approval {
            if step.reject_to == "start" || !keys.contains(step.reject_to.as_str()) {
                return Err("rejection must go to a later step or finish".into());
            }
        } else if !step.reject_to.is_empty() {
            return Err("only approvals can route rejection".into());
        }
        if !keys.insert(&step.key) {
            return Err("duplicate or reserved step key".into());
        }
    }
    if let Some(schedule) = &design.schedule {
        WorkflowCron::parse(&schedule.cron)?;
        schedule
            .timezone
            .parse::<chrono_tz::Tz>()
            .map_err(|_| "unknown IANA time zone")?;
    }
    let mut placed = std::collections::BTreeSet::new();
    if design.layout.len() > keys.len()
        || design.layout.iter().any(|position| {
            !keys.contains(position.key.as_str())
                || !placed.insert(&position.key)
                || position.x.unsigned_abs() > 1_000_000
                || position.y.unsigned_abs() > 1_000_000
        })
    {
        return Err("invalid or duplicate canvas position".into());
    }
    Ok(())
}

fn compile(
    ctx: &ReducerContext,
    version: &WorkflowVersion,
    design: &WorkflowDesign,
) -> Result<(Vec<WorkflowNode>, Vec<WorkflowEdge>), String> {
    validate_design(design)?;
    let mut nodes = Vec::with_capacity(design.steps.len() + 2);
    let mut edges = Vec::with_capacity(design.steps.len() * 2 + 1);
    let node = |key: &str, name: &str, kind, sequence| WorkflowNode {
        id: 0,
        organization_id: version.organization_id,
        company_id: version.company_id,
        workflow_id: version.workflow_id,
        workflow_version_id: version.id,
        node_key: key.to_owned(),
        name: name.to_owned(),
        kind,
        sequence,
        split_kind: WorkflowBranchKind::None,
        join_kind: WorkflowBranchKind::None,
        action: None,
        task_policy: None,
        timer_policy: None,
        retry_policy: None,
        subflow: None,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: None,
    };
    let mut connect =
        |from: &str, to: &str, signal: Option<&str>, condition: Option<ConditionProgram>| {
            edges.push(WorkflowEdge {
                id: 0,
                organization_id: version.organization_id,
                company_id: version.company_id,
                workflow_id: version.workflow_id,
                workflow_version_id: version.id,
                edge_key: format!(
                    "{}:{}",
                    from,
                    signal.unwrap_or(if condition.is_some() { "above" } else { "next" })
                ),
                from_node_key: from.to_owned(),
                to_node_key: to.to_owned(),
                sequence: edges.len() as u32 + 1,
                signal_key: signal.map(str::to_owned),
                condition,
                metadata: None,
                create_uid: ctx.sender(),
                create_date: ctx.timestamp,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
            });
        };
    nodes.push(node("start", "Start", WorkflowNodeKind::Start, 0));
    if let Some(gate) = &design.purchase_gate {
        nodes.push(node(
            "condition",
            "Check purchase total",
            WorkflowNodeKind::Decision,
            1,
        ));
        connect("start", "condition", None, None);
        connect(
            "condition",
            &design.steps[0].key,
            None,
            Some(ConditionProgram {
                instructions: vec![
                    ConditionInstruction::LoadField("amount_total".into()),
                    ConditionInstruction::PushValue(ConditionValue::Money(MoneyValue {
                        minor_units: gate.amount_minor,
                        currency: gate.currency.clone(),
                    })),
                    ConditionInstruction::Compare(ConditionComparison::GreaterThan),
                ],
            }),
        );
        // A below-threshold request proceeds through the normal ERP confirmation path.
        connect("condition", "confirm", None, None);
    } else {
        connect("start", &design.steps[0].key, None, None);
    }
    for (index, step) in design.steps.iter().enumerate() {
        let next = design
            .steps
            .get(index + 1)
            .map_or("end", |s| s.key.as_str());
        let sequence = nodes.len() as u32;
        if step.kind == DesignStepKind::Delay {
            let mut timer = node(&step.key, &step.name, WorkflowNodeKind::Timer, sequence);
            timer.timer_policy = Some(WorkflowTimerPolicy {
                kind: WorkflowTimerKind::Delay,
                delay_seconds: u64::from(step.delay_minutes) * 60,
                calendar_key: None,
            });
            nodes.push(timer);
            connect(&step.key, next, None, None);
        } else {
            if !ctx.db.role().id().find(&step.role_id).is_some_and(|role| {
                role.organization_id == version.organization_id && role.is_active
            }) {
                return Err("select an active role in this organization".into());
            }
            let approval = step.kind == DesignStepKind::Approval;
            let mut task = node(&step.key, &step.name, WorkflowNodeKind::HumanTask, sequence);
            task.task_policy = Some(WorkflowTaskPolicy {
                kind: if approval {
                    WorkflowHumanTaskKind::ApproveReject
                } else {
                    WorkflowHumanTaskKind::Complete
                },
                assignment: WorkflowTaskAssignment::AnyCandidate,
                candidate_role_ids: vec![step.role_id],
                candidate_group_ids: vec![],
                candidate_unit_ids: vec![],
                require_comment_on_reject: approval,
            });
            nodes.push(task);
            if approval {
                connect(
                    &step.key,
                    if design.purchase_gate.is_some() {
                        "confirm"
                    } else {
                        next
                    },
                    Some("approved"),
                    None,
                );
                connect(&step.key, &step.reject_to, Some("rejected"), None);
            } else {
                connect(&step.key, next, Some("completed"), None);
            }
        }
    }
    if design.purchase_gate.is_some() {
        let mut action = node(
            "confirm",
            "Confirm purchase order",
            WorkflowNodeKind::Action,
            nodes.len() as u32,
        );
        action.action = Some(WorkflowActionReference {
            action_key: super::action_registry::GuardedActionKey::ConfirmPurchaseOrder
                .as_str()
                .into(),
            input_schema_version: super::action_registry::GUARDED_ACTION_SCHEMA_VERSION,
            input: vec![],
        });
        nodes.push(action);
        connect("confirm", "end", None, None);
    }
    nodes.push(node(
        "end",
        "Finish",
        WorkflowNodeKind::End,
        nodes.len() as u32,
    ));
    validate_workflow_graph(&version.snapshot_fields, &nodes, &edges)
        .map_err(|errors| errors.join(", "))?;
    Ok((nodes, edges))
}

fn check_source(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    model: &str,
    actor: Identity,
    subject_id: u64,
) -> Result<String, String> {
    require_workflow_company_access(ctx, org, company, actor)?;
    require_workflow_subject_read(ctx, org, actor, model)?;
    let row = load_subject_row(ctx, org, company, model, subject_id)?;
    Ok(build_condition_snapshot(model, subject_id, &row, &[])?.subject_revision_hash)
}

fn check_design_scope(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    model: &str,
    design: &WorkflowDesign,
) -> Result<(), String> {
    require_workflow_company_access(ctx, org, company, ctx.sender())?;
    if !matches!(
        model,
        "purchase_order" | "sale_order" | "account_move" | "account_payment"
    ) {
        return Err("unsupported workflow designer model".into());
    }
    require_workflow_subject_read(ctx, org, ctx.sender(), model)?;
    if design.schedule.is_some() || design.sales_shortage || design.purchase_gate.is_some() {
        check_permission(ctx, org, "workflow_instance", "create")?;
    }
    if let Some(gate) = &design.purchase_gate {
        check_permission(ctx, org, "purchase_order", "write")?;
        if model != "purchase_order"
            || !ctx
                .db
                .currency()
                .currency_by_organization()
                .filter(&org)
                .any(|c| c.active && c.code == gate.currency)
        {
            return Err("choose an active purchase order currency".into());
        }
    }
    if design.sales_shortage {
        check_permission(ctx, org, "stock_quant", "read")?;
        if model != "sale_order" {
            return Err("shortfall tasks require a sales order".into());
        }
    }
    if let Some(schedule) = &design.schedule {
        if schedule.subject_id == 0 {
            if model != "account_move" {
                return Err(
                    "only overdue customer invoices support automatic record search".into(),
                );
            }
        } else {
            check_source(ctx, org, company, model, ctx.sender(), schedule.subject_id)?;
        }
    }
    Ok(())
}

/// Save the entire graph and header in one revision-checked transaction.
/// A missing version creates a new workflow. Never replace a custom graph.
#[reducer]
pub fn save_workflow_design(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workflow_version_id: Option<u64>,
    expected_revision: u64,
    params: SaveWorkflowDesignParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "workflow", "write")?;
    check_design_scope(
        ctx,
        organization_id,
        company_id,
        &params.model,
        &params.design,
    )?;
    if params.name.trim().is_empty() || params.name.len() > 160 {
        return Err("enter a workflow name up to 160 bytes".into());
    }
    let metadata = Some(serde_json::json!({"automation_v1": params.design}).to_string());
    let version = if let Some(id) = workflow_version_id {
        let draft = load_draft(ctx, organization_id, id, expected_revision)?;
        if draft.company_id != Some(company_id) {
            return Err("draft is outside this company".into());
        }
        let definition = ctx
            .db
            .workflow()
            .id()
            .find(&draft.workflow_id)
            .ok_or("workflow missing")?;
        if definition.organization_id != organization_id
            || definition.company_id != Some(company_id)
            || definition.workflow_key != params.workflow_key
            || definition.model != params.model
        {
            return Err("workflow scope, key or model changed".into());
        }
        let old_nodes = nodes_for_version(ctx, id);
        let old_edges = edges_for_version(ctx, id);
        if design(&draft)?.is_none()
            && (!old_nodes.is_empty()
                || !old_edges.is_empty()
                || draft.metadata.is_some()
                || !draft.snapshot_fields.is_empty()
                || draft.trigger != WorkflowTrigger::Manual)
        {
            return Err("the designer cannot replace a custom workflow".into());
        }
        for edge in old_edges {
            ctx.db.workflow_edge().id().delete(&edge.id);
        }
        for node in old_nodes {
            crate::ai::workflow_provenance::retire_node_provenance(ctx, &draft, &node.node_key);
            ctx.db.workflow_node().id().delete(&node.id);
        }
        ctx.db.workflow_version().id().update(WorkflowVersion {
            name: params.name,
            trigger: params.design.trigger(),
            snapshot_fields: params.design.fields(),
            metadata,
            draft_revision: expected_revision
                .checked_add(1)
                .ok_or("draft revision overflow")?,
            ..draft
        })
    } else {
        if expected_revision != 0 {
            return Err("new workflow cannot have a prior revision".into());
        }
        create_workflow_draft(
            ctx,
            organization_id,
            Some(company_id),
            CreateWorkflowParams {
                workflow_key: params.workflow_key,
                name: params.name,
                model: params.model,
                description: None,
                trigger: params.design.trigger(),
                schema_version: 1,
                snapshot_fields: params.design.fields(),
                metadata,
            },
        )?
    };
    let (nodes, edges) = compile(ctx, &version, &params.design)?;
    for node in nodes {
        ctx.db.workflow_node().insert(node);
    }
    for edge in edges {
        ctx.db.workflow_edge().insert(edge);
    }
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "workflow_version",
            record_id: version.id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(version.draft_revision.to_string()),
            changed_fields: vec![
                "name".into(),
                "metadata".into(),
                "nodes".into(),
                "edges".into(),
            ],
            metadata: None,
        },
    );
    Ok(())
}

/// Recompile before sealing so legacy graph writers cannot silently change routing.
pub(super) fn check_publication(
    ctx: &ReducerContext,
    workflow: &Workflow,
    version: &WorkflowVersion,
    hash: &str,
) -> Result<(), String> {
    let Some(spec) = design(version)? else {
        return Ok(());
    };
    let company = version.company_id.ok_or("designer requires a company")?;
    if workflow.company_id != Some(company)
        || version.snapshot_fields != spec.fields()
        || version.trigger != spec.trigger()
    {
        return Err("invalid workflow design header".into());
    }
    check_design_scope(
        ctx,
        version.organization_id,
        company,
        &workflow.model,
        &spec,
    )?;
    let (nodes, edges) = compile(ctx, version, &spec)?;
    if canonical_definition_hash(workflow, version, &nodes, &edges)? != hash {
        return Err("workflow graph changed outside the designer".into());
    }
    if spec.purchase_gate.is_some() {
        for other in ctx
            .db
            .workflow_version()
            .workflow_version_by_org()
            .filter(&workflow.organization_id)
        {
            if other.status == WorkflowVersionStatus::Published
                && other.company_id.is_none_or(|id| id == company)
                && nodes_for_version(ctx, other.id).iter().any(|n| {
                    n.action
                        .as_ref()
                        .is_some_and(|action| action.action_key == "confirm_purchase_order")
                })
            {
                return Err(format!("purchase confirmation already uses version {}. Review and retire that policy before replacing it", other.id));
            }
        }
    }
    if spec.schedule.is_some() || spec.sales_shortage {
        for other in ctx
            .db
            .workflow_version()
            .workflow_version_by_workflow()
            .filter(&workflow.id)
        {
            if other.status == WorkflowVersionStatus::Published
                && design(&other)?.is_some_and(|d| d.schedule.is_some() || d.sales_shortage)
            {
                return Err(
                    "retire the previous automated version before publishing another".into(),
                );
            }
        }
    }
    Ok(())
}

/// Resolve the one unconditional Start edge. A design starts directly in its
/// first waiting state so the start receipt references the actionable token.
pub(super) fn entry_node(
    ctx: &ReducerContext,
    version: &WorkflowVersion,
    params: &StartWorkflowParams,
) -> Result<Option<WorkflowNode>, String> {
    if design(version)?.is_none_or(|d| d.purchase_gate.is_some()) {
        return Ok(None);
    }
    let actor = if crate::core::cold_tier_identity::is_active_cold_tier_service_identity(
        ctx,
        version.organization_id,
        WORKFLOW_WORKER_SERVICE,
    ) {
        version.published_uid.ok_or("schedule has no publisher")?
    } else {
        ctx.sender()
    };
    let hash = check_source(
        ctx,
        version.organization_id,
        params.company_id,
        &params.subject_model,
        actor,
        params.subject_id,
    )?;
    if hash != params.subject_revision_hash {
        return Err("workflow subject changed".into());
    }
    let node = ctx
        .db
        .workflow_node()
        .workflow_node_by_version()
        .filter(&version.id)
        .find(|node| node.sequence == 1)
        .ok_or("workflow has no entry step")?;
    Ok(Some(node))
}

/// Materialize exactly one wait in the transaction entering this token.
pub(super) fn enter_wait(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
    token: &WorkflowToken,
) -> Result<(), String> {
    let node = ctx
        .db
        .workflow_node()
        .id()
        .find(&token.node_id)
        .ok_or("missing workflow step")?;
    match node.kind {
        WorkflowNodeKind::HumanTask => {
            create_workflow_human_task_internal(
                ctx,
                instance.organization_id,
                instance.company_id,
                CreateWorkflowHumanTaskParams {
                    instance_id: instance.id,
                    token_id: token.id,
                    guarded_action: None,
                    requested_by: instance.started_by,
                    correlation_id: instance.correlation_id.clone(),
                    subject_revision_hash: None,
                },
            )?;
        }
        WorkflowNodeKind::Timer => {
            let delay = node.timer_policy.ok_or("missing delay")?.delay_seconds;
            let micros = i64::try_from(delay)
                .ok()
                .and_then(|seconds| seconds.checked_mul(1_000_000))
                .and_then(|delta| {
                    ctx.timestamp
                        .to_micros_since_unix_epoch()
                        .checked_add(delta)
                })
                .ok_or("delay out of range")?;
            let edge = ctx
                .db
                .workflow_edge()
                .workflow_edge_by_version()
                .filter(&instance.workflow_version_id)
                .find(|e| e.from_node_key == token.node_key && e.signal_key.is_none())
                .ok_or("missing delay transition")?;
            create_workflow_timer_internal(
                ctx,
                instance.organization_id,
                CreateWorkflowTimerParams {
                    company_id: instance.company_id,
                    instance_id: instance.id,
                    token_id: token.id,
                    expected_token_revision: token.revision,
                    edge_id: edge.id,
                    due_at: Timestamp::from_micros_since_unix_epoch(micros),
                    semantic_key: format!("design-delay:{}:{}", instance.id, token.id),
                    correlation_id: instance.correlation_id.clone(),
                    causation_id: instance.causation_id.clone(),
                },
            )?;
        }
        _ => return Err("unsupported workflow wait".into()),
    }
    Ok(())
}

/// Only the registered worker can request a tick. The database supplies the
/// clock, actor, company, subject and slot key from the sealed version.
#[reducer]
pub fn run_workflow_schedule(
    ctx: &ReducerContext,
    organization_id: u64,
    workflow_version_id: u64,
) -> Result<(), String> {
    schedule::run_workflow_schedule(ctx, organization_id, workflow_version_id)
}

/// Prevent an abandoned delay from consuming a worker polling slot forever.
/// Leave unrelated timers on non-designer workflows to their existing owners.
pub(super) fn cancel_delays(
    ctx: &ReducerContext,
    instance: &WorkflowInstance,
) -> Result<(), String> {
    use super::delivery::{
        cancel_workflow_timer_internal, workflow_timer, CancelWorkflowTimerParams,
        WorkflowTimerStatus,
    };
    let pending = ctx
        .db
        .workflow_timer()
        .workflow_timer_by_instance()
        .filter(&instance.id)
        .filter(|t| {
            t.status == WorkflowTimerStatus::Pending && t.semantic_key.starts_with("design-delay:")
        })
        .collect::<Vec<_>>();
    for timer in pending {
        cancel_workflow_timer_internal(
            ctx,
            instance.organization_id,
            CancelWorkflowTimerParams {
                company_id: instance.company_id,
                timer_id: timer.id,
                expected_timer_revision: timer.revision,
                idempotency_key: format!("cancel-delay:{}", timer.id),
                reason: "Workflow cancelled".into(),
            },
        )?;
    }
    Ok(())
}
