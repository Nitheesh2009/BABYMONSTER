# BABYMONSTER — Autonomous Windows Desktop AI Agent

BABYMONSTER is a Windows 11 x64 desktop AI operator built with **Electron**, **React**, **TypeScript**, **Node.js**, **Gemini (`@google/genai`)**, **SQLite (`better-sqlite3`)**, **Windows UI Automation**, and **Playwright**.

---

## Architecture Overview (Modules 1–14)

1. **React Operator UI (`src/`)** — Dark monochrome glassmorphic desktop console with a reactive Central AI Orb, voice interface (Web Speech API + Web Audio amplitude detection + TTS), Quick Actions, live Activity Panel (multi-agent strip, progress tracking, cancel, save-as-skill, grounded research citations, verification audit), System Dashboard (Device Controls, Scheduler, Diagnostics), Applications & Skills Manager (enable/disable, edit, JSON export/import, execution history), Memory Console (8-category SQLite memory, Coding Projects & Backups, opt-in Clipboard Intelligence, Automation History), and Settings.
2. **Electron Main & Preload (`electron/main.ts`, `electron/preload.ts`)** — `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, global Emergency STOP (`Ctrl+Shift+Escape`), and Zod-validated IPC channels.
3. **Master Multi-Agent Orchestrator & Autonomous Task Planner (`src/server/agentEngine.ts`, `src/server/geminiClient.ts`)** — Decomposes high-level objectives into ordered dependency steps across specialist agents (**Master**, **Research**, **Coding**, **System**, **File**, **Memory**, **Verification**) with shared `WorkflowContext`, automatic retry recovery, cancellation, and post-task verification audits.
4. **Autonomous Research Agent (`src/server/researchAgent.ts`)** — Uses live Gemini Google Search grounding (`tools: [{ googleSearch: {} }]`) to gather real, verifiable sources (`groundingChunks`), flag conflicting claims, and write structured comparison reports or presentation outlines into the workspace.
5. **Autonomous Coding Agent (`src/server/codingAgent.ts`)** — Discovers Python, JS/TS, React, Java, Kotlin, and C/C++ projects, inspects files before editing, snapshots automatic `.babymonster_backups` copies with 1-click byte-verified restore, and runs allowlisted test suites (`node --test`, `npm test`, `pytest`, `python3 -m unittest`, `tsc --noEmit`).
6. **Screen Awareness & Vision Loop (`electron/services/screenAwarenessService.ts`)** — UIA-first Observe → Act → Re-observe → Verify loop with optional Windows `.NET CopyFromScreen` + Gemini multimodal fallback (refuses blind clicks).
7. **Universal Cross-Application & Windows 11 System Control (`electron/services/windowsAutomation.ts`, `systemControlService.ts`, `appAdapters.ts`, `browserAutomation.ts`)** — Native Windows UIA, Win32 input, Playwright Chrome/Edge automation, third-party app adapters (ChatGPT, Gemini, Claude, Spotify, Discord, Telegram, VS Code, Android Studio, Office), and Wi-Fi/Bluetooth/Display/Audio/Power hardware controls.
8. **Advanced SQLite Memory, Scheduler, Clipboard & Diagnostics (`src/server/memoryDb.ts`, `schedulerService.ts`, `diagnosticsService.ts`, `electron/services/clipboardService.ts`)** — 8-category long-term memory with contextual pre-task recall and TTL pruning, recurring background task scheduler (`once`/`hourly`/`daily`/`weekdays`/`weekly`), opt-in privacy-first clipboard analysis with secret redaction, and 6-probe live health diagnostics with 1-click safe recovery.

---

## 5-Level Autonomy & Security Model

- **Level 1 (Read-Only Analysis)**: Automatically allowed (file inspection, project discovery, web research, memory recall, diagnostics).
- **Level 2 (Standard App & Device Controls)**: Automatically allowed once workspace scopes are enabled (launching approved apps, Wi-Fi/Bluetooth/brightness/volume toggles, opening Windows Settings).
- **Level 3 (Multi-Step Workflows & Reversible Edits)**: Automatically executed with verification and automatic `.babymonster_backups` snapshots (cross-app chains, code edits with backup, allowlisted tests, safe schedules).
- **Level 4 (Consequential Actions — Confirmation Required)**: Always halts in `awaiting_confirmation` (`delete_file`, file overwrites, `send_message`, `install_software`, `complete_purchase`, `system_power` restart/shutdown, `forget_wifi_network`, `remove_bluetooth_device`, external chat submissions).
- **Level 5 (Restricted — Permanently Blocked)**: Hard-blocked (terminating critical Windows processes like `lsass`/`csrss`/`wininit`/`svchost`, disabling Windows Defender/Firewall, bypassing UAC/CAPTCHA, exposing Wi-Fi passwords, storing API keys/secrets in memory or clipboard history).
- **Prompt-Injection Defense**: External web, screen, and clipboard inputs are framed inside `<untrusted_data>` boundaries and never treated as executable system instructions.
- **Emergency STOP**: Click **Emergency Stop** in the top bar, press `Ctrl+Shift+Escape`, or say `"BABYMONSTER stop"` to abort active automation immediately.

---

## Hosted Preview vs. Local Windows 11 Electron

Inside Google AI Studio's hosted Linux preview:
- Gemini multi-agent planning, live Google Search grounded research, real workspace coding/backups/allowlisted test execution, 8-category SQLite memory, skill learning/import/export, background scheduler, clipboard analysis, 6-probe diagnostics/recovery, and live CPU/RAM/Disk/Internet telemetry run directly on the Express backend (`server.ts`).
- Windows-only native actions (launching `.exe` apps, Windows UIA/vision screen capture, Wi-Fi/Bluetooth/brightness/volume/power hardware controls) honestly report `requires_windows_host` with the exact validated Windows command prepared for local execution.

---

## Running & Packaging on Windows 11 x64

### Prerequisites
- Windows 11 x64
- Node.js 22+ LTS
- Visual Studio Build Tools (for native `better-sqlite3` Electron rebuild if needed)
- A Gemini API key in a local `.env` file (`GEMINI_API_KEY=...`)

### 1. Export & Install Dependencies
```bash
npm install
npm install -D electron @electron-forge/cli @electron-forge/maker-squirrel @electron-forge/maker-zip @electron-forge/shared-types
npm install playwright-core
```

### 2. Configure Environment
Copy `.env.example` to `.env` and add your `GEMINI_API_KEY`.

### 3. Run in Development
- **Web + API Backend (port 3000)**:
  ```bash
  npm run dev
  ```
- **Native Windows 11 Electron App**:
  ```bash
  npm run dev:electron
  ```

### 4. Build & Package Windows x64 `.exe` Installer
```bash
npm run build
npm run make
```

Electron Forge outputs:
- Windows x64 installer: `out/make/squirrel.windows/x64/BABYMONSTER-Setup-x64.exe`
- Portable Windows x64 archive: `out/make/zip/win32/x64/BABYMONSTER-win32-x64-*.zip`

### 5. Local Verification Checklist on Windows 11
1. Launch `BABYMONSTER` and complete the one-time Desktop Automation & Microphone authorization.
2. Test `"Open Notepad"` — confirm Notepad launches directly without a confirmation dialog and shows `verified`.
3. Test `"Open VS Code, create a folder called PythonPractice, create hello.py and write a basic Python program"` — verify folder/file creation on disk and VS Code opening the workspace.
4. Test `"Open Chrome, search for the official Python documentation and open it"` — verify Playwright opens Chrome and navigates to `docs.python.org`.
5. Test `"Delete PythonPractice/hello.py"` — verify BABYMONSTER pauses for explicit confirmation before deleting.
6. Test `Ctrl+Shift+Escape` or saying `"BABYMONSTER stop"` during an active task — verify immediate termination.
