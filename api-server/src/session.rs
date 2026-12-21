//! Session authority: verified WorkOS identity in hosted mode, native STDB
//! credentials otherwise, with application membership and policy in both modes.

pub(crate) mod calendar;
pub mod workos;

use serde_json::Value;

use crate::auth_password::decrypt_token;
use crate::cold_tier::pg_pool;
use crate::error::ApiError;
use crate::platform_control;
use crate::state::AppState;
use stdb_auth::{
    select_field_permissions_for_org_sql, select_roles_active_sql,
    select_user_organization_for_identity_sql, select_user_profile_for_organization_sql,
    FieldAccessContext, FieldPermissionLike,
};
use stdb_client::StdbClient;
use stdb_config::runtime_is_production;

pub fn normalize_identity_hex_for_sql(identity: &str) -> String {
    let s = identity.trim();
    let s = s.strip_prefix("0x").unwrap_or(s);
    let s = s.strip_prefix("0X").unwrap_or(s);
    if s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        return s.to_ascii_lowercase();
    }
    s.to_string()
}

/// SpacetimeDB HTTP reducer args expect `Identity` as `{ "__identity__": "0x..." }`.
pub fn identity_json_for_reducer_call(identity_hex: &str) -> serde_json::Value {
    let hex = normalize_identity_hex_for_sql(identity_hex);
    serde_json::json!({ "__identity__": format!("0x{hex}") })
}

/// SpacetimeDB `Identity` is 32 bytes = 64 hex chars. Rejects WorkOS UUIDs in `sub` and other junk.
pub fn parse_stdb_identity_hex(raw: &str) -> Option<String> {
    let s = raw.trim();
    let s = s.strip_prefix("0x").unwrap_or(s);
    let s = s.strip_prefix("0X").unwrap_or(s);
    if s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(s.to_ascii_lowercase());
    }
    None
}

/// Identity-bound membership discovery at the authentication boundary, including
/// accounts that have not yet selected or joined an organization. Callers pass
/// only the identity established by provider verification or session resolution.
pub(crate) async fn membership_rows_for_identity(
    state: &AppState,
    identity_hex: &str,
    active_only: bool,
) -> Result<Vec<Value>, ApiError> {
    let identity = stdb_auth::identity_sql_literal(identity_hex).map_err(ApiError::Internal)?;
    let active = if active_only {
        " AND is_active = true"
    } else {
        ""
    };
    state.stdb.query_sql(&format!("SELECT organization_id, is_active FROM user_organization WHERE user_identity = {identity}{active}"))
        .await.map_err(ApiError::internal)
}

pub async fn load_field_access_context(
    client: &StdbClient,
    identity_hex: &str,
    organization_id: u64,
) -> Result<Option<FieldAccessContext>, String> {
    if identity_hex.is_empty()
        || identity_hex == "unknown"
        || parse_stdb_identity_hex(identity_hex).is_none()
    {
        return Ok(None);
    }

    let sql_profile = select_user_profile_for_organization_sql(identity_hex, organization_id, None)
        .map_err(|e| e.to_string())?;
    let profiles = client
        .query_sql(&sql_profile)
        .await
        .map_err(|e| e.to_string())?;
    let [profile] = profiles.as_slice() else {
        return Ok(None);
    };
    if profile
        .get("isActive")
        .or_else(|| profile.get("is_active"))
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Ok(None);
    }

    if !stdb_auth::profile_allows_interactive_session(
        profile,
        chrono::Utc::now().timestamp_micros(),
    ) {
        return Ok(None);
    }

    let is_superuser = profile
        .get("isSuperuser")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let sql_uo =
        select_user_organization_for_identity_sql(identity_hex, None).map_err(|e| e.to_string())?;
    let orgs = client.query_sql(&sql_uo).await.map_err(|e| e.to_string())?;
    let memberships: Vec<_> = orgs
        .iter()
        .filter(|o| {
            o.get("organizationId")
                .and_then(|v| v.as_u64())
                .or_else(|| {
                    o.get("organizationId")
                        .and_then(|x| x.as_str())
                        .and_then(|s| s.parse().ok())
                })
                == Some(organization_id)
        })
        .collect();
    let [uo] = memberships.as_slice() else {
        return Ok(None);
    };

    let roles = match client
        .query_sql(&format!(
            "SELECT * FROM role WHERE organization_id = {organization_id} AND is_active = true"
        ))
        .await
    {
        Ok(rows) => rows,
        Err(_) => {
            let sql_roles = select_roles_active_sql(None).map_err(|e| e.to_string())?;
            client
                .query_sql(&sql_roles)
                .await
                .map_err(|e| e.to_string())?
        }
    };
    let roles: Vec<_> = roles
        .into_iter()
        .filter(|r| {
            json_u64(r.get("organizationId").or_else(|| r.get("organization_id")))
                == Some(organization_id)
                && r.get("isActive")
                    .or_else(|| r.get("is_active"))
                    .and_then(Value::as_bool)
                    == Some(true)
        })
        .collect();

    let role_id = uo
        .get("roleId")
        .and_then(|v| v.as_u64())
        .or_else(|| {
            uo.get("roleId")
                .and_then(|x| x.as_str())
                .and_then(|s| s.parse().ok())
        })
        .ok_or_else(|| "missing roleId on user_organization".to_string())?;

    let role = roles.iter().find(|r| {
        r.get("id").and_then(|v| v.as_u64()).or_else(|| {
            r.get("id")
                .and_then(|x| x.as_str())
                .and_then(|s| s.parse().ok())
        }) == Some(role_id)
    });
    let Some(role) = role else {
        return Ok(None);
    };

    let sql_fields =
        select_field_permissions_for_org_sql(organization_id).map_err(|e| e.to_string())?;
    let field_rows = client
        .query_sql(&sql_fields)
        .await
        .map_err(|e| e.to_string())?;

    let identity = stdb_auth::identity_sql_literal(identity_hex).map_err(|e| e.to_string())?;
    let assignments = client.query_sql(&format!(
        "SELECT role_id, expires_at FROM user_role_assignment WHERE organization_id = {organization_id} AND user_identity = {identity} AND is_active = true"
    )).await.map_err(|e| e.to_string())?;
    let rows = client
        .query_sql(&format!(
            "SELECT * FROM org_permission WHERE organization_id = {organization_id}"
        ))
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some(
        AuthorityRows {
            organization_id,
            roles: &roles,
            fields: &field_rows,
            permissions: &rows,
        }
        .access_for(identity_hex, is_superuser, role_id, role, &assignments),
    ))
}

/// Materialize the canonical field and action policy from trusted, scoped
/// authority rows. A directory can reuse the same policy for multiple members
/// without issuing separate permission queries for every person.
pub(crate) struct AuthorityRows<'a> {
    pub(crate) organization_id: u64,
    pub(crate) roles: &'a [Value],
    pub(crate) fields: &'a [Value],
    pub(crate) permissions: &'a [Value],
}

impl AuthorityRows<'_> {
    pub(crate) fn access_for(
        &self,
        identity_hex: &str,
        is_superuser: bool,
        role_id: u64,
        role: &Value,
        assignments: &[Value],
    ) -> FieldAccessContext {
        let organization_id = self.organization_id;
        let roles = self.roles;
        let role_name = role
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let mut field_permissions = Vec::new();
        for row in self.fields {
            if let Some(rule) = parse_field_permission_row(row, identity_hex) {
                field_permissions.push(rule);
            }
        }

        let (additional_role_ids, _) = supplemental_role_authority(
            roles,
            assignments,
            organization_id,
            chrono::Utc::now().timestamp_micros(),
        );
        let mut role_ids = vec![role_id];
        role_ids.extend(additional_role_ids);
        role_ids.sort_unstable();
        role_ids.dedup();
        let mut role_permissions: Vec<String> = roles
            .iter()
            .filter(|r| json_u64(r.get("id")).is_some_and(|id| role_ids.contains(&id)))
            .flat_map(|r| {
                r.get("permissions")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
            })
            .filter_map(|p| p.as_str().map(str::to_owned))
            .collect();
        role_permissions.sort();
        role_permissions.dedup();
        let org_permissions = self
            .permissions
            .iter()
            .filter(|r| subject_applies(r, &role_ids, identity_hex))
            .map(|r| stdb_auth::ActionPermission {
                resource: r
                    .get("resource")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                action: enum_label(r.get("action")).to_lowercase(),
                allow: enum_label(r.get("effect")).eq_ignore_ascii_case("allow"),
            })
            .collect();

        FieldAccessContext {
            organization_id,
            role_id,
            role_name,
            is_superuser,
            role_permissions,
            identity_hex: identity_hex.to_string(),
            field_permissions,
            role_ids,
            org_permissions,
        }
    }
}

fn json_u64(value: Option<&Value>) -> Option<u64> {
    value?.as_u64().or_else(|| value?.as_str()?.parse().ok())
}

pub(crate) fn timestamp_micros(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str()?.parse().ok())
        .or_else(|| {
            [
                "__timestamp_micros_since_unix_epoch__",
                "microsSinceUnixEpoch",
                "some",
            ]
            .iter()
            .find_map(|key| value.get(*key).and_then(timestamp_micros))
        })
}

fn enum_label(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    value
        .as_str()
        .or_else(|| value.get("tag").and_then(Value::as_str))
        .map(str::to_owned)
        .or_else(|| value.as_object()?.keys().next().cloned())
        .unwrap_or_default()
}

fn subject_applies(row: &Value, roles: &[u64], identity: &str) -> bool {
    parse_field_permission_row(row, identity).is_some_and(|rule| {
        rule.subject_role_id.is_some_and(|id| roles.contains(&id))
            || rule.subject_user_hex.as_deref() == Some(identity)
    })
}

fn supplemental_role_authority(
    roles: &[Value],
    assignments: &[Value],
    organization_id: u64,
    now_micros: i64,
) -> (Vec<u64>, Vec<String>) {
    let mut role_ids = Vec::new();
    let mut permissions = Vec::new();
    for assignment in assignments {
        if assignment
            .get("isActive")
            .or_else(|| assignment.get("is_active"))
            .and_then(Value::as_bool)
            == Some(false)
        {
            continue;
        }
        let current = match assignment
            .get("expiresAt")
            .or_else(|| assignment.get("expires_at"))
        {
            None | Some(Value::Null) => true,
            Some(value) => timestamp_micros(value).is_some_and(|expires| expires > now_micros),
        };
        if !current {
            continue;
        }
        let Some(assigned_role_id) = assignment
            .get("roleId")
            .or_else(|| assignment.get("role_id"))
            .and_then(|v| json_u64(Some(v)))
        else {
            continue;
        };
        let Some(assigned_role) = roles.iter().find(|candidate| {
            candidate.get("id").and_then(|v| json_u64(Some(v))) == Some(assigned_role_id)
                && candidate
                    .get("organizationId")
                    .or_else(|| candidate.get("organization_id"))
                    .and_then(|v| json_u64(Some(v)))
                    == Some(organization_id)
                && candidate
                    .get("isActive")
                    .or_else(|| candidate.get("is_active"))
                    .and_then(Value::as_bool)
                    .unwrap_or(true)
        }) else {
            continue;
        };
        role_ids.push(assigned_role_id);
        if let Some(role_permissions) = assigned_role.get("permissions").and_then(Value::as_array) {
            permissions.extend(
                role_permissions
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned),
            );
        }
    }
    role_ids.sort_unstable();
    role_ids.dedup();
    permissions.sort();
    permissions.dedup();
    (role_ids, permissions)
}

fn parse_field_permission_row(row: &Value, identity_hex: &str) -> Option<FieldPermissionLike> {
    let resource = row
        .get("resource")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if resource.is_empty() {
        return None;
    }

    let action = enum_label(row.get("action"));

    let allowed_fields: Vec<String> = row
        .get("allowedFields")
        .or_else(|| row.get("allowed_fields"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let role_id = row
        .get("roleId")
        .or_else(|| row.get("role_id"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        });

    let mut subject_role_id = role_id;
    let mut subject_user_hex = None;
    if let Some(subject) = row.get("subject") {
        let label = enum_label(Some(subject));
        let payload = subject.get("value").or_else(|| subject.get(&label));
        let payload = payload.and_then(|p| p.as_array().and_then(|a| a.first()).or(Some(p)));
        if label.eq_ignore_ascii_case("role") {
            subject_role_id = json_u64(payload).or(role_id);
        }
        if label.eq_ignore_ascii_case("user") {
            subject_role_id = None;
            subject_user_hex = payload
                .and_then(|p| p.as_str().or_else(|| p.get("__identity__")?.as_str()))
                .map(normalize_identity_hex_for_sql);
        }
        if let Some(obj) = subject.as_object() {
            if let Some(rid) = obj.get("Role").and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            }) {
                subject_role_id = Some(rid);
            }
            if let Some(hex) = obj.get("User").and_then(|v| v.as_str()) {
                subject_user_hex = Some(hex.trim_start_matches("0x").to_string());
            }
        }
    }
    let _ = identity_hex;

    Some(FieldPermissionLike {
        id: row.get("id").and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        }),
        organization_id: row
            .get("organizationId")
            .or_else(|| row.get("organization_id"))
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            }),
        role_id,
        resource,
        action,
        allowed_fields,
        subject_user_hex,
        subject_role_id,
    })
}

pub struct ApiSession {
    pub stdb_token: String,
    pub identity_hex: String,
    pub organization_id: Option<u64>,
    pub field_access: Option<FieldAccessContext>,
}

/// Reload the current canonical principal under the original approval. Jobs
/// never retain browser credentials or execute under server authority.
pub(crate) async fn load_stored_session(
    state: &AppState,
    actor: &str,
    organization: u64,
    platform_user: &str,
) -> Result<ApiSession, ApiError> {
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let credential = platform_control::find_user_credential_by_stdb_identity(pool, actor)
        .await
        .map_err(ApiError::internal)?
        .ok_or(ApiError::Unauthorized)?;
    if credential.get::<_, String>("platform_user_id") != platform_user {
        return Err(ApiError::Unauthorized);
    }
    let key = state
        .config
        .stdb_credential_encryption_key
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable("durable principal credentials unavailable".into()))?;
    let token = decrypt_token(key, &credential.get::<_, String>("stdb_token_enc"))?;
    if token.is_empty()
        || state.config.stdb_server_token.as_deref() == Some(token.as_str())
        || state.config.stdb_finalization_token.as_deref() == Some(token.as_str())
    {
        return Err(ApiError::Unauthorized);
    }
    let actual = state
        .client_with_token(&token)
        .authenticated_identity()
        .await
        .map_err(|_| {
            ApiError::Unavailable("could not verify the saved operator credential".into())
        })?;
    if parse_stdb_identity_hex(&actual).as_deref() != Some(actor) {
        return Err(ApiError::Unauthorized);
    }
    let access = load_field_access_context(&state.stdb, actor, organization)
        .await
        .map_err(ApiError::Internal)?
        .ok_or(ApiError::Unauthorized)?;
    if access.organization_id != organization || access.identity_hex != actor {
        return Err(ApiError::Unauthorized);
    }
    Ok(ApiSession {
        stdb_token: token,
        identity_hex: actor.to_owned(),
        organization_id: Some(organization),
        field_access: Some(access),
    })
}

async fn require_interactive_native_principal(
    authority: &StdbClient,
    identity_hex: &str,
) -> Result<(), ApiError> {
    let identity = stdb_auth::identity_sql_literal(identity_hex).map_err(ApiError::Internal)?;
    let profiles = authority
        .with_query_limits(1000, 256 * 1024)
        .map_err(ApiError::internal)?
        .query_sql(&format!(
            "SELECT metadata FROM user_profile WHERE identity = {identity}"
        ))
        .await
        .map_err(|_| ApiError::Unavailable("Interactive identity check unavailable".into()))?;
    if profiles
        .iter()
        .any(stdb_auth::profile_is_noninteractive_operator)
    {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

/// Resolve session (no `ensure_dev_admin` — keep parity with minimal Phase 1).
pub async fn resolve_api_session(
    state: &AppState,
    authorization: Option<&str>,
    cookie_token: Option<&str>,
    x_std_identity: Option<&str>,
) -> Result<Option<ApiSession>, ApiError> {
    if state.config.workos_auth.is_some() {
        return workos::resolve_session(state, authorization, cookie_token).await;
    }
    // A supplied credential always identifies the interactive actor, even in
    // local mock mode. Never replace an invalid or denied browser credential
    // with the server's privileged token.
    let supplied_credentials = authorization.is_some() || cookie_token.is_some();
    // Dev mock is an anonymous local-development fallback only.
    if !supplied_credentials && !runtime_is_production() {
        if let (Some(org), Some(tok)) = (
            state.config.dev_mock_org_id,
            state.config.stdb_server_token.as_deref(),
        ) {
            if !tok.is_empty() {
                let client = state.client_with_token(tok);
                let identity_hex = client
                    .authenticated_identity()
                    .await
                    .map_err(|_| ApiError::Unauthorized)?;
                require_interactive_native_principal(&state.stdb, &identity_hex).await?;
                let fa = load_field_access_context(&client, &identity_hex, org)
                    .await
                    .ok()
                    .flatten();
                return Ok(Some(ApiSession {
                    stdb_token: tok.to_string(),
                    identity_hex,
                    organization_id: Some(org),
                    field_access: fa,
                }));
            }
        }
    }

    let mut token: Option<String> = None;
    if let Some(a) = authorization {
        let rest = a.strip_prefix("Bearer ").ok_or(ApiError::Unauthorized)?;
        if rest.trim().is_empty() {
            return Err(ApiError::Unauthorized);
        }
        token = Some(rest.trim().to_string());
    }
    if token.is_none() {
        if let Some(c) = cookie_token {
            token = Some(c.to_string());
        }
    }

    let Some(stdb_token) = token.filter(|t| !t.is_empty()) else {
        return Ok(None);
    };

    // Hint from `x-stdb-identity` / `stdb_identity` cookie is never an authority source.
    let _ = x_std_identity;

    let session_client = state.client_with_token(&stdb_token);
    let identity_hex = session_client
        .authenticated_identity()
        .await
        .map_err(|_| ApiError::Unauthorized)?;

    // The session token proves the actor identity above. Membership and policy
    // tables are private authority state, so resolve them with the configured
    // server credential and always constrain them to that verified identity.
    let authority_client = &state.stdb;
    require_interactive_native_principal(authority_client, &identity_hex).await?;
    let mut organization_id: Option<u64> = None;
    let membership_sql = select_user_organization_for_identity_sql(&identity_hex, None)
        .map_err(ApiError::Internal)?;
    let rows = authority_client
        .query_sql(&membership_sql)
        .await
        .map_err(|e| ApiError::Internal(format!("user_organization query: {e}")))?;
    let org = rows.iter().find(|o| {
        o.get("isDefault")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    });
    let org = org.or_else(|| rows.first());
    if let Some(o) = org {
        organization_id = o
            .get("organizationId")
            .and_then(|v| v.as_u64())
            .or_else(|| {
                o.get("organizationId")
                    .and_then(|x| x.as_str())
                    .and_then(|s| s.parse().ok())
            });
    }

    let mut field_access: Option<FieldAccessContext> = None;
    if let Some(oid) = organization_id {
        field_access = load_field_access_context(authority_client, &identity_hex, oid)
            .await
            .map_err(|e| ApiError::Internal(format!("field access query: {e}")))?;
    }

    Ok(Some(ApiSession {
        stdb_token,
        identity_hex,
        organization_id,
        field_access,
    }))
}

#[cfg(test)]
pub(crate) mod test_support;

#[cfg(test)]
mod tests {
    use super::test_support::test_config;
    use super::*;

    #[tokio::test]
    async fn persistent_operator_cannot_resolve_native_or_mock_interactive_session() {
        use axum::{http::HeaderMap, response::IntoResponse, routing::post, Router};
        crate::install_rustls_crypto_provider();
        let metadata = serde_json::json!({"persistent_platform_operator_v1":{}}).to_string();
        let app = Router::new().route("/v1/database/test-module/sql", post(move |body: String| {
            let metadata = metadata.clone();
            async move {
                let value = if body.starts_with("SELECT metadata FROM user_profile ") {
                    serde_json::json!([{
                        "schema":{"elements":[{"name":{"some":"metadata"},"algebraic_type":{"Sum":{"variants":[
                            {"name":{"some":"some"},"algebraic_type":{"String":[]}},
                            {"name":{"some":"none"},"algebraic_type":{"Product":{"elements":[]}}}
                        ]}}}]},
                        "rows":[[[0,metadata]]]
                    }])
                } else {
                    assert!(body.starts_with("SELECT id FROM organization "));
                    serde_json::json!([{"schema":{"elements":[{"name":{"some":"id"},"algebraic_type":{"U64":[]}}]},"rows":[[1]]}])
                };
                let mut headers = HeaderMap::new();
                headers.insert("spacetime-identity", "abababababababababababababababababababababababababababababababab".parse().unwrap());
                (headers, axum::Json(value)).into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut config = test_config(Some("synthetic-server-token"));
        config.stdb_host = format!("http://{address}");
        config.dev_mock_org_id = Some(1);
        let state = AppState::new(config);
        assert!(matches!(
            resolve_api_session(&state, Some("Bearer synthetic-server-token"), None, None).await,
            Err(ApiError::Unauthorized)
        ));
        // In production mock fallback is absent; in development it must reject
        // the same account class instead of returning an org-bearing empty session.
        assert!(matches!(
            resolve_api_session(&state, None, None, None).await,
            Err(ApiError::Unauthorized) | Ok(None)
        ));
        server.abort();
    }

    #[test]
    fn identity_parser_accepts_only_canonical_stdb_identities() {
        let identity = "ab".repeat(32);

        assert_eq!(
            parse_stdb_identity_hex(&format!("0x{identity}")),
            Some(identity.clone())
        );
        assert_eq!(
            parse_stdb_identity_hex(&format!("0X{}", identity.to_ascii_uppercase())),
            Some(identity)
        );
        assert_eq!(parse_stdb_identity_hex("user@example.com"), None);
        assert_eq!(
            parse_stdb_identity_hex("550e8400-e29b-41d4-a716-446655440000"),
            None
        );
        assert_eq!(parse_stdb_identity_hex("0x1234"), None);
    }

    #[test]
    fn supplemental_role_authority_includes_only_current_active_roles() {
        let roles = vec![
            serde_json::json!({
                "id": 2,
                "organizationId": 7,
                "isActive": true,
                "permissions": ["settings:read", "settings:write"]
            }),
            serde_json::json!({
                "id": 3,
                "organizationId": 7,
                "isActive": false,
                "permissions": ["inactive:read"]
            }),
            serde_json::json!({
                "id": 4,
                "organizationId": 8,
                "isActive": true,
                "permissions": ["other_org:read"]
            }),
        ];
        let assignments = vec![
            serde_json::json!({ "roleId": 2, "isActive": true, "expiresAt": 2_000 }),
            serde_json::json!({ "roleId": 3, "isActive": true }),
            serde_json::json!({ "roleId": 4, "isActive": true }),
            serde_json::json!({ "roleId": 2, "isActive": false }),
        ];

        let (role_ids, permissions) = supplemental_role_authority(&roles, &assignments, 7, 1_000);

        assert_eq!(role_ids, vec![2]);
        assert_eq!(permissions, vec!["settings:read", "settings:write"]);
    }

    #[test]
    fn supplemental_role_authority_excludes_expired_assignment() {
        let roles = vec![serde_json::json!({
            "id": 2,
            "organizationId": 7,
            "isActive": true,
            "permissions": ["settings:read"]
        })];
        let assignments = vec![serde_json::json!({
            "roleId": 2,
            "isActive": true,
            "expiresAt": { "__timestamp_micros_since_unix_epoch__": 999 }
        })];

        assert_eq!(
            supplemental_role_authority(&roles, &assignments, 7, 1_000),
            (vec![], vec![])
        );
    }

    #[tokio::test]
    async fn anonymous_request_does_not_use_server_token() {
        let state = AppState::new(test_config(Some("real-admin-jwt-token-value")));
        let session = resolve_api_session(&state, None, None, None)
            .await
            .expect("resolve should not error");
        assert!(session.is_none());
    }

    #[tokio::test]
    async fn explicit_invalid_credentials_never_use_mock_authority() {
        let mut config = test_config(Some("owner-token"));
        config.dev_mock_org_id = Some(1);
        let state = AppState::new(config);
        for header in ["Basic credential", "Bearer ", ""] {
            let result =
                resolve_api_session(&state, Some(header), Some("cookie-token"), None).await;
            assert!(matches!(result, Err(ApiError::Unauthorized)));
        }
        assert!(resolve_api_session(&state, None, Some(""), None)
            .await
            .expect("empty cookie is anonymous, not mock")
            .is_none());
    }

    #[tokio::test]
    async fn supplied_actor_token_wins_over_mock_and_identity_hint() {
        use axum::{extract::State, http::HeaderMap, routing::post, Router};
        use std::sync::{Arc, Mutex};
        let observed = Arc::new(Mutex::new(Vec::<String>::new()));
        async fn reject_probe(
            State(observed): State<Arc<Mutex<Vec<String>>>>,
            headers: HeaderMap,
        ) -> axum::http::StatusCode {
            observed.lock().unwrap().push(
                headers
                    .get("authorization")
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_string(),
            );
            axum::http::StatusCode::UNAUTHORIZED
        }
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new()
            .route("/v1/database/test-module/sql", post(reject_probe))
            .with_state(observed.clone());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let mut config = test_config(Some("owner-token"));
        config.stdb_host = format!("http://{address}");
        config.dev_mock_org_id = Some(1);
        let state = AppState::new(config);
        for (header, cookie) in [
            (Some("Bearer reader-token"), Some("different-cookie-token")),
            (None, Some("reader-token")),
        ] {
            assert!(matches!(
                resolve_api_session(&state, header, cookie, Some(&"aa".repeat(32))).await,
                Err(ApiError::Unauthorized)
            ));
        }
        server.abort();
        assert_eq!(
            *observed.lock().unwrap(),
            ["Bearer reader-token", "Bearer reader-token"]
        );
    }
}
