# Private monthly expense review

## Try the signed-in flow

Open **Reports → Owner reports** or use **Open private monthly expense summary** in Lumière chat. The local action navigates to the form. It carries no period, report identifier or query text. Choose the company, month and time zone in Reports, then select **View private summary**. The first example is fictional. A real preview requires a current interactive account with report and source access.

**Save and download private PDF** needs export permission and reads current records again. The saved version can differ from the preview. Downloading an existing report checks access and reopens its original bytes. Rerunning uses its saved period and layout with a fresh observation, links the new artifact to the original and keeps both.

The standard summary uses one application-owned layout. In the opt-in pilot, choose **Review proposed layouts** to see a signed-in user's pending and accepted layouts for this company. A layout can only arrange the three required sections. Check its client ID and order, then decline or prepare it. Preparation saves the unbound design and reserves a month and time zone without reading expenses. Only a separate confirmation runs the report. An interrupted download can be retried with the same offer. Reopen an existing PDF from history or prepare the accepted layout again for a new observation.

Browser extensions with permission to inspect this page can see the displayed data. Use a separate extension-free browser profile when that would violate the organization's policy.

## Implementation and remaining gates

| Milestone | What this branch provides | Remaining work before wider release |
| --- | --- | --- |
| S2 | Two protected POST routes, a scoped browser form, source coverage, mandatory notices and a separate export action | Confirm the expense wording and exception semantics with Finance. Check a deployed tenant with real roles and the private renderer. |
| S3 | Native registered endpoints, tenant opt-in, actor-owned grants, explicit revocation, per-member skill denials and policy revisions | Provide the operator and user consent experience for external clients. Every external result class remains denied. |
| S4 | Private native receipts, scoped deduplication, audited decisions, immutable v2 drafts, v1 compatibility and run-to-report links | Reconcile the release ledger, publish regenerated contract pins and obtain independent review for the external proposal tool. |
| S5 | One opt-in provider-free gateway graph, native checkpoint and capability claim, Reports observation, exact receipt recovery and actor-only delivery | Prove the complete flow with the intended service principals and matching deployed versions. General WorkProgram dispatch remains disabled. |
| S6 | Private render, original-byte download, scoped history and protected lineage. A governed layout needs new confirmation for each new run | Verify production storage, retention, paired recovery and orphan reconciliation. |
| S7 | Unmounted Streamable HTTP adapter, protected resource metadata, one public tool, intake checks and synthetic OAuth clients | Complete external-client review, configure the issuer, validate real audience-bound tokens, connect the delegated principal to the native receipt owner and test registered clients independently. |
| S8 | A local chat action and a separate, isolated WebMCP test document | Validate the reconciled chat planner stack and actual browser clients before integrating an external proposal inbox. |
| S9 | Seven shared Rust and QuickJS vectors covering signs, exclusions, evidence limits and unsafe intermediate totals | Verify the released hosted VM profile, network and credential isolation, teardown, recovery, cost settlement and tenant separation. |
| S10 | Private synthetic variance and product comparison tests. Repeated external disclosure requests are denied. | Define and review each recipient-specific release, including cross-client accounting and suppression. No external summary or raw export is enabled. |

The MCP client can submit a request ID and a layout drawn from the [public schema](../../api-server/src/reports/symbolic/mcp/public-tool-v1.json). The only successful reply is “Request received. Open Reports in Lumière.” The adapter returns it only after the owner confirms the write or an identical replay. The native pending owner uses the separate intake identity. Public exposure still requires a reviewed proposal capability and an OAuth host. The generic agent catalog and generic session command endpoint must never expose the internal reducers. This branch mounts no MCP connector and provides no external read path.

## Pilot boundaries

1. A platform operator verifies the endpoint and its validity window. The tenant explicitly enables the client. A human grants it a bounded consent under their current role, company and privacy policy. All three are native operations. The issuer must map its subject to the canonical native actor. A registered `symbolic_proposal_intake` service can only submit the unbound proposal against that grant. Revocation invalidates outstanding proposals. An accepted version belongs to the user and has no external execution authority.
2. The Reports API resolves the session and the expected actor and organization. The four POST endpoints under `/v1/reports/expense_posting_review_v1/symbolic/proposals/` are `list`, `decline`, `prepare` and `confirm`. The user chooses an existing layout by proposal ID and digest. The server issues a random request ID and a separate confirmation nonce. Native reservations expire in 15 minutes. Changing the account, company, month or time zone invalidates the browser selection.
3. The API sends the scoped references to `/v1/internal/harness/symbolic-expense`. The gateway retrieves the pinned manifest and current policy from `/v1/reports/internal/symbolic-expense`. It validates the graph, actor and native run, confirms the exact reservation, saves an empty observation checkpoint and claims the single reviewed read. Only Reports can resolve the period. No provider receives a prompt, expense facts or a document.
4. Reports atomically claims the observation, binds the three sections from one read, pins the observation digest before rendering, verifies the stored PDF and private context and registers the exact native receipt. Generic capability recovery contains only an empty acknowledgement. The actor must still be authorized for release. If registration succeeded but the reply was lost, retry verifies the same receipt. An interrupted read without a verified receipt cannot be repeated implicitly. Check history and issue a new confirmed request if needed.

## Deployment prerequisites

Both the API and gateway default to disabled. The pilot requires `LUMIERE_SYMBOLIC_EXPENSE_PILOT=true` on both services, their existing shared `LUMIERE_AI_GATEWAY_INTERNAL_SECRET`, the API's `AI_GATEWAY_URL` and the gateway's `LUMIERE_API_SERVER_URL`. Configure origin URLs without paths or credentials. Disable redirects. Use the same native placement and matching schema on both sides. The API's `LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN` must resolve to the enrolled `ai_spend_writer` identity used by the gateway. Keep it separate from the API server's ordinary authority, the actor, the gateway's `AI_SPEND_READ_STDB_TOKEN` reader, and the intake service. Keep the service-only routes off public ingress. No connector credentials belong in the web client.

Provision the system skill `symbolic_expense_review` through the built-in catalog and one active default agent for run attribution. The graph ignores agent model configuration. Required actor permissions include WorkProgram write, run create, report read and export, the source permissions for expense, sheet and accounting entries, and the current protected operation. Check per-user skill revocations, active interactive membership and company scope. The privileged native registration checks the exact report metadata, private object digests and evidence binding.

The local generated schema contains four new private tables. Before publishing, reconcile the outstanding migration branches against the deployed checksums and regenerate SQL, reconstruction, bindings and release pins together. Never assign a conflicting ledger version or reuse a deployed checksum. The current manifest pin is `v0.3.197`. Revisit the graph and release constants in policy core when promoting a new application contract. Keep both switches disabled until that review and the staged checks are complete.

## Storage and recovery

The native provenance table is public. Symbolic entries use the existing protected report key and the renderer version `private_expense_review_v1`. Standard registration fields such as organization, company, creator, generation time, PDF hash and document ID remain in that table. Fixed-layout parameters contain the unbound design, its digest and a salted private-context digest. A governed entry contains only its layout kind and private-context digest. Its private context additionally stores the run binding, canonical manifest and digest of the complete source envelope. The public watermark contains an empty source row list.

The protected object store holds the PDF and a sibling `.pdf.private.json` object with a fresh private nonce, period, time zone, scope, observation time and optional full-width parent ID. The digest binds that context into the actor-scoped object key. The server verifies the private context before a rerun. Missing or inconsistent context fails closed. Retention cleanup removes both objects. Registration failures can leave unreferenced objects. Reconcile against persisted references before deletion. A revocation after saving prevents delivery and can leave an existing saved record.

Keep both objects together during recovery. When rolling back, disable new authoring and runs first. Keep a version-aware reader for existing symbolic artifacts. An older reader cannot verify these object keys.

## Staging acceptance

Use an isolated tenant, two human accounts, two companies and a nonproduction object bucket. Seed a synthetic month with a known total, a missing receipt, a missing posting and an excluded item. Keep the public connector unmounted throughout. Record build IDs, role names, result codes and aggregate counts. Keep credentials, request bodies and private document bytes out of shared evidence.

1. Verify the deployed API, gateway, native module, contract pins and migration checksums agree. Confirm the standard summary still works with the pilot switches off. Check that the internal routes are inaccessible from public ingress.
2. With the pilot enabled internally, grant one client to one human. Submit an unbound layout with the intake service, repeat it, then change the design under the same request ID. Expect one inbox entry and a rejected conflict. The second account and other company must see no entry.
3. Check preview and export separately. Compare the preview against the Finance-approved total and exceptions. Deny export and check that neither a PDF nor a new registration is created. Declining a proposal or reserving a month must cause no expense read.
4. Confirm once. Verify one observation and one PDF, only an empty acknowledgement in the generic capability ledger and no provider calls. Interrupt the reply after registration and retry the identical confirmation. Compare the recovered PDF hash and report ID. Interrupt before registration separately and verify a retry cannot re-read the sources.
5. Revoke a source permission after rendering and confirm delivery fails. Change companies, sign out, switch users and try the old ID and offer. Check the granted user can reopen original bytes after a restart while access remains valid. A new run must need fresh confirmation.
6. Restore the database and both private objects into a separate recovery target. Verify that missing or substituted context blocks the governed download. Recover the correct pair and compare the PDF hash again. Interrupt retention between object deletions, retry it and check both objects are gone. Reconcile staged and unreferenced objects against all durable references before any cleanup.

Disable the pilot if any isolation, idempotency, rendering or restoration check fails. Verify the standard summary and authorized historical downloads still work after disabling it.

## Verification

Run the following from the repository root with vendored contracts prepared and the pinned frontend and controller dependencies installed. HTTP tests use local mock services. Browser tests use synthetic fixtures.

```sh
cargo test --locked -p lumiere-policy-core
cargo test --locked --manifest-path spacetimedb/Cargo.toml --lib
cargo test --locked -p ai-gateway --bin gateway
cargo test --locked -p api-server --lib
python3 scripts/tests/symbolic-paired.py
python3 scripts/erp_skill_catalog.py --check
node --test scripts/tests/symbolic-work-program.test.mjs
npm --prefix sandbox-controller test
WEBMCP_CHROMIUM=/usr/bin/chromium node --test sandbox-controller/test/webmcp/browser.test.mjs
cd frontend/web
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium pnpm exec playwright test --config playwright.reports-ui.config.ts --grep 'expense posting review|private monthly summary'
```

The paired test starts both HTTP routers on ephemeral loopback ports. It loses the first gateway ledger acknowledgement after the private receipt is saved. The second confirmation must return the original file with one source read and one render across both attempts. The identity, native ledger, source and PDF services in this test are synthetic.

Run these independent checks against disposable local services. Do not reuse the development WASM, bootstrap identity or local test credentials for a release.

* **Native operations.** Build a local WASM with `LUMIERE_ENABLE_DEV_REDUCERS=1`. Run `python3 scripts/tests/symbolic-native-smoke.py --cli "$STDB_CLI" --standalone "$STDB_STANDALONE" --wasm "$DEV_WASM"` with matching SpacetimeDB binaries. The test creates temporary identities and an in-memory server. It submits synthetic report metadata.
* **PDF output.** Start a local Chromium worker with Poppler available to the tests. Run `LUMIERE_TEST_PRIVATE_RENDERER_PORT="$WORKER_PORT" cargo test --locked -p api-server --lib confirmed_layout_private_chromium_pdf_preserves_evidence -- --ignored`. This checks text extracted from a real PDF.
* **PostgreSQL upgrade.** Set the project's PostgreSQL variables for a disposable local cluster and set `CONTRACTS_STAGING_DIR` to the freshly generated candidate. Run `C4_TEST_PG=1 cargo test --locked -p api-server --lib symbolic_staged_upgrade_preserves_work_and_private_receipts -- --ignored`. This exercises the pending SQL against the populated application catalog without reserving a migration number.
* **Reconstruction.** Follow the setup in `scripts/tests/test-symbolic-reconstruction.py` using an empty disposable module, a fresh bootstrap identity and the matching reconstruction manifest. The test verifies private table restoration separately from PDF and private-context object recovery.

The WebMCP trace used Chromium 159.0.8154.107 (earlier baseline: Chromium 154.0.8037.57). The default build lacked tool registration. The opt-in run used `--enable-blink-features=WebMCP`. The test serves a document with synthetic assets in memory, checks cancellation and permission denial, and makes no ERP requests. Actual Claude and ChatGPT client interoperability remains unverified.

## Related review and verification packages

- [Migration lineage reconciliation and release safety](../evidence/symbolic-expense-migration-reconciliation.md)
- [Independent verification evidence matrix](../evidence/symbolic-expense-verification.md)
- [Finance validation and PR coordination checklist](./symbolic-expense-finance-acceptance.md)
- [Remote MCP independent capability review and client interoperability](./symbolic-expense-mcp-review.md)
