#!/usr/bin/env bash
# Steps of the manual contracts release (job `release-contracts`).
#
# Contract release is manual while the migration lineage is reconciled. A
# reviewed run checks all published migration history before committing or
# publishing a candidate.
#
# Version: one patch step above the highest of the branch pin and every
# published tag, so concurrent branches never reuse a number. Each component
# rolls over after 999 (0.0.999 -> 0.1.0, 0.999.999 -> 1.0.0). A run may
# request an explicit higher version.
#
# Function bodies are not indented: they contain here-documents.
#
# Usage: release-contracts.sh <step>
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
readonly ROOT
cd "$ROOT"

configure_access() {
mkdir -p ~/.ssh
chmod 700 ~/.ssh
# A dedicated write key is preferred; the shared deploy key is the fallback.
# CircleCI variables are single-line, so the key may be base64-encoded.
key="${LUMIERE_CONTRACTS_PUBLISH_KEY:-${LUMIERE_CONTRACTS_DEPLOY_KEY:-}}"
[[ -n "$key" ]] || { echo "Add LUMIERE_CONTRACTS_PUBLISH_KEY to the contracts-release context" >&2; exit 1; }
[[ -n "${GITHUB_TOKEN:-}" ]] || { echo "Add GITHUB_TOKEN (contents: write) to the contracts-release context" >&2; exit 1; }
umask 077
if [[ "$key" == "-----BEGIN"* ]]; then
  printf '%s\n' "$key" > ~/.ssh/lumiere_contracts
else
  printf '%s' "$key" | base64 --decode > ~/.ssh/lumiere_contracts
fi
ssh-keygen -y -P '' -f ~/.ssh/lumiere_contracts >/dev/null
# GitHub's published host key is pinned rather than trusted on first use.
echo 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' > ~/.ssh/lumiere_known_hosts
# Offer only the contracts key: with CircleCI's checkout key in the agent,
# GitHub would authenticate as this repository's deploy key instead.
echo 'export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/lumiere_contracts -o IdentitiesOnly=yes -o IdentityAgent=none -o UserKnownHostsFile=$HOME/.ssh/lumiere_known_hosts"' >> "$BASH_ENV"

# The application repository uses HTTPS. CircleCI's checkout rewrites GitHub
# HTTPS URLs to SSH, which would select the contracts key.
git config --global --unset-all 'url.ssh://git@github.com.insteadOf' || true
git remote set-url origin "https://github.com/$GITHUB_REPOSITORY.git"
git config credential.helper '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GITHUB_TOKEN"; }; f'
git config user.name "lumiere-ci"
git config user.email "codegen@lumiere.local"

# Release the branch head, not the triggering commit: a queued run releases
# the latest sources.
git fetch origin "+refs/heads/$GITHUB_REF_NAME:refs/remotes/origin/$GITHUB_REF_NAME" --tags
git checkout --quiet -B "$GITHUB_REF_NAME" "refs/remotes/origin/$GITHUB_REF_NAME"
}

resolve_versions() {
git ls-remote --tags --refs "$CONTRACTS_REMOTE" > "$RUNNER_TEMP/contract-tags"
python3 - "$RUNNER_TEMP/contract-tags" <<'PY'
import json
import os
import re
import sys
from pathlib import Path

semver = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")

def parse(version):
    match = semver.fullmatch(version)
    return tuple(int(part) for part in match.groups()) if match else None

manifest = json.loads(Path("release-compatibility-manifest.json").read_text(encoding="utf-8"))
previous = manifest["lumiere_contracts"]["version"]
cargo = Path("Cargo.toml").read_text(encoding="utf-8")
expected_path = 'path = "vendor/lumiere-contracts/crates/lumiere-contracts"'
if expected_path not in cargo:
    raise SystemExit("Cargo.toml does not consume the verified vendored contracts path")
pinned = parse(previous)
if pinned is None:
    raise SystemExit(f"current pin {previous!r} is not x.y.z")

published = {
    parsed
    for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines()
    if (parsed := parse(line.rsplit("refs/tags/v", 1)[-1].strip())) is not None
}
floor = max(published | {pinned})

requested = os.environ.get("REQUESTED_VERSION", "").strip()
if requested:
    wanted = parse(requested)
    if wanted is None:
        raise SystemExit(f"requested version {requested!r} is not x.y.z")
    if wanted in published:
        raise SystemExit(f"lumiere-contracts v{requested} already exists")
    if wanted <= floor:
        raise SystemExit(f"requested version {requested} must be above all published releases and current pin")
    version = requested
else:
    major, minor, patch = floor
    patch += 1
    if patch > 999:
        patch, minor = 0, minor + 1
    if minor > 999:
        minor, major = 0, major + 1
    version = f"{major}.{minor}.{patch}"

with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
    env.write(f"PREVIOUS_VERSION={previous}\n")
    env.write(f"PREVIOUS_REVISION={manifest['lumiere_contracts']['revision']}\n")
    env.write(f"PREVIOUS_IR_SHA256=sha256:{manifest['application_contract']['artifact_sha256']}\n")
    env.write(f"VERSION={version}\n")
highest = ".".join(map(str, floor))
print(f"pinned v{previous}, highest published v{highest}; next v{version}")
PY
}

# Presentation schemas and durable PostgreSQL artifacts ship with the release
# but are outside the IR hash.
stop_when_unchanged() {
CHECKOUT="$(bash scripts/resolve-pinned-contracts.sh)"
if python3 scripts/verify-contract-ir.py .contracts-staging/ir/lumiere-contract-ir-v2.json \
    --expect-schema-hash-from "$CHECKOUT/ir/lumiere-contract-ir-v2.json" >/dev/null 2>&1; then
  # Presentation schemas and durable PostgreSQL artifacts ship with the
  # release but are outside the IR hash.
  if diff -rq "$CHECKOUT/manifests/pg_ddl/migrations" .contracts-staging/manifests/pg_ddl/migrations >/dev/null 2>&1 \
      && cmp -s "$CHECKOUT/manifests/durable-pg-schema-manifest.json" .contracts-staging/manifests/durable-pg-schema-manifest.json \
      && diff -rq "$CHECKOUT/manifests/presentation" .contracts-staging/manifests/presentation; then
    echo "Generated contracts match v$PREVIOUS_VERSION; nothing to release."
    circleci-agent step halt
  else
    echo "IR matches v$PREVIOUS_VERSION but the durable PostgreSQL artifacts or presentation schemas differ; releasing."
  fi
fi
}

verify_migration_lineage() {
git clone --quiet --no-checkout "$CONTRACTS_REMOTE" "$RUNNER_TEMP/contract-history"
python3 scripts/verify-published-migrations.py \
  .contracts-staging "$RUNNER_TEMP/contract-history" "v$PREVIOUS_VERSION" --candidate-tag "v$VERSION"
}

# Every operation added or reshaped since the pinned release is recorded as one
# release-bound revision.
record_history() {
python3 - <<'PY'
import importlib.util
import json
import os
from pathlib import Path

spec = importlib.util.spec_from_file_location("history", "scripts/verify-operation-history.py")
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)

path = Path("lumiere-codegen/contract-operation-history.json")
previous = json.loads(path.read_text(encoding="utf-8"))
history._validate_history(previous)
current = history.build_history(Path(".contracts-staging/ir/lumiere-contract-ir-v2.json"))
# The revision chain binds the recorded operations; shape comparison
# uses them with approved compatibility exceptions applied.
recorded_operations = previous["operations"]
previous_operations = json.loads(json.dumps(recorded_operations))
for exception in previous["compatibility_exceptions"]:
    if exception["operation_id"] in previous_operations:
        previous_operations[exception["operation_id"]]["shape_fingerprint"] = exception["current_fingerprint"]
missing = sorted(set(previous_operations) - set(current["operations"]))
if missing:
    raise SystemExit(f"release must not drop operations: {missing}")
for operation_id, entry in previous_operations.items():
    if entry["name"] != current["operations"][operation_id]["name"]:
        raise SystemExit(f"release must not rename {operation_id}")
added = sorted(set(current["operations"]) - set(previous_operations))
changed = sorted(
    operation_id
    for operation_id, entry in previous_operations.items()
    if entry["shape_fingerprint"] != current["operations"][operation_id]["shape_fingerprint"]
)
print("added:", added)
print("changed:", changed)
if not added and not changed:
    print("operation set unchanged; history needs no revision")
    raise SystemExit(0)

def names(ids):
    return ", ".join(operation_id.removeprefix("erp.") for operation_id in ids) or "none"

reason = os.environ["REVISION_REASON"].strip() or (
    f"release on top of v{os.environ['PREVIOUS_VERSION']}: add {names(added)}; "
    f"change the shape of {names(changed)}"
)
current["retired_ids"] = previous["retired_ids"]
current["revisions"] = list(previous.get("revisions", []))
current["revisions"].append({
    "previous_release": "v" + os.environ["PREVIOUS_VERSION"],
    "previous_ir_sha256": os.environ["PREVIOUS_IR_SHA256"],
    "previous_operations_fingerprint": history.operation_set_fingerprint(recorded_operations),
    "current_operations_fingerprint": history.operation_set_fingerprint(current["operations"]),
    "operation_count": len(current["operations"]),
    "reason": reason,
})
path.write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")
PY
python3 scripts/verify-operation-history.py
}

commit_sources() {
python3 -B scripts/generate-finance-change-review-inventory.py
python3 -B scripts/generate-alpha-history-inventory.py
git add -A
git status --short
if ! git diff --cached --quiet; then
  git commit -m "chore(contracts): regenerate for v$VERSION"
  # Frontend/docs commits can advance the branch while regeneration
  # runs without changing the contract candidate. Replay the
  # generated-source commit on top instead of deadlocking the release.
  for attempt in 1 2 3; do
    if git push origin "HEAD:${GITHUB_REF_NAME}"; then
      break
    fi
    git pull --rebase origin "${GITHUB_REF_NAME}"
    if [ "$attempt" = "3" ]; then
      echo >&2 "could not push regenerated contract sources to ${GITHUB_REF_NAME}."
      exit 1
    fi
  done
fi
}

regenerate_clean() {
make clean-contracts-live-staging
make generate-presentation-schemas schema-snapshot generate-stdb-rust-sdk generate-stdb-ts-sdk codegen
dirty="$(git status --porcelain --untracked-files=normal -- spacetimedb crates/presentation-core crates/policy-core crates/file-inspection crates/report-schedule lumiere-codegen crates/stdb-auth/assets/resource_registry.json)"
if [ -n "$dirty" ]; then
  echo "Regeneration is not reproducible from the committed tree:"
  echo "$dirty"
  git diff --stat
  exit 1
fi
python3 scripts/verify-operation-history.py
python3 scripts/verify-contract-ir.py .contracts-staging/ir/lumiere-contract-ir-v2.json --require-clean
python3 -B scripts/generate-finance-change-review-inventory.py --check
python3 -B scripts/generate-alpha-history-inventory.py --check
}

# api-server consumes durable follow-up migrations from the migration ledger. A
# pending one has no catalog entry, so publishing it would fail every database's
# startup verification; stop before anything is published.
require_promoted_migrations() {
python3 - <<'PY'
import json
import sys

manifest = json.load(open(".contracts-staging/manifests/durable-pg-schema-manifest.json", encoding="utf-8"))
pending = [entry["name"] for entry in manifest.get("migrations", []) if entry.get("state") != "released"]
if pending:
    sys.exit(
        "Durable PostgreSQL migrations must be promoted into lumiere-codegen/pg-migration-ledger "
        "and added to the api-server catalog before release: " + ", ".join(pending)
    )
PY
}

publish_release() {
cd "$RUNNER_TEMP/contracts-release/repo"
# Recheck the exact prepared artifacts and fresh refs immediately before
# publishing. Atomic, non-force push rejects any concurrent publisher.
git fetch origin main --tags
python3 "$ROOT/scripts/verify-published-migrations.py" \
  "$PWD" "$PWD" "v$PREVIOUS_VERSION" --candidate-tag "v$VERSION"
git -c user.name="lumiere-codegen" -c user.email="codegen@lumiere.local" \
  tag -a "v$VERSION" -m "Generated contracts release v$VERSION"
git push --atomic origin HEAD:main "refs/tags/v$VERSION"
}

pin_release() {
REVISION="$(git -C "$RUNNER_TEMP/contracts-release/repo" rev-parse HEAD)"
rm -f "vendor/lumiere-contracts-rust-$PREVIOUS_VERSION.tar.gz" \
  "vendor/lumiere-contracts-rust-$PREVIOUS_VERSION.tar.gz.sha256" \
  "vendor/lumiere-contracts-rust-$PREVIOUS_VERSION.sha256"
bash scripts/package-contracts-rust.sh \
  "$RUNNER_TEMP/contracts-release/repo" "$VERSION" vendor
sed -i "s/lumiere-contracts-$PREVIOUS_VERSION\.tgz/lumiere-contracts-$VERSION.tgz/" \
  frontend/packages/presentation-core/package.json \
  frontend/packages/query-hooks/package.json \
  frontend/packages/stdb/package.json
# Keep the application build self-contained. Railway must not need a
# private GitHub credential merely to install the released frontend
# contracts package.
PACK_DIR="$RUNNER_TEMP/contracts-release/package"
rm -rf "$PACK_DIR"
mkdir -p "$PACK_DIR" frontend/vendor
PACK_JSON="$(npm pack "$RUNNER_TEMP/contracts-release/repo/packages/contracts" \
  --pack-destination "$PACK_DIR" --json)"
PACK_FILENAME="$(jq -r '.[0].filename // empty' <<<"$PACK_JSON")"
test "$PACK_FILENAME" = "lumiere-contracts-$VERSION.tgz"
test "$(tar -xOf "$PACK_DIR/$PACK_FILENAME" package/package.json | jq -r .name)" = "@lumiere/contracts"
test "$(tar -xOf "$PACK_DIR/$PACK_FILENAME" package/package.json | jq -r .version)" = "$VERSION"
rm -f frontend/vendor/lumiere-contracts-*.tgz
cp "$PACK_DIR/$PACK_FILENAME" "frontend/vendor/$PACK_FILENAME"
pnpm --dir frontend install --lockfile-only --no-frozen-lockfile
# pnpm 10 can retain the file: specifier and integrity while dropping
# the tarball locator, which makes the following frozen install fall
# back to the public registry for this private package.
python3 - "$VERSION" <<'PY'
import re
import sys
from pathlib import Path

version = sys.argv[1]
tarball = f"file:vendor/lumiere-contracts-{version}.tgz"
path = Path("frontend/pnpm-lock.yaml")
contents = path.read_text(encoding="utf-8")
package = re.escape(f"'@lumiere/contracts@{tarball}':")
pattern = rf"({package}\n    resolution: \{{integrity: [^}}\n]+)(\}})"
contents, count = re.subn(pattern, rf"\1, tarball: {tarball}\2", contents, count=1)
if count != 1:
    raise SystemExit("expected one vendored @lumiere/contracts lockfile package entry")
path.write_text(contents, encoding="utf-8")
PY
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend contracts:generate-browser-operations
pnpm --dir frontend contracts:generate-dashboard-scope
if grep -q 'github.com/KevTiv/lumiere-contracts' frontend/pnpm-lock.yaml; then
  echo "pnpm-lock.yaml still requires private GitHub access" >&2
  exit 1
fi
sed -i "s/$PREVIOUS_VERSION/$VERSION/g; s/$PREVIOUS_REVISION/$REVISION/g" \
  api-server/src/presentation_dictionary.rs
python3 - "$RUNNER_TEMP/contracts-release/repo" "$REVISION" <<'PY'
import hashlib
import json
import os
import sys
from pathlib import Path

checkout, revision = Path(sys.argv[1]), sys.argv[2]
version = os.environ["VERSION"]
pin = json.loads((checkout / "ir/PIN.json").read_text(encoding="utf-8"))
path = Path("release-compatibility-manifest.json")
manifest = json.loads(path.read_text(encoding="utf-8"))
manifest["application_contract"].update({
    "artifact_sha256": pin["artifact_sha256"],
    "schema_hash": pin["schema_hash"],
    "source_commit": pin["source_commit"],
    "source_repository": pin["source_repository"],
})
durable = manifest["durable_postgres"]
durable["checksum"] = "sha256:" + hashlib.sha256((checkout / durable["sql_path"]).read_bytes()).hexdigest()
manifest["lumiere_contracts"].update({"version": version, "tag": f"v{version}", "revision": revision})
history = Path(manifest["operation_history"]["path"]).read_bytes()
manifest["operation_history"]["checksum"] = "sha256:" + hashlib.sha256(history).hexdigest()
manifest["minimum_client_contract"]["generated_contract_release"] = version
path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY
bash scripts/prepare-vendored-contracts-rust.sh
cargo update -p lumiere-contracts
cargo metadata --locked --no-deps --format-version 1 >/dev/null
# Migration SQL ships in lumiere-contracts, so the application catalog
# checksum moves with the pin; compute it with the runtime's own function.
export CATALOG_CHECKSUM="$(cargo run -q --locked -p api-server --example migration_catalog_checksum)"
case "$CATALOG_CHECKSUM" in sha256:*) ;; *) echo "bad catalog checksum: $CATALOG_CHECKSUM"; exit 1 ;; esac
python3 - <<'PY'
import json
import os
from pathlib import Path

path = Path("release-compatibility-manifest.json")
manifest = json.loads(path.read_text(encoding="utf-8"))
manifest["durable_postgres"]["application_catalog_checksum"] = os.environ["CATALOG_CHECKSUM"]
path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY
python3 scripts/verify-release-manifest.py
git diff --stat
}

commit_pin() {
git add Cargo.lock frontend/packages/presentation-core/package.json \
  frontend/packages/query-hooks/package.json frontend/packages/stdb/package.json \
  frontend/packages/stdb/src/generated/browser-operation-ids.ts \
  frontend/web/hooks/stored-dashboard-resource-scope.generated.ts \
  frontend/pnpm-lock.yaml frontend/vendor \
  api-server/src/presentation_dictionary.rs \
  release-compatibility-manifest.json vendor
git commit -m "chore(contracts): publish and pin v$VERSION"
# The tag is already published, so land the pin even if the branch
# moved: replay it on top. A newer contract change there triggers
# its own release.
for attempt in 1 2 3; do
  if git push origin "HEAD:${GITHUB_REF_NAME}"; then
    exit 0
  fi
  git pull --rebase origin "${GITHUB_REF_NAME}"
done
echo >&2 "could not push the v$VERSION pin to ${GITHUB_REF_NAME}; pin it by hand."
exit 1
}

case "${1:-}" in
  configure-access | \
  resolve-versions | \
  stop-when-unchanged | \
  verify-migration-lineage | \
  record-history | \
  commit-sources | \
  regenerate-clean | \
  require-promoted-migrations | \
  publish-release | \
  pin-release | \
  commit-pin)
    "${1//-/_}"
    ;;
  *)
    echo "Unknown contracts release step: ${1:-}" >&2
    exit 2
    ;;
esac
