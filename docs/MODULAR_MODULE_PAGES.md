# Modular module pages

## Workspace controls

Accounting and Reports opt into `ModuleView.workspaceTools`. The shared
[configuration](../frontend/packages/ui/src/lib/workspace-access.ts) accepts
the active organization, company, host read resource, duties, shortcuts and
column presets. Use the [finance registrations](../frontend/web/lib/finance-workspace-tools.ts)
as examples. Register real tab IDs, domain filters and prerequisite checks.
Supply counts only for complete reads. The shortcut bar drops absent and
denied tabs before resolving pins, and shows counts only for ready tabs.

The browser stores Power view and shortcut IDs per actor, organization,
company and module. These values never supply permissions, records or URLs.
Tables consume the view context for scoped settings and column presets.
Personal layout revisions continue to live on the server. See the
[accountant pilot](plans/role-based-workspaces.md) for role setup and rollout.

## Interaction

Reading a saved layout requires the host's read permission and a valid actor,
organization and company. Editing, saving and resetting also require
`personal_page:write`. This applies to manual and assistant-initiated editing.
A denied editor can still view the authorized saved page.

Choose **Edit page** on a business page or tab. Select a widget to see its
settings on the right, or in a bottom sheet in a narrow workspace. Drag the
grip to reorder, or use the position arrows. Keyboard users can pick up the
grip with Space, move with the arrow keys and drop with Space. On wide
canvases, drag the edge handle to resize. The inspector always offers the
same width stops, a minimum height and an explicit row break. Short cards
keep their natural height beside tall ones.

Use **Start a section here** to place a heading above the selected item.
Apply the name with Enter or the check button. Move the section using its
own arrows. The section includes widgets up to the next heading. Removing a
heading keeps the widgets.

**Add widget** opens a searchable library of page blocks and saved widgets.
Choose the top or end of the page, use the plus on a widget to insert after
its whole row, or use **Add beside** to fill available desktop columns. The
library prioritizes matching sources and addable widgets, with a type filter,
a width preview and a scoped read for the selected saved widget. Native
blocks show metadata to avoid mounting another copy of a working form.

**Preview** shows the draft at page or phone width with actions disabled.
**Back to editing** retains the undo history. Undo, redo, reset and cancel
are local. **Done** saves the layout. Drafts participate in the existing
navigation guard.

When there are no matching widgets to add, users with creation access can
start with a count or total, a grouped chart, or a table of records. These
choices and **Create new widget** open the Reports query builder in a sheet
on the current module. A registered entity supplied by the page preselects
the source. The preview uses the same date bounds as the page. Users
choose the source, metric or aggregation, filters,
grouping, date field, chart style or table columns, and inspect the preview.
**Save and add to page** creates the reusable definition through its existing
idempotent native command, reads back its canonical identity, and stages the
placement. Done then persists the layout. Closing or cancelling a layout
does not delete a saved reusable definition.

Configure is available for saved definitions that the query builder can
faithfully represent. It creates a new definition and replaces only this
page's placement. It does not rewrite other pages' reusable charts. A built-in
block can appear once on a page. A saved widget can have multiple independent
placements. Widths are quarter, third, half, two thirds, three quarters
and full. The 12-column grid responds to available canvas space. The phone
preview shows the stacking order and does not save a separate layout.

The assistant's **Edit this page**, **Add a chart** and named saved-widget
actions enter this same editor. A known widget is staged directly. An unknown
or new metric request opens the gallery with the user's request, then the
native builder. The model does not generate executable UI, arbitrary queries
or persist a layout without the user selecting Done.

## Coverage

The Rust-generated `PersonalPageModule` enum owns the business-module inventory.

| Host                                      | Modules/pages                                                                                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared `ModuleView`                       | Accounting, Sales, CRM, Inventory, Products, Warehouse, Purchasing, HR, Manufacturing, Projects, IoT, Documents, Calendar, Reports, Subscriptions, Expenses, Helpdesk, Workflows, Messages, Proposals, Fleet |
| Shared `ModuleInsights` dashboard content | Sales, CRM, Purchasing, Expenses, Reports; each metric, trend, distribution, actions and recent-record block can be arranged independently                                                                   |
| Native dashboard sections                 | Accounting: accounting desk plus five independent live financial charts. Subscriptions: needs-attention overview, two independent live subscription charts, and import controls                              |
| Dedicated dashboard hosts                 | Overview, Trackers                                                                                                                                                                                           |
| Dedicated tab host                        | POS register and administration                                                                                                                                                                              |
| Shared operational widget area            | Tasks, Approvals, Distributor, Map                                                                                                                                                                           |

`ModuleView` keeps native work as a required block on non-dashboard tabs.
The block can move within the layout. Each page keeps its own data and actions.
Accounting retains each financial chart's source-state and currency diagnostics.
Subscriptions exposes its live charts only when its subscription source is ready.
Operational lists, record forms and workflow actions keep their native owners.
Existing workspace visibility and permissions continue to decide which modules
are available to each actor. Settings, AI administration and diagnostic routes
are outside this business-page contract.

## Implementation

- `PageComposition` owns draft interaction and renders the existing widget
  components. It has no HTTP, company or business-mutation dependencies.
- `PageCompositionHostProvider` injects the web adapter into shared module UI.
  Isolated consumers without a host retain their existing content.
- `module-page-composition.tsx` owns scope, authorized catalog/source reads,
  the query-builder sheet and assistant request delivery.
- `personal-page-layout` contains generated types, schema validation and shared
  limits. `module-page-layout.ts` is the web HTTP adapter.
- The API's dedicated personal-layout handler delegates to
  `save_personal_page_layout`, using existing immutable presentation head and
  version tables. General module publication remains a separate disabled API.

Layouts belong to the authenticated actor, organization, company, module and
page. The browser never persists the page layout locally. Every save carries
the revision captured when editing began. A conflict leaves the draft open
and asks the user to cancel/reopen from the latest saved layout. Reset writes
a new null-layout revision; an empty placement array is an intentionally
empty page.

Source reads remain independent from presentation permission. A saved widget
reference never grants access to its data. Queries carry the selected company,
their cache identity includes the actor and company, and errors do not display
stale cached rows. Cursor reads are bounded at 40 pages or 20,000 rows; incomplete
sources are marked partial instead of displaying an apparently complete total.

The RAG API constructs optional saved-widget choices from an authenticated
server query. Browser-provided widget IDs are not authority. The gateway can
return only an offered capability and optional offered widget key. The browser
checks the current catalog again, captures the page/tab and rejects stale actor
or company scope. Manual editing and assistant requests share persistence.

## Release and verification

Roll out the native validator and API before the editor client. Optional
`startRow`, `section` and `minHeight` fields and a nine-column span extend the
placement format. Missing fields keep their original meaning. Older strict
readers cannot display snapshots containing new fields. No database migration
is needed. See [the editor plan](PAGE_EDITOR_PLAN.md) for acceptance criteria.

Publish and pin the generated contracts containing the dedicated reducer, then
deploy the matching native module and API. The existing branch contracts-release
workflow supplies this atomic pin. An older pin returns 503 for saves rather
than falling through to generic operation dispatch. No table migration is needed.

Focused tests cover editor transitions and capacity, builtin uniqueness,
production-host creation/readback/reload, company changes, conflicts, generated
wire validation, query definition round trips, cursor bounds, server-authorized
assistant catalogs, and RAG JSON/SSE proposal parity. Native persisted cases are
registered in the existing `run_presentation_draft_tests` CI acceptance gate.

`tests/page-composition-ui.spec.ts` exercises the real UI through a clearly
synthetic fixture. Its localStorage adapter is test-only. That fixture does not
prove production API authorization or native persistence. Run it with the
accounting UI Playwright configuration in a browser-capable environment.
