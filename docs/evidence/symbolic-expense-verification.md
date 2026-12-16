# Symbolic Expense Pilot — Independent Verification Evidence Matrix (PR #594)

**Branch:** `codex/symbolic-expense-continuation` (base `main` `b4a9ef298`)
**Verification Date:** 2026-12-16
**Scope:** Independent regression, integration, native WASM smoke, PostgreSQL staged upgrade, SpacetimeDB per-table reconstruction, frontend/Playwright, sandbox/QuickJS parity, WebMCP, and privacy/leakage verification on the integrated tree.

---

## 1. Evidence Matrix

| Check | Classification | Result | Exact Command / Scope |
| --- | --- | --- | --- |
| `lumiere-policy-core` unit suite | **REAL** (unit) | **PASS** (38 passed, 0 failed) | `cargo test --locked -p lumiere-policy-core` |
| `spacetimedb` native library suite | **REAL** (unit) | **PASS** (491 passed, 0 failed) | `CARGO_INCREMENTAL=0 cargo test --locked --manifest-path spacetimedb/Cargo.toml --lib` |
| `ai-gateway` unit & symbolic suite | **REAL** (unit + loopback HTTP) | **PASS** (1,174 passed, 0 failed, 14 ignored) | `CARGO_INCREMENTAL=0 cargo test --locked -p ai-gateway --bin gateway` |
| `api-server` unit & route suite (incl. consent, S3 retention/orphan/recovery, OAuth/JWT/RFC 7662/live-JWKS MCP, Claude/ChatGPT loopback conformance, Finance acceptance pack, pilot preflight) | **REAL** (unit + loopback HTTP/S3/JWKS) | **PASS** (153/153 `reports::` tests + `symbolic_pilot_ops` binary tests passed; 0 failed) | `CARGO_INCREMENTAL=0 cargo test --locked -p api-server --lib reports:: && cargo test --locked -p api-server --bin symbolic_pilot_ops` |
| Local staging ops & SigV4 S3 acceptance harness (`symbolic_pilot_ops` + `symbolic-staging-acceptance.py`) | **REAL** (`symbolic_pilot_ops` binary + AWS SigV4 S3 loopback server + `chromium-worker` Chrome 159; `pdftotext` skipped on macOS host) | **PASS** (28 SigV4-verified requests; `preflight`, `verify-pair`, `reconcile-orphans`, `delete-pair` interrupted retry, `/v1/render/private-pdf` passed; `pdftotext` explicitly `SKIPPED`) | `PUPPETEER_EXECUTABLE_PATH=... python3 scripts/tests/symbolic-staging-acceptance.py --ops-bin target/debug/symbolic_pilot_ops` |
| Paired Reports + Gateway HTTP recovery test | **SIMULATED** (real Axum routers on loopback; synthetic identity/ledger/source/PDF fixtures) | **PASS** (2/2 paired suites passed; 1 read, 1 render across lost-ack retry) | `CARGO_INCREMENTAL=0 python3 scripts/tests/symbolic-paired.py` |
| Native WASM smoke suite (incl. `list_ai_symbolic_consent` & `resolve_ai_symbolic_intake_grant`) | **REAL** (local SpacetimeDB 2.8.2 standalone + compiled dev WASM; synthetic metadata) | **PASS** (10/10 checks passed) | `python3 scripts/tests/symbolic-native-smoke.py --cli ...2.8.2/spacetimedb-cli --standalone ...2.8.2/spacetimedb-standalone --wasm .../lumiere_v1.wasm` |
| SpacetimeDB stack-safe per-table reconstruction | **REAL** (local SpacetimeDB 2.8.2 standalone + compiled bootstrap WASM; 8 synthetic fixtures across 534 tables + 25 rejection cases) | **PASS** (8 fixtures restored, resumed, repeated; 0 Wasm stack overflow) | `python3 scripts/tests/test-symbolic-reconstruction.py --port 33627 --disposable --manifest .contracts-staging/manifests/reconstruction-manifest.json` |
| Populated PostgreSQL staged upgrade (`1..=67` + staged symbolic delta) | **REAL** (disposable local PostgreSQL 14.20 cluster; catalog `1..=67` checksums preserved) | **PASS** (1/1 passed in 2.43s) | `C4_TEST_PG=1 CONTRACTS_STAGING_DIR="$PWD/.contracts-staging" cargo test --locked -p api-server --lib symbolic_staged_upgrade_preserves_work_and_private_receipts -- --ignored` |
| Live contract regeneration & codegen suites | **REAL** (SpacetimeDB 2.8.2 live publish + IR v2 `1,565` ops, `540/540` C0/C1 tables, C2 coverage, option metadata, release manifest `v0.3.197`) | **PASS** (149 Rust codegen, 6 `stdb-client`, 42 Python tests passed) | `make generate-presentation-schemas schema-snapshot generate-stdb-rust-sdk generate-stdb-ts-sdk codegen` + verifier scripts + `cargo test -p lumiere-codegen` + `cargo test -p stdb-client contract::tests` |
| `sandbox-controller` QuickJS isolation & Rust/QuickJS parity | **REAL** (embedded QuickJS-Emscripten + SQLite journal; Node v24.8.0) | **PASS** (100 passed, 0 failed) | `npm --prefix sandbox-controller test` |
| Skill catalog & WorkProgram v2 JS/Rust round-trip | **REAL** (static + unit) | **PASS** (1/1 + catalog verified) | `python3 scripts/erp_skill_catalog.py --check && node --test scripts/tests/symbolic-work-program.test.mjs` |
| WebMCP isolated browser integration | **REAL** (Chromium `159.0.8154.107` default-off + `--enable-blink-features=WebMCP`; synthetic in-memory document, no ERP calls) | **PASS** (3 passed, 0 failed) | `WEBMCP_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test sandbox-controller/test/webmcp/browser.test.mjs` |
| Frontend focused unit tests (consent, models, BFF forwarding, native actions, RAG actions) | **REAL** (Node v26.5.0 `node --import tsx --test`) | **PASS** (46 passed, 0 failed) | `node --import tsx --test 'app/(modules)/reports/symbolic-expense-model.test.ts' 'app/(modules)/reports/symbolic-expense-consent.test.ts' lib/api-server-forward.test.ts lib/assistant-native-actions.test.ts app/api/ai/_lib/rag-ui-actions.test.ts` |
| Frontend full TypeScript typecheck | **REAL** (`tsc --noEmit`) | **PASS** (0 errors) | `cd frontend/web && NODE_OPTIONS="--max-old-space-size=6144" pnpm exec tsc --noEmit` |
| Frontend Playwright Reports UI & desktop (1280px) / mobile (390px) consent journeys | **SIMULATED** (real Chromium + Next.js fixture; mocked API routes) | **PASS** (5 passed, 0 failed) | `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=... pnpm exec playwright test --config playwright.reports-ui.config.ts --grep 'expense posting review\|private monthly summary\|consent\|mobile'` |
| Chromium worker private PDF rendering (`/v1/render/private-pdf`) | **REAL** (real `chromium-worker` + Chrome 159) | **PASS** (HTTP 200, valid 22,400-byte `%PDF-1.4`, `content-type: application/pdf`, `cache-control: no-store`) | `PORT=18091 PUPPETEER_EXECUTABLE_PATH=... node chromium-worker/src/server.ts` + POST `/v1/render/private-pdf` |
| Chromium PDF text-extraction assertion (`confirmed_layout_private_chromium_pdf_preserves_evidence -- --ignored`) | **UNVERIFIED / BLOCKED** (environment missing Poppler `pdftotext`) | **BLOCKED** (`pdftotext` binary not installed on macOS host) | Requires Poppler (`pdftotext`) in `PATH` alongside `chromium-worker` |
| Formatting, whitespace, and review inventories | **REAL** | **PASS** | `rustfmt --edition 2021 --check`, `git diff --check`, `generate-alpha-history-inventory.py --check`, `generate-finance-change-review-inventory.py --check` |
| Privacy, logging, unwrap, and default-off audit | **REAL** (static audit across 23 Rust files + frontend symbolic files) | **PASS** (0 production logs/prints, 0 production `.unwrap()`, 0 mounted MCP routes, both pilot switches default-off, 0 frontend analytics/storage leaks) | Automated source audit |
| Staging tenant isolation, real S3 bucket recovery/retention, and Finance sign-off | **UNVERIFIED / BLOCKED** (requires non-production staging deployment + Finance reviewer) | **UNVERIFIED** | See [symbolic-expense-pilot.md](../plans/symbolic-expense-pilot.md) and [symbolic-expense-finance-acceptance.md](../plans/symbolic-expense-finance-acceptance.md) |
| Live Claude / ChatGPT external OAuth client interoperability & public MCP exposure | **UNVERIFIED / BLOCKED** (intentionally disabled until independent capability review, OAuth host, and client registration) | **UNVERIFIED** | See [symbolic-expense-mcp-review.md](../plans/symbolic-expense-mcp-review.md) |
| Contract migration version allocation & `lumiere-contracts` release publication | **UNVERIFIED / BLOCKED** (blocked on PR #593 guard + PRs #587/#588/#590 merge order) | **BLOCKED** | See [symbolic-expense-migration-reconciliation.md](./symbolic-expense-migration-reconciliation.md) |

---

## 2. Privacy, Isolation, and Non-Negotiable Architecture Checks

1. **External responses & MCP privacy:** Confirmed `public-tool-v1.json` is unchanged byte-for-byte; `mcp.rs` / `mcp/oauth.rs` / `mcp/wire.rs` return opaque auth rejections and only the fixed string `"Request received. Open Reports in Lumière."` on accepted proposals, with `Cache-Control: no-store`, zero ERP values, zero report bytes, zero internal IDs, and zero grant digests.
2. **Generic checkpoints & logs:** Confirmed zero `tracing::`, `log::`, `println!`, `eprintln!`, or `dbg!` statements in all 23 symbolic production Rust modules; generic capability checkpoints carry only the fixed empty acknowledgement (`gateway-checkpoint-v2.json`).
3. **Frontend analytics & storage:** Confirmed `ph-no-capture ph-mask` wrapping, zero `posthog`, `console.*`, `localStorage`, or `sessionStorage` calls across all `symbolic-expense-*.ts*` modules, and automatic abort/clear on company switch, session change, `visibilitychange`, and `pagehide`.
4. **Default-off switches & unmounted public MCP:** Confirmed `LUMIERE_SYMBOLIC_EXPENSE_PILOT` defaults to disabled in both `api-server` and `ai-gateway`; confirmed general `WorkProgram` dispatch remains disabled; confirmed `handle`, `handle_delegated`, `handle_native_delegated`, and `protected_resource_metadata` are never mounted on any Axum router.
5. **No generic-reducer bypass:** Confirmed `save_ai_work_program_draft`, `nominate_ai_work_program_output`, `capability_execution`, `decision_events`, `run_lifecycle`, `skills`, `spend`, and `agent-capability-registry-v1.json` (still exactly 3 entries) cannot bypass symbolic execution controls or invoke internal symbolic operations.

---

## 3. Separate Readiness Verdicts

### A. Code Merge Readiness — **BLOCKED ON EXTERNAL MIGRATION LINEAGE & PUBLICATION GUARD**
- **Implemented & Verified:** All code, consent interfaces, storage retention/orphan reconciliation/paired recovery, OAuth/delegated MCP intake, native procedures, tests, formatting, and live Phase 2 regeneration checks are complete and green locally.
- **Blocking Dependencies:**
  1. PR #593 (`codex/draft-backend-migration-lineage-guard`) must merge to `main` so automatic contract publication is suspended and conflicting published SQL (`v0.3.198..v0.3.202`) is archived.
  2. Merge order and final migration numbers for PRs #587, #588, and #590 must settle on `main` before promoting the symbolic durable PostgreSQL migration from `.contracts-staging/` into `lumiere-codegen/pg-migration-ledger/` and `api-server/src/cold_tier/migrate.rs` and cutting a clean `lumiere-contracts` release.
  3. Because `.github/workflows/release-contracts.yml` on this branch still auto-commits and attempts contract publication on branch pushes (already observed in bot commit `1d4912388`), new commits are retained locally with a replayable patch rather than triggering another unapproved release workflow run.

### B. Internal Pilot Activation — **NOT READY (PENDING STAGING + FINANCE + CONTRACT RELEASE)**
- Requires: (1) merged reconciled contracts release pinned across API, gateway, and SpacetimeDB; (2) isolated staging verification of service principals (`LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN`, `AI_SPEND_READ_STDB_TOKEN`, `LUMIERE_AI_GATEWAY_INTERNAL_SECRET`, `symbolic_proposal_intake`), real S3 bucket recovery/retention, and Poppler `pdftotext` PDF evidence check; (3) Finance sign-off on [symbolic-expense-finance-acceptance.md](../plans/symbolic-expense-finance-acceptance.md).
- Both `LUMIERE_SYMBOLIC_EXPENSE_PILOT` switches remain disabled by default.

### C. Public MCP Activation — **NOT READY (INTENTIONALLY DISABLED)**
- Public MCP routes remain unmounted and disabled.
- Activation requires: (1) independent Security/Privacy/Platform approval of [symbolic-expense-mcp-review.md](../plans/symbolic-expense-mcp-review.md); (2) production OAuth 2.1 issuer + RFC 9728 metadata + server-side subject mapping configuration; (3) external client registration and live end-to-end interoperability testing with actual Claude, ChatGPT, and WebMCP clients.
