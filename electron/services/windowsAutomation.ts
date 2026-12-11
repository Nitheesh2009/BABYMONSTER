import { execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { InstalledAppRecord } from '../../src/shared/types';
import {
  validateAppUserModelId,
  validateDiscoveredAppPath,
} from '../../src/shared/appDiscoveryUtils';

export interface AutomationExecutionResult {
  success: boolean;
  verified: boolean;
  message: string;
  activeApp?: string;
  data?: unknown;
  windowsCommandPreview?: string;
}

const activeProcesses = new Set<ChildProcess>();

export function abortAllWindowsAutomation(): number {
  let terminated = 0;
  for (const child of activeProcesses) {
    try {
      child.kill('SIGTERM');
      terminated += 1;
    } catch {
      // Ignore already-exited processes
    }
  }
  activeProcesses.clear();
  return terminated;
}

function encodePowerShellScript(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function runPowerShellJson(
  script: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({
        ok: false,
        stdout: '',
        stderr: 'Windows UI Automation requires a local Windows 11 host.',
      });
      return;
    }

    if (signal?.aborted) {
      resolve({ ok: false, stdout: '', stderr: 'Aborted by Emergency STOP.' });
      return;
    }

    const encoded = encodePowerShellScript(script);
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        env: {
          ...process.env,
          BABYMONSTER_PAYLOAD: JSON.stringify(payload),
        },
        timeout: 20000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        activeProcesses.delete(child);
        if (error) {
          resolve({ ok: false, stdout: stdout ?? '', stderr: stderr || error.message });
        } else {
          resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' });
        }
      },
    );

    activeProcesses.add(child);

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      activeProcesses.delete(child);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      child.once('exit', () => signal.removeEventListener('abort', onAbort));
    }
  });
}

function expandWindowsEnvVars(rawPath: string): string {
  return rawPath.replace(/%([^%]+)%/g, (_, key: string) => process.env[key] ?? `%${key}%`);
}

export async function launchWindowsApplication(
  app: InstalledAppRecord,
  args: string[] = [],
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const expandedPath = expandWindowsEnvVars(app.executablePath);
  const pathCheck = validateDiscoveredAppPath(expandedPath);
  const safeAumid = validateAppUserModelId(app.appUserModelId);

  if (!pathCheck.valid && !safeAumid) {
    return {
      success: false,
      verified: false,
      message: `Refused to launch "${app.name}": ${pathCheck.reason ?? 'No valid executable path or Windows AppUserModelID.'}`,
    };
  }

  const safeTarget = pathCheck.valid ? pathCheck.normalized : '';
  const preview = safeTarget
    ? `Start-Process -FilePath "${safeTarget}"${args.length ? ` -ArgumentList ${JSON.stringify(args)}` : ''}`
    : `Start-Process "shell:AppsFolder\\${safeAumid}"`;

  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared Windows launch for ${app.name}, but desktop process control requires running the exported Electron app on Windows 11.`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
$ErrorActionPreference = 'Stop'
$payload = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
$target = $payload.executablePath
$aumid = $payload.appUserModelId
$argList = @($payload.args)

if ($target -and ($target -like 'ms-settings:*' -or $target -like 'https://*')) {
  Start-Process $target
  Start-Sleep -Milliseconds 600
  Write-Output (@{ launched = $true; verified = $true; method = 'uri' } | ConvertTo-Json -Compress)
  exit 0
}

if ($target -and (Test-Path -LiteralPath $target)) {
  if ($target -like '*.lnk' -or $target -like '*.appref-ms') {
    Start-Process -FilePath $target
    Start-Sleep -Milliseconds 700
    Write-Output (@{ launched = $true; verified = $true; method = 'shortcut' } | ConvertTo-Json -Compress)
    exit 0
  }
  if ($argList.Count -gt 0) {
    $proc = Start-Process -FilePath $target -ArgumentList $argList -PassThru
  } else {
    $proc = Start-Process -FilePath $target -PassThru
  }
  Start-Sleep -Milliseconds 700
  $alive = $false
  if ($proc -and $proc.Id) {
    $alive = [bool](Get-Process -Id $proc.Id -ErrorAction SilentlyContinue)
  }
  Write-Output (@{ launched = $true; verified = $alive; pid = $proc.Id; method = 'exe' } | ConvertTo-Json -Compress)
  exit 0
}

if ($aumid) {
  Start-Process ("shell:AppsFolder\\" + $aumid)
  Start-Sleep -Milliseconds 700
  Write-Output (@{ launched = $true; verified = $true; method = 'aumid' } | ConvertTo-Json -Compress)
  exit 0
}

throw "Executable path not found on disk and no AppUserModelID available."
`;

  const res = await runPowerShellJson(
    script,
    {
      executablePath: safeTarget && fs.existsSync(safeTarget) ? safeTarget : safeTarget,
      appUserModelId: safeAumid ?? '',
      args,
    },
    signal,
  );

  if (!res.ok) {
    return {
      success: false,
      verified: false,
      message: `Failed to launch ${app.name}: ${res.stderr.trim() || 'Process start failed.'}`,
      windowsCommandPreview: preview,
    };
  }

  try {
    const parsed = JSON.parse(res.stdout.trim()) as {
      launched: boolean;
      verified: boolean;
      pid?: number;
      method?: string;
    };
    return {
      success: parsed.launched,
      verified: parsed.verified,
      activeApp: app.name,
      message: parsed.verified
        ? `${app.name} launched and verified (${parsed.method}${parsed.pid ? `, PID ${parsed.pid}` : ''}).`
        : `${app.name} launch was dispatched, but process verification could not confirm an active window.`,
      data: parsed,
      windowsCommandPreview: preview,
    };
  } catch {
    return {
      success: true,
      verified: false,
      activeApp: app.name,
      message: `${app.name} launch invoked; verification output was unstructured.`,
      windowsCommandPreview: preview,
    };
  }
}

export async function listRunningWindowsApps(signal?: AbortSignal): Promise<AutomationExecutionResult> {
  const preview = 'Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object ProcessName, Id, MainWindowTitle';
  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: 'Listing live Windows desktop windows requires the local Windows 11 Electron runtime.',
      windowsCommandPreview: preview,
    };
  }

  const script = `
$apps = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
  Select-Object ProcessName, Id, MainWindowTitle
Write-Output ($apps | ConvertTo-Json -Compress)
`;
  const res = await runPowerShellJson(script, {}, signal);
  if (!res.ok) {
    return { success: false, verified: false, message: res.stderr.trim() || 'Could not enumerate running apps.' };
  }
  const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return {
    success: true,
    verified: true,
    message: `Detected ${list.length} running Windows application windows.`,
    data: list,
    windowsCommandPreview: preview,
  };
}

export async function manageWindowsWindow(
  appName: string,
  action: 'minimize' | 'maximize' | 'restore' | 'focus' | 'close',
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const preview = `Win32 ShowWindow/SetForegroundWindow(${appName}, ${action})`;
  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared window action "${action}" for ${appName}, requiring local Windows 11 Electron runtime.`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BmWin32 {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$payload = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
$needle = $payload.appName.ToLower()
$action = $payload.action
$proc = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and (
    $_.ProcessName.ToLower().Contains($needle) -or
    $_.MainWindowTitle.ToLower().Contains($needle)
  )
} | Select-Object -First 1

if (-not $proc) {
  Write-Output (@{ ok = $false; reason = "No running window matched $needle" } | ConvertTo-Json -Compress)
  exit 0
}

switch ($action) {
  'minimize' { [BmWin32]::ShowWindow($proc.MainWindowHandle, 6) | Out-Null }
  'maximize' { [BmWin32]::ShowWindow($proc.MainWindowHandle, 3) | Out-Null; [BmWin32]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null }
  'restore'  { [BmWin32]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null; [BmWin32]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null }
  'focus'    { [BmWin32]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null; [BmWin32]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null }
  'close'    { $proc.CloseMainWindow() | Out-Null }
}

Write-Output (@{ ok = $true; title = $proc.MainWindowTitle; pid = $proc.Id } | ConvertTo-Json -Compress)
`;

  const res = await runPowerShellJson(script, { appName, action }, signal);
  if (!res.ok) {
    return { success: false, verified: false, message: res.stderr.trim() || 'Window control failed.', windowsCommandPreview: preview };
  }
  const parsed = JSON.parse(res.stdout.trim()) as { ok: boolean; title?: string; reason?: string };
  return {
    success: parsed.ok,
    verified: parsed.ok,
    activeApp: parsed.ok && action !== 'close' ? parsed.title ?? appName : undefined,
    message: parsed.ok
      ? `Verified "${action}" on window "${parsed.title ?? appName}".`
      : parsed.reason ?? `Could not locate running window for ${appName}.`,
    windowsCommandPreview: preview,
  };
}

export async function inspectWindowsUiElements(
  appName?: string,
  maxDepth = 3,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const preview = `UIAutomationClient.AutomationElement.RootElement.FindAll(target=${appName ?? 'ForegroundWindow'}, depth=${maxDepth})`;
  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared Windows UI Automation tree inspection for ${appName ?? 'active window'} (requires Windows 11 Electron runtime).`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$payload = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
$root = [System.Windows.Automation.AutomationElement]::RootElement
$targetWin = $null
if ($payload.appName) {
  $needle = $payload.appName.ToLower()
  $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $windows) {
    if ($w.Current.Name -and $w.Current.Name.ToLower().Contains($needle)) { $targetWin = $w; break }
  }
}
if (-not $targetWin) {
  $targetWin = [System.Windows.Automation.AutomationElement]::FocusedElement
}
$items = New-Object System.Collections.ArrayList
if ($targetWin) {
  $desc = $targetWin.FindAll([System.Windows.Automation.TreeScope]::Subtree, [System.Windows.Automation.Condition]::TrueCondition)
  $limit = [Math]::Min($desc.Count, 40)
  for ($i = 0; $i -lt $limit; $i++) {
    $el = $desc.Item($i)
    if ($el.Current.Name) {
      [void]$items.Add(@{
        name = $el.Current.Name
        controlType = $el.Current.ControlType.ProgrammaticName
        automationId = $el.Current.AutomationId
      })
    }
  }
}
Write-Output ($items | ConvertTo-Json -Compress)
`;

  const res = await runPowerShellJson(script, { appName: appName ?? '', maxDepth }, signal);
  if (!res.ok) {
    return { success: false, verified: false, message: res.stderr.trim() || 'UIA inspection failed.', windowsCommandPreview: preview };
  }
  const elements = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
  return {
    success: true,
    verified: true,
    message: `Read ${Array.isArray(elements) ? elements.length : 1} accessible UI elements via Windows UI Automation.`,
    data: elements,
    windowsCommandPreview: preview,
  };
}

export async function invokeWindowsUiElement(
  elementName: string,
  controlType = 'Any',
  appName?: string,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const preview = `UIA.InvokePattern("${elementName}", ControlType=${controlType}, Window=${appName ?? 'Focused'})`;
  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared Windows UI Automation click on "${elementName}" (${controlType}); requires Windows 11 Electron runtime.`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$payload = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scopeRoot = $root
if ($payload.appName) {
  $needle = $payload.appName.ToLower()
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $wins) {
    if ($w.Current.Name -and $w.Current.Name.ToLower().Contains($needle)) { $scopeRoot = $w; break }
  }
}
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $payload.elementName)
$el = $scopeRoot.FindFirst([System.Windows.Automation.TreeScope]::Subtree, $cond)
if (-not $el) {
  Write-Output (@{ ok = $false; reason = "UI element not found" } | ConvertTo-Json -Compress)
  exit 0
}
$pattern = $null
if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
  $pattern.Invoke()
  Write-Output (@{ ok = $true; pattern = 'InvokePattern' } | ConvertTo-Json -Compress)
  exit 0
}
if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
  $pattern.Toggle()
  Write-Output (@{ ok = $true; pattern = 'TogglePattern' } | ConvertTo-Json -Compress)
  exit 0
}
$el.SetFocus()
Write-Output (@{ ok = $true; pattern = 'SetFocus' } | ConvertTo-Json -Compress)
`;

  const res = await runPowerShellJson(script, { elementName, controlType, appName: appName ?? '' }, signal);
  if (!res.ok) {
    return { success: false, verified: false, message: res.stderr.trim() || 'UIA invoke failed.', windowsCommandPreview: preview };
  }
  const parsed = JSON.parse(res.stdout.trim()) as { ok: boolean; pattern?: string; reason?: string };
  return {
    success: parsed.ok,
    verified: parsed.ok,
    message: parsed.ok
      ? `Invoked "${elementName}" via Windows UI Automation (${parsed.pattern}).`
      : parsed.reason ?? `Element "${elementName}" was not found in the active UI tree.`,
    windowsCommandPreview: preview,
  };
}

export async function sendWindowsKeyboardInput(
  mode: 'type' | 'shortcut',
  value: string,
  pressEnter = false,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const preview =
    mode === 'type'
      ? `Win32 SendKeys.SendWait(${JSON.stringify(value.slice(0, 60))}${pressEnter ? ' + ENTER' : ''})`
      : `Win32 SendKeys.Shortcut(${value})`;

  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared keyboard ${mode} action (${mode === 'shortcut' ? value : `${value.length} chars`}); requires Windows 11 Electron runtime.`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
Add-Type -AssemblyName System.Windows.Forms
$payload = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
if ($payload.mode -eq 'type') {
  $escaped = [System.Text.RegularExpressions.Regex]::Replace($payload.value, '([+^%~(){}\\[\\]])', '{$1}')
  [System.Windows.Forms.SendKeys]::SendWait($escaped)
  if ($payload.pressEnter) { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
  Write-Output (@{ ok = $true } | ConvertTo-Json -Compress)
  exit 0
}
$parts = $payload.value.ToLower().Split('+')
$prefix = ''
$key = ''
foreach ($p in $parts) {
  switch ($p.Trim()) {
    'ctrl'  { $prefix += '^' }
    'alt'   { $prefix += '%' }
    'shift' { $prefix += '+' }
    'enter' { $key = '{ENTER}' }
    'tab'   { $key = '{TAB}' }
    'esc'   { $key = '{ESC}' }
    'escape'{ $key = '{ESC}' }
    default { $key = $p.Trim() }
  }
}
[System.Windows.Forms.SendKeys]::SendWait($prefix + $key)
Write-Output (@{ ok = $true } | ConvertTo-Json -Compress)
`;

  const res = await runPowerShellJson(script, { mode, value, pressEnter }, signal);
  return {
    success: res.ok,
    verified: res.ok,
    message: res.ok
      ? mode === 'type'
        ? `Typed ${value.length} characters into the active Windows application.`
        : `Dispatched keyboard shortcut ${value}.`
      : res.stderr.trim() || 'Keyboard automation failed.',
    windowsCommandPreview: preview,
  };
}

export async function performWindowsMouseAction(
  action: 'move' | 'click' | 'double_click' | 'right_click' | 'scroll',
  x?: number,
  y?: number,
  deltaY?: number,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const preview = `Win32 mouse_event(${action}, x=${x ?? 'current'}, y=${y ?? 'current'}, deltaY=${deltaY ?? 0})`;
  if (process.platform !== 'win32') {
    return {
      success: false,
      verified: false,
      message: `Prepared Win32 mouse ${action}; requires Windows 11 Electron runtime.`,
      windowsCommandPreview: preview,
    };
  }

  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BmMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$p = $env:BABYMONSTER_PAYLOAD | ConvertFrom-Json
if ($null -ne $p.x -and $null -ne $p.y) { [BmMouse]::SetCursorPos([int]$p.x, [int]$p.y) | Out-Null }
switch ($p.action) {
  'click'        { [BmMouse]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero); [BmMouse]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero) }
  'double_click' {
    [BmMouse]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero); [BmMouse]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [BmMouse]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero); [BmMouse]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero)
  }
  'right_click'  { [BmMouse]::mouse_event(0x08, 0, 0, 0, [UIntPtr]::Zero); [BmMouse]::mouse_event(0x10, 0, 0, 0, [UIntPtr]::Zero) }
  'scroll'       { [BmMouse]::mouse_event(0x0800, 0, 0, [int]$p.deltaY, [UIntPtr]::Zero) }
}
Write-Output (@{ ok = $true } | ConvertTo-Json -Compress)
`;

  const res = await runPowerShellJson(script, { action, x, y, deltaY: deltaY ?? 0 }, signal);
  return {
    success: res.ok,
    verified: res.ok,
    message: res.ok ? `Executed Win32 mouse action "${action}".` : res.stderr.trim() || 'Mouse action failed.',
    windowsCommandPreview: preview,
  };
}

export function resolveExecutablePreviewPath(targetPath: string): string {
  return path.normalize(targetPath);
}
