use super::{
    branding_blob_is_visible, creator_matches, document_blob_is_visible,
    document_version_blob_is_visible, expense_receipt_blob_is_visible, require_upload_permission,
    upload_receipts, validate_upload_purpose, BlobMeta, BlobPurpose, BlobReadSelection,
    DocumentBlobScope,
};
use crate::error::ApiError;
use crate::query_exec::{execute_resource_query_for_company, resolve_membership_company_id};
use crate::session::ApiSession;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::require_org;

pub(super) async fn require_blob_company(
    state: &AppState,
    session: &ApiSession,
    company_id: Option<u64>,
) -> Result<(), ApiError> {
    let trusted = TrustedOperationContext::for_resource_read(state, session)?;
    if let Some(company_id) = company_id {
        resolve_membership_company_id(
            trusted.client(),
            trusted.organization_id(),
            trusted.actor_identity(),
            Some(company_id),
            "document blob company scope mismatch",
        )
        .await?;
    }
    Ok(())
}

pub(super) async fn require_blob_upload(
    state: &AppState,
    session: &ApiSession,
    meta: &BlobMeta,
    object_key: &str,
) -> Result<(), ApiError> {
    let organization_id = require_org(session)?;
    if meta.organization_id != organization_id
        || meta.object_key != object_key
        || !creator_matches(meta.creator_identity(), &session.identity_hex)
        || meta.generated_pdf
    {
        return Err(ApiError::NotFound("upload reservation not found".into()));
    }
    if let Some(registration) = meta
        .registration
        .as_ref()
        .filter(|registration| registration.version_document_id.is_some())
    {
        if meta.purpose != BlobPurpose::Document {
            return Err(ApiError::Forbidden(
                "version uploads require the document purpose".into(),
            ));
        }
        upload_receipts::require_version_upload(state, session, meta.company_id, registration)
            .await?;
    } else {
        require_upload_permission(
            session.field_access.as_ref(),
            organization_id,
            &session.identity_hex,
            meta.purpose,
        )?;
    }
    validate_upload_purpose(
        meta.purpose,
        &meta.content_type,
        meta.expected_size,
        meta.company_id,
    )?;
    require_blob_company(state, session, meta.company_id).await
}

/// Each purpose resolves through canonical projected records. The only
/// preregistration read is a bounded, write-authorized branding preview.
pub(super) async fn require_blob_read(
    state: &AppState,
    session: &ApiSession,
    meta: &BlobMeta,
    url: &str,
    pinned_checksum: Option<&str>,
    selection: BlobReadSelection,
) -> Result<(), ApiError> {
    let trusted = TrustedOperationContext::for_resource_read(state, session)?;
    let access = Some(trusted.field_access());
    let scope = DocumentBlobScope {
        organization_id: trusted.organization_id(),
        company_id: meta.company_id,
        creator_identity: meta.creator_identity(),
        url,
        checksum: meta
            .actual_checksum
            .as_deref()
            .ok_or_else(|| ApiError::NotFound("blob checksum is unavailable".into()))?,
    };
    if scope
        .creator_identity
        .and_then(|identity| stdb_auth::identity_sql_literal(identity).ok())
        .is_none()
    {
        return Err(ApiError::NotFound("blob creator is unavailable".into()));
    }
    let query = |resource: &'static str| {
        execute_resource_query_for_company(
            trusted.client(),
            resource,
            scope.organization_id,
            trusted.actor_identity(),
            access,
            scope.company_id,
        )
    };
    let visible = match meta.purpose {
        BlobPurpose::Document => {
            if !stdb_auth::has_resource_read_permission(access, "documents") {
                return Err(ApiError::Forbidden(
                    "document read permission is required".into(),
                ));
            }
            let mut documents = query("documents").await?;
            let document_id = match selection {
                BlobReadSelection::Any => None,
                BlobReadSelection::Document(id) | BlobReadSelection::Current(id) => Some(id),
                BlobReadSelection::Version { document_id, .. } => Some(document_id),
            };
            if let Some(document_id) = document_id {
                documents.retain(|row| {
                    crate::query_exec::row_u64(row, "id", "id").ok().flatten() == Some(document_id)
                });
            }
            let current = !matches!(selection, BlobReadSelection::Version { .. })
                && document_blob_is_visible(&scope, access, &documents, &[]);
            if current || matches!(selection, BlobReadSelection::Current(_)) {
                current
            } else if stdb_auth::has_resource_read_permission(access, "document-versions") {
                let mut versions = query("document-versions").await?;
                if let BlobReadSelection::Version { version_id, .. } = selection {
                    versions.retain(|row| {
                        crate::query_exec::row_u64(row, "id", "id").ok().flatten()
                            == Some(version_id)
                    });
                }
                document_version_blob_is_visible(&scope, access, &documents, &versions)
            } else {
                false
            }
        }
        BlobPurpose::ExpenseReceipt => {
            if !stdb_auth::has_resource_read_permission(access, "expense-receipts") {
                return Err(ApiError::Forbidden(
                    "receipt read permission is required".into(),
                ));
            }
            let receipts = query("expense-receipts").await?;
            expense_receipt_blob_is_visible(&scope, &meta.object_key, access, &receipts)
        }
        BlobPurpose::Branding => {
            if pinned_checksum != Some(scope.checksum) {
                return Err(ApiError::NotFound("pinned branding asset not found".into()));
            }
            validate_upload_purpose(
                meta.purpose,
                &meta.content_type,
                meta.actual_size.unwrap_or(0),
                meta.company_id,
            )?;
            if creator_matches(scope.creator_identity, trusted.actor_identity())
                && require_upload_permission(
                    access,
                    scope.organization_id,
                    trusted.actor_identity(),
                    BlobPurpose::Branding,
                )
                .is_ok()
            {
                true
            } else {
                let templates =
                    if stdb_auth::has_resource_read_permission(access, "document-templates") {
                        query("document-templates").await?
                    } else {
                        Vec::new()
                    };
                if branding_blob_is_visible(&scope, access, &templates, &[]) {
                    true
                } else {
                    let invoices =
                        if stdb_auth::has_resource_read_permission(access, "account-moves") {
                            query("account-moves").await?
                        } else {
                            Vec::new()
                        };
                    branding_blob_is_visible(&scope, access, &templates, &invoices)
                }
            }
        }
    };
    if visible {
        Ok(())
    } else {
        Err(ApiError::NotFound("document blob not found".into()))
    }
}
