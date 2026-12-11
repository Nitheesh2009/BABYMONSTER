import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  safeStorage,
  session,
  shell,
  Tray,
} from 'electron';
import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  browserActionRequestSchema,
  clipboardAnalyzeSchema,
  commandRequestSchema,
  confirmationDecisionSchema,
  createScheduledTaskSchema,
  createSkillSchema,
  directSystemActionSchema,
  importSkillsSchema,
  transcribeAudioSchema,
  updateSkillSchema,
  upsertPreferenceSchema,
} from '../src/shared/toolSchemas';
import type { ToolName } from '../src/shared/types';
import { BabymonsterMemoryDb } from '../src/server/memoryDb';
import { WorkspaceFileService } from '../src/server/fileService';
import { BabymonsterAgentEngine } from '../src/server/agentEngine';
import { transcribeAudioWithGemini } from '../src/server/geminiClient';
import { abortAllWindowsAutomation } from './services/windowsAutomation';
import { bootstrapEncryptedGeminiKey } from './services/secretStore';

// Ensure stable Windows AppUserModelId for native Notifications and taskbar pinning
app.setAppUserModelId('com.babymonster.desktop');

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let memoryDb: BabymonsterMemoryDb;
let fileService: WorkspaceFileService;
let agentEngine: BabymonsterAgentEngine;

// Single-instance desktop lock: focus existing BABYMONSTER window if launched again
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });
}

function resolveAssetPath(...segments: string[]): string {
  const candidates = [
    path.join(process.resourcesPath ?? '', ...segments),
    path.join(__dirname, '..', ...segments),
    path.join(app.getAppPath(), ...segments),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(__dirname, '..', ...segments);
}

function showAndFocusMainWindow(): void {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function dispatchNativeNotification(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const iconPath = resolveAssetPath('assets', 'icons', 'icon.png');
  const notification = new Notification({
    title,
    body,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    silent: false,
  });
  notification.on('click', () => {
    showAndFocusMainWindow();
  });
  notification.show();
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const permissions = memoryDb?.getPermissions();
  const launchOnStartup = Boolean(permissions?.launchOnStartup);
  const runInBackground = permissions?.runInBackground !== false;

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open BABYMONSTER',
      click: () => showAndFocusMainWindow(),
    },
    {
      label: 'Emergency STOP (Ctrl+Shift+Esc)',
      click: () => {
        abortAllWindowsAutomation();
        agentEngine?.emergencyStop();
        mainWindow?.webContents.send('babymonster:emergency-stop-triggered');
      },
    },
    { type: 'separator' },
    {
      label: 'Run in Background on Close',
      type: 'checkbox',
      checked: runInBackground,
      click: (item) => {
        memoryDb?.updatePermissions({ runInBackground: item.checked });
        rebuildTrayMenu();
      },
    },
    {
      label: 'Launch on Windows Startup',
      type: 'checkbox',
      checked: launchOnStartup,
      click: (item) => {
        memoryDb?.updatePermissions({ launchOnStartup: item.checked });
        if (app.isPackaged) {
          app.setLoginItemSettings({ openAtLogin: item.checked });
        }
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit BABYMONSTER',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createSystemTray(): void {
  if (tray) return;
  const trayIconPath = resolveAssetPath('assets', 'icons', 'tray.png');
  const icon = fs.existsSync(trayIconPath)
    ? nativeImage.createFromPath(trayIconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.setToolTip('BABYMONSTER — Autonomous Windows Desktop AI Agent');
  tray.on('double-click', () => {
    showAndFocusMainWindow();
  });
  rebuildTrayMenu();
}

function createMainWindow(): void {
  const windowIconPath = resolveAssetPath('assets', 'icons', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    title: 'BABYMONSTER',
    backgroundColor: '#060608',
    autoHideMenuBar: true,
    icon: fs.existsSync(windowIconPath) ? windowIconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('close', (event) => {
    const runInBackground = memoryDb?.getPermissions().runInBackground !== false;
    if (!isQuitting && runInBackground && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('babymonster:get-snapshot', () => agentEngine.getSnapshot());

  ipcMain.handle('babymonster:get-system-status', (_event, forceRefresh?: boolean) =>
    agentEngine.getSystemStatus(Boolean(forceRefresh)),
  );

  ipcMain.handle('babymonster:execute-system-action', async (_event, rawPayload) => {
    const parsed = directSystemActionSchema.parse(rawPayload);
    return agentEngine.executeDirectSystemAction(parsed.tool, parsed.args);
  });

  ipcMain.handle('babymonster:execute-command', async (_event, rawPayload) => {
    const parsed = commandRequestSchema.parse(rawPayload);
    return agentEngine.executeCommand(parsed.command, parsed.source);
  });

  ipcMain.handle('babymonster:resolve-confirmation', async (_event, rawPayload) => {
    const parsed = confirmationDecisionSchema.parse(rawPayload);
    return agentEngine.resolveConfirmation(parsed.taskId, parsed.stepId, parsed.approved);
  });

  ipcMain.handle('babymonster:emergency-stop', () => {
    abortAllWindowsAutomation();
    return agentEngine.emergencyStop();
  });

  ipcMain.handle('babymonster:cancel-task', () => agentEngine.cancelActiveTask());

  ipcMain.handle(
    'babymonster:save-task-as-skill',
    (_event, payload: { taskId: string; name: string; triggerPhrase: string; description?: string }) =>
      agentEngine.saveTaskAsSkill(payload),
  );

  ipcMain.handle('babymonster:update-permissions', (_event, patch) => {
    const updated = memoryDb.updatePermissions(patch ?? {});
    if (typeof updated.launchOnStartup === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: updated.launchOnStartup });
    }
    rebuildTrayMenu();
    return updated;
  });

  ipcMain.handle(
    'babymonster:toggle-app-permission',
    (_event, payload: { appId: string; autoLaunchAllowed: boolean }) => {
      if (typeof payload?.appId !== 'string' || typeof payload?.autoLaunchAllowed !== 'boolean') {
        throw new Error('Invalid app permission payload');
      }
      return memoryDb.updateAppPermission(payload.appId, payload.autoLaunchAllowed);
    },
  );

  ipcMain.handle('babymonster:rescan-apps', async () => {
    const result = await agentEngine.rescanInstalledApps();
    const browsers = await agentEngine.getBrowserStatuses(true);
    return { apps: result.apps, appDiscovery: result.status, browsers };
  });

  ipcMain.handle('babymonster:get-browsers', async (_event, forceRefresh = true) => {
    return agentEngine.getBrowserStatuses(Boolean(forceRefresh));
  });

  ipcMain.handle('babymonster:browser-action', async (_event, rawPayload) => {
    const parsed = browserActionRequestSchema.parse(rawPayload);
    return agentEngine.executeDirectBrowserAction(parsed);
  });

  ipcMain.handle('babymonster:get-mic-permission-status', () => ({
    electronHandlerConfigured: true,
    platform: process.platform,
    windowsPrivacyGuidance:
      'Windows 11: Settings > Privacy & security > Microphone > Enable "Microphone access" and "Let desktop apps access your microphone".',
  }));

  ipcMain.handle('babymonster:transcribe-audio', async (_event, rawPayload) => {
    const parsed = transcribeAudioSchema.parse(rawPayload);
    return transcribeAudioWithGemini({
      audioBase64: parsed.audioBase64,
      mimeType: parsed.mimeType,
    });
  });

  ipcMain.handle('babymonster:create-skill', (_event, rawPayload) => {
    const parsed = createSkillSchema.parse(rawPayload);
    return memoryDb.createSkill({
      ...parsed,
      steps: parsed.steps?.map((s) => ({
        tool: s.tool as ToolName,
        description: s.description,
        defaultArgs: s.defaultArgs,
      })),
    });
  });

  ipcMain.handle('babymonster:update-skill', (_event, payload: { skillId: string; patch: unknown }) => {
    const parsed = updateSkillSchema.parse(payload.patch);
    return memoryDb.updateSkill(payload.skillId, parsed);
  });

  ipcMain.handle('babymonster:import-skills', (_event, rawPayload) => {
    const parsed = importSkillsSchema.parse(rawPayload);
    return memoryDb.importSkills(
      parsed.skills.map((s) => ({
        ...s,
        steps: s.steps?.map((st) => ({
          tool: st.tool as ToolName,
          description: st.description,
          defaultArgs: st.defaultArgs,
        })),
      })),
    );
  });

  ipcMain.handle('babymonster:delete-skill', (_event, skillId: string) => {
    if (typeof skillId !== 'string' || !skillId.trim()) throw new Error('Invalid skillId');
    return memoryDb.deleteSkill(skillId);
  });

  ipcMain.handle('babymonster:upsert-preference', (_event, rawPayload) => {
    const parsed = upsertPreferenceSchema.parse(rawPayload);
    return memoryDb.upsertPreference(parsed);
  });

  ipcMain.handle('babymonster:delete-preference', (_event, prefId: string) => {
    if (typeof prefId !== 'string' || !prefId.trim()) throw new Error('Invalid prefId');
    return memoryDb.deletePreference(prefId);
  });

  ipcMain.handle('babymonster:clear-history', () => {
    memoryDb.clearTaskHistory();
    return { cleared: true };
  });

  ipcMain.handle('babymonster:read-file', (_event, relativePath: string) => {
    if (typeof relativePath !== 'string') throw new Error('Invalid file path');
    return fileService.readFile(relativePath);
  });

  ipcMain.handle(
    'babymonster:run-project-tests',
    (
      _event,
      payload: {
        projectPath: string;
        runner?: 'auto' | 'python_unittest' | 'pytest' | 'node_test' | 'npm_test' | 'tsc';
      },
    ) => agentEngine.codingAgent.runProjectTests(payload.projectPath, payload.runner ?? 'auto'),
  );

  ipcMain.handle('babymonster:restore-backup', (_event, backupId: string) =>
    agentEngine.codingAgent.restoreBackup(backupId),
  );

  ipcMain.handle('babymonster:create-scheduled-task', (_event, rawPayload) => {
    const parsed = createScheduledTaskSchema.parse(rawPayload);
    return agentEngine.scheduler.createTask({
      title: parsed.title,
      command: parsed.command,
      taskType: parsed.taskType,
      frequency: parsed.frequency,
      scheduleLabel: parsed.scheduleLabel,
      runAtIso: parsed.nextRunAt,
    });
  });

  ipcMain.handle(
    'babymonster:update-scheduled-task',
    (_event, payload: { id: string; status: 'active' | 'paused' | 'cancelled' }) =>
      agentEngine.scheduler.setTaskStatus(payload.id, payload.status),
  );

  ipcMain.handle('babymonster:run-scheduled-task', (_event, id: string) =>
    agentEngine.scheduler.runTaskNow(id),
  );

  ipcMain.handle('babymonster:delete-scheduled-task', (_event, id: string) =>
    agentEngine.scheduler.deleteTask(id),
  );

  ipcMain.handle('babymonster:mark-notifications-read', () => memoryDb.markNotificationsRead());

  ipcMain.handle('babymonster:analyze-clipboard', (_event, rawPayload) => {
    const parsed = clipboardAnalyzeSchema.parse(rawPayload);
    return agentEngine.analyzeClipboardSnippet({
      content: parsed.text,
      imageBase64: parsed.imageBase64,
      instruction: parsed.instruction,
    });
  });

  ipcMain.handle('babymonster:clear-clipboard', () => {
    memoryDb.clearClipboardHistory();
    return { cleared: true };
  });

  ipcMain.handle('babymonster:run-diagnostics-recovery', () =>
    agentEngine.diagnostics.runSafeRecovery(),
  );
}

app.whenReady().then(async () => {
  const userDataDir = app.getPath('userData');

  // Load optional local .env from project dir or %APPDATA%\BABYMONSTER\.env (never overrides OS env)
  dotenv.config();
  const userDataEnv = path.join(userDataDir, '.env');
  if (fs.existsSync(userDataEnv)) {
    dotenv.config({ path: userDataEnv, override: false });
  }

  // Seal/hydrate GEMINI_API_KEY via Electron safeStorage (Windows DPAPI).
  // Key stays strictly in main-process memory and encrypted %APPDATA%\BABYMONSTER\secrets.enc.json.
  bootstrapEncryptedGeminiKey({
    userDataDir,
    env: process.env,
    safeStorage,
  });

  const dbPath =
    process.env.BABYMONSTER_DB_PATH || path.join(userDataDir, 'babymonster.db');
  const workspaceRoot =
    process.env.BABYMONSTER_WORKSPACE_DIR ||
    path.join(app.getPath('documents') || os.homedir(), 'BABYMONSTER_Workspace');

  memoryDb = new BabymonsterMemoryDb(dbPath);
  fileService = new WorkspaceFileService(workspaceRoot);
  agentEngine = new BabymonsterAgentEngine({
    runtime: process.platform === 'win32' ? 'electron-windows' : 'hosted-workspace',
    memoryDb,
    fileService,
    onNotification: (title, message) => {
      dispatchNativeNotification(title, message);
    },
  });

  // Configure Electron media/microphone permission handlers for trusted local renderer origins
  // while respecting Windows OS microphone privacy settings (never bypassing OS privacy).
  const isTrustedLocalOrigin = (rawOrigin: string | undefined): boolean => {
    if (!rawOrigin) return true;
    return (
      rawOrigin.startsWith('file://') ||
      rawOrigin.startsWith('http://localhost:') ||
      rawOrigin.startsWith('http://127.0.0.1:')
    );
  };

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (permission === 'media' || permission === 'audioCapture') {
      return isTrustedLocalOrigin(requestingOrigin);
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || webContents.getURL();
    if (permission === 'media' || permission === 'audioCapture') {
      callback(isTrustedLocalOrigin(origin));
      return;
    }
    callback(false);
  });

  registerIpcHandlers();
  createSystemTray();
  createMainWindow();

  // Run dynamic Windows installed-app discovery in background so startup never blocks UI
  void agentEngine.rescanInstalledApps().catch(() => {});

  globalShortcut.register('CommandOrControl+Shift+Escape', () => {
    abortAllWindowsAutomation();
    agentEngine.emergencyStop();
    mainWindow?.webContents.send('babymonster:emergency-stop-triggered');
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    } else {
      showAndFocusMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  abortAllWindowsAutomation();
  agentEngine?.shutdown();
  tray?.destroy();
  tray = null;
});

app.on('window-all-closed', () => {
  const runInBackground = memoryDb?.getPermissions().runInBackground !== false;
  if (!runInBackground && process.platform !== 'darwin') {
    app.quit();
  }
});
