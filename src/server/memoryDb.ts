import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_APP_SKILLS,
  DEFAULT_MEMORY_PREFERENCES,
  DEFAULT_PERMISSION_SETTINGS,
  DEFAULT_WINDOWS_APPS,
} from '../shared/defaultData';
import { containsSensitiveSecret } from '../shared/policy';
import { resolveNaturalLanguageAppMatch } from '../shared/appDiscoveryUtils';
import type {
  AgentTask,
  AppDiscoverySource,
  AppDiscoveryStatus,
  AppSkill,
  AppSkillStepTemplate,
  BackgroundNotification,
  ClipboardItemRecord,
  DiagnosticEvent,
  InstalledAppRecord,
  MemoryPreference,
  PermissionSettings,
  ScheduleFrequency,
  ScheduledTaskRecord,
  SkillExecutionRecord,
  StepStatus,
  SystemChangeLogEntry,
  ToolName,
} from '../shared/types';

export class BabymonsterMemoryDb {
  private readonly db: Database.Database;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.initializeSchema();
    this.seedDefaults();
    this.pruneExpiredMemories();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS installed_apps (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        aliases_json TEXT NOT NULL,
        category TEXT NOT NULL,
        executable_path TEXT NOT NULL,
        app_user_model_id TEXT,
        web_fallback_url TEXT,
        adapter_id TEXT,
        automation_driver TEXT NOT NULL,
        auto_launch_allowed INTEGER NOT NULL DEFAULT 1,
        launch_count INTEGER NOT NULL DEFAULT 0,
        last_launched_at TEXT,
        is_running INTEGER NOT NULL DEFAULT 0,
        verified_on_host INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS app_skills (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        target_app TEXT NOT NULL,
        driver TEXT NOT NULL,
        description TEXT NOT NULL,
        trigger_examples_json TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        built_in INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        execution_count INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS skill_runs (
        id TEXT PRIMARY KEY,
        skill_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        task_id TEXT,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        executed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_preferences (
        id TEXT PRIMARY KEY,
        pref_key TEXT NOT NULL UNIQUE,
        pref_value TEXT NOT NULL,
        category TEXT NOT NULL,
        tags_json TEXT,
        expires_at TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_history (
        id TEXT PRIMARY KEY,
        task_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS system_change_logs (
        id TEXT PRIMARY KEY,
        tool TEXT NOT NULL,
        action_summary TEXT NOT NULL,
        status TEXT NOT NULL,
        result_message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        command TEXT NOT NULL,
        task_type TEXT NOT NULL,
        frequency TEXT NOT NULL,
        schedule_label TEXT NOT NULL,
        next_run_at TEXT NOT NULL,
        last_run_at TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        last_result TEXT,
        windows_task_hint TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS background_notifications (
        id TEXT PRIMARY KEY,
        scheduled_task_id TEXT,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        severity TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clipboard_history (
        id TEXT PRIMARY KEY,
        content_type TEXT NOT NULL,
        preview TEXT NOT NULL,
        content TEXT NOT NULL,
        detected_language TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS diagnostic_events (
        id TEXT PRIMARY KEY,
        component TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL,
        likely_cause TEXT NOT NULL,
        recovery_action TEXT NOT NULL,
        recovered INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);

    // Graceful column migrations for pre-existing SQLite files
    const ensureColumn = (table: string, col: string, ddl: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === col)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      }
    };

    ensureColumn('installed_apps', 'web_fallback_url', 'web_fallback_url TEXT');
    ensureColumn('installed_apps', 'adapter_id', 'adapter_id TEXT');
    ensureColumn('installed_apps', 'discovery_source', "discovery_source TEXT NOT NULL DEFAULT 'builtin'");
    ensureColumn('installed_apps', 'discovered_at', 'discovered_at TEXT');
    ensureColumn('installed_apps', 'installed_at', 'installed_at TEXT');
    ensureColumn('installed_apps', 'icon_path', 'icon_path TEXT');
    ensureColumn('installed_apps', 'available', 'available INTEGER NOT NULL DEFAULT 1');
    ensureColumn('installed_apps', 'is_newly_discovered', 'is_newly_discovered INTEGER NOT NULL DEFAULT 0');
    ensureColumn('app_skills', 'execution_count', 'execution_count INTEGER NOT NULL DEFAULT 0');
    ensureColumn('app_skills', 'last_run_at', 'last_run_at TEXT');
    ensureColumn('memory_preferences', 'tags_json', 'tags_json TEXT');
    ensureColumn('memory_preferences', 'expires_at', 'expires_at TEXT');
    ensureColumn('memory_preferences', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    const existingPerms = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get('permissions');
    if (!existingPerms) {
      this.db
        .prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run('permissions', JSON.stringify(DEFAULT_PERMISSION_SETTINGS), now);
    }

    const insertApp = this.db.prepare(`
      INSERT OR IGNORE INTO installed_apps (
        id, name, aliases_json, category, executable_path, app_user_model_id,
        web_fallback_url, adapter_id, automation_driver, auto_launch_allowed,
        launch_count, last_launched_at, is_running, verified_on_host
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateAppMeta = this.db.prepare(`
      UPDATE installed_apps
      SET web_fallback_url = COALESCE(web_fallback_url, ?),
          adapter_id = COALESCE(adapter_id, ?)
      WHERE id = ?
    `);
    const txApps = this.db.transaction((apps: InstalledAppRecord[]) => {
      for (const app of apps) {
        insertApp.run(
          app.id,
          app.name,
          JSON.stringify(app.aliases),
          app.category,
          app.executablePath,
          app.appUserModelId ?? null,
          app.webFallbackUrl ?? null,
          app.adapterId ?? null,
          app.automationDriver,
          app.autoLaunchAllowed ? 1 : 0,
          app.launchCount,
          app.lastLaunchedAt,
          app.isRunning ? 1 : 0,
          app.verifiedOnHost ? 1 : 0,
        );
        updateAppMeta.run(app.webFallbackUrl ?? null, app.adapterId ?? null, app.id);
      }
    });
    txApps(DEFAULT_WINDOWS_APPS);

    const insertSkill = this.db.prepare(`
      INSERT OR IGNORE INTO app_skills (
        id, name, target_app, driver, description, trigger_examples_json,
        steps_json, built_in, enabled, execution_count, last_run_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
    `);
    const txSkills = this.db.transaction((skills: AppSkill[]) => {
      for (const s of skills) {
        insertSkill.run(
          s.id,
          s.name,
          s.targetApp,
          s.driver,
          s.description,
          JSON.stringify(s.triggerExamples),
          JSON.stringify(s.steps),
          s.builtIn ? 1 : 0,
          s.enabled ? 1 : 0,
          s.createdAt,
        );
      }
    });
    txSkills(DEFAULT_APP_SKILLS);

    const prefCount = this.db
      .prepare('SELECT COUNT(*) as count FROM memory_preferences')
      .get() as { count: number };
    if (prefCount.count === 0) {
      const insertPref = this.db.prepare(`
        INSERT OR IGNORE INTO memory_preferences (id, pref_key, pref_value, category, tags_json, expires_at, pinned, updated_at)
        VALUES (?, ?, ?, ?, ?, NULL, 1, ?)
      `);
      const txPrefs = this.db.transaction((prefs: MemoryPreference[]) => {
        for (const p of prefs) {
          insertPref.run(p.id, p.key, p.value, p.category, JSON.stringify(p.tags ?? []), p.updatedAt);
        }
      });
      txPrefs(DEFAULT_MEMORY_PREFERENCES);
    }
  }

  public checkIntegrity(): { ok: boolean; detail: string } {
    try {
      const row = this.db.prepare('SELECT 1 as ok').get() as { ok: number } | undefined;
      if (row?.ok === 1) {
        return { ok: true, detail: `SQLite WAL connected (${path.basename(this.dbPath)})` };
      }
      return { ok: false, detail: 'SQLite health probe returned unexpected result.' };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : 'SQLite connection check failed.',
      };
    }
  }

  public runWalCheckpoint(): string {
    this.db.pragma('wal_checkpoint(TRUNCATE)');
    return 'SQLite WAL checkpoint completed.';
  }

  public getPermissions(): PermissionSettings {
    const row = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get('permissions') as { value_json: string } | undefined;
    if (!row) return { ...DEFAULT_PERMISSION_SETTINGS };
    const parsed = JSON.parse(row.value_json) as Partial<PermissionSettings>;
    return {
      ...DEFAULT_PERMISSION_SETTINGS,
      ...parsed,
      scopes: {
        ...DEFAULT_PERMISSION_SETTINGS.scopes,
        ...(parsed.scopes ?? {}),
      },
    };
  }

  public updatePermissions(patch: Partial<PermissionSettings>): PermissionSettings {
    const current = this.getPermissions();
    const next: PermissionSettings = {
      ...current,
      ...patch,
      scopes: {
        ...current.scopes,
        ...(patch.scopes ?? {}),
      },
    };
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run('permissions', JSON.stringify(next), new Date().toISOString());
    return next;
  }

  public getApps(): InstalledAppRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM installed_apps ORDER BY is_running DESC, is_newly_discovered DESC, launch_count DESC, name ASC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      aliases: JSON.parse(String(row.aliases_json)) as string[],
      category: row.category as InstalledAppRecord['category'],
      executablePath: String(row.executable_path),
      appUserModelId: row.app_user_model_id ? String(row.app_user_model_id) : undefined,
      webFallbackUrl: row.web_fallback_url ? String(row.web_fallback_url) : undefined,
      adapterId: row.adapter_id ? String(row.adapter_id) : undefined,
      automationDriver: row.automation_driver as InstalledAppRecord['automationDriver'],
      autoLaunchAllowed: Number(row.auto_launch_allowed) === 1,
      launchCount: Number(row.launch_count),
      lastLaunchedAt: row.last_launched_at ? String(row.last_launched_at) : null,
      isRunning: Number(row.is_running) === 1,
      verifiedOnHost: Number(row.verified_on_host) === 1,
      discoverySource: (row.discovery_source ? String(row.discovery_source) : 'builtin') as AppDiscoverySource,
      discoveredAt: row.discovered_at ? String(row.discovered_at) : undefined,
      installedAt: row.installed_at ? String(row.installed_at) : null,
      iconPath: row.icon_path ? String(row.icon_path) : null,
      available: row.available === undefined || row.available === null ? true : Number(row.available) === 1,
      isNewlyDiscovered: Number(row.is_newly_discovered ?? 0) === 1,
    }));
  }

  public findAppByNameOrAlias(query: string): InstalledAppRecord | undefined {
    const match = resolveNaturalLanguageAppMatch(query, this.getApps());
    if (match.confidence === 'exact' || match.confidence === 'confident') {
      return match.matchedApp ?? undefined;
    }
    return undefined;
  }

  public searchApps(filter?: {
    query?: string;
    category?: string;
    recentlyInstalledOnly?: boolean;
  }): InstalledAppRecord[] {
    const all = this.getApps();
    const q = filter?.query?.trim().toLowerCase() ?? '';
    return all.filter((app) => {
      if (filter?.category && filter.category !== 'All' && app.category !== filter.category) {
        return false;
      }
      if (filter?.recentlyInstalledOnly && !app.isNewlyDiscovered) {
        const installedAtMs = app.installedAt ? Date.parse(app.installedAt) : NaN;
        const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        if (!Number.isFinite(installedAtMs) || installedAtMs < sevenDaysAgo) {
          return false;
        }
      }
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.category.toLowerCase().includes(q) ||
        app.executablePath.toLowerCase().includes(q) ||
        app.aliases.some((alias) => alias.toLowerCase().includes(q))
      );
    });
  }

  public updateAppPermission(appId: string, autoLaunchAllowed: boolean): InstalledAppRecord[] {
    this.db
      .prepare('UPDATE installed_apps SET auto_launch_allowed = ? WHERE id = ?')
      .run(autoLaunchAllowed ? 1 : 0, appId);
    return this.getApps();
  }

  public recordAppLaunch(appId: string): void {
    this.db
      .prepare(
        'UPDATE installed_apps SET launch_count = launch_count + 1, last_launched_at = ?, is_running = 1 WHERE id = ?',
      )
      .run(new Date().toISOString(), appId);
  }

  public getAppDiscoveryStatus(): AppDiscoveryStatus {
    const row = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get('app_discovery_status') as { value_json: string } | undefined;
    const apps = this.getApps();
    const defaults: AppDiscoveryStatus = {
      lastScannedAt: null,
      totalDiscovered: apps.length,
      verifiedCount: apps.filter((a) => a.verifiedOnHost).length,
      newlyDiscoveredCount: apps.filter((a) => a.isNewlyDiscovered).length,
      unavailableCount: apps.filter((a) => a.available === false).length,
      isScanning: false,
      lastError: null,
      sourcesChecked: [],
    };
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json) as Partial<AppDiscoveryStatus>;
      return {
        ...defaults,
        ...parsed,
        totalDiscovered: apps.length,
        verifiedCount: apps.filter((a) => a.verifiedOnHost).length,
        newlyDiscoveredCount: apps.filter((a) => a.isNewlyDiscovered).length,
        unavailableCount: apps.filter((a) => a.available === false).length,
        isScanning: false,
      };
    } catch {
      return defaults;
    }
  }

  public saveDiscoveredApps(apps: InstalledAppRecord[], status?: AppDiscoveryStatus): void {
    const upsertStmt = this.db.prepare(`
      INSERT INTO installed_apps (
        id, name, aliases_json, category, executable_path, app_user_model_id,
        web_fallback_url, adapter_id, automation_driver, auto_launch_allowed,
        launch_count, last_launched_at, is_running, verified_on_host,
        discovery_source, discovered_at, installed_at, icon_path, available, is_newly_discovered
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        aliases_json = excluded.aliases_json,
        category = excluded.category,
        executable_path = excluded.executable_path,
        app_user_model_id = excluded.app_user_model_id,
        web_fallback_url = COALESCE(excluded.web_fallback_url, installed_apps.web_fallback_url),
        adapter_id = COALESCE(excluded.adapter_id, installed_apps.adapter_id),
        is_running = excluded.is_running,
        verified_on_host = excluded.verified_on_host,
        discovery_source = excluded.discovery_source,
        discovered_at = COALESCE(installed_apps.discovered_at, excluded.discovered_at),
        installed_at = COALESCE(excluded.installed_at, installed_apps.installed_at),
        icon_path = COALESCE(excluded.icon_path, installed_apps.icon_path),
        available = excluded.available,
        is_newly_discovered = excluded.is_newly_discovered
    `);

    const tx = this.db.transaction((records: InstalledAppRecord[]) => {
      for (const app of records) {
        upsertStmt.run(
          app.id,
          app.name,
          JSON.stringify(app.aliases),
          app.category,
          app.executablePath,
          app.appUserModelId ?? null,
          app.webFallbackUrl ?? null,
          app.adapterId ?? null,
          app.automationDriver,
          app.autoLaunchAllowed ? 1 : 0,
          app.launchCount,
          app.lastLaunchedAt,
          app.isRunning ? 1 : 0,
          app.verifiedOnHost ? 1 : 0,
          app.discoverySource ?? 'builtin',
          app.discoveredAt ?? new Date().toISOString(),
          app.installedAt ?? null,
          app.iconPath ?? null,
          app.available === false ? 0 : 1,
          app.isNewlyDiscovered ? 1 : 0,
        );
      }
      if (status) {
        this.db
          .prepare('INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)')
          .run('app_discovery_status', JSON.stringify({ ...status, isScanning: false }), new Date().toISOString());
      }
    });
    tx(apps);
  }

  // --- Module 8: Reusable Skill Learning System ---
  public getSkills(): AppSkill[] {
    const rows = this.db
      .prepare('SELECT * FROM app_skills ORDER BY built_in DESC, execution_count DESC, created_at DESC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      targetApp: String(row.target_app),
      driver: row.driver as AppSkill['driver'],
      description: String(row.description),
      triggerExamples: JSON.parse(String(row.trigger_examples_json)) as string[],
      steps: JSON.parse(String(row.steps_json)) as AppSkill['steps'],
      builtIn: Number(row.built_in) === 1,
      enabled: Number(row.enabled) === 1,
      executionCount: Number(row.execution_count ?? 0),
      lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
      createdAt: String(row.created_at),
    }));
  }

  public createSkill(input: {
    name: string;
    targetApp: string;
    driver: AppSkill['driver'];
    description: string;
    triggerExamples: string[];
    steps?: AppSkillStepTemplate[];
  }): AppSkill {
    const steps: AppSkillStepTemplate[] =
      input.steps && input.steps.length > 0
        ? input.steps
        : [
            { tool: 'interact_with_app', description: `Launch or focus ${input.targetApp} via universal adapter` },
            { tool: 'read_ui_elements', description: `Inspect accessible controls inside ${input.targetApp}` },
          ];
    const skill: AppSkill = {
      id: `skill-${crypto.randomUUID().slice(0, 8)}`,
      name: input.name,
      targetApp: input.targetApp,
      driver: input.driver,
      description: input.description,
      triggerExamples: input.triggerExamples,
      steps,
      builtIn: false,
      enabled: true,
      executionCount: 0,
      lastRunAt: null,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(`
        INSERT INTO app_skills (
          id, name, target_app, driver, description, trigger_examples_json,
          steps_json, built_in, enabled, execution_count, last_run_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
      `)
      .run(
        skill.id,
        skill.name,
        skill.targetApp,
        skill.driver,
        skill.description,
        JSON.stringify(skill.triggerExamples),
        JSON.stringify(skill.steps),
        0,
        1,
        skill.createdAt,
      );
    return skill;
  }

  public updateSkill(
    skillId: string,
    patch: Partial<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      enabled: boolean;
    }>,
  ): AppSkill[] {
    const current = this.getSkills().find((s) => s.id === skillId);
    if (!current) return this.getSkills();

    this.db
      .prepare(`
        UPDATE app_skills
        SET name = ?, target_app = ?, driver = ?, description = ?, trigger_examples_json = ?, enabled = ?
        WHERE id = ?
      `)
      .run(
        patch.name ?? current.name,
        patch.targetApp ?? current.targetApp,
        patch.driver ?? current.driver,
        patch.description ?? current.description,
        JSON.stringify(patch.triggerExamples ?? current.triggerExamples),
        typeof patch.enabled === 'boolean' ? (patch.enabled ? 1 : 0) : current.enabled ? 1 : 0,
        skillId,
      );
    return this.getSkills();
  }

  public importSkills(
    items: Array<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      steps?: AppSkillStepTemplate[];
    }>,
  ): AppSkill[] {
    const created: AppSkill[] = [];
    for (const item of items) {
      created.push(this.createSkill(item));
    }
    return created;
  }

  public deleteSkill(skillId: string): AppSkill[] {
    this.db.prepare('DELETE FROM app_skills WHERE id = ? AND built_in = 0').run(skillId);
    return this.getSkills();
  }

  public recordSkillExecution(entry: {
    skillId: string;
    skillName: string;
    taskId: string | null;
    status: SkillExecutionRecord['status'];
    summary: string;
  }): SkillExecutionRecord {
    const now = new Date().toISOString();
    const record: SkillExecutionRecord = {
      id: `srun-${crypto.randomUUID().slice(0, 8)}`,
      skillId: entry.skillId,
      skillName: entry.skillName,
      taskId: entry.taskId,
      status: entry.status,
      summary: entry.summary,
      executedAt: now,
    };
    this.db
      .prepare('UPDATE app_skills SET execution_count = execution_count + 1, last_run_at = ? WHERE id = ?')
      .run(now, entry.skillId);
    this.db
      .prepare(`
        INSERT INTO skill_runs (id, skill_id, skill_name, task_id, status, summary, executed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(record.id, record.skillId, record.skillName, record.taskId, record.status, record.summary, record.executedAt);
    return record;
  }

  public getSkillRuns(limit = 20): SkillExecutionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skill_runs ORDER BY executed_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      skillId: String(row.skill_id),
      skillName: String(row.skill_name),
      taskId: row.task_id ? String(row.task_id) : null,
      status: row.status as SkillExecutionRecord['status'],
      summary: String(row.summary),
      executedAt: String(row.executed_at),
    }));
  }

  // --- Module 3: Advanced Long-Term Memory ---
  public pruneExpiredMemories(): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('DELETE FROM memory_preferences WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(now);
    return res.changes;
  }

  public getPreferences(): MemoryPreference[] {
    this.pruneExpiredMemories();
    const rows = this.db
      .prepare('SELECT * FROM memory_preferences ORDER BY pinned DESC, updated_at DESC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      key: String(row.pref_key),
      value: String(row.pref_value),
      category: row.category as MemoryPreference['category'],
      tags: row.tags_json ? (JSON.parse(String(row.tags_json)) as string[]) : [],
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      pinned: Number(row.pinned ?? 0) === 1,
      updatedAt: String(row.updated_at),
    }));
  }

  public searchMemories(query: string, category?: string): MemoryPreference[] {
    this.pruneExpiredMemories();
    const q = query.trim().toLowerCase();
    return this.getPreferences().filter((mem) => {
      if (category && category !== 'all' && mem.category !== category) return false;
      if (!q) return true;
      return (
        mem.key.toLowerCase().includes(q) ||
        mem.value.toLowerCase().includes(q) ||
        mem.category.toLowerCase().includes(q) ||
        (mem.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }

  public retrieveRelevantMemories(command: string, limit = 6): MemoryPreference[] {
    const all = this.getPreferences();
    const tokens = command
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 3);

    const scored = all.map((mem) => {
      const hay = `${mem.key} ${mem.value} ${mem.category} ${(mem.tags ?? []).join(' ')}`.toLowerCase();
      let score = mem.pinned ? 2 : 0;
      if (mem.category === 'custom_instruction') score += 3;
      for (const token of tokens) {
        if (hay.includes(token)) score += 4;
      }
      return { mem, score };
    });

    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((s) => s.mem);
  }

  public upsertPreference(input: {
    key: string;
    value: string;
    category: MemoryPreference['category'];
    expiresAt?: string | null;
    pinned?: boolean;
  }): MemoryPreference[] {
    if (containsSensitiveSecret(`${input.key}=${input.value}`)) {
      throw new Error('Sensitive passwords, API keys, or authentication tokens cannot be saved in long-term memory.');
    }

    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM memory_preferences WHERE pref_key = ?')
      .get(input.key) as { id: string } | undefined;

    if (existing) {
      this.db
        .prepare(
          'UPDATE memory_preferences SET pref_value = ?, category = ?, expires_at = ?, pinned = ?, updated_at = ? WHERE id = ?',
        )
        .run(
          input.value,
          input.category,
          input.expiresAt ?? null,
          input.pinned ? 1 : 0,
          now,
          existing.id,
        );
    } else {
      this.db
        .prepare(
          'INSERT INTO memory_preferences (id, pref_key, pref_value, category, tags_json, expires_at, pinned, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `pref-${crypto.randomUUID().slice(0, 8)}`,
          input.key,
          input.value,
          input.category,
          JSON.stringify([]),
          input.expiresAt ?? null,
          input.pinned ? 1 : 0,
          now,
        );
    }
    return this.getPreferences();
  }

  public deletePreference(prefId: string): MemoryPreference[] {
    this.db.prepare('DELETE FROM memory_preferences WHERE id = ?').run(prefId);
    return this.getPreferences();
  }

  // --- Task History ---
  public saveTask(task: AgentTask): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO task_history (id, task_json, created_at, updated_at) VALUES (?, ?, ?, ?)',
      )
      .run(task.id, JSON.stringify(task), task.createdAt, task.updatedAt);
  }

  public getTaskById(taskId: string): AgentTask | null {
    const row = this.db
      .prepare('SELECT task_json FROM task_history WHERE id = ?')
      .get(taskId) as { task_json: string } | undefined;
    return row ? (JSON.parse(row.task_json) as AgentTask) : null;
  }

  public getRecentTasks(limit = 25): AgentTask[] {
    const rows = this.db
      .prepare('SELECT task_json FROM task_history ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{ task_json: string }>;
    return rows.map((r) => JSON.parse(r.task_json) as AgentTask);
  }

  public clearTaskHistory(): void {
    this.db.prepare('DELETE FROM task_history').run();
  }

  // --- System Change Audit Log ---
  public logSystemChange(entry: {
    tool: ToolName;
    actionSummary: string;
    status: StepStatus;
    resultMessage: string;
  }): SystemChangeLogEntry {
    const record: SystemChangeLogEntry = {
      id: `syslog-${crypto.randomUUID().slice(0, 8)}`,
      tool: entry.tool,
      actionSummary: entry.actionSummary,
      status: entry.status,
      resultMessage: entry.resultMessage,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        'INSERT INTO system_change_logs (id, tool, action_summary, status, result_message, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        record.id,
        record.tool,
        record.actionSummary,
        record.status,
        record.resultMessage,
        record.createdAt,
      );
    return record;
  }

  public getSystemLogs(limit = 30): SystemChangeLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM system_change_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tool: row.tool as ToolName,
      actionSummary: String(row.action_summary),
      status: row.status as StepStatus,
      resultMessage: String(row.result_message),
      createdAt: String(row.created_at),
    }));
  }

  // --- Module 7: Background Agent & Scheduler ---
  public createScheduledTask(input: {
    title: string;
    command: string;
    taskType: 'reminder' | 'workflow';
    frequency: ScheduleFrequency;
    scheduleLabel: string;
    nextRunAt: string;
    windowsTaskHint: string;
  }): ScheduledTaskRecord {
    const record: ScheduledTaskRecord = {
      id: `sched-${crypto.randomUUID().slice(0, 8)}`,
      title: input.title,
      command: input.command,
      taskType: input.taskType,
      frequency: input.frequency,
      scheduleLabel: input.scheduleLabel,
      nextRunAt: input.nextRunAt,
      lastRunAt: null,
      runCount: 0,
      status: 'active',
      lastResult: null,
      windowsTaskHint: input.windowsTaskHint,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(`
        INSERT INTO scheduled_tasks (
          id, title, command, task_type, frequency, schedule_label, next_run_at,
          last_run_at, run_count, status, last_result, windows_task_hint, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, 'active', NULL, ?, ?)
      `)
      .run(
        record.id,
        record.title,
        record.command,
        record.taskType,
        record.frequency,
        record.scheduleLabel,
        record.nextRunAt,
        record.windowsTaskHint,
        record.createdAt,
      );
    return record;
  }

  public getScheduledTasks(): ScheduledTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      command: String(row.command),
      taskType: row.task_type as ScheduledTaskRecord['taskType'],
      frequency: row.frequency as ScheduleFrequency,
      scheduleLabel: String(row.schedule_label),
      nextRunAt: String(row.next_run_at),
      lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
      runCount: Number(row.run_count ?? 0),
      status: row.status as ScheduledTaskRecord['status'],
      lastResult: row.last_result ? String(row.last_result) : null,
      windowsTaskHint: String(row.windows_task_hint),
      createdAt: String(row.created_at),
    }));
  }

  public updateScheduledTask(
    taskId: string,
    patch: Partial<Pick<ScheduledTaskRecord, 'status' | 'nextRunAt' | 'lastRunAt' | 'runCount' | 'lastResult'>>,
  ): ScheduledTaskRecord[] {
    const current = this.getScheduledTasks().find((t) => t.id === taskId);
    if (!current) return this.getScheduledTasks();
    this.db
      .prepare(`
        UPDATE scheduled_tasks
        SET status = ?, next_run_at = ?, last_run_at = ?, run_count = ?, last_result = ?
        WHERE id = ?
      `)
      .run(
        patch.status ?? current.status,
        patch.nextRunAt ?? current.nextRunAt,
        patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
        patch.runCount ?? current.runCount,
        patch.lastResult !== undefined ? patch.lastResult : current.lastResult,
        taskId,
      );
    return this.getScheduledTasks();
  }

  public deleteScheduledTask(taskId: string): ScheduledTaskRecord[] {
    this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(taskId);
    return this.getScheduledTasks();
  }

  public addNotification(entry: {
    scheduledTaskId: string | null;
    title: string;
    message: string;
    severity: BackgroundNotification['severity'];
  }): BackgroundNotification {
    const record: BackgroundNotification = {
      id: `notif-${crypto.randomUUID().slice(0, 8)}`,
      scheduledTaskId: entry.scheduledTaskId,
      title: entry.title,
      message: entry.message,
      severity: entry.severity,
      read: false,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(`
        INSERT INTO background_notifications (id, scheduled_task_id, title, message, severity, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `)
      .run(record.id, record.scheduledTaskId, record.title, record.message, record.severity, record.createdAt);
    return record;
  }

  public getNotifications(limit = 20): BackgroundNotification[] {
    const rows = this.db
      .prepare('SELECT * FROM background_notifications ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      scheduledTaskId: row.scheduled_task_id ? String(row.scheduled_task_id) : null,
      title: String(row.title),
      message: String(row.message),
      severity: row.severity as BackgroundNotification['severity'],
      read: Number(row.is_read) === 1,
      createdAt: String(row.created_at),
    }));
  }

  public markNotificationsRead(): BackgroundNotification[] {
    this.db.prepare('UPDATE background_notifications SET is_read = 1').run();
    return this.getNotifications();
  }

  // --- Module 10: Opt-In Clipboard History ---
  public addClipboardItem(item: {
    contentType: ClipboardItemRecord['contentType'];
    content: string;
    detectedLanguage?: string | null;
  }): ClipboardItemRecord | null {
    const perms = this.getPermissions();
    if (!perms.clipboardHistoryEnabled) {
      return null;
    }
    if (containsSensitiveSecret(item.content)) {
      return null;
    }
    const record: ClipboardItemRecord = {
      id: `clip-${crypto.randomUUID().slice(0, 8)}`,
      contentType: item.contentType,
      preview: item.content.replace(/\s+/g, ' ').slice(0, 120),
      content: item.content.slice(0, 16000),
      detectedLanguage: item.detectedLanguage ?? null,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(`
        INSERT INTO clipboard_history (id, content_type, preview, content, detected_language, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(record.id, record.contentType, record.preview, record.content, record.detectedLanguage, record.createdAt);
    return record;
  }

  public getClipboardHistory(limit = 15): ClipboardItemRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM clipboard_history ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      contentType: row.content_type as ClipboardItemRecord['contentType'],
      preview: String(row.preview),
      content: String(row.content),
      detectedLanguage: row.detected_language ? String(row.detected_language) : null,
      createdAt: String(row.created_at),
    }));
  }

  public clearClipboardHistory(): void {
    this.db.prepare('DELETE FROM clipboard_history').run();
  }

  // --- Module 11: Self-Diagnostics Events ---
  public logDiagnosticEvent(entry: {
    component: string;
    severity: DiagnosticEvent['severity'];
    message: string;
    likelyCause: string;
    recoveryAction: string;
    recovered: boolean;
  }): DiagnosticEvent {
    const record: DiagnosticEvent = {
      id: `diag-${crypto.randomUUID().slice(0, 8)}`,
      component: entry.component,
      severity: entry.severity,
      message: entry.message,
      likelyCause: entry.likelyCause,
      recoveryAction: entry.recoveryAction,
      recovered: entry.recovered,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(`
        INSERT INTO diagnostic_events (id, component, severity, message, likely_cause, recovery_action, recovered, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.component,
        record.severity,
        record.message,
        record.likelyCause,
        record.recoveryAction,
        record.recovered ? 1 : 0,
        record.createdAt,
      );
    return record;
  }

  public getDiagnosticEvents(limit = 20): DiagnosticEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM diagnostic_events ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      component: String(row.component),
      severity: row.severity as DiagnosticEvent['severity'],
      message: String(row.message),
      likelyCause: String(row.likely_cause),
      recoveryAction: String(row.recovery_action),
      recovered: Number(row.recovered) === 1,
      createdAt: String(row.created_at),
    }));
  }

  public close(): void {
    this.db.close();
  }
}
