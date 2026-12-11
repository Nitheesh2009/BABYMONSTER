import {
  getBrowserDisplayName,
  resolveWebsiteOrUrl,
} from '../../src/shared/applicationCommandResolver';
import type {
  BrowserCommandRequest,
  BrowserInstallationStatus,
  SupportedBrowserId,
} from '../../src/shared/types';
import {
  BROWSER_CDP_PORTS,
  buildUninstalledBrowserStatus,
  discoverInstalledBrowsers,
  type RawBrowserProbeResult,
} from './browserDiscovery';
import {
  ChromeAutomationService,
  ChromiumBrowserController,
  type BrowserExecutionResult,
  type ChromiumAdapterDeps,
} from './chromeAutomation';
import {
  OperaGxAutomationService,
  OperaStableAutomationService,
} from './operaAutomation';

export interface BrowserAutomationManagerDeps {
  adapterDeps?: ChromiumAdapterDeps;
  customDiscoveryProbe?: () => Promise<RawBrowserProbeResult[]>;
}

export class BrowserAutomationManager {
  private readonly controllers: Record<SupportedBrowserId, ChromiumBrowserController>;
  private readonly customDiscoveryProbe?: () => Promise<RawBrowserProbeResult[]>;
  private cachedStatuses: BrowserInstallationStatus[] | null = null;
  private lastRefreshedMs = 0;

  constructor(deps: BrowserAutomationManagerDeps = {}) {
    this.customDiscoveryProbe = deps.customDiscoveryProbe;
    this.controllers = {
      chrome: new ChromeAutomationService(deps.adapterDeps),
      opera: new OperaStableAutomationService(deps.adapterDeps),
      opera_gx: new OperaGxAutomationService(deps.adapterDeps),
      edge: new ChromiumBrowserController(
        {
          browser: 'edge',
          processName: 'msedge',
          cdpPort: BROWSER_CDP_PORTS.edge,
        },
        deps.adapterDeps,
      ),
    };
  }

  public async getBrowserStatuses(
    forceRefresh = false,
    signal?: AbortSignal,
  ): Promise<BrowserInstallationStatus[]> {
    const nowMs = Date.now();
    if (!forceRefresh && this.cachedStatuses && nowMs - this.lastRefreshedMs < 15_000) {
      return this.cachedStatuses;
    }

    const detected = await discoverInstalledBrowsers(this.customDiscoveryProbe);
    const enriched = await Promise.all(
      detected.map(async (entry) => {
        if (!entry.installed && !entry.isRunning) {
          return entry;
        }
        const listed = await this.controllers[entry.browser].listTabs(signal);
        return {
          ...entry,
          tabs: listed.tabs,
          cdpConnected: listed.cdpConnected,
          cdpPort: listed.cdpConnected ? BROWSER_CDP_PORTS[entry.browser] : null,
        };
      }),
    );

    this.cachedStatuses = enriched;
    this.lastRefreshedMs = Date.now();
    return enriched;
  }

  public async execute(
    request: BrowserCommandRequest,
    signal?: AbortSignal,
  ): Promise<BrowserExecutionResult> {
    const label = getBrowserDisplayName(request.browser);
    const controller = this.controllers[request.browser];

    // Validate all requested URLs / website names strictly BEFORE launching any browser
    const resolvedUrls: string[] = [];
    if (Array.isArray(request.urls) && request.urls.length > 0) {
      const rejections: string[] = [];
      for (const rawItem of request.urls) {
        const res = resolveWebsiteOrUrl(rawItem);
        if (res.valid) {
          resolvedUrls.push(res.url);
        } else {
          rejections.push(res.reason);
        }
      }
      if (rejections.length > 0) {
        return {
          success: false,
          verified: false,
          requiresWindowsHost: false,
          browser: request.browser,
          activeApp: label,
          message: rejections.join(' '),
        };
      }
    }

    if (request.operation === 'open_tabs' && resolvedUrls.length === 0) {
      return {
        success: false,
        verified: false,
        requiresWindowsHost: false,
        browser: request.browser,
        activeApp: label,
        message: `Provide at least one valid URL or well-known website name to open in ${label}.`,
      };
    }

    if (request.operation === 'search' && (!request.query || !request.query.trim())) {
      return {
        success: false,
        verified: false,
        requiresWindowsHost: false,
        browser: request.browser,
        activeApp: label,
        message: `Provide a search query to search in ${label}.`,
      };
    }

    const statuses = await this.getBrowserStatuses(true, signal);
    const browserStatus =
      statuses.find((s) => s.browser === request.browser) ??
      buildUninstalledBrowserStatus(request.browser);

    const result = await controller.executeCommand(request, resolvedUrls, browserStatus, signal);

    // Refresh cached browser status after mutating actions
    if (result.verified) {
      this.cachedStatuses = null;
    }

    return result;
  }
}
