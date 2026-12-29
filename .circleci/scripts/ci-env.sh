#!/usr/bin/env bash
# Prepare the environment every CircleCI job shares, then select its revision.
#
# Repository scripts read a small set of GITHUB_*/RUNNER_* variables. They are
# kept as the scripts' interface and filled in here from CircleCI's values, so
# the scripts stay runnable outside any particular CI service.
#
# Usage: ci-env.sh [full-commit-sha]
set -euo pipefail

revision="${1:-}"
repository=KevTiv/lumiere-v-1
runner_temp=/tmp/lumiere-ci
mkdir -p "$runner_temp"
touch "$runner_temp/github-env" "$runner_temp/github-output" "$runner_temp/summary.md"

# A release job may check out a revision older than this CI setup. Keep the
# pipeline's own scripts available whatever the checkout then contains.
rm -rf "$runner_temp/ci"
cp -R .circleci "$runner_temp/ci"
cp scripts/verify-release-gates.py "$runner_temp/ci/scripts/"

if [[ -n "$revision" && "$revision" != "$(git rev-parse HEAD)" ]]; then
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || {
    echo "Expected a full lowercase 40-character commit SHA, got: $revision" >&2
    exit 1
  }
  git fetch --no-tags origin "$revision"
  git checkout --quiet --detach "$revision"
fi

# Native build outputs are only reusable on an identical machine image.
image_version="$(dpkg-query -W -f '${Package}=${Version}\n' | sha256sum | cut -c1-16)"

{
  # Every nested bash also reads BASH_ENV. Apply it once per step, so scripts
  # and tests can still override these variables for the processes they start.
  printf '[ -z "${LUMIERE_CI_ENV_LOADED:-}" ] || return 0\n'
  printf 'export LUMIERE_CI_ENV_LOADED=1\n'
  printf 'export GITHUB_REPOSITORY=%q\n' "$repository"
  printf 'export GITHUB_SHA=%q\n' "$(git rev-parse HEAD)"
  printf 'export GITHUB_REF_NAME=%q\n' "${CIRCLE_BRANCH:-}"
  printf 'export GITHUB_EVENT_NAME=%q\n' "${CI_EVENT_NAME:-}"
  printf 'export GITHUB_WORKSPACE=%q\n' "$PWD"
  printf 'export GITHUB_ENV=%q\n' "$runner_temp/github-env"
  printf 'export GITHUB_OUTPUT=%q\n' "$runner_temp/github-output"
  printf 'export GITHUB_STEP_SUMMARY=%q\n' "$runner_temp/summary.md"
  printf 'export RUNNER_TEMP=%q\n' "$runner_temp"
  printf 'export RUNNER_OS=Linux RUNNER_ARCH=X64\n'
  printf 'export ImageOS=circleci-ubuntu24 ImageVersion=%q\n' "$image_version"
  printf 'export CI_DIR=%q\n' "$runner_temp/ci"
  printf 'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"\n'
  # Scripts append NAME=value lines here, exactly as they did for GITHUB_ENV.
  printf 'set -a; . %q; set +a\n' "$runner_temp/github-env"
} >> "$BASH_ENV"
