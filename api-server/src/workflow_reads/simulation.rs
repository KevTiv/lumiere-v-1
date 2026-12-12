//! Read back one actor-owned simulation of the selected workflow revision.

use super::{allowed_company_ids, row_optional_company_allowed, row_u64};
use crate::{error::ApiError, trusted_context::TrustedOperationContext};
use serde_json::{json, Value};
use stdb_auth::identity_sql_literal;
use stdb_client::StdbClient;

const MAX_TRACE_STEPS: u64 = 4096;

pub(crate) struct WorkflowSimulationReadback {
    pub company_id: Option<u64>,
    pub response: Value,
}

fn simulation_key(raw: Option<&str>) -> Result<&str, ApiError> {
    raw.filter(|key| {
        !key.is_empty()
            && key.len() <= 128
            && key.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b':' | b'-' | b'_')
            })
    })
    .ok_or_else(|| ApiError::BadRequest("A valid workflow simulation key is required".into()))
}

fn unavailable() -> ApiError {
    ApiError::NotFound("Workflow simulation trace not found".into())
}

/// Read the exact result for the authenticated actor and the given version.
pub(crate) async fn read_workflow_simulation_trace(
    owner: &StdbClient,
    context: &TrustedOperationContext,
    workflow_version_id: Option<u64>,
    expected_revision: Option<u64>,
    raw_simulation_key: Option<&str>,
) -> Result<WorkflowSimulationReadback, ApiError> {
    let version = workflow_version_id
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::BadRequest("A workflow version is required".into()))?;
    let revision = expected_revision
        .filter(|revision| *revision > 0)
        .ok_or_else(|| ApiError::BadRequest("A workflow draft revision is required".into()))?;
    let key = simulation_key(raw_simulation_key)?;
    let organization = context.organization_id();
    let identity = identity_sql_literal(context.actor_identity()).map_err(ApiError::Internal)?;
    let companies = allowed_company_ids(owner, organization, Some(context.field_access())).await?;
    let version_sql = format!(
        "SELECT company_id, draft_revision, content_hash FROM workflow_version \
         WHERE organization_id = {organization} AND id = {version}"
    );
    let versions = owner
        .query_sql(&version_sql)
        .await
        .map_err(ApiError::internal)?;
    let current = versions
        .first()
        .filter(|row| row_optional_company_allowed(row, &companies))
        .ok_or_else(unavailable)?;
    if row_u64(current, "draftRevision") != Some(revision) {
        return Err(ApiError::Conflict("Workflow revision changed".into()));
    }

    // Generated draft tests persist the same caller key with a reserved prefix.
    let result_sql = format!(
        "SELECT id, company_id, definition_hash, step_count FROM workflow_simulation_result \
         WHERE organization_id = {organization} AND workflow_version_id = {version} \
         AND create_uid = {identity} \
         AND (simulation_key = '{key}' OR simulation_key = 'draft-test/{key}') LIMIT 2"
    );
    let results = owner
        .query_sql(&result_sql)
        .await
        .map_err(ApiError::internal)?;
    let [result] = results.as_slice() else {
        return Err(unavailable());
    };
    if !row_optional_company_allowed(result, &companies)
        || result.get("companyId") != current.get("companyId")
        || current
            .get("contentHash")
            .and_then(Value::as_str)
            .is_some_and(|hash| result.get("definitionHash").and_then(Value::as_str) != Some(hash))
    {
        return Err(unavailable());
    }
    let id = row_u64(result, "id").ok_or_else(unavailable)?;
    let count = row_u64(result, "stepCount")
        .filter(|count| *count <= MAX_TRACE_STEPS)
        .ok_or_else(unavailable)?;
    let step_sql = format!(
        "SELECT company_id, sequence, kind, node_key, edge_key, outcome FROM workflow_simulation_step \
         WHERE organization_id = {organization} AND simulation_result_id = {id} \
         LIMIT {MAX_TRACE_STEPS}"
    );
    let mut steps = owner
        .query_sql(&step_sql)
        .await
        .map_err(ApiError::internal)?;
    steps.sort_unstable_by_key(|step| row_u64(step, "sequence"));
    if steps.len() as u64 != count
        || steps.iter().zip(1_u64..).any(|(step, sequence)| {
            step.get("companyId") != result.get("companyId")
                || row_u64(step, "sequence") != Some(sequence)
        })
    {
        return Err(unavailable());
    }
    for step in &mut steps {
        if let Some(fields) = step.as_object_mut() {
            fields.remove("companyId");
        }
    }

    Ok(WorkflowSimulationReadback {
        company_id: row_u64(result, "companyId"),
        response: json!({
            "workflowVersionId": version.to_string(),
            "draftRevision": revision.to_string(),
            "simulationKey": key,
            "steps": steps,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workflow_trace_requires_a_bounded_caller_key() {
        assert_eq!(
            simulation_key(Some("sim-abcdef_42")).unwrap(),
            "sim-abcdef_42"
        );
        for invalid in [
            None,
            Some(""),
            Some("a b"),
            Some("draft-test/key"),
            Some("quoted'key"),
        ] {
            assert!(simulation_key(invalid).is_err());
        }
        assert!(simulation_key(Some(&"a".repeat(129))).is_err());
    }
}
