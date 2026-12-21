#!/usr/bin/env bash
# Transitional publisher. It publishes the canonical, checksummed IR handoff
# plus the current bindings/manifests/TS outputs under one tag. Target-specific
# emission moves to lumiere-contracts next; once that repository can regenerate
# every package from IR alone, remove the direct output-copying sections below.
#
# Prerequisites: `make generate-stdb-rust-sdk && make generate-stdb-ts-sdk &&
# make codegen` must have already populated .contracts-staging/. Run via
# `make publish-contracts VERSION=x.y.z`.
#
# Versioning: bump the schema axis (LumiereSchemaManifest.version) when the
# serialized IR shape changes; bump the contract axis (this script's VERSION
# arg) for any released change. See
# docs/plans/contracts-extraction-execution-plan.md §4.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="$ROOT/.contracts-staging"
CONTRACTS_REPO="${LUMIERE_CONTRACTS_REPO:-git@github.com:KevTiv/lumiere-contracts.git}"
VERSION="${1:?usage: publish-contracts.sh <version, e.g. 0.1.0>}"
BUILD_CACHE_ROOT="${LUMIERE_CONTRACTS_BUILD_CACHE_DIR:-$ROOT/target/contracts-release}"
CONTRACTS_CARGO_TARGET_DIR="${LUMIERE_CONTRACTS_CARGO_TARGET_DIR:-$BUILD_CACHE_ROOT/cargo}"
CONTRACTS_NPM_CACHE_DIR="${LUMIERE_CONTRACTS_NPM_CACHE_DIR:-$BUILD_CACHE_ROOT/npm-cache}"
mkdir -p "$CONTRACTS_CARGO_TARGET_DIR" "$CONTRACTS_NPM_CACHE_DIR"
if [[ ! -d "$STAGING/bindings" || ! -d "$STAGING/manifests" ]]; then
  echo "error: $STAGING/{bindings,manifests} missing — run make generate-stdb-rust-sdk && make codegen first" >&2
  exit 1
fi
if [[ ! -d "$STAGING/ts/generated" ]]; then
  echo "error: $STAGING/ts/generated missing — run make generate-stdb-ts-sdk && make codegen first" >&2
  exit 1
fi
for presentation in module-draft preview-contract saved-draft-contract personal-page-layout; do
  if [[ ! -f "$STAGING/ts/presentation/$presentation.ts" \
    || ! -f "$STAGING/ts/presentation/$presentation.schema.json" \
    || ! -f "$STAGING/manifests/presentation/$presentation.schema.json" ]]; then
    echo "error: presentation contract $presentation missing — run make generate-presentation-contracts first" >&2
    exit 1
  fi
done
if [[ ! -f "$STAGING/ir/lumiere-contract-ir-v2.json" \
  || ! -f "$STAGING/ir/lumiere-contract-ir-v2.json.sha256" ]]; then
  echo "error: canonical contract IR v2 artifact missing — run make codegen first" >&2
  exit 1
fi
if [[ ! -f "$STAGING/ir/agent-capability-registry-v1.json" \
  || ! -f "$STAGING/ir/agent-capability-registry-v1.json.sha256" ]]; then
  echo "error: agent capability artifact or checksum sidecar missing — run make codegen first" >&2
  exit 1
fi

python3 "$ROOT/scripts/verify-contract-ir.py" \
  "$STAGING/ir/lumiere-contract-ir-v2.json" --require-clean
python3 "$ROOT/scripts/verify-agent-capability-artifact.py" \
  "$STAGING/ir/agent-capability-registry-v1.json"

# The verifier validates the capability artifact's own shape and checksum. A
# publisher must also prove that it is the clean output for the exact IR being
# transferred; otherwise an old, valid artifact could be paired with a newer
# contract release.
python3 - "$STAGING/ir/lumiere-contract-ir-v2.json" \
  "$STAGING/ir/agent-capability-registry-v1.json" <<'PY'
import json
import sys

ir_path, capability_path = sys.argv[1:]
with open(ir_path, encoding="utf-8") as source:
    ir = json.load(source)
with open(capability_path, encoding="utf-8") as source:
    capability = json.load(source)

if ir.get("source_dirty") is not False:
    raise SystemExit("publish-contracts: canonical IR source is dirty")
source_ir = capability.get("source_ir")
if not isinstance(source_ir, dict):
    raise SystemExit("publish-contracts: capability artifact source_ir is missing")
for field in ("ir_version", "source_commit", "source_dirty", "schema_hash"):
    if source_ir.get(field) != ir.get(field):
        raise SystemExit(
            f"publish-contracts: capability artifact source_ir.{field} does not match canonical IR"
        )
if source_ir.get("source_dirty") is not False:
    raise SystemExit("publish-contracts: capability artifact source IR is dirty")
PY

SOURCE_REPO="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
if [[ -z "$SOURCE_REPO" ]]; then
  SOURCE_REPO="$(git -C "$ROOT" rev-parse --show-toplevel)"
fi
readarray -t IR_METADATA < <(python3 - "$STAGING/ir/lumiere-contract-ir-v2.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    ir = json.load(source)
print(ir["source_commit"])
print(ir["ir_version"])
print(ir["schema_hash"])
print(__import__("hashlib").sha256(open(sys.argv[1], "rb").read()).hexdigest())
PY
)
SOURCE_COMMIT="${IR_METADATA[0]}"
IR_VERSION="${IR_METADATA[1]}"
SCHEMA_HASH="${IR_METADATA[2]}"
IR_SHA256="${IR_METADATA[3]}"

# A prepare directory retains a fully checked local candidate for review.
# No remote branch or immutable tag is changed in this mode.
if [[ -n "${LUMIERE_CONTRACTS_PREPARE_DIR:-}" ]]; then
  WORK="$LUMIERE_CONTRACTS_PREPARE_DIR"
  if [[ -e "$WORK" ]]; then
    echo "error: prepare directory already exists: $WORK" >&2
    exit 1
  fi
  mkdir -p "$WORK"
else
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
fi

git clone --quiet "$CONTRACTS_REPO" "$WORK/repo"
if [[ -z "${LUMIERE_CONTRACTS_PREPARE_DIR:-}" ]]; then
  PINNED_TAG="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["lumiere_contracts"]["tag"])' "$ROOT/release-compatibility-manifest.json")"
  python3 "$ROOT/scripts/verify-published-migrations.py" "$STAGING" "$WORK/repo" "$PINNED_TAG" --candidate-tag "v$VERSION"
fi
cd "$WORK/repo"

# Immutable source handoff. Downstream emitters must eventually consume only
# this file selected by its sidecar digest; they must not inspect lumiere-v-1.
mkdir -p ir
rm -f ir/lumiere-contract-ir-v1.json ir/lumiere-contract-ir-v1.json.sha256 ir/PIN-v1.json
cp "$STAGING/ir/lumiere-contract-ir-v2.json" ir/
cp "$STAGING/ir/lumiere-contract-ir-v2.json.sha256" ir/
cp "$STAGING/ir/agent-capability-registry-v1.json" ir/
cp "$STAGING/ir/agent-capability-registry-v1.json.sha256" ir/

# Keep one immutable provenance pin per IR generation. `PIN.json` is only the
# active-generation pointer consumed by downstream emitters. The source commit
# comes from each IR itself so a pin cannot accidentally describe a different
# checkout than the artifact that produced it.
python3 - "$SOURCE_REPO" "$SOURCE_COMMIT" "$IR_SHA256" "$IR_VERSION" "$SCHEMA_HASH" <<'PY'
import json
import sys
from pathlib import Path

def write_pin(path, source_commit, artifact_sha256, ir_version, schema_hash, artifact_name):
    Path(path).write_text(
        json.dumps(
            {
                "artifact_sha256": artifact_sha256,
                "ir_version": int(ir_version),
                "path": f"ir/{artifact_name}",
                "schema_hash": schema_hash,
                "source_commit": source_commit,
                "source_repository": sys.argv[1],
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

write_pin(
    "ir/PIN-v2.json", sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5],
    "lumiere-contract-ir-v2.json",
)
Path("ir/PIN.json").write_text(Path("ir/PIN-v2.json").read_text(encoding="utf-8"), encoding="utf-8")
PY

rm -rf crates/lumiere-contracts/src/bindings
mkdir -p crates/lumiere-contracts/src/bindings
cp -R "$STAGING/bindings/." crates/lumiere-contracts/src/bindings/
rm -rf manifests
mkdir -p manifests
cp -R "$STAGING/manifests/." manifests/
# These two descriptors are companion-generated from the canonical IR. Never
# let copies inherited from pinned staging masquerade as publisher inputs.
rm -f manifests/application-operations.json manifests/resource-registry.json
echo "$VERSION" > CONTRACT_VERSION

# Restore contracts-owned manifests before the Rust crate enumerates them.
# Preserve reviewed capability entries while binding them to the new source.
# The companion generator below validates every retained descriptor against
# the new canonical IR and fails if any entry no longer matches. This does
# not admit new capabilities, including newly added operations.
python3 - <<'PY'
import hashlib
import json
from pathlib import Path

path = Path("ir/agent-capability-registry-v1.json")
checksum = path.with_suffix(path.suffix + ".sha256")
raw = path.read_bytes()
if checksum.read_text().split() != [hashlib.sha256(raw).hexdigest(), path.name]:
    raise SystemExit("existing agent capability checksum mismatch")
artifact = json.loads(raw)
pin = json.loads(Path("ir/PIN.json").read_text())
artifact["source_ir"] = {
    "ir_version": pin["ir_version"],
    "source_commit": pin["source_commit"],
    "source_dirty": False,
    "schema_hash": pin["schema_hash"],
}
raw = (json.dumps(artifact, indent=2) + "\n").encode()
path.write_bytes(raw)
checksum.write_text(f"{hashlib.sha256(raw).hexdigest()}  {path.name}\n")
PY
python3 scripts/generate-from-ir.py

# lib.rs re-exports the generated bindings module tree and exposes each
# manifest as a &'static str const via include_str!.
{
  echo "//! Generated-only crate. Do not hand-edit."
  echo "//! Published from lumiere-v-1 by scripts/publish-contracts.sh."
  echo
  echo '#[cfg(feature = "bindings")]'
  echo "pub mod bindings;"
  echo
  echo "/// Compact canonical descriptors generated from the IR v2 pin."
  echo '#[cfg(feature = "v2")]'
  echo "pub mod generated;"
  echo
  echo "pub mod manifests {"
  while IFS= read -r f; do
    rel="${f#manifests/}"
    name="${rel%.json}"
    name="${name%.sql}"
    const_name="$(echo "$name" | tr 'a-z/.-' 'A-Z____')"
    echo "    pub const ${const_name}: &str = include_str!(\"../../../manifests/${rel}\");"
  done < <(find manifests -type f \( -name '*.json' -o -name '*.sql' \) | LC_ALL=C sort)
  echo "}"
} > crates/lumiere-contracts/src/lib.rs

if [[ ! -f crates/lumiere-contracts/src/bindings/mod.rs ]]; then
  {
    for f in crates/lumiere-contracts/src/bindings/*.rs; do
      [[ "$(basename "$f")" == "mod.rs" ]] && continue
      echo "pub mod $(basename "$f" .rs);"
    done
  } > crates/lumiere-contracts/src/bindings/mod.rs
fi

sed -i.bak "s/^version = .*/version = \"$VERSION\"/" crates/lumiere-contracts/Cargo.toml
rm -f crates/lumiere-contracts/Cargo.toml.bak

# The generated Rust package manifest is contract-owned. Reassert its feature
# surface on every release so a drifted companion main branch cannot silently
# drop the bindings/v2 API required by pinned consumers.
python3 - <<'PY'
import re
from pathlib import Path

path = Path("crates/lumiere-contracts/Cargo.toml")
manifest = path.read_text(encoding="utf-8")
# Retain companion-owned test/build/target sections while reasserting the
# generated feature/dependency surface. New fixture dependencies must survive.
sections = re.split(r"(?=^\[)", manifest, flags=re.MULTILINE)
retained = "".join(
    section for section in sections
    if section.startswith("[")
    and section.splitlines()[0] not in {"[package]", "[features]", "[dependencies]"}
)
package = next(section for section in sections if section.startswith("[package]\n")).rstrip()
path.write_text(
    package
    + f'''\n\n[features]
default = ["bindings"]
bindings = ["dep:spacetimedb-sdk"]
v2 = []

[dependencies]
spacetimedb-sdk = {{ version = "=2.8.2", optional = true }}
serde_json = "1.0"
''' + ("\n" + retained if retained else ""),
    encoding="utf-8",
)
PY

# The release publishes Rust source, not a compiled library. Type-check every
# generated feature while reusing one stable target directory across releases.
# This is stronger than the former default-feature-only `cargo build` and avoids
# code generation for an artifact that is discarded.
CARGO_INCREMENTAL=0 CARGO_TARGET_DIR="$CONTRACTS_CARGO_TARGET_DIR" \
  cargo check --quiet --all-features --manifest-path crates/lumiere-contracts/Cargo.toml

# TypeScript package: verbatim spacetime-generate output + lumiere-codegen
# TS/JSON artifacts. Kept at the exact same relative paths as they had in
# frontend/packages/stdb/src/generated, so nothing inside them needs an
# import rewrite — only consumers outside the tree change their specifier.
# Keep the contracts-owned package entrypoints, tests, and generator support
# files intact; only refresh the generated subtree and generated sidecars.
rm -rf packages/contracts/src/generated
cp -R "$STAGING/ts/generated" packages/contracts/src/generated
cp "$STAGING/ts/stdb-generated-sql-columns.json" packages/contracts/src/
cp "$STAGING/ts/stdb-reducer-invalidation.ts" packages/contracts/src/
# Presentation wire contracts generated from lumiere-v-1 Rust models. The
# schemas also ship under manifests/presentation for the Rust crate.
rm -rf packages/contracts/src/presentation
cp -R "$STAGING/ts/presentation" packages/contracts/src/presentation

# The contracts repository owns IR-derived targets. Run its generator after
# the immutable input has been copied so these targets are present even when
# the application staging directory was produced by an older codegen pass.
python3 scripts/generate-from-ir.py

for generated in query-registry.ts operation-inputs.ts operation-descriptors.ts; do
  if [[ ! -f "packages/contracts/src/generated/$generated" ]]; then
    echo "error: contracts generator did not emit packages/contracts/src/generated/$generated" >&2
    exit 1
  fi
done

# H2b's companion generator owns the language-specific capability surfaces;
# the JSON artifact above remains the immutable source handoff. Keep these
# assertions explicit so a release cannot silently omit one consumer surface.
for generated in \
  crates/lumiere-contracts/src/generated/agent_capabilities.rs \
  packages/contracts/src/generated/agent-capability-registry.ts; do
  if [[ ! -f "$generated" ]]; then
    echo "error: contracts generator did not emit $generated" >&2
    exit 1
  fi
done

node -e '
  const fs = require("fs");
  const p = "packages/contracts/package.json";
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  pkg.version = process.argv[1];
  fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
' "$VERSION"

(
  cd packages/contracts
  npm install --no-save --silent --cache "$CONTRACTS_NPM_CACHE_DIR"
  ./node_modules/.bin/tsc --noEmit -p tsconfig.json

  # Let the package own its build graph and entrypoints; keeping this here
  # avoids a stale publisher-side list as generated targets are added.
  npm run build
)

git add -A
if git diff --cached --quiet; then
  echo "publish-contracts: no changes to publish"
  exit 0
fi
git -c user.name="lumiere-codegen" -c user.email="codegen@lumiere.local" \
  commit --quiet -m "chore: publish generated contracts v$VERSION"
if [[ -n "${LUMIERE_CONTRACTS_PREPARE_DIR:-}" ]]; then
  echo "Prepared contracts v$VERSION at $WORK/repo"
  echo "Candidate commit: $(git rev-parse HEAD)"
  echo "Remote destination: $CONTRACTS_REPO (main and v$VERSION)"
  echo "No remote commit or tag was published."
  exit 0
fi
git tag -a "v$VERSION" -m "Generated contracts release v$VERSION"
git push --quiet --atomic origin HEAD:main "refs/tags/v$VERSION"

echo
echo "Published lumiere-contracts v$VERSION."
echo "Refresh the vendored release artifacts in lumiere-v-1:"
echo
echo "  vendor/lumiere-contracts-rust-$VERSION.tar.gz"
echo "  vendor/lumiere-contracts-rust-$VERSION.sha256"
echo
echo "  frontend package.json (wherever @lumiere/contracts is a dependency):"
echo "  Refresh frontend/vendor/lumiere-contracts-$VERSION.tgz from packages/contracts"
echo "  and regenerate frontend/pnpm-lock.yaml. The application consumes the"
echo "  immutable vendored package so Railway builds need no private GitHub token."
