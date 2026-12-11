# BABYMONSTER — Windows 11 Release Package

## What Is Included in This Repository & Release Staging Directory

- **Verified Production Renderer Bundle (`dist/`)**: Built via Vite with relative `./` asset resolution for standalone Electron `file://` execution.
- **Verified Electron Main & Preload Bundles (`dist-electron/main.cjs`, `dist-electron/preload.cjs`)**: CommonJS bundles compiled with `esbuild` (fully compatible with `"type": "module"`).
- **Windows Multi-Resolution Icons (`assets/icons/`)**:
  - `icon.ico` (16, 32, 48, 64, 128, 256px Windows executable & shortcut icon)
  - `icon.png` (512×512 window & notification icon)
  - `tray.png` (32×32 Windows System Tray icon)
- **Installer & Portable Configurations**:
  - `electron-builder.yml` (produces **both** `BABYMONSTER-Setup.exe` NSIS installer and `BABYMONSTER-Portable.exe`)
  - `forge.config.ts` (optional Electron Forge Squirrel + ZIP target)
- **Windows Automation Scripts**:
  - `scripts/setup-gemini-key.ps1` (one-time masked API key setup; encrypted automatically via Windows DPAPI `safeStorage`)
  - `scripts/build-windows-release.ps1` (one-click Windows 11 x64 installer + portable builder)

## Important Environment Note on `.exe` Binaries

This workspace was built and verified inside a **Linux x64 container** without Windows SDK, Wine, Mono, NSIS, or a Windows `better-sqlite3.node` native binary. Consequently, `BABYMONSTER-Setup.exe` and `BABYMONSTER-Portable.exe` are **not fabricated or pre-packed** here.

To produce signed/verified native Windows 11 x64 executables on your Windows PC, run:

```powershell
.\scripts\setup-gemini-key.ps1
.\scripts\build-windows-release.ps1
```

That script compiles native `better-sqlite3` for Electron x64 and writes:
- `release\BABYMONSTER-Setup.exe` (NSIS installer with Start Menu + Desktop shortcuts, clean uninstall, and preserved `%APPDATA%\BABYMONSTER` data on updates)
- `release\BABYMONSTER-Portable.exe` (single portable executable)
- `release\SHA256SUMS.txt` (cryptographic integrity manifest)

## Persistent Data Locations on Windows 11

- **SQLite Memory & History**: `%APPDATA%\BABYMONSTER\babymonster.db`
- **DPAPI-Encrypted Gemini Key**: `%APPDATA%\BABYMONSTER\secrets.enc.json` (Windows `safeStorage`, never plaintext, never exposed to UI)
- **Approved Workspace & Coding Projects**: `%USERPROFILE%\Documents\BABYMONSTER_Workspace`
- **Automatic File Backups**: `%USERPROFILE%\Documents\BABYMONSTER_Workspace\.babymonster_backups`
