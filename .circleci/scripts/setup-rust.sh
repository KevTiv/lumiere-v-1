#!/usr/bin/env bash
# Install current stable Rust.
# Usage: setup-rust.sh [components] [targets]   (comma-separated lists)
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -fsSL --retry 5 https://sh.rustup.rs |
    sh -s -- -y --profile minimal --default-toolchain none --no-modify-path
fi
arguments=(toolchain install stable --profile minimal --no-self-update)
[[ -z "${1:-}" ]] || arguments+=(--component "$1")
[[ -z "${2:-}" ]] || arguments+=(--target "$2")
rustup "${arguments[@]}"
rustup default stable
rustc --version --verbose
