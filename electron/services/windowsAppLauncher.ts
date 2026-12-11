import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  validateAppUserModelId,
  validateDiscoveredAppPath,
} from '../../src/shared/appDiscoveryUtils';
import type { InstalledAppRecord } from '../../src/shared/types';
import {
  launchWindowsApplication as legacyLaunchWindowsApplication,
  manageWindowsWindow,
  type AutomationExecutionResult,
} from './windowsAutomation';

const execFileAsync = promisify(execFile);

export interface AppLaunchVerificationResult {
  appId: string;
  appName: string;
  success: boolean;
  verified: boolean;
  alreadyRunning: boolean;
  requiresWindowsHost: boolean;
  launchMethod: 'executable' | 'shortcut' | 'aumid' | 'uri' | 'focus_existing' | 'none';
  targetUsed: string;
  message: string;
  windowsCommandPreview?: string;
}

export interface BatchAppLaunchResult {
  allSucceeded: boolean;
  anyVerified: boolean;
  requiresWindowsHost: boolean;
  results: AppLaunchVerificationResult[];
  summary: string;
  windowsCommandPreview: string;
}

export interface WindowsAppLauncherDeps {
  platform?: NodeJS.Platform;
  isProcessRunning?: (app: InstalledAppRecord, signal?: AbortSignal) => Promise<boolean>;
  focusRunningApp?: (appName: string, signal?: AbortSignal) => Promise<AutomationExecutionResult>;
  launchRawApp?: (
    app: InstalledAppRecord,
    args: string[],
    signal?: AbortSignal,
  ) => Promise<AutomationExecutionResult>;
  verifyRunningAfterLaunch?: (app: InstalledAppRecord, signal?: AbortSignal) => Promise<boolean>;
}

const SAFE_LAUNCH_ARG_REGEX = /^[^\r\n\0;&|$`><]{0,260}$/;

function extractProcessHint(app: InstalledAppRecord): string {
  if (app.executablePath && /\.(?:exe)$/i.test(app.executablePath)) {
    const stem = app.executablePath
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.exe$/i, '')
      .trim();
    if (stem && stem.toLowerCase() !== 'update' && stem.toLowerCase() !== 'launcher') {
      return stem;
    }
  }
  return app.name.replace(/[^a-zA-Z0-9 ._-]/g, '').trim();
}

export function determineAppLaunchTarget(app: InstalledAppRecord): {
  valid: boolean;
  launchMethod: AppLaunchVerificationResult['launchMethod'];
  targetUsed: string;
  reason?: string;
} {
  const pathCheck = validateDiscoveredAppPath(app.executablePath);
  const validAumid = validateAppUserModelId(app.appUserModelId);

  if (pathCheck.valid) {
    const lower = pathCheck.normalized.toLowerCase();
    if (lower.startsWith('ms-settings:') || lower.startsWith('https://')) {
      return {
        valid: true,
        launchMethod: 'uri',
        targetUsed: pathCheck.normalized,
      };
    }
    if (lower.endsWith('.lnk') || lower.endsWith('.appref-ms')) {
      return {
        valid: true,
        launchMethod: 'shortcut',
        targetUsed: pathCheck.normalized,
      };
    }
    return {
      valid: true,
      launchMethod: 'executable',
      targetUsed: pathCheck.normalized,
    };
  }

  if (validAumid) {
    return {
      valid: true,
      launchMethod: 'aumid',
      targetUsed: `shell:AppsFolder\\${validAumid}`,
    };
  }

  return {
    valid: false,
    launchMethod: 'none',
    targetUsed: '',
    reason: pathCheck.reason ?? `No validated executable, shortcut, or Windows AppID found for "${app.name}".`,
  };
}

async function defaultCheckWindowsProcessRunning(
  app: InstalledAppRecord,
  signal?: AbortSignal,
): Promise<boolean> {
  if (process.platform !== 'win32') return Boolean(app.isRunning);
  const hint = extractProcessHint(app).replace(/'/g, "''");
  if (!hint) return false;

  const script = `
$h = '${hint}'
$p = Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowHandle -ne 0 -and (
    $_.ProcessName -ieq $h -or
    $_.ProcessName -like "*$h*" -or
    $_.MainWindowTitle -like "*$h*"
  )
} | Select-Object -First 1
if ($p) { Write-Output 'RUNNING' } else { Write-Output 'NOT_RUNNING' }
`;
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 6000, signal },
    );
    return stdout.trim() === 'RUNNING';
  } catch {
    return false;
  }
}

export class WindowsAppLauncher {
  private readonly platform: NodeJS.Platform;
  private readonly isProcessRunningFn: (app: InstalledAppRecord, signal?: AbortSignal) => Promise<boolean>;
  private readonly focusRunningAppFn: (appName: string, signal?: AbortSignal) => Promise<AutomationExecutionResult>;
  private readonly launchRawAppFn: (
    app: InstalledAppRecord,
    args: string[],
    signal?: AbortSignal,
  ) => Promise<AutomationExecutionResult>;
  private readonly verifyRunningFn: (app: InstalledAppRecord, signal?: AbortSignal) => Promise<boolean>;

  constructor(deps: WindowsAppLauncherDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.isProcessRunningFn = deps.isProcessRunning ?? defaultCheckWindowsProcessRunning;
    this.focusRunningAppFn = deps.focusRunningApp ?? ((name, sig) => manageWindowsWindow(name, 'focus', sig));
    this.launchRawAppFn = deps.launchRawApp ?? legacyLaunchWindowsApplication;
    this.verifyRunningFn = deps.verifyRunningAfterLaunch ?? defaultCheckWindowsProcessRunning;
  }

  public async launchSingleApp(
    app: InstalledAppRecord,
    options?: {
      args?: string[];
      focusIfRunning?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<AppLaunchVerificationResult> {
    const launchArgs = options?.args ?? [];
    for (const arg of launchArgs) {
      if (!SAFE_LAUNCH_ARG_REGEX.test(arg)) {
        return {
          appId: app.id,
          appName: app.name,
          success: false,
          verified: false,
          alreadyRunning: false,
          requiresWindowsHost: false,
          launchMethod: 'none',
          targetUsed: '',
          message: `Blocked unsafe launch argument for "${app.name}".`,
        };
      }
    }

    if (app.available === false) {
      return {
        appId: app.id,
        appName: app.name,
        success: false,
        verified: false,
        alreadyRunning: false,
        requiresWindowsHost: false,
        launchMethod: 'none',
        targetUsed: app.executablePath || app.appUserModelId || '',
        message: `"${app.name}" is currently marked unavailable or uninstalled. Run "Refresh Apps" to update your catalog.`,
      };
    }

    const target = determineAppLaunchTarget(app);
    if (!target.valid) {
      return {
        appId: app.id,
        appName: app.name,
        success: false,
        verified: false,
        alreadyRunning: false,
        requiresWindowsHost: false,
        launchMethod: 'none',
        targetUsed: '',
        message: target.reason ?? `Cannot validate launch target for "${app.name}".`,
      };
    }

    const focusIfRunning = options?.focusIfRunning !== false;
    const isWin = this.platform === 'win32';
    const runningNow = await this.isProcessRunningFn(app, options?.signal);

    // Handle already-running applications gracefully (focus window instead of failing or spawning unwanted duplicates)
    if (runningNow && launchArgs.length === 0 && focusIfRunning) {
      if (!isWin) {
        return {
          appId: app.id,
          appName: app.name,
          success: false,
          verified: false,
          alreadyRunning: true,
          requiresWindowsHost: true,
          launchMethod: 'focus_existing',
          targetUsed: target.targetUsed,
          message: `${app.name} is already marked running; focusing the live window executes on local Windows 11 Electron.`,
          windowsCommandPreview: `Focus running window "${app.name}" (${target.targetUsed})`,
        };
      }

      const focusRes = await this.focusRunningAppFn(app.name, options?.signal);
      if (focusRes.verified) {
        return {
          appId: app.id,
          appName: app.name,
          success: true,
          verified: true,
          alreadyRunning: true,
          requiresWindowsHost: false,
          launchMethod: 'focus_existing',
          targetUsed: target.targetUsed,
          message: `${app.name} is already running — focused the active window.`,
          windowsCommandPreview: focusRes.windowsCommandPreview,
        };
      }
    }

    if (!isWin) {
      return {
        appId: app.id,
        appName: app.name,
        success: false,
        verified: false,
        alreadyRunning: runningNow,
        requiresWindowsHost: true,
        launchMethod: target.launchMethod,
        targetUsed: target.targetUsed,
        message: `Validated ${app.name} (${target.launchMethod}: ${target.targetUsed}). Live desktop launch runs on local Windows 11 Electron.`,
        windowsCommandPreview: `Start-Process -FilePath "${target.targetUsed}"${launchArgs.length > 0 ? ` -ArgumentList ${JSON.stringify(launchArgs)}` : ''}`,
      };
    }

    const res = await this.launchRawAppFn(app, launchArgs, options?.signal);
    let verified = res.verified;
    if (res.success && !verified) {
      verified = await this.verifyRunningFn(app, options?.signal);
    }

    return {
      appId: app.id,
      appName: app.name,
      success: res.success,
      verified,
      alreadyRunning: runningNow,
      requiresWindowsHost: false,
      launchMethod: target.launchMethod,
      targetUsed: target.targetUsed,
      message: verified
        ? res.message
        : res.success
          ? `Triggered launch for ${app.name} (${target.targetUsed}), but could not confirm an active window yet.`
          : res.message,
      windowsCommandPreview: res.windowsCommandPreview,
    };
  }

  public async launchMultipleApps(
    apps: InstalledAppRecord[],
    options?: {
      focusIfRunning?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<BatchAppLaunchResult> {
    const results: AppLaunchVerificationResult[] = [];
    for (const app of apps) {
      if (options?.signal?.aborted) {
        results.push({
          appId: app.id,
          appName: app.name,
          success: false,
          verified: false,
          alreadyRunning: false,
          requiresWindowsHost: false,
          launchMethod: 'none',
          targetUsed: app.executablePath || '',
          message: `Skipped launching ${app.name} due to Emergency Stop.`,
        });
        break;
      }
      const single = await this.launchSingleApp(app, {
        focusIfRunning: options?.focusIfRunning,
        signal: options?.signal,
      });
      results.push(single);
    }

    const verified = results.filter((r) => r.verified);
    const alreadyRunning = results.filter((r) => r.alreadyRunning && r.verified);
    const hostPending = results.filter((r) => r.requiresWindowsHost);
    const failed = results.filter((r) => !r.verified && !r.requiresWindowsHost);

    const parts: string[] = [];
    if (verified.length > 0) {
      parts.push(
        `Opened/verified ${verified.length} app(s): ${verified.map((r) => (r.alreadyRunning ? `${r.appName} (already running, focused)` : r.appName)).join(', ')}.`,
      );
    }
    if (hostPending.length > 0) {
      parts.push(
        `Validated ${hostPending.length} Windows app launch target(s) (${hostPending.map((r) => r.appName).join(', ')}); live launch requires local Windows 11 Electron.`,
      );
    }
    if (failed.length > 0) {
      parts.push(
        `Failed to launch ${failed.length} app(s): ${failed.map((r) => `${r.appName} (${r.message})`).join('; ')}.`,
      );
    }
    if (alreadyRunning.length > 0 && verified.length === 0 && hostPending.length > 0) {
      parts.push(`Already running: ${alreadyRunning.map((r) => r.appName).join(', ')}.`);
    }

    return {
      allSucceeded: failed.length === 0 && hostPending.length === 0 && verified.length === apps.length,
      anyVerified: verified.length > 0,
      requiresWindowsHost: hostPending.length > 0 && failed.length === 0,
      results,
      summary: parts.join(' ') || 'No applications were launched.',
      windowsCommandPreview: results
        .map((r) => r.windowsCommandPreview)
        .filter(Boolean)
        .join('\n'),
    };
  }
}
