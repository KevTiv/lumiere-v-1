#!/usr/bin/env bash
# Validate production environment variables for Lumiere ERP (docker-compose + runtime).
# Exit 0 when all required vars are set; exit 1 with a summary when any are missing.
#
# Usage:
#   scripts/check-prod-env.sh           # strict — used by `make check-env-prod`
#   scripts/check-prod-env.sh --list    # print checklist only (no validation)
#
# Loads (if present, without overriding existing exports):
#   .env .env.local api-server/.env.local frontend/web/.env.local

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIST_ONLY=0
if [[ "${1:-}" == "--list" ]]; then
  LIST_ONLY=1
fi

load_env_file() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  local line key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    # Trim leading whitespace.
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "$line" == *=* ]] || continue
    key="${line%%=*}"
    val="${line#*=}"
    # Validate identifier syntax so invalid lines are ignored safely.
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    # Do not overwrite variables already set in the caller's environment or earlier files.
    [[ -n "${!key+x}" ]] && continue

    if [[ "$val" =~ ^\"(.*)\"[[:space:]]*$ ]]; then
      val="${BASH_REMATCH[1]}"
      val="${val//\\\"/\"}"
      val="${val//\\\$/\$}"
      val="${val//\\n/$'\n'}"
      val="${val//\\r/$'\r'}"
      val="${val//\\t/$'\t'}"
      val="${val//\\\\/\\}"
    elif [[ "$val" =~ ^\'(.*)\'[[:space:]]*$ ]]; then
      val="${BASH_REMATCH[1]}"
    else
      # Strip inline comment only when preceded by whitespace on unquoted values.
      val="${val%%[[:space:]]#*}"
      [[ "$val" == \#* ]] && val=""
      val="${val%"${val##*[![:space:]]}"}"
    fi

    printf -v "$key" '%s' "$val"
    export "$key"
  done < "$f"
}

# Preserve explicit exports from the caller; fill gaps from repo env files.
load_env_file "$ROOT/.env"
load_env_file "$ROOT/.env.local"
load_env_file "$ROOT/api-server/.env.local"
load_env_file "$ROOT/frontend/web/.env.local"

missing=()
warnings=()

require_nonempty() {
  local name="$1"
  local value="${!name:-}"
  if [[ -z "${value// /}" ]]; then
    missing+=("$name")
    return 1
  fi
  return 0
}

require_one_of() {
  local a="$1"
  local b="$2"
  local va="${!a:-}"
  local vb="${!b:-}"
  if [[ -z "${va// /}" && -z "${vb// /}" ]]; then
    missing+=("$a or $b")
    return 1
  fi
  return 0
}

require_not_localhost() {
  local name="$1"
  local value="${!name:-}"
  if [[ -z "${value// /}" ]]; then
    return 0
  fi
  local lower
  lower="$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')"
  if [[ "$lower" == *localhost* || "$lower" == *127.0.0.1* ]]; then
    missing+=("$name (must not point at localhost in production)")
    return 1
  fi
  return 0
}

print_checklist() {
  cat <<'EOF'
Production checklist (set on the host / orchestrator before docker compose up):

  docker-compose (host .env — see docker-compose.yml):
    KONG_PG_PASSWORD              (dedicated ingress database password)
    STDB_MODULE
    STDB_SERVER_TOKEN
    STDB_FINALIZATION_TOKEN       (dedicated projection/finalization identity, distinct from STDB_SERVER_TOKEN)
    STDB_OWNER_REPORT_WORKER_TOKEN (dedicated owner-report worker identity, distinct from STDB_SERVER_TOKEN)
    STDB_WORKFLOW_WORKER_TOKEN    (dedicated workflow worker identity, distinct from STDB_SERVER_TOKEN)
    STDB_TOKEN                    (ai-gateway service token, distinct from STDB_SERVER_TOKEN)
    LUMIERE_CELL_ID
    LUMIERE_PLACEMENT_GENERATION
    LUMIERE_DURABLE_STORE_ID
    PG_HOST                       (external Postgres instance separate from kong-postgres)
    LUMIERE_AI_GATEWAY_INTERNAL_SECRET
    AI_EXECUTION_ENVELOPE_KEY
    LUMIERE_REPORT_ARTIFACT_BACKEND (must be 's3' in production)
    LUMIERE_REPORT_S3_ENDPOINT    (https:// S3-compatible endpoint)
    LUMIERE_REPORT_S3_BUCKET
    LUMIERE_REPORT_S3_REGION
    LUMIERE_REPORT_S3_ACCESS_KEY_ID
    LUMIERE_REPORT_S3_SECRET_ACCESS_KEY

  api-server (NODE_ENV=production or LUMIERE_ENV=production):
    STDB_MODULE or NEXT_PUBLIC_STDB_MODULE
    STDB_SERVER_TOKEN
    STDB_HOST or NEXT_PUBLIC_STDB_HOST
    AI_GATEWAY_URL                (compose sets internal URL; required for bare-metal — not localhost)
    CORS_ORIGINS                  (browser origins allowed for credentialed API calls)

  web / Next.js (NODE_ENV=production):
    LUMIERE_API_SERVER_URL        (compose sets internal URL; required for bare-metal)
    STDB_SERVER_TOKEN
    LUMIERE_AI_GATEWAY_INTERNAL_SECRET
    STDB_MODULE or NEXT_PUBLIC_STDB_MODULE
    STDB_HOST or NEXT_PUBLIC_STDB_HOST
    NEXT_PUBLIC_APP_URL           (public app URL; used for links and CORS defaults)

  Client bundle (build-time NEXT_PUBLIC_* — set before `pnpm --filter web build`):
    NEXT_PUBLIC_STDB_MODULE       (must match STDB_MODULE)
    NEXT_PUBLIC_STDB_HOST         (SpacetimeDB HTTP/WS host for browser SDK fallback)

  Optional but recommended:
    LUMIERE_REPORT_S3_PREFIX        (optional object-key prefix; defaults to owner-reports)
    STDB_CREDENTIAL_ENCRYPTION_KEY  (64 hex chars — required for email/password auth)
    WORKOS_*                        (hosted auth; see WorkOS alpha admission in docs/PRODUCTION_DEPLOY.md)
    LUMIERE_WORKOS_ALPHA_ADMISSIONS  (required with WorkOS; explicit subject/email/org JSON)
    RESEND_API_KEY / RESEND_FROM_EMAIL
    NEXT_PUBLIC_POSTHOG_* / POSTHOG_*

See docs/PRODUCTION_DEPLOY.md and docs/ENVIRONMENT.md.
EOF
}

validate() {
  missing=()
  warnings=()

  # docker-compose ${VAR:?} and required production runtime settings
  require_nonempty KONG_PG_PASSWORD || true
  require_nonempty STDB_MODULE || true
  require_nonempty STDB_SERVER_TOKEN || true
  require_nonempty STDB_FINALIZATION_TOKEN || true
  if [[ -n "${STDB_SERVER_TOKEN:-}" && -n "${STDB_FINALIZATION_TOKEN:-}" \
    && "${STDB_SERVER_TOKEN}" == "${STDB_FINALIZATION_TOKEN}" ]]; then
    missing+=("STDB_FINALIZATION_TOKEN (must be distinct from STDB_SERVER_TOKEN)")
  fi
  require_nonempty STDB_OWNER_REPORT_WORKER_TOKEN || true
  if [[ -n "${STDB_SERVER_TOKEN:-}" && -n "${STDB_OWNER_REPORT_WORKER_TOKEN:-}" \
    && "${STDB_SERVER_TOKEN}" == "${STDB_OWNER_REPORT_WORKER_TOKEN}" ]]; then
    missing+=("STDB_OWNER_REPORT_WORKER_TOKEN (must be distinct from STDB_SERVER_TOKEN)")
  fi
  require_nonempty STDB_WORKFLOW_WORKER_TOKEN || true
  if [[ -n "${STDB_SERVER_TOKEN:-}" && -n "${STDB_WORKFLOW_WORKER_TOKEN:-}" \
    && "${STDB_SERVER_TOKEN}" == "${STDB_WORKFLOW_WORKER_TOKEN}" ]]; then
    missing+=("STDB_WORKFLOW_WORKER_TOKEN (must be distinct from STDB_SERVER_TOKEN)")
  fi
  require_nonempty STDB_TOKEN || true
  require_nonempty LUMIERE_CELL_ID || true
  require_nonempty LUMIERE_PLACEMENT_GENERATION || true
  require_nonempty LUMIERE_DURABLE_STORE_ID || true
  require_nonempty PG_HOST || true
  require_nonempty LUMIERE_AI_GATEWAY_INTERNAL_SECRET || true
  require_nonempty AI_EXECUTION_ENVELOPE_KEY || true
  require_nonempty LUMIERE_REPORT_ARTIFACT_BACKEND || true
  if [[ -n "${LUMIERE_REPORT_ARTIFACT_BACKEND:-}" \
    && "${LUMIERE_REPORT_ARTIFACT_BACKEND}" != "s3" ]]; then
    missing+=("LUMIERE_REPORT_ARTIFACT_BACKEND (must be 's3' in production)")
  fi
  require_nonempty LUMIERE_REPORT_S3_ENDPOINT || true
  require_nonempty LUMIERE_REPORT_S3_BUCKET || true
  require_nonempty LUMIERE_REPORT_S3_REGION || true
  require_nonempty LUMIERE_REPORT_S3_ACCESS_KEY_ID || true
  require_nonempty LUMIERE_REPORT_S3_SECRET_ACCESS_KEY || true

  # api-server Config::from_env production rules
  require_one_of STDB_MODULE NEXT_PUBLIC_STDB_MODULE || true
  require_nonempty STDB_SERVER_TOKEN || true
  require_one_of STDB_HOST NEXT_PUBLIC_STDB_HOST || true

  if [[ -n "${AI_GATEWAY_URL:-}" ]]; then
    require_not_localhost AI_GATEWAY_URL || true
  else
    warnings+=("AI_GATEWAY_URL is unset — docker-compose sets http://ai-gateway:8080 for api-server; set explicitly for non-compose deploys")
  fi

  if [[ -n "${LUMIERE_API_SERVER_URL:-}" ]]; then
    require_not_localhost LUMIERE_API_SERVER_URL || true
  else
    warnings+=("LUMIERE_API_SERVER_URL is unset — docker-compose sets http://api-server:8082 for web; set explicitly for non-compose deploys")
  fi

  if [[ -z "${CORS_ORIGINS:-}" ]]; then
    warnings+=("CORS_ORIGINS is unset — api-server defaults to localhost origins only")
  fi

  if [[ -z "${NEXT_PUBLIC_APP_URL:-}" ]]; then
    warnings+=("NEXT_PUBLIC_APP_URL is unset — defaults to http://localhost:3000")
  fi

  if [[ -z "${STDB_CREDENTIAL_ENCRYPTION_KEY:-}" ]]; then
    warnings+=("STDB_CREDENTIAL_ENCRYPTION_KEY is unset — email/password credential storage will not work")
  fi

  if [[ -n "${WORKOS_CLIENT_ID:-}" ]]; then
    require_nonempty WORKOS_API_KEY || true
    require_nonempty WORKOS_ISSUER || true
    require_nonempty WORKOS_COOKIE_PASSWORD || true
    require_one_of WORKOS_REDIRECT_URI NEXT_PUBLIC_WORKOS_REDIRECT_URI || true
    require_nonempty LUMIERE_WORKOS_ALPHA_ADMISSIONS || true
    require_nonempty STDB_CREDENTIAL_ENCRYPTION_KEY || true
    if [[ -n "${WORKOS_COOKIE_PASSWORD:-}" && ${#WORKOS_COOKIE_PASSWORD} -lt 32 ]]; then
      missing+=("WORKOS_COOKIE_PASSWORD (must contain at least 32 characters)")
    fi
    if [[ -n "${NEXT_PUBLIC_API_GATEWAY_URL:-}" ]]; then
      missing+=("NEXT_PUBLIC_API_GATEWAY_URL (must be unset for hosted same-origin auth)")
    fi
  fi

  if [[ -z "${NEXT_PUBLIC_STDB_MODULE:-}" && -n "${STDB_MODULE:-}" ]]; then
    warnings+=("NEXT_PUBLIC_STDB_MODULE is unset — bake STDB_MODULE into the web image at build time")
  fi
  if [[ -z "${NEXT_PUBLIC_STDB_HOST:-}" && -n "${STDB_HOST:-}" ]]; then
    warnings+=("NEXT_PUBLIC_STDB_HOST is unset — bake STDB_HOST into the web image at build time")
  fi

  # Dedupe missing entries (same check may run more than once)
  if ((${#missing[@]} > 0)); then
    local _deduped=()
    local m
    for m in "${missing[@]}"; do
      local seen=0
      local d
      for d in "${_deduped[@]:-}"; do
        if [[ "$d" == "$m" ]]; then seen=1; break; fi
      done
      if [[ "$seen" -eq 0 ]]; then _deduped+=("$m"); fi
    done
    missing=("${_deduped[@]}")
  fi
}

if [[ "$LIST_ONLY" -eq 1 ]]; then
  print_checklist
  exit 0
fi

print_checklist
echo ""
echo "Validating current environment..."
validate

if ((${#warnings[@]} > 0)); then
  echo ""
  echo "Warnings:"
  for w in "${warnings[@]}"; do
    echo "  - $w"
  done
fi

if ((${#missing[@]} > 0)); then
  echo ""
  echo "Missing required production variables:"
  for m in "${missing[@]}"; do
    echo "  - $m"
  done
  echo ""
  echo "Set the variables above (see docker-compose.yml and docs/PRODUCTION_DEPLOY.md), then re-run: make check-env-prod"
  exit 1
fi

echo ""
echo "All required production environment variables are set."
exit 0
