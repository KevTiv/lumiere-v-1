# Review historical WhatsApp exports

Use **Messages → WhatsApp → Chat exports** for a manager’s authorized chat export. This works independently of Meta account setup. It adds user-supplied evidence. It cannot grant live group access, verify participants, authorize a WhatsApp reply or recreate deleted messages. The existing **Import WhatsApp text** dialog still supports posting one selected excerpt to a discussion.

## Before importing

Follow [collaboration storage setup](messaging-calendar-pilot.md#prepare-collaboration-storage). Run `cargo run --locked -p api-server --bin work-migrate` even if an earlier pilot was installed. Apply runtime grants to the new tables and sequences. Restrict runtime access to the API and the dedicated inspection worker. Protect backups, restrict access to audit records and decide how to retain or remove personal data before collecting it.

| Person | Required ERP access in the active company |
| --- | --- |
| Reader | `integrations:read` and `operational_message:read` for the history queue, original text, proposed data, review log and file downloads |
| Importer | Reader access and `operational_message:create` to submit an export and edit their own pending records |
| Reviewer | Reader access and `integrations:write` to correct, approve, reject or reopen an eligible record. Linking a CRM contact also requires current contact read access. |
| Module operator | Reader access plus destination read and create permissions and all normal module checks. POS uses its register and session permissions. |

**The audience is company-wide among these readers.** Exclude unrelated messages and sensitive information, particularly payroll, medical and personal details. Use separate importer and reviewer roles if the company requires independent review. An operator with both permissions can approve their own upload. There is no automatic approval.

## Import a conversation

1. Ask an authorized participant to use WhatsApp’s **Export chat** action and transfer the file through an approved channel. Export without media when the text suffices.
2. Select **Preview export**. Choose a UTF-8 Android or iOS TXT file or an unencrypted ZIP containing one TXT transcript. The browser parses the file locally. Choose the correct day/month order, identify the source chat consistently and check the original local timestamps.
3. Filter and select work messages. Check skipped entries. Attachments are excluded by default. When required, opt in to including supported receipts that the transcript explicitly references. Check the preview and destination company, acknowledge authorization and choose **Import selected messages**.
4. To add more history, export again and select the same source name. The server compares normalized chat and sender names, original timestamp, trimmed message text and occurrence number in the export within the same company. An exact match does not replace a prior decision. A later receipt can fill a missing file on a pending message and increments its revision. Identical messages in the same minute are distinguished by occurrence. Renamed senders, differently formatted times, edited text, a different export language or truncated repetitions can change matching. Review overlaps before posting.

| Limit | Supported input |
| --- | --- |
| Transcript | One UTF-8 TXT, up to 4 MiB and 10,000 messages. Individual message text is limited to 8,000 UTF-8 bytes. |
| ZIP | Up to 24 MiB packed and 24 MiB total expanded. Stored or DEFLATE ZIP32 only. Unsupported browsers may need the extracted TXT. |
| Receipts | One unambiguous linked JPEG, PNG, WebP or PDF per message, up to 3 MiB each. Unmatched and unsupported files are skipped. |
| Request | Up to 20 MiB including encoded files and proposals. Select fewer messages or omit receipts if the request exceeds this limit. |
| Review | 50 search results per page. Select up to 100 for one decision. The review log shows the most recent 200 revisions. |

## Scan and read a receipt

All included files enter quarantine, including files imported before this upgrade. A current clean scan of the same bytes is required for download, text extraction, approval and new ERP handoffs. An unavailable scanner keeps the file blocked. A blocked item can still be rejected. Text-only reports continue to work without a worker. A clean result means no malware was detected. Verify the source independently.

1. Select one pending message. The importer of that item or a reviewer can choose **Extract receipt text** after the scan clears. OCR runs locally on the server. It reads a single image or the first three PDF pages. It never requests more WhatsApp history or sends evidence to an AI service.
2. Choose **Review receipt text** and compare it with the original. Select individual suggestions for the total, currency, date, time or reference. Check the printed decimal separator and distinguish the amount due from cash tendered. Ambiguous values need manual entry. The preview shows up to 8,000 characters and disables suggestions if shortened. Recognition rejects results over 16,000 characters.
3. Save or submit the draft for review. OCR never approves a record or overwrites the original chat. If OCR fails, review the clean receipt manually. **Retry malware scan** and **Retry text extraction** are separate actions.

### Install the inspection worker

- Run the collaboration migration first. Install Linux `util-linux`, `poppler-utils`, `tesseract-ocr` and the desired language packs. Default paths are `/usr/bin/prlimit`, `/usr/bin/pdftoppm` and `/usr/bin/tesseract`. For the last two, absolute paths can be set with `LUMIERE_RECEIPT_PDFTOPPM` and `LUMIERE_RECEIPT_TESSERACT`. Set `LUMIERE_RECEIPT_LANGUAGES` to installed packs such as `eng+fra`. The provided image includes English.
- Provision a private ClamAV daemon and keep signatures current with freshclam. Configure `StreamMaxLength` and `MaxFileSize` at least 3 MiB, a larger `MaxScanSize` and `AlertExceedsMax yes`. Set `LUMIERE_RECEIPT_CLAMD_ADDR` to its host and port. The clamd TCP protocol has no authentication or encryption. Use loopback or an isolated protected link. Never expose this port publicly.
- Give the worker its own `LUMIERE_WORK_DATABASE_URL` using the same database. Limit its role to schema usage, reading the necessary evidence columns and updating inspection columns. It needs no ERP token or provider keys. Isolate it as a non-root process with a read-only filesystem, memory limits and network access only to PostgreSQL and clamd. Keep native decoders patched. Treat OCR text and originals as sensitive data with the same retention requirements.
- Run `cargo run --locked -p api-server --bin receipt-worker` under supervision. Append `-- --once` to handle at most one due file. With Compose, supply that restricted database URL as `LUMIERE_RECEIPT_DATABASE_URL` and start `docker compose --profile receipts up -d receipt-worker`. The daemon is provisioned separately.
- Structural checks reject unsupported or active PDFs, including encrypted PDFs and compressed object streams, and images over 8,192 pixels per edge or 16 megapixels. The worker streams bytes to clamd with a 15-second deadline. OCR has a 60-second deadline. Expired two-minute leases can be reclaimed. Transient errors retry after 1, 5, 15 and then 60 minutes. Clean files are scheduled for renewal after six days. Access expires at seven days without a fresh scan. Monitor pending and unavailable rows and signature age. A file that fails a later scan remains blocked. Existing posted records are retained for investigation.

For example, after provisioning a dedicated PostgreSQL login named `receipt_worker` with no other grants, apply these privileges as the schema owner.

```sql
GRANT USAGE ON SCHEMA work TO receipt_worker;
GRANT SELECT (id, status, file_data, file_mime, scan_digest, ocr_status, ocr_text,
              ocr_requested_by, inspection_after, inspection_until,
              inspection_attempts, inspection_lease),
      UPDATE (scan_status, scan_digest, scanned_at, ocr_status, ocr_text,
              inspection_after, inspection_until, inspection_attempts, inspection_lease)
  ON work.whatsapp_history TO receipt_worker;
```

## Correct and approve

Search for a store, sender, reference, amount or phrase and filter by chat, module and review status. Compare the original with the draft before choosing an action. The rules recognize common English, French and Swahili reports. A report can be incomplete or classified incorrectly. The proposed business date can come from the chat timestamp. Check time zone, date, exact amount, currency, quantities and sender independently.

A single pending message may also be analyzed by a supported browser’s **already installed** on-device language model at the user’s request. Review its proposed changes before applying any to the editor. No model is downloaded and there is no remote AI fallback. On other browsers, use the rule-based proposal and manual editor.

The editor can suggest an active named company contact. Prior approved mappings suggest a contact and store only for the same source and sender with consistent history. The sender may be reporting on behalf of someone else. Never assume they are the employee, supplier or payment counterparty.

Correct the destination and fields, enter a decision reason and confirm. Use single-record review when changing the proposal. Batch approval keeps the selected proposals as shown. A stale revision blocks the whole batch. A reviewer can reopen rejected or approved reports before use. Review history retains earlier proposals, reasons, actors and timestamps. An applied record must be corrected using its destination workflow.

## Complete the authorized ERP action

Approval makes a report eligible for **Continue in** its destination. Opening the link passes only the local history ID. Inspect the proposal and original, check for an existing ERP record, then start the draft. The server reserves it for 20 minutes and checks again immediately before submission. A cancelled draft may have to wait for the reservation to expire. Normal ERP validation and posting controls remain in effect.

| Report | Destination and remaining checks |
| --- | --- |
| Register count | POS cash review. Verify till, session, date, count and currency. On a closed session choose **Attach historical count**. This preserves the original balances, report chain and ledger. |
| Inventory count | Inventory adjustment draft. Choose the matching untracked product, stock location and reason. Lot and serial identifiers require their normal workflow. |
| Supplier order | Purchase requisition draft. Confirm product, quantity, unit, supplier context and approvals before ordering. |
| Attendance | HR attendance punch. Choose the employee and verify actual times. Absences need leave review. |
| Expense | Expenses. Check the employee, currency, date and supporting receipt in the expense workflow. |
| Payment | Accounting payment form. Choose direction, counterparty and journal explicitly. A chat message alone cannot prove settlement. |
| Meeting | Calendar. Check the proposed date, time zone and duration. Timed events start with an editable one-hour duration. Date-only drafts default to all-day. No invitations are sent on import. |
| Follow-up | Calendar activities. Review the title, due date and assignment. Reserve a private time block separately if needed. |
| Other | Retain as evidence, reject, or reclassify and complete the required fields before approval. |

The archive and native ERP database have separate transactions. POS evidence is linked within its register transaction. Other forms confirm the newly created record and its source before recording the link. If a form says the save succeeded but the link could not be confirmed, **check the destination before trying again**. An approved status alone cannot prove the ERP save failed. The importer never retries a financial operation automatically.

## Pilot checks

Use fictional messages in a test company first. Import the same selection twice. Confirm the second pass reports duplicates. Add one new message and reimport. Confirm only one new item appears. Open a pending row in two sessions, edit in one, and verify that a stale decision in the other cannot overwrite it. Check a denied company, rejected proposal, expired reservation, previously linked payment and closed register before accepting real data.
