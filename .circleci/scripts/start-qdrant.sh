#!/usr/bin/env bash
set -euo pipefail
docker run --detach --name qdrant --publish 6333:6333 --publish 6334:6334 qdrant/qdrant:v1.17.0
for _ in {1..30}; do
  if curl --fail --silent http://127.0.0.1:6333/healthz >/dev/null; then exit 0; fi
  sleep 1
done
docker logs qdrant >&2
exit 1
