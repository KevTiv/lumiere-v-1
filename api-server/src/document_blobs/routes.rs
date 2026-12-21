use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use rand::RngCore;
use sha2::{Digest, Sha256};
use tower_cookies::Cookies;

use super::{
    archive, create_meta, ensure_inspected_blob, inspect_blob, maximum_profile_bytes,
    normalize_checksum, object_keys, parse_object_key, publications, read_meta, receipt,
    require_blob_company, require_blob_read, require_blob_upload, require_upload_permission,
    residency_segment, sanitize_file_name, submission_object_id, upload_receipts,
    validate_branding_raster, validate_file_declaration, validate_pinned_checksum,
    validate_upload_purpose, verify_pinned_download, write_meta, BlobDownloadQuery, BlobMeta,
    BlobPurpose, BlobReadSelection, CompleteBody, CompleteResponse, NetworkImportBody, ObjectPath,
    PresignBody, PresignResponse, MAX_UPLOAD_BYTES,
};
use crate::document_blob_store as storage;
use crate::error::ApiError;
use crate::evidence_ingestion::{configured_network_hosts, validate_network_url};
use crate::query_exec::resolve_membership_company_id;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::{require_org, resolve_session, OrgSession};

pub fn blob_router() -> Router<Arc<AppState>> {
    Router::new()
        .merge(publications::router())
        .route("/documents/archive", get(archive::download))
        .route("/documents/blobs/presign", post(presign))
        .route("/documents/blobs/receipt", get(receipt))
        .route(
            "/documents/blobs/upload/:organization_id/:residency/:object_id",
            put(upload).layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES as usize)),
        )
        .route("/documents/blobs/complete", post(complete))
        .route("/documents/blobs/import-network", post(import_network))
        .route(
            "/documents/blobs/object/:organization_id/:residency/:object_id",
            get(download),
        )
}

async fn import_network(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(body): Json<NetworkImportBody>,
) -> Result<Json<CompleteResponse>, ApiError> {
    require_upload_permission(
        session.field_access.as_ref(),
        organization_id,
        &session.identity_hex,
        BlobPurpose::Document,
    )?;
    if body.company_id == 0 {
        return Err(ApiError::BadRequest("companyId must be positive".into()));
    }
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(body.company_id),
        "network ingestion company scope mismatch",
    )
    .await?;
    let privacy = crate::routes::ai_privacy::resolve_effective(&state, &context).await?;
    if !privacy.permits_external_web() {
        return Err(ApiError::Forbidden(
            "The company's privacy policy blocks network document imports. Upload the file directly.".into(),
        ));
    }
    let hosts = configured_network_hosts()?;
    let source_url = validate_network_url(&body.source_url, &hosts)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(ApiError::internal)?;
    let mut response = client
        .get(source_url.clone())
        .header(
            header::ACCEPT,
            "application/pdf,text/plain,text/csv,text/markdown,application/json,image/png,image/jpeg,image/webp,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("Network document source is unavailable".into()))?;
    if response.status().is_redirection() || !response.status().is_success() {
        return Err(ApiError::UnavailableSource(anyhow::anyhow!(
            "network evidence source returned {}",
            response.status()
        )));
    }
    if response
        .content_length()
        .is_some_and(|length| length == 0 || length > MAX_UPLOAD_BYTES)
    {
        return Err(ApiError::Unprocessable(
            "network source exceeds the blob size limit".into(),
        ));
    }
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .trim()
        .to_ascii_lowercase();
    let file_name = body.file_name.unwrap_or_else(|| {
        source_url
            .path_segments()
            .and_then(Iterator::last)
            .filter(|name| !name.is_empty())
            .unwrap_or("network-source.bin")
            .to_owned()
    });
    validate_file_declaration(&file_name, &content_type)?;
    let profile_limit = maximum_profile_bytes(&content_type);
    if response
        .content_length()
        .is_some_and(|length| length > profile_limit)
    {
        return Err(ApiError::Unprocessable(
            "network source exceeds its inspection profile limit".into(),
        ));
    }
    let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0) as usize);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ApiError::Unavailable("Network document source could not be read".into()))?
    {
        if bytes.len().saturating_add(chunk.len()) > profile_limit as usize {
            return Err(ApiError::Unprocessable(
                "network source exceeds the blob size limit".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err(ApiError::Unprocessable("network source is empty".into()));
    }

    let file_name = sanitize_file_name(&file_name);
    let residency = "network".to_string();
    let mut id_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut id_bytes);
    let object_id = hex::encode(id_bytes);
    let object_key = format!("org-{organization_id}/{residency}/{object_id}");
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, &residency);
    let checksum = hex::encode(Sha256::digest(&bytes));
    let mut meta = BlobMeta {
        organization_id,
        company_id: Some(company_id),
        object_key: object_key.clone(),
        file_name: file_name.clone(),
        content_type: content_type.clone(),
        expected_size: bytes.len() as u64,
        expected_checksum: Some(checksum.clone()),
        residency: Some(residency.clone()),
        source_url: Some(source_url.to_string()),
        created_by: Some(session.identity_hex.clone()),
        purpose: BlobPurpose::Document,
        generated_pdf: false,
        generated_by: None,
        completed: true,
        actual_size: Some(bytes.len() as u64),
        actual_checksum: Some(checksum.clone()),
        submission_id: None,
        registration: None,
        inspection: None,
    };
    let inspection = inspect_blob(&meta, &bytes).await?;
    meta.inspection = Some(inspection.clone());
    storage::put_immutable(store, &bin_path, &bytes, &content_type).await?;
    create_meta(store, &meta_path, &meta).await?;
    Ok(Json(CompleteResponse {
        url: format!("/api/documents/blobs/object/{organization_id}/{residency}/{object_id}"),
        object_key,
        file_size: bytes.len() as u64,
        checksum,
        mimetype: content_type.clone(),
        file_name,
        inspection,
    }))
}

pub(super) async fn presign(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(body): Json<PresignBody>,
) -> Result<Json<PresignResponse>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;

    if body.content_length == 0 {
        return Err(ApiError::Unprocessable("content_length must be > 0".into()));
    }
    if body.content_length > MAX_UPLOAD_BYTES {
        return Err(ApiError::Unprocessable(format!(
            "file exceeds max size of {MAX_UPLOAD_BYTES} bytes"
        )));
    }
    validate_file_declaration(&body.file_name, body.content_type.trim())?;
    if body.content_length > maximum_profile_bytes(body.content_type.trim()) {
        return Err(ApiError::Unprocessable(
            "file exceeds its inspection profile limit".into(),
        ));
    }
    if let Some(registration) = body
        .registration
        .as_ref()
        .filter(|registration| registration.version_document_id.is_some())
    {
        if body.purpose != BlobPurpose::Document {
            return Err(ApiError::Forbidden(
                "version uploads require the document purpose".into(),
            ));
        }
        registration.validate()?;
        upload_receipts::require_version_upload(&state, &session, body.company_id, registration)
            .await?;
    } else {
        require_upload_permission(
            session.field_access.as_ref(),
            org_id,
            &session.identity_hex,
            body.purpose,
        )?;
    }
    validate_upload_purpose(
        body.purpose,
        body.content_type.trim(),
        body.content_length,
        body.company_id,
    )?;
    require_blob_company(&state, &session, body.company_id).await?;
    let expected_checksum = match body.checksum.as_deref() {
        Some(c) if !c.trim().is_empty() => Some(normalize_checksum(c)?),
        _ => None,
    };

    let residency = residency_segment(body.residency.as_deref());
    let object_id = if let Some(submission_id) = body.submission_id.as_deref() {
        if body.purpose != BlobPurpose::Document || expected_checksum.is_none() {
            return Err(ApiError::Unprocessable(
                "document submissions require a checksum".into(),
            ));
        }
        body.registration
            .as_ref()
            .ok_or_else(|| {
                ApiError::Unprocessable("document submission details are required".into())
            })?
            .validate()?;
        submission_object_id(
            org_id,
            body.company_id,
            &session.identity_hex,
            submission_id,
        )?
    } else {
        if body.registration.is_some() {
            return Err(ApiError::Unprocessable(
                "submissionId is required with document details".into(),
            ));
        }
        let mut id_bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut id_bytes);
        hex::encode(id_bytes)
    };
    let object_key = format!("org-{org_id}/{residency}/{object_id}");
    let file_name = sanitize_file_name(&body.file_name);

    let (_, meta_path) = object_keys(org_id, &object_id, &residency);
    let meta = BlobMeta {
        organization_id: org_id,
        company_id: body.company_id,
        object_key: object_key.clone(),
        file_name,
        content_type: body.content_type.trim().to_string(),
        expected_size: body.content_length,
        expected_checksum,
        residency: Some(residency.clone()),
        source_url: None,
        created_by: Some(session.identity_hex.clone()),
        purpose: body.purpose,
        generated_pdf: false,
        generated_by: None,
        completed: false,
        actual_size: None,
        actual_checksum: None,
        submission_id: body.submission_id.clone(),
        registration: body
            .registration
            .clone()
            .map(|registration| registration.with_provenance(&session.identity_hex, &object_key))
            .transpose()?,
        inspection: None,
    };
    // A submission reserves one exact request. Retrying a lost reply must not
    // replace completed metadata or allocate another object.
    let meta =
        upload_receipts::reserve(&state.config.document_blob_store, &meta_path, meta).await?;

    // Same-origin `/api/...` paths so Next BFF can forward cookies to api-server `/v1/...`.
    let upload_url = format!("/api/documents/blobs/upload/{org_id}/{residency}/{object_id}");
    let public_url = format!("/api/documents/blobs/object/{org_id}/{residency}/{object_id}");

    let mut headers_map = serde_json::Map::new();
    headers_map.insert(
        "Content-Type".into(),
        serde_json::Value::String(meta.content_type.clone()),
    );

    Ok(Json(PresignResponse {
        object_key,
        upload_url,
        public_url,
        headers: headers_map,
        completed: meta.completed,
    }))
}

pub(super) async fn upload(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    AxumPath(path): AxumPath<ObjectPath>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    if org_id != path.organization_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }

    let (_, residency, object_id) = parse_object_key(&format!(
        "org-{}/{}/{}",
        path.organization_id, path.residency, path.object_id,
    ))?;
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(path.organization_id, &object_id, &residency);
    let meta = read_meta(store, &meta_path).await?;
    let object_key = format!("org-{org_id}/{residency}/{object_id}");
    require_blob_upload(&state, &session, &meta, &object_key).await?;
    if meta.completed {
        return Err(ApiError::Unprocessable("blob already completed".into()));
    }

    let len = body.len() as u64;
    if len == 0 {
        return Err(ApiError::Unprocessable("empty body".into()));
    }
    if len > MAX_UPLOAD_BYTES {
        return Err(ApiError::Unprocessable(format!(
            "file exceeds max size of {MAX_UPLOAD_BYTES} bytes"
        )));
    }
    if len != meta.expected_size {
        return Err(ApiError::Unprocessable(format!(
            "uploaded size {len} does not match declared content_length {}",
            meta.expected_size
        )));
    }

    let mut hasher = Sha256::new();
    hasher.update(&body);
    let digest = hex::encode(hasher.finalize());

    if let Some(expected) = meta.expected_checksum.as_ref() {
        if expected != &digest {
            return Err(ApiError::Unprocessable(
                "uploaded bytes checksum mismatch vs presign checksum".into(),
            ));
        }
    }
    if meta.purpose == BlobPurpose::Branding {
        validate_branding_raster(&meta.content_type, &body)?;
    }

    // Reserve bytes exactly once. Completion alone advances metadata, so a
    // concurrent/late upload cannot reset an already completed slot.
    storage::put_immutable(store, &bin_path, &body, &meta.content_type).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn complete(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(body): Json<CompleteBody>,
) -> Result<Json<CompleteResponse>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let checksum = normalize_checksum(&body.checksum)?;
    let (organization_id, residency, object_id) = parse_object_key(&body.object_key)?;
    if organization_id != org_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }

    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(organization_id, &object_id, &residency);
    let mut meta = read_meta(store, &meta_path).await?;
    require_blob_upload(&state, &session, &meta, &body.object_key).await?;
    let bytes = storage::read(store, &bin_path, MAX_UPLOAD_BYTES)
        .await?
        .ok_or_else(|| {
            ApiError::Unprocessable("object bytes missing — PUT upload before complete".into())
        })?;
    let len = bytes.len() as u64;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest = hex::encode(hasher.finalize());

    if digest != checksum
        || meta
            .expected_checksum
            .as_deref()
            .is_some_and(|expected| expected != digest)
    {
        return Err(ApiError::Unprocessable(
            "checksum does not match stored object bytes".into(),
        ));
    }
    if len != meta.expected_size {
        return Err(ApiError::Unprocessable(
            "stored size does not match presign content_length".into(),
        ));
    }
    if meta.purpose == BlobPurpose::Branding {
        validate_branding_raster(&meta.content_type, &bytes)?;
    }

    let inspection = inspect_blob(&meta, &bytes).await?;
    meta.inspection = Some(inspection.clone());
    meta.completed = true;
    meta.actual_size = Some(len);
    meta.actual_checksum = Some(digest.clone());
    write_meta(store, &meta_path, &meta).await?;

    let url = format!("/api/documents/blobs/object/{organization_id}/{residency}/{object_id}");

    Ok(Json(CompleteResponse {
        url,
        object_key: meta.object_key,
        file_size: len,
        checksum: digest,
        mimetype: meta.content_type,
        file_name: meta.file_name,
        inspection,
    }))
}

pub(super) async fn download(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    AxumPath(path): AxumPath<ObjectPath>,
    Query(query): Query<BlobDownloadQuery>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    if org_id != path.organization_id {
        return Err(ApiError::Forbidden("organization mismatch".into()));
    }

    if let Some(checksum) = query.sha256.as_deref() {
        validate_pinned_checksum(checksum)?;
    }
    let (_, residency, object_id) = parse_object_key(&format!(
        "org-{}/{}/{}",
        path.organization_id, path.residency, path.object_id
    ))?;
    let store = &state.config.document_blob_store;
    let (bin_path, meta_path) = object_keys(path.organization_id, &object_id, &residency);
    let mut meta = read_meta(store, &meta_path).await?;
    let object_key = format!("org-{org_id}/{residency}/{object_id}");
    if !meta.completed || meta.organization_id != org_id || meta.object_key != object_key {
        return Err(ApiError::NotFound("completed blob not found".into()));
    }
    let preview = query.preview.unwrap_or(false);
    let selection = if preview {
        if query.sha256.is_none() || query.company_id == Some(0) || query.version_id == Some(0) {
            return Err(ApiError::BadRequest(
                "Document preview requires a pinned file version".into(),
            ));
        }
        let document_id = query.document_id.filter(|id| *id > 0).ok_or_else(|| {
            ApiError::BadRequest("Document preview requires a document ID".into())
        })?;
        if meta.purpose != BlobPurpose::Document
            || meta
                .company_id
                .is_some_and(|company| query.company_id != Some(company))
        {
            return Err(ApiError::NotFound("document blob not found".into()));
        }
        if meta.company_id.is_none() {
            require_blob_company(&state, &session, query.company_id).await?;
        }
        match query.version_id {
            Some(version_id) => BlobReadSelection::Version {
                document_id,
                version_id,
            },
            None => BlobReadSelection::Current(document_id),
        }
    } else {
        BlobReadSelection::Any
    };
    require_blob_company(&state, &session, meta.company_id).await?;
    let url = format!("/api/documents/blobs/object/{org_id}/{residency}/{object_id}");
    require_blob_read(
        &state,
        &session,
        &meta,
        &url,
        query.sha256.as_deref(),
        selection,
    )
    .await?;
    let max_bytes = if meta.purpose == BlobPurpose::Branding {
        2 * 1024 * 1024
    } else {
        MAX_UPLOAD_BYTES
    };
    let bytes = storage::read(store, &bin_path, max_bytes)
        .await?
        .ok_or_else(|| ApiError::NotFound("blob bytes not found".into()))?;
    let checksum = meta
        .actual_checksum
        .as_deref()
        .ok_or_else(|| ApiError::NotFound("blob checksum is unavailable".into()))?;
    verify_pinned_download(
        &meta,
        &bytes,
        org_id,
        query.sha256.as_deref().unwrap_or(checksum),
    )?;
    ensure_inspected_blob(store, &meta_path, &mut meta, &bytes).await?;
    if meta.purpose == BlobPurpose::Branding {
        validate_branding_raster(&meta.content_type, &bytes)?;
    }

    let mut response = if preview {
        let extracted = if meta.content_type == "application/pdf" {
            let text = crate::document_pdf_preview::native_text(&bytes).await;
            Json(serde_json::json!({
                "sourceSha256": meta.actual_checksum,
                "sourceSize": bytes.len(),
                "preview": {"kind":"pdf", "text": text}
            }))
            .into_response()
        } else {
            Json(crate::file_extraction::inspect_office_preview(&bytes, &meta.content_type).await?)
                .into_response()
        };
        // Parsing can outlive a version change or an access revocation.
        let refreshed = resolve_session(&state, &headers, &cookies)
            .await?
            .ok_or(ApiError::Unauthorized)?;
        if require_org(&refreshed)? != org_id || refreshed.identity_hex != session.identity_hex {
            return Err(ApiError::Forbidden("document preview scope changed".into()));
        }
        require_blob_company(&state, &refreshed, meta.company_id).await?;
        if meta.company_id.is_none() {
            require_blob_company(&state, &refreshed, query.company_id).await?;
        }
        require_blob_read(
            &state,
            &refreshed,
            &meta,
            &url,
            query.sha256.as_deref(),
            selection,
        )
        .await?;
        extracted
    } else {
        let mut response = bytes.into_response();
        let headers_mut = response.headers_mut();
        headers_mut.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_str(&meta.content_type)
                .unwrap_or_else(|_| header::HeaderValue::from_static("application/octet-stream")),
        );
        headers_mut.insert(
            header::CONTENT_DISPOSITION,
            header::HeaderValue::from_str(&format!(
                "{}; filename=\"{}\"",
                if meta.purpose == BlobPurpose::Branding {
                    "inline"
                } else {
                    "attachment"
                },
                meta.file_name.replace('"', "")
            ))
            .unwrap_or_else(|_| header::HeaderValue::from_static("attachment")),
        );
        response
    };
    let headers_mut = response.headers_mut();
    headers_mut.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("private, no-store"),
    );
    headers_mut.insert(
        header::CONTENT_SECURITY_POLICY,
        header::HeaderValue::from_static("sandbox; default-src 'none'; base-uri 'none'"),
    );
    headers_mut.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}
