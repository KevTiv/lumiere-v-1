//! Company-scoped cold-start reference projection for warehouse offline counts (OFF-01).
//! Projects strictly products, locations, categories, and active count sessions with
//! fail-closed tenant, company, and session-state boundaries.

use super::{
    authority,
    core::{parse_cursor, Scope},
    generated_category::{SNAPSHOT_COLUMNS as CATEGORY_COLUMNS, TABLE as CATEGORY_TABLE},
    rows,
};
use crate::{
    error::ApiError, query_exec::resolve_membership_company_id, session::ApiSession,
    state::AppState, trusted_context::TrustedOperationContext,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use stdb_auth::{has_resource_read_permission, FieldAccessContext};
use stdb_client::StdbClientError;

pub const WAREHOUSE_SHELL_RESOURCE: &str = "warehouse-shell";
pub const WAREHOUSE_SHELL_SCHEMA_HASH: &str =
    "sha256:8f4e2a91c5d7b03e6a1c4f92d8e5b30a7c1f6e49d2a8b5c3e1f7a9d4c2b8e601";

const MAX_SOURCE_ROWS: usize = 10_000;
const MAX_VISIBLE_ROWS: usize = 1_000;
const MAX_SOURCE_BYTES: usize = 4 * 1024 * 1024;

const PRODUCT_COLUMNS: &str =
    "id, organization_id, name, default_code, barcode, categ_id, uom_id, active";
const LOCATION_COLUMNS: &str =
    "id, organization_id, company_id, name, complete_name, usage, barcode, active";
const SESSION_COLUMNS: &str =
    "id, organization_id, company_id, name, state, location_id, updated_at";

const REQUIRED_RESOURCES: &[&str] = &[
    "product",
    "stock_location",
    "stock_cycle_count",
    "warehouse",
    "warehouse-sync-intents",
];

pub fn is_active_count_session_state(state: &str) -> bool {
    matches!(state, "draft" | "in_progress")
}

pub fn require_warehouse_shell_access(access: &FieldAccessContext) -> Result<(), ApiError> {
    authority::require_fields(access)?;
    for resource in REQUIRED_RESOURCES {
        if !has_resource_read_permission(Some(access), resource) {
            return Err(ApiError::Forbidden(format!(
                "Offline warehouse shell read denied for {resource}"
            )));
        }
    }
    Ok(())
}

fn sha256_json(value: &Value) -> String {
    format!(
        "sha256:{}",
        hex::encode(Sha256::digest(value.to_string().as_bytes()))
    )
}

pub fn warehouse_shell_version(
    access: &FieldAccessContext,
    company: u64,
    environment: &str,
) -> Result<String, ApiError> {
    let mut roles = access.role_ids.clone();
    roles.sort_unstable();
    roles.dedup();
    let mut organization_permissions = access
        .org_permissions
        .iter()
        .map(|grant| (&grant.resource, &grant.action, grant.allow))
        .collect::<Vec<_>>();
    organization_permissions.sort_unstable();
    organization_permissions.dedup();
    let mut permissions = access.role_permissions.clone();
    permissions.sort();
    permissions.dedup();
    let mut fields = Vec::with_capacity(access.field_permissions.len());
    for rule in &access.field_permissions {
        let mut rule = rule.clone();
        rule.allowed_fields.sort();
        rule.allowed_fields.dedup();
        let serialized = serde_json::to_value(rule).map_err(ApiError::internal)?;
        fields.push(serialized.to_string());
    }
    fields.sort();
    fields.dedup();
    Ok(sha256_json(&json!({
        "protocol": "offline-warehouse-shell-v1",
        "schema": WAREHOUSE_SHELL_SCHEMA_HASH,
        "environment": environment,
        "actor": access.identity_hex,
        "organization": access.organization_id.to_string(),
        "company": company.to_string(),
        "role": access.role_id.to_string(),
        "roles": roles,
        "superuser": access.is_superuser,
        "permissions": permissions,
        "organizationPermissions": organization_permissions,
        "fields": fields,
    })))
}

pub async fn resolve_warehouse_shell_scope(
    state: &AppState,
    session: &ApiSession,
    requested_company: Option<u64>,
) -> Result<Scope, ApiError> {
    if state
        .config
        .stdb_server_token
        .as_deref()
        .is_none_or(str::is_empty)
    {
        return Err(ApiError::Unavailable(
            "Offline source requires configured server authority".into(),
        ));
    }
    let context = TrustedOperationContext::for_resource_read(state, session)?;
    context.require_current_placement(&state.organization_placements)?;
    require_warehouse_shell_access(context.field_access())?;
    let company = resolve_membership_company_id(
        &state.stdb,
        context.organization_id(),
        context.actor_identity(),
        requested_company,
        "Offline warehouse shell company denied",
    )
    .await?;
    let organization = context.organization_id();
    let fences = state
        .stdb
        .query_sql(&format!(
            "SELECT organization_id, run_id, state FROM organization_reconstruction_fence WHERE organization_id = {organization}"
        ))
        .await
        .map_err(ApiError::internal)?;
    let reconstruction = match fences.as_slice() {
        [] => "initial",
        [fence]
            if rows::number(&fence["organizationId"])
                .map_err(|error| ApiError::Internal(error.to_string()))?
                == organization
                && fence["state"] == "complete" =>
        {
            fence["runId"]
                .as_str()
                .ok_or_else(|| ApiError::Internal("Invalid reconstruction epoch".into()))?
        }
        [_] => {
            return Err(ApiError::Conflict(
                "Offline reads fenced for reconstruction".into(),
            ));
        }
        _ => return Err(ApiError::Internal("Duplicate reconstruction epoch".into())),
    };
    let environment = sha256_json(&json!([
        state.stdb.base_url(),
        state.stdb.module(),
        context.placement_generation()?.get().to_string(),
        reconstruction
    ]));
    let authorization_version =
        warehouse_shell_version(context.field_access(), company, &environment)?;
    let scope = Scope {
        environment_id: environment,
        actor_id: context.actor_identity().to_owned(),
        organization_id: organization.to_string(),
        company_id: Some(company.to_string()),
        authorization_version,
    };
    context.require_current_placement(&state.organization_placements)?;
    Ok(scope)
}

fn field<'a>(row: &'a Value, snake: &str, camel: &str) -> Result<&'a Value, ApiError> {
    row.get(snake)
        .or_else(|| row.get(camel))
        .ok_or_else(|| ApiError::Internal(format!("Invalid offline source: missing {snake}")))
}

fn decode_sats_option(value: &Value) -> Result<Option<&Value>, ApiError> {
    if value.is_null() {
        return Ok(None);
    }
    if let Some(object) = value.as_object() {
        if object.len() == 1 && object.contains_key("none") {
            if object["none"].as_array().is_some_and(Vec::is_empty) {
                return Ok(None);
            }
            return Err(ApiError::Internal("Malformed SATS none option".into()));
        }
        if object.len() == 1 {
            if let Some(inner) = object.get("some") {
                if inner.is_null() {
                    return Err(ApiError::Internal("Malformed SATS some option".into()));
                }
                return Ok(Some(inner));
            }
        }
    }
    Ok(Some(value))
}

fn optional_string(
    row: &Value,
    snake: &str,
    camel: &str,
    max_len: usize,
) -> Result<Option<String>, ApiError> {
    let Some(value) = decode_sats_option(field(row, snake, camel)?)? else {
        return Ok(None);
    };
    let text = value
        .as_str()
        .filter(|s| s.encode_utf16().count() <= max_len)
        .ok_or_else(|| ApiError::Internal(format!("Invalid string for {snake}")))?;
    Ok(Some(text.to_owned()))
}

fn required_string(
    row: &Value,
    snake: &str,
    camel: &str,
    max_len: usize,
) -> Result<String, ApiError> {
    field(row, snake, camel)?
        .as_str()
        .filter(|s| !s.is_empty() && s.encode_utf16().count() <= max_len)
        .map(str::to_owned)
        .ok_or_else(|| ApiError::Internal(format!("Invalid string for {snake}")))
}

fn required_id(row: &Value, snake: &str, camel: &str) -> Result<String, ApiError> {
    rows::number(field(row, snake, camel)?)
        .map(|n| n.to_string())
        .map_err(|error| ApiError::Internal(error.to_string()))
}

fn optional_id(row: &Value, snake: &str, camel: &str) -> Result<Option<String>, ApiError> {
    match decode_sats_option(field(row, snake, camel)?)? {
        None => Ok(None),
        Some(value) => rows::number(value)
            .map(|n| Some(n.to_string()))
            .map_err(|error| ApiError::Internal(error.to_string())),
    }
}

fn required_bool(row: &Value, snake: &str, camel: &str) -> Result<bool, ApiError> {
    field(row, snake, camel)?
        .as_bool()
        .ok_or_else(|| ApiError::Internal(format!("Expected boolean for {snake}")))
}

fn timestamp_micros(row: &Value, snake: &str, camel: &str) -> Result<String, ApiError> {
    let value = field(row, snake, camel)?;
    if let Ok(micros) = rows::number(value) {
        return Ok(micros.to_string());
    }
    if let Some(obj) = value.as_object() {
        if let Some(inner) = obj
            .get("microsSinceUnixEpoch")
            .or_else(|| obj.get("__timestamp_micros_since_unix_epoch__"))
        {
            return rows::number(inner)
                .map(|n| n.to_string())
                .map_err(|error| ApiError::Internal(error.to_string()));
        }
    }
    Err(ApiError::Internal(format!("Invalid timestamp for {snake}")))
}

pub fn project_product(row: &Value, scope: &Scope) -> Result<Option<Value>, ApiError> {
    let organization = required_id(row, "organization_id", "organizationId")?;
    if organization != scope.organization_id {
        return Err(ApiError::Internal(
            "Foreign organization product row".into(),
        ));
    }
    if !required_bool(row, "active", "active")? {
        return Ok(None);
    }
    Ok(Some(json!({
        "id": required_id(row, "id", "id")?,
        "organization_id": organization,
        "name": required_string(row, "name", "name", 4096)?,
        "default_code": optional_string(row, "default_code", "defaultCode", 256)?,
        "barcode": optional_string(row, "barcode", "barcode", 256)?,
        "categ_id": required_id(row, "categ_id", "categId")?,
        "uom_id": required_id(row, "uom_id", "uomId")?,
    })))
}

pub fn project_location(row: &Value, scope: &Scope) -> Result<Option<Value>, ApiError> {
    let organization = required_id(row, "organization_id", "organizationId")?;
    if organization != scope.organization_id {
        return Err(ApiError::Internal(
            "Foreign organization location row".into(),
        ));
    }
    let company = optional_id(row, "company_id", "companyId")?;
    if company.is_some() && company != scope.company_id {
        return Ok(None);
    }
    if !required_bool(row, "active", "active")? {
        return Ok(None);
    }
    Ok(Some(json!({
        "id": required_id(row, "id", "id")?,
        "organization_id": organization,
        "company_id": company,
        "name": required_string(row, "name", "name", 4096)?,
        "complete_name": optional_string(row, "complete_name", "completeName", 4096)?,
        "usage": required_string(row, "usage", "usage", 128)?,
        "barcode": optional_string(row, "barcode", "barcode", 256)?,
    })))
}

pub fn project_count_session(row: &Value, scope: &Scope) -> Result<Option<Value>, ApiError> {
    let organization = required_id(row, "organization_id", "organizationId")?;
    if organization != scope.organization_id {
        return Err(ApiError::Internal(
            "Foreign organization count session row".into(),
        ));
    }
    let company = required_id(row, "company_id", "companyId")?;
    if scope.company_id.as_deref() != Some(company.as_str()) {
        return Ok(None);
    }
    let state = required_string(row, "state", "state", 64)?;
    if !is_active_count_session_state(&state) {
        return Ok(None);
    }
    Ok(Some(json!({
        "id": required_id(row, "id", "id")?,
        "organization_id": organization,
        "company_id": company,
        "name": required_string(row, "name", "name", 4096)?,
        "state": state,
        "location_id": required_id(row, "location_id", "locationId")?,
        "updated_at_micros": timestamp_micros(row, "updated_at", "updatedAt")?,
    })))
}

async fn bounded_query(state: &AppState, sql: &str) -> Result<Vec<Value>, ApiError> {
    let client = state
        .stdb
        .with_query_limits(MAX_SOURCE_ROWS + 1, MAX_SOURCE_BYTES)
        .map_err(ApiError::internal)?;
    let rows = client
        .query_sql(&format!("{sql} LIMIT {}", MAX_SOURCE_ROWS + 1))
        .await
        .map_err(|error| {
            if matches!(
                error.downcast_ref::<StdbClientError>(),
                Some(StdbClientError::QueryByteLimit)
            ) {
                ApiError::Gone("Offline warehouse reference snapshot exceeded byte limit".into())
            } else {
                ApiError::internal(error)
            }
        })?;
    if rows.len() > MAX_SOURCE_ROWS {
        return Err(ApiError::Gone(
            "Offline warehouse reference snapshot exceeded row limit".into(),
        ));
    }
    Ok(rows)
}

fn collect_unique(
    projected: impl Iterator<Item = Result<Option<Value>, ApiError>>,
) -> Result<Vec<Value>, ApiError> {
    let mut output = Vec::new();
    let mut seen = BTreeSet::new();
    for item in projected {
        let Some(row) = item? else {
            continue;
        };
        let id = row["id"]
            .as_str()
            .ok_or_else(|| ApiError::Internal("Projected row missing id".into()))?
            .to_owned();
        if !seen.insert(id) {
            return Err(ApiError::Internal("Duplicate snapshot row identity".into()));
        }
        output.push(row);
        if output.len() > MAX_VISIBLE_ROWS {
            return Err(ApiError::Gone(
                "Offline warehouse reference set exceeded visible row limit".into(),
            ));
        }
    }
    Ok(output)
}

pub async fn load_warehouse_shell_snapshot(
    state: &AppState,
    scope: &Scope,
) -> Result<Value, ApiError> {
    let organization = parse_cursor(&scope.organization_id)
        .map_err(|_| ApiError::Internal("Invalid scope organization ID".into()))?;
    let company = scope
        .company_id
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("Warehouse offline shell requires a company".into()))?;
    parse_cursor(company).map_err(|_| ApiError::Internal("Invalid scope company ID".into()))?;

    let raw_categories = bounded_query(
        state,
        &format!("SELECT {CATEGORY_COLUMNS} FROM {CATEGORY_TABLE} WHERE organization_id = {organization}"),
    )
    .await?;
    let categories = collect_unique(raw_categories.iter().map(|row| {
        let Some(change) =
            rows::project(row, scope).map_err(|error| ApiError::Internal(error.to_string()))?
        else {
            return Ok(None);
        };
        if change["operation"] == "delete" {
            return Ok(None);
        }
        Ok(Some(change["row"].clone()))
    }))?;

    let raw_products = bounded_query(
        state,
        &format!("SELECT {PRODUCT_COLUMNS} FROM product WHERE organization_id = {organization}"),
    )
    .await?;
    let products = collect_unique(raw_products.iter().map(|row| project_product(row, scope)))?;

    let raw_locations = bounded_query(
        state,
        &format!(
            "SELECT {LOCATION_COLUMNS} FROM stock_location WHERE organization_id = {organization}"
        ),
    )
    .await?;
    let locations = collect_unique(raw_locations.iter().map(|row| project_location(row, scope)))?;

    let raw_sessions = bounded_query(
        state,
        &format!(
            "SELECT {SESSION_COLUMNS} FROM stock_cycle_count WHERE organization_id = {organization}"
        ),
    )
    .await?;
    let active_sessions = collect_unique(
        raw_sessions
            .iter()
            .map(|row| project_count_session(row, scope)),
    )?;

    Ok(json!({
        "kind": "warehouse_shell_snapshot",
        "resource": WAREHOUSE_SHELL_RESOURCE,
        "schemaHash": WAREHOUSE_SHELL_SCHEMA_HASH,
        "scope": scope,
        "categories": categories,
        "products": products,
        "locations": locations,
        "activeSessions": active_sessions,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope() -> Scope {
        Scope {
            environment_id: "env".into(),
            actor_id: "ab".repeat(32),
            organization_id: "7".into(),
            company_id: Some("9".into()),
            authorization_version: "v1".into(),
        }
    }

    fn full_access() -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 7,
            role_id: 2,
            role_name: "warehouse".into(),
            is_superuser: false,
            identity_hex: "ab".repeat(32),
            role_permissions: vec![
                "product_category:read".into(),
                "product:read".into(),
                "stock_location:read".into(),
                "stock_cycle_count:read".into(),
                "warehouse:read".into(),
                "warehouse_sync_intent:read".into(),
            ],
            field_permissions: vec![],
            role_ids: vec![2],
            org_permissions: vec![],
        }
    }

    #[test]
    fn warehouse_shell_access_requires_all_reference_permissions() {
        let access = full_access();
        require_warehouse_shell_access(&access).unwrap();
        for missing in [
            "product_category:read",
            "product:read",
            "stock_location:read",
            "stock_cycle_count:read",
            "warehouse:read",
            "warehouse_sync_intent:read",
        ] {
            let mut stripped = full_access();
            stripped.role_permissions.retain(|perm| perm != missing);
            assert!(
                require_warehouse_shell_access(&stripped).is_err(),
                "missing {missing} should be rejected"
            );
        }
    }

    #[test]
    fn count_session_projection_blocks_foreign_company_and_closed_sessions() {
        let open_session = json!({
            "id": 41,
            "organization_id": 7,
            "company_id": 9,
            "name": "Q4 Cycle Count",
            "state": "in_progress",
            "location_id": 12,
            "updated_at": {"microsSinceUnixEpoch": 1_700_000_000_000_000u64},
            "metadata": "secret"
        });
        let projected = project_count_session(&open_session, &scope())
            .unwrap()
            .unwrap();
        assert_eq!(projected["id"], "41");
        assert_eq!(projected["state"], "in_progress");
        assert_eq!(projected["updated_at_micros"], "1700000000000000");
        assert!(projected.get("metadata").is_none());

        for closed in ["validated", "posted", "cancelled", "closed", "done"] {
            let mut row = open_session.clone();
            row["state"] = json!(closed);
            assert!(
                project_count_session(&row, &scope()).unwrap().is_none(),
                "state {closed} must not appear as active offline count session"
            );
        }

        let mut foreign_company = open_session.clone();
        foreign_company["company_id"] = json!(8);
        assert!(project_count_session(&foreign_company, &scope())
            .unwrap()
            .is_none());

        let mut foreign_org = open_session;
        foreign_org["organization_id"] = json!(8);
        assert!(project_count_session(&foreign_org, &scope()).is_err());
    }

    #[test]
    fn product_and_location_projections_strip_private_fields_and_isolate_company() {
        let product = json!({
            "id": 100,
            "organization_id": 7,
            "name": "Arabica Beans",
            "default_code": {"some": "SKU-100"},
            "barcode": {"none": []},
            "categ_id": 3,
            "uom_id": 1,
            "active": true,
            "standard_price": 42.5
        });
        let projected_product = project_product(&product, &scope()).unwrap().unwrap();
        assert_eq!(projected_product["default_code"], "SKU-100");
        assert!(projected_product["barcode"].is_null());
        assert!(projected_product.get("standard_price").is_none());

        let mut inactive_product = product;
        inactive_product["active"] = json!(false);
        assert!(project_product(&inactive_product, &scope())
            .unwrap()
            .is_none());

        let location = json!({
            "id": 12,
            "organization_id": 7,
            "company_id": {"some": 9},
            "name": "Aisle A",
            "complete_name": {"some": "WH/Aisle A"},
            "usage": "internal",
            "barcode": {"some": "LOC-A"},
            "active": true
        });
        assert!(project_location(&location, &scope()).unwrap().is_some());

        let mut shared_location = location.clone();
        shared_location["company_id"] = json!({"none": []});
        assert!(project_location(&shared_location, &scope())
            .unwrap()
            .is_some());

        let mut other_company = location;
        other_company["company_id"] = json!({"some": 8});
        assert!(project_location(&other_company, &scope())
            .unwrap()
            .is_none());
    }

    #[test]
    fn version_fingerprint_changes_with_company_and_environment() {
        let access = full_access();
        let v1 = warehouse_shell_version(&access, 9, "env-1").unwrap();
        let v2 = warehouse_shell_version(&access, 8, "env-1").unwrap();
        let v3 = warehouse_shell_version(&access, 9, "env-2").unwrap();
        assert_ne!(v1, v2);
        assert_ne!(v1, v3);
    }
}
