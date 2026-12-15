# Tenant automation coverage

From `frontend/web`, run `pnpm test:automation` to validate the 28 reviewed finance-alpha surfaces, `pnpm audit:automation` for the table or `pnpm --silent audit:automation --json` for the machine-readable audit. It uses the installed contracts pin and local source files. It needs no credentials or tenant data.

## Interpreting the results

The JSON retains each surface's owner, role, permission, minimum evidence and assistant actions. Each entry under `surfaces[].proof` includes the mode, matched bindings, repository-relative source and test paths, and absent references. A test path records which check to run. The audit makes no claim that the test ran or a deployment is ready.

| Status | Meaning |
| --- | --- |
| supported | The audited static path resolved with all expected references. The destination still checks current access. |
| partial | A bounded operation or a prerequisite is wired. Inspect the bindings to see its limits. |
| missing | A required binding was absent in the inspected registry or adapter. Other native operations can exist. |
| unknown | No applicable proof was established, or a required source or test was absent. |

| Mode | Evidence inspected |
| --- | --- |
| Read and draft | Native open-record and open-form actions in the [assistant catalog](../frontend/packages/query-hooks/src/assistant-actions.ts). The destination owns record access and submission. |
| Execute | A reviewed subject with both a workflow snapshot and a matching start adapter. A review link cannot execute a reducer. The Warehouse adapter now includes `stock_picking`. |
| Listen | A direct call or a workspace wrapper that invokes [useModuleSubscription](../frontend/packages/stdb/src/live/use-module-subscription.ts). An empty hook and polling earn no listener coverage. |
| Subscribe | Workflow runtime references to committed record creation or change triggers. Declarations, imports and UI refreshes cannot establish dispatch. A newly recognized trigger requires subject-specific delivery and replay evidence. |
| Simulate | A mounted mutation, named session command, reducer and [workflow replay test](../frontend/web/tests/e2e/workflows-gate-ui.spec.ts). A simulated result cannot confirm worker execution. |
| Render | The assistant resolves the surface navigation action to the catalog route with a matching module page. This only tests navigation binding. |
| Offline | The [category reader](../frontend/packages/offline/tests/browser/grants.spec.ts) appears only for workspaces with the matching resource and reader link. Warehouse supports [queued scans and count lines](../frontend/web/lib/warehouse-sync-outbox.test.ts) from an already loaded workspace. Reconnection requires explicit submission and a scoped receipt. Expenses preserve a [local checkpoint](../frontend/web/lib/expense-capture-outbox.test.ts). Projects queue timesheet retries using [local storage](../frontend/web/lib/local-outbox.test.ts). No mode implies unrestricted offline writes or delivery. |

The audit checks organization scope and exposure of selected commands and keeps worker adapters separate. It inspects top-level module pages and their local client source, plus the shared Inventory client. Dynamic registrations, tenant-specific skills, secondary record routes and full runtime authorization require separate tests. A new top-level route needs a product catalog classification. A change to the finance-alpha denominator requires updating the reviewed IDs in [the audit test](../frontend/web/scripts/automation-coverage.test.ts) after inspecting its evidence.

## Surface coverage

| Surface | Owner | Read | Draft | Execute | Listen | Subscribe | Simulate | Render | Offline | Reviewed subjects |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| /overview | COV-25/26 | missing | missing | missing | partial | missing | unknown | supported | unknown | — |
| /tasks | COV-10 | partial | missing | missing | partial | missing | unknown | supported | unknown | — |
| /accounting | COV-08 | partial | partial | partial | partial | missing | unknown | supported | unknown | account_move |
| /sales | COV-04 | partial | partial | partial | partial | missing | unknown | supported | unknown | sale_order |
| /crm | COV-03 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /purchasing | COV-05 | partial | partial | partial | partial | missing | unknown | supported | unknown | purchase_order |
| /reports | COV-20 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /subscriptions | COV-12 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /expenses | COV-11 | partial | partial | missing | partial | missing | unknown | supported | expense-capture | — |
| /products | COV-06 | partial | partial | missing | partial | missing | unknown | supported | product-categories-read | — |
| /warehouse | COV-06 | partial | partial | partial | partial | missing | unknown | supported | warehouse-observations | stock_picking |
| /inventory | COV-06 | partial | missing | missing | partial | missing | unknown | supported | product-categories-read | — |
| /distributor | COV-24 | partial | missing | missing | unknown | missing | unknown | supported | unknown | — |
| /pos | COV-13 | partial | missing | missing | partial | missing | unknown | supported | unknown | — |
| /manufacturing | COV-07 | partial | missing | missing | partial | missing | unknown | supported | unknown | — |
| /farm-batches | Farm Operations | partial | partial | missing | unknown | missing | unknown | supported | unknown | — |
| /fleet | COV-15 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /workflows | COV-21 | partial | missing | missing | unknown | missing | supported | supported | unknown | — |
| /approvals | COV-21 | partial | missing | missing | unknown | missing | unknown | supported | unknown | — |
| /documents | COV-18 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /proposals | COV-17 | partial | missing | missing | partial | missing | unknown | supported | unknown | — |
| /calendar | COV-19 | partial | partial | missing | partial | missing | unknown | supported | unknown | — |
| /hr | COV-09 | partial | missing | missing | partial | missing | unknown | supported | unknown | — |
| /projects | COV-10 | partial | missing | missing | partial | missing | unknown | supported | timesheet-retry | — |
| /settings | COV-23 | missing | missing | missing | partial | missing | unknown | supported | unknown | — |
| /ai-harness | GOV/CAP | missing | missing | missing | unknown | missing | unknown | unknown | unknown | — |
| /ai-skills | GOV/CAP | missing | missing | missing | unknown | missing | unknown | unknown | unknown | — |
| ai-assistant | GOV/CAP | missing | missing | missing | unknown | missing | unknown | unknown | unknown | — |
