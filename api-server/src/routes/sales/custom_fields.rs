use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use axum::{
    extract::State,
    http::{header::CACHE_CONTROL, HeaderMap},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use stdb_auth::{
    company_ids_equality_or_clause, has_resource_field_projection_permission,
    has_resource_field_read_permission, has_resource_read_permission, resource_read_denied,
    FieldAccessContext,
};
use stdb_client::StdbClient;
use tower_cookies::Cookies;

use crate::{
    error::ApiError,
    query_exec::{resolve_sales_company_id, row_u64},
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::resolve_session,
};

const MAX_ORDERS: usize = 200;
const MAX_FIELD_ROWS: usize = 1_000;
const MAX_VALUE_ROWS: usize = 5_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReadRequest {
    company_id: String,
    order_ids: Vec<String>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
enum FieldType {
    Text,
    Textarea,
    Number,
    Date,
    DateTime,
    Time,
    Select,
    Radio,
    Checkbox,
    Switch,
}

impl FieldType {
    fn allows(self, value: &Value) -> bool {
        value.is_null()
            || match self {
                Self::Number => value.is_number(),
                Self::Checkbox | Self::Switch => value.is_boolean(),
                _ => value.is_string(),
            }
    }

    fn has_options(self) -> bool {
        matches!(self, Self::Select | Self::Radio)
    }
}

#[derive(Deserialize, Serialize)]
struct FieldOption {
    value: String,
    label: String,
    #[serde(default, skip_serializing)]
    disabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Field {
    key: String,
    label: String,
    #[serde(rename = "type")]
    kind: FieldType,
    options: Vec<FieldOption>,
    show_in_list: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldValue {
    record_id: String,
    key: String,
    value: Value,
}

#[derive(Default, Serialize)]
pub(super) struct ReadResult {
    fields: Vec<Field>,
    values: Vec<FieldValue>,
}

fn unavailable() -> ApiError {
    ApiError::Conflict("Sales custom field data is ambiguous or incomplete".into())
}

fn id(raw: &str) -> Result<u64, ApiError> {
    raw.parse::<u64>()
        .ok()
        .filter(|value| *value > 0 && value.to_string() == raw)
        .ok_or_else(|| ApiError::BadRequest("Expected a positive canonical ID".into()))
}

fn row_id(row: &Value, camel: &str, snake: &str) -> Result<u64, ApiError> {
    row_u64(row, camel, snake)
        .ok()
        .flatten()
        .filter(|value| *value > 0)
        .ok_or_else(unavailable)
}

fn string<'a>(row: &'a Value, key: &str) -> Result<&'a str, ApiError> {
    row.get(key).and_then(Value::as_str).ok_or_else(unavailable)
}

async fn bounded_query(client: &StdbClient, sql: &str, max: usize) -> Result<Vec<Value>, ApiError> {
    let rows = client
        .query_sql(&format!("{sql} LIMIT {}", max + 1))
        .await
        .map_err(ApiError::internal)?;
    if rows.len() > max {
        return Err(unavailable());
    }
    Ok(rows)
}

fn available_fields(
    definitions: Vec<Value>,
    role_policies: &[BTreeSet<String>],
    access: &FieldAccessContext,
) -> Result<BTreeMap<String, Field>, ApiError> {
    let mut fields = BTreeMap::new();
    let mut keys = BTreeSet::new();
    for row in definitions {
        let key = string(&row, "fieldId")?;
        if !key.starts_with("custom:")
            || role_policies.iter().any(|enabled| !enabled.contains(key))
            || !has_resource_field_read_permission(Some(access), "sale-orders", key)
        {
            continue;
        }
        if !keys.insert(key.to_owned()) {
            return Err(unavailable());
        }
        let visibility = string(&row, "visibilityJson")?.trim();
        if !visibility.is_empty() && visibility != "{}" {
            continue;
        }
        let Ok(kind) = serde_json::from_value::<FieldType>(row["fieldType"].clone()) else {
            continue;
        };
        let options = if kind.has_options() {
            serde_json::from_str::<Vec<FieldOption>>(string(&row, "optionsJson")?)
                .map_err(|_| unavailable())?
                .into_iter()
                .filter(|option| !option.disabled)
                .collect()
        } else {
            Vec::new()
        };
        fields.insert(
            key.to_owned(),
            Field {
                key: key.to_owned(),
                label: string(&row, "label")?.to_owned(),
                kind,
                options,
                show_in_list: row["showInList"].as_bool().ok_or_else(unavailable)?,
            },
        );
    }
    Ok(fields)
}

fn field_values(
    rows: Vec<Value>,
    orders: &BTreeSet<u64>,
    fields: &BTreeMap<String, Field>,
) -> Result<Vec<FieldValue>, ApiError> {
    let mut seen = BTreeSet::new();
    let mut values = Vec::new();
    for row in rows {
        let record_id = row_id(&row, "recordId", "record_id")?;
        let key = string(&row, "fieldKey")?;
        let Some(field) = fields.get(key).filter(|_| orders.contains(&record_id)) else {
            continue;
        };
        if !seen.insert((record_id, key.to_owned())) {
            return Err(unavailable());
        }
        let value = serde_json::from_str(string(&row, "valueJson")?).map_err(|_| unavailable())?;
        if !field.kind.allows(&value) {
            return Err(unavailable());
        }
        values.push(FieldValue {
            record_id: record_id.to_string(),
            key: key.to_owned(),
            value,
        });
    }
    Ok(values)
}

async fn configured_fields(
    client: &StdbClient,
    organization_id: u64,
    access: &FieldAccessContext,
) -> Result<BTreeMap<String, Field>, ApiError> {
    let configs = bounded_query(
        client,
        &format!("SELECT id FROM form_config WHERE organization_id = {organization_id} AND module_id = 'sales' AND form_id = 'new-sale-order' AND is_active = true"),
        1,
    )
    .await?;
    let Some(config) = configs.first() else {
        return Ok(BTreeMap::new());
    };
    let config_id = row_id(config, "id", "id")?;
    let scope = format!("organization_id = {organization_id} AND configuration_id = {config_id}");
    let policies = bounded_query(
        client,
        &format!("SELECT role_id, enabled_fields_json FROM form_role_config WHERE {scope} AND is_active = true"),
        MAX_FIELD_ROWS,
    )
    .await?;
    let mut role_policies = Vec::new();
    for row in policies {
        let role_id = string(&row, "roleId")?;
        if std::iter::once(&access.role_id)
            .chain(&access.role_ids)
            .any(|role| role.to_string() == role_id)
        {
            role_policies.push(
                serde_json::from_str(string(&row, "enabledFieldsJson")?)
                    .map_err(|_| unavailable())?,
            );
        }
    }
    let definitions = bounded_query(
        client,
        &format!("SELECT field_id, label, field_type, options_json, show_in_list, visibility_json FROM form_config_field WHERE {scope} AND is_enabled = true"),
        MAX_FIELD_ROWS,
    )
    .await?;
    available_fields(definitions, &role_policies, access)
}

pub(super) async fn read(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(input): Json<ReadRequest>,
) -> Result<
    (
        [(axum::http::HeaderName, &'static str); 1],
        Json<ReadResult>,
    ),
    ApiError,
> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let access = context.field_access();
    if !has_resource_read_permission(Some(access), "sale-orders")
        || [
            "form-configs",
            "form-config-fields",
            "record-custom-field-values",
        ]
        .iter()
        .any(|resource| resource_read_denied(access, resource))
        || [
            "field_id",
            "label",
            "field_type",
            "options_json",
            "show_in_list",
        ]
        .iter()
        .any(|field| {
            !has_resource_field_projection_permission(Some(access), "form-config-fields", field)
        })
        || [
            "model",
            "record_id",
            "field_key",
            "value_json",
            "company_id",
        ]
        .iter()
        .any(|field| {
            !has_resource_field_projection_permission(
                Some(access),
                "record-custom-field-values",
                field,
            )
        })
    {
        return Err(ApiError::Forbidden("Sales custom field read denied".into()));
    }
    if input.order_ids.len() > MAX_ORDERS {
        return Err(ApiError::BadRequest("Too many sales orders".into()));
    }
    let orders = input
        .order_ids
        .iter()
        .map(|raw| id(raw))
        .collect::<Result<BTreeSet<_>, _>>()?;
    let client = context.client();
    let organization_id = context.organization_id();
    let company_id = resolve_sales_company_id(
        client,
        organization_id,
        context.actor_identity(),
        Some(id(&input.company_id)?),
    )
    .await?;
    let fields = configured_fields(client, organization_id, access).await?;
    let mut values = Vec::new();
    if !orders.is_empty() && !fields.is_empty() {
        let ids = orders.iter().copied().collect::<Vec<_>>();
        let order_ids = company_ids_equality_or_clause("id", &ids).map_err(ApiError::Internal)?;
        let record_ids =
            company_ids_equality_or_clause("record_id", &ids).map_err(ApiError::Internal)?;
        let scope = format!("organization_id = {organization_id} AND company_id = {company_id}");
        let parents = bounded_query(
            client,
            &format!("SELECT id FROM sale_order WHERE {scope} AND ({order_ids})"),
            MAX_ORDERS,
        )
        .await?;
        let parents = parents
            .iter()
            .map(|row| row_id(row, "id", "id"))
            .collect::<Result<BTreeSet<_>, _>>()?;
        let valid_orders = orders.intersection(&parents).copied().collect();
        let rows = bounded_query(
            client,
            &format!("SELECT record_id, field_key, value_json FROM record_custom_field_value WHERE {scope} AND model = 'sale_order' AND ({record_ids})"),
            MAX_VALUE_ROWS,
        )
        .await?;
        values = field_values(rows, &valid_orders, &fields)?;
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok((
        [(CACHE_CONTROL, "private, no-store")],
        Json(ReadResult {
            fields: fields.into_values().collect(),
            values,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn published_definitions_use_normalized_sql_rows_and_role_visibility() {
        let definition = |key, visibility| {
            json!({
                "fieldId": key,
                "label": "Sales channel",
                "fieldType": "Select",
                "optionsJson": "[{\"value\":\"wholesale\",\"label\":\"Wholesale\"}]",
                "showInList": true,
                "visibilityJson": visibility
            })
        };
        let access = FieldAccessContext {
            role_permissions: vec!["sale_order:read".into()],
            ..Default::default()
        };
        let policies = [["custom:sales_channel".into(), "custom:conditional".into()].into()];
        let fields = available_fields(
            vec![
                definition("custom:sales_channel", ""),
                definition("custom:hidden", ""),
                definition("custom:conditional", "{\"field\":\"state\"}"),
            ],
            &policies,
            &access,
        )
        .unwrap();
        assert_eq!(
            json!(fields.into_values().collect::<Vec<_>>()),
            json!([{
                "key": "custom:sales_channel",
                "label": "Sales channel",
                "type": "Select",
                "options": [{"value": "wholesale", "label": "Wholesale"}],
                "showInList": true
            }])
        );
    }

    #[test]
    fn values_are_scoped_to_authorized_orders_and_definitions() {
        let fields = [(
            "custom:sales_channel".to_owned(),
            Field {
                key: "custom:sales_channel".into(),
                label: "Sales channel".into(),
                kind: FieldType::Text,
                options: vec![],
                show_in_list: true,
            },
        )]
        .into();
        let row = |record, field| json!({"recordId": record, "fieldKey": field, "valueJson": "\"Wholesale\""});
        let approved = row("9007199254740993", "custom:sales_channel");
        let orders = [9_007_199_254_740_993].into();
        let result = field_values(
            vec![
                approved.clone(),
                row("2", "custom:sales_channel"),
                row("9007199254740993", "custom:private_note"),
            ],
            &orders,
            &fields,
        )
        .unwrap();
        assert_eq!(
            json!(result),
            json!([{
                "recordId": "9007199254740993",
                "key": "custom:sales_channel",
                "value": "Wholesale"
            }])
        );
        assert!(field_values(vec![approved.clone(), approved], &orders, &fields).is_err());
    }
}
