# `api-server/` — Axum BFF, Workers & Ops CLIs

Rust/Axum backend-for-frontend serving HTTP/WebSocket APIs, session/WorkOS auth, reducer dispatch, document blobs, cold-tier PostgreSQL projections, WhatsApp/calendar bridges, receipt inspection, and background workers.

## Entry Points & Source Map

| Path | Purpose |
| --- | --- |
| [`src/main.rs`](src/main.rs), [`src/lib.rs`](src/lib.rs) | Server bootstrap (`api-server` default binary) and library exports shared by worker binaries. |
| [`src/http_app/`](src/http_app/), [`src/middleware/`](src/middleware/) | Axum router assembly, CORS, and HTTP metrics middleware. |
| [`src/routes/`](src/routes/) | Domain HTTP endpoints (auth, accounting, sales, inventory, messaging/WhatsApp, calendar bridge, imports, presentations, reports, AI, offline, admin). |
| [`src/query_exec/`](src/query_exec/) | Scoped SpacetimeDB SQL read executors with company/tenant access control. |
| [`src/cold_tier/`](src/cold_tier/) | PostgreSQL cold-tier migrations (`migrate.rs`, catalog v71), projection workers, hydration, reconciliation, and org reconstruction. |
| [`src/commands.rs`](src/commands.rs), [`src/commands/`](src/commands/) | High-level reducer command dispatch and symbolic report commands. |
| [`src/reports/`](src/reports/), [`src/document_render/`](src/document_render/) | Typed owner/financial reports, symbolic continuation reports, and CSV/XLSX/PDF rendering. |
| [`src/document_blobs.rs`](src/document_blobs.rs), [`src/document_blob_migration/`](src/document_blob_migration/) | S3/blob storage, inspection, access policy, archival, publications, and upload receipts (`src/document_*.rs`). |
| [`src/workflow_worker/`](src/workflow_worker/), [`src/workflow_reads/`](src/workflow_reads/) | Workflow outbox/timer/schedule runner and work-board read models. |
| [`src/realtime/`](src/realtime/), [`src/offline/`](src/offline/) | WebSocket subscription bridge and offline projection grant/authority logic. |
| [`src/platform_control/`](src/platform_control/), [`src/session/`](src/session/) | Platform credentials, service identities, WorkOS SSO, and session handling. |
| [`src/receipt_inspection/`](src/receipt_inspection/), [`src/rwanda_vsdc/`](src/rwanda_vsdc/) | Receipt OCR/malware scan pipeline and Rwanda VSDC fiscal integration. |

## Binaries (`src/bin/`)

| Category | Binaries |
| --- | --- |
| **HTTP BFF** | `api-server` (`src/main.rs`) |
| **Workers** | `workflow-worker`, `projection-worker`, `owner-report-worker`, `expense-integration-worker`, `project-integration-worker`, `hr-integration-worker`, `whatsapp-inbox-worker`, `receipt-worker` |
| **Operations CLIs** | `storage-migrate`, `work-migrate`, `document-blob-migrate`, `reconstruct-organization`, `c7-coverage-snapshot`, `symbolic_pilot_ops` |

## Key Commands

Run from the repository root (materialize vendored contracts first):

```bash
bash scripts/prepare-vendored-contracts-rust.sh
cargo check --locked -p api-server
cargo test --locked -p api-server --lib
make api-server-run
```
