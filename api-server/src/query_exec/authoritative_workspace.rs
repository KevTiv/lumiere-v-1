//! Additional source and field checks for the live workspace projections.
//! The query handlers resolve the actor's current company before entering here.

use super::row_values::row_u64;
use crate::error::ApiError;
use lumiere_policy_core::assistant_records::{AssistantRecord, POS_SESSION, WORKFLOW_VERSION};
use serde_json::Value;
use std::collections::BTreeSet;
use stdb_auth::{
    has_resource_field_read_permission, has_resource_read_permission, registry_get,
    resource_read_denied, FieldAccessContext,
};
use stdb_client::{sql_column_json_key, StdbClient};

fn not_found() -> ApiError {
    ApiError::NotFound("Authoritative resource not found".into())
}

/// The live detail contract is narrower than the normal list projection.
/// Apply the actor's current field mask even for date and label predicates.
pub(super) fn columns(
    spec: &AssistantRecord,
    access: &FieldAccessContext,
) -> Result<Vec<String>, ApiError> {
    let source = spec.resource;
    if !has_resource_read_permission(Some(access), source)
        || resource_read_denied(access, spec.entity)
        || !registry_get(source).is_some_and(|entry| entry.table == spec.entity)
    {
        return Err(not_found());
    }
    let register_scoped = source == POS_SESSION.resource;
    let selected: Vec<_> = spec
        .fields
        .iter()
        .copied()
        .filter(|field| !(register_scoped && *field == "company_id"))
        .filter(|field| has_resource_field_read_permission(Some(access), source, field))
        .collect();
    let owner = if register_scoped {
        "config_id"
    } else {
        "company_id"
    };
    if ["id", "organization_id", owner]
        .iter()
        .any(|field| !selected.contains(field))
    {
        return Err(not_found());
    }
    if register_scoped
        && (resource_read_denied(access, "pos_config")
            || ["id", "organization_id", "company_id"].iter().any(|field| {
                !has_resource_field_read_permission(Some(access), "pos-configs", field)
            }))
    {
        return Err(not_found());
    }
    Ok(selected.into_iter().map(str::to_owned).collect())
}

/// Workflow versions are private. Their existing reader applies active
/// membership and workflow scope with owner credentials. Never issue a public
/// registry SELECT against this table or forward the full definition.
pub(super) async fn workflow_versions(
    owner: &StdbClient,
    organization_id: u64,
    company_id: u64,
    access: &FieldAccessContext,
) -> Result<Vec<Value>, ApiError> {
    if organization_id == 0 || company_id == 0 || access.organization_id != organization_id {
        return Err(not_found());
    }
    let fields = columns(&WORKFLOW_VERSION, access)?;
    let owner = owner
        .with_query_limits(512, 2 * 1024 * 1024)
        .map_err(ApiError::internal)?;
    let rows = crate::workflow_reads::execute_private_workflow_query(
        &owner,
        WORKFLOW_VERSION.resource,
        organization_id,
        &access.identity_hex,
        Some(access),
        Some(company_id),
    )
    .await?
    .ok_or_else(not_found)?;
    Ok(rows
        .into_iter()
        .filter_map(|row| project_version(&row, organization_id, company_id, &fields))
        .collect())
}

fn project_version(
    row: &Value,
    organization_id: u64,
    company_id: u64,
    fields: &[String],
) -> Option<Value> {
    let company = row.get("companyId").or_else(|| row.get("company_id"))?;
    if row_u64(row, "organizationId", "organization_id") != Ok(Some(organization_id))
        || !((WORKFLOW_VERSION.shared_company && company.is_null())
            || row_u64(row, "companyId", "company_id") == Ok(Some(company_id)))
        || !matches!(row_u64(row, "id", "id"), Ok(Some(id)) if id > 0)
    {
        return None;
    }
    let mut result = serde_json::Map::new();
    for field in fields {
        let key = sql_column_json_key(field);
        if let Some(value) = row.get(&key).or_else(|| row.get(field)) {
            result.insert(key, value.clone());
        }
    }
    Some(Value::Object(result))
}

/// A session carries a register ID, never a company ID. Resolve only the
/// registers referenced by this bounded result, under actor credentials.
pub(super) async fn bind_session_companies(
    client: &StdbClient,
    rows: &mut Vec<Value>,
    organization_id: u64,
    company_id: u64,
) -> Result<(), ApiError> {
    let ids = rows
        .iter()
        .filter(|row| {
            row_u64(row, "organizationId", "organization_id") == Ok(Some(organization_id))
        })
        .filter_map(|row| row_u64(row, "configId", "config_id").ok().flatten())
        .filter(|id| *id > 0)
        .collect::<BTreeSet<_>>();
    if ids.is_empty() {
        rows.clear();
        return Ok(());
    }
    let predicate = ids
        .iter()
        .map(|id| format!("id = {id}"))
        .collect::<Vec<_>>()
        .join(" OR ");
    let sql = format!(
        "SELECT id, organization_id, company_id FROM pos_config WHERE organization_id = {organization_id} AND company_id = {company_id} AND ({predicate})"
    );
    let configs = client
        .with_query_limits(ids.len(), 64 * 1024)
        .map_err(ApiError::internal)?
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    retain_verified_sessions(rows, &configs, organization_id, company_id);
    Ok(())
}

fn retain_verified_sessions(
    rows: &mut Vec<Value>,
    configs: &[Value],
    organization_id: u64,
    company_id: u64,
) {
    let allowed = configs
        .iter()
        .filter(|row| {
            row_u64(row, "organizationId", "organization_id") == Ok(Some(organization_id))
                && row_u64(row, "companyId", "company_id") == Ok(Some(company_id))
        })
        .filter_map(|row| row_u64(row, "id", "id").ok().flatten())
        .filter(|id| *id > 0)
        .collect::<BTreeSet<_>>();
    rows.retain_mut(|row| {
        if row_u64(row, "organizationId", "organization_id") != Ok(Some(organization_id))
            || !matches!(row_u64(row, "configId", "config_id"), Ok(Some(id)) if allowed.contains(&id))
            || row.get("company_id").is_some() || row.get("companyId").is_some()
        {
            return false;
        }
        row["companyId"] = Value::from(company_id);
        true
    });
}

#[cfg(test)]
mod tests {
    use super::super::authoritative::authoritative_record_sql;
    use super::*;
    use lumiere_policy_core::assistant_records::LIVE_RECORDS;
    use serde_json::json;

    fn grants(resources: &[&str]) -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 42,
            role_id: 7,
            role_permissions: resources
                .iter()
                .map(|name| format!("{name}:read"))
                .collect(),
            ..FieldAccessContext::default()
        }
    }

    #[test]
    fn exact_live_reads_apply_permissions_and_project_only_the_allowed_columns() {
        for spec in LIVE_RECORDS {
            let access = grants(&[spec.entity, "pos_config"]);
            assert!(columns(spec, &grants(&[])).is_err());
            let fields = columns(spec, &access).unwrap();
            let expected: Vec<_> = spec
                .fields
                .iter()
                .copied()
                .filter(|field| spec.resource != POS_SESSION.resource || *field != "company_id")
                .collect();
            assert_eq!(fields, expected, "{}", spec.resource);
            let statement = authoritative_record_sql(spec.resource, 42, 7, 9, Some(&access));
            if spec.resource == WORKFLOW_VERSION.resource {
                // A public SQL fallback must remain unreachable.
                assert!(statement.is_err());
                continue;
            }
            let (sql, _) = statement.unwrap();
            assert!(sql.contains(&format!("FROM {} WHERE organization_id = 42", spec.entity)));
            assert!(sql.ends_with(" AND id = 9"));
            if spec.resource == POS_SESSION.resource {
                assert!(!sql.contains("company_id"));
                assert!(sql.contains("config_id"));
                assert!(columns(spec, &grants(&["pos_session"])).is_err());
            } else {
                assert!(sql.contains(" AND company_id = 7"));
            }
            assert_eq!(
                sql.contains("deleted_at"),
                spec.resource == "leave-requests"
            );
            assert!(authoritative_record_sql(spec.resource, 43, 7, 9, Some(&access)).is_err());
            for private in [
                "employee_id",
                "client_name",
                "notes",
                "employee_cost",
                "sell_rate",
                "user_id",
                "cash_register_balance",
                "metadata",
            ] {
                assert!(!sql.contains(private), "{sql}");
            }
        }
    }

    #[test]
    fn workflow_projection_retains_only_an_explicit_shared_or_current_company_version() {
        let mut access = grants(&["workflow_version"]);
        access.field_permissions.push(
            serde_json::from_value(json!({
                "organizationId":42,"roleId":7,"resource":"workflow-versions","action":"read",
                "allowedFields":["company_id", "version", "status"]
            }))
            .unwrap(),
        );
        let fields = columns(&WORKFLOW_VERSION, &access).unwrap();
        let mut row = json!({"organizationId":42,"id":"9007199254740993","version":3,"status":"Draft",
            "name":"private","description":"private","snapshotFields":"private","metadata":"private"});
        assert!(project_version(&row, 42, 7, &fields).is_none());
        for hidden in [json!(0), json!(8), json!("invalid"), json!({"none": []})] {
            row["companyId"] = hidden;
            assert!(project_version(&row, 42, 7, &fields).is_none());
        }
        for company in [json!(null), json!("7")] {
            row["companyId"] = company.clone();
            assert_eq!(
                project_version(&row, 42, 7, &fields),
                Some(json!({
                    "organizationId":42,"id":"9007199254740993","companyId":company,"version":3,"status":"Draft"
                }))
            );
            assert!(project_version(&row, 43, 7, &fields).is_none());
        }
    }

    #[test]
    fn sessions_require_their_current_register_and_visible_binding() {
        let mut access = grants(&["pos_session", "pos_config"]);
        access.field_permissions.push(serde_json::from_value(json!({
            "organizationId":42,"roleId":7,"resource":"pos-configs","action":"read","allowedFields":["name"]
        })).unwrap());
        assert!(columns(&POS_SESSION, &access).is_err());
        let mut sessions = vec![
            json!({"organizationId":42,"id":1,"configId":21}),
            json!({"organizationId":42,"id":2,"configId":22}),
            json!({"organizationId":42,"id":3,"configId":23}),
            json!({"organizationId":42,"id":4,"configId":24}),
            json!({"organizationId":42,"id":5,"configId":21,"companyId":7}),
            json!({"organizationId":43,"id":6,"configId":21}),
        ];
        let configs = [
            json!({"organization_id":42,"id":21,"company_id":7}),
            json!({"organization_id":42,"id":22,"company_id":8}),
            json!({"organization_id":43,"id":23,"company_id":7}),
        ];
        retain_verified_sessions(&mut sessions, &configs, 42, 7);
        assert_eq!(
            sessions,
            vec![json!({"organizationId":42,"id":1,"configId":21,"companyId":7})]
        );
    }
}
