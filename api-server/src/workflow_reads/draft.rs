//! Exact revision reads for authoring. List endpoints intentionally omit
//! executable fields and must never be used to reconstruct an editable graph.

use super::{allowed_company_ids, enum_tag, row_u64, WorkflowReadback};
use crate::{error::ApiError, trusted_context::TrustedOperationContext};
use serde_json::{json, Value};
use stdb_client::StdbClient;

const VERSION: &str = "company_id, workflow_id, status, draft_revision, name, trigger, schema_version, metadata, description, snapshot_fields";
const NODE: &str = "company_id, node_key, name, kind, sequence, split_kind, join_kind, action, task_policy, timer_policy, retry_policy, subflow, metadata";
const EDGE: &str =
    "company_id, edge_key, from_node_key, to_node_key, sequence, signal_key, condition, metadata";

pub(crate) const DRAFT_RESOURCES: &[(&str, &str)] = &[
    ("workflow-versions", VERSION),
    ("workflow-nodes", NODE),
    ("workflow-edges", EDGE),
];

fn unavailable() -> ApiError {
    ApiError::NotFound("Workflow draft unavailable".into())
}

fn check_revision(rows: &[Value], company: u64, revision: u64) -> Result<(), ApiError> {
    let [row] = rows else {
        return Err(unavailable());
    };
    if row_u64(row, "companyId") != Some(company) {
        return Err(unavailable());
    }
    if enum_tag(row, "status").as_deref() != Some("Draft")
        || row_u64(row, "draftRevision") != Some(revision)
    {
        return Err(ApiError::Conflict("Workflow revision changed".into()));
    }
    Ok(())
}

fn in_company(row: &Value, company: u64) -> bool {
    row.get("company_id")
        .and_then(|value| row_u64(value, "some"))
        == Some(company)
}

pub(crate) async fn read_workflow_draft(
    owner: &StdbClient,
    context: &TrustedOperationContext,
    company: Option<u64>,
    version: Option<u64>,
    revision: Option<u64>,
) -> Result<WorkflowReadback, ApiError> {
    let (Some(company), Some(version), Some(revision)) = (company, version, revision) else {
        return Err(ApiError::BadRequest(
            "Select a company and workflow revision".into(),
        ));
    };
    let org = context.organization_id();
    if !allowed_company_ids(owner, org, Some(context.field_access()))
        .await?
        .contains(&company)
    {
        return Err(unavailable());
    }
    let version_scope = format!("organization_id = {org} AND id = {version}");
    let header = format!(
        "SELECT company_id, status, draft_revision FROM workflow_version WHERE {version_scope}"
    );
    let initial = owner.query_sql(&header).await.map_err(ApiError::internal)?;
    check_revision(&initial, company, revision)?;

    // Preserve SATS wrappers for typed conditions and action inputs. An extra
    // row distinguishes an oversized version from a complete, editable one.
    let scope = format!("organization_id = {org} AND workflow_version_id = {version}");
    let versions = owner
        .query_sql_sats(&format!(
            "SELECT {VERSION} FROM workflow_version WHERE {version_scope}"
        ))
        .await
        .map_err(ApiError::internal)?;
    let [detail] = versions.as_slice() else {
        return Err(unavailable());
    };
    let nodes = owner
        .query_sql_sats(&format!(
            "SELECT {NODE} FROM workflow_node WHERE {scope} LIMIT 65"
        ))
        .await
        .map_err(ApiError::internal)?;
    let edges = owner
        .query_sql_sats(&format!(
            "SELECT {EDGE} FROM workflow_edge WHERE {scope} LIMIT 129"
        ))
        .await
        .map_err(ApiError::internal)?;
    if !in_company(detail, company)
        || !nodes
            .iter()
            .chain(&edges)
            .all(|row| in_company(row, company))
    {
        return Err(unavailable());
    }
    if nodes.len() > 64 || edges.len() > 128 {
        return Err(ApiError::BadRequest(
            "Workflow exceeds the builder limit".into(),
        ));
    }
    // A publish or edit committed between queries must invalidate this read.
    let current = owner.query_sql(&header).await.map_err(ApiError::internal)?;
    check_revision(&current, company, revision)?;
    Ok(WorkflowReadback {
        company_id: Some(company),
        response: json!({
            "companyId": company.to_string(),
            "versionId": version.to_string(),
            "revision": revision.to_string(),
            "version": detail, "nodes": nodes, "edges": edges,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_current_company_draft_is_editable() {
        let mut row = json!({"companyId":3, "status":"Draft", "draftRevision":"8"});
        assert!(check_revision(&[row.clone()], 3, 8).is_ok());
        assert!(matches!(
            check_revision(&[row.clone()], 4, 8),
            Err(ApiError::NotFound(_))
        ));
        assert!(matches!(
            check_revision(&[row.clone()], 3, 7),
            Err(ApiError::Conflict(_))
        ));
        row["status"] = json!("Published");
        assert!(check_revision(&[row], 3, 8).is_err());
        assert!(in_company(&json!({"company_id":{"some":3}}), 3));
        assert!(!in_company(&json!({"company_id":{"none":[]}}), 3));
        assert!(!in_company(&json!({"company_id":{"some":4}}), 3));
    }
}
