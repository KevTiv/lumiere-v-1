#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat >"$TMP/railway" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  deployment)
    [[ "${2:-}" == list ]]
    deployments_file="${TEST_RAILWAY_DEPLOYMENTS_FILE:-}"
    if [[ -n "${TEST_RAILWAY_DEPLOYMENTS_AFTER_REDEPLOY_FILE:-}" && -f "${TEST_REDEPLOY_ARGS_FILE:-}" ]]; then
      deployments_file="$TEST_RAILWAY_DEPLOYMENTS_AFTER_REDEPLOY_FILE"
    fi
    if [[ -n "${TEST_RAILWAY_DEPLOYMENTS_AFTER_EDIT_FILE:-}" && -f "${TEST_SOURCE_PATCH_FILE:-}" ]]; then
      deployments_file="$TEST_RAILWAY_DEPLOYMENTS_AFTER_EDIT_FILE"
    fi
    if [[ -n "$deployments_file" ]]; then
      limit=20
      args=("$@")
      for ((i=0; i < ${#args[@]}; i++)); do
        [[ "${args[$i]}" != --limit ]] || limit="${args[$((i + 1))]}"
      done
      jq --argjson limit "$limit" '.[:$limit]' "$deployments_file"
    else
      printf '[{"id":"dep-1","status":"SUCCESS"}]\n'
    fi
    ;;
  status)
    [[ " $* " == *" --project project-test "* ]]
    [[ " $* " == *" --environment production "* ]]
    cat "${TEST_RAILWAY_STATUS_FILE:?}"
    ;;
  logs)
    printf '%s\n' "${TEST_RAILWAY_LOGS:-}"
    ;;
  environment)
    case "${2:-}" in
      edit)
        cat >"${TEST_SOURCE_PATCH_FILE:?}"
        printf '%s\n' "$*" >"${TEST_SOURCE_ARGS_FILE:?}"
        if [[ "${TEST_ENV_EDIT_COMMITTED:-true}" == true ]]; then
          printf '{"staged":true,"committed":true,"environmentId":"%s"}\n' "${TEST_EDIT_ENVIRONMENT_ID:-environment-test}"
        else
          printf '{"staged":false,"committed":false,"message":"No changes to apply"}\n'
        fi
        ;;
      config)
        # This CLI command has no --project flag. Its explicit environment ID
        # must be the ID validated by the preceding project-scoped status read.
        [[ " $* " == *" --environment environment-test "* ]]
        [[ " $* " == *" --json "* ]]
        [[ " $* " != *" --project "* ]]
        if [[ -n "${TEST_CONFIG_ARGS_FILE:-}" ]]; then
          printf '%s\n' "$*" >"$TEST_CONFIG_ARGS_FILE"
        fi
        if [[ "${TEST_CONFIG_DENIED:-false}" == true ]]; then
          echo 'untrusted-config-error-must-not-be-logged' >&2
          exit 51
        fi
        if [[ -n "${TEST_CONFIG_READ_COUNT_FILE:-}" ]]; then
          count=0
          [[ ! -f "$TEST_CONFIG_READ_COUNT_FILE" ]] || read -r count <"$TEST_CONFIG_READ_COUNT_FILE"
          count=$((count + 1))
          printf '%s\n' "$count" >"$TEST_CONFIG_READ_COUNT_FILE"
          if [[ "$count" == 1 && -n "${TEST_CONFIG_INITIAL_FILE:-}" ]]; then
            cat "$TEST_CONFIG_INITIAL_FILE"
            exit 0
          fi
        fi
        cat "${TEST_RAILWAY_CONFIG_FILE:?}"
        ;;
      *) exit 90 ;;
    esac
    ;;
  service)
    [[ "${2:-}" == list ]]
    if [[ -n "${TEST_SERVICE_LIST_ARGS_FILE:-}" ]]; then
      printf '%s\n' "$*" >"$TEST_SERVICE_LIST_ARGS_FILE"
    fi
    if [[ -n "${TEST_RAILWAY_SERVICES_JSON:-}" ]]; then
      printf '%s\n' "$TEST_RAILWAY_SERVICES_JSON"
    else
      printf '[{"id":"service-api-id","name":"api-server"}]\n'
    fi
    ;;
  redeploy)
    printf '%s\n' "$*" >"${TEST_REDEPLOY_ARGS_FILE:?}"
    printf '{"id":"%s"}\n' "${TEST_REDEPLOY_ID:-dep-forced}"
    ;;
  *)
    echo "unexpected railway invocation: $*" >&2
    exit 90
    ;;
esac
EOF
chmod +x "$TMP/railway"

cat >"$TMP/curl" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${TEST_CURL_BODY:-}" ]]; then
  [[ " $* " == *" --fail "* ]] || exit 90
  printf '%s\n' "$TEST_CURL_BODY"
fi
exit "${TEST_CURL_EXIT:-0}"
EOF
chmod +x "$TMP/curl"

jq -n '{id: "project-test", environments: {edges: [{node: {
  id: "environment-test", name: "production", serviceInstances: {edges:
    ["Postgres", "kong-postgres"] | map({node: {
      serviceId: (. + "-id"), serviceName: ., environmentId: "environment-test",
      latestDeployment: {id: "dep-1", status: "SUCCESS"},
      activeDeployments: [{id: "dep-1", status: "SUCCESS", deploymentStopped: false,
        instances: [{id: "replica-1", status: "RUNNING"}],
        meta: {deprecatedRegions: [{region: "europe-west4", replacementRegion: "europe-west4-drams3a"}],
          serviceManifest: {deploy: {multiRegionConfig: {"europe-west4": {numReplicas: 1}}}}}}]
    }})
  }
}}]}}' >"$TMP/active-services.json"

common_env=(
  "PATH=$TMP:$PATH"
  "RAILWAY_PROJECT_ID=project-test"
  "RAILWAY_ENVIRONMENT=production"
  "RAILWAY_POLL_SECONDS=0"
  "RAILWAY_GATE_TIMEOUT_SECONDS=2"
  "RAILWAY_PROBE_TIMEOUT_SECONDS=2"
  "RAILWAY_EXPECTED_REGION=europe-west4-drams3a"
  "TEST_RAILWAY_STATUS_FILE=$TMP/active-services.json"
)

env "${common_env[@]}" bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres kong-postgres
env "${common_env[@]}" bash "$ROOT/scripts/railway-stack-release.sh" probe api=https://api.example.test/ready ai=https://ai.example.test/ready

ready_catalog='{"status":"ready","migrationVersion":52,"expectedMigrationVersion":52}'
env "${common_env[@]}" TEST_CURL_BODY="$ready_catalog" \
  bash "$ROOT/scripts/railway-stack-release.sh" verify-catalog api=https://api.example.test/ready 52
for report in \
  '{"status":"unready","migrationVersion":52,"expectedMigrationVersion":52}' \
  '{"status":"ready","migrationVersion":51,"expectedMigrationVersion":52}' \
  '{"status":"ready","migrationVersion":52,"expectedMigrationVersion":51}' \
  '{"status":"ready","migrationVersion":null,"expectedMigrationVersion":52}' \
  'not JSON'; do
  if env "${common_env[@]}" RAILWAY_PROBE_TIMEOUT_SECONDS=1 TEST_CURL_BODY="$report" \
    bash "$ROOT/scripts/railway-stack-release.sh" verify-catalog api=https://api.example.test/ready 52 >/dev/null 2>&1; then
    echo 'catalog gate accepted an invalid readiness report' >&2
    exit 1
  fi
done
if env "${common_env[@]}" RAILWAY_PROBE_TIMEOUT_SECONDS=1 TEST_CURL_EXIT=22 TEST_CURL_BODY="$ready_catalog" \
  bash "$ROOT/scripts/railway-stack-release.sh" verify-catalog api=https://api.example.test/ready 52 >/dev/null 2>&1; then
  echo 'catalog gate accepted a failed HTTP request' >&2
  exit 1
fi

# Exercise the real CLI status shape, with a newer skipped watch-path record
# that has not replaced the successful, running active deployment.
jq '.environments.edges[0].node.serviceInstances.edges[].node.latestDeployment =
  {id: "skipped-newer", status: "SKIPPED"}' "$TMP/active-services.json" >"$TMP/skipped-latest.json"
env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/skipped-latest.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres kong-postgres

jq -n '[range(0; 101) | {id: ("skipped-" + tostring), status: "SKIPPED"}]
  + [{id: "dep-1", status: "SUCCESS"}]' >"$TMP/long-skipped-history.json"
env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/skipped-latest.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/long-skipped-history.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres

printf '[{"id":"skipped-newer","status":"SKIPPED"},{"id":"failed-newer","status":"FAILED"},{"id":"dep-1", "status":"SUCCESS"}]\n' \
  >"$TMP/failed-behind-skipped.json"
if env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/skipped-latest.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/failed-behind-skipped.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres >/dev/null 2>&1; then
  echo "skipped record hid a failed rollout" >&2
  exit 1
fi

jq -n '[range(0; 101) | {id: ("skipped-" + tostring), status: "SKIPPED"}]' \
  >"$TMP/all-skipped-window.json"
env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/active-services.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/all-skipped-window.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres

if env "${common_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=1 \
  TEST_RAILWAY_STATUS_FILE="$TMP/skipped-latest.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/all-skipped-window.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres >/dev/null 2>&1; then
  echo "all-skipped window passed with skipped latestDeployment" >&2
  exit 1
fi

jq '.environments.edges[0].node.serviceInstances.edges[0].node.activeDeployments[0].id = "older-unrelated"' \
  "$TMP/active-services.json" >"$TMP/all-skipped-mismatched.json"
if env "${common_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=1 \
  TEST_RAILWAY_STATUS_FILE="$TMP/all-skipped-mismatched.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/all-skipped-window.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres >/dev/null 2>&1; then
  echo "all-skipped window passed with mismatched active deployment" >&2
  exit 1
fi

printf '[]\n' >"$TMP/empty-deployments.json"
if env "${common_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=1 \
  TEST_RAILWAY_STATUS_FILE="$TMP/active-services.json" \
  TEST_RAILWAY_DEPLOYMENTS_FILE="$TMP/empty-deployments.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres >/dev/null 2>&1; then
  echo "empty deployment list passed gate" >&2
  exit 1
fi

reject_infrastructure() {
  local name="$1" filter="$2"
  jq "$filter" "$TMP/active-services.json" >"$TMP/rejected-status.json"
  if env "${common_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=1 \
    TEST_RAILWAY_STATUS_FILE="$TMP/rejected-status.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres >"$TMP/rejected-status.log" 2>&1; then
    echo "$name unexpectedly passed" >&2
    exit 1
  fi
}

service_path='.environments.edges[0].node.serviceInstances.edges[0].node'
active_path="$service_path.activeDeployments[0]"
reject_infrastructure 'region mismatch' \
  "$active_path.meta.serviceManifest.deploy.multiRegionConfig = {\"us-west2\": {numReplicas: 1}}"
reject_infrastructure 'mixed deployed regions' \
  "$active_path.meta.serviceManifest.deploy.multiRegionConfig.\"us-west2\" = {numReplicas: 1}"
reject_infrastructure 'missing placement evidence' "del($active_path.meta.serviceManifest)"
reject_infrastructure 'ambiguous region mapping' \
  "$active_path.meta.deprecatedRegions += [{region: \"europe-west4\", replacementRegion: \"us-west2\"}]"
reject_infrastructure 'zero replicas' \
  "$active_path.meta.serviceManifest.deploy.multiRegionConfig.\"europe-west4\".numReplicas = 0"
reject_infrastructure 'crashed active replica' "$active_path.instances[0].status = \"CRASHED\""
reject_infrastructure 'removed-only replicas' "$active_path.instances[0].status = \"REMOVED\""
reject_infrastructure 'stopped active deployment' "$active_path.deploymentStopped = true"
reject_infrastructure 'no active deployment' "$service_path.activeDeployments = []"
reject_infrastructure 'unrelated successful deployment' "$active_path.id = \"older-unrelated\""
reject_infrastructure 'new failed deployment behind old success' \
  "$service_path.latestDeployment = {id: \"failed-newer\", status: \"FAILED\"}"
reject_infrastructure 'new pending deployment behind old success' \
  "$service_path.latestDeployment = {id: \"pending-newer\", status: \"DEPLOYING\"}"
reject_infrastructure 'wrong project' '.id = "other-project"'
reject_infrastructure 'wrong environment' '.environments.edges[0].node.name = "staging"'
reject_infrastructure 'ambiguous service' \
  '.environments.edges[0].node.serviceInstances.edges += [.environments.edges[0].node.serviceInstances.edges[0]]'

# Legacy immutable manifests require explicit region and replica evidence, and
# use the same provider alias validation as modern maps.
legacy_deploy='{region: "europe-west4", numReplicas: 1}'
for modern_config in absent null; do
  if [[ "$modern_config" == absent ]]; then
    legacy_filter="$active_path.meta.serviceManifest.deploy = $legacy_deploy"
  else
    legacy_filter="$active_path.meta.serviceManifest.deploy = ($legacy_deploy + {multiRegionConfig: null})"
  fi
  jq "$legacy_filter" "$TMP/active-services.json" >"$TMP/legacy-region.json"
  env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/legacy-region.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres
done

reject_infrastructure 'legacy wrong region' \
  "$active_path.meta.serviceManifest.deploy = {region: \"us-west2\", numReplicas: 1}"
reject_infrastructure 'legacy missing region' \
  "$active_path.meta.serviceManifest.deploy = {numReplicas: 1}"
reject_infrastructure 'legacy empty region' \
  "$active_path.meta.serviceManifest.deploy = {region: \"\", numReplicas: 1}"
reject_infrastructure 'legacy invalid region type' \
  "$active_path.meta.serviceManifest.deploy = {region: 42, numReplicas: 1}"
reject_infrastructure 'legacy missing replicas' \
  "$active_path.meta.serviceManifest.deploy = {region: \"europe-west4\"}"
for replicas in null 0 -1 1.5 '"1"'; do
  reject_infrastructure "legacy invalid replicas $replicas" \
    "$active_path.meta.serviceManifest.deploy = {region: \"europe-west4\", numReplicas: $replicas}"
done
reject_infrastructure 'legacy ambiguous region mapping' \
  "$active_path.meta.serviceManifest.deploy = $legacy_deploy
    | $active_path.meta.deprecatedRegions += [{region: \"europe-west4\", replacementRegion: \"us-west2\"}]"
for modern_config in '{}' '[]' false '"invalid"' '{"europe-west4": {numReplicas: 0}}'; do
  reject_infrastructure "modern config cannot fall back: $modern_config" \
    "$active_path.meta.serviceManifest.deploy = ($legacy_deploy + {multiRegionConfig: $modern_config})"
done

# Exact modern region names need no alias. Explicitly deleted placements do not
# represent running replicas and may remain in a deployment's historical map.
jq "$active_path.meta.serviceManifest.deploy.multiRegionConfig =
  {\"europe-west4-drams3a\": {numReplicas: 1}, \"us-west2\": null}" \
  "$TMP/active-services.json" >"$TMP/exact-region.json"
env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/exact-region.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres

jq "$active_path.instances += [{id: \"old-replica\", status: \"REMOVED\"}]" \
  "$TMP/active-services.json" >"$TMP/removed-replica-history.json"
env "${common_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/removed-replica-history.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" gate Postgres

if env "${common_env[@]}" \
  bash "$ROOT/scripts/railway-stack-release.sh" probe invalid=ftp://example.test >/dev/null 2>&1; then
  echo "invalid probe unexpectedly passed" >&2
  exit 1
fi

marker='PostgreSQL storage migrations applied and verified successfully'
env "${common_env[@]}" \
  RAILWAY_DEPLOY_TIMEOUT_SECONDS=1 \
  TEST_RAILWAY_LOGS="$marker" \
  bash -c '
    source "$1"
    deploy_one() { :; }
    migrate_storage storage-migrate
  ' _ "$ROOT/scripts/railway-stack-release.sh"

if env "${common_env[@]}" \
  RAILWAY_DEPLOY_TIMEOUT_SECONDS=1 \
  TEST_RAILWAY_LOGS='migration exited without a positive marker' \
  bash -c '
    source "$1"
    deploy_one() { :; }
    migrate_storage storage-migrate
  ' _ "$ROOT/scripts/railway-stack-release.sh" >/dev/null 2>&1; then
  echo "storage migration accepted a deployment without its success marker" >&2
  exit 1
fi

runtime_digest="ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:$(printf 'a%.0s' {1..64})"
source_patch_file="$TMP/source-patch.json"
source_args_file="$TMP/source-args.txt"
redeploy_args_file="$TMP/redeploy-args.txt"
service_list_args_file="$TMP/service-list-args.txt"
jq --arg image "$runtime_digest" '
  .environments.edges[0].node.serviceInstances.edges = [{node: {
    serviceId: "service-api-id", serviceName: "api-server", environmentId: "environment-test",
    source: {image: $image, repo: null},
    latestDeployment: {id: "dep-2", status: "SUCCESS", canRedeploy: true, meta: {image: $image}}
  }}]
' "$TMP/active-services.json" >"$TMP/runtime-source.json"
# Canonical config is independent of the service-instance source projection.
# Like CLI serialization, absent Option fields (including repo) are omitted.
jq -n --arg image "$runtime_digest" '{services: {"service-api-id": {
  source: {image: $image}, variables: {PRIVATE: {value: "config-private-sentinel"}}
}}}' >"$TMP/runtime-config.json"
source_env=("${common_env[@]}" "TEST_RAILWAY_STATUS_FILE=$TMP/runtime-source.json"
  "TEST_RAILWAY_CONFIG_FILE=$TMP/runtime-config.json" "TEST_CONFIG_ARGS_FILE=$TMP/config-args.txt")

# Exercise the import pause command with the pinned CLI's config and edit
# response shapes. Both pause values are strings, not JSON booleans.
pause_patch="$TMP/pause-patch.json"
pause_config="$TMP/pause-config.json"
pause_retry="$TMP/pause-retry.txt"
pause_config_count="$TMP/pause-config-count.txt"
printf '[{"id":"dep-pause","status":"SUCCESS"},{"id":"dep-1","status":"SUCCESS"}]\n' \
  >"$TMP/pause-deployment.json"
pause_env=("${source_env[@]}"
  "TEST_SOURCE_PATCH_FILE=$pause_patch"
  "TEST_SOURCE_ARGS_FILE=$TMP/pause-args.txt"
  "TEST_RAILWAY_CONFIG_FILE=$pause_config"
  "TEST_CONFIG_INITIAL_FILE=$TMP/runtime-config.json"
  "TEST_CONFIG_READ_COUNT_FILE=$pause_config_count"
  "TEST_RAILWAY_DEPLOYMENTS_AFTER_EDIT_FILE=$TMP/pause-deployment.json"
  "TEST_RAILWAY_DEPLOYMENTS_AFTER_REDEPLOY_FILE=$TMP/pause-deployment.json"
  "TEST_REDEPLOY_ARGS_FILE=$pause_retry")
for state in on off; do
  value=false
  [[ "$state" != on ]] || value=true
  jq --arg value "$value" '.services["service-api-id"].variables.LUMIERE_IMPORTS_PAUSED = {value: $value}' \
    "$TMP/runtime-config.json" >"$pause_config"
  rm -f "$pause_patch" "$pause_config_count"
  env "${pause_env[@]}" bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server "$state" \
    >"$TMP/pause-output.log"
  jq -e --arg value "$value" '
    . == {services: {"service-api-id": {variables: {LUMIERE_IMPORTS_PAUSED: {value: $value}}}}}
  ' "$pause_patch" >/dev/null
  grep -Fq -- '--project project-test --environment environment-test' "$TMP/pause-args.txt"
  grep -Fq 'dep-pause: SUCCESS' "$TMP/pause-output.log"
  test ! -e "$pause_retry"
done

rm "$pause_patch" "$pause_config_count"
if env "${pause_env[@]}" TEST_CONFIG_DENIED=true \
  bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server on >"$TMP/pause-output.log" 2>&1; then
  echo 'pause command mutated an unreadable environment' >&2
  exit 1
fi
test ! -e "$pause_patch"
if grep -Fq 'untrusted-config-error-must-not-be-logged' "$TMP/pause-output.log"; then
  echo 'pause command leaked a Railway config error' >&2
  exit 1
fi

if env "${pause_env[@]}" TEST_ENV_EDIT_COMMITTED=false \
  bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server on >"$TMP/pause-output.log" 2>&1; then
  echo 'pause command accepted a no-op edit with the wrong applied value' >&2
  exit 1
fi
test ! -e "$pause_retry"
rm "$pause_patch" "$pause_config_count"
env "${pause_env[@]}" TEST_CONFIG_INITIAL_FILE= \
  bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server off >/dev/null
grep -Fq -- '--service service-api-id --from-source' "$pause_retry"
test ! -e "$pause_patch"

rm "$pause_retry" "$pause_config_count"
if env "${pause_env[@]}" \
  bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server on >"$TMP/pause-output.log" 2>&1; then
  echo 'pause command accepted a successful deployment with the wrong applied value' >&2
  exit 1
fi
if grep -Fq 'config-private-sentinel' "$TMP/pause-output.log"; then
  echo 'pause command leaked an unrelated service variable' >&2
  exit 1
fi

jq '.[0].status = "FAILED"' "$TMP/pause-deployment.json" >"$TMP/failed-pause-deployment.json"
rm "$pause_patch" "$pause_config_count"
if env "${pause_env[@]}" TEST_RAILWAY_DEPLOYMENTS_AFTER_EDIT_FILE="$TMP/failed-pause-deployment.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" set-import-pause api-server off >/dev/null 2>&1; then
  echo 'pause command accepted a failed deployment' >&2
  exit 1
fi
env "${source_env[@]}" \
  RUST_RUNTIME_IMAGE="$runtime_digest" \
  TEST_SOURCE_PATCH_FILE="$source_patch_file" \
  TEST_SOURCE_ARGS_FILE="$source_args_file" \
  TEST_SERVICE_LIST_ARGS_FILE="$service_list_args_file" \
  TEST_REDEPLOY_ARGS_FILE="$redeploy_args_file" \
  bash -c '
    source "$1"
    wait_for_new_deployment() { printf "dep-2\n"; }
    wait_for_terminal_success() { :; }
    deployment_image() { printf "%s\n" "$RUST_RUNTIME_IMAGE"; }
    redeploy_source_one api-server
  ' _ "$ROOT/scripts/railway-stack-release.sh"

jq -e --arg image "$runtime_digest" '
  . == {services: {"service-api-id": {source: {
    image: $image,
    repo: null,
    branch: null,
    commitSha: null,
    upstreamUrl: null
  }}}}
' "$source_patch_file" >/dev/null
grep -Fq -- '--project project-test' "$source_args_file"
grep -Fq -- '--environment production' "$source_args_file"
grep -Fq -- '--json' "$source_args_file"
grep -Fq -- '--project project-test' "$service_list_args_file"
grep -Fq -- '--environment production' "$service_list_args_file"
grep -Fq -- '--json' "$service_list_args_file"
grep -Fq -- '--environment environment-test' "$TMP/config-args.txt"
test ! -e "$redeploy_args_file"

if env "${source_env[@]}" \
  RUST_RUNTIME_IMAGE="$runtime_digest" \
  TEST_RAILWAY_SERVICES_JSON='[{"id":"service-one","name":"api-server"},{"id":"service-two","name":"api-server"}]' \
  TEST_SOURCE_PATCH_FILE="$source_patch_file" \
  TEST_SOURCE_ARGS_FILE="$source_args_file" \
  TEST_REDEPLOY_ARGS_FILE="$redeploy_args_file" \
  bash -c '
    source "$1"
    redeploy_source_one api-server
  ' _ "$ROOT/scripts/railway-stack-release.sh" >/dev/null 2>&1; then
  echo "source promotion accepted an ambiguous environment-scoped service name" >&2
  exit 1
fi

jq '.environments.edges[0].node.serviceInstances.edges[0].node.latestDeployment |=
  (.id = "dep-1" | .meta.image = "older-image")' \
  "$TMP/runtime-source.json" >"$TMP/older-source-deployment.json"
env "${source_env[@]}" \
  TEST_RAILWAY_STATUS_FILE="$TMP/older-source-deployment.json" \
  RUST_RUNTIME_IMAGE="$runtime_digest" \
  TEST_ENV_EDIT_COMMITTED=false \
  TEST_SOURCE_PATCH_FILE="$source_patch_file" \
  TEST_SOURCE_ARGS_FILE="$source_args_file" \
  TEST_REDEPLOY_ARGS_FILE="$redeploy_args_file" \
  bash -c '
    source "$1"
    wait_for_new_deployment() { printf "dep-3\n"; }
    wait_for_terminal_success() { :; }
    deployment_image() { printf "%s\n" "$RUST_RUNTIME_IMAGE"; }
    redeploy_source_one api-server
  ' _ "$ROOT/scripts/railway-stack-release.sh"
grep -Fq -- '--project project-test' "$redeploy_args_file"
grep -Fq -- '--environment production' "$redeploy_args_file"
grep -Fq -- '--service service-api-id' "$redeploy_args_file"
grep -Fq -- '--from-source' "$redeploy_args_file"

# An already fresh deployment must not trigger a second explicit retry, even
# when the edit result reports that its configuration patch was unchanged.
rm "$redeploy_args_file"
env "${source_env[@]}" \
  RUST_RUNTIME_IMAGE="$runtime_digest" \
  TEST_ENV_EDIT_COMMITTED=false \
  TEST_SOURCE_PATCH_FILE="$source_patch_file" \
  TEST_SOURCE_ARGS_FILE="$source_args_file" \
  TEST_REDEPLOY_ARGS_FILE="$redeploy_args_file" \
  bash -c '
    source "$1"
    wait_for_new_deployment() { printf "dep-2\n"; }
    wait_for_terminal_success() { :; }
    deployment_image() { printf "%s\n" "$RUST_RUNTIME_IMAGE"; }
    redeploy_source_one api-server
  ' _ "$ROOT/scripts/railway-stack-release.sh"
test ! -e "$redeploy_args_file"

# A committed source patch can be a no-op. Exercise the actual retry polling
# and immutable image verification, rather than mocking a fresh deployment.
jq '.environments.edges[0].node.serviceInstances.edges[0].node.latestDeployment.id = "dep-1"' \
  "$TMP/runtime-source.json" >"$TMP/unchanged-source.json"
jq -n --arg image "$runtime_digest" '[{id: "dep-1", status: "SUCCESS", meta: {image: $image}}]' \
  >"$TMP/retry-before.json"
jq -n --arg image "$runtime_digest" '[{id: "dep-forced", status: "SUCCESS", meta: {image: $image}}]' \
  >"$TMP/retry-after.json"
retry_env=("${source_env[@]}"
  "RUST_RUNTIME_IMAGE=$runtime_digest"
  "TEST_RAILWAY_STATUS_FILE=$TMP/unchanged-source.json"
  "TEST_RAILWAY_DEPLOYMENTS_FILE=$TMP/retry-before.json"
  "TEST_RAILWAY_DEPLOYMENTS_AFTER_REDEPLOY_FILE=$TMP/retry-after.json"
  "TEST_SOURCE_PATCH_FILE=$source_patch_file"
  "TEST_SOURCE_ARGS_FILE=$source_args_file"
  "TEST_REDEPLOY_ARGS_FILE=$TMP/retry-args.txt")
env "${retry_env[@]}" bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server
grep -Fq -- '--service service-api-id' "$TMP/retry-args.txt"
if grep -Fq -- '--from-source' "$TMP/retry-args.txt"; then
  echo "unchanged verified image was redeployed from source" >&2
  exit 1
fi

rm "$TMP/retry-args.txt"
# A stale instance image and an explicit GraphQL null source are valid when
# canonical config proves the exact image and both reads prove no repo.
for source_filter in \
  '.source.image = "older-instance-image"' \
  '.source = null'; do
  jq ".environments.edges[0].node.serviceInstances.edges[0].node |= ($source_filter)" \
    "$TMP/unchanged-source.json" >"$TMP/stale-instance-source.json"
  env "${retry_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/stale-instance-source.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server
  test -e "$TMP/retry-args.txt"
  rm "$TMP/retry-args.txt"
done

# A committed patch returns before the applied config necessarily converges.
# Poll the canonical config and preserve the bound exact-image retry.
jq '.services["service-api-id"].source.image = "older-config-image"' \
  "$TMP/runtime-config.json" >"$TMP/delayed-config.json"
env "${retry_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=5 \
  TEST_CONFIG_READ_COUNT_FILE="$TMP/config-count.txt" \
  TEST_CONFIG_INITIAL_FILE="$TMP/delayed-config.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server
test "$(cat "$TMP/config-count.txt")" -ge 2
rm "$TMP/retry-args.txt"

for source_filter in \
  '.source.repo = "owner/repository"' \
  '.source = {image: "unknown-repo-evidence"}' \
  'del(.source)'; do
  jq ".environments.edges[0].node.serviceInstances.edges[0].node |= ($source_filter)" \
    "$TMP/unchanged-source.json" >"$TMP/mismatched-source.json"
  if env "${retry_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/mismatched-source.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >/dev/null 2>&1; then
    echo "source mismatch unexpectedly passed: $source_filter" >&2
    exit 1
  fi
  test ! -e "$TMP/retry-args.txt"
done

reject_source_config() {
  local name="$1" filter="$2"
  jq "$filter" "$TMP/runtime-config.json" >"$TMP/rejected-config.json"
  if env "${retry_env[@]}" RAILWAY_GATE_TIMEOUT_SECONDS=1 \
    TEST_RAILWAY_CONFIG_FILE="$TMP/rejected-config.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >"$TMP/rejected-config.log" 2>&1; then
    echo "canonical source unexpectedly passed: $name" >&2
    exit 1
  fi
  test ! -e "$TMP/retry-args.txt"
  if grep -Fq 'config-private-sentinel' "$TMP/rejected-config.log"; then
    echo 'configuration variables leaked into release diagnostics' >&2
    exit 1
  fi
}
reject_source_config 'missing services' 'del(.services)'
reject_source_config 'missing service' '.services = {}'
reject_source_config 'missing canonical source' 'del(.services["service-api-id"].source)'
reject_source_config 'null canonical source' '.services["service-api-id"].source = null'
reject_source_config 'missing canonical image' 'del(.services["service-api-id"].source.image)'
reject_source_config 'wrong canonical image despite matching deployed image' \
  '.services["service-api-id"].source.image = "different-image"'
reject_source_config 'canonical repo attached despite detached status' \
  '.services["service-api-id"].source.repo = "owner/repository"'
reject_source_config 'deleted service' '.services["service-api-id"].isDeleted = true'
if env "${retry_env[@]}" TEST_CONFIG_DENIED=true \
  bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >"$TMP/denied-config.log" 2>&1; then
  echo 'denied configuration read unexpectedly passed' >&2
  exit 1
fi
test ! -e "$TMP/retry-args.txt"
if grep -Eq 'config-private-sentinel|untrusted-config-error-must-not-be-logged' "$TMP/denied-config.log"; then
  echo 'configuration read failure leaked untrusted output' >&2
  exit 1
fi

# Reject wrong project/environment evidence before modifying any source.
for scope_filter in \
  '.id = "another-project"' \
  '.environments.edges[0].node.name = "staging"' \
  '.environments.edges[0].node.serviceInstances.edges[0].node.environmentId = "another-environment"'; do
  jq "$scope_filter" "$TMP/unchanged-source.json" >"$TMP/wrong-source-scope.json"
  if env "${retry_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/wrong-source-scope.json" \
    TEST_SOURCE_PATCH_FILE="$TMP/wrong-scope-patch.json" \
    bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >/dev/null 2>&1; then
    echo "wrong source scope unexpectedly passed: $scope_filter" >&2
    exit 1
  fi
  test ! -e "$TMP/wrong-scope-patch.json"
  test ! -e "$TMP/retry-args.txt"
done
if env "${retry_env[@]}" TEST_EDIT_ENVIRONMENT_ID=another-environment \
  bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >/dev/null 2>&1; then
  echo 'source edit committed to the wrong environment unexpectedly passed' >&2
  exit 1
fi
test ! -e "$TMP/retry-args.txt"

# Readback output must contain only source fields, never decrypted config vars.
env "${source_env[@]}" bash -c '
  source "$1"
  applied_service_source service-api-id environment-test
' _ "$ROOT/scripts/railway-stack-release.sh" >"$TMP/filtered-source.json"
jq -e --arg image "$runtime_digest" '. == {image: $image, repo: null}' "$TMP/filtered-source.json" >/dev/null

jq '.environments.edges[0].node.serviceInstances.edges[0].node.latestDeployment.meta.image = "older-image"' \
  "$TMP/unchanged-source.json" >"$TMP/older-deployed-image.json"
if env "${retry_env[@]}" TEST_RAILWAY_STATUS_FILE="$TMP/older-deployed-image.json" \
  bash -c '
    source "$1"
    wait_for_new_deployment() { return 1; }
    redeploy_source_one api-server
  ' _ "$ROOT/scripts/railway-stack-release.sh" >/dev/null 2>&1; then
  echo "older deployed build unexpectedly passed as the requested image" >&2
  exit 1
fi
test ! -e "$TMP/retry-args.txt"

jq '.[0].meta.image = "wrong-image"' "$TMP/retry-after.json" >"$TMP/retry-wrong-image.json"
if env "${retry_env[@]}" TEST_RAILWAY_DEPLOYMENTS_AFTER_REDEPLOY_FILE="$TMP/retry-wrong-image.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" redeploy-source api-server >/dev/null 2>&1; then
  echo "retry accepted a deployment with the wrong image" >&2
  exit 1
fi

# Publisher promotion must use its own image and require a positive marker
# from the new deployment, just like storage migrations.
publisher_digest="ghcr.io/kevtiv/lumiere-v-1-spacetimedb-publisher@sha256:$(printf 'b%.0s' {1..64})"
jq --arg image "$publisher_digest" '
  .environments.edges[0].node.serviceInstances.edges[0].node |=
    (.serviceId = "publisher-id" | .serviceName = "spacetimedb-publisher"
      | .source.image = $image | .latestDeployment.meta.image = $image)
' "$TMP/runtime-source.json" >"$TMP/publisher-source.json"
jq -n --arg image "$publisher_digest" '{services: {"publisher-id": {source: {image: $image}}}}' \
  >"$TMP/publisher-config.json"
for publisher_logs in 'SpacetimeDB publish and schema verification passed' 'publish failed'; do
  expected_status=0
  [[ "$publisher_logs" == 'publish failed' ]] && expected_status=1
  actual_status=0
  env "${common_env[@]}" \
    TEST_RAILWAY_STATUS_FILE="$TMP/publisher-source.json" \
    TEST_RAILWAY_CONFIG_FILE="$TMP/publisher-config.json" \
    STDB_PUBLISHER_IMAGE="$publisher_digest" \
    TEST_RAILWAY_SERVICES_JSON='[{"id":"publisher-id","name":"spacetimedb-publisher"}]' \
    TEST_RAILWAY_LOGS="$publisher_logs" \
    RAILWAY_DEPLOY_TIMEOUT_SECONDS=1 \
    TEST_SOURCE_PATCH_FILE="$source_patch_file" \
    TEST_SOURCE_ARGS_FILE="$source_args_file" \
    bash -c '
      source "$1"
      wait_for_new_deployment() { printf "dep-1\n"; }
      wait_for_terminal_success() { :; }
      deployment_image() { printf "%s\n" "$STDB_PUBLISHER_IMAGE"; }
      promote_publisher spacetimedb-publisher
    ' _ "$ROOT/scripts/railway-stack-release.sh" >"$TMP/publisher-promotion.log" 2>&1 || actual_status=1
  [[ "$actual_status" == "$expected_status" ]] || {
    cat "$TMP/publisher-promotion.log" >&2
    echo "publisher promotion did not enforce its completion marker" >&2
    exit 1
  }
done
jq -e --arg image "$publisher_digest" \
  '.services["publisher-id"].source.image == $image' "$source_patch_file" >/dev/null

publisher_bin="$TMP/publisher-bin"
mkdir -p "$publisher_bin"
cat >"$publisher_bin/spacetime" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == --config-path ]]; then
  test -s "$2"
  printf '%s\n' "$2" >> "$TEST_PUBLISHER_CONFIG_LOG"
  shift 2
fi
case "$1" in
  publish)
    [[ " $* " == *" --delete-data=never "* ]]
    exit 0
    ;;
  describe)
    case "${TEST_SCHEMA_FORM:-array}" in
      array)
        printf '{"reducers":[],"tables":[{"name":"organization"}],"types":[],"typespace":{}}\n'
        ;;
      map)
        printf '{"reducers":[],"tables":{"organization":{"columns":[]}},"types":[],"typespace":{}}\n'
        ;;
      sections)
        printf '{"sections":[{"Typespace":{"types":[]}},{"Types":[]},{"Tables":[{"source_name":"organization"}]},{"Reducers":[]}]}\n'
        ;;
      missing)
        printf '{"reducers":[],"tables":[],"types":[],"typespace":{}}\n'
        ;;
    esac
    ;;
  sql)
    case "$3" in
      'SELECT skill_key, is_system FROM ai_skill WHERE organization_id = 0')
        if [[ "${TEST_CATALOG_FORM:-complete}" == incomplete && ! -e "$TEST_CATALOG_MIGRATION_LOG" ]] ||
           [[ "${TEST_CATALOG_FORM:-complete}" == unrepaired ]]; then
          jq '[{rows: map([.skill_key, true])}]' "$TEST_BUILTIN_SKILL_CATALOG"
        else
          jq -s '[{rows: (add | map([.skill_key, true]))}]' "$TEST_BUILTIN_SKILL_CATALOG" "$TEST_INFRASTRUCTURE_SKILL_CATALOG"
        fi
        ;;
      'SELECT organization_id, id, name, permissions FROM role WHERE organization_id > 0 AND is_system = true AND is_active = true')
        printf '[{"rows":[[7,43,"owner",["*:*"]],[7,42,"Owner",["*:*"]],[8,44,"admin",["*:*"]],[9,45,"owner",["product:read"]]]}]\n'
        ;;
      'SELECT organization_id, role_id, capability_key FROM ai_capability_role_grant')
        if [[ "${TEST_OWNER_DEFAULTS:-complete}" == incomplete && ! -e "$TEST_CATALOG_MIGRATION_LOG" ]] ||
           [[ "${TEST_OWNER_DEFAULTS:-complete}" == unrepaired ]]; then
          jq '[{rows: (map(select(.capability_key != "ai.document.ocr") | [7,42,.capability_key]) + [[7,43,"ai.document.ocr"]])}]' "$TEST_OWNER_AI_DEFAULTS"
        else
          jq '[{rows: map([7,42,.capability_key])}]' "$TEST_OWNER_AI_DEFAULTS"
        fi
        ;;
      *) exit 92 ;;
    esac
    ;;
  call)
    [[ "$3" == apply_global_migrations ]]
    printf '%s\n' "$3" >> "$TEST_CATALOG_MIGRATION_LOG"
    ;;
  *)
    exit 91
    ;;
esac
EOF
cat >"$publisher_bin/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$publisher_bin/spacetime" "$publisher_bin/sleep"

export TEST_PUBLISHER_CONFIG_LOG="$TMP/publisher-config-paths"
export TEST_CATALOG_MIGRATION_LOG="$TMP/catalog-migration.log"
export TEST_BUILTIN_SKILL_CATALOG="$ROOT/spacetimedb/assets/ai-builtin-skills.json"
export TEST_INFRASTRUCTURE_SKILL_CATALOG="$ROOT/spacetimedb/assets/ai-infrastructure-skills.json"
export TEST_OWNER_AI_DEFAULTS="$ROOT/spacetimedb/assets/ai-owner-capability-grants.json"

publisher_output="$(env \
  "PATH=$publisher_bin:$PATH" \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh")"
grep -Fq 'SpacetimeDB publish and schema verification passed for lumiere-test' <<<"$publisher_output"
test ! -e "$TEST_CATALOG_MIGRATION_LOG"

env \
  "PATH=$publisher_bin:$PATH" \
  TEST_CATALOG_FORM=incomplete \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >/dev/null
test "$(cat "$TEST_CATALOG_MIGRATION_LOG")" = apply_global_migrations

if env \
  "PATH=$publisher_bin:$PATH" \
  TEST_CATALOG_FORM=unrepaired \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >"$TMP/unrepaired-catalog.log" 2>&1; then
  echo "publisher accepted an incomplete built-in AI catalog" >&2
  exit 1
fi
grep -Fq 'Built-in AI skills still missing after migration:' "$TMP/unrepaired-catalog.log"

env \
  "PATH=$publisher_bin:$PATH" \
  TEST_CATALOG_MIGRATION_LOG="$TMP/owner-grant-migration.log" \
  TEST_OWNER_DEFAULTS=incomplete \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >/dev/null
test "$(cat "$TMP/owner-grant-migration.log")" = apply_global_migrations

if env \
  "PATH=$publisher_bin:$PATH" \
  TEST_OWNER_DEFAULTS=unrepaired \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >"$TMP/unrepaired-owner-grants.log" 2>&1; then
  echo "publisher accepted a missing Owner AI grant" >&2
  exit 1
fi
grep -Fq 'Owner AI capability grants still missing after migration: 1' "$TMP/unrepaired-owner-grants.log"

env \
  "PATH=$publisher_bin:$PATH" \
  TEST_SCHEMA_FORM=map \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >/dev/null

env \
  "PATH=$publisher_bin:$PATH" \
  TEST_SCHEMA_FORM=sections \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >/dev/null

if env \
  "PATH=$publisher_bin:$PATH" \
  TEST_SCHEMA_FORM=missing \
  STDB_HOST=http://spacetimedb.test \
  STDB_MODULE=lumiere-test \
  STDB_SERVER_TOKEN=not-a-real-secret \
  bash "$ROOT/scripts/railway-publish-spacetimedb.sh" >/dev/null 2>&1; then
  echo "publisher accepted a schema without the organization table" >&2
  exit 1
fi

while IFS= read -r config_path; do
  test ! -e "$config_path"
done < "$TEST_PUBLISHER_CONFIG_LOG"

# Verify partial-rollout revision inspection and safe non-destructive recovery.
expected_digest="ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:$(printf 'b%.0s' {1..64})"
stale_digest="ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:$(printf 'c%.0s' {1..64})"
cat >"$TMP/status-skew.json" <<EOF
{
  "id": "project-test",
  "environments": {
    "edges": [
      {
        "node": {
          "id": "environment-test",
          "name": "production",
          "serviceInstances": {
            "edges": [
              {
                "node": {
                  "serviceId": "service-api-id",
                  "serviceName": "api-server",
                  "environmentId": "environment-test",
                  "activeDeployments": [
                    {"id": "dep-api", "status": "SUCCESS", "meta": {"image": "$expected_digest"}}
                  ],
                  "latestDeployment": {"id": "dep-api", "status": "SUCCESS", "meta": {"image": "$expected_digest"}}
                }
              },
              {
                "node": {
                  "serviceId": "service-wf-id",
                  "serviceName": "workflow-worker",
                  "environmentId": "environment-test",
                  "activeDeployments": [
                    {"id": "dep-wf", "status": "SUCCESS", "meta": {"image": "$stale_digest"}}
                  ],
                  "latestDeployment": {"id": "dep-wf", "status": "SUCCESS", "meta": {"image": "$stale_digest"}}
                }
              }
            ]
          }
        }
      }
    ]
  }
}
EOF

if env \
  "PATH=$TMP:$PATH" \
  RAILWAY_PROJECT_ID=project-test \
  RAILWAY_ENVIRONMENT=production \
  TEST_RAILWAY_STATUS_FILE="$TMP/status-skew.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" verify-revisions \
    "api-server=$expected_digest" \
    "workflow-worker=$expected_digest" >"$TMP/verify-skew.log" 2>&1; then
  echo "verify-revisions accepted skewed service digests" >&2
  exit 1
fi
grep -Fq 'workflow-worker: MISMATCH' "$TMP/verify-skew.log"

env \
  "PATH=$TMP:$PATH" \
  RAILWAY_PROJECT_ID=project-test \
  RAILWAY_ENVIRONMENT=production \
  TEST_RAILWAY_STATUS_FILE="$TMP/status-skew.json" \
  bash "$ROOT/scripts/railway-stack-release.sh" verify-revisions \
    "api-server=$expected_digest" >/dev/null

if env \
  "PATH=$TMP:$PATH" \
  RAILWAY_PROJECT_ID=project-test \
  RAILWAY_ENVIRONMENT=production \
  bash "$ROOT/scripts/railway-stack-release.sh" recover-services \
    "spacetimedb-publisher=$expected_digest" >"$TMP/recover-refused.log" 2>&1; then
  echo "recover-services allowed destructive/schema service rollback" >&2
  exit 1
fi
grep -Fq 'refuses destructive or schema-mutating service spacetimedb-publisher' "$TMP/recover-refused.log"

echo "railway stack release tests passed"
