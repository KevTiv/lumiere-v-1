//! Wave C — document index/retention reducers and scheduled purge.

use crate::core::business_changes::{
    capture_private_business_audit, merge_business_audit_changes, write_private_business_audit,
};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use spacetimedb::{reducer, ReducerContext, ScheduleAt, SpacetimeType, Table};

use crate::core::privacy::data_classification;
use crate::documents::documents::{document, document_version, Document};
use crate::documents::pack_locale::compute_purge_after;
use crate::helpers::{check_permission, AuditLogParams};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = document_retention_purge_job,
    index(accessor = document_retention_purge_job_by_organization, btree(columns = [organization_id])),
    scheduled(run_document_retention_purge)
)]
pub struct DocumentRetentionPurgeJob {
    #[primary_key]
    #[auto_inc]
    pub scheduled_id: u64,
    pub scheduled_at: ScheduleAt,
    pub organization_id: u64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct SetDocumentRetentionParams {
    pub classification_id: Option<u64>,
    pub retention_days: Option<u32>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ScheduleDocumentRetentionPurgeParams {
    pub delay_seconds: Option<u64>,
}

#[reducer]
pub fn set_document_retention(
    ctx: &ReducerContext,
    organization_id: u64,
    document_id: u64,
    params: SetDocumentRetentionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "write")?;

    let doc = ctx
        .db
        .document()
        .id()
        .find(&document_id)
        .ok_or("Document not found")?;
    if doc.organization_id != organization_id {
        return Err("Document does not belong to this organization".to_string());
    }

    let mut retention_days = params.retention_days.or(doc.retention_days);
    let mut classification_id = params.classification_id.or(doc.classification_id);

    if let Some(cid) = params.classification_id {
        let class = ctx
            .db
            .data_classification()
            .id()
            .find(&cid)
            .ok_or("Data classification not found")?;
        if class.organization_id != organization_id {
            return Err("Classification does not belong to this organization".to_string());
        }
        classification_id = Some(cid);
        if params.retention_days.is_none() {
            retention_days = class.retention_days.or(retention_days);
        }
    }

    if doc.is_deleted {
        check_permission(ctx, organization_id, "document", "admin")?;
    }
    let purge_after = if doc.is_deleted {
        match (doc.deleted_at, retention_days) {
            (Some(deleted_at), Some(days)) if days > 0 => {
                Some(compute_purge_after(deleted_at, days))
            }
            _ => None,
        }
    } else {
        None
    };

    let old_values = serde_json::json!({
        "classification_id": doc.classification_id,
        "retention_days": doc.retention_days,
    });
    let company_id = doc.company_id;
    ctx.db.document().id().update(Document {
        classification_id,
        retention_days,
        purge_after,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..doc
    });

    write_private_business_audit(
        ctx,
        organization_id,
        "set_document_retention",
        AuditLogParams {
            company_id,
            table_name: "document",
            record_id: document_id,
            action: "UPDATE",
            old_values: Some(old_values.to_string()),
            new_values: Some(
                serde_json::json!({
                    "classification_id": classification_id,
                    "retention_days": retention_days,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "classification_id".to_string(),
                "retention_days".to_string(),
                "purge_after".to_string(),
            ],
            metadata: None,
        },
    )?;
    Ok(())
}

struct DocumentPurge {
    organization_id: u64,
    doc: Document,
}

impl DocumentPurge {
    /// Preserve each exact cleanup candidate in private evidence in the same commit
    /// as its tombstone. A later storage sweep must independently prove that no
    /// retained reference, hold or writer can still claim the object.
    fn record_document_purge(self, ctx: &ReducerContext, operation_id: &str) -> Result<(), String> {
        let Self {
            organization_id,
            doc,
        } = self;
        let operation = match operation_id {
            "erp.purge_expired_documents" => "purge_expired_documents",
            "erp.purge_reviewed_expired_documents" => "purge_reviewed_expired_documents",
            "erp.run_document_retention_purge" => "run_document_retention_purge",
            _ => return Err("Unrecognized retention operation".into()),
        };
        if crate::documents::legal_hold::document_has_active_legal_hold(
            ctx,
            organization_id,
            doc.id,
        ) {
            return Ok(());
        }
        let now = ctx.timestamp.to_micros_since_unix_epoch();
        let expiry = doc
            .purge_after
            .map(|date| date.to_micros_since_unix_epoch())
            .filter(|date| *date <= now && doc.is_deleted && doc.organization_id == organization_id)
            .ok_or("Document is no longer eligible for retention purge")?;
        let mut changes = Vec::new();
        let mut evidence = Vec::new();
        let mut versions: Vec<_> = ctx
            .db
            .document_version()
            .version_by_document()
            .filter(&doc.id)
            .collect();
        versions.sort_by_key(|version| version.id);
        // A missing or mismatched row would leave its object without a
        // cleanup record after the parent has been removed. Stop before any
        // tombstone instead of silently abandoning its storage reference.
        if versions.is_empty()
            || versions.len() != doc.version_count as usize
            || versions.iter().any(|version| {
                version.organization_id != organization_id
                    || version.document_id != doc.id
                    || version.id == 0
                    || version.checksum.is_none()
                    || version.is_current != (doc.current_version_id == Some(version.id))
            })
            || !versions.iter().any(|version| {
                version.is_current
                    && doc.url.as_deref() == Some(version.url.as_str())
                    && doc.checksum == version.checksum
            })
        {
            return Err("Cannot purge a document with incomplete version history".into());
        }
        for version in versions {
            let intent = serde_json::json!({
                "organizationId": organization_id,
                "companyId": doc.company_id,
                "documentId": doc.id,
                "versionId": version.id,
                "url": version.url,
                "sha256": version.checksum,
                "createdBy": version.created_by.to_hex().to_string(),
                "purgeAfterMicros": expiry,
                "purgedAtMicros": now,
                "legalHold": false,
            })
            .to_string();
            let before = serde_json::json!({"purge_intent": intent}).to_string();
            // Keep space for the field envelope within the private capture budget.
            if before.len() > 64_000 {
                return Err("Document reference exceeds the cleanup evidence limit".into());
            }
            evidence.extend(capture_private_business_audit(
                ctx,
                organization_id,
                operation,
                AuditLogParams {
                    company_id: doc.company_id,
                    table_name: "document_version",
                    record_id: version.id,
                    action: "DELETE",
                    old_values: Some(before),
                    new_values: None,
                    changed_fields: vec!["purged".into()],
                    metadata: None,
                },
            )?);
            changes.push(RowChange::delete(
                "document_version",
                serde_json::json!({"id":version.id}),
            ));
            ctx.db.document_version().id().delete(&version.id);
        }
        evidence.extend(capture_private_business_audit(
            ctx,
            organization_id,
            operation,
            AuditLogParams {
                company_id: doc.company_id,
                table_name: "document",
                record_id: doc.id,
                action: "DELETE",
                old_values: Some(
                    serde_json::json!({"is_deleted": true, "retention_days":doc.retention_days})
                        .to_string(),
                ),
                new_values: None,
                changed_fields: vec!["purged".into()],
                metadata: Some(serde_json::json!({"reason":"retention_purge"}).to_string()),
            },
        )?);
        changes.push(RowChange::delete(
            "document",
            serde_json::json!({"id":doc.id}),
        ));
        ctx.db.document().id().delete(&doc.id);
        record_organization_commit(
            ctx,
            OrganizationCommitInput {
                organization_id,
                operation_id: operation_id.to_string(),
                correlation_id: format!("document:{}:purge", doc.id),
                changes: merge_business_audit_changes(changes, evidence)?,
            },
        )?;
        Ok(())
    }
}

#[reducer]
pub fn purge_expired_documents(ctx: &ReducerContext, organization_id: u64) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "admin")?;

    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let victims: Vec<Document> = ctx
        .db
        .document()
        .iter()
        .filter(|d| {
            d.organization_id == organization_id
                && d.is_deleted
                && d.purge_after
                    .map(|t| t.to_micros_since_unix_epoch() <= now)
                    .unwrap_or(false)
        })
        .collect();

    for doc in victims {
        DocumentPurge {
            organization_id,
            doc,
        }
        .record_document_purge(ctx, "erp.purge_expired_documents")?;
    }
    Ok(())
}

fn reviewed_scope_matches(expected: &[u64], actual: &[u64]) -> bool {
    let expected_set: std::collections::BTreeSet<_> = expected.iter().copied().collect();
    let actual_set: std::collections::BTreeSet<_> = actual.iter().copied().collect();
    !expected.is_empty()
        && !expected_set.contains(&0)
        && expected_set.len() == expected.len()
        && actual_set.len() == actual.len()
        && expected_set == actual_set
}

/// Bind an immediate purge to the exact set the actor reviewed. Eligibility and
/// legal holds are checked in this transaction before any irreversible write.
#[reducer]
pub fn purge_reviewed_expired_documents(
    ctx: &ReducerContext,
    organization_id: u64,
    document_ids: Vec<u64>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "admin")?;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let victims: Vec<Document> = ctx
        .db
        .document()
        .iter()
        .filter(|doc| {
            doc.organization_id == organization_id
                && doc.is_deleted
                && doc
                    .purge_after
                    .is_some_and(|expiry| expiry.to_micros_since_unix_epoch() <= now)
                && !crate::documents::legal_hold::document_has_active_legal_hold(
                    ctx,
                    organization_id,
                    doc.id,
                )
        })
        .collect();
    let actual = victims.iter().map(|doc| doc.id).collect::<Vec<_>>();
    if !reviewed_scope_matches(&document_ids, &actual) {
        return Err(
            "Affected documents or legal holds changed; review a fresh purge preview".into(),
        );
    }
    for doc in victims {
        DocumentPurge {
            organization_id,
            doc,
        }
        .record_document_purge(ctx, "erp.purge_reviewed_expired_documents")?;
    }
    Ok(())
}

#[cfg(test)]
mod reviewed_purge_tests {
    use super::reviewed_scope_matches;
    #[test]
    fn reviewed_scope_requires_exact_set_and_rejects_new_removed_duplicate_or_empty_ids() {
        assert!(reviewed_scope_matches(
            &[9_007_199_254_740_993, 2],
            &[2, 9_007_199_254_740_993]
        ));
        assert!(!reviewed_scope_matches(&[1], &[1, 2]));
        assert!(!reviewed_scope_matches(&[1, 2], &[1]));
        assert!(!reviewed_scope_matches(&[1, 1], &[1]));
        assert!(!reviewed_scope_matches(&[], &[]));
        assert!(!reviewed_scope_matches(&[0], &[0]));
    }
}

#[reducer]
pub fn schedule_document_retention_purge(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ScheduleDocumentRetentionPurgeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "document", "admin")?;
    let delay = params.delay_seconds.unwrap_or(60).max(1);
    let when = ctx.timestamp + std::time::Duration::from_secs(delay);
    ctx.db
        .document_retention_purge_job()
        .insert(DocumentRetentionPurgeJob {
            scheduled_id: 0,
            scheduled_at: ScheduleAt::Time(when),
            organization_id,
        });
    Ok(())
}

#[reducer]
pub fn run_document_retention_purge(
    ctx: &ReducerContext,
    job: DocumentRetentionPurgeJob,
) -> Result<(), String> {
    if ctx.sender() != ctx.database_identity() {
        return Err("Only the scheduler can run a document retention job".into());
    }
    let organization_id = job.organization_id;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    let victims: Vec<Document> = ctx
        .db
        .document()
        .iter()
        .filter(|d| {
            d.organization_id == organization_id
                && d.is_deleted
                && d.purge_after
                    .map(|t| t.to_micros_since_unix_epoch() <= now)
                    .unwrap_or(false)
        })
        .collect();
    for doc in victims {
        DocumentPurge {
            organization_id,
            doc,
        }
        .record_document_purge(ctx, "erp.run_document_retention_purge")?;
    }
    Ok(())
}
