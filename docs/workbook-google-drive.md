# Connecting the original Excel file in Google Drive

A connected sales workbook can read and conditionally replace an existing binary `.xlsx` file in Google Drive. The document owner needs unrestricted organization administration access to the connected workbook, the operating company and the linked document. The inspector accepts workbooks up to 5 MB. A smaller connection limit applies when configured.

## Provision the file

1. In Google Cloud, enable the Google Drive API and configure an OAuth client. Obtain a refresh token with `https://www.googleapis.com/auth/drive.file` from the account that will access the workbook. Choose or open the exact file for that OAuth app, for example through Google Picker. Grant the account edit access if operators will publish changes. The connector uses the v2 binary file resource and its strong ETag.
2. In Lumiere Settings, create or select the Google Drive connection for the company. Set its credentials reference to an identifier from your secret manager. Set its integration status to **Active**, enable sync, allow `xlsx`, and set the file size limit. **DownloadOnly** permits pulls. **Bidirectional** permits reviewed publication. The **Skip** conflict policy disables this workflow.
3. Register the source through the existing `sync_external_file_to_document` integration reducer. Supply `provider = google_drive`, the connection ID, the Google file ID as `external_id`, the operating company, and the original file metadata and checksum. Run this as the user who should own the resulting document. Record its Lumiere document ID. A document can have one Google Drive reference for this flow.
4. Mount a secret-managed JSON file read-only on the API server. Set `LUMIERE_WORKBOOK_DRIVE_CONFIG` to its absolute path on every API-server replica. Provision one entry per allowed company and document. All IDs below are strings.

```json
[
  {
    "organizationId": "42",
    "companyId": "7",
    "documentId": "123",
    "connectionId": "4",
    "fileId": "GOOGLE_FILE_ID",
    "credentialsReference": "vault://lumiere/drive/sales",
    "credentials": {
      "clientId": "GOOGLE_OAUTH_CLIENT_ID",
      "clientSecret": "GOOGLE_OAUTH_CLIENT_SECRET",
      "refreshToken": "GOOGLE_OAUTH_REFRESH_TOKEN"
    }
  }
]
```

With Docker Compose, a deployment override can mount the file as a service secret. Set `WORKBOOK_DRIVE_SECRET_FILE` to the path populated by your secret manager on the deployment host.

```yaml
services:
  api-server:
    environment:
      LUMIERE_WORKBOOK_DRIVE_CONFIG: /run/secrets/workbook_drive
    secrets:
      - workbook_drive
secrets:
  workbook_drive:
    file: ${WORKBOOK_DRIVE_SECRET_FILE}
```

The gateway matches the provisioned tuple against the current document and connection on every transfer. Removing the entry or disabling the Drive connection revokes further transfers. Each request exchanges the refresh token at `oauth2.googleapis.com` and contacts `www.googleapis.com` over HTTPS. Keep both services reachable from the API server.

## Review and publish

In the Sales guided import, approve the original workbook and select its connected workbook entry. Enter the Lumiere document ID under **Original Google Drive workbook** and choose **Connect original**. The server verifies that the remote bytes have the SHA-256 digest of the approved source before saving the link.

Use **Pull latest for review** to inspect changes from Google Drive. Compare and approve the new revision through the guided import. The **Preview changes** action uses this approved revision, its stable row keys, and the selected output column. Choose **Sales order ID** or **Import result**. Inspect the cells, then choose **Confirm write to original file** to publish that exact output. The write requires an unlocked document and an editable Drive file.

Use an unmapped output column. On first publication, the destination must be empty or already have the proposed value. After a successful edit, Lumiere remembers the exact scalar it published for that workbook, worksheet, key column, output column and row key. Later status changes can replace that scalar. An independently edited value blocks publication, and a pre-existing identical value stays unclaimed. A column with published order IDs cannot be repurposed for import results.

The server sends the reviewed file ETag as `If-Match` on the media `PUT`, then checks the downloaded SHA-256 digest. If another editor has changed the file, pull and review the new revision. If confirmation lost its response, retry the same confirmation. The server recognizes an already-published receipt. For an interrupted upload it checks the saved write intent and the exact reviewed output bytes. A new review cannot claim matching bytes written independently before confirmation. To prepare another write after a successful publication, pull and approve the resulting file revision.

The provider tests use a local HTTP server to exercise permission denial, stale preconditions, simultaneous edits and a lost upload response. Live tenant deployment requires the OAuth grant, the document binding, and a binary workbook that returns a strong ETag. Test with a disposable workbook before rollout by changing a cell in Drive between preview and confirmation. A stale confirmation should report a conflict and preserve the independent edit.

## Prepare workbook changes for review

In the linked workbook, enable automatic review preparation. Lumiere checks the exact linked file when Drive reports a change and checks again every 15 minutes to catch missed notifications. The background job uses the enabling administrator's current ERP access on every check. Disable automatic preparation from the same panel to revoke that workbook's grant.

Automatic preparation uses PostgreSQL migration 60 and the existing encrypted ERP operator credentials configured with `STDB_CREDENTIAL_ENCRYPTION_KEY`.

For a one-time check, ask the Assistant `Check workbook "Sales register"` using the saved workbook name, or use its workbook ID. The Assistant opens the review for the selected company.

The job compares the file with the last approved revision using the saved worksheet, row key and mappings, including mapped custom fields. Duplicate notifications and retries reuse the proposal for the same file bytes and approved revision. Open a prepared proposal from the workbook panel or the company's workbook activity. Review the changed rows and acknowledge any worksheet evidence shown before applying. Applying the proposal and publishing ERP results back to Drive each requires its own confirmation.

If the same approval loses its response, the original reviewer can retry it from the saved proposal. Repeated preparation preserves the conflicts recorded in that proposal. After resolving a conflict in the ERP without changing the Drive file, use **Pull latest for review** in Sales to prepare a fresh comparison.

## Monitor the original file

Set `LUMIERE_WORKBOOK_DRIVE_WEBHOOK_BASE` on each API-server replica to the public HTTPS origin of the same Lumiere web deployment. Use an origin without a path. Google sends notifications to `/api/documents/workbook-remote/notifications` on that origin. Keep the public route reachable by Google with a valid TLS certificate. The connection uses the existing OAuth grant for the exact linked binary Drive file.

In the linked workbook, choose **Start monitoring**. The registration requests a one-hour lease and displays the expiry accepted by Drive. Automatic review preparation renews opted-in monitoring. **Renew monitoring** replaces the channel on demand. **Stop monitoring** disables Lumiere's channel immediately and requests removal from Drive. If Drive cannot cancel a channel, it can continue sending callbacks until expiry.

An authenticated Drive change signal creates **Original file change reported** in the company's connected-workbook activity even when the browser is closed. If automatic preparation is enabled, the signal also schedules a check. Lumiere checks the channel's secret digest, Drive resource ID, message number, exact binding and lease. An early initial notification is buffered during registration. Evidence of a change is released only after the Drive registration confirms the resource ID. Events received after an expired or stopped lease are ignored. Renewals can briefly report the same Drive edit through both channels. The subsequent pull verifies file content and supplies the revision for review.

Verify one opt-in channel with a disposable workbook before rollout. Edit the file with the browser closed and reopen the connected-workbook activity. Confirm that the event appears before any pull or ERP action. Stop the channel, repeat the edit, and confirm the stopped channel produces no additional event.
