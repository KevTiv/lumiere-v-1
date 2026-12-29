#!/usr/bin/env bash
# Build one production image, or reuse the immutable image already published
# for this commit. Images are tagged by commit SHA only; there is no mutable
# release tag. (`buildcache` holds layers, never a runnable image.)
#
# Environment: IMAGE_SERVICE, IMAGE_CONTEXT, IMAGE_FILE, IMAGE_PUSH=true|false.
# Remaining arguments are passed to `docker buildx build`.
# IMAGE_VERIFY, when set, is a script called with <image@digest> after a reuse
# or a push; it runs without registry credentials.
set -euo pipefail
: "${IMAGE_SERVICE:?}" "${IMAGE_CONTEXT:?}" "${IMAGE_FILE:?}" "${IMAGE_PUSH:?}"
: "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}" "${RUNNER_TEMP:?}"

test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
repository="ghcr.io/${GITHUB_REPOSITORY,,}-$IMAGE_SERVICE"
tag="$repository:$GITHUB_SHA"
metadata="$RUNNER_TEMP/image-$IMAGE_SERVICE.json"

docker buildx create --name lumiere --driver docker-container --use >/dev/null

arguments=(
  --file "$IMAGE_FILE"
  --label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY"
  --label "org.opencontainers.image.revision=$GITHUB_SHA"
  --cache-from "type=registry,ref=$repository:buildcache"
  "$@"
)

if [[ "$IMAGE_PUSH" != true ]]; then
  # Validation only: nothing is loaded, pushed, or written to a shared cache.
  docker buildx build "${arguments[@]}" --output type=cacheonly "$IMAGE_CONTEXT"
  exit 0
fi

: "${GHCR_USERNAME:?Add GHCR_USERNAME to the ghcr-publish context}"
: "${GHCR_TOKEN:?Add GHCR_TOKEN (packages: write) to the ghcr-publish context}"
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username "$GHCR_USERNAME" --password-stdin

digest=""
if manifest="$(docker buildx imagetools inspect "$tag" --format '{{json .Manifest}}' 2>/dev/null)"; then
  digest="$(printf '%s' "$manifest" | jq -er '.digest')"
  echo "Reusing immutable image $tag@$digest" | tee -a "$GITHUB_STEP_SUMMARY"
else
  docker buildx build "${arguments[@]}" \
    --tag "$tag" --push \
    --provenance mode=max --sbom true \
    --cache-to "type=registry,ref=$repository:buildcache,mode=max" \
    --metadata-file "$metadata" "$IMAGE_CONTEXT"
  digest="$(jq -er '."containerimage.digest"' "$metadata")"
fi

# Railway pulls anonymously, so the coordinate must resolve without a login.
anonymous="$(mktemp -d)"
trap 'rm -rf "$anonymous"' EXIT
DOCKER_CONFIG="$anonymous" docker manifest inspect "$repository@$digest" >/dev/null
if [[ -n "${IMAGE_VERIFY:-}" ]]; then
  DOCKER_CONFIG="$anonymous" bash "$IMAGE_VERIFY" "$repository@$digest"
fi
echo "$IMAGE_SERVICE: $repository@$digest" | tee -a "$GITHUB_STEP_SUMMARY"
