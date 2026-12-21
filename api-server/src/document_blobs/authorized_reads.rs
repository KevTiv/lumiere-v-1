use std::sync::Arc;

use rand::RngCore;
use sha2::{Digest, Sha256};

use super::{
    completed_blob_key, create_meta, document_blob_is_visible, ensure_inspected_blob, inspect_blob,
    managed_blob_url, maximum_profile_bytes, object_keys, parse_object_key,
    pinned_branding_reference, read_meta, require_ai_eligibility, require_blob_company,
    require_blob_read, sanitize_file_name, validate_branding_raster, validate_pinned_checksum,
    verify_pinned_download, BlobInspectionReceipt, BlobMeta, BlobPurpose, BlobReadSelection,
    CompletedBlob, DocumentBlobScope, GeneratedPdfBlob, MAX_UPLOAD_BYTES,
};
use crate::document_blob_store::{self as storage, DocumentBlobStoreConfig};
use crate::error::ApiError;
use crate::session::ApiSession;
use crate::spreadsheet;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::require_org;

/// Write a new, company-owned object without an upload URL that could replace it.
/// Callers register the result through the canonical `create_document` operation.
pub(crate) async fn store_generated_pdf(
    store: &DocumentBlobStoreConfig,
    organization_id: u64,
    company_id: u64,
    actor_identity: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<GeneratedPdfBlob, ApiError> {
    if organization_id == 0
        || company_id == 0
        || !bytes.starts_with(b"%PDF-")
        || bytes.len() > 8 * 1024 * 1024
    {
        return Err(ApiError::Unprocessable(
            "invalid generated PDF or company scope".into(),
        ));
    }
    let generated_by = stdb_auth::identity_sql_literal(actor_identity)
        .map_err(|_| ApiError::Unprocessable("invalid generated PDF creator".into()))?;
    let mut id_bytes = [0_u8; 16];
    rand::thread_rng().fill_bytes(&mut id_bytes);
    let object_id = hex::encode(id_bytes);
    let residency = "generated";
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, residency);
    let checksum = hex::encode(Sha256::digest(bytes));
    let mut meta = BlobMeta {
        organization_id,
        company_id: Some(company_id),
        object_key: format!("org-{organization_id}/{residency}/{object_id}"),
        file_name: sanitize_file_name(file_name),
        content_type: "application/pdf".into(),
        expected_size: bytes.len() as u64,
        expected_checksum: Some(checksum.clone()),
        residency: Some(residency.into()),
        source_url: None,
        created_by: Some(generated_by.clone()),
        purpose: BlobPurpose::Document,
        generated_pdf: true,
        generated_by: Some(generated_by),
        completed: true,
        actual_size: Some(bytes.len() as u64),
        actual_checksum: Some(checksum.clone()),
        submission_id: None,
        registration: None,
        inspection: None,
    };
    meta.inspection = Some(inspect_blob(&meta, bytes).await?);
    storage::put_immutable(store, &bin_path, bytes, "application/pdf").await?;
    create_meta(store, &meta_path, &meta).await?;
    Ok(GeneratedPdfBlob {
        url: format!("/api/documents/blobs/object/{organization_id}/{residency}/{object_id}"),
        checksum,
        size: bytes.len() as u64,
    })
}

/// Apply the current download policy before private bytes reach extraction or OCR.
/// Read a registered receipt using the same purpose, membership, creator and
/// field-access checks as the ordinary authenticated download path.
pub(crate) async fn read_authorized_review_receipt(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    object_key: &str,
) -> Result<CompletedBlob, ApiError> {
    let organization_id = require_org(session)?;
    let (org, residency, object_id) = parse_object_key(object_key)?;
    if org != organization_id {
        return Err(ApiError::NotFound("receipt not found".into()));
    }
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(org, &object_id, &residency);
    let mut meta = read_meta(store, &meta_path).await?;
    if !meta.completed
        || meta.organization_id != org
        || meta.company_id != Some(company_id)
        || meta.object_key != object_key
        || meta.purpose != BlobPurpose::ExpenseReceipt
    {
        return Err(ApiError::NotFound("receipt not found".into()));
    }
    require_blob_company(state, session, meta.company_id).await?;
    let url = managed_blob_url(org, object_key)?;
    require_blob_read(state, session, &meta, &url, None, BlobReadSelection::Any).await?;
    let bytes = storage::read(store, &bin_path, MAX_UPLOAD_BYTES)
        .await?
        .ok_or_else(|| ApiError::NotFound("receipt bytes not found".into()))?;
    let checksum = meta
        .actual_checksum
        .as_deref()
        .ok_or_else(|| ApiError::Conflict("receipt checksum unavailable".into()))?;
    verify_pinned_download(&meta, &bytes, org, checksum)?;
    let checksum = checksum.to_owned();
    let inspection = ensure_inspected_blob(store, &meta_path, &mut meta, &bytes).await?;
    require_ai_eligibility(&inspection)?;
    Ok(CompletedBlob {
        object_key: meta.object_key,
        content_type: meta.content_type,
        checksum,
        source_url: meta.source_url,
        bytes,
        inspection,
    })
}

pub(crate) async fn read_authorized_document_blob(
    state: &AppState,
    session: &ApiSession,
    expected_company_id: u64,
    document_id: u64,
    object_url: &str,
) -> Result<CompletedBlob, ApiError> {
    let organization_id = require_org(session)?;
    let key = completed_blob_key(object_url)?;
    let (key_organization_id, residency, object_id) = parse_object_key(&key)?;
    if key_organization_id != organization_id {
        return Err(ApiError::NotFound("document blob not found".into()));
    }
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, &residency);
    let mut meta = read_meta(store, &meta_path).await?;
    if !meta.completed
        || meta.organization_id != organization_id
        || meta.company_id != Some(expected_company_id)
        || meta.object_key != key
        || meta.purpose != BlobPurpose::Document
    {
        return Err(ApiError::NotFound("document blob not found".into()));
    }
    require_blob_company(state, session, meta.company_id).await?;
    require_blob_read(
        state,
        session,
        &meta,
        object_url,
        None,
        BlobReadSelection::Document(document_id),
    )
    .await?;
    let bytes = storage::read(store, &bin_path, MAX_UPLOAD_BYTES)
        .await?
        .ok_or_else(|| ApiError::NotFound("blob bytes not found".into()))?;
    let checksum = meta
        .actual_checksum
        .as_deref()
        .ok_or_else(|| ApiError::NotFound("blob checksum is unavailable".into()))?;
    verify_pinned_download(&meta, &bytes, organization_id, checksum)?;
    let checksum = checksum.to_owned();
    let inspection = ensure_inspected_blob(store, &meta_path, &mut meta, &bytes).await?;
    require_ai_eligibility(&inspection)?;
    Ok(CompletedBlob {
        object_key: meta.object_key,
        content_type: meta.content_type,
        checksum,
        source_url: meta.source_url,
        bytes,
        inspection,
    })
}

/// Authorize the exact parent and version on every request, including cache hits.
pub(crate) async fn read_authorized_spreadsheet(
    state: &AppState,
    session: &ApiSession,
    requested_company_id: Option<u64>,
    document_id: u64,
    version_id: Option<u64>,
    pinned_checksum: Option<&str>,
) -> Result<(spreadsheet::Source, Arc<spreadsheet::Workbook>), ApiError> {
    let read = authorize_spreadsheet(
        state,
        session,
        requested_company_id,
        document_id,
        version_id,
        pinned_checksum,
    )
    .await?;
    let cache_key = spreadsheet::CacheKey {
        organization_id: read.context.organization_id(),
        company_id: read.meta.company_id,
        document_id,
        version_id: read.exact_version_id,
        object_key: read.meta.object_key.clone(),
        checksum: read.source.checksum.clone(),
        content_type: read.meta.content_type.clone(),
    };
    read.context
        .require_current_placement(&state.organization_placements)?;
    if let Some(workbook) = spreadsheet::cached(&cache_key) {
        return Ok((read.source, workbook));
    }

    let mut read = read;
    let (bytes, _) = read.load_bytes(state).await?;
    let workbook = Arc::new(spreadsheet::Workbook::read(&read.meta.content_type, bytes).await?);
    read.revalidate(state, requested_company_id, document_id, version_id)
        .await?;
    spreadsheet::cache(cache_key, Arc::clone(&workbook));
    Ok((read.source, workbook))
}

/// Prove that the exact version and checksum can be linked for this viewer
/// without parsing the workbook again.
pub(crate) async fn authorized_spreadsheet_version_company(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    document_id: u64,
    version_id: u64,
    checksum: &str,
) -> Result<Option<u64>, ApiError> {
    let read = authorize_spreadsheet(
        state,
        session,
        Some(company_id),
        document_id,
        Some(version_id),
        Some(checksum),
    )
    .await?;
    read.context
        .require_current_placement(&state.organization_placements)?;
    Ok(read.meta.company_id)
}

/// Read the authorized immutable source bytes before applying a caller's
/// narrower processing policy, such as strict values-only workbook import.
pub(crate) async fn read_authorized_spreadsheet_source(
    state: &AppState,
    session: &ApiSession,
    requested_company_id: Option<u64>,
    document_id: u64,
    version_id: Option<u64>,
    pinned_checksum: Option<&str>,
) -> Result<(spreadsheet::Source, CompletedBlob), ApiError> {
    let mut read = authorize_spreadsheet(
        state,
        session,
        requested_company_id,
        document_id,
        version_id,
        pinned_checksum,
    )
    .await?;
    let (bytes, inspection) = read.load_bytes(state).await?;
    read.revalidate(state, requested_company_id, document_id, version_id)
        .await?;
    let blob = CompletedBlob {
        object_key: read.meta.object_key,
        content_type: read.meta.content_type,
        checksum: read.source.checksum.clone(),
        source_url: read.meta.source_url,
        bytes,
        inspection,
    };
    Ok((read.source, blob))
}

struct SpreadsheetRead {
    context: TrustedOperationContext,
    parent: serde_json::Value,
    version: Option<serde_json::Value>,
    exact_version_id: u64,
    source: spreadsheet::Source,
    meta: BlobMeta,
    meta_path: String,
    bin_path: String,
    limit: u64,
}

impl SpreadsheetRead {
    async fn load_bytes(
        &mut self,
        state: &AppState,
    ) -> Result<(Vec<u8>, BlobInspectionReceipt), ApiError> {
        let store = &state.config.document_blob_store;
        let bytes = storage::read(store, &self.bin_path, self.limit)
            .await?
            .ok_or_else(|| ApiError::NotFound("Spreadsheet bytes not found".into()))?;
        verify_pinned_download(
            &self.meta,
            &bytes,
            self.context.organization_id(),
            &self.source.checksum,
        )?;
        let inspection =
            ensure_inspected_blob(store, &self.meta_path, &mut self.meta, &bytes).await?;
        Ok((bytes, inspection))
    }

    async fn revalidate(
        &self,
        state: &AppState,
        requested_company_id: Option<u64>,
        document_id: u64,
        version_id: Option<u64>,
    ) -> Result<(), ApiError> {
        let (parent, version) = crate::query_exec::read_spreadsheet_document_rows(
            &self.context,
            requested_company_id,
            document_id,
            version_id,
        )
        .await?;
        if parent != self.parent || version != self.version {
            return Err(ApiError::Conflict("Spreadsheet version has changed".into()));
        }
        self.context
            .require_current_placement(&state.organization_placements)
    }
}

async fn authorize_spreadsheet(
    state: &AppState,
    session: &ApiSession,
    requested_company_id: Option<u64>,
    document_id: u64,
    version_id: Option<u64>,
    pinned_checksum: Option<&str>,
) -> Result<SpreadsheetRead, ApiError> {
    let context = TrustedOperationContext::for_resource_read(state, session)?;
    let organization_id = context.organization_id();
    if let Some(checksum) = pinned_checksum {
        validate_pinned_checksum(checksum)?;
    }
    let (parent, version) = crate::query_exec::read_spreadsheet_document_rows(
        &context,
        requested_company_id,
        document_id,
        version_id,
    )
    .await?;
    let source_row = version.as_ref().unwrap_or(&parent);
    let exact_version_id = match version_id {
        Some(version_id) => version_id,
        None => crate::query_exec::row_u64(&parent, "currentVersionId", "current_version_id")
            .ok()
            .flatten()
            .filter(|id| *id != 0)
            .ok_or_else(|| ApiError::NotFound("Current spreadsheet version not found".into()))?,
    };
    let object_url = source_row
        .get("url")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| ApiError::Unprocessable("Spreadsheet has no managed source".into()))?;
    let checksum = source_row
        .get("checksum")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| ApiError::Conflict("Spreadsheet checksum is unavailable".into()))?;
    validate_pinned_checksum(checksum)?;
    if pinned_checksum.is_some_and(|pinned| pinned != checksum) {
        return Err(ApiError::Conflict("Spreadsheet version has changed".into()));
    }
    let key = completed_blob_key(object_url)?;
    let (key_organization_id, residency, object_id) = parse_object_key(&key)?;
    if key_organization_id != organization_id {
        return Err(ApiError::NotFound("Spreadsheet not found".into()));
    }
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, &residency);
    let meta = read_meta(store, &meta_path).await?;
    let company_id = crate::query_exec::row_u64(&parent, "companyId", "company_id")
        .map_err(ApiError::Internal)?;
    let scope = DocumentBlobScope {
        organization_id,
        company_id,
        creator_identity: meta.creator_identity(),
        url: object_url,
        checksum,
    };
    if !meta.completed
        || meta.organization_id != organization_id
        || meta.company_id != company_id
        || meta.object_key != key
        || meta.purpose != BlobPurpose::Document
        || meta.actual_checksum.as_deref() != Some(checksum)
        || !document_blob_is_visible(
            &scope,
            Some(context.field_access()),
            std::slice::from_ref(&parent),
            version.as_slice(),
        )
    {
        return Err(ApiError::NotFound("Spreadsheet not found".into()));
    }
    if !matches!(
        meta.content_type.as_str(),
        "text/csv" | "application/csv" | spreadsheet::XLSX_CONTENT_TYPE
    ) {
        return Err(ApiError::UnsupportedMediaType(
            "File is not a supported spreadsheet".into(),
        ));
    }
    let limit = maximum_profile_bytes(&meta.content_type);
    if !meta
        .actual_size
        .is_some_and(|size| size > 0 && size <= limit)
    {
        return Err(ApiError::Unprocessable(
            "Spreadsheet exceeds its file size limit".into(),
        ));
    }
    let source = spreadsheet::Source {
        document_id: document_id.to_string(),
        version_id: exact_version_id.to_string(),
        checksum: checksum.to_owned(),
    };
    Ok(SpreadsheetRead {
        context,
        parent,
        version,
        exact_version_id,
        source,
        meta,
        meta_path,
        bin_path,
        limit,
    })
}

#[cfg(test)]
pub(super) async fn read_completed_blob(
    store: &DocumentBlobStoreConfig,
    expected_organization_id: u64,
    expected_company_id: u64,
    object_url: &str,
) -> Result<CompletedBlob, ApiError> {
    read_completed_scoped_blob(
        store,
        expected_organization_id,
        expected_company_id,
        object_url,
        false,
        None,
    )
    .await
}

/// Branding may use an organization logo or the invoice's exact company logo.
/// This exception does not change the stricter company-owned evidence boundary.
pub(crate) async fn read_completed_branding_blob(
    store: &DocumentBlobStoreConfig,
    expected_organization_id: u64,
    expected_company_id: u64,
    object_url: &str,
) -> Result<CompletedBlob, ApiError> {
    let (object_url, expected_checksum) = pinned_branding_reference(object_url)?;
    let blob = read_completed_scoped_blob(
        store,
        expected_organization_id,
        expected_company_id,
        object_url,
        true,
        Some(2 * 1024 * 1024),
    )
    .await?;
    if blob.checksum != expected_checksum {
        return Err(ApiError::Conflict(
            "pinned invoice logo content has changed".into(),
        ));
    }
    validate_branding_raster(&blob.content_type, &blob.bytes)?;
    Ok(blob)
}

async fn read_completed_scoped_blob(
    store: &DocumentBlobStoreConfig,
    expected_organization_id: u64,
    expected_company_id: u64,
    object_url: &str,
    allow_organization_owned: bool,
    max_bytes: Option<u64>,
) -> Result<CompletedBlob, ApiError> {
    let key = completed_blob_key(object_url)?;
    let (organization_id, residency, object_id) = parse_object_key(&key)?;
    if organization_id != expected_organization_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, &residency);
    let mut meta = read_meta(store, &meta_path).await?;
    let company_allowed = meta.company_id == Some(expected_company_id)
        || (allow_organization_owned && meta.company_id.is_none());
    if !meta.completed
        || meta.organization_id != expected_organization_id
        || meta.object_key != key
        || !company_allowed
    {
        return Err(ApiError::NotFound(
            "completed company blob not found".into(),
        ));
    }
    // A confidential image uploaded as a document cannot be reused as a logo to
    // bypass the document reader through a template or generated invoice.
    if allow_organization_owned
        && (meta.purpose != BlobPurpose::Branding
            || meta
                .creator_identity()
                .and_then(|identity| stdb_auth::identity_sql_literal(identity).ok())
                .is_none())
    {
        return Err(ApiError::NotFound("branding asset not found".into()));
    }
    if let Some(limit) = max_bytes {
        let size = storage::size(store, &bin_path)
            .await?
            .ok_or_else(|| ApiError::NotFound("blob bytes not found".into()))?;
        if size == 0 || size > limit {
            return Err(ApiError::Unprocessable(
                "invoice logo must be at most 2 MiB".into(),
            ));
        }
    }
    let bytes = storage::read(store, &bin_path, max_bytes.unwrap_or(MAX_UPLOAD_BYTES))
        .await?
        .ok_or_else(|| ApiError::NotFound("blob bytes not found".into()))?;
    if max_bytes.is_some_and(|limit| bytes.is_empty() || bytes.len() as u64 > limit) {
        return Err(ApiError::Unprocessable(
            "invoice logo must be at most 2 MiB".into(),
        ));
    }
    let checksum = hex::encode(Sha256::digest(&bytes));
    if meta.actual_size != Some(bytes.len() as u64)
        || meta.actual_checksum.as_deref() != Some(checksum.as_str())
    {
        return Err(ApiError::Conflict(
            "server-owned blob integrity check failed".into(),
        ));
    }
    let inspection = ensure_inspected_blob(store, &meta_path, &mut meta, &bytes).await?;
    Ok(CompletedBlob {
        object_key: meta.object_key,
        content_type: meta.content_type,
        checksum,
        source_url: meta.source_url,
        bytes,
        inspection,
    })
}
