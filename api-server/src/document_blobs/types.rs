use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{BlobInspectionReceipt, BlobPurpose, UploadRegistration};
use crate::document_blob_store::{self as storage, DocumentBlobStoreConfig};
use crate::error::ApiError;

pub(super) const MAX_UPLOAD_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB pilot cap

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BlobMeta {
    pub(super) organization_id: u64,
    pub(super) company_id: Option<u64>,
    pub(super) object_key: String,
    pub(super) file_name: String,
    pub(super) content_type: String,
    pub(super) expected_size: u64,
    pub(super) expected_checksum: Option<String>,
    pub(super) residency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_url: Option<String>,
    /// Set from the authenticated session, never supplied by a reservation caller.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) created_by: Option<String>,
    #[serde(default)]
    pub(super) purpose: BlobPurpose,
    /// Kept for compatibility with already archived server-generated output.
    #[serde(default)]
    pub(super) generated_pdf: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) generated_by: Option<String>,
    pub(super) completed: bool,
    pub(super) actual_size: Option<u64>,
    pub(super) actual_checksum: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) submission_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) registration: Option<UploadRegistration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) inspection: Option<BlobInspectionReceipt>,
}

impl BlobMeta {
    pub(super) fn creator_identity(&self) -> Option<&str> {
        self.created_by.as_deref().or_else(|| {
            if self.generated_pdf {
                self.generated_by.as_deref()
            } else {
                None
            }
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct PresignBody {
    pub(super) file_name: String,
    pub(super) content_type: String,
    pub(super) content_length: u64,
    pub(super) company_id: Option<u64>,
    /// Optional client-computed sha-256 hex; verified on complete when present.
    pub(super) checksum: Option<String>,
    /// Logical namespace only. The configured bucket determines physical residency.
    pub(super) residency: Option<String>,
    #[serde(default)]
    pub(super) purpose: BlobPurpose,
    pub(super) submission_id: Option<String>,
    pub(super) registration: Option<UploadRegistration>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PresignResponse {
    pub(super) object_key: String,
    pub(super) upload_url: String,
    pub(super) public_url: String,
    pub(super) headers: serde_json::Map<String, serde_json::Value>,
    pub(super) completed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct CompleteBody {
    pub(super) object_key: String,
    pub(super) checksum: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompleteResponse {
    pub(super) url: String,
    pub(super) object_key: String,
    pub(super) file_size: u64,
    pub(super) checksum: String,
    pub(super) mimetype: String,
    pub(super) file_name: String,
    pub(super) inspection: BlobInspectionReceipt,
}

#[derive(Debug, Deserialize)]
pub(super) struct ObjectPath {
    pub(super) organization_id: u64,
    pub(super) residency: String,
    pub(super) object_id: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BlobDownloadQuery {
    pub(super) sha256: Option<String>,
    pub(super) preview: Option<bool>,
    pub(super) document_id: Option<u64>,
    pub(super) version_id: Option<u64>,
    pub(super) company_id: Option<u64>,
}

#[derive(Clone, Copy)]
pub(super) enum BlobReadSelection {
    Any,
    Document(u64),
    Current(u64),
    Version { document_id: u64, version_id: u64 },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct NetworkImportBody {
    pub(super) company_id: u64,
    pub(super) source_url: String,
    pub(super) file_name: Option<String>,
}

pub(crate) struct CompletedBlob {
    pub object_key: String,
    pub content_type: String,
    pub checksum: String,
    pub source_url: Option<String>,
    pub bytes: Vec<u8>,
    pub inspection: BlobInspectionReceipt,
}

/// The immutable bytes produced by a server renderer, ready for document registration.
pub(crate) struct GeneratedPdfBlob {
    pub url: String,
    pub checksum: String,
    pub size: u64,
}

pub(super) fn sanitize_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("upload.bin");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.trim().is_empty() {
        "upload.bin".to_string()
    } else {
        cleaned
    }
}

pub(super) fn normalize_checksum(checksum: &str) -> Result<String, ApiError> {
    let c = checksum.trim().to_lowercase();
    if c.len() != 64 || !c.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err(ApiError::Unprocessable(
            "checksum must be a 64-character sha-256 hex digest".into(),
        ));
    }
    Ok(c)
}

pub(super) fn residency_segment(residency: Option<&str>) -> String {
    match residency.map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) if r.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') => {
            r.to_ascii_lowercase()
        }
        _ => "default".to_string(),
    }
}

pub(super) fn object_keys(
    organization_id: u64,
    object_id: &str,
    residency: &str,
) -> (String, String) {
    let key = format!("org-{organization_id}/{residency}/{object_id}");
    (format!("{key}.bin"), format!("{key}.meta.json"))
}

#[cfg(test)]
pub(super) fn object_paths(
    root: &Path,
    organization_id: u64,
    object_id: &str,
    residency: &str,
) -> (PathBuf, PathBuf) {
    let (binary, metadata) = object_keys(organization_id, object_id, residency);
    (root.join(binary), root.join(metadata))
}

pub(super) fn parse_object_key(object_key: &str) -> Result<(u64, String, String), ApiError> {
    // org-{id}/{residency}/{uuid}
    let parts: Vec<&str> = object_key.split('/').collect();
    if parts.len() != 3 {
        return Err(ApiError::Unprocessable("invalid object_key".into()));
    }
    let org_part = parts[0];
    if !org_part.starts_with("org-") {
        return Err(ApiError::Unprocessable(
            "invalid object_key org segment".into(),
        ));
    }
    let organization_id: u64 = org_part[4..]
        .parse()
        .map_err(|_| ApiError::Unprocessable("invalid object_key org id".into()))?;
    let residency = parts[1].to_string();
    let object_id = parts[2].to_string();
    if residency.is_empty()
        || residency.len() > 32
        || !residency
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err(ApiError::Unprocessable("invalid residency segment".into()));
    }
    if object_id.len() != 32 || !object_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ApiError::Unprocessable("invalid object_id".into()));
    }
    Ok((organization_id, residency, object_id))
}

pub(crate) fn managed_blob_url(
    expected_organization_id: u64,
    object_key: &str,
) -> Result<String, ApiError> {
    let (organization_id, residency, object_id) = parse_object_key(object_key)?;
    if organization_id != expected_organization_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }
    Ok(format!(
        "/api/documents/blobs/object/{organization_id}/{residency}/{object_id}"
    ))
}

pub(super) fn pinned_branding_reference(object_url: &str) -> Result<(&str, &str), ApiError> {
    let (url, checksum) = object_url.split_once("?sha256=").ok_or_else(|| {
        ApiError::Unprocessable("invoice logo requires a pinned SHA-256 content hash".into())
    })?;
    validate_pinned_checksum(checksum)?;
    Ok((url, checksum))
}

pub(super) fn validate_pinned_checksum(checksum: &str) -> Result<(), ApiError> {
    if checksum.len() != 64
        || !checksum
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    {
        return Err(ApiError::Unprocessable(
            "invalid pinned SHA-256 content hash".into(),
        ));
    }
    Ok(())
}

pub(super) fn completed_blob_key(object_url: &str) -> Result<String, ApiError> {
    const PREFIX: &str = "/api/documents/blobs/object/";
    let key = object_url.strip_prefix(PREFIX).ok_or_else(|| {
        ApiError::Conflict("document version does not name a managed blob".into())
    })?;
    // Object URLs use `/object/7/...`; storage keys use `org-7/...`.
    // Keep support for previously stored key-form URLs without accepting arbitrary URLs.
    Ok(if key.starts_with("org-") {
        key.to_string()
    } else {
        format!("org-{key}")
    })
}

pub(super) async fn read_meta(
    store: &DocumentBlobStoreConfig,
    key: &str,
) -> Result<BlobMeta, ApiError> {
    let bytes = storage::read(store, key, 256 * 1024)
        .await?
        .ok_or_else(|| ApiError::NotFound("blob metadata not found".into()))?;
    serde_json::from_slice(&bytes)
        .map_err(|e| ApiError::Internal(format!("corrupt blob metadata: {e}")))
}

pub(super) async fn create_meta(
    store: &DocumentBlobStoreConfig,
    key: &str,
    meta: &BlobMeta,
) -> Result<(), ApiError> {
    let json = serde_json::to_vec_pretty(meta).map_err(ApiError::internal)?;
    storage::put_immutable(store, key, &json, "application/json").await
}

pub(super) async fn write_meta(
    store: &DocumentBlobStoreConfig,
    key: &str,
    meta: &BlobMeta,
) -> Result<(), ApiError> {
    let json = serde_json::to_vec_pretty(meta).map_err(ApiError::internal)?;
    storage::write_metadata(store, key, &json).await
}

pub(super) fn verify_pinned_download(
    meta: &BlobMeta,
    bytes: &[u8],
    organization_id: u64,
    expected_checksum: &str,
) -> Result<(), ApiError> {
    validate_pinned_checksum(expected_checksum)?;
    if meta.organization_id != organization_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }
    let actual = hex::encode(Sha256::digest(bytes));
    if meta.actual_size != Some(bytes.len() as u64)
        || meta.actual_checksum.as_deref() != Some(actual.as_str())
        || actual != expected_checksum
    {
        return Err(ApiError::Conflict("pinned blob content has changed".into()));
    }
    Ok(())
}
