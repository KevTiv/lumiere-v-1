# WhatsApp reading, replies and ERP history for store reporting

Research for the [daily work plan](messaging-calendar-daily-work.md), 15 December 2026. See the [SDK review](messaging-calendar-sdk-review.md#messaging) for tested interfaces and the tradeoffs of unofficial WhatsApp Web clients.

## Can an existing WhatsApp Business group admin grant access?

**No supported live grant was identified for a group the admin already manages in the WhatsApp Business phone app.** The desired flow is for that admin to sign in, select an existing group and authorize Lumière to read it. Connecting the same number through Meta’s Coexistence onboarding explicitly excludes group chats. Admin consent, read-only intent and an invite link do not give the app a group message feed. OBA approval does not convert an existing app group into an API group.

For these admins, offer **Import selected reports** in Lumière. If chat export is available and authorized, the administrator can export without media, select the file, preview and select only relevant entries locally, then confirm which ones to submit. Show the import date and **Snapshot only**. Never sync in the background. Treat names and timestamps as unverified, deduplicate overlapping imports, and require an authenticated reporter or reviewer to validate each count. For ongoing updates, let the manager forward only their own daily report to the business number or use a pinned secure form. Neither approach requires replacing the group.

## Working in the same existing group

Keep the group in WhatsApp. In Lumière, create a **Store Managers** reporting source labeled **Manual capture**. Its name is supplied by the administrator and does not establish a verified WhatsApp group identity. Give separate roles for submitting reports, viewing source text, reviewing ERP records and preparing replies.

| Action | Workflow for a group created in the WhatsApp Business app | What Lumière can prove |
| --- | --- | --- |
| Read a report | Paste selected text, share an attachment where supported, or select entries from an authorized export. | The signed-in submitter, selected evidence and capture time. The original sender and WhatsApp time remain unverified. |
| Interact with that group | Generate a reply for review. The manager copies it, opens the original message in WhatsApp, taps **Reply**, pastes and sends. For a general update, use the phone’s share menu and choose the group manually. | The draft, who approved it, and any copy or share action. There is no automatic proof of recipient, send, delivery or read. |
| Follow a correction | Capture the follow-up with the same report reference and ask the reviewer whether it supersedes the earlier figure. | The revision chain and decision. A matching reference alone grants no permission to change a count. |
| Look up prior work | Search authorized records by store, date, shift, till, reporter or reference. Show the timeline beside the POS session and related activity. | Reviewed ERP facts and the portion of the conversation actually captured. Show gaps and last import time. |

For example, after a manager submits a count, prepare “Report RC-1042 received. Please recount till 2 and quote RC-1042.” Keep the cash figure and variance private. If the manager wants a long-running conversation, subsequent replies still need to be shared into Lumière. For a faster routine, pin a single authenticated form link in the existing group. A submission can create a private review activity and calendar block without copying the chat.

### History that remains useful for ERP

- Keep the chat excerpt separate from the confirmed register report. Preserve claimed author and original local timestamp, import actor and time, timezone, evidence reference, store and session links, corrections, approval decision, activity, calendar block and reply drafts. Allow staff with financial access to view the decision without exposing unrelated comments.
- Detect overlapping exports by source, timestamp, sender and normalized content. Treat ambiguous matches as candidates for review, especially identical amounts sent close together. Never silently collapse two valid counts. Do not send reminders, create past calendar blocks or reopen closed sessions during historical import.
- Label historical coverage with the first and last captured messages. Exports can be incomplete or disabled by WhatsApp privacy settings. Respect those controls. Apply retention to excerpts and attachments separately from required ERP records. Do not claim a complete archive or automatic propagation of WhatsApp edits and deletions.
- The [mobile app](../../frontend/mobile/app.json) can use [React Native Share](https://reactnative.dev/docs/share) for outgoing drafts. Receiving shares requires separate iOS and Android integration. Keep paste and file import available when WhatsApp does not expose a share action. Test canceled sharing, wrong group selection, repeated imports, ambiguous senders and restricted exports on both platforms.

## What an admin can select

| Source | Available to Lumière through the official API? | Product behavior |
| --- | --- | --- |
| Ordinary WhatsApp group already used by store managers | No supported method found to grant an ERP app read access, even with group admin approval or an invite link. | Keep the group for discussion. Pin an authenticated report link or have managers forward selected reports privately. |
| Group already managed by the connected Cloud API number | Yes, if eligible and returned by Meta’s active groups endpoint. | List it by subject and ID. Let an admin enable future messages without creating another group or adding a new participant. |
| New group created via the Groups API | Conditional on number eligibility. Members join voluntarily by invitation. | Separate administrator action. Once created, it can be selected in the same list. |
| Direct messages to the business number | Supported through Cloud API webhooks with proper onboarding and grants. | Accept messages from enrolled reporters, verify assignment and offer private confirmation in Lumière. |
| Chat history on an existing WhatsApp Business app | Eligible Coexistence onboarding can sync up to six months of individual chats with authorization. Meta explicitly excludes group chats. | Exclude history by default. Never treat imported or forwarded text as a verified new count. |

No supported group transcript download was identified. The message history events API describes delivery status transitions. Listing active groups returns metadata. Neither supplies previous group messages. Do not use personal session automation or linked-device scraping.

## Optional live interaction for API-managed groups

An eligible group returned by Meta can receive new messages through webhooks and accept group sends addressed to its provider group ID. Offer **Allow replies** as an independent, default-off permission. Only enable it for an authorized API group after checking sender role, group membership, policy and the service window. Show the group audience before confirmation. Keep read-only sources blocked at dispatch. Track provider IDs and receipts separately from manually shared drafts. Persist authorized incoming and outgoing events from activation onward and show any interruptions. No historical import is implied by enabling this access.

## Proposed UI and enforcement

Only for numbers with Cloud API groups, under **Settings → Integrations → WhatsApp → Read access**, select the organization, company and connected number. Display its verified capabilities and the time of the last successful refresh. Use the paginated `GET /{phone-number-id}/groups` response for available groups. Show permission errors separately from an empty list. Do not accept arbitrary group IDs or invitation links.

| Source (illustrative) | Access | Who can see messages | ERP use | Outbound |
| --- | --- | --- | --- | --- |
| Store Managers – North | Read only | North operations leads | Register count drafts | Blocked |
| Store Managers – South | Read only | South operations leads | Off | Blocked |
| Social | Off | Nobody | Off | Blocked |

1. **Access defaults to off.** A connection administrator enables future intake per source and sets the start time, retention and notice to participants. Require a separate grant for viewers. Allow a finance reviewer to see confirmed figures without granting access to the transcript.
2. **ERP extraction defaults to off.** An authorized admin may enable a specific rule, such as register counts, with stores and permitted reporters. Show the difference between displaying messages and creating drafts. No general indexing, training, employee profiling or automated financial approval. Disclose processing and review applicable employee privacy and data handling rules.
3. **Read only is enforced by Lumière.** Meta documents the same `whatsapp_business_messaging` permission for inbound webhooks and sending. No per-group read-only OAuth scope was identified. Isolate credentials in the connector, give the intake worker no send path, enforce server-side denial for all send routes and queued jobs, and block reactions, mark-as-read calls, reminders, invites and group changes. Opening a message changes only Lumière’s local read position. Direct replies to customers use separate authorized routes.
4. **Filter before persistence.** Meta can deliver events for unselected sources. Verify signatures, resolve the business account and number, then filter each event by group ID, authorized time interval and active policy before logging content, saving, downloading media or invoking extraction. Discard unselected content. Do not claim Meta will never transmit it. If even transient delivery is unacceptable, isolate the workflow on a dedicated account and number or use an internal group.
5. **Revocation is immediate.** End subscriptions for viewers, evict caches, invalidate search/preview access, stop queued extraction and reject delayed events from disabled intervals. Re-enabling starts a new interval. Retain or purge prior evidence according to policy and financial retention duties. Record who changed access and when, without message bodies.

## Meta limits that affect the design

- The October 2026 Groups overview requires **Official Business Account (OBA)** status on the Cloud API number. Ordinary business verification alone is insufficient. The November 2025 guide also required a 100,000 messaging limit. The June and October 2026 overviews say all OBAs are eligible and omit that threshold. Do not hard-code it.
- Meta lists **8 participants per group**, one Cloud API business per group and up to 10,000 groups per business number. Confirm the available participant slots on a pilot number. Business app numbers, including Coexistence, and numbers on Multi-solution Conversations are excluded. Group participants are visible to one another.
- Group text, media and text/media templates are supported. Interactive messages, calls, commerce, authentication, disappearing and view-once messages, editing and deletion are outside the documented group feature set. Use an authenticated ERP screen for private confirmation.
- For any separate outbound feature, capture opt-in, honor opt-outs, provide human escalation and check current template policy. Free-form replies normally require an open 24-hour service window. A participant message opens or refreshes the group window. Do not apply it to a private chat. Billable group sends are charged per delivered recipient. Read-only intake never sends a reply.

## Pilot and implementation checks

- Check **WhatsApp Manager → Phone numbers → Profile → Official business account** or request the phone number’s `official_business_account` field. The archived eligibility guide lists 30 days on the platform, verified business portfolio, approved display name, two-step verification and policy compliance. Meta decides approval. Test numbers cannot establish OBA eligibility.
- Check number mode, app permissions, account subscription and group listing on the actual authorized number. Record eligibility separately from [Lumière’s existing verification fields](../../spacetimedb/src/integrations/whatsapp_business.rs). Handle ineligibility (131215) and participant limit (131204) explicitly. An API listing test requires no group creation or outbound message.
- The [pilot webhook](../../api-server/src/routes/whatsapp_webhooks/meta.rs) accepts signed raw Meta callbacks for verified direct messages, enabled API groups and linked delivery updates. An active grant scopes each group by organization, company, account, WABA, phone number and group ID. The pilot requires a unique verified CRM phone. Participants identified only by an unsupported business-scoped ID are skipped. The [group history](../../api-server/src/routes/meta_groups.rs) stays separate from direct CRM conversations and only includes messages under the current grant.
- Group creation, join approval and replies require a separate server flag, explicit confirmation and send permission. Treat group creation and member approvals as asynchronous requests. Verify the resulting group and membership separately. Enable reading first, then grant replies per group. See the [pilot controls](../guides/messaging-calendar-pilot.md#enable-api-groups-and-replies-selectively).
- Test one allowed and one disabled group in a single batch, a duplicated event, a delayed event after revocation, unauthorized viewers, an offboarded manager and attempts to reply through UI, API and worker. Expect zero content retained from disabled sources, one history entry per accepted message and no outbound effects without confirmation.
- Pilot a private register report regardless of OBA. In the [current pilot](../guides/messaging-calendar-pilot.md), a reviewer creates a follow-up activity and chooses when to reserve a private block. Keep the amount out of notifications and calendar titles. Resolve missing reports through internal notifications when WhatsApp is read only.

## Evidence and limits

The workspace network blocked live Meta pages. This review used third-party captures of Meta documentation and published SDKs. Links below pair the publisher’s reference with the evidence inspected. No business number, credentials or live group traffic were tested. Confirm current terms and the actual account before enabling production use.

- [Meta Groups overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups) · [October 2026 capture](https://github.com/Exalt24/shop-support-agent/blob/b86fec6d8b0eb87263224c7ab6b9dbb1fd8123fa/docs/vendor-contract/meta-whatsapp-cloud-api-groups.txt) · [older November 2025 eligibility wording](https://github.com/kapso-meta-docs/documentation/blob/main/documentation/whatsapp/groups/get-started.mdx)
- [Group management](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/reference) · [Group messaging](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/groups-messaging) · [Pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/pricing) · [June 2026 documentation archive, pages 073–080](https://github.com/ngusadeep/webscraping/tree/16d0c645d07abbbab818baad6c8add4027661e18/knowledge_base/developers.facebook.com_markdown_20260628_183759/pages)
- [Business app onboarding](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users) · [Archived history exclusions](https://github.com/ngusadeep/webscraping/blob/16d0c645d07abbbab818baad6c8add4027661e18/knowledge_base/developers.facebook.com_markdown_20260628_183759/pages/057-whatsapp-embedded-signup-onboarding-business-app-users.md)
- [Official Business Accounts](https://developers.facebook.com/documentation/business-messaging/whatsapp/official-business-accounts) · [Permissions](https://developers.facebook.com/documentation/business-messaging/whatsapp/permissions) · [Archived permissions](https://github.com/ngusadeep/webscraping/blob/16d0c645d07abbbab818baad6c8add4027661e18/knowledge_base/developers.facebook.com_markdown_20260628_183759/pages/138-business-messaging-whatsapp-permissions.md)
- [Service messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages) · [November 2026 capture](https://github.com/Exalt24/shop-support-agent/blob/b86fec6d8b0eb87263224c7ab6b9dbb1fd8123fa/docs/vendor-contract/whatsapp-cloud-send-messages.txt) · [PyWa 4.7.0](https://pypi.org/project/pywa/4.7.0/) · [meta-cloud-api 3.14.0](https://www.npmjs.com/package/meta-cloud-api/v/3.14.0)
