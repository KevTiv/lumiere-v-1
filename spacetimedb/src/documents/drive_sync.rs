//! Inbound Google Drive, OneDrive and SharePoint files and conflict policy.

mod delta;

use super::folder_hierarchy::{authorized_chain, require_company_access, FolderAccess};
use crate::core::business_changes::write_business_audit;
use spacetimedb::{reducer, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::documents::documents::{
    add_document_version, create_document, document, document_version, lock_is_expired,
    update_document, AddDocumentVersionParams, CreateDocumentParams, Document,
    UpdateDocumentParams,
};
use crate::helpers::{check_permission, AuditLogParams};
use crate::integrations::google_drive::{
    google_drive_connection, DriveConflictPolicy, SyncDirection,
};
use crate::types::{IntegrationStatus, SyncStatus};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = document_external_ref,
    public,
    index(accessor = external_ref_by_document, btree(columns = [document_id])),
    index(accessor = external_ref_by_org, btree(columns = [organization_id])),
    index(accessor = external_ref_by_external_id, btree(columns = [external_id]))
)]
pub struct DocumentExternalRef {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub document_id: u64,
    /// google_drive | onedrive | sharepoint
    pub provider: String,
    pub connection_id: Option<u64>,
    pub external_id: String,
    pub etag: Option<String>,
    pub last_sync_at: Timestamp,
    /// inbound | outbound
    pub last_direction: String,
    pub create_uid: spacetimedb::Identity,
    pub create_date: Timestamp,
    pub write_uid: spacetimedb::Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct SyncExternalFileToDocumentParams {
    pub provider: String,
    pub connection_id: Option<u64>,
    pub external_id: String,
    pub etag: Option<String>,
    pub name: String,
    pub file_name: String,
    pub file_size: u64,
    pub mimetype: String,
    pub url: String,
    pub checksum: String,
    pub folder_id: Option<u64>,
    pub company_id: Option<u64>,
    pub metadata: Option<String>,
}

fn inbound_policy(
    ctx: &ReducerContext,
    organization_id: u64,
    params: &SyncExternalFileToDocumentParams,
) -> Result<DriveConflictPolicy, String> {
    // An uncredentialed import has its own identity and never selects a connected account.
    let Some(connection_id) = params.connection_id else {
        return Ok(DriveConflictPolicy::PreferRemote);
    };
    if params.provider != "google_drive" {
        return Err("Microsoft imports cannot use a Google Drive connection".into());
    }
    check_permission(ctx, organization_id, "integrations", "read")?;
    let conn = ctx
        .db
        .google_drive_connection()
        .id()
        .find(&connection_id)
        .filter(|c| {
            c.organization_id == organization_id
                && (c.company_id.is_none() || c.company_id == params.company_id)
        })
        .ok_or("Drive connection unavailable in this scope")?;
    if !conn.is_active
        || conn.deleted_at.is_some()
        || !conn.sync_enabled
        || conn.status != IntegrationStatus::Active
        || matches!(
            conn.sync_status,
            SyncStatus::Disconnected | SyncStatus::PendingAuth
        )
        || conn.sync_direction == SyncDirection::UploadOnly
        || conn.credentials_reference.trim().is_empty()
    {
        return Err("Drive connection does not allow inbound sync".into());
    }
    let extension = params.file_name.rsplit_once('.').map(|(_, ext)| ext);
    if params.file_size > u64::from(conn.max_file_size_mb) * 1_000_000
        || (!conn.allowed_file_types.is_empty()
            && !conn.allowed_file_types.iter().any(|allowed| {
                allowed.eq_ignore_ascii_case(&params.mimetype)
                    || extension.is_some_and(|ext| {
                        !ext.is_empty() && allowed.trim_start_matches('.').eq_ignore_ascii_case(ext)
                    })
            }))
    {
        return Err("File is outside the Drive connection limits".into());
    }
    Ok(conn.conflict_policy)
}

fn find_external_ref(
    ctx: &ReducerContext,
    organization_id: u64,
    params: &SyncExternalFileToDocumentParams,
) -> Result<Option<(DocumentExternalRef, Document)>, String> {
    let mut matched = None;
    for link in ctx
        .db
        .document_external_ref()
        .external_ref_by_external_id()
        .filter(&params.external_id)
        .filter(|r| {
            r.organization_id == organization_id
                && r.provider == params.provider
                && r.connection_id == params.connection_id
        })
    {
        // The current schema stores company on the document, never infer it from the caller.
        let doc = ctx
            .db
            .document()
            .id()
            .find(&link.document_id)
            .filter(|d| d.organization_id == organization_id)
            .ok_or("Linked document unavailable")?;
        if doc.company_id != params.company_id {
            continue;
        }
        if matched.is_some()
            || ctx
                .db
                .document_external_ref()
                .external_ref_by_document()
                .filter(&doc.id)
                .any(|other| other.provider == params.provider && other.id != link.id)
        {
            return Err("Ambiguous external document binding requires review".into());
        }
        if doc.owner_id != ctx.sender()
            || doc.is_deleted
            || doc.deleted_at.is_some()
            || params
                .folder_id
                .is_some_and(|folder| doc.folder_id != Some(folder))
        {
            return Err("Linked document unavailable".into());
        }
        authorized_chain(
            ctx,
            organization_id,
            doc.company_id,
            doc.folder_id,
            FolderAccess::Write,
            false,
        )?;
        if doc.is_locked
            && doc.locked_by != Some(ctx.sender())
            && !lock_is_expired(&doc, ctx.timestamp)
        {
            return Err("Linked document is locked".into());
        }
        let current = doc
            .current_version_id
            .ok_or("Linked document has no current version")?;
        ctx.db
            .document_version()
            .id()
            .find(&current)
            .filter(|v| {
                v.organization_id == organization_id
                    && v.document_id == doc.id
                    && v.is_current
                    && v.version_number == doc.version_count
                    && v.checksum == doc.checksum
                    && v.file_name == doc.file_name
                    && v.mimetype == doc.mimetype
                    && v.file_size == doc.file_size
                    && doc.url.as_deref() == Some(v.url.as_str())
            })
            .ok_or("Linked document version mismatch")?;
        matched = Some((link, doc));
    }
    Ok(matched)
}

/// Worker-facing reducer: register or update a DMS document from an external file copy/link.
/// Staged deltas use `metadata.driveDelta`: `{"op":"bind"}` or
/// `{"op":"replace","documentId":"7","versionId":"9","baseEtag":"v1","baseName":"Sales"}`.
/// Microsoft item IDs are scoped as `driveId/itemId`. No provider access is granted here.
#[reducer]
pub fn sync_external_file_to_document(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SyncExternalFileToDocumentParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "write")?;

    require_company_access(ctx, organization_id, params.company_id)?;
    let mut params = params;
    params.provider = params.provider.trim().to_ascii_lowercase();
    params.external_id = params.external_id.trim().to_owned();
    params.checksum = params.checksum.trim().to_ascii_lowercase();
    if !matches!(
        params.provider.as_str(),
        "google_drive" | "onedrive" | "sharepoint"
    ) {
        return Err("provider must be google_drive, onedrive or sharepoint".into());
    }
    if params.external_id.is_empty() || params.etag.as_ref().is_some_and(|v| v.trim().is_empty()) {
        return Err("External file ID and supplied ETag must be nonempty".into());
    }
    let provider = &params.provider;
    let external_id = &params.external_id;
    let policy = inbound_policy(ctx, organization_id, &params)?;
    let binding = find_external_ref(ctx, organization_id, &params)?;
    delta::check(
        provider,
        external_id,
        params.company_id,
        params.etag.as_deref(),
        params.metadata.as_deref(),
        binding.as_ref().map(|(link, doc)| delta::Current {
            document_id: doc.id,
            version_id: doc.current_version_id,
            name: &doc.name,
            etag: link.etag.as_deref(),
            metadata: link.metadata.as_deref(),
        }),
    )?;
    if let Some((xref, doc)) = binding {
        let same_bytes = doc.checksum.as_deref() == Some(params.checksum.as_str());
        let same_revision = params.etag.is_some() && params.etag == xref.etag;
        if xref.etag.is_some() && params.etag.is_none()
            || same_revision && !same_bytes
            || same_bytes && params.file_size != doc.file_size
        {
            return Err("Remote revision does not match the registered content".into());
        }
        // A replay, including an unversioned copy, must not undo a local rename
        // or generate a second business event.
        if same_bytes && params.etag == xref.etag {
            return Ok(());
        }
        let skipped = match policy {
            DriveConflictPolicy::Skip => Some("inbound_skipped"),
            DriveConflictPolicy::PreferLocal => Some("inbound_skipped_local"),
            DriveConflictPolicy::Manual => {
                return Err("Remote file changed. Manual policy requires review".into());
            }
            DriveConflictPolicy::PreferRemote => None,
        };

        // A skipped revision must not become the accepted remote baseline.
        if let Some(direction) = skipped {
            ctx.db
                .document_external_ref()
                .id()
                .update(DocumentExternalRef {
                    last_sync_at: ctx.timestamp,
                    last_direction: direction.to_string(),
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..xref
                });
            return Ok(());
        }

        if !same_bytes {
            add_document_version(
                ctx,
                organization_id,
                doc.id,
                AddDocumentVersionParams {
                    restore_from_version_id: None,
                    restore_base_version_id: None,
                    file_name: params.file_name,
                    file_size: params.file_size,
                    mimetype: params.mimetype,
                    url: params.url.clone(),
                    checksum: params.checksum.clone(),
                    changes_description: Some(format!("Synced from {provider}")),
                },
            )?;
            // The version reducer may recognize a retry of an older immutable object.
            // Never stamp its ETag or rename a newer current version on that path.
            ctx.db
                .document()
                .id()
                .find(&doc.id)
                .filter(|d| {
                    d.current_version_id != doc.current_version_id
                        && d.checksum.as_deref() == Some(params.checksum.as_str())
                        && d.url.as_deref() == Some(params.url.as_str())
                })
                .ok_or("Remote revision is stale")?;
        }
        if !params.name.trim().is_empty() && params.name != doc.name {
            // Re-read through the canonical reducer so a rename retains the new version.
            update_document(
                ctx,
                organization_id,
                doc.id,
                UpdateDocumentParams {
                    name: Some(params.name),
                    description: None,
                    folder_id: None,
                    tag_ids: None,
                    is_favorite: None,
                    res_model: None,
                    res_id: None,
                    partner_id: None,
                    metadata: None,
                },
            )?;
        }

        ctx.db
            .document_external_ref()
            .id()
            .update(DocumentExternalRef {
                etag: params.etag,
                last_sync_at: ctx.timestamp,
                last_direction: "inbound".into(),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                metadata: params.metadata.or(xref.metadata),
                ..xref
            });

        write_business_audit(
            ctx,
            organization_id,
            "sync_external_file_to_document",
            AuditLogParams {
                company_id: doc.company_id,
                table_name: "document_external_ref",
                record_id: xref.id,
                action: "UPDATE",
                old_values: None,
                new_values: Some(
                    serde_json::json!({
                        "external_id": external_id,
                        "policy": format!("{:?}", policy),
                    })
                    .to_string(),
                ),
                changed_fields: vec!["etag".to_string(), "last_sync_at".to_string()],
                metadata: Some("{\"wave\":\"d\",\"sync\":\"update\"}".to_string()),
            },
        )?;
        return Ok(());
    }

    // create_document returns () and can recover a prior upload submission. Bind only
    // a row newly created in this transaction, never the highest ID sharing its URL.
    let matching_ids = || {
        ctx.db
            .document()
            .document_by_owner()
            .filter(&ctx.sender())
            .filter(|d| {
                d.organization_id == organization_id
                    && d.company_id == params.company_id
                    && d.url.as_deref() == Some(params.url.as_str())
                    && d.checksum.as_deref() == Some(params.checksum.as_str())
            })
            .map(|d| d.id)
            .collect::<std::collections::BTreeSet<_>>()
    };
    let previous = matching_ids();
    create_document(
        ctx,
        organization_id,
        params.company_id,
        CreateDocumentParams {
            name: params.name.clone(),
            description: Some(format!("Imported from {provider}")),
            file_name: params.file_name.clone(),
            file_size: params.file_size,
            mimetype: params.mimetype.clone(),
            url: params.url.clone(),
            checksum: params.checksum.clone(),
            folder_id: params.folder_id,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: Some(params.metadata.clone().unwrap_or_else(|| {
                serde_json::json!({
                    "external_provider": provider,
                    "external_id": external_id,
                })
                .to_string()
            })),
        },
    )?;

    let current = matching_ids();
    let mut created = current.difference(&previous).copied();
    let document_id = created
        .next()
        .ok_or("No new document created for this binding")?;
    if created.next().is_some() {
        return Err("Ambiguous newly created document".into());
    }

    let xref = ctx.db.document_external_ref().insert(DocumentExternalRef {
        id: 0,
        organization_id,
        document_id,
        provider: provider.clone(),
        connection_id: params.connection_id,
        external_id: external_id.clone(),
        etag: params.etag,
        last_sync_at: ctx.timestamp,
        last_direction: "inbound".to_string(),
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "sync_external_file_to_document",
        AuditLogParams {
            company_id: params.company_id,
            table_name: "document_external_ref",
            record_id: xref.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "document_id": document_id,
                    "provider": provider,
                    "external_id": external_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["external_id".to_string()],
            metadata: Some("{\"wave\":\"d\",\"sync\":\"create\"}".to_string()),
        },
    )?;
    Ok(())
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct SetDriveConflictPolicyParams {
    pub conflict_policy: DriveConflictPolicy,
}

#[reducer]
pub fn set_google_drive_conflict_policy(
    ctx: &ReducerContext,
    organization_id: u64,
    connection_id: u64,
    params: SetDriveConflictPolicyParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "integrations", "write")?;
    let conn = ctx
        .db
        .google_drive_connection()
        .id()
        .find(&connection_id)
        .ok_or("Drive connection not found")?;
    if conn.organization_id != organization_id {
        return Err("Drive connection does not belong to this organization".to_string());
    }

    require_company_access(ctx, organization_id, conn.company_id)?;
    if conn.deleted_at.is_some() {
        return Err("Cannot change policy for a deleted connection".into());
    }
    let company_id = conn.company_id;
    use crate::integrations::google_drive::GoogleDriveConnection;
    ctx.db
        .google_drive_connection()
        .id()
        .update(GoogleDriveConnection {
            conflict_policy: params.conflict_policy.clone(),
            updated_at: ctx.timestamp,
            ..conn
        });

    write_business_audit(
        ctx,
        organization_id,
        "set_google_drive_conflict_policy",
        AuditLogParams {
            company_id,
            table_name: "google_drive_connection",
            record_id: connection_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "conflict_policy": format!("{:?}", params.conflict_policy) })
                    .to_string(),
            ),
            changed_fields: vec!["conflict_policy".to_string()],
            metadata: Some("{\"wave\":\"d\"}".to_string()),
        },
    )?;
    Ok(())
}
