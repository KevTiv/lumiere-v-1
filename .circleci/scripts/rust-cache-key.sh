#!/usr/bin/env bash
# Write the identity of a Rust dependency snapshot for CircleCI's checksum key.
# Usage: rust-cache-key.sh <workspace-directory>
set -euo pipefail

workspace="${1:?workspace directory is required}"
mkdir -p "$RUNNER_TEMP/cache-keys"
{
  rustc --version --verbose
  printf '%s-%s\n' "${ImageOS:?}" "${ImageVersion:?}"
  env | LC_ALL=C sort | grep -E '^(CARGO_(PROFILE|BUILD|INCREMENTAL)|RUSTFLAGS)' || true
} > "$RUNNER_TEMP/cache-keys/rust-toolchain"
{
  cat "$RUNNER_TEMP/cache-keys/rust-toolchain"
  sha256sum "$workspace/Cargo.lock"
} > "$RUNNER_TEMP/cache-keys/rust-dependencies"
