//! Internal reviewed-plan authorization, live snapshot, dispatch, and reconciliation routes.
//!
//! Mounted under `/v1` in `domain_router`. Every route requires:
//! 1. Constant-time SHA-256 verification of `x-lumiere-gateway-secret` against
//!    `LUMIERE_AI_GATEWAY_INTERNAL_SECRET` (fail closed when unconfigured).
//! 2. Session resolution from `Authorization: Bearer <token>` + `x-lumiere-stdb-identity`
//!    + `x-lumiere-organization-id` using `resolve_api_session`,
//!    `TrustedOperationContext`, active placement verification, and
//!    `resolve_membership_company_id`.

use std::{collections::BTreeMap, sync::Arc};

use axum::{
    extract::State,
    http::{header::AUTHORIZATION, HeaderMap},
    middleware,
    routing::post,
    Json, Router,
};
use chrono::{NaiveDate, Utc};
use lumiere_auth_context::ORGANIZATION_HEADER;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use stdb_auth::FieldAccessContext;
use stdb_client::ReducerContract;

use crate::{
    commands::{
        authorize_reducer_company_scope, execute_reducer_call, named_command_args,
        session_reducer_contract, validate_reducer_scope,
    },
    error::ApiError,
    query_exec::{resolve_membership_company_id, row_u64},
    sats::{sats_option, to_unit_enum},
    session::{parse_stdb_identity_hex, resolve_api_session, ApiSession},
    state::AppState,
    trusted_context::TrustedOperationContext,
};

const GATEWAY_SECRET_HEADER: &str = "x-lumiere-gateway-secret";
const GATEWAY_SECRET_ENV: &str = "LUMIERE_AI_GATEWAY_INTERNAL_SECRET";
const STDB_IDENTITY_HEADER: &str = "x-lumiere-stdb-identity";
const LEGACY_IDENTITY_HEADER: &str = "x-stdb-identity";

const UPDATE_DOCUMENT_ALLOWED_FIELDS: &[&str] = &[
    "documentId",
    "resModel",
    "resId",
    "partnerId",
    "folderId",
    "metadata",
];

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/internal/harness/plans/permissions/check",
            post(post_permissions_check),
        )
        .route("/internal/harness/plans/snapshot", post(post_snapshot))
        .route("/internal/harness/plans/dispatch", post(post_dispatch))
        .route("/internal/harness/plans/reconcile", post(post_reconcile))
        .route_layer(middleware::from_fn(crate::middleware::no_store))
}

// ── Wire types ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RequiredPermissionWire {
    resource: String,
    action: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PermissionsCheckRequest {
    company_id: u64,
    #[serde(default)]
    required: Vec<RequiredPermissionWire>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PermissionsCheckResponse {
    allowed: bool,
    company_authorized: bool,
    granted: Vec<RequiredPermissionWire>,
    missing: Vec<RequiredPermissionWire>,
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AffectedRecordRef {
    entity_type: String,
    record_id: u64,
    #[allow(dead_code)]
    label: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SnapshotRequest {
    company_id: u64,
    #[serde(default)]
    affected_records: Vec<AffectedRecordRef>,
    #[serde(default)]
    budget_key: Option<String>,
    #[serde(default)]
    quoted_amount_minor: Option<i64>,
    #[serde(default)]
    quoted_currency: Option<String>,
    #[serde(default)]
    price_snapshot_versions: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotResponse {
    record_versions: BTreeMap<String, String>,
    quoted_amount_minor: Option<i64>,
    quoted_currency: Option<String>,
    price_snapshot_versions: Vec<String>,
    budget_committed_minor: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PlanDispatchRequest {
    company_id: u64,
    plan_id: String,
    step_id: String,
    request_key: String,
    native_command: String,
    #[serde(default)]
    command_params: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthoritativeRecordLinkWire {
    module: String,
    entity_type: String,
    record_id: u64,
    company_id: u64,
    label: String,
    href: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct StepReceiptWire {
    request_key: String,
    organization_id: u64,
    company_id: u64,
    plan_id: String,
    step_id: String,
    native_command: String,
    payload_hash: String,
    outcome: &'static str,
    record_links: Vec<AuthoritativeRecordLinkWire>,
    recorded_at_micros: i64,
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum DispatchResponse {
    Verified { receipt: StepReceiptWire },
    Denied { reason: String },
    Uncertain { reason: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReconcileResponse {
    found: bool,
    receipt: Option<StepReceiptWire>,
}

// ── Gateway & session authentication ─────────────────────────────────────────

fn verify_gateway_secret(expected: Option<&str>, provided: Option<&str>) -> Result<(), ApiError> {
    let expected = expected
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ApiError::Unavailable("internal reviewed plan gateway secret is not configured".into())
        })?;
    let provided = provided
        .filter(|value| !value.is_empty())
        .ok_or(ApiError::Unauthorized)?;
    let expected_digest = Sha256::digest(expected.as_bytes());
    let provided_digest = Sha256::digest(provided.as_bytes());
    let diff = expected_digest
        .iter()
        .zip(provided_digest.iter())
        .fold(0u8, |acc, (lhs, rhs)| acc | std::hint::black_box(lhs ^ rhs));
    if std::hint::black_box(diff) != 0 {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

fn require_gateway_secret(headers: &HeaderMap) -> Result<(), ApiError> {
    let expected = std::env::var(GATEWAY_SECRET_ENV).ok();
    let provided = headers
        .get(GATEWAY_SECRET_HEADER)
        .and_then(|value| value.to_str().ok());
    verify_gateway_secret(expected.as_deref(), provided)
}

fn single_header_str<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>, ApiError> {
    let mut values = headers.get_all(name).iter();
    let Some(first) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(ApiError::Unprocessable(format!(
            "duplicate {name} header is not permitted"
        )));
    }
    let text = first
        .to_str()
        .ok()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::Unprocessable(format!("invalid {name} header")))?;
    Ok(Some(text))
}

fn parse_expected_organization_header(headers: &HeaderMap) -> Result<u64, ApiError> {
    let raw = single_header_str(headers, ORGANIZATION_HEADER)?
        .ok_or_else(|| ApiError::BadRequest(format!("{ORGANIZATION_HEADER} header is required")))?;
    if !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ApiError::Unprocessable(format!(
            "{ORGANIZATION_HEADER} must contain one positive organization ID"
        )));
    }
    raw.parse::<u64>().ok().filter(|id| *id > 0).ok_or_else(|| {
        ApiError::Unprocessable(format!(
            "{ORGANIZATION_HEADER} must contain one positive organization ID"
        ))
    })
}

fn parse_identity_hint(headers: &HeaderMap) -> Result<String, ApiError> {
    let raw = match single_header_str(headers, STDB_IDENTITY_HEADER)? {
        Some(value) => value,
        None => single_header_str(headers, LEGACY_IDENTITY_HEADER)?.ok_or_else(|| {
            ApiError::BadRequest(format!("{STDB_IDENTITY_HEADER} header is required"))
        })?,
    };
    parse_stdb_identity_hex(raw)
        .ok_or_else(|| ApiError::Unprocessable(format!("invalid {STDB_IDENTITY_HEADER} header")))
}

struct ResolvedActor {
    session: ApiSession,
    context: TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
}

async fn resolve_actor(
    state: &AppState,
    headers: &HeaderMap,
    requested_company_id: u64,
) -> Result<ResolvedActor, ApiError> {
    require_gateway_secret(headers)?;
    if requested_company_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId must be greater than zero".into(),
        ));
    }
    let auth = single_header_str(headers, AUTHORIZATION.as_str())?
        .filter(|value| value.starts_with("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    let expected_org_id = parse_expected_organization_header(headers)?;
    let identity_hint = parse_identity_hint(headers)?;

    let session = resolve_api_session(state, Some(auth), None, Some(&identity_hint))
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    context.require_current_placement(&state.organization_placements)?;

    if context.organization_id() != expected_org_id {
        return Err(ApiError::Forbidden(
            "requested organization does not match the authenticated session".into(),
        ));
    }
    if context.actor_identity() != identity_hint {
        return Err(ApiError::Forbidden(
            "requested actor identity does not match the authenticated session".into(),
        ));
    }

    let company_id = resolve_membership_company_id(
        context.client(),
        context.organization_id(),
        context.actor_identity(),
        Some(requested_company_id),
        "harness plan company scope mismatch",
    )
    .await?;

    let organization_id = context.organization_id();
    Ok(ResolvedActor {
        session,
        context,
        organization_id,
        company_id,
    })
}

// ── Permission evaluation ────────────────────────────────────────────────────

fn evaluate_required_permission(access: &FieldAccessContext, resource: &str, action: &str) -> bool {
    let resource = resource.trim();
    let action = action.trim();
    if resource.is_empty() || action.is_empty() {
        return false;
    }
    if access.is_superuser {
        return true;
    }
    if stdb_auth::permission_allowed(access, resource, action) {
        return true;
    }
    // Support bare wildcard `*` in role_permissions while preserving explicit
    // deny precedence inside `stdb_auth::permission_allowed`.
    if access
        .role_permissions
        .iter()
        .any(|permission| permission.trim() == "*")
    {
        let mut normalized = access.clone();
        normalized.role_permissions.push("*:*".to_string());
        return stdb_auth::permission_allowed(&normalized, resource, action);
    }
    false
}

fn check_permission_set(
    access: &FieldAccessContext,
    required: &[RequiredPermissionWire],
) -> PermissionsCheckResponse {
    let mut granted = Vec::with_capacity(required.len());
    let mut missing = Vec::new();
    for item in required {
        if evaluate_required_permission(access, &item.resource, &item.action) {
            granted.push(item.clone());
        } else {
            missing.push(item.clone());
        }
    }
    let allowed = missing.is_empty();
    let reason = if allowed {
        None
    } else {
        let missing_keys: Vec<String> = missing
            .iter()
            .map(|item| format!("{}:{}", item.resource, item.action))
            .collect();
        Some(format!(
            "missing required permissions: {}",
            missing_keys.join(", ")
        ))
    };
    PermissionsCheckResponse {
        allowed,
        company_authorized: true,
        granted,
        missing,
        reason,
    }
}

async fn post_permissions_check(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<PermissionsCheckRequest>,
) -> Result<Json<PermissionsCheckResponse>, ApiError> {
    let actor = resolve_actor(&state, &headers, req.company_id).await?;
    let response = check_permission_set(actor.context.field_access(), &req.required);
    Ok(Json(response))
}

// ── Snapshot endpoint ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SnapshotTableSpec {
    table: &'static str,
    direct_company_column: bool,
}

fn snapshot_table_for_entity(entity_type: &str) -> Option<SnapshotTableSpec> {
    match entity_type {
        "account_move" | "vendor_bill" => Some(SnapshotTableSpec {
            table: "account_move",
            direct_company_column: true,
        }),
        "purchase_order" => Some(SnapshotTableSpec {
            table: "purchase_order",
            direct_company_column: true,
        }),
        "sale_order" => Some(SnapshotTableSpec {
            table: "sale_order",
            direct_company_column: true,
        }),
        "hr_expense_sheet" | "expense_sheet" => Some(SnapshotTableSpec {
            table: "expense_sheet",
            direct_company_column: true,
        }),
        "hr_expense" => Some(SnapshotTableSpec {
            table: "hr_expense",
            direct_company_column: true,
        }),
        "stock_quant" => Some(SnapshotTableSpec {
            table: "stock_quant",
            direct_company_column: true,
        }),
        "document" => Some(SnapshotTableSpec {
            table: "document",
            direct_company_column: false,
        }),
        _ => None,
    }
}

fn first_field<'a>(row: &'a Value, keys: &[&str]) -> Value {
    for key in keys {
        if let Some(value) = row.get(*key) {
            return value.clone();
        }
    }
    Value::Null
}

fn fingerprint_record_row(entity_type: &str, row: &Value) -> String {
    let material = json!({
        "entity_type": entity_type,
        "id": first_field(row, &["id"]),
        "state": first_field(row, &["state", "status"]),
        "write_date": first_field(row, &["writeDate", "write_date", "updatedAt", "updated_at"]),
        "amount_total": first_field(row, &["amountTotal", "amount_total", "totalAmount", "total_amount"]),
        "quantity": first_field(row, &["quantity", "reservedQuantity", "reserved_quantity"]),
        "current_version_id": first_field(row, &["currentVersionId", "current_version_id"]),
        "checksum": first_field(row, &["checksum"]),
        "res_model": first_field(row, &["resModel", "res_model"]),
        "res_id": first_field(row, &["resId", "res_id"]),
        "is_deleted": first_field(row, &["isDeleted", "is_deleted"]),
    });
    let bytes = serde_json::to_vec(&material).unwrap_or_default();
    format!("sha256:{:x}", Sha256::digest(&bytes))
}

async fn post_snapshot(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SnapshotRequest>,
) -> Result<Json<SnapshotResponse>, ApiError> {
    let actor = resolve_actor(&state, &headers, req.company_id).await?;
    let mut record_versions = BTreeMap::new();

    for record in &req.affected_records {
        if record.record_id == 0 {
            continue;
        }
        let Some(spec) = snapshot_table_for_entity(&record.entity_type) else {
            continue;
        };
        let key = format!("{}:{}", record.entity_type, record.record_id);
        let sql = if spec.direct_company_column {
            format!(
                "SELECT * FROM {} WHERE organization_id = {} AND company_id = {} AND id = {} LIMIT 2",
                spec.table, actor.organization_id, actor.company_id, record.record_id
            )
        } else {
            format!(
                "SELECT * FROM {} WHERE organization_id = {} AND id = {} LIMIT 2",
                spec.table, actor.organization_id, record.record_id
            )
        };
        let rows = actor
            .context
            .client()
            .query_sql_sats(&sql)
            .await
            .map_err(ApiError::unavailable)?;
        let matched = rows.into_iter().find(|row| {
            spec.direct_company_column
                || row_u64(row, "companyId", "company_id").ok().flatten() == Some(actor.company_id)
        });
        match matched {
            Some(row) => {
                record_versions.insert(key, fingerprint_record_row(&record.entity_type, &row));
            }
            None => {
                record_versions.insert(key, "missing".to_string());
            }
        }
    }

    let _budget_key = req.budget_key.as_deref();
    Ok(Json(SnapshotResponse {
        record_versions,
        quoted_amount_minor: req.quoted_amount_minor,
        quoted_currency: req.quoted_currency,
        price_snapshot_versions: req.price_snapshot_versions,
        budget_committed_minor: None,
    }))
}

// ── Command registry & idempotency keys ──────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlanCommand {
    ReadCashReviewSnapshot,
    CreateManualInvoice,
    CreateExpenseWithReceipt,
    UpdateDocument,
    ConfirmSalesOrder,
    ConfirmPurchaseOrder,
    CreateInvoiceFromSaleOrder,
    ApproveExpenseSheet,
    PostExpenseSheet,
    PostAccountMove,
    ValidateStockPicking,
    ApplyInventoryAdjustment,
}

impl PlanCommand {
    fn parse(native_command: &str) -> Option<Self> {
        match native_command {
            "read_cash_review_snapshot" => Some(Self::ReadCashReviewSnapshot),
            "create_manual_invoice" => Some(Self::CreateManualInvoice),
            "create_expense_with_receipt" => Some(Self::CreateExpenseWithReceipt),
            "update_document" => Some(Self::UpdateDocument),
            "confirm_sales_order" => Some(Self::ConfirmSalesOrder),
            "confirm_purchase_order" => Some(Self::ConfirmPurchaseOrder),
            "create_invoice_from_sale_order" => Some(Self::CreateInvoiceFromSaleOrder),
            "approve_expense_sheet" => Some(Self::ApproveExpenseSheet),
            "post_expense_sheet" => Some(Self::PostExpenseSheet),
            "post_account_move" => Some(Self::PostAccountMove),
            "validate_stock_picking" => Some(Self::ValidateStockPicking),
            "apply_inventory_adjustment" => Some(Self::ApplyInventoryAdjustment),
            _ => None,
        }
    }
}

fn short_sha256_hex(input: &str, hex_chars: usize) -> String {
    let digest = format!("{:x}", Sha256::digest(input.as_bytes()));
    digest[..hex_chars.min(digest.len())].to_string()
}

fn manual_invoice_idempotency_key(request_key: &str) -> String {
    format!("rp:{}", short_sha256_hex(request_key, 32))
}

fn expense_receipt_client_request_id(request_key: &str) -> String {
    format!("rp-rcpt:{}", short_sha256_hex(request_key, 32))
}

fn expense_client_request_id(request_key: &str) -> String {
    format!("rp-exp:{}", short_sha256_hex(request_key, 32))
}

fn payload_sha256(value: &Value) -> String {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    format!("{:x}", Sha256::digest(&bytes))
}

fn make_receipt(
    req: &PlanDispatchRequest,
    organization_id: u64,
    company_id: u64,
    record_links: Vec<AuthoritativeRecordLinkWire>,
    message: impl Into<String>,
) -> StepReceiptWire {
    StepReceiptWire {
        request_key: req.request_key.clone(),
        organization_id,
        company_id,
        plan_id: req.plan_id.clone(),
        step_id: req.step_id.clone(),
        native_command: req.native_command.clone(),
        payload_hash: payload_sha256(&req.command_params),
        outcome: "verified",
        record_links,
        recorded_at_micros: Utc::now().timestamp_micros(),
        message: message.into(),
    }
}

fn classify_reducer_error(error: ApiError, invoked_reducer: bool) -> DispatchResponse {
    match error {
        ApiError::Forbidden(reason)
        | ApiError::BadRequest(reason)
        | ApiError::Unprocessable(reason)
        | ApiError::Conflict(reason)
        | ApiError::NotFound(reason) => DispatchResponse::Denied { reason },
        ApiError::Unauthorized => DispatchResponse::Denied {
            reason: "session is unauthorized".into(),
        },
        other if invoked_reducer => {
            tracing::warn!(error = %other, "reviewed plan reducer dispatch outcome uncertain");
            DispatchResponse::Uncertain {
                reason: "downstream reducer outcome is uncertain; reconcile before retrying".into(),
            }
        }
        other => DispatchResponse::Denied {
            reason: other.to_string(),
        },
    }
}

// ── SATS normalization helpers ───────────────────────────────────────────────

fn normalize_sats_option_value(value: Option<&Value>) -> Value {
    match value {
        None | Some(Value::Null) => sats_option::<Value>(None),
        Some(Value::Object(map))
            if map.len() == 1 && (map.contains_key("some") || map.contains_key("none")) =>
        {
            Value::Object(map.clone())
        }
        Some(other) => sats_option(Some(other)),
    }
}

fn normalize_sats_unit_enum(value: &Value) -> Result<Value, ApiError> {
    match value {
        Value::Object(map) if map.len() == 1 => Ok(Value::Object(map.clone())),
        Value::String(_) => to_unit_enum(value),
        _ => Err(ApiError::Unprocessable(
            "expected enum variant string or SATS unit enum object".into(),
        )),
    }
}

fn normalize_sats_timestamp(value: &Value) -> Result<Value, ApiError> {
    match value {
        Value::Object(map) if map.contains_key("__timestamp_micros_since_unix_epoch__") => {
            Ok(Value::Object(map.clone()))
        }
        Value::Number(num) => {
            let micros = num
                .as_i64()
                .ok_or_else(|| ApiError::Unprocessable("invalid timestamp integer".into()))?;
            Ok(json!({ "__timestamp_micros_since_unix_epoch__": micros }))
        }
        Value::String(text) => {
            let trimmed = text.trim();
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                return Ok(json!({
                    "__timestamp_micros_since_unix_epoch__": dt.timestamp_micros()
                }));
            }
            if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                let dt = date
                    .and_hms_opt(0, 0, 0)
                    .ok_or_else(|| ApiError::Unprocessable("invalid calendar date".into()))?;
                return Ok(json!({
                    "__timestamp_micros_since_unix_epoch__": dt.and_utc().timestamp_micros()
                }));
            }
            if let Ok(micros) = trimmed.parse::<i64>() {
                return Ok(json!({ "__timestamp_micros_since_unix_epoch__": micros }));
            }
            Err(ApiError::Unprocessable(
                "timestamp must be RFC3339, YYYY-MM-DD, or unix microseconds".into(),
            ))
        }
        _ => Err(ApiError::Unprocessable("invalid timestamp value".into())),
    }
}

fn normalize_optional_sats_timestamp(value: Option<&Value>) -> Result<Value, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(sats_option::<Value>(None)),
        Some(Value::Object(map)) if map.len() == 1 && map.contains_key("none") => {
            Ok(Value::Object(map.clone()))
        }
        Some(Value::Object(map)) if map.len() == 1 && map.contains_key("some") => {
            let inner = map
                .get("some")
                .ok_or_else(|| ApiError::Unprocessable("missing some payload".into()))?;
            Ok(sats_option(Some(normalize_sats_timestamp(inner)?)))
        }
        Some(other) => Ok(sats_option(Some(normalize_sats_timestamp(other)?))),
    }
}

fn pick_field<'a>(obj: &'a Map<String, Value>, camel: &str, snake: &str) -> Option<&'a Value> {
    obj.get(camel).or_else(|| obj.get(snake))
}

fn pick_u64(obj: &Map<String, Value>, camel: &str, snake: &str) -> Option<u64> {
    pick_field(obj, camel, snake).and_then(|value| {
        value
            .as_u64()
            .or_else(|| value.as_str().and_then(|text| text.parse::<u64>().ok()))
    })
}

fn pick_f64(obj: &Map<String, Value>, camel: &str, snake: &str) -> Option<f64> {
    pick_field(obj, camel, snake).and_then(|value| {
        value
            .as_f64()
            .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
    })
}

fn pick_string(obj: &Map<String, Value>, camel: &str, snake: &str) -> Option<String> {
    pick_field(obj, camel, snake)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn extract_sats_text<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    let value = row.get(camel).or_else(|| row.get(snake))?;
    match value {
        Value::String(text) => Some(text.as_str()),
        Value::Object(map) if map.len() == 1 => match map.get("some")? {
            Value::String(text) => Some(text.as_str()),
            Value::Array(items) if items.len() == 1 => items[0].as_str(),
            _ => None,
        },
        _ => None,
    }
}

fn extract_enum_variant<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    let value = row.get(camel).or_else(|| row.get(snake))?;
    match value {
        Value::String(tag) => Some(tag.as_str()),
        Value::Object(map) if map.len() == 1 => map.keys().next().map(String::as_str),
        _ => None,
    }
}

// ── Trusted reducer execution helper ─────────────────────────────────────────

async fn invoke_session_reducer(
    state: &AppState,
    actor: &ResolvedActor,
    contract: &'static ReducerContract,
    named_body: Value,
) -> Result<(), (ApiError, bool)> {
    let context = TrustedOperationContext::for_session_operation(
        state,
        &actor.session,
        contract.contract_operation_id,
    )
    .map_err(|err| (err, false))?;
    let args = named_command_args(contract, named_body, actor.organization_id)
        .map_err(|err| (err, false))?;
    let company_scope = validate_reducer_scope(contract, &args, actor.organization_id)
        .map_err(|err| (err, false))?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope)
        .await
        .map_err(|err| (err, false))?;
    let context = context
        .with_company_scope(company_scope)
        .map_err(|err| (err, false))?;
    context
        .require_current_placement(&state.organization_placements)
        .map_err(|err| (err, false))?;
    execute_reducer_call(&context, contract, args)
        .await
        .map(|_| ())
        .map_err(|err| (err, true))
}

// ── Adapter 1: create_manual_invoice ─────────────────────────────────────────

fn build_manual_invoice_body(
    command_params: &Value,
    company_id: u64,
    idempotency_key: &str,
) -> Result<Value, ApiError> {
    let root = command_params.as_object().ok_or_else(|| {
        ApiError::Unprocessable("create_manual_invoice params must be an object".into())
    })?;
    let source = root
        .get("params")
        .and_then(Value::as_object)
        .unwrap_or(root);

    let journal_id = pick_u64(source, "journalId", "journal_id")
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("journalId is required".into()))?;
    let move_type_raw = pick_field(source, "moveType", "move_type")
        .ok_or_else(|| ApiError::Unprocessable("moveType is required".into()))?;
    let move_type = normalize_sats_unit_enum(move_type_raw)?;
    let currency_id = pick_u64(source, "currencyId", "currency_id")
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("currencyId is required".into()))?;
    let partner_id = pick_u64(source, "partnerId", "partner_id")
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("partnerId is required".into()))?;
    let counterpart_account_id = pick_u64(source, "counterpartAccountId", "counterpart_account_id")
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("counterpartAccountId is required".into()))?;
    let date_raw = pick_field(source, "date", "date")
        .ok_or_else(|| ApiError::Unprocessable("date is required".into()))?;
    let invoice_date_raw = pick_field(source, "invoiceDate", "invoice_date").unwrap_or(date_raw);
    let date = normalize_sats_timestamp(date_raw)?;
    let invoice_date = normalize_sats_timestamp(invoice_date_raw)?;
    let invoice_date_due = normalize_optional_sats_timestamp(pick_field(
        source,
        "invoiceDateDue",
        "invoice_date_due",
    ))?;
    let ref_val = normalize_sats_option_value(
        source
            .get("ref")
            .or_else(|| source.get("ref_"))
            .or_else(|| source.get("reference")),
    );
    let raw_lines = pick_field(source, "lines", "lines")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .ok_or_else(|| ApiError::Unprocessable("at least one invoice line is required".into()))?;
    let mut lines = Vec::with_capacity(raw_lines.len());
    for (idx, line) in raw_lines.iter().enumerate() {
        let line_obj = line.as_object().ok_or_else(|| {
            ApiError::Unprocessable(format!("invoice line {} must be a JSON object", idx + 1))
        })?;
        let account_id = pick_u64(line_obj, "accountId", "account_id")
            .filter(|id| *id > 0)
            .ok_or_else(|| {
                ApiError::Unprocessable(format!("invoice line {} requires accountId", idx + 1))
            })?;
        let name = pick_string(line_obj, "name", "name")
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ApiError::Unprocessable(format!("invoice line {} requires name", idx + 1))
            })?;
        let quantity = pick_f64(line_obj, "quantity", "quantity")
            .filter(|v| v.is_finite() && *v > 0.0)
            .ok_or_else(|| {
                ApiError::Unprocessable(format!(
                    "invoice line {} requires positive quantity",
                    idx + 1
                ))
            })?;
        let price_unit = pick_f64(line_obj, "priceUnit", "price_unit")
            .filter(|v| v.is_finite() && *v >= 0.0)
            .ok_or_else(|| {
                ApiError::Unprocessable(format!(
                    "invoice line {} requires non-negative priceUnit",
                    idx + 1
                ))
            })?;
        let discount = pick_f64(line_obj, "discount", "discount").unwrap_or(0.0);
        if !discount.is_finite() || !(0.0..=100.0).contains(&discount) {
            return Err(ApiError::Unprocessable(format!(
                "invoice line {} discount must be between 0 and 100",
                idx + 1
            )));
        }
        let tax_ids = pick_field(line_obj, "taxIds", "tax_ids")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        lines.push(json!({
            "account_id": account_id,
            "name": name,
            "quantity": quantity,
            "price_unit": price_unit,
            "discount": discount,
            "tax_ids": tax_ids,
        }));
    }
    let metadata_val = normalize_sats_option_value(pick_field(source, "metadata", "metadata"));

    Ok(json!({
        "params": {
            "idempotency_key": idempotency_key,
            "company_id": company_id,
            "journal_id": journal_id,
            "move_type": move_type,
            "currency_id": currency_id,
            "partner_id": partner_id,
            "counterpart_account_id": counterpart_account_id,
            "date": date,
            "invoice_date": invoice_date,
            "invoice_date_due": invoice_date_due,
            "ref_": ref_val,
            "lines": lines,
            "metadata": metadata_val,
        }
    }))
}

async fn find_manual_invoice_by_key(
    actor: &ResolvedActor,
    idempotency_key: &str,
) -> Result<Option<AuthoritativeRecordLinkWire>, ApiError> {
    let rows = actor
        .context
        .client()
        .query_sql_sats(&format!(
            "SELECT id, company_id, name, move_type, metadata FROM account_move \
             WHERE organization_id = {} AND company_id = {}",
            actor.organization_id, actor.company_id
        ))
        .await
        .map_err(ApiError::unavailable)?;

    let mut matches = Vec::new();
    for row in &rows {
        let Some(metadata_raw) = extract_sats_text(row, "metadata", "metadata") else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(metadata_raw) else {
            continue;
        };
        if parsed.get("manualInvoiceRequestId").and_then(Value::as_str) == Some(idempotency_key) {
            matches.push(row);
        }
    }
    if matches.is_empty() {
        return Ok(None);
    }
    if matches.len() > 1 {
        return Err(ApiError::Conflict(
            "multiple account moves matched manualInvoiceRequestId".into(),
        ));
    }
    let row = matches[0];
    let move_id = row_u64(row, "id", "id")
        .ok()
        .flatten()
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Internal("account_move row missing numeric id".into()))?;
    let move_type = extract_enum_variant(row, "moveType", "move_type").unwrap_or("OutInvoice");
    let is_bill = matches!(move_type, "InInvoice" | "InRefund");
    let href = if is_bill {
        format!("/accounting?tab=bills&recordId={move_id}")
    } else {
        format!("/accounting?tab=invoices&recordId={move_id}")
    };
    let label = extract_sats_text(row, "name", "name")
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if is_bill {
                format!("Vendor bill #{move_id}")
            } else {
                format!("Invoice #{move_id}")
            }
        });
    Ok(Some(AuthoritativeRecordLinkWire {
        module: "accounting".to_string(),
        entity_type: "account_move".to_string(),
        record_id: move_id,
        company_id: actor.company_id,
        label,
        href,
    }))
}

async fn dispatch_create_manual_invoice(
    state: &AppState,
    actor: &ResolvedActor,
    req: &PlanDispatchRequest,
) -> DispatchResponse {
    let contract = match session_reducer_contract("create_manual_invoice") {
        Ok(contract) => contract,
        Err(err) => return classify_reducer_error(err, false),
    };
    let idempotency_key = manual_invoice_idempotency_key(&req.request_key);
    let named_body =
        match build_manual_invoice_body(&req.command_params, actor.company_id, &idempotency_key) {
            Ok(body) => body,
            Err(err) => return classify_reducer_error(err, false),
        };
    if let Err((err, invoked)) = invoke_session_reducer(state, actor, contract, named_body).await {
        return classify_reducer_error(err, invoked);
    }
    match find_manual_invoice_by_key(actor, &idempotency_key).await {
        Ok(Some(link)) => DispatchResponse::Verified {
            receipt: make_receipt(
                req,
                actor.organization_id,
                actor.company_id,
                vec![link],
                "verified manual invoice creation",
            ),
        },
        Ok(None) => DispatchResponse::Uncertain {
            reason: "manual invoice readback not found after reducer invocation; reconcile before retrying".into(),
        },
        Err(err) => DispatchResponse::Uncertain {
            reason: format!("manual invoice readback uncertain: {err}"),
        },
    }
}

// ── Adapter 2: create_expense_with_receipt ───────────────────────────────────

fn build_expense_receipt_body(
    command_params: &Value,
    company_id: u64,
    receipt_request_id: &str,
) -> Result<Value, ApiError> {
    let root = command_params.as_object().ok_or_else(|| {
        ApiError::Unprocessable("create_expense_with_receipt params must be an object".into())
    })?;
    let receipt = root
        .get("receipt")
        .and_then(Value::as_object)
        .unwrap_or(root);
    let expense = root
        .get("expense")
        .and_then(Value::as_object)
        .unwrap_or(root);

    let employee_id = pick_u64(receipt, "employeeId", "employee_id")
        .or_else(|| pick_u64(expense, "employeeId", "employee_id"))
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("employeeId is required".into()))?;
    let storage_key = pick_string(receipt, "storageKey", "storage_key")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::Unprocessable("receipt storageKey is required".into()))?;

    Ok(json!({
        "params": {
            "company_id": sats_option(Some(company_id)),
            "employee_id": employee_id,
            "file_name": normalize_sats_option_value(pick_field(receipt, "fileName", "file_name")),
            "mime_type": normalize_sats_option_value(pick_field(receipt, "mimeType", "mime_type")),
            "storage_key": storage_key,
            "content_hash": normalize_sats_option_value(pick_field(receipt, "contentHash", "content_hash")),
            "client_request_id": sats_option(Some(receipt_request_id)),
        }
    }))
}

fn build_expense_body(
    command_params: &Value,
    company_id: u64,
    receipt_id: u64,
    expense_request_id: &str,
) -> Result<Value, ApiError> {
    let root = command_params.as_object().ok_or_else(|| {
        ApiError::Unprocessable("create_expense_with_receipt params must be an object".into())
    })?;
    let expense = root
        .get("expense")
        .and_then(Value::as_object)
        .unwrap_or(root);

    let employee_id = pick_u64(expense, "employeeId", "employee_id")
        .or_else(|| pick_u64(root, "employeeId", "employee_id"))
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("employeeId is required".into()))?;
    let name = pick_string(expense, "name", "name")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::Unprocessable("expense name is required".into()))?;
    let date_raw = pick_field(expense, "date", "date")
        .ok_or_else(|| ApiError::Unprocessable("expense date is required".into()))?;
    let date = normalize_sats_timestamp(date_raw)?;
    let unit_amount = pick_f64(expense, "unitAmount", "unit_amount")
        .filter(|value| value.is_finite() && *value > 0.0)
        .ok_or_else(|| ApiError::Unprocessable("expense unitAmount must be positive".into()))?;
    let quantity = pick_f64(expense, "quantity", "quantity").unwrap_or(1.0);
    if !quantity.is_finite() || quantity <= 0.0 {
        return Err(ApiError::Unprocessable(
            "expense quantity must be positive".into(),
        ));
    }
    let currency_id = pick_u64(expense, "currencyId", "currency_id")
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Unprocessable("expense currencyId is required".into()))?;
    let tax_ids = pick_field(expense, "taxIds", "tax_ids")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let line_kind = match pick_field(expense, "lineKind", "line_kind") {
        Some(value) => normalize_sats_unit_enum(value)?,
        None => to_unit_enum(&json!("Standard"))?,
    };
    let payment_mode = match pick_field(expense, "paymentMode", "payment_mode") {
        Some(value) => normalize_sats_unit_enum(value)?,
        None => to_unit_enum(&json!("OwnAccount"))?,
    };

    Ok(json!({
        "params": {
            "company_id": sats_option(Some(company_id)),
            "employee_id": employee_id,
            "name": name,
            "date": date,
            "unit_amount": unit_amount,
            "quantity": quantity,
            "currency_id": currency_id,
            "product_id": normalize_sats_option_value(pick_field(expense, "productId", "product_id")),
            "description": normalize_sats_option_value(pick_field(expense, "description", "description")),
            "tax_ids": tax_ids,
            "account_id": normalize_sats_option_value(pick_field(expense, "accountId", "account_id")),
            "analytic_account_id": normalize_sats_option_value(pick_field(expense, "analyticAccountId", "analytic_account_id")),
            "project_id": normalize_sats_option_value(pick_field(expense, "projectId", "project_id")),
            "line_kind": line_kind,
            "mileage_distance": normalize_sats_option_value(pick_field(expense, "mileageDistance", "mileage_distance")),
            "mileage_rate_id": normalize_sats_option_value(pick_field(expense, "mileageRateId", "mileage_rate_id")),
            "per_diem_days": normalize_sats_option_value(pick_field(expense, "perDiemDays", "per_diem_days")),
            "per_diem_rate_id": normalize_sats_option_value(pick_field(expense, "perDiemRateId", "per_diem_rate_id")),
            "attachment_ids": [receipt_id],
            "client_request_id": sats_option(Some(expense_request_id)),
            "payment_mode": payment_mode,
            "merchant_key": normalize_sats_option_value(pick_field(expense, "merchantKey", "merchant_key")),
            "policy_exception_reason": normalize_sats_option_value(pick_field(expense, "policyExceptionReason", "policy_exception_reason")),
        }
    }))
}

async fn find_expense_receipt_id_by_request_id(
    actor: &ResolvedActor,
    receipt_request_id: &str,
) -> Result<Option<u64>, ApiError> {
    let rows = actor
        .context
        .client()
        .query_sql_sats(&format!(
            "SELECT id, company_id, client_request_id FROM hr_expense_receipt \
             WHERE organization_id = {} AND company_id = {}",
            actor.organization_id, actor.company_id
        ))
        .await
        .map_err(ApiError::unavailable)?;
    let matches: Vec<&Value> = rows
        .iter()
        .filter(|row| {
            extract_sats_text(row, "clientRequestId", "client_request_id")
                == Some(receipt_request_id)
        })
        .collect();
    if matches.is_empty() {
        return Ok(None);
    }
    if matches.len() > 1 {
        return Err(ApiError::Conflict(
            "multiple expense receipts matched client_request_id".into(),
        ));
    }
    row_u64(matches[0], "id", "id")
        .ok()
        .flatten()
        .filter(|id| *id > 0)
        .map(Some)
        .ok_or_else(|| ApiError::Internal("hr_expense_receipt row missing id".into()))
}

async fn find_expense_by_request_id(
    actor: &ResolvedActor,
    expense_request_id: &str,
) -> Result<Option<AuthoritativeRecordLinkWire>, ApiError> {
    let rows = actor
        .context
        .client()
        .query_sql_sats(&format!(
            "SELECT id, company_id, name, client_request_id FROM hr_expense \
             WHERE organization_id = {} AND company_id = {}",
            actor.organization_id, actor.company_id
        ))
        .await
        .map_err(ApiError::unavailable)?;
    let matches: Vec<&Value> = rows
        .iter()
        .filter(|row| {
            extract_sats_text(row, "clientRequestId", "client_request_id")
                == Some(expense_request_id)
        })
        .collect();
    if matches.is_empty() {
        return Ok(None);
    }
    if matches.len() > 1 {
        return Err(ApiError::Conflict(
            "multiple expenses matched client_request_id".into(),
        ));
    }
    let row = matches[0];
    let expense_id = row_u64(row, "id", "id")
        .ok()
        .flatten()
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Internal("hr_expense row missing id".into()))?;
    let label = extract_sats_text(row, "name", "name")
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("Expense #{expense_id}"));
    Ok(Some(AuthoritativeRecordLinkWire {
        module: "expenses".to_string(),
        entity_type: "hr_expense".to_string(),
        record_id: expense_id,
        company_id: actor.company_id,
        label,
        href: format!("/expenses?recordId={expense_id}"),
    }))
}

async fn dispatch_create_expense_with_receipt(
    state: &AppState,
    actor: &ResolvedActor,
    req: &PlanDispatchRequest,
) -> DispatchResponse {
    let receipt_contract = match session_reducer_contract("create_expense_receipt") {
        Ok(contract) => contract,
        Err(err) => return classify_reducer_error(err, false),
    };
    let expense_contract = match session_reducer_contract("create_expense") {
        Ok(contract) => contract,
        Err(err) => return classify_reducer_error(err, false),
    };

    let receipt_key = expense_receipt_client_request_id(&req.request_key);
    let expense_key = expense_client_request_id(&req.request_key);

    let receipt_body =
        match build_expense_receipt_body(&req.command_params, actor.company_id, &receipt_key) {
            Ok(body) => body,
            Err(err) => return classify_reducer_error(err, false),
        };
    // Validate expense body shape before creating the receipt so invalid inputs
    // fail closed with zero side effects.
    if let Err(err) = build_expense_body(&req.command_params, actor.company_id, 1, &expense_key) {
        return classify_reducer_error(err, false);
    }

    if let Err((err, invoked)) =
        invoke_session_reducer(state, actor, receipt_contract, receipt_body).await
    {
        return classify_reducer_error(err, invoked);
    }

    let receipt_id = match find_expense_receipt_id_by_request_id(actor, &receipt_key).await {
        Ok(Some(id)) => id,
        Ok(None) => {
            return DispatchResponse::Uncertain {
                reason: "expense receipt readback not found after create_expense_receipt; reconcile before retrying".into(),
            }
        }
        Err(err) => {
            return DispatchResponse::Uncertain {
                reason: format!("expense receipt readback uncertain: {err}"),
            }
        }
    };

    let expense_body = match build_expense_body(
        &req.command_params,
        actor.company_id,
        receipt_id,
        &expense_key,
    ) {
        Ok(body) => body,
        Err(err) => return classify_reducer_error(err, false),
    };
    if let Err((err, invoked)) =
        invoke_session_reducer(state, actor, expense_contract, expense_body).await
    {
        return classify_reducer_error(err, invoked);
    }

    match find_expense_by_request_id(actor, &expense_key).await {
        Ok(Some(link)) => DispatchResponse::Verified {
            receipt: make_receipt(
                req,
                actor.organization_id,
                actor.company_id,
                vec![link],
                "verified expense and receipt creation",
            ),
        },
        Ok(None) => DispatchResponse::Uncertain {
            reason: "expense readback not found after create_expense; reconcile before retrying"
                .into(),
        },
        Err(err) => DispatchResponse::Uncertain {
            reason: format!("expense readback uncertain: {err}"),
        },
    }
}

// ── Adapter 3: update_document (strict allowlist) ────────────────────────────

#[derive(Debug, PartialEq, Eq)]
struct FilteredUpdateDocumentParams {
    document_id: u64,
    res_model: Option<String>,
    res_id: Option<u64>,
    partner_id: Option<u64>,
    folder_id: Option<u64>,
    metadata: Option<String>,
}

fn filter_update_document_params(
    command_params: &Value,
) -> Result<FilteredUpdateDocumentParams, ApiError> {
    let obj = command_params.as_object().ok_or_else(|| {
        ApiError::Unprocessable("update_document commandParams must be a JSON object".into())
    })?;
    for key in obj.keys() {
        if !UPDATE_DOCUMENT_ALLOWED_FIELDS.contains(&key.as_str()) {
            return Err(ApiError::Unprocessable(format!(
                "update_document rejected disallowed field '{key}'"
            )));
        }
    }
    let document_id = obj
        .get("documentId")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .filter(|id| *id > 0)
        .ok_or_else(|| {
            ApiError::Unprocessable("update_document requires a positive documentId".into())
        })?;
    let res_model = match obj.get("resModel") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        Some(_) => {
            return Err(ApiError::Unprocessable(
                "update_document resModel must be a non-empty string".into(),
            ))
        }
    };
    let parse_opt_u64 = |field: &str| -> Result<Option<u64>, ApiError> {
        match obj.get(field) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v
                .as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                .filter(|id| *id > 0)
                .map(Some)
                .ok_or_else(|| {
                    ApiError::Unprocessable(format!(
                        "update_document {field} must be a positive integer"
                    ))
                }),
        }
    };
    let res_id = parse_opt_u64("resId")?;
    let partner_id = parse_opt_u64("partnerId")?;
    let folder_id = parse_opt_u64("folderId")?;
    let metadata = match obj.get("metadata") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other @ Value::Object(_)) => Some(other.to_string()),
        Some(_) => {
            return Err(ApiError::Unprocessable(
                "update_document metadata must be a JSON string or object".into(),
            ))
        }
    };

    Ok(FilteredUpdateDocumentParams {
        document_id,
        res_model,
        res_id,
        partner_id,
        folder_id,
        metadata,
    })
}

async fn load_scoped_document(
    actor: &ResolvedActor,
    document_id: u64,
) -> Result<Option<Value>, ApiError> {
    let rows = actor
        .context
        .client()
        .query_sql_sats(&format!(
            "SELECT id, company_id, name, res_model, res_id, partner_id, folder_id, is_deleted \
             FROM document WHERE organization_id = {} AND id = {} LIMIT 2",
            actor.organization_id, document_id
        ))
        .await
        .map_err(ApiError::unavailable)?;
    let [row] = rows.as_slice() else {
        return Ok(None);
    };
    if row_u64(row, "companyId", "company_id").ok().flatten() != Some(actor.company_id) {
        return Ok(None);
    }
    if row
        .get("isDeleted")
        .or_else(|| row.get("is_deleted"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Ok(None);
    }
    Ok(Some(row.clone()))
}

fn document_matches_update(row: &Value, expected: &FilteredUpdateDocumentParams) -> bool {
    let model_ok = expected
        .res_model
        .as_deref()
        .is_none_or(|wanted| extract_sats_text(row, "resModel", "res_model") == Some(wanted));
    let id_ok = expected
        .res_id
        .is_none_or(|wanted| row_u64(row, "resId", "res_id").ok().flatten() == Some(wanted));
    let partner_ok = expected.partner_id.is_none_or(|wanted| {
        row_u64(row, "partnerId", "partner_id").ok().flatten() == Some(wanted)
    });
    let folder_ok = expected
        .folder_id
        .is_none_or(|wanted| row_u64(row, "folderId", "folder_id").ok().flatten() == Some(wanted));
    model_ok && id_ok && partner_ok && folder_ok
}

fn document_record_link(
    row: &Value,
    document_id: u64,
    company_id: u64,
) -> AuthoritativeRecordLinkWire {
    let label = extract_sats_text(row, "name", "name")
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("Document #{document_id}"));
    AuthoritativeRecordLinkWire {
        module: "documents".to_string(),
        entity_type: "document".to_string(),
        record_id: document_id,
        company_id,
        label,
        href: format!("/documents/{document_id}"),
    }
}

async fn dispatch_update_document(
    state: &AppState,
    actor: &ResolvedActor,
    req: &PlanDispatchRequest,
) -> DispatchResponse {
    let contract = match session_reducer_contract("update_document") {
        Ok(contract) => contract,
        Err(err) => return classify_reducer_error(err, false),
    };
    let filtered = match filter_update_document_params(&req.command_params) {
        Ok(params) => params,
        Err(err) => return classify_reducer_error(err, false),
    };
    match load_scoped_document(actor, filtered.document_id).await {
        Ok(Some(_)) => {}
        Ok(None) => {
            return DispatchResponse::Denied {
                reason: format!(
                    "document {} was not found in company {}",
                    filtered.document_id, actor.company_id
                ),
            }
        }
        Err(err) => return classify_reducer_error(err, false),
    }

    let named_body = json!({
        "documentId": filtered.document_id,
        "params": {
            "name": sats_option::<String>(None),
            "description": sats_option::<String>(None),
            "folder_id": sats_option(filtered.folder_id),
            "tag_ids": sats_option::<Vec<u64>>(None),
            "is_favorite": sats_option::<bool>(None),
            "res_model": sats_option(filtered.res_model.as_deref()),
            "res_id": sats_option(filtered.res_id),
            "partner_id": sats_option(filtered.partner_id),
            "metadata": sats_option(filtered.metadata.as_deref()),
        }
    });

    if let Err((err, invoked)) = invoke_session_reducer(state, actor, contract, named_body).await {
        return classify_reducer_error(err, invoked);
    }

    match load_scoped_document(actor, filtered.document_id).await {
        Ok(Some(row)) if document_matches_update(&row, &filtered) => DispatchResponse::Verified {
            receipt: make_receipt(
                req,
                actor.organization_id,
                actor.company_id,
                vec![document_record_link(
                    &row,
                    filtered.document_id,
                    actor.company_id,
                )],
                "verified document link update",
            ),
        },
        Ok(Some(_)) => DispatchResponse::Uncertain {
            reason:
                "document readback did not reflect requested res_model/res_id after update_document"
                    .into(),
        },
        Ok(None) => DispatchResponse::Uncertain {
            reason: "document readback missing after update_document".into(),
        },
        Err(err) => DispatchResponse::Uncertain {
            reason: format!("document readback uncertain: {err}"),
        },
    }
}

// ── Adapter 4: AI-01 / AI-02 session-exposed ERP commands ────────────────────

async fn verify_table_row_exists(
    actor: &ResolvedActor,
    table: &str,
    record_id: u64,
) -> Result<bool, ApiError> {
    if record_id == 0 {
        return Ok(false);
    }
    let rows = actor
        .context
        .client()
        .query_sql_sats(&format!(
            "SELECT id FROM {table} WHERE organization_id = {} AND company_id = {} AND id = {} LIMIT 2",
            actor.organization_id, actor.company_id, record_id
        ))
        .await
        .map_err(ApiError::unavailable)?;
    Ok(rows.len() == 1)
}

fn prepare_generic_named_body(
    command: PlanCommand,
    command_params: &Value,
    company_id: u64,
) -> Result<(&'static str, Value), ApiError> {
    let mut obj = command_params
        .as_object()
        .cloned()
        .ok_or_else(|| ApiError::Unprocessable("commandParams must be a JSON object".into()))?;
    let reducer_name = match command {
        PlanCommand::ConfirmSalesOrder => {
            if !obj.contains_key("company_id") && !obj.contains_key("companyId") {
                obj.insert("company_id".to_string(), json!(company_id));
            }
            "confirm_sales_order"
        }
        PlanCommand::ConfirmPurchaseOrder => "confirm_purchase_order",
        PlanCommand::CreateInvoiceFromSaleOrder => "create_invoice_from_sale_order",
        PlanCommand::ApproveExpenseSheet => "approve_expense_sheet",
        PlanCommand::PostExpenseSheet => "post_expense_sheet",
        PlanCommand::PostAccountMove => "post_account_move",
        PlanCommand::ValidateStockPicking => "validate_stock_picking",
        PlanCommand::ApplyInventoryAdjustment => {
            if obj.contains_key("adjustmentId") || obj.contains_key("adjustment_id") {
                "process_inventory_adjustment"
            } else {
                "create_inventory_adjustment"
            }
        }
        _ => {
            return Err(ApiError::Forbidden(
                "command is not handled by generic session adapter".into(),
            ))
        }
    };
    Ok((reducer_name, Value::Object(obj)))
}

async fn readback_generic_command(
    actor: &ResolvedActor,
    command: PlanCommand,
    params: &Value,
) -> Result<Vec<AuthoritativeRecordLinkWire>, ApiError> {
    let Some(obj) = params.as_object() else {
        return Ok(Vec::new());
    };
    let (table, module, entity_type, record_id, href, label) = match command {
        PlanCommand::ConfirmSalesOrder | PlanCommand::CreateInvoiceFromSaleOrder => {
            let id = pick_u64(obj, "orderId", "order_id")
                .or_else(|| pick_u64(obj, "saleOrderId", "sale_order_id"))
                .unwrap_or(0);
            (
                "sale_order",
                "sales",
                "sale_order",
                id,
                format!("/sales/orders/{id}"),
                format!("SO #{id}"),
            )
        }
        PlanCommand::ConfirmPurchaseOrder => {
            let id = pick_u64(obj, "orderId", "order_id").unwrap_or(0);
            (
                "purchase_order",
                "purchasing",
                "purchase_order",
                id,
                format!("/purchasing/orders/{id}"),
                format!("PO #{id}"),
            )
        }
        PlanCommand::ApproveExpenseSheet | PlanCommand::PostExpenseSheet => {
            let id = pick_u64(obj, "sheetId", "sheet_id").unwrap_or(0);
            (
                "expense_sheet",
                "expenses",
                "hr_expense_sheet",
                id,
                format!("/expenses/sheets/{id}"),
                format!("Expense sheet #{id}"),
            )
        }
        PlanCommand::PostAccountMove => {
            let id = pick_u64(obj, "moveId", "move_id").unwrap_or(0);
            (
                "account_move",
                "accounting",
                "account_move",
                id,
                format!("/accounting/invoices/{id}"),
                format!("Move #{id}"),
            )
        }
        PlanCommand::ValidateStockPicking => {
            let id = pick_u64(obj, "pickingId", "picking_id").unwrap_or(0);
            (
                "stock_picking",
                "inventory",
                "stock_picking",
                id,
                format!("/inventory/transfers/{id}"),
                format!("Transfer #{id}"),
            )
        }
        PlanCommand::ApplyInventoryAdjustment => {
            let id = pick_u64(obj, "quantId", "quant_id")
                .or_else(|| pick_u64(obj, "adjustmentId", "adjustment_id"))
                .unwrap_or(0);
            (
                "stock_quant",
                "inventory",
                "stock_quant",
                id,
                format!("/inventory/stock/{id}"),
                format!("Quant #{id}"),
            )
        }
        _ => return Ok(Vec::new()),
    };

    if record_id == 0 {
        return Ok(Vec::new());
    }
    if !verify_table_row_exists(actor, table, record_id).await? {
        return Err(ApiError::NotFound(format!(
            "authoritative readback for {table}:{record_id} not found in company scope"
        )));
    }
    Ok(vec![AuthoritativeRecordLinkWire {
        module: module.to_string(),
        entity_type: entity_type.to_string(),
        record_id,
        company_id: actor.company_id,
        label,
        href,
    }])
}

async fn dispatch_generic_session_command(
    state: &AppState,
    actor: &ResolvedActor,
    req: &PlanDispatchRequest,
    command: PlanCommand,
) -> DispatchResponse {
    let (reducer_name, named_body) =
        match prepare_generic_named_body(command, &req.command_params, actor.company_id) {
            Ok(prepared) => prepared,
            Err(err) => return classify_reducer_error(err, false),
        };
    let contract = match session_reducer_contract(reducer_name) {
        Ok(contract) => contract,
        Err(err) => return classify_reducer_error(err, false),
    };
    if let Err((err, invoked)) = invoke_session_reducer(state, actor, contract, named_body).await {
        return classify_reducer_error(err, invoked);
    }
    match readback_generic_command(actor, command, &req.command_params).await {
        Ok(links) => DispatchResponse::Verified {
            receipt: make_receipt(
                req,
                actor.organization_id,
                actor.company_id,
                links,
                format!("verified {reducer_name} execution"),
            ),
        },
        Err(err) => DispatchResponse::Uncertain {
            reason: format!("post-write readback uncertain for {reducer_name}: {err}"),
        },
    }
}

// ── Dispatch & Reconcile handlers ────────────────────────────────────────────

async fn post_dispatch(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<PlanDispatchRequest>,
) -> Result<Json<DispatchResponse>, ApiError> {
    let actor = resolve_actor(&state, &headers, req.company_id).await?;
    if req.plan_id.trim().is_empty()
        || req.step_id.trim().is_empty()
        || req.request_key.trim().is_empty()
    {
        return Ok(Json(DispatchResponse::Denied {
            reason: "planId, stepId, and requestKey must be non-empty".into(),
        }));
    }

    let Some(command) = PlanCommand::parse(req.native_command.trim()) else {
        return Ok(Json(DispatchResponse::Denied {
            reason: format!(
                "command '{}' is not in the reviewed plan command registry",
                req.native_command
            ),
        }));
    };

    let response = match command {
        PlanCommand::ReadCashReviewSnapshot => {
            if !evaluate_required_permission(actor.context.field_access(), "account_move", "read") {
                DispatchResponse::Denied {
                    reason: "missing account_move:read permission for cash review snapshot".into(),
                }
            } else {
                DispatchResponse::Verified {
                    receipt: make_receipt(
                        &req,
                        actor.organization_id,
                        actor.company_id,
                        Vec::new(),
                        "verified read-only cash review snapshot",
                    ),
                }
            }
        }
        PlanCommand::CreateManualInvoice => {
            dispatch_create_manual_invoice(&state, &actor, &req).await
        }
        PlanCommand::CreateExpenseWithReceipt => {
            dispatch_create_expense_with_receipt(&state, &actor, &req).await
        }
        PlanCommand::UpdateDocument => dispatch_update_document(&state, &actor, &req).await,
        other => dispatch_generic_session_command(&state, &actor, &req, other).await,
    };

    Ok(Json(response))
}

async fn post_reconcile(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<PlanDispatchRequest>,
) -> Result<Json<ReconcileResponse>, ApiError> {
    let actor = resolve_actor(&state, &headers, req.company_id).await?;
    let Some(command) = PlanCommand::parse(req.native_command.trim()) else {
        return Ok(Json(ReconcileResponse {
            found: false,
            receipt: None,
        }));
    };

    let link = match command {
        PlanCommand::CreateManualInvoice => {
            let key = manual_invoice_idempotency_key(&req.request_key);
            find_manual_invoice_by_key(&actor, &key).await?
        }
        PlanCommand::CreateExpenseWithReceipt => {
            let key = expense_client_request_id(&req.request_key);
            find_expense_by_request_id(&actor, &key).await?
        }
        PlanCommand::UpdateDocument => {
            let Ok(filtered) = filter_update_document_params(&req.command_params) else {
                return Ok(Json(ReconcileResponse {
                    found: false,
                    receipt: None,
                }));
            };
            if filtered.res_model.is_none() && filtered.res_id.is_none() {
                None
            } else {
                load_scoped_document(&actor, filtered.document_id)
                    .await?
                    .filter(|row| document_matches_update(row, &filtered))
                    .map(|row| document_record_link(&row, filtered.document_id, actor.company_id))
            }
        }
        _ => None,
    };

    match link {
        Some(link) => Ok(Json(ReconcileResponse {
            found: true,
            receipt: Some(make_receipt(
                &req,
                actor.organization_id,
                actor.company_id,
                vec![link],
                format!("reconciled authoritative record for {}", req.native_command),
            )),
        })),
        None => Ok(Json(ReconcileResponse {
            found: false,
            receipt: None,
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stdb_auth::ActionPermission;

    fn sample_access() -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 7,
            role_id: 2,
            role_name: "accountant".into(),
            is_superuser: false,
            role_permissions: vec![
                "account_move:create".into(),
                "document:*".into(),
                "*:read".into(),
            ],
            identity_hex: "ab".repeat(32),
            field_permissions: Vec::new(),
            role_ids: vec![2],
            org_permissions: Vec::new(),
        }
    }

    #[test]
    fn gateway_secret_constant_time_check_fails_closed() {
        assert!(verify_gateway_secret(Some("top-secret-123"), Some("top-secret-123")).is_ok());
        assert!(matches!(
            verify_gateway_secret(None, Some("top-secret-123")),
            Err(ApiError::Unavailable(_))
        ));
        assert!(matches!(
            verify_gateway_secret(Some("   "), Some("top-secret-123")),
            Err(ApiError::Unavailable(_))
        ));
        assert!(matches!(
            verify_gateway_secret(Some("top-secret-123"), None),
            Err(ApiError::Unauthorized)
        ));
        assert!(matches!(
            verify_gateway_secret(Some("top-secret-123"), Some("wrong-secret")),
            Err(ApiError::Unauthorized)
        ));
        assert!(matches!(
            verify_gateway_secret(Some("top-secret-123"), Some("")),
            Err(ApiError::Unauthorized)
        ));
    }

    #[test]
    fn permission_matching_handles_exact_wildcards_superuser_and_denials() {
        let access = sample_access();
        assert!(evaluate_required_permission(
            &access,
            "account_move",
            "create"
        ));
        assert!(evaluate_required_permission(&access, "document", "write"));
        assert!(evaluate_required_permission(
            &access,
            "purchase_order",
            "read"
        ));
        assert!(!evaluate_required_permission(
            &access,
            "hr_expense",
            "create"
        ));
        assert!(!evaluate_required_permission(&access, "", "read"));
        assert!(!evaluate_required_permission(&access, "account_move", ""));

        let check = check_permission_set(
            &access,
            &[
                RequiredPermissionWire {
                    resource: "account_move".into(),
                    action: "create".into(),
                },
                RequiredPermissionWire {
                    resource: "hr_expense".into(),
                    action: "create".into(),
                },
            ],
        );
        assert!(!check.allowed);
        assert!(check.company_authorized);
        assert_eq!(check.granted.len(), 1);
        assert_eq!(check.missing.len(), 1);
        assert_eq!(check.missing[0].resource, "hr_expense");

        // Bare `*` wildcard respects explicit org_permissions deny.
        let mut bare_wild = FieldAccessContext {
            role_permissions: vec!["*".into()],
            org_permissions: vec![ActionPermission {
                resource: "hr_expense".into(),
                action: "create".into(),
                allow: false,
            }],
            ..sample_access()
        };
        assert!(evaluate_required_permission(
            &bare_wild,
            "account_move",
            "write"
        ));
        assert!(!evaluate_required_permission(
            &bare_wild,
            "hr_expense",
            "create"
        ));

        // Superuser overrides.
        bare_wild.is_superuser = true;
        assert!(evaluate_required_permission(
            &bare_wild,
            "hr_expense",
            "create"
        ));
    }

    #[test]
    fn update_document_strict_field_allowlist_rejects_disallowed_fields() {
        let allowed = filter_update_document_params(&json!({
            "documentId": 42,
            "resModel": "account_move",
            "resId": 99,
            "partnerId": 7,
            "folderId": 3,
            "metadata": "{\"source\":\"triage\"}"
        }))
        .expect("allowed fields should pass");
        assert_eq!(allowed.document_id, 42);
        assert_eq!(allowed.res_model.as_deref(), Some("account_move"));
        assert_eq!(allowed.res_id, Some(99));
        assert_eq!(allowed.partner_id, Some(7));
        assert_eq!(allowed.folder_id, Some(3));

        for disallowed in [
            json!({"documentId": 42, "name": "renamed.pdf"}),
            json!({"documentId": 42, "description": "hacked"}),
            json!({"documentId": 42, "isFavorite": true}),
            json!({"documentId": 42, "tagIds": [1, 2]}),
            json!({"documentId": 42, "res_model": "account_move"}),
            json!({"documentId": 0, "resModel": "account_move"}),
        ] {
            let err = filter_update_document_params(&disallowed)
                .expect_err("disallowed field or zero id must be rejected");
            assert!(matches!(err, ApiError::Unprocessable(_)));
        }
    }

    #[test]
    fn unknown_command_is_not_in_plan_command_registry() {
        assert!(PlanCommand::parse("read_cash_review_snapshot").is_some());
        assert!(PlanCommand::parse("create_manual_invoice").is_some());
        assert!(PlanCommand::parse("create_expense_with_receipt").is_some());
        assert!(PlanCommand::parse("update_document").is_some());
        assert!(PlanCommand::parse("confirm_sales_order").is_some());
        assert!(PlanCommand::parse("apply_inventory_adjustment").is_some());

        assert!(PlanCommand::parse("drop_database").is_none());
        assert!(PlanCommand::parse("delete_document").is_none());
        assert!(PlanCommand::parse("create_user_invite").is_none());
        assert!(PlanCommand::parse("").is_none());
    }

    #[test]
    fn idempotency_keys_are_deterministic_distinct_and_bounded() {
        let key_a1 = manual_invoice_idempotency_key("plan:7:12:step:0:abcdef0123456789");
        let key_a2 = manual_invoice_idempotency_key("plan:7:12:step:0:abcdef0123456789");
        let key_b = manual_invoice_idempotency_key("plan:7:12:step:1:abcdef0123456789");
        assert_eq!(key_a1, key_a2);
        assert_ne!(key_a1, key_b);
        assert!(key_a1.starts_with("rp:"));
        assert_eq!(key_a1.len(), 3 + 32);

        let rcpt = expense_receipt_client_request_id("plan:7:12:step:0:abcdef0123456789");
        let exp = expense_client_request_id("plan:7:12:step:0:abcdef0123456789");
        assert!(rcpt.starts_with("rp-rcpt:"));
        assert!(exp.starts_with("rp-exp:"));
        assert_ne!(rcpt, exp);
        assert_eq!(
            rcpt,
            expense_receipt_client_request_id("plan:7:12:step:0:abcdef0123456789")
        );
    }
}
