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

## Follow-on work

The category feed and warehouse receipts are bounded implementations. A general changefeed spanning projections and search, managed Google and Microsoft OAuth with delta cursors, bucket reconciliation, manager routing, authenticated approval and chat resumption still need their own end-to-end proofs. An inbound WhatsApp reply confers no ERP permission.
