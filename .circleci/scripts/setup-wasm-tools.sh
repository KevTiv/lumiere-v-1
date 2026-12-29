#!/usr/bin/env bash
# Install the pinned WASM validation and optimization tools.
set -euo pipefail
: "${WASM_TOOLS_VERSION:?}" "${BINARYEN_VERSION:?}"

bin="$HOME/.local/bin"
if [[ ! -x "$bin/wasm-tools" || ! -x "$bin/wasm-opt" ]]; then
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  mkdir -p "$bin" "$HOME/.local/share"

  curl -fsSL --retry 3 \
    "https://github.com/bytecodealliance/wasm-tools/releases/download/v${WASM_TOOLS_VERSION}/wasm-tools-${WASM_TOOLS_VERSION}-x86_64-linux.tar.gz" \
    -o "$work/wasm-tools.tar.gz"
  echo "b52d14eb74a4852cc249369bd4480c2b2fdd876145f41db51ff52269ded240ce  $work/wasm-tools.tar.gz" | sha256sum --check
  tar -xzf "$work/wasm-tools.tar.gz" -C "$work"
  install -m 0755 "$work/wasm-tools-${WASM_TOOLS_VERSION}-x86_64-linux/wasm-tools" "$bin/wasm-tools"

  curl -fsSL --retry 3 \
    "https://github.com/WebAssembly/binaryen/releases/download/version_${BINARYEN_VERSION}/binaryen-version_${BINARYEN_VERSION}-x86_64-linux.tar.gz" \
    -o "$work/binaryen.tar.gz"
  echo "195ddc94f9bc89f45abdabb0b9eea86023d727ba90eac8b35b80f2544fc30572  $work/binaryen.tar.gz" | sha256sum --check
  tar -xzf "$work/binaryen.tar.gz" -C "$work"
  rm -rf "$HOME/.local/share/binaryen"
  mv "$work/binaryen-version_${BINARYEN_VERSION}" "$HOME/.local/share/binaryen"
  ln -sf "$HOME/.local/share/binaryen/bin/wasm-opt" "$bin/wasm-opt"
fi
"$bin/wasm-tools" --version
"$bin/wasm-opt" --version
