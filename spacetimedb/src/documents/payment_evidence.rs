//! Task-scoped payment evidence. Only a file's owner can submit a revision.
//! Reading a payment or knowing a document ID never confers file access.
use super::documents::{document, document_version};
use super::folder_hierarchy::{authorized_chain, FolderAccess};
use crate::core::business_changes::business_change;
use crate::helpers::check_permission;
use serde_json::{json, Value};
use spacetimedb::{Identity, ReducerContext};

const MAX_FILES: usize = 10;
const UNAVAILABLE: &str = "Select up to ten of your own unlocked company files in unrestricted folders. Discarded, linked, fiscal and classified files cannot be submitted.";

/// The same canonical material is hashed during approval and retained privately
/// at task creation. This contains no object locations or caller-provided hashes.
pub(crate) fn pins(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    owner: Identity,
    documents: &[u64],
) -> Result<Vec<Value>, String> {
    if documents.is_empty() {
        return Ok(Vec::new());
    }
    check_permission(ctx, org, "document", "read")?;
    check_permission(ctx, org, "document_version", "read")?;
    if documents.len() > MAX_FILES {
        return Err(UNAVAILABLE.into());
    }
    let mut ids = documents.to_vec();
    ids.sort_unstable();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("Each payment attachment may be selected once".into());
    }
    ids.into_iter()
        .map(|id| {
            let doc = ctx
                .db
                .document()
                .id()
                .find(&id)
                .filter(|doc| {
                    doc.organization_id == org
                        && doc.company_id == Some(company)
                        && doc.owner_id == owner
                        && !doc.is_deleted
                        && !doc.is_locked
                        && doc.res_model.is_none()
                        && doc.res_id.is_none()
                        && doc.partner_id.is_none()
                        && doc.fiscal_kind.is_none()
                        && doc.classification_id.is_none()
                })
                .ok_or(UNAVAILABLE)?;
            let folders = authorized_chain(
                ctx,
                org,
                Some(company),
                doc.folder_id,
                FolderAccess::Read,
                false,
            )?;
            if folders.iter().any(|folder| folder.is_access_restricted) {
                return Err(UNAVAILABLE.into());
            }
            let version = ctx
                .db
                .document_version()
                .id()
                .find(&doc.current_version_id.ok_or(UNAVAILABLE)?)
                .filter(|v| {
                    v.organization_id == org
                        && v.document_id == id
                        && v.created_by == owner
                        && v.is_current
                        && v.checksum == doc.checksum
                        && doc.url.as_deref() == Some(v.url.as_str())
                        && v.url.starts_with("/api/documents/blobs/object/")
                })
                .ok_or(UNAVAILABLE)?;
            let checksum = version
                .checksum
                .filter(|digest| {
                    digest.len() == 64
                        && digest
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                })
                .ok_or(UNAVAILABLE)?;
            // A restored document needs a fresh check-in and decision. Neither
            // restoring the parent nor adding it back to a draft revives a grant.
            if ctx
                .db
                .business_change()
                .business_change_by_record()
                .filter((&org, &"document".to_string(), &id))
                .any(|change| {
                    change.company_id == company
                        && change.operation == "delete_document"
                        && change.occurred_at >= version.created_at
                })
            {
                return Err(UNAVAILABLE.into());
            }
            Ok(json!({
                "documentId": id.to_string(),
                "versionId": version.id.to_string(),
                "checksum": checksum,
            }))
        })
        .collect()
}

/// A scheduled job has no document read capability. It can only test whether
/// an already reviewed pin remains current. Never return metadata to a worker.
pub(crate) fn current_rule_source(
    ctx: &ReducerContext,
    owner: [u8; 32],
    pin: lumiere_policy_core::formalities::Proof,
) -> bool {
    use super::documents::doc_folder;
    let org = pin.scope.organization_id;
    let company = pin.scope.company_id;
    let Some(doc) = ctx.db.document().id().find(pin.document_id).filter(|d| {
        d.organization_id == org
            && d.company_id == Some(company)
            && d.owner_id.to_be_byte_array() == owner
            && !d.is_locked
            && !d.is_deleted
            && d.current_version_id == Some(pin.version_id)
            && d.res_model.is_none()
            && d.res_id.is_none()
            && d.partner_id.is_none()
            && d.fiscal_kind.is_none()
            && d.classification_id.is_none()
    }) else {
        return false;
    };
    let mut next = doc.folder_id;
    for _ in 0..super::folder_hierarchy::MAX_FOLDER_DEPTH {
        let Some(id) = next else { break };
        let Some(folder) = ctx.db.doc_folder().id().find(id).filter(|f| {
            f.organization_id == org
                && f.company_id.is_none_or(|v| v == company)
                && !f.is_access_restricted
                && super::folder_lifecycle::is_trashed(f) == Ok(false)
        }) else {
            return false;
        };
        next = folder.parent_id;
    }
    next.is_none()
        && ctx
            .db
            .document_version()
            .id()
            .find(pin.version_id)
            .is_some_and(|v| {
                v.organization_id == org
                    && v.is_current
                    && v.document_id == pin.document_id
                    && v.checksum == Some(hex::encode(pin.sha256))
                    && doc.checksum == v.checksum
                    && doc.url.as_deref() == Some(v.url.as_str())
                    && !ctx
                        .db
                        .business_change()
                        .business_change_by_record()
                        .filter((&org, &"document".to_string(), &pin.document_id))
                        .any(|change| {
                            change.company_id == company
                                && change.operation == "delete_document"
                                && change.occurred_at >= v.created_at
                        })
            })
}
