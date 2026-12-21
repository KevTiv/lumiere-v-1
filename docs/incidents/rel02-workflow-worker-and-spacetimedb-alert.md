# REL-02 Incident Diagnosis: `workflow-worker` Rollout Failure and SpacetimeDB Alert

**Observed:** 20 December 2026  
**Railway project:** `reasonable-optimism` (`cc695d4b-030c-43e3-bbd6-a41095b09257`, environment `production` / `dbeb35da-dcc5-43bb-ad1d-0066aa530199`)  
**Source baseline:** `b17b3c2b08d24b1f8469bddaa4440e207e3e2a41`  
**Affected rollouts:** GitHub Actions runs `50610272212` (deployment `861dbae1-d59e-4d9e-9963-5444af5da278`) and `50654681708` (deployment `0fd043dc-44ad-4924-8ac9-98ef8511cf8b`).

## 1. Root cause of `workflow-worker` rollout failure and service version skew

### Serving vs. candidate revision comparison

- **Last healthy serving deployment:** `c5269106-683b-43d1-b645-4164445bf03b` (`2026-12-19T21:50:07Z`, image `ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:8a0e8523...`).
- **Failed candidate deployments:** `861dbae1-d59e-4d9e-9963-5444af5da278` (`11:18Z`) and `0fd043dc-44ad-4924-8ac9-98ef8511cf8b` (`17:26Z`, image `ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:0934ff00...`).
- **Observed failure stage:** Railway HTTP healthcheck (`GET /health/ready`, timeout `300s`).

### Direct log evidence

Both `workflow-worker` and `spacetimedb` logged the exact failure on every 15-second poll cycle immediately after container start:

- `workflow-worker`:
  ```text
  INFO  api_server::workflow_worker: workflow worker listening port=8093 dispatch_enabled=false
  ERROR api_server::workflow_worker: workflow worker cycle failed error=SpacetimeDB HTTP 400 Bad Request: The literal expression `Pending` cannot be parsed as type `(pending: () | fired: () | cancelled: ())`
  ```
- `spacetimedb`:
  ```text
  WARN crates/client-api/src/lib.rs:167: The literal expression `Pending` cannot be parsed as type `(pending: () | fired: () | cancelled: ())`
  ```

### Cause

Commit `5417d834` (merged in PR `#597`) added SQL string-literal filters against three SpacetimeDB `#[derive(SpacetimeType)]` sum-type enum columns in `workflow-worker` discovery:

1. `api-server/src/workflow_worker/mod.rs`: `SELECT organization_id, status FROM workflow_timer WHERE status = 'Pending' LIMIT 1000` (`WorkflowTimerStatus`)
2. `api-server/src/workflow_worker/mod.rs`: `SELECT organization_id, status FROM workflow_outbox WHERE status = 'AwaitingDelivery' LIMIT 1000` (`WorkflowOutboxStatus`)
3. `api-server/src/workflow_worker/schedules.rs`: `SELECT id, organization_id, status, metadata FROM workflow_version WHERE status = 'Published' LIMIT 1000` (`WorkflowVersionStatus`)

SpacetimeDB SQL cannot parse string literals into algebraic sum types. Because `resolve_org_ids` failed on every poll cycle, `worker_ready` remained `false`, `/health/ready` returned `503 Service Unavailable`, Railway failed the deployment at the 300-second healthcheck deadline, and the previous worker revision (`c5269106`) remained online.

Because `release-railway-stack.yml` aborts on Phase 8 failure, Phases 1–7 (`spacetimedb-publisher`, `storage-migrate`, `chromium-worker`, `api-server`, `ai-gateway`, `projection-worker`) had already rolled forward to `b17b3c2b0`, while `workflow-worker`, `web` (Phase 10), and `api-gateway` (Phase 11) remained on the 19 December 21:50 UTC revision — directly explaining the mismatched deployment timestamps observed in Railway.

### Resolution

- Replaced the three sum-type SQL `WHERE status = '...'` discovery queries in `api-server/src/workflow_worker/mod.rs` and `api-server/src/workflow_worker/schedules.rs` with bounded primary-key window scans (`WHERE id > {after_id} AND id <= {through_id} LIMIT 1000`) and Rust-side filtering on the SATS-decoded enum values (matching `ai-gateway/src/harness/certification.rs`).
- Added unit tests asserting that discovery SQL never emits `status =` sum-type string literals and that native SATS sum-type payloads (`pending`/`fired`/`cancelled`, `awaitingDelivery`/`completed`, `draft`/`published`/`retired`) decode and filter properly.
- Readiness probes, service identity (`WORKFLOW_WORKER_SERVICE`), and additive migrations required no breaking changes.

## 2. Root cause and remediation for the SpacetimeDB Railway alert

### Live telemetry evidence (production `spacetimedb`, `7b0be922-4313-43ea-aa55-756cbaa67ec2`)

- **Runtime health:** `Online` (`dfbf720e-d403-4b30-a018-75a740309533`), zero `ERROR` log lines from `2026-12-18` through `2026-12-20`.
- **CPU:** `0.012–0.041` cores avg (limit: `2` cores).
- **Memory:** `21.9%–22.9%` of `8 GB` limit.
- **Volume `spacetimedb-data-eu` (`564617d2-e4f1-4c19-8449-177105c653d4`, `10,000 MB` mounted at `/data`):**
  - `2026-12-05`: `51.8%`
  - `2026-12-13`: `62.8%`
  - `2026-12-18`: `76.0%`
  - `2026-12-19 18:00Z`: **`80.92%` peak** (crossed Railway's `80%` volume alert threshold)
  - `2026-12-20 17:00Z`: **`78.57%`** (climbing ~`1.5%–2.5%`/day plus ~`0.4%` per module publish)
- **Secondary log noise:** Repeated `WARN crates/client-api/src/lib.rs:167` lines caused directly by the failing `workflow-worker` SQL enum query above.

### Operator remediation steps (production volume — requires explicit approval)

1. Verify latest snapshot/backup in the `spacetimedb-backups` bucket before resizing or compacting.
2. Expand the `spacetimedb-data-eu` Railway volume from `10,000 MB` to at least `25,000 MB` (or `50,000 MB`) in Railway (`update-volume` / dashboard) so utilization drops below `35%` and provides multi-month WAL/snapshot runway.
3. Audit SpacetimeDB commitlog/snapshot retention on `/data` during a scheduled maintenance window (without deleting live database state) and add an automated Railway volume monitor alerting at `70%` warning / `80%` critical.
4. Confirm `WARN crates/client-api/src/lib.rs:167` stops once the fixed `workflow-worker` revision deploys.

## 3. Staging recovery verification checklist

After merging the REL-02 fix and deploying the candidate image to staging:

1. Start `workflow-worker` and verify `GET /health/ready` transitions to `200 OK` on the first poll cycle with zero `workflow worker cycle failed` logs.
2. Schedule a workflow timer / formality job, interrupt (SIGTERM/restart) `workflow-worker` mid-cycle, restart it, and verify the timer/job fires **exactly once** (verified via `workflow_delivery_receipt` / `formal_job` revision and audit trail).
