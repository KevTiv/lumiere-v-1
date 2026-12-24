# Personal page editor

## Product direction

An operator should be able to put a metric beside a related metric, place a chart below that row, and keep the working table intact. A manager should be able to group a set of widgets, preview the result on a narrow screen and undo the entire change. The same personal editor serves every host in [Modular module pages](MODULAR_MODULE_PAGES.md). It inherits Lumière typography, spacing, controls and selection color.

## Implementation and acceptance plan

1. **Layout contract and engine.** Preserve the ordered placement array, reference IDs, existing widths and the distinction between following the template and an empty page. Add optional row boundaries, a bounded plain-text heading, minimum height and a three-quarter span. Keep legacy snapshots readable. Use the same row rules in the editor, preview and saved page. An insertion below a KPI must start after its entire row. Mixed heights must leave short cards at their natural height. Moving or removing a section's first item must preserve its heading when siblings remain.
2. **Canvas.** Keep Done, Cancel, Undo, Redo, Reset and Preview reachable while scrolling. Select directly on inert content. Reveal a grip, insertion control and snapped resize handle on hover or selection. Keep keyboard sorting and an alternative to dragging. Preview hides editing controls without committing or enabling live business actions. A narrow preview stacks widgets.
3. **Library.** Start on an addable choice. Distinguish built-in blocks from reusable definitions, group by purpose, support search and show a size-aware preview. Request data for the selected saved widget through the host's scoped reader. Never mount duplicate native controllers. Keep the chosen insertion point through creation. Explain separate widget and layout saves.
4. **Inspector.** Show one selected item, its source, dimensions, position, row and section options. Allow duplication of saved placements and removal of optional items. Preserve native work and permission checks. Dock beside wide canvases and use a bottom sheet in small containers. Offer section movement as one undoable change.
5. **Integration and rollout.** Regenerate the shared schema and client, test round trips and malformed input in Rust and TypeScript, exercise dashboard, collection, insights and assistant flows and verify pointer, keyboard, touch-sized viewport, reload and cancel behavior. Deploy the updated native validator and API before enabling the new client. Existing persisted rows require no rewrite. Older strict readers cannot decode the new fields.

## Acceptance scenarios by page type

| Page | Task | Expected result |
| --- | --- | --- |
| Sales, CRM, Purchasing, Expenses and Reports | Add a chart below a row of three metrics. Add a second chart beside it, then name the section. | The original metrics stay together. The charts share a row at half width and stack in order on a phone. Source, date and currency controls remain with the host. |
| A collection such as Sales orders | Put a count above the list and move the list with the position controls. | The list remains required. Its actions are inert during editing and work again after Done. Reopening retains the chosen order. |
| Accounting and Subscriptions | Change the width of one chart and preview the page. | The other charts keep their widths. The host retains its existing unavailable-data and currency messages. |
| Overview, Trackers and POS | Change one page or tab, switch to another and return. | A saved change applies only to the original page. Cancelling leaves the last saved revision intact. |
| Tasks, Approvals, Distributor and Map | Add a saved widget to the operational widget area. | The native workflow keeps its own controls and permissions. A widget cannot grant access to data. |
| Any page with widget creation access | Search for a missing metric. Start a count, save the widget, then cancel page editing. | The reusable metric remains in the library. The page has no new placement. |

## Release checks

- Check an old layout, a customized layout and a reset against the generated Rust and TypeScript contracts. A reset follows the module's defaults. Removing all optional widgets preserves an intentionally empty layout.
- Exercise the shared components with synthetic data at desktop and phone widths. Check pointer and keyboard movement, undo after resizing, required controls, insertion points, preview and reload.
- In an authenticated environment, verify one page of each host type with an authorized account and an account with limited access. Switch companies during an edit and open a competing revision in a second session. A stale draft must never overwrite a newer layout or follow the user into another company.
- Release the validator and API first. Confirm a legacy page loads and a new placement round-trips before rolling out the editor. Keep readers compatible with extended snapshots during rollback.

## Boundaries

Keep the existing per-user, company and page scope, maximum of 64 placements, revision checks, data permissions and query builder. New data sources, team publishing, version browsing and independently saved mobile layouts are separate projects. Each native block continues to own its own operations.

The [role-based workspace plan](plans/role-based-workspaces.md) proposes separate viewing and editing rights, time-limited consultant access and reviewed team defaults. It preserves current personal layouts.
