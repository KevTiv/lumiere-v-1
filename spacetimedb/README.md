# `spacetimedb/` — Authoritative SpacetimeDB Module

Rust WASM module (`lumiere_v1`, pinned to `spacetimedb =2.8.2`) holding authoritative transactional tables, `SpacetimeType`s, reducers, RBAC/tenant isolation checks, and in-module domain tests.

**Standalone Cargo workspace:** `spacetimedb/Cargo.toml` defines its own `[workspace]` so WASM builds do not inherit the root workspace.

## Features

| Feature | Default | Behavior |
| --- | --- | --- |
| `dev-module` | Yes | Includes `seed.rs` and in-module test reducers (`tests/`). |
| `--no-default-features` | Production | Omits seed and test reducers from the published WASM artifact. |

## Directory Map

| Path | Purpose |
| --- | --- |
| [`src/lib.rs`](src/lib.rs) | Crate root, module declarations, `init` / `client_connected` / `client_disconnected` lifecycle reducers, and `run_all_domain_tests`. |
| [`src/types.rs`](src/types.rs) | Shared `SpacetimeType` enums used across domains. |
| [`src/helpers.rs`](src/helpers.rs) | Cross-domain permission (`check_permission`), tenant scoping, and audit helpers. |
| [`src/seed.rs`](src/seed.rs) | Dev/E2E seed reducers (compiled only with `dev-module`). |
| [`src/core/`](src/core/) | Organizations, companies, users/sessions, RBAC permissions, reference data, audit, queues, privacy, persistence, reconstruction. |
| [`src/accounting/`](src/accounting/), [`src/sales/`](src/sales/), [`src/purchasing/`](src/purchasing/), [`src/inventory/`](src/inventory/) | Core ERP commercial, supply chain, and ledger domains. |
| [`src/crm/`](src/crm/), [`src/subscriptions/`](src/subscriptions/), [`src/projects/`](src/projects/), [`src/proposals/`](src/proposals/) | Revenue, customer, project/PSA, and tender domains. |
| [`src/hr/`](src/hr/), [`src/expenses/`](src/expenses/), [`src/manufacturing/`](src/manufacturing/), [`src/fleet/`](src/fleet/), [`src/helpdesk/`](src/helpdesk/) | Operations, workforce, expenses, production, fleet, and support domains. |
| [`src/documents/`](src/documents/), [`src/forms/`](src/forms/), [`src/formalities/`](src/formalities/), [`src/presentation/`](src/presentation/), [`src/workflow/`](src/workflow/) | Documents, dynamic forms, formalities, composed presentations, and workflow engine. |
| [`src/ai/`](src/ai/), [`src/analytics/`](src/analytics/), [`src/data_ops/`](src/data_ops/), [`src/integrations/`](src/integrations/), [`src/iot/`](src/iot/) | AI registry, analytics, CSV imports/exports, external integrations (WhatsApp, Google Drive), and IoT. |
| [`tests/`](tests/) | In-module test harness (`tests/harness/`) and domain test suites executed inside SpacetimeDB. |

## Key Commands

Run from the repository root:

```bash
# Type-check both dev and production module builds
cargo check --manifest-path spacetimedb/Cargo.toml
cargo check --manifest-path spacetimedb/Cargo.toml --no-default-features

# Build WASM, publish locally, and run in-module domain tests
make build
make publish
make test

# Refresh live schema snapshot for codegen
make schema-snapshot
```

## Contract & Schema Rules

- Body-only reducer changes do **not** change the schema hash.
- Any change to `#[spacetimedb::table]`, `#[spacetimedb::reducer]` signatures, or `SpacetimeType` definitions alters the contract schema hash and requires a coordinated contract release (see [`../lumiere-codegen/README.md`](../lumiere-codegen/README.md) and [`../release-compatibility-manifest.json`](../release-compatibility-manifest.json)).
