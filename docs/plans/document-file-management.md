# Shared document viewing, recoverable saving, and folder operations

## Delivery scope

Documents and ERP attachments share the same modal viewer for CSV, PDF, supported images, literal text, and inspected XLSX and DOCX. It uses the existing Documents records and immutable versions. The viewer checks the current organization, company, actor, permissions, exact version, and checksum before delivery. Opening a preview does not discard the Documents browser location. Changing the workspace or losing access clears the preview; an outdated response cannot replace the newly selected version.

CSV previews preserve report-shaped rows, including irregular headers, rather than applying the flat-column import contract. Text is displayed literally, not executed as HTML. Preview reads and displayed rows are bounded. Image/PDF object URLs are revoked on replacement and close. Downloads perform a fresh authorization check and retain the server's inspection policy.

Uploads from Documents, version check-in, ERP attachments, chatter, bill originals, and rendered PDF archives use the shared recoverable receipt flow. A receipt binds the authenticated actor/company, upload intent, immutable object, document, and exact version. Retry resumes that intent. A lost registration response or failed AI indexing does not request another document or version. Saving and indexing have distinct outcomes; unsupported AI input is shown as saved with indexing unavailable. Historical version recovery does not overwrite a newer version or release somebody else's lock.

Folders support create, edit/rename, move, explicit move to root, trash, and restore. Documents support explicit move to root from both the list and detail page. Moves validate current source and destination authority, ancestry, scope, cycles, and access widening. Folder trash records a lifecycle marker on the selected root and retains its descendants and file versions. Descendants become unavailable through ancestor checks. Restoring the root preserves independently trashed children and individually deleted files. Permanent empty-folder deletion remains a separate legacy operation and is not exposed by these controls.

Authorized HTTP projections serve document, folder, and version collections. These resources do not accept an unfiltered SQL subscription snapshot that could reinsert rows hidden by ancestor permissions or trash. Visible workspaces refresh them through HTTP every 15 seconds and immediately on window focus; background polling is disabled. Byte delivery and mutations still check current authority on every request. Folder counts reflect only currently visible files. Generated reducer/operation contracts must be published and pinned through the repository's normal contract workflow before this branch is released.

Office previews use the same checksum-pinned byte delivery path as other managed files. The server checks the selected document and version before and after parsing. The isolated worker returns literal data for up to 24 visible worksheets, with up to 100 rows and 20 columns per worksheet. DOCX previews show body paragraphs and simple tables, up to 200 blocks. The viewer indicates when it clips content. The package limit is 5 MB. Active features, external relationships, hidden sheets and dimensions, and workbook formulas require a supported static copy. Multi-sheet XLSX and DOCX are retained for manual use. The existing values-only single-sheet XLSX import and AI checks still apply.

## Backup and recovery of a local document volume

The runtime's `document-blob-migrate` command now supports a complete recovery point independent of the source volume. Each point includes all managed objects, the supplied database references and a final manifest. It preserves current and historical binaries, mutable metadata at capture time, import originals and receipt sidecars. It does not change application storage or restore database tables.

### Routine protection

- Check the production API service's mounted volume in Railway. Confirm that daily backups are enabled for the **API document volume** and that a recent backup exists. Record the volume identity, capture time, expiry and recovery owner. A successful database backup alone cannot restore these files.
- A Railway volume snapshot protects against losing the volume. Rehearse a separate, consistent recovery point using the procedure below, especially before migration, purge or storage maintenance. Record the corresponding SpacetimeDB snapshot ID and Postgres recovery position in the recovery log.
- Use a private, independently administered destination with encryption at rest, restricted read/write credentials, an approved region and retention policy. The CLI writes original bytes and metadata, including private drafts. It does not perform client-side encryption or configure provider immutability. Keep backup and audit access out of the application reader's credentials.

### Capture and check

In an isolated maintenance job configure [the document S3 settings](document-storage-access.md) for the **backup destination**. Keep the running API's environment unchanged. Check conditional creation against the chosen S3-compatible endpoint. The job needs HEAD, GET, and conditional PUT access. S3 must report missing keys as 404. For a local rehearsal instead, append `--local-backup /mnt/private-backups` to each command. That directory must already exist and production copies must live on independent storage.

Fence all document, receipt, import, indexing and cleanup writers, or use a consistent read-only clone made under that fence. Create the [database reference export](#1-establish-the-complete-reference-inventory) at the same recovery point. Use a unique ID shared with the snapshot log. The flag is the operator's assertion of the fence. It cannot stop writers. The following example assumes a pre-existing, private audit directory outside both stores.

```sh
set -eu
umask 077
set -C
id=eu-20261214T130000Z
document-blob-migrate backup /data/document-blobs /audit/references.json "$id" \
  --writers-fenced > "/audit/$id.capture.json"
pin="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["snapshotSha256"])' < "/audit/$id.capture.json")"
document-blob-migrate check-backup "$id" "$pin" > "/audit/$id.check.json"
```

The backup requires a nonempty export. Reconcile exported counts across companies including retained deleted records. The command can validate every supplied reference but cannot detect missing rows in the export. An incomplete upload, an unsupported source entry, a checksum mismatch or a conflicting destination fails the operation. Preserve exceptions for investigation, including uploads abandoned before completion. Do not remove pending files to force acceptance. Resolve them under the owning service's policy, then retry with a new recovery ID.

The backup verifies source and destination bytes before writing `manifest.json` last under `<prefix>/backups/<id>/` on S3 or `<local-backup>/<id>/` locally. Keep the successful capture report and its `snapshotSha256` in a separately protected log. The nested `verification.manifestSha256` identifies just the object inventory. The outer pin binds the recovery ID, capture time and inventory together. A directory without a matching trusted pin is ineligible for restore. Compare object, reference and byte totals and the inventory hash across capture, check and restore reports. S3 verification checks the named objects only.

### Isolated restore drill

On a clean host with read-only backup credentials and the original trusted pin, restore to a fresh directory under an existing, private parent. A pre-existing target is refused. Leave traffic disconnected.

```sh
document-blob-migrate restore-backup "/recovery/$id" "$id" "$pin" \
  > "/audit/$id.restore.json"
```

An unsuccessful restore may leave an incomplete target. Keep it offline and choose a new directory for the next drill. After a successful restore, verify matching inventory hashes and totals. Bring up the corresponding database snapshots and restored files together in isolation. Apply any subsequent purge and access revocation records before opening access. Run the [application recovery checks](#4-rehearse-application-access-and-recovery), including a denied historical download, and record elapsed time and results. The command never points a running application at the recovered directory. Expire complete backups, interrupted copies and drill volumes under the approved retention and legal-hold policy.

## Scheduled encrypted version archives

This optional maintenance job creates independent, compressed recovery copies from a **completed, pinned** document backup. It leaves live files, publication rules, database rows and the on-demand ZIP download unchanged. The archive can recover an individual version after the original backup expires. Retain the coordinated database and full-volume backup process for disaster recovery.

### Select the versions

Export one `document` reference per live document's current binary and one `discarded_document` reference per soft-deleted document's current binary. Use `document_version` for **every** retained revision, including current revisions. Record each version's canonical positive decimal ID as a string. The job selects that organization's versions whose binary key has no live document pointer. An object still current on another document stays out of the archive. For older backups that labeled every parent `document`, the current version of a discarded file is skipped until a new capture with the correct references. Missing live pointers in an incomplete export can misclassify current files. Reconcile the export before publishing its report.

Each revision has a separate deflated ZIP containing the binary, its original metadata and a checksummed manifest. The command encrypts the ZIP with AES-256-GCM using a random nonce and authenticates the tenant and version IDs. It verifies source hashes against the backup inventory, checks uploader and company provenance, then reads back and verifies the encrypted file. Repeating the job keeps existing matching archives and their original sidecars. A conflicting version fails the job. The output lists encrypted file hashes for recovery, original hashes, sizes and counts of current and expired versions skipped.

### Run after a successful capture

On an isolated Linux maintenance host, provision a dedicated owner-only local archive directory per organization and residency, a separate owner-only file containing a random 32-byte key encoded as 64 hex digits, and a private audit directory outside both storage roots. The archive directory must support local advisory directory locks and atomic hard links. Restrict key access to recovery and retention operators. Escrow the key separately and keep the original key for the life of the archive. Do not mount the archive or key in the application. First use writes an `archive.identity` fingerprint that binds this directory to the organization and key. Preserve it together with the encrypted versions and expiry markers. Archive jobs, restores and purges acquire the same exclusive directory lock.

The wrapper needs Bash, jq, GNU coreutils and `document-blob-migrate` on PATH. Supply a protected capture report from the [backup job](#capture-and-check). For S3 backups omit the final `--local-backup ROOT` and provide read-only backup credentials. The example runs against a local backup.

```sh
bash scripts/archive-document-versions.sh 7 /audit/latest.capture.json \
  /archives/org-7 /keys/org-7.hex /archive-receipts --local-backup /mnt/private-backups
```

Invoke this after each accepted capture or atomically replace `/audit/latest.capture.json` on success and schedule the wrapper. An example crontab entry follows.

```cron
15 3 * * * /bin/bash /opt/lumiere/scripts/archive-document-versions.sh 7 /audit/latest.capture.json /archives/org-7 /keys/org-7.hex /archive-receipts --local-backup /mnt/private-backups
```

Monitor the source report's recovery ID and capture time as well as job exit status. Reprocessing yesterday's backup does not prove a new backup was taken. Keep each successful `archive-*.json` receipt in independent audit storage. A failed job may leave a `.partial` report and some encrypted versions. Resolve the cause and rerun against the same capture. Never use a partial report as a trusted pin. No schedule is installed by the CLI.

### Restore a single version

Read the version ID and `archiveSha256` pair from an independently trusted receipt. Check the encrypted bytes, authenticated identity, bounded ZIP contents, metadata and original checksums before restoring to a **new** directory with an existing private parent.

```sh
document-blob-migrate check-archive 7 /archives/org-7 /keys/org-7.hex 202 "$archive_sha256"
document-blob-migrate restore-archive /recovery/version-202 7 /archives/org-7 /keys/org-7.hex 202 "$archive_sha256"
```

The output contains the original managed object and sidecar at their logical paths. Keep them isolated, reconcile purge and withdrawal history and check current authority before any application recovery. A local restore does not grant application access or publish a revision.

## Verified cleanup after retention purge

The retention reducer checks policy and removes eligible rows. A separate privileged, offline maintenance process can verify and remove their managed **local** binary and metadata pairs. This is the only destructive mode of `document-blob-migrate`. Keep the operators, private exports and reports under administrative access controls. Never use a user-supplied payload or an export filtered by one person's access.

1. Reconcile the durable projection with the committed retention run and fence **all** writers, including reference creation, restoration, grants, holds, import and indexing. Maintain that fence from the inventory export through verification. If the fence breaks, discard the preview and start again.
2. Read committed private `business_change` or `organization_business_change` rows for this organization with resource `document_version` and operation `purge_expired_documents`, `purge_reviewed_expired_documents` or `run_document_retention_purge`. From each row's `changes_json` select the `purge_intent` field, decode the JSON in `before`, and match the organization, company and version IDs to the source journal row. Write the decoded objects as a JSON array to `intents.json`. Preserve full-width integers. Missing evidence, missing checksum, duplicate object use or inconsistent provenance requires manual reconciliation. Never construct intents from filenames.
3. Independently export the **current** state into `scope.json`. Supply every retained document ID, including soft-deleted records, every actively held document ID, and the complete set of retained file keys for that organization. Include all retained versions, published copies, submissions, linked assets, receipts, pending imports and other shared references. Keys are logical `org-<id>/<residency>/<object-id>.bin` or `.meta.json` paths. Include both types as applicable. A positive `referencesComplete` declaration is the privileged exporter's attestation. The CLI cannot independently prove database completeness, verify the origin of the exports or establish the fence. Set UTC microsecond timestamps for the export and the end of the maintenance window. Example shape with illustrative IDs and times follows.

```json
{
  "organizationId": "7",
  "exportedAtMicros": 1797242400000000,
  "expiresAtMicros": 1797243300000000,
  "referencesComplete": true,
  "retainedDocumentIds": ["101"],
  "activeHoldDocumentIds": ["102"],
  "retainedObjectKeys": ["org-7/eu/11111111111111111111111111111111.bin"]
}
```

4. Run the read-only preview. Match the root, organization, exact document and version IDs, object paths, hashes and presence flags to the authorized batch. Keep the report in an independent audit log. For an organization with encrypted version archives, append `--archives /archives/org-7 /keys/org-7.hex` to **both** commands, using the organization's actual paths. Match the report's `archiveRoot` and each `archiveSha256` to the independently logged receipts. Investigate missing or unexpected copies before proceeding. Omitting the option limits verification to the live local volume.

```sh
document-blob-migrate preview-purge /data/document-blobs /audit/intents.json /audit/scope.json
```

5. Only after explicit authorization to permanently remove these files, provide the reviewed `planSha256`. The command recomputes the plan under the same fence. The digest covers both input files, the canonical directory, all selected binary and metadata digests and their presence. A changed plan or expired scope fails before the first removal.

```sh
document-blob-migrate apply-purge /data/document-blobs /audit/intents.json /audit/scope.json \
  "${REVIEWED_PLAN_SHA256:?supply the authorized review pin}" --writers-fenced --confirm-delete
```

With `--archives`, the plan also binds the canonical archive path, each encrypted file's digest and expiry state. The command authenticates the archive against the purge intent before accepting the plan. For each selected version it records a durable local expiry marker, removes the encrypted archive if present and verifies its absence. Retain the markers under the same protected root so rerunning an older backup cannot recreate expired versions. Restoring an older archive volume or changing the archive root requires replaying the purge journal before running any archive job.

The process removes the selected live binary first, then its sidecar. Retain the output and require `verifiedAbsent: true`. Failures may leave a partially processed batch. Repeat the export and preview under a new fence before resuming. Missing binaries with intact matching metadata can finish cleanup. A binary without trusted metadata blocks the batch.

The report covers the selected local paths only. Manage remote copies, derived indexes, exported archives, database journals and backup expiry separately. Replay deletion evidence during disaster recovery. An application purge alone cannot certify permanent erasure.

## Storage migration preparation

`document-blob-migrate` is included in the API runtime image. Its migration commands can prepare a local inventory, copy immutable objects, verify them, and copy a reviewed S3 manifest back to a recovery directory. These commands preserve source files and leave storage selection, database URLs and bucket settings unchanged.

The existing [storage configuration and access contract](./document-storage-access.md) still applies. S3 settings use `LUMIERE_DOCUMENT_S3_*`; preparing a migration does not require changing `LUMIERE_DOCUMENT_BLOB_BACKEND` from `local`. Credentials are read from server configuration and are excluded from manifests and verification reports.

### 1. Establish the complete reference inventory

Take consistent, authoritative exports of current documents, **all retained document versions**, saved import admissions/originals, import preparations, and review bindings. Include deleted-but-retained records and every organization/company in the migration. Do not build this inventory from one user's permission-filtered Documents page.

Convert each managed reference into a logical storage key and its independently recorded SHA-256. Document URLs map to `.bin` keys; recovery records may reference `.meta.json` objects. Keep the record ID and reference kind so reviewers can reconcile the counts against the exports:

```json
[
  {
    "kind": "document",
    "recordId": "101",
    "key": "org-7/eu/immutable-object.bin",
    "sha256": "<64 lowercase hexadecimal characters>"
  },
  {
    "kind": "document_version",
    "recordId": "202",
    "key": "org-7/eu/previous-object.bin",
    "sha256": "<independently recorded version checksum>"
  },
  {
    "kind": "import_original",
    "recordId": "<admission identifier>",
    "key": "org-7/import-admissions/<admission identifier>.bin",
    "sha256": "<recorded source checksum>"
  }
]
```

Accepted reference kinds are `document`, `discarded_document`, `document_version`, `import_original`, `import_preparation`, and `import_review_binding`. Distinct records may legitimately refer to the same immutable object. Preserve export evidence outside the blob directory.

The tool verifies supplied reference bindings against object checksums, but **cannot prove that an external database export was complete**. A zero/subset reference list is not migration acceptance. Reconcile counts and missing references explicitly. Legacy metadata repair needs independently reviewed provenance; this tool does not infer an uploader from a copied URL or silently backfill ownership.

### 2. Plan and resolve exceptions

```sh
document-blob-migrate plan /data/document-blobs /migration/references.json /migration/manifest.json
```

The manifest must be a new file outside the source root. Planning enumerates all managed local objects, including upload receipts and import preparation/review sidecars. It validates completed binary/metadata pairs, trusted creator/import provenance, organization/key binding, lengths, and SHA-256. Symlinks, unsupported files, missing references, corrupt pairs, and incomplete uploads fail the plan. Resolve these exceptions explicitly; do not silently omit them to make the copy succeed.

Metadata-only recovery records are preserved byte-for-byte. Their presence and checksum are preservation evidence, **not proof that application recovery succeeds**. Rehearse the recovery flows in step 4.

### 3. Fence writers and copy

Before the final plan and copy, fence every service that can upload, complete, generate, register, index, or update recovery/import records. Capture a consistent database/source snapshot and a fresh manifest while the fence is held. The flag below records the operator's assertion; it does not establish the fence itself.

```sh
document-blob-migrate copy /data/document-blobs /migration/manifest.json --writers-fenced
document-blob-migrate verify /data/document-blobs /migration/manifest.json
```

Copy verifies the complete local inventory before writing, creates binary objects before metadata, and uses immutable create-only writes for both. An interrupted copy can be resumed. Existing identical objects are accepted; conflicting destination bytes are never replaced. Every target object is read back and checked, and the source is checked again to detect intervening changes. Preserve the JSON verification reports, manifest hash, counts, byte totals, reference totals, and non-secret target descriptor.

For a local rehearsal, pass `--local-target /rehearsal/document-blobs` to both commands. Source and target directories must not overlap. The same library path has regression coverage for interrupted copies, conflicting targets, historical versions, import originals, sidecar preservation, source changes, and recovery into a separate directory.

Local verification compares the complete local inventory. **S3 verification covers only manifest keys**, not the entire bucket. `completeLocalInventory: false` in an S3 report is intentional. Establish destination-prefix ownership and investigate unexpected target keys separately. Verify the actual provider's conditional-write behavior; the mock S3 test is not provider certification.

### 4. Rehearse application access and recovery

On an isolated deployment using the verified destination and a consistent database snapshot:

- Preview/download current files and historical versions from Documents and ERP attachments. Include an imported original and a retained/deleted record restored through normal application controls.
- Verify allowed/denied access, revoked membership, cross-company requests, and folders with restricted or trashed ancestors.
- Resume a saved upload receipt after an uncertain registration response. Confirm its document and version IDs do not change and no extra rows are created.
- Retry failed AI indexing independently. Confirm disallowed input remains saved without inappropriate indexing retries, and recovery of a historical version cannot index a newer file as if it were the original request.
- Resume a saved import preparation/review and verify the exact original bytes/checksum and provenance still resolve.
- Recover the reviewed manifest to a separate local directory and repeat representative file/receipt/import checks against it.

```sh
document-blob-migrate recover /recovery/document-blobs /migration/manifest.json --writers-fenced
```

Do not use successful byte-copy tests as a substitute for this application rehearsal.

### 5. Enable only after acceptance

Accept the migration only when the authoritative reference inventory reconciles, every object passes checksum readback, conditional creation works at the actual endpoint, and the access/recovery rehearsals pass. Record the accepted manifest hash and evidence with the normal release review. Then select the same backend/bucket/prefix for every reader and writer, deploy, verify old/current/new downloads, and release the fence.

Retain the original source and database snapshot through acceptance. If S3 receives new writes after cutover, the old manifest and local directory are no longer a complete rollback. Fence again, inventory and verify those additional objects and references, and reconcile them before switching back. The recovery command copies only the reviewed manifest. It does not discover post-cutover data automatically.
