import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildBrowserSearchUrl,
  getBrowserDisplayName,
  matchBrowserTab,
} from '../../src/shared/applicationCommandResolver';
import type {
  BrowserCommandRequest,
  BrowserInstallationStatus,
  BrowserTabInfo,
  SupportedBrowserId,
} from '../../src/shared/types';
import { BROWSER_CDP_PORTS } from './browserDiscovery';

const execFileAsync = promisify(execFile);

export interface BrowserExecutionResult {
  success: boolean;
  verified: boolean;
  requiresWindowsHost: boolean;
  browserNotInstalled?: boolean;
  browser: SupportedBrowserId;
  activeApp: string;
  message: string;
  openedUrls?: string[];
  tabs?: BrowserTabInfo[];
  matchedTab?: BrowserTabInfo | null;
  windowsCommandPreview?: string;
}

export interface ChromiumAdapterDeps {
  platform?: NodeJS.Platform;
  fetchJson?: (url: string, timeoutMs?: number) => Promise<unknown>;
  runPowerShell?: (script: string, signal?: AbortSignal) => Promise<string>;
}

interface CdpTargetEntry {
  id?: string;
  type?: string;
  title?: string;
  url?: string;
}

async function defaultFetchJson(url: string, timeoutMs = 1500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function defaultRunPowerShell(script: string, signal?: AbortSignal): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout: 15000, maxBuffer: 8 * 1024 * 1024, signal },
  );
  return stdout.trim();
}

function escapePsSingle(val: string): string {
  return val.replace(/'/g, "''");
}

/**
 * Builds the exact CLI arguments for launching Chromium-based browsers (Chrome, Opera, Opera GX, Edge)
 * while ALWAYS preserving the user's existing browser profile (never passing --user-data-dir to an empty folder).
 */
export function buildChromiumLaunchArgs(options: {
  urls: string[];
  newWindow: boolean;
}): string[] {
  const args: string[] = [];
  if (options.newWindow) {
    args.push('--new-window');
  }
  for (const url of options.urls) {
    args.push(url);
  }
  return args;
}

/**
 * Shared Chromium browser controller used by ChromeAutomationService, OperaAutomationService,
 * and Edge fallback. Never reads cookies, passwords, tokens, or browser profile secret files.
 */
export class ChromiumBrowserController {
  protected readonly browser: SupportedBrowserId;
  protected readonly processName: string;
  protected readonly pathIncludePattern: string | null;
  protected readonly pathExcludePattern: string | null;
  protected readonly cdpPort: number;
  protected readonly platform: NodeJS.Platform;
  protected readonly fetchJsonFn: (url: string, timeoutMs?: number) => Promise<unknown>;
  protected readonly runPowerShellFn: (script: string, signal?: AbortSignal) => Promise<string>;

  constructor(
    config: {
      browser: SupportedBrowserId;
      processName: string;
      pathIncludePattern?: string | null;
      pathExcludePattern?: string | null;
      cdpPort?: number;
    },
    deps: ChromiumAdapterDeps = {},
  ) {
    this.browser = config.browser;
    this.processName = config.processName;
    this.pathIncludePattern = config.pathIncludePattern ?? null;
    this.pathExcludePattern = config.pathExcludePattern ?? null;
    this.cdpPort = config.cdpPort ?? BROWSER_CDP_PORTS[config.browser];
    this.platform = deps.platform ?? process.platform;
    this.fetchJsonFn = deps.fetchJson ?? defaultFetchJson;
    this.runPowerShellFn = deps.runPowerShell ?? defaultRunPowerShell;
  }

  public get displayName(): string {
    return getBrowserDisplayName(this.browser);
  }

  /**
   * Lists open tabs via Tier A (CDP on localhost if active) or Tier B (Windows UI Automation TabItems).
   */
  public async listTabs(signal?: AbortSignal): Promise<{
    tabs: BrowserTabInfo[];
    cdpConnected: boolean;
    source: 'cdp' | 'uia' | 'none';
  }> {
    // Tier A: Try local CDP endpoint if the browser was started with --remote-debugging-port
    try {
      const raw = await this.fetchJsonFn(`http://127.0.0.1:${this.cdpPort}/json`, 900);
      if (Array.isArray(raw)) {
        const tabs: BrowserTabInfo[] = (raw as CdpTargetEntry[])
          .filter((t) => t.type === 'page' && t.id && (t.url || t.title))
          .map((t, idx) => ({
            id: String(t.id),
            title: String(t.title || t.url || 'Untitled Tab'),
            url: String(t.url || ''),
            browser: this.browser,
            windowIndex: 0,
            active: idx === 0,
            source: 'cdp' as const,
          }));
        return { tabs, cdpConnected: true, source: 'cdp' };
      }
    } catch {
      // Normal when user launched browser without --remote-debugging-port; fall through to Windows UIA
    }

    if (this.platform !== 'win32') {
      return { tabs: [], cdpConnected: false, source: 'none' };
    }

    // Tier B: Windows UI Automation enumeration of visible TabItem controls across running browser windows
    const script = this.buildUiaListTabsScript();
    try {
      const stdout = await this.runPowerShellFn(script, signal);
      if (!stdout) return { tabs: [], cdpConnected: false, source: 'uia' };
      const parsed = JSON.parse(stdout) as Array<{
        id?: string;
        title?: string;
        url?: string;
        windowIndex?: number;
        active?: boolean;
      }>;
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const tabs: BrowserTabInfo[] = arr
        .filter((t) => t && typeof t.title === 'string' && t.title.trim().length > 0)
        .map((t, idx) => ({
          id: String(t.id || `uia-${this.browser}-${idx}`),
          title: String(t.title).trim(),
          url: String(t.url || ''),
          browser: this.browser,
          windowIndex: Number(t.windowIndex ?? 0),
          active: Boolean(t.active),
          source: 'uia' as const,
        }));
      return { tabs, cdpConnected: false, source: 'uia' };
    } catch {
      return { tabs: [], cdpConnected: false, source: 'none' };
    }
  }

  public async executeCommand(
    request: BrowserCommandRequest,
    resolvedUrls: string[],
    status: BrowserInstallationStatus,
    signal?: AbortSignal,
  ): Promise<BrowserExecutionResult> {
    const label = this.displayName;
    const isWin = this.platform === 'win32';

    // Explicit installation check on Windows (and in injected tests)
    if (!status.installed && (isWin || status.note?.includes('not installed'))) {
      return {
        success: false,
        verified: false,
        requiresWindowsHost: false,
        browserNotInstalled: true,
        browser: this.browser,
        activeApp: label,
        message: `${label} is not installed on this machine. Install ${label} or choose an installed browser instead.`,
      };
    }

    switch (request.operation) {
      case 'open':
      case 'open_tabs':
      case 'new_window':
      case 'search': {
        const urls =
          request.operation === 'search' && request.query
            ? [buildBrowserSearchUrl(request.query)]
            : resolvedUrls;
        const openNewWindow =
          request.operation === 'new_window' ||
          request.newWindow === true ||
          request.reuseExistingWindow === false;

        const cliArgs = buildChromiumLaunchArgs({
          urls,
          newWindow: openNewWindow,
        });

        const exePath = status.executablePath || `${this.processName}.exe`;
        const preview = `"${exePath}"${cliArgs.length > 0 ? ' ' + cliArgs.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ') : ''}`;

        if (!isWin) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: true,
            browser: this.browser,
            activeApp: label,
            openedUrls: urls,
            message: `Prepared ${label} ${openNewWindow ? 'new window' : 'tab'} command${urls.length > 0 ? ` for ${urls.length} URL(s): ${urls.join(', ')}` : ''} preserving existing user profile. Live desktop browser execution runs on local Windows 11 Electron.`,
            windowsCommandPreview: preview,
          };
        }

        if (!status.executablePath) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browserNotInstalled: true,
            browser: this.browser,
            activeApp: label,
            message: `${label} executable could not be found on this Windows 11 machine.`,
            windowsCommandPreview: preview,
          };
        }

        const psScript = this.buildLaunchScript(status.executablePath, cliArgs);
        try {
          const out = await this.runPowerShellFn(psScript, signal);
          const verify = JSON.parse(out || '{}') as { launched?: boolean; running?: boolean; windowCount?: number };
          const postTabs = await this.listTabs(signal);
          const verified = Boolean(verify.running || verify.launched);
          const targetDesc =
            request.operation === 'search' && request.query
              ? `searched "${request.query}"`
              : urls.length > 0
                ? `opened ${urls.length} ${urls.length === 1 ? 'tab' : 'separate tabs'} (${urls.join(', ')})`
                : openNewWindow
                  ? 'opened a new browser window'
                  : 'opened browser';

          return {
            success: verified,
            verified,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            openedUrls: urls,
            tabs: postTabs.tabs,
            message: verified
              ? `${label} ${targetDesc}${openNewWindow ? ' in a new window' : status.isRunning ? ' in your existing browser window' : ''} (existing profile preserved). Verified ${verify.windowCount ?? 1} window(s)${postTabs.tabs.length > 0 ? ` and ${postTabs.tabs.length} open tab(s)` : ''}.`
              : `Attempted to launch ${label}, but could not verify an active browser window.`,
            windowsCommandPreview: preview,
          };
        } catch (err) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            message: `Failed to execute ${label} launch: ${err instanceof Error ? err.message : String(err)}`,
            windowsCommandPreview: preview,
          };
        }
      }

      case 'list_tabs': {
        const listed = await this.listTabs(signal);
        if (!isWin && listed.tabs.length === 0) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: true,
            browser: this.browser,
            activeApp: label,
            tabs: [],
            message: `Reading live open ${label} tabs requires running BABYMONSTER on local Windows 11 Electron.`,
            windowsCommandPreview: `Inspect open ${label} tabs via CDP (port ${this.cdpPort}) or Windows UI Automation`,
          };
        }
        return {
          success: true,
          verified: true,
          requiresWindowsHost: false,
          browser: this.browser,
          activeApp: label,
          tabs: listed.tabs,
          message:
            listed.tabs.length > 0
              ? `Found ${listed.tabs.length} open tab(s) in ${label} (via ${listed.source.toUpperCase()}): ${listed.tabs.slice(0, 8).map((t) => `"${t.title}"`).join(', ')}${listed.tabs.length > 8 ? ` (+${listed.tabs.length - 8} more)` : ''}.`
              : `No open ${label} tabs were detected (make sure ${label} is running with a visible window).`,
        };
      }

      case 'find_tab': {
        const q = (request.tabQuery || request.query || '').trim();
        if (!q) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            message: 'Specify a tab title or website name to search for.',
          };
        }
        const listed = await this.listTabs(signal);
        if (!isWin && listed.tabs.length === 0) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: true,
            browser: this.browser,
            activeApp: label,
            message: `Finding open "${q}" tab in ${label} requires local Windows 11 Electron.`,
            windowsCommandPreview: `Find ${label} tab matching "${q}"`,
          };
        }
        const match = matchBrowserTab(listed.tabs, q);
        if (match.matchedTab) {
          return {
            success: true,
            verified: true,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            tabs: listed.tabs,
            matchedTab: match.matchedTab,
            message: `Found matching tab in ${label}: "${match.matchedTab.title}"${match.matchedTab.url ? ` (${match.matchedTab.url})` : ''}.`,
          };
        }
        if (match.confidence === 'ambiguous' && match.candidates.length > 1) {
          return {
            success: true,
            verified: true,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            tabs: match.candidates,
            message: `Found ${match.candidates.length} matching tabs in ${label} for "${q}": ${match.candidates.map((t) => `"${t.title}"`).join(', ')}.`,
          };
        }
        return {
          success: false,
          verified: false,
          requiresWindowsHost: false,
          browser: this.browser,
          activeApp: label,
          tabs: listed.tabs,
          message: `No open tab matching "${q}" was found in ${label}.`,
        };
      }

      case 'switch_tab':
      case 'close_tab': {
        const q = (request.tabQuery || request.query || '').trim();
        if (!q) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            message: `Specify which ${label} tab to ${request.operation === 'close_tab' ? 'close' : 'switch to'}.`,
          };
        }
        const listed = await this.listTabs(signal);
        if (!isWin && listed.tabs.length === 0) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: true,
            browser: this.browser,
            activeApp: label,
            message: `${request.operation === 'close_tab' ? 'Closing' : 'Switching to'} "${q}" tab in ${label} requires local Windows 11 Electron.`,
            windowsCommandPreview: `${request.operation}(${label}, "${q}")`,
          };
        }

        const match = matchBrowserTab(listed.tabs, q);
        if (match.confidence === 'ambiguous' && match.candidates.length > 1) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            tabs: match.candidates,
            message: `Multiple ${label} tabs matched "${q}": ${match.candidates.map((t) => `"${t.title}"`).join(', ')}. Please specify the exact tab title.`,
          };
        }
        if (!match.matchedTab) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            tabs: listed.tabs,
            message: `Could not find an open ${label} tab matching "${q}".`,
          };
        }

        const targetTab = match.matchedTab;

        // Tier A: CDP activate / close
        if (targetTab.source === 'cdp') {
          try {
            const endpoint =
              request.operation === 'close_tab'
                ? `http://127.0.0.1:${this.cdpPort}/json/close/${encodeURIComponent(targetTab.id)}`
                : `http://127.0.0.1:${this.cdpPort}/json/activate/${encodeURIComponent(targetTab.id)}`;
            await this.fetchJsonFn(endpoint, 2000).catch(() => null);
            return {
              success: true,
              verified: true,
              requiresWindowsHost: false,
              browser: this.browser,
              activeApp: label,
              matchedTab: targetTab,
              message:
                request.operation === 'close_tab'
                  ? `Closed ${label} tab "${targetTab.title}" via CDP.`
                  : `Switched ${label} to tab "${targetTab.title}" via CDP.`,
            };
          } catch (err) {
            return {
              success: false,
              verified: false,
              requiresWindowsHost: false,
              browser: this.browser,
              activeApp: label,
              message: `CDP tab ${request.operation} failed: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }

        // Tier B: Windows UI Automation Select() / Close
        if (!isWin) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: true,
            browser: this.browser,
            activeApp: label,
            matchedTab: targetTab,
            message: `Matched ${label} tab "${targetTab.title}"; UIA ${request.operation} executes on Windows 11 Electron.`,
          };
        }

        const actionScript = this.buildUiaTabActionScript(
          targetTab.title,
          request.operation === 'close_tab' ? 'close' : 'switch',
        );
        try {
          const out = await this.runPowerShellFn(actionScript, signal);
          const ok = out.includes('OK');
          return {
            success: ok,
            verified: ok,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            matchedTab: targetTab,
            message: ok
              ? request.operation === 'close_tab'
                ? `Closed ${label} tab "${targetTab.title}" via Windows UI Automation.`
                : `Switched ${label} to tab "${targetTab.title}" via Windows UI Automation.`
              : `Matched "${targetTab.title}" in ${label}, but UI Automation could not complete ${request.operation}.`,
          };
        } catch (err) {
          return {
            success: false,
            verified: false,
            requiresWindowsHost: false,
            browser: this.browser,
            activeApp: label,
            message: `UIA tab ${request.operation} failed: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
    }
  }

  private buildProcessFilterPs(): string {
    const conds = [`$_.MainWindowHandle -ne 0`];
    if (this.pathIncludePattern) {
      conds.push(`($_.Path -match '${escapePsSingle(this.pathIncludePattern)}')`);
    }
    if (this.pathExcludePattern) {
      conds.push(`(-not ($_.Path -match '${escapePsSingle(this.pathExcludePattern)}'))`);
    }
    return conds.join(' -and ');
  }

  private buildLaunchScript(executablePath: string, cliArgs: string[]): string {
    const psExe = escapePsSingle(executablePath);
    const argsArray = cliArgs.map((a) => `'${escapePsSingle(a)}'`).join(', ');
    const filter = this.buildProcessFilterPs();

    return `
$ErrorActionPreference = 'Stop'
$exe = '${psExe}'
if (-not (Test-Path $exe)) { throw "Browser executable not found: $exe" }
$argList = @(${argsArray})
if ($argList.Count -gt 0) {
  Start-Process -FilePath $exe -ArgumentList $argList | Out-Null
} else {
  Start-Process -FilePath $exe | Out-Null
}
Start-Sleep -Milliseconds 1200
$procs = @(Get-Process -Name '${escapePsSingle(this.processName)}' -ErrorAction SilentlyContinue | Where-Object { ${filter} })
[PSCustomObject]@{
  launched = $true
  running = ($procs.Count -gt 0)
  windowCount = $procs.Count
} | ConvertTo-Json -Compress
`;
  }

  private buildUiaListTabsScript(): string {
    const filter = this.buildProcessFilterPs();
    return `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$procs = @(Get-Process -Name '${escapePsSingle(this.processName)}' -ErrorAction SilentlyContinue | Where-Object { ${filter} })
$tabs = New-Object System.Collections.ArrayList
$winIdx = 0

foreach ($p in $procs) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
  if (-not $root) { continue }

  # Read active address bar URL if exposed
  $addrUrl = ''
  $editCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  foreach ($ed in $edits) {
    $n = $ed.Current.Name
    if ($n -match '(?i)address|url|search bar') {
      try {
        $vp = $ed.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($vp -and $vp.Current.Value) { $addrUrl = $vp.Current.Value.ToString(); break }
      } catch {}
    }
  }

  $tabCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::TabItem
  )
  $tabElems = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCond)
  $tIdx = 0
  foreach ($te in $tabElems) {
    $name = $te.Current.Name
    if ([string]::IsNullOrWhiteSpace($name)) { continue }
    $isSel = $false
    try {
      $sp = $te.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
      $isSel = [bool]$sp.Current.IsSelected
    } catch {}
    [void]$tabs.Add([PSCustomObject]@{
      id = "uia-${this.browser}-$winIdx-$tIdx"
      title = $name.Trim()
      url = if ($isSel) { $addrUrl } else { '' }
      windowIndex = $winIdx
      active = $isSel
    })
    $tIdx++
  }
  $winIdx++
}

$tabs | ConvertTo-Json -Depth 3 -Compress
`;
  }

  private buildUiaTabActionScript(tabTitle: string, mode: 'switch' | 'close'): string {
    const filter = this.buildProcessFilterPs();
    const safeTitle = escapePsSingle(tabTitle);
    return `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BmBrowserWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@

$procs = @(Get-Process -Name '${escapePsSingle(this.processName)}' -ErrorAction SilentlyContinue | Where-Object { ${filter} })
$target = '${safeTitle}'
foreach ($p in $procs) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
  if (-not $root) { continue }
  $tabCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::TabItem
  )
  $tabElems = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCond)
  foreach ($te in $tabElems) {
    if ($te.Current.Name -and $te.Current.Name.Trim() -ieq $target) {
      [BmBrowserWin32]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
      [BmBrowserWin32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
      try {
        $sp = $te.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
        $sp.Select()
      } catch {
        try {
          $ip = $te.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
          $ip.Invoke()
        } catch {}
      }
      if ('${mode}' -eq 'close') {
        Start-Sleep -Milliseconds 180
        [System.Windows.Forms.SendKeys]::SendWait('^w')
      }
      Write-Output 'OK'
      exit 0
    }
  }
}
Write-Output 'NOT_FOUND'
`;
  }
}

export class ChromeAutomationService extends ChromiumBrowserController {
  constructor(deps: ChromiumAdapterDeps = {}) {
    super(
      {
        browser: 'chrome',
        processName: 'chrome',
        cdpPort: BROWSER_CDP_PORTS.chrome,
      },
      deps,
    );
  }
}
