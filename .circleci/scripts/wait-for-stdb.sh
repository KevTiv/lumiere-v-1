#!/usr/bin/env bash
set -euo pipefail
for _ in {1..60}; do
  if curl -fsS -X POST http://127.0.0.1:3000/v1/identity >/dev/null; then exit 0; fi
  sleep 1
done
cat "$RUNNER_TEMP/stdb.log" >&2 || true
echo "Standalone SpacetimeDB did not become ready" >&2
exit 1
