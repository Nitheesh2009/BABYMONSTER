import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBrowserSearchUrl,
  matchBrowserTab,
  parseBrowserIdentifier,
  resolveAppGroupSelection,
  resolveWebsiteOrUrl,
} from './applicationCommandResolver';
import { mergeDiscoveredApplications } from './appDiscoveryUtils';
import { DEFAULT_PERMISSION_SETTINGS, DEFAULT_WINDOWS_APPS } from './defaultData';
import { evaluateActionPolicy } from './policy';
import { validateToolCall } from './toolSchemas';
import type { BrowserTabInfo, InstalledAppRecord } from './types';

test('Scenario 1 & 2 & 3: resolves Start Menu, custom directory paths with spaces, and newly discovered apps', () => {
  const merged = mergeDiscoveredApplications(
    DEFAULT_WINDOWS_APPS,
    [
      {
        name: 'Obsidian',
        executablePath: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Obsidian.lnk',
        source: 'start_menu_user',
      },
      {
        name: 'My Custom Tool',
        executablePath: 'D:\\Custom Apps (x64)\\My Tool & Suite\\mytool.exe',
        source: 'desktop_shortcut',
      },
      {
        name: 'Cursor IDE',
        executablePath: 'D:\\Tools\\Cursor IDE\\Cursor.exe',
        source: 'registry_uninstall',
      },
    ],
    ['Cursor'],
    '2026-12-10T01:00:00.000Z',
  );

  // Note: path containing '&' shell metacharacter must be rejected for safety
  assert.equal(merged.apps.some((a) => a.name === 'My Custom Tool'), false);

  // Valid custom directory with spaces and parentheses must succeed
  const mergedSafe = mergeDiscoveredApplications(
    DEFAULT_WINDOWS_APPS,
    [
      {
        name: 'Obsidian',
        executablePath: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Obsidian.lnk',
        source: 'start_menu_user',
      },
      {
        name: 'My Custom Tool',
        executablePath: 'D:\\Custom Apps (x64)\\My Tool Suite\\mytool.exe',
        source: 'desktop_shortcut',
      },
      {
        name: 'Blender 4.3',
        executablePath: 'E:\\3D Studio\\Blender Foundation\\Blender 4.3\\blender.exe',
        source: 'registry_uninstall',
      },
    ],
    [],
    '2026-12-10T01:00:00.000Z',
  );

  const obsidian = mergedSafe.apps.find((a) => a.name === 'Obsidian');
  const customTool = mergedSafe.apps.find((a) => a.name === 'My Custom Tool');
  const blender = mergedSafe.apps.find((a) => a.name === 'Blender 4.3');

  assert.ok(obsidian && obsidian.verifiedOnHost);
  assert.ok(customTool && customTool.executablePath === 'D:\\Custom Apps (x64)\\My Tool Suite\\mytool.exe');
  assert.ok(blender && blender.isNewlyDiscovered);

  // Recently installed selection picks newly discovered app
  const recent = resolveAppGroupSelection(mergedSafe.apps, { group: 'recently_installed' });
  assert.equal(recent.resolved.length, 1);
  assert.equal(recent.requiresBulkConfirmation, false);
});

test('Scenario 4: multi-app launch allows 2 apps directly and gates >=3 or category bulk launches with preview list', () => {
  const twoApps = resolveAppGroupSelection(DEFAULT_WINDOWS_APPS, {
    appNames: ['Spotify', 'VS Code'],
  });
  assert.equal(twoApps.resolved.length, 2);
  assert.equal(twoApps.requiresBulkConfirmation, false);

  const pairPolicy = evaluateActionPolicy(
    'launch_applications',
    { appNames: ['Spotify', 'VS Code'], _bulkPreviewApps: twoApps.resolved.map((a) => a.name) },
    DEFAULT_PERMISSION_SETTINGS,
  );
  assert.equal(pairPolicy.requiresConfirmation, false);
  assert.equal(pairPolicy.autonomyLevel, 2);

  const threeApps = resolveAppGroupSelection(DEFAULT_WINDOWS_APPS, {
    appNames: ['VS Code', 'Chrome', 'Android Studio'],
  });
  assert.equal(threeApps.resolved.length, 3);
  assert.equal(threeApps.requiresBulkConfirmation, true);

  const bulkPolicy = evaluateActionPolicy(
    'launch_applications',
    {
      appNames: ['VS Code', 'Chrome', 'Android Studio'],
      _bulkPreviewApps: threeApps.resolved.map((a) => a.name),
    },
    DEFAULT_PERMISSION_SETTINGS,
  );
  assert.equal(bulkPolicy.requiresConfirmation, true);
  assert.equal(bulkPolicy.autonomyLevel, 4);
  assert.match(bulkPolicy.reason, /Visual Studio Code/);
  assert.match(bulkPolicy.reason, /Google Chrome/);
  assert.match(bulkPolicy.reason, /Android Studio/);

  const officeGroup = resolveAppGroupSelection(DEFAULT_WINDOWS_APPS, {
    group: 'microsoft_office',
  });
  assert.ok(officeGroup.resolved.length >= 3);
  assert.equal(officeGroup.requiresBulkConfirmation, true);
});

test('Scenario 9 & 10: browser tab finding and switching matches by title or well-known site host', () => {
  const tabs: BrowserTabInfo[] = [
    {
      id: 't1',
      title: 'Lo-Fi Beats - YouTube',
      url: 'https://www.youtube.com/watch?v=123',
      browser: 'chrome',
      windowIndex: 0,
      active: false,
      source: 'cdp',
    },
    {
      id: 't2',
      title: 'BABYMONSTER Repo · GitHub',
      url: 'https://github.com/org/babymonster',
      browser: 'chrome',
      windowIndex: 0,
      active: true,
      source: 'cdp',
    },
    {
      id: 't3',
      title: 'Google AI Studio',
      url: 'https://aistudio.google.com/prompts',
      browser: 'chrome',
      windowIndex: 1,
      active: false,
      source: 'cdp',
    },
  ];

  const ytMatch = matchBrowserTab(tabs, 'YouTube');
  assert.equal(ytMatch.matchedTab?.id, 't1');

  const ghMatch = matchBrowserTab(tabs, 'GitHub');
  assert.equal(ghMatch.matchedTab?.id, 't2');

  const titleMatch = matchBrowserTab(tabs, 'Google AI Studio');
  assert.equal(titleMatch.matchedTab?.id, 't3');

  const missingMatch = matchBrowserTab(tabs, 'Nonexistent Portal');
  assert.equal(missingMatch.confidence, 'none');
  assert.equal(missingMatch.matchedTab, null);
});

test('Scenario 12: strict URL validation resolves well-known sites and blocks unsafe/invalid/uncertain URLs', () => {
  const yt = resolveWebsiteOrUrl('YouTube');
  assert.equal(yt.valid, true);
  if (yt.valid) assert.equal(yt.url, 'https://www.youtube.com');

  const aistudio = resolveWebsiteOrUrl('Google AI Studio');
  assert.equal(aistudio.valid, true);
  if (aistudio.valid) assert.equal(aistudio.url, 'https://aistudio.google.com');

  const bare = resolveWebsiteOrUrl('docs.python.org/3/');
  assert.equal(bare.valid, true);
  if (bare.valid) assert.equal(bare.url, 'https://docs.python.org/3/');

  const jsProto = resolveWebsiteOrUrl('javascript:alert(1)');
  assert.equal(jsProto.valid, false);
  if (!jsProto.valid) assert.equal(jsProto.kind, 'unsafe_protocol');

  const fileProto = resolveWebsiteOrUrl('file:///C:/Windows/System32/cmd.exe');
  assert.equal(fileProto.valid, false);
  if (!fileProto.valid) assert.equal(fileProto.kind, 'unsafe_protocol');

  const uncertain = resolveWebsiteOrUrl('some random unknown internal portal');
  assert.equal(uncertain.valid, false);
  if (!uncertain.valid) assert.equal(uncertain.kind, 'uncertain_site');

  const searchUrl = buildBrowserSearchUrl('Android Jetpack Compose');
  assert.equal(searchUrl, 'https://www.google.com/search?q=Android%20Jetpack%20Compose');

  assert.equal(parseBrowserIdentifier('Google Chrome'), 'chrome');
  assert.equal(parseBrowserIdentifier('Opera'), 'opera');
  assert.equal(parseBrowserIdentifier('Opera GX'), 'opera_gx');
  assert.equal(parseBrowserIdentifier('Microsoft Edge'), 'edge');
});

test('Tool schema validation accepts browser_control and launch_applications with Opera & Opera GX', () => {
  const bc = validateToolCall('browser_control', {
    browser: 'opera_gx',
    operation: 'open_tabs',
    urls: ['YouTube', 'ChatGPT'],
    reuseExistingWindow: true,
  });
  assert.equal(bc.valid, true);

  const la = validateToolCall('launch_applications', {
    appNames: ['Spotify', 'VS Code'],
  });
  assert.equal(la.valid, true);

  // Unavailable app handling check
  const unavailableCatalog: InstalledAppRecord[] = [
    {
      ...DEFAULT_WINDOWS_APPS[0],
      id: 'app-removed',
      name: 'Old Removed App',
      aliases: ['old removed app'],
      available: false,
    },
  ];
  const sel = resolveAppGroupSelection(unavailableCatalog, { appNames: ['Old Removed App'] });
  assert.equal(sel.resolved.length, 0);
  assert.equal(sel.missing.length, 1);
  assert.match(sel.missing[0], /unavailable/i);
});
