# Building BABYMONSTER on Windows 11 x64

## Prerequisites (Windows 11 x64)

1. **Node.js 20 LTS or 22 LTS (x64)** — https://nodejs.org
2. **Visual Studio Build Tools ("Desktop development with C++")** — required only if `better-sqlite3` prebuilt Electron binaries need local compilation.
3. **Google Chrome or Microsoft Edge** (optional, used by Playwright browser automation).

## Step 1: One-Time Gemini API Key Configuration

Run the masked setup script once in PowerShell:

```powershell
.\scripts\setup-gemini-key.ps1
```

When BABYMONSTER opens for the first time, `electron/services/secretStore.ts` encrypts `GEMINI_API_KEY` using Electron `safeStorage` (backed by Windows DPAPI) into `%APPDATA%\BABYMONSTER\secrets.enc.json`.

- Never stored in plaintext inside the app folder.
- Never bundled into `.exe` installers.
- Never displayed in the UI or sent to the renderer process.
- Never committed to Git.

## Step 2: Build Installer & Portable `.exe`

```powershell
.\scripts\build-windows-release.ps1
```

### Outputs

| File | Type | Features |
| :--- | :--- | :--- |
| `release\BABYMONSTER-Setup.exe` | Windows 11 x64 NSIS Installer | Start Menu & Desktop shortcuts, custom install path, preserves `%APPDATA%\BABYMONSTER` across updates, clean uninstaller |
| `release\BABYMONSTER-Portable.exe` | Portable Windows x64 Executable | Runs directly without installation |
| `release\SHA256SUMS.txt` | Checksum Manifest | SHA-256 verification hashes |

## Step 3: Recommended Post-Install Smoke Tests on Windows 11

1. Launch **BABYMONSTER** from Start Menu or Desktop shortcut (verify single-instance focus if launched twice).
2. Confirm System Tray icon appears and closing the window minimizes to tray (when **Run in Background** is enabled).
3. Say or type `"Open Chrome"`, `"Set volume to 40 percent"`, `"Open Notepad and type hello"`.
4. Confirm destructive commands (e.g., `"Delete file ..."`, `"Restart my PC"`) trigger **Level 4 Confirmation Required** and never execute silently.
5. Trigger a scheduled reminder and verify a native Windows desktop notification appears.
6. Press **`Ctrl + Shift + Esc`** or click **Emergency Stop** to verify immediate automation cancellation.
