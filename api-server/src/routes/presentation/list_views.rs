//! Preferences are inert data. The authenticated request determines the user,
//! organization and applicable roles. A default never grants record or field access.
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::IntoResponse,
    Json,
};
use lumiere_presentation_core::{personal_page_decimal, PersonalPageModule};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
use stdb_auth::{permission_allowed, FieldAccessContext};
use tower_cookies::Cookies;

use super::{personal_pages::page_context, session};
use crate::{
    cold_tier::pg_pool, error::ApiError, state::AppState, trusted_context::TrustedOperationContext,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Scope {
    organization_id: String,
    company_id: String,
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct View {
    name: String,
    search: String,
    filters: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden_columns: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Change {
    expected_actor: String,
    expected_revision: String,
    audience: String,
    views: Vec<View>,
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid list view or scope".into())
}
fn denied() -> ApiError {
    ApiError::Forbidden("List view access denied".into())
}

fn identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && !matches!(value, "__proto__" | "constructor" | "prototype")
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}

fn validate(views: &[View], personal: bool) -> Result<(), ApiError> {
    let mut names = HashSet::new();
    if views.len() > if personal { 20 } else { 1 } {
        return Err(invalid());
    }
    for view in views {
        let bounded =
            |s: &str, n: usize| s.chars().count() <= n && !s.chars().any(char::is_control);
        if view.name.is_empty()
            || view.name != view.name.trim()
            || !bounded(&view.name, 60)
            || !names.insert(view.name.to_lowercase())
            || !bounded(&view.search, 200)
            || view.filters.len() > 48
            || view
                .filters
                .iter()
                .any(|(key, value)| !identifier(key, 128) || !bounded(value, 512))
            || view.hidden_columns.as_ref().is_some_and(|cols| {
                cols.len() > 192
                    || cols.iter().any(|key| !identifier(key, 128))
                    || cols.iter().collect::<HashSet<_>>().len() != cols.len()
            })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[derive(Debug)]
struct Access {
    actor: String,
    can_save: bool,
    // Empty unless the server has admitted this administrator for this company.
    targets: BTreeMap<String, String>,
    priority: Vec<String>,
}

fn priority(access: &FieldAccessContext) -> Vec<String> {
    let mut roles = access.role_ids.clone();
    roles.retain(|id| *id != access.role_id && *id > 0);
    roles.sort_unstable();
    roles.dedup();
    std::iter::once(access.role_id)
        .chain(roles)
        .map(|id| format!("role:{id}"))
        .chain(std::iter::once("company".to_owned()))
        .collect()
}

fn can_publish(access: &FieldAccessContext) -> bool {
    permission_allowed(access, "list_view_default", "write")
        && permission_allowed(access, "role", "read")
        && ["id", "name"].iter().all(|field| {
            stdb_auth::has_resource_field_projection_permission(Some(access), "roles", field)
        })
}

fn id(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| *n > 0)
}

fn within_delegation(rows: &[Value], company: u64) -> bool {
    match rows {
        [] => true,
        [row] => {
            row.get("companyId")
                .or_else(|| row.get("company_id"))
                .and_then(id)
                == Some(company)
        }
        _ => false,
    }
}

async fn admin_targets(
    context: &TrustedOperationContext,
    company: u64,
) -> Result<BTreeMap<String, String>, ApiError> {
    let mut targets = BTreeMap::new();
    if !can_publish(context.field_access()) {
        return Ok(targets);
    }
    let org = context.organization_id();
    let actor =
        stdb_auth::identity_sql_literal(context.actor_identity()).map_err(ApiError::Internal)?;
    let query = format!(
        "SELECT company_id FROM delegated_admin_scope WHERE organization_id = {org} AND user_identity = {actor} AND is_active = true"
    );
    let scopes = context
        .client()
        .query_sql(&query)
        .await
        .map_err(ApiError::internal)?;
    if !within_delegation(&scopes, company) {
        return Ok(targets);
    }
    targets.insert("company".into(), String::new());
    let roles = context
        .client()
        .query_sql(&format!(
            "SELECT id, name FROM role WHERE organization_id = {org} AND is_active = true"
        ))
        .await
        .map_err(ApiError::internal)?;
    for role in roles {
        if let (Some(key), Some(name)) = (id(&role["id"]), role["name"].as_str()) {
            targets.insert(format!("role:{key}"), name.to_owned());
        }
    }
    Ok(targets)
}

struct List {
    org: String,
    company: String,
    module: String,
    list: String,
    access: Access,
}

async fn authorize(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    (module, list): (String, String),
    scope: Scope,
) -> Result<List, ApiError> {
    if !identifier(&list, 160) {
        return Err(invalid());
    }
    let company = personal_page_decimal(&scope.company_id).map_err(|_| invalid())?;
    let host = module
        .parse::<PersonalPageModule>()
        .map_err(|_| invalid())?;
    let authenticated = session(state, headers, cookies).await?;
    let context = page_context(state, &authenticated, company, host).await?;
    if scope.organization_id != context.organization_id().to_string() {
        return Err(denied());
    }
    let targets = admin_targets(&context, company).await?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(List {
        org: scope.organization_id,
        company: scope.company_id,
        module,
        list,
        access: Access {
            actor: context.actor_identity().to_owned(),
            can_save: permission_allowed(context.field_access(), "personal_page", "write"),
            targets,
            priority: priority(context.field_access()),
        },
    })
}

#[derive(Default)]
struct Record {
    revision: i64,
    views: Vec<View>,
}

impl Access {
    fn owner(&self) -> String {
        format!("user:{}", self.actor)
    }
    fn mutation(&self, change: &Change) -> Result<(String, i64), ApiError> {
        if change.expected_actor != self.actor {
            return Err(denied());
        }
        let personal = change.audience == "personal";
        let target = if personal && self.can_save {
            self.owner()
        } else if self.targets.contains_key(&change.audience) {
            change.audience.clone()
        } else {
            return Err(denied());
        };
        let revision = change
            .expected_revision
            .parse::<i64>()
            .map_err(|_| invalid())?;
        if revision < 0 || revision.to_string() != change.expected_revision {
            return Err(invalid());
        }
        validate(&change.views, personal)?;
        Ok((target, revision))
    }

    fn snapshot(&self, records: &BTreeMap<String, Record>) -> Value {
        let empty = Record::default();
        let own = records.get(&self.owner()).unwrap_or(&empty);
        let effective = self.priority.iter().find_map(|key| {
            let record = records.get(key)?;
            let view = record.views.first()?;
            Some(json!({"audience":key,"view":view,"revision":record.revision.to_string()}))
        });
        let targets: Vec<_> = self
            .targets
            .iter()
            .map(|(key, label)| {
                let record = records.get(key).unwrap_or(&empty);
                json!({
                    "audience": key,
                    "label": label,
                    "revision": record.revision.to_string(),
                    "view": record.views.first()
                })
            })
            .collect();
        json!({
            "actor": self.actor,
            "canSave": self.can_save,
            "revision": own.revision.to_string(),
            "views": own.views,
            "effective": effective,
            "targets": targets
        })
    }
}

async fn snapshot(client: &tokio_postgres::Client, list: &List) -> Result<Value, ApiError> {
    let keys: Vec<_> = list
        .access
        .priority
        .iter()
        .chain(list.access.targets.keys())
        .cloned()
        .chain(std::iter::once(list.access.owner()))
        .collect();
    let rows = client
        .query(
            "SELECT audience,revision,views FROM lumiere_platform.list_view_preferences
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
          AND module_id=$3 AND list_id=$4 AND audience=ANY($5::text[])",
            &[&list.org, &list.company, &list.module, &list.list, &keys],
        )
        .await
        .map_err(ApiError::internal)?;
    let mut records = BTreeMap::new();
    for row in rows {
        let views = serde_json::from_value(row.get::<_, Value>(2)).map_err(ApiError::internal)?;
        records.insert(
            row.get(0),
            Record {
                revision: row.get(1),
                views,
            },
        );
    }
    Ok(list.access.snapshot(&records))
}

async fn store(
    client: &tokio_postgres::Client,
    list: &List,
    change: &Change,
) -> Result<(), ApiError> {
    let (audience, expected) = list.access.mutation(change)?;
    let views = serde_json::to_value(&change.views).map_err(ApiError::internal)?;
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[
        &list.org,
        &list.company,
        &list.module,
        &list.list,
        &audience,
        &views,
        &list.access.actor,
    ];
    let written = if expected == 0 {
        client
            .execute(
                "INSERT INTO lumiere_platform.list_view_preferences
            (organization_id,company_id,module_id,list_id,audience,views,updated_by,revision)
            VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,1)
            ON CONFLICT DO NOTHING",
                params,
            )
            .await
    } else {
        let mut update = params.to_vec();
        update.push(&expected);
        client
            .execute(
                "UPDATE lumiere_platform.list_view_preferences
            SET views=$6, updated_by=$7, revision=revision+1, updated_at=now()
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
              AND module_id=$3 AND list_id=$4 AND audience=$5 AND revision=$8",
                &update,
            )
            .await
    }
    .map_err(ApiError::internal)?;
    if written != 1 {
        return Err(ApiError::Conflict(
            "This view changed. Reload before saving.".into(),
        ));
    }
    Ok(())
}

async fn respond(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    path: (String, String),
    scope: Scope,
    change: Option<Change>,
) -> Result<impl IntoResponse, ApiError> {
    let list = authorize(state, headers, cookies, path, scope).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let client = pool.get().await.map_err(ApiError::internal)?;
    if let Some(change) = change {
        store(&client, &list, &change).await?
    }
    let data = snapshot(&client, &list).await?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(data)))
}

pub(super) async fn load(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(path): Path<(String, String)>,
    Query(scope): Query<Scope>,
) -> Result<impl IntoResponse, ApiError> {
    respond(&state, &headers, &cookies, path, scope, None).await
}
pub(super) async fn save(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(path): Path<(String, String)>,
    Query(scope): Query<Scope>,
    Json(change): Json<Change>,
) -> Result<impl IntoResponse, ApiError> {
    respond(&state, &headers, &cookies, path, scope, Some(change)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn view(name: &str) -> View {
        View {
            name: name.into(),
            search: "".into(),
            filters: BTreeMap::from([("status".into(), "paid".into())]),
            hidden_columns: Some(vec!["amount".into()]),
        }
    }
    fn list() -> List {
        List {
            org: "7".into(),
            company: "8".into(),
            module: "accounting".into(),
            list: "invoices".into(),
            access: Access {
                actor: "a".repeat(64),
                can_save: true,
                targets: BTreeMap::new(),
                priority: priority(&FieldAccessContext {
                    role_id: 9,
                    role_ids: vec![4, 2, 9],
                    ..Default::default()
                }),
            },
        }
    }
    fn change() -> Change {
        Change {
            expected_actor: "a".repeat(64),
            expected_revision: "0".into(),
            audience: "personal".into(),
            views: vec![view("Mine")],
        }
    }
    #[test]
    fn only_own_or_authorized_audience_can_be_written() {
        let mut access = list().access;
        let mut input = change();
        assert_eq!(access.mutation(&input).unwrap().0, access.owner());
        for target in ["company", "role:9", "user:someone"] {
            input.audience = target.into();
            assert!(access.mutation(&input).is_err());
        }
        access.targets.insert("role:4".into(), "Reviewers".into());
        input.audience = "role:4".into();
        assert!(access.mutation(&input).is_ok());
        input.expected_actor = "b".repeat(64);
        assert!(access.mutation(&input).is_err());
        access.can_save = false;
        assert!(access.mutation(&change()).is_err());
    }
    #[test]
    fn publishing_respects_denials_and_company_delegation() {
        let mut policy = FieldAccessContext {
            role_permissions: vec!["personal_page:write".into(), "role:read".into()],
            ..Default::default()
        };
        assert!(!can_publish(&policy));
        policy
            .role_permissions
            .push("list_view_default:write".into());
        assert!(can_publish(&policy));
        policy.org_permissions.push(stdb_auth::ActionPermission {
            resource: "list_view_default".into(),
            action: "write".into(),
            allow: false,
        });
        assert!(!can_publish(&policy));
        assert!(within_delegation(&[], 8));
        assert!(within_delegation(&[json!({"companyId":"8"})], 8));
        assert!(!within_delegation(&[json!({"companyId":"7"})], 8));
        assert!(!within_delegation(&[json!({}), json!({})], 8));
    }
    #[test]
    fn primary_then_active_additional_then_company_without_other_roles_or_people() {
        let access = list().access;
        let mut rows = BTreeMap::new();
        for key in [
            "company",
            "role:9",
            "role:2",
            "role:4",
            "role:1",
            "user:other",
        ] {
            rows.insert(
                key.to_owned(),
                Record {
                    revision: 1,
                    views: vec![view(key)],
                },
            );
        }
        for key in ["role:9", "role:2", "role:4", "company"] {
            let result = access.snapshot(&rows);
            assert_eq!(result["effective"]["audience"], key);
            assert_eq!(result["views"], json!([]));
            assert_eq!(result["targets"], json!([]));
            rows.get_mut(key).unwrap().views.clear();
        }
        assert!(access.snapshot(&rows)["effective"].is_null());
    }
    #[test]
    fn reject_invalid_or_ambiguous_preferences() {
        assert!(validate(&[view("A"), view("a")], true).is_err());
        assert!(validate(&[view("A"), view("B")], false).is_err());
        let mut item = view("A");
        item.filters.insert("__proto__".into(), "1".into());
        assert!(validate(&[item], true).is_err());
        assert!(validate(&[view(&"a".repeat(61))], true).is_err());
        assert!(serde_json::from_value::<View>(
            json!({"name":"A","search":"","filters":{},"rows":[]})
        )
        .is_err());
    }
    #[tokio::test]
    async fn anonymous_requests_cannot_read_or_publish_preferences() {
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;
        let state = Arc::new(AppState::new(crate::session::test_support::test_config(
            None,
        )));
        let router = super::super::router()
            .layer(tower_cookies::CookieManagerLayer::new())
            .with_state(state);
        let payload = json!({"expectedActor":"a".repeat(64),"audience":"company","expectedRevision":"0","views":[]});
        for method in ["GET", "PUT"] {
            let request = Request::builder()
                .method(method)
                .uri("/presentation/list-views/accounting/invoices?companyId=7&organizationId=1")
                .header("content-type", "application/json")
                .body(if method == "GET" {
                    Body::empty()
                } else {
                    Body::from(payload.to_string())
                })
                .unwrap();
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
    }

    #[tokio::test]
    #[ignore = "requires an empty, isolated PostgreSQL database"]
    async fn database_devices_conflicts_and_resets() {
        let url = std::env::var("LIST_VIEW_TEST_DATABASE_URL").unwrap();
        let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(connection);
        client
            .batch_execute("BEGIN; CREATE SCHEMA lumiere_platform;")
            .await
            .unwrap();
        client
            .batch_execute(include_str!("../../cold_tier/list_views_expand.sql"))
            .await
            .unwrap();
        let mut a = list();
        let mut b = list();
        store(&client, &a, &change()).await.unwrap();
        assert_eq!(
            snapshot(&client, &b).await.unwrap()["views"][0]["name"],
            "Mine"
        );
        assert!(matches!(
            store(&client, &b, &change()).await,
            Err(ApiError::Conflict(_))
        ));
        b.access.actor = "b".repeat(64);
        assert_eq!(snapshot(&client, &b).await.unwrap()["views"], json!([]));
        let mut publish = change();
        publish.audience = "role:2".into();
        a.access.targets.insert("role:2".into(), "Reviewers".into());
        store(&client, &a, &publish).await.unwrap();
        assert_eq!(
            snapshot(&client, &b).await.unwrap()["effective"]["audience"],
            "role:2"
        );
        for other in [
            List {
                company: "9".into(),
                ..list()
            },
            List {
                org: "9".into(),
                ..list()
            },
            List {
                list: "bills".into(),
                ..list()
            },
            List {
                module: "sales".into(),
                ..list()
            },
        ] {
            let state = snapshot(&client, &other).await.unwrap();
            assert_eq!(state["views"], json!([]));
            assert!(state["effective"].is_null());
        }
        publish.expected_revision = "1".into();
        publish.views.clear();
        store(&client, &a, &publish).await.unwrap();
        assert!(snapshot(&client, &b).await.unwrap()["effective"].is_null());
        assert!(matches!(
            store(&client, &a, &publish).await,
            Err(ApiError::Conflict(_))
        ));
        client.batch_execute("ROLLBACK").await.unwrap();
    }
}
