//! Atomic editor for the bounded signal and automatic graph dialects.
//! All mutations delegate to the definition reducers to retain audit and provenance.

use super::*;
use crate::workflow::authorization::{
    require_workflow_company_access, require_workflow_subject_read,
};
use crate::workflow::runtime::automatic::NOTIFY_STARTER;
use crate::workflow::subject_snapshot::ensure_supported_model;
use serde::Serialize;

#[derive(Clone, Debug, SpacetimeType, Serialize)]
pub struct WorkflowBuilderNode {
    pub key: String,
    pub name: String,
    pub kind: String,
    pub delay_seconds: u32,
}

#[derive(Clone, Debug, SpacetimeType, Serialize)]
pub struct WorkflowBuilderEdge {
    pub key: String,
    pub source: String,
    pub target: String,
    /// Empty only in automatic mode.
    pub signal: String,
    /// A blank state denotes the fallback path.
    pub state: String,
}

#[derive(Clone, Debug, SpacetimeType, Serialize)]
pub struct SaveWorkflowBuilderDraftParams {
    pub workflow_key: String,
    pub model: String,
    pub name: String,
    /// Zero for a brand new workflow. An edit must supply both ID and revision.
    pub version_id: u64,
    pub expected_revision: u64,
    pub automatic: bool,
    pub nodes: Vec<WorkflowBuilderNode>,
    pub edges: Vec<WorkflowBuilderEdge>,
}

impl SaveWorkflowBuilderDraftParams {
    fn validate(&self) -> Result<(), String> {
        if (self.version_id == 0) != (self.expected_revision == 0) {
            return Err("workflow version and revision must be supplied together".into());
        }
        validate_stable_key("workflow key", &self.workflow_key)?;
        validate_required_text("name", &self.name)?;
        if self.name.len() > 256 || !(2..=64).contains(&self.nodes.len()) || self.edges.len() > 128
        {
            return Err(
                "builder requires a short title, 2–64 steps and at most 128 connections".into(),
            );
        }
        let mut keys = BTreeSet::new();
        for node in &self.nodes {
            validate_stable_key("node key", &node.key)?;
            validate_required_text("step name", &node.name)?;
            if node.name.len() > 256 || !keys.insert(&node.key) {
                return Err("step names must be short and keys must be unique".into());
            }
            node.node_kind(self.automatic)?;
            let mut labels = BTreeSet::new();
            for edge in self.edges.iter().filter(|edge| edge.source == node.key) {
                if self.automatic {
                    if !edge.signal.is_empty()
                        || (node.kind != "Decision" && !edge.state.is_empty())
                    {
                        return Err("only automatic decisions can branch on state".into());
                    }
                    if !edge.state.is_empty() {
                        validate_stable_key("state", &edge.state)?;
                    }
                    if labels.contains("") || !labels.insert(edge.state.as_str()) {
                        return Err("use distinct states and put the fallback last".into());
                    }
                } else {
                    validate_stable_key("signal", &edge.signal)?;
                    if !edge.state.is_empty() || !labels.insert(edge.signal.as_str()) {
                        return Err("manual connections require distinct signals per step".into());
                    }
                }
            }
            if self.automatic && node.kind == "Decision" && labels.len() < 2 {
                return Err("an automatic decision requires a guarded and a fallback path".into());
            }
            if self.automatic && node.kind != "End" && !labels.contains("") {
                return Err("missing automatic fallback connection".into());
            }
        }
        let mut edge_keys = BTreeSet::new();
        for edge in &self.edges {
            validate_stable_key("connection key", &edge.key)?;
            if !edge_keys.insert(&edge.key)
                || !keys.contains(&edge.source)
                || !keys.contains(&edge.target)
            {
                return Err("connections require unique keys and existing endpoints".into());
            }
        }
        Ok(())
    }

    fn snapshot_fields(&self) -> Vec<ConditionFieldDefinition> {
        if self.edges.iter().any(|edge| !edge.state.is_empty()) {
            vec![ConditionFieldDefinition {
                field_key: "state".into(),
                value_type: ConditionValueType::Code,
                nullable: false,
            }]
        } else {
            Vec::new()
        }
    }
}

impl WorkflowBuilderNode {
    fn node_kind(&self, automatic: bool) -> Result<WorkflowNodeKind, String> {
        match (self.kind.as_str(), self.delay_seconds) {
            ("Start", 0) => Ok(WorkflowNodeKind::Start),
            ("End", 0) => Ok(WorkflowNodeKind::End),
            ("Decision", 0) => Ok(WorkflowNodeKind::Decision),
            ("Action", 0) if automatic => Ok(WorkflowNodeKind::Action),
            ("Timer", 1..=31_536_000) if automatic => Ok(WorkflowNodeKind::Timer),
            _ => Err("unsupported step or delay".into()),
        }
    }

    fn into_params(
        self,
        sequence: u32,
        automatic: bool,
    ) -> Result<UpsertWorkflowNodeParams, String> {
        let kind = self.node_kind(automatic)?;
        Ok(UpsertWorkflowNodeParams {
            node_key: self.key,
            name: self.name,
            kind,
            sequence,
            split_kind: WorkflowBranchKind::None,
            join_kind: WorkflowBranchKind::None,
            action: (self.kind == "Action").then(|| WorkflowActionReference {
                action_key: NOTIFY_STARTER.into(),
                input_schema_version: 1,
                input: Vec::new(),
            }),
            task_policy: None,
            timer_policy: (self.delay_seconds > 0).then_some(WorkflowTimerPolicy {
                kind: WorkflowTimerKind::Delay,
                delay_seconds: u64::from(self.delay_seconds),
                calendar_key: None,
            }),
            retry_policy: None,
            subflow: None,
            metadata: None,
        })
    }
}

impl WorkflowBuilderEdge {
    fn into_params(self, sequence: u32) -> UpsertWorkflowEdgeParams {
        UpsertWorkflowEdgeParams {
            edge_key: self.key,
            from_node_key: self.source,
            to_node_key: self.target,
            sequence,
            signal_key: (!self.signal.is_empty()).then_some(self.signal),
            condition: (!self.state.is_empty()).then(|| ConditionProgram {
                instructions: vec![
                    ConditionInstruction::LoadField("state".into()),
                    ConditionInstruction::PushValue(ConditionValue::Code(self.state)),
                    ConditionInstruction::Compare(ConditionComparison::Equal),
                ],
            }),
            metadata: None,
        }
    }
}

/// Keep the request receipt out of the executable hash. Preserve metadata
/// bytes exactly for versions that did not opt into builder authoring.
pub(super) fn executable_metadata(raw: &str) -> std::borrow::Cow<'_, str> {
    use std::borrow::Cow;
    let Ok(serde_json::Value::Object(mut object)) = serde_json::from_str(raw) else {
        return Cow::Borrowed(raw);
    };
    if object.get("builder_version") != Some(&serde_json::json!(1))
        || !object.contains_key("builder_revision")
        || !object.contains_key("builder_request")
    {
        return Cow::Borrowed(raw);
    }
    object.remove("builder_revision");
    object.remove("builder_request");
    Cow::Owned(serde_json::Value::Object(object).to_string())
}

fn first_draft(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    key: &str,
) -> Option<WorkflowVersion> {
    let workflow = ctx
        .db
        .workflow()
        .workflow_by_key()
        .filter(key)
        .find(|row| row.organization_id == organization_id && row.company_id == Some(company_id))?;
    ctx.db
        .workflow_version()
        .workflow_version_by_workflow()
        .filter(workflow.id)
        .find(|row| row.version == 1)
}

/// Create or replace exactly one builder-owned draft. Every sub-operation runs
/// in this reducer's transaction. No partially connected graph can be committed.
#[reducer]
pub fn save_workflow_builder_draft(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: SaveWorkflowBuilderDraftParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "workflow", "write")?;
    require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())?;
    ensure_supported_model(&params.model)?;
    require_workflow_subject_read(ctx, organization_id, ctx.sender(), &params.model)?;
    params.validate()?;
    let request = serde_json::to_vec(&(ctx.sender().to_hex().to_string(), &params))
        .map_err(|error| error.to_string())?;
    let fingerprint = format!("{:x}", Sha256::digest(request));
    let fields = params.snapshot_fields();
    let mut created = false;
    let version = if params.version_id == 0 {
        check_permission(ctx, organization_id, "workflow", "create")?;
        if first_draft(ctx, organization_id, company_id, &params.workflow_key).is_none() {
            created = true;
            create_workflow(
                ctx,
                organization_id,
                Some(company_id),
                CreateWorkflowParams {
                    workflow_key: params.workflow_key.clone(),
                    model: params.model.clone(),
                    name: params.name.clone(),
                    description: None,
                    trigger: WorkflowTrigger::Manual,
                    schema_version: 1,
                    snapshot_fields: fields.clone(),
                    metadata: None,
                },
            )?;
        }
        first_draft(ctx, organization_id, company_id, &params.workflow_key)
            .ok_or("workflow version not found")?
    } else {
        load_version(ctx, organization_id, params.version_id)?
    };
    if version.company_id != Some(company_id) || version.status != WorkflowVersionStatus::Draft {
        return Err("workflow draft unavailable for this company".into());
    }
    let workflow = load_workflow(ctx, organization_id, version.workflow_id)?;
    if workflow.workflow_key != params.workflow_key
        || workflow.model != params.model
        || workflow.company_id != Some(company_id)
    {
        return Err("workflow identity does not match the selected draft".into());
    }
    let marker = version
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
    let current = marker.as_ref().filter(|meta| {
        meta["builder_version"] == 1
            && meta["builder_revision"].as_u64() == Some(version.draft_revision)
    });
    if current.is_some_and(|meta| meta["builder_request"].as_str() == Some(&fingerprint)) {
        return Ok(());
    }
    if params.version_id == 0 {
        if !created {
            return Err("workflow key already exists".into());
        }
    } else {
        load_draft(ctx, organization_id, version.id, params.expected_revision)?;
        if current.is_none() {
            return Err("this draft was edited outside the builder".into());
        }
    }

    let id = version.id;
    let mut revision = version.draft_revision;
    for edge in edges_for_version(ctx, id) {
        if !params.edges.iter().any(|new| new.key == edge.edge_key) {
            delete_workflow_edge(ctx, organization_id, id, revision, edge.edge_key)?;
            revision = next_revision(revision)?;
        }
    }
    for node in nodes_for_version(ctx, id) {
        if !params.nodes.iter().any(|new| new.key == node.node_key) {
            delete_workflow_node(ctx, organization_id, id, revision, node.node_key)?;
            revision = next_revision(revision)?;
        }
    }
    let final_revision = revision
        .checked_add(1 + params.nodes.len() as u64 + params.edges.len() as u64)
        .ok_or("workflow draft revision overflow")?;
    let mut metadata = serde_json::json!({
        "builder_version": 1,
        "builder_revision": final_revision,
        "builder_request": fingerprint,
    });
    if params.automatic {
        metadata["execution_mode"] = serde_json::json!("automatic_v1");
    }
    update_workflow_draft(
        ctx,
        organization_id,
        id,
        revision,
        UpdateWorkflowDraftParams {
            name: params.name,
            description: version.description,
            trigger: WorkflowTrigger::Manual,
            schema_version: 1,
            snapshot_fields: fields,
            metadata: Some(metadata.to_string()),
        },
    )?;
    revision = next_revision(revision)?;
    for (index, node) in params.nodes.into_iter().enumerate() {
        upsert_workflow_node(
            ctx,
            organization_id,
            id,
            revision,
            node.into_params(index as u32 + 1, params.automatic)?,
        )?;
        revision = next_revision(revision)?;
    }
    for (index, edge) in params.edges.into_iter().enumerate() {
        upsert_workflow_edge(
            ctx,
            organization_id,
            id,
            revision,
            edge.into_params(index as u32 + 1),
        )?;
        revision = next_revision(revision)?;
    }
    let saved = load_draft(ctx, organization_id, id, final_revision)?;
    canonical_definition_hash(
        &workflow,
        &saved,
        &nodes_for_version(ctx, id),
        &edges_for_version(ctx, id),
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_metadata_preserves_execution_mode_but_not_actors_or_revisions() {
        let one = r#"{"builder_version":1,"builder_revision":1,"builder_request":"a","execution_mode":"automatic_v1"}"#;
        let two = r#"{"builder_version":1,"builder_revision":2,"builder_request":"b","execution_mode":"automatic_v1"}"#;
        let manual = r#"{"builder_version":1,"builder_revision":1,"builder_request":"a"}"#;
        assert_eq!(executable_metadata(one), executable_metadata(two));
        assert_ne!(executable_metadata(one), executable_metadata(manual));
        for legacy in ["test", r#"{ "legacy": 8 }"#] {
            assert_eq!(executable_metadata(legacy), legacy);
        }
    }

    fn node(key: &str, kind: &str) -> WorkflowBuilderNode {
        WorkflowBuilderNode {
            key: key.into(),
            name: kind.into(),
            kind: kind.into(),
            delay_seconds: 0,
        }
    }

    fn edge(key: &str, source: &str, target: &str, state: &str) -> WorkflowBuilderEdge {
        WorkflowBuilderEdge {
            key: key.into(),
            source: source.into(),
            target: target.into(),
            signal: String::new(),
            state: state.into(),
        }
    }

    fn example() -> SaveWorkflowBuilderDraftParams {
        SaveWorkflowBuilderDraftParams {
            workflow_key: "arrival".into(),
            name: "Arrival".into(),
            model: "purchase_order".into(),
            version_id: 0,
            expected_revision: 0,
            automatic: true,
            nodes: vec![
                node("start", "Start"),
                node("check", "Decision"),
                node("notify", "Action"),
                node("end", "End"),
            ],
            edges: vec![
                edge("start", "start", "check", ""),
                edge("incoming", "check", "notify", "Purchase"),
                edge("other", "check", "end", ""),
                edge("finish", "notify", "end", ""),
            ],
        }
    }

    #[test]
    fn guarded_step_compiles_to_the_native_condition_and_fixed_action() -> Result<(), String> {
        let mut draft = example();
        draft.validate()?;
        let fields = draft.snapshot_fields();
        let edge = draft.edges.remove(1).into_params(2);
        validate_edge_params(&fields, &edge)?;
        let policy = draft.nodes.remove(2).into_params(3, true)?;
        assert_eq!(
            policy
                .action
                .as_ref()
                .map(|action| action.action_key.as_str()),
            Some("workflow.notify_starter")
        );
        assert_eq!(
            edge.condition.ok_or("missing guard")?.instructions,
            vec![
                ConditionInstruction::LoadField("state".into()),
                ConditionInstruction::PushValue(ConditionValue::Code("Purchase".into())),
                ConditionInstruction::Compare(ConditionComparison::Equal),
            ]
        );
        Ok(())
    }

    #[test]
    fn invalid_or_ambiguous_connections_do_not_reach_writes() {
        let mut draft = example();
        draft.edges.swap(1, 2);
        assert!(draft.validate().is_err());
        let mut draft = example();
        draft.edges[2].state = "Purchase".into();
        assert!(draft.validate().is_err());
        let mut draft = example();
        draft.edges.remove(1);
        assert!(draft.validate().is_err());
        let mut draft = example();
        draft.nodes[2].kind = "Subflow".into();
        assert!(draft.validate().is_err());
        let mut draft = example();
        draft.nodes[2].kind = "Timer".into();
        assert!(draft.validate().is_err());
        draft.nodes[2].delay_seconds = 120;
        assert!(draft.validate().is_ok());
        draft.automatic = false;
        assert!(draft.validate().is_err());
    }
}
