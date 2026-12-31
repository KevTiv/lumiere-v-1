# Lumiere environment configuration

This doc summarizes how **SpacetimeDB**, **Next.js**, **api-server**, and **gateways** expect configuration. Defaults are tuned for local development; production must set explicit values.

## Variable overview

| Variable | Used by | Purpose |
|----------|---------|---------|
| `STDB_HOST` | Rust services, Next server, scripts | SpacetimeDB HTTP base URL (`https://…` or `http://…`). Also accepts `NEXT_PUBLIC_STDB_HOST` (may be `wss://` — normalized to `https://`). |
| `STDB_MODULE` | Same | Published database / module name (`spacetime publish <name>`). Also `NEXT_PUBLIC_STDB_MODULE`. |
| `NEXT_PUBLIC_STDB_HOST` / `NEXT_PUBLIC_STDB_MODULE` | Browser bundle (inlined at build) | Client-side SDK connection; must match server for the same database. |
| `STDB_SERVER_TOKEN` | Next server, api-server | JWT for HTTP SQL and admin reducer calls. |
| `STDB_FINALIZATION_TOKEN` | projection-worker | Dedicated JWT registered as `projection_worker`; used only for finalizer reducer calls and must differ from `STDB_SERVER_TOKEN`. |
| `WORKOS_CLIENT_ID` | Web and API | Enables hosted authentication; values must match. Requires `WORKOS_API_KEY` on both services, `WORKOS_COOKIE_PASSWORD` and `WORKOS_REDIRECT_URI` on web, plus `WORKOS_ISSUER` and `LUMIERE_WORKOS_ALPHA_ADMISSIONS` on API. See [alpha setup](PRODUCTION_DEPLOY.md#workos-alpha-admission). |
| `LUMIERE_ALPHA_FOUNDER_IDENTITIES` | Module compiler / production build repository variable | Exact bounded founder identity list compiled into the module; absent or malformed policy denies new tenant creation. Runtime changes do not affect a built artifact. |
| `LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL` | API runtime and module compiler / production build repository variable | Optional single `identity:source_organization_id:target_code` exception. Both boundaries must receive the same exact value. Requires exactly one active historical membership in the source and a new target code; replay and revoked-history reuse are denied. |
| `LUMIERE_API_SERVER_URL` | Next `lib/api-server-forward.ts` | Internal base URL of the Rust api-server for Next routes that still perform local side effects before proxying (e.g. `http://api-server:8082`). In development, defaults to `http://127.0.0.1:8082` if unset. |
| `LUMIERE_WHATSAPP_META_BINDINGS` | api-server | Explicit mapping of organization, company, account, WABA and phone IDs. See the [pilot setup](guides/messaging-calendar-pilot.md#set-up-a-company-number). |
| `LUMIERE_WHATSAPP_WEBHOOK_APP_SECRET` | api-server | Meta app secret for verifying WhatsApp webhook signatures. |
| `LUMIERE_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | api-server | Private challenge token for `/v1/webhooks/whatsapp/reports`. |
| `LUMIERE_WHATSAPP_META_TOKEN_<phoneNumberId>` | Next server | Server-only token per number for Meta Business SDK operations. |
| `LUMIERE_WORK_DATABASE_URL` | api-server and work-migrate | Optional PostgreSQL URL for chats, register reports, API group grants, reply receipts and calendar mappings. Specify `sslmode=require` outside local development. Run the [migration](guides/messaging-calendar-pilot.md#prepare-collaboration-storage) before enabling traffic. |
| `LUMIERE_WORK_BRIDGE_SECRET` | Next server and api-server | Shared private secret for server requests and API group proofs. Use at least 32 random bytes encoded as hex. |
| `LUMIERE_WHATSAPP_META_ENABLED`, `LUMIERE_MOMO_ENABLED` and related settings | api-server, `whatsapp-inbox-worker`, `payment-integration-worker` | WhatsApp inbox and MTN MoMo prompts, both off by default. See [tenant activation](plans/alpha-whatsapp-momo-tenant-activation.md#configuration). |
| `LUMIERE_WHATSAPP_SEND_ENABLED` | Next server, api-server | Defaults off; `1` and `true` both mean on. On api-server it allows reviewed sending from the CRM inbox. On the Next server it allows confirmed replies, API group creation, private invite retrieval and individual join approval with an eligible number. |
| `LUMIERE_CALENDAR_CONNECTIONS` | Next server | Private JSON array of delegated Google, Microsoft or iCloud credentials scoped to organization, company and user. See [calendar provisioning](guides/messaging-calendar-pilot.md#connect-a-calendar). |
| `LUMIERE_WORK_TEST_DATABASE_URL` | api-server tests | Optional isolated PostgreSQL test database. Enables integration tests with the same migration. Never point it at runtime data. |
| `AI_GATEWAY_URL` | api-server | Internal AI gateway base URL. Required in production; must not be `localhost`. |
| `LUMIERE_PROJECTION_LAG_BUDGET_SECS` | api-server, projection-worker | Maximum tolerated age/outage interval before projection becomes unhealthy and active ERP readiness fails; defaults to 300 seconds. |
| `LUMIERE_PROJECTION_RETRY_MAX_SECS` | projection-worker | Maximum exponential retry delay after projection transport/application failures; defaults to 60 seconds. |
| `LUMIERE_FINALIZATION_RETRY_MAX_SECS` | projection-worker finalizer | Maximum exponential retry delay after finalization failures; defaults to 60 seconds. |
| `STDB_TOKEN` | ai-gateway | AI service token for the SpacetimeDB HTTP API. |
| `STDB_IOT_GATEWAY_TOKEN` | iot-gateway | Dedicated identity registered as `iot_gateway` for every organization served; must not reuse the owner or another worker token. |
| `AI_CERTIFICATION_STDB_TOKEN` | ai-gateway | Dedicated SpacetimeDB token whose identity alone may claim and complete certification jobs. Required with `AI_CERTIFICATION_RUNTIME_HASH`. |
| `AI_CERTIFICATION_RUNTIME_HASH` | ai-gateway | Immutable executor build/profile digest (`sha256:` plus 64 lowercase hex characters). Required with `AI_CERTIFICATION_STDB_TOKEN`. |
| `AI_SPEND_READ_STDB_TOKEN` | ai-gateway | Dedicated identity registered as `ai_spend_reader` for the sender-scoped H5b read views; must differ from `STDB_TOKEN` and `AI_CERTIFICATION_STDB_TOKEN`. Never grant this identity database-owner access. |

### AI gateway (`ai-gateway`)

| Variable | Purpose |
|----------|---------|
| `EMBEDDING_PROVIDER` | Unified Qdrant embed backend: `ollama` (default), `mistral`, or `gemini` |
| `MISTRAL_API_KEY` / `GOOGLE_API_KEY` | Provider keys for LLM + embed when configured on `AiAgent` or `EMBEDDING_PROVIDER` |
| `OLLAMA_URL` | Local Ollama for embed, vision, and chat |
| `KONG_LLM_URL` | Optional internal Kong AI route for LLM chat (else direct provider HTTP) |
| `KONG_LLM_READINESS_URL` | Optional exact non-generative Kong readiness endpoint; probed with `KONG_LLM_SERVICE_TOKEN` when set |
| `LUMIERE_AI_GATEWAY_INTERNAL_SECRET` | BFF → gateway auth header |
| `AI_CERTIFICATION_POLL_SECS` | Certification queue poll interval; defaults to `5` |
| `AI_CERTIFICATION_BATCH_SIZE` | Maximum jobs considered per poll; defaults to `10` |
| `AI_CERTIFICATION_TIMEOUT_SECS` | Per-adapter hard timeout, `1..=300`; defaults to `30` |

Tenant LLM provider/model selection is stored in SpacetimeDB `AiAgent` rows (Mistral, Gemini, Ollama).

## Modes

### Health semantics

The api-server exposes `GET /live` as process liveness (`GET /health` remains a compatibility
alias); it does not contact SpacetimeDB or the AI gateway. `GET /ready` returns structured
dependency diagnostics (`GET /health/ready` remains an alias) and fails closed when SpacetimeDB is unavailable. After a
proven healthy PostgreSQL probe, it may remain ready during a bounded PostgreSQL outage and
marks that response with `X-Lumiere-Degraded: postgres`; it fails after the configured lag
budget. AI availability never gates ordinary ERP readiness.
AI-gateway readiness uses Ollama's non-generative metadata endpoint and an exact
operator-supplied `KONG_LLM_READINESS_URL` when configured. Mistral, Gemini,
Unstructured, and Tavily are configuration-validated or runtime-observed;
readiness never sends a billable model/search request.

### Local SpacetimeDB (`spacetime start`)

- **Makefile:** `STDB_MODULE`, `STDB_CLOUD_MODULE`, `STDB_HOST` — see `make check-env`.
- **Web:** Point `STDB_HOST` / `NEXT_PUBLIC_STDB_HOST` at `http://127.0.0.1:3000` (or your local server). Use a JWT from `spacetime login --server-issued-login local` for `STDB_SERVER_TOKEN`.
- **Projection worker:** mint a second identity/token, register that identity as
  `projection_worker` for each organization, and set it as
  `STDB_FINALIZATION_TOKEN`. The worker refuses to start if it is missing or
  equals `STDB_SERVER_TOKEN`.

### Maincloud

- Set `STDB_HOST` / `NEXT_PUBLIC_STDB_HOST` to `https://maincloud.spacetimedb.com` (or `wss://` — it is normalized).
- Set `STDB_MODULE` and `NEXT_PUBLIC_STDB_MODULE` to your published database name.
- `make cloud-publish` builds once, publishes the CLI-optimized artifact after
  removing non-runtime name/producer metadata, validates it, and fails locally
  if it exceeds the guarded upload size.
- The standalone module release profile uses size optimization, fat LTO, one
  codegen unit, symbol stripping, and aborting panics before Binaryen runs.
- Override `STDB_REMOTE_SERVER` with a configured standalone server nickname or
  URL to use the same publish flow without Maincloud.

### Production (api-server)

When `NODE_ENV=production` or `LUMIERE_ENV=production`, **api-server** requires:

- `STDB_MODULE` or `NEXT_PUBLIC_STDB_MODULE`
- `STDB_SERVER_TOKEN`
- `AI_GATEWAY_URL` (not pointing at localhost)
- `LUMIERE_CELL_ID`
- `LUMIERE_PLACEMENT_GENERATION`
- `LUMIERE_DURABLE_STORE_ID`
- `LUMIERE_REPORT_ARTIFACT_BACKEND=s3` plus `LUMIERE_REPORT_S3_*` (`LUMIERE_REPORT_S3_ENDPOINT`, `LUMIERE_REPORT_S3_BUCKET`, `LUMIERE_REPORT_S3_REGION`, `LUMIERE_REPORT_S3_ACCESS_KEY_ID`, `LUMIERE_REPORT_S3_SECRET_ACCESS_KEY`; `LUMIERE_REPORT_S3_PREFIX` is optional)

Background workers additionally require dedicated distinct service tokens (separate from `STDB_SERVER_TOKEN`): `STDB_OWNER_REPORT_WORKER_TOKEN` for `owner-report-worker`, `STDB_WORKFLOW_WORKER_TOKEN` for `workflow-worker`, and `STDB_FINALIZATION_TOKEN` for `projection-worker`.

Run `make check-env-prod` to validate required production variables (see [`PRODUCTION_DEPLOY.md`](PRODUCTION_DEPLOY.md)).

### Staging (maincloud, non-production module)

Use a **separate** SpacetimeDB module on maincloud so staging never shares production tenant data. Treat staging like production for security (generated reducer `Exposure` contracts, real CORS, no localhost AI gateway).

| Variable | Staging value |
|----------|---------------|
| `STDB_MODULE` | Separate maincloud database name (e.g. `lumiere-staging`) — **not** the production module |
| `STDB_HOST` | `https://maincloud.spacetimedb.com` |
| `NEXT_PUBLIC_STDB_HOST` | Same as `STDB_HOST` (baked into web build) |
| `NEXT_PUBLIC_STDB_MODULE` | Same as `STDB_MODULE` (baked into web build) |
| `LUMIERE_ENV` | `staging` (optional; api-server production checks also accept `NODE_ENV=production` with a non-prod module) |
| `CORS_ORIGINS` | Staging web origin (e.g. `https://staging.example.com`) |
| `NEXT_PUBLIC_APP_URL` | Staging browser origin (same host as CORS entry) |

**Publish flow:**

```bash
# Point .env / compose at staging STDB_MODULE, then:
spacetime login
spacetime publish lumiere-staging --module-path spacetimedb --server maincloud
make check-env-prod   # validate staging .env (STDB_MODULE, tokens, AI_GATEWAY_URL, CORS, etc.)
docker compose up --build
```

Or use Makefile cloud targets with overrides:

```bash
make publish-cloud STDB_MODULE=lumiere-staging STDB_CLOUD_MODULE=lumiere-staging
```

For a standalone remote server, supply the server explicitly:

```bash
make cloud-publish \
  STDB_REMOTE_SERVER=https://stdb.example.com \
  STDB_CLOUD_MODULE=lumiere-production
```

**Data and seeding:** staging uses its own module — no production data. Seed tenants via the normal onboarding flow (`/onboarding` → `POST /api/bootstrap/tenant`). Do **not** rely on `seed_dev_data` on generic `/api/call` (blocked by generated `Exposure` contracts); use the dedicated bootstrap route (see [`PILOT_RUNBOOK.md`](PILOT_RUNBOOK.md) §2.1).

## Realtime WebSocket (web app)

Kong/reverse-proxy deployments use same-origin realtime by default: `wss://<current-host>/v1/realtime/ws`. Plain Next.js development on `localhost:3000` still falls back to `ws://127.0.0.1:8082/v1/realtime/ws`.

Set `NEXT_PUBLIC_REALTIME_WS_URL` for an explicit websocket URL, or `NEXT_PUBLIC_API_GATEWAY_URL` only when the browser should connect directly to an api-server origin instead of the same-origin Kong front door.

## PostHog (product analytics)

Client and server use the **same project API key** (from [Project settings](https://eu.posthog.com/settings/project)). The Next.js app reverse-proxies ingestion through `/ingest/*` (see `next.config.mjs`); set hosts to match your PostHog region (EU vs US).

| Variable | Where | Purpose |
|----------|--------|---------|
| `NEXT_PUBLIC_POSTHOG_TOKEN` | Browser + Next server | Project API key (required for any analytics in non-local builds that should report). |
| `NEXT_PUBLIC_POSTHOG_HOST` | Build-time rewrites + browser | Ingestion API origin, e.g. `https://eu.i.posthog.com` or `https://us.i.posthog.com`. Defaults to EU in `next.config.mjs` when unset. |
| `NEXT_PUBLIC_POSTHOG_ASSETS_HOST` | Build-time rewrites only | Static/array CDN, e.g. `https://eu-assets.i.posthog.com`. Inferred from `NEXT_PUBLIC_POSTHOG_HOST` when unset (eu vs us). |
| `NEXT_PUBLIC_POSTHOG_UI_HOST` | Client init | PostHog **app** URL for toolbar/session links, e.g. `https://eu.posthog.com`. Defaults to `https://eu.posthog.com`. |
| `POSTHOG_KEY` or `POSTHOG_API_KEY` | Server only (optional) | Overrides `NEXT_PUBLIC_POSTHOG_TOKEN` for `posthog-node` in API routes so you can keep one public key for the client and a separate key only on the server—omit to reuse the public token. |
| `POSTHOG_HOST` | Server only (optional) | Overrides `NEXT_PUBLIC_POSTHOG_HOST` for server-side capture. |

If `NEXT_PUBLIC_POSTHOG_TOKEN` is unset, the web app skips PostHog initialization and event helpers no-op (useful for local dev without a token).

Server routes call `captureServerEvent` in `lib/posthog-server.ts`, which flushes after each event (serverless-safe).

## Backup and export

SpacetimeDB CLI has **no** `backup` / `restore` / `dump` subcommands. Operators rely on hosted dashboard expectations (maincloud), local filesystem copy, and Lumiere’s partial tenant export.

| Mechanism | Scope | Restore |
|-----------|--------|---------|
| Maincloud dashboard | Module-level (hosted) | Contact SpacetimeDB — not documented in-repo |
| Local `E2E_STDB_DATA_DIR` tarball | Entire local SpacetimeDB data dir | Filesystem replace after `spacetime stop` (dev only) |
| `POST /v1/admin/organizations/{id}/export` | 13 org-scoped tables (see [`PILOT_RUNBOOK.md`](PILOT_RUNBOOK.md) §3.4) | **None** — archive / support only |
| [`scripts/backup-stdb.sh`](../scripts/backup-stdb.sh) | Logs + manifest; optional local data tar + tenant JSON | Same as above |

**Script env vars** (optional tenant JSON):

| Variable | Purpose |
|----------|---------|
| `BACKUP_DIR` | Output directory (default `./.tmp/stdb-backups`) |
| `BACKUP_ORG_ID` | Organization ID for admin export |
| `BACKUP_SESSION_TOKEN` | Superuser SpacetimeDB JWT (`Authorization: Bearer …`) |
| `LUMIERE_API_SERVER_URL` | api-server base for export curl (default `http://127.0.0.1:8082`) |
| `E2E_STDB_DATA_DIR` | Local SpacetimeDB data path (default `~/.local/share/spacetime/data`) |

**Limitations:** export is not a full module dump; large orgs may hit HTTP SQL limits; `product_product` is not a table name (export uses `product`). Do not treat export JSON as a DR restore source without a dedicated import pipeline ([prod-ops-export-v2] mission).
