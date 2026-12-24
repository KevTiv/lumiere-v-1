# ERP review across the ten remaining areas

[Workspace inventory](erp-module-review-map.md) · [Initial rollout](erp-change-review-ui.md) · [PR 643](https://github.com/KevTiv/lumiere-v-1/pull/643)

The workflows differ in what they remember. Projects, HR and Expenses now keep immutable submissions and use the same [comparison panel](../../frontend/web/components/submission-review.tsx) as part of the approval decision. This follows the first ten workspace changes in PR 643. The remaining dependencies below are still open.

| Workspace | What this change delivers | Remaining dependency |
| --- | --- | --- |
| [Presentation preview](#presentation-preview) | Compare saved layouts after a conflict | None for the supported one-page editor |
| [Subscriptions](#subscriptions) | Select and inspect a recorded amendment | Plan, unit and currency at the time of change |
| [Calendar](#calendar) | Compare a bound reservation and preview the merged time | Recurring event identity and conditional import updates |
| [Inventory](#inventory) | Review one recorded stock adjustment | Field access for detail and original transfer quantities |
| [Manufacturing](#manufacturing) | Preview a change to the output quantity | Approved recipe versions pinned to orders |
| [Helpdesk](#helpdesk) | Correct the breach count and recorded status | Team membership and an atomic ticket change |
| [Projects](#projects) | Compare corrected timesheets against the rejected versions | Delegated correction needs an explicit authority model |
| [Human resources](#human-resources) | Compare leave dates, duration and type across submissions | Earlier requests only gain a baseline on their next submission |
| [Expenses](#expenses) | Follow the same expense across refused and replacement reports | Receipt content verification in Inbox and card-feed evidence |
| [Approvals](#approvals) | Show permitted leave and expense comparisons alongside the requested action | A reviewed effect supplied by each remaining workflow |

## Recommended order

1. **Verify access in a test company.** Exercise the five comparisons as a permitted operator, a restricted user and a user switching companies. Start with Inventory and Subscriptions because their standard reads can omit the comparison fields. Confirm what the deployed roles actually receive. Add narrow review reads where necessary.
2. **Verify the submission lifecycle.** In a test company, log, reject and correct a timesheet twice. Repeat with a returned leave request and a refused expense split between replacement reports. Try acting from an older tab after each resubmission.
3. **Pilot one proposed effect in Approvals.** Begin with purchase confirmation. Attach an immutable, reviewable effect when the task opens and validate it at decision time. Extend coverage one action at a time.
4. **Schedule separate changes for transfer splits, recipes, calendar imports and Helpdesk.** Each changes how a business record is written. Review those changes with the corresponding operations team before implementing them.

**Common rules.** Identify the exact organization, company where applicable, subject and event. Keep identifiers as decimal strings or full-width integers. Permit a saved comparison only for a verified pair or two compatible revisions. An edit preview uses the current record and the values the existing command would send. Filter fields on the server and recheck access on read and write. An unavailable value is distinct from a removal, an empty string or zero. Never reconstruct old submissions from current rows. Retain the original screen for older records with no evidence.

For every new write, check the expected revision in the same transaction, retain the actor and time, and make retries safe. A stale decision must return to review without losing edits. A filter may narrow the visible list but must leave the set of records being approved unchanged.

## Presentation preview

**In this branch.** The [editor](../../frontend/web/app/%28modules%29/presentation-preview/preview-composer.tsx) retains the loaded definition separately from local edits. After a conflict, Reload fetches the latest private draft. Review compares the saved title and the ordered collection and detail fields. Keep editing preserves local work. Load saved draft explicitly replaces it. There is no automatic merge.

**Evidence.** The [save route](../../api-server/src/routes/presentation/saved_drafts.rs#L304) can return a conflict without the latest definition. The [version store](../../spacetimedb/src/presentation/mod.rs#L52) already retains it. The [compatibility check](../../frontend/web/app/%28modules%29/presentation-preview/saved-layout-review.ts) requires the same module, contract, catalog, page and connected nodes. Only authorized fields are eligible. Personal drafts belong to the actor and organization. Any bound evidence must belong to the active company and is excluded from the comparison.

**Acceptance.** [Conflict tests](../../frontend/web/tests/e2e/presentation-preview.spec.ts#L117) cover revision 7 to 8, reordering, explicit replacement and preserving local changes. Keep the existing fallback for an initial save, same revision, inaccessible fields or incompatible structure. Coordinate any future multi-page merge with [the page editor](https://github.com/KevTiv/lumiere-v-1/pull/629).

## Subscriptions

**In this branch.** Contract → Amendments displays the effective date, version and type. The [comparison](../../frontend/web/app/%28modules%29/subscriptions/subscription-amendment-review.tsx) uses one event’s two snapshots for supported state changes, renewal dates, line quantities and discounts. Current line values establish visibility. Each displayed before and after value comes from the amendment.

**Next.** The [amendment writer](../../spacetimedb/src/subscriptions/subscription_wave_c.rs#L500) lacks complete commercial context. Save the previous and proposed plan, unit, currency, charge basis and applicable billing date on each relevant amendment. Require the expected contract version. Return only permitted typed fields through an exact contract and amendment read. The [restricted projection](../../crates/stdb-auth/assets/resource_registry.json#L6798) may hide the snapshots. Keep raw JSON out of the interface. Leave usage, credits and revenue schedules in their own views.

**Acceptance.** Test duplicate versions, foreign contracts, hidden fields, malformed payloads and dates across time zones. When extending [renewal tests](../../spacetimedb/tests/subscriptions/wave_c_test.rs#L561), reject stale submissions and guarantee one renewal for a repeated request. Never infer a price change by comparing two neighboring events.

## Calendar

**In this branch.** Events → Sync compares two times for one bound private reservation. The [panel](../../frontend/web/app/%28modules%29/calendar/calendar-sync-panel.tsx) shows the exact resulting interval and zone before a merge. [Resolution](../../frontend/web/app/%28modules%29/calendar/calendar-sync.ts#L110) requires current identifiers, provider version and matching instants. Ambiguous local rows are excluded. Both calendars must still accept the change.

**Next.** The [file importer](../../frontend/web/app/%28modules%29/calendar/ical-import.ts#L107) creates events and skips unsupported recurrence. Extend the [private event binding](../../spacetimedb/src/crm/activities.rs#L435) with source account or file origin, owner, event UID, recurrence ID, original zone, supported rule, permitted attendees and both revisions. Ask which copy to update only after a unique match. Keep ambiguous candidates separate. Require a conditional update and re-read both sides after partial success. Preserve local-only privacy for reservation details.

**Acceptance.** Cover repeated local times at daylight-saving boundaries, overnight intervals, a span over 24 hours, cancellation, overlap, provider drift and partial acknowledgement. For import, test identical UIDs on different calendars, two occurrences of one series, hidden attendees and a repeated file. Never update on an ambiguous match.

## Inventory

**In this branch.** Movements → Adjustments and the Warehouse route share [one draft review](../../frontend/web/app/%28modules%29/inventory/adjustment-review.tsx). The saved before and after quantities, unit, product, location, lot, package and available reason describe the selected adjustment. Process accepts exactly one draft. An incomplete read leaves the existing table available.

**Next.** The [stock writer](../../spacetimedb/src/inventory/inventory_adjustments.rs#L389) already records the pair and rechecks the balance on posting. The [default projection](../../crates/stdb-auth/assets/resource_registry.json#L2940) may only supply identifiers, name and state. Add a field-authorized detail read for the selected adjustment and verify active company at posting. Retain stock, reservation, cost and period checks. Keep financial fields out of this review.

[Transfer validation](../../spacetimedb/src/inventory/stock/picking_validation.rs#L115) can replace demand with the completed amount. Capture the original move, product, variant, locations, lot, package, quantity and unit atomically with validation. Link each remainder to its source move. Keep requested, reserved and done separate in Transfers → Moves, Operations and Backorders. Version routing and replenishment rules independently.

**Acceptance.** Verify zero stock, redacted dimensions, multiple selection, stale cost, a second posting attempt, zero receipts and a split followed by another split. Never subtract quantities across different dimensions or units.

## Manufacturing

**In this branch.** Bills of materials → Update quantity [previews the proposed output](../../frontend/web/app/%28modules%29/manufacturing/bom-quantity-preview.tsx) only if the selected record, current list and complete company read agree on the bill, product, unit and quantity. Other actions retain their existing behavior.

**Next.** [Recipes and their lines](../../spacetimedb/src/manufacturing/bill_of_materials.rs#L39) are mutable. A new approved revision must freeze the output basis, units, stable component and byproduct line IDs, product identities, child revisions and routing. Route manual edits and [imports](../../spacetimedb/src/data_ops/manufacturing_imports.rs#L600) through the same draft. Publish against the expected predecessor with explicit approval rights. Pin new orders before [reservation](../../spacetimedb/src/manufacturing/material_reservation.rs#L257) and use that revision during [consumption](../../spacetimedb/src/manufacturing/manufacturing_orders/consumption.rs#L462). Keep legacy orders unversioned.

**Acceptance.** Reordering duplicate products must preserve each line. Show a replacement separately from a quantity edit. Treat unit or output-basis changes explicitly. Check restricted costs and concurrent publication. An existing order must keep its recipe after a new revision is approved.

## Helpdesk

**In this branch.** The [scheduler](../../spacetimedb/src/helpdesk/tickets.rs#L621) sets the breach flag when an open deadline is reached. The ticket column now says “SLA breach recorded”. The [count and filter](../../frontend/web/app/%28modules%29/helpdesk/ticket-kpis.ts) include overdue open tickets before and after that check. Closed or cancelled tickets are excluded from the open breach count.

**Next.** The [editor](../../frontend/web/app/%28modules%29/helpdesk/helpdesk-client.tsx) sends updates and assignment separately. Add a team-scoped roster, exact user identifiers, a ticket revision, changed time and one conditional edit-and-assign command. Capture old and new owner, team and policy references. Define the stage that satisfies each policy before offering deadline changes. Recompute the target on the server and cancel superseded timer jobs. Keep comments in the conversation.

**Acceptance.** Test the exact deadline boundary, delayed scheduler, stale job, wrong team, revoked rights, concurrent reassignment and IDs above the JavaScript safe integer range. A failed assignment must leave the rest of the ticket edit unapplied.

## Submission history and rollout

[Submission storage](../../spacetimedb/src/submissions.rs) is private and append-only. A domain action saves the values, employee, company, actor and timestamp in its own transaction. The database chooses the predecessor. A refusal leaves this evidence intact. [Review reads](../../api-server/src/routes/submissions.rs) verify the live record, actor, company, employee, field grants and prior link. They return only permitted changes. A version number or decision ID travels as a decimal string even above the JavaScript safe integer limit.

Release the additive contracts, application migration 79 (durable SQL 0073) and matching database module before rolling out the API and web changes. Rows without captured evidence retain the legacy first-decision path. The UI never infers a previous submission from mutable history. A comparison requires two captured versions. If two versions match on all fields the reviewer can see, the comparison says so. A hidden value stays private.

## Projects

**In this branch.** Approval Timeline uses the [same company filtering](../../frontend/web/lib/company-review-queue.ts) as Timesheet Review. Rejected and reopened decisions remain separate. A missing scope or duplicate decision ID makes the history unavailable.

**Resubmission.** [Timesheet corrections](../../spacetimedb/src/projects/timesheets/submission.rs) start with a logged, imported or stopped entry. Only the original logger with write permission may change hours, a task on the project or the work date within the same open period. The employee, project, currency and financial links stay fixed. A guard checks the rejected version and latest decision. A manager reopening an entry is recorded separately. A reviewer sees each selected entry, its permitted changes and the linked rejection reason when authorized. A stale selection blocks the whole decision. Older rejected entries without a captured version need the existing manager workflow.

**Acceptance.** Cover two rejection cycles, a changed rate card, hidden rates, a running timer, invoiced time, company changes, self-review and stale decisions. The reviewer must see the relevant reason and every line covered by a bulk decision.

## Human resources

**In this branch.** Time off → Approval timeline shows the [current request](../../frontend/web/app/%28modules%29/hr/hr-panels.tsx) with permitted dates, days, type ID, state and approvers. The dates follow the stored request day. Personal notes, medical details and compensation stay out of the panel.

**Resubmission.** [Returned leave](../../spacetimedb/src/hr/leaves/submission.rs) can be corrected by the employee after reset to draft. An authorized updater can resubmit unchanged. Resubmission reserves the new allocation and captures the new dates, duration and type atomically. The reviewer checks the exact submission and approval stage. Refusal and reset invalidate old pending assignments and release the reservation once. No notes or medical details enter the comparison.

**Acceptance.** Test a first submission, unchanged resubmission, corrected dates, refused leave, self-approval, second approval and a simultaneous reset and vote. Ensure one pending reservation, correct release on refusal, and no data from another employee or company.

## Expenses

**In this branch.** Report → Expenses resolves the selected line from the [current report](../../frontend/web/app/%28modules%29/expenses/expense-report.ts) before showing its receipt. Refusal, detachment, lost access and a scope change close stale detail. The Approvals tab explains why refused expenses leave the report.

**Resubmission.** [Expense reports](../../spacetimedb/src/expenses/expenses.rs) freeze their membership at submission. Approval and refusal verify the same line IDs, amounts, currency basis, payment details and receipt references. Refusal releases the lines to draft. Each replacement submission follows the original expense ID and previous report, even when lines split or recombine. New lines have no predecessor. The comparison shows changed receipt references only to authorized readers. It does not attest file contents.

An Inbox receipt check needs a permitted relation among the receipt, employee, expense and stored file. Preserve [upload verification](../../frontend/web/app/%28modules%29/expenses/expense-capture-sync.ts#L260). Keep extracted suggestions separate. A card match also needs transaction, merchant and currency evidence.

**Acceptance.** Cover a swapped receipt, access removal, repeated upload, split and recombined reports, stale decisions and a line moved to another report. Never compare two lines by merchant or amount alone.

## Approvals

**In this branch.** Request details name the [seven supported actions](../../frontend/web/app/%28modules%29/approvals/approval-source-summary.ts) in the selected language. Pending leave and expense tasks show the permitted resubmission comparison. The workflow rechecks its guarded source before executing a vote. Current details remain supplemental.

**Next.** [Task creation](../../spacetimedb/src/workflow/approvals.rs#L406) records revisions and guard hashes. The [work board](../../api-server/src/workflow_reads/work_boards.rs#L624) intentionally omits private guard material. Pilot a separate permitted effect when requesting [purchase confirmation](../../spacetimedb/src/workflow/action_registry.rs#L467). Capture only the eligible source state and proposed Purchase state. Rates and approval time belong to execution. Bind an exact read to task, instance, subject, revisions, company, actor and acting principal. Verify source-field rights and current eligibility independently. Keep the payment review gate and recheck the full guard at decision time.

**Acceptance.** Exercise a changed source, withdrawn delegation, missing action, redacted amount, second vote and replay. No restricted value should reach the browser. Approving from a filtered view must use the original full-task identity and guarded effect.
