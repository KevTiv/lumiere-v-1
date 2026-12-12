# Workspace decision flows

This branch integrates the workflow and workspace changes from #527 through #534 with the #526 tree on main. The checks below use disposable fixtures. They do not require changes to a production tenant.

## Release dependencies

- Generate and pin a matching immutable contracts release for `erp.create_reviewed_stock_draft`, `erp.publish_dashboard` and the Farm personal-page layout. The release workflow calculates the next version. The current 0.3.190 package predates both commands. The generated reducer checks in this repository belong to the application, while release packages come from the contracts workflow.
- Apply application migration 61 before enabling the nine additional saved import targets. It expands the allowed entity names in the existing request table. Run the migration and workbook isolation suite on a Linux test database.
- Keep the finance-alpha sidebar and first-organization admission rules intact. Messages, Helpdesk and IoT remain outside the rollout.

## Verification by journey

| Entry | Exercise | Expected result |
|---|---|---|
| Inventory → Check stock | Set 12 on hand, 4 reserved, demand 12. Compare a donor with 6 available and a minimum of 2 against 4 units at RWF 28,500. | Shortfall is 4. Reviewing or cancelling creates nothing. A purchase totals RWF 114,000 before freight. A confirmed transfer is a draft. |
| Inventory → Review draft | Change the supplier price or reduce the donor to 5 before confirmation. Drop the response after a valid confirmation and reopen the same company. | Changed terms require a new review. The previous request resolves to one exact receipt, only for the original actor. A missing response alone never authorizes a second draft. |
| Manufacturing and Projects | Inspect a component shortage and preview a same-period reassignment. | The operator can inspect the records and constraint before editing. The preview does not move stock or reassign work. |
| Reports → Shop Sales | Attach one insight to two dashboards. Change one team's layout while another viewer keeps a private order. Share with an active role and then revoke access. | Matching filters reconcile to the same permitted source rows. Each layout has independent widths. Old revisions can be restored. A restricted viewer receives no protected sales values. See [dashboard publication](dashboard-publication.md). |
| Assistant and Settings | Select between two workbooks with identical names. Resume an interrupted work-center import after correcting one held row. | The chosen ID and revision match. Saved or claimed rows are excluded from the next export. Record links require current company and read access. |
| Sales or Purchasing | Open a related invoice or bill, then return to the order and close the inspector. Repeat at a narrow width, with keyboard navigation and after refresh. | The original filtered list, row and relationship are restored. An unavailable row moves focus to the next eligible record. |
| Specialist tools | Follow a contextual Map, Forensics, Trackers, AI Action Drafts or Presentation Preview link, then change companies. | The link and return path disappear if the new context no longer authorizes them. No source filters or actor identity are copied into specialist URLs. |

## Boundaries

Purchase orders have no native destination-location column. The reviewed location is preserved in header and line metadata and in the purchase note. Transfers use native location fields. The stock confirmation is inline, and the receipt opens the owning record.

Shop Sales currently requires the existing unrestricted administrator access to source observations. Layout publication compares the audience and revision atomically. Editing the audience separately still uses a client preflight. Existing group numbers do not confer access until explicitly shared as active roles.

Saved import coverage is tracked by capability in the 79-entry register. The nine new destinations use native preview and approved submission. The register keeps unsupported and evidence-only paths explicit. A connected workbook proposal is separate from applying changes to Sales.

Shared table restoration covers the standard module view. Custom queues such as workbook conflicts need their own integration. A specialist return location survives navigation in the active shell and clears on a full reload.
