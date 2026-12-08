# ERP modal and sidebar migration ledger

Source baseline is `215f896d81f45881d703939521be3f4043687571`. The local Accounting browser fixture measured a **0 px gutter** between Invoice Review's document and action pane. Expanded and compact desktop navigation also had a **0 px gutter**. The common workspace frame had a **16 px radius** and both panels had square corners. These measurements describe the fixture at the baseline revision.

The inventory covers tracked application code in `frontend/web`, `frontend/packages/ui/src`, and `frontend/mobile`. It counts JSX opening tags and named hook calls from the baseline Git blobs, resolving named import aliases. A source sweep also checked primitive imports, portals, modal roles, route presentation and fixed backdrops. Tests, fixtures, development routes, scripts, and vendored code sit outside the production counts. Multiple flows can reach a single site, and a flow may use several overlays.

## Baseline counts

| Surface or entry point | References | Files |
| --- | ---: | ---: |
| `DialogContent` | 53 | 48 |
| `AlertDialogContent` in JSX | 16 | 15 |
| `SheetContent` | 9 | 8 |
| `DrawerContent` | 1 | 1 |
| `CommandDialog` | 1 | 1 |
| `FormModal` | 129 | 52 |
| `RuntimeFormModal` | 23 | 10 |
| `useFormDialog()` | 14 | 14 |
| `useConfirmDialog()` | 22 | 22 |
| `EntityRecordSheet` | 4 | 4 |
| `DocumentViewerDialog` | 6 | 6 |

Of the 53 direct dialog sites, 35 specify `layout="bounded"` and 21 pass `className`, with overlap. The confirmation hook creates a seventeenth alert popup through `React.createElement`. The regular dialog, sheet, and alert primitives are the import owners for Base UI dialog primitives. The mobile app registers an Expo Router sample modal. The UI package also contains React Native dialog and alert primitives for native consumers.

## Direct dialog migration

Paths are relative to `frontend/packages/ui/src` for **UI**, `frontend/web/app/(modules)` for **Route**, and `frontend/web` for **Web**. Parentheses after a filename give the site's count when the file has multiple render branches. Verification columns identify the path to exercise during migration.

| Cohort | Sites | Disposition | Verification path |
| --- | --- | --- | --- |
| Shared form | **UI** `forms/form-modal.tsx` | Migrate the centered form host. Runtime configuration and imperative forms enter through it. | New, edit, preview, discard, pending save, error and retry from existing form entry points. |
| Accounting | **UI** `accounting-components/` files `account-gl-drilldown-panel.tsx` (2), `apply-posted-payment-dialog.tsx`, `chart-of-accounts-view.tsx`, `create-invoice-modal.tsx` (2), `general-ledger-view.tsx`, `invoice-detail-modal.tsx`, `invoice-email-review-dialog.tsx`, `period-close-checklist.tsx`. **Route** `accounting/accounting-client.tsx`. | Use standard form or review builders. Invoice Review uses the split primitive. Invoice authoring and email preview retain their dedicated content layouts. | Open statement detail and nested journal entry, post or allocate a payment, create invoice and bill drafts, review email, and exercise period-close evidence. |
| Assistant and search | **UI** `ai-chat/ai-chat-panel.tsx`, `ai-chat/assistant-guide-viewer.tsx`, `components/command.tsx`. **Web** `lib/chat-alpha-analytics.tsx`, `lib/chat-import-tasks.tsx`, `lib/chat-reconciliation-preview.tsx`. | Use the review builder for chat previews. Assistant modal mode and guide viewer use a contained frame. Command search keeps the shared command adapter and search-first focus. | Open, dock and undock the assistant, edit a guide and dismiss a dirty draft, open and exit each chat review, and check command keyboard selection. |
| CSV and import | **UI** `components/csv-import-modal.tsx`, `import-assistant/import-assistant-wizard.tsx`. | Use review chrome with one scroll owner per stage. Preserve step, file, and selection state. | Open CSV import from a module and exercise mapping, validation, retry and completion. |
| Documents | **Route** `documents/document-template-designer-dialog.tsx`, `sales/quotation-document-dialog.tsx`. **Web** `components/document-viewer-dialog.tsx`. | Use a contained document frame. Keep template editing, preview zoom and full-screen behavior with the viewer. | Open a document from each shared entry point, switch version, expand, restore focus, edit a template, and create a quotation document. |
| CRM, Entry Table, Forensics, and recovery | **UI** `crm-components/crm-record-chatter.tsx`, `entry-table/entry-detail-modal.tsx`, `forensics/create-report-modal.tsx`, `forensics/report-detail-modal.tsx`. **Web** `components/record-creation-recovery.tsx`. | Use form and record builders. Preserve explicit focus return in recovery. | Add a chatter note, inspect a table entry, create and review a forensic report, and close a creation recovery review back to its trigger. |
| POS, Proposal, and Page Composition | **UI** `pos/pos-page.tsx` (2), `proposal-workspace/custom-section-dialog.tsx`, `pages/page-composition-gallery.tsx`. | Map payment confirmation and receipt to task-specific sizes. Keep section-title focus and gallery selection. | Complete a POS payment, open its receipt, create a custom proposal section, and browse the page composition gallery. |
| Settings | **UI** `settings/ai-settings.tsx` (2), `settings/form-config-settings.tsx`, `settings/role-management.tsx` (2), `settings/unified-form-config-settings.tsx`, `settings/user-custom-fields.tsx`, `settings/user-management.tsx`. | Use the form or record builder. Preserve save-time dismissal guards and segregation-of-duties feedback. | Open AI member and sample-insight flows, edit fields through both config hosts, assign and review roles, and edit users. |
| Skills, Expenses, Helpdesk, Purchasing, Reports, Subscriptions, Tasks, and Workflows | **Route** `ai-skills/skill-registry-panel.tsx`, `expenses/expense-report-decision.tsx`, `expenses/expenses-client.tsx`, `helpdesk/helpdesk-ticket-dialog.tsx`, `purchasing/purchasing-client.tsx`, `purchasing/purchasing-intake-reason-dialog.tsx`, `purchasing/purchasing-operation-dialogs.tsx`, `reports/reports-client.tsx`, `subscriptions/subscription-create-dialog.tsx`, `tasks/task-assignees-dialog.tsx`, `workflows/workflows-row-dialog.tsx`. **UI** `tasks/create-task-modal.tsx`, `tasks/task-detail-modal.tsx`. | Hold submit and read state in feature code. Use form, confirmation or review chrome. Keep purchasing reason focus and the subscription discard confirmation layer. | Activate a skill version, exercise expense review and decision, open a ticket, submit an intake reason, inspect landed costs and reports, create or discard a subscription, and review or assign tasks and workflow records. |

## Shared reach

| Owner | Entry points behind the owner | Verification path |
| --- | --- | --- |
| `FormModal`, `RuntimeFormModal`, `useFormDialog` | Accounting and its shared workspaces, AI Skills, Calendar, CRM, Documents, Expenses, Fleet, Helpdesk, HR, Inventory, IoT, Manufacturing, Map, Messages, POS, Projects, Proposals, Purchasing, Reports, Sales, Settings, Subscriptions, Tasks, and Workflows. Also `ModuleView`, shared Settings/Proposal UI, `record-header-actions`, CRM duplicate contact resolution, and guided import. | Compare a static, runtime-configured, and imperative form. Confirm dirty-state, translated labels, custom-field admission, and save semantics. |
| `AlertDialogContent` and `useConfirmDialog` | Direct alerts in form discard, assistant guides, entity rows, sale line deletion, import cleanup, Accounting invoice and payment operations, Calendar, Documents, Inventory transfers, Projects, Purchasing, Reports, Sales, and Subscriptions. The hook also serves shared navigation and unsaved guards, Accounting, AI Skills, Calendar, CRM, Documents, IoT, Manufacturing, Settings, Stock 3D, invoice personalization, record headers, and guided import. | Confirm and cancel destructive actions, dismiss the topmost overlay, restore focus, and verify pending mutations. |
| `EntityRecordSheet` and the sheet primitive | `ModuleView`, Accounting, CRM, and Expense report record sheets. Direct sheet content also hosts Budgets, Calendar details, mobile navigation, Module Activity (2), Work Board Activities, Work Board Workflows, and page composition. | Open and dismiss a record sheet, preview alerts from the header, exercise the mobile drawer, and check nested editor focus. Reuse shared regions where their geometry fits sheet placement. |
| `DocumentViewerDialog` | Documents list, Documents details, accounting bill document intake, Assistant source preview, record attachments, and saved import workspace. | For each entry type, open under the current workspace, switch record/version if available, and close to its invoker. Exercise loading, unsupported media, denied, retry, and late responses. |
| `CsvImportModal` and `ImportAssistantWizard` | CSV comes from Accounting, Documents, Expenses, Helpdesk, HR, Inventory, Manufacturing, Projects, Purchasing, Reports, Sales, and Organization Settings. The richer assistant launches from CRM, Inventory, Projects, and Sales. | Open the file chooser, move between mapping stages, retry a failed submission, and check the completion summary. |

## Custom overlays and specialized surfaces

| Surface | Disposition | Verification path |
| --- | --- | --- |
| `accounting-components/consolidation-workspace.tsx` | Replace the fixed-div cancel-with-reason prompt with the standard form modal. | Submit a required reason, try a pending close, and verify failure and reopening. |
| `proposal-workspace/version-diff-modal.tsx` | Replace the fixed-div diff dialog used by Proposal version history with the review builder. | Open a version diff, scroll a long change set, cancel or restore, and return focus. |
| `lib/guided-import-wizard.tsx` | Replace fixed-div mapping-template deletion with the confirmation adapter. Entry points are Data Import and Saved Import workspaces. | Confirm and cancel deletion with pending and error paths. |
| `forms/runtime-form-modal.tsx` loading | Render configuration loading in the shared frame. | Keep one accessible modal from opening through editor hydration and preserve the original focus return. |
| `components/date-picker.tsx` | Keep its Vaul drawer for mobile selection. Desktop selection uses the existing anchored control. | Check keyboard selection, Escape, and focus within a parent form and on mobile. |
| Assistant and Notebook docked modes and floating Journal | Keep docked panes and the floating panel as workspace surfaces. Integrate their geometry with the sidebar shell. | Verify dock width, resize, compact navigation, and restored preferences after closing. |
| Searchable Select, page-composition launcher portal, and invoice print portal | Preserve the control and rendering owners. The select uses its own popup and the launcher and print portals render into dedicated targets. | Escape closes the picker before its parent modal. Launch and print continue to render through their existing targets. |
| Expo Router and native primitives | The Expo modal route is sample content. Keep `native/primitives/dialog.tsx` and `native/primitives/alert-dialog.tsx` as platform owners for active native ERP flows when they arrive. | Audit native callers when adding an ERP route. |

## Verification paths

| Area | Existing verification |
| --- | --- |
| Source boundaries | `pnpm modals:check` scans production web and shared UI code in CI. It checks legacy popup references, direct primitive imports, and raw dialog markup. The shared primitive owners retain their documented entry points. |
| Shared geometry, overflow, and layered focus | `frontend/web/tests/ui-overflow.spec.ts` with `playwright.overflow.config.ts`, plus `dialog.test.tsx`, form modal discard/runtime tests, and `use-confirm-dialog.test.tsx` in the UI package. |
| Sidebar and shell | `sidebar-workspace-ui.spec.ts`, `workspace-navigation-ui.spec.ts`, `sidebar-tables-ui.spec.ts`, and `ai-chat-layout.spec.ts`. Check desktop gutter and panel radii, expanded/compact resize, docks, preferences, and the mobile sheet. |
| Finance and module-specific work | `accounting-ui.spec.ts`, `accounting-operations-ui.spec.ts`, `invoice-personalization-ui.spec.ts`, `subscriptions-ui.spec.ts`, and the existing module Playwright configurations. Use seeded flows for business outcomes and the fixture for layout. |
| Documents, imports, and chat | `document-viewer-ui.spec.ts`, `import-workflow-ui.spec.ts`, `assistant-guides.spec.ts`, and the document-template and viewer UI package tests. |

## Migration evidence

- The builder is the sole production consumer of `DialogContent` after the 53 baseline sites were migrated. The guard passed its 22 self-tests and production scan through `npm run modals:check`. The web typecheck passed.
- The prior fixed overlays for consolidation cancellation, Proposal version diff, and import mapping-template deletion now use the shared modal or confirmation frame. Runtime form configuration loading renders in the same popup as the editor.
- Focused UI tests exercised draft discard, runtime loading, navigation guards, alert confirmations, bounded record sheets, invoice authoring, payments, consolidation cancellation, purchasing submission, file preview, import, and Assistant behavior.
- Chromium verified the 16 px Invoice Review gap at 320, 390, 768, and 1440 px. The 14 selected Accounting cases and six Subscription cases passed across local fixture runs.
- Workspace browser checks verified the 12 px gap and 16 px panel radii in expanded and compact navigation at 768 and 1440 px, keyboard and pointer resizing, saved width, mobile focus return, and Assistant and Notebook dock behavior.
- Workbook preview tests covered 390 and 1440 px widths and a 390 × 340 viewport, including fullscreen, Escape, version switching, and focus return.
- The form stress case at 390 × 340 with enlarged text verified whole-frame scrolling, focus on invalid input, reachable discard actions, and focus return. Record-sheet browser checks verified wrapping tabs, keyboard activation, and focus return at 320, 390, 768, and 1280 px.

These are source, unit, and synthetic browser checks. The verification paths table also lists seeded business workflows that this fixture evidence does not exercise.

## Integration with current main

The PR integrates the migration on `d370db98f`. It also migrates six dialog sites added since the source baseline, covering ledger sources, document import, farm batches, catalog data quality, and two Assistant history-reference dialogs. The workspace tool host retains the mounted editor when switching between a dock and a fullscreen dialog. Dock eligibility uses available panel width and accounts for the gutters and outer inset.
