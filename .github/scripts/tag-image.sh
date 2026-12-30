#!/usr/bin/env bash
# tag-image.sh <image> <version> <digest>: names an image already pushed, 0.1.0 as `0.1.0`, `0.1`
# and `latest`. Stops if the version exists: people pin it, so it never changes.

set -euo pipefail

image="$1" version="$2" digest="$3"

if error="$(docker buildx imagetools inspect "$image:$version" 2>&1 >/dev/null)"; then
  echo "release: $image:$version already exists" >&2
  exit 1
fi
# Any other failure says nothing of the tag.
if [[ "$error" != *"$image:$version: not found"* ]]; then
  echo "$error" >&2
  exit 1
fi

docker buildx imagetools create "$image@$digest" \
  --tag "$image:$version" --tag "$image:${version%.*}" --tag "$image:latest"
