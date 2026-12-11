import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getBrowserDisplayName } from '../../src/shared/applicationCommandResolver';
import type {
  BrowserInstallationStatus,
  SupportedBrowserId,
} from '../../src/shared/types';

const execFileAsync = promisify(execFile);

export const BROWSER_CDP_PORTS: Record<SupportedBrowserId, number> = {
  chrome: 9222,
  opera: 9223,
  opera_gx: 9224,
  edge: 9225,
};

const ALL_BROWSERS: readonly SupportedBrowserId[] = ['chrome', 'opera', 'opera_gx', 'edge'];

export interface RawBrowserProbeResult {
  browser: SupportedBrowserId;
  installed: boolean;
  executablePath: string | null;
  profilePath: string | null;
  profileDetected: boolean;
  isRunning: boolean;
  windowCount: number;
  discoverySource: string | null;
}

/**
 * Dynamically detects Google Chrome, Opera Stable, Opera GX, and Microsoft Edge on Windows 11.
 * Checks Registry App Paths, Registry Uninstall, StartMenuInternet, LocalAppData\Programs,
 * Program Files, and Start Menu shortcuts. Detects each browser's independent profile directory
 * existence WITHOUT ever reading passwords, cookies, Login Data, or Local State keys.
 */
const WINDOWS_BROWSER_DISCOVERY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$shell = New-Object -ComObject WScript.Shell

function Find-FromRegistryAppPaths($exeNames) {
  $roots = @(
    'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths'
  )
  foreach ($root in $roots) {
    foreach ($exe in $exeNames) {
      $val = (Get-ItemProperty (Join-Path $root $exe) -ErrorAction SilentlyContinue).'(default)'
      if ($val) {
        $clean = $val.ToString().Trim('"')
        if ($clean -match '\\.exe$' -and (Test-Path $clean)) {
          return $clean
        }
      }
    }
  }
  return $null
}

function Find-FromUninstall($namePattern, $excludePattern, $preferredExe) {
  $roots = @(
    'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
    'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
    'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
  )
  foreach ($root in $roots) {
    $items = Get-ItemProperty $root -ErrorAction SilentlyContinue
    foreach ($item in $items) {
      if (-not $item.DisplayName) { continue }
      if ($item.DisplayName -notmatch $namePattern) { continue }
      if ($excludePattern -and ($item.DisplayName -match $excludePattern)) { continue }
      if ($item.DisplayIcon) {
        $cand = ($item.DisplayIcon.ToString().Trim('"').Split(',')[0]).Trim('"')
        if ($cand -match '\\.exe$' -and (Test-Path $cand)) { return $cand }
      }
      if ($item.InstallLocation -and (Test-Path $item.InstallLocation)) {
        $p1 = Join-Path $item.InstallLocation $preferredExe
        if (Test-Path $p1) { return $p1 }
        $p2 = Join-Path $item.InstallLocation 'launcher.exe'
        if (Test-Path $p2) { return $p2 }
      }
    }
  }
  return $null
}

function Find-FromStartMenu($namePattern, $excludePattern) {
  $dirs = @(
    (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'),
    (Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs')
  )
  foreach ($d in $dirs) {
    if (-not (Test-Path $d)) { continue }
    $links = Get-ChildItem -Path $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue
    foreach ($lnk in $links) {
      if ($lnk.BaseName -notmatch $namePattern) { continue }
      if ($excludePattern -and ($lnk.BaseName -match $excludePattern)) { continue }
      try {
        $sc = $shell.CreateShortcut($lnk.FullName)
        if ($sc.TargetPath -and $sc.TargetPath -match '\\.exe$' -and (Test-Path $sc.TargetPath)) {
          return $sc.TargetPath
        }
      } catch {}
    }
  }
  return $null
}

function Count-BrowserWindows($procName, $pathContains, $pathExcludes) {
  $procs = @(Get-Process -Name $procName -ErrorAction SilentlyContinue)
  if ($procs.Count -eq 0) { return @{ running = $false; windows = 0 } }
  $matched = @()
  foreach ($p in $procs) {
    $pPath = ''
    try { $pPath = $p.Path } catch {}
    if ($pathContains -and $pPath -and ($pPath -notmatch $pathContains)) { continue }
    if ($pathExcludes -and $pPath -and ($pPath -match $pathExcludes)) { continue }
    $matched += $p
  }
  if ($matched.Count -eq 0 -and (-not $pathContains)) { $matched = $procs }
  $winCount = @($matched | Where-Object { $_.MainWindowHandle -ne 0 }).Count
  return @{ running = ($matched.Count -gt 0); windows = $winCount }
}

function Detect-Browser($id, $appPaths, $uninstallPattern, $uninstallExclude, $preferredExe, $fallbackPaths, $profileCandidates, $procName, $pathContains, $pathExcludes) {
  $exe = $null
  $source = $null

  if ($appPaths.Count -gt 0) {
    $found = Find-FromRegistryAppPaths $appPaths
    if ($found) {
      if ((-not $pathExcludes) -or ($found -notmatch $pathExcludes)) {
        $exe = $found
        $source = 'Windows Registry (App Paths)'
      }
    }
  }
  if (-not $exe) {
    $found = Find-FromUninstall $uninstallPattern $uninstallExclude $preferredExe
    if ($found) { $exe = $found; $source = 'Windows Registry (Uninstall)' }
  }
  if (-not $exe) {
    foreach ($cand in $fallbackPaths) {
      if ($cand -and (Test-Path $cand)) {
        $exe = $cand
        $source = 'Standard Install Directory'
        break
      }
    }
  }
  if (-not $exe) {
    $found = Find-FromStartMenu $uninstallPattern $uninstallExclude
    if ($found) { $exe = $found; $source = 'Start Menu Shortcut' }
  }

  $profilePath = $null
  $profileDetected = $false
  foreach ($prof in $profileCandidates) {
    if ($prof -and (Test-Path $prof)) {
      $profilePath = $prof
      $profileDetected = $true
      break
    }
  }
  if (-not $profilePath -and $profileCandidates.Count -gt 0) {
    $profilePath = $profileCandidates[0]
  }

  $runInfo = Count-BrowserWindows $procName $pathContains $pathExcludes

  [PSCustomObject]@{
    browser = $id
    installed = [bool]$exe
    executablePath = $exe
    profilePath = $profilePath
    profileDetected = $profileDetected
    isRunning = [bool]$runInfo.running
    windowCount = [int]$runInfo.windows
    discoverySource = $source
  }
}

$results = @(
  (Detect-Browser 'chrome' @('chrome.exe') '(?i)^Google Chrome' $null 'chrome.exe' @(
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    (Join-Path $env:LOCALAPPDATA 'Google\\Chrome\\Application\\chrome.exe')
  ) @(
    (Join-Path $env:LOCALAPPDATA 'Google\\Chrome\\User Data')
  ) 'chrome' $null $null),

  (Detect-Browser 'opera' @('opera.exe') '(?i)^Opera(?:\\s+Stable|\\s+Browser|\\s+One)?$' '(?i)GX' 'opera.exe' @(
    (Join-Path $env:LOCALAPPDATA 'Programs\\Opera\\opera.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\\Opera\\launcher.exe'),
    'C:\\Program Files\\Opera\\opera.exe',
    'C:\\Program Files\\Opera\\launcher.exe',
    'C:\\Program Files (x86)\\Opera\\opera.exe'
  ) @(
    (Join-Path $env:APPDATA 'Opera Software\\Opera Stable')
  ) 'opera' $null '(?i)Opera GX'),

  (Detect-Browser 'opera_gx' @() '(?i)Opera GX' $null 'opera.exe' @(
    (Join-Path $env:LOCALAPPDATA 'Programs\\Opera GX\\opera.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\\Opera GX\\launcher.exe'),
    'C:\\Program Files\\Opera GX\\opera.exe',
    'C:\\Program Files\\Opera GX\\launcher.exe'
  ) @(
    (Join-Path $env:APPDATA 'Opera Software\\Opera GX Stable')
  ) 'opera' '(?i)Opera GX' $null),

  (Detect-Browser 'edge' @('msedge.exe') '(?i)^Microsoft Edge' '(?i)WebView' 'msedge.exe' @(
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ) @(
    (Join-Path $env:LOCALAPPDATA 'Microsoft\\Edge\\User Data')
  ) 'msedge' $null $null)
)

$results | ConvertTo-Json -Depth 4 -Compress
`;

export function buildUninstalledBrowserStatus(
  browser: SupportedBrowserId,
  note?: string,
): BrowserInstallationStatus {
  return {
    browser,
    displayName: getBrowserDisplayName(browser),
    installed: false,
    executablePath: null,
    profilePath: null,
    profileDetected: false,
    isRunning: false,
    windowCount: 0,
    tabs: [],
    cdpConnected: false,
    cdpPort: null,
    discoverySource: null,
    lastCheckedAt: new Date().toISOString(),
    note,
  };
}

export async function discoverInstalledBrowsers(
  customProbe?: () => Promise<RawBrowserProbeResult[]>,
): Promise<BrowserInstallationStatus[]> {
  const now = new Date().toISOString();

  if (customProbe) {
    const probed = await customProbe();
    return ALL_BROWSERS.map((id) => {
      const hit = probed.find((p) => p.browser === id);
      if (!hit) return buildUninstalledBrowserStatus(id);
      return {
        browser: id,
        displayName: getBrowserDisplayName(id),
        installed: hit.installed,
        executablePath: hit.executablePath,
        profilePath: hit.profilePath,
        profileDetected: hit.profileDetected,
        isRunning: hit.isRunning,
        windowCount: hit.windowCount,
        tabs: [],
        cdpConnected: false,
        cdpPort: null,
        discoverySource: hit.discoverySource,
        lastCheckedAt: now,
      };
    });
  }

  if (process.platform !== 'win32') {
    return ALL_BROWSERS.map((id) =>
      buildUninstalledBrowserStatus(
        id,
        'Windows 11 host required for live browser installation, profile, and tab detection.',
      ),
    );
  }

  try {
    const encoded = Buffer.from(WINDOWS_BROWSER_DISCOVERY_SCRIPT, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
    );

    const parsed = JSON.parse(stdout.trim() || '[]') as RawBrowserProbeResult[];
    const arr = Array.isArray(parsed) ? parsed : [parsed];

    return ALL_BROWSERS.map((id) => {
      const hit = arr.find((p) => p.browser === id);
      if (!hit) return buildUninstalledBrowserStatus(id, `${getBrowserDisplayName(id)} not detected.`);
      return {
        browser: id,
        displayName: getBrowserDisplayName(id),
        installed: Boolean(hit.installed && hit.executablePath),
        executablePath: hit.executablePath || null,
        profilePath: hit.profilePath || null,
        profileDetected: Boolean(hit.profileDetected),
        isRunning: Boolean(hit.isRunning),
        windowCount: Number(hit.windowCount || 0),
        tabs: [],
        cdpConnected: false,
        cdpPort: null,
        discoverySource: hit.discoverySource || null,
        lastCheckedAt: now,
        note: hit.installed
          ? hit.profileDetected
            ? 'Existing user profile detected and preserved.'
            : 'Installed; uses browser default profile.'
          : `${getBrowserDisplayName(id)} is not installed on this Windows machine.`,
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return ALL_BROWSERS.map((id) =>
      buildUninstalledBrowserStatus(id, `Browser detection failed: ${msg}`),
    );
  }
}
