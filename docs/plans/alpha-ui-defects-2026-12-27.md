# Alpha UI defects: ranked backlog

Date: 2026-12-27. Revision: `fc85d884a`. Read-only audit by six agents: visual system, Odoo patterns, finance, commercial, operations, first run and AI.

**How it was checked.** Production components were rendered in the fixture app with synthetic data, and source was read. The signed-in app was not running, so nothing here was reproduced end to end. "Checked" means a second read of the source confirmed it. "Reported" means one agent found it and it was not rechecked.

Sizes: S is up to a few hours, M about a day or two, L longer. `M/` = `frontend/web/app/(modules)/`, `U/` = `frontend/packages/ui/src/`, `L/` = `frontend/web/lib/`, `S/` = `spacetimedb/src/`.

## Wave 1: wrong data, lost work, blocked jobs

| # | Defect | Where | Fix | Size | Status |
|---|---|---|---|---|---|
| 1 | One customer's payment can be applied to another's invoice; picker shows no customer or currency | `M/accounting/invoice-actions.ts:45`, `S/accounting/payments.rs:1966`, `S/accounting/journal_entries/reconciliation.rs:88` | Reject partner mismatch on the server unless third-party payment is an intended case; filter and label the picker | S/M | Checked |
| 2 | Bulk payslip approval applies one typed wage to every selected payslip | `M/hr/hr-client.tsx:1388,1985` | No wage fields when several rows are selected | S | Checked |
| 3 | Log time skips the save but closes with "Saved" when date is blank or hours are 0 | `U/lib/projects-form-configs.ts:487`, `L/projects-create-params.ts:380`, `M/projects/projects-client.tsx:1544` | Require both, default date to today, throw on null params | S | Checked |
| 4 | Same silent-return pattern elsewhere | `M/hr/hr-client.tsx:1758`, `M/helpdesk/helpdesk-client.tsx:516`, `M/manufacturing/manufacturing-client.tsx:723`, `M/inventory/hooks/use-inventory-form-submit.ts:177` | Throw instead of returning; add a guard script | S | Reported |
| 5 | Payment terms never set a due date; order invoices never get one | `U/accounting-components/create-invoice-modal.tsx:326,454`, `S/accounting/manual_invoices.rs:511`, `S/accounting/journal_entries/billing_sales.rs:163` | Compute on the server, preview in the form | M | Checked |
| 6 | New product saves sale price equal to cost, unstated | `L/inventory-ext-params.ts:136`, `U/lib/inventory-form-configs/products.ts` | Add a Sales price field and column | S | Checked |
| 7 | App-created products can never be sold in POS | `M/pos/use-pos.ts:230`, `S/inventory/product.rs:391,840` | "Available in POS" on create, edit and update reducer; explain an empty catalog | M | Checked |
| 8 | New company has no operation types or locations to choose; others see "Type 3", "Location 12" | `L/form-lookup.ts:334,578`, `M/inventory/hooks/use-inventory-lookup-options.ts:126` | Use real location names; offer fixed operation choices | M | Checked |
| 9 | Manual transfer cannot hold products, and confirms empty | `U/lib/inventory-form-configs/stock-operations.ts:17`, `S/inventory/stock/pickings.rs:173` | "Add product" on drafts; reject empty confirm | M | Checked |
| 10 | Purchase order lines show PO and product database IDs | `M/purchasing/orders/[id]/order-page-client.tsx:445,869` | Mount `EntityLabelsProvider`; drop the PO column | S | Checked, rendered |
| 11 | POS category buttons show category IDs | `M/pos/use-pos.ts:123` | Map to names | S | Checked |
| 12 | Trial balance rows can be typed in by hand | `M/reports/reports-client.tsx:1249`, `S/accounting/financial_statements.rs:1538` | Remove the form; guard the reducer | S | Checked |
| 13 | "General ledger" has no ledger content of its own | `S/accounting/financial_statements.rs:986`, `M/reports/report-workspace.tsx:13` | Hide it; add aged receivable and payable, which the backend supports | S + M | Checked |
| 14 | Unknown currency displays as US dollars | `U/lib/entity-row-utils.tsx:123` | Plain number plus "currency unavailable" | S | Checked |
| 15 | Owner reports show money with no currency | `M/reports/owner-reports-panel.tsx:94`, `frontend/packages/erp-shared/src/report-schemas.ts:176` | Carry the currency code | S/M | Checked |
| 16 | Bank statement lines show no description, partner or currency | `M/accounting/features/bank-statement-detail-dialog.tsx:190` | Add the columns; shared money formatter; "Match" button | S | Checked |
| 17 | AI settings can write a sample insight with invented confidence, and manual spend | `U/settings/ai-settings.tsx:334,380` | Remove both controls | S | Checked |

## Wave 2: finish what is half-built

Changed on 2026-12-27 from "hide what is not ready" to "finish it". Most of these already have working server code and lack the last screen, picker or button. An item stays as it is until its "done when" is true; nothing new goes into tester navigation before that.

### 2A: finish for alpha

| # | Feature | What is missing | Done when | Size | Status |
|---|---|---|---|---|---|
| 18 | Payroll posting | Journal and three accounts are typed as ID numbers (`M/hr/hr-client.tsx:312`). Accounting already has named options for both | Named pickers, with defaults | S | Checked |
| 19 | Project change orders | They can be created but never applied: `apply_project_change_order` (`S/projects/psa_advanced.rs:857`) has no button. Tables show project and employee IDs | Apply action with a before/after budget preview; names shown; moved from "Advanced PSA" onto the project page. Decide how extra hours are spread: the server puts them all on one task | M | Checked |
| 20 | HR "Operations" tab | Shows counts with nothing to open | Leave and payslip counts open their filtered lists. Workforce planning counts wait for 2C | S | Checked |
| 21 | One Inventory workspace | Products, Warehouse and Inventory all render `InventoryClient`; Warehouse carries a banner sending people to "Full inventory" | One menu entry holding every tab; old addresses redirect | M | Checked |
| 22 | AI Operations | Useful tools sit beside engineering ones in one console (`M/ai-harness/ai-harness-client.tsx`) | Report composer, report analysis and finance reviews live in Reports; low stock in Inventory; drafts in Approvals. Runs, evidence, search index, AI profile and privacy live in Settings for admins | M | Checked |
| 23a | Admin settings | 21 forms, many asking for internal IDs (`M/settings/settings-client.tsx:825`) | Audit rules, sessions, consent and permissions become lists with row actions. Reuse the existing user and role screens | M | Checked |
| 23b | Helpdesk | Not in alpha navigation, though create, assign, close, reopen and SLA have browser tests | Item 4 fixed, one pass on the signed-in app, then added to navigation | S/M | Tests exist, not run |
| 23c | Activity log ("Forensics") | Works, but is hidden and badly named | Renamed "Activity log" and open to admins who can read audit history | S | Checked |

### 2B: finish next, needs outside setup

| # | Feature | What is missing | Size | Status |
|---|---|---|---|---|
| 23d | Google Drive | A connection made in the app starts as `Pending`, and only seed data ever sets one to `Active`, which inbound sync requires (`S/documents/drive_sync.rs:92`). Needs a "Connect Google Drive" sign-in; Calendar already has one to copy (`frontend/web/app/api/calendar/connectors`). Needs a Google app and its review | L | Checked |
| 23e | WhatsApp setup | Sending code exists, but access tokens come from server configuration, and the form asks for credential references. Needs a guided setup and named numbers instead of "Phone number ID". Needs a Meta business account | L | Checked |
| 23f | Map | Shows vehicles, warehouses and POS terminals, but vehicle coordinates are typed in. Make it a view inside Fleet, with address lookup | M | Checked |
| 23g | Messages and Formalities | Already reachable by link from other screens. Each needs its own review before getting a menu entry | M each | Not reviewed in depth |

### 2C: do not finish for alpha

- **IoT: out of scope** (decided 2026-12-27). No fixes or finishing work in any wave. It stays out of alpha navigation, as it is today.
- **Workforce planning:** shift optimisation, labour cost snapshots and global assignments have server code but no screens. This is a product decision, not a polish task.
- **Trackers:** an empty page to fill with widgets. Fold it into Reports later.
- **Remove, not finish:** "Create a session record", "Log audit event" and "Create an invite record". Typing audit entries by hand undermines the audit log.

**Correction:** the first version said header shortcuts expose Map, Trackers and Forensics. For the designated first test organization they do not: `L/specialist-navigation.ts` blocks shortcuts to pages that organization cannot open. Other organizations can still see them.

**Suggested order:** 18, 20, 23c, 23b, 21, 19, 23a, 22. Wave 1 still comes first, because several of these screens contain wave 1 defects.

## Wave 3: make sibling screens behave the same

| # | Defect | Where | Size | Status |
|---|---|---|---|---|
| 24 | Rows look clickable but do nothing on many tabs | `U/pages/module-view.tsx:902` | S/M | Checked, component test |
| 25 | Table/board lists forget search on return | `U/entity-views/entity-view.tsx:424` (missing `listLocation`) | S | Checked, component test |
| 26 | Row click opens a sheet, page, edit modal or action modal depending on module. Rule: if a record has a page, open it | `M/projects/projects-client.tsx:971`, `M/manufacturing/manufacturing-client.tsx:752` | M | Reported |
| 27 | Purchase order page is a weaker sibling of the sales one: generalize `SaleOrderLineGrid`, one primary button, same next-step banner | `M/purchasing/orders/[id]/order-page-client.tsx` | L | Rendered |
| 28 | No way to create a customer, vendor or product from its picker | `U/components/record-picker.tsx:53` | M | Rendered |
| 29 | "Send quotation" only changes status: rename "Mark as sent" | `S/sales/sales_core.rs:1297` | S | Checked |
| 30 | "Receive goods" offered on draft orders, then rejected | `frontend/packages/erp-workflows/src/purchasing/procure-to-pay.ts:131` | S | Checked |
| 31 | "Create invoice" in Sales, "New journal entry" and "New blanket order" only open lists | `M/sales/tabs/use-sales-module-tabs.tsx:377`, `U/pages/erp-command-palette.tsx:271,283` | S | First checked, others reported |
| 32 | One-click removals; user removal does not name the person | `U/settings/user-custom-fields.tsx:209`, `organization-settings.tsx:942`, `ai-settings.tsx:523` | S | Reported |
| 33 | Date range carries from one module to another | `U/pages/module-view.tsx:243` | S | Reported |
| 34 | Invoice cannot record a new payment, only link one | `M/accounting/register-payment-on-invoice-dialog.tsx` | L | Reported |
| 35 | Expense approver sees no employee, amount or date | `M/expenses/expenses-inbox-panel.tsx:61` | S | Reported |
| 36 | "Today" uses the UTC date in five forms | `create-invoice-modal.tsx:154` and four siblings | S | Reported |
| 37 | Pipeline opens as a table; cards omit customer; won deals vanish; opportunity has no customer field | `U/lib/crm-entity-configs.ts:276`, `crm-form-configs.ts:110` | M | Reported |
| 38 | Employees cannot be archived: handler exists, nothing opens it | `M/hr/hr-client.tsx:185,1943` | S | Reported |

## Wave 4: remove the generated look

| # | Tell | Where | Size | Status |
|---|---|---|---|---|
| 39 | Same fact repeated: overdue receivables three times; order totals and status three or four times | `M/accounting/accountant-overview.tsx`, sales and purchase order pages | M | Rendered |
| 40 | Headings stacked before any data; section title repeats the widget title and looks weaker than it | `U/pages/dashboard-grid.tsx:24` | S | Rendered |
| 41 | Stat icons vanish when a name is unknown: remove them | `U/pages/widgets/stat-cards-widget.tsx` | S | Rendered by agent |
| 42 | Blank cards and header-only tables for empty data | `U/pages/dashboard-widget-renderer.tsx` | S | Rendered |
| 43 | Broken corners on the sidebar on every desktop page | `U/pages/dashboard-sidebar.tsx:112` | S | Rendered |
| 44 | Misaligned card headers, curved row dividers | `M/accounting/accountant-overview.tsx:178,218,228` | S | Rendered |
| 45 | Filled "Yes" badge is the loudest item in product lists | `U/lib/entity-row-utils.tsx:188` | S | Reported |
| 46 | Duplicate sidebar icons | `U/lib/navigation-catalog.ts` | S | Reported |
| 47 | Engineering vocabulary: SpacetimeDB, WorkOS, idempotency key, "loaded records", "EUR (#1)". About 126 infrastructure strings are referenced in code (regex upper bound) | `frontend/packages/i18n`, `accept-invite/hosted-accept-invite.tsx:57` | S for worst, M for all | Worst checked |
| 48 | Overview "export blocked" banner nobody asked for | `M/overview/overview-client.tsx:495` | S | Checked |
| 49 | One tab title for the whole app; no not-found or root error page | `frontend/web/app/layout.tsx:21` | S/M | Checked |
| 50 | Three money formats; decimals hard-coded in the sales grid | `U/entity-views/sale-order-line-grid.tsx:68` | M | Reported |
| 51 | Getting started has no order or progress | `M/overview/activation-checklist-panel.tsx` | M | Reported |
| 52 | Dark-mode POS tiles 1.9 to 2.4:1 contrast; no app `color-scheme`; unnamed "Compare" switch | `U/pos/pos-page.tsx:42`, `U/components/history-period-select.tsx` | S | Reported |

## Leave alone

Colour tokens and teal accent; density and touch sizing; mobile drawer; form discard guard and drafts; separate empty, denied and failed states; reports catalog; statement tables; bank matching workbench; sales next-step banner and inline line grid; workflow builder; assistant's review-before-save behaviour; no totals across mixed currencies; read-only status bars.

## After alpha

Custom filters, nested grouping, shared saved views, column totals, full-page order creation, URLs for contacts, products and leads, consolidating the KPI strips and type scale.

## Guards worth adding

- Fail when a submit handler can return without saving or throwing.
- Fail on banned words in customer strings.
- Fail when a list column shows an `*Id` field without a label.
- One browser journey per core job that creates its data through the UI. The POS test sets `availableInPos` through the API, so it passes while cashiers are blocked.

## Not covered

The signed-in app with real data and permissions; proposals, distributor and returns in depth; VAT return, consolidation, FX and assets; screen readers, Safari and 200% zoom; layouts in other languages.
