import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAppAliases,
  cleanExecutablePath,
  inferAppCategory,
  isNoiseAppName,
  mergeDiscoveredApplications,
  resolveNaturalLanguageAppMatch,
  validateAppUserModelId,
  validateDiscoveredAppPath,
  type RawDiscoveredAppEntry,
} from './appDiscoveryUtils';
import { DEFAULT_WINDOWS_APPS } from './defaultData';
import { BabymonsterMemoryDb } from '../server/memoryDb';

test('validateDiscoveredAppPath accepts valid Windows executables, spaces, non-default drives, shortcuts, and rejects injection/traversal', () => {
  const spaced = validateDiscoveredAppPath('"D:\\Tools\\My Custom App\\tool.exe",0');
  assert.equal(spaced.valid, true);
  assert.equal(spaced.normalized, 'D:\\Tools\\My Custom App\\tool.exe');

  const shortcut = validateDiscoveredAppPath(
    'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Blender 4.2.lnk',
  );
  assert.equal(shortcut.valid, true);

  const envPath = validateDiscoveredAppPath('%LOCALAPPDATA%\\Programs\\Obsidian\\Obsidian.exe');
  assert.equal(envPath.valid, true);

  const settingsUri = validateDiscoveredAppPath('ms-settings:bluetooth');
  assert.equal(settingsUri.valid, true);

  const httpsApp = validateDiscoveredAppPath('https://chatgpt.com');
  assert.equal(httpsApp.valid, true);

  // Reject shell metacharacters, path traversal, and non-executable extensions
  assert.equal(validateDiscoveredAppPath('C:\\Tools\\app.exe; calc.exe').valid, false);
  assert.equal(validateDiscoveredAppPath('C:\\Tools\\app.exe | whoami').valid, false);
  assert.equal(validateDiscoveredAppPath('C:\\Tools\\..\\Windows\\System32\\cmd.exe').valid, false);
  assert.equal(validateDiscoveredAppPath('C:\\Tools\\script.bat').valid, false);
  assert.equal(validateDiscoveredAppPath('http://insecure.local/app').valid, false);

  assert.equal(validateAppUserModelId('Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'), 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App');
  assert.equal(validateAppUserModelId('Bad;Id|whoami'), undefined);
});

test('cleanExecutablePath strips quotes, icon indices, and trailing launch flags', () => {
  assert.equal(
    cleanExecutablePath('"C:\\Program Files\\VideoLAN\\VLC\\vlc.exe" --started-from-file'),
    'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
  );
  assert.equal(
    cleanExecutablePath('C:\\Apps\\Notion\\Notion.exe,-101'),
    'C:\\Apps\\Notion\\Notion.exe',
  );
});

test('isNoiseAppName filters uninstallers, redistributables, and docs while keeping real apps', () => {
  assert.equal(isNoiseAppName('Uninstall Slack'), true);
  assert.equal(isNoiseAppName('Microsoft Visual C++ 2022 Redistributable'), true);
  assert.equal(isNoiseAppName('Readme'), true);
  assert.equal(isNoiseAppName('Blender 4.2'), false);
  assert.equal(isNoiseAppName('Obsidian'), false);
  assert.equal(isNoiseAppName('WhatsApp'), false);
});

test('mergeDiscoveredApplications deduplicates multi-source entries, adds newly installed apps, marks unavailable apps, and preserves user permissions', () => {
  const existing = DEFAULT_WINDOWS_APPS.map((a) =>
    a.id === 'app-chrome'
      ? { ...a, autoLaunchAllowed: false, launchCount: 7 }
      : { ...a },
  );

  const rawEntries: RawDiscoveredAppEntry[] = [
    // Duplicate Chrome entries across multiple sources (App Paths should beat Start Menu / StartApps)
    {
      name: 'Google Chrome',
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      source: 'app_paths',
    },
    {
      name: 'Google Chrome',
      executablePath: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Google Chrome.lnk',
      source: 'start_menu_common',
    },
    {
      name: 'Google Chrome',
      appUserModelId: 'Chrome',
      source: 'start_apps',
    },
    // Newly installed desktop app on D: drive with spaces
    {
      name: 'Obsidian',
      executablePath: 'D:\\Programs\\Obsidian Notes\\Obsidian.exe',
      source: 'registry_uninstall',
      installedAt: '2026-10-01',
    },
    // Newly installed Windows Store / UWP app (AUMID only)
    {
      name: 'WhatsApp',
      appUserModelId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App',
      source: 'start_apps',
    },
    // Noise entry that should be ignored
    {
      name: 'Uninstall Obsidian',
      executablePath: 'D:\\Programs\\Obsidian Notes\\Uninstall.exe',
      source: 'start_menu_user',
    },
    // Malicious path entry that should be rejected
    {
      name: 'Fake Injector',
      executablePath: 'C:\\Temp\\bad.exe; powershell -enc abc',
      source: 'registry_uninstall',
    },
  ];

  const merged = mergeDiscoveredApplications(existing, rawEntries, ['chrome', 'Obsidian']);

  // Deduplicated: only 1 Chrome record, keeping user's autoLaunchAllowed=false and launchCount=7
  const chromeRecords = merged.apps.filter((a) => a.name === 'Google Chrome');
  assert.equal(chromeRecords.length, 1);
  assert.equal(chromeRecords[0].autoLaunchAllowed, false);
  assert.equal(chromeRecords[0].launchCount, 7);
  assert.equal(chromeRecords[0].verifiedOnHost, true);
  assert.equal(chromeRecords[0].isRunning, true);
  assert.equal(chromeRecords[0].executablePath, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(chromeRecords[0].appUserModelId, 'Chrome');

  // Newly discovered apps inserted with proper categories & aliases
  const obsidian = merged.apps.find((a) => a.name === 'Obsidian');
  assert.ok(obsidian);
  assert.equal(obsidian.isNewlyDiscovered, true);
  assert.equal(obsidian.verifiedOnHost, true);
  assert.equal(obsidian.isRunning, true);
  assert.equal(obsidian.category, 'Productivity');
  assert.equal(obsidian.discoverySource, 'registry_uninstall');

  const whatsapp = merged.apps.find((a) => a.name === 'WhatsApp');
  assert.ok(whatsapp);
  assert.equal(whatsapp.isNewlyDiscovered, true);
  assert.equal(whatsapp.category, 'Communication');
  assert.equal(whatsapp.appUserModelId, '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App');

  // Noise & malicious entries rejected
  assert.equal(merged.apps.some((a) => a.name === 'Uninstall Obsidian'), false);
  assert.equal(merged.apps.some((a) => a.name === 'Fake Injector'), false);
  assert.equal(merged.newlyDiscoveredCount, 2);

  // Unverified desktop-only built-in app marked unavailable=false? No -> available=false
  const notepad = merged.apps.find((a) => a.id === 'app-notepad');
  assert.equal(notepad?.available, false);
});

test('resolveNaturalLanguageAppMatch scores exact, confident, ambiguous, and none matches accurately', () => {
  const merged = mergeDiscoveredApplications(
    DEFAULT_WINDOWS_APPS,
    [
      {
        name: 'Adobe Photoshop 2026',
        executablePath: 'C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe',
        source: 'start_menu_common',
      },
      {
        name: 'Adobe Premiere Pro 2026',
        executablePath: 'C:\\Program Files\\Adobe\\Adobe Premiere Pro 2026\\Premiere.exe',
        source: 'start_menu_common',
      },
      {
        name: 'Blender 4.2',
        executablePath: 'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe',
        source: 'registry_uninstall',
      },
    ],
    [],
  );

  // Exact match via auto-built alias ('blender' from 'Blender 4.2')
  const exact = resolveNaturalLanguageAppMatch('blender', merged.apps);
  assert.equal(exact.confidence, 'exact');
  assert.equal(exact.matchedApp?.name, 'Blender 4.2');

  // Confident match
  const confident = resolveNaturalLanguageAppMatch('Photoshop', merged.apps);
  assert.ok(confident.confidence === 'exact' || confident.confidence === 'confident');
  assert.equal(confident.matchedApp?.name, 'Adobe Photoshop 2026');

  // Ambiguous query matching both Adobe Photoshop and Adobe Premiere Pro equally
  const ambiguous = resolveNaturalLanguageAppMatch('Adobe', merged.apps);
  assert.equal(ambiguous.confidence, 'ambiguous');
  assert.equal(ambiguous.matchedApp, null);
  assert.ok(ambiguous.candidates.length >= 2);

  // Non-existent app
  const missing = resolveNaturalLanguageAppMatch('NonExistentQuantumStudio99', merged.apps);
  assert.equal(missing.confidence, 'none');
  assert.equal(missing.matchedApp, null);

  // Category & alias sanity checks
  assert.equal(inferAppCategory('Cursor', 'C:\\Users\\me\\Cursor\\Cursor.exe'), 'Development');
  assert.ok(buildAppAliases('Microsoft Teams', 'C:\\Apps\\ms-teams.exe').includes('teams'));
});

test('BabymonsterMemoryDb UPSERT persists newly discovered apps and discovery status across SQLite restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-disc-db-'));
  const dbPath = path.join(tmpDir, 'disc.db');

  try {
    const db = new BabymonsterMemoryDb(dbPath);
    const merged = mergeDiscoveredApplications(
      db.getApps(),
      [
        {
          name: 'Notion',
          executablePath: 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Notion\\Notion.exe',
          source: 'start_menu_user',
        },
      ],
      [],
    );

    db.saveDiscoveredApps(merged.apps, {
      lastScannedAt: '2026-12-10T01:00:00.000Z',
      totalDiscovered: merged.apps.length,
      verifiedCount: merged.verifiedCount,
      newlyDiscoveredCount: merged.newlyDiscoveredCount,
      unavailableCount: merged.unavailableCount,
      isScanning: false,
      lastError: null,
      sourcesChecked: ['start_menu_user', 'registry_uninstall'],
    });
    db.close();

    // Reopen SQLite file and verify newly discovered app & status survived
    const reopened = new BabymonsterMemoryDb(dbPath);
    const notion = reopened.findAppByNameOrAlias('Notion');
    assert.ok(notion);
    assert.equal(notion.discoverySource, 'start_menu_user');
    assert.equal(notion.isNewlyDiscovered, true);
    assert.equal(reopened.searchApps({ query: 'Notion' }).length, 1);

    const status = reopened.getAppDiscoveryStatus();
    assert.equal(status.lastScannedAt, '2026-12-10T01:00:00.000Z');
    assert.equal(status.newlyDiscoveredCount, 1);
    reopened.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
