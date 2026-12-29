#!/usr/bin/env bash
set -euo pipefail
docker run --detach --name postgres --publish 5432:5432 \
  --env POSTGRES_DB=lumiere --env POSTGRES_USER=lumiere --env POSTGRES_PASSWORD=lumiere \
  postgres:18
# The image restarts once after initialization, so probe over TCP: the
# temporary initialization server only listens on the Unix socket.
for _ in {1..60}; do
  if docker exec postgres pg_isready --quiet -h 127.0.0.1 -U lumiere -d lumiere; then
    if ! command -v psql >/dev/null 2>&1; then
      sudo apt-get update -qq
      sudo apt-get install -y -qq postgresql-client
    fi
    exit 0
  fi
  sleep 1
done
docker logs postgres >&2
exit 1
