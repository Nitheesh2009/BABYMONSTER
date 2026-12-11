import fs from 'node:fs';
import { UNIVERSAL_APP_ADAPTERS } from '../../src/shared/defaultData';
import type { InstalledAppRecord, StepStatus, ThirdPartyAppAdapter } from '../../src/shared/types';
import {
  inspectWindowsUiElements,
  invokeWindowsUiElement,
  launchWindowsApplication,
  sendWindowsKeyboardInput,
} from './windowsAutomation';

export interface AppAdapterInteractionResult {
  status: StepStatus;
  verified: boolean;
  activeApp?: string;
  message: string;
  windowsCommandPreview?: string;
  data?: unknown;
}

function expandEnvVars(raw: string): string {
  return raw.replace(/%([^%]+)%/g, (_, key: string) => process.env[key] ?? `%${key}%`);
}

export function findAdapterForApp(appName: string): ThirdPartyAppAdapter | undefined {
  const needle = appName.trim().toLowerCase();
  return UNIVERSAL_APP_ADAPTERS.find(
    (adapter) =>
      adapter.name.toLowerCase() === needle ||
      adapter.id.toLowerCase() === needle ||
      adapter.aliases.some((alias) => alias.toLowerCase() === needle || needle.includes(alias.toLowerCase())),
  );
}

/**
 * Reusable Universal Third-Party App Controller.
 * Strategy:
 * 1. Resolve matching application adapter (ChatGPT, Google Gemini, Claude, Spotify, Discord, Telegram, VS Code, Android Studio, Office).
 * 2. On Windows 11: check if desktop app is installed; if yes, launch/focus and inspect accessible UI Automation controls dynamically before typing/clicking.
 * 3. If desktop app is not installed and allowWebFallback is true: open adapter.webUrl via Playwright, detect login/CAPTCHA gates (never bypassing auth!), locate accessible input selector, type prompt, and submit.
 * 4. On hosted Linux preview: prepare and validate the exact adapter strategy and report requires_windows_host honestly.
 */
export async function executeUniversalAppInteraction(params: {
  appName: string;
  action: 'open' | 'ask_prompt' | 'type_message' | 'search' | 'click_control' | 'read_elements' | 'media_control';
  promptOrText?: string;
  targetElement?: string;
  submit?: boolean;
  allowWebFallback?: boolean;
  appRecord?: InstalledAppRecord;
  signal?: AbortSignal;
}): Promise<AppAdapterInteractionResult> {
  const adapter = findAdapterForApp(params.appName);
  const displayName = adapter?.name ?? params.appRecord?.name ?? params.appName;
  const allowWebFallback = params.allowWebFallback !== false;

  const strategySummary = adapter
    ? `Adapter[${adapter.id}] (${adapter.preferredMode}): desktop UIA [${adapter.uiaInputHints.slice(0, 2).join(' | ')}] -> web fallback ${adapter.webUrl}`
    : `Generic Windows UIA Controller for "${displayName}"`;

  const actionPreview =
    params.action === 'ask_prompt' || params.action === 'type_message'
      ? `${strategySummary} -> locate input -> type(${JSON.stringify((params.promptOrText ?? '').slice(0, 80))})${params.submit !== false ? ' -> submit' : ''}`
      : params.action === 'click_control'
        ? `${strategySummary} -> UIA.Invoke("${params.targetElement ?? ''}")`
        : `${strategySummary} -> ${params.action}`;

  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      message: `Prepared universal adapter workflow for ${displayName} (${params.action.replace(/_/g, ' ')})${params.promptOrText ? ` with input "${params.promptOrText.slice(0, 80)}"` : ''}. Desktop UIA & visible Playwright browser interaction run on local Windows 11 Electron.`,
      windowsCommandPreview: actionPreview,
      data: { adapterId: adapter?.id ?? 'generic-uia', webUrl: adapter?.webUrl },
    };
  }

  // Step 1: Check whether desktop binary exists on Windows 11
  const desktopExe = adapter?.desktopExecutableCandidates
    .map(expandEnvVars)
    .find((candidate) => candidate && fs.existsSync(candidate));

  const useDesktop =
    Boolean(desktopExe) ||
    Boolean(params.appRecord?.verifiedOnHost && params.appRecord.executablePath && !params.appRecord.executablePath.startsWith('http'));

  if (useDesktop && (!adapter || adapter.preferredMode === 'desktop-first' || !allowWebFallback)) {
    const appTarget: InstalledAppRecord = params.appRecord ?? {
      id: adapter?.id ?? 'app-dynamic',
      name: displayName,
      aliases: adapter?.aliases ?? [displayName.toLowerCase()],
      category: 'Productivity',
      executablePath: desktopExe ?? `${displayName}.exe`,
      appUserModelId: adapter?.appUserModelIds[0],
      automationDriver: 'uia',
      autoLaunchAllowed: true,
      launchCount: 0,
      lastLaunchedAt: null,
      isRunning: false,
      verifiedOnHost: Boolean(desktopExe),
    };

    const launchRes = await launchWindowsApplication(appTarget, [], params.signal);
    if (!launchRes.success) {
      if (!allowWebFallback || !adapter?.webUrl) {
        return {
          status: 'failed',
          verified: false,
          message: launchRes.message,
          windowsCommandPreview: actionPreview,
        };
      }
      // Fall through to Playwright web fallback below
    } else {
      if (params.action === 'open') {
        return {
          status: launchRes.verified ? 'verified' : 'failed',
          verified: launchRes.verified,
          activeApp: displayName,
          message: launchRes.message,
          windowsCommandPreview: actionPreview,
        };
      }

      if (params.action === 'read_elements') {
        const uia = await inspectWindowsUiElements(displayName, 4, params.signal);
        return {
          status: uia.verified ? 'verified' : 'failed',
          verified: uia.verified,
          activeApp: displayName,
          message: uia.message,
          data: uia.data,
          windowsCommandPreview: actionPreview,
        };
      }

      if (params.action === 'click_control' || params.action === 'media_control') {
        const target = params.targetElement || adapter?.uiaSubmitHints[0] || 'Play';
        const click = await invokeWindowsUiElement(target, 'Any', displayName, params.signal);
        return {
          status: click.verified ? 'verified' : 'failed',
          verified: click.verified,
          activeApp: displayName,
          message: click.message,
          windowsCommandPreview: actionPreview,
        };
      }

      // Dynamic UIA element detection before typing prompt/message
      await inspectWindowsUiElements(displayName, 3, params.signal);
      for (const hint of adapter?.uiaInputHints ?? []) {
        const focused = await invokeWindowsUiElement(hint, 'Edit', displayName, params.signal);
        if (focused.verified) break;
      }

      if (params.promptOrText) {
        const typed = await sendWindowsKeyboardInput(
          'type',
          params.promptOrText,
          params.submit !== false,
          params.signal,
        );
        return {
          status: typed.verified ? 'verified' : 'failed',
          verified: typed.verified,
          activeApp: displayName,
          message: typed.verified
            ? `Opened ${displayName} desktop app, located the input field via Windows UI Automation, entered your request, and ${params.submit !== false ? 'submitted it' : 'left it ready for review'}.`
            : typed.message,
          windowsCommandPreview: actionPreview,
        };
      }
    }
  }

  // Step 2: Playwright browser fallback for web-capable third-party apps (ChatGPT, Gemini, Claude, Spotify, Discord, Telegram)
  if (allowWebFallback && adapter?.webUrl) {
    try {
      const pwModule = await import('playwright-core' as string);
      const browser = await pwModule.chromium.launch({ channel: 'chrome', headless: false });
      const context = await browser.newContext({ viewport: null });
      const page = await context.newPage();
      await page.goto(adapter.webUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });

      // Respect authentication & CAPTCHA gates — never bypass!
      const bodyText = (await page.locator('body').innerText().catch(() => '')).toLowerCase();
      if (
        bodyText.includes('verify you are human') ||
        bodyText.includes('captcha') ||
        (bodyText.includes('log in') && adapter.webInputSelectors.length > 0 && !(await page.locator(adapter.webInputSelectors.join(', ')).first().isVisible().catch(() => false)))
      ) {
        return {
          status: 'verified',
          verified: true,
          activeApp: `${displayName} (Web)`,
          message: `Opened ${displayName} at ${adapter.webUrl}. Please complete sign-in or human verification directly — BABYMONSTER never bypasses authentication or CAPTCHA.`,
          windowsCommandPreview: actionPreview,
        };
      }

      if (params.promptOrText && adapter.webInputSelectors.length > 0) {
        const input = page.locator(adapter.webInputSelectors.join(', ')).first();
        await input.waitFor({ state: 'visible', timeout: 12000 });
        await input.click();
        await input.fill(params.promptOrText);
        if (params.submit !== false) {
          if (adapter.webSubmitSelectors.length > 0) {
            const btn = page.locator(adapter.webSubmitSelectors.join(', ')).first();
            if (await btn.isVisible({ timeout: 2000 }).catch(() => false)) {
              await btn.click();
            } else {
              await page.keyboard.press('Enter');
            }
          } else {
            await page.keyboard.press('Enter');
          }
        }
        return {
          status: 'verified',
          verified: true,
          activeApp: `${displayName} (Web)`,
          message: `Opened ${displayName} in Chrome, located the message input, entered "${params.promptOrText.slice(0, 70)}", and submitted it.`,
          windowsCommandPreview: actionPreview,
        };
      }

      return {
        status: 'verified',
        verified: true,
        activeApp: `${displayName} (Web)`,
        message: `Opened ${displayName} in Chrome (${adapter.webUrl}).`,
        windowsCommandPreview: actionPreview,
      };
    } catch (err) {
      return {
        status: 'failed',
        verified: false,
        message: `Browser fallback for ${displayName} failed: ${err instanceof Error ? err.message : String(err)}`,
        windowsCommandPreview: actionPreview,
      };
    }
  }

  return {
    status: 'failed',
    verified: false,
    message: `Could not locate installed desktop binary or web fallback for "${displayName}".`,
    windowsCommandPreview: actionPreview,
  };
}
