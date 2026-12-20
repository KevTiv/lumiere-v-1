# `scripts/` — Build, Contract, CI & Operations Tooling

Automation scripts invoked by [`../Makefile`](../Makefile) and [`.github/workflows/`](../.github/workflows/). Helper libraries live in [`lib/`](lib/), PostgreSQL role init in [`postgres/`](postgres/), and script unit/contract tests in [`tests/`](tests/).

## Script Categories

| Category | Key Entry Points | Purpose |
| --- | --- | --- |
| **Contracts & SDKs** | [`prepare-vendored-contracts-rust.sh`](prepare-vendored-contracts-rust.sh), [`resolve-pinned-contracts.sh`](resolve-pinned-contracts.sh), [`schema-snapshot.sh`](schema-snapshot.sh), [`generate-spacetimedb-rust-sdk.sh`](generate-spacetimedb-rust-sdk.sh), [`generate-spacetimedb-ts-sdk.sh`](generate-spacetimedb-ts-sdk.sh), [`publish-contracts.sh`](publish-contracts.sh) | Materialize checksum-verified vendored contracts, capture live schema snapshots, and generate/publish Rust & TS SDKs. |
| **Contract & Manifest Checks** | [`verify-release-manifest.py`](verify-release-manifest.py), [`verify-contract-ir.py`](verify-contract-ir.py), [`verify-published-migrations.py`](verify-published-migrations.py), [`verify-operation-history.py`](verify-operation-history.py), [`verify-tenant-ownership.py`](verify-tenant-ownership.py), [`verify-c2-commit-coverage.py`](verify-c2-commit-coverage.py), [`validate-c8-contract-ratchet.mjs`](validate-c8-contract-ratchet.mjs) | Enforce contract IR integrity, append-only migration lineage, operation history, tenant scoping, and release manifest checksums. |
| **CI & Static Guardrails** | [`ci-change-scope.py`](ci-change-scope.py), [`run-required-cargo-tests.py`](run-required-cargo-tests.py), [`check-code-ownership.py`](check-code-ownership.py), [`check-file-size-ratchet.py`](check-file-size-ratchet.py), [`check-changed-rustfmt.sh`](check-changed-rustfmt.sh), [`lint-reducer-call-literals.sh`](lint-reducer-call-literals.sh), [`lint-trusted-route-boundaries.sh`](lint-trusted-route-boundaries.sh), [`lint-no-magic-fk-zero.sh`](lint-no-magic-fk-zero.sh), [`lint-canonical-currency.sh`](lint-canonical-currency.sh) | Scope CI jobs, run required Cargo suites, and enforce file-size, ownership, and static safety invariants. |
| **Local Dev, E2E & Seeding** | [`init-stack.sh`](init-stack.sh), [`e2e-docker-stack.sh`](e2e-docker-stack.sh), [`e2e-dx.sh`](e2e-dx.sh), [`register-local-service-identities.mjs`](register-local-service-identities.mjs), [`alpha-demo-seed.mjs`](alpha-demo-seed.mjs), [`alpha-finance-demo-seed.mjs`](alpha-finance-demo-seed.mjs) | Bootstrap local Docker stacks, run Playwright E2E stacks, and seed demo/alpha datasets. |
| **Railway & Production Ops** | [`railway-production-preflight.sh`](railway-production-preflight.sh), [`railway-stack-release.sh`](railway-stack-release.sh), [`railway-publish-spacetimedb.sh`](railway-publish-spacetimedb.sh), [`railway-stdb-backup.sh`](railway-stdb-backup.sh), [`railway-stdb-restore.py`](railway-stdb-restore.py), [`bootstrap-production-identities.mjs`](bootstrap-production-identities.mjs), [`c7-reconstruction-drill.sh`](c7-reconstruction-drill.sh) | Production deployment preflight, Railway releases, SpacetimeDB backups/restores, identity bootstrap, and DR drills. |
| **Import, Workbook & AI Evals** | [`import-task-prepare.py`](import-task-prepare.py), [`workbook-extract.py`](workbook-extract.py), [`workbook-writeback.py`](workbook-writeback.py), [`erp_skill_benchmark.py`](erp_skill_benchmark.py), [`verify-grounded-chat.mjs`](verify-grounded-chat.mjs) | Import preparation, spreadsheet extraction/writeback, and AI skill/grounded-chat verification. |

## Supporting Directories

| Path | Purpose |
| --- | --- |
| [`lib/`](lib/) | Shared Node.js helpers (`stdb-host.mjs`, `stdb-identity.mjs`, `production-identity-bootstrap.mjs`). |
| [`postgres/`](postgres/) | PostgreSQL runtime role initialization (`init-runtime-roles.sh`). |
| [`tests/`](tests/) | Unit and contract tests for Python, Node.js, and shell scripts (plus top-level `test-*.py` / `test-*.sh`). |

## Key Commands

```bash
# Materialize vendored Rust contracts
bash scripts/prepare-vendored-contracts-rust.sh

# Run Python script test suite
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
```
