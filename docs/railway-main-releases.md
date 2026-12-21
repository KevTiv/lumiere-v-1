# Railway releases from main

`Release main to Railway` starts after a successful push run of **both** `CI`
and `E2E smoke` on `main`. Because those workflows run in parallel, either
completion triggers `Release main to Railway`, and `scripts/verify-release-gates.py`
confirms that the latest `push` run of **both** `ci.yml` and `e2e-smoke.yml` on
`main` completed with `conclusion == "success"` for the exact candidate commit.
If the other workflow is still running, or if a browser E2E run failed, was
cancelled, is missing, or belongs to an older commit, the release does not
proceed.

It selects that tested commit, skips superseded commits, and builds the
shared Rust runtime, production SpacetimeDB publisher, Chromium worker, web,
and API gateway from that revision. Existing immutable commit images are reused
on retries. Pull requests validate images without publishing or deploying them.

Before any production writes (after image resolution, preflight, and Phase 1
infrastructure gating), `Release Railway stack` re-fetches `origin/main` to
confirm no newer commit superseded the automatic release and re-enforces
`scripts/verify-release-gates.py --mode enforce` for the exact `RELEASE_SHA`.
The ordered stack release then:

1. Gates PostgreSQL, SpacetimeDB, Kong PostgreSQL, and the AI vector store.
2. Publishes the module with data deletion disabled and verifies completion.
3. Runs PostgreSQL migrations and verifies completion.
4. Deploys Chromium, API, AI gateway, projection, and workflow workers.
5. Deploys enabled owner-report and integration workers.
6. Deploys web, then the public API gateway, with readiness checks.

Every application service uses a digest from the same main revision. Switching
web and Chromium to image sources also removes their independent repository
push triggers, so subsequent main pushes reach them through the ordered release.
The SpacetimeDB server wrapper retains its existing main source; application
module changes reach it through the publisher. PostgreSQL, Kong PostgreSQL, and Qdrant
retain their managed upstream images and persistent volumes.

Production releases share one concurrency lock, including the manual web
release. An in-progress release is never automatically cancelled. A queued
automatic release rechecks main before writes to prevent an older build from
replacing a newer release. Source promotions within a phase are serialized.

## Configuration and activation

The GitHub `production` environment must contain `RAILWAY_TOKEN`, a Railway
project token scoped to the production environment. Keep any environment review
requirements. Existing `RAILWAY_*_READINESS_URL` secrets supply additional probes;
Railway's service healthchecks and one-shot completion markers remain gates.
The public edge readiness URL is specified in the main release workflow.

AI is included because it is already active in production. Owner-report and
integration workers remain off until their credentials, automatic tenant
enrollment, and readiness endpoints are provisioned. Enable them using repository
variables `RAILWAY_ENABLE_OWNER_REPORTS=true` and `RAILWAY_ENABLE_INTEGRATIONS=true`.

### Automatic enrollment for signed-up tenants

The API reconciles active tenants against `LUMIERE_TENANT_SERVICE_IDENTITIES`
every 15 seconds. This deployment-owned JSON object maps canonical service names
to their database-verified **public identities**, for example:

```json
{
  "expense_integration_worker": "<64-character public identity>",
  "hr_integration_worker": "<64-character public identity>",
  "project_integration_worker": "<64-character public identity>",
  "owner_report_worker": "<64-character public identity>"
}
```

Use the identity bootstrap tooling to obtain the actual identities; tokens and
tenant-supplied values never belong in this map. The Railway private bootstrap
script now returns `apiVariables.LUMIERE_TENANT_SERVICE_IDENTITIES` inside its
encrypted envelope. Apply those variables to `api-server`, and keep each worker
token on its own service. Re-running bootstrap with the existing integration
tokens reuses those identities. The Doppler bootstrap also writes this map when
`api-server` is included in `DOPPLER_CONFIG_MAP_JSON`; include the complete set of
desired identity targets when generating its API configuration. Retain all
desired entries when updating the map or rotating only part of the services.

New and existing active tenants receive separate organization-scoped bindings
without editing Railway variables per signup. Enrollment retries failures and
respects placement fencing. Existing different identities require explicit
operator rotation; retired bindings stay retired. The registry checks this
atomically, including during concurrent API replicas or operator changes.
Reviewed-mail activation remains a separate reviewed operation.

Expense, HR and project workers discover their active bindings on every poll.
Remove or empty `LUMIERE_EXPENSE_WORKER_ORG_IDS`, `LUMIERE_HR_WORKER_ORG_IDS` and
`LUMIERE_PROJECT_WORKER_ORG_IDS` to include future signups automatically. These
variables remain optional restrictions for a shard; invalid or unauthorized IDs
fail readiness. An empty deployment can be ready before its first signup after
successfully authenticating and reading its binding discovery query. No external
provider connection or credentials are created by tenant enrollment.

Roll out the registry module and shared runtime together through the ordered
release. Configure the API identity map and worker credentials before enabling
the repository gates. Release preflight requires the map to contain every
selected integration/owner-report service and no longer requires a static tenant
list. Verify terminal deployment success, each worker's readiness and the
per-tenant `cold_tier_service_identity` bindings after rollout.

Make the new `lumiere-v-1-chromium-worker` GHCR package public before its first
production pull. All release packages must be anonymously readable. The
production topology also requires the dedicated `kong-postgres` service and
the `KONG_PG_*` variables described in `docs/PRODUCTION_DEPLOY.md`. Preflight
blocks a release before writes if this infrastructure is missing.

Without verified ingress CIDRs, the production manifest selects shared
per-service rate limits. All clients share each route's existing quota; sign-in
is capped at 10 requests per minute and 100 per hour across the deployment.
Kong trusts only loopback in this mode. Per-client quotas remain available
after the ingress trust configuration is verified.

The first successful automatic release performs the image-source cutover for
web and Chromium. Confirm its terminal success and deployed image digests in
Railway before treating the stack as synchronized. If Railway requires
two-factor verification for pending configuration changes, apply those changes
in its dashboard; an API or MCP token cannot perform that verification.

`Release Railway stack` remains available for explicit releases or recovery.
It accepts a main commit (or ancestor), resolves the complete image set for that
commit, verifies its exact-commit CI and E2E gates (`require_release_gates=true`
by default), and follows the same order. It fails before writes if any image is
missing, private, or from another revision. A rollback needs the complete
compatible image set and must preserve schema compatibility with live data.

## Partial-rollout recovery procedure

Because phases execute sequentially (`spacetimedb-publisher` → `storage-migrate` →
`chromium-worker` → `api-server` → `ai-gateway` → `projection-worker` →
`workflow-worker` → optional workers → `web` → `api-gateway`), a failure in a
mid-stack phase (for example, `workflow-worker` failing its `/health/ready`
check in Phase 8) leaves earlier services on the candidate digest while later
services remain on the previous serving digest.

Follow these steps to inspect and restore a coherent, compatible release without
losing data:

1. **Preserve live data and additive schemas.** Never run `spacetime publish
   --delete-data` or attempt destructive PostgreSQL down-migrations. Additive
   SpacetimeDB tables/columns and PostgreSQL migrations remain backward-compatible
   with the prior compatible application image set.
2. **Inspect active serving digests and check import pause state.**
   Resolve the target release's immutable digests (`scripts/railway-release-images.sh`)
   and run:
   ```bash
   bash scripts/railway-stack-release.sh verify-revisions \
     "api-server=$RUST_RUNTIME_IMAGE" \
     "ai-gateway=$RUST_RUNTIME_IMAGE" \
     "projection-worker=$RUST_RUNTIME_IMAGE" \
     "workflow-worker=$RUST_RUNTIME_IMAGE" \
     "chromium-worker=$CHROMIUM_IMAGE" \
     "web=$WEB_IMAGE" \
     "api-gateway=$API_GATEWAY_IMAGE"
   ```
   If the failure occurred between Phase 2b and Phase 5 resume, `LUMIERE_IMPORTS_PAUSED`
   on `api-server` will remain `true` until recovery completes and the served
   migration catalog is verified.
3. **Decide roll-forward vs. compatible rollback:**
   - **Roll-forward (preferred when a small fix restores the failing worker):**
     merge the fix to `main`, wait for both `CI` and `E2E smoke` to pass on the
     exact fix SHA, and let `Release main to Railway` bring all services to the
     new coherent digest.
   - **Restore last compatible service set (when the failing candidate must be
     evicted immediately):** resolve the last known-good ancestor `GOOD_SHA`
     whose images are backward-compatible with the applied additive schema and
     restore the skewed application services sequentially without touching
     `spacetimedb`, `spacetimedb-publisher`, or `storage-migrate`:
     ```bash
     bash scripts/railway-stack-release.sh recover-services \
       "api-gateway=$GOOD_API_GATEWAY_IMAGE" \
       "web=$GOOD_WEB_IMAGE" \
       "workflow-worker=$GOOD_RUST_RUNTIME_IMAGE" \
       "projection-worker=$GOOD_RUST_RUNTIME_IMAGE" \
       "ai-gateway=$GOOD_RUST_RUNTIME_IMAGE" \
       "api-server=$GOOD_RUST_RUNTIME_IMAGE" \
       "chromium-worker=$GOOD_CHROMIUM_IMAGE"
     ```
     `recover-services` refuses database/migration services (`spacetimedb`,
     `spacetimedb-publisher`, `storage-migrate`), promotes each application
     service to its exact immutable digest, and runs `verify-revisions` at the end.
4. **Verify readiness, migration catalog, and import pause:**
   - Probe readiness (`scripts/railway-stack-release.sh probe ...`) for API,
     workers, web, and public edge (`api-gateway`).
   - Confirm `api-server` reports the expected migration catalog (`verify-catalog`)
     and lift `LUMIERE_IMPORTS_PAUSED` (`set-import-pause api-server off`) only
     after readiness and catalog checks pass.
   - Record the incident revision, failing deployment ID, restored digests, and
     post-recovery readiness checks in the release evidence log.
