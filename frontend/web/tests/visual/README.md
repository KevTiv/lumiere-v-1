# Web visual regression tests

These Playwright tests render production components with synthetic fixtures. They use the web workspace dependencies, bundled Geist fonts, English labels and the Europe/Amsterdam time zone. They require no ERP credentials. CI uses Linux Chromium with a device scale of one.

From `frontend/web`, run the suite with the same Playwright browser as CI.

```sh
pnpm exec playwright install --with-deps chromium
pnpm test:visual
```

`controls.spec.ts` measures whole pages in English and French. It fails on neighbouring controls or cards of different heights, labels that are cut off, and disclosure arrows stacked above their text. Add a page to its list to cover it. Add `?lang=fr` to any fixture URL to view it in French.

The runner starts the fixture on port 3111 and can reuse a local instance. A cold compile takes longer than subsequent runs. For a local system Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Browser and OS versions can affect font metrics. Reproduce unexpected pixel changes with the pinned Playwright browser on Linux.

## Coverage

The suite combines interaction tests with 47 reference images. The fixture helper checks for horizontal page overflow. Individual tests also check for clipping inside cards, scroll containers and form fields. Some tables and the month grid intentionally scroll inside their own containers.

| Area | What the tests check |
| --- | --- |
| Calendar, Files and Messages | Aligned toolbars, selected day at 320 px, singular file counts, separate touch targets and read-only message history |
| Invoices and bills | First-line alignment and visible amounts in both densities, currency summaries and stacked and side-by-side previews at 390, 768 and 1440 px |
| Products, Warehouse and Fleet | Search hint, readable words in populated tables, empty results and recovery |
| Sales and Subscriptions | Form labels and spacing, description lists, aligned card actions with distinct names and destinations |
| Workspace, widget gallery and Reports | Search label, mobile scrolling and footer actions, inactive tab contrast |
| Collapsed sidebar | A single route name beside the hovered icon, keyboard focus and Escape dismissal |
| Dashboard shortcuts and queues | Button heights, inline icons, wrapping next to KPIs, keyboard order, queue selection and matching records |
| Module insights | Trend captions against the actual date buckets in the chart data |
| POS | First and last product, category visibility, session selection, cart and filter state, quantity, totals, cash tender, change and pending payment recovery |
| Proposals | Product names, aligned amounts, discounts, keyboard focus, reorder targets and checklist states |
| Agreements | Ordered revision selection, field filters, word-level comparisons, history, and responsive light and dark themes |
| Draft bills | Exact purchase order and receipt evidence, price and quantity edits, accessible form actions at 320 and 1280 pixels |
| Forensics | Activity history, record and actor identifiers, keyboard access to change details, coverage and refresh controls |
| Company Setup and Manufacturing | Shared control sizes, history descriptions in both setup modes, adding and removing a component at 320 px |
| HR and Projects | Queue labels, nested departments, keyboard scrolling, task status labels and progress |
| Tasks, CRM and Expenses | List filters and recovery, disabled actions and setup links, selecting a named employee |
| Purchasing and Helpdesk | Ordered, received and billed quantities, ticket actions, cancellation and unsaved edit protection |
| CRM, Purchasing and Expenses navigation | Active workspace and one scrolling line of links at 320 px |

## Run a focused check

[The module review](MODULE-AUDIT.md) links the findings to fixes and regression checks. All checks run as ordinary Playwright assertions. A failure in a previously affected layout fails the suite.

- `layout.spec.ts` covers shared layouts and workflows including accounting and productivity.
- `dashboard-actions.spec.ts` compares Inventory shortcuts with the adjacent metrics at 320, 390 and 1080 px and exercises Sales queue filters with touch and keyboard.
- `modules.spec.ts` exercises production views in the module and navigation fixtures.
- `module-layout.spec.ts` checks responsive layouts, control geometry and keyboard and touch interactions. Run a specific case with `pnpm test:visual module-layout.spec.ts --grep "register categories"`.

To inspect a module, start the fixture from `frontend/web` with `pnpm exec next dev tests/accounting-ui-fixture --turbopack --hostname 127.0.0.1 --port 3111`. Open a path such as `/module-review?view=pos`, `/module-review?view=proposals` or `/module-review?view=forensics` on that server. See [the fixture](../accounting-ui-fixture/app/module-review/page.tsx) for available views.

## Review a failure

Playwright writes expected, actual and difference images to `web/test-results/` when run from the frontend workspace. CI uploads them as `frontend-browser-visual-diagnostics`. Open the images at full size and check the failing component, including its text, interactive targets and scroll position. A missing baseline fails the normal run.

For an intentional design change, use a focused update and review the changed PNGs in `tests/visual/baselines/`.

```sh
pnpm test:visual --grep "subscription cards" --update-snapshots=changed
pnpm test:visual
```

Commit the reviewed images together with the component and test changes. For a new component, add a test and generate its first baseline with `--update-snapshots=missing`.

## Extend the suite

- Use fixed data, wait for hydration and loaded fonts, and freeze the clock when dates appear. Prefer one component or group of controls per screenshot. Avoid unstable animations and unrelated fixture controls.
- Check inner text and control bounds before screenshotting elements that Playwright could scroll into view. Test a populated list, an empty search and recovery when the layout depends on row count.
- Use touch contexts for tap targets. Compare heights and top positions only for controls that should share a row. Check accessible names and contrast separately. The selected axe rules cover the audited failures and provide partial accessibility coverage.
- Keep the 0.1% pixel-difference budget small. Investigate changes in spacing, wrapping and fonts before changing a tolerance.
