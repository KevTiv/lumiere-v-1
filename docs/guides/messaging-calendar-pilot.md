# Store reporting pilot

Deploy the web app, Rust API and SpacetimeDB changes together. Start with a test company and dedicated provider accounts. The [delivery plan](../plans/messaging-calendar-daily-work.md) includes future work as well as this implementation.

## Choose a reporting channel

| Source | How a manager reports | What Lumière can read |
| --- | --- | --- |
| Internal staff | Use **Messages → Team chat** for a direct conversation or a group of up to 100 people. | Current members can read the entire chat, including earlier messages. The creator manages membership. Removing a member revokes access. |
| Existing WhatsApp phone group | Pin a reporting link in the group. Each manager sends a separate private text to the business number. | Signed direct messages from verified CRM contacts go to the inbox. The original conversation stays in WhatsApp. |
| Earlier WhatsApp reports | Use **Messages → WhatsApp → Chat exports** for [bulk history review](whatsapp-history.md), or **Import WhatsApp text** for one record comment. | The operator selects the messages to share. Historical names and times remain unverified. |
| Eligible WhatsApp Groups API number | Create an API group or select one returned by Meta. Enable reading for that group. | Signed text from verified CRM contacts received under the current grant. A separate setting controls replies. |

**An admin of a WhatsApp phone-app group cannot grant the ERP live access or retrieve that group’s history through Meta.** See the [provider restrictions](../plans/whatsapp-meta-feasibility.md). The web server uses Meta’s [official Node Business SDK 27.0.0](https://www.npmjs.com/package/facebook-nodejs-business-sdk/v/27.0.0) for Graph requests. The Rust API verifies the original signed webhook body.

## Prepare collaboration storage

1. Provision PostgreSQL and a dedicated database for the deployment. Set `LUMIERE_WORK_DATABASE_URL` on the Rust API and the migration job. Include the user, database, single host and explicit `sslmode=require`. Only local development on loopback accepts `sslmode=disable`.
2. From the repository root, run `cargo run --locked -p api-server --bin work-migrate` with a role that can create the `work` schema and its objects. Run it before enabling traffic. The migration is transactional and safe to repeat. The API does no startup DDL. Grant the runtime role schema usage, table SELECT, INSERT and UPDATE, and sequence usage and SELECT. Keep the migration credentials separate.
3. For API groups, WhatsApp replies or calendar connections, set the same random `LUMIERE_WORK_BRIDGE_SECRET` on the Rust API and Next server. Use at least 32 random bytes encoded as hex. Set `LUMIERE_API_SERVER_URL` to the private API base URL without `/v1`. Protect traffic between services and strip both `x-lumiere-work-bridge` and `x-lumiere-calendar-worker` at public ingress. Keep these secrets out of browser configuration.
4. Back up the database together with its ERP deployment. Include chat text, imported attachments, approval history, group grants, reply attempts, register revisions and calendar mappings in access, encryption and retention policies. Disabling a grant hides retained history. It does not erase backups or posted ERP records. Reconcile external effects after a restore before enabling sends or sync.

The API checks the current ERP session, organization placement and company membership on each user request. Team chat requires `mail_message:read` and creation requires `mail_message:create`. The open chat refreshes every ten seconds. Without the database, use manual WhatsApp capture, direct CRM intake, the local cash worksheet, activity planning and ICS files. Durable reporting, team chats, API group reading, outbound delivery and connected calendar sync need storage.

## Set up a company number

Manual text import and Calendar work without Meta credentials. For connected reporting, first use a test company and a business number you control.

1. In **Settings**, create the WhatsApp Business account with its company, business account ID (WABA), phone number, phone number ID and credential and webhook secret **references**. Keep tokens out of these fields. Enable messaging and webhooks. Include `messages,message_status` in the Lumière subscribed events field. The latter is a local delivery event name.
2. New accounts start pending. The trusted provisioning service must confirm Meta’s result and record it through the SpacetimeDB reducer `update_whatsapp_verification_status(organization_id, account_id, params)`. Use the real `verification_status` and `business_verification_level`. Only accounts with status `Active`, verification `Approved`, and an explicit company qualify. This status is separate from Meta’s Groups API eligibility.
3. For that account, an administrator with `integrations:write` registers the executor identity behind the Rust API's `STDB_SERVER_TOKEN` via `register_crm_provider_principal(organization_id, params)` with `provider_account_id` and `executor_identity`. Both this reducer and the verification reducer require trusted server-side provisioning. They are unavailable in the browser SDK and Settings UI. The executor must be distinct from the administrator. Registration replaces the account’s previous active executor. Confirm the organization is on an active placement.
4. Add each manager as a CRM contact in the correct company with a unique, verified primary or WhatsApp phone in international E.164 format. Check this before relying on any reports.
5. Supply the following runtime settings through the server secret store. The pilot reads these environment variables directly. Storing a reference in Settings alone does not provision secrets.

| Process | Variable | Value |
| --- | --- | --- |
| Rust API | `LUMIERE_WHATSAPP_META_BINDINGS` | A JSON array mapping local IDs to Meta IDs. Use decimal strings and one entry per number and per local organization/account pair. |
| Rust API | `LUMIERE_WHATSAPP_WEBHOOK_APP_SECRET` | App secret used to verify the raw POST signature. The API instance uses one Meta app secret. |
| Rust API | `LUMIERE_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Separate random token shared with the Meta subscription challenge. |
| Web server | `LUMIERE_API_SERVER_URL` | Trusted Rust API base URL without `/v1`. |
| Web server | `LUMIERE_WHATSAPP_META_TOKEN_789` | Replace `789` with the phone number ID. Use a server token authorized for this WABA and the intended WhatsApp reads and writes. Never set a public browser variable. |

A sample binding for local organization 1, company 2, account 3, WABA 456 and phone number ID 789 follows.

```json
[{"organizationId":"1","companyId":"2","accountId":"3","businessAccountId":"456","phoneNumberId":"789"}]
```

6. In Meta configure the public HTTPS callback **on the Rust API** at `/v1/webhooks/whatsapp/reports`. Keep the existing durable inbox callback at `/v1/webhooks/whatsapp/meta` for numbers already using it. Use one intake path per business number to avoid duplicate processing. For the reporting callback use the same verification token, subscribe the app to the WABA and enable the WhatsApp `messages` field. Preserve the exact request bytes and `X-Hub-Signature-256`. Exclude callback query strings, Graph URLs, headers and bodies from proxy and telemetry logs.
7. Give number operators `integrations:read` and `operational_message:read` for their company. Reviewers need authorized CRM contacts and conversations, operational message read access and the relevant POS and Calendar rights. Importing record comments requires permission to post to the chosen discussion.

## Enable API groups and replies selectively

- In **Messages → WhatsApp → Reporting links and API groups**, select the bound number. **Manage API groups** checks Meta’s active list. Listing alone captures nothing. Confirm current number eligibility, permissions and participant limits with Meta. An approved Lumière account does not establish Groups API eligibility.
- A user with `integrations:write` in addition to the read permissions can choose **Enable reading**. Refresh the list if its five-minute proof expires. A separate **Allow replies** action enables group replies. Turning off reading also stops replies and hides prior history. Re-enabling starts fresh. Unverified participants, media and messages predating the grant are excluded.
- To allow confirmed sends and API group creation, set `LUMIERE_WHATSAPP_SEND_ENABLED=true` on the Next server. Leave it off during read-only verification. Senders need `operational_message:create` and read access to the source. Creating an API group also requires integration write access. Meta can return an asynchronous request ID. Wait for the group to appear in the refreshed list and enable reading separately.
- With the send flag and both permissions, open **Invites and join requests** under an enabled group. Choose **Get invite link** to share it privately. Lumière sends no invitations automatically. Choose **Check join requests** to fetch the first page on demand. Verify the applicant independently before confirming one request. The server checks the current request and claims it once. Confirm membership in WhatsApp after submission. This pilot does not remove members or process the full group lifecycle feed.
- Select a recent inbound message, preview its destination and confirm one reply. A group reply is visible to the whole group. Keep register amounts private. Direct replies additionally require an open conversation, the original verified phone, and one explicit company WhatsApp opt-in without unresolved quiet hours. Record consent using the existing authorized operation `set_contact_communication_preference` for the same company, contact and channel. Both reply paths use the selected signed message’s timestamp and stop slightly before 24 hours. Old CRM rows without a signed source in this database cannot authorize a reply.
- Check the reply history for acceptance and subsequent delivery status. An accepted request can still fail. A group receipt is a delivery signal for the message. It cannot certify delivery to every participant. If the result is uncertain, check the actual conversation before taking further action. The service blocks a second identical reply to the same message and duplicate group creation with the same subject on the same account. There is no automatic retry, template campaign or delivery of old queued drafts.

## Rehearse a close

1. Choose **Create reporting link** for private reports. Verify the destination before sharing it. Lumière checks the number under the WABA through Meta, up to five pages of 100 numbers. Anyone with the link can contact the number. Copying it sends nothing.
2. A manager can open the link, fill in the store, date and cash on hand, then send the report. Try `Store Central, till 2, 2026-05-14, counted cash RWF 485,000` in a controlled test.
3. In **Received messages** or an enabled API group's history, select the message and choose **Review this report in a POS session**. Pick the correct session. Only a local message reference travels in the link. The server verifies the source again before saving. For approved exports, use the POS handoff in **Chat exports**. For team chats or isolated excerpts, paste the text into **Cash review** and verify the source manually. A pasted report has no verified link.
4. Check the sender, store, till, business date, currency and suggested count. The worksheet can use net cash from fully matched settled POS payments. Otherwise enter cash receipts after refunds and change manually. Exclude cards and mobile money. Confirm cash added, drops and payouts. Opening 50,000 plus receipts 460,000 plus 10,000 added less 30,000 removed gives 490,000 expected. The example is short by 5,000 RWF.
5. Save the report. Review the revision, actor and figures in **Report history**. Corrections require a reason and preserve prior revisions. Use **Mark reviewed** with POS close permission. A linked report cannot be reused for another session. Prefill is available to an eligible session opener. Closing a session and financial posting remain separate ERP actions.
6. Use the follow-up link to create **Review register count**. Only this generic intent goes into the URL. Assign and save the activity. In **Calendar → Reserve time**, the assignee reviews the duration, suggested starts, conflicts and due date. A saved block is private. Completing the activity as the assignee with calendar write access cancels matching future blocks.

## Connect a calendar

Provision one calendar per organization, company and user on the Next server in `LUMIERE_CALENDAR_CONNECTIONS`. Use a JSON array with decimal IDs, the ERP actor identity and an opaque connection ID specific to the provider account. Keep this ID stable on token rotation. Change it when replacing an account. Duplicate entries for a user in the same company are rejected. Calendar blocks belong to the user and organization. The company scopes the connection and permissions. If a user enables multiple company connections in one organization, each can sync the same private reservations. The following example uses placeholders.

```json
[{
  "organizationId": "1",
  "companyId": "2",
  "actor": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "connectionId": "replace-with-unique-account-id",
  "credentials": {
    "provider": "google",
    "clientId": "client-id",
    "clientSecret": "client-secret",
    "refreshToken": "delegated-refresh-token"
  }
}]
```

| Provider | Credential setup |
| --- | --- |
| Google Calendar | Use delegated OAuth access to free/busy and event read/write. Optionally add `calendarId`. The default is the primary calendar. |
| Microsoft 365 or Outlook | Set `provider` to `microsoft`. Supply delegated Graph calendar read/write and offline access. Optionally add `tenantId` and `calendarId`. |
| Apple iCloud | Replace the entire credentials object with `{"provider":"icloud","username":"apple-account","appPassword":"app-specific-password","calendarUrl":"https://p11-caldav.icloud.com/1234/calendars/home/","timeZone":"Africa/Kigali"}`. Use the actual resolved iCloud collection URL and time zone. |

An operator provisions credentials after obtaining user consent. There is no self-service OAuth or CalDAV discovery screen. In **Calendar sync → Set up sync**, the authorized assignee chooses **Enable two-way sync**. Confirm that the intended calendar is visible on the user’s Mac, iPhone, Android, Windows or Linux client. Devices follow the chosen provider account.

- **Sync now** checks availability and managed private blocks. Calendar checks after local changes and every two minutes while visible. Choose **Keep syncing while I use other Lumière modules in this browser** for checks in other visible signed-in workspace tabs. This preference is browser specific. Closing the workspace stops these browser checks. The optional server worker runs independently. Conflicts still need review in Calendar. The publishing horizon is 30 days, availability requests cover at most 31 days and a connection supports up to 50 upcoming bindings.
- Only a generic reservation title and time plus technical identifiers are published. Other meetings contribute busy times. Moving or cancelling a linked block on either calendar updates the other. When both sides change, review both times. Cancel a linked block to remove both reservations. A missing local row alone never authorizes remote deletion.
- **Stop sync** leaves existing reservations in place. Revoke provider credentials separately if required. If availability cannot be checked, verify conflicts before continuing locally.

## Sync with the browser closed

1. Deploy the updated SpacetimeDB module, API, web application and worker together. Run the collaboration migration first. Incoming changes require the updated `update_calendar_event` guard. An older module rejects the conditional reference. The operation signature is unchanged.
2. Configure the API's platform PostgreSQL pool, `STDB_CREDENTIAL_ENCRYPTION_KEY` and an active platform user with an encrypted, user-scoped ERP credential. Where WorkOS is configured, keep the current admission and organization membership valid. Every worker operation rechecks the account binding, identity, ERP access, company and placement. A browser session alone cannot enable delegation.
3. Generate an independent `LUMIERE_CALENDAR_WORKER_SECRET` on the API and worker, plus a separate 32-byte hex `LUMIERE_CALENDAR_DELEGATION_KEY` on the Rust API only. Use separate runs of `openssl rand -hex 32`. The work database stores an encrypted consent record scoped to the user, organization, company and connection. It contains no session cookie or provider token. After changing the delegation key, stop and re-enable background sync.
4. Give the worker the same `LUMIERE_CALENDAR_CONNECTIONS`, `LUMIERE_WORK_BRIDGE_SECRET` and private `LUMIERE_API_SERVER_URL` as the web service. Protect the link to the API. Do not copy the worker secret to Next.js. From `frontend/web` run `pnpm run calendar:worker` using the workspace Node runtime with `tsx` installed. Append `--once` to poll once. Compose users can run `docker compose --profile calendar up -d calendar-worker`. Monitor the process and per-run error counts.
5. The user first enables sync, then selects **Set up background sync → Allow background sync**. This separately authorizes checking busy times, publishing private activity blocks and applying changes from the linked calendar while signed out or offline. The worker polls every minute. A connection is eligible five minutes after the last completed check. A three-minute job lease and 90-second write leases protect against overlapping workers and browser writes.
6. Close the browser, move an eligible linked block on either side, and check the other calendar after a cycle. Confirm the last check in Calendar. A successful check older than 15 minutes triggers a warning. A provider deletion cancels the linked block. The reducer checks the original confirmed time and conflicts in the same transaction. Changed versions, competing edits, overlapping busy times and moves outside the next 30 days require review. Use **Sync now** to inspect them. Unrelated meetings remain untouched.
7. Choose **Stop background sync** to withdraw only this permission, or **Stop all sync** to disconnect. Retry after an in-flight write finishes if the connection is busy. Existing reservations remain. Removing a provider configuration alone does not clear stored consent. Stop sync before replacing a connection and use a new connection ID when the provider account changes.

Receipt processing runs independently. See [scan and read a receipt](whatsapp-history.md#scan-and-read-a-receipt) before including files in an import.

## Calendar files and privacy

Import selected, supported events from an ICS file in Calendar. The preview runs locally, with a 1 MB and 300-event limit. Imported events are private. Review skipped duplicates, cancellations, recurring events and unknown time zones. Manually check repeating meetings when booking, since only visible occurrences can block a suggestion. Download a single supported event as ICS from its detail page. Private events export with a generic title and no notes. Calendar files are snapshots. Later moves and cancellations do not propagate to a copy in Google, Microsoft, Apple or Linux calendar clients.

Before production, review access to legacy SpacetimeDB audit records. The new API projection masks calendar values and new private calendar writes omit them. Previously stored raw values are unchanged.

## Check behavior before rollout

- Run tests against an isolated database with `LUMIERE_WORK_TEST_DATABASE_URL` set. Confirm member removal, company switches, revoked group access, replayed webhooks, repeated sends, stale register revisions and conflicting calendar edits. Check that private events stay private for another user.
- Rehearse with approved test accounts before live use. Verify webhook signatures, the real number's group entitlement, invite process, participant attribution and delivery callbacks. Check the user’s provider grants, time zone, recurring busy times and moved or deleted reservations on actual devices. Local tests use simulated provider responses.
- To pause sends, turn off the send flag. To stop group capture, disable reading. Disable the account to stop new intake and discovery. Removing all server bindings returns HTTP 503 to raw callbacks and can cause retries after restoration. Monitor skipped messages and uncertain deliveries. Neither has automatic recovery in this pilot.

## MSG-01 intake guardrails, attachment review & daily closing board

- **Permitted test/pilot numbers:** Set `LUMIERE_WHATSAPP_PERMITTED_RECIPIENTS` on the Rust API (comma-separated or JSON array of E.164 numbers) to restrict outbound previews and dispatches to explicitly approved pilot/test recipients. Unlisted numbers fail closed even when opted in.
- **Structured template validation:** Utility template parameters are validated against typed slot constraints (text, identifier, ISO date, numeric amount, 3-letter ISO currency code), rejecting control characters and nested `{{...}}` placeholders before preview and dispatch.
- **Revoked consent & uncertain receipt quarantine:** Consent and `STOP` opt-outs are re-checked immediately before dispatch, blocking previously previewed drafts. Timed-out or uncertain provider responses enter a quarantined state that blocks blind auto-resend until an operator explicitly reconciles the receipt as confirmed delivered (with provider message ID) or confirmed not sent.
- **Attachment quarantine & review gate:** Inbound WhatsApp attachments start quarantined and must pass MIME allowlist (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`), 4 MiB size limit, magic-byte validation, clean malware scan, and explicit operator approval (`/v1/messaging/whatsapp/attachments/:id/review`) before they can be linked to daily closing entries.
- **Missing-report follow-up & daily closing discrepancies:** `/v1/messaging/whatsapp/closing/missing-reports` compares expected store/till schedules against received reports and produces reviewed follow-up drafts (never auto-sent). `/v1/messaging/whatsapp/closing/discrepancies` and `/v1/messaging/whatsapp/closing/board` link cash/register discrepancies directly to the daily closing board and accountable staff member while preserving an append-only revision history.
- **Manual TXT/ZIP exports retained:** Unsupported WhatsApp phone groups continue to use **Messages → WhatsApp → Chat exports** (`/api/messaging/whatsapp/history`) with local TXT/ZIP parsing, receipt malware scanning, and POS handoff unchanged.
