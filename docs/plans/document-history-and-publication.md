# Business change review and document recovery

## Rollout status on 14 December 2026

Railway reported no recovery points on the API document volume during the initial inspection. A manual backup of `api-documents-eu` was subsequently created at 19:48 UTC and the **daily** schedule was enabled and confirmed. The production API continues to use its volume. The change to backups did not migrate files, deploy this application code or prove an isolated production restore. See the [backup and recovery runbook](document-file-management.md#backup-and-recovery-of-a-local-document-volume).

### What users can do

- Open **History & sources** or **Activity** to see authorized field changes and compare the file revisions recorded in a change. The new capture paths cover selected activities in Accounting, CRM, Expenses, Fleet, Inventory, Purchasing, Sales and other modules. Earlier summary-only events stay summaries. The [coverage inventory](../evidence/alpha-history-inventory.md) records where capture code exists. It cannot certify every operation.
- Use **Documents → My files** to browse the signed-in user's documents by company, ERP module and folder. The view shows an accessible parent company where available. Renaming a folder leaves storage keys intact.
- Use **Review and publishing** to choose a company reviewer or send a standalone file to the shared queue. Reviewers and authors can discuss the submitted version privately. After publication, a new draft stays private. See [eligibility and withdrawal](document-publications.md).
- For **payment transaction posting**, an author can submit up to ten eligible supporting files to a configured human approval workflow. The task records exact revision IDs and checksums. The reviewer can inspect the files and decide on the payment. Changing the evidence invalidates the reviewed payment state. Approval posts the payment through the existing finance operation. Task access does not publish the files to other company readers.
- In **Versions**, compare text, Word paragraphs, native PDF text and spreadsheet cells. Restore a previous file as a new private revision with a reason. Restore preserves the later versions and leaves ERP values and publication decisions unchanged.
- Use **Discarded** with document administrator access. Download an on-demand ZIP of historical or discarded versions, with a manifest and checksums, up to 100 revisions and 50 MiB of source data per document. The [scheduled archive job](document-file-management.md#scheduled-encrypted-version-archives) creates separate encrypted recovery copies. A [reviewed offline job](document-file-management.md#verified-cleanup-after-retention-purge) removes eligible managed local files and encrypted archives. Remote objects, derivatives and backups keep their own lifecycles.

### Checks completed in isolation

The four [document browser journeys](../../frontend/web/tests/e2e/cov18-document-lock-version.spec.ts) passed on a seeded development stack. They covered locking and denied retries, upload replay, comparison and restore, private comments, self-approval denial and withdrawal. A separate two-account check exercised named assignment, stale comment counts, independent approval, download integrity and the loss of access after withdrawal.

The [payment workflow test](../../spacetimedb/tests/workflow/payment_review_test.rs) changed a supporting file between submission and approval. The old decision failed and left the payment in draft. A fresh submission posted the payment after approval. The [recovery rehearsal](document-recovery-drill.md#rehearsal-on-14-december-2026) used synthetic data. Production snapshots still require a coordinated rehearsal.

### Release requirements

1. Rehearse a consistent PostgreSQL, SpacetimeDB and managed file restore in isolation. Follow the [recovery drill](document-recovery-drill.md), including withdrawn grants and purge evidence. Keep the environment disconnected from production integrations.
2. Use generated contracts **0.3.197** or a compatible successor for the two restore references. Apply application migrations **64** and **65** through the storage migration job. Deploy compatible database module, API and web builds together.
3. Exercise the [document browser journeys](../../frontend/web/tests/e2e/cov18-document-lock-version.spec.ts) in a seeded test stack. Include a second administrator, an ordinary reader and an unrelated company. Recheck access after role withdrawal, discard and restore.
4. Provision the private archive volume, key, retention procedure and schedule before enabling automatic archival. The Git export is optional and disabled by default. See [approved template exports](document-publications.md#optional-git-export).
5. Configure a human approval route for posting payment transactions with evidence before enabling that flow. Review outstanding payment tasks after upgrading because the payment fingerprint now covers additional material fields. Other ERP operations retain their existing approval flows.

## Product decision

Give a business user one **Review changes** view for a record and its supporting documents. A buyer should be able to answer “Who changed the delivery date, what did the supplier agree to, who approved it, and can I recover the previous terms?” without opening an audit log or learning Git.

Keep transactional decisions in the ERP and immutable file versions in private storage. A Git branch alone cannot isolate private drafts from repository readers. A deletion commit also retains earlier bytes. For teams using Git, a one-way export lets a document administrator download approved history for explicitly enabled text templates. Keep the exported copy private and include it in the recipient's retention procedure.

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

## Payment review pilot

Configure a published human approval route for posting a payment transaction. The author selects up to ten of their own unlocked, standalone company files. Use managed uploads in unrestricted folders. Records with a partner link, classification or fiscal designation are ineligible. A payment with files stays unposted if the route is missing.

In the approval task, check the payment reference, currency and settlement amount. Download and inspect each submitted revision. The web client verifies each download against the submitted checksum before enabling approval. The database checks the payment and file revision metadata again at decision time. If a revision changes, return to the draft and submit it for fresh review. Publishing a document to company readers requires a separate decision.

## Roadmap for joint record and file review in other modules

1. **Save privately.** Keep a draft separate from the published version chain. Record the base record revision, published version ID, author and private file revision. Never advance the shared document pointer on autosave.
2. **Send for review.** Freeze a submission with a reason, proposed record operation, exact file version and checksum, reviewers and intended audience. Pin related evidence by ID. A later edit requires a new submission and decision. Reuse the [Finance proposal and approval design](finance-alpha-change-review-plan.md).
3. **Review changes.** Show field labels, units and exact old/new values from authorized evidence. Use “Earlier value not recorded” for missing values. Show the attached version change alongside the record. Open file comparisons through a separate authorized read of both versions. Never paste extracted text into a broadly readable audit field.
4. **Publish to the named audience.** Default to permitted readers of this module in this company. Recheck permissions, locks, policy, source hashes and both base revisions at application. On conflict show original, current and proposed values and require fresh review. For a combined operation, stage the immutable upload first, then commit the approved record change, published version reference, audience and history together through the domain owner. Bind retry to the submission ID. If an operation cannot guarantee that outcome, present separate outcomes.
5. **Recover.** “Use this version as a draft” starts from an older authorized file while retaining today's published version as the concurrency base. After review, append a new version with its source ID, restoring actor and reason. Preserve the original uploader separately. Replaying a historical upload remains a no-op. Use a dedicated server action with verified source provenance. A document recovery leaves linked record values untouched. Posted entries use their normal correction or reversal procedures.

Keep private lineage separate from the visible publication history. Grant reviewers access only to the submitted revision. A publication binds the exact verified object to a specific scope and audience. Validate the original uploader against trusted storage metadata and the reader against current grants. Apply this policy consistently to list, history, links, direct download, previews, spreadsheets, search, AI retrieval, exports and cached reads. Revocation must hide prior comparisons as well as future downloads.

### File comparison

Both revisions require a fresh authorized read. The viewer can compare literal text, body text from inspected Word previews and native text extracted in a bounded PDF worker. Scans, unavailable text and clipped previews fall back to visual review. Static spreadsheet and reliable CSV previews compare cells by sheet and position. Moving a row can affect several positions. The viewer does not evaluate formulas or reconstruct layout changes. Ambiguous CSV keeps a line comparison. Visual previews remain available for supported formats.

## Lifecycle design and remaining work

Archive keeps accessible history under existing retention rules. Discard removes normal access and records who removed the file, when and why. Make listing, restoring, exporting and purging discarded items admin-only within the authorized scope, including scheduled and legacy paths. Restoring a discarded file should return it to restricted review before any republication.

Offer **Download ZIP** on demand for authorized selections in Archive and Discarded. Include a manifest with version IDs and checksums. If stored ZIPs are required, isolate by tenant, audience and retention boundary, encrypt and track each copy, verify a restore, and expire it under the same policy. Avoid a single shared ZIP that must be rewritten to remove one file. Downloaded copies cannot be recalled.

Before irreversible deletion, recheck the selected IDs, legal holds, retention, shared references and authority. Persist an exact cleanup job before losing object references. Block new references while deleting. Retry safely and verify removal of eligible binaries, metadata, managed ZIPs, previews and indexed derivatives. Preserve minimal permitted audit evidence. Report remaining references, failed cleanups and backup expiry separately. Replay deletion records after a backup restore before reopening access.

## Broader acceptance checks

1. **Prove recovery.** Inventory active, historical and soft-deleted files plus import originals, sidecars and database references. Verify an independent backup and restore to an isolated environment. Reconcile checksums and test an authorized download and a denied read. Use the existing [migration and recovery tooling](document-file-management.md) if moving to S3. Keep the source during verification.
2. **Ship read-only comparison.** Fix the authorized version projection for notes, creator and time through the contract release process. Capture material metadata before/after values and exact revision links going forward. Test absent evidence, equal bytes, changed text, large files, revoked access and scope switches.
3. **Pilot publication in one company and module.** Test an author, reviewer, ordinary reader, administrator and unrelated tenant. Verify private drafts stay hidden, only the approved version appears, stale submissions fail, retries publish once and recovery creates a successor without altering posted records.
4. **Complete lifecycle controls.** Test hold changes after preview, out-of-scope admin requests, restore during pending deletion, shared references, partial cleanup failures, ZIP expiry and disaster recovery after purge. Keep permanent deletion claims limited to verified outcomes.
