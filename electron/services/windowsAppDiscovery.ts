import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  mergeDiscoveredApplications,
  type RawDiscoveredAppEntry,
} from '../../src/shared/appDiscoveryUtils';
import type {
  AppDiscoverySource,
  AppDiscoveryStatus,
  InstalledAppRecord,
} from '../../src/shared/types';

const execFileAsync = promisify(execFile);

export interface AppDiscoveryScanResult {
  apps: InstalledAppRecord[];
  status: AppDiscoveryStatus;
}

const DISCOVERY_SOURCES_LIST = [
  'Start Menu (Current User)',
  'Start Menu (All Users)',
  'Desktop Shortcuts (User & Public)',
  'Windows Registry Uninstall (HKLM/WOW6432Node/HKCU)',
  'Windows Registry App Paths (HKLM/HKCU)',
  'Windows Store & StartApps (Get-StartApps)',
  'WindowsApps Execution Aliases',
  'Registered Desktop Protocol Handlers',
  'Program Files & LocalAppData Directories',
];

/**
 * Comprehensive Windows 11 dynamic application discovery script.
 * Scans all major Windows application sources (Start Menu shortcuts, Desktop shortcuts,
 * Uninstall registry keys, App Paths registry, Windows Store / StartApps, WindowsApps
 * execution aliases, registered app protocol handlers, and known/custom install folders),
 * plus running processes.
 */
const WINDOWS_DISCOVERY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$entries = New-Object System.Collections.ArrayList
$shell = New-Object -ComObject WScript.Shell

function Add-Entry($name, $exePath, $aumid, $source, $iconPath, $installedAt) {
  if ([string]::IsNullOrWhiteSpace($name)) { return }
  $cleanName = $name.Trim()
  if ($cleanName.Length -lt 2) { return }
  if ([string]::IsNullOrWhiteSpace($exePath) -and [string]::IsNullOrWhiteSpace($aumid)) { return }
  [void]$entries.Add([PSCustomObject]@{
    name = $cleanName
    executablePath = if ($exePath) { $exePath.ToString().Trim() } else { $null }
    appUserModelId = if ($aumid) { $aumid.ToString().Trim() } else { $null }
    source = $source
    iconPath = if ($iconPath) { $iconPath.ToString().Trim() } else { $null }
    installedAt = if ($installedAt) { $installedAt.ToString() } else { $null }
  })
}

function Scan-ShortcutFolder($folderPath, $sourceName, $recurse) {
  if (-not $folderPath -or -not (Test-Path $folderPath)) { return }
  $files = if ($recurse) {
    Get-ChildItem -Path $folderPath -Filter *.lnk -Recurse -ErrorAction SilentlyContinue
  } else {
    Get-ChildItem -Path $folderPath -Filter *.lnk -ErrorAction SilentlyContinue
  }
  foreach ($lnk in $files) {
    try {
      $sc = $shell.CreateShortcut($lnk.FullName)
      $target = $sc.TargetPath
      $icon = $sc.IconLocation
      if ($target -and ($target -match '\\.(exe|appref-ms)$')) {
        if (Test-Path $target) {
          Add-Entry $lnk.BaseName $target $null $sourceName $icon ($lnk.CreationTimeUtc.ToString('o'))
        }
      } elseif (Test-Path $lnk.FullName) {
        Add-Entry $lnk.BaseName $lnk.FullName $null $sourceName $icon ($lnk.CreationTimeUtc.ToString('o'))
      }
    } catch {}
  }
}

# 1 & 2. Current-user and All-users Start Menu shortcuts (.lnk)
$userStart = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'
$commonStart = Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs'
Scan-ShortcutFolder $userStart 'start_menu_user' $true
Scan-ShortcutFolder $commonStart 'start_menu_common' $true

# 3. User and Public Desktop shortcuts (.lnk)
$userDesktop = [Environment]::GetFolderPath('Desktop')
$publicDesktop = [Environment]::GetFolderPath('CommonDesktopDirectory')
Scan-ShortcutFolder $userDesktop 'desktop_shortcut' $false
Scan-ShortcutFolder $publicDesktop 'desktop_shortcut' $false

# 4. Windows Registry Uninstall keys (HKLM, WOW6432Node, HKCU)
$uninstallRoots = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
foreach ($root in $uninstallRoots) {
  $items = Get-ItemProperty $root -ErrorAction SilentlyContinue
  foreach ($item in $items) {
    if ($item.SystemComponent -eq 1 -or [string]::IsNullOrWhiteSpace($item.DisplayName)) { continue }
    $exe = $null
    if ($item.DisplayIcon) {
      $candidate = ($item.DisplayIcon.ToString().Trim('"').Split(',')[0]).Trim('"')
      if ($candidate -match '\\.exe$' -and (Test-Path $candidate)) {
        $exe = $candidate
      }
    }
    if (-not $exe -and $item.InstallLocation -and (Test-Path $item.InstallLocation)) {
      $foundExe = Get-ChildItem -Path $item.InstallLocation -Filter *.exe -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch '(?i)unins|setup|update|crash|helper|elevat' } |
        Select-Object -First 1
      if ($foundExe) { $exe = $foundExe.FullName }
    }
    if ($exe) {
      $instDate = $null
      if ($item.InstallDate -and $item.InstallDate -match '^\\d{8}$') {
        try {
          $instDate = [DateTime]::ParseExact($item.InstallDate, 'yyyyMMdd', $null).ToString('o')
        } catch {}
      }
      Add-Entry $item.DisplayName $exe $null 'registry_uninstall' $item.DisplayIcon $instDate
    }
  }
}

# 5. Registry App Paths (HKLM & HKCU)
$appPathRoots = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*'
)
foreach ($apRoot in $appPathRoots) {
  $apItems = Get-ItemProperty $apRoot -ErrorAction SilentlyContinue
  foreach ($ap in $apItems) {
    $rawPath = $ap.'(default)'
    if (-not $rawPath) { continue }
    $cleanPath = $rawPath.ToString().Trim('"')
    if ($cleanPath -match '\\.exe$' -and (Test-Path $cleanPath)) {
      $baseName = [System.IO.Path]::GetFileNameWithoutExtension($ap.PSChildName)
      $friendlyName = $baseName
      try {
        $vi = (Get-Item $cleanPath).VersionInfo
        if ($vi.ProductName -and $vi.ProductName.Trim().Length -ge 2) {
          $friendlyName = $vi.ProductName.Trim()
        } elseif ($vi.FileDescription -and $vi.FileDescription.Trim().Length -ge 2) {
          $friendlyName = $vi.FileDescription.Trim()
        }
      } catch {}
      Add-Entry $friendlyName $cleanPath $null 'app_paths' $cleanPath $null
    }
  }
}

# 6. Windows Store / StartApps (AUMIDs)
if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) {
  $startApps = Get-StartApps -ErrorAction SilentlyContinue
  foreach ($sa in $startApps) {
    if ($sa.Name -and $sa.AppID) {
      $exeIfFile = if ($sa.AppID -match '^[A-Za-z]:\\\\.*\\.exe$' -and (Test-Path $sa.AppID)) { $sa.AppID } else { $null }
      Add-Entry $sa.Name $exeIfFile $sa.AppID 'start_apps' $null $null
    }
  }
}

# 7. WindowsApps Execution Aliases
$winAppsDir = Join-Path $env:LOCALAPPDATA 'Microsoft\\WindowsApps'
if (Test-Path $winAppsDir) {
  $aliases = Get-ChildItem -Path $winAppsDir -Filter *.exe -File -ErrorAction SilentlyContinue
  foreach ($al in $aliases) {
    Add-Entry $al.BaseName $al.FullName $null 'windows_apps' $al.FullName ($al.CreationTimeUtc.ToString('o'))
  }
}

# 8. Supported application-specific protocol launch registrations
$protocols = @('spotify', 'discord', 'tg', 'vscode', 'slack', 'obsidian', 'notion', 'steam', 'opera', 'opera-gx')
foreach ($proto in $protocols) {
  $cmdKey = Get-ItemProperty ("Registry::HKEY_CLASSES_ROOT\\" + $proto + "\\shell\\open\\command") -ErrorAction SilentlyContinue
  if ($cmdKey -and $cmdKey.'(default)') {
    $rawCmd = $cmdKey.'(default)'.ToString()
    if ($rawCmd -match '"([^"]+\\.exe)"' -and (Test-Path $Matches[1])) {
      $exePath = $Matches[1]
      $dispName = [System.IO.Path]::GetFileNameWithoutExtension($exePath)
      try {
        $vi = (Get-Item $exePath).VersionInfo
        if ($vi.ProductName -and $vi.ProductName.Trim().Length -ge 2) { $dispName = $vi.ProductName.Trim() }
      } catch {}
      Add-Entry $dispName $exePath $null 'protocol_handler' $exePath $null
    }
  }
}

# 9. Known install directories including Opera, Opera GX, Chrome, Edge, VS Code, Android Studio, Office
$knownCandidates = @(
  @{ name = 'Google Chrome'; path = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  @{ name = 'Google Chrome'; path = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  @{ name = 'Google Chrome'; path = (Join-Path $env:LOCALAPPDATA 'Google\\Chrome\\Application\\chrome.exe') },
  @{ name = 'Opera'; path = (Join-Path $env:LOCALAPPDATA 'Programs\\Opera\\opera.exe') },
  @{ name = 'Opera'; path = (Join-Path $env:LOCALAPPDATA 'Programs\\Opera\\launcher.exe') },
  @{ name = 'Opera'; path = 'C:\\Program Files\\Opera\\opera.exe' },
  @{ name = 'Opera GX'; path = (Join-Path $env:LOCALAPPDATA 'Programs\\Opera GX\\opera.exe') },
  @{ name = 'Opera GX'; path = (Join-Path $env:LOCALAPPDATA 'Programs\\Opera GX\\launcher.exe') },
  @{ name = 'Opera GX'; path = 'C:\\Program Files\\Opera GX\\opera.exe' },
  @{ name = 'Microsoft Edge'; path = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
  @{ name = 'Microsoft Edge'; path = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
  @{ name = 'Visual Studio Code'; path = (Join-Path $env:LOCALAPPDATA 'Programs\\Microsoft VS Code\\Code.exe') },
  @{ name = 'Visual Studio Code'; path = 'C:\\Program Files\\Microsoft VS Code\\Code.exe' },
  @{ name = 'Android Studio'; path = 'C:\\Program Files\\Android\\Android Studio\\bin\\studio64.exe' },
  @{ name = 'Spotify'; path = (Join-Path $env:APPDATA 'Spotify\\Spotify.exe') },
  @{ name = 'Discord'; path = (Join-Path $env:LOCALAPPDATA 'Discord\\Update.exe') },
  @{ name = 'Telegram'; path = (Join-Path $env:APPDATA 'Telegram Desktop\\Telegram.exe') },
  @{ name = 'Notepad'; path = 'C:\\Windows\\System32\\notepad.exe' },
  @{ name = 'File Explorer'; path = 'C:\\Windows\\explorer.exe' },
  @{ name = 'Calculator'; path = 'C:\\Windows\\System32\\calc.exe' }
)
foreach ($kc in $knownCandidates) {
  if ($kc.path -and (Test-Path $kc.path)) {
    Add-Entry $kc.name $kc.path $null 'known_dir' $kc.path $null
  }
}

$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.ProcessName } | Select-Object -Unique)

[PSCustomObject]@{
  entries = $entries
  running = $running
} | ConvertTo-Json -Depth 4 -Compress
`;

export async function discoverInstalledWindowsAppsDetailed(
  existingApps: InstalledAppRecord[],
): Promise<AppDiscoveryScanResult> {
  const nowIso = new Date().toISOString();

  if (process.platform !== 'win32') {
    const apps = existingApps.map((app) => ({
      ...app,
      available: app.available ?? true,
      isNewlyDiscovered: app.isNewlyDiscovered ?? false,
    }));
    return {
      apps,
      status: {
        lastScannedAt: nowIso,
        totalDiscovered: apps.length,
        verifiedCount: apps.filter((a) => a.verifiedOnHost).length,
        newlyDiscoveredCount: apps.filter((a) => a.isNewlyDiscovered).length,
        unavailableCount: apps.filter((a) => a.available === false).length,
        isScanning: false,
        lastError: null,
        sourcesChecked: ['Hosted Workspace Profile (Windows 11 live scan executes on local Electron host)'],
      },
    };
  }

  try {
    const encoded = Buffer.from(WINDOWS_DISCOVERY_SCRIPT, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 30000, maxBuffer: 20 * 1024 * 1024 },
    );

    const parsed = JSON.parse(stdout.trim() || '{}') as {
      entries?: Array<{
        name?: string;
        executablePath?: string | null;
        appUserModelId?: string | null;
        source?: string;
        iconPath?: string | null;
        installedAt?: string | null;
      }>;
      running?: string[];
    };

    const validSources = new Set<AppDiscoverySource>([
      'start_menu_user',
      'start_menu_common',
      'desktop_shortcut',
      'registry_uninstall',
      'app_paths',
      'start_apps',
      'windows_apps',
      'protocol_handler',
      'known_dir',
      'builtin',
    ]);

    const rawEntries: RawDiscoveredAppEntry[] = (parsed.entries ?? [])
      .filter((e) => typeof e.name === 'string' && e.name.trim().length > 0)
      .map((e) => ({
        name: String(e.name),
        executablePath: e.executablePath ?? null,
        appUserModelId: e.appUserModelId ?? null,
        source: validSources.has(e.source as AppDiscoverySource)
          ? (e.source as AppDiscoverySource)
          : 'known_dir',
        iconPath: e.iconPath ?? null,
        installedAt: e.installedAt ?? null,
      }));

    const running = Array.isArray(parsed.running) ? parsed.running.map(String) : [];
    const merged = mergeDiscoveredApplications(existingApps, rawEntries, running, nowIso);

    return {
      apps: merged.apps,
      status: {
        lastScannedAt: nowIso,
        totalDiscovered: merged.apps.length,
        verifiedCount: merged.verifiedCount,
        newlyDiscoveredCount: merged.newlyDiscoveredCount,
        unavailableCount: merged.unavailableCount,
        isScanning: false,
        lastError: null,
        sourcesChecked: DISCOVERY_SOURCES_LIST,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      apps: existingApps,
      status: {
        lastScannedAt: nowIso,
        totalDiscovered: existingApps.length,
        verifiedCount: existingApps.filter((a) => a.verifiedOnHost).length,
        newlyDiscoveredCount: existingApps.filter((a) => a.isNewlyDiscovered).length,
        unavailableCount: existingApps.filter((a) => a.available === false).length,
        isScanning: false,
        lastError: `Windows app scan encountered an error: ${message}`,
        sourcesChecked: DISCOVERY_SOURCES_LIST,
      },
    };
  }
}

export async function discoverInstalledWindowsApps(
  existingApps: InstalledAppRecord[],
): Promise<InstalledAppRecord[]> {
  const result = await discoverInstalledWindowsAppsDetailed(existingApps);
  return result.apps;
}
