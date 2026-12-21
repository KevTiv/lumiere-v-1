# `crates/` — Shared Workspace Rust Crates

Internal libraries shared across `api-server`, `ai-gateway`, `lumiere-codegen`, and (for WASM-safe crates) `spacetimedb`.

## Crate Inventory

| Directory | Cargo Package | Used By | Purpose |
| --- | --- | --- | --- |
| [`auth-context/`](auth-context/) | `lumiere-auth-context` | `api-server`, `ai-gateway` | Shared caller/session actor transport and auth authority HTTP client. |
| [`file-inspection/`](file-inspection/) | `lumiere-file-inspection` | `api-server`, `ai-gateway`, `spacetimedb` | Bounded file and CSV content inspection/admission shared across services and native imports. |
| [`finance-review-core/`](finance-review-core/) | `lumiere-finance-review-core` | `api-server`, `ai-gateway` | Shared finance review domain logic and review models. |
| [`policy-core/`](policy-core/) | `lumiere-policy-core` | `api-server`, `ai-gateway`, `spacetimedb`, `stdb-auth`, `stdb-client` | Shared authorization, workflow schedules, symbolic policy, formalities, AI catalog, business history, and tenant privacy policies. |
| [`presentation-core/`](presentation-core/README.md) | `lumiere-presentation-core` | `api-server`, `spacetimedb` | Canonical wire models, layout validation, draft/publication rules, and JSON Schema generator for module presentations. |
| [`report-schedule/`](report-schedule/) | `lumiere-report-schedule` | `api-server`, `spacetimedb` | Owner-report schedule calculation helpers. |
| [`stdb-auth/`](stdb-auth/) | `stdb-auth` | `api-server`, `ai-gateway` | Field-level RBAC (`src/field_policy.rs`), resource registry (`assets/resource_registry.json`), and subscription census (`assets/subscription-census.json`). |
| [`stdb-client/`](stdb-client/) | `stdb-client` | `api-server`, `ai-gateway` | SpacetimeDB HTTP client (SQL + reducers), SATS-JSON parsing, and generated reducer contract table (`src/generated_reducer_contract.rs`). |
| [`stdb-config/`](stdb-config/) | `stdb-config` | `api-server`, `ai-gateway` | Shared SpacetimeDB environment parsing and HTTP host normalization. |

## Key Commands

Run from the repository root after `bash scripts/prepare-vendored-contracts-rust.sh`:

```bash
cargo test --locked -p stdb-auth
cargo test --locked -p stdb-client
cargo test --locked -p lumiere-policy-core
cargo test --locked -p lumiere-presentation-core
cargo test --locked -p lumiere-auth-context -p lumiere-file-inspection -p lumiere-finance-review-core -p lumiere-report-schedule -p stdb-config
```
