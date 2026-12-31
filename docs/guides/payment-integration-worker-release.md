# Payment Integration Worker Release Readiness Guide (PAY-02)

This guide covers safe production rollout, opt-in schema migration, explicit worker identity, health/readiness probes, polling cadence, signed callback verification, and rollback for `payment-integration-worker`.

## Safety Guarantees

1. **Off-by-default runtime & migration:** Both `LUMIERE_PAYMENT_WORKER_ENABLED` and `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION` default to `false` (`0`). Deploying the binary without opting in will never mutate PostgreSQL schemas or dispatch provider traffic.
2. **Manual payment entry independence:** Manual payment creation, posting, invoice allocation, and bank statement reconciliation remain 100% available even when `payment-integration-worker` is disabled, unmigrated, or when external mobile-money providers (MTN MoMo, Airtel Money, M-Pesa) are unreachable.
3. **Exact-once verified transactions:** Provider callbacks are never trusted blindly. Signed callbacks (HMAC-SHA256 + timestamp replay window) and per-connection URL tokens trigger active status verification against the provider API, with canonical `(connection_id, provider_reference)` and `event_key` deduplication so duplicate callbacks, delayed callbacks, missing callbacks (polling catch-up), and worker restarts produce **exactly one** verified transaction per provider reference.

## Required Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `LUMIERE_PAYMENT_WORKER_ENABLED` | `0` (off) | Must be set to `1` to run the live polling & callback verification worker loop. |
| `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION` | `0` (off) | Must be set to `1` when executing `payment-integration-worker --migrate`. |
| `LUMIERE_MOMO_ENABLED` | `0` (off) | Enables mobile-money direct API transport in `api-server` and worker. |
| `LUMIERE_PAYMENT_WORKER_IDENTITY` | `payment-integration-worker` | Explicit ASCII worker identity (`a-z`, `0-9`, `-`, `_`, `.`, `@`, max 96 chars) logged and embedded in lease tokens and probe reports. |
| `STDB_PAYMENT_WORKER_TOKEN` | (fallback: `STDB_SERVER_TOKEN`) | SpacetimeDB executor token. `api-server` registers the identity of its own `STDB_SERVER_TOKEN` as the wallet's one active `PaymentProviderPrincipal`, so leave this unset or use that same token; a different identity cannot record payment results. |
| `LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY` | (required) | 64-hex (32-byte) AES-256-GCM key dedicated to `lumiere_payments` secrets. |
| `LUMIERE_PAYMENT_WORKER_PORT` | `8096` | HTTP probe port for `/health` and `/health/ready`. |
| `LUMIERE_PAYMENT_WORKER_POLL_INTERVAL_MS` | `2000` | Idle polling cadence in milliseconds (clamped `250..=60000`). |
| `LUMIERE_PAYMENT_WORKER_MAX_BACKOFF_SECS` | `1800` | Bounded retry backoff cap in seconds (`10, 30, 60, 180, 600, 1800`, clamped `30..=3600`). |
| `LUMIERE_PAYMENT_WORKER_JOB_TIMEOUT_SECS` | `45` | Per-webhook / per-poll verification timeout (clamped `5..=120`). |
| `LUMIERE_PAYMENT_CALLBACK_MAX_SKEW_SECS` | `300` | Maximum allowed timestamp skew for signed callbacks (clamped `30..=3600`). |

## Live Provider Gates (PAY-05)

Live execution for each provider stays gated OFF by default until separately authorized field tests are recorded:

- MTN MoMo: `LUMIERE_MOMO_LIVE_COLLECTION_ENABLED=1`
- Airtel Money: `LUMIERE_AIRTEL_LIVE_COLLECTION_ENABLED=1`
- M-Pesa: `LUMIERE_MPESA_LIVE_COLLECTION_ENABLED=1`
- Outbound Payouts (PAY-04): `LUMIERE_PAYMENT_PAYOUTS_LIVE_ENABLED=1`

## Rollout Procedure

### 1. Opt-in Schema Migration

Run the explicit one-shot migration using a migration-privileged PostgreSQL connection:

```bash
LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION=1 \
DATABASE_URL="$MIGRATION_DATABASE_URL" \
  payment-integration-worker --migrate
```

Running `--migrate` without `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION=1` fails closed without modifying the database.

### 2. Pre-flight Release Readiness Verification

Verify schema checksum lineage, encryption key format, explicit identity, and env gates before enabling traffic:

```bash
LUMIERE_PAYMENT_WORKER_ENABLED=1 \
LUMIERE_MOMO_ENABLED=1 \
LUMIERE_PAYMENT_WORKER_IDENTITY="payment-worker-prod-1" \
  payment-integration-worker --check-readiness
```

The command prints a structured JSON `WorkerReadinessSnapshot` and exits `0` only when all preconditions pass.

### 3. Start Worker & Monitor Probes

Start the worker process with `LUMIERE_PAYMENT_WORKER_ENABLED=1` and configure orchestrator probes:

- **Liveness:** `GET http://<worker>:8096/health` — returns `200 OK` with `workerId`, `service`, and `manualPaymentEntryAvailable: true`.
- **Readiness:** `GET http://<worker>:8096/health/ready` — returns `200 OK` only when schema is verified, encryption key is configured, runtime is enabled, and consecutive errors are below threshold (`5`); returns `503 Service Unavailable` otherwise.

## Failure Modes & Rollback

- **Provider outage / unreachable:** Poll attempts reschedule under bounded backoff (`bounded_poll_backoff_secs`) without losing pending intents; readiness degrades to `503` after consecutive transport errors while manual payment entry stays unaffected.
- **Worker crash / restart mid-lease:** PostgreSQL `lease_until` expires after 60 seconds, allowing a newly started worker identity to reclaim the item and verify idempotently without creating duplicate transactions.
- **Instant rollback:** Set `LUMIERE_PAYMENT_WORKER_ENABLED=0` and stop the worker service. Manual payment entry and existing ledger data remain fully operational.
