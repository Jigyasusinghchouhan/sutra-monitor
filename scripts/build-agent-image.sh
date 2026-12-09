#!/usr/bin/env bash
# Build the monitor-agent Docker image for every common CPU architecture.
#   scripts/build-agent-image.sh                 build for this machine only (loads into local Docker; nothing is published)
#   scripts/build-agent-image.sh --all           build all six Linux architectures (no push; checks they all build)
#   scripts/build-agent-image.sh --push          build all six architectures AND publish them under one tag (needs `docker login`)
# Env: IMAGE (default jigyasusinghchouhan/monitor-agent), TAG (default latest; the agent's version is also pushed as a tag).
# The image is Linux-only (a container cannot see a Windows/macOS host): Windows and macOS hosts use the native agent.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE="${IMAGE:-jigyasusinghchouhan/monitor-agent}"
TAG="${TAG:-latest}"
VERSION="$(sed -n 's/^const AGENT_VERSION = "\([0-9.]*\)".*/\1/p' apps/agent/src/index.ts | head -1)"
# Every architecture the node:20-alpine base image ships: Intel/AMD, Apple Silicon/Graviton/Pi 4-5, 32-bit Pi, POWER, IBM Z.
PLATFORMS="linux/amd64,linux/arm64,linux/arm/v7,linux/arm/v6,linux/ppc64le,linux/s390x"
LABELS=(--label "org.opencontainers.image.title=monitor-agent" --label "org.opencontainers.image.version=${VERSION}" --label "org.opencontainers.image.source=$(git config --get remote.origin.url 2>/dev/null || echo unknown)")

case "${1:-}" in
  --push)
    docker buildx inspect sutra-multiarch >/dev/null 2>&1 || docker buildx create --name sutra-multiarch --driver docker-container --use >/dev/null
    docker buildx use sutra-multiarch
    docker buildx build --platform "$PLATFORMS" "${LABELS[@]}" -f apps/agent/Dockerfile -t "$IMAGE:$TAG" -t "$IMAGE:$VERSION" --push .
    docker buildx imagetools inspect "$IMAGE:$TAG" | grep -E "Platform|Digest" ;;
  --all)
    for p in ${PLATFORMS//,/ }; do
      echo "== $p"; docker buildx build --platform "$p" "${LABELS[@]}" -f apps/agent/Dockerfile -t "$IMAGE:test-${p//\//-}" --load . ;
    done ;;
  "")
    docker build "${LABELS[@]}" -f apps/agent/Dockerfile -t "$IMAGE:$TAG" . ;;
  *) echo "unknown option $1" >&2; exit 2 ;;
esac
