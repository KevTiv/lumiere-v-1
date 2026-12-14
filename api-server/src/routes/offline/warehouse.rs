//! Recover a single warehouse operation after an interrupted acknowledgement.
//! Only the original actor's device and command may read back this payload.
use super::*;
use crate::{
    auth_password::identity_cell_to_hex,
    query_exec::{resolve_inventory_company_id, row_u64},
    routes::operations::require_expected_account,
    trusted_context::TrustedOperationContext,
};
use serde_json::{json, Value};
use stdb_auth::{
    has_resource_field_projection_permission, has_resource_read_permission, identity_sql_literal,
    FieldAccessContext,
};

const RESOURCE: &str = "warehouse-sync-intents";
const FIELDS: &[&str] = &[
    "id",
    "organization_id",
    "company_id",
    "warehouse_id",
    "op_type",
    "status",
    "idempotency_key",
    "device_id",
    "create_uid",
    "payload",
    "last_error",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReceiptQuery {
    company_id: String,
    device_id: String,
    idempotency_key: String,
}

fn valid_key(key: &str, max: usize) -> bool {
    !key.is_empty()
        && key.len() <= max
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}

impl ReceiptQuery {
    fn validate(&self) -> Result<u64, ApiError> {
        core::parse_cursor(&self.company_id)
            .ok()
            .filter(|company| {
                *company > 0
                    && valid_key(&self.device_id, 128)
                    && valid_key(&self.idempotency_key, 256)
            })
            .ok_or_else(|| ApiError::BadRequest("Invalid warehouse receipt reference".into()))
    }
}

fn require_read(access: &FieldAccessContext) -> Result<(), ApiError> {
    if !has_resource_read_permission(Some(access), RESOURCE)
        || FIELDS
            .iter()
            .any(|field| !has_resource_field_projection_permission(Some(access), RESOURCE, field))
    {
        return Err(ApiError::Forbidden(
            "Warehouse receipt read access is required".into(),
        ));
    }
    Ok(())
}

async fn authorize(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    company: u64,
) -> Result<TrustedOperationContext, ApiError> {
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    require_expected_account(headers, context.organization_id(), context.actor_identity())?;
    require_read(context.field_access())?;
    let selected = resolve_inventory_company_id(
        &state.stdb,
        context.organization_id(),
        context.actor_identity(),
        Some(company),
    )
    .await?;
    let context = context.with_company_scope(vec![selected])?;
    context.require_company_scope(&[company])?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(context)
}

fn receipt(
    rows: &[Value],
    org: u64,
    company: u64,
    actor: &str,
    query: &ReceiptQuery,
) -> Result<Vec<Value>, ApiError> {
    let unverified = || ApiError::Conflict("Warehouse receipt could not be verified".into());
    let row = match rows {
        [] => return Ok(Vec::new()),
        [row] => row,
        _ => return Err(unverified()),
    };
    let id = |column| {
        row_u64(row, column, column)
            .ok()
            .flatten()
            .filter(|n| *n > 0)
            .ok_or_else(unverified)
    };
    if id("organizationId")? != org
        || id("companyId")? != company
        || identity_cell_to_hex(&row["createUid"]).as_deref() != Some(actor)
        || row["deviceId"].as_str() != Some(query.device_id.as_str())
        || row["idempotencyKey"].as_str() != Some(query.idempotency_key.as_str())
        || !matches!(
            row["opType"].as_str(),
            Some("barcode_scan" | "cycle_count_line")
        )
        || !matches!(
            row["status"].as_str(),
            Some("pending" | "applied" | "failed")
        )
        || !row["payload"].is_string()
        || !matches!(row.get("lastError"), Some(Value::String(_) | Value::Null))
    {
        // An ambiguous result must never look like permission to re-create a command.
        return Err(unverified());
    }
    Ok(vec![json!({
        "id": id("id")?.to_string(),
        "organizationId": org.to_string(),
        "companyId": company.to_string(),
        "warehouseId": id("warehouseId")?.to_string(),
        "opType": row["opType"],
        "status": row["status"],
        "idempotencyKey": query.idempotency_key,
        "deviceId": query.device_id,
        "createUid": actor,
        "payload": row["payload"],
        "lastError": row["lastError"],
    })])
}

async fn lookup(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    query: &ReceiptQuery,
) -> Result<Json<Vec<Value>>, ApiError> {
    presented_api_token(headers, cookies)?;
    let company = query.validate()?;
    let context = authorize(state, headers, cookies, company).await?;
    let org = context.organization_id();
    let actor = context.actor_identity();
    let identity = identity_sql_literal(actor).map_err(ApiError::Internal)?;
    // device_id is an Option in STDB. Match it on the decoded row, after
    // narrowing by the indexed command key and verified actor in the query.
    let sql = format!(
        "SELECT {} FROM warehouse_sync_intent WHERE organization_id = {org} AND company_id = {company} AND create_uid = {identity} AND idempotency_key = '{}' LIMIT 2",
        FIELDS.join(", "), query.idempotency_key
    );
    let rows = context
        .client()
        .with_query_limits(2, 256 * 1024)
        .map_err(ApiError::internal)?
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let current = authorize(state, headers, cookies, company).await?;
    context.require_current_placement(&state.organization_placements)?;
    if current.organization_id() != org || current.actor_identity() != actor {
        return Err(ApiError::Conflict("Warehouse receipt scope changed".into()));
    }
    receipt(&rows, org, company, actor, query).map(Json)
}

pub(super) async fn get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReceiptQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    tokio::time::timeout(
        Duration::from_secs(10),
        lookup(&state, &headers, &cookies, &query),
    )
    .await
    .map_err(|_| ApiError::Unavailable("Warehouse receipt read timed out".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    const ACTOR: &str = "abababababababababababababababababababababababababababababababab";

    fn query() -> ReceiptQuery {
        ReceiptQuery {
            company_id: "9".into(),
            device_id: "phone-1".into(),
            idempotency_key: "scan:123".into(),
        }
    }

    fn row() -> Value {
        json!({
            "id": u64::MAX, "organizationId": 7, "companyId": 9,
            "warehouseId": 4, "opType": "barcode_scan", "status": "applied",
            "deviceId": "phone-1", "idempotencyKey": "scan:123",
            "createUid": {"__identity__":format!("0x{}", ACTOR.to_uppercase())},
            "payload": "{ \"barcode\": \"0123\" }", "lastError": null, "metadata": "PRIVATE"
        })
    }

    #[test]
    fn rejects_invalid_and_oversized_lookup_tokens() {
        assert_eq!(query().validate().unwrap(), 9);
        for key in ["", "a'", " x", "x ", "a;b", "a/b", "🚫"] {
            assert!(!valid_key(key, 256));
        }
        let mut query = query();
        query.company_id = "09".into();
        assert!(query.validate().is_err());
        query.company_id = "9".into();
        query.device_id = "d".repeat(129);
        assert!(query.validate().is_err());
        query.device_id = "d".repeat(128);
        query.idempotency_key = "x".repeat(257);
        assert!(query.validate().is_err());
    }

    #[test]
    fn absence_cannot_be_confirmed_in_another_account() {
        let mut headers = HeaderMap::new();
        assert!(require_expected_account(&headers, 7, ACTOR).is_err());
        headers.insert("x-lumiere-expected-actor", HeaderValue::from_static(ACTOR));
        assert!(require_expected_account(&headers, 7, ACTOR).is_err());
        headers.insert("x-lumiere-organization-id", HeaderValue::from_static("7"));
        require_expected_account(&headers, 7, ACTOR).unwrap();
        assert!(require_expected_account(&headers, 8, ACTOR).is_err());
        assert!(require_expected_account(&headers, 7, &"cd".repeat(32)).is_err());
    }

    #[test]
    fn requires_both_resource_and_payload_access() {
        let mut access = FieldAccessContext::default();
        assert!(require_read(&access).is_err());
        access
            .role_permissions
            .push("warehouse_sync_intent:read".into());
        require_read(&access).unwrap();
        access
            .field_permissions
            .push(stdb_auth::FieldPermissionLike {
                id: None,
                role_id: Some(access.role_id),
                resource: RESOURCE.into(),
                action: "read".into(),
                allowed_fields: FIELDS
                    .iter()
                    .filter(|&&key| key != "payload")
                    .map(|key| key.to_string())
                    .collect(),
                organization_id: Some(access.organization_id),
                subject_user_hex: None,
                subject_role_id: Some(access.role_id),
            });
        assert!(require_read(&access).is_err());
    }

    #[test]
    fn exact_receipt_preserves_ids_and_payload_without_exposing_metadata() {
        assert!(receipt(&[], 7, 9, ACTOR, &query()).unwrap().is_empty());
        let rows = receipt(&[row()], 7, 9, ACTOR, &query()).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], u64::MAX.to_string());
        assert_eq!(rows[0]["payload"], row()["payload"]);
        assert_eq!(rows[0]["createUid"], ACTOR);
        assert!(rows[0].get("metadata").is_none());
    }

    #[test]
    fn ambiguity_and_scope_mismatches_never_become_receipts() {
        assert!(receipt(&[row(), row()], 7, 9, ACTOR, &query()).is_err());
        for (field, value) in [
            ("id", json!(0)),
            ("organizationId", json!(8)),
            ("companyId", json!(8)),
            ("createUid", json!("cd".repeat(32))),
            ("deviceId", json!("phone-2")),
            ("idempotencyKey", json!("scan:124")),
            ("warehouseId", json!(0)),
            ("opType", json!("other")),
            ("status", json!("unknown")),
        ] {
            let mut other = row();
            other[field] = value;
            assert!(receipt(&[other], 7, 9, ACTOR, &query()).is_err(), "{field}");
        }
    }
}
