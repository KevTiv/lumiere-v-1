#!/usr/bin/env bash
# Compile the SpacetimeDB contracts module for one flavour.
#   key <flavour>    write the exact-source cache key input
#   build <flavour>  compile unless the exact module was restored from cache
# Flavours: development (fixture reducers) or production (developer reducers
# excluded, admission policy compiled in).
set -euo pipefail

command="${1:?key or build}"
flavour="${2:?development or production}"
module=".ci/contracts-module-$flavour.wasm"

case "$flavour" in
  development)
    # Only the production publisher receives the approved admission policy.
    unset LUMIERE_ALPHA_FOUNDER_IDENTITIES LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL
    unset LUMIERE_PERSISTENT_PLATFORM_OPERATOR
    ;;
  production) ;;
  *) echo "Unknown module flavour: $flavour" >&2; exit 2 ;;
esac
# Unset policy denies: no founder, no additional tenant, no operator.
export LUMIERE_ALPHA_FOUNDER_IDENTITIES="${LUMIERE_ALPHA_FOUNDER_IDENTITIES:-}"
export LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL="${LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL:-}"
export LUMIERE_PERSISTENT_PLATFORM_OPERATOR="${LUMIERE_PERSISTENT_PLATFORM_OPERATOR:-}"

case "$command" in
  key)
    mkdir -p "$RUNNER_TEMP/cache-keys"
    {
      printf '%s\n' "$flavour"
      rustc --version --verbose
      printf '%s\0%s\0%s' "$LUMIERE_ALPHA_FOUNDER_IDENTITIES" \
        "$LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL" \
        "$LUMIERE_PERSISTENT_PLATFORM_OPERATOR" | sha256sum
      git ls-files -s -- \
        spacetimedb/src spacetimedb/tests spacetimedb/assets \
        spacetimedb/Cargo.toml spacetimedb/Cargo.lock \
        crates/presentation-core/src crates/presentation-core/Cargo.toml \
        crates/policy-core/src crates/policy-core/Cargo.toml \
        crates/file-inspection/src crates/file-inspection/Cargo.toml \
        crates/report-schedule/src crates/report-schedule/Cargo.toml \
        lumiere-codegen/storage-policy-manifest.json \
        crates/stdb-auth/assets/resource_registry.json
    } > "$RUNNER_TEMP/cache-keys/contracts-module"
    ;;
  build)
    if [[ -s "$module" ]]; then
      echo "Reusing the module compiled from identical sources."
      exit 0
    fi
    # Schema extraction is optimization-independent. The CI profile avoids the
    # size-optimized release build, which is substantially slower.
    if [[ "$flavour" == production ]]; then
      LUMIERE_ENABLE_DEV_REDUCERS=0 make contracts-module-production-ci
    else
      # In-module tests intentionally create fixture tenants.
      LUMIERE_ENABLE_DEV_REDUCERS=1 make contracts-module-ci
    fi
    # Distinct names keep both flavours apart in a shared workspace.
    mv .ci/contracts-module.wasm "$module"
    touch "$RUNNER_TEMP/compiled"
    ;;
  *) echo "Unknown command: $command" >&2; exit 2 ;;
esac
