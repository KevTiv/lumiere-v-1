//! Bind a restore to the actor's original snapshot and the revision they reviewed.
//! The caller already checks document writes, folder ancestry, fiscal policy and locks.

use super::documents::{document_version, AddDocumentVersionParams, Document};
use crate::helpers::check_permission;
use spacetimedb::ReducerContext;

pub(super) fn validated_metadata(
    ctx: &ReducerContext,
    document: &Document,
    params: &AddDocumentVersionParams,
    checksum: &str,
) -> Result<Option<String>, String> {
    let (source_id, base_id) = match (
        params.restore_from_version_id,
        params.restore_base_version_id,
    ) {
        (None, None) => return Ok(None),
        (Some(source), Some(base)) if source > 0 && base > 0 && source != base => (source, base),
        _ => return Err("Restoring requires separate original and current versions".into()),
    };
    check_permission(ctx, document.organization_id, "document", "read")?;
    check_permission(ctx, document.organization_id, "document_version", "read")?;
    if document.owner_id != ctx.sender() || document.company_id.is_none() {
        return Err("The document is unavailable for restoration".into());
    }
    if !params
        .changes_description
        .as_deref()
        .is_some_and(|note| !note.trim().is_empty() && note.len() <= 8_000)
    {
        return Err("A reason is required to restore an earlier file".into());
    }

    // Keep the same owner/creator boundary as authorized version reads. Never
    // accept a source hash, name or version from another document as proof.
    let read = |id| {
        ctx.db
            .document_version()
            .id()
            .find(&id)
            .filter(|version| {
                version.organization_id == document.organization_id
                    && version.document_id == document.id
                    && version.created_by == ctx.sender()
            })
            .ok_or("The selected document version is unavailable")
    };
    let source = read(source_id)?;
    let base = read(base_id)?;
    if source.is_current
        || source.version_number >= base.version_number
        || source.checksum.as_deref() != Some(checksum)
        || source.file_size != params.file_size
        || source.file_name != params.file_name
        || source.mimetype != params.mimetype
    {
        return Err("The uploaded file does not match the selected earlier version".into());
    }
    Ok(Some(
        serde_json::json!({
            "restoredFromVersionId": source.id.to_string(),
            "restoreBaseVersionId": base.id.to_string(),
        })
        .to_string(),
    ))
}
