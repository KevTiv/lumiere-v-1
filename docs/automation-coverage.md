# Tenant automation baseline

This snapshot covers the 28 surfaces in the finance alpha profile at `0f3a4892`. From the web package, run `pnpm test:automation` to validate the adapters, `pnpm audit:automation` to refresh it or `pnpm audit:automation --json` to inspect operation IDs, route owners, roles, evidence requirements, command scope, AI risk, confirmation rules, and each individual assistant binding. The script uses the installed contracts pin. No tenant data or credentials are required.

## Reading the matrix

Each column has a specific test. Missing means that the audited path lacks an adapter. A module can still have other native operations.

- **Read** and **Draft** count open-record and open-form actions as partial. The destination owns record access and submission.
- **Execute** means that an assistant review target has both a workflow start adapter and a snapshot reader. This is partial coverage. A review link cannot execute a reducer.
- **Subscribe** tracks a general tenant workflow trigger for committed changes. No such binding is advertised at this baseline.
- **Simulate** records the workflow simulator. Its trace does not establish that the worker can complete a step.
- **Render** means the assistant has a native navigation or presentation binding.
- **Reviewed subjects** lists only the intersection of review, snapshot and start. Special approval adapters have their own scope and evidence rules.

The CLI checks organization scope and the exposure of selected commands, including report schedules, skill registration, chat messages, inventory counts, approvals, and guides. It keeps queue operations, outbox receipts, report workers and individual graph writes in the explicitly unavailable group for session callers. Worker access requires a service identity. Role changes, company membership and row scope must still be checked by the server.

The source checks identify adapter wiring and cannot prove delivery. The manifest list covers direct static factory registrations. Finance manifests registered in a loop and tenant skill versions require runtime discovery. The audit never enables a capability.

## Surface coverage at the baseline

| Surface | Owner | Read | Draft | Execute | Subscribe | Simulate | Render | Reviewed subjects |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| /overview | COV-25/26 | missing | missing | missing | missing | missing | supported | — |
| /tasks | COV-10 | partial | missing | missing | missing | missing | supported | — |
| /accounting | COV-08 | partial | partial | partial | missing | missing | supported | account_move |
| /sales | COV-04 | partial | partial | partial | missing | missing | supported | sale_order |
| /crm | COV-03 | partial | partial | missing | missing | missing | supported | — |
| /purchasing | COV-05 | partial | partial | partial | missing | missing | supported | purchase_order |
| /reports | COV-20 | partial | partial | missing | missing | missing | supported | — |
| /subscriptions | COV-12 | partial | partial | missing | missing | missing | supported | — |
| /expenses | COV-11 | partial | partial | missing | missing | missing | supported | — |
| /products | COV-06 | partial | partial | missing | missing | missing | supported | — |
| /warehouse | COV-06 | partial | partial | missing | missing | missing | supported | — |
| /inventory | COV-06 | partial | missing | missing | missing | missing | supported | — |
| /distributor | COV-24 | partial | missing | missing | missing | missing | supported | — |
| /pos | COV-13 | partial | missing | missing | missing | missing | supported | — |
| /manufacturing | COV-07 | partial | missing | missing | missing | missing | supported | — |
| /farm-batches | Farm Operations | partial | partial | missing | missing | missing | supported | — |
| /fleet | COV-15 | partial | partial | missing | missing | missing | supported | — |
| /workflows | COV-21 | partial | missing | missing | missing | supported | supported | — |
| /approvals | COV-21 | partial | missing | missing | missing | missing | supported | — |
| /documents | COV-18 | partial | partial | missing | missing | missing | supported | — |
| /proposals | COV-17 | partial | missing | missing | missing | missing | supported | — |
| /calendar | COV-19 | partial | partial | missing | missing | missing | supported | — |
| /hr | COV-09 | partial | missing | missing | missing | missing | supported | — |
| /projects | COV-10 | partial | missing | missing | missing | missing | supported | — |
| /settings | COV-23 | missing | missing | missing | missing | missing | supported | — |
| /ai-harness | GOV/CAP | missing | missing | missing | missing | missing | missing | — |
| /ai-skills | GOV/CAP | missing | missing | missing | missing | missing | missing | — |
| ai-assistant | GOV/CAP | missing | missing | missing | missing | missing | missing | — |

## Adapter warnings

- stock_picking has a snapshot but cannot start.
- Simulation recognizes timers but node entry never schedules one.
- Chat pages use session IDs. New replies cannot promote older threads.
