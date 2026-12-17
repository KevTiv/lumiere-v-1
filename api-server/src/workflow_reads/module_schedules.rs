//! Read-only inventory of module-owned business jobs. The workflow permission
//! is checked by the query route. It does not grant access to native modules.

use super::{allowed_company_ids, row_u64};
use crate::error::ApiError;
use futures_util::future::try_join_all;
use serde_json::{json, Value};
use stdb_auth::{
    has_resource_field_projection_permission, has_resource_read_permission, resource_read_denied,
    FieldAccessContext,
};
use stdb_client::StdbClient;

const LIMIT: usize = 250;

// Each entry is a fixed projection. Never accept table or field names from
// the request, or return job payloads, recipient lists or business records.
struct Source {
    table: &'static str,
    resource: &'static str,
    company_scoped: bool,
}

const SOURCES: &[Source] = &[
    Source {
        table: "replenishment_run_job",
        resource: "replenishment-rules",
        company_scoped: true,
    },
    Source {
        table: "sales_sla_escalation_job",
        resource: "sale-orders",
        company_scoped: true,
    },
    Source {
        table: "tax_deadline_status_job",
        resource: "tax-deadlines",
        company_scoped: false,
    },
    Source {
        table: "helpdesk_sla_check_job",
        resource: "helpdesk-tickets",
        company_scoped: false,
    },
    Source {
        table: "document_retention_purge_job",
        resource: "documents",
        company_scoped: false,
    },
];

impl Source {
    fn permitted(&self, access: &FieldAccessContext) -> bool {
        if resource_read_denied(access, "workflows")
            || resource_read_denied(access, "workflow-module-schedules")
            || !has_resource_read_permission(Some(access), self.resource)
        {
            return false;
        }
        let visible = |resource, field| {
            !resource_read_denied(access, resource)
                && has_resource_field_projection_permission(Some(access), resource, field)
        };
        // A parent resource grant cannot override an explicit job denial.
        // Match the native projection keys when a job has a registered read.
        let job_resource = match self.table {
            "replenishment_run_job" => "replenishment-run-jobs",
            "document_retention_purge_job" => "document-retention-purge-jobs",
            table => table,
        };
        if !visible(job_resource, "scheduled_at")
            || (self.company_scoped && !visible(job_resource, "company_id"))
        {
            return false;
        }
        match self.table {
            "document_retention_purge_job" => {
                has_resource_read_permission(Some(access), job_resource)
            }
            "helpdesk_sla_check_job" => visible(self.resource, "sla_deadline"),
            "sales_sla_escalation_job" => visible(self.resource, "company_id"),
            "tax_deadline_status_job" | "replenishment_run_job" => true,
            _ => false,
        }
    }

    fn sql(&self, org: u64, company: u64) -> String {
        let (columns, filter) = if self.company_scoped {
            (", company_id", format!(" AND company_id = {company}"))
        } else {
            ("", String::new())
        };
        format!(
            "SELECT scheduled_id, organization_id, scheduled_at{columns} FROM {} WHERE organization_id = {org}{filter} LIMIT {}",
            self.table, LIMIT + 1,
        )
    }

    fn project(&self, row: &Value, org: u64, company: u64) -> Option<Value> {
        if row_u64(row, "organizationId") != Some(org)
            || (self.company_scoped && row_u64(row, "companyId") != Some(company))
        {
            return None;
        }
        Some(json!({
            "source": self.table,
            "scheduledId": row_u64(row, "scheduledId")?.to_string(),
            "scheduledAt": row.get("scheduledAt")?,
            "organizationId": org,
            "companyId": self.company_scoped.then_some(company),
        }))
    }
}

pub(super) async fn read(
    owner: &StdbClient,
    organization_id: u64,
    company_id: Option<u64>,
    field_access: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    let access = field_access
        .filter(|access| access.organization_id == organization_id)
        .ok_or_else(|| ApiError::Forbidden("Missing organization membership".into()))?;
    let company = company_id
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::BadRequest("Choose a company to view schedules".into()))?;
    if !allowed_company_ids(owner, organization_id, field_access)
        .await?
        .contains(&company)
    {
        return Err(ApiError::Forbidden(
            "Schedule company is unavailable".into(),
        ));
    }
    let sources = SOURCES.iter().filter(|source| source.permitted(access));
    let pages = try_join_all(sources.map(|source| async move {
        let rows = owner
            .query_sql(&source.sql(organization_id, company))
            .await
            .map_err(ApiError::internal)?;
        let mut jobs: Vec<_> = rows
            .iter()
            .take(LIMIT)
            .filter_map(|row| source.project(row, organization_id, company))
            .collect();
        if rows.len() > LIMIT {
            jobs.push(json!({"source": source.table, "truncated": true}));
        }
        Ok::<_, ApiError>(jobs)
    }))
    .await?;
    Ok(pages.into_iter().flatten().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn access(grant: &str) -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 17,
            role_id: 1,
            role_name: "test".into(),
            is_superuser: false,
            role_permissions: vec!["workflow:read".into(), grant.into()],
            identity_hex: "12".repeat(32),
            field_permissions: vec![],
            role_ids: vec![],
            org_permissions: vec![],
        }
    }

    #[test]
    fn native_permissions_are_required_and_unrelated_jobs_stay_hidden() {
        for grant in [
            "workflow:*",
            "organization:read",
            "replenishment_rule:write",
        ] {
            assert!(SOURCES
                .iter()
                .all(|source| !source.permitted(&access(grant))));
        }
        for (resource, expected) in [
            ("replenishment_rule", "replenishment_run_job"),
            ("sale_order", "sales_sla_escalation_job"),
            ("tax_deadline", "tax_deadline_status_job"),
            ("helpdesk_ticket", "helpdesk_sla_check_job"),
            ("document", "document_retention_purge_job"),
        ] {
            let mut actor = access(&format!("{resource}:read"));
            if resource == "document" {
                assert!(SOURCES.iter().all(|source| !source.permitted(&actor)));
                actor
                    .role_permissions
                    .push("document_retention_purge_job:read".into());
            }
            let permitted: Vec<_> = SOURCES
                .iter()
                .filter(|source| source.permitted(&actor))
                .map(|source| source.table)
                .collect();
            assert_eq!(permitted, [expected]);

            actor.org_permissions.push(stdb_auth::ActionPermission {
                resource: expected.to_owned(),
                action: "read".to_owned(),
                allow: false,
            });
            assert!(SOURCES.iter().all(|source| !source.permitted(&actor)));
        }
        assert!(SOURCES
            .iter()
            .all(|source| source.permitted(&access("*:*"))));
    }

    #[test]
    fn explicit_aggregate_denial_takes_precedence_over_module_access() {
        for resource in ["workflow", "workflow-module-schedules"] {
            let mut actor = access("*:*");
            actor.org_permissions.push(stdb_auth::ActionPermission {
                resource: resource.into(),
                action: "read".into(),
                allow: false,
            });
            assert!(SOURCES.iter().all(|source| !source.permitted(&actor)));
        }
    }

    #[test]
    fn native_field_restrictions_also_apply_to_the_aggregate() {
        let mut actor = access("replenishment_rule:read");
        actor
            .field_permissions
            .push(stdb_auth::FieldPermissionLike {
                id: Some(11),
                role_id: Some(actor.role_id),
                organization_id: Some(actor.organization_id),
                resource: "replenishment_run_job".into(),
                action: "read".into(),
                allowed_fields: vec!["company_id".into()],
                subject_role_id: None,
                subject_user_hex: None,
            });
        assert!(SOURCES.iter().all(|source| !source.permitted(&actor)));
    }

    #[test]
    fn scope_is_checked_in_sql_and_after_decoding() {
        let record = json!({
            "scheduledId": 10, "organizationId": 17, "companyId": 4,
            "scheduledAt": {"microsSinceUnixEpoch": 123}, "ticketId": 52
        });
        for source in SOURCES {
            let sql = source.sql(17, 4);
            assert!(sql.contains("WHERE organization_id = 17"));
            assert_eq!(sql.contains("AND company_id = 4"), source.company_scoped);
            assert!(!sql.contains('*'));
            assert!(source.project(&record, 18, 4).is_none());
            assert_eq!(
                source.project(&record, 17, 7).is_none(),
                source.company_scoped
            );
            let projected = source.project(&record, 17, 4).unwrap();
            assert!(projected.get("ticketId").is_none());
            assert_eq!(
                projected["companyId"].as_u64(),
                source.company_scoped.then_some(4)
            );
        }
    }
}
