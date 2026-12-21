//! Wave D — external e-sign TSP envelope metadata + completed PDF version.

use crate::core::business_changes::write_business_audit;
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::documents::commercial_agreements::{
    extract_signature_callback_metadata, metadata_has_processed_event, read_agreement_metadata,
    record_processed_event_in_metadata, write_agreement_metadata, ESignCallbackEvent,
    ESignCallbackOutcome, ESignCallbackStatus, ESignDispatchIntent, StandardESignConnector,
};
use crate::documents::documents::{
    add_document_version, document, AddDocumentVersionParams, Document,
};
use crate::helpers::{check_permission, AuditLogParams};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = document_signature_request,
    public,
    index(accessor = signature_by_document, btree(columns = [document_id])),
    index(accessor = signature_by_org, btree(columns = [organization_id])),
    index(accessor = signature_by_envelope, btree(columns = [external_envelope_id]))
)]
pub struct DocumentSignatureRequest {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: Option<u64>,
    pub document_id: u64,
    /// External TSP name (DocuSign, Adobe Sign, ICP-Brasil provider, …).
    pub provider: String,
    pub external_envelope_id: String,
    /// pending | completed | declined | voided
    pub status: String,
    pub signers_json: Option<String>,
    pub completed_version_id: Option<u64>,
    pub requested_by: Identity,
    pub requested_at: Timestamp,
    pub completed_at: Option<Timestamp>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateDocumentSignatureRequestParams {
    pub provider: String,
    pub external_envelope_id: String,
    pub signers_json: Option<String>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CompleteDocumentSignatureRequestParams {
    pub file_name: String,
    pub file_size: u64,
    pub mimetype: String,
    pub url: String,
    pub checksum: String,
    pub changes_description: Option<String>,
    pub metadata: Option<String>,
}

#[reducer]
pub fn create_document_signature_request(
    ctx: &ReducerContext,
    organization_id: u64,
    document_id: u64,
    params: CreateDocumentSignatureRequestParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "write")?;

    let provider = params.provider.trim().to_string();
    let envelope = params.external_envelope_id.trim().to_string();
    if provider.is_empty() {
        return Err("provider is required".to_string());
    }
    if envelope.is_empty() {
        return Err("external_envelope_id is required".to_string());
    }

    let doc = ctx
        .db
        .document()
        .id()
        .find(&document_id)
        .ok_or("Document not found")?;
    if doc.organization_id != organization_id {
        return Err("Document does not belong to this organization".to_string());
    }
    if doc.is_deleted {
        return Err("Cannot request signature on a deleted document".to_string());
    }

    let company_id = doc.company_id;
    let now_micros = ctx.timestamp.to_micros_since_unix_epoch();
    let actor_hex = ctx.sender().to_hex().to_string();

    // AGR-01: When the target document carries commercial agreement metadata, enforce
    // independent approval and prevent duplicate e-sign envelopes before dispatching.
    let updated_agreement_metadata = if let Some(mut agreement) =
        read_agreement_metadata(doc.metadata.as_deref())?
    {
        if ctx
            .db
            .document_signature_request()
            .signature_by_envelope()
            .filter(&envelope)
            .any(|existing| existing.organization_id == organization_id)
        {
            return Err(format!(
                "e-sign envelope '{envelope}' is already registered for this organization"
            ));
        }
        let connector = StandardESignConnector::enabled(provider.clone());
        let company_scope = company_id.unwrap_or(agreement.company_id);
        agreement
            .dispatch_esign_envelope(&connector, &envelope, &actor_hex, company_scope, now_micros)
            .map_err(String::from)?;
        Some(write_agreement_metadata(
            doc.metadata.as_deref(),
            &agreement,
        )?)
    } else {
        None
    };

    if let Some(new_doc_metadata) = updated_agreement_metadata {
        ctx.db.document().id().update(Document {
            metadata: Some(new_doc_metadata),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..doc
        });
    }

    let row = ctx
        .db
        .document_signature_request()
        .insert(DocumentSignatureRequest {
            id: 0,
            organization_id,
            company_id,
            document_id,
            provider: provider.clone(),
            external_envelope_id: envelope.clone(),
            status: "pending".to_string(),
            signers_json: params.signers_json,
            completed_version_id: None,
            requested_by: ctx.sender(),
            requested_at: ctx.timestamp,
            completed_at: None,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: params.metadata,
        });

    write_business_audit(
        ctx,
        organization_id,
        "create_document_signature_request",
        AuditLogParams {
            company_id,
            table_name: "document_signature_request",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "document_id": document_id,
                    "provider": provider,
                    "external_envelope_id": envelope,
                })
                .to_string(),
            ),
            changed_fields: vec!["status".to_string()],
            metadata: Some("{\"wave\":\"d\"}".to_string()),
        },
    )?;
    Ok(())
}

#[reducer]
pub fn complete_document_signature_request(
    ctx: &ReducerContext,
    organization_id: u64,
    request_id: u64,
    params: CompleteDocumentSignatureRequestParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "write")?;

    let req = ctx
        .db
        .document_signature_request()
        .id()
        .find(&request_id)
        .ok_or("Signature request not found")?;
    if req.organization_id != organization_id {
        return Err("Signature request does not belong to this organization".to_string());
    }
    let callback_meta = extract_signature_callback_metadata(params.metadata.as_deref());

    // AGR-01 idempotency guard: a repeated e-sign provider callback (matching providerEventId or
    // repeated completion on an already-completed commercial agreement envelope) returns Ok(())
    // without creating a duplicate document version or duplicate agreement activation.
    if req.status == "completed" {
        if let Some(ref cb) = callback_meta {
            if metadata_has_processed_event(req.metadata.as_deref(), &cb.provider_event_id) {
                return Ok(());
            }
            if let Some(doc) = ctx.db.document().id().find(&req.document_id) {
                if let Some(mut agreement) = read_agreement_metadata(doc.metadata.as_deref())? {
                    let now_micros = ctx.timestamp.to_micros_since_unix_epoch();
                    let company_scope = req.company_id.unwrap_or(agreement.company_id);
                    let outcome = agreement
                        .handle_esign_callback(
                            ESignCallbackEvent {
                                provider: req.provider.clone(),
                                provider_event_id: cb.provider_event_id.clone(),
                                external_envelope_id: req.external_envelope_id.clone(),
                                organization_id,
                                company_id: company_scope,
                                status: ESignCallbackStatus::Completed,
                                approved_revision_number: cb
                                    .approved_revision_number
                                    .unwrap_or(agreement.current_revision_number),
                                verified_base_content_hash: cb
                                    .verified_base_content_hash
                                    .clone()
                                    .unwrap_or_default(),
                                signed_file_checksum: Some(params.checksum.clone()),
                                document_version_id: req.completed_version_id,
                                verified_signers: cb.verified_signers.clone().unwrap_or_default(),
                                reason: None,
                            },
                            now_micros,
                        )
                        .map_err(String::from)?;
                    if matches!(outcome, ESignCallbackOutcome::DuplicateIgnored { .. }) {
                        return Ok(());
                    }
                }
            }
        }
        return Err(format!(
            "signature request must be pending (got '{}')",
            req.status
        ));
    }
    if req.status != "pending" {
        return Err(format!(
            "signature request must be pending (got '{}')",
            req.status
        ));
    }

    let document_id = req.document_id;
    let now_micros = ctx.timestamp.to_micros_since_unix_epoch();

    // AGR-01 fail-closed activation guard for commercial agreements: validate revision,
    // content hash, independent approval, and required signers BEFORE adding the signed version.
    let mut pending_agreement_update = None;
    if let Some(doc) = ctx.db.document().id().find(&document_id) {
        if let Some(mut agreement) = read_agreement_metadata(doc.metadata.as_deref())? {
            let cb = callback_meta.as_ref().ok_or_else(|| {
                "commercial agreement e-sign completion requires providerEventId, approvedRevisionNumber, verifiedBaseContentHash, and verifiedSigners metadata".to_string()
            })?;
            let approved_revision_number = cb.approved_revision_number.ok_or_else(|| {
                "commercial agreement e-sign completion requires approvedRevisionNumber".to_string()
            })?;
            let verified_base_content_hash = cb
                .verified_base_content_hash
                .clone()
                .filter(|h| !h.is_empty())
                .ok_or_else(|| {
                    "commercial agreement e-sign completion requires verifiedBaseContentHash"
                        .to_string()
                })?;
            let verified_signers = cb.verified_signers.clone().unwrap_or_default();
            let company_scope = req.company_id.unwrap_or(agreement.company_id);

            // Ensure an active intent exists if the envelope was created directly via legacy path.
            if agreement.active_esign_intent.is_none() {
                if let Ok(approval) = agreement.require_current_valid_approval().cloned() {
                    if let Ok(rev) = agreement.current_revision().cloned() {
                        agreement.active_esign_intent = Some(ESignDispatchIntent {
                            provider: req.provider.clone(),
                            external_envelope_id: req.external_envelope_id.clone(),
                            approval_fingerprint: approval.approval_fingerprint,
                            revision_number: rev.revision_number,
                            content_hash: rev.content_hash,
                            signer_emails: agreement
                                .required_signers
                                .iter()
                                .map(|s| s.email.clone())
                                .collect(),
                            dispatched_at_micros: req.requested_at.to_micros_since_unix_epoch(),
                            dispatched_by: req.requested_by.to_hex().to_string(),
                        });
                    }
                }
            }

            let outcome = agreement
                .handle_esign_callback(
                    ESignCallbackEvent {
                        provider: req.provider.clone(),
                        provider_event_id: cb.provider_event_id.clone(),
                        external_envelope_id: req.external_envelope_id.clone(),
                        organization_id,
                        company_id: company_scope,
                        status: ESignCallbackStatus::Completed,
                        approved_revision_number,
                        verified_base_content_hash,
                        signed_file_checksum: Some(params.checksum.clone()),
                        document_version_id: None,
                        verified_signers,
                        reason: None,
                    },
                    now_micros,
                )
                .map_err(String::from)?;
            if matches!(outcome, ESignCallbackOutcome::DuplicateIgnored { .. }) {
                return Ok(());
            }
            pending_agreement_update = Some((doc, agreement));
        }
    }

    add_document_version(
        ctx,
        organization_id,
        document_id,
        AddDocumentVersionParams {
            restore_from_version_id: None,
            restore_base_version_id: None,
            file_name: params.file_name,
            file_size: params.file_size,
            mimetype: params.mimetype,
            url: params.url,
            checksum: params.checksum,
            changes_description: params
                .changes_description
                .or_else(|| Some("Signed copy from external TSP".to_string())),
        },
    )?;

    let version_id = ctx
        .db
        .document()
        .id()
        .find(&document_id)
        .and_then(|d: Document| d.current_version_id)
        .ok_or("signed version missing after add_document_version")?;

    if let Some((_orig_doc, mut agreement)) = pending_agreement_update {
        if let Some(ref mut signed) = agreement.signed_copy {
            signed.document_version_id = Some(version_id);
        }
        if let Some(fresh_doc) = ctx.db.document().id().find(&document_id) {
            let new_doc_meta = write_agreement_metadata(fresh_doc.metadata.as_deref(), &agreement)?;
            ctx.db.document().id().update(Document {
                metadata: Some(new_doc_meta),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..fresh_doc
            });
        }
    }

    let merged_req_metadata = {
        let base_meta = params.metadata.or_else(|| req.metadata.clone());
        if let Some(ref cb) = callback_meta {
            Some(record_processed_event_in_metadata(
                base_meta.as_deref(),
                &cb.provider_event_id,
            )?)
        } else {
            base_meta
        }
    };

    let company_id = req.company_id;
    ctx.db
        .document_signature_request()
        .id()
        .update(DocumentSignatureRequest {
            status: "completed".to_string(),
            completed_version_id: Some(version_id),
            completed_at: Some(ctx.timestamp),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            metadata: merged_req_metadata,
            ..req
        });

    write_business_audit(
        ctx,
        organization_id,
        "complete_document_signature_request",
        AuditLogParams {
            company_id,
            table_name: "document_signature_request",
            record_id: request_id,
            action: "UPDATE",
            old_values: Some("{\"status\":\"pending\"}".to_string()),
            new_values: Some(
                serde_json::json!({
                    "status": "completed",
                    "completed_version_id": version_id,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "status".to_string(),
                "completed_version_id".to_string(),
                "completed_at".to_string(),
            ],
            metadata: Some("{\"wave\":\"d\"}".to_string()),
        },
    )?;
    Ok(())
}
