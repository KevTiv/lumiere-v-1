#!/usr/bin/env bash
# Leave only third-party dependencies in target/ before it is cached, so local
# crates are always rebuilt from source. Must run after every use of target/.
# Usage: prune-rust-cache.sh <workspace-directory>
set -euo pipefail

workspace="${1:?workspace directory is required}"
target="$workspace/target"
[[ -d "$target" ]] || exit 0
find "$target" -type d -name incremental -prune -exec rm -rf {} +
mapfile -t packages < <(
  cargo metadata --locked --no-deps --format-version 1 --manifest-path "$workspace/Cargo.toml" |
    jq -r '.packages[].name'
)
arguments=()
for package in "${packages[@]}"; do arguments+=(-p "$package"); done
# `cargo clean -p` covers one profile of one target at a time.
triples=("")
[[ ! -d "$target/wasm32-unknown-unknown" ]] || triples+=(wasm32-unknown-unknown)
for triple in "${triples[@]}"; do
  for profile in dev release; do
    cargo clean --quiet --locked --manifest-path "$workspace/Cargo.toml" \
      --profile "$profile" ${triple:+--target "$triple"} "${arguments[@]}"
  done
done
# Dependency snapshots restored across lockfile changes only ever grow. Start
# over instead of publishing one that costs more to transfer than to rebuild.
size_mb="$(du -sm "$target" | cut -f1)"
echo "Rust dependency snapshot: ${size_mb} MB"
if (( size_mb > 8192 )); then
  echo "Snapshot is over 8 GB; dropping compiled dependencies."
  rm -rf "$target"
fi
