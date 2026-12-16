# Symbolic Expense Pilot — Contracts & Migration Lineage Reconciliation (PR #594)

**Branch:** `codex/symbolic-expense-continuation` (PR #594, base `main`)  
**Audit Date:** 2026-12-16  
**Scope:** Migration lineage audit, `.github/workflows/release-contracts.yml` safety audit, `lumiere-codegen` & reconstruction audit, Phase 2 regeneration runbook, and post-PR #593 promotion procedure.

---

## 1. Immutable History & Current Pin Baseline

All deployed contract pins, vendored artifacts, operation history, released PostgreSQL ledger files, and application migration catalog entries `1..=67` remain **strictly unmodified** on this branch (`git diff origin/main` returns empty for every file below).

| Artifact | Path | Pinned / Verified Value |
| --- | --- | --- |
| Contracts release | `release-compatibility-manifest.json` | `lumiere-contracts` `v0.3.197` (rev `3f7418c46ff91d2895fc1579e54ec62a6f5c1059`) |
| Vendored Rust archive | `vendor/lumiere-contracts-rust-0.3.197.tar.gz` | `sha256:144235a329bcae5c1493218c5cb78aa1fab1bab2951c4526e41167206e230d31` (`OK`) |
| Contract IR v2 artifact | `vendor/lumiere-contracts/ir/lumiere-contract-ir-v2.json` | `artifact_sha256`: `d97f94aefc90b037d66581c8c2ac0c99501e8310f9de0dee9344843f2ec038a4` |
| Contract IR v2 schema hash | `vendor/lumiere-contracts/ir/PIN.json` | `sha256:9caa4cd827b870faa00e488d73a54d3a411aaa3866f02a3dce096e36881e5ffe` (source commit `0a0a2939e0f26185259a2032f55b5d3bd30597e7`) |
| Operation history | `lumiere-codegen/contract-operation-history.json` | `sha256:e4df627f8678d80658d8d4902c1dcdda1d4a539dac944cab61622643917254c8` |
| Durable PG baseline (`0001`) | `lumiere-codegen/pg-migration-ledger/0001_durable_projection.sql` | `sha256:5598834cc650011744abb9b9ad090e6ba09bfc824bc6d853f89f34930ef8d9ab` |
| Latest released ledger delta (`0043`) | `lumiere-codegen/pg-migration-ledger/0043_durable_projection_delta.sql` | `sha256:9b301671181f290f8bd58c33c8e200fc4eb74816f12e8f305ae4b1d595160f60` |
| Application catalog (`1..=67`) | `api-server/src/cold_tier/migrate.rs` | `version = 67` (`document_reviewers`, `change_set = 56`), `application_catalog_checksum = sha256:0380ed81d7abba914e8941d50bae23fa427e98981d3f5b73c88fa7b78f30c559` |

`python3 scripts/verify-release-manifest.py` passes cleanly against `v0.3.197` and `MIGRATIONS[1..=67]`.

---

## 2. Migration Lineage Conflict & PR Coordination (#587, #588, #590, #593, #594)

### 2.1 Ledger `pending.version` vs. Application Catalog `1..=67` Collision

`lumiere-codegen/pg-migration-ledger/ledger.json` currently holds:
- **20 frozen released durable migrations:** versions `1, 11, 12, 13, 14, 15, 18, 19, 20, 21, 22, 27, 28, 29, 30, 33, 35, 36, 37, 43`.
- **Stale `pending` pointer:** `version: 64`, `name: "0064_durable_projection_delta"`.

However, `api-server/src/cold_tier/migrate.rs` (`MIGRATIONS`) already occupies versions `64..=67` with deployed authored infrastructure migrations:

| Catalog Version | Name | Change Set | SQL Source |
| --- | --- | --- | --- |
| `64` | `batch_workflows` | `53` | `api-server/src/cold_tier/batch_workflows_expand.sql` |
| `65` | `job_automation` | `54` | `api-server/src/cold_tier/job_automation_expand.sql` |
| `66` | `document_publications` | `55` | `api-server/src/cold_tier/document_publications_expand.sql` |
| `67` | `document_reviewers` | `56` | `api-server/src/cold_tier/document_reviewers_expand.sql` |

Because `ledger.json` was not advanced when migrations `64..=67` landed on `main`, `lumiere-codegen` currently tags any new durable projection delta as `0064_durable_projection_delta` (version `64`), which collides with already-deployed catalog version `64`. That staging label **must never be treated as a real version allocation**.

### 2.2 Multi-PR Collision Incident & PR #593 Guard

- **PRs #587, #588, and #590** proposed conflicting SQL migrations at version `0068` (and PR #590 also at `0069`), producing five conflicting published contracts SQL releases (`v0.3.198` through `v0.3.202`).
- **PR #593 (`codex/draft-backend-migration-lineage-guard`)** archives the five conflicting published SQL files (`v0.3.198`..`v0.3.202`) and suspends automatic contract publication until an authoritative reviewed migration lineage is established.
- **Blocking Rule for PR #594:** Allocating version `68` (or any speculative `68+`) on `codex/symbolic-expense-continuation` is **explicitly blocked** until:
  1. PR #593 merges onto `main`, and
  2. The merge order and final assigned versions of PRs #587, #588, and #590 are settled on `main`.

Until then, the four new private symbolic tables (`ai_symbolic_endpoint`, `ai_symbolic_grant`, `ai_symbolic_proposal`, `ai_symbolic_run`) stay unpromoted in `.contracts-staging/` and are verified against disposable PostgreSQL via `symbolic_staged_upgrade_preserves_work_and_private_receipts` without altering `MIGRATIONS[1..=67]`, `ledger.json`, or `release-compatibility-manifest.json`.

---

## 3. Release Workflow Safety Audit (`.github/workflows/release-contracts.yml`)

Inspecting `.github/workflows/release-contracts.yml` on this branch reveals a **critical push hazard**:

1. **Branch is NOT ignored:** Line 21 configures:
   ```yaml
   branches-ignore: [main, "codex/draft-backend-*"]
   ```
   `codex/symbolic-expense-continuation` does **not** match `codex/draft-backend-*`. Any push modifying `spacetimedb/**`, `crates/policy-core/**`, `lumiere-codegen/**`, or `crates/stdb-auth/assets/resource_registry.json` triggers the `Release contracts` workflow immediately.
2. **Branch mutation runs BEFORE the pending-migration gate:**
   - Step `Record operation-history revision` (lines 218–281) appends a new revision to `lumiere-codegen/contract-operation-history.json`.
   - Step `Commit regenerated sources` (lines 283–308) runs `git add -A`, commits `chore(contracts): regenerate for v$VERSION`, and **pushes that commit back to `origin/codex/symbolic-expense-continuation`**!
   - Step `Require promoted durable migrations` (lines 330–344) only runs **after** that push.
3. **Failure modes if pushed prematurely:**
   - **With migrations unpromoted (current state):** The workflow pollutes `origin/codex/symbolic-expense-continuation` with a bot commit modifying `lumiere-codegen/contract-operation-history.json` (breaking `verify-release-manifest.py` against `v0.3.197`) and then fails at `Require promoted durable migrations` because `0064_durable_projection_delta` has `state == "pending"`.
   - **If migrations were prematurely promoted:** The workflow would pass line 330 and automatically push an immutable `v0.3.203+` tag to `KevTiv/lumiere-contracts.git` and push a pin commit back onto the branch, compounding the `v0.3.198..v0.3.202` lineage incident.

**Mitigation:** Do not push contract-source changes to `codex/symbolic-expense-continuation` until PR #593's publication suspension is in effect (retain tested local commits and provide a replayable patch, or stage on a `codex/draft-backend-*` branch). Do not edit `.github/workflows/release-contracts.yml` inside PR #594.

> **Observed live incident on PR #594 (2026-12-16):** While PR #594 was open at `419c9075b`, `Release contracts` run `49815102376` executed automatically, pushed bot commit `1d4912388` (`chore(contracts): regenerate for v0.3.203`) mutating `lumiere-codegen/contract-operation-history.json`, `docs/evidence/alpha-history-inventory.json`, and `docs/evidence/finance-alpha-change-review-inventory.json`, and then failed at step 16 (`Require promoted durable migrations`) without publishing a tag. Commit `1d4912388` is preserved in branch history; a subsequent forward commit restores `lumiere-codegen/contract-operation-history.json` to match pinned `v0.3.197` so `scripts/verify-release-manifest.py` passes cleanly.

### 3.1 Phase 2 Regeneration & Verification Results (2026-12-16)

After integrating all source changes (including `list_ai_symbolic_consent`, `resolve_ai_symbolic_intake_grant`, and the `save_draft_rows_inner` C2 commit-coverage update), live regeneration against SpacetimeDB `2.8.2` passed:
- Contract IR v2: `sha256:1bdfd5667394843a05e47659e6a1b6ceafcffa028318460003403e7b393b3554` (`1,565` operations, `374` resources, `544` tables, `1,474` types).
- Staged pending delta: `.contracts-staging/manifests/pg_ddl/migrations/0064_durable_projection_delta.sql` (`sha256:3a86372e1c8effa85fb6e802e5f66c103c3dd42e11ea11595fda437ab54c0655`, strictly unpromoted).
- `verify-tenant-ownership.py`: `540/540` tables valid; `bootstrap-storage-policies.mjs --check`: `540/540` passed; `verify-c2-commit-coverage.py`: valid; `generate-stdb-http-option-metadata.py --check`: valid; `verify-release-manifest.py`: valid against `v0.3.197`.
- Tests: `lumiere-codegen` 149 passed (1 ignored), `stdb-client contract::tests` 6 passed, Python codegen suite 42 passed, disposable PostgreSQL 14.20 staged upgrade passed (`1..=67` preserved), and SpacetimeDB `2.8.2` stack-safe per-table reconstruction restored 8 fixtures through 534 tables (resumed and repeated).

---

## 4. `lumiere-codegen` & Reconstruction Audit

### 4.1 Four Private Symbolic Tables

All four tables (`ai_symbolic_endpoint`, `ai_symbolic_grant`, `ai_symbolic_proposal`, `ai_symbolic_run`) were verified end to end across `lumiere-codegen`:

- **C0 Tenant Ownership:** Every table declares non-null `organization_id: u64` with an organization-leading BTree index (`ai_symbolic_*_by_org`), matching the 540-table census (`535` application + `5` protocol) in `lumiere-codegen/src/cold_tier/schema_ir.rs`, `lumiere-codegen/src/cold_tier/storage_policy_manifest_emit.rs`, `scripts/verify-tenant-ownership.py`, `scripts/bootstrap-storage-policies.mjs`, and `lumiere-codegen/tests/test_tenant_ownership.py`.
- **C1 Storage Policy:** All four tables are classified in `lumiere-codegen/storage-policy-manifest.json` with `organization_ownership: "direct"`, `company_ownership: "direct"`, `hot_retention: "always"`, `cooling_eligibility: "never"`, `postgres_access_path: "organization_index"`, and reviewed parent links:
  - `ai_symbolic_endpoint` (root) → `ai_symbolic_grant` (`endpoint_row_id` → `id`) → `ai_symbolic_proposal` (`grant_id` → `id`)
  - `ai_agent_run` (root) → `ai_symbolic_run` (`run_id` → `id`)
- **Durable PostgreSQL DDL (`durable_postgresql_ir.rs` & `pg_migration_emit.rs`):** All column types (`U64` → `NUMERIC(20,0)`, `I64` → `BIGINT`, `Identity` → `BYTEA`, `Timestamp` → `BIGINT`, `Bool` → `BOOLEAN`, `String` → `TEXT`, plus `Option<u64>` / `Option<String>`), primary keys (`id`), and all 12 single-column BTree/unique indexes emit cleanly and additively (no `ALTER TABLE` or `DROP TABLE`).
- **Stack-Safe Per-Table Reconstruction (`reconstruction_apply_emit.rs`):**
  - Preserves the function-pointer dispatch per table (`let apply: fn(&ReducerContext, u64, &str) -> Result<GeneratedApplyOutcome, String> = match table_name { ... }; apply(ctx, organization_id, row_json)`) introduced in commit `b8cb7074f` so unoptimized Wasm builds do not exhaust the stack.
  - Parent-before-child restore order is preserved: `ai_symbolic_endpoint` (60) → `ai_symbolic_grant` (449) → `ai_symbolic_proposal` (527), and `ai_agent_run` → `ai_symbolic_run` (450).
  - All four tables use `#[primary_key] #[auto_inc] pub id: u64` and generate sequence-consuming restore loops with `row.organization_id != organization_id` isolation and primary-key conflict detection.
  - *Implementation note:* `locate_table_source` checks `#[auto_inc]pub{primary_key}:` across the containing `.rs` file rather than inside the specific struct body. This is exact for `symbolic_proposals.rs` and `symbolic_runs.rs` (every table in both files uses `#[auto_inc] pub id: u64`), but should be kept in mind if a non-`auto_inc` table with `pub id` is ever co-located in the same file.

### 4.2 Support for the Two New Private Procedures (Agent 2)

Agent 2 adds two private `#[spacetimedb::procedure]` operations:
- `list_ai_symbolic_consent`
- `resolve_ai_symbolic_intake_grant`

Auditing `lumiere-codegen/src/contract_ir.rs`, `reducer_contract.rs`, `agent_capabilities.rs`, and `scripts/verify-c2-commit-coverage.py` confirms how SpacetimeDB procedures flow through regeneration (matching the existing `list_ai_symbolic_proposals`, `get_ai_symbolic_run`, and `get_ai_symbolic_report_run`):

| File | Action Required in Phase 2 | Enforcement Rule |
| --- | --- | --- |
| `lumiere-codegen/contract-operation-ids.json` | **Add** both procedures (`"erp.list_ai_symbolic_consent"`, `"erp.resolve_ai_symbolic_intake_grant"`) | `contract_ir.rs::locked_operation_ids` requires exact parity with reducers + views + procedures |
| `lumiere-codegen/operation-contracts/people-platform.json` | **Add** both procedures with `semantic_kind: "internal"`, `client_facing: false`, `idempotency: "not_applicable"`, `codec: { id: "spacetimedb-sats-json", version: 1 }` | `contract_ir.rs::operation_classifications` requires exact parity; `v2_operations` enforces `client_facing == false` when `application` is `null` |
| `lumiere-codegen/reducer-exposure.json` | **Do NOT add** procedures | `reducer_contract.rs::validate_exposure_names` rejects entries absent from `module_schema["reducers"]` |
| `lumiere-codegen/company-scope-metadata.json` | **Do NOT add** procedures | `reducer_contract.rs` rejects entries absent from `module_schema["reducers"]` |
| `lumiere-codegen/c2-commit-coverage.json` | **Do NOT add** read-only procedures | Only mutating reducers calling `record_organization_commit` are registered; `verify-c2-commit-coverage.py` enforces this |
| `lumiere-codegen/agent-capability-metadata.json` | **Do NOT add** procedures | `agent_capabilities.rs` rejects `internal` / `client_facing: false` operations |
| `lumiere-codegen/storage-policy-manifest.json`, `scripts/verify-tenant-ownership.py`, `scripts/bootstrap-storage-policies.mjs` | **No change** (still 540 tables) | Procedures do not add tables |
| `frontend/packages/stdb/src/stdb-http-option-{fields,types}.json`, `crates/stdb-client/src/generated_reducer_contract.rs`, `spacetimedb/src/generated_reconstruction_apply.rs` | **Regenerate** in Phase 2 | Captures any new `SpacetimeType` structs with `Option<T>` and re-verifies reducer contracts & reconstruction dispatch |

---

## 5. Phase 2 Regeneration Command Sequence (Post-Integration of Agents 2–5)

Execute only **after** Agents 2–5 source changes are integrated into the working tree:

```bash
# 1. Update procedure metadata for list_ai_symbolic_consent and resolve_ai_symbolic_intake_grant:
#    - lumiere-codegen/contract-operation-ids.json
#    - lumiere-codegen/operation-contracts/people-platform.json
#    (and if any new reducer was added, reducer-exposure.json / company-scope-metadata.json / c2-commit-coverage.json)

# 2. Build contracts WASM and publish to a disposable loopback SpacetimeDB instance
bash scripts/prepare-vendored-contracts-rust.sh
make contracts-module-ci
# Start disposable spacetime on a dedicated loopback port (e.g. 127.0.0.1:33628), then:
spacetime publish lumiere-symbolic-codegen \
  --bin-path .ci/contracts-module.wasm \
  --server http://127.0.0.1:33628 --delete-data=always -y --no-config

# 3. Run full live regeneration into .contracts-staging/ and checked-in generated files
make clean-contracts-live-staging
C0_ENFORCE_TENANT_OWNERSHIP=1 \
  STDB_MODULE=lumiere-symbolic-codegen \
  STDB_SCHEMA_SERVER=http://127.0.0.1:33628 \
  STDB_SCHEMA_HOST=http://127.0.0.1:33628 \
  make generate-presentation-schemas schema-snapshot generate-stdb-rust-sdk generate-stdb-ts-sdk codegen

# 4. Run codegen, metadata, and invariant gates (without mutating pinned release history)
cargo test --locked -p lumiere-codegen
cargo test --locked -p stdb-client contract::tests
python3 scripts/verify-tenant-ownership.py .contracts-staging/manifests/lumiere-schema-manifest.json
node scripts/bootstrap-storage-policies.mjs --check
python3 scripts/verify-c2-commit-coverage.py
python3 scripts/generate-stdb-http-option-metadata.py --check
python3 scripts/verify-release-manifest.py
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest \
  lumiere-codegen/tests/test_tenant_ownership.py \
  lumiere-codegen/tests/test_c2_commit_coverage.py \
  lumiere-codegen/tests/test_company_scope_metadata.py \
  lumiere-codegen/tests/test_contract_ir_pin.py

# 5. Exercise staged PostgreSQL delta against disposable local PostgreSQL (catalog 1..67 untouched)
C4_TEST_PG=1 CONTRACTS_STAGING_DIR="$PWD/.contracts-staging" \
  cargo test --locked -p api-server --lib symbolic_staged_upgrade_preserves_work_and_private_receipts -- --ignored

# 6. Exercise stack-safe per-table SpacetimeDB reconstruction against a fresh disposable module
#    (using temporary bootstrap identity as documented in scripts/tests/test-symbolic-reconstruction.py)
python3 scripts/tests/test-symbolic-reconstruction.py \
  --port 33627 --disposable \
  --manifest "$PWD/.contracts-staging/manifests/reconstruction-manifest.json" \
  --identity-file "$FIXTURE/service.json"
```

Verify `git diff` confirms `lumiere-codegen/pg-migration-ledger/**`, `lumiere-codegen/contract-operation-history.json`, `api-server/src/cold_tier/migrate.rs`, `vendor/**`, `release-compatibility-manifest.json`, and `.github/workflows/release-contracts.yml` remain completely untouched.

---

## 6. Deterministic Promotion Steps (After PR #593 & PR #587/#588/#590 Lineage Resolution)

Once PR #593 lands and the merge order of PRs #587, #588, and #590 is finalized on `main`:

1. **Rebase onto `main`** and confirm:
   - `api-server/src/cold_tier/migrate.rs` ends at authoritative catalog version `N - 1` (e.g., `70` if three migrations landed ahead of PR #594).
   - `lumiere-codegen/pg-migration-ledger/ledger.json` has `"pending": { "version": N, "name": "<NNNN>_durable_projection_delta" }`.
2. **Regenerate cleanly** using the Phase 2 live command sequence so `.contracts-staging/manifests/pg_ddl/migrations/<NNNN>_durable_projection_delta.sql` is emitted with exact header version `N` and body checksum.
3. **Promote the durable migration in one atomic commit:**
   - Copy `.contracts-staging/manifests/pg_ddl/migrations/<NNNN>_durable_projection_delta.sql` to `lumiere-codegen/pg-migration-ledger/<NNNN>_durable_projection_delta.sql`.
   - Append `{ "version": N, "name": "<NNNN>_durable_projection_delta", "file": "<NNNN>_durable_projection_delta.sql" }` to `released` in `lumiere-codegen/pg-migration-ledger/ledger.json` and advance `pending` to `N + 1`.
   - Append `Migration { version: N, name: "ai_symbolic_expense_pilot", change_set: <prev + 1>, phase: MigrationPhase::Expand, sql: include_str!("../../../lumiere-codegen/pg-migration-ledger/<NNNN>_durable_projection_delta.sql") }` to `MIGRATIONS` in `api-server/src/cold_tier/migrate.rs`.
   - Extend `lumiere-codegen/src/cold_tier/pg_migration_emit.rs::the_checked_in_ledger_loads_and_pins_the_released_checksums` with version `N`'s checksum and `pending == N + 1`, preserving all prior checksum assertions.
   - Update `durable_postgres.application_catalog_version` to `N` and `durable_postgres.application_catalog_checksum` using `cargo run -q --locked -p api-server --example migration_catalog_checksum` in `release-compatibility-manifest.json`.
4. **Verify before publishing:**
   - Run `cargo test --locked -p lumiere-codegen`.
   - Run `C4_TEST_PG=1 cargo test --locked -p api-server --lib postgres_compatibility_tests`.
   - Confirm `.contracts-staging/manifests/durable-pg-schema-manifest.json` lists zero `pending` migrations.
5. **Cut and pin the contracts release** only after PR #593's publication guard is lifted, letting the reviewed release process publish the next clean `lumiere-contracts` version and pin `vendor/`, `frontend/vendor/`, `Cargo.lock`, `frontend/pnpm-lock.yaml`, and `release-compatibility-manifest.json`.
