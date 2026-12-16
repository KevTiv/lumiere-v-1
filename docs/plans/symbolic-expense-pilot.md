# Private monthly expense review

## Try the signed-in flow

Open **Reports → Owner reports** or use **Open private monthly expense summary** in Lumière chat. The local action navigates to the form. It carries no period, report identifier or query text. Choose the company, month and time zone in Reports, then select **View private summary**. The first example is fictional. A real preview requires a current interactive account with report and source access.

**Save and download private PDF** needs export permission and reads current records again. The saved version can differ from the preview. Downloading an existing report checks access and reopens its original bytes. Rerunning uses its saved period and layout with a fresh observation, links the new artifact to the original and keeps both.

The pilot supports one application-owned layout. Browser extensions with permission to inspect this page can see the displayed data. Use a separate extension-free browser profile when that would violate the organization's policy.

## Implementation and remaining gates

| Milestone | What this branch provides | Remaining work before wider release |
| --- | --- | --- |
| S2 | Two protected POST routes, a scoped browser form, source coverage, mandatory notices and a separate export action | Confirm the expense wording and exception semantics with Finance. Check a deployed tenant with real roles and the private renderer. |
| S3 | Additional checks on grant scope, client, role, privacy and placement revisions, revocation and endpoint verification | Connect the decision to authoritative stored client grants. Every external result class remains denied. |
| S4 | A shared v2 codec, immutable unbound drafts through the existing native reducer, v1 compatibility, a pending-receipt decision and hash checks | Reconcile the contract migration lineage, generate the proposal capability, persist grants and pending receipts atomically with audit, and link run, version, observation and report. Verify populated upgrades and reconstruction. |
| S5 | A pinned, provider-free governed graph with single-use confirmation, replay protection and a test Reports owner | Supply the durable authorized Reports owner and reviewed capability binding. Production dispatch remains disabled. |
| S6 | Private render, scoped history, original-byte download, explicit rerun and protected lineage for the fixed layout | Validate production storage, retention and orphan reconciliation. Reusable custom layouts depend on the durable S4 and S5 bindings. |
| S7 | Unmounted Streamable HTTP adapter, protected resource metadata, one public tool, intake checks and synthetic OAuth clients | Complete external-client review, configure the issuer, validate real audience-bound tokens, supply the native receipt owner and test registered clients independently. |
| S8 | A local chat action and a separate, isolated WebMCP test document | Validate the reconciled chat planner stack and actual browser clients before integrating an external proposal inbox. |
| S9 | Seven shared Rust and QuickJS vectors covering signs, exclusions, evidence limits and unsafe intermediate totals | Verify the released hosted VM profile, network and credential isolation, teardown, recovery, cost settlement and tenant separation. |
| S10 | Private synthetic variance and product comparison tests. Repeated external disclosure requests are denied. | Define and review each recipient-specific release, including cross-client accounting and suppression. No external summary or raw export is enabled. |

The MCP client can submit a request ID and a layout drawn from the [public schema](../../api-server/src/reports/symbolic/mcp/public-tool-v1.json). The only successful reply is “Request received. Open Reports in Lumière.” The adapter returns it only after the owner confirms the write or an identical replay. The synthetic transaction in tests is the only connected owner. There is no deployed connector or external read path in this branch.

## Storage and recovery

The native provenance table is public. Symbolic entries use the existing protected report key and the renderer version `private_expense_review_v1`. Standard registration fields such as organization, company, creator, generation time, PDF hash and document ID remain in that table. The symbolic parameters contain the unbound design, its digest and a salted private-context digest. The public watermark contains an empty source row list.

The protected object store holds the PDF and a sibling `.pdf.private.json` object with a fresh private nonce, period, time zone, scope, observation time and optional full-width parent ID. The digest binds that context into the actor-scoped object key. The server verifies the private context before a rerun. Missing or inconsistent context fails closed. Retention cleanup removes both objects. Registration failures can leave unreferenced objects. Reconcile against persisted references before deletion. A revocation after saving prevents delivery and can leave an existing saved record.

Keep both objects together during recovery. When rolling back, disable new authoring and runs first. Keep a version-aware reader for existing symbolic artifacts. An older reader cannot verify these object keys.

## Verification

Run the following from the repository root with vendored contracts prepared and the pinned frontend and controller dependencies installed. HTTP tests use local mock services. Browser tests use synthetic fixtures.

```sh
cargo test --locked -p lumiere-policy-core
cargo test --locked --manifest-path spacetimedb/Cargo.toml --lib
cargo test --locked -p ai-gateway --bin gateway
cargo test --locked -p api-server --lib
node --test scripts/tests/symbolic-work-program.test.mjs
npm --prefix sandbox-controller test
WEBMCP_CHROMIUM=/usr/bin/chromium node --test sandbox-controller/test/webmcp/browser.test.mjs
cd frontend/web
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium pnpm exec playwright test --config playwright.reports-ui.config.ts --grep 'expense posting review|private monthly summary'
```

The WebMCP trace used Chromium 154.0.8037.57. The default build lacked tool registration. The opt-in run used `--enable-blink-features=WebMCP`. The test serves a document with synthetic assets in memory, checks cancellation and permission denial, and makes no ERP requests. Actual Claude and ChatGPT client interoperability remains unverified.
