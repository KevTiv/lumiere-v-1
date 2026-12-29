# Lumière ERP (`lumiere-v-1`)

Multi-tenant ERP platform built on **SpacetimeDB** (authoritative transactional state and reducers), **Rust/Axum** (`api-server` BFF, workers, `ai-gateway`), **PostgreSQL** (durable cold-tier projection and history), **Next.js** (web frontend), and **Qdrant** (semantic retrieval).

---

## Architecture at a Glance

```text
Browser / Mobile
      │
      ▼
Kong API Gateway (infra/kong)
  ├──► Next.js Web UI          (frontend/web)
  ├──► api-server BFF (Axum)   (api-server) ──► SpacetimeDB module (spacetimedb)
  │         │                                         │
  │         ├──► PostgreSQL (cold-tier projections) ◄─┴── projection-worker
  │         ├──► S3 / blob store (documents & reports)
  │         └──► chromium-worker (PDF rendering)
  └──► ai-gateway (Axum)       (ai-gateway) ──► LLM providers / Qdrant / sandbox-controller
```

Generated Rust & TypeScript contracts are published to `KevTiv/lumiere-contracts` and pinned (`v0.3.205`) via checksum-verified vendored archives in [`vendor/`](vendor/) and `frontend/vendor/`, tracked by [`release-compatibility-manifest.json`](release-compatibility-manifest.json).

---

## Where Things Are

### Core Services & Runtime

| Path | Language | Purpose |
| --- | --- | --- |
| [`spacetimedb/`](spacetimedb/README.md) | Rust (WASM) | Authoritative SpacetimeDB module (`lumiere_v1`): tables, `SpacetimeType`s, reducers, RBAC/tenant isolation, and in-module domain tests (`tests/`). **Separate Cargo workspace** (`spacetimedb/Cargo.toml`). |
| [`api-server/`](api-server/README.md) | Rust (Axum) | HTTP BFF, session/auth, reducer dispatch, document blobs, report rendering, WhatsApp/calendar bridges, receipt inspection, cold-tier migrations, and background worker binaries (`src/bin/`). |
| [`ai-gateway/`](ai-gateway/README.md) | Rust (Axum) | Governed AI chat/RAG orchestrator (`gateway`), LLM provider routing, retrieval policy, spend admission, tool registry, and harness certification. |
| [`frontend/`](frontend/README.md) | TypeScript | pnpm + Turborepo monorepo containing [`frontend/web/`](frontend/web/README.md), [`frontend/mobile/`](frontend/mobile/README.md), and 10 shared workspace packages (`frontend/packages/`). |
| [`chromium-worker/`](chromium-worker/) | TypeScript (Node) | Headless Chromium service for trusted HTML-to-PDF owner-report rendering. |
| [`sandbox-controller/`](sandbox-controller/README.md) | JavaScript (Node) | Governed JavaScript analysis and Railway execution sandbox controller. |
| [`local-runner/`](local-runner/README.md) | JavaScript (Node) | Local runner CLI (`lumiere-runner`) and pairing companion. |
| [`iot-gateway/`](iot-gateway/) | Rust (Axum) | Optional IoT gateway service (enabled via `--profile iot` / `make docker-dev-iot`). |

### Background Workers & CLI Binaries (`api-server/src/bin/`)

- **Workers:** `workflow-worker`, `projection-worker`, `owner-report-worker`, `expense-integration-worker`, `project-integration-worker`, `hr-integration-worker`, `whatsapp-inbox-worker`, `receipt-worker`
- **Operations CLIs:** `storage-migrate`, `work-migrate`, `document-blob-migrate`, `reconstruct-organization`, `c7-coverage-snapshot`, `symbolic_pilot_ops`

### Shared Rust Crates ([`crates/`](crates/README.md))

| Crate | Purpose |
| --- | --- |
| [`crates/stdb-auth`](crates/stdb-auth/) | Field-level access policy (`field_policy.rs`), `assets/resource_registry.json`, subscription census. |
| [`crates/stdb-client`](crates/stdb-client/) | SpacetimeDB HTTP client (SQL + reducers) & generated reducer contract table (`generated_reducer_contract.rs`). |
| [`crates/stdb-config`](crates/stdb-config/) | Shared SpacetimeDB env parsing and HTTP host normalization. |
| [`crates/auth-context`](crates/auth-context/) | Shared caller/session actor transport and auth context types. |
| [`crates/policy-core`](crates/policy-core/) | Shared authorization, workflow schedule, symbolic policy, formalities, and tenant privacy rules. |
| [`crates/presentation-core`](crates/presentation-core/README.md) | Canonical wire models and validation for composed module presentations. |
| [`crates/finance-review-core`](crates/finance-review-core/) | Shared finance review domain logic. |
| [`crates/file-inspection`](crates/file-inspection/) | Bounded file/CSV content inspection shared across API, gateway, and module imports. |
| [`crates/report-schedule`](crates/report-schedule/) | Owner-report schedule calculation helpers. |

### Shared Frontend Packages (`frontend/packages/`)

| Package | Purpose |
| --- | --- |
| [`ui`](frontend/packages/ui/README.md) | Shared React UI primitives, `ModuleView`, `entity-table`, form/entity configs (`src/lib/`), settings, and AI chat panel. |
| [`query-hooks`](frontend/packages/query-hooks/) | TanStack Query hooks calling the BFF (`src/hooks/`). |
| [`stdb`](frontend/packages/stdb/) | Generated SpacetimeDB TypeScript bindings, browser operation IDs, and HTTP option metadata. |
| [`erp-shared`](frontend/packages/erp-shared/) | Shared ERP TypeScript types and `*CreateParams` mappers. |
| [`erp-session`](frontend/packages/erp-session/) | Client/server session helpers. |
| [`erp-workflows`](frontend/packages/erp-workflows/) | Workflow designer & runtime UI primitives. |
| [`api-client`](frontend/packages/api-client/) | Typed HTTP client helpers. |
| [`i18n`](frontend/packages/i18n/) | Locale catalogs (`src/locales/{en,fr,rw,sw,pt-BR-templates,rw-x-en}.json`). |
| [`offline`](frontend/packages/offline/README.md) | Offline projection runtime and helpers. |
| [`presentation-core`](frontend/packages/presentation-core/README.md) | Generated TypeScript types for presentation contracts. |

### Contracts, Codegen & Tooling

| Path | Purpose |
| --- | --- |
| [`lumiere-codegen/`](lumiere-codegen/README.md) | Rust generator emitting canonical contract IR (`v2`), reducer contracts, PG DDL/migrations, and `pg-migration-ledger/`. Contains `reducer-exposure.json`, `operation-contracts/`, `contract-operation-history.json`, and `storage-policy-manifest.json`. |
| [`erp-skills/`](erp-skills/README.md) | Built-in AI assistant skills catalog and [`evals/`](erp-skills/evals/README.md). |
| [`scripts/`](scripts/README.md) | Build, codegen, contract release, manifest verification, i18n checks, Railway ops, and CI guardrails (tests in `scripts/tests/`). |
| [`infra/`](infra/) | Kong gateway config (`infra/kong/kong.yml`), Railway configs (`infra/railway/`), Doppler, Mosquitto, SpacetimeDB, and identity bootstrap assets. |
| [`vendor/`](vendor/README.md) & `frontend/vendor/` | Checksum-verified vendored `lumiere-contracts` archives. |
| [`release-compatibility-manifest.json`](release-compatibility-manifest.json) | Single source of truth for pinned `lumiere-contracts` version, schema hash, PG catalog checksum, and `.env.docker.example` hash. |

---

## Common Commands

Run `make help` for the full target list.

```bash
# Materialize vendored Rust contracts before cargo commands
bash scripts/prepare-vendored-contracts-rust.sh

# Rust checks & tests
cargo check --manifest-path spacetimedb/Cargo.toml
cargo check --manifest-path spacetimedb/Cargo.toml --no-default-features
cargo test --locked -p api-server --lib
cargo test --locked -p ai-gateway

# Frontend checks
pnpm --dir frontend/web typecheck
pnpm --dir frontend i18n:check

# Contracts & manifest verification
make contracts-staging-from-pinned   # populate .contracts-staging/ from pinned tag
make check-release-compatibility     # verify release-compatibility-manifest.json
make check-codegen                   # regenerate & verify against live schema snapshot

# Local Docker stack
cp .env.docker.example .env.docker
make docker-dev                      # core stack (use docker-dev-iot for IoT)
docker compose config -q
```

### Changing SpacetimeDB Schemas or Reducer Exposure
1. Body-only edits to existing reducers/tables do **not** change the schema hash and do not need a contract release.
2. Adding/changing a table, reducer signature, `SpacetimeType`, `lumiere-codegen/reducer-exposure.json`, or `lumiere-codegen/operation-contracts/*.json` requires publishing and pinning a new `lumiere-contracts` tag with the CircleCI [`release-contracts` action](docs/guides/circleci.md#running-something-by-hand) (serialized globally and guarded against published migration lineage by `scripts/verify-published-migrations.py`).
3. New durable PostgreSQL tables must be promoted sequentially in [`lumiere-codegen/pg-migration-ledger/`](lumiere-codegen/pg-migration-ledger/README.md) before release.

---

## Documentation Index

See [`docs/README.md`](docs/README.md) for the full documentation map.

- **Architecture:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Local Docker Dev:** [`docs/DOCKER_DEVELOPMENT.md`](docs/DOCKER_DEVELOPMENT.md)
- **Environment Variables:** [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md)
- **Security:** [`docs/SECURITY.md`](docs/SECURITY.md)
- **Production Deployment:** [`docs/PRODUCTION_DEPLOY.md`](docs/PRODUCTION_DEPLOY.md)
- **Pilot & Ops Runbooks:** [`docs/PILOT_RUNBOOK.md`](docs/PILOT_RUNBOOK.md), [`docs/C11_OPERATIONS_RUNBOOK.md`](docs/C11_OPERATIONS_RUNBOOK.md)
- **Identity Bootstrap:** [`docs/PRODUCTION_IDENTITY_BOOTSTRAP.md`](docs/PRODUCTION_IDENTITY_BOOTSTRAP.md)
- **Modular Module Pages:** [`docs/MODULAR_MODULE_PAGES.md`](docs/MODULAR_MODULE_PAGES.md)
- **Organization Reconstruction:** [`docs/organization-reconstruction.md`](docs/organization-reconstruction.md)
- **Roadmap & Refactoring Plan:** [`docs/V1_ROADMAP.md`](docs/V1_ROADMAP.md), [`docs/plans/god-file-refactoring-plan.md`](docs/plans/god-file-refactoring-plan.md)
- **Migration Fork Evidence:** [`docs/evidence/contract-migration-forks/README.md`](docs/evidence/contract-migration-forks/README.md)
