#!/bin/sh
set -eu

root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

render() {
  KONG_DECLARATIVE_TEMPLATE="$root/infra/kong/kong.yml" \
  KONG_DECLARATIVE_CONFIG="$tmp/kong.yml" \
  CORS_ORIGIN=https://erp.example.test \
    sh "$root/infra/kong/render-config.sh" --render-only
}

render

assert_contains() {
  expected="$1"
  if ! grep -Fq -- "$expected" "$tmp/kong.yml"; then
    echo "render-kong-config test: missing $expected" >&2
    exit 1
  fi
}

assert_contains 'url: http://web.railway.internal:3000'
assert_contains 'url: http://web.railway.internal:3000/api/query'
assert_contains 'url: http://web.railway.internal:3000/api/import-tasks'
assert_contains 'url: http://web.railway.internal:3000/api/history'
assert_contains 'url: http://web.railway.internal:3000/api/operations'
assert_contains 'url: http://web.railway.internal:3000/api/compat/reducer'
assert_contains 'url: http://api-server.railway.internal:8080/v1/realtime'
assert_contains 'url: http://api-server.railway.internal:8080/health/ready'
assert_contains '- /api/operations'
assert_contains '- /api/history'
assert_contains '- /api/import-tasks'
assert_contains '- /api/compat/reducer'
assert_contains 'policy: cluster'
assert_contains "- /health/ready"
assert_contains "body: '{\"status\":\"ok\",\"service\":\"api-gateway\"}'"

# A prefix with strip_path and a service path appends the remaining text
# as a new segment, breaking directory, version and activity requests.
sales="$(sed -n '/^  - name: api-sales$/,/^    plugins:/p' "$tmp/kong.yml")"
for line in '    url: http://web.railway.internal:3000' '          - /api/sales' '        strip_path: false'; do
  if ! printf '%s\n' "$sales" | grep -Fxq -- "$line"; then
    echo "render-kong-config test: sales and workbook paths must reach the web service unchanged" >&2
    exit 1
  fi
done

if grep -Eq '__[A-Z0-9_]+__' "$tmp/kong.yml"; then
  echo 'render-kong-config test: unresolved placeholder' >&2
  exit 1
fi

if grep -Eq 'policy: redis|^[[:space:]]+redis:' "$tmp/kong.yml"; then
  echo 'render-kong-config test: Redis rate limiting remains enabled' >&2
  exit 1
fi

if WEB_UPSTREAM_HOST='web.railway.internal;bad' \
  KONG_DECLARATIVE_TEMPLATE="$root/infra/kong/kong.yml" \
  KONG_DECLARATIVE_CONFIG="$tmp/invalid.yml" \
    sh "$root/infra/kong/render-config.sh" --render-only 2>/dev/null; then
  echo 'render-kong-config test: unsafe host was accepted' >&2
  exit 1
fi

reject_startup() {
  expected="$1"
  shift
  if env KONG_DECLARATIVE_TEMPLATE="$root/infra/kong/kong.yml" \
    KONG_DECLARATIVE_CONFIG="$tmp/rejected.yml" \
    KONG_PG_HOST=kong-postgres KONG_PG_PASSWORD=test-only \
    "$@" sh "$root/infra/kong/render-config.sh" kong docker-start \
    >"$tmp/rejected.log" 2>&1; then
    echo 'render-kong-config test: unsafe startup was accepted' >&2
    exit 1
  fi
  grep -Fq "$expected" "$tmp/rejected.log"
}

reject_startup 'PostgreSQL is required' KONG_DATABASE=off
reject_startup 'verified ingress proxy CIDRs' LUMIERE_ENV=production KONG_TRUSTED_IPS=
reject_startup 'globally trusted proxy range' LUMIERE_ENV=production KONG_TRUSTED_IPS='0.0.0.0/0'
reject_startup 'globally trusted proxy range' LUMIERE_ENV=production KONG_TRUSTED_IPS='192.0.2.0/24, ::/0'
reject_startup 'rate limit scope must be ip or service' LUMIERE_GATEWAY_RATE_LIMIT_SCOPE=header

LUMIERE_GATEWAY_RATE_LIMIT_SCOPE=service render
assert_contains 'limit_by: service'
if grep -Fq 'limit_by: ip' "$tmp/kong.yml"; then
  echo 'render-kong-config test: shared limits still depend on client IP' >&2
  exit 1
fi

echo 'render-kong-config test: ok'
