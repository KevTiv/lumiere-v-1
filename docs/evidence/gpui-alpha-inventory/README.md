# Finance Alpha web inventory for GPUI

**6 December 2026 · Served web revision `42913d3` (#507) · Contract 0.3.188.** The register covers all 19 Finance Alpha discovery surfaces, identity and the shared shell, plus Messages and Workflows as legitimate linked destinations. It contains 692 entries to check for desktop parity. The release source and executed tests establish the planning baseline. During qualification, tenant evidence may split a journey or uncover additional runtime actions. [Action register](web-alpha-register.csv) · [Release manifest](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/release-compatibility-manifest.json)

## What the served app showed

Railway lists the production web on port 3000 and the public gateway on port 8000. The successful production web deployment uses image digest `sha256:6fc97160e0d64ed9a4e42a94ffd32fcb2a3ddf9a1fdc6406bbc5ac069ad8ed03`, matched to #507. Use the gateway for the walkthrough. Railway also lists a separate Umunopfu environment with the domain `api-gateway-alpha.up.railway.app`. The reference image and the observations here belong to the production deployment. [Production gateway](https://api-gateway-production-d680.up.railway.app/sign-in) · [Production web service](https://web-production-f02fe.up.railway.app/) · [Railway project](https://railway.com/project/cc695d4b-030c-43e3-bbd6-a41095b09257)

| Anonymous observation | Evidence |
|---|---|
| Sign-in returns HTTP 200. At 1440 × 900 the page shows “Continue with email”, email-code guidance and invitation-only access. The logo was missing in the capture; a separate anonymous request to the light-logo asset returned 307. | [Served sign-in capture](sign-in.png) |
| The no-token invitation, forgot-password and reset-password pages return 200. They offer sign-in or recovery controls. | Register rows with kind `public GET`. |
| Sign-up, onboarding, the 18 module entry URLs, Messages and Workflows each return 307 to sign-in. Every redirect carries the original path in `callbackUrl`. The nineteenth profile surface, Assistant, is a shell panel. | 22 protected GETs. No request submitted a form or changed business data. |

**Test access.** GitHub's alpha acceptance manifest names organization **4097** and company **4098** and describes harness access for that company. The first-org persona fixture separately names **Lumiere Demo Corp / Lumiere Technologies Inc.** and seven roles. Its documented sign-in proof used a dedicated, reseeded test stack. The manifest supplies tenant IDs and the fixture supplies test cases. The automated checks used local fixtures. Deployed grants in company 4098 remain tenant-specific. [Acceptance manifest](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/infra/railway/pilots/alpha-acceptance-company.json) · [Fixture definitions](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/frontend/web/fixtures/first-org-fixture.v1.json) · [Fixture runtime evidence and limits](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/docs/plan/erp-cov02c-first-org-fixture-runtime-status.md)

## Reading the register

| Rows | Basis and interpretation |
|---:|---|
| 26 | Anonymous requests to the served gateway. These establish the entry behavior for a signed-out user. |
| 35 | Concrete route templates for the 18 module pages, linked destinations and nested pages. Substitute a real authorized record ID when running a detail case. |
| 190 | Workspace/tab pairs from module configurations, business and accounting navigation, and inventory projections. A declared tab may be filtered at runtime. |
| 79 | Actions bound to those tab configurations. The scope column identifies an explicit resource/action gate where the declaration supplies one. A submitted operation still needs server authorization. |
| 282 | Named cases from selected release test suites. Titles and links preserve expected behavior, including stale records, denial, interrupted requests and exact-effect checks. Parameterized titles represent a test family. Some cases inspect APIs or use synthetic components; authenticated results require their own evidence. |
| 38 | Additional journeys covering Settings, Assistant, Approvals, the shell, scoped navigation, offline expense capture and pack behavior. |
| 19 | Import targets offered by the Finance profile. Executability depends on destination support, evidence, approval and permission. |
| 13 | Fixture persona checks spanning seven sign-ins and six role-administration denials. |
| 10 | Farm event types for an enabled company, including feed coverage, internal transfer, live sale and processing. |

Each row includes its entry point or fixture, action, walkthrough persona, scope, expected evidence, recovery or negative check, evidence level and a line link pinned to the deployed commit. Persona labels assign a tester; actual grants must be read from the served session. For an existing test case, the named fixture and its assertions identify the authoritative setup, act and readback. Counts measure inventory entries and deliberately include distinct checks of the same feature. [Profile](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/frontend/packages/ui/src/lib/workspace-profile.ts) · [Admission rules](https://github.com/KevTiv/lumiere-v-1/blob/42913d3/frontend/packages/ui/src/lib/product-surface-catalog.ts)

## Paired-client comparisons for release qualification

| Persona and company setup | Entry and action | Positive, negative and recovery evidence to capture |
|---|---|---|
| Administrator, then limited reader | Settings → users, roles, forms and imports. Open a saved import by ID. | Compare discoverability, direct-link result and allowed fields. Verify admin-only controls and the restricted user's denial. Reopen the job after leaving Settings. |
| Finance operator and restricted reader | Accounting → journal entries, move lines, invoice detail → payment; Reports → period output. | Record scoped totals, currency, document ID, payment and report source. Verify a closed-period denial and uncertain-submit recovery on a disposable authorized fixture. |
| Sales/CRM and purchasing operators | Lead → quotation → order → invoice; PO → partial receipt → bill. | Record the source and destination IDs at every handoff. Compare quantities, return path and outcome after refresh. A user without destination access must see the correct refusal. |
| Expense submitter and separate approver | Expense with receipt → allocation → submit → Approvals → source record. | Verify selected company, request ID, attached version, acting principal, rejection reason and exact decision. Reopen after interruption and check for a single effect. |
| Warehouse operator | Products → catalog finding; Warehouse → cycle count; Inventory → transfer. | Verify product, unit, location and scoped quantities across the three entry points. Check stale count, denied optional location data, and interruption after submission. |
| Assigned user with Documents and Assistant enabled | Upload or select an authorized version; follow a citation or prefilled action; reopen saved import task. | Preserve source version and permissions. Revoke access on an authorized fixture and re-read. For import handoff, check that only eligible same-org recipients are available. |
| Assigned user with work or event | Overview → task or calendar entry → owner workflow or Messages. | Capture exact identity, date and timezone. Inspect restoration of filters/selection, unsaved reply and delegated or revoked access. |
| Subscription or fleet operator | Subscription → billing/renewal → invoice; vehicle → service/inspection → financial link. | Verify amounts, dates and tenant ownership. Repeat after re-entry; a missing dependency should identify which action remains available. |
| Pack-enabled and pack-disabled companies | Farm Batches → dated event → metrics/history, plus saved import. | Compare as-of headcount and linked evidence after reopen. Check both direct URL and navigation in the disabled company. |
| Each role with at least two permitted scopes where available | Shell → company switch, command palette, personal layout, export, reconnect. | Verify focus, locale, stale caches, field masking and scoped recents. Capture screenshots at the same window size and OS scale. |

## Source and test assertions

**Milestone 1 is complete for desktop planning against #507 under the agreed source-and-test standard.** The 692 entries are the frozen baseline for this revision. A row’s original evidence level identifies where it came from. Passing model or fixture tests establish only the behaviors their assertions exercise.

| Check on release source | Result |
|---|---|
| Register integrity | Verified all 692 unique IDs and source anchors, all 282 named test references, exact equality with the 19 declared profile surfaces, 35 scoped module routes, 19 import targets, and expected sign-in/denial persona sets. |
| Release and test data | The vendored contract verifier passed for all three consumers at 0.3.188. The seed-manifest checks passed for seven fixture personas and 22 module health entries. |
| Navigation, admission, export and workspace controls | 49 Vitest checks passed across four suites. Default Finance navigation lists 17 entries; Farm Batches discovery depends on the active company, and Assistant is a panel. First-org admission, deep-link support, and field/column export policy have distinct tests. |
| Role, company and import recovery components | 33 Vitest checks passed across five suites. These exercise RBAC defaults and resolution, approval scope, import proposal recovery and verified receipts after a lost response. |
| Domain and navigation models | 246 Node tests passed across 29 files. Coverage includes ledger sources, payment allocation attempts, expense checkpoints, record-return links, gated creates, explicit report scope, and models for the other alpha surfaces. |
| Company scope, local outbox and guided import recovery | 24 Node tests passed across four files. Coverage includes policy expiry, administrator company restrictions, isolated draft state and recovery. |
| Browser workflows on release components with synthetic data | All 20 Chromium cases passed, spanning register cases WEB-0616 through WEB-0629, including parameterized widths and modules. Verified company switches, filters, keyboard disclosure, error/empty states, draft retention and Fleet-to-Accounting return navigation. |

**Reproduction.** Use a clean checkout of `42913d3f075de06cff8c3348b28e1e77a5225ee3` and install the frontend dependencies from the frozen lock with pnpm 10.31.0. The evidence run used Node 24.19.0. The inventory verifier can live in a different checkout from the release being checked. [Register verifier](verify-register.py)

```bash
python3 /path/to/verify-register.py /path/to/release-checkout

# From release root
python3 scripts/validate-cov02-seed-inventory.py
node frontend/scripts/verify-vendored-contracts.mjs
node frontend/web/scripts/seed-test-user.mjs --check-manifest

# From frontend/packages/ui (Bash)
node_modules/.bin/vitest run --maxWorkers=2 src/lib/{workspace-profile,product-surface-catalog,workspace-navigation,entity-table-export}.test.ts
node_modules/.bin/vitest run --maxWorkers=2 src/ai-chat/{import-execution-recovery,import-proposal-recovery}.test.tsx src/lib/{approval-company-scope,rbac-context}.test.tsx src/lib/rbac-defaults.test.ts

# From frontend/web (Bash)
node --import tsx --test --test-concurrency=2 lib/{assistant-native-actions,business-workspace-navigation,module-tab-navigation,module-create-permissions,farm-operations-access,expense-capture-outbox,import-task-navigation,document-selection-actions,record-navigation}.test.ts 'app/(modules)/'{accounting/ledger-source-links,accounting/payment-allocation-attempt,approvals/approval-inbox-view,calendar/calendar-event,crm/crm-workflow,documents/document-record,expenses/expense-capture-sync,farm-batches/farm-batch-model,fleet/fleet-actions,inventory/product-create,inventory/warehouse-workspace,inventory/transfer-record,overview/activation-checklist,purchasing/purchasing-action-gates,reports/statement-drilldown,sales/sale-order-next-step,subscriptions/subscription-workflow,tasks/task-board-items,messages/message-record}.test.ts components/work-board/work-board-permissions.test.ts
node --import tsx --test --test-concurrency=2 lib/{guided-import-recovery,session-company-scope,ai-workspace-scope,local-outbox}.test.ts
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium node_modules/.bin/playwright test --config playwright.product-fleet-warehouse.config.ts --reporter=list
```

The Chromium suite produced desktop-width references from synthetic company data. [Product catalog](products-fixture-1440.png) · [Warehouse](warehouse-fixture-1440.png) · [Fleet](fleet-fixture-1440.png)

## Remaining release evidence

Actual grants, field masking and pack state for a particular customer still require tenant evidence during release qualification. Native GPUI results will come from the paired-client suite. Keep post-#507 changes in the candidate ledger until their web image is deployed; record any changed entry or behavior against its release revision. [PR #508 onward and release policy](../../plans/gpui-desktop-alpha-parity.md#changes-after-the-reference-build)
