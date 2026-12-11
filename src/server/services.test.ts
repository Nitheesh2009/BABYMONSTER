import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { BabymonsterMemoryDb } from './memoryDb';
import { WorkspaceFileService } from './fileService';
import { CodingAgentService } from './codingAgent';
import { buildWindowsSchtasksHint, computeNextRunAt } from './schedulerService';
import { DiagnosticsService } from './diagnosticsService';
import { SystemControlService } from '../../electron/services/systemControlService';
import { findAdapterForApp } from '../../electron/services/appAdapters';
import { classifyClipboardContent } from '../../electron/services/clipboardService';
import { bootstrapEncryptedGeminiKey, type SafeStorageAdapter } from '../../electron/services/secretStore';

test('BabymonsterMemoryDb persists permissions, custom skills, preferences, and system change logs in SQLite', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-db-test-'));
  const dbPath = path.join(tmpDir, 'test.db');

  try {
    const db = new BabymonsterMemoryDb(dbPath);
    assert.ok(db.getApps().length >= 18);
    assert.ok(db.getApps().some((a) => a.id === 'app-chatgpt'));
    assert.ok(db.getApps().some((a) => a.id === 'app-discord'));
    assert.ok(db.getSkills().length >= 10);

    db.updateAppPermission('app-chrome', false);
    const chrome = db.getApps().find((a) => a.id === 'app-chrome');
    assert.equal(chrome?.autoLaunchAllowed, false);

    const created = db.createSkill({
      name: 'Morning Dev Setup',
      targetApp: 'Visual Studio Code',
      driver: 'hybrid',
      description: 'Opens workspace folder and starts terminal.',
      triggerExamples: ['Start my morning dev workspace'],
    });
    assert.equal(db.getSkills().some((s) => s.id === created.id), true);

    db.upsertPreference({
      key: 'preferred_python_dir',
      value: 'PythonPractice',
      category: 'workflow_pattern',
    });
    assert.equal(
      db.getPreferences().find((p) => p.key === 'preferred_python_dir')?.value,
      'PythonPractice',
    );

    db.logSystemChange({
      tool: 'control_audio',
      actionSummary: 'Set volume to 40%',
      status: 'verified',
      resultMessage: 'Volume adjusted to 40%.',
    });
    assert.equal(db.getSystemLogs().length, 1);
    db.close();

    // Reopen SQLite file to verify durable persistence
    const reopened = new BabymonsterMemoryDb(dbPath);
    assert.equal(reopened.getApps().find((a) => a.id === 'app-chrome')?.autoLaunchAllowed, false);
    assert.equal(reopened.getSkills().some((s) => s.id === created.id), true);
    assert.equal(reopened.getSystemLogs()[0]?.tool, 'control_audio');
    reopened.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BabymonsterMemoryDb supports 8-category search, contextual recall, TTL pruning, secret blocking, skills, scheduler, and opt-in clipboard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-db-upgrade-'));
  const dbPath = path.join(tmpDir, 'upgrade.db');

  try {
    const db = new BabymonsterMemoryDb(dbPath);

    // 8-category memory + search + recall + TTL pruning
    db.upsertPreference({
      key: 'android_sdk_path',
      value: 'C:\\Android\\Sdk',
      category: 'active_project',
      pinned: true,
    });
    db.upsertPreference({
      key: 'temp_note',
      value: 'Expires immediately',
      category: 'custom_instruction',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    assert.throws(() =>
      db.upsertPreference({
        key: 'leaked_token',
        value: 'AIzaSyD1234567890abcdef1234567890abcdef',
        category: 'custom_instruction',
      }),
    );

    // Expired memory is automatically pruned on read/upsert
    assert.equal(db.getPreferences().some((m) => m.key === 'temp_note'), false);
    assert.equal(db.searchMemories('Android', 'active_project').length, 1);
    const recalled = db.retrieveRelevantMemories('Open my Android project in Android Studio');
    assert.ok(recalled.some((m) => m.key === 'android_sdk_path'));

    // Skill update, import, and execution history
    const imported = db.importSkills([
      {
        name: 'Quick Test Runner',
        targetApp: 'Visual Studio Code',
        driver: 'hybrid',
        description: 'Runs unit tests in active project.',
        triggerExamples: ['Run tests'],
      },
    ]);
    assert.equal(imported.length, 1);
    const updatedList = db.updateSkill(imported[0].id, { enabled: false, description: 'Updated desc' });
    const updated = updatedList.find((s) => s.id === imported[0].id);
    assert.equal(updated?.enabled, false);
    assert.equal(updated?.description, 'Updated desc');
    db.recordSkillExecution({
      skillId: imported[0].id,
      skillName: imported[0].name,
      taskId: null,
      status: 'completed',
      summary: 'Tests passed.',
    });
    assert.equal(db.getSkillRuns().length, 1);

    // Scheduler CRUD + pause/resume
    const scheduled = db.createScheduledTask({
      title: 'Weekday Standup Prep',
      command: 'Summarize my workspace notes',
      taskType: 'workflow',
      frequency: 'weekdays',
      scheduleLabel: 'Weekdays at 09:00',
      nextRunAt: new Date(Date.now() - 5_000).toISOString(),
      windowsTaskHint: buildWindowsSchtasksHint('Weekday Standup Prep', 'weekdays', 'Weekdays at 09:00'),
    });
    assert.equal(db.getScheduledTasks().some((t) => t.id === scheduled.id), true);
    const pausedList = db.updateScheduledTask(scheduled.id, { status: 'paused' });
    assert.equal(pausedList.find((t) => t.id === scheduled.id)?.status, 'paused');

    // Clipboard history is opt-in (OFF by default) and blocks secrets even when enabled
    assert.equal(db.getPermissions().clipboardHistoryEnabled, false);
    assert.equal(db.addClipboardItem({ contentType: 'text', content: 'Hello world' }), null);
    db.updatePermissions({ clipboardHistoryEnabled: true });
    const entry = db.addClipboardItem({ contentType: 'code', content: 'export const answer = 42;', detectedLanguage: 'TypeScript' });
    assert.ok(entry !== null);
    assert.equal(db.getClipboardHistory().length, 1);
    assert.equal(
      db.addClipboardItem({ contentType: 'text', content: 'sk-proj-1234567890abcdefghijklmnop' }),
      null,
    );

    // SQLite integrity check
    assert.equal(db.checkIntegrity().ok, true);
    db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkspaceFileService creates, reads, verifies, renames, deletes, and confines paths', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-ws-test-'));
  try {
    const ws = new WorkspaceFileService(tmpDir);

    const folderRes = ws.createFolder('PythonPractice');
    assert.equal(folderRes.verified, true);

    const fileRes = ws.createFile('PythonPractice/hello.py', 'print("Hello BABYMONSTER")\n');
    assert.equal(fileRes.verified, true);

    // Overwrite without explicit flag is blocked
    const dupRes = ws.createFile('PythonPractice/hello.py', 'changed', false);
    assert.equal(dupRes.success, false);

    const readRes = ws.readFile('PythonPractice/hello.py');
    assert.equal(readRes.verified, true);
    assert.equal((readRes.data as { content: string }).content, 'print("Hello BABYMONSTER")\n');

    const delRes = ws.deleteFile('PythonPractice/hello.py');
    assert.equal(delRes.verified, true);
    assert.equal(ws.readFile('PythonPractice/hello.py').success, false);

    assert.throws(() => ws.readFile('../outside.txt'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CodingAgentService discovers projects, creates automatic backups, restores byte-identically, and executes real tests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-code-test-'));
  try {
    const projectDir = path.join(tmpDir, 'math-app');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'math-app', version: '1.0.0' }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(projectDir, 'math.mjs'),
      'export function add(a, b) { return a + b; }\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projectDir, 'math.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('adds numbers', () => { assert.equal(add(2, 3), 5); });\n",
      'utf8',
    );

    const ws = new WorkspaceFileService(tmpDir);
    const coding = new CodingAgentService(ws);
    const projects = coding.discoverProjects();
    assert.equal(projects.length, 1);
    assert.equal(projects[0].name, 'math-app');
    assert.equal(projects[0].hasTests, true);

    // Modify with automatic backup
    const mod = coding.modifyFileWithBackup(
      'math-app/math.mjs',
      'export function add(a, b) { return a - b; }\n',
      'Introduce temporary bug to verify test failure + restore',
    );
    assert.equal(mod.verified, true);
    assert.ok(mod.backup);

    // Run real node --test -> should fail with the introduced bug
    const failingRun = await coding.runProjectTests('math-app', 'node_test');
    assert.equal(failingRun.success, false);

    // Restore from backup and re-run tests -> should pass
    const restored = coding.restoreBackup(mod.backup!.id);
    assert.equal(restored.verified, true);
    const passingRun = await coding.runProjectTests('math-app', 'node_test');
    assert.equal(passingRun.success, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SchedulerService computes next run times, clipboard classifier detects code/URLs, and DiagnosticsService runs probes + recovery', async () => {
  const nextDaily = computeNextRunAt('daily', new Date('2026-01-10T08:00:00.000Z'), '09:30');
  assert.ok(nextDaily.length > 0);
  const hint = buildWindowsSchtasksHint('Morning Check', 'weekdays', 'Weekdays at 09:00');
  assert.ok(hint.includes('schtasks /Create'));

  assert.equal(classifyClipboardContent('https://developer.android.com/kotlin').contentType, 'url');
  assert.equal(classifyClipboardContent('export function greet(name: string) {\n  return name;\n}').contentType, 'code');
  assert.equal(classifyClipboardContent('Buy milk and eggs tomorrow').contentType, 'text');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-diag-test-'));
  try {
    const db = new BabymonsterMemoryDb(path.join(tmpDir, 'diag.db'));
    const sys = new SystemControlService();
    const diag = new DiagnosticsService(db, sys, 'hosted-workspace');
    const report = await diag.collectHealthReport();
    assert.equal(report.probes.length, 6);
    const recovery = await diag.runSafeRecovery();
    assert.ok(recovery.actions.length >= 2);
    db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SystemControlService reads genuine host telemetry and reports non-Windows hardware honestly', async () => {
  const service = new SystemControlService();
  const status = await service.collectSystemStatus(true);
  assert.ok(status.cpu.cores >= 1);
  assert.ok(status.memory.totalGb > 0);
  assert.ok(status.disk.totalGb > 0);
  if (process.platform !== 'win32') {
    assert.equal(status.isWindowsHost, false);
    assert.equal(status.wifi.supported, false);
    assert.equal(status.bluetooth.supported, false);
    assert.equal(status.battery.supported, false);
  }
});

test('Universal Third-Party App Adapters resolve ChatGPT, Gemini, Claude, Spotify, Discord, and Telegram', () => {
  assert.equal(findAdapterForApp('ChatGPT')?.id, 'adapter-chatgpt');
  assert.equal(findAdapterForApp('Google Gemini')?.id, 'adapter-gemini');
  assert.equal(findAdapterForApp('Claude')?.id, 'adapter-claude');
  assert.equal(findAdapterForApp('Spotify')?.id, 'adapter-spotify');
  assert.equal(findAdapterForApp('Discord')?.id, 'adapter-discord');
  assert.equal(findAdapterForApp('Telegram')?.id, 'adapter-telegram');
});

test('WorkspaceFileService.extractDocumentText extracts text from Markdown and FlateDecode PDF streams', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-doc-test-'));
  try {
    const ws = new WorkspaceFileService(tmpDir);
    ws.createFile('notes.md', '# AI Overview\nAutonomous desktop agents coordinate multiple tools.\n');
    const mdExtracted = ws.extractDocumentText('notes.md');
    assert.equal(mdExtracted.verified, true);
    const mdData = mdExtracted.data as { format: string; content: string };
    assert.equal(mdData.format, 'md');
    assert.ok(mdData.content.includes('Autonomous desktop agents'));

    // Build a minimal real PDF containing a zlib-compressed FlateDecode text stream
    const pdfStreamBody = zlib.deflateSync(Buffer.from('BT /F1 12 Tf (BABYMONSTER PDF Summary Verification) Tj ET', 'latin1'));
    const pdfBytes = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
      pdfStreamBody,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    fs.writeFileSync(path.join(tmpDir, 'brief.pdf'), pdfBytes);

    const pdfExtracted = ws.extractDocumentText('brief.pdf');
    assert.equal(pdfExtracted.verified, true);
    const pdfData = pdfExtracted.data as { format: string; content: string };
    assert.equal(pdfData.format, 'pdf');
    assert.ok(pdfData.content.includes('BABYMONSTER PDF Summary Verification'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Electron safeStorage secretStore seals GEMINI_API_KEY without plaintext storage and hydrates across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-secret-test-'));
  try {
    const mockDpapi: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`DPAPI::${Buffer.from(plain, 'utf8').toString('hex')}`, 'utf8'),
      decryptString: (buf) => {
        const s = buf.toString('utf8');
        if (!s.startsWith('DPAPI::')) throw new Error('Invalid DPAPI payload');
        return Buffer.from(s.slice(7), 'hex').toString('utf8');
      },
    };

    const fakeKey = 'AIzaSyFakeTestKeyForUnitVerificationOnly12345';
    const firstEnv: NodeJS.ProcessEnv = { GEMINI_API_KEY: fakeKey };
    const firstRun = bootstrapEncryptedGeminiKey({
      userDataDir: tmpDir,
      env: firstEnv,
      safeStorage: mockDpapi,
    });
    assert.equal(firstRun.configured, true);
    assert.equal(firstRun.source, 'environment_sealed_to_dpapi');

    // Verify stored file never contains plaintext key
    const rawDisk = fs.readFileSync(firstRun.encryptedStorePath, 'utf8');
    assert.equal(rawDisk.includes(fakeKey), false);

    // Second launch without env variable hydrates automatically from DPAPI store
    const secondEnv: NodeJS.ProcessEnv = {};
    const secondRun = bootstrapEncryptedGeminiKey({
      userDataDir: tmpDir,
      env: secondEnv,
      safeStorage: mockDpapi,
    });
    assert.equal(secondRun.configured, true);
    assert.equal(secondRun.source, 'safe_storage_dpapi');
    assert.equal(secondEnv.GEMINI_API_KEY, fakeKey);

    // Corrupt blob fails closed without throwing
    fs.writeFileSync(firstRun.encryptedStorePath, '{not-valid-json', 'utf8');
    const corruptEnv: NodeJS.ProcessEnv = {};
    const corruptRun = bootstrapEncryptedGeminiKey({
      userDataDir: tmpDir,
      env: corruptEnv,
      safeStorage: mockDpapi,
    });
    assert.equal(corruptRun.configured, false);
    assert.equal(corruptRun.source, 'unconfigured');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Generated Windows multi-resolution icon.ico and PNG icons have valid binary headers', () => {
  const icoPath = path.resolve(process.cwd(), 'assets', 'icons', 'icon.ico');
  const pngPath = path.resolve(process.cwd(), 'assets', 'icons', 'icon.png');
  const trayPath = path.resolve(process.cwd(), 'assets', 'icons', 'tray.png');

  const ico = fs.readFileSync(icoPath);
  assert.equal(ico.readUInt16LE(0), 0); // reserved
  assert.equal(ico.readUInt16LE(2), 1); // ICO type
  assert.equal(ico.readUInt16LE(4), 6); // 6 icon sizes (16..256)

  const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(fs.readFileSync(pngPath).subarray(0, 8).equals(pngMagic), true);
  assert.equal(fs.readFileSync(trayPath).subarray(0, 8).equals(pngMagic), true);
});



