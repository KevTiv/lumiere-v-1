//! Session-authenticated Document Triage routes (`POST /v1/documents/triage/analyze`
//! and `POST /v1/documents/triage/plan`).
//!
//! Responsibilities:
//! 1. Resolve `OrgSession` + `TrustedOperationContext` + membership company scope.
//! 2. Load the current DMS `Document` + `DocumentVersion` and verify the server-owned
//!    blob checksum and MIME type.
//! 3. Extract text via native server parser -> metered `ai-gateway` OCR -> local
//!    bounded Tesseract fallback (when cloud OCR is unavailable or withheld by
//!    local-only privacy policy), then enforce `lumiere_file_inspection::inspect_text`.
//! 4. Delegate governed classification & extraction to `ai-gateway`
//!    `POST /v1/internal/documents/triage` with `allowedTargets` filtered by the
//!    actor's live `FieldAccessContext`.
//! 5. Run live company-scoped ERP grounding & deterministic guardrails (duplicate
//!    file / duplicate business record / arithmetic mismatch / closed period).
//! 6. Compile validated target payloads into persisted reviewed plans via
//!    `ai-gateway` `POST /v1/internal/harness/reviewed-plans` (`flow: "document_triage"`),
//!    rejecting stale document versions or checksums with `409 Conflict`.

use std::{
    collections::BTreeSet,
    env,
    io::ErrorKind,
    path::{Component, Path},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    middleware,
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use chrono::NaiveDate;
use lumiere_auth_context::ActorContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use stdb_auth::{permission_allowed, FieldAccessContext};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

use crate::{
    commands::dispatch_session_reducer,
    document_blobs::read_authorized_document_blob,
    error::ApiError,
    evidence_ingestion::extract_server_owned_text,
    query_exec::resolve_membership_company_id,
    sats::sats_option,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::{presented_api_token, OrgSession},
};

const GATEWAY_SECRET_HEADER: &str = "x-lumiere-gateway-secret";
const MAX_PDF_PAGES: usize = 200;
const MAX_OCR_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_LOCAL_OCR_BYTES: usize = 3 * 1024 * 1024;
const MAX_LOCAL_OCR_CHARS: usize = 16_000;
const LOCAL_OCR_PAGE_LIMIT: usize = 3;
const LOCAL_OCR_PAGE_EDGE: usize = 2400;
const ARITHMETIC_TOLERANCE: f64 = 0.02;
const MAX_GROUNDED_VENDORS: usize = 10;
const MAX_PREVIEW_TEXT_CHARS: usize = 8_192;

const TESSERACT_BIN: &str = "/usr/bin/tesseract";
const PDFTOPPM_BIN: &str = "/usr/bin/pdftoppm";
const PRLIMIT_BIN: &str = "/usr/bin/prlimit";
static LOCAL_OCR_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Allowed `res_model` values mirroring `ALLOWED_RES_MODELS` in
/// `spacetimedb/src/documents/documents.rs`.
const ALLOWED_RES_MODELS: &[&str] = &[
    "sale_order",
    "purchase_order",
    "account_move",
    "hr_employee",
    "hr_contract",
    "contact",
    "product",
    "project_project",
    "project_task",
    "helpdesk_ticket",
    "mrp_production",
    "hr_expense",
    "expense_sheet",
    "subscription",
    "proposal",
    "document_folder",
    "hr_payslip",
];

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/documents/triage/analyze", post(analyze_document))
        .route("/documents/triage/plan", post(compile_triage_plan))
        .route_layer(middleware::from_fn(crate::middleware::no_store))
}

// ── Request / Response Types ─────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AnalyzeDocumentBody {
    company_id: u64,
    document_id: u64,
    #[serde(default)]
    language: Option<String>,
}

/// Supports both the explicit `{ versionId, sourceSha256, target, payload }`
/// contract and the UI's target-keyed payload shape (`vendorBill`, `expense`,
/// `attachExisting`, `referenceOnly`). Whenever `versionId` or `sourceSha256`
/// is supplied, stale versions/checksums fail with `409 Conflict`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CompileTriagePlanBody {
    company_id: u64,
    document_id: u64,
    #[serde(default)]
    version_id: Option<u64>,
    #[serde(default)]
    source_sha256: Option<String>,
    target: String,
    #[serde(default)]
    payload: Option<Value>,
    #[serde(default)]
    vendor_bill: Option<Value>,
    #[serde(default)]
    expense: Option<Value>,
    #[serde(default)]
    attach_existing: Option<Value>,
    #[serde(default)]
    reference_only: Option<Value>,
}

impl CompileTriagePlanBody {
    fn resolve_raw_payload(&self) -> Result<Value, ApiError> {
        if let Some(payload) = &self.payload {
            return Ok(payload.clone());
        }
        match self.target.as_str() {
            "vendor_bill" => self.vendor_bill.clone().ok_or_else(|| {
                ApiError::BadRequest("vendor_bill requires payload or vendorBill".into())
            }),
            "employee_expense" => self.expense.clone().ok_or_else(|| {
                ApiError::BadRequest("employee_expense requires payload or expense".into())
            }),
            "attach_existing" => self.attach_existing.clone().ok_or_else(|| {
                ApiError::BadRequest("attach_existing requires payload or attachExisting".into())
            }),
            "reference_only" => Ok(self.reference_only.clone().unwrap_or_else(|| json!({}))),
            other => Err(ApiError::BadRequest(format!(
                "unsupported document triage target '{other}'"
            ))),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrDiagnostics {
    pages_processed: u32,
    empty_page_indices: Vec<u32>,
    total_chars: usize,
    truncated: bool,
    has_markdown_tables: bool,
    provider: String,
    model: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopedCandidate {
    candidate_id: String,
    organization_id: u64,
    company_id: u64,
    entity_type: String,
    record_id: u64,
    id: u64,
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    subtitle: Option<String>,
    score: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    metadata: Option<Value>,
}

impl ScopedCandidate {
    #[allow(clippy::too_many_arguments)]
    fn new(
        organization_id: u64,
        company_id: u64,
        entity_type: &str,
        record_id: u64,
        label: String,
        reference: Option<String>,
        subtitle: Option<String>,
        score: u32,
        metadata: Option<Value>,
    ) -> Self {
        Self {
            candidate_id: format!("{entity_type}:{record_id}"),
            organization_id,
            company_id,
            entity_type: entity_type.to_owned(),
            record_id,
            id: record_id,
            label,
            reference,
            subtitle,
            score,
            metadata,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveErpGrounding {
    vendors: Vec<ScopedCandidate>,
    journals: Vec<ScopedCandidate>,
    payable_accounts: Vec<ScopedCandidate>,
    expense_accounts: Vec<ScopedCandidate>,
    taxes: Vec<ScopedCandidate>,
    currencies: Vec<ScopedCandidate>,
    employees: Vec<ScopedCandidate>,
    expense_categories: Vec<ScopedCandidate>,
    expense_sheets: Vec<ScopedCandidate>,
    matching_purchase_orders: Vec<ScopedCandidate>,
    existing_records: Vec<ScopedCandidate>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct DuplicateFileWarning {
    source_kind: String,
    record_id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    res_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    res_id: Option<u64>,
    label: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct DuplicateBusinessWarning {
    model: String,
    record_id: u64,
    label: String,
    reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArithmeticMismatchWarning {
    kind: String,
    expected: f64,
    observed: f64,
    difference: f64,
    message: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClosedPeriodWarning {
    period_id: u64,
    period_name: String,
    date: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct TriageGuardrails {
    duplicate_file_records: Vec<DuplicateFileWarning>,
    duplicate_business_records: Vec<DuplicateBusinessWarning>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arithmetic_mismatch: Option<ArithmeticMismatchWarning>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    period_closed: Option<ClosedPeriodWarning>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WarningSummaryDetail {
    code: &'static str,
    message: String,
    severity: &'static str,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    existing_record_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    existing_record_href: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentTriageWarnings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duplicate_file_checksum: Option<WarningSummaryDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duplicate_business_record: Option<WarningSummaryDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arithmetic_mismatch: Option<WarningSummaryDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    closed_period: Option<WarningSummaryDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    multi_document_pdf: Option<bool>,
}

fn summarize_warnings(
    guardrails: &TriageGuardrails,
    multi_doc_warning: bool,
) -> DocumentTriageWarnings {
    let duplicate_file_checksum = guardrails.duplicate_file_records.first().map(|dup| {
        let href = match (dup.res_model.as_deref(), dup.res_id) {
            (Some("account_move"), Some(id)) => {
                Some(format!("/accounting?tab=bills&recordId={id}"))
            }
            (Some("hr_expense"), Some(id)) => Some(format!("/expenses?recordId={id}")),
            _ => Some(format!("/documents?recordId={}", dup.record_id)),
        };
        WarningSummaryDetail {
            code: "duplicate_file_checksum",
            message: format!(
                "Identical file checksum already exists on '{}' (#{}).",
                dup.label, dup.record_id
            ),
            severity: "warning",
            existing_record_id: dup.res_id.or(Some(dup.record_id)),
            existing_record_href: href,
        }
    });

    let duplicate_business_record = guardrails.duplicate_business_records.first().map(|dup| {
        let href = match dup.model.as_str() {
            "account_move" => Some(format!("/accounting?tab=bills&recordId={}", dup.record_id)),
            "hr_expense" => Some(format!("/expenses?recordId={}", dup.record_id)),
            _ => None,
        };
        WarningSummaryDetail {
            code: "duplicate_business_record",
            message: format!("{} ({} #{})", dup.reason, dup.label, dup.record_id),
            severity: "warning",
            existing_record_id: Some(dup.record_id),
            existing_record_href: href,
        }
    });

    let arithmetic_mismatch =
        guardrails
            .arithmetic_mismatch
            .as_ref()
            .map(|err| WarningSummaryDetail {
                code: "arithmetic_mismatch",
                message: err.message.clone(),
                severity: "warning",
                existing_record_id: None,
                existing_record_href: None,
            });

    let closed_period = guardrails
        .period_closed
        .as_ref()
        .map(|period| WarningSummaryDetail {
            code: "closed_period",
            message: format!(
                "Document date {} falls inside closed accounting period '{}' (#{}).",
                period.date, period.period_name, period.period_id
            ),
            severity: "error",
            existing_record_id: Some(period.period_id),
            existing_record_href: Some("/accounting?tab=periods".into()),
        });

    DocumentTriageWarnings {
        duplicate_file_checksum,
        duplicate_business_record,
        arithmetic_mismatch,
        closed_period,
        multi_document_pdf: multi_doc_warning.then_some(true),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentTriageAnalysis {
    document_id: u64,
    version_id: u64,
    company_id: u64,
    source_sha256: String,
    checksum: String,
    file_name: String,
    content_type: String,
    mime_type: String,
    object_key: String,
    page_count: u32,
    extracted_text: String,
    processor: String,
    ocr_diagnostics: OcrDiagnostics,
    allowed_targets: Vec<String>,
    proposal: Value,
    grounding: LiveErpGrounding,
    guardrails: TriageGuardrails,
    warnings: DocumentTriageWarnings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    processing_job_id: Option<u64>,
}

#[derive(Debug, Clone)]
struct CurrentDocumentRow {
    company_id: u64,
    current_version_id: u64,
    file_name: String,
    url: String,
    checksum: String,
    mimetype: String,
    is_deleted: bool,
}

// ── Typed Plan Payload Validation ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct VendorBillPlanLine {
    #[serde(alias = "expenseAccountId")]
    account_id: u64,
    #[serde(alias = "description")]
    name: String,
    quantity: f64,
    #[serde(alias = "unitPrice", alias = "price_unit")]
    price_unit: f64,
    #[serde(default)]
    discount: f64,
    #[serde(default)]
    tax_ids: Vec<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct VendorBillPlanPayload {
    partner_id: u64,
    journal_id: u64,
    currency_id: u64,
    #[serde(alias = "payableAccountId")]
    counterpart_account_id: u64,
    invoice_date: String,
    #[serde(default, alias = "dueDate")]
    invoice_date_due: Option<String>,
    #[serde(default, alias = "ref")]
    reference: Option<String>,
    lines: Vec<VendorBillPlanLine>,
    #[serde(default)]
    metadata: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct EmployeeExpensePlanPayload {
    employee_id: u64,
    #[serde(alias = "description")]
    name: String,
    date: String,
    unit_amount: f64,
    quantity: f64,
    currency_id: u64,
    #[serde(default, alias = "categoryId")]
    product_id: Option<u64>,
    #[serde(default)]
    account_id: Option<u64>,
    #[serde(default)]
    tax_ids: Vec<u64>,
    #[serde(default)]
    payment_mode: Option<String>,
    #[serde(default, alias = "expenseSheetId")]
    sheet_id: Option<u64>,
    #[serde(default)]
    reference: Option<String>,
    #[serde(default)]
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AttachExistingPlanPayload {
    res_model: String,
    res_id: u64,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReferenceOnlyPlanPayload {
    #[serde(default)]
    folder_id: Option<u64>,
    #[serde(default)]
    index_language: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

struct CompiledPlanTarget {
    primary_command: Option<&'static str>,
    primary_params: Option<Value>,
    link_params: Option<Value>,
    currency_id: Option<u64>,
    total_major: Option<f64>,
    attach_res_target: Option<(String, u64)>,
}

// ── SATS Row Decoders ────────────────────────────────────────────────────────

fn unwrap_sats_option(value: &Value) -> Option<&Value> {
    match value {
        Value::Null => None,
        Value::Object(map) if map.len() == 1 => {
            if map.contains_key("none") {
                None
            } else if let Some(inner) = map.get("some") {
                match inner {
                    Value::Array(items) if items.len() == 1 => Some(&items[0]),
                    other => Some(other),
                }
            } else {
                Some(value)
            }
        }
        other => Some(other),
    }
}

fn row_field<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    row.get(camel)
        .or_else(|| row.get(snake))
        .and_then(unwrap_sats_option)
}

fn row_u64(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    let val = row_field(row, camel, snake)?;
    val.as_u64().or_else(|| val.as_str()?.parse::<u64>().ok())
}

fn row_f64(row: &Value, camel: &str, snake: &str) -> Option<f64> {
    let val = row_field(row, camel, snake)?;
    val.as_f64()
        .or_else(|| val.as_str()?.parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn row_text(row: &Value, camel: &str, snake: &str) -> Option<String> {
    row_field(row, camel, snake)?.as_str().map(str::to_owned)
}

fn row_bool(row: &Value, camel: &str, snake: &str) -> Option<bool> {
    row_field(row, camel, snake)?.as_bool()
}

fn row_enum_tag(row: &Value, camel: &str, snake: &str) -> Option<String> {
    let val = row_field(row, camel, snake)?;
    match val {
        Value::String(s) => Some(s.clone()),
        Value::Object(map) if map.len() == 1 => map.keys().next().cloned(),
        _ => None,
    }
}

fn row_timestamp_micros(row: &Value, camel: &str, snake: &str) -> Option<i64> {
    let val = row_field(row, camel, snake)?;
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(s) = val.as_str() {
        return s.parse::<i64>().ok();
    }
    val.get("__timestamp_micros_since_unix_epoch__")
        .and_then(|inner| {
            inner
                .as_i64()
                .or_else(|| inner.as_str()?.parse::<i64>().ok())
        })
}

fn row_identity_hex(row: &Value, camel: &str, snake: &str) -> Option<String> {
    let val = row_field(row, camel, snake)?;
    let raw = match val {
        Value::String(s) => s.as_str(),
        Value::Object(map) => map.get("__identity__").and_then(Value::as_str)?,
        _ => return None,
    };
    Some(
        raw.strip_prefix("0x")
            .or_else(|| raw.strip_prefix("0X"))
            .unwrap_or(raw)
            .to_ascii_lowercase(),
    )
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn normalize_token(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn name_tokens(input: &str) -> BTreeSet<String> {
    input
        .split(|c: char| !c.is_alphanumeric())
        .map(|part| part.to_ascii_lowercase())
        .filter(|t| {
            t.len() >= 2
                && !matches!(
                    t.as_str(),
                    "ltd" | "llc" | "inc" | "sarl" | "sa" | "sas" | "plc" | "co" | "corp" | "the"
                )
        })
        .collect()
}

fn allowed_targets_for_actor(access: &FieldAccessContext) -> Vec<String> {
    let mut allowed = Vec::new();
    if permission_allowed(access, "account_move", "create")
        && permission_allowed(access, "account_move_line", "create")
        && permission_allowed(access, "document", "write")
    {
        allowed.push("vendor_bill".to_string());
    }
    if permission_allowed(access, "hr_expense", "create")
        && permission_allowed(access, "document", "write")
    {
        allowed.push("employee_expense".to_string());
    }
    if permission_allowed(access, "document", "write") {
        allowed.push("attach_existing".to_string());
    }
    if permission_allowed(access, "document", "read") {
        allowed.push("reference_only".to_string());
    }
    allowed
}

fn require_target_permissions(access: &FieldAccessContext, target: &str) -> Result<(), ApiError> {
    let required: &[(&str, &str)] = match target {
        "vendor_bill" => &[
            ("account_move", "create"),
            ("account_move_line", "create"),
            ("document", "write"),
        ],
        "employee_expense" => &[("hr_expense", "create"), ("document", "write")],
        "attach_existing" => &[("document", "write")],
        "reference_only" => &[("document", "read")],
        _ => {
            return Err(ApiError::BadRequest(format!(
                "unsupported document triage target '{target}'"
            )));
        }
    };
    if required
        .iter()
        .all(|(resource, action)| permission_allowed(access, resource, action))
    {
        Ok(())
    } else {
        Err(ApiError::Forbidden(format!(
            "actor lacks required permissions for triage target '{target}'"
        )))
    }
}

fn gateway_secret() -> Result<String, ApiError> {
    env::var("LUMIERE_AI_GATEWAY_INTERNAL_SECRET")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::Unavailable("ai gateway secret is not configured".into()))
}

// ── Document Loading & Stale-Version Verification ────────────────────────────

async fn load_current_document(
    context: &TrustedOperationContext,
    organization_id: u64,
    document_id: u64,
) -> Result<CurrentDocumentRow, ApiError> {
    let documents = context
        .client()
        .query_sql_sats(&format!(
            "SELECT * FROM document WHERE organization_id = {organization_id} AND id = {document_id} LIMIT 2"
        ))
        .await
        .map_err(ApiError::internal)?;
    if documents.len() != 1 {
        return Err(ApiError::NotFound("document not found".into()));
    }
    let document = &documents[0];
    let company_id = row_u64(document, "companyId", "company_id")
        .ok_or_else(|| ApiError::Unprocessable("document is not company-scoped".into()))?;
    let current_version_id = row_u64(document, "currentVersionId", "current_version_id")
        .ok_or_else(|| ApiError::Conflict("document has no current version".into()))?;
    let is_deleted = row_bool(document, "isDeleted", "is_deleted").unwrap_or(false);

    let versions = context
        .client()
        .query_sql_sats(&format!(
            "SELECT * FROM document_version WHERE organization_id = {organization_id} \
             AND id = {current_version_id} AND document_id = {document_id} LIMIT 2"
        ))
        .await
        .map_err(ApiError::internal)?;
    if versions.len() != 1 {
        return Err(ApiError::Conflict(
            "current document version could not be resolved".into(),
        ));
    }
    let version = &versions[0];
    let file_name = row_text(version, "fileName", "file_name")
        .or_else(|| row_text(document, "fileName", "file_name"))
        .or_else(|| row_text(document, "name", "name"))
        .unwrap_or_else(|| format!("document-{document_id}"));
    Ok(CurrentDocumentRow {
        company_id,
        current_version_id,
        file_name,
        url: row_text(version, "url", "url")
            .ok_or_else(|| ApiError::Conflict("document version has no blob url".into()))?,
        checksum: row_text(version, "checksum", "checksum")
            .ok_or_else(|| ApiError::Conflict("document version has no checksum".into()))?
            .to_ascii_lowercase(),
        mimetype: row_text(version, "mimetype", "mimetype")
            .ok_or_else(|| ApiError::Conflict("document version has no mimetype".into()))?,
        is_deleted,
    })
}

fn verify_current_document_version(
    current: &CurrentDocumentRow,
    company_id: u64,
    expected_version_id: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<(), ApiError> {
    if current.company_id != company_id || current.is_deleted {
        return Err(ApiError::NotFound("document not found".into()));
    }
    if expected_version_id.is_some_and(|v| v != current.current_version_id) {
        return Err(ApiError::Conflict(
            "document version is stale; re-run document triage".into(),
        ));
    }
    if expected_sha256.is_some_and(|sha| current.checksum != sha.to_ascii_lowercase()) {
        return Err(ApiError::Conflict(
            "document checksum is stale; re-run document triage".into(),
        ));
    }
    Ok(())
}

// ── Text Extraction & OCR Diagnostics ────────────────────────────────────────

fn text_has_markdown_table(text: &str) -> bool {
    let mut consecutive_pipe_rows = 0usize;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            consecutive_pipe_rows = 0;
            continue;
        }
        let pipe_count = trimmed.bytes().filter(|&b| b == b'|').count();
        if pipe_count >= 2 {
            let is_separator = trimmed
                .bytes()
                .all(|b| matches!(b, b'|' | b'-' | b':' | b' ' | b'\t'))
                && trimmed.contains("---");
            if is_separator && consecutive_pipe_rows >= 1 {
                return true;
            }
            consecutive_pipe_rows += 1;
            if consecutive_pipe_rows >= 2 && pipe_count >= 3 {
                return true;
            }
        } else {
            consecutive_pipe_rows = 0;
        }
    }
    false
}

fn compute_ocr_diagnostics(
    text: &str,
    pages: &Value,
    pages_processed: u32,
    provider: &str,
    model: &str,
) -> OcrDiagnostics {
    let mut empty_page_indices = Vec::new();
    let mut has_markdown_tables = text_has_markdown_table(text);
    let mut returned_pages = None;
    if let Some(arr) = pages.as_array() {
        returned_pages = Some(arr.len());
        for (fallback_idx, entry) in arr.iter().enumerate() {
            let index = entry
                .get("index")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .unwrap_or(fallback_idx as u32);
            let page_text = entry
                .get("markdown")
                .or_else(|| entry.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if page_text.trim().is_empty() {
                empty_page_indices.push(index);
            } else if !has_markdown_tables && text_has_markdown_table(page_text) {
                has_markdown_tables = true;
            }
        }
    } else if pages_processed > 0 && text.trim().is_empty() {
        empty_page_indices.push(0);
    }
    let total_chars = text.chars().count();
    let truncated =
        returned_pages.is_some_and(|n| n < pages_processed as usize) || total_chars > 32_768;
    OcrDiagnostics {
        pages_processed,
        empty_page_indices,
        total_chars,
        truncated,
        has_markdown_tables,
        provider: provider.to_owned(),
        model: model.to_owned(),
    }
}

fn ocr_page_allowance(content_type: &str, bytes: &[u8]) -> Result<u32, ApiError> {
    match content_type {
        "application/pdf" => {
            let pdf = printpdf::lopdf::Document::load_mem(bytes)
                .map_err(|_| ApiError::Unprocessable("invalid pdf document".into()))?;
            let pages = pdf.get_pages().len();
            if pages == 0 || pages > MAX_PDF_PAGES {
                return Err(ApiError::Unprocessable(
                    "pdf exceeds ocr page limits".into(),
                ));
            }
            Ok(pages as u32)
        }
        "image/png" | "image/jpeg" | "image/webp" => Ok(1),
        _ => Err(ApiError::Unprocessable(
            "document type has no supported ocr extractor".into(),
        )),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GatewayOcrPage {
    index: u32,
    markdown: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GatewayOcrResult {
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    version_id: u64,
    source_sha256: String,
    text: String,
    model: String,
    pages_processed: u32,
    confidence: Option<f32>,
    pages: Vec<GatewayOcrPage>,
}

#[allow(clippy::too_many_arguments)]
async fn try_gateway_ocr(
    state: &AppState,
    actor_headers: &HeaderMap,
    organization_id: u64,
    document_id: u64,
    document: &CurrentDocumentRow,
    content_type: &str,
    bytes: &[u8],
    language: Option<&str>,
) -> Option<(String, Value, OcrDiagnostics)> {
    let secret = gateway_secret().ok()?;
    let pages = ocr_page_allowance(content_type, bytes).ok()?;
    let mut response = state
        .http
        .post(format!(
            "{}/v1/documents/ocr",
            state.config.ai_gateway_url.trim_end_matches('/')
        ))
        .timeout(Duration::from_secs(90))
        .header(GATEWAY_SECRET_HEADER, secret)
        .headers(actor_headers.clone())
        .json(&json!({
            "organizationId": organization_id,
            "companyId": document.company_id,
            "documentId": document_id,
            "versionId": document.current_version_id,
            "sourceSha256": document.checksum,
            "contentType": content_type,
            "contentBase64": BASE64.encode(bytes),
            "pageAllowance": pages,
            "language": language,
        }))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_OCR_RESPONSE_BYTES as u64)
    {
        return None;
    }
    let mut output = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if output.len().saturating_add(chunk.len()) > MAX_OCR_RESPONSE_BYTES {
            return None;
        }
        output.extend_from_slice(&chunk);
    }
    let parsed: GatewayOcrResult = serde_json::from_slice(&output).ok()?;
    if parsed.organization_id != organization_id
        || parsed.company_id != document.company_id
        || parsed.document_id != document_id
        || parsed.version_id != document.current_version_id
        || parsed.source_sha256 != document.checksum
        || parsed.confidence.is_some()
        || parsed.text.trim().is_empty()
    {
        return None;
    }
    let pages_json = Value::Array(
        parsed
            .pages
            .iter()
            .map(|p| json!({ "index": p.index, "markdown": p.markdown }))
            .collect(),
    );
    let diagnostics = compute_ocr_diagnostics(
        &parsed.text,
        &pages_json,
        parsed.pages_processed,
        "mistral-ocr",
        &parsed.model,
    );
    Some((parsed.text, pages_json, diagnostics))
}

/// Local bounded Tesseract fallback (mirrors `receipt_inspection/ocr.rs`) for
/// local-only privacy tenants or deployments without cloud OCR credentials.
async fn try_local_ocr(bytes: &[u8], mime: &str) -> Option<(String, Value, OcrDiagnostics)> {
    if bytes.len() > MAX_LOCAL_OCR_BYTES {
        return None;
    }
    let format_ok = match mime {
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        _ => false,
    };
    if !format_ok {
        return None;
    }
    let _slot = LOCAL_OCR_SLOTS.try_acquire().ok()?;
    let tesseract = env::var("LUMIERE_RECEIPT_TESSERACT").unwrap_or_else(|_| TESSERACT_BIN.into());
    let pdftoppm = env::var("LUMIERE_RECEIPT_PDFTOPPM").unwrap_or_else(|_| PDFTOPPM_BIN.into());
    let languages = env::var("LUMIERE_RECEIPT_LANGUAGES").unwrap_or_else(|_| "eng".into());
    if languages.len() > 64
        || !languages
            .split('+')
            .all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
    {
        return None;
    }

    let raster;
    let page_inputs: Vec<&[u8]> = if mime == "application/pdf" {
        raster = run_bounded_tool(
            &pdftoppm,
            &[
                "-f",
                "1",
                "-l",
                &LOCAL_OCR_PAGE_LIMIT.to_string(),
                "-scale-to",
                &LOCAL_OCR_PAGE_EDGE.to_string(),
                "-gray",
                "-",
            ],
            bytes,
            LOCAL_OCR_PAGE_LIMIT * (LOCAL_OCR_PAGE_EDGE * LOCAL_OCR_PAGE_EDGE + 64),
        )
        .await?;
        split_pgm_pages(&raster)?
    } else {
        vec![bytes]
    };

    let mut page_values = Vec::with_capacity(page_inputs.len());
    let mut combined = String::new();
    for (idx, page_bytes) in page_inputs.iter().enumerate() {
        let out = run_bounded_tool(
            &tesseract,
            &[
                "stdin", "stdout", "-l", &languages, "--dpi", "300", "--psm", "6",
            ],
            page_bytes,
            4 * MAX_LOCAL_OCR_CHARS,
        )
        .await?;
        let text = std::str::from_utf8(&out).ok()?;
        let cleaned: String = text
            .chars()
            .filter(|&ch| {
                matches!(ch, '\n' | '\t')
                    || (!ch.is_control()
                        && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
            })
            .collect();
        let trimmed = cleaned.trim();
        if !trimmed.is_empty() {
            if !combined.is_empty() {
                combined.push_str("\n\n");
            }
            combined.push_str(trimmed);
            if combined.chars().count() > MAX_LOCAL_OCR_CHARS {
                return None;
            }
        }
        page_values.push(json!({ "index": idx as u32, "markdown": trimmed }));
    }

    if combined.trim().is_empty() {
        return None;
    }
    let pages_count = page_values.len() as u32;
    let pages_json = Value::Array(page_values);
    let diagnostics = compute_ocr_diagnostics(
        &combined,
        &pages_json,
        pages_count,
        "local-tesseract",
        "tesseract",
    );
    Some((combined, pages_json, diagnostics))
}

fn split_pgm_pages(mut bytes: &[u8]) -> Option<Vec<&[u8]>> {
    let mut pages = Vec::with_capacity(LOCAL_OCR_PAGE_LIMIT);
    while !bytes.is_empty() {
        if pages.len() == LOCAL_OCR_PAGE_LIMIT {
            return None;
        }
        let header = &bytes[..bytes.len().min(64)];
        let line = header.strip_prefix(b"P5\n")?;
        let end = line.iter().position(|&b| b == b'\n')?;
        let (w_str, h_str) = std::str::from_utf8(&line[..end]).ok()?.split_once(' ')?;
        let width = w_str
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=LOCAL_OCR_PAGE_EDGE).contains(n))?;
        let height = h_str
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=LOCAL_OCR_PAGE_EDGE).contains(n))?;
        if !line[end..].starts_with(b"\n255\n") {
            return None;
        }
        let size = b"P5\n".len() + end + b"\n255\n".len() + width * height;
        pages.push(bytes.get(..size)?);
        bytes = &bytes[size..];
    }
    (!pages.is_empty()).then_some(pages)
}

async fn run_bounded_tool(
    program: &str,
    args: &[&str],
    input: &[u8],
    limit: usize,
) -> Option<Vec<u8>> {
    let path = Path::new(program);
    if !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
        || !Path::new(PRLIMIT_BIN).is_file()
        || !path.is_file()
    {
        return None;
    }
    let mut child = Command::new(PRLIMIT_BIN)
        .args([
            "--cpu=15:15",
            "--as=805306368:805306368",
            "--core=0:0",
            "--fsize=0:0",
            "--nofile=64:64",
            "--",
        ])
        .arg(path)
        .args(args)
        .env_clear()
        .env("OMP_THREAD_LIMIT", "1")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    let send = async {
        let res = stdin.write_all(input).await;
        drop(stdin);
        match res {
            Ok(()) => Some(true),
            Err(err) if err.kind() == ErrorKind::BrokenPipe => Some(false),
            Err(_) => None,
        }
    };
    let receive = async {
        let mut out = Vec::new();
        stdout
            .take(limit as u64 + 1)
            .read_to_end(&mut out)
            .await
            .ok()?;
        (out.len() <= limit).then_some(out)
    };
    let result = tokio::time::timeout(Duration::from_secs(45), async {
        let (sent, output, status) = tokio::join!(send, receive, child.wait());
        let sent = sent?;
        let output = output?;
        let status = status.ok()?;
        (status.code() == Some(0) && sent).then_some(output)
    })
    .await;
    result.ok().flatten()
}

// ── Live ERP Grounding & Ranking ─────────────────────────────────────────────

#[derive(Debug, Default)]
struct ExtractedSignals {
    vendor_name: Option<String>,
    vendor_tax_id: Option<String>,
    invoice_number: Option<String>,
    po_reference: Option<String>,
    currency_code: Option<String>,
    invoice_date: Option<String>,
    expense_date: Option<String>,
    subtotal: Option<f64>,
    tax_total: Option<f64>,
    grand_total: Option<f64>,
    expense_total: Option<f64>,
    line_totals: Vec<f64>,
    reference_numbers: Vec<String>,
}

fn parse_extracted_signals(proposal: &Value) -> ExtractedSignals {
    let mut sig = ExtractedSignals::default();
    let Some(extracted) = proposal.get("extracted") else {
        return sig;
    };
    if let Some(bill) = extracted.get("vendorBill").and_then(Value::as_object) {
        sig.vendor_name = bill
            .get("vendorName")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.vendor_tax_id = bill
            .get("vendorTaxId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.invoice_number = bill
            .get("invoiceNumber")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.po_reference = bill
            .get("poReference")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.currency_code = bill
            .get("currencyCode")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.invoice_date = bill
            .get("invoiceDate")
            .and_then(Value::as_str)
            .map(str::to_owned);
        sig.subtotal = bill.get("subtotal").and_then(Value::as_f64);
        sig.tax_total = bill.get("taxTotal").and_then(Value::as_f64);
        sig.grand_total = bill.get("grandTotal").and_then(Value::as_f64);
        if let Some(lines) = bill.get("lines").and_then(Value::as_array) {
            for line in lines {
                if let Some(lt) = line.get("lineTotal").and_then(Value::as_f64) {
                    sig.line_totals.push(lt);
                } else if let (Some(q), Some(p)) = (
                    line.get("quantity").and_then(Value::as_f64),
                    line.get("unitPrice").and_then(Value::as_f64),
                ) {
                    let disc = line.get("discount").and_then(Value::as_f64).unwrap_or(0.0);
                    sig.line_totals.push(q * p * (1.0 - disc / 100.0));
                }
            }
        }
    }
    if let Some(exp) = extracted.get("employeeExpense").and_then(Value::as_object) {
        if sig.currency_code.is_none() {
            sig.currency_code = exp
                .get("currencyCode")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
        sig.expense_date = exp.get("date").and_then(Value::as_str).map(str::to_owned);
        sig.expense_total = exp.get("totalAmount").and_then(Value::as_f64);
        if sig.vendor_name.is_none() {
            sig.vendor_name = exp
                .get("merchantName")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
    }
    if let Some(hints) = extracted
        .get("existingRecordHints")
        .and_then(Value::as_object)
    {
        if let Some(refs) = hints.get("referenceNumbers").and_then(Value::as_array) {
            for item in refs {
                if let Some(s) = item.as_str() {
                    if !s.trim().is_empty() {
                        sig.reference_numbers.push(s.trim().to_owned());
                    }
                }
            }
        }
    }
    if let Some(inv) = &sig.invoice_number {
        if !sig.reference_numbers.contains(inv) {
            sig.reference_numbers.push(inv.clone());
        }
    }
    if let Some(po) = &sig.po_reference {
        if !sig.reference_numbers.contains(po) {
            sig.reference_numbers.push(po.clone());
        }
    }
    sig
}

fn rank_vendor_candidates(
    vendor_rows: &[Value],
    organization_id: u64,
    company_id: u64,
    extracted_name: Option<&str>,
    extracted_tax_id: Option<&str>,
) -> Vec<ScopedCandidate> {
    let target_tax = extracted_tax_id
        .map(normalize_token)
        .filter(|s| s.len() >= 4);
    let target_tokens = extracted_name.map(name_tokens).unwrap_or_default();
    let target_norm = extracted_name.map(normalize_token).filter(|s| s.len() >= 2);

    let mut ranked = Vec::new();
    for row in vendor_rows {
        if row_bool(row, "isVendor", "is_vendor") != Some(true) {
            continue;
        }
        if row_field(row, "deletedAt", "deleted_at").is_some() {
            continue;
        }
        if let Some(row_company) = row_u64(row, "companyId", "company_id") {
            if row_company != company_id {
                continue;
            }
        }
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let label = row_text(row, "displayName", "display_name")
            .or_else(|| row_text(row, "name", "name"))
            .unwrap_or_else(|| format!("Vendor #{id}"));
        let row_tax = row_text(row, "taxId", "tax_id");
        let row_tax_norm = row_tax.as_deref().map(normalize_token);

        let (score, reason) = if let (Some(want_tax), Some(have_tax)) =
            (target_tax.as_deref(), row_tax_norm.as_deref())
        {
            if !have_tax.is_empty() && have_tax == want_tax {
                (100u32, "exact tax id match".to_string())
            } else {
                score_vendor_name(&label, target_norm.as_deref(), &target_tokens)
            }
        } else {
            score_vendor_name(&label, target_norm.as_deref(), &target_tokens)
        };

        ranked.push(ScopedCandidate::new(
            organization_id,
            company_id,
            "contact",
            id,
            label,
            row_tax,
            Some(reason),
            score,
            None,
        ));
    }

    ranked.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.record_id.cmp(&a.record_id))
    });
    ranked.truncate(MAX_GROUNDED_VENDORS);
    ranked
}

fn score_vendor_name(
    candidate_name: &str,
    target_norm: Option<&str>,
    target_tokens: &BTreeSet<String>,
) -> (u32, String) {
    let cand_norm = normalize_token(candidate_name);
    if let Some(want) = target_norm {
        if !cand_norm.is_empty() && cand_norm == want {
            return (90, "exact vendor name match".to_string());
        }
        if !cand_norm.is_empty() && (cand_norm.contains(want) || want.contains(&cand_norm)) {
            return (75, "partial vendor name match".to_string());
        }
    }
    if !target_tokens.is_empty() {
        let cand_tokens = name_tokens(candidate_name);
        let overlap = target_tokens.intersection(&cand_tokens).count();
        if overlap > 0 {
            let denom = target_tokens.len().max(cand_tokens.len()).max(1);
            let ratio_score = 40 + ((overlap * 45) / denom) as u32;
            return (ratio_score.min(85), "vendor name token overlap".to_string());
        }
    }
    (10, "active company vendor".to_string())
}

// ── Deterministic Guardrails ─────────────────────────────────────────────────

fn check_arithmetic_mismatch(
    line_totals: &[f64],
    subtotal: Option<f64>,
    tax_total: Option<f64>,
    grand_total: Option<f64>,
) -> Option<ArithmeticMismatchWarning> {
    if !line_totals.is_empty() {
        if let Some(sub) = subtotal {
            let line_sum: f64 = line_totals.iter().copied().sum();
            let diff = (line_sum - sub).abs();
            if diff > ARITHMETIC_TOLERANCE {
                return Some(ArithmeticMismatchWarning {
                    kind: "line_sum_vs_subtotal".into(),
                    expected: (line_sum * 100.0).round() / 100.0,
                    observed: sub,
                    difference: (diff * 100.0).round() / 100.0,
                    message: format!(
                        "sum of line totals ({line_sum:.2}) differs from extracted subtotal ({sub:.2}) by {diff:.2}"
                    ),
                });
            }
        }
    }
    if let (Some(sub), Some(tax), Some(total)) = (subtotal, tax_total, grand_total) {
        let expected = sub + tax;
        let diff = (expected - total).abs();
        if diff > ARITHMETIC_TOLERANCE {
            return Some(ArithmeticMismatchWarning {
                kind: "subtotal_plus_tax_vs_total".into(),
                expected: (expected * 100.0).round() / 100.0,
                observed: total,
                difference: (diff * 100.0).round() / 100.0,
                message: format!(
                    "subtotal ({sub:.2}) + tax ({tax:.2}) = {expected:.2} differs from grand total ({total:.2}) by {diff:.2}"
                ),
            });
        }
    }
    None
}

fn detect_duplicate_files(
    document_id: u64,
    company_id: u64,
    checksum: &str,
    doc_rows: &[Value],
    receipt_rows: &[Value],
) -> Vec<DuplicateFileWarning> {
    let want = checksum.to_ascii_lowercase();
    let mut warnings = Vec::new();
    for row in doc_rows {
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        if id == document_id || row_bool(row, "isDeleted", "is_deleted") == Some(true) {
            continue;
        }
        if row_u64(row, "companyId", "company_id") != Some(company_id) {
            continue;
        }
        let Some(row_hash) = row_text(row, "checksum", "checksum") else {
            continue;
        };
        if row_hash.to_ascii_lowercase() != want {
            continue;
        }
        let res_model = row_text(row, "resModel", "res_model").filter(|s| !s.trim().is_empty());
        if res_model.is_none() {
            continue;
        }
        let res_id = row_u64(row, "resId", "res_id");
        let label = row_text(row, "name", "name").unwrap_or_else(|| format!("Document #{id}"));
        warnings.push(DuplicateFileWarning {
            source_kind: "document".into(),
            record_id: id,
            res_model,
            res_id,
            label,
        });
    }
    for row in receipt_rows {
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        if row_u64(row, "companyId", "company_id") != Some(company_id) {
            continue;
        }
        let Some(row_hash) = row_text(row, "contentHash", "content_hash") else {
            continue;
        };
        if row_hash.to_ascii_lowercase() != want {
            continue;
        }
        let label = row_text(row, "fileName", "file_name")
            .unwrap_or_else(|| format!("Expense receipt #{id}"));
        warnings.push(DuplicateFileWarning {
            source_kind: "hr_expense_receipt".into(),
            record_id: id,
            res_model: Some("hr_expense_receipt".into()),
            res_id: Some(id),
            label,
        });
    }
    warnings
}

fn detect_duplicate_business_records(
    company_id: u64,
    signals: &ExtractedSignals,
    top_vendor_id: Option<u64>,
    move_rows: &[Value],
    expense_rows: &[Value],
) -> Vec<DuplicateBusinessWarning> {
    let mut warnings = Vec::new();
    let want_ref = signals
        .invoice_number
        .as_deref()
        .map(normalize_token)
        .filter(|s| s.len() >= 3);

    for row in move_rows {
        if row_u64(row, "companyId", "company_id") != Some(company_id) {
            continue;
        }
        if row_enum_tag(row, "state", "state").as_deref() == Some("Cancelled") {
            continue;
        }
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let name = row_text(row, "name", "name").unwrap_or_else(|| format!("Move #{id}"));
        let row_ref = row_text(row, "ref_", "ref_").or_else(|| row_text(row, "ref", "ref"));
        let ref_match = want_ref.as_deref().is_some_and(|w| {
            row_ref
                .as_deref()
                .map(normalize_token)
                .is_some_and(|r| !r.is_empty() && r == w)
        });
        let vendor_amount_match = match (
            top_vendor_id,
            signals.grand_total,
            row_u64(row, "partnerId", "partner_id"),
            row_f64(row, "amountTotal", "amount_total"),
        ) {
            (Some(v_id), Some(want_amt), Some(row_partner), Some(row_amt)) => {
                v_id == row_partner && (want_amt - row_amt).abs() <= ARITHMETIC_TOLERANCE
            }
            _ => false,
        };
        if ref_match {
            warnings.push(DuplicateBusinessWarning {
                model: "account_move".into(),
                record_id: id,
                label: name,
                reason: "matching invoice reference already exists in this company".into(),
            });
        } else if vendor_amount_match {
            warnings.push(DuplicateBusinessWarning {
                model: "account_move".into(),
                record_id: id,
                label: name,
                reason: "matching vendor and invoice total already exists in this company".into(),
            });
        }
    }

    let want_exp_date = signals
        .expense_date
        .as_deref()
        .or(signals.invoice_date.as_deref())
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
    let want_exp_amount = signals.expense_total.or(signals.grand_total);

    if let Some(target_amt) = want_exp_amount {
        for row in expense_rows {
            if row_u64(row, "companyId", "company_id") != Some(company_id) {
                continue;
            }
            let Some(id) = row_u64(row, "id", "id") else {
                continue;
            };
            let Some(row_amt) = row_f64(row, "totalAmount", "total_amount") else {
                continue;
            };
            if (row_amt - target_amt).abs() > ARITHMETIC_TOLERANCE {
                continue;
            }
            let date_close = match (want_exp_date, row_timestamp_micros(row, "date", "date")) {
                (Some(want_d), Some(micros)) => chrono::DateTime::from_timestamp_micros(micros)
                    .map(|dt| (dt.date_naive() - want_d).num_days().abs() <= 1)
                    .unwrap_or(false),
                _ => false,
            };
            if date_close {
                let name =
                    row_text(row, "name", "name").unwrap_or_else(|| format!("Expense #{id}"));
                warnings.push(DuplicateBusinessWarning {
                    model: "hr_expense".into(),
                    record_id: id,
                    label: name,
                    reason: "expense with matching date and amount already exists in this company"
                        .into(),
                });
            }
        }
    }
    warnings
}

fn check_closed_period(
    company_id: u64,
    date_str: Option<&str>,
    period_rows: &[Value],
) -> Option<ClosedPeriodWarning> {
    let date_str = date_str?;
    let parsed = NaiveDate::parse_from_str(date_str, "%Y-%m-%d").ok()?;
    let target_micros = parsed.and_hms_opt(12, 0, 0)?.and_utc().timestamp_micros();
    for row in period_rows {
        if row_u64(row, "companyId", "company_id") != Some(company_id) {
            continue;
        }
        if row_enum_tag(row, "state", "state").as_deref() != Some("Closed") {
            continue;
        }
        let (Some(from_m), Some(to_m)) = (
            row_timestamp_micros(row, "dateFrom", "date_from"),
            row_timestamp_micros(row, "dateTo", "date_to"),
        ) else {
            continue;
        };
        if target_micros >= from_m && target_micros <= to_m {
            let period_id = row_u64(row, "id", "id").unwrap_or(0);
            let period_name =
                row_text(row, "name", "name").unwrap_or_else(|| format!("Period #{period_id}"));
            return Some(ClosedPeriodWarning {
                period_id,
                period_name,
                date: date_str.to_owned(),
            });
        }
    }
    None
}

async fn query_if_permitted(
    context: &TrustedOperationContext,
    resource: &str,
    sql: String,
) -> Vec<Value> {
    if !permission_allowed(context.field_access(), resource, "read") {
        return Vec::new();
    }
    context
        .client()
        .query_sql_sats(&sql)
        .await
        .unwrap_or_default()
}

async fn build_grounding_and_guardrails(
    context: &TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    checksum: &str,
    proposal: &Value,
) -> (LiveErpGrounding, TriageGuardrails) {
    let signals = parse_extracted_signals(proposal);

    let (
        contact_rows,
        journal_rows,
        account_rows,
        tax_rows,
        currency_rows,
        employee_rows,
        product_rows,
        sheet_rows,
        po_rows,
        move_rows,
        expense_rows,
        doc_rows,
        receipt_rows,
        period_rows,
    ) = tokio::join!(
        query_if_permitted(
            context,
            "contact",
            format!(
                "SELECT id, company_id, name, display_name, tax_id, is_vendor, deleted_at \
                 FROM contact WHERE organization_id = {organization_id} LIMIT 250"
            ),
        ),
        query_if_permitted(
            context,
            "account_journal",
            format!(
                "SELECT id, company_id, name, code, type_, active, currency_id, default_account_id \
                 FROM account_journal WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 100"
            ),
        ),
        query_if_permitted(
            context,
            "account_account",
            format!(
                "SELECT id, company_id, code, name, deprecated, internal_type, internal_group \
                 FROM account_account WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 300"
            ),
        ),
        query_if_permitted(
            context,
            "account_tax",
            format!(
                "SELECT id, company_id, name, type_tax_use, amount, active \
                 FROM account_tax WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 100"
            ),
        ),
        query_if_permitted(
            context,
            "currency",
            format!(
                "SELECT id, code, name, symbol, active \
                 FROM currency WHERE organization_id = {organization_id} LIMIT 100"
            ),
        ),
        query_if_permitted(
            context,
            "hr_employee",
            format!(
                "SELECT id, company_id, name, user_id, employee_number, is_active, deleted_at \
                 FROM hr_employee WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 200"
            ),
        ),
        query_if_permitted(
            context,
            "product",
            format!(
                "SELECT id, name, default_code, can_be_expensed, active \
                 FROM product WHERE organization_id = {organization_id} LIMIT 200"
            ),
        ),
        query_if_permitted(
            context,
            "expense_sheet",
            format!(
                "SELECT id, company_id, name, employee_id, state, currency_id, total_amount \
                 FROM expense_sheet WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 100"
            ),
        ),
        query_if_permitted(
            context,
            "purchase_order",
            format!(
                "SELECT id, company_id, name, partner_ref, partner_id, state, amount_total, currency_id \
                 FROM purchase_order WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 150"
            ),
        ),
        query_if_permitted(
            context,
            "account_move",
            format!(
                "SELECT id, company_id, name, ref_, partner_id, state, move_type, amount_total, currency_id \
                 FROM account_move WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 200"
            ),
        ),
        query_if_permitted(
            context,
            "hr_expense",
            format!(
                "SELECT id, company_id, name, employee_id, date, total_amount, currency_id, state \
                 FROM hr_expense WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 200"
            ),
        ),
        query_if_permitted(
            context,
            "document",
            format!(
                "SELECT id, company_id, name, checksum, res_model, res_id, is_deleted \
                 FROM document WHERE organization_id = {organization_id} LIMIT 250"
            ),
        ),
        query_if_permitted(
            context,
            "hr_expense_receipt",
            format!(
                "SELECT id, company_id, file_name, content_hash \
                 FROM hr_expense_receipt WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 200"
            ),
        ),
        query_if_permitted(
            context,
            "account_period",
            format!(
                "SELECT id, company_id, name, date_from, date_to, state \
                 FROM account_period WHERE organization_id = {organization_id} AND company_id = {company_id} LIMIT 100"
            ),
        ),
    );

    let vendors = rank_vendor_candidates(
        &contact_rows,
        organization_id,
        company_id,
        signals.vendor_name.as_deref(),
        signals.vendor_tax_id.as_deref(),
    );
    let top_vendor_id = vendors
        .first()
        .filter(|v| v.score >= 40)
        .map(|v| v.record_id);

    let journals: Vec<ScopedCandidate> = journal_rows
        .iter()
        .filter(|r| {
            row_bool(r, "active", "active") == Some(true)
                && row_enum_tag(r, "type_", "type_")
                    .or_else(|| row_enum_tag(r, "type", "type"))
                    .as_deref()
                    == Some("Purchase")
        })
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let name = row_text(r, "name", "name").unwrap_or_else(|| format!("Journal #{id}"));
            let code = row_text(r, "code", "code");
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "account_journal",
                id,
                name,
                code,
                Some("active purchase journal".into()),
                80,
                Some(json!({
                    "defaultAccountId": row_u64(r, "defaultAccountId", "default_account_id"),
                    "currencyId": row_u64(r, "currencyId", "currency_id"),
                })),
            ))
        })
        .take(20)
        .collect();

    let mut payable_accounts = Vec::new();
    let mut expense_accounts = Vec::new();
    for row in &account_rows {
        if row_bool(row, "deprecated", "deprecated") == Some(true) {
            continue;
        }
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let code = row_text(row, "code", "code").unwrap_or_default();
        let name = row_text(row, "name", "name").unwrap_or_else(|| format!("Account #{id}"));
        let int_type = row_enum_tag(row, "internalType", "internal_type");
        let int_group = row_enum_tag(row, "internalGroup", "internal_group");
        let candidate = ScopedCandidate::new(
            organization_id,
            company_id,
            "account_account",
            id,
            if code.is_empty() {
                name
            } else {
                format!("{code} — {name}")
            },
            (!code.is_empty()).then_some(code),
            int_type.clone().or_else(|| int_group.clone()),
            50,
            None,
        );
        if int_type.as_deref() == Some("Payable") {
            payable_accounts.push(candidate);
        } else if int_type.as_deref() == Some("Expense") || int_group.as_deref() == Some("Expense")
        {
            expense_accounts.push(candidate);
        }
    }
    payable_accounts.truncate(20);
    expense_accounts.truncate(30);

    let taxes: Vec<ScopedCandidate> = tax_rows
        .iter()
        .filter(|r| {
            row_bool(r, "active", "active") == Some(true)
                && row_enum_tag(r, "typeTaxUse", "type_tax_use").as_deref() == Some("Purchase")
        })
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let name = row_text(r, "name", "name").unwrap_or_else(|| format!("Tax #{id}"));
            let amount = row_f64(r, "amount", "amount");
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "account_tax",
                id,
                name,
                amount.map(|a| format!("{a}%")),
                Some("active purchase tax".into()),
                60,
                Some(json!({ "amount": amount })),
            ))
        })
        .take(20)
        .collect();

    let want_currency = signals
        .currency_code
        .as_deref()
        .map(str::to_ascii_uppercase);
    let mut currencies: Vec<ScopedCandidate> = currency_rows
        .iter()
        .filter(|r| row_bool(r, "active", "active") != Some(false))
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let code = row_text(r, "code", "code")?;
            let name = row_text(r, "name", "name");
            let exact = want_currency
                .as_deref()
                .is_some_and(|w| w == code.to_ascii_uppercase());
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "currency",
                id,
                code.clone(),
                Some(code.clone()),
                name,
                if exact { 100 } else { 20 },
                Some(json!({ "code": code })),
            ))
        })
        .collect();
    currencies.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.label.cmp(&b.label)));
    currencies.truncate(20);

    let actor_hex = context.actor_identity().to_ascii_lowercase();
    let mut employees: Vec<ScopedCandidate> = employee_rows
        .iter()
        .filter(|r| {
            row_bool(r, "isActive", "is_active") != Some(false)
                && row_field(r, "deletedAt", "deleted_at").is_none()
        })
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let name = row_text(r, "name", "name").unwrap_or_else(|| format!("Employee #{id}"));
            let is_self = row_identity_hex(r, "userId", "user_id").is_some_and(|u| u == actor_hex);
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "hr_employee",
                id,
                name,
                row_text(r, "employeeNumber", "employee_number"),
                Some(if is_self {
                    "acting user's employee profile".into()
                } else {
                    "active company employee".into()
                }),
                if is_self { 100 } else { 30 },
                Some(json!({ "isCurrentUser": is_self })),
            ))
        })
        .collect();
    employees.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.label.cmp(&b.label)));
    employees.truncate(20);

    let expense_categories: Vec<ScopedCandidate> = product_rows
        .iter()
        .filter(|r| {
            row_bool(r, "active", "active") != Some(false)
                && row_bool(r, "canBeExpensed", "can_be_expensed") == Some(true)
        })
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let name = row_text(r, "name", "name").unwrap_or_else(|| format!("Category #{id}"));
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "product",
                id,
                name,
                row_text(r, "defaultCode", "default_code"),
                Some("expensable product".into()),
                50,
                None,
            ))
        })
        .take(25)
        .collect();

    let expense_sheets: Vec<ScopedCandidate> = sheet_rows
        .iter()
        .filter(|r| row_enum_tag(r, "state", "state").as_deref() == Some("Draft"))
        .filter_map(|r| {
            let id = row_u64(r, "id", "id")?;
            let name = row_text(r, "name", "name").unwrap_or_else(|| format!("Sheet #{id}"));
            Some(ScopedCandidate::new(
                organization_id,
                company_id,
                "expense_sheet",
                id,
                name,
                row_f64(r, "totalAmount", "total_amount").map(|v| format!("{v:.2}")),
                Some("open draft expense sheet".into()),
                60,
                Some(json!({
                    "employeeId": row_u64(r, "employeeId", "employee_id"),
                    "currencyId": row_u64(r, "currencyId", "currency_id"),
                })),
            ))
        })
        .take(15)
        .collect();

    let want_po_norm = signals
        .po_reference
        .as_deref()
        .map(normalize_token)
        .filter(|s| s.len() >= 2);
    let mut matching_purchase_orders = Vec::new();
    for row in &po_rows {
        if row_enum_tag(row, "state", "state").as_deref() == Some("Cancelled") {
            continue;
        }
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let po_name = row_text(row, "name", "name").unwrap_or_else(|| format!("PO #{id}"));
        let partner_ref = row_text(row, "partnerRef", "partner_ref");
        let po_partner = row_u64(row, "partnerId", "partner_id");

        let ref_matches = want_po_norm.as_deref().is_some_and(|w| {
            normalize_token(&po_name) == w
                || partner_ref
                    .as_deref()
                    .map(normalize_token)
                    .is_some_and(|r| r == w)
        });
        let vendor_matches = top_vendor_id.is_some() && po_partner == top_vendor_id;
        if !ref_matches && !vendor_matches {
            continue;
        }
        matching_purchase_orders.push(ScopedCandidate::new(
            organization_id,
            company_id,
            "purchase_order",
            id,
            po_name,
            partner_ref
                .or_else(|| row_f64(row, "amountTotal", "amount_total").map(|v| format!("{v:.2}"))),
            Some(if ref_matches {
                "matches extracted PO reference".into()
            } else {
                "open purchase order for matched vendor".into()
            }),
            if ref_matches { 100 } else { 70 },
            Some(json!({
                "partnerId": po_partner,
                "currencyId": row_u64(row, "currencyId", "currency_id"),
            })),
        ));
    }
    matching_purchase_orders.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.record_id.cmp(&a.record_id))
    });
    matching_purchase_orders.truncate(10);

    // Existing record matches for `attach_existing`
    let ref_norms: BTreeSet<String> = signals
        .reference_numbers
        .iter()
        .map(|s| normalize_token(s))
        .filter(|s| s.len() >= 3)
        .collect();
    let target_amt = signals.grand_total.or(signals.expense_total);
    let mut existing_records = Vec::new();

    for row in &move_rows {
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let name = row_text(row, "name", "name").unwrap_or_else(|| format!("Move #{id}"));
        let row_ref = row_text(row, "ref_", "ref_").or_else(|| row_text(row, "ref", "ref"));
        let amt = row_f64(row, "amountTotal", "amount_total");
        let ref_hit = ref_norms.contains(&normalize_token(&name))
            || row_ref
                .as_deref()
                .is_some_and(|r| ref_norms.contains(&normalize_token(r)));
        let amt_hit = target_amt
            .zip(amt)
            .is_some_and(|(a, b)| (a - b).abs() <= ARITHMETIC_TOLERANCE);
        if ref_hit || amt_hit {
            existing_records.push(ScopedCandidate::new(
                organization_id,
                company_id,
                "account_move",
                id,
                name,
                row_ref,
                Some(if ref_hit {
                    "matches extracted reference".into()
                } else {
                    "matches extracted amount".into()
                }),
                if ref_hit { 95 } else { 70 },
                Some(json!({ "amount": amt })),
            ));
        }
    }
    for po in &matching_purchase_orders {
        existing_records.push(po.clone());
    }
    for row in &expense_rows {
        let Some(id) = row_u64(row, "id", "id") else {
            continue;
        };
        let amt = row_f64(row, "totalAmount", "total_amount");
        let amt_hit = target_amt
            .zip(amt)
            .is_some_and(|(a, b)| (a - b).abs() <= ARITHMETIC_TOLERANCE);
        if amt_hit {
            existing_records.push(ScopedCandidate::new(
                organization_id,
                company_id,
                "hr_expense",
                id,
                row_text(row, "name", "name").unwrap_or_else(|| format!("Expense #{id}")),
                amt.map(|v| format!("{v:.2}")),
                Some("matches extracted amount".into()),
                70,
                Some(json!({ "amount": amt })),
            ));
        }
    }
    existing_records.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.record_id.cmp(&a.record_id))
    });
    existing_records.truncate(15);

    let grounding = LiveErpGrounding {
        vendors,
        journals,
        payable_accounts,
        expense_accounts,
        taxes,
        currencies,
        employees,
        expense_categories,
        expense_sheets,
        matching_purchase_orders,
        existing_records,
    };

    let guardrails = TriageGuardrails {
        duplicate_file_records: detect_duplicate_files(
            document_id,
            company_id,
            checksum,
            &doc_rows,
            &receipt_rows,
        ),
        duplicate_business_records: detect_duplicate_business_records(
            company_id,
            &signals,
            top_vendor_id,
            &move_rows,
            &expense_rows,
        ),
        arithmetic_mismatch: check_arithmetic_mismatch(
            &signals.line_totals,
            signals.subtotal,
            signals.tax_total,
            signals.grand_total,
        ),
        period_closed: check_closed_period(
            company_id,
            signals
                .invoice_date
                .as_deref()
                .or(signals.expense_date.as_deref()),
            &period_rows,
        ),
    };

    (grounding, guardrails)
}

// ── Best-Effort AiDocumentProcessingJob Sync ─────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn try_record_processing_job(
    state: &AppState,
    session: &crate::session::ApiSession,
    context: &TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    version_id: u64,
    proposal: &Value,
) -> Option<u64> {
    if !permission_allowed(
        context.field_access(),
        "ai_document_processing_job",
        "create",
    ) || !permission_allowed(
        context.field_access(),
        "ai_document_processing_job",
        "write",
    ) {
        return None;
    }

    let doc_type = proposal
        .get("recommendedTarget")
        .and_then(Value::as_str)
        .unwrap_or("reference_only")
        .to_string();
    let model_used = proposal
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let input_summary = json!({
        "documentId": document_id,
        "versionId": version_id,
        "extractionMode": proposal.get("extractionMode"),
    })
    .to_string();

    let create_args = json!([
        organization_id,
        company_id,
        {
            "document_type": doc_type,
            "job_type": "Triage",
            "ai_agent_id": sats_option::<u64>(None),
            "input_data": sats_option(Some(input_summary)),
            "document_id": sats_option(Some(document_id)),
            "document_version_id": sats_option(Some(version_id)),
            "metadata": sats_option::<&str>(None),
        }
    ]);
    if let Err(error) = dispatch_session_reducer(
        state,
        session,
        "create_document_processing_job",
        create_args,
    )
    .await
    {
        tracing::warn!(%error, document_id, "best-effort create_document_processing_job skipped");
        return None;
    }

    let rows = context
        .client()
        .query_sql_sats(&format!(
            "SELECT id, company_id, document_id, document_version_id \
             FROM ai_document_processing_job \
             WHERE organization_id = {organization_id} LIMIT 100"
        ))
        .await
        .ok()?;
    let job_id = rows
        .iter()
        .filter(|r| {
            row_u64(r, "companyId", "company_id") == Some(company_id)
                && row_u64(r, "documentId", "document_id") == Some(document_id)
                && row_u64(r, "documentVersionId", "document_version_id") == Some(version_id)
        })
        .filter_map(|r| row_u64(r, "id", "id"))
        .max()?;

    let extracted_summary = proposal
        .get("extracted")
        .map(|v| v.to_string())
        .map(|s| s.chars().take(4_096).collect::<String>());
    let complete_args = json!([
        organization_id,
        company_id,
        job_id,
        {
            "extracted_data": sats_option(extracted_summary),
            "confidence_score": sats_option::<f64>(None),
            "model_used": sats_option(model_used),
            "tokens_used": sats_option::<u32>(None),
            "cost": sats_option::<f64>(None),
            "error_message": sats_option::<&str>(None),
        }
    ]);
    if let Err(error) = dispatch_session_reducer(
        state,
        session,
        "complete_document_processing_job",
        complete_args,
    )
    .await
    {
        tracing::warn!(%error, job_id, "best-effort complete_document_processing_job skipped");
    }

    Some(job_id)
}

// ── Route Handlers ───────────────────────────────────────────────────────────

async fn analyze_document(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    Json(body): Json<AnalyzeDocumentBody>,
) -> Result<Json<DocumentTriageAnalysis>, ApiError> {
    if body.company_id == 0 || body.document_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId and documentId must be positive integers".into(),
        ));
    }
    if body.language.as_deref().is_some_and(|lang| {
        lang.is_empty()
            || lang.len() > 32
            || !lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err(ApiError::BadRequest("invalid language hint".into()));
    }

    let api_token = presented_api_token(&headers, &cookies)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    if !permission_allowed(context.field_access(), "document", "read") {
        return Err(ApiError::Forbidden("document read is not permitted".into()));
    }
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(body.company_id),
        "document triage company scope mismatch",
    )
    .await?;

    let document = load_current_document(&context, organization_id, body.document_id).await?;
    if document.company_id != company_id || document.is_deleted {
        return Err(ApiError::NotFound("document not found".into()));
    }

    let blob = read_authorized_document_blob(
        &state,
        &session,
        company_id,
        body.document_id,
        &document.url,
    )
    .await?;
    if blob.checksum != document.checksum || blob.content_type != document.mimetype {
        return Err(ApiError::Conflict(
            "document version does not match its server-owned blob".into(),
        ));
    }

    let actor_headers = ActorContext::new(
        context.actor_identity(),
        &api_token,
        organization_id,
        company_id,
    )
    .and_then(|actor| actor.headers())
    .map_err(|_| ApiError::Unauthorized)?;

    // Extract text: native parser -> metered gateway OCR -> local Tesseract fallback
    let (extracted_text, pages_json, ocr_diagnostics, processor) = if let Some(native_text) =
        extract_server_owned_text(&blob.content_type, &blob.bytes)?
    {
        let pages = json!([{ "index": 0, "markdown": native_text }]);
        let diag = compute_ocr_diagnostics(&native_text, &pages, 1, "native", "native");
        (native_text, pages, diag, "native".to_string())
    } else if let Some((text, pages, diag)) = try_gateway_ocr(
        &state,
        &actor_headers,
        organization_id,
        body.document_id,
        &document,
        &blob.content_type,
        &blob.bytes,
        body.language.as_deref(),
    )
    .await
    {
        (text, pages, diag, "mistral_ocr".to_string())
    } else if let Some((text, pages, diag)) = try_local_ocr(&blob.bytes, &blob.content_type).await {
        (text, pages, diag, "local_tesseract".to_string())
    } else {
        return Err(ApiError::Unprocessable(
            "unable to extract text from document via native parser, cloud ocr, or local ocr"
                .into(),
        ));
    };

    // Fail closed if file inspection blocks AI use of extracted text.
    let inspection = lumiere_file_inspection::inspect_text(&extracted_text)
        .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
    if !inspection.ai_allowed {
        return Err(ApiError::Unprocessable(
            "extracted document text is retained for manual use; ai triage is withheld".into(),
        ));
    }

    let allowed_targets = allowed_targets_for_actor(context.field_access());
    let secret = gateway_secret()?;
    let triage_resp = state
        .http
        .post(format!(
            "{}/v1/internal/documents/triage",
            state.config.ai_gateway_url.trim_end_matches('/')
        ))
        .timeout(Duration::from_secs(60))
        .header(GATEWAY_SECRET_HEADER, secret)
        .headers(actor_headers)
        .json(&json!({
            "organizationId": organization_id,
            "companyId": company_id,
            "documentId": body.document_id,
            "versionId": document.current_version_id,
            "sourceSha256": document.checksum,
            "fileName": document.file_name,
            "contentType": blob.content_type,
            "extractedText": extracted_text,
            "pages": pages_json,
            "ocrDiagnostics": ocr_diagnostics,
            "allowedTargets": allowed_targets,
        }))
        .send()
        .await
        .map_err(ApiError::unavailable)?;

    let status = StatusCode::from_u16(triage_resp.status().as_u16())
        .map_err(|error| ApiError::Internal(format!("invalid gateway status: {error}")))?;
    if !status.is_success() {
        return Err(match status {
            StatusCode::BAD_REQUEST => {
                ApiError::BadRequest("document triage request was rejected".into())
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                ApiError::Forbidden("document triage is not permitted for this actor".into())
            }
            _ => ApiError::Unavailable("document triage service is unavailable".into()),
        });
    }
    let proposal: Value = triage_resp.json().await.map_err(|error| {
        ApiError::Internal(format!("invalid triage proposal response: {error}"))
    })?;

    let (grounding, guardrails) = build_grounding_and_guardrails(
        &context,
        organization_id,
        company_id,
        body.document_id,
        &document.checksum,
        &proposal,
    )
    .await;

    let multi_doc = proposal
        .get("multiDocumentWarning")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let warnings = summarize_warnings(&guardrails, multi_doc);

    let processing_job_id = try_record_processing_job(
        &state,
        &session,
        &context,
        organization_id,
        company_id,
        body.document_id,
        document.current_version_id,
        &proposal,
    )
    .await;

    let preview_text: String = extracted_text
        .chars()
        .take(MAX_PREVIEW_TEXT_CHARS)
        .collect();
    let page_count = ocr_diagnostics.pages_processed;

    Ok(Json(DocumentTriageAnalysis {
        document_id: body.document_id,
        version_id: document.current_version_id,
        company_id,
        source_sha256: document.checksum.clone(),
        checksum: document.checksum,
        file_name: document.file_name,
        content_type: blob.content_type.clone(),
        mime_type: blob.content_type,
        object_key: blob.object_key,
        page_count,
        extracted_text: preview_text,
        processor,
        ocr_diagnostics,
        allowed_targets,
        proposal,
        grounding,
        guardrails,
        warnings,
        processing_job_id,
    }))
}

fn validate_iso_date(field: &str, value: &str) -> Result<(), ApiError> {
    NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| ApiError::BadRequest(format!("{field} must be YYYY-MM-DD")))
}

fn compile_target_params(
    target: &str,
    payload: Value,
    document_id: u64,
    document: &CurrentDocumentRow,
    object_key: &str,
) -> Result<CompiledPlanTarget, ApiError> {
    match target {
        "vendor_bill" => {
            let parsed: VendorBillPlanPayload = serde_json::from_value(payload)
                .map_err(|e| ApiError::BadRequest(format!("invalid vendor_bill payload: {e}")))?;
            if parsed.partner_id == 0
                || parsed.journal_id == 0
                || parsed.currency_id == 0
                || parsed.counterpart_account_id == 0
            {
                return Err(ApiError::BadRequest(
                    "vendor_bill requires positive partnerId, journalId, currencyId, and counterpartAccountId"
                        .into(),
                ));
            }
            validate_iso_date("invoiceDate", &parsed.invoice_date)?;
            if let Some(due) = parsed.invoice_date_due.as_deref() {
                if !due.trim().is_empty() {
                    validate_iso_date("invoiceDateDue", due)?;
                }
            }
            if parsed.lines.is_empty() {
                return Err(ApiError::BadRequest(
                    "vendor_bill requires at least one line".into(),
                ));
            }
            let mut total_major = 0.0_f64;
            let mut normalized_lines = Vec::with_capacity(parsed.lines.len());
            for line in &parsed.lines {
                if line.account_id == 0
                    || line.name.trim().is_empty()
                    || !line.quantity.is_finite()
                    || line.quantity <= 0.0
                    || !line.price_unit.is_finite()
                    || line.price_unit < 0.0
                    || !line.discount.is_finite()
                    || !(0.0..=100.0).contains(&line.discount)
                {
                    return Err(ApiError::BadRequest(
                        "vendor_bill line has invalid accountId, name, quantity, priceUnit, or discount"
                            .into(),
                    ));
                }
                total_major += line.quantity * line.price_unit * (1.0 - line.discount / 100.0);
                normalized_lines.push(json!({
                    "accountId": line.account_id,
                    "name": line.name.trim(),
                    "quantity": line.quantity,
                    "priceUnit": line.price_unit,
                    "discount": line.discount,
                    "taxIds": line.tax_ids,
                }));
            }
            let primary_params = json!({
                "journalId": parsed.journal_id,
                "moveType": "InInvoice",
                "currencyId": parsed.currency_id,
                "partnerId": parsed.partner_id,
                "counterpartAccountId": parsed.counterpart_account_id,
                "date": parsed.invoice_date.trim(),
                "invoiceDate": parsed.invoice_date.trim(),
                "invoiceDateDue": parsed.invoice_date_due.as_deref().filter(|s| !s.trim().is_empty()),
                "ref": parsed.reference.as_deref().filter(|s| !s.trim().is_empty()),
                "lines": normalized_lines,
                "metadata": parsed.metadata,
            });
            let link_params = json!({
                "documentId": document_id,
                "resModel": "account_move",
                "partnerId": parsed.partner_id,
            });
            Ok(CompiledPlanTarget {
                primary_command: Some("create_manual_invoice"),
                primary_params: Some(primary_params),
                link_params: Some(link_params),
                currency_id: Some(parsed.currency_id),
                total_major: Some(total_major),
                attach_res_target: None,
            })
        }
        "employee_expense" => {
            let parsed: EmployeeExpensePlanPayload =
                serde_json::from_value(payload).map_err(|e| {
                    ApiError::BadRequest(format!("invalid employee_expense payload: {e}"))
                })?;
            if parsed.employee_id == 0
                || parsed.currency_id == 0
                || parsed.name.trim().is_empty()
                || !parsed.unit_amount.is_finite()
                || parsed.unit_amount <= 0.0
                || !parsed.quantity.is_finite()
                || parsed.quantity <= 0.0
            {
                return Err(ApiError::BadRequest(
                    "employee_expense requires positive employeeId, currencyId, name, unitAmount, and quantity"
                        .into(),
                ));
            }
            validate_iso_date("date", &parsed.date)?;
            let payment_mode = match parsed.payment_mode.as_deref() {
                None | Some("OutOfPocket") => "OutOfPocket",
                Some("CorporateCard") => "CorporateCard",
                Some(_) => {
                    return Err(ApiError::BadRequest(
                        "paymentMode must be OutOfPocket or CorporateCard".into(),
                    ));
                }
            };
            let description = parsed
                .notes
                .as_deref()
                .or(parsed.reference.as_deref())
                .filter(|s| !s.trim().is_empty());
            let primary_params = json!({
                "receipt": {
                    "employeeId": parsed.employee_id,
                    "storageKey": object_key,
                    "contentHash": document.checksum,
                    "fileName": document.file_name,
                    "mimeType": document.mimetype,
                },
                "expense": {
                    "employeeId": parsed.employee_id,
                    "name": parsed.name.trim(),
                    "date": parsed.date.trim(),
                    "unitAmount": parsed.unit_amount,
                    "quantity": parsed.quantity,
                    "currencyId": parsed.currency_id,
                    "productId": parsed.product_id,
                    "accountId": parsed.account_id,
                    "taxIds": parsed.tax_ids,
                    "paymentMode": payment_mode,
                    "description": description,
                    "sheetId": parsed.sheet_id,
                }
            });
            let link_params = json!({
                "documentId": document_id,
                "resModel": "hr_expense",
            });
            Ok(CompiledPlanTarget {
                primary_command: Some("create_expense_with_receipt"),
                primary_params: Some(primary_params),
                link_params: Some(link_params),
                currency_id: Some(parsed.currency_id),
                total_major: Some(parsed.unit_amount * parsed.quantity),
                attach_res_target: None,
            })
        }
        "attach_existing" => {
            let parsed: AttachExistingPlanPayload =
                serde_json::from_value(payload).map_err(|e| {
                    ApiError::BadRequest(format!("invalid attach_existing payload: {e}"))
                })?;
            if !ALLOWED_RES_MODELS.contains(&parsed.res_model.as_str()) || parsed.res_id == 0 {
                return Err(ApiError::BadRequest(
                    "attach_existing requires an allowed resModel and positive resId".into(),
                ));
            }
            let metadata = parsed
                .note
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|note| json!({ "triageNote": note.trim() }).to_string());
            let link_params = json!({
                "documentId": document_id,
                "resModel": parsed.res_model,
                "resId": parsed.res_id,
                "metadata": metadata,
            });
            Ok(CompiledPlanTarget {
                primary_command: Some("update_document"),
                primary_params: None,
                link_params: Some(link_params),
                currency_id: None,
                total_major: None,
                attach_res_target: Some((parsed.res_model, parsed.res_id)),
            })
        }
        "reference_only" => {
            let parsed: ReferenceOnlyPlanPayload =
                serde_json::from_value(payload).map_err(|e| {
                    ApiError::BadRequest(format!("invalid reference_only payload: {e}"))
                })?;
            let metadata = if parsed.note.is_some() || parsed.index_language.is_some() {
                Some(
                    json!({
                        "triageNote": parsed.note,
                        "indexLanguage": parsed.index_language,
                    })
                    .to_string(),
                )
            } else {
                None
            };
            let link_params = json!({
                "documentId": document_id,
                "folderId": parsed.folder_id,
                "metadata": metadata,
            });
            Ok(CompiledPlanTarget {
                primary_command: Some("update_document"),
                primary_params: None,
                link_params: Some(link_params),
                currency_id: None,
                total_major: None,
                attach_res_target: None,
            })
        }
        other => Err(ApiError::BadRequest(format!(
            "unsupported document triage target '{other}'"
        ))),
    }
}

async fn resolve_currency_code(
    context: &TrustedOperationContext,
    organization_id: u64,
    currency_id: u64,
) -> Option<String> {
    let rows = context
        .client()
        .query_sql_sats(&format!(
            "SELECT code FROM currency WHERE organization_id = {organization_id} AND id = {currency_id} LIMIT 1"
        ))
        .await
        .ok()?;
    rows.first().and_then(|r| row_text(r, "code", "code"))
}

async fn compile_triage_plan(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    Json(body): Json<CompileTriagePlanBody>,
) -> Result<Json<Value>, ApiError> {
    if body.company_id == 0 || body.document_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId and documentId must be positive integers".into(),
        ));
    }
    if body.version_id.is_some_and(|v| v == 0) {
        return Err(ApiError::BadRequest(
            "versionId must be a positive integer".into(),
        ));
    }
    if body
        .source_sha256
        .as_deref()
        .is_some_and(|sha| !is_sha256_hex(sha))
    {
        return Err(ApiError::BadRequest(
            "sourceSha256 must be a 64-character lowercase hex digest".into(),
        ));
    }

    let api_token = presented_api_token(&headers, &cookies)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    require_target_permissions(context.field_access(), &body.target)?;

    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(body.company_id),
        "document triage plan company scope mismatch",
    )
    .await?;

    let current = load_current_document(&context, organization_id, body.document_id).await?;
    verify_current_document_version(
        &current,
        company_id,
        body.version_id,
        body.source_sha256.as_deref(),
    )?;

    let blob =
        read_authorized_document_blob(&state, &session, company_id, body.document_id, &current.url)
            .await?;
    if blob.checksum != current.checksum {
        return Err(ApiError::Conflict(
            "document blob checksum changed; re-run document triage".into(),
        ));
    }

    let raw_payload = body.resolve_raw_payload()?;
    let compiled = compile_target_params(
        &body.target,
        raw_payload,
        body.document_id,
        &current,
        &blob.object_key,
    )?;

    // For `attach_existing`, confirm the target record exists in this organization.
    if let Some((res_model, res_id)) = &compiled.attach_res_target {
        let table = if res_model == "document_folder" {
            "doc_folder"
        } else {
            res_model.as_str()
        };
        let existing = context
            .client()
            .query_sql_sats(&format!(
                "SELECT id FROM {table} WHERE organization_id = {organization_id} AND id = {res_id} LIMIT 1"
            ))
            .await
            .map_err(ApiError::internal)?;
        if existing.is_empty() {
            return Err(ApiError::NotFound(format!(
                "target {res_model} #{res_id} not found in organization"
            )));
        }
    }

    let monetary_impact = match (compiled.total_major, compiled.currency_id) {
        (Some(amount), Some(curr_id)) if amount.is_finite() && amount > 0.0 => {
            let code = resolve_currency_code(&context, organization_id, curr_id)
                .await
                .unwrap_or_else(|| "USD".into());
            Some(json!({
                "amountMinor": (amount * 100.0).round() as i64,
                "currency": code,
                "direction": "debit",
            }))
        }
        _ => None,
    };

    let actor_headers = ActorContext::new(
        context.actor_identity(),
        &api_token,
        organization_id,
        company_id,
    )
    .and_then(|actor| actor.headers())
    .map_err(|_| ApiError::Unauthorized)?;

    let plan_id = format!(
        "doc-triage-{}-{}-{}",
        body.document_id,
        current.current_version_id,
        uuid::Uuid::new_v4()
    );
    let mut plan_request = json!({
        "flow": "document_triage",
        "planId": plan_id,
        "organizationId": organization_id,
        "companyId": company_id,
        "runId": 1,
        "actorIdentity": context.actor_identity(),
        "target": body.target,
        "documentId": body.document_id,
        "versionId": current.current_version_id,
        "fileName": current.file_name,
        "sourceSha256": current.checksum,
    });
    if let Some(obj) = plan_request.as_object_mut() {
        if let Some(cmd) = compiled.primary_command {
            obj.insert("primaryCommand".into(), json!(cmd));
        }
        if let Some(params) = compiled.primary_params {
            obj.insert("primaryParams".into(), params);
        }
        if let Some(link) = compiled.link_params {
            obj.insert("linkParams".into(), link);
        }
        if let Some(impact) = monetary_impact {
            obj.insert("monetaryImpact".into(), impact);
        }
    }

    let response = state
        .http
        .post(format!(
            "{}/v1/internal/harness/reviewed-plans",
            state.config.ai_gateway_url.trim_end_matches('/')
        ))
        .timeout(Duration::from_secs(30))
        .header(GATEWAY_SECRET_HEADER, gateway_secret()?)
        .headers(actor_headers)
        .json(&plan_request)
        .send()
        .await
        .map_err(ApiError::unavailable)?;

    let status = StatusCode::from_u16(response.status().as_u16())
        .map_err(|error| ApiError::Internal(format!("invalid gateway status: {error}")))?;
    if !status.is_success() {
        return Err(match status {
            StatusCode::BAD_REQUEST => {
                ApiError::BadRequest("reviewed triage plan request was rejected".into())
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                ApiError::Forbidden("creating a reviewed triage plan is not permitted".into())
            }
            StatusCode::CONFLICT => {
                ApiError::Conflict("reviewed triage plan conflicted with existing state".into())
            }
            _ => ApiError::Unavailable("reviewed plan service is unavailable".into()),
        });
    }
    let saved: Value = response
        .json()
        .await
        .map_err(|error| ApiError::Internal(format!("invalid reviewed plan response: {error}")))?;

    Ok(Json(saved))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arithmetic_mismatch_detects_line_and_total_discrepancies_beyond_tolerance() {
        assert!(
            check_arithmetic_mismatch(&[50.0, 50.0], Some(100.0), Some(18.0), Some(118.0))
                .is_none()
        );
        assert!(
            check_arithmetic_mismatch(&[50.0, 50.01], Some(100.0), Some(18.0), Some(118.0))
                .is_none()
        );

        let line_err =
            check_arithmetic_mismatch(&[50.0, 40.0], Some(100.0), Some(18.0), Some(118.0))
                .expect("line sum mismatch");
        assert_eq!(line_err.kind, "line_sum_vs_subtotal");
        assert!((line_err.difference - 10.0).abs() < 1e-6);

        let total_err =
            check_arithmetic_mismatch(&[50.0, 50.0], Some(100.0), Some(18.0), Some(125.0))
                .expect("total mismatch");
        assert_eq!(total_err.kind, "subtotal_plus_tax_vs_total");
        assert!((total_err.difference - 7.0).abs() < 1e-6);
    }

    #[test]
    fn vendor_ranking_prefers_exact_tax_id_over_fuzzy_name_overlap() {
        let rows = vec![
            json!({
                "id": 10,
                "company_id": {"some": 2},
                "display_name": "Kigali Office Supplies Ltd",
                "tax_id": {"some": "999999999"},
                "is_vendor": true,
                "deleted_at": {"none": []}
            }),
            json!({
                "id": 20,
                "company_id": {"some": 2},
                "display_name": "KOS Trading SARL",
                "tax_id": {"some": "102938475"},
                "is_vendor": true,
                "deleted_at": {"none": []}
            }),
            json!({
                "id": 30,
                "company_id": {"some": 99},
                "display_name": "Cross Company Vendor",
                "tax_id": {"some": "102938475"},
                "is_vendor": true,
                "deleted_at": {"none": []}
            }),
        ];

        let ranked = rank_vendor_candidates(
            &rows,
            1,
            2,
            Some("Kigali Office Supplies"),
            Some("102-938-475"),
        );
        assert_eq!(ranked.len(), 2, "cross-company vendor must be excluded");
        assert_eq!(ranked[0].record_id, 20, "exact TIN match must rank first");
        assert_eq!(ranked[0].score, 100);
        assert_eq!(ranked[1].record_id, 10, "name match must rank second");
        assert!(ranked[1].score >= 70);
    }

    #[test]
    fn duplicate_detection_flags_linked_files_receipts_and_existing_bills() {
        let sha = "a".repeat(64);
        let docs = vec![
            json!({
                "id": 1,
                "company_id": {"some": 2},
                "name": "Current Doc",
                "checksum": {"some": sha},
                "res_model": {"none": []},
                "is_deleted": false
            }),
            json!({
                "id": 2,
                "company_id": {"some": 2},
                "name": "Linked Bill PDF",
                "checksum": {"some": sha},
                "res_model": {"some": "account_move"},
                "res_id": {"some": 77},
                "is_deleted": false
            }),
        ];
        let receipts = vec![json!({
            "id": 9,
            "company_id": 2,
            "file_name": {"some": "receipt.jpg"},
            "content_hash": {"some": sha}
        })];

        let file_dups = detect_duplicate_files(1, 2, &sha, &docs, &receipts);
        assert_eq!(file_dups.len(), 2);
        assert_eq!(file_dups[0].record_id, 2);
        assert_eq!(file_dups[0].res_model.as_deref(), Some("account_move"));
        assert_eq!(file_dups[1].source_kind, "hr_expense_receipt");

        let signals = ExtractedSignals {
            invoice_number: Some("INV-2026-42".into()),
            grand_total: Some(118_000.0),
            ..ExtractedSignals::default()
        };
        let moves = vec![json!({
            "id": 500,
            "company_id": 2,
            "name": "BILL/2026/001",
            "ref_": {"some": "INV-2026-42"},
            "partner_id": {"some": 20},
            "state": {"Posted": []},
            "amount_total": 118_000.0
        })];
        let biz_dups = detect_duplicate_business_records(2, &signals, Some(20), &moves, &[]);
        assert_eq!(biz_dups.len(), 1);
        assert_eq!(biz_dups[0].record_id, 500);
    }

    #[test]
    fn stale_version_or_checksum_returns_conflict() {
        let current = CurrentDocumentRow {
            company_id: 2,
            current_version_id: 12,
            file_name: "bill.pdf".into(),
            url: "blob://org/1/obj".into(),
            checksum: "a".repeat(64),
            mimetype: "application/pdf".into(),
            is_deleted: false,
        };

        assert!(
            verify_current_document_version(&current, 2, Some(12), Some(&"a".repeat(64))).is_ok()
        );
        assert!(matches!(
            verify_current_document_version(&current, 2, Some(11), Some(&"a".repeat(64))),
            Err(ApiError::Conflict(_))
        ));
        assert!(matches!(
            verify_current_document_version(&current, 2, Some(12), Some(&"b".repeat(64))),
            Err(ApiError::Conflict(_))
        ));
        assert!(matches!(
            verify_current_document_version(&current, 99, Some(12), Some(&"a".repeat(64))),
            Err(ApiError::NotFound(_))
        ));
    }

    #[test]
    fn target_payload_compilation_matches_harness_plan_adapters_and_reuses_dms_blob() {
        let current = CurrentDocumentRow {
            company_id: 2,
            current_version_id: 12,
            file_name: "receipt.jpg".into(),
            url: "blob://org/1/obj".into(),
            checksum: "c".repeat(64),
            mimetype: "image/jpeg".into(),
            is_deleted: false,
        };

        let exp = compile_target_params(
            "employee_expense",
            json!({
                "employeeId": 5,
                "description": "Client Lunch",
                "date": "2026-08-12",
                "unitAmount": 18500.0,
                "quantity": 1.0,
                "currencyId": 1,
                "categoryId": 9
            }),
            42,
            &current,
            "org-1/default/obj-99",
        )
        .expect("valid employee expense");
        assert_eq!(exp.primary_command, Some("create_expense_with_receipt"));
        let params = exp.primary_params.expect("primary params");
        assert_eq!(params["receipt"]["storageKey"], "org-1/default/obj-99");
        assert_eq!(params["receipt"]["contentHash"], "c".repeat(64));
        assert_eq!(params["expense"]["name"], "Client Lunch");
        assert_eq!(params["expense"]["productId"], 9);
        assert_eq!(params["expense"]["paymentMode"], "OutOfPocket");

        let bill = compile_target_params(
            "vendor_bill",
            json!({
                "partnerId": 10,
                "journalId": 2,
                "payableAccountId": 40,
                "currencyId": 1,
                "invoiceDate": "2026-08-10",
                "dueDate": "2026-09-09",
                "reference": "INV-42",
                "lines": [{
                    "description": "Paper Reams",
                    "expenseAccountId": 55,
                    "quantity": 10.0,
                    "unitPrice": 5000.0,
                    "discount": 0.0,
                    "taxIds": [3]
                }]
            }),
            42,
            &current,
            "org-1/default/obj-99",
        )
        .expect("valid vendor bill");
        assert_eq!(bill.primary_command, Some("create_manual_invoice"));
        let bill_params = bill.primary_params.expect("bill primary params");
        assert_eq!(bill_params["moveType"], "InInvoice");
        assert_eq!(bill_params["counterpartAccountId"], 40);
        assert_eq!(bill_params["lines"][0]["accountId"], 55);
        assert_eq!(bill_params["lines"][0]["name"], "Paper Reams");

        assert!(matches!(
            compile_target_params(
                "attach_existing",
                json!({ "resModel": "delete_company", "resId": 1 }),
                42,
                &current,
                "obj"
            ),
            Err(ApiError::BadRequest(_))
        ));

        assert!(matches!(
            compile_target_params(
                "vendor_bill",
                json!({
                    "partnerId": 10,
                    "journalId": 2,
                    "currencyId": 1,
                    "counterpartAccountId": 40,
                    "invoiceDate": "2026-08-10",
                    "lines": []
                }),
                42,
                &current,
                "obj"
            ),
            Err(ApiError::BadRequest(_))
        ));
    }
}
