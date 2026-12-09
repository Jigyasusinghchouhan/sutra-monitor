#!/usr/bin/env bash
# Cross-compile the universal Go agent for every supported OS/CPU into dist/agent-go/ (static, CGO off) + SHA256SUMS.
# Uses Docker so no local Go install is needed:  bash scripts/build-agent-go.sh
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${VERSION:-$(sed -n 's/^var version = "\(.*\)"/\1/p' apps/agent-go/main.go)}"
TARGETS="${TARGETS:-linux/amd64 linux/386 linux/arm64 linux/arm/7 linux/arm/6 linux/arm/5 linux/riscv64 linux/ppc64le linux/s390x linux/mips linux/mipsle linux/mips64 linux/mips64le linux/loong64 windows/amd64 windows/386 windows/arm64 darwin/amd64 darwin/arm64 freebsd/amd64 freebsd/arm64 freebsd/386 openbsd/amd64 openbsd/arm64 netbsd/amd64 netbsd/arm64 solaris/amd64 illumos/amd64 aix/ppc64 dragonfly/amd64}"
mkdir -p dist/agent-go
MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD:/w" -w //w/apps/agent-go -e TARGETS="$TARGETS" -e VERSION="$VERSION" golang:1.23-alpine sh -c '
  ok=""; bad=""
  for t in $TARGETS; do
    os=${t%%/*}; rest=${t#*/}; arch=${rest%%/*}; arm=""; [ "$rest" != "$arch" ] && arm=${rest#*/}
    name="sutra-agent-$os-$arch${arm:+v$arm}"; [ "$os" = windows ] && name="$name.exe"
    if CGO_ENABLED=0 GOOS=$os GOARCH=$arch GOARM=$arm go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o /w/dist/agent-go/$name . 2>/tmp/err; then ok="$ok $t"; else bad="$bad $t"; rm -f /w/dist/agent-go/$name; fi
  done
  echo "BUILT:$ok"; echo "UNSUPPORTED:$bad"
  cd /w/dist/agent-go && sha256sum sutra-agent-* > SHA256SUMS'
ls dist/agent-go | wc -l
