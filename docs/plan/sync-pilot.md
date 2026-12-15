# Offline and messaging pilot

Use one candidate based on main for the signed category reader, warehouse observations and reviewed WhatsApp dispatch. The candidate includes the history of #137–#141 and #251. Do not separately apply their patches. See [integration preflight](pr-integration-preflight.md) before changing any shared gateway, manifest, migration or workflow file.

## What an operator can verify

| Surface | Exercise | Expected result |
| --- | --- | --- |
| Inventory → Product categories | Open the reader online, finish the snapshot and reopen offline. Test a valid lease, expiry, logout and a different company. | Only a previously synchronized scope with valid read authority can reopen cold. Reconnect to renew. No lease permits a write. |
| Warehouse → Stock or Cycle counts | Load the authorized references online. Disconnect, capture an observation and close the tab. Sign back in with the same account, company, browser profile and device. | Unsynchronized rows survive in IndexedDB. A local save never changes stock. A fresh offline launch of the full warehouse workspace is outside this pilot. |
| Warehouse → Sync | Use the explicit sync action. Drop a response after commit, reopen and check again. Race two tabs. Repeat with a changed quantity or a closed count. | A matching receipt decides the outcome. A missing response leaves the observation unresolved. Only a scoped lookup proving absence permits creation. Conflicting or failed observations require investigation. |
| CRM → WhatsApp | Queue a text, inspect the recipient and exact message, then confirm once with a controlled test number. Exercise an expired preview and STOP before confirmation. | Queueing and preview have no delivery effect. A single authorized attempt is recorded. Confirm delivery from a signed callback. Never resend an uncertain attempt automatically. |
| Harness and documents | Replay a continuation from an older wait and a file import from a different connection. | Neither may change the current run or replace the selected company's document. |

## Activation and recovery

1. Deploy compatible server, gateway and web assets together. Verify the [category feed](offline-category-server-feed-status.md) with the actual tenant permissions. Keep cold offline admission disabled until the [signer, origin and public key pins](offline-access-grant-status.md) agree. Expiry bounds access while a device cannot receive revocation.
2. Use managed browser profiles for the pilot. Treat local storage as device data. Browser eviction and clearing site data can destroy unsent observations. Reconcile them before resetting a device. Quarantined legacy records lack sufficient scope for automatic resubmission.
3. Reconcile ambiguous warehouse receipts against the authoritative intent, device, actor, company and payload. Do not invent a fresh idempotency key to clear an unknown outcome. Recheck stock before recording a corrected count.
4. Follow the [WhatsApp setup and controlled test checklist](../plans/whatsapp-meta-alpha-implementation.md). Enable ingestion and validate account binding before outbound sending. Disable sending first if delivery becomes uncertain. Preserve the inbox and attempt history for reconciliation.
5. Roll back offline admission by stopping new grants and shipping the corrected trust configuration. Already disconnected clients can retain valid leases until expiry. Preserve the reader assets and durable queues during the rollback.

## Reviewed count rehearsal

1. Open a cycle count from the assistant. Choose manager review and opt in to returning the result to that conversation. Capture a line offline, reconnect in the same scope and sync. Check that the line is still pending and no inventory has moved.
2. Check the assigned reviewer against the employee's manager or eligible company owner. A missing or ambiguous assignment must fail closed. Try the employee's own account and a different company before opening the request as the assigned reviewer.
3. For a controlled WhatsApp test, provision an existing verified, opted-in CRM conversation. Set `LUMIERE_WHATSAPP_STAFF_BINDINGS` on the API to a JSON array with numeric `organizationId`, `companyId`, `conversationId` and `phoneIdentityId`, the reviewer's hex `userIdentity` and a lowercase `e164Sha256` digest of the exact E.164 number. Keep this configuration private. Queue the reminder and check the preview before confirming delivery. Test revoked consent, a changed assignment and a repeated request. The link opens a signed-in review. An inbound reply carries no approval authority.
4. Approve, then sync again on the employee's device. Verify one count line and one receipt in the originating chat after a lost response and retry. Repeat with a rejection and with changed stock. Neither may apply a stale line. The observation receipt confirms only that the count was recorded.
5. For a single untracked line, select **Review stock adjustment**. Compare the saved sheet, original quantity, count and proposed change. Validate, then post explicitly with the original account. Reopen after a lost response and verify the processed sheet, the new quantity and the separate posted receipt in the same chat. A different posting actor, an archived conversation or revoked access suppresses that chat update. Use the full cycle workflow for multiple lines. A WhatsApp reply or manager decision cannot post stock.

## Staged file changes

Use the existing authorized file import with `metadata.driveDelta` set to `{"op":"bind"}` for the first revision. For a replacement, set `op` to `replace` and supply decimal-string `documentId` and `versionId` plus `baseEtag` and `baseName` from the last synchronized revision. Exercise a replay, a local rename and a stale version before advancing a provider cursor. Google Drive uses `google_drive`. Microsoft providers `onedrive` and `sharepoint` use a drive-scoped `driveId/itemId`.

## Follow-on work

The reviewed count needs a live multi-user delivery rehearsal. Generalized projections, escalation, managed Google and Microsoft OAuth, provider workers and cursors, and bucket reconciliation remain outside this pilot. Keep release certification separate from recorded evidence.
