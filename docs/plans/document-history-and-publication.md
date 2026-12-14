# Business change review and document recovery

## Rollout status on 14 December 2026

Railway reported no recovery points on the API document volume during the initial inspection. A manual backup of `api-documents-eu` was subsequently created at 19:48 UTC and the **daily** schedule was enabled and confirmed. The production API continues to use its volume. The change to backups did not migrate files, deploy this application code or prove an isolated production restore. See the [backup and recovery runbook](document-file-management.md#backup-and-recovery-of-a-local-document-volume).

### Implemented in this change

- **History & sources** and **Activity** show recorded field additions, removals and edits. New document events preserve exact version references and selected metadata. When both revisions are readable, **Compare versions** opens the recorded pair. Older summary events stay summaries. ERP attachment lists link to the document's version tools.
- **Documents → My files** groups permitted files by company, ERP module, folder and user. A visible parent company is shown when available. Moving or renaming a folder leaves storage keys intact.
- **Documents → Review and publishing** separates private work, submissions, published copies and archived publications. A different document administrator reviews a standalone company file. [Publication rules](document-publications.md) specify eligibility, audience, withdrawal and recovery. No review grants access to the rest of the author's working files.
- **Versions** supports bounded text and CSV line comparisons, supported format previews and restoring an earlier file as a new private revision with a reason. Restore preserves the existing history and checks the reviewed current version. It leaves ERP values and prior publication decisions unchanged.
- **Discarded** is restricted to document administrators. ZIP downloads are generated per file on demand, with checksums and a manifest, for historical versions or for all revisions of a discarded file. The limit is 100 revisions and 50 MiB of source data. Purge records cleanup evidence. [Verified local byte removal](document-file-management.md#verified-cleanup-after-retention-purge) requires a separate maintenance job. Remote copies, derivatives and backups keep their own lifecycle.

### Release requirements

1. Capture a coordinated recovery point for PostgreSQL, SpacetimeDB and managed objects. Rehearse recovery in isolation, including revoked publications and purge evidence. The local fixture drill exercises the tools only.
2. Run the [contracts release workflow](../../.github/workflows/release-contracts.yml) for the new optional restore fields on `AddDocumentVersionParams`. Verify the resulting consumer pin and HTTP option metadata against the generated bindings. Apply application migration 64 through the storage migration job. Roll out compatible database module, API and web builds together.
3. Exercise the [document browser journeys](../../frontend/web/tests/e2e/cov18-document-lock-version.spec.ts) in a seeded test stack. Include a second administrator, an ordinary reader and an unrelated company. Recheck file access after role withdrawal, discard and restore.
4. Approval of a record and its supporting file in one transaction, individually assigned reviewers and optional Git export remain design work. The roadmap below describes these goals separately from current behavior.

## Product decision

Give a business user one **Review changes** view for a record and its supporting documents. A buyer should be able to answer “Who changed the delivery date, what did the supplier agree to, who approved it, and can I recover the previous terms?” without opening an audit log or learning Git.

Keep transactional decisions in the ERP and immutable file versions in private storage. Borrow Git's named revisions, comparisons, explicit publication and preservation of old versions. A Git repository can compare text well, but a branch does not isolate a user's draft from other repository readers. PDF and Office files need format-aware comparison anyway. A deletion commit retains earlier bytes, and copying files to Git or Git LFS adds another store to secure, back up and purge. If a team later needs Git interoperability, test an opt-in export of approved, non-sensitive text templates per tenant. Do not put business records, private drafts or deletion archives in that export.

## Baseline before this change at `215f896d8`

| Area | Observed behavior | Implication |
| --- | --- | --- |
| Production | Railway's production API has the `api-documents-eu` volume mounted at `/data`. Variable names include `LUMIERE_DOCUMENT_BLOB_DIR` and omit the backend selector and document S3 settings. Railway lists `report-artifacts` and `spacetimedb-backups`. | The [default is local](../../api-server/src/config.rs) and the [manifest](../../infra/railway/production-eu-services.json) expects `/data/document-blobs`. Values were redacted. This is configuration evidence only. |
| Recovery | Railway reported zero backups and no scheduled backups for the API volume at inspection. | External copies are unverified. A database backup alone cannot restore the referenced files. |
| Records | [History & sources](../../frontend/packages/ui/src/entity-views/record-change-history.tsx) shows actor, time, operation and authorized before/after fields. [Activity](../../api-server/src/routes/history/general.rs) lists module events. | Some events only have summaries. The [coverage inventory](../evidence/alpha-history-inventory.md) records source signals, not end-to-end coverage. |
| File updates | [Versions](../../spacetimedb/src/documents/documents.rs) preserve file references, checksums, creator, time and notes. Check-in updates the current pointer and records a version count change. Metadata edits supply changed field names without before/after values. | The [viewer](../../frontend/web/components/document-viewer-dialog.tsx) switches versions. The [detail page](../../frontend/web/app/%28modules%29/documents/%5Bid%5D/document-page-client.tsx) has separate Versions and History tabs. Its Changes and Created columns expect fields absent from the [default version projection](../../crates/stdb-auth/assets/resource_registry.json). No general content comparison or restore-as-new-version action was found. |
| Access | [Lists](../../api-server/src/query_exec/documents.rs) filter on document owner and version creator. [File delivery](../../api-server/src/document_blob_access.rs) also checks the trusted uploader. | A folder move or shared flag cannot publish a file to a colleague. A copied URL cannot confer access. |
| Deletion | [Recycle bin restore](../../spacetimedb/src/documents/documents.rs) reverses soft deletion. [Retention purge](../../spacetimedb/src/documents/regional.rs) removes eligible document and version rows subject to holds. Immediate purge checks delete permission, scheduling checks admin. | This differs from an admin-only discard area. The [storage adapter](../../api-server/src/document_blob_store.rs) has no corresponding byte deletion operation. Row removal cannot certify erasure. |

The [alpha register](../evidence/alpha-history-inventory.json) flags 44 of 67 Documents-area candidates with direct or delegated capture helpers. The area also includes Knowledge and communications. For example, version addition shows capture while document creation has a guarded fallback. Inspect the actual fields and saved outcomes before claiming completeness.

## Target folder experience

Use the organization's display name as the tenant root. Within that boundary, [companies can have parents](../../spacetimedb/src/core/organization.rs). Show permitted parent and child companies when relevant. Independent tenants remain separate even if their names or owners match. A group picker can switch tenants without creating inherited access.

```text
Northstar Group / Riverside Foods / Purchasing / Supplier agreements
  My drafts             Personal work, grouped by the signed-in user
  In review             Exact submissions visible to assigned reviewers
  Published             Approved versions for the stated audience
  Archive               Retained older publications
  Discarded             Restricted to authorized administrators
```

These are views over stable IDs. A user's draft area is logically keyed by user ID. Never list other users' private folder names or counts. Keep [storage keys](document-storage-access.md) under `org-<id>/<residency>/<object-id>` with the original binary and metadata. Renaming a company, changing category or restoring a version should preserve links and checksums. Treat cross-company transfer as a separately authorized operation.

## Roadmap for joint record and file review

1. **Save privately.** Keep a draft separate from the published version chain. Record the base record revision, published version ID, author and private file revision. Never advance the shared document pointer on autosave.
2. **Send for review.** Freeze a submission with a reason, proposed record operation, exact file version and checksum, reviewers and intended audience. Pin related evidence by ID. A later edit requires a new submission and decision. Reuse the [Finance proposal and approval design](finance-alpha-change-review-plan.md).
3. **Review changes.** Show field labels, units and exact old/new values from authorized evidence. Use “Earlier value not recorded” for missing values. Show the attached version change alongside the record. Open file comparisons through a separate authorized read of both versions. Never paste extracted text into a broadly readable audit field.
4. **Publish to the named audience.** Default to permitted readers of this module in this company. Recheck permissions, locks, policy, source hashes and both base revisions at application. On conflict show original, current and proposed values and require fresh review. For a combined operation, stage the immutable upload first, then commit the approved record change, published version reference, audience and history together through the domain owner. Bind retry to the submission ID. If an operation cannot guarantee that outcome, present separate outcomes.
5. **Recover.** “Use this version as a draft” starts from an older authorized file while retaining today's published version as the concurrency base. After review, append a new version with its source ID, restoring actor and reason. Preserve the original uploader separately. Replaying a historical upload remains a no-op. Use a dedicated server action with verified source provenance. A document recovery leaves linked record values untouched. Posted entries use their normal correction or reversal procedures.

Keep private lineage separate from the visible publication history. Grant reviewers access only to the submitted revision. A publication binds the exact verified object to a specific scope and audience. Validate the original uploader against trusted storage metadata and the reader against current grants. Apply this policy consistently to list, history, links, direct download, previews, spreadsheets, search, AI retrieval, exports and cached reads. Revocation must hide prior comparisons as well as future downloads.

### File comparison

Start with two authorized, checksum-pinned versions of one document. Show filename, size, uploader, date, note and whether the bytes changed. When the bytes differ, compare bounded plain text by line. Compare structured rows by stable keys where available and clearly label positional comparisons. Reuse the [bounded previews](document-file-management.md) for supported Office formats. Flag truncation and unavailable content. Offer side-by-side previews for PDFs and scans. A checksum mismatch cannot identify which clause changed.

## Lifecycle design and remaining work

Archive keeps accessible history under existing retention rules. Discard removes normal access and records who removed the file, when and why. Make listing, restoring, exporting and purging discarded items admin-only within the authorized scope, including scheduled and legacy paths. Restoring a discarded file should return it to restricted review before any republication.

Offer **Download ZIP** on demand for authorized selections in Archive and Discarded. Include a manifest with version IDs and checksums. If stored ZIPs are required, isolate by tenant, audience and retention boundary, encrypt and track each copy, verify a restore, and expire it under the same policy. Avoid a single shared ZIP that must be rewritten to remove one file. Downloaded copies cannot be recalled.

Before irreversible deletion, recheck the selected IDs, legal holds, retention, shared references and authority. Persist an exact cleanup job before losing object references. Block new references while deleting. Retry safely and verify removal of eligible binaries, metadata, managed ZIPs, previews and indexed derivatives. Preserve minimal permitted audit evidence. Report remaining references, failed cleanups and backup expiry separately. Replay deletion records after a backup restore before reopening access.

## Broader acceptance checks

1. **Prove recovery.** Inventory active, historical and soft-deleted files plus import originals, sidecars and database references. Verify an independent backup and restore to an isolated environment. Reconcile checksums and test an authorized download and a denied read. Use the existing [migration and recovery tooling](document-file-management.md) if moving to S3. Keep the source during verification.
2. **Ship read-only comparison.** Fix the authorized version projection for notes, creator and time through the contract release process. Capture material metadata before/after values and exact revision links going forward. Test absent evidence, equal bytes, changed text, large files, revoked access and scope switches.
3. **Pilot publication in one company and module.** Test an author, reviewer, ordinary reader, administrator and unrelated tenant. Verify private drafts stay hidden, only the approved version appears, stale submissions fail, retries publish once and recovery creates a successor without altering posted records.
4. **Complete lifecycle controls.** Test hold changes after preview, out-of-scope admin requests, restore during pending deletion, shared references, partial cleanup failures, ZIP expiry and disaster recovery after purge. Keep permanent deletion claims limited to verified outcomes.
