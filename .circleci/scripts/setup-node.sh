#!/usr/bin/env bash
# Install the latest release of a Node.js major version, checksum-verified.
# Usage: setup-node.sh <major>
set -euo pipefail

major="${1:?Node.js major version is required}"
[[ "$major" =~ ^[0-9]+$ ]] || { echo "Invalid Node.js major: $major" >&2; exit 1; }
base="https://nodejs.org/dist/latest-v${major}.x"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 5 "$base/SHASUMS256.txt" -o "$work/SHASUMS256.txt"
archive="$(awk '$2 ~ /^node-v[0-9.]+-linux-x64\.tar\.xz$/ {print $2}' "$work/SHASUMS256.txt")"
[[ -n "$archive" ]] || { echo "No linux-x64 archive for Node.js $major" >&2; exit 1; }
curl -fsSL --retry 5 "$base/$archive" -o "$work/$archive"
(cd "$work" && grep -F "  $archive" SHASUMS256.txt | sha256sum --check --status)

destination="$HOME/.local/lib/node-$major"
rm -rf "$destination"
mkdir -p "$destination"
tar -xJf "$work/$archive" -C "$destination" --strip-components=1
printf 'export PATH=%q:"$PATH"\n' "$destination/bin" >> "$BASH_ENV"
"$destination/bin/node" --version
