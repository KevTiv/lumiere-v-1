#!/usr/bin/env bash
# Install the lockfile-pinned browser and its Ubuntu dependencies.
set -euo pipefail
cd frontend/web
# Runner images can point at regional mirrors. Keep the
# Ubuntu security archive and use the public mirror for the other archives.
for sources in /etc/apt/apt-mirrors.txt /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do
  [[ -f "$sources" ]] || continue
  sudo sed -Ei 's|https?://([a-zA-Z0-9-]+\.)*archive\.ubuntu\.com/ubuntu|https://archive.ubuntu.com/ubuntu|g' "$sources"
done

# Chromium's dependencies come from Ubuntu. Keep unrelated runner feeds
# out of Playwright's apt-get update, which fails if any feed is unavailable.
ubuntu_sources="$(mktemp -d)"
apt_config=/etc/apt/apt.conf.d/99-playwright-sources
cleanup() {
  sudo rm -f -- "$apt_config"
  rm -f -- "$ubuntu_sources/ubuntu.sources"
  rmdir -- "$ubuntu_sources"
}
trap cleanup EXIT
if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
  ln -s /etc/apt/sources.list.d/ubuntu.sources "$ubuntu_sources/ubuntu.sources"
fi
printf 'Dir::Etc::sourceparts "%s";\n' "$ubuntu_sources" | sudo tee "$apt_config" >/dev/null

# No terminal: steps have one here, and package scripts may wait on it.
pnpm exec playwright install --with-deps chromium </dev/null 2>&1 | cat
