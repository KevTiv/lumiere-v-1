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

pub(super) fn has_schedule(row: &Value) -> bool {
    row["metadata"]
        .as_str()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .is_some_and(|meta| meta["automation_v1"]["schedule"].is_object())
}

pub(super) fn attach_controls(versions: &mut [Value], controls: Vec<Value>) {
    use super::row_u64;
    let controls = controls
        .into_iter()
        .filter_map(|row| {
            let key = (
                row_u64(&row, "companyId")?,
                row_u64(&row, "workflowVersionId")?,
            );
            Some((key, (row["paused"].as_bool()?, row_u64(&row, "revision")?)))
        })
        .collect::<std::collections::HashMap<_, _>>();
    for row in versions {
        if let (Some(company), Some(id)) = (row_u64(row, "companyId"), row_u64(row, "id")) {
            if let Some((paused, revision)) = controls.get(&(company, id)) {
                row["schedulePaused"] = (*paused).into();
                row["scheduleRevision"] = (*revision).into();
            }
        }
    }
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
    fn workflow_schedule_control_requires_same_company_and_version() {
        let mut rows = vec![json!({"id":4,"companyId":3}), json!({"id":5,"companyId":2})];
        attach_controls(
            &mut rows,
            vec![
                json!({"workflowVersionId":4,"companyId":3,"paused":true,"revision":7}),
                json!({"workflowVersionId":5,"companyId":3,"paused":false,"revision":9}),
            ],
        );
        assert_eq!(rows[0]["scheduleRevision"], 7);
        assert_eq!(rows[0]["schedulePaused"], true);
        assert!(rows[1].get("schedulePaused").is_none());
    }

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
