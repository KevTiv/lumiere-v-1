//! Durable upload receipts reuse the private blob store; no browser value proves a save.
use super::*;
use crate::query_exec::{read_document_versions, read_documents, DocumentReadProjection};
use serde_json::Value;

fn require_receipt_fields(access: &stdb_auth::FieldAccessContext) -> Result<(), ApiError> {
    let documents = [
        "id",
        "organization_id",
        "company_id",
        "owner_id",
        "is_deleted",
        "name",
        "description",
        "file_name",
        "file_size",
        "mimetype",
        "url",
        "checksum",
        "folder_id",
        "res_model",
        "res_id",
        "partner_id",
        "tag_ids",
        "is_favorite",
        "classification_id",
        "retention_days",
        "fiscal_kind",
        "residency_region",
        "metadata",
    ];
    let versions = [
        "id",
        "organization_id",
        "document_id",
        "version_number",
        "file_name",
        "file_size",
        "mimetype",
        "url",
        "checksum",
        "metadata",
        "created_by",
        "changes_description",
    ];
    if documents.iter().any(|field| {
        !stdb_auth::has_resource_field_read_permission(Some(access), "documents", field)
    }) || versions.iter().any(|field| {
        !stdb_auth::has_resource_field_read_permission(Some(access), "document-versions", field)
    }) {
        return Err(ApiError::Forbidden(
            "the document submission requires access to its registration and version fields".into(),
        ));
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct UploadRegistration {
    name: String,
    description: Option<String>,
    folder_id: Option<String>,
    res_model: Option<String>,
    res_id: Option<String>,
    partner_id: Option<String>,
    #[serde(default)]
    tag_ids: Vec<String>,
    #[serde(default)]
    is_favorite: bool,
    classification_id: Option<String>,
    retention_days: Option<u32>,
    fiscal_kind: Option<String>,
    residency_region: Option<String>,
    #[serde(default)]
    metadata: Option<String>,
    #[serde(default)]
    pub(super) version_document_id: Option<String>,
    #[serde(default)]
    changes_description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    restore_from_version_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    restore_base_version_id: Option<String>,
}

impl UploadRegistration {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        let valid_id = |value: &String| {
            value
                .parse::<u64>()
                .is_ok_and(|id| id > 0 && id.to_string() == *value)
        };
        if self.name.trim().is_empty()
            || self.name.len() > 500
            || self
                .description
                .as_ref()
                .is_some_and(|value| value.len() > 8_000)
            || self.tag_ids.len() > 100
            || self.tag_ids.iter().any(|value| !valid_id(value))
            || [
                &self.folder_id,
                &self.res_id,
                &self.partner_id,
                &self.classification_id,
                &self.version_document_id,
                &self.restore_from_version_id,
                &self.restore_base_version_id,
            ]
            .into_iter()
            .flatten()
            .any(|value| !valid_id(value))
            || [&self.res_model, &self.fiscal_kind, &self.residency_region]
                .into_iter()
                .flatten()
                .any(|value| value.len() > 100)
            || self
                .changes_description
                .as_ref()
                .is_some_and(|value| value.len() > 8_000)
            || (self.version_document_id.is_none() && self.changes_description.is_some())
            || self.restore_from_version_id.is_some() != self.restore_base_version_id.is_some()
            || (self.restore_from_version_id.is_some()
                && (self.version_document_id.is_none()
                    || self.restore_from_version_id == self.restore_base_version_id
                    || self
                        .changes_description
                        .as_deref()
                        .is_none_or(|note| note.trim().is_empty())))
        {
            return Err(ApiError::Unprocessable(
                "invalid document submission details".into(),
            ));
        }
        if let Some(raw) = self.metadata.as_deref() {
            if raw.len() > 8_000 {
                return Err(ApiError::Unprocessable(
                    "document metadata is too large".into(),
                ));
            }
            let value: Value = serde_json::from_str(raw).map_err(|_| {
                ApiError::Unprocessable("document metadata must be a JSON object".into())
            })?;
            let object = value.as_object().ok_or_else(|| {
                ApiError::Unprocessable("document metadata must be a JSON object".into())
            })?;
            if ["uploadSubmissionId", "object_key", "uploaded_by"]
                .iter()
                .any(|key| object.contains_key(*key))
            {
                return Err(ApiError::Unprocessable(
                    "document metadata contains reserved provenance fields".into(),
                ));
            }
            if object.get("source").and_then(Value::as_str) == Some("accounting_bill_intake")
                && (self.res_model.as_deref() != Some("account_move")
                    || self.res_id.is_none()
                    || self.version_document_id.is_some())
            {
                return Err(ApiError::Unprocessable(
                    "bill intake metadata requires a linked accounting document".into(),
                ));
            }
        }
        Ok(())
    }

    fn matches_restore(&self, metadata: Option<&str>) -> bool {
        let value = metadata.and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let field = |key| value.as_ref()?.get(key)?.as_str();
        field("restoredFromVersionId") == self.restore_from_version_id.as_deref()
            && field("restoreBaseVersionId") == self.restore_base_version_id.as_deref()
    }

    /// Provenance belongs to the accepted actor and immutable reservation, not form values.
    pub(super) fn with_provenance(
        mut self,
        actor: &str,
        object_key: &str,
    ) -> Result<Self, ApiError> {
        self.validate()?;
        if let Some(raw) = self.metadata.as_deref() {
            let mut value: Value = serde_json::from_str(raw).map_err(ApiError::internal)?;
            if value.get("source").and_then(Value::as_str) == Some("accounting_bill_intake") {
                let object = value.as_object_mut().ok_or_else(|| {
                    ApiError::Unprocessable("document metadata must be a JSON object".into())
                })?;
                object.insert("uploaded_by".into(), Value::String(actor.to_owned()));
                object.insert("object_key".into(), Value::String(object_key.to_owned()));
                let pinned = serde_json::to_string(&value).map_err(ApiError::internal)?;
                if pinned.len() > 8_000 {
                    return Err(ApiError::Unprocessable(
                        "document metadata is too large after provenance binding".into(),
                    ));
                }
                self.metadata = Some(pinned);
            }
        }
        Ok(self)
    }
}

/// Version writers can upload only for an exact currently readable parent in their company.
pub(super) async fn require_version_upload(
    state: &AppState,
    session: &ApiSession,
    company_id: Option<u64>,
    registration: &UploadRegistration,
) -> Result<(), ApiError> {
    let target = registration
        .version_document_id
        .as_deref()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0)
        .ok_or_else(|| ApiError::Unprocessable("invalid version document ID".into()))?;
    let organization_id = require_org(session)?;
    let company_id = company_id
        .filter(|value| *value > 0)
        .ok_or_else(|| ApiError::Unprocessable("version uploads require a company".into()))?;
    let trusted = TrustedOperationContext::for_resource_read(state, session)?;
    if !stdb_auth::permission_allowed(trusted.field_access(), "document", "write") {
        return Err(ApiError::Forbidden(
            "document write permission is required for a version".into(),
        ));
    }
    require_receipt_fields(trusted.field_access())?;
    let documents = read_documents(
        trusted.client(),
        "documents",
        organization_id,
        trusted.actor_identity(),
        Some(trusted.field_access()),
        Some(company_id),
        DocumentReadProjection::UploadReceipt,
    )
    .await?;
    if !documents.iter().any(|row| {
        crate::query_exec::row_u64(row, "id", "id").ok().flatten() == Some(target)
            && crate::query_exec::row_u64(row, "organizationId", "organization_id")
                .ok()
                .flatten()
                == Some(organization_id)
            && crate::query_exec::row_u64(row, "companyId", "company_id")
                .ok()
                .flatten()
                == Some(company_id)
            && row.get("isDeleted").or_else(|| row.get("is_deleted")) == Some(&Value::Bool(false))
    }) {
        return Err(ApiError::Forbidden(
            "the version document is not available in this company".into(),
        ));
    }
    trusted.require_current_placement(&state.organization_placements)?;
    Ok(())
}

pub(super) fn submission_object_id(
    organization_id: u64,
    company_id: Option<u64>,
    actor: &str,
    submission_id: &str,
) -> Result<String, ApiError> {
    if !company_id.is_some_and(|id| id > 0)
        || submission_id.len() != 32
        || !submission_id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    {
        return Err(ApiError::Unprocessable(
            "invalid company or document submission ID".into(),
        ));
    }
    let identity = stdb_auth::identity_sql_literal(actor).map_err(ApiError::Forbidden)?;
    let key = format!(
        "document-submission-v1:{organization_id}:{}:{identity}:{submission_id}",
        company_id.unwrap_or_default()
    );
    Ok(hex::encode(Sha256::digest(key.as_bytes()))[..32].to_string())
}

pub(super) async fn reserve(
    store: &DocumentBlobStoreConfig,
    key: &str,
    proposed: BlobMeta,
) -> Result<BlobMeta, ApiError> {
    if proposed.submission_id.is_none() {
        create_meta(store, key, &proposed).await?;
        return Ok(proposed);
    }
    // Completion can expand the winner's metadata beyond the proposed JSON's
    // byte length, and the create-only reply itself can be lost. Resolve either
    // case through the bounded metadata reader, then verify all immutable request
    // fields. An unproven reservation retains the write/read failure.
    let reservation_error = create_meta(store, key, &proposed).await.err();
    let saved = read_meta(store, key)
        .await
        .map_err(|read_error| reservation_error.unwrap_or(read_error))?;
    if saved.submission_id != proposed.submission_id
        || saved.organization_id != proposed.organization_id
        || saved.company_id != proposed.company_id
        || saved.created_by != proposed.created_by
        || saved.object_key != proposed.object_key
        || saved.file_name != proposed.file_name
        || saved.content_type != proposed.content_type
        || saved.expected_size != proposed.expected_size
        || saved.expected_checksum != proposed.expected_checksum
        || saved.registration != proposed.registration
        || saved.purpose != proposed.purpose
    {
        return Err(ApiError::Conflict(
            "this submission already belongs to different file bytes or document details".into(),
        ));
    }
    Ok(saved)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ReceiptQuery {
    company_id: u64,
    submission_id: String,
    residency: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UploadReceipt {
    submission_id: String,
    object_key: String,
    url: String,
    file_name: String,
    file_size: String,
    mimetype: String,
    checksum: String,
    file_saved: bool,
    bytes_uploaded: bool,
    registration: UploadRegistration,
    registration_state: &'static str,
    document_id: Option<String>,
    version_id: Option<String>,
    indexing: &'static str,
    inspection: Option<BlobInspectionReceipt>,
}

pub(super) async fn receipt(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Query(query): Query<ReceiptQuery>,
) -> Result<Json<UploadReceipt>, ApiError> {
    let object_id = submission_object_id(
        organization_id,
        Some(query.company_id),
        &session.identity_hex,
        &query.submission_id,
    )?;
    let residency = residency_segment(query.residency.as_deref());
    let object_key = format!("org-{organization_id}/{residency}/{object_id}");
    let (bin_key, meta_key) = object_keys(organization_id, &object_id, &residency);
    let store = &state.config.document_blob_store;
    let mut meta = read_meta(store, &meta_key).await?;
    require_blob_upload(&state, &session, &meta, &object_key).await?;
    if meta.submission_id.as_deref() != Some(&query.submission_id)
        || meta.company_id != Some(query.company_id)
        || meta.purpose != BlobPurpose::Document
    {
        return Err(ApiError::NotFound("document submission not found".into()));
    }
    let registration = meta
        .registration
        .clone()
        .ok_or_else(|| ApiError::Conflict("document submission details are unavailable".into()))?;
    let url = format!("/api/documents/blobs/object/{organization_id}/{residency}/{object_id}");
    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let access = Some(trusted.field_access());
    require_receipt_fields(trusted.field_access())?;
    let actor =
        stdb_auth::identity_sql_literal(trusted.actor_identity()).map_err(ApiError::Internal)?;
    let receipt_id = format!(
        "{organization_id}:{}:document:{}",
        query.company_id, query.submission_id
    );
    // This private table is read only through its exact actor/company/model key.
    // It survives document deletion and purge, unlike the version snapshots.
    let canonical = if registration.version_document_id.is_some() {
        Vec::new()
    } else {
        state.stdb.query_sql(&format!(
            "SELECT id, organization_id, company_id, model, operation_key, payload_hash, record_id, created_by FROM record_creation_receipt WHERE id = '{receipt_id}' AND organization_id = {organization_id} AND company_id = {} AND model = 'document' AND created_by = {actor}", query.company_id,
        )).await.map_err(ApiError::internal)?
    };
    if canonical.len() > 1 {
        return Err(ApiError::Conflict(
            "the document submission receipt is ambiguous".into(),
        ));
    }
    let canonical_id = canonical
        .first()
        .map(|row| {
            let text = |camel: &str, snake: &str| {
                row.get(camel)
                    .or_else(|| row.get(snake))
                    .and_then(Value::as_str)
            };
            if text("id", "id") != Some(receipt_id.as_str())
                || crate::query_exec::row_u64(row, "organizationId", "organization_id")
                    .ok()
                    .flatten()
                    != Some(organization_id)
                || crate::query_exec::row_u64(row, "companyId", "company_id")
                    .ok()
                    .flatten()
                    != Some(query.company_id)
                || text("model", "model") != Some("document")
                || text("operationKey", "operation_key") != Some(query.submission_id.as_str())
            {
                return Err(ApiError::Conflict(
                    "the document submission receipt scope is invalid".into(),
                ));
            }
            crate::query_exec::row_u64(row, "recordId", "record_id")
                .ok()
                .flatten()
                .filter(|id| *id > 0)
                .ok_or_else(|| {
                    ApiError::Conflict("the document submission identity is unavailable".into())
                })
        })
        .transpose()?;
    let rows = read_documents(
        trusted.client(),
        "documents",
        organization_id,
        trusted.actor_identity(),
        access,
        Some(query.company_id),
        DocumentReadProjection::UploadReceipt,
    )
    .await?;
    let versions = read_document_versions(
        trusted.client(),
        organization_id,
        trusted.actor_identity(),
        access,
        Some(query.company_id),
        DocumentReadProjection::UploadReceipt,
    )
    .await?;
    let checksum = meta
        .actual_checksum
        .clone()
        .or(meta.expected_checksum.clone())
        .ok_or_else(|| ApiError::Conflict("document submission checksum unavailable".into()))?;
    let scope = DocumentBlobScope {
        organization_id,
        company_id: meta.company_id,
        creator_identity: meta.creator_identity(),
        url: &url,
        checksum: &checksum,
    };
    // Resolve the immutable registration snapshot rather than mutable live
    // metadata or the current version's URL. A deleted/hidden parent denies the
    // receipt even though its original version still exists.
    let matching: Vec<_> = versions
        .iter()
        .filter(|version| {
            let submitted = if let Some(target) = registration.version_document_id.as_deref() {
                crate::query_exec::row_u64(version, "documentId", "document_id")
                    .ok()
                    .flatten()
                    .map(|id| id.to_string())
                    .as_deref()
                    == Some(target)
                    && version
                        .get("createdBy")
                        .or_else(|| version.get("created_by"))
                        .and_then(Value::as_str)
                        .is_some_and(|creator| {
                            creator_matches(Some(creator), &session.identity_hex)
                        })
            } else {
                version
                    .get("metadata")
                    .and_then(Value::as_str)
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    .is_some_and(|metadata| {
                        metadata.get("uploadSubmissionId").and_then(Value::as_str)
                            == Some(query.submission_id.as_str())
                    })
                    && crate::query_exec::row_u64(version, "versionNumber", "version_number")
                        .ok()
                        .flatten()
                        == Some(1)
            };
            submitted
                && version.get("url").and_then(Value::as_str) == Some(url.as_str())
                && version.get("checksum").and_then(Value::as_str) == Some(checksum.as_str())
        })
        .collect();
    if matching.len() > 1 {
        return Err(ApiError::Conflict(
            "multiple documents match this submission; review them before continuing".into(),
        ));
    }
    let document_id = matching
        .first()
        .map(|version| {
            let id = crate::query_exec::row_u64(version, "documentId", "document_id")
                .ok()
                .flatten()
                .ok_or_else(|| {
                    ApiError::Conflict("the document submission identity is unavailable".into())
                })?;
            if registration.version_document_id.is_none() && canonical_id != Some(id) {
                return Err(ApiError::Conflict(
                    "the document submission has no matching canonical save receipt".into(),
                ));
            }
            if !document_blob_is_visible(&scope, access, &rows, std::slice::from_ref(*version)) {
                return Err(ApiError::Forbidden(
                    "the document submission is no longer accessible".into(),
                ));
            }
            if registration.version_document_id.is_some() {
                let text = |camel: &str, snake: &str| {
                    version
                        .get(camel)
                        .or_else(|| version.get(snake))
                        .and_then(Value::as_str)
                };
                if text("fileName", "file_name") != Some(meta.file_name.as_str())
                    || text("mimetype", "mimetype") != Some(meta.content_type.as_str())
                    || crate::query_exec::row_u64(version, "fileSize", "file_size")
                        .ok()
                        .flatten()
                        != Some(meta.expected_size)
                    || text("changesDescription", "changes_description")
                        != registration.changes_description.as_deref()
                    || !registration.matches_restore(text("metadata", "metadata"))
                {
                    return Err(ApiError::Conflict(
                        "the saved document version does not match this submission".into(),
                    ));
                }
            }
            Ok(id.to_string())
        })
        .transpose()?;
    let version_id = matching
        .first()
        .map(|version| {
            crate::query_exec::row_u64(version, "id", "id")
                .ok()
                .flatten()
                .filter(|id| *id > 0)
                .map(|id| id.to_string())
                .ok_or_else(|| {
                    ApiError::Conflict("the saved version identity is unavailable".into())
                })
        })
        .transpose()?;
    if canonical_id.is_some() && document_id.is_none() {
        return Err(ApiError::Gone("this document submission was already saved; its record or original version is no longer available".into()));
    }

    // Resolve current permission rules after every source read. Frozen upload
    // choices must not disclose fields removed while the request was running.
    // A field mask or incomplete read must never certify absence. Retrying the
    // canonical reducer is safe, but the UI must not call it a new registration.
    let registration_state = if document_id.is_some() {
        "registered"
    } else {
        "unconfirmed"
    };
    let still_current = document_id
        .as_deref()
        .and_then(|id| id.parse::<u64>().ok())
        .is_some_and(|id| {
            rows.iter().any(|row| {
                crate::query_exec::row_u64(row, "id", "id").ok().flatten() == Some(id)
                    && row.get("url").and_then(Value::as_str) == Some(url.as_str())
                    && row.get("checksum").and_then(Value::as_str) == Some(checksum.as_str())
            })
        });
    let indexing = if document_id.is_some() && !still_current {
        "superseded"
    } else if document_id.is_some() {
        indexing_status(
            store,
            &object_key,
            document_id.as_deref().unwrap_or_default(),
            &checksum,
            trusted.client(),
            organization_id,
            query.company_id,
        )
        .await?
    } else {
        "pending"
    };
    let bytes_uploaded = storage::size(store, &bin_key).await?.is_some();
    let current_access = crate::session::load_field_access_context(
        &state.stdb,
        &session.identity_hex,
        organization_id,
    )
    .await
    .map_err(ApiError::Internal)?
    .ok_or(ApiError::Unauthorized)?;
    require_receipt_fields(&current_access)?;
    let current_session = ApiSession {
        field_access: Some(current_access),
        ..session
    };
    require_blob_upload(&state, &current_session, &meta, &object_key).await?;
    trusted.require_current_placement(&state.organization_placements)?;
    if meta.completed {
        let bytes = storage::read(store, &bin_key, MAX_UPLOAD_BYTES)
            .await?
            .ok_or_else(|| ApiError::Conflict("completed document bytes are unavailable".into()))?;
        verify_pinned_download(&meta, &bytes, organization_id, &checksum)?;
        ensure_inspected_blob(store, &meta_key, &mut meta, &bytes).await?;
    }
    Ok(Json(UploadReceipt {
        submission_id: query.submission_id,
        object_key,
        url,
        file_name: meta.file_name,
        file_size: meta.expected_size.to_string(),
        mimetype: meta.content_type,
        checksum,
        file_saved: meta.completed,
        bytes_uploaded,
        registration,
        registration_state,
        document_id,
        version_id,
        indexing,
        inspection: meta.inspection,
    }))
}

fn indexing_key(
    object_key: &str,
    document_id: &str,
    checksum: &str,
    outcome: &str,
) -> Result<String, ApiError> {
    let (organization_id, _, _) = parse_object_key(object_key)?;
    let digest = hex::encode(Sha256::digest(
        format!("{object_key}:{document_id}:{checksum}:{outcome}").as_bytes(),
    ));
    Ok(format!(
        "org-{organization_id}/upload-receipts/{}.meta.json",
        &digest[..32]
    ))
}

/// Called only after the ingestion owner has authorized the exact document/blob.
/// A queue acceptance is durable; it is not proof the embedding worker finished.
pub(crate) async fn record_indexing_receipt(
    store: &DocumentBlobStoreConfig,
    object_key: &str,
    document_id: u64,
    checksum: &str,
    queued: bool,
) -> Result<(), ApiError> {
    let outcome = if queued { "queued" } else { "failed" };
    let key = indexing_key(object_key, &document_id.to_string(), checksum, outcome)?;
    storage::put_immutable(store, &key, outcome.as_bytes(), "text/plain").await
}

async fn indexing_status(
    store: &DocumentBlobStoreConfig,
    object_key: &str,
    document_id: &str,
    checksum: &str,
    client: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
) -> Result<&'static str, ApiError> {
    for status in ["queued", "failed"] {
        if storage::read(
            store,
            &indexing_key(object_key, document_id, checksum, status)?,
            16,
        )
        .await?
        .is_some()
        {
            if status == "queued" {
                return Ok(read_worker_status(
                    store,
                    object_key,
                    document_id,
                    checksum,
                    client,
                    organization_id,
                    company_id,
                )
                .await
                .unwrap_or("unavailable"));
            }
            return Ok(status);
        }
    }
    Ok("pending")
}

/// A manifest records exact admitted effects, not worker success. It contains
/// no source text and is private under the already-authorized upload receipt.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct IndexingJobRef {
    pub job_id: u64,
    pub passage_id: u64,
    pub fingerprint: String,
}

pub(crate) async fn record_indexing_manifest(
    store: &DocumentBlobStoreConfig,
    object_key: &str,
    document_id: u64,
    checksum: &str,
    jobs: &[IndexingJobRef],
) -> Result<(), ApiError> {
    validate_job_refs(jobs)?;
    let key = indexing_key(object_key, &document_id.to_string(), checksum, "jobs-v1")?;
    let bytes = serde_json::to_vec(jobs).map_err(ApiError::internal)?;
    storage::put_immutable(store, &key, &bytes, "application/json").await
}

fn validate_job_refs(jobs: &[IndexingJobRef]) -> Result<(), ApiError> {
    let mut ids = std::collections::HashSet::new();
    let mut passages = std::collections::HashSet::new();
    if jobs.is_empty()
        || jobs.len() > 64
        || jobs.iter().any(|job| {
            job.job_id == 0
                || job.passage_id == 0
                || !ids.insert(job.job_id)
                || !passages.insert(job.passage_id)
                || job.fingerprint.len() != 64
                || !job
                    .fingerprint
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    {
        return Err(ApiError::Conflict(
            "document indexing manifest is invalid".into(),
        ));
    }
    Ok(())
}

async fn read_worker_status(
    store: &DocumentBlobStoreConfig,
    object_key: &str,
    document_id: &str,
    checksum: &str,
    client: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
) -> Result<&'static str, ApiError> {
    let key = indexing_key(object_key, document_id, checksum, "jobs-v1")?;
    let Some(bytes) = storage::read(store, &key, 32768).await? else {
        // Legacy queue receipts have no exact expected-job set. They never
        // become complete through newest-row or document-name discovery.
        return Ok("queued");
    };
    let jobs: Vec<IndexingJobRef> = serde_json::from_slice(&bytes).map_err(ApiError::internal)?;
    validate_job_refs(&jobs)?;
    let mut statuses = Vec::with_capacity(jobs.len());
    for job in jobs {
        statuses.push(read_indexing_job_status(client, organization_id, company_id, &job).await?);
    }
    Ok(combine_worker_statuses(&statuses))
}

async fn read_indexing_job_status(
    client: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
    job: &IndexingJobRef,
) -> Result<&'static str, ApiError> {
    let rows = client.query_sql(&format!(
        "SELECT id, organization_id, company_id, queue_name, status, semantic_key FROM queue_job WHERE organization_id = {organization_id} AND id = {} AND queue_name = 'embedding' LIMIT 2", job.job_id
    )).await.map_err(ApiError::internal)?;
    let embeddings = client.query_sql(&format!(
        "SELECT organization_id, company_id, content_type, content_id, expected_fingerprint, index_generation, sync_status FROM search_embedding WHERE organization_id = {organization_id} AND content_type = 'ai_evidence_passage' AND content_id = {} LIMIT 2", job.passage_id
    )).await.map_err(ApiError::internal)?;
    Ok(scoped_worker_status(
        job,
        organization_id,
        company_id,
        &rows,
        &embeddings,
    ))
}

fn scoped_worker_status(
    job: &IndexingJobRef,
    organization_id: u64,
    company_id: u64,
    rows: &[Value],
    embeddings: &[Value],
) -> &'static str {
    let scoped = |row: &Value| {
        crate::query_exec::row_u64(row, "organizationId", "organization_id")
            .ok()
            .flatten()
            == Some(organization_id)
            && crate::query_exec::row_u64(row, "companyId", "company_id")
                .ok()
                .flatten()
                == Some(company_id)
    };
    if rows.len() != 1 || embeddings.len() != 1 || !scoped(&rows[0]) || !scoped(&embeddings[0]) {
        return "unavailable";
    }
    if crate::query_exec::row_u64(&rows[0], "id", "id")
        .ok()
        .flatten()
        != Some(job.job_id)
        || crate::query_exec::row_u64(&embeddings[0], "contentId", "content_id")
            .ok()
            .flatten()
            != Some(job.passage_id)
        || rows[0]
            .get("queueName")
            .or_else(|| rows[0].get("queue_name"))
            .and_then(Value::as_str)
            != Some("embedding")
        || embeddings[0]
            .get("contentType")
            .or_else(|| embeddings[0].get("content_type"))
            .and_then(Value::as_str)
            != Some("ai_evidence_passage")
    {
        return "unavailable";
    }
    worker_status(job, rows, embeddings)
}

fn worker_status(job: &IndexingJobRef, rows: &[Value], embeddings: &[Value]) -> &'static str {
    if rows.len() != 1 || embeddings.len() != 1 {
        return "unavailable";
    }
    let text = |row: &Value, camel: &str, snake: &str| {
        row.get(camel)
            .or_else(|| row.get(snake))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let semantic_key = format!(
        "embedding:ai_evidence_passage:{}:{}:semantic-index-v1",
        job.passage_id, job.fingerprint
    );
    if text(&rows[0], "semanticKey", "semantic_key").as_deref() != Some(&semantic_key)
        || text(
            &embeddings[0],
            "expectedFingerprint",
            "expected_fingerprint",
        )
        .as_deref()
            != Some(&job.fingerprint)
        || text(&embeddings[0], "indexGeneration", "index_generation").as_deref()
            != Some("semantic-index-v1")
    {
        return "unavailable";
    }
    match (
        text(&rows[0], "status", "status").as_deref(),
        text(&embeddings[0], "syncStatus", "sync_status").as_deref(),
    ) {
        (Some("Completed"), Some("synced")) => "completed",
        (Some("DeadLettered" | "Cancelled"), _) | (_, Some("failed")) => "failed",
        (Some("Leased"), Some("pending")) => "running",
        (Some("Pending"), Some("pending")) => "queued",
        _ => "unavailable",
    }
}

fn combine_worker_statuses(statuses: &[&str]) -> &'static str {
    if statuses.is_empty() || statuses.contains(&"unavailable") {
        "unavailable"
    } else if statuses.contains(&"failed") {
        "failed"
    } else if statuses.contains(&"running") {
        "running"
    } else if statuses.iter().all(|status| *status == "completed") {
        "completed"
    } else {
        "queued"
    }
}

#[cfg(test)]
mod restore_registration_tests {
    use super::*;

    #[test]
    fn restores_require_exact_receipt_provenance_and_a_reason() {
        let mut request: UploadRegistration = serde_json::from_value(serde_json::json!({
            "name":"terms.txt","versionDocumentId":"12",
            "changesDescription":"Reinstate terms approved on Friday",
            "restoreFromVersionId":"9007199254740993","restoreBaseVersionId":"9007199254740994"
        }))
        .expect("restore registration");
        assert!(request.validate().is_ok());
        assert!(request.matches_restore(Some(r#"{"restoredFromVersionId":"9007199254740993","restoreBaseVersionId":"9007199254740994"}"#)));
        assert!(!request.matches_restore(None));
        assert!(!request.matches_restore(Some(r#"{"restoredFromVersionId":"9007199254740993","restoreBaseVersionId":"9007199254740995"}"#)));
        request.changes_description = None;
        assert!(request.validate().is_err());
        request.changes_description = Some("Restore the document".into());
        request.restore_base_version_id = request.restore_from_version_id.clone();
        assert!(request.validate().is_err());
        request.restore_base_version_id = None;
        assert!(request.validate().is_err());
        request.restore_from_version_id = None;
        assert!(request.validate().is_ok());
        assert!(request.matches_restore(None));
        assert!(!request.matches_restore(Some(r#"{"restoredFromVersionId":"12"}"#)));
    }
}

#[cfg(test)]
mod worker_status_tests {
    use super::*;

    #[tokio::test]
    async fn nullable_company_status_readback_is_scoped_and_non_mutating() {
        let server = crate::company_read_test_support::serve(|sql| {
            assert!(!sql.contains("company_id ="));
            assert!(sql.contains("organization_id = 1"));
            assert!(sql.ends_with("LIMIT 2"));
            if sql.contains(" FROM queue_job ") {
                assert!(sql.contains("AND id = 10 AND queue_name = 'embedding'"));
                vec![serde_json::json!({"id":10,"organization_id":1,"company_id":2,"queue_name":"embedding","status":"Completed","semantic_key":format!("embedding:ai_evidence_passage:20:{}:semantic-index-v1","a".repeat(64))})]
            } else {
                assert!(sql.contains("AND content_type = 'ai_evidence_passage' AND content_id = 20"));
                vec![serde_json::json!({"organization_id":1,"company_id":2,"content_type":"ai_evidence_passage","content_id":20,"expected_fingerprint":"a".repeat(64),"index_generation":"semantic-index-v1","sync_status":"synced"})]
            }
        }).await;
        let job = IndexingJobRef {
            job_id: 10,
            passage_id: 20,
            fingerprint: "a".repeat(64),
        };
        assert_eq!(
            read_indexing_job_status(&server.client, 1, 2, &job)
                .await
                .unwrap(),
            "completed"
        );
        assert_eq!(
            read_indexing_job_status(&server.client, 1, 3, &job)
                .await
                .unwrap(),
            "unavailable"
        );
        assert_eq!(server.requests.lock().unwrap().len(), 4);
    }

    #[test]
    fn foreign_missing_or_changed_status_references_are_unavailable() {
        let (job, mut rows, mut embeddings) = fixture();
        rows[0]["organizationId"] = serde_json::json!(1);
        rows[0]["companyId"] = serde_json::json!(2);
        rows[0]["queueName"] = serde_json::json!("embedding");
        embeddings[0]["organizationId"] = serde_json::json!(1);
        embeddings[0]["companyId"] = serde_json::json!(2);
        embeddings[0]["contentType"] = serde_json::json!("ai_evidence_passage");
        embeddings[0]["contentId"] = serde_json::json!(20);
        assert_eq!(
            scoped_worker_status(&job, 1, 2, &rows, &embeddings),
            "completed"
        );
        for (column, value) in [
            ("organizationId", serde_json::json!(3)),
            ("companyId", serde_json::json!(3)),
            ("companyId", Value::Null),
            ("companyId", serde_json::json!("bad")),
            ("id", serde_json::json!(11)),
            ("queueName", serde_json::json!("email")),
        ] {
            let mut wrong = rows.clone();
            wrong[0][column] = value;
            assert_eq!(
                scoped_worker_status(&job, 1, 2, &wrong, &embeddings),
                "unavailable"
            );
        }
        for (column, value) in [
            ("organizationId", serde_json::json!(3)),
            ("companyId", serde_json::json!(3)),
            ("companyId", Value::Null),
            ("contentId", serde_json::json!(21)),
            ("contentType", serde_json::json!("other")),
        ] {
            let mut wrong = embeddings.clone();
            wrong[0][column] = value;
            assert_eq!(
                scoped_worker_status(&job, 1, 2, &rows, &wrong),
                "unavailable"
            );
        }
        assert_eq!(
            scoped_worker_status(&job, 1, 2, &[], &embeddings),
            "unavailable"
        );
        assert_eq!(
            scoped_worker_status(
                &job,
                1,
                2,
                &rows,
                &[embeddings[0].clone(), embeddings[0].clone()]
            ),
            "unavailable"
        );
    }

    fn fixture() -> (IndexingJobRef, Vec<Value>, Vec<Value>) {
        let job = IndexingJobRef {
            job_id: 10,
            passage_id: 20,
            fingerprint: "a".repeat(64),
        };
        let rows = vec![
            serde_json::json!({"id":10,"semanticKey":format!("embedding:ai_evidence_passage:20:{}:semantic-index-v1",job.fingerprint),"status":"Completed"}),
        ];
        let embeddings = vec![
            serde_json::json!({"expectedFingerprint":job.fingerprint,"indexGeneration":"semantic-index-v1","syncStatus":"synced"}),
        ];
        (job, rows, embeddings)
    }
    #[test]
    fn completed_requires_both_canonical_finalization_records() {
        let (job, mut rows, mut embeddings) = fixture();
        assert_eq!(worker_status(&job, &rows, &embeddings), "completed");
        rows[0]["status"] = Value::String("Leased".into());
        assert_eq!(worker_status(&job, &rows, &embeddings), "unavailable");
        embeddings[0]["syncStatus"] = Value::String("pending".into());
        assert_eq!(worker_status(&job, &rows, &embeddings), "running");
        rows[0]["status"] = Value::String("Pending".into());
        assert_eq!(worker_status(&job, &rows, &embeddings), "queued");
        rows[0]["status"] = Value::String("DeadLettered".into());
        assert_eq!(worker_status(&job, &rows, &embeddings), "failed");
    }
    #[test]
    fn stale_fingerprints_and_ambiguous_or_missing_rows_never_complete() {
        let (job, rows, mut embeddings) = fixture();
        assert_eq!(worker_status(&job, &[], &embeddings), "unavailable");
        assert_eq!(
            worker_status(&job, &[rows[0].clone(), rows[0].clone()], &embeddings),
            "unavailable"
        );
        embeddings[0]["expectedFingerprint"] = Value::String("b".repeat(64));
        assert_eq!(worker_status(&job, &rows, &embeddings), "unavailable");
    }
    #[test]
    fn partial_passage_sets_do_not_report_completed() {
        assert_eq!(combine_worker_statuses(&[]), "unavailable");
        assert_eq!(combine_worker_statuses(&["completed", "queued"]), "queued");
        assert_eq!(combine_worker_statuses(&["completed", "failed"]), "failed");
        assert_eq!(
            combine_worker_statuses(&["completed", "unavailable"]),
            "unavailable"
        );
        assert_eq!(
            combine_worker_statuses(&["completed", "completed"]),
            "completed"
        );
    }
    #[test]
    fn manifest_requires_unique_exact_job_and_passage_identity() {
        let (job, _, _) = fixture();
        assert!(validate_job_refs(&[job.clone()]).is_ok());
        assert!(validate_job_refs(&[job.clone(), job.clone()]).is_err());
        assert!(validate_job_refs(&[]).is_err());
        assert!(validate_job_refs(&[IndexingJobRef {
            fingerprint: "not-a-hash".into(),
            ..job
        }])
        .is_err());
    }
}
