#!/usr/bin/env bash
# build-image.sh hook: the published module must be the one built in this run.
set -euo pipefail
bash scripts/verify-stdb-publisher-image.sh "$1" .ci/contracts-module.wasm "$GITHUB_SHA"
