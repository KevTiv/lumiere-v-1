# ERP change review by workspace

The web ERP has 36 top-level workspaces. In 23 of them, the inventory includes 269 possible tab entries. The other 13 use sections, queues or filters. The 22 nested pages include 79 further tab or panel identifiers. Roles, company settings and data availability determine which users can see each entry.

The initial rollout covers 19 workspaces, including shared history and routes that reuse Inventory. The [follow-up review](erp-review-data-and-workflows.md) covers ten more, with five comparisons and five changes to current records and decisions. Seven workspaces keep their existing presentation.

## How to use this map

The [rollout plan](erp-change-review-ui.md) describes the initial designs. [Workbook review](https://github.com/KevTiv/lumiere-v-1/pull/642) provides a reference for field comparisons, evidence and review activity. Coordinate layout changes with the [page editor PR](https://github.com/KevTiv/lumiere-v-1/pull/629).

Reuse [HistoryFieldDiff](../../frontend/packages/ui/src/entity-views/history-field-diff.tsx) when the two sides refer to the same decision. Use the existing [change review controls](../../frontend/packages/ui/src/entity-views/change-review.tsx) for long saved events. Keep permissions, write rules and approval scope with the owning module. Preserve zero, blank, missing and restricted values as separate states. Identify each side in words and keep both actions reachable on a phone.

## Rollout and acceptance

1. **Verify everyday review tasks.** Merge two same-name contacts in a test company, replace one dashboard role without changing the total, resolve a proposal conflict, recount a register to zero variance and follow a purchase discrepancy to its receipt. Check the exact record after each action and repeat with access revoked.
2. **Pilot one revision comparison.** Start with Farm operations. Test adjacent revisions, a gap, a different event, a kind change and a missing source. Check whether reviewers find the correction and its reason faster without making more mistakes.
3. **Test previews before writing.** Check vocabulary ownership, then exercise Products and Sales with one currency and price break. Keep draft bill work subject to finance acceptance and server recalculation.
4. **Hold conditional comparisons.** Require the same record, an authorized source and a stable version. Keep lists and source links elsewhere. Ship each change separately so its previous presentation can be restored.

## Coverage and verification

The inventory starts with 199 configured tabs and adds 70 entries from runtime composition, shared work boards and dedicated routes. Products and Warehouse share Inventory code. A tab used in multiple workspaces counts once per workspace. Task group names describe navigation in the review fixture. Some dynamically supplied labels use readable versions of their IDs.

Journal, Notebook and the AI assistant are panels outside this route count. Keep Journal and Notebook unchanged. The assistant already has a verified draft comparison. Settings includes the profile fallback and role-dependent sections. Hidden notification settings are excluded.

A browser fixture selected the 269 tab entries at 1280 px in English and 320 px in French, Kinyarwanda and Swahili. A separate task-area fixture checked the 31 HR and Projects entries within that total. The checks cover layout and selection with sample data. Live role combinations, server writes and all possible widget layouts still need acceptance testing.

The inventory follows [web routes](../../frontend/web/app/%28modules%29), [module configs](../../frontend/web/lib/module-dashboard-configs), [business navigation](../../frontend/web/lib/business-workspace-navigation.ts), [inventory navigation](../../frontend/web/lib/inventory-workspace-navigation.ts) and the [surface catalog](../../frontend/packages/ui/src/lib/product-surface-catalog.ts). IDs below are grouped by task. Detail paths are relative to the modules directory.

## Initial review flows (5)

### Documents — Agreements → Revisions and History

Review agreement terms and material clauses between any two revisions in the active company. Currency formatting follows the minor units for each currency. Require a fresh document read after changing accounts or companies. Keep signature evidence, hashes, commitments, file access and workbook links visible. Never infer a text edit from a changed binary.

**Related work** · Agreements → Versions → Commitments → Calendar

- **Files** · `documents` · `my-files` · `document-publications`
- **Knowledge** · `knowledge-base`
- **Templates** · `document-templates` · `mail-templates`
- **Manage** · `document-folders` · `knowledge-categories` · `document-processing` · `document-insights` · `documents-recycle-bin` · `document-folders-trash`
- **Overview** · `dashboard`
- **/documents/[id]** · `overview` · `versions` · `signatures` · `externalRefs` · `discussion` · `audit`
- **/documents/agreements** · `revisions` · `signing` · `versions` · `commitments`
- **/documents/knowledge** · `Guides library`
- **/documents/knowledge/[id]** · `Guide revisions`
- **/documents/workbooks** · `Workbook activity`
- **Related panels** · Agreements → Revisions → Compare and History.

[Inspect the source](../../frontend/web/app/%28modules%29/documents/agreements/agreement-revision-review.tsx) · `/documents`

### Forensics — Activity → Selected event

The shared saved-event viewer supports field search and filters for authorized events. Inspect Accounting, Sales, Purchasing and Warehouse histories without losing the coverage warning, event time or link to the original record. Search excludes identity metadata.

**Related work** · Activity → Source record → Saved event

- **Sections and filters** · accounting · sales · purchasing · warehouse

[Inspect the source](../../frontend/web/app/%28modules%29/forensics/page.tsx) · `/forensics`

### Workflows — Builder → Draft changes

Review steps and connections separately. Identify the route by source, target, state and signal. Renaming a step should leave its connections unchanged. Disambiguate duplicate labels and preserve the path preview. Keep retries, schedules and dead letters in operational lists.

**Related work** · Builder → Versions → Instances → Approvals

- **Overview** · `dashboard`
- **Workflows** · `workflows`
- **Versions** · `versions`
- **Schedules** · `schedules`
- **Instances** · `instances`
- **Operations** · `operations`
- **Dead letters** · `deadLetters`
- **Migrations** · `migrations`
- **Migration results** · `migrationResults`
- **Builder** · `builder`

[Inspect the source](../../frontend/web/app/%28modules%29/workflows/builder-draft-review.tsx) · `/workflows`

### Warehouse — Counts → Cycle counts and approvals

Review the captured expectation against the physical count. Preserve lot, unit and revision. Show zero explicitly. A changed baseline needs a fresh review. Keep approved, synchronized and posted states distinct. Recorded imported counts have their own source evidence.

**Related work** · Stock → Counts → Inventory transfers

- **Stock** · `stock` · `lots` · `serials`
- **Movements** · `transfers` · `stock-moves`
- **Counts** · `adjustments` · `cycle-counts` · `recorded-counts` · `cycle-wizard`
- **Setup** · `warehouses` · `locations` · `replenishment`

[Inspect the source](../../frontend/web/app/%28modules%29/inventory/warehouse-count-reviews.tsx) · `/warehouse`

### Messages — Conversations → WhatsApp receipt review

Compare each suggestion to the receipt draft and check all selected edits before saving. Keep the receipt and source text accessible. A failed scan or unavailable file cannot supply a suggestion. Ordinary threads, notifications and followers do not need a comparison.

**Related work** · Receipt → Expense draft or POS report → Source message

- **Conversations** · `messages`
- **Notifications** · `notifications`
- **Following** · `followers`
- **Message batches** · `message-batches`
- **Overview** · `dashboard`
- **/messages/[id]** · `overview` · `thread`

[Inspect the source](../../frontend/web/app/%28modules%29/messages/whatsapp-history-receipt.tsx) · `/messages`

## Daily operations (5)

### CRM — Contacts → Duplicates

Show the exact IDs being archived and kept, even for identical names and email addresses. Changing the selection reverses the preview. If a contact disappears or access changes, dismiss the review. Keep relationship, consent and payment history separate from a merge.

**Related work** · Contacts → Activity → Sales orders

- **My Work** · `my-activities`
- **Overview** · `dashboard`
- **Pipeline** · `leads` · `opportunities` · `opportunity-lines`
- **Contacts** · `contacts` · `contact-segments` · `duplicates`
- **Activities** · `activities`
- **Configuration** · `contact-tags` · `contact-categories` · `attribution` · `pipeline-admin`
- **Related panels** · Lead score and activity, contact phones and roles, relationships, consent, inbox, payments and messages.

[Inspect the source](../../frontend/web/lib/crm-duplicate-contacts-panel.tsx) · `/crm`

### Reports — Dashboards → Share dashboard

Show removed and added user and role IDs. Swapping role 11 for 18 still says three roles in total. Next, compare widget order and width before publishing a team layout. Personal layouts and ordinary report filters stay separate.

**Related work** · Dashboards → Widgets → Trackers

- **Run a report** · `dashboard` · `owner-reports`
- **Saved reports** · `reports` · `statements` · `trial-balance` · `vat-report`
- **Dashboards** · `dashboards` · `pivot-explorer`
- **Schedules** · `scheduled-reports`
- **Report authoring** · `report-templates` · `dashboard-widgets` · `analytics-metrics`
- **Advanced analysis** · `query-builder`
- **Related panels** · Dashboard sharing, widget layout and personal dashboard settings.

[Inspect the source](../../frontend/web/app/%28modules%29/reports/dashboard-audience-preview.tsx) · `/reports`

### Proposals — Proposal → Sections → Conflicting save

Compare the server value with the unsaved draft. Highlight the changed words and stack the two versions on a narrow panel. Both resolution actions still operate on the whole section. Test permission loss and simultaneous edits. Keep review decisions and AI suggestions distinct.

**Related work** · Sections → Version history → Proposal review

- **Overview** · `dashboard`
- **Proposals** · `proposals`
- **Review proposals** · `proposal-review`
- **Templates** · `templates`
- **/proposals/[id]** · `sections` · `ai` · `history`
- **Related panels** · Conflict resolution, section content and version history.

[Inspect the source](../../frontend/packages/ui/src/proposal-workspace/section-conflict-banner.tsx) · `/proposals`

### Point of sale — Sessions → Cash review → Report history

Compare adjacent saved corrections with the same currency and precision. Show the changed amounts, including a variance that returns to zero. Skip a gap in revisions and a review-only event. Retain the report, correction reason and explicit review checkbox. Never infer a cash posting.

**Related work** · Register → Session orders → Cash review → Audit

- **Register** · `register`
- **Admin** · `admin`
- **/pos/sessions/[id]** · `overview` · `cash-review` · `orders` · `discussion` · `audit`
- **Related panels** · Session report history, correction reason and cash review.

[Inspect the source](../../frontend/web/app/%28modules%29/pos/register-reports.tsx) · `/pos`

### Purchasing — Orders → Discrepancies

Put discrepancies beside Orders and Order lines. On narrow screens the quantities stack, each with its own label. Keep ordered, received and billed visible together. A 120 / 114 / 120 mismatch needs the exact receipt and bill. It cannot authorize receiving six more.

**Related work** · Order lines → Warehouse receipts → Accounting bills

- **Overview** · `dashboard` · `operations`
- **Orders** · `orders` · `lines` · `discrepancies` · `purchase-returns` · `landed-costs`
- **Sourcing** · `requisitions` · `rfqs` · `rfq-bids` · `blanket-orders`
- **Suppliers** · `vendors` · `supplier-intakes` · `partner-banks`
- **Work** · `work`
- **/purchasing/orders/[id]** · `overview` · `lines` · `handoffs` · `discussion` · `audit`
- **Related panels** · Order lines, linked receipts, vendor bills and saved record history.

[Inspect the source](../../frontend/web/lib/business-workspace-navigation.ts) · `/purchasing`

## Revision and pricing previews (5)

### Farm operations — Batch → History → Event revisions

Compare consecutive revisions of the same event and kind. Preserve the reason, business date, unit, file, sheet and source row when present. Suppress the comparison across gaps and when the batch or access changes. Manual events can have no file.

**Related work** · History → Farm import → Source workbook

- **Sections and filters** · Batch list · Age comparison · Processing jobs
- **/farm-batches/[id]** · `overview` · `processing` · `costs` · `metrics` · `history`
- **/farm-batches/import** · Import review

[Inspect the source](../../frontend/web/app/%28modules%29/farm-batches/farm-event-history.tsx) · `/farm-batches`

### Settings — Data & integrations → Vocabulary

Show the revoked term, its saved reason, product and revision. Recheck the catalog and term ownership before restoring. The service reports usage counts only for active terms. Restoring a term changes matching for future imports and leaves existing reviews unchanged.

**Related work** · Vocabulary → Products → Imports → Import job

- **Sections and filters** · my-profile · profile · appearance · custom-fields · organization · users · roles · sso · ai · form-config · audit · finance-setup · imports · vocabulary · mobile-money · integrations · advanced
- **/settings/import-jobs/[id]** · Status, errors, rollback
- **/settings/tenant-privacy** · Privacy settings

[Inspect the source](../../frontend/web/lib/product-vocabulary-history.tsx) · `/settings`

### Products — Products → Vendor prices and categories

Preview a category rename against the exact saved category and trimmed name, using the existing name precondition. Supplier price creation adds a new price break. Wait for a saved equivalent with matching supplier, SKU, variant, company, unit and currency before comparing prices.

**Related work** · Products → Purchasing suppliers → Inventory

- **Products** · `products`
- **Product categories** · `product-categories`
- **Related panels** · Stock availability, sales history, variants, vendor prices and packaging.

[Inspect the source](../../frontend/web/app/%28modules%29/inventory/category-rename-preview.tsx) · `/products`

### Sales — Orders → Lines and pricing

Preview manual quantity, unit price and discount edits against the latest loaded line in the order grid and edit form. Check the order, currency and price list. The line command has no revision parameter. Preserve its existing save timing and server pricing rules.

**Related work** · Orders → Fulfillment → Invoices → Accounting

- **Overview** · `dashboard` · `ops`
- **Orders** · `orders` · `order-lines` · `customer-sales` · `shop-sales` · `returns` · `invoices`
- **Fulfillment** · `deliveries` · `fulfillment`
- **Pricing** · `pricelists` · `pricelist-items` · `loyalty-programs` · `loyalty-cards`
- **Work** · `work`
- **Configuration** · `delivery-price-rules` · `delivery-carriers` · `shipping-methods` · `pos-payment-methods` · `commission-plans`
- **/sales/orders/[id]** · `overview` · `lines` · `options` · `handoffs` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/sales/sale-order-line-preview.tsx) · `/sales`

### Accounting — Bills → Draft lines → Correct quantity or price

The draft vendor bill form shows the exact order line and received quantity. Compare only valid edits and submit the original expected quantity and price with the command. If the source disappears or changes, close the review. The server owns recalculation, matching and posting.

**Related work** · Bill lines → Purchasing discrepancies → Warehouse receipts

- **Overview** · `dashboard`
- **Receivables** · `invoices` · `credit-control`
- **Payables** · `bills`
- **Banking** · `bank-statements` · `payments` · `payment-operations` · `reconciliation-widgets`
- **Ledger** · `journal-entries` · `move-lines` · `accounts`
- **Planning** · `budgets` · `analytic-lines` · `fixed-assets` · `amortization`
- **Close** · `period-close` · `account-periods` · `fx-revaluation` · `tax-deadlines`
- **Work** · `work`
- **Taxes** · `taxes` · `tax-groups` · `tax-jurisdictions` · `tax-schedules`
- **Setup** · `account-journals` · `fiscal-years` · `payment-terms` · `payment-term-lines` · `analytic` · `analytic-distribution`
- **Group accounting** · `consolidation` · `intercompany-rules` · `intercompany-transactions`
- **/accounting/invoices/[id]** · `overview` · `preview` · `lines` · `payments` · `discussion` · `changes` · `audit`
- **Related panels** · Statement lines, import lines, reconciliation and actions.

[Inspect the source](../../frontend/web/app/%28modules%29/accounting/bill-line-correction-dialog.tsx) · `/accounting`

## Additional scoped comparisons (4)

### Fleet — Vehicles → Driver assignment

Compare a proposed driver assignment with the driver ID in the authorized vehicle detail, using readable employee choices. The free-text driver name is independent. Assignments take effect immediately. If the current assignment cannot be checked, say so.

**Related work** · Vehicles → Driver assignment → Inspections → Map

- **Vehicles** · `fleet-vehicles`
- **Driver assignment** · `fleet-driver-assignment`
- **Service history** · `fleet-service-records`
- **Inspection history** · `fleet-inspections`
- **/fleet/vehicles/[id]** · `overview` · `service` · `inspections` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/fleet/fleet-driver-preview.tsx) · `/fleet`

### IoT — Thresholds → Rule edit

Compare severity and reactivation for one exact device and sensor. The rule stores no unit. Require an operator check of the numeric limits against the device and never infer their units from a telemetry reading.

**Related work** · Devices → Thresholds → Alerts → Actions

- **Overview** · `dashboard`
- **Pairing tokens** · `iot-pairing-tokens`
- **Hubs** · `iot-hubs`
- **Devices** · `iot-devices`
- **Actions** · `iot-actions`
- **Alerts** · `iot-alerts`
- **Telemetry** · `iot-telemetry`
- **Thresholds** · `iot-thresholds`

[Inspect the source](../../frontend/web/app/%28modules%29/iot/threshold-preview.tsx) · `/iot`

### Formalities — Register → Rule editor and proof review

Compare the same rule across consecutive visible revisions of one pack. Show authorized owner and reviewer names, required proof, time zone and matching period deadlines. Keep the existing trace, source settings, blockers and independent approval controls.

**Related work** · Register → Assigned duties → Tasks → Approvals

- **Sections and filters** · All · Assigned to me · Due · Overdue · Awaiting proof · Blocked · Closed

[Inspect the source](../../frontend/web/app/%28modules%29/formalities/rule-revision-changes.tsx) · `/formalities`

### AI skills — Registry → User access and company defaults

Preview one member’s access override. Recheck the selected member and current override before writing, then verify the receipt. Company defaults only return a receipt after applying changes. A preview of all affected bindings needs separate server support.

**Related work** · Skill registry → User access → Settings

- **Sections and filters** · Binding and catalog setup · User access · Skill registry

[Inspect the source](../../frontend/web/app/%28modules%29/ai-skills/skill-user-access-panel.tsx) · `/ai-skills`

## Follow-up review and remaining evidence (10)

These entries describe the full workflow goals. See the [implementation status and data plan](erp-review-data-and-workflows.md) for what is available now and what still requires a server change.

### Subscriptions — Contract → Amendments and billing

Show effective date, version and amendment type now. Add a field comparison when both contract snapshots exist for one amendment. An amendment entry alone cannot establish the previous plan, price or next invoice. Keep usage and deferred revenue in their schedules.

**Related work** · Plan → Lines → Amendments → Billing → Audit

- **Overview** · `dashboard`
- **Subscriptions & plans** · `subscriptions` · `plans`
- **Billing & collections** · `due-to-bill` · `past-due` · `payment-intents`
- **Contract details** · `lines` · `amendments` · `bundles` · `entitlements`
- **Usage & pricing** · `usage-events` · `usage-charges` · `rating-backlog` · `price-tiers`
- **Revenue recognition** · `deferred-schedules` · `deferred-lines` · `recognition-rules`
- **/subscriptions/[id]** · `overview` · `lines` · `amendments` · `billing` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/subscriptions/subscription-lifecycle.ts) · `/subscriptions`

### Expenses — Inbox → Expense → Report approvals

Offer a receipt-to-draft check when the exact attachment is known. Compare corrected lines to their last submitted versions on resubmission. Card reconciliation needs merchant, currency and source references. An OCR suggestion is not proof of a card match or reimbursement.

**Related work** · Messages → Expenses → Report approvals → Accounting

- **Overview** · `dashboard`
- **Expenses** · `expenses`
- **Expense reports** · `expense-sheets`
- **Operations** · `inbox` · `operations` · `card-reconciliation`
- **Work** · `work`
- **Configuration** · `expense-settings`
- **/expenses/reports/[id]** · `overview` · `expenses` · `approvals` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/expenses/reports/[id]/report-page-client.tsx) · `/expenses`

### Inventory — Movements → Adjustments and transfers

Use the warehouse count pattern for adjustments with a captured baseline. Compare changed routing or replenishment settings only when the previous rule is known. Separate planned moves, actual operations and backorders. Avoid subtracting quantities from different units, lots or locations. Preserve the shared Products and Warehouse paths.

**Related work** · Products → Stock → Transfers → Warehouse

- **Overview** · `dashboard` · `ops`
- **Stock** · `stock` · `lots` · `serials` · `valuations` · `products` · `product-categories`
- **Movements** · `transfers` · `stock-moves` · `adjustments` · `picking-waves` · `stock-packages` · `warehouse-tasks` · `replenishment`
- **Quality** · `quality` · `quality-alerts` · `cycle-counts` · `cycle-wizard` · `traceability-records` · `traceability-reports`
- **Warehouse** · `warehouses` · `locations` · `location-tree` · `3d-view` · `routes` · `rules`
- **Setup** · `barcode-rules` · `barcode-nomenclatures` · `adjustment-reasons`
- **/inventory/transfers/[id]** · `overview` · `moves` · `operations` · `backorders` · `discussion` · `audit`
- **Related panels** · Product availability, stock by location and transfer moves.

[Inspect the source](../../frontend/web/app/%28modules%29/inventory/tabs/use-inventory-module-config.tsx) · `/inventory`

### Manufacturing — Bills of materials → Components and byproducts

Compare two approved revisions by stable component line, quantity and unit. Flag a replacement separately from a quantity edit. A live order and today’s recipe can differ legitimately. Require a saved recipe version before reporting drift. Keep materials, work orders and quality checks together.

**Related work** · Bill of materials → Order materials → Stock moves

- **Overview** · `dashboard`
- **Manufacturing Orders** · `orders`
- **Bills of Materials** · `boms`
- **BOM Lines** · `bom-lines`
- **BOM Byproducts** · `bom-byproducts`
- **Work Orders** · `workorders`
- **Work Centers** · `workcenters`
- **Routing operations** · `routing-operations`
- **Quality Checks** · `quality`
- **Costing & Valuation** · `cost-settings`
- **/manufacturing/orders/[id]** · `overview` · `materials` · `workorders` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/manufacturing/manufacturing-client.tsx) · `/manufacturing`

### Projects — Timesheets → Review and approvals

Show a returned timesheet beside the new submission. Identify changed hours, task, date and rate basis. Keep the rejection note nearby. Require a prior submission and the same employee and period. Preserve every line in the approval summary. Keep scheduling and utilization in their existing views.

**Related work** · Tasks → Timesheets → Approvals → Billing

- **Overview** · `dashboard`
- **Projects** · `projects` · `tasks` · `gantt`
- **Timesheets** · `timesheets` · `timesheet-review` · `timesheet-approvals`
- **Resources** · `resources` · `resource-allocation` · `utilisation` · `rate-cards` · `advanced-psa`
- **/projects/[id]** · `overview` · `tasks` · `board` · `timesheets` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/projects/projects-client.tsx) · `/projects`

### Human resources — Time off → Review leave

For resubmitted leave, compare requested dates, duration and type to the last submission. Include the actor and current approval state. Require an authorized prior request. Hide salary, medical and personal details outside their permitted screens. An allocation balance is separate evidence.

**Related work** · Employees → Leave requests → Approvals → Calendar

- **Overview** · `dashboard`
- **People** · `employees` · `departments` · `org-chart` · `job-positions` · `recruitment` · `onboarding-templates` · `performance`
- **Time off** · `leaves` · `leave-allocations` · `attendance` · `leave-types` · `leave-review`
- **Pay** · `contracts` · `payslips` · `payroll-structures` · `salary-rules` · `benefits`
- **Operations** · `operations`
- **Related panels** · Onboarding, documents and compensation.

[Inspect the source](../../frontend/web/app/%28modules%29/hr/hr-client.tsx) · `/hr`

### Helpdesk — Tickets → Reassignment and SLA changes

A proposed owner, team or due date can be compared with the current ticket. Link the policy that explains the target. Require a timestamped baseline. Preserve comments as a conversation. A late ticket and an edited SLA are different events.

**Related work** · Tickets → Teams → Stages → SLAs

- **Overview** · `dashboard`
- **Tickets** · `tickets`
- **Teams** · `teams`
- **Stages** · `stages`
- **SLAs** · `slas`

[Inspect the source](../../frontend/web/app/%28modules%29/helpdesk/helpdesk-client.tsx) · `/helpdesk`

### Calendar — Events → Import or sync conflict

When a matched event differs from its source, compare time, time zone, recurrence and attendees. Show which copy would be updated. Match the event UID and occurrence first. If the match is ambiguous, keep both records available for review. Keep the calendar grid for planning.

**Related work** · Events → Activities → CRM follow-ups

- **Schedule** · `calendar` · `events`
- **Activities** · `activities`
- **Overview** · `dashboard`
- **/calendar/events/[id]** · `overview` · `discussion` · `audit`

[Inspect the source](../../frontend/web/app/%28modules%29/calendar/calendar-client.tsx) · `/calendar`

### Approvals — Inbox → Request details

When a source provides a reviewed field list and exact revision, display the proposed effect beside the actor and provenance. If the requested effect is unknown, open the owning record. Never invent a baseline from the current row. A filter must not narrow the decision.

**Related work** · Request → Source record → Workflow instance

- **Sections and filters** · Inbox · Request details · Provenance · Acting principal

[Inspect the source](../../frontend/web/app/%28modules%29/approvals/approvals-client.tsx) · `/approvals`

### Presentation preview — Saved draft → Conflict

Show changes to visible fields and order between the loaded draft and the new revision. Preserve the unsaved layout for inspection. Require both compatible definitions and the same company. Coordinate with the separate saved-view and editor PR before introducing further controls.

**Related work** · Accounting journals → Presentation preview → Saved draft

- **Sections and filters** · Saved drafts · Collection · Detail · Preview

[Inspect the source](../../frontend/web/app/%28modules%29/presentation-preview/preview-composer.tsx) · `/presentation-preview`

## Keep current view (7)

### Overview — Owner queues and activation

Use a link to the specific event or pending review from a queue. Retain the financial summary and onboarding checklist. Period totals describe trends. Present them in charts and open the underlying records for edits. Never generate review counts from partial data.

**Related work** · Overview → Tasks → Owning workspace

- **Sections and filters** · Activation checklist · Work summary · Owner queues

[Inspect the source](../../frontend/web/app/%28modules%29/overview/overview-client.tsx) · `/overview`

### Tasks — My work and task detail

Keep the list or board compact. Link a task to the exact approval or correction and preserve the return filter. An assignment change may deserve a preview in its editor. Completing a follow-up must remain separate from approving a business record.

**Related work** · My work → Projects or Formalities → Approvals

- **Sections and filters** · Workflow assignments · Record follow-ups · Project task details · Assigned duties

[Inspect the source](../../frontend/web/app/%28modules%29/tasks/page.tsx) · `/tasks`

### Distributor — Exceptions → Order inspector

Keep the order, delivery, invoice and settlement visible as related facts. Link a discrepancy directly to the owning correction. A delivery and a payment are separate records. Preserve stage filters and scope while following links between them.

**Related work** · Sales → Delivery → Invoice → Payment

- **Sections and filters** · Exceptions · Stage filter · Order details · Follow-up

[Inspect the source](../../frontend/web/app/%28modules%29/distributor/distributor-worklist.tsx) · `/distributor`

### Map — Vehicle, warehouse and POS layers

Use the inspector to open the authorized source record. A location edit belongs in the source editor. Keep map movement and time-series positions separate from field changes. Never reveal a location when layer access is lost.

**Related work** · Map → Fleet, Warehouse or POS

- **Sections and filters** · vehicle · warehouse · pos

[Inspect the source](../../frontend/web/lib/specialist-navigation.ts) · `/map`

### Trackers — Saved insights and personal page

Retain KPI and chart filters. Provide a link to the source event when a user investigates an unexpected change. Do not confuse a metric trend with a saved edit. Coordinate layout previews with the page editor work.

**Related work** · Reports → Trackers → Source list

- **Sections and filters** · Personal page · Saved insights

[Inspect the source](../../frontend/web/app/%28modules%29/trackers/page.tsx) · `/trackers`

### AI action drafts — Draft inbox → Verified details

Reuse the existing action comparison. Retain the link to the workflow instance and original approval request. Expired, unverified or restricted fields must stay unavailable. The displayed differences cannot substitute for authorization.

**Related work** · AI draft → Workflow instance → Approvals

- **Sections and filters** · Draft inbox · Verified details · Workflow instance

[Inspect the source](../../frontend/packages/ui/src/ai-chat/ai-action-draft-diff-panel.tsx) · `/ai-action-drafts`

### AI harness — Reviews → Runs and evidence

Keep the existing draft review. Link a generated suggestion to the evidence and exact revision that supports it. Separate run status and model output from saved business events. Keep platform profile, indexing and tenant privacy gated.

**Related work** · Finance review → Evidence → Action draft

- **Reports** · `report-composer` · `report-analysis`
- **Reviews** · `finance-reviews` · `low-stock` · `red-action-drafts`
- **Inspection** · `run-lifecycle` · `evidence-reviewer`
- **Tools** · `search-indexing` · `ai-profile` · `tenant-privacy`

[Inspect the source](../../frontend/web/app/%28modules%29/ai-harness/ai-harness-client.tsx) · `/ai-harness`
