//! A shared layout grants neither data-source access nor access to its recipient list.
use super::{company_scope::resolve_template_company_ids, row_values::identity_value_is};
use crate::{error::ApiError, routes::full_administrator};
use lumiere_presentation_core::personal_page_widget_source_resource;
use serde_json::{json, Value};
use std::collections::HashMap;
use stdb_auth::{
    has_resource_read_permission, identity_sql_literal, permission_allowed, registry_get,
    registry_keys, resolve_http_sql_columns, FieldAccessContext,
};
use stdb_client::StdbClient;

const PREFIX: &str = "lumiere.dashboard-layout/v1:";
const INTERNAL: &[(&str, &str)] = &[
    ("company_id", "companyId"),
    ("create_uid", "createUid"),
    ("share_with", "shareWith"),
    ("share_with_groups", "shareWithGroups"),
    ("is_shared", "isShared"),
    ("metadata", "metadata"),
];

fn field<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    match (row.get(camel), row.get(snake)) {
        (Some(a), Some(b)) if a != b => None,
        (a, b) => a.or(b),
    }
}

fn id(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| {
            let raw = value.as_str()?;
            let n = raw.parse::<u64>().ok()?;
            (raw == n.to_string()).then_some(n)
        })
        .filter(|n| *n > 0)
}

fn in_scope(row: &Value, organization: u64, companies: &[u64]) -> bool {
    field(row, "organizationId", "organization_id").and_then(id) == Some(organization)
        && match field(row, "companyId", "company_id") {
            Some(Value::Null) => true,
            Some(value) => id(value).is_some_and(|company| companies.contains(&company)),
            None => false,
        }
}

fn source_allowed(access: &FieldAccessContext, model: &str) -> bool {
    let source = personal_page_widget_source_resource(model);
    if source == "shop_sales_rwf" {
        return full_administrator(access) && permission_allowed(access, "module:sales", "read");
    }
    registry_keys().into_iter().any(|key| {
        registry_get(&key).is_some_and(|entry| {
            (entry.table == source
                || entry
                    .aliases
                    .iter()
                    .any(|alias| alias.replace('-', "_") == source))
                && has_resource_read_permission(Some(access), &key)
        })
    })
}

/// The current dashboard owner and full tenant administrators retain management
/// rights. Legacy group IDs acquire no role meaning until explicitly reshared.
fn visible_dashboard(row: &mut Value, actor: &str, access: &FieldAccessContext) -> bool {
    let manager = access.is_superuser
        || full_administrator(access)
        || field(row, "createUid", "create_uid")
            .is_some_and(|value| identity_value_is(value, actor));
    if manager {
        return true;
    }
    if field(row, "isShared", "is_shared").and_then(Value::as_bool) != Some(true) {
        return false;
    }
    let history = row
        .get("metadata")
        .and_then(Value::as_str)
        .and_then(|value| value.strip_prefix(PREFIX))
        .and_then(|value| serde_json::from_str::<Value>(value).ok());
    let direct = field(row, "shareWith", "share_with")
        .and_then(Value::as_array)
        .is_some_and(|users| users.iter().any(|item| identity_value_is(item, actor)));
    let group = history
        .as_ref()
        .and_then(|value| value.get("role_audience"))
        .and_then(Value::as_bool)
        == Some(true)
        && field(row, "shareWithGroups", "share_with_groups")
            .and_then(Value::as_array)
            .is_some_and(|roles| {
                roles
                    .iter()
                    .filter_map(id)
                    .any(|role| role == access.role_id || access.role_ids.contains(&role))
            });
    if !direct && !group {
        return false;
    }
    if let Some(fields) = row.as_object_mut() {
        for key in [
            "shareWith",
            "share_with",
            "shareWithGroups",
            "share_with_groups",
            "createUid",
            "create_uid",
            "metadata",
        ] {
            fields.remove(key);
        }
        // Recipients see only the live geometry. Do not copy previous versions,
        // legacy metadata, or another user's draft into their response.
        if let Some(latest) = history
            .as_ref()
            .and_then(|value| value["versions"].as_array())
            .and_then(|versions| versions.last())
        {
            let layout = json!({ "versions": [latest] });
            fields.insert(
                "metadata".into(),
                Value::String(format!("{PREFIX}{layout}")),
            );
        }
    }
    true
}

pub(super) async fn read(
    client: &StdbClient,
    resource: &str,
    organization: u64,
    identity: &str,
    access: Option<&FieldAccessContext>,
    requested_company: Option<u64>,
) -> Result<Vec<Value>, ApiError> {
    // The parent checks tenant, identity and resource read permission first.
    let access =
        access.ok_or_else(|| ApiError::Forbidden("Dashboard access unavailable".into()))?;
    let actor = identity_sql_literal(identity).map_err(ApiError::Internal)?;
    let companies =
        resolve_template_company_ids(client, organization, identity, requested_company).await?;
    let columns = resolve_http_sql_columns(resource, Some(access)).map_err(ApiError::Internal)?;
    let widgets = resource == "dashboard-widgets";
    let (table, internal) = if widgets {
        (
            "dashboard_widget",
            &[("company_id", "companyId"), ("model", "model")][..],
        )
    } else {
        ("dashboard", INTERNAL)
    };
    let mut selected = columns.clone();
    for &(key, _) in internal {
        if !selected.iter().any(|column| column == key) {
            selected.push(key.into());
        }
    }
    let sql = format!(
        "SELECT {} FROM {table} WHERE organization_id = {organization}",
        selected.join(", ")
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    let mut sources = HashMap::new();
    rows.retain_mut(|row| {
        if !in_scope(row, organization, &companies) {
            return false;
        }
        if widgets {
            let Some(model) = row.get("model").and_then(Value::as_str) else {
                return false;
            };
            if !*sources
                .entry(model.to_owned())
                .or_insert_with(|| source_allowed(access, model))
            {
                return false;
            }
        } else if !visible_dashboard(row, &actor[2..], access) {
            return false;
        }
        if let Some(fields) = row.as_object_mut() {
            for &(snake, camel) in internal {
                if !columns.iter().any(|column| column == snake) {
                    fields.remove(snake);
                    fields.remove(camel);
                }
            }
        }
        true
    });
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn viewer() -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 7,
            role_id: 2,
            role_ids: vec![2, 4],
            identity_hex: "aa".repeat(32),
            role_permissions: vec!["dashboard:read".into(), "module:sales:read".into()],
            ..Default::default()
        }
    }

    #[test]
    fn private_and_shared_dashboard_access_is_actor_and_company_scoped() {
        let mut access = viewer();
        let other = "bb".repeat(32);
        let mut row =
            json!({"organizationId":7, "companyId":9, "createUid":other, "isShared":false});
        assert!(in_scope(&row, 7, &[9]));
        assert!(!in_scope(&row, 7, &[10]));
        assert!(!in_scope(&row, 8, &[9]));
        assert!(!in_scope(&json!({"organizationId":7}), 7, &[9]));
        assert!(!in_scope(
            &json!({"organizationId":7, "companyId":9, "company_id":10}),
            7,
            &[9]
        ));
        assert!(visible_dashboard(&mut row, &other, &access));
        assert!(!visible_dashboard(&mut row, &access.identity_hex, &access));
        row["isShared"] = json!(true);
        row["shareWith"] = json!([other]);
        assert!(!visible_dashboard(&mut row, &access.identity_hex, &access));
        access.role_permissions.push("*:*".into());
        assert!(visible_dashboard(&mut row, &access.identity_hex, &access));
    }

    #[test]
    fn only_explicit_user_and_validated_role_recipients_see_the_current_layout() {
        let access = viewer();
        let actor = &access.identity_hex;
        let mut row =
            json!({"isShared":true, "shareWithGroups":[4], "shareWith":[], "metadata":"legacy"});
        assert!(!visible_dashboard(&mut row, actor, &access));
        let history = json!({"role_audience":true, "original":"private", "versions":[{"revision":1},{"revision":2}]});
        row["metadata"] = json!(format!("{PREFIX}{history}"));
        let mut shared = row.clone();
        assert!(visible_dashboard(&mut shared, actor, &access));
        assert!(shared.get("shareWithGroups").is_none());
        assert!(!shared.to_string().contains("private"));
        assert_eq!(
            shared["metadata"],
            format!("{PREFIX}{}", json!({"versions":[{"revision":2}]}))
        );
        row["shareWithGroups"] = json!([8]);
        assert!(!visible_dashboard(&mut row, actor, &access));
        row["shareWith"] = json!([[actor]]);
        assert!(visible_dashboard(&mut row, actor, &access));
        assert!(row.get("shareWith").is_none());
    }

    #[test]
    fn dashboard_membership_never_grants_shop_sales_access() {
        let mut access = viewer();
        assert!(!source_allowed(&access, "shop_sales_rwf"));
        access.role_permissions.push("*:*".into());
        assert!(source_allowed(&access, "shop_sales_rwf"));
    }
}
