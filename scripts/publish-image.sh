#!/usr/bin/env bash
set -euo pipefail
image="ghcr.io/${GITHUB_REPOSITORY,,}"
sha_tag="sha-$GITHUB_SHA"
case "$GITHUB_REF" in
  refs/heads/migration/typescript) channel=preview ;;
  refs/heads/devl) channel=devl ;;
  refs/heads/main) channel=latest ;;
  refs/tags/v*)
    channel=${GITHUB_REF_NAME#v}
    [[ "$channel" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Only vMAJOR.MINOR.PATCH release tags are published"; exit 1; }
    test "$(jq -er .version package.json)" = "$channel"
    ;;
  *) echo "Ref not eligible for publication"; exit 1 ;;
esac
echo "$GHCR_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
trap 'docker logout ghcr.io' EXIT
sources=()
for arch in amd64 arm64; do
  gzip -dc "tested-images/tested-image-$arch/image.tar.gz" | docker load
  test "$(docker image inspect frame-art-manager:ci --format '{{.Architecture}}')" = "$arch"
  test "$(docker image inspect frame-art-manager:ci --format '{{.Os}}')" = linux
  ref="$image:$sha_tag-$arch"
  docker tag frame-art-manager:ci "$ref"
  output=$(docker push "$ref")
  printf '%s\n' "$output"
  digest=$(printf '%s\n' "$output" | sed -nE 's/.*digest: (sha256:[a-f0-9]{64}).*/\1/p' | tail -n 1)
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
  sources+=("$image@$digest")
done
docker buildx imagetools create --tag "$image:$sha_tag" "${sources[@]}"
docker buildx imagetools inspect --raw "$image:$sha_tag" | jq -e '[.manifests[].platform | select(.os=="linux") | .architecture] | sort == ["amd64","arm64"]'
# Older successful runs may retain their commit tag but must not roll back a moving channel.
if [[ "$GITHUB_REF_TYPE" == branch ]]; then
  head=$(git ls-remote origin "$GITHUB_REF" | cut -f1)
  if [[ "$head" != "$GITHUB_SHA" ]]; then
    echo "Branch moved; published commit tag only, leaving $channel unchanged."
    exit 0
  fi
fi
docker buildx imagetools create --tag "$image:$channel" "${sources[@]}"
docker buildx imagetools inspect --raw "$image:$channel" | jq -e '[.manifests[].platform | select(.os=="linux") | .architecture] | sort == ["amd64","arm64"]'
printf 'Published %s:%s and %s:%s\n' "$image" "$sha_tag" "$image" "$channel"
