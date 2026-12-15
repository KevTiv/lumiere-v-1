# Company document publications

Publication shares a standalone file in one company. The [payment review workflow](document-history-and-publication.md#what-users-can-do) separately grants access to the supporting files for one task.

## People and actions

1. In the file detail view, **Private draft** identifies the latest eligible owner-only version. The author enters a note that will be visible to the publication audience.
2. Select **Choose a reviewer** to direct the submission to a specific eligible company document administrator. Leave the shared queue selected to allow any other eligible document administrator to review it. Select **Send for review**.
3. The reviewer opens **In review** and downloads the exact submission. The author and eligible reviewers can use **Add comment** to discuss that version. The reviewer can include a private note to the author when choosing **Approve and publish** or **Decline**. The approval prompt names the company. Authors cannot approve their own submissions.
4. Company members with document and version read permissions can download approved versions from **Published**. Checking in a new private draft leaves the published copy available. Approving the next revision moves the older approved copy to **Archive**.
5. The author or an eligible reviewer can withdraw a pending submission. The author or any current document administrator in the company can withdraw a published or archived version. Withdrawal affects that exact version. Already downloaded copies cannot be recalled. Declined, withdrawn or discarded revisions require a new check-in and decision before sharing again.

### Review privacy

- The [reviewer picker](../../api-server/src/document_reviewers.rs) requires the author's current, unlocked draft and company write access. It returns eligible administrators' identities and permitted display names only. Each directory query is capped at 2,000 rows. A failed or empty search leaves private submission disabled until the author selects a person or explicitly switches back to the shared queue.
- The API validates the selected reviewer again on submission. A named review never falls back to the shared queue if that person loses access. The author can withdraw it and submit a fresh version.
- Each review supports 50 comments of up to 500 characters each and a separate decision note of up to 500 characters. A decision requires the same number of comments the reviewer saw. A new reply invalidates an open confirmation.
- The author and eligible reviewers can read pending messages. After the decision, only the author and the deciding reviewer with current administrator access can read the thread and feedback. File readers receive the public submission note. Publication gives them no access to the owner's working versions, generic file URL, ERP record, AI search or upload receipt.

## Release and recovery

Apply application migrations **64** and **65** through the normal storage migration job. Deploy the API and web changes together. Confirm the API can query private SpacetimeDB business history with its server credential. A missing history source blocks file sharing. Check the frontend and API permissions with two distinct users and an ordinary reader before enabling the workflow for a company.

Include `lumiere_platform.document_publication` in PostgreSQL recovery alongside the matching SpacetimeDB history and [managed files](document-file-management.md). The table records the organization, company, exact document/version IDs, SHA-256, author, reason, assigned reviewer, private comments, decision, feedback, deciding reviewer, withdrawal and timestamps. It contains no file bytes or storage URLs. Access is determined at read time. Restore drills must include revocations and private deletion events before reopening downloads. Retain the native `delete_document` evidence for the lifetime of these grants. A future change to cool or prune private events must supply the same deletion check from durable history first.

## Authorization and limitations

- The [publication API](../../api-server/src/document_publications.rs) checks organization placement, company membership, field policy, live parent and unrestricted folder ancestry. It excludes classified, fiscal, partner-linked and record-linked sources. Verified delivery also rejects generated PDFs, non-document blob purposes, mismatched creators and altered bytes.
- Submission and approval require an unlocked, current revision. A stale or locked review cannot be published. A soft deletion hides the file and blocks access to old publications after a restore. Folder trash temporarily hides all descendants until the folder is restored.
- Immutable bytes and permissions are rechecked before publication or delivery. Decisions use a conditional PostgreSQL write. This workflow does not claim an atomic transaction spanning SpacetimeDB and PostgreSQL. Publication only exposes the reviewed revision, including when a later draft arrives concurrently.
- The [native API tests](../../api-server/src/document_publication_tests.rs) cover scope, source eligibility, stale versions, self-approval, archive and revocation. Set `C4_TEST_PG=1` for the PostgreSQL transaction test. The [router workflow test](../../api-server/src/document_blob_route_tests.rs) exercises an actual managed upload, reviewer selection, private discussion, stale decision rejection, administrator role loss, independent approval, private note redaction, authorized template export, download by an ordinary reader, denial on the private URL and withdrawal. The C4 CI job supplies a separate empty PostgreSQL database named `lumiere_document_workflow_test`. The [mounted panel tests](../../frontend/packages/ui/src/documents/document-publication-panel.test.tsx) cover review prompts, exact IDs, stale submissions, archive filtering, scope switches and read denial.

## Optional Git export

This is a one-way download for approved non-sensitive text templates. No Git server, repository credentials or remote writes are involved. A document administrator must have current access to the selected company. Configure the API only after reviewing the template and its history for export. Set `LUMIERE_DOCUMENT_GIT_EXPORTS` to an explicit comma-separated list of `organization/company/document` IDs such as `7/3/21,7/3/44`. An empty list disables exports. There are no wildcard entries.

On the published revision, open **Export approved versions to Git** and choose **Download Git import file**. The download includes the current approval and eligible, unwithdrawn earlier approvals for that document. It omits unpublished drafts, decisions, conversations, identities and storage URLs. A changed grant or loss of access during export cancels the download. An exported file is a separate copy that cannot be recalled.

Import a trusted download in a new private directory. For the first example above, run

```sh
git init --bare template-history.git
git -C template-history.git fast-import < template-7-3-21.fi
git -C template-history.git log -p template-7-3-21 -- template.txt
```

The stream uses a fixed file path and one commit per approved version, ordered by revision ID. It supports at most 30 approvals, UTF-8 text or Markdown up to 1 MiB per revision and 8 MiB total including the import instructions. Never import an untrusted stream. Treat copies in a repository as independently retained data. Removing the opt-in prevents future exports after the API restarts.
