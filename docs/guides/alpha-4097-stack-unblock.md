# Alpha Org 4097 Stack Unblock & Railway Config Cleanup Runbook

Status: operator runbook only. Run these steps **after** deploying the PR that adds `scripts/renew-ai-budget-period.mjs`.

Target environment:
- Railway project: `reasonable-optimism` (`production`, project ID `cc695d4b-030c-43e3-bbd6-a41095b09257`, `europe-west4`)
- Tenant / pool: organization `4097`, company `4097`, agent `2` (`mistral-mugisha-usd5`, policy `mistral-mugisha-usd5@1`)

## Why AI Spend Admission Broke on `2026-12-01`

Org `4097` / agent `2` had an `ai_spend_budget` row provisioned only for `2026-11` and is not enrolled in `ai_managed_enrollment`. On `2026-12-01`, `ai_spend::reserve_ai_spend` rejected new reservations because no `2026-12` `ai_spend_budget` row existed.

- `scripts/provision-mistral-capabilities.mjs` intentionally refuses to write budgets.
- `scripts/provision-ai-harness.mjs` expects a full reviewed manifest, and `AI_HARNESS_MANIFEST_JSON` on Railway `ai-gateway` still pointed to org `1` / company `1` (`mistral-alpha-usd1`).
- `scripts/renew-ai-budget-period.mjs` renews a single target UTC `YYYY-MM` period for an existing active agent pool while strictly preserving its existing `limit_units`, `currency`, and latest immutable price snapshot (and refusing to create sponsored budgets for prepaid pools).

---

## Step 1: Renew `2026-12` Budget Period for Org `4097` / Agent `2`

Run from a trusted operator shell (never add `STDB_SERVER_TOKEN` to the `ai-gateway` service — `infra/railway/production-eu-services.json` requires `STDB_SERVER_TOKEN` to remain empty on `ai-gateway`).

Required shell environment variables (export from your operator vault / Railway operator context, never echo or commit):
- `STDB_HOST` (HTTPS or private/loopback SpacetimeDB origin)
- `STDB_MODULE` (production module name)
- `STDB_SERVER_TOKEN` (privileged owner/operator token with `ai_agent/write`)
- `AI_SPEND_READ_STDB_TOKEN` (dedicated `ai_spend_reader` identity bound to org `4097`)

1. **Offline plan (zero network calls, zero writes):**
   ```bash
   node scripts/renew-ai-budget-period.mjs --plan --org 4097 --agent 2 --period 2026-12
   ```

2. **Read-only live check (verifies active agent, `ai_spend_reader` binding, prior `2026-11` budget, owner config, prepaid guard, and latest price snapshots):**
   ```bash
   node scripts/renew-ai-budget-period.mjs --check --org 4097 --agent 2 --period 2026-12
   ```
   - Exits `1` with `"needsRenewal": true` and exact `"inherited"` (`currency`, `limitUnits`, `fromPeriod: "2026-11"`) + `"selectedPriceSnapshot"` when `2026-12` is missing.
   - Confirm `"limitUnits"`, `"currency"`, and `"selectedPriceSnapshot"` match the reviewed `2026-11` pool before applying.

3. **Apply renewal (idempotent):**
   ```bash
   node scripts/renew-ai-budget-period.mjs --apply --org 4097 --agent 2 --period 2026-12
   ```
   - First tries `ensure_ai_managed_allowance([4097, 2])` (zero new price snapshot if the org is platform-enrolled).
   - For org `4097` (manually provisioned, not platform-enrolled), falls back to `configure_ai_spend` with the exact existing `currency`, `limit_units`, and latest price snapshot, then reads back `ai_spend_budget_read` and `ai_spend_price_snapshot_read` to confirm `limit_units` is preserved and `settled_units == 0`.

4. **Confirm idempotent readback (must exit `0` with `"needsRenewal": false`):**
   ```bash
   node scripts/renew-ai-budget-period.mjs --check --org 4097 --agent 2 --period 2026-12
   ```

> For future months (e.g. `2027-01`), run the same `--check` / `--apply` sequence before month rollover (or omit `--period` to target the current UTC month).

---

## Step 2: Upgrade Railway `qdrant` to `v1.17.0`

`ai-gateway/Cargo.toml` pins `qdrant-client = "~1.17.0"`, which requires Qdrant server `1.16.x` or `1.17.x`. Follow [qdrant-1.17-cutover-runbook.md](./qdrant-1.17-cutover-runbook.md):

1. **Recommended (Option A — fresh `v1.17.0` + reindex):**
   - Deploy a fresh `qdrant/qdrant:v1.17.0` service/volume in `reasonable-optimism` (`production`, `europe-west4`) with its own API key while keeping the existing `1.12.6` instance intact for rollback.
   - Verify collection initialization (`ensure_collection`) and `GET /collections/<name>` reports green status with the expected vector size and cosine distance.
   - Update `QDRANT_URL` (and `QDRANT_API_KEY` if rotated) on `ai-gateway`, redeploy `ai-gateway`, and confirm `/health` + retrieval work.
   - Re-index company records using the normal write path, UI AI settings reindex, or capped `gateway reindex-company --check/--apply` per [qdrant-1.17-cutover-runbook.md](./qdrant-1.17-cutover-runbook.md#operator-reindex).
   - Retire the old `1.12.6` service only after confirming zero queue backlog and one clean release cycle.
2. **Alternative (Option B — staged in-place upgrade):**
   - Only if existing vectors must be preserved in place: snapshot every collection and upgrade one minor at a time (`1.12.6 -> 1.13.x -> 1.14.x -> 1.15.x -> 1.16.x -> 1.17.0`). Never skip a minor version.

---

## Step 3: Clean Up Railway Environment Variable Drift

All changes below align Railway service variables with `infra/railway/production-eu-services.json` and the deployed binaries.

### 3a. Fix stale `AI_HARNESS_MANIFEST_JSON` on `ai-gateway`

`AI_HARNESS_MANIFEST_JSON` on `ai-gateway` currently points to org `1` / company `1` (`mistral-alpha-usd1`), which is stale and causes `provision-ai-harness.mjs --env` to target the wrong tenant.

- Replace `AI_HARNESS_MANIFEST_JSON` with the reviewed org `4097` / company `4097` (`mistral-mugisha-usd5`, policy `mistral-mugisha-usd5@1`) manifest JSON (or unset it on `ai-gateway` if manifests are kept solely in operator runbooks/files — `ai-gateway` does not read `AI_HARNESS_MANIFEST_JSON` at runtime).
- Verify with an offline plan before any `provision-ai-harness.mjs` use:
  ```bash
  node scripts/provision-ai-harness.mjs --plan --env
  ```
- Confirm `ai-gateway` still satisfies `infra/railway/production-eu-services.json`:
  - `LUMIERE_BIN=gateway`, `LUMIERE_ENV=production`
  - `STDB_TOKEN` and `AI_SPEND_READ_STDB_TOKEN` are distinct secrets
  - `KONG_LLM_URL` and `STDB_SERVER_TOKEN` remain **empty**

### 3b. Remove stale `LUMIERE_AI_ENABLED` from `api-server` (keep AI gating on `web`)

`LUMIERE_AI_ENABLED` is read only by `frontend/web/lib/ai-gateway-server.ts` (the `web` service). `api-server` does not read `LUMIERE_AI_ENABLED`; it requires `AI_GATEWAY_URL` (internal non-localhost URL) in production (`api-server/src/config.rs`).

- On **`api-server`**:
  - Remove the stale `LUMIERE_AI_ENABLED` variable so operators do not mistake it for a server-side toggle.
  - Confirm `AI_GATEWAY_URL` points to the internal Railway `ai-gateway` origin (e.g. `http://ai-gateway.railway.internal:8080`, no trailing slash).
- On **`web`**:
  - Confirm `LUMIERE_AI_ENABLED` is `true` (or unset — `resolveAiGatewayBaseUrl()` disables AI only when set to `false`, `0`, `off`, or `disabled`).
  - Confirm `LUMIERE_AI_GATEWAY_URL` (or `AI_GATEWAY_URL`) and `LUMIERE_AI_GATEWAY_INTERNAL_SECRET` match `ai-gateway`.

---

## Step 4: Optional Service & CI Toggles

### 4a. `owner-report-worker` (`RAILWAY_ENABLE_OWNER_REPORTS`)

Per `infra/railway/production-eu-services.json`, `owner-report-worker` is optional and gated by `RAILWAY_ENABLE_OWNER_REPORTS`:
- **To keep disabled** (default when owner reports are not active in alpha): keep `RAILWAY_ENABLE_OWNER_REPORTS=false` in release/preflight inputs and leave `owner-report-worker` scaled down or omitted.
- **To enable**: set `RAILWAY_ENABLE_OWNER_REPORTS=true`, ensure `api-server` has `LUMIERE_TENANT_SERVICE_IDENTITIES` including `owner_report_worker` and `STDB_SERVER_TOKEN`, and verify `railway-production-preflight.sh` passes before deploying.

### 4b. `.github/workflows/grounded-chat-nightly.yml`

The nightly grounded chat acceptance workflow runs daily at `03:17 UTC` on `main` (and via manual `workflow_dispatch`) against GitHub `production` environment variable `vars.AI_CHAT_ACCEPTANCE_URL` (`node scripts/verify-grounded-chat.mjs --nightly`).

- **After Steps 1–3 complete**: trigger `Grounded chat acceptance` via `workflow_dispatch` (leave `release_sha` blank to verify the current production manifest, or supply the deployed `web` SHA) and confirm the job passes green.
- **If acceptance fixtures or `vars.AI_CHAT_ACCEPTANCE_URL` are intentionally offline during maintenance**: pause the workflow in GitHub Actions UI (`Disable workflow`) until the stack is back online, then re-enable and run one manual `workflow_dispatch` check.

---

## Post-Change Verification Checklist

- [ ] `node scripts/renew-ai-budget-period.mjs --check --org 4097 --agent 2 --period 2026-12` exits `0` with `needsRenewal: false`, `limitUnits` unchanged from `2026-11`, and `prepaidCheck` verified.
- [ ] Qdrant responds on `v1.17.0` (or `1.16.x`/`1.17.x`) and `ai-gateway` logs show zero SDK version incompatibility warnings/errors.
- [ ] `ai-gateway` has no stale org `1` `AI_HARNESS_MANIFEST_JSON` and keeps `STDB_SERVER_TOKEN` and `KONG_LLM_URL` empty.
- [ ] `api-server` no longer carries unused `LUMIERE_AI_ENABLED`, and `web` resolves `ai-gateway` cleanly.
- [ ] One authenticated chat / report-analysis check in org `4097` / company `4097` settles cleanly against the `2026-12` budget row (or `grounded-chat-nightly.yml` `workflow_dispatch` passes).
