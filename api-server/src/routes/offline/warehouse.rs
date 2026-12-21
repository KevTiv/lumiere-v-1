//! An actor can recover their own device receipt. A manager can read only
//! pending count proposals assigned to them, without device or chat details.
use super::*;
use crate::{
    auth_password::identity_cell_to_hex,
    offline::warehouse_shell::{self, WAREHOUSE_SHELL_RESOURCE, WAREHOUSE_SHELL_SCHEMA_HASH},
    query_exec::{resolve_inventory_company_id, row_u64},
    routes::operations::require_expected_account,
    session::parse_stdb_identity_hex,
    trusted_context::TrustedOperationContext,
};
use serde_json::{json, Value};
use stdb_auth::{
    has_resource_field_projection_permission, has_resource_read_permission, identity_sql_literal,
    permission_allowed, FieldAccessContext,
};

const RESOURCE: &str = "warehouse-sync-intents";
const RECEIPT_FIELDS: &[&str] = &[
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
const REVIEW_FIELDS: &[&str] = &[
    "id",
    "organization_id",
    "company_id",
    "warehouse_id",
    "op_type",
    "status",
    "create_uid",
    "payload",
    "metadata",
];
const MAX_REVIEWS: usize = 50;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReceiptQuery {
    company_id: String,
    device_id: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReviewsQuery {
    company_id: String,
    intent_id: Option<String>,
}

#[derive(Clone, Copy)]
enum Read<'a> {
    Receipt(&'a ReceiptQuery),
    Reviews { intent_id: Option<u64> },
}

// Field order is the client's JSON.stringify order. The server-only reviewer
// and all unrelated metadata must stay out of the signed-in device's receipt.
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewMetadata {
    review: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    chat_origin: Option<ChatOrigin>,
    #[serde(skip_serializing)]
    reviewer: String,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatOrigin {
    session_key: String,
    message_id: String,
}

fn review_metadata(row: &Value) -> Option<ReviewMetadata> {
    if row["opType"] != "cycle_count_line" {
        return None;
    }
    let review: ReviewMetadata = serde_json::from_str(row["metadata"].as_str()?).ok()?;
    if review.review != "manager"
        || parse_stdb_identity_hex(&review.reviewer).as_deref() != Some(review.reviewer.as_str())
        || review.chat_origin.as_ref().is_some_and(|origin| {
            !stdb_client::valid_chat_key(&origin.session_key)
                || !matches!(core::parse_cursor(&origin.message_id), Ok(1..))
        })
    {
        return None;
    }
    Some(review)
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

fn require_read(access: &FieldAccessContext, read: Read<'_>) -> Result<(), ApiError> {
    let fields = match read {
        Read::Receipt(_) => RECEIPT_FIELDS,
        Read::Reviews { .. } => {
            if !permission_allowed(access, "stock_cycle_count", "write")
                || !permission_allowed(access, "stock_picking", "write")
            {
                return Err(ApiError::Forbidden(
                    "Warehouse review access is required".into(),
                ));
            }
            REVIEW_FIELDS
        }
    };
    if !has_resource_read_permission(Some(access), RESOURCE)
        || fields
            .iter()
            .any(|field| !has_resource_field_projection_permission(Some(access), RESOURCE, field))
    {
        return Err(ApiError::Forbidden(
            "Warehouse intent read access is required".into(),
        ));
    }
    Ok(())
}

async fn authorize(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    company: u64,
    read: Read<'_>,
) -> Result<TrustedOperationContext, ApiError> {
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    require_expected_account(headers, context.organization_id(), context.actor_identity())?;
    require_read(context.field_access(), read)?;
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

fn positive_id(row: &Value, column: &str) -> Option<u64> {
    row_u64(row, column, column)
        .ok()
        .flatten()
        .filter(|n| *n > 0)
}

fn assigned_review(
    row: &Value,
    org: u64,
    company: u64,
    actor: &str,
    intent_id: Option<u64>,
) -> Option<Value> {
    let id = positive_id(row, "id")?;
    let creator = identity_cell_to_hex(&row["createUid"])?;
    if positive_id(row, "organizationId")? != org
        || positive_id(row, "companyId")? != company
        || intent_id.is_some_and(|expected| id != expected)
        || !matches!(
            (row["status"].as_str(), intent_id),
            (Some("awaiting_approval"), _) | (Some("approved" | "applied" | "failed"), Some(_))
        )
        || creator == actor
        || parse_stdb_identity_hex(&creator).is_none()
        || review_metadata(row)?.reviewer != actor
    {
        return None;
    }
    Some(json!({
        "id": id.to_string(),
        "organizationId": org.to_string(),
        "companyId": company.to_string(),
        "warehouseId": positive_id(row, "warehouseId")?.to_string(),
        "createUid": creator,
        "payload": row["payload"].as_str()?,
        "status": row["status"],
    }))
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
    let id = |column| positive_id(row, column).ok_or_else(unverified);
    let review = review_metadata(row);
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
            (row["status"].as_str(), &review),
            (Some("pending"), None)
                | (Some("awaiting_approval" | "approved"), Some(_))
                | (Some("applied" | "failed"), _)
        )
        || review
            .as_ref()
            .is_some_and(|review| review.reviewer == actor)
        || !row["payload"].is_string()
        || !matches!(row.get("lastError"), Some(Value::String(_) | Value::Null))
    {
        // An ambiguous result must never look like permission to re-create a command.
        return Err(unverified());
    }
    let mut result = json!({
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
    });
    if let Some(review) = review {
        result["metadata"] = serde_json::to_string(&review)
            .map_err(ApiError::internal)?
            .into();
    }
    Ok(vec![result])
}

async fn lookup(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    company: u64,
    read: Read<'_>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let context = authorize(state, headers, cookies, company, read).await?;
    let org = context.organization_id();
    let actor = context.actor_identity();
    let can_read_metadata = |access: &FieldAccessContext| {
        has_resource_field_projection_permission(Some(access), RESOURCE, "metadata")
    };
    let metadata_allowed = can_read_metadata(context.field_access());
    let (columns, predicate, limit, bytes) = match read {
        Read::Receipt(query) => {
            let identity = identity_sql_literal(actor).map_err(ApiError::Internal)?;
            // Legacy receipts remain readable under field policies that omit metadata.
            let mut columns = RECEIPT_FIELDS.join(", ");
            if metadata_allowed {
                columns.push_str(", metadata");
            }
            (
                columns,
                format!(
                    "create_uid = {identity} AND idempotency_key = '{}'",
                    query.idempotency_key
                ),
                2,
                256 * 1024,
            )
        }
        Read::Reviews {
            intent_id: Some(id),
        } => (
            REVIEW_FIELDS.join(", "),
            format!("op_type = 'cycle_count_line' AND id = {id}"),
            2,
            256 * 1024,
        ),
        Read::Reviews { intent_id: None } => (
            REVIEW_FIELDS.join(", "),
            "op_type = 'cycle_count_line' AND status = 'awaiting_approval'".to_owned(),
            200,
            8 * 1024 * 1024,
        ),
    };
    let sql = format!(
        "SELECT {columns} FROM warehouse_sync_intent WHERE organization_id = {org} AND company_id = {company} AND {predicate} LIMIT {limit}"
    );
    let rows = context
        .client()
        .with_query_limits(limit, bytes)
        .map_err(ApiError::internal)?
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let current = authorize(state, headers, cookies, company, read).await?;
    context.require_current_placement(&state.organization_placements)?;
    if current.organization_id() != org
        || current.actor_identity() != actor
        || metadata_allowed != can_read_metadata(current.field_access())
    {
        return Err(ApiError::Conflict("Warehouse read scope changed".into()));
    }
    match read {
        Read::Receipt(query) => receipt(&rows, org, company, actor, query).map(Json),
        // Assignment lives inside optional JSON. Enforce it on the server
        // before selecting or returning any manager-visible fields.
        Read::Reviews { intent_id: Some(_) } if rows.len() > 1 => {
            Err(ApiError::Conflict("Ambiguous warehouse review".into()))
        }
        Read::Reviews { intent_id } => Ok(Json(
            rows.iter()
                .filter_map(|row| assigned_review(row, org, company, actor, intent_id))
                .take(MAX_REVIEWS)
                .collect(),
        )),
    }
}

pub(super) async fn get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReceiptQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    presented_api_token(&headers, &cookies)?;
    tokio::time::timeout(
        Duration::from_secs(10),
        lookup(
            &state,
            &headers,
            &cookies,
            query.validate()?,
            Read::Receipt(&query),
        ),
    )
    .await
    .map_err(|_| ApiError::Unavailable("Warehouse receipt read timed out".into()))?
}

pub(super) async fn reviews(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReviewsQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    presented_api_token(&headers, &cookies)?;
    let positive = |raw: &str| {
        core::parse_cursor(raw)
            .ok()
            .filter(|id| *id > 0)
            .ok_or_else(|| ApiError::BadRequest("Invalid warehouse review reference".into()))
    };
    let company = positive(&query.company_id)?;
    let intent_id = query.intent_id.as_deref().map(positive).transpose()?;
    tokio::time::timeout(
        Duration::from_secs(10),
        lookup(
            &state,
            &headers,
            &cookies,
            company,
            Read::Reviews { intent_id },
        ),
    )
    .await
    .map_err(|_| ApiError::Unavailable("Warehouse review read timed out".into()))?
}

#[derive(Clone, Copy)]
pub(super) enum ShellMode {
    Scope,
    Snapshot,
    Grant,
}

async fn execute_shell(
    state: &AppState,
    headers: &HeaderMap,
    cookies: &Cookies,
    query: &ReadQuery,
    mode: ShellMode,
) -> Result<Json<Value>, ApiError> {
    if query.cursor.is_some() {
        return Err(ApiError::BadRequest(
            "Warehouse shell does not accept a replay cursor".into(),
        ));
    }
    let requested_company = query
        .company_id
        .as_deref()
        .map(core::parse_cursor)
        .transpose()
        .map_err(feed_error)?;
    presented_api_token(headers, cookies)?;
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope =
        warehouse_shell::resolve_warehouse_shell_scope(state, &session, requested_company).await?;
    if matches!(mode, ShellMode::Scope) {
        if query.authorization_version.is_some() {
            return Err(ApiError::BadRequest(
                "Scope discovery accepts company selection only".into(),
            ));
        }
        return Ok(Json(json!({
            "resource": WAREHOUSE_SHELL_RESOURCE,
            "schemaHash": WAREHOUSE_SHELL_SCHEMA_HASH,
            "scope": scope,
        })));
    }
    if query.authorization_version.as_deref() != Some(scope.authorization_version.as_str()) {
        return Err(ApiError::Conflict(
            "Offline warehouse authorization changed; rediscover scope".into(),
        ));
    }
    let data = match mode {
        ShellMode::Snapshot => {
            warehouse_shell::load_warehouse_shell_snapshot(state, &scope).await?
        }
        ShellMode::Grant => Value::Null,
        ShellMode::Scope => {
            return Err(ApiError::Internal("unreachable shell scope branch".into()))
        }
    };
    let current_session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let current_scope =
        warehouse_shell::resolve_warehouse_shell_scope(state, &current_session, requested_company)
            .await?;
    if current_scope != scope {
        return Err(ApiError::Conflict(
            "Offline warehouse authorization changed during read".into(),
        ));
    }
    if matches!(mode, ShellMode::Grant) {
        let signer = state
            .config
            .offline_grants
            .as_ref()
            .ok_or_else(|| ApiError::NotFound("Offline grants are disabled".into()))?;
        let grant = signer
            .issue_for_resource(
                &current_scope,
                WAREHOUSE_SHELL_RESOURCE,
                WAREHOUSE_SHELL_SCHEMA_HASH,
            )
            .map_err(ApiError::internal)?;
        return Ok(Json(
            serde_json::to_value(grant).map_err(ApiError::internal)?,
        ));
    }
    Ok(Json(data))
}

async fn respond_shell(
    state: Arc<AppState>,
    headers: HeaderMap,
    cookies: Cookies,
    query: ReadQuery,
    mode: ShellMode,
) -> Response {
    let result = tokio::time::timeout(
        Duration::from_secs(10),
        execute_shell(&state, &headers, &cookies, &query, mode),
    )
    .await
    .unwrap_or_else(|_| {
        Err(ApiError::Unavailable(
            "Warehouse offline read timed out".into(),
        ))
    });
    result.into_response()
}

pub(super) async fn shell_scope(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReadQuery>,
) -> Response {
    respond_shell(state, headers, cookies, query, ShellMode::Scope).await
}

pub(super) async fn shell_snapshot(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReadQuery>,
) -> Response {
    respond_shell(state, headers, cookies, query, ShellMode::Snapshot).await
}

pub(super) async fn shell_grant(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<ReadQuery>,
) -> Response {
    respond_shell(state, headers, cookies, query, ShellMode::Grant).await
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
        let query = query();
        let read = Read::Receipt(&query);
        assert!(require_read(&access, read).is_err());
        access
            .role_permissions
            .push("warehouse_sync_intent:read".into());
        require_read(&access, read).unwrap();
        access
            .field_permissions
            .push(stdb_auth::FieldPermissionLike {
                id: None,
                role_id: Some(access.role_id),
                resource: RESOURCE.into(),
                action: "read".into(),
                allowed_fields: RECEIPT_FIELDS
                    .iter()
                    .filter(|&&key| key != "payload")
                    .map(|key| key.to_string())
                    .collect(),
                organization_id: Some(access.organization_id),
                subject_user_hex: None,
                subject_role_id: Some(access.role_id),
            });
        assert!(require_read(&access, read).is_err());
        let reviews = Read::Reviews { intent_id: Some(5) };
        access.role_permissions.extend([
            "stock_cycle_count:write".into(),
            "stock_picking:write".into(),
        ]);
        // The original device projection may omit review metadata. The
        // assigned queue cannot be filtered safely without that field.
        access.field_permissions[0]
            .allowed_fields
            .push("payload".into());
        require_read(&access, read).unwrap();
        assert!(require_read(&access, reviews).is_err());
        access.field_permissions[0]
            .allowed_fields
            .push("metadata".into());
        require_read(&access, reviews).unwrap();
        access.role_permissions.pop();
        assert!(require_read(&access, reviews).is_err());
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
    fn count_receipts_preserve_only_the_original_manager_request() {
        let mut count = row();
        count["opType"] = json!("cycle_count_line");
        let mut metadata = json!({
            "review": "manager", "reviewer": "cd".repeat(32), "private": "do not forward",
            "chatOrigin": {"messageId": "123", "sessionKey": "chat_1", "extra": "private"}
        });
        count["metadata"] = json!(metadata.to_string());
        for status in ["awaiting_approval", "approved", "applied", "failed"] {
            count["status"] = json!(status);
            let result = receipt(std::slice::from_ref(&count), 7, 9, ACTOR, &query()).unwrap();
            assert_eq!(result[0]["status"], status);
            assert_eq!(
                result[0]["metadata"],
                r#"{"review":"manager","chatOrigin":{"sessionKey":"chat_1","messageId":"123"}}"#
            );
        }
        metadata.as_object_mut().unwrap().remove("chatOrigin");
        count["metadata"] = json!(metadata.to_string());
        let result = receipt(&[count], 7, 9, ACTOR, &query()).unwrap();
        assert_eq!(result[0]["metadata"], r#"{"review":"manager"}"#);
    }

    #[test]
    fn reviews_never_cross_assignment_scope_or_status() {
        let mut count = row();
        let reviewer = "cd".repeat(32);
        count["opType"] = json!("cycle_count_line");
        count["status"] = json!("awaiting_approval");
        count["metadata"] = json!(json!({"review":"manager","reviewer":reviewer}).to_string());
        assert!(assigned_review(&count, 7, 9, &reviewer, None).is_some());
        assert!(assigned_review(&count, 7, 9, ACTOR, None).is_none());
        assert!(assigned_review(&count, 7, 9, &reviewer, Some(1)).is_none());
        for status in ["approved", "failed", "applied"] {
            let mut decided = count.clone();
            decided["status"] = json!(status);
            assert!(assigned_review(&decided, 7, 9, &reviewer, None).is_none());
            assert!(assigned_review(&decided, 7, 9, ACTOR, Some(u64::MAX)).is_none());
            assert!(assigned_review(&decided, 7, 9, &reviewer, Some(u64::MAX)).is_some());
        }
        let invalid_origin = json!({
            "review": "manager", "reviewer": reviewer, "chatOrigin": {"sessionKey": "x", "messageId": "01"}
        });
        for (field, invalid) in [
            ("organizationId", json!(8)),
            ("companyId", json!(8)),
            ("warehouseId", json!(0)),
            ("createUid", json!(reviewer)),
            ("createUid", json!("bad")),
            ("status", json!("approved")),
            ("status", json!("pending")),
            ("opType", json!("barcode_scan")),
            ("metadata", json!("private")),
            ("metadata", json!(invalid_origin.to_string())),
        ] {
            let mut other = count.clone();
            other[field] = invalid;
            assert!(
                assigned_review(&other, 7, 9, &reviewer, None).is_none(),
                "{field}"
            );
        }
        count["metadata"] = Value::Null;
        assert!(receipt(&[count], 7, 9, ACTOR, &query()).is_err());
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
