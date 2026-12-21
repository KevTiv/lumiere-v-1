# Module UI review and regression checks

The 12 findings from the module review have fixes and regular Playwright checks. The review sampled 22 fixture states across 320, 390, 768 and 1440 CSS pixels. The measurements below describe the original behavior on revision `215f896d8` with the earlier UI changes applied. They refer to production components rendered with synthetic records.

The [layout checks](module-layout.spec.ts) and [workflow checks](modules.spec.ts) run in the [visual suite](README.md). Use the descriptions below to identify the relevant test when a comparison fails.

## Point of sale

**1. Products and checkout were clipped.** At 390 px the fixed cart left 36 px for products. Only 18 of 48 px of Charge were visible. At 320 px the product pane collapsed. On desktop the category strip and final product were clipped. Document width alone missed the problem.

[POSPage](../../../packages/ui/src/pos/pos-page.tsx) now switches between Products and Cart when the available width cannot fit both. The cart switch shows quantity and total. The session selector and any pending receipt actions appear inside the scrolling cart while totals and Charge stay in place. On phones the cart opens automatically when a session choice or receipt check is required. The catalog scrolls below search and categories.

The tests measure visibility before a click or screenshot can scroll a hidden ancestor. They check the first and last products, an order change and checkout at 320, 390 and 768 px. They also check desktop categories and cart placement, preservation of search and view state, session selection, insufficient cash, change due and the locked cart during payment recovery.

## Record identity and accessible controls

| Finding | Fix and regression check |
| --- | --- |
| 2. All three proposal names had zero width at 390 px. The page overflowed by 47 px at 320 px. | [Proposal lines](../../../packages/ui/src/proposal-workspace/product-line-items.tsx) give product identity and subtotal their own row when space runs short. Check every name, quantity and unit price, then expand the discount and change quantity to recalculate the subtotal. |
| 3. Delete was invisible on focus. Adjacent reorder targets were 12 px square. Numeric inputs lacked names. | Shared buttons and fields include product names. Tab to Delete, check disabled first and last moves and run axe checks for names, labels and target size. |
| 4. Checklist completion was visual only. | [Compliance checks](../../../packages/ui/src/proposal-workspace/compliance-checklist.tsx) expose the pressed state. Toggle twice with Space, verify the open count and check that a waived item is labelled and disabled. |
| 5. Forensics overflowed by 76 px at 320 px. Only 54% of a report number was visible at 768 px. | Forensics now shows [record change history](../../../packages/ui/src/entity-views/record-change-history.tsx). Check long record and actor IDs at 320 px and open a recorded change by keyboard at 768 px. |
| 6. Register and report controls lacked names. | Check icon buttons with axe, find the history refresh action by name and expand the coverage description. Register quantity and removal actions name the product. |
| 7. The timeline had no explicit keyboard stop. | [Projects](../../app/%28modules%29/projects/projects-panels.tsx) gives the scrolling region a name and a focus ring. Tab to it, then use the arrow keys to reach Progress. |

## Shared sizing, labels and actions

| Finding | Fix and regression check |
| --- | --- |
| 8. Country and currency were 36 and 40 px high. Bill of materials controls differed by 6 px. | [Shared field sizing](../../../packages/ui/src/lib/workspace-styles.ts) applies to inputs, select triggers and native setup selects. [Manufacturing](../../app/%28modules%29/manufacturing/bom-components-field.tsx) uses shared fields and actions. Compare top edges and heights within 1 px, then add, edit and remove a material on a phone. |
| 9. The selected history option exceeded its field by 77 px at 320 px. | [Company Setup](../../lib/company-setup-panel.tsx) keeps persisted values and pairs concise labels with wrapping descriptions. Select all three options in both setup modes and check each accessible description. |
| 10. HR clipped all three queue labels at 390 px. | [StatCard](../../../packages/ui/src/components/stat-card.tsx) wraps labels and [HR](../../app/%28modules%29/hr/hr-panels.tsx) uses a single column on phones. Check text bounds and compare the phone and desktop layouts. |
| 11. Close ticket was immediately visible while Save and Cancel required scrolling. | [Helpdesk](../../app/%28modules%29/helpdesk/helpdesk-ticket-dialog.tsx) keeps form actions visible during editing. Ticket actions contains Close and Reopen. Check both states, open the menu by keyboard, verify unsaved edits block status changes and dismiss it without losing the subject. |
| 12. Projects displayed the raw value `InProgress`. | Look up existing task state translations. Assert “In Progress” in the same row as the deadline and progress. Keep an unrecognized status readable via the original text. |

## Dashboard follow-up

**13. Shortcuts looked like a second row of metrics.** On revision `f41b5152b`, the Inventory dashboard gave four shortcuts equal columns and 90 px of height on desktop. In module insights, large queue counts and record links came before the shortcuts.

The [shared widget](../../../packages/ui/src/pages/widgets/quick-actions-widget.tsx) now lays out compact buttons with leading icons. [Module insights](../../components/module-insights.tsx) places shortcuts first and groups filters with their records. The [dashboard checks](dashboard-actions.spec.ts) capture the Inventory shortcuts and metrics together, verify at least 44 px of touch height, then exercise queue selection and keyboard order in Sales.

## Limits and further coverage

The checks use English, light mode, Linux Chromium and synthetic data. They exercise selected axe rules and emulated touch. The Forensics fixture renders the activity component in isolation. Signed-in shells, access checks, production writes, screen readers, physical devices, Safari, dark mode and longer translations still need separate validation.

The review also sampled navigation, document viewing, import review and forms. A local scroll area or an ellipsis alone does not establish a defect. For a future pass, sample Approvals, Distributor, IoT, Map, Trackers and AI workflows with populated, empty, loading and restricted states. Include landscape and 200% zoom.
