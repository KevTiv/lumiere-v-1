# `lumiere-codegen/` — Contract IR, Registry & PG DDL Generator

Rust code generator that combines the live SpacetimeDB schema snapshot, Rust/TypeScript bindings, and checked-in policy manifests to produce canonical contract IR (`v2`), reducer contracts, TypeScript query registries, offline projection metadata, and durable PostgreSQL migrations.

## Source Modules (`src/`)

| Path | Purpose |
| --- | --- |
| [`src/main.rs`](src/main.rs), [`src/paths.rs`](src/paths.rs), [`src/support.rs`](src/support.rs) | CLI entry point, workspace path resolution, and shared AST/JSON helpers. |
| [`src/contract_ir.rs`](src/contract_ir.rs), [`src/read_ir.rs`](src/read_ir.rs) | Emits canonical `lumiere-contract-ir-v2.json` and read-descriptor IR. |
| [`src/reducer_contract.rs`](src/reducer_contract.rs) | Generates `crates/stdb-client/src/generated_reducer_contract.rs` and reducer exposure/invalidation maps. |
| [`src/durable_postgresql_ir.rs`](src/durable_postgresql_ir.rs), [`src/cold_tier/`](src/cold_tier/), [`src/erp_org_sql/`](src/erp_org_sql/) | Generates durable PostgreSQL DDL, migration delta validation, and org-scoped SQL views. |
| [`src/frontend_registry/`](src/frontend_registry/) | Emits TypeScript query registry, SQL column lists, and invalidation metadata. |
| [`src/query_exec_audit/`](src/query_exec_audit/), [`src/agent_capabilities.rs`](src/agent_capabilities.rs) | Audits `api-server/src/query_exec/` coverage and emits AI agent capability artifacts. |

## Checked-In Policy & Contract Inputs

| Path | Purpose |
| --- | --- |
| [`reducer-exposure.json`](reducer-exposure.json), [`reducer-stdb-invalidation.json`](reducer-stdb-invalidation.json) | Public/service reducer exposure matrix and cache invalidation mapping. |
| [`operation-contracts/`](operation-contracts/) | Domain operation contracts (`finance-commercial.json`, `operations.json`, `people-platform.json`, `presentation.json`). |
| [`contract-operation-history.json`](contract-operation-history.json), [`contract-operation-ids.json`](contract-operation-ids.json) | Append-only operation ID history checked by `scripts/verify-operation-history.py`. |
| [`storage-policy-manifest.json`](storage-policy-manifest.json), [`hydration-policies.json`](hydration-policies.json), [`reconstruction-policy.json`](reconstruction-policy.json) | Cold-tier storage, hydration, and organization reconstruction policies. |
| [`pg-migration-ledger/`](pg-migration-ledger/README.md) | Sequential durable PostgreSQL migration ledger (`ledger.json` + delta SQL files). |
| [`tests/`](tests/) | Python regression tests covering contract IR pins, operation history, tenant ownership, and C2 commit coverage. |

## Key Commands

Run from the repository root:

```bash
make contracts-staging-from-pinned   # hydrate .contracts-staging/ from pinned tag
make check-codegen-pinned            # verify manifests & ratchets against pinned contracts
make check-codegen                   # regenerate & verify against live schema snapshot
make check-contracts-source-drift    # verify source matches published contracts
make check-release-compatibility     # validate release-compatibility-manifest.json
cargo test --locked -p lumiere-codegen
```
