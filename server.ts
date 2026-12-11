import dotenv from 'dotenv';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  browserActionRequestSchema,
  clipboardAnalyzeSchema,
  commandRequestSchema,
  confirmationDecisionSchema,
  createScheduledTaskSchema,
  createSkillSchema,
  directSystemActionSchema,
  importSkillsSchema,
  transcribeAudioSchema,
  updateSkillSchema,
  upsertPreferenceSchema,
} from './src/shared/toolSchemas';
import type { ToolName } from './src/shared/types';
import { BabymonsterMemoryDb } from './src/server/memoryDb';
import { WorkspaceFileService } from './src/server/fileService';
import { BabymonsterAgentEngine } from './src/server/agentEngine';
import {
  formatGeminiErrorMessage,
  GeminiRoutedError,
  transcribeAudioWithGemini,
} from './src/server/geminiClient';

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '10mb' }));

  const isWindowsDrivePath = (value?: string): boolean =>
    Boolean(value && /^[A-Za-z]:[\\/]/.test(value.trim()));

  const envDbPath = process.env.BABYMONSTER_DB_PATH?.trim();
  const envWorkspaceDir = process.env.BABYMONSTER_WORKSPACE_DIR?.trim();

  const dbPath =
    envDbPath && (process.platform === 'win32' || !isWindowsDrivePath(envDbPath))
      ? envDbPath
      : path.resolve(process.cwd(), 'data', 'babymonster.db');
  const workspaceRoot =
    envWorkspaceDir && (process.platform === 'win32' || !isWindowsDrivePath(envWorkspaceDir))
      ? envWorkspaceDir
      : path.resolve(process.cwd(), 'workspace');

  const memoryDb = new BabymonsterMemoryDb(dbPath);
  const fileService = new WorkspaceFileService(workspaceRoot);
  const agentEngine = new BabymonsterAgentEngine({
    runtime: process.platform === 'win32' ? 'electron-windows' : 'hosted-workspace',
    memoryDb,
    fileService,
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, runtime: process.platform === 'win32' ? 'electron-windows' : 'hosted-workspace' });
  });

  app.get('/api/health/diagnostics', async (_req, res) => {
    try {
      res.json(await agentEngine.diagnostics.collectHealthReport());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Diagnostics failed.' });
    }
  });

  app.post('/api/health/recover', async (_req, res) => {
    try {
      const recovery = await agentEngine.diagnostics.runSafeRecovery();
      res.json({ ...recovery, snapshot: await agentEngine.getSnapshot(true) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Recovery failed.' });
    }
  });

  app.get('/api/snapshot', async (_req, res) => {
    try {
      res.json(await agentEngine.getSnapshot());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load snapshot.' });
    }
  });

  app.get('/api/system/status', async (req, res) => {
    try {
      const force = req.query.force === '1';
      res.json(await agentEngine.getSystemStatus(force));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read system status.' });
    }
  });

  app.post('/api/system/action', async (req, res) => {
    const parsed = directSystemActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid system control action.' });
      return;
    }
    try {
      const task = await agentEngine.executeDirectSystemAction(parsed.data.tool, parsed.data.args);
      res.json({ task, snapshot: await agentEngine.getSnapshot(true) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'System control failed.' });
    }
  });

  app.post('/api/agent/command', async (req, res) => {
    const parsed = commandRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid command payload.' });
      return;
    }
    try {
      const task = await agentEngine.executeCommand(parsed.data.command, parsed.data.source);
      res.json({ task, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process command.',
      });
    }
  });

  app.post('/api/agent/confirm', async (req, res) => {
    const parsed = confirmationDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid confirmation payload.' });
      return;
    }
    try {
      const task = await agentEngine.resolveConfirmation(
        parsed.data.taskId,
        parsed.data.stepId,
        parsed.data.approved,
      );
      res.json({ task, snapshot: await agentEngine.getSnapshot(true) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to resolve confirmation.',
      });
    }
  });

  app.post('/api/agent/stop', async (_req, res) => {
    const result = agentEngine.emergencyStop();
    res.json({ ...result, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/agent/cancel', async (_req, res) => {
    const result = agentEngine.cancelActiveTask();
    res.json({ ...result, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/tasks/:taskId/save-skill', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const triggerPhrase = typeof req.body?.triggerPhrase === 'string' ? req.body.triggerPhrase.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : undefined;
    if (name.length < 2) {
      res.status(400).json({ error: 'Skill name must be at least 2 characters.' });
      return;
    }
    try {
      const skill = agentEngine.saveTaskAsSkill({
        taskId: req.params.taskId,
        name,
        triggerPhrase,
        description,
      });
      res.status(201).json({ skill, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save skill.' });
    }
  });

  app.patch('/api/permissions', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updated = memoryDb.updatePermissions(body);
    res.json({ permissions: updated, snapshot: await agentEngine.getSnapshot() });
  });

  app.patch('/api/apps/:appId/permission', async (req, res) => {
    const { appId } = req.params;
    const autoLaunchAllowed = req.body?.autoLaunchAllowed;
    if (typeof autoLaunchAllowed !== 'boolean') {
      res.status(400).json({ error: 'autoLaunchAllowed must be a boolean.' });
      return;
    }
    const apps = memoryDb.updateAppPermission(appId, autoLaunchAllowed);
    res.json({ apps, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/apps/rescan', async (_req, res) => {
    try {
      const result = await agentEngine.rescanInstalledApps();
      const browsers = await agentEngine.getBrowserStatuses(true);
      res.json({
        apps: result.apps,
        appDiscovery: result.status,
        browsers,
        snapshot: await agentEngine.getSnapshot(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Application discovery scan failed.',
      });
    }
  });

  app.get('/api/browsers', async (req, res) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const browsers = await agentEngine.getBrowserStatuses(force);
      res.json({ browsers });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Browser discovery failed.',
      });
    }
  });

  app.post('/api/browsers/action', async (req, res) => {
    const parsed = browserActionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid browser action request.' });
      return;
    }
    try {
      const task = await agentEngine.executeDirectBrowserAction(parsed.data);
      res.json({ task, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Browser action failed.',
      });
    }
  });

  app.post('/api/voice/transcribe', async (req, res) => {
    const parsed = transcribeAudioSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid audio recording payload.' });
      return;
    }
    try {
      const result = await transcribeAudioWithGemini({
        audioBase64: parsed.data.audioBase64,
        mimeType: parsed.data.mimeType,
      });
      res.json(result);
    } catch (err) {
      const status =
        err instanceof GeminiRoutedError && err.statusCode && err.statusCode >= 400
          ? err.statusCode
          : 500;
      res.status(status).json({
        error: formatGeminiErrorMessage(err),
        category: err instanceof GeminiRoutedError ? err.category : 'temporary_service',
      });
    }
  });

  // --- Module 8: Skills CRUD + Import ---
  app.post('/api/skills', async (req, res) => {
    const parsed = createSkillSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid skill definition.' });
      return;
    }
    const skill = memoryDb.createSkill({
      ...parsed.data,
      steps: parsed.data.steps?.map((s) => ({
        tool: s.tool as ToolName,
        description: s.description,
        defaultArgs: s.defaultArgs,
      })),
    });
    res.status(201).json({ skill, snapshot: await agentEngine.getSnapshot() });
  });

  app.patch('/api/skills/:skillId', async (req, res) => {
    const parsed = updateSkillSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid skill update.' });
      return;
    }
    const skills = memoryDb.updateSkill(req.params.skillId, parsed.data);
    res.json({ skills, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/skills/import', async (req, res) => {
    const parsed = importSkillsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid skills import payload.' });
      return;
    }
    const imported = memoryDb.importSkills(
      parsed.data.skills.map((s) => ({
        ...s,
        steps: s.steps?.map((st) => ({
          tool: st.tool as ToolName,
          description: st.description,
          defaultArgs: st.defaultArgs,
        })),
      })),
    );
    res.status(201).json({ imported, snapshot: await agentEngine.getSnapshot() });
  });

  app.delete('/api/skills/:skillId', async (req, res) => {
    const skills = memoryDb.deleteSkill(req.params.skillId);
    res.json({ skills, snapshot: await agentEngine.getSnapshot() });
  });

  // --- Module 3: Long-Term Memory ---
  app.get('/api/memories/search', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    res.json({ results: memoryDb.searchMemories(query, category) });
  });

  app.post('/api/memory/preferences', async (req, res) => {
    const parsed = upsertPreferenceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid preference payload.' });
      return;
    }
    try {
      const preferences = memoryDb.upsertPreference(parsed.data);
      res.status(201).json({ preferences, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save memory.' });
    }
  });

  app.delete('/api/memory/preferences/:prefId', async (req, res) => {
    const preferences = memoryDb.deletePreference(req.params.prefId);
    res.json({ preferences, snapshot: await agentEngine.getSnapshot() });
  });

  app.delete('/api/memory/history', async (_req, res) => {
    memoryDb.clearTaskHistory();
    res.json({ cleared: true, snapshot: await agentEngine.getSnapshot() });
  });

  // --- Module 5: Autonomous Coding Agent (Tests & Backup Restore) ---
  app.post('/api/coding/run-tests', async (req, res) => {
    const projectPath = typeof req.body?.projectPath === 'string' ? req.body.projectPath : '.';
    const runner = typeof req.body?.runner === 'string' ? req.body.runner : 'auto';
    try {
      const result = await agentEngine.codingAgent.runProjectTests(
        projectPath,
        runner as 'auto' | 'python_unittest' | 'pytest' | 'node_test' | 'npm_test' | 'tsc',
      );
      res.json({ result, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Test execution failed.' });
    }
  });

  app.post('/api/coding/restore-backup', async (req, res) => {
    const backupId = typeof req.body?.backupId === 'string' ? req.body.backupId : '';
    if (!backupId) {
      res.status(400).json({ error: 'backupId is required.' });
      return;
    }
    try {
      const result = agentEngine.codingAgent.restoreBackup(backupId);
      if (!result.success) {
        res.status(404).json({ error: result.message });
        return;
      }
      res.json({ result, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backup restore failed.' });
    }
  });

  // --- Module 7: Background Agent & Scheduler ---
  app.post('/api/scheduler', async (req, res) => {
    const parsed = createScheduledTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid scheduled task.' });
      return;
    }
    const created = agentEngine.scheduler.createTask({
      title: parsed.data.title,
      command: parsed.data.command,
      taskType: parsed.data.taskType,
      frequency: parsed.data.frequency,
      scheduleLabel: parsed.data.scheduleLabel,
      runAtIso: parsed.data.nextRunAt,
    });
    res.status(201).json({ task: created, snapshot: await agentEngine.getSnapshot() });
  });

  app.patch('/api/scheduler/:id', async (req, res) => {
    const status = req.body?.status;
    if (status !== 'active' && status !== 'paused' && status !== 'cancelled') {
      res.status(400).json({ error: 'Status must be active, paused, or cancelled.' });
      return;
    }
    const scheduledTasks = agentEngine.scheduler.setTaskStatus(req.params.id, status);
    res.json({ scheduledTasks, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/scheduler/:id/run', async (req, res) => {
    try {
      const ran = await agentEngine.scheduler.runTaskNow(req.params.id);
      if (!ran) {
        res.status(404).json({ error: 'Scheduled task not found.' });
        return;
      }
      res.json({ task: ran, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to execute scheduled task.' });
    }
  });

  app.delete('/api/scheduler/:id', async (req, res) => {
    const scheduledTasks = agentEngine.scheduler.deleteTask(req.params.id);
    res.json({ scheduledTasks, snapshot: await agentEngine.getSnapshot() });
  });

  app.post('/api/notifications/read', async (_req, res) => {
    const notifications = memoryDb.markNotificationsRead();
    res.json({ notifications, snapshot: await agentEngine.getSnapshot() });
  });

  // --- Module 10: Clipboard Intelligence ---
  app.post('/api/clipboard/analyze', async (req, res) => {
    const parsed = clipboardAnalyzeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid clipboard payload.' });
      return;
    }
    try {
      const result = await agentEngine.analyzeClipboardSnippet({
        content: parsed.data.text,
        imageBase64: parsed.data.imageBase64,
        instruction: parsed.data.instruction,
      });
      res.json({ ...result, snapshot: await agentEngine.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Clipboard analysis failed.' });
    }
  });

  app.delete('/api/clipboard', async (_req, res) => {
    memoryDb.clearClipboardHistory();
    res.json({ cleared: true, snapshot: await agentEngine.getSnapshot() });
  });

  app.get('/api/workspace/file', (req, res) => {
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!relPath) {
      res.status(400).json({ error: 'Query parameter "path" is required.' });
      return;
    }
    try {
      const result = fileService.readFile(relPath);
      if (!result.success) {
        res.status(404).json({ error: result.message });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid file path.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BABYMONSTER server listening on http://localhost:${PORT}`);
  });
}

void startServer();
