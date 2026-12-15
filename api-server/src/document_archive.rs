//! Bounded, on-demand export. No ZIP or signed URL is retained by the service.
use std::io::{Cursor, Write};

use super::*;
use serde_json::json;
use stdb_auth::{has_resource_field_read_permission, permission_allowed};
use zip::{write::SimpleFileOptions, ZipWriter};

const MAX_VERSIONS: usize = 100;
const MAX_ARCHIVE_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Archive,
    Discard,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    kind: Kind,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Revision {
    id: u64,
    organization_id: u64,
    document_id: u64,
    version_number: u32,
    file_name: String,
    file_size: u64,
    checksum: String,
    url: String,
    created_by: String,
    is_current: bool,
}

fn unavailable() -> ApiError {
    ApiError::NotFound("Document archive is unavailable".into())
}

fn validate_revisions(
    selection: &Selection,
    owner: &str,
    rows: &mut [Revision],
) -> Result<(), ApiError> {
    if rows.is_empty() {
        return Err(unavailable());
    }
    let mut ids = std::collections::BTreeSet::new();
    let mut size = 0u64;
    let mut numbers = std::collections::BTreeSet::new();
    if rows.len() > MAX_VERSIONS {
        return Err(ApiError::Unprocessable(
            "Too many versions to export".into(),
        ));
    }
    for row in rows.iter() {
        if row.organization_id != selection.organization_id
            || row.document_id != selection.document_id
            || row.id == 0
            || !ids.insert(row.id)
            || row.version_number == 0
            || !numbers.insert(row.version_number)
            || (selection.kind == Kind::Archive && row.is_current)
            || !creator_matches(Some(&row.created_by), owner)
            || row.file_size == 0
        {
            return Err(unavailable());
        }
        validate_pinned_checksum(&row.checksum)?;
        size = size
            .checked_add(row.file_size)
            .filter(|n| *n <= MAX_ARCHIVE_BYTES)
            .ok_or_else(|| ApiError::Unprocessable("Archive exceeds 50 MiB".into()))?;
    }
    rows.sort_unstable_by_key(|row| row.version_number);
    Ok(())
}

async fn authorized_revisions(
    state: &AppState,
    session: &ApiSession,
    selection: &Selection,
) -> Result<Vec<Revision>, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    ctx.require_current_placement(&state.organization_placements)?;
    let access = ctx.field_access();
    let org = ctx.organization_id();
    let company = selection.company_id;
    let doc = selection.document_id;
    let deleted = selection.kind == Kind::Discard;
    if org != selection.organization_id
        || company == 0
        || doc == 0
        || (deleted && !permission_allowed(access, "document", "admin"))
        || !["id", "company_id", "owner_id"]
            .iter()
            .all(|field| has_resource_field_read_permission(Some(access), "documents", field))
        || ![
            "id",
            "document_id",
            "version_number",
            "file_name",
            "file_size",
            "checksum",
            "url",
            "created_by",
            "is_current",
        ]
        .iter()
        .all(|field| has_resource_field_read_permission(Some(access), "document-versions", field))
    {
        return Err(ApiError::Forbidden("Archive permission denied".into()));
    }
    require_blob_company(state, session, Some(company)).await?;
    let resource = if deleted {
        "documents-deleted"
    } else {
        "documents"
    };
    let parents = execute_resource_query_for_company(
        ctx.client(),
        resource,
        org,
        ctx.actor_identity(),
        Some(access),
        Some(company),
    )
    .await?;
    if !parents.iter().any(|row| {
        crate::query_exec::row_u64(row, "id", "id").ok().flatten() == Some(doc)
            && crate::query_exec::row_u64(row, "companyId", "company_id")
                .ok()
                .flatten()
                == Some(company)
    }) {
        return Err(unavailable());
    }
    // A discarded parent has no live version projection. This exact, read-only
    // path retains uploader provenance and never re-enables normal blob URLs.
    let parent = ctx.client().query_sql(&format!(
        "SELECT owner_id FROM document WHERE organization_id = {org} AND id = {doc} AND company_id = {company} AND is_deleted = {deleted}"
    )).await.map_err(ApiError::internal)?;
    let [parent] = parent.as_slice() else {
        return Err(unavailable());
    };
    let owner = parent["ownerId"].as_str().ok_or_else(unavailable)?;
    if !deleted && !creator_matches(Some(owner), ctx.actor_identity()) {
        return Err(unavailable());
    }
    let filter = if deleted {
        ""
    } else {
        " AND is_current = false"
    };
    let mut rows = ctx.client().query_sql(&format!(
        "SELECT id, organization_id, document_id, version_number, file_name, file_size, checksum, url, created_by, is_current FROM document_version WHERE organization_id = {org} AND document_id = {doc}{filter} LIMIT 101"
    )).await.map_err(ApiError::internal)?
        .into_iter().map(|row| serde_json::from_value(row).map_err(|_| unavailable())).collect::<Result<Vec<Revision>,_>>()?;
    validate_revisions(selection, owner, &mut rows)?;
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(rows)
}

async fn verified_bytes(
    store: &DocumentBlobStoreConfig,
    company: u64,
    version: &Revision,
) -> Result<Vec<u8>, ApiError> {
    let key = completed_blob_key(&version.url)?;
    let (org, residency, id) = parse_object_key(&key)?;
    if org != version.organization_id {
        return Err(unavailable());
    }
    let (bytes_key, meta_key) = object_keys(org, &id, &residency);
    let mut meta = read_meta(store, &meta_key).await?;
    if !meta.completed
        || meta.organization_id != org
        || meta.company_id != Some(company)
        || meta.object_key != key
        || meta.purpose != BlobPurpose::Document
        || !creator_matches(meta.creator_identity(), &version.created_by)
        || meta.actual_size != Some(version.file_size)
    {
        return Err(unavailable());
    }
    let bytes = storage::read(store, &bytes_key, version.file_size)
        .await?
        .ok_or_else(unavailable)?;
    verify_pinned_download(&meta, &bytes, org, &version.checksum)?;
    ensure_inspected_blob(store, &meta_key, &mut meta, &bytes).await?;
    Ok(bytes)
}

fn pack(versions: &[Revision], files: Vec<Vec<u8>>) -> Result<Vec<u8>, ApiError> {
    if versions.len() != files.len() {
        return Err(unavailable());
    }
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest = Vec::new();
    for (revision, bytes) in versions.iter().zip(files) {
        let name = sanitize_file_name(&revision.file_name);
        let path = format!(
            "version-{}-{}",
            revision.version_number,
            name.chars().take(180).collect::<String>()
        );
        zip.start_file(&path, options).map_err(ApiError::internal)?;
        zip.write_all(&bytes).map_err(ApiError::internal)?;
        manifest.push(
            json!({"path":path, "documentId":revision.document_id.to_string(),
            "versionId":revision.id.to_string(), "version":revision.version_number,
            "size":bytes.len(), "sha256":revision.checksum}),
        );
    }
    zip.start_file("manifest.json", options)
        .map_err(ApiError::internal)?;
    serde_json::to_writer_pretty(&mut zip, &manifest).map_err(ApiError::internal)?;
    Ok(zip.finish().map_err(ApiError::internal)?.into_inner())
}

pub(super) async fn download(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(selection): Query<Selection>,
) -> Result<Response, ApiError> {
    static EXPORTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = EXPORTS
        .try_acquire()
        .map_err(|_| ApiError::Unavailable("Archive export is busy".into()))?;
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let versions = authorized_revisions(&state, &session, &selection).await?;
    let mut files = Vec::with_capacity(versions.len());
    for version in &versions {
        files.push(
            verified_bytes(
                &state.config.document_blob_store,
                selection.company_id,
                version,
            )
            .await?,
        );
    }
    let (bytes, versions) =
        tokio::task::spawn_blocking(move || pack(&versions, files).map(|bytes| (bytes, versions)))
            .await
            .map_err(ApiError::internal)??;
    let current = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if current.identity_hex != session.identity_hex
        || authorized_revisions(&state, &current, &selection).await? != versions
    {
        return Err(ApiError::Conflict("Archive selection changed".into()));
    }
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"document-versions.zip\"",
            ),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    const OWNER: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    fn version() -> Revision {
        Revision {
            id: u64::MAX,
            organization_id: 1,
            document_id: 9,
            version_number: 1,
            file_name: "../../agreement.txt".into(),
            file_size: 4,
            checksum: hex::encode(Sha256::digest(b"test")),
            url: String::new(),
            created_by: OWNER.into(),
            is_current: false,
        }
    }
    #[test]
    fn zip_uses_safe_paths_and_full_width_manifest_ids() {
        use std::io::Read;
        let bytes = pack(&[version()], vec![b"test".to_vec()]).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(archive.len(), 2);
        let mut contents = String::new();
        archive
            .by_name("version-1-agreement.txt")
            .unwrap()
            .read_to_string(&mut contents)
            .unwrap();
        assert_eq!(contents, "test");
        let manifest: serde_json::Value =
            serde_json::from_reader(archive.by_name("manifest.json").unwrap()).unwrap();
        assert_eq!(manifest[0]["versionId"], u64::MAX.to_string());
        assert_eq!(manifest[0]["sha256"], version().checksum);
        assert!(manifest[0].get("url").is_none());
    }
    #[test]
    fn export_rejects_mixed_scope_duplicates_current_and_oversize() {
        let mut selection = Selection {
            organization_id: 1,
            company_id: 2,
            document_id: 9,
            kind: Kind::Archive,
        };
        assert!(validate_revisions(&selection, OWNER, &mut [version()]).is_ok());
        assert!(validate_revisions(&selection, OWNER, &mut [version(), version()]).is_err());
        for mut row in [
            Revision {
                organization_id: 2,
                ..version()
            },
            Revision {
                document_id: 7,
                ..version()
            },
            Revision {
                created_by: "invalid".into(),
                ..version()
            },
            Revision {
                is_current: true,
                ..version()
            },
            Revision {
                file_size: MAX_ARCHIVE_BYTES + 1,
                ..version()
            },
        ] {
            assert!(validate_revisions(&selection, OWNER, std::slice::from_mut(&mut row)).is_err());
        }
        selection.kind = Kind::Discard;
        assert!(validate_revisions(
            &selection,
            OWNER,
            &mut [Revision {
                is_current: true,
                ..version()
            }]
        )
        .is_ok());
    }
}
