# 画面(web)をビルドしてから Go のバイナリを bin\ に作る(Windows PowerShell 用)。
#   .\scripts\build.ps1          … Windows 向け
#   .\scripts\build.ps1 all      … Windows / Linux 向けをまとめて
param([string]$Target = "")
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

Write-Host "==> 画面をビルド"
Push-Location web
if (-not (Test-Path node_modules)) { npm ci; if ($LASTEXITCODE -ne 0) { npm install } }
npm run build
if ($LASTEXITCODE -ne 0) { throw "画面のビルドに失敗しました" }
Pop-Location

Write-Host "==> テスト"
go vet ./cmd/... ./internal/... ./web
if ($LASTEXITCODE -ne 0) { throw "go vet に失敗しました" }
go test ./internal/...
if ($LASTEXITCODE -ne 0) { throw "テストに失敗しました" }

New-Item -ItemType Directory -Force bin | Out-Null
function Build($os, $arch, $out) {
  Write-Host "==> $out"
  $env:GOOS = $os; $env:GOARCH = $arch
  go build -trimpath -ldflags "-s -w" -o $out ./cmd/taskboard
  if ($LASTEXITCODE -ne 0) { throw "ビルドに失敗しました: $out" }
}
try {
  if ($Target -eq "all") {
    Build windows amd64 bin\taskboard-windows-amd64.exe
    Build linux amd64 bin\taskboard-linux-amd64
  } else {
    Build windows amd64 bin\taskboard.exe
  }
} finally { Remove-Item Env:GOOS, Env:GOARCH -ErrorAction SilentlyContinue }
Write-Host "完了"
