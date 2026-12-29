#!/usr/bin/env bash
# Install current stable Rust with rustfmt, which the SDK generators need.
# Usage: setup-rust.sh [targets]   (comma-separated)
set -euo pipefail

# Several large crates compiling at once can exceed this machine's memory.
if [[ "${CIRCLECI:-}" == true && ! -e /swapfile && -z "$(swapon --noheadings --show)" ]]; then
  sudo fallocate -l 8G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
fi

export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -fsSL --retry 5 https://sh.rustup.rs |
    sh -s -- -y --profile minimal --default-toolchain none --no-modify-path
fi
arguments=(toolchain install stable --profile minimal --component rustfmt --no-self-update)
[[ -z "${1:-}" ]] || arguments+=(--target "$1")
rustup "${arguments[@]}"
rustup default stable
rustc --version --verbose
