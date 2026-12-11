<#
.SYNOPSIS
  Builds the standalone Windows 11 x64 BABYMONSTER Installer and Portable EXE.

.DESCRIPTION
  Runs on Windows 11 x64 with Node.js 20+ installed:
  1. Verifies Node.js & npm.
  2. Installs project dependencies plus Electron and electron-builder (if not installed).
  3. Rebuilds native better-sqlite3 for the installed Electron ABI.
  4. Generates multi-resolution Windows .ico/.png icons.
  5. Compiles the Vite renderer (dist/) and Electron CJS main/preload bundles (dist-electron/).
  6. Packages BOTH release\BABYMONSTER-Setup.exe (NSIS Installer) and release\BABYMONSTER-Portable.exe.
  7. Writes SHA-256 verification checksums to release\SHA256SUMS.txt.
#>

$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

Write-Host '=== BABYMONSTER Windows 11 x64 Release Builder ===' -ForegroundColor White

if ($env:OS -ne 'Windows_NT') {
  Write-Error 'This script must be executed on Windows 11 x64 to compile native better-sqlite3.node and NSIS .exe installers.'
  exit 1
}

$nodeVersion = (node -v)
Write-Host "Using Node.js $nodeVersion" -ForegroundColor Gray

Write-Host '[1/6] Installing runtime dependencies...' -ForegroundColor Cyan
npm install

Write-Host '[2/6] Installing Windows Electron packaging toolchain...' -ForegroundColor Cyan
npm install -D electron electron-builder @electron/rebuild
npm install playwright-core

Write-Host '[3/6] Rebuilding native better-sqlite3 for Electron ABI...' -ForegroundColor Cyan
npx electron-rebuild -f -w better-sqlite3

Write-Host '[4/6] Generating Windows icons and compiling bundles...' -ForegroundColor Cyan
npm run icons
npm run build
npm run build:electron

Write-Host '[5/6] Packaging BABYMONSTER-Setup.exe (NSIS) and BABYMONSTER-Portable.exe...' -ForegroundColor Cyan
npx electron-builder --win --x64 --config electron-builder.yml

Write-Host '[6/6] Staging final binaries into release\ and generating SHA-256 checksums...' -ForegroundColor Cyan
$artifactDir = Join-Path $RepoRoot 'release\build-artifacts'
$releaseDir = Join-Path $RepoRoot 'release'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

$installerSrc = Join-Path $artifactDir 'BABYMONSTER-Setup.exe'
$portableSrc = Join-Path $artifactDir 'BABYMONSTER-Portable.exe'

if (!(Test-Path $installerSrc) -or !(Test-Path $portableSrc)) {
  Write-Error "Expected binaries not found in $artifactDir."
  exit 1
}

Copy-Item -Force $installerSrc (Join-Path $releaseDir 'BABYMONSTER-Setup.exe')
Copy-Item -Force $portableSrc (Join-Path $releaseDir 'BABYMONSTER-Portable.exe')

$hashes = @(
  Get-FileHash -Algorithm SHA256 (Join-Path $releaseDir 'BABYMONSTER-Setup.exe'),
  Get-FileHash -Algorithm SHA256 (Join-Path $releaseDir 'BABYMONSTER-Portable.exe')
) | ForEach-Object { "$($_.Hash)  $(Split-Path -Leaf $_.Path)" }

$hashes | Set-Content -Encoding UTF8 (Join-Path $releaseDir 'SHA256SUMS.txt')

Write-Host ''
Write-Host 'Build complete!' -ForegroundColor Green
Write-Host "  Installer : $releaseDir\BABYMONSTER-Setup.exe" -ForegroundColor White
Write-Host "  Portable  : $releaseDir\BABYMONSTER-Portable.exe" -ForegroundColor White
Write-Host "  Checksums : $releaseDir\SHA256SUMS.txt" -ForegroundColor White
