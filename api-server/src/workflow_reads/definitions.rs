//! Workflow definition projections.
use serde_json::Value;

pub(super) fn project_workflow_version(mut row: Value) -> Value {
    // snapshot_fields can be large; omit from list projection if present under either key.
    if let Some(obj) = row.as_object_mut() {
        obj.remove("snapshotFields");
        obj.remove("snapshot_fields");
    }
    row
}

pub(super) fn project_workflow_edge(mut row: Value) -> Value {
    if let Some(fields) = row.as_object_mut() {
        let has_condition = fields
            .remove("condition")
            .is_some_and(|value| !value.is_null());
        fields.insert("hasCondition".into(), Value::Bool(has_condition));
    }
    row
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn workflow_edge_marks_guards_without_exposing_the_condition_program() {
        let source = json!({
            "edgeKey": "review",
            "condition": {"instructions": [{"LoadField": "total"}]},
        });
        assert_eq!(
            project_workflow_edge(source),
            json!({"edgeKey": "review", "hasCondition": true})
        );
        assert_eq!(
            project_workflow_edge(json!({"edgeKey": "review", "condition": null})),
            json!({"edgeKey": "review", "hasCondition": false})
        );
    }
}
