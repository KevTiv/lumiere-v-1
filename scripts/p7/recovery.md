# P7 recovery checks

Use Python 3.12 on Linux in a disposable local environment. These checks cover worker availability and C7 report consistency. A passing result alone cannot certify business durability.

## Projection outage

Start a fresh local test PostgreSQL on port 5432, plus isolated STDB with drill-only data. Use a private test host without forwarded ports. Never supply production credentials or share the listener. Only clients connecting to this new listener experience a fault.

1. Run `python3 scripts/p7/recovery.py outage --disposable --pg-port 5432` interactively.
2. Start a dedicated projection worker with `PG_HOST=127.0.0.1 PG_PORT=15432 LUMIERE_PROJECTION_WORKER_PORT=8096` and its disposable module and database configuration. Verify it connects through the proxy and responds on both health routes.
3. Press Enter in the proxy terminal. The test drops existing connections, refuses reconnects until readiness returns 503, restores forwarding and requires new upstream traffic plus a 200 response. Worker liveness must remain 200. Each phase times out after 90 seconds by default.
4. Save the JSON timings. Stop the test worker before terminating the proxy. A failed probe exits the proxy, so shut down the test worker in that case too. Use fresh containers for another trial.

This interrupts only the worker's PostgreSQL connection. It does not simulate API disconnection, control a production service or prove exactly-once effects. Run C5 finalization and C9 isolation separately in their guarded topologies.

## C7 reports

Follow [organization reconstruction](../../docs/organization-reconstruction.md) on a fresh isolated fixture. Use a new C7_EVIDENCE_DIR, default report names and no report reuse. Require the upstream drill to pass before running the extra consistency check.

```sh
set -eu
export C7_EVIDENCE_DIR="$(mktemp -d)"
bash scripts/c7-all-module-reconstruction-drill.sh "$ORG_ID"
contracts="$(bash scripts/resolve-pinned-contracts.sh)"
python3 scripts/p7/recovery.py verify "$C7_EVIDENCE_DIR" "$contracts/manifests/reconstruction-manifest.json" "$ORG_ID"
```

The check requires both the resumed and repeated run to match the coverage watermark, organization and pinned table count. Keep the reports private. Separately compare external acknowledged receipts after restore and classify any pending tail before certifying zero loss.

Run `python3 -B -m unittest discover -s scripts/p7 -p recovery_test.py` for the local socket and report regression tests.
