//! Only authors with an eligible draft can request a company reviewer picker.
//! A picker result is never authority to assign or review a later submission.
use super::*;
use crate::{
    query_exec::default_company_id,
    session::{load_field_access_context, AuthorityRows},
};
use stdb_auth::{
    has_resource_field_projection_permission, resource_read_denied, FieldAccessContext,
};

#[derive(Serialize)]
struct Reviewer {
    id: String,
    name: String,
}

fn may_review(access: &FieldAccessContext) -> bool {
    permission_allowed(access, "document", "admin") && publication_read_allowed(access)
}

fn may_show_names(scope: &Scope) -> bool {
    let access = scope.ctx.field_access();
    !resource_read_denied(access, "user-profile")
        && has_resource_field_projection_permission(Some(access), "user-profile", "name")
}

// Assignment is checked independently of the picker, on both reads around
// blob verification. Only current company administrators can be selected.
pub(super) async fn validate(scope: &Scope, actor: &str) -> Result<(), ApiError> {
    if actor == scope.actor() || parse_stdb_identity_hex(actor).as_deref() != Some(actor) {
        return Err(stale());
    }
    let access = load_field_access_context(&scope.history, actor, scope.org())
        .await
        .map_err(ApiError::Internal)?;
    if !access.as_ref().is_some_and(may_review) {
        return Err(stale());
    }
    resolve_membership_company_id(
        &scope.history,
        scope.org(),
        actor,
        Some(scope.company),
        "The reviewer is not available",
    )
    .await
    .map_err(|error| match error {
        ApiError::Forbidden(_) => stale(),
        other => other,
    })?;
    Ok(())
}

async fn bounded(scope: &Scope, sql: String) -> Result<Vec<Value>, ApiError> {
    const LIMIT: usize = 2_000;
    let rows = scope
        .history
        .query_sql(&format!("{sql} LIMIT {}", LIMIT + 1))
        .await
        .map_err(ApiError::internal)?;
    if rows.len() > LIMIT {
        return Err(ApiError::Unavailable(
            "The reviewer directory exceeds the supported size".into(),
        ));
    }
    Ok(rows)
}

fn active(row: &Value, org: u64) -> bool {
    row["organizationId"] == org && row["isActive"] == true
}

fn by_user(rows: Vec<Value>, column: &str, org: u64) -> BTreeMap<String, Vec<Value>> {
    let mut grouped = BTreeMap::<String, Vec<Value>>::new();
    for row in rows {
        if active(&row, org) {
            if let Some(id) = row[column].as_str().and_then(parse_stdb_identity_hex) {
                grouped.entry(id).or_default().push(row);
            }
        }
    }
    grouped
}

struct Directory<'a> {
    policy: AuthorityRows<'a>,
    members: BTreeMap<String, Vec<Value>>,
    assignments: BTreeMap<String, Vec<Value>>,
    profiles: BTreeMap<String, Vec<Value>>,
}

impl Directory<'_> {
    fn candidates(
        &self,
        author: &str,
        company: u64,
        default: Option<u64>,
        include_name: bool,
    ) -> Vec<Reviewer> {
        let now = chrono::Utc::now().timestamp_micros();
        let mut eligible: Vec<_> = self
            .members
            .iter()
            .filter_map(|(id, rows)| {
                if id == author {
                    return None;
                }
                let [membership] = rows.as_slice() else {
                    return None;
                };
                let [profile] = self.profiles.get(id)?.as_slice() else {
                    return None;
                };
                if !stdb_auth::profile_allows_interactive_session(profile, now) {
                    return None;
                }
                let role_id = membership["roleId"].as_u64()?;
                let role = self.policy.roles.iter().find(|r| r["id"] == role_id)?;
                let access = self.policy.access_for(
                    id,
                    profile["isSuperuser"].as_bool().unwrap_or(false),
                    role_id,
                    role,
                    self.assignments.get(id).map_or(&[], Vec::as_slice),
                );
                let bound = match membership.get("companyId")? {
                    Value::Null => default,
                    value => Some(value.as_u64()?),
                };
                if (bound != Some(company) && !access.role_permissions.iter().any(|p| p == "*:*"))
                    || !may_review(&access)
                {
                    return None;
                }
                let name = if include_name {
                    profile["name"]
                        .as_str()
                        .unwrap_or_default()
                        .trim()
                        .chars()
                        .take(128)
                        .collect()
                } else {
                    String::new()
                };
                Some(Reviewer {
                    id: id.clone(),
                    name,
                })
            })
            .collect();
        eligible.sort_by(|a, b| a.name.cmp(&b.name));
        eligible
    }
}

async fn directory(scope: &Scope) -> Result<Vec<Reviewer>, ApiError> {
    let org = scope.org();
    let include_name = may_show_names(scope);
    let name = if include_name { ", name" } else { "" };
    let roles = bounded(scope, format!(
        "SELECT id, organization_id, name, permissions, is_active FROM role WHERE organization_id = {org} AND is_active = true"
    )).await?.into_iter().filter(|row| active(row, org)).collect::<Vec<_>>();
    let fields = bounded(
        scope,
        stdb_auth::select_field_permissions_for_org_sql(org).map_err(ApiError::Internal)?,
    )
    .await?;
    let permissions = bounded(
        scope,
        format!("SELECT * FROM org_permission WHERE organization_id = {org}"),
    )
    .await?;
    let members = bounded(scope, format!(
        "SELECT user_identity, organization_id, role_id, company_id, is_active FROM user_organization WHERE organization_id = {org} AND is_active = true"
    )).await?;
    let default = if members
        .iter()
        .any(|row| row.get("companyId") == Some(&Value::Null))
    {
        default_company_id(&scope.history, org).await?
    } else {
        None
    };
    let assignments = bounded(scope, format!(
        "SELECT user_identity, organization_id, role_id, expires_at, is_active FROM user_role_assignment WHERE organization_id = {org} AND is_active = true"
    )).await?;
    let profiles = bounded(scope, format!(
        "SELECT identity, organization_id, is_active, is_superuser, metadata{name} FROM user_profile WHERE organization_id = {org} AND is_active = true"
    )).await?;
    let directory = Directory {
        policy: AuthorityRows {
            organization_id: org,
            roles: &roles,
            fields: &fields,
            permissions: &permissions,
        },
        members: by_user(members, "userIdentity", org),
        assignments: by_user(assignments, "userIdentity", org),
        profiles: by_user(profiles, "identity", org),
    };
    Ok(directory.candidates(scope.actor(), scope.company, default, include_name))
}

async fn check_draft(scope: &Scope, q: &Selection) -> Result<(), ApiError> {
    if !scope.writer
        || !grants(scope, Some(q.document_id), Some(q.version_id), 0, None)
            .await?
            .is_empty()
    {
        return Err(unavailable());
    }
    let sources = Sources::load(scope, &[], Some(q.document_id)).await?;
    sources
        .draft(q.document_id, scope.actor())
        .filter(|v| v.id == q.version_id)
        .ok_or_else(unavailable)?;
    Ok(())
}

pub(super) async fn list(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<Selection>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    check_draft(&scope, &q).await?;
    let mut reviewers = directory(&scope).await?;
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let current = scope.refresh(&state, &session).await?;
    check_draft(&current, &q).await?;
    if !may_show_names(&current) {
        for reviewer in &mut reviewers {
            reviewer.name.clear();
        }
    }
    current
        .ctx
        .require_current_placement(&state.organization_placements)?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(reviewers),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_distinct_current_company_reviewers_with_full_field_access_are_listed() {
        let id = |n: u8| format!("{n:02x}").repeat(32);
        let role = |id, permissions: Value| json!({"organizationId":7,"isActive":true,"id":id,"permissions":permissions});
        let roles = [
            role(1, json!(["document:read", "document_version:read"])),
            role(2, json!(["document:admin"])),
        ];
        let fields = [
            json!({"subject":{"User":id(9)},"resource":"document","action":"read","allowedFields":["id"]}),
        ];
        let permissions = [
            json!({"subject":{"User":id(10)},"resource":"document","action":"admin","effect":"deny"}),
        ];
        let member = |n| json!({"organizationId":7,"companyId":3,"roleId":1,"isActive":true,"userIdentity":id(n)});
        let mut members = (1..=12).map(member).collect::<Vec<_>>();
        members[2]["companyId"] = json!(4);
        members[3]["organizationId"] = json!(8);
        members[4]["isActive"] = json!(false);
        members.push(member(6));
        members[10]["companyId"] = Value::Null;
        let mut profiles = (1..=12)
            .map(|n| json!({"organizationId":7,"identity":id(n),"name":"Mira","isActive":true}))
            .collect::<Vec<_>>();
        profiles[6]["isActive"] = json!(false);
        profiles[11]["metadata"] = json!("lumiere-platform-bootstrap-v1:1:10");
        let mut assignments = (1..=12)
            .map(|n| json!({"organizationId":7,"roleId":2,"isActive":true,"userIdentity":id(n)}))
            .collect::<Vec<_>>();
        assignments[7]["expiresAt"] = json!(1);
        let directory = Directory {
            policy: AuthorityRows {
                organization_id: 7,
                roles: &roles,
                fields: &fields,
                permissions: &permissions,
            },
            members: by_user(members, "userIdentity", 7),
            assignments: by_user(assignments, "userIdentity", 7),
            profiles: by_user(profiles, "identity", 7),
        };
        let candidates = directory.candidates(&id(1), 3, Some(4), true);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].id, id(2));
        assert_eq!(candidates[0].name, "Mira");
        let masked = directory.candidates(&id(1), 3, Some(3), false);
        assert_eq!(masked.len(), 2);
        assert!(masked.iter().all(|person| person.name.is_empty()));
    }
}
