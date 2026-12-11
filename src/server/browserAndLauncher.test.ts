import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BrowserAutomationManager } from '../../electron/services/browserAutomationManager';
import { buildChromiumLaunchArgs } from '../../electron/services/chromeAutomation';
import { WindowsAppLauncher } from '../../electron/services/windowsAppLauncher';
import { DEFAULT_WINDOWS_APPS } from '../shared/defaultData';
import type { InstalledAppRecord } from '../shared/types';
import { BabymonsterAgentEngine } from './agentEngine';
import { WorkspaceFileService } from './fileService';
import { BabymonsterMemoryDb } from './memoryDb';

test('Scenarios 5, 6, 7, 8, 9, 10, 13, 15: Chrome & Opera multi-tab, window modes, tab switch/find, independent profiles, and not-installed handling', async () => {
  const executedScripts: string[] = [];
  const cdpRequests: string[] = [];

  const manager = new BrowserAutomationManager({
    customDiscoveryProbe: async () => [
      {
        browser: 'chrome',
        installed: true,
        executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        profilePath: 'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data',
        profileDetected: true,
        isRunning: true,
        windowCount: 1,
        discoverySource: 'Windows Registry (App Paths)',
      },
      {
        browser: 'opera',
        installed: true,
        executablePath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Opera\\opera.exe',
        profilePath: 'C:\\Users\\Alice\\AppData\\Roaming\\Opera Software\\Opera Stable',
        profileDetected: true,
        isRunning: false,
        windowCount: 0,
        discoverySource: 'Standard Install Directory',
      },
      {
        browser: 'opera_gx',
        installed: false,
        executablePath: null,
        profilePath: null,
        profileDetected: false,
        isRunning: false,
        windowCount: 0,
        discoverySource: null,
      },
      {
        browser: 'edge',
        installed: true,
        executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        profilePath: 'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Edge\\User Data',
        profileDetected: true,
        isRunning: false,
        windowCount: 0,
        discoverySource: 'Windows Registry (App Paths)',
      },
    ],
    adapterDeps: {
      platform: 'win32',
      fetchJson: async (url) => {
        cdpRequests.push(url);
        if (url === 'http://127.0.0.1:9222/json') {
          return [
            { id: 'tab-yt', type: 'page', title: 'YouTube', url: 'https://www.youtube.com/' },
            { id: 'tab-gh', type: 'page', title: 'GitHub Dashboard', url: 'https://github.com/' },
          ];
        }
        if (url.startsWith('http://127.0.0.1:9222/json/activate/')) {
          return { ok: true };
        }
        throw new Error('CDP port closed');
      },
      runPowerShell: async (script) => {
        executedScripts.push(script);
        return JSON.stringify({ launched: true, running: true, windowCount: 1 });
      },
    },
  });

  // Check independent Chrome & Opera profile paths discovered
  const statuses = await manager.getBrowserStatuses(true);
  const chrome = statuses.find((b) => b.browser === 'chrome')!;
  const opera = statuses.find((b) => b.browser === 'opera')!;
  const operaGx = statuses.find((b) => b.browser === 'opera_gx')!;
  assert.equal(chrome.installed, true);
  assert.equal(opera.installed, true);
  assert.equal(operaGx.installed, false);
  assert.notEqual(chrome.profilePath, opera.profilePath);
  assert.equal(chrome.tabs.length, 2);

  // Scenario 5 & 7: Chrome multi-URL separate tabs reusing existing window & preserving user profile
  const chromeTabsRes = await manager.execute({
    browser: 'chrome',
    operation: 'open_tabs',
    urls: ['YouTube', 'GitHub', 'Google AI Studio'],
    reuseExistingWindow: true,
  });
  assert.equal(chromeTabsRes.verified, true);
  assert.deepEqual(chromeTabsRes.openedUrls, [
    'https://www.youtube.com',
    'https://github.com',
    'https://aistudio.google.com',
  ]);
  assert.doesNotMatch(chromeTabsRes.windowsCommandPreview ?? '', /--new-window/);
  assert.doesNotMatch(chromeTabsRes.windowsCommandPreview ?? '', /--user-data-dir/);

  // Scenario 6: Opera multi-URL separate tabs preserving Opera Stable profile
  const operaTabsRes = await manager.execute({
    browser: 'opera',
    operation: 'open_tabs',
    urls: ['YouTube', 'ChatGPT'],
    reuseExistingWindow: true,
  });
  assert.equal(operaTabsRes.verified, true);
  assert.deepEqual(operaTabsRes.openedUrls, ['https://www.youtube.com', 'https://chatgpt.com']);
  assert.match(operaTabsRes.windowsCommandPreview ?? '', /Programs\\Opera\\opera\.exe/);

  // Scenario 8: Opening a new browser window passes --new-window
  const newWinArgs = buildChromiumLaunchArgs({
    urls: ['https://mail.google.com'],
    newWindow: true,
  });
  assert.deepEqual(newWinArgs, ['--new-window', 'https://mail.google.com']);

  const newWinRes = await manager.execute({
    browser: 'chrome',
    operation: 'new_window',
    urls: ['Gmail'],
    newWindow: true,
  });
  assert.equal(newWinRes.verified, true);
  assert.match(newWinRes.windowsCommandPreview ?? '', /--new-window/);

  // Scenario 9 & 10: Find and switch between Chrome tabs
  const findRes = await manager.execute({
    browser: 'chrome',
    operation: 'find_tab',
    tabQuery: 'GitHub',
  });
  assert.equal(findRes.verified, true);
  assert.equal(findRes.matchedTab?.id, 'tab-gh');

  const switchRes = await manager.execute({
    browser: 'chrome',
    operation: 'switch_tab',
    tabQuery: 'YouTube',
  });
  assert.equal(switchRes.verified, true);
  assert.ok(cdpRequests.includes('http://127.0.0.1:9222/json/activate/tab-yt'));

  // Scenario 12: Reject invalid / unsafe URL cleanly without launching browser
  const scriptCountBefore = executedScripts.length;
  const badUrlRes = await manager.execute({
    browser: 'chrome',
    operation: 'open_tabs',
    urls: ['javascript:alert(1)'],
  });
  assert.equal(badUrlRes.verified, false);
  assert.match(badUrlRes.message, /Blocked unsafe protocol/i);
  assert.equal(executedScripts.length, scriptCountBefore);

  // Scenario 13: Browser not installed (Opera GX) reports honest failure
  const gxRes = await manager.execute({
    browser: 'opera_gx',
    operation: 'open_tabs',
    urls: ['YouTube'],
  });
  assert.equal(gxRes.verified, false);
  assert.equal(gxRes.browserNotInstalled, true);
  assert.match(gxRes.message, /Opera GX is not installed/i);
});

test('Scenarios 11, 14, 15: WindowsAppLauncher handles already-running apps, unavailable apps, custom paths, and post-launch verification', async () => {
  const focusedApps: string[] = [];
  const launchedPaths: string[] = [];

  const launcher = new WindowsAppLauncher({
    platform: 'win32',
    isProcessRunning: async (app) => app.id === 'app-spotify',
    focusRunningApp: async (name) => {
      focusedApps.push(name);
      return {
        success: true,
        verified: true,
        activeApp: name,
        message: `Focused ${name}`,
      };
    },
    launchRawApp: async (app) => {
      launchedPaths.push(app.executablePath);
      return {
        success: true,
        verified: true,
        activeApp: app.name,
        message: `Launched ${app.name}`,
      };
    },
  });

  const spotify = DEFAULT_WINDOWS_APPS.find((a) => a.id === 'app-spotify')!;
  const customApp: InstalledAppRecord = {
    id: 'app-custom-dir',
    name: 'Custom Studio App',
    aliases: ['custom studio'],
    category: 'Development',
    executablePath: 'D:\\Custom Programs\\Studio Pro 2026\\studio.exe',
    automationDriver: 'uia',
    autoLaunchAllowed: true,
    launchCount: 0,
    lastLaunchedAt: null,
    isRunning: false,
    verifiedOnHost: true,
    available: true,
  };
  const removedApp: InstalledAppRecord = {
    ...customApp,
    id: 'app-removed',
    name: 'Removed App',
    available: false,
  };

  // Scenario 14: Already-running app focuses existing window cleanly
  const runningRes = await launcher.launchSingleApp(spotify, { focusIfRunning: true });
  assert.equal(runningRes.verified, true);
  assert.equal(runningRes.alreadyRunning, true);
  assert.equal(runningRes.launchMethod, 'focus_existing');
  assert.deepEqual(focusedApps, ['Spotify']);

  // Scenario 2 & 15: Custom directory app with spaces launches & verifies
  const customRes = await launcher.launchSingleApp(customApp);
  assert.equal(customRes.verified, true);
  assert.equal(customRes.launchMethod, 'executable');
  assert.deepEqual(launchedPaths, ['D:\\Custom Programs\\Studio Pro 2026\\studio.exe']);

  // Scenario 11: Unavailable app fails honestly
  const unavailRes = await launcher.launchSingleApp(removedApp);
  assert.equal(unavailRes.verified, false);
  assert.match(unavailRes.message, /unavailable or uninstalled/i);

  // Batch multi-app launch reports combined verification cleanly
  const batch = await launcher.launchMultipleApps([spotify, customApp]);
  assert.equal(batch.allSucceeded, true);
  assert.equal(batch.results.length, 2);
  assert.match(batch.summary, /Spotify \(already running, focused\)/);
  assert.match(batch.summary, /Custom Studio App/);
});

test('AgentEngine integration: executeDirectBrowserAction validates URLs, updates SQLite tasks, and exposes browsers in snapshot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-browser-test-'));
  const memoryDb = new BabymonsterMemoryDb(path.join(tmpDir, 'test.db'));
  const fileService = new WorkspaceFileService(path.join(tmpDir, 'workspace'));

  const engine = new BabymonsterAgentEngine({
    runtime: 'hosted-workspace',
    memoryDb,
    fileService,
    disableBackgroundTimer: true,
  });

  try {
    const snapshot = await engine.getSnapshot();
    assert.equal(snapshot.browsers.length, 4);
    assert.deepEqual(
      snapshot.browsers.map((b) => b.browser),
      ['chrome', 'opera', 'opera_gx', 'edge'],
    );

    // Unsafe URL rejected directly through engine
    const badTask = await engine.executeDirectBrowserAction({
      browser: 'chrome',
      operation: 'open_tabs',
      urls: ['javascript:alert(1)'],
    });
    assert.equal(badTask.status, 'failed');
    assert.match(badTask.summary, /Blocked unsafe protocol/i);

    // Valid multi-tab Opera action on Linux returns honest requires_windows_host status
    const operaTask = await engine.executeDirectBrowserAction({
      browser: 'opera',
      operation: 'open_tabs',
      urls: ['YouTube', 'ChatGPT'],
      reuseExistingWindow: true,
    });
    assert.equal(operaTask.status, 'partial_host_required');
    assert.equal(operaTask.steps[0].status, 'requires_windows_host');
    assert.match(operaTask.steps[0].verification, /Opera/);
    assert.match(operaTask.steps[0].verification, /https:\/\/www\.youtube\.com/);
    assert.match(operaTask.steps[0].verification, /https:\/\/chatgpt\.com/);
  } finally {
    engine.shutdown();
    memoryDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
