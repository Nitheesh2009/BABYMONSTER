import {
  AlertTriangle,
  AppWindow,
  ExternalLink,
  Globe,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import type {
  AppDiscoverySource,
  AppDiscoveryStatus,
  AppSkill,
  BrowserCommandRequest,
  BrowserInstallationStatus,
  InstalledAppRecord,
  RuntimeEnvironment,
  SkillExecutionRecord,
  SupportedBrowserId,
  ThirdPartyAppAdapter,
} from '../shared/types';
import { SkillsView } from './SkillsView';

interface ApplicationsViewProps {
  apps: InstalledAppRecord[];
  browsers: BrowserInstallationStatus[];
  adapters: ThirdPartyAppAdapter[];
  skills: AppSkill[];
  skillRuns: SkillExecutionRecord[];
  appDiscovery: AppDiscoveryStatus;
  runtime: RuntimeEnvironment;
  isBusy: boolean;
  isRefreshingApps: boolean;
  isRefreshingBrowsers: boolean;
  onRescanApps: () => Promise<void>;
  onRefreshBrowsers: () => Promise<void>;
  onBrowserAction: (request: BrowserCommandRequest) => Promise<void>;
  onTogglePermission: (appId: string, allowed: boolean) => void;
  onLaunchApp: (appName: string) => void;
  onCreateSkill: (payload: {
    name: string;
    targetApp: string;
    driver: AppSkill['driver'];
    description: string;
    triggerExamples: string[];
  }) => Promise<void>;
  onUpdateSkill: (
    skillId: string,
    patch: Partial<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      enabled: boolean;
    }>,
  ) => Promise<void>;
  onImportSkills: (skills: unknown[]) => Promise<void>;
  onDeleteSkill: (skillId: string) => Promise<void>;
  onRunExample: (command: string) => void;
}

type AppsSubTab = 'installed' | 'browsers' | 'adapters' | 'skills';

const CATEGORIES = [
  'All',
  'AI Assistant',
  'Browser',
  'Communication',
  'Development',
  'Productivity',
  'System',
  'Media',
] as const;

const DISCOVERY_SOURCE_LABELS: Record<AppDiscoverySource, string> = {
  builtin: 'Core Profile',
  start_menu_user: 'Start Menu (User)',
  start_menu_common: 'Start Menu (System)',
  desktop_shortcut: 'Desktop Shortcut',
  registry_uninstall: 'Windows Registry',
  app_paths: 'App Paths Registry',
  start_apps: 'Windows Store / StartApps',
  windows_apps: 'WindowsApps Alias',
  protocol_handler: 'Protocol Handler',
  known_dir: 'Program Files',
};

function formatScanTime(iso: string | null): string {
  if (!iso) return 'Not scanned yet';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return 'Recently';
  }
}

function getAdapterSampleCommand(adapter: ThirdPartyAppAdapter): string {
  switch (adapter.id) {
    case 'adapter-chatgpt':
      return 'Open ChatGPT and ask it to explain Python loops';
    case 'adapter-gemini':
      return 'Open Google Gemini and ask it to compare async and threads in Python';
    case 'adapter-claude':
      return 'Open Claude and ask it to summarize clean architecture principles';
    case 'adapter-spotify':
      return 'Open Spotify and search for lo-fi coding beats';
    case 'adapter-discord':
      return 'Open Discord and draft a standup update in general';
    case 'adapter-telegram':
      return 'Open Telegram and search saved messages';
    case 'adapter-vscode':
      return 'Open VS Code, create folder PythonPractice and file hello.py';
    case 'adapter-android-studio':
      return 'Open Android Studio and inspect active project controls';
    case 'adapter-office':
      return 'Open Microsoft Word and start a meeting notes document';
    default:
      return `Open ${adapter.name}`;
  }
}

export function ApplicationsView({
  apps,
  browsers,
  adapters,
  skills,
  skillRuns,
  appDiscovery,
  runtime,
  isBusy,
  isRefreshingApps,
  isRefreshingBrowsers,
  onRescanApps,
  onRefreshBrowsers,
  onBrowserAction,
  onTogglePermission,
  onLaunchApp,
  onCreateSkill,
  onUpdateSkill,
  onImportSkills,
  onDeleteSkill,
  onRunExample,
}: ApplicationsViewProps) {
  const [subTab, setSubTab] = useState<AppsSubTab>('installed');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  const [recentOnly, setRecentOnly] = useState(false);
  const [runningOnly, setRunningOnly] = useState(false);
  const [recentLaunchedOnly, setRecentLaunchedOnly] = useState(false);
  const [query, setQuery] = useState('');

  // Multi-browser tab launcher state
  const [selectedBrowser, setSelectedBrowser] = useState<SupportedBrowserId>('chrome');
  const [tabUrlsInput, setTabUrlsInput] = useState('YouTube, GitHub, Google AI Studio');
  const [openInNewWindow, setOpenInNewWindow] = useState(false);
  const [browserActionFeedback, setBrowserActionFeedback] = useState<string | null>(null);

  const scanning = isRefreshingApps || appDiscovery.isScanning;
  const runningCount = useMemo(() => apps.filter((a) => a.isRunning).length, [apps]);
  const recentLaunchedCount = useMemo(
    () => apps.filter((a) => Boolean(a.lastLaunchedAt)).length,
    [apps],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = apps.filter((app) => {
      if (recentOnly && !app.isNewlyDiscovered) return false;
      if (runningOnly && !app.isRunning) return false;
      if (recentLaunchedOnly && !app.lastLaunchedAt) return false;
      if (category !== 'All' && app.category !== category) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.executablePath.toLowerCase().includes(q) ||
        app.aliases.some((alias) => alias.toLowerCase().includes(q)) ||
        (app.webFallbackUrl?.toLowerCase().includes(q) ?? false) ||
        (app.discoverySource ? DISCOVERY_SOURCE_LABELS[app.discoverySource].toLowerCase().includes(q) : false)
      );
    });

    if (recentLaunchedOnly) {
      return [...list].sort(
        (a, b) =>
          (b.lastLaunchedAt ? Date.parse(b.lastLaunchedAt) : 0) -
          (a.lastLaunchedAt ? Date.parse(a.lastLaunchedAt) : 0),
      );
    }
    return list;
  }, [apps, category, recentOnly, runningOnly, recentLaunchedOnly, query]);

  async function handleQuickOpenTabs(e: FormEvent) {
    e.preventDefault();
    const items = tabUrlsInput
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;

    setBrowserActionFeedback(null);
    try {
      await onBrowserAction({
        browser: selectedBrowser,
        operation: openInNewWindow ? 'new_window' : 'open_tabs',
        urls: items,
        reuseExistingWindow: !openInNewWindow,
        newWindow: openInNewWindow,
      });
      setBrowserActionFeedback(
        `Dispatched ${items.length} tab(s) to ${selectedBrowser.replace('_', ' ')} (${openInNewWindow ? 'new window' : 'existing window'}). Check Operator Activity Panel for verification.`,
      );
    } catch (err) {
      setBrowserActionFeedback(err instanceof Error ? err.message : 'Browser command failed.');
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 py-8 space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-xl">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
            Applications, Browsers &amp; Skills
          </h1>
          <p className="mt-1 text-sm text-[#9CA3AF]">
            Universal Windows application catalog, Chrome / Opera / Opera GX multi-tab automation,
            third-party app adapters, and reusable skills.
          </p>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2.5 self-start lg:w-auto lg:flex-nowrap lg:self-auto shrink-0">
          {subTab === 'installed' && (
            <button
              type="button"
              disabled={scanning}
              data-testid="refresh-apps-btn"
              onClick={() => void onRescanApps()}
              className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#0E0F13] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#060608] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
              {scanning ? 'Scanning...' : 'Refresh Apps'}
            </button>
          )}

          {subTab === 'browsers' && (
            <button
              type="button"
              disabled={isRefreshingBrowsers}
              data-testid="refresh-browsers-btn"
              onClick={() => void onRefreshBrowsers()}
              className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#0E0F13] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#060608] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingBrowsers ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {isRefreshingBrowsers ? 'Checking...' : 'Refresh Browsers'}
            </button>
          )}

          <div
            role="tablist"
            aria-label="Applications section tabs"
            className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0C0D10] p-1"
          >
            {(
              [
                ['installed', `Installed Apps (${apps.length})`],
                ['browsers', `Browsers (${browsers.length})`],
                ['adapters', `Adapters (${adapters.length})`],
                ['skills', `Skills (${skills.length})`],
              ] as const
            ).map(([id, label]) => {
              const active = subTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`apps-subtab-${id}`}
                  onClick={() => setSubTab(id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-[#060608]'
                      : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {subTab === 'installed' && (
        <div className="space-y-5">
          {/* Dynamic App Discovery Summary Strip */}
          <div
            data-testid="app-discovery-summary"
            className="grid grid-cols-2 gap-4 rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 px-5 py-4 sm:grid-cols-5"
          >
            <div>
              <div className="text-xs text-[#8E95A3]">Indexed Apps</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-white">
                {apps.length}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#8E95A3]">Verified on Host</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ADE80]">
                {appDiscovery.verifiedCount}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#8E95A3]">Running Now</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-white">
                {runningCount}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#8E95A3]">Recently Discovered</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-white">
                {appDiscovery.newlyDiscoveredCount}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#8E95A3]">Last Windows Scan</div>
              <div className="mt-1 font-mono text-xs text-[#D1D5DB]">
                {scanning ? 'Scanning now...' : formatScanTime(appDiscovery.lastScannedAt)}
              </div>
              {appDiscovery.unavailableCount > 0 && (
                <div className="mt-0.5 text-[11px] text-amber-300">
                  {appDiscovery.unavailableCount} unavailable / moved
                </div>
              )}
            </div>
          </div>

          {appDiscovery.lastError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>Discovery notice: {appDiscovery.lastError}</span>
            </div>
          )}

          <div className="flex flex-col gap-3 border-b border-white/[0.08] pb-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div
                role="tablist"
                aria-label="Application categories"
                className="flex flex-wrap items-center gap-1"
              >
                {CATEGORIES.map((cat) => {
                  const active = category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCategory(cat)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-white text-[#060608]'
                          : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-64 shrink-0">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7C8290]"
                  aria-hidden="true"
                />
                <label htmlFor="app-search" className="sr-only">
                  Search applications
                </label>
                <input
                  id="app-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by name, alias, path..."
                  className="w-full rounded-lg border border-white/[0.1] bg-[#0E0F13] py-2 pl-9 pr-3 text-xs text-white placeholder-[#7C8290]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={runningOnly}
                data-testid="filter-running-apps-btn"
                onClick={() => setRunningOnly((v) => !v)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  runningOnly
                    ? 'border-white bg-white text-[#060608]'
                    : 'border-white/15 text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                Running ({runningCount})
              </button>
              <button
                type="button"
                aria-pressed={recentLaunchedOnly}
                data-testid="filter-recently-launched-btn"
                onClick={() => setRecentLaunchedOnly((v) => !v)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  recentLaunchedOnly
                    ? 'border-white bg-white text-[#060608]'
                    : 'border-white/15 text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                Recently Launched ({recentLaunchedCount})
              </button>
              <button
                type="button"
                aria-pressed={recentOnly}
                data-testid="filter-recent-apps-btn"
                onClick={() => setRecentOnly((v) => !v)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  recentOnly
                    ? 'border-white bg-white text-[#060608]'
                    : 'border-white/15 text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                Recently Discovered ({appDiscovery.newlyDiscoveredCount})
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs font-medium text-[#8E95A3]">
                  <th className="px-4 py-3">Application</th>
                  <th className="px-4 py-3">Source &amp; Driver</th>
                  <th className="px-4 py-3">Executable / AppID / Web Fallback</th>
                  <th className="px-4 py-3 text-right">Launches</th>
                  <th className="px-4 py-3 text-center">Direct Auto-Launch</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filtered.map((app) => {
                  const isUnavailable = app.available === false;
                  const sourceLabel = app.discoverySource
                    ? DISCOVERY_SOURCE_LABELS[app.discoverySource]
                    : 'Core Profile';
                  return (
                    <tr
                      key={app.id}
                      className={`transition-colors hover:bg-white/[0.025] ${isUnavailable ? 'opacity-65' : ''}`}
                    >
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white">{app.name}</span>
                          {app.isRunning && (
                            <span className="font-mono text-[11px] font-medium text-[#4ADE80]">
                              Running
                            </span>
                          )}
                          {app.isNewlyDiscovered && (
                            <span className="font-mono text-[11px] font-medium text-[#D1D5DB]">
                              New
                            </span>
                          )}
                          {isUnavailable && (
                            <span className="font-mono text-[11px] text-amber-300">
                              Unavailable
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-[#8E95A3]">
                          {app.category}
                          <span className="mx-1.5 text-[#525866]" aria-hidden="true">
                            ·
                          </span>
                          {runtime === 'electron-windows'
                            ? app.verifiedOnHost
                              ? 'Verified on host'
                              : isUnavailable
                                ? 'Uninstalled / moved'
                                : 'Web / Not found locally'
                            : 'Windows 11 profile'}
                          {app.adapterId && (
                            <>
                              <span className="mx-1.5 text-[#525866]" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-[#C6CBD4]">Universal Adapter</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="text-xs text-[#D1D5DB]">{sourceLabel}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#7C8290]">
                          {app.automationDriver === 'playwright'
                            ? 'Browser / Profile'
                            : app.automationDriver === 'uia'
                              ? 'Windows UIA'
                              : 'UIA + Web'}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="max-w-[340px] truncate font-mono text-xs text-[#9CA3AF]">
                          {app.executablePath || app.appUserModelId || '—'}
                        </div>
                        {app.appUserModelId && app.executablePath && (
                          <div className="mt-0.5 max-w-[340px] truncate font-mono text-[11px] text-[#646A78]">
                            AppID: {app.appUserModelId}
                          </div>
                        )}
                        {app.webFallbackUrl && (
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#7C8290]">
                            <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate max-w-[310px]">{app.webFallbackUrl}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="font-mono text-xs tabular-nums text-[#C6CBD4]">
                          {app.launchCount}
                        </div>
                        {app.lastLaunchedAt && (
                          <div className="mt-0.5 font-mono text-[10px] text-[#7C8290]">
                            {formatScanTime(app.lastLaunchedAt)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={app.autoLaunchAllowed}
                          aria-label={`Allow direct auto-launch for ${app.name}`}
                          onClick={() => onTogglePermission(app.id, !app.autoLaunchAllowed)}
                          className={`inline-flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${
                            app.autoLaunchAllowed ? 'bg-white' : 'bg-white/15'
                          }`}
                        >
                          <span
                            className={`h-5 w-5 rounded-full transition-transform ${
                              app.autoLaunchAllowed
                                ? 'translate-x-5 bg-[#060608]'
                                : 'translate-x-0 bg-[#9CA3AF]'
                            }`}
                          />
                        </button>
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onLaunchApp(app.name)}
                          aria-label={`Launch ${app.name}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#060608] disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          {app.isRunning ? 'Focus' : 'Launch'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-sm text-[#8E95A3]">
                      {runningOnly
                        ? 'No running Windows applications detected in the current snapshot.'
                        : recentLaunchedOnly
                          ? 'No applications have been launched through BABYMONSTER yet.'
                          : recentOnly
                            ? 'No newly discovered applications since the last baseline scan. Click "Refresh Apps" after installing new Windows software.'
                            : 'No applications match your filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'browsers' && (
        <section aria-label="Browser Management & Multi-Tab Automation" className="space-y-5">
          {/* Multi-Tab Quick Launcher */}
          <form
            onSubmit={handleQuickOpenTabs}
            data-testid="browser-quick-launcher"
            className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4"
          >
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Multi-Browser Tab Launcher (Profile-Preserving)
                </h2>
                <p className="mt-0.5 text-xs text-[#9CA3AF]">
                  Open multiple URLs or well-known websites as separate tabs in Google Chrome,
                  Opera, Opera GX, or Edge while preserving your signed-in browser profiles.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[#D1D5DB] whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  checked={openInNewWindow}
                  onChange={(e) => setOpenInNewWindow(e.target.checked)}
                  className="h-3.5 w-3.5 accent-white"
                />
                Open in new window
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-3">
                <label htmlFor="browser-select" className="block text-[11px] text-[#8E95A3] mb-1">
                  Target Browser
                </label>
                <select
                  id="browser-select"
                  value={selectedBrowser}
                  onChange={(e) => setSelectedBrowser(e.target.value as SupportedBrowserId)}
                  className="w-full rounded-md border border-white/[0.12] bg-[#08090C] px-3 py-2 text-xs text-white"
                >
                  <option value="chrome">Google Chrome</option>
                  <option value="opera">Opera</option>
                  <option value="opera_gx">Opera GX</option>
                  <option value="edge">Microsoft Edge</option>
                </select>
              </div>

              <div className="md:col-span-6">
                <label htmlFor="browser-urls-input" className="block text-[11px] text-[#8E95A3] mb-1">
                  URLs or Well-Known Sites (comma-separated for separate tabs)
                </label>
                <input
                  id="browser-urls-input"
                  type="text"
                  value={tabUrlsInput}
                  onChange={(e) => setTabUrlsInput(e.target.value)}
                  placeholder="YouTube, GitHub, Google AI Studio, https://docs.python.org"
                  className="w-full rounded-md border border-white/[0.12] bg-[#08090C] px-3 py-2 text-xs text-white placeholder-[#646A78]"
                />
              </div>

              <div className="md:col-span-3 flex items-end gap-2">
                <button
                  type="submit"
                  disabled={isBusy || !tabUrlsInput.trim()}
                  data-testid="browser-open-tabs-btn"
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-white px-3.5 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Open Tabs
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.06] pt-3 text-xs">
              <span className="text-[#7C8290]">Workflow presets:</span>
              <button
                type="button"
                onClick={() =>
                  onRunExample(
                    'Open VS Code, Chrome and Android Studio. In Chrome open GitHub, Google AI Studio and Stack Overflow in separate tabs.',
                  )
                }
                className="text-left text-[#D1D5DB] underline-offset-4 hover:text-white hover:underline"
              >
                Dev Stack + Chrome 3 Tabs
              </button>
              <span className="hidden text-[#525866] sm:inline" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() =>
                  onRunExample('Open Opera with YouTube and ChatGPT, then open Spotify.')
                }
                className="text-left text-[#D1D5DB] underline-offset-4 hover:text-white hover:underline"
              >
                Opera 2 Tabs + Spotify Desktop
              </button>
              <span className="hidden text-[#525866] sm:inline" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() =>
                  onRunExample('Open a new Chrome window with Gmail and Google Calendar.')
                }
                className="text-left text-[#D1D5DB] underline-offset-4 hover:text-white hover:underline"
              >
                New Chrome Window
              </button>
            </div>

            {browserActionFeedback && (
              <p className="text-xs text-[#D1D5DB]" role="status">
                {browserActionFeedback}
              </p>
            )}
          </form>

          {/* Detected Browsers Grid */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2" data-testid="browsers-grid">
            {browsers.map((b) => (
              <article
                key={b.browser}
                data-testid={`browser-card-${b.browser}`}
                className="flex flex-col justify-between rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-semibold text-white">
                        {b.displayName}
                      </h3>
                      <div className="mt-0.5 text-xs text-[#8E95A3]">
                        <span className={b.installed ? 'text-[#4ADE80]' : 'text-[#9CA3AF]'}>
                          {b.installed ? 'Installed' : runtime === 'electron-windows' ? 'Not Installed' : 'Windows 11 Scan Pending'}
                        </span>
                        <span className="mx-1.5 text-[#525866]" aria-hidden="true">·</span>
                        <span className={b.isRunning ? 'text-white' : 'text-[#8E95A3]'}>
                          {b.isRunning
                            ? `Running (${b.windowCount} ${b.windowCount === 1 ? 'window' : 'windows'})`
                            : 'Not running'}
                        </span>
                        {b.cdpConnected && b.cdpPort && (
                          <>
                            <span className="mx-1.5 text-[#525866]" aria-hidden="true">·</span>
                            <span className="font-mono text-[#4ADE80]">CDP :{b.cdpPort}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <Globe className="h-4 w-4 text-[#7C8290] shrink-0" aria-hidden="true" />
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="truncate">
                      <span className="text-[#646A78]">Executable: </span>
                      <span className="font-mono text-[11px] text-[#C6CBD4]">
                        {b.executablePath || 'Not detected on current host'}
                      </span>
                    </div>
                    <div className="truncate">
                      <span className="text-[#646A78]">User Profile: </span>
                      <span className="font-mono text-[11px] text-[#9CA3AF]">
                        {b.profilePath
                          ? `${b.profilePath}${b.profileDetected ? ' (preserved)' : ''}`
                          : 'Preserves default browser profile'}
                      </span>
                    </div>
                    {b.discoverySource && (
                      <div>
                        <span className="text-[#646A78]">Discovered via: </span>
                        <span className="text-[#9CA3AF]">{b.discoverySource}</span>
                      </div>
                    )}
                    {b.note && <p className="pt-1 text-[#8E95A3] leading-relaxed">{b.note}</p>}
                  </div>

                  {/* Open Tabs Overview */}
                  <div className="border-t border-white/[0.06] pt-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#D1D5DB]">Open Tabs Overview</span>
                      <span className="font-mono text-[11px] tabular-nums text-[#8E95A3]">
                        {b.tabs.length} {b.tabs.length === 1 ? 'tab' : 'tabs'}
                      </span>
                    </div>

                    {b.tabs.length > 0 ? (
                      <ul className="max-h-40 overflow-y-auto divide-y divide-white/[0.05] rounded border border-white/[0.06] bg-[#08090C]">
                        {b.tabs.slice(0, 8).map((tab) => (
                          <li
                            key={tab.id}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-[#E4E7EC]">
                                {tab.active && (
                                  <span className="mr-1.5 font-mono text-[10px] text-[#4ADE80]">
                                    ACTIVE
                                  </span>
                                )}
                                {tab.title}
                              </div>
                              {tab.url && (
                                <div className="truncate font-mono text-[10px] text-[#7C8290]">
                                  {tab.url}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void onBrowserAction({
                                    browser: b.browser,
                                    operation: 'switch_tab',
                                    tabQuery: tab.title,
                                  })
                                }
                                title={`Switch to ${tab.title}`}
                                className="rounded border border-white/15 px-2 py-0.5 text-[11px] text-[#D1D5DB] hover:bg-white hover:text-[#060608] disabled:opacity-40"
                              >
                                Focus
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void onBrowserAction({
                                    browser: b.browser,
                                    operation: 'close_tab',
                                    tabQuery: tab.title,
                                  })
                                }
                                aria-label={`Close tab ${tab.title}`}
                                className="rounded border border-white/15 p-1 text-[#9CA3AF] hover:border-red-400/50 hover:text-red-300 disabled:opacity-40"
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[11px] text-[#7C8290]">
                        {runtime === 'electron-windows'
                          ? b.isRunning
                            ? 'No accessible tab items reported yet. Click "List Tabs" or refresh.'
                            : 'Browser is not currently running.'
                          : 'Open tab inspection via CDP / Windows UI Automation runs on local Windows 11 Electron.'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void onBrowserAction({
                        browser: b.browser,
                        operation: 'open',
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-40 whitespace-nowrap"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    Open
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void onBrowserAction({
                        browser: b.browser,
                        operation: 'new_window',
                        newWindow: true,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.08] hover:text-white disabled:opacity-40 whitespace-nowrap"
                  >
                    <AppWindow className="h-3 w-3" aria-hidden="true" />
                    New Window
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void onBrowserAction({
                        browser: b.browser,
                        operation: 'list_tabs',
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.08] hover:text-white disabled:opacity-40 whitespace-nowrap"
                  >
                    List Tabs
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {subTab === 'adapters' && (
        <section aria-label="Universal Third-Party Application Adapters" className="space-y-4">
          <p className="text-xs leading-relaxed text-[#9CA3AF]">
            Each adapter dynamically inspects accessible Windows UI Automation controls first (or
            opens the verified web app while preserving browser sessions) rather than assuming fixed
            screen layouts. Authentication screens, CAPTCHAs, and site restrictions are always
            respected and never bypassed.
          </p>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {adapters.map((adapter) => {
              const sampleCmd = getAdapterSampleCommand(adapter);
              return (
                <article
                  key={adapter.id}
                  data-testid={`adapter-card-${adapter.id}`}
                  className="flex flex-col justify-between rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h2 className="font-display text-base font-semibold text-white">
                          {adapter.name}
                        </h2>
                        <div className="mt-0.5 text-xs text-[#8E95A3]">
                          {adapter.category}
                          <span className="mx-1.5 text-[#525866]" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono text-[#D1D5DB]">{adapter.preferredMode}</span>
                        </div>
                      </div>
                      <Layers className="h-4 w-4 text-[#7C8290] shrink-0" aria-hidden="true" />
                    </div>

                    <div className="text-xs text-[#9CA3AF] space-y-1">
                      <div>
                        <span className="text-[#646A78]">Supported actions: </span>
                        <span className="font-mono text-[11px] text-[#C6CBD4]">
                          {adapter.supportedActions.join(', ')}
                        </span>
                      </div>
                      {adapter.webUrl && (
                        <div className="truncate">
                          <span className="text-[#646A78]">Web fallback: </span>
                          <span className="font-mono text-[11px] text-[#9CA3AF]">
                            {adapter.webUrl}
                          </span>
                        </div>
                      )}
                      {adapter.uiaInputHints.length > 0 && (
                        <div className="truncate">
                          <span className="text-[#646A78]">Dynamic UIA cues: </span>
                          <span className="font-mono text-[11px] text-[#9CA3AF]">
                            {adapter.uiaInputHints.slice(0, 3).join(', ')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-start gap-2 border-t border-white/[0.06] pt-2.5 text-xs text-[#8E95A3]">
                      <ShieldCheck
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <span className="leading-relaxed">{adapter.authSafetyPolicy}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
                    <span className="truncate text-xs text-[#9CA3AF]">&ldquo;{sampleCmd}&rdquo;</span>
                    <button
                      type="button"
                      onClick={() => onRunExample(sampleCmd)}
                      className="text-xs font-medium text-white underline-offset-4 hover:underline whitespace-nowrap shrink-0"
                    >
                      Test in Operator
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {subTab === 'skills' && (
        <SkillsView
          skills={skills}
          skillRuns={skillRuns}
          embedded
          onCreateSkill={onCreateSkill}
          onUpdateSkill={onUpdateSkill}
          onImportSkills={onImportSkills}
          onDeleteSkill={onDeleteSkill}
          onRunExample={onRunExample}
        />
      )}
    </div>
  );
}
