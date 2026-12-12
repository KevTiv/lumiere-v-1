# Compact workspace coverage

The [surface catalog](../../frontend/packages/ui/src/lib/product-surface-catalog.ts) admits 27 top-level navigation destinations for an administrator under the first-organization policy. The [workspace profile](../../frontend/packages/ui/src/lib/workspace-profile.ts) controls discovery. A route can still require company, role or field permissions. This source inventory identifies owners and remaining live tenant checks.

## Layout owners and review cases

Follow each route in [the web modules](../../frontend/web/app/%28modules%29) to its client. The shared [module view](../../frontend/packages/ui/src/pages/module-view.tsx) supplies the header, navigation and configured content. Shared [dashboard grids](../../frontend/packages/ui/src/pages/dashboard-grid.tsx) and [personal layouts](../../frontend/packages/ui/src/pages/page-composition.tsx) use the same spacing tokens. The last column identifies checks that shared component tests alone cannot establish.

| Alpha navigation | Primary renderers | Additional checks |
| --- | --- | --- |
| `/overview`, `/reports` | `OverviewClient`, `ReportsClient`, `DashboardGrid`, `StoredDashboardView` | Reopen a saved layout, verify widget order and widths, check legends and export in a narrow pane. |
| `/tasks`, `/approvals` | `DailyWorkWorkspace`, `TaskBoardView`, `OperationalPageComposition` | Check drag and keyboard moves, pending tasks, reviewer notes and approval buttons. |
| `/accounting`, `/sales`, `/purchasing`, `/expenses` | [ModuleWorkView](../../frontend/web/components/work-board/module-work-view.tsx), `ModuleView`, finance lists and split review panels | Verify per-list density, amount alignment, invoice printing, source files and multi-line orders. |
| `/products`, `/inventory`, `/warehouse` | [InventoryClient](../../frontend/web/app/%28modules%29/inventory/inventory-client.tsx) and `ModuleView` | Verify catalog creation, filters, warehouse picker, scanner actions and the 3D viewer. |
| `/crm`, `/subscriptions`, `/fleet`, `/manufacturing` | `ModuleView`, shared entity tables and record forms | Verify contacts, renewal details, service histories and manufacturing quality steps with long labels. |
| `/hr`, `/projects`, `/workflows`, `/proposals` | `ModuleView` with specialist panels | Check organization charts, Gantt timelines, approval sequences and the proposal editor. |
| `/calendar`, `/documents` | `ModuleView` with calendar and document views | Keep time slots, document previews and editor controls usable on touch screens. |
| `/distributor`, `/farm-batches`, `/pos` | `DistributorClient`, `FarmBatchesWorkspace`, `PosCompanyWorkspace` | Exercise dispatch split views, farm events and register controls. Keep checkout targets large. |
| `/settings` | `SettingsClient`, `CompanySetupWorkspace`, `DataImportWorkspace` | Verify import review, errors and company controls. The tenant privacy path has a separate capability check. |
| `/ai-harness`, `/ai-skills` | `AiHarnessClient`, `AiSkillsClient`, review and skill panels | Check long evidence, inspector navigation, access controls and resume after review. |

## Boundaries

- Assistant is a panel. Exercise both docked and full-screen layouts with a selected record, open drawer and unsaved draft.
- Messages remains available through existing Finance handoffs only. Helpdesk and IoT remain outside alpha navigation. No route was added by this work.
- Spacing follows the presentation layer. The 12-column dashboard, saved placement IDs, chart data, record permissions and export rules stay with their existing owners.
- Check card geometry in [the overflow suite](../../frontend/web/tests/ui-overflow.spec.ts), editing and persistence in [the composition suite](../../frontend/web/tests/page-composition-ui.spec.ts), and board interactions in [the work board suite](../../frontend/web/tests/work-board-ui.spec.ts). Include both density choices, light and dark palettes, keyboard-only input, coarse pointers and 200% text.
