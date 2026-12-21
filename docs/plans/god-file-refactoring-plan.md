# God-File Audit & Refactoring Plan — `lumiere-v-1`

> **Snapshot:** Rebased onto `origin/main` at `d78988e6e` (post-#591 WhatsApp/calendar, #594 symbolic expense continuation / `lumiere-contracts v0.3.205`, and #597 `chore/remediate-main-audit`). Baseline size/churn metrics below were measured at `ab9406148` + #597 Wave 1 deletions; generated files (`*generated*`, `bindings/`), lockfiles, `node_modules/`, `target/`, and `vendor/` are excluded.
>
> **Status:** **Phase 0** (root + area READMEs, `docs/README.md`, and file-size ratchet) and **Phase 1** (extracting inline Rust `#[cfg(test)]` modules) are **in progress / implemented in PR `refactor/readme-ratchet-and-rust-test-splits`**.

## 1. Executive Summary

| Metric | Count |
| --- | ---: |
| Non-generated code files (`.rs`, `.ts`, `.tsx`, `.js`, `.mjs`, `.py`, `.sh`, `.sql`) | **5,179** |
| Total lines of code | **1,417,418** |
| Production files **≥ 2,000 lines** | **48** |
| Production files **≥ 1,500 lines** | **104** |
| Production files **≥ 1,000 lines** | **218** |
| Production files **≥ 500 lines** | **584** |
| Existing `README*` files *(pre-Phase 0)* | **22** *(no root `README.md`)* |

### Key Finding: Two Different Kinds of "God File"
1. **Test-inflated Rust files (fast, zero-risk wins):** Several of the largest Rust files in `crates/stdb-auth`, `ai-gateway`, and `api-server` are **30–62% inline `#[cfg(test)] mod tests`**. Moving those tests into sibling `foo/tests.rs` or `foo_tests.rs` files immediately halves their cognitive load with zero behavior change.
2. **True multi-responsibility monoliths (need seam-based splits):**
   - `frontend/web/app/(modules)/*/*-client.tsx` — **`accounting-client.tsx` is 6,702 lines with 43 `useState`, 123 `useMemo`, and 47 `useCallback` hooks.** These are also the **#1 and #2 merge-conflict hotspots** in the repo.
   - `spacetimedb/src/**` — **0% inline tests**; pure production monoliths combining tables, input params, loaders, domain helpers, and reducers in one file (`seed.rs` 11,326 lines, `journal_entries.rs` 6,036, `stock.rs` 4,196, `purchase_orders.rs` 3,617).
   - `ai-gateway/src/orchestrator/**` — `governed_program.rs` (4,225 pure prod lines, 132 functions), `spend_admission.rs` (2,587 pure prod), `graduation.rs` (2,553 pure prod), `rag.rs` (2,306 pure prod, 100 functions).
   - **Flat/duplicate sprawl amplifying navigation cost:** `docs/plan/` (177 files) + `docs/plans/` (175 files), `scripts/` (147 flat top-level files), `en.json` (22,314 lines / 929 KB), and *(pre-Phase 0)* no root `README.md`.

---

## 2. Size Breakdown by Area

| Area | Files | Lines | ≥ 500 | ≥ 1,000 |
| --- | ---: | ---: | ---: | ---: |
| `spacetimedb` | 552 | 390,707 | 268 | 115 |
| `frontend/web` | 1,922 | 337,920 | 123 | 35 |
| `frontend/packages/ui` | 912 | 178,564 | 71 | 18 |
| `api-server` | 478 | 170,409 | 119 | 25 |
| `ai-gateway` | 181 | 115,050 | 75 | 36 |
| `frontend/packages/query-hooks` | 338 | 65,507 | 28 | 12 |
| `scripts` | 230 | 47,882 | 22 | 2 |
| `lumiere-codegen` | 54 | 31,784 | 12 | 6 |
| `frontend/packages/stdb` | 175 | 24,323 | 7 | 3 |
| `frontend/packages/erp-shared` | 95 | 16,526 | 5 | 1 |
| `crates/stdb-auth` | 5 | 4,979 | 2 | 1 |
| `crates/policy-core` | 17 | 3,748 | 1 | 0 |
| `crates/stdb-client` | 7 | 2,794 | 2 | 1 |

---

## 3. Top Churn-Weighted Hotspots (Last 500 Commits × Lines)

*Prioritize by `churn × size` — these are the files most likely to cause merge conflicts, hidden bugs, and slow PR reviews.*

| # | Score | Commits | Lines | File |
| ---: | ---: | ---: | ---: | --- |
| 1 | 73,722 | 11 | 6,702 | `frontend/web/app/(modules)/accounting/accounting-client.tsx` |
| 2 | 65,576 | 14 | 4,684 | `frontend/web/app/(modules)/inventory/inventory-client.tsx` |
| 3 | 54,825 | 15 | 3,655 | `crates/stdb-auth/src/field_policy.rs` *(62% inline tests)* |
| 4 | 38,324 | 22 | 1,742 | `frontend/packages/ui/src/entity-views/entity-table.tsx` |
| 5 | 38,302 | 22 | 1,741 | `frontend/web/app/(modules)/modules-shell.tsx` |
| 6 | 34,391 | 17 | 2,023 | `api-server/src/cold_tier/migrate.rs` *(27% inline tests)* |
| 7 | 34,111 | 11 | 3,101 | `frontend/web/app/(modules)/sales/sales-client.tsx` |
| 8 | 33,978 | 3 | 11,326 | `spacetimedb/src/seed.rs` |
| 9 | 30,180 | 5 | 6,036 | `spacetimedb/src/accounting/journal_entries.rs` |
| 10 | 28,861 | 7 | 4,123 | `ai-gateway/src/routes/rag.rs` *(44% inline tests)* |
| 11 | 28,210 | 14 | 2,015 | `frontend/packages/ui/src/ai-chat/ai-chat-panel.tsx` |
| 12 | 27,090 | 15 | 1,806 | `frontend/web/lib/guided-import-wizard.tsx` |
| 13 | 26,728 | 13 | 2,056 | `frontend/web/app/(modules)/hr/hr-client.tsx` |
| 14 | 26,012 | 14 | 1,858 | `frontend/web/app/(modules)/reports/reports-client.tsx` |
| 15 | 25,821 | 9 | 2,869 | `frontend/web/app/(modules)/crm/crm-client.tsx` |
| 16 | 25,048 | 8 | 3,131 | `frontend/web/app/(modules)/purchasing/purchasing-client.tsx` |
| 17 | 24,348 | 12 | 2,029 | `frontend/web/app/(modules)/projects/projects-client.tsx` |
| 18 | 15,320 | 8 | 1,915 | `scripts/import-task-prepare.py` |
| 19 | 14,796 | 12 | 1,233 | `frontend/web/app/(modules)/sales/orders/[id]/order-page-client.tsx` |
| 20 | 14,538 | 6 | 2,423 | `api-server/src/routes/import.rs` *(29% inline tests)* |

---

## 4. Detailed Inventory by Layer

### 4A. Rust God Files: Production vs. Inline `#[cfg(test)]`

| File | Total | Prod | Tests | % Test |
| --- | ---: | ---: | ---: | ---: |
| `crates/stdb-auth/src/field_policy.rs` | 3,655 | 1,365 | 2,290 | **62%** |
| `ai-gateway/src/providers/llm.rs` | 2,626 | 1,344 | 1,282 | **48%** |
| `ai-gateway/src/orchestrator/answer_gate.rs` | 2,524 | 1,372 | 1,152 | **45%** |
| `ai-gateway/src/routes/rag.rs` | 4,123 | 2,306 | 1,817 | **44%** |
| `ai-gateway/src/orchestrator/evidence_inspector.rs` | 3,075 | 1,796 | 1,279 | **41%** |
| `ai-gateway/src/harness/certification.rs` | 2,187 | 1,424 | 763 | **34%** |
| `api-server/src/commands.rs` | 1,976 | 1,331 | 645 | **32%** |
| `api-server/src/routes/import.rs` | 2,423 | 1,701 | 722 | **29%** |
| `api-server/src/cold_tier/migrate.rs` | 2,023 | 1,471 | 552 | **27%** |
| `api-server/src/evidence_ingestion.rs` | 1,548 | 1,169 | 379 | **24%** |
| `api-server/src/routes/accounting.rs` | 1,840 | 1,471 | 369 | **20%** |
| `spacetimedb/src/seed.rs` | 11,326 | 11,326 | 0 | 0% |
| `spacetimedb/src/accounting/journal_entries.rs` | 6,036 | 6,036 | 0 | 0% |
| `ai-gateway/src/orchestrator/governed_program.rs` | 4,225 | 4,225 | 0 | 0% |
| `spacetimedb/src/inventory/stock.rs` | 4,196 | 4,196 | 0 | 0% |
| `spacetimedb/src/data_ops/accounting_imports.rs` | 3,788 | 3,258 | 530 | 13% |
| `spacetimedb/src/purchasing/purchase_orders.rs` | 3,617 | 3,617 | 0 | 0% |
| `spacetimedb/src/proposals/proposals.rs` | 3,492 | 3,492 | 0 | 0% |
| `spacetimedb/src/manufacturing/manufacturing_orders.rs` | 3,014 | 3,014 | 0 | 0% |
| `spacetimedb/src/accounting/bank_reconciliation.rs` | 2,865 | 2,865 | 0 | 0% |
| `spacetimedb/src/ai/skill_registry.rs` | 2,699 | 2,517 | 182 | 6% |
| `spacetimedb/src/expenses/expenses.rs` | 2,648 | 2,648 | 0 | 0% |
| `ai-gateway/src/orchestrator/spend_admission.rs` | 2,587 | 2,587 | 0 | 0% |
| `ai-gateway/src/orchestrator/graduation.rs` | 3,111 | 2,553 | 558 | 17% |
| `spacetimedb/src/sales/sales_core.rs` | 2,487 | 2,487 | 0 | 0% |
| `spacetimedb/src/forms/mod.rs` | 2,482 | 2,482 | 0 | 0% |
| `spacetimedb/src/accounting/payment_management.rs` | 2,389 | 2,389 | 0 | 0% |
| `spacetimedb/src/core/permissions.rs` | 2,164 | 2,164 | 0 | 0% |
| `api-server/src/document_blobs.rs` | 2,105 | 1,818 | 287 | 13% |

### 4B. Frontend Module Client Monoliths (`*-client.tsx`)

| File | Lines | `useState` | `useEffect` | `useMemo` | `useCallback` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting/accounting-client.tsx` | **6,702** | **43** | 5 | **123** | **47** |
| `inventory/inventory-client.tsx` | **4,684** | 25 | 6 | 82 | 9 |
| `purchasing/purchasing-client.tsx` | **3,131** | 13 | 3 | 60 | 4 |
| `sales/sales-client.tsx` | **3,101** | 16 | 3 | 62 | 5 |
| `crm/crm-client.tsx` | **2,869** | 8 | 2 | 42 | 24 |
| `hr/hr-client.tsx` | **2,056** | 6 | 3 | 33 | 10 |
| `projects/projects-client.tsx` | **2,029** | 6 | 5 | 44 | 6 |
| `documents/documents-client.tsx` | **1,959** | 16 | 10 | 23 | 0 |
| `reports/reports-client.tsx` | **1,858** | **27** | 6 | 44 | 3 |
| `expenses/expenses-client.tsx` | **1,307** | 9 | 2 | 21 | 5 |
| `subscriptions/subscriptions-client.tsx` | **1,179** | 6 | 3 | 28 | 0 |

### 4C. Other Notable Monoliths
- **UI library:** `accounting-form-configs.ts` (3,650), `inventory-form-configs.ts` (2,057), `ai-chat-panel.tsx` (2,015), `document-template-designer.tsx` (1,967), `entity-table.tsx` (1,742), `proposal-workspace.tsx` (1,672), `sales-form-configs.ts` (1,521).
- **Query hooks:** `purchasing.ts` (1,827), `subscriptions.ts` (1,730), `assistant-actions.ts` (1,489), `crm.ts` (1,426), `inventory/stock-operations.ts` (1,403), `auth.ts` (1,348), `sales.ts` (1,301).
- **Shared/config:** `module-dashboard-configs.ts` (3,649), `reducer-names.ts` (2,506), `accounting-create-params.ts` (2,430).
- **i18n JSON:** `en.json` (22,314 lines / 929 KB), `fr.json` (7,638), `rw.json` (7,039), `sw.json` (6,745).
- **Test files:** `spacetimedb/tests/inventory/tests/gap_fixes_test.rs` (5,940), `frontend/web/tests/e2e/helpers-legacy.ts` (3,423), `spacetimedb/tests/accounting/payments_test.rs` (3,378), `spacetimedb/tests/platform/platform_smoke.rs` (3,314).

### 4D. Directory & Navigation Sprawl
- **Missing READMEs *(addressed in Phase 0)*:** Root `README.md` and area READMEs in `spacetimedb/`, `api-server/`, `ai-gateway/`, `crates/`, `lumiere-codegen/`, `frontend/`, `scripts/`, and `docs/`.
- **Duplicate plan directories:** `docs/plan/` (177 files) vs. `docs/plans/` (175 files) — indexed in [`docs/README.md`](../README.md); consolidation into `docs/plans/archive/` scheduled in Phase 4.
- **Flat `scripts/` folder:** 147 top-level files (mix of codegen, CI ratchets, DB ops, import prep, release helpers, one-off audits).
- **Flat `api-server/src/` folder:** ~45 top-level `.rs` files including 12 `document_*.rs` files and 4 `*_worker.rs` files sitting alongside `main.rs`/`lib.rs`.

---

## 5. Phased Refactoring Plan

### Golden Rules (Non-Negotiable)
1. **Pure structural PRs — zero behavior changes mixed in.** Every split PR must keep identical public exports (`pub use ...` / `export * from ...`) and identical SpacetimeDB schema hash (never rename `#[spacetimedb::table]`, `#[spacetimedb::reducer]`, or `SpacetimeType` — moving them between submodules with `pub use` preserves `mod` exports, and verify with `make check-contracts-source-drift` / `schema_hash`).
2. **Coordinate around active contract PRs** (#594 merged in `v0.3.205`; confirm remaining contract PRs like #598 before touching `spacetimedb/src/` or `lumiere-codegen/`).
3. **Target file-size ceilings (enforced via ratchet, not flag day):**
   - Production source files (`.rs`, `.ts`, `.tsx`): **≤ 600 lines** target, **≤ 800 lines** soft cap for new files.
   - Pure config/data files (`*-form-configs.ts`, `seed/*.rs`): **≤ 800 lines** per domain slice.
   - Zero inline `#[cfg(test)] mod tests` blocks > 150 lines in new or touched Rust files (put in `foo/tests.rs` or `foo_tests.rs`).

---

### Phase 0 — Navigation, READMEs & Guardrail Ratchet *(implemented in this PR — zero runtime risk)*
- [x] Add root [`README.md`](../../README.md) pointing to every service, crate, package, contract workflow, local dev command, and key doc.
- [x] Add concise (≤ 80-line) `README.md` files in [`spacetimedb/`](../../spacetimedb/README.md), [`api-server/`](../../api-server/README.md), [`ai-gateway/`](../../ai-gateway/README.md), [`crates/`](../../crates/README.md), [`lumiere-codegen/`](../../lumiere-codegen/README.md), [`frontend/`](../../frontend/README.md), [`scripts/`](../../scripts/README.md), and [`docs/`](../README.md).
- [x] Add [`docs/README.md`](../README.md) indexing canonical docs (`ARCHITECTURE.md`, `ENVIRONMENT.md`, `SECURITY.md`, `PRODUCTION_DEPLOY.md`, `DOCKER_DEVELOPMENT.md`, `PILOT_RUNBOOK.md`) and distinguishing `docs/plans/` vs. legacy `docs/plan/`.
- [x] Wire the **file-size ratchet script** ([`scripts/check-file-size-ratchet.py`](../../scripts/check-file-size-ratchet.py) + `scripts/file-size-baseline.json`) into [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml):
  - Fails if any **new** non-generated file exceeds 800 lines.
  - Fails if any **existing** baselined file grows by > 25 lines above its baseline (and suggests lowering the baseline whenever you shrink one).
  - *Stops new god-file growth immediately while Phases 1–4 drain the backlog.*

---

### Phase 1 — Extract Inline Rust `#[cfg(test)]` Modules *(implemented in this PR — zero runtime risk, removes >10,000 lines from prod files)*
Extract inline `#[cfg(test)] mod tests` blocks into sibling `foo_tests.rs` files via `#[cfg(test)] #[path = "foo_tests.rs"] mod tests;` (matching the existing `api-server/src/document_blob_route_tests.rs` pattern):

1. [x] `crates/stdb-auth/src/field_policy.rs` (3,655 → **1,365 prod**, −2,290 lines; #3 repo hotspot)
2. [x] `ai-gateway/src/routes/rag.rs` (4,123 → 2,306 prod, −1,817)
3. [x] `ai-gateway/src/providers/llm.rs` (2,626 → 1,344 prod, −1,282)
4. [x] `ai-gateway/src/orchestrator/evidence_inspector.rs` (3,075 → 1,796 prod, −1,279)
5. [x] `ai-gateway/src/orchestrator/answer_gate.rs` (2,524 → 1,372 prod, −1,152)
6. [x] `ai-gateway/src/harness/certification.rs` (2,187 → 1,424 prod, −763)
7. [x] `ai-gateway/src/orchestrator/graduation.rs` (3,111 → 2,553 prod, −558)
8. [x] `api-server/src/routes/import.rs` (2,423 → 1,701 prod, −722)
9. [x] `api-server/src/commands.rs` (1,976 → 1,331 prod, −645)
10. [x] `api-server/src/cold_tier/migrate.rs` (2,023 → 1,471 prod, −552)
11. [x] `api-server/src/routes/accounting.rs` (1,840 → 1,471 prod, −369) + `api-server/src/evidence_ingestion.rs` (1,548 → 1,169 prod, −379)

---

### Phase 2 — Split the Highest-Churn Frontend Module Clients *(1–2 weeks, 1 PR per module)*
Establish one uniform convention for every `frontend/web/app/(modules)/<mod>/`:
```text
<mod>/
  page.tsx                  # server entry
  <mod>-client.tsx          # thin shell (~150–300 lines): tab routing + layout + ModuleView
  hooks/
    use-<mod>-data.ts       # query hooks & derived rows
    use-<mod>-mutations.ts  # mutation handlers + toast feedback
  tabs/                     # one component per tab/panel (≤ 400 lines each)
  dialogs/                  # modals/drawers (≤ 400 lines each)
  lib/                      # pure formatting/filter/mapper helpers (unit-testable!)
```
Order by `churn × size`:
1. **`accounting-client.tsx`** (6,702 lines) — follow its existing `// ──` seams: `hooks/use-accounting-data.ts`, `hooks/use-accounting-mutations.ts`, `tabs/{invoices,bills,accounts,ledger,taxes,budgets,reconciliation}-tab.tsx`, `lib/tax-actions.ts`.
2. **`inventory-client.tsx`** (4,684 lines) — split by tab (stock, pickings, moves, warehouses, lots/serials, replenishment, cycle counts).
3. **`modules-shell.tsx`** (1,741 lines, **22 commits**) & **`entity-table.tsx`** (1,742 lines, **22 commits**) — highest commit frequency in the entire repo.
4. **`sales-client.tsx`** (3,101), **`purchasing-client.tsx`** (3,131), **`crm-client.tsx`** (2,869).
5. **`ai-chat-panel.tsx`** (2,015, 14 commits) & **`guided-import-wizard.tsx`** (1,806, 15 commits).
6. **`hr-client.tsx`** (2,056), **`projects-client.tsx`** (2,029), **`reports-client.tsx`** (1,858), **`documents-client.tsx`** (1,959).

*(Side win: split `accounting-form-configs.ts` (3,650), `inventory-form-configs.ts` (2,057), and `module-dashboard-configs.ts` (3,649) into `accounting-form-configs/{invoices,payments,taxes,accounts,budgets,index}.ts` with re-export barrels so imports don't break.)*

---

### Phase 3 — Split SpacetimeDB & `ai-gateway` & `api-server` Production Monoliths *(2–3 weeks)*

> **SpacetimeDB schema safety:** Keep every `#[spacetimedb::table]`, `#[spacetimedb::reducer]`, and `SpacetimeType` name/signature identical and re-export from `mod.rs`. Confirm `verify-contract-ir.py --expect-schema-hash-from ...` stays identical after each split.

#### 3A. `spacetimedb/src/` (follow existing `hr/leaves/` & `workflow/designer/` submodule pattern)
Standard layout per module directory:
- `tables.rs` (table structs + `SpacetimeType`s)
- `params.rs` (`*Params` input structs)
- `helpers.rs` / `loaders.rs` (validation, scoping, relation loaders)
- `<feature>.rs` (1 cohesive reducer group per file, ≤ 500 lines)
- `mod.rs` (wiring + `pub use`)

Priority order:
1. `accounting/journal_entries.rs` (6,036) → `journal_entries/{tables,params,posting,entries,billing,reversals,mod}.rs`
2. `inventory/stock.rs` (4,196) → `stock/{tables,params,loaders,quants,moves,pickings,mod}.rs`
3. `purchasing/purchase_orders.rs` (3,617) → `purchase_orders/{tables,params,orders,lines,requisitions,receipts,mod}.rs`
4. `proposals/proposals.rs` (3,492) → split into `tables`, `params`, `lifecycle`, `versions`, `integrations`, `presence`.
5. `data_ops/accounting_imports.rs` (3,258 prod) → one file per CSV importer (accounts, journals, moves, lines, taxes, partners) + shared CSV row helpers.
6. `manufacturing/manufacturing_orders.rs` (3,014), `accounting/bank_reconciliation.rs` (2,865), `expenses/expenses.rs` (2,648), `sales/sales_core.rs` (2,487), `forms/mod.rs` (2,482), `accounting/payment_management.rs` (2,389), `core/permissions.rs` (2,164).
7. `seed.rs` (11,326) → `seed/{mod,core,accounting,inventory,sales,purchasing,crm,hr,projects,manufacturing,workflow,ai}.rs` (already separated by `// ──` domain headers).

#### 3B. `ai-gateway/src/` (pure prod after Phase 1 test extraction)
1. `orchestrator/governed_program.rs` (4,225 prod, 132 fns) → `governed_program/{types,compiler,runtime,answer_gate,persistence,mod}.rs`
2. `orchestrator/spend_admission.rs` (2,587 prod) → `spend_admission/{policy,ledger,reservation,mod}.rs`
3. `orchestrator/graduation.rs` (2,553 prod) → split criteria, evaluation, promotion.
4. `routes/rag.rs` (2,306 prod) → `rag/{handler,request,release_pipeline,repair,mod}.rs`
5. `orchestrator/run.rs` (1,814 prod), `orchestrator/evidence_inspector.rs` (1,796 prod), `providers/llm.rs` (1,344 prod).

#### 3C. `api-server/src/` (pure prod after Phase 1)
1. Group the 12 loose `document_*.rs` files under `api-server/src/documents/` (`blobs`, `access`, `inspection`, `policy`, `store`, `archive`, `publications`, `reviewers`, `pdf_preview`, `git_export`, `upload_receipts`, `migration`).
2. Group the 4 loose `*_worker.rs` files under `api-server/src/workers/` (or keep alongside `workflow_worker/`).
3. Split `routes/import.rs` (1,701 prod), `routes/accounting.rs` (1,471 prod), `commands.rs` (1,331 prod), `cold_tier/migrate.rs` (1,471 prod).
4. Split `crates/stdb-auth/src/field_policy.rs` (1,365 prod remaining) by domain resource group.

---

### Phase 4 — Config, Hooks, Scripts & i18n Hygiene *(ongoing, incremental)*
- **i18n (`en.json`, 22,314 lines):** Split into per-domain JSON namespaces under `frontend/packages/i18n/src/locales/en/{common,accounting,inventory,sales,purchasing,crm,hr,settings,ai,workflow,...}.json` compiled/merged by the existing i18n loader (eliminates 22k-line merge conflicts in every UI PR).
- **Query hooks:** Split `purchasing.ts`, `subscriptions.ts`, `crm.ts`, `auth.ts`, `sales.ts` into `<domain>/{queries,mutations,types,index}.ts` (matching existing `hooks/inventory/` pattern).
- **`scripts/`:** Organize into `scripts/{ci,contracts,db,dev,import,ops,tests}/` (updating `Makefile` and `.github/workflows/` references in one focused PR).
- **`docs/plan/` vs `docs/plans/`:** Merge into `docs/plans/` with an `archive/` subfolder for completed plans (keeping redirects/links intact).
