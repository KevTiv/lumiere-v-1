//! Explicit attachment review & quarantine gating for WhatsApp media receipts.
//! Unreviewed, unsafe, infected, or oversized attachments cannot be linked into
//! closing board or ERP records until explicitly cleared by an authorized reviewer.
use std::{
    collections::BTreeMap,
    sync::{Arc, OnceLock, RwLock},
};

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower_cookies::Cookies;

use super::operator::source;
use crate::{error::ApiError, state::AppState};

pub(crate) const MAX_ATTACHMENT_BYTES: usize = 4 * 1024 * 1024;
const ALLOWED_MIMES: &[&str] = &["image/jpeg", "image/png", "image/webp", "application/pdf"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AttachmentScanState {
    Pending,
    Clean,
    Infected,
    Unavailable,
    Invalid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AttachmentReviewStatus {
    Quarantined,
    Approved,
    Rejected,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AttachmentAuditEntry {
    pub revision: u32,
    pub action: String,
    pub actor_id: String,
    pub reason: String,
    pub recorded_at_epoch: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AttachmentRecord {
    pub attachment_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub source_message_id: String,
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: usize,
    pub sha256: String,
    pub scan_state: AttachmentScanState,
    pub review_status: AttachmentReviewStatus,
    pub quarantine_reason: Option<String>,
    pub revision: u32,
    pub reviewed_by: Option<String>,
    pub audit: Vec<AttachmentAuditEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AttachmentGateError {
    NotFound,
    ScopeMismatch,
    UnreviewedQuarantined(String),
    Rejected,
    UnsafeOrOversized(String),
    ScanNotClean(AttachmentScanState),
    DigestMismatch,
}

impl std::fmt::Display for AttachmentGateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "attachment not found"),
            Self::ScopeMismatch => write!(f, "attachment belongs to another scope"),
            Self::UnreviewedQuarantined(reason) => {
                write!(f, "attachment is quarantined pending review: {reason}")
            }
            Self::Rejected => write!(f, "attachment was rejected during review"),
            Self::UnsafeOrOversized(reason) => {
                write!(f, "attachment failed safety checks: {reason}")
            }
            Self::ScanNotClean(state) => write!(f, "attachment scan is not clean: {state:?}"),
            Self::DigestMismatch => write!(f, "attachment digest does not match reviewed copy"),
        }
    }
}

pub(crate) fn valid_file_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 180
        && trimmed == name
        && !matches!(trimmed, "." | "..")
        && !trimmed.contains(['/', '\\', '\0'])
        && !trimmed.chars().any(char::is_control)
}

pub(crate) fn magic_bytes_match(mime_type: &str, bytes: &[u8]) -> bool {
    match mime_type {
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        _ => false,
    }
}

pub(crate) fn validate_attachment_safety(
    file_name: &str,
    mime_type: &str,
    size_bytes: usize,
    bytes: Option<&[u8]>,
) -> Result<(), String> {
    if !valid_file_name(file_name) {
        return Err("unsafe_filename".into());
    }
    if !ALLOWED_MIMES.contains(&mime_type) {
        return Err("unsupported_mime_type".into());
    }
    if size_bytes == 0 || size_bytes > MAX_ATTACHMENT_BYTES {
        return Err("attachment_size_out_of_bounds".into());
    }
    if let Some(raw) = bytes {
        if raw.len() != size_bytes {
            return Err("attachment_size_mismatch".into());
        }
        if !magic_bytes_match(mime_type, raw) {
            return Err("magic_bytes_mismatch".into());
        }
    }
    Ok(())
}

/// Hard gate called before linking any WhatsApp attachment into daily closing or ERP records.
pub(crate) fn require_attachment_cleared_for_link(
    record: &AttachmentRecord,
    organization_id: u64,
    company_id: u64,
    expected_sha256: Option<&str>,
) -> Result<(), AttachmentGateError> {
    if record.organization_id != organization_id || record.company_id != company_id {
        return Err(AttachmentGateError::ScopeMismatch);
    }
    if let Err(reason) = validate_attachment_safety(
        &record.file_name,
        &record.mime_type,
        record.size_bytes,
        None,
    ) {
        return Err(AttachmentGateError::UnsafeOrOversized(reason));
    }
    if record.scan_state != AttachmentScanState::Clean {
        return Err(AttachmentGateError::ScanNotClean(record.scan_state));
    }
    match record.review_status {
        AttachmentReviewStatus::Quarantined => Err(AttachmentGateError::UnreviewedQuarantined(
            record
                .quarantine_reason
                .clone()
                .unwrap_or_else(|| "awaiting_operator_review".into()),
        )),
        AttachmentReviewStatus::Rejected => Err(AttachmentGateError::Rejected),
        AttachmentReviewStatus::Approved => {
            if let Some(expected) = expected_sha256 {
                if record.sha256 != expected {
                    return Err(AttachmentGateError::DigestMismatch);
                }
            }
            Ok(())
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct AttachmentReviewStore {
    records: BTreeMap<(u64, u64, String), AttachmentRecord>,
}

impl AttachmentReviewStore {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn register(
        &mut self,
        organization_id: u64,
        company_id: u64,
        attachment_id: &str,
        source_message_id: &str,
        file_name: &str,
        mime_type: &str,
        size_bytes: usize,
        bytes: Option<&[u8]>,
        sha256_override: Option<&str>,
        scan_state: AttachmentScanState,
        actor_id: &str,
        now_epoch: u64,
    ) -> Result<AttachmentRecord, ApiError> {
        if organization_id == 0
            || company_id == 0
            || attachment_id.trim().is_empty()
            || source_message_id.trim().is_empty()
        {
            return Err(ApiError::BadRequest("invalid attachment scope".into()));
        }
        let sha256 = match (bytes, sha256_override) {
            (Some(raw), _) => hex::encode(Sha256::digest(raw)),
            (None, Some(hex_digest))
                if hex_digest.len() == 64 && hex_digest.bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                hex_digest.to_ascii_lowercase()
            }
            _ => {
                return Err(ApiError::BadRequest(
                    "attachment content or 64-char sha256 digest is required".into(),
                ));
            }
        };

        let safety_issue =
            validate_attachment_safety(file_name, mime_type, size_bytes, bytes).err();
        let effective_scan = if safety_issue.is_some() {
            AttachmentScanState::Invalid
        } else {
            scan_state
        };
        let quarantine_reason = safety_issue.or_else(|| match effective_scan {
            AttachmentScanState::Clean => Some("awaiting_operator_review".into()),
            AttachmentScanState::Pending => Some("malware_scan_pending".into()),
            AttachmentScanState::Infected => Some("malware_detected".into()),
            AttachmentScanState::Unavailable => Some("malware_scanner_unavailable".into()),
            AttachmentScanState::Invalid => Some("invalid_attachment_payload".into()),
        });

        let key = (organization_id, company_id, attachment_id.to_owned());
        if let Some(existing) = self.records.get(&key) {
            if existing.sha256 == sha256 && existing.source_message_id == source_message_id {
                return Ok(existing.clone());
            }
            return Err(ApiError::Conflict(
                "attachment identifier already exists with different content".into(),
            ));
        }

        let record = AttachmentRecord {
            attachment_id: attachment_id.to_owned(),
            organization_id,
            company_id,
            source_message_id: source_message_id.to_owned(),
            file_name: file_name.to_owned(),
            mime_type: mime_type.to_owned(),
            size_bytes,
            sha256,
            scan_state: effective_scan,
            review_status: AttachmentReviewStatus::Quarantined,
            quarantine_reason: quarantine_reason.clone(),
            revision: 1,
            reviewed_by: None,
            audit: vec![AttachmentAuditEntry {
                revision: 1,
                action: "quarantined".into(),
                actor_id: actor_id.to_owned(),
                reason: quarantine_reason.unwrap_or_else(|| "quarantined_on_intake".into()),
                recorded_at_epoch: now_epoch,
            }],
        };
        self.records.insert(key, record.clone());
        Ok(record)
    }

    pub(crate) fn update_scan_state(
        &mut self,
        organization_id: u64,
        company_id: u64,
        attachment_id: &str,
        scan_state: AttachmentScanState,
        actor_id: &str,
        now_epoch: u64,
    ) -> Result<AttachmentRecord, ApiError> {
        let key = (organization_id, company_id, attachment_id.to_owned());
        let record = self
            .records
            .get_mut(&key)
            .ok_or_else(|| ApiError::NotFound("attachment not found".into()))?;
        record.scan_state = scan_state;
        if scan_state != AttachmentScanState::Clean {
            record.review_status = AttachmentReviewStatus::Quarantined;
            record.quarantine_reason = Some(format!("scan_state_{scan_state:?}").to_lowercase());
        } else if record.review_status == AttachmentReviewStatus::Quarantined {
            record.quarantine_reason = Some("awaiting_operator_review".into());
        }
        record.revision = record.revision.saturating_add(1);
        record.audit.push(AttachmentAuditEntry {
            revision: record.revision,
            action: "scan_updated".into(),
            actor_id: actor_id.to_owned(),
            reason: format!("scan_state={scan_state:?}"),
            recorded_at_epoch: now_epoch,
        });
        Ok(record.clone())
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn review(
        &mut self,
        organization_id: u64,
        company_id: u64,
        attachment_id: &str,
        expected_revision: u32,
        approve: bool,
        actor_id: &str,
        reason: &str,
        now_epoch: u64,
    ) -> Result<AttachmentRecord, ApiError> {
        let trimmed_reason = reason.trim();
        if trimmed_reason.is_empty()
            || trimmed_reason.len() > 500
            || trimmed_reason.contains('\0')
            || actor_id.trim().is_empty()
        {
            return Err(ApiError::BadRequest(
                "a review reason of up to 500 characters is required".into(),
            ));
        }
        let key = (organization_id, company_id, attachment_id.to_owned());
        let record = self
            .records
            .get_mut(&key)
            .ok_or_else(|| ApiError::NotFound("attachment not found".into()))?;
        if record.revision != expected_revision {
            return Err(ApiError::Conflict(
                "attachment changed; refresh before submitting review".into(),
            ));
        }
        if approve {
            if let Err(issue) = validate_attachment_safety(
                &record.file_name,
                &record.mime_type,
                record.size_bytes,
                None,
            ) {
                return Err(ApiError::Conflict(format!(
                    "unsafe or oversized attachment cannot be approved: {issue}"
                )));
            }
            if record.scan_state != AttachmentScanState::Clean {
                return Err(ApiError::Conflict(
                    "attachment requires a clean malware scan before approval".into(),
                ));
            }
            record.review_status = AttachmentReviewStatus::Approved;
            record.quarantine_reason = None;
        } else {
            record.review_status = AttachmentReviewStatus::Rejected;
            record.quarantine_reason = Some(trimmed_reason.to_owned());
        }
        record.revision = record.revision.saturating_add(1);
        record.reviewed_by = Some(actor_id.to_owned());
        record.audit.push(AttachmentAuditEntry {
            revision: record.revision,
            action: if approve { "approved" } else { "rejected" }.into(),
            actor_id: actor_id.to_owned(),
            reason: trimmed_reason.to_owned(),
            recorded_at_epoch: now_epoch,
        });
        Ok(record.clone())
    }

    pub(crate) fn verify_for_link(
        &self,
        organization_id: u64,
        company_id: u64,
        attachment_id: &str,
        expected_sha256: Option<&str>,
    ) -> Result<&AttachmentRecord, AttachmentGateError> {
        let key = (organization_id, company_id, attachment_id.to_owned());
        let record = self
            .records
            .get(&key)
            .ok_or(AttachmentGateError::NotFound)?;
        require_attachment_cleared_for_link(record, organization_id, company_id, expected_sha256)?;
        Ok(record)
    }

    pub(crate) fn list(&self, organization_id: u64, company_id: u64) -> Vec<AttachmentRecord> {
        self.records
            .values()
            .filter(|rec| rec.organization_id == organization_id && rec.company_id == company_id)
            .cloned()
            .collect()
    }
}

pub(crate) fn shared_store() -> &'static RwLock<AttachmentReviewStore> {
    static STORE: OnceLock<RwLock<AttachmentReviewStore>> = OnceLock::new();
    STORE.get_or_init(|| RwLock::new(AttachmentReviewStore::default()))
}

fn now_epoch() -> u64 {
    chrono::Utc::now().timestamp().max(0) as u64
}

fn private_json(value: Value) -> (HeaderMap, Json<Value>) {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    (headers, Json(value))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScopeQuery {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegisterAttachmentRequest {
    company_id: u64,
    attachment_id: String,
    source_message_id: String,
    file_name: String,
    mime_type: String,
    size_bytes: usize,
    sha256: String,
    scan_state: AttachmentScanState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewAttachmentRequest {
    company_id: u64,
    expected_revision: u32,
    decision: String,
    reason: String,
}

async fn list_attachments(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<ScopeQuery>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, scope.company_id, false).await?;
    let items = shared_store()
        .read()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?
        .list(context.organization_id(), scope.company_id);
    Ok(private_json(json!({ "attachments": items })))
}

async fn register_attachment(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<RegisterAttachmentRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, req.company_id, false).await?;
    if !stdb_auth::permission_allowed(context.field_access(), "operational_message", "create") {
        return Err(ApiError::Forbidden(
            "attachment intake requires operational_message:create".into(),
        ));
    }
    let record = shared_store()
        .write()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?
        .register(
            context.organization_id(),
            req.company_id,
            &req.attachment_id,
            &req.source_message_id,
            &req.file_name,
            &req.mime_type,
            req.size_bytes,
            None,
            Some(&req.sha256),
            req.scan_state,
            context.actor_identity(),
            now_epoch(),
        )?;
    Ok(private_json(json!({ "attachment": record })))
}

async fn review_attachment(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(attachment_id): Path<String>,
    Json(req): Json<ReviewAttachmentRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, req.company_id, false).await?;
    if !stdb_auth::permission_allowed(context.field_access(), "integrations", "write") {
        return Err(ApiError::Forbidden(
            "attachment review requires integrations:write".into(),
        ));
    }
    let approve = match req.decision.as_str() {
        "approve" => true,
        "reject" => false,
        _ => {
            return Err(ApiError::BadRequest(
                "decision must be approve or reject".into(),
            ));
        }
    };
    let record = shared_store()
        .write()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?
        .review(
            context.organization_id(),
            req.company_id,
            &attachment_id,
            req.expected_revision,
            approve,
            context.actor_identity(),
            &req.reason,
            now_epoch(),
        )?;
    Ok(private_json(json!({ "attachment": record })))
}

async fn verify_attachment_link(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(attachment_id): Path<String>,
    Query(scope): Query<ScopeQuery>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, scope.company_id, false).await?;
    let result = shared_store()
        .read()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?
        .verify_for_link(
            context.organization_id(),
            scope.company_id,
            &attachment_id,
            None,
        )
        .cloned();
    match result {
        Ok(record) => Ok(private_json(json!({
            "cleared": true,
            "attachmentId": record.attachment_id,
            "sha256": record.sha256,
            "revision": record.revision,
        }))),
        Err(err) => Err(ApiError::Conflict(err.to_string())),
    }
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/messaging/whatsapp/attachments",
            get(list_attachments).post(register_attachment),
        )
        .route(
            "/messaging/whatsapp/attachments/:attachment_id/review",
            post(review_attachment),
        )
        .route(
            "/messaging/whatsapp/attachments/:attachment_id/verify-link",
            get(verify_attachment_link),
        )
}
