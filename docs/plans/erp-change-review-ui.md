# A shared change review for ERP modules

**Recommendation** — Pilot the comparison in Documents → Agreements and in existing record history. Both already have recorded values. They let reviewers test whether the design answers “what changed?” without introducing a new approval step.

The branch implements the review panels, including the draft vendor bill preview. Browser fixtures use synthetic data. The underlying operations keep their existing eligibility checks and write contracts.

[Workspace and tab inventory](erp-module-review-map.md) covers all 36 workspaces and identifies the 19 with changes, the comparisons that still need better evidence and the views that should stay as they are.

## What the review found

The [initial import review](https://github.com/KevTiv/lumiere-v-1/pull/632) and its [latest extension](https://github.com/KevTiv/lumiere-v-1/pull/642) use field comparisons, filtered changes, evidence and review activity. The shared [HistoryFieldDiff](../../frontend/packages/ui/src/entity-views/history-field-diff.tsx) renderer already ships on main. The import review also has server-backed decisions, conflicts and staging that only make sense for records with those capabilities.

In Agreements, the existing comparison only covers the latest two revisions. It presents a total in minor units and can show two identical paragraphs when only a title changed. In the example, the reviewer needs to find a price increase from $12,500 to $13,500, a payment window extended from 30 to 45 days, and the renaming of “Shipment” to “Dispatch”. These make a useful pilot because each change needs a different kind of evidence.

## Initial review flows and release checks

| Step | Scope | Change | Acceptance check |
| --- | --- | --- | --- |
| 1 | Agreements | Open the latest pair by default. Allow any earlier and later revision. Separate Compare from History. Show currency, exact text edits and material changes. | Compare revisions 2 and 5, then 1 and 2. Check title-only edits, category, materiality, a missing clause and a single revision. Changing the pair resets filters. |
| 2 | Record history and Activity | Add search and Added, Changed and Removed filters to expanded events with at least four visible fields. Start with purchase orders and accounting history. | Find the freight change inside one event. Clearing the search restores the full event. A search cannot expose a hidden field, user identity or another record. Short events stay compact. |
| 3 | Workflow builder | Show changed steps and connections beside the existing path preview. Let reviewers select a step directly from the comparison. | Add a notification, change a delay and remove a step. Only existing steps can be selected. Undo restores the original review. Check that renaming a step is distinguishable from changing a route. |
| 4 | Warehouse and Messages | Compare expected quantity at the captured revision with the count. Compare draft values with receipt text. Show exactly which corrections will be saved. | A zero count stays visible. A stale request requires another review. Picking one receipt value only updates that draft field. Rejection discards edits. Blocked or incomplete files cannot supply suggestions. |
| 5 | Draft vendor bills | Use the inline preview to the existing quantity and unit-price correction form. Show the matched purchase order and received quantity along with the expected effects of saving. | Require an eligible draft, an exact source line and existing write permissions. Recheck original quantity and price. Read back the revised bill and billed quantity. Never infer tax, journal entries or posting from a preview. |

Keep each step independently reviewable. The [existing history implementation](../plan/alpha-erp-history-implementation-status.md) defines available evidence. The [finance plan](finance-alpha-change-review-plan.md) owns new proposal and approval behavior. The [vendor bill correction model](../../frontend/web/app/(modules)/accounting/bill-line-correction.ts) already carries expected quantity and price.

## Shared rules

- Use two columns when the panel has room and stack each field on narrow screens. Keep field names, units, side labels and plus or minus signs visible. Highlight only the changed words when possible.
- Name the two sides for the task. Saved history compares the values at one save. A warehouse baseline is the expected quantity at capture time. Receipt text is evidence for a draft.
- Keep a missing field, a blank value, a zero, an unavailable value and a restricted value distinct. Search only the labels and values returned for the authorized event. Clear comparisons when access or company changes.
- Filters help inspection. Never use a filtered subset as an implicit selection for approval or saving. Keep the final decision summary complete. Ordinary edits retain their existing save behavior.
- Keep the order, received quantity and billed quantity visible together in Purchasing. A discrepancy involves three facts. A two-column edit comparison fits when a specific correction is proposed.

## Pilot and release checks

1. Ask reviewers to find the changed payment window, identify the renamed clause and find the author of the previous revision on the current and proposed screens. Record time, missed edits and incorrect answers. Expand only if accuracy holds and reviewers can find the evidence more easily.
2. Repeat on a phone, with keyboard navigation, in dark mode and with color-vision support. Check long translated labels in English, French, Kinyarwanda and Swahili. Verify currency precision with each supported agreement currency.
3. Exercise representative roles in a test company. Revoke access and change company mid-review. Verify the exact submitted revision, resulting record and existing approval rules before enabling any action-bearing screen.
4. If a module loses context or makes the pending action ambiguous, revert that module’s presentation independently. These changes require no data migration or new write endpoints.

## Additional implementation checks

- Verify that an agreement moves out of view when the company changes or document access is lost. For the same minor amount, check currencies with zero, two and three fractional digits. Missing or unsupported currencies have no inferred value.
- In the workflow editor, rename a connected step and verify its connections stay unchanged. Redirect a route between two steps with identical names and verify that the changed connection is visible.
- In a test company, change a draft bill quantity and unit price. Compare the preview to the submitted values and read back the draft, purchase line and totals. Check an ineligible bill and a source that changes while editing.
- Follow the [workspace acceptance sequence](erp-module-review-map.md#rollout-and-acceptance) before enabling the flows for company users.
