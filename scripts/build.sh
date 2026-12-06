#!/usr/bin/env bash
# 画面(web)をビルドしてから Go のバイナリを bin/ に作る。
#   ./scripts/build.sh          … 今の OS 向け
#   ./scripts/build.sh all      … Linux / Windows / macOS 向けをまとめて
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> 画面をビルド"
( cd web && { [ -d node_modules ] || npm ci || npm install; } && npm run build )

echo "==> テスト"
go vet ./cmd/... ./internal/... ./web
go test ./internal/...

mkdir -p bin
flags=(-trimpath -ldflags "-s -w")
if [ "${1:-}" = "all" ]; then
  for t in linux/amd64 linux/arm64 windows/amd64 darwin/arm64; do
    os=${t%/*}; arch=${t#*/}; ext=""; [ "$os" = windows ] && ext=".exe"
    echo "==> bin/taskboard-$os-$arch$ext"
    GOOS=$os GOARCH=$arch go build "${flags[@]}" -o "bin/taskboard-$os-$arch$ext" ./cmd/taskboard
  done
else
  echo "==> bin/taskboard"
  go build "${flags[@]}" -o bin/taskboard ./cmd/taskboard
fi
echo "完了"
