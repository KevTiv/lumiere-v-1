//! Scoped read endpoint for per-company worker provisioning & operator setup status.
//!
//! Returns all four company-scoped workers (`owner_reports`, `expense_integration`,
//! `hr_payroll_handoff`, `project_integration`) for the requested company, including
//! disabled setup checklists, last deterministic receipt, denial audit status, and
//! downtime catch-up progress. Never returns credentials or signing secrets.

use std::collections::BTreeSet;

use serde_json::Value;
use stdb_auth::{has_resource_read_permission, resource_read_denied, FieldAccessContext};

use super::allowed_company_ids;
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::TrustedOperationContext,
    worker_provisioning::{now_micros, WorkerKind},
};

pub(crate) fn has_worker_provisioning_read_permission(access: &FieldAccessContext) -> bool {
    if resource_read_denied(access, "workflows")
        || resource_read_denied(access, "workflow-worker-provisioning")
    {
        return false;
    }
    access.is_superuser
        || has_resource_read_permission(Some(access), "workflows")
        || access.role_permissions.iter().any(|permission| {
            permission == "*:*"
                || permission == "module:workflows:read"
                || permission == "module:workflows:*"
        })
}

pub(crate) async fn read_worker_provisioning(
    state: &AppState,
    context: &TrustedOperationContext,
    requested_company_id: Option<u64>,
) -> Result<Vec<Value>, ApiError> {
    let organization_id = context.organization_id();
    let access = context.field_access();
    if access.organization_id != organization_id {
        return Err(ApiError::Forbidden(
            "Missing organization membership".into(),
        ));
    }
    if !has_worker_provisioning_read_permission(access) {
        return Err(ApiError::Forbidden(
            "Read permission denied for resource 'workflow-worker-provisioning'".into(),
        ));
    }
    let company_id = requested_company_id.filter(|id| *id > 0).ok_or_else(|| {
        ApiError::BadRequest("Choose a company to view worker provisioning".into())
    })?;
    if !allowed_company_ids(&state.stdb, organization_id, Some(access))
        .await?
        .contains(&company_id)
    {
        return Err(ApiError::Forbidden(
            "Worker provisioning company is unavailable".into(),
        ));
    }

    let binding_rows = state
        .stdb
        .query_sql(&format!(
            "SELECT service_name, is_active FROM cold_tier_service_identity \
             WHERE organization_id = {organization_id} AND is_active = true"
        ))
        .await
        .map_err(ApiError::internal)?;
    let active_services = extract_active_worker_services(&binding_rows);

    let snapshot = state.worker_provisioning.company_status_snapshot(
        organization_id,
        company_id,
        &active_services,
        now_micros(),
    );
    snapshot
        .into_iter()
        .map(|row| serde_json::to_value(row).map_err(ApiError::internal))
        .collect()
}

fn extract_active_worker_services(rows: &[Value]) -> BTreeSet<String> {
    let known: BTreeSet<&'static str> = WorkerKind::ALL
        .into_iter()
        .map(WorkerKind::service_name)
        .collect();
    let mut active = BTreeSet::new();
    for row in rows {
        let is_active = row
            .get("isActive")
            .or_else(|| row.get("is_active"))
            .and_then(Value::as_bool)
            == Some(true);
        if !is_active {
            continue;
        }
        if let Some(name) = row
            .get("serviceName")
            .or_else(|| row.get("service_name"))
            .and_then(Value::as_str)
        {
            if known.contains(name) {
                active.insert(name.to_owned());
            }
        }
    }
    active
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn context_with_permissions(perms: Vec<&str>) -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 7,
            role_id: 1,
            role_name: "operator".into(),
            is_superuser: false,
            role_permissions: perms.into_iter().map(str::to_owned).collect(),
            identity_hex: "12".repeat(32),
            field_permissions: vec![],
            role_ids: vec![],
            org_permissions: vec![],
        }
    }

    #[test]
    fn worker_provisioning_read_requires_workflow_permission_and_honors_denials() {
        assert!(!has_worker_provisioning_read_permission(
            &context_with_permissions(vec!["sale_order:read"])
        ));
        assert!(has_worker_provisioning_read_permission(
            &context_with_permissions(vec!["workflow:read"])
        ));
        assert!(has_worker_provisioning_read_permission(
            &context_with_permissions(vec!["module:workflows:read"])
        ));

        let mut denied = context_with_permissions(vec!["workflow:read"]);
        denied.org_permissions.push(stdb_auth::ActionPermission {
            resource: "workflow-worker-provisioning".into(),
            action: "read".into(),
            allow: false,
        });
        assert!(!has_worker_provisioning_read_permission(&denied));
    }

    #[test]
    fn active_worker_services_filter_to_known_active_bindings() {
        let rows = vec![
            json!({"serviceName": "owner_report_worker", "isActive": true}),
            json!({"service_name": "hr_integration_worker", "is_active": true}),
            json!({"serviceName": "expense_integration_worker", "isActive": false}),
            json!({"serviceName": "unrelated_service", "isActive": true}),
        ];
        let active = extract_active_worker_services(&rows);
        assert!(active.contains("owner_report_worker"));
        assert!(active.contains("hr_integration_worker"));
        assert!(!active.contains("expense_integration_worker"));
        assert!(!active.contains("unrelated_service"));
    }
}
