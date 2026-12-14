# Company document publications

This first release covers standalone files in a single company. The [business change proposal](document-history-and-publication.md) describes the longer-term combined record and file review.

## People and actions

1. An author saves a normal managed company document. In the file detail view, **Private draft** identifies the latest eligible owner-only version. The author enters a note and selects **Send for review**. The note will be visible to the publication audience.
2. A different document administrator with access to that company opens **In review**, downloads the exact submission and selects **Approve and publish** or **Decline**. The approval prompt names the company. The author cannot approve their own submission.
3. Company members with document and version read permissions can download approved versions from **Published**. Checking in a new private draft leaves the published copy available. Approving the next revision moves the older approved copy to **Archive**.
4. The author or a document administrator can withdraw a submission or publication. Withdrawal acts on that exact version. Already downloaded copies cannot be recalled. Declined, withdrawn or discarded revisions require a new check-in and decision before sharing again.

The designated reviewers are the company's authorized document administrators. This release has no named-person reviewer assignment. A publication is a separate file grant. It grants no access to the owner's document, other working versions, generic blob URL, ERP record, AI search, or upload receipt.

## Release and recovery

Apply application migration **64** through the normal storage migration job. Deploy the API and web changes together. Confirm the API can query private SpacetimeDB business history with its server credential. A missing history source blocks file sharing. Check the frontend and API permissions with two distinct users and an ordinary reader before enabling the workflow for a company.

Include `lumiere_platform.document_publication` in PostgreSQL recovery alongside the matching SpacetimeDB history and [managed files](document-file-management.md). The table records the organization, company, exact document/version IDs, SHA-256, author, reason, decision, reviewer, withdrawal and timestamps. It contains no file bytes or storage URLs. Access is determined at read time. Restore drills must include revocations and private deletion events before reopening downloads. Retain the native `delete_document` evidence for the lifetime of these grants. A future change to cool or prune private events must supply the same deletion check from durable history first.

## Authorization and limitations

- The [publication API](../../api-server/src/document_publications.rs) checks organization placement, company membership, field policy, live parent and unrestricted folder ancestry. It excludes classified, fiscal, partner-linked and record-linked sources. Verified delivery also rejects generated PDFs, non-document blob purposes, mismatched creators and altered bytes.
- Submission and approval require an unlocked, current revision. A stale or locked review cannot be published. A soft deletion hides the file and blocks access to old publications after a restore. Folder trash temporarily hides all descendants until the folder is restored.
- Immutable bytes and permissions are rechecked before publication or delivery. Decisions use a conditional PostgreSQL write. This workflow does not claim an atomic transaction spanning SpacetimeDB and PostgreSQL. Publication only exposes the reviewed revision, including when a later draft arrives concurrently.
- The [native API tests](../../api-server/src/document_publication_tests.rs) cover scope, source eligibility, stale versions, self-approval, archive and revocation. Set `C4_TEST_PG=1` for the PostgreSQL transaction test. The [router workflow test](../../api-server/src/document_blob_route_tests.rs) exercises an actual managed upload, private submission, independent approval, download by an ordinary reader, denial on the private URL, and withdrawal. The C4 CI job supplies a separate empty PostgreSQL database named `lumiere_document_workflow_test`. The [mounted panel tests](../../frontend/packages/ui/src/documents/document-publication-panel.test.tsx) cover review prompts, exact IDs, stale submissions, archive filtering, scope switches and read denial.
