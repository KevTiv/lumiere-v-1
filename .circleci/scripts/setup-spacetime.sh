#!/usr/bin/env bash
# Install (unless restored from cache) and select the pinned SpacetimeDB CLI.
set -euo pipefail
: "${SPACETIME_CLI_VERSION:?}"

cli="$HOME/.local/bin/spacetime"
if [[ ! -x "$cli" ]]; then
  curl -sSf --retry 3 https://install.spacetimedb.com | sh -s -- -y
  "$cli" version install "$SPACETIME_CLI_VERSION"
fi
# The cache holds binaries; the version selection is stored separately.
"$cli" version use "$SPACETIME_CLI_VERSION"
"$cli" --version
