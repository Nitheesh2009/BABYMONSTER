import crypto from 'node:crypto';
import type {
  AgentActivityEntry,
  AgentRole,
  AgentTask,
  AppDiscoveryStatus,
  AppSkill,
  BrowserCommandRequest,
  BrowserInstallationStatus,
  ClipboardItemRecord,
  ExecutionStep,
  InstalledAppRecord,
  ResearchReport,
  RuntimeEnvironment,
  ScheduleFrequency,
  SupportedBrowserId,
  SystemSnapshot,
  SystemStatusSnapshot,
  ToolName,
  VerificationReport,
} from '../shared/types';
import { UNIVERSAL_APP_ADAPTERS } from '../shared/defaultData';
import { resolveNaturalLanguageAppMatch } from '../shared/appDiscoveryUtils';
import {
  getBrowserDisplayName,
  resolveAppGroupSelection,
  type AppGroupFilter,
} from '../shared/applicationCommandResolver';
import { containsSensitiveSecret, evaluateActionPolicy } from '../shared/policy';
import { validateToolCall } from '../shared/toolSchemas';
import {
  analyzeClipboardWithGemini,
  analyzeCodeWithGemini,
  analyzeScreenImageWithGemini,
  classifyGeminiError,
  formatGeminiErrorMessage,
  geminiQuotaRouter,
  GeminiRoutedError,
  isGeminiConfigured,
  planCommandWithGemini,
  summarizeDocumentWithGemini,
} from './geminiClient';
import { discoverInstalledWindowsAppsDetailed } from '../../electron/services/windowsAppDiscovery';
import { WindowsAppLauncher } from '../../electron/services/windowsAppLauncher';
import { BrowserAutomationManager } from '../../electron/services/browserAutomationManager';
import { WorkspaceFileService } from './fileService';
import { BabymonsterMemoryDb } from './memoryDb';
import { CodingAgentService } from './codingAgent';
import { ResearchAgentService } from './researchAgent';
import { SchedulerService } from './schedulerService';
import { DiagnosticsService } from './diagnosticsService';
import {
  abortAllWindowsAutomation,
  inspectWindowsUiElements,
  invokeWindowsUiElement,
  listRunningWindowsApps,
  manageWindowsWindow,
  performWindowsMouseAction,
  sendWindowsKeyboardInput,
} from '../../electron/services/windowsAutomation';
import {
  SystemControlService,
  WINDOWS_SETTINGS_URI_MAP,
} from '../../electron/services/systemControlService';
import { executeUniversalAppInteraction } from '../../electron/services/appAdapters';
import {
  findAndClickUiWithVerification,
  observeWindowsScreen,
} from '../../electron/services/screenAwarenessService';
import {
  classifyClipboardContent,
  readHostClipboard,
  readHostClipboardImage,
  writeHostClipboard,
} from '../../electron/services/clipboardService';

export interface AgentEngineOptions {
  runtime: RuntimeEnvironment;
  memoryDb: BabymonsterMemoryDb;
  fileService: WorkspaceFileService;
  systemControl?: SystemControlService;
  appLauncher?: WindowsAppLauncher;
  browserManager?: BrowserAutomationManager;
  disableBackgroundTimer?: boolean;
  onNotification?: (
    title: string,
    message: string,
    severity: 'info' | 'warning' | 'action_required',
  ) => void;
}

interface WorkflowContext {
  lastResearchReport?: ResearchReport;
  lastResearchMarkdown?: string;
  lastResearchFile?: string;
  lastClipboardText?: string;
  lastReadFilePath?: string;
  lastReadFileContent?: string;
}

const SYSTEM_TOOLS: ReadonlySet<ToolName> = new Set([
  'control_wifi',
  'forget_wifi_network',
  'control_bluetooth',
  'remove_bluetooth_device',
  'control_display',
  'control_audio',
  'system_power',
  'control_input_device',
  'open_windows_settings',
  'system_diagnostics',
]);

function describeStepTitle(tool: ToolName, args: Record<string, unknown>): string {
  switch (tool) {
    case 'run_web_research':
      return `Research "${String(args.topic ?? 'topic').slice(0, 56)}"`;
    case 'discover_projects':
      return 'Discover workspace coding projects';
    case 'inspect_project':
      return `Inspect project "${String(args.projectPath ?? '.')}"`;
    case 'modify_file_with_backup':
      return `Update "${String(args.filePath ?? 'file')}" (with backup)`;
    case 'run_project_tests':
      return `Run verified tests in "${String(args.projectPath ?? '.')}"`;
    case 'analyze_code':
      return `${String(args.task ?? 'Analyze')} "${String(args.filePath ?? 'file')}"`;
    case 'observe_screen':
      return `Observe screen (${String(args.appName ?? 'active window')})`;
    case 'find_and_click_ui':
      return `Observe & click "${String(args.elementName ?? 'control')}"`;
    case 'save_memory':
      return `Save memory "${String(args.key ?? 'preference')}"`;
    case 'search_memory':
      return `Search long-term memory${args.query ? `: "${String(args.query)}"` : ''}`;
    case 'schedule_task':
      return `Schedule "${String(args.title ?? 'task')}" (${String(args.scheduleLabel ?? args.frequency ?? 'once')})`;
    case 'save_workflow_as_skill':
      return `Save reusable skill "${String(args.name ?? 'skill')}"`;
    case 'read_clipboard':
      return 'Read Windows clipboard';
    case 'write_clipboard':
      return `Copy text to clipboard (${String(args.text ?? '').length} chars)`;
    case 'analyze_clipboard':
      return 'Analyze clipboard content';
    case 'interact_with_app': {
      const app = String(args.appName ?? 'application');
      const act = String(args.action ?? 'open');
      if (act === 'ask_prompt') return `Ask ${app}: "${String(args.promptOrText ?? '').slice(0, 48)}"`;
      if (act === 'type_message') return `Compose message in ${app}`;
      if (act === 'media_control') return `Control ${app} playback (${String(args.targetElement ?? 'Play')})`;
      return `${act.replace(/_/g, ' ')} in ${app}`;
    }
    case 'control_wifi':
      return `Wi-Fi: ${String(args.action ?? 'status').replace(/_/g, ' ')}${args.networkName ? ` (${String(args.networkName)})` : ''}`;
    case 'forget_wifi_network':
      return `Forget Wi-Fi network "${String(args.networkName ?? '')}"`;
    case 'control_bluetooth':
      return `Bluetooth: ${String(args.action ?? 'status').replace(/_/g, ' ')}${args.deviceName ? ` (${String(args.deviceName)})` : ''}`;
    case 'remove_bluetooth_device':
      return `Remove Bluetooth device "${String(args.deviceName ?? '')}"`;
    case 'control_display':
      return args.action === 'set_brightness'
        ? `Set screen brightness to ${String(args.percent ?? 50)}%`
        : `Display: ${String(args.action ?? 'status').replace(/_/g, ' ')}`;
    case 'control_audio':
      return args.action === 'set_volume'
        ? `Set system volume to ${String(args.percent ?? 50)}%`
        : `Audio: ${String(args.action ?? 'status').replace(/_/g, ' ')}${args.deviceName ? ` (${String(args.deviceName)})` : ''}`;
    case 'system_power':
      return `Power: ${String(args.action ?? 'battery_status').replace(/_/g, ' ')}`;
    case 'control_input_device':
      return `Input device: ${String(args.action ?? 'settings').replace(/_/g, ' ')}${args.languageTag ? ` (${String(args.languageTag)})` : ''}`;
    case 'open_windows_settings': {
      const page = String(args.page ?? 'main') as keyof typeof WINDOWS_SETTINGS_URI_MAP;
      return `Open ${WINDOWS_SETTINGS_URI_MAP[page]?.label ?? 'Windows Settings'}`;
    }
    case 'system_diagnostics':
      return `System diagnostics: ${String(args.action ?? 'system_usage').replace(/_/g, ' ')}`;
    case 'launch_application':
      return `Open ${String(args.appName ?? 'application')}`;
    case 'launch_applications': {
      const names = Array.isArray(args.appNames) ? args.appNames.map(String) : [];
      if (names.length > 0) {
        return `Open ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` (+${names.length - 4} more)` : ''}`;
      }
      if (args.group) return `Open ${String(args.group).replace(/_/g, ' ')} apps`;
      if (args.category) return `Open ${String(args.category)} apps`;
      return 'Launch multiple applications';
    }
    case 'close_application':
      return `Close ${String(args.appName ?? 'application')}`;
    case 'switch_application':
      return `Switch to ${String(args.appName ?? 'application')}`;
    case 'manage_window':
      return `${String(args.action ?? 'Manage')} ${String(args.appName ?? 'window')}`;
    case 'list_running_applications':
      return 'Detect running Windows applications';
    case 'refresh_installed_apps':
      return 'Refresh installed Windows applications';
    case 'search_installed_apps':
      return args.recentlyInstalledOnly
        ? 'Find recently installed applications'
        : `Search installed applications${args.query ? `: "${String(args.query)}"` : ''}`;
    case 'type_text':
      return `Type text (${String(args.text ?? '').length} chars)`;
    case 'press_shortcut':
      return `Press shortcut ${String(args.keys ?? '')}`;
    case 'click_ui_element':
      return `Click "${String(args.elementName ?? 'control')}" via UI Automation`;
    case 'read_ui_elements':
      return `Inspect UI elements in ${String(args.appName ?? 'active window')}`;
    case 'mouse_action':
      return `Mouse ${String(args.action ?? 'action')}`;
    case 'browser_navigate':
      return `Navigate ${getBrowserDisplayName((args.browser as SupportedBrowserId) ?? 'chrome')} to ${String(args.url ?? '')}`;
    case 'browser_search':
      return `Search "${String(args.query ?? '')}" in ${getBrowserDisplayName((args.browser as SupportedBrowserId) ?? 'chrome')}`;
    case 'browser_control': {
      const bLabel = getBrowserDisplayName((args.browser as SupportedBrowserId) ?? 'chrome');
      const op = String(args.operation ?? 'open');
      const urls = Array.isArray(args.urls) ? args.urls.map(String) : [];
      if (op === 'open_tabs' && urls.length > 0) {
        return `Open ${urls.length} tab(s) in ${bLabel}: ${urls.slice(0, 3).join(', ')}${urls.length > 3 ? ` (+${urls.length - 3})` : ''}`;
      }
      if (op === 'new_window') {
        return `Open new ${bLabel} window${urls.length > 0 ? ` (${urls.slice(0, 2).join(', ')})` : ''}`;
      }
      if (op === 'search') return `Search "${String(args.query ?? '')}" in ${bLabel}`;
      if (op === 'list_tabs') return `List open tabs in ${bLabel}`;
      if (op === 'find_tab') return `Find "${String(args.tabQuery ?? args.query ?? '')}" tab in ${bLabel}`;
      if (op === 'switch_tab') return `Switch to "${String(args.tabQuery ?? args.query ?? '')}" tab in ${bLabel}`;
      if (op === 'close_tab') return `Close "${String(args.tabQuery ?? args.query ?? '')}" tab in ${bLabel}`;
      return `Open ${bLabel}`;
    }
    case 'create_folder':
      return `Create folder "${String(args.folderPath ?? '')}"`;
    case 'create_file':
      return `Create file "${String(args.filePath ?? '')}"`;
    case 'read_file':
      return `Read file "${String(args.filePath ?? '')}"`;
    case 'summarize_document':
      return `Summarize document "${String(args.filePath ?? '')}"`;
    case 'list_folder':
      return `List folder "${String(args.folderPath ?? '.')}"`;
    case 'search_files':
      return `Search workspace for "${String(args.query ?? '')}"`;
    case 'rename_file':
      return `Rename "${String(args.sourcePath ?? '')}" to "${String(args.targetPath ?? '')}"`;
    case 'open_path':
      return `Open "${String(args.targetPath ?? '')}" in File Explorer`;
    case 'delete_file':
      return `Delete "${String(args.filePath ?? '')}"`;
    case 'send_message':
      return `Send message to ${String(args.recipient ?? 'recipient')}`;
    case 'install_software':
      return `Install "${String(args.packageName ?? 'package')}"`;
    case 'complete_purchase':
      return `Complete purchase at ${String(args.merchant ?? 'merchant')}`;
  }
}

export class BabymonsterAgentEngine {
  private readonly runtime: RuntimeEnvironment;
  private readonly memoryDb: BabymonsterMemoryDb;
  private readonly fileService: WorkspaceFileService;
  private readonly systemControl: SystemControlService;
  public readonly appLauncher: WindowsAppLauncher;
  public readonly browserManager: BrowserAutomationManager;
  public readonly codingAgent: CodingAgentService;
  public readonly researchAgent: ResearchAgentService;
  public readonly scheduler: SchedulerService;
  public readonly diagnostics: DiagnosticsService;
  private activeTask: AgentTask | null = null;
  private activeAbortController: AbortController | null = null;
  private activeRescanPromise: Promise<{ apps: InstalledAppRecord[]; status: AppDiscoveryStatus }> | null = null;
  private isScanningApps = false;

  constructor(options: AgentEngineOptions) {
    this.runtime = options.runtime;
    this.memoryDb = options.memoryDb;
    this.fileService = options.fileService;
    this.systemControl = options.systemControl ?? new SystemControlService();
    this.appLauncher = options.appLauncher ?? new WindowsAppLauncher();
    this.browserManager = options.browserManager ?? new BrowserAutomationManager();
    this.codingAgent = new CodingAgentService(this.fileService);
    this.researchAgent = new ResearchAgentService(this.fileService);
    this.diagnostics = new DiagnosticsService(this.memoryDb, this.systemControl, this.runtime);
    this.scheduler = new SchedulerService(
      this.memoryDb,
      async (scheduled) => {
        const task = await this.executeCommand(scheduled.command, 'scheduler');
        return { status: task.status, summary: task.summary };
      },
      options.onNotification,
    );

    if (!options.disableBackgroundTimer) {
      this.scheduler.start(30_000);
    }

    const recent = this.memoryDb.getRecentTasks(1);
    if (recent.length > 0 && recent[0].status === 'awaiting_confirmation') {
      this.activeTask = recent[0];
    }
  }

  public shutdown(): void {
    this.scheduler.stop();
  }

  public async rescanInstalledApps(): Promise<{ apps: InstalledAppRecord[]; status: AppDiscoveryStatus }> {
    if (this.activeRescanPromise) {
      return this.activeRescanPromise;
    }
    this.isScanningApps = true;
    this.activeRescanPromise = (async () => {
      try {
        const existing = this.memoryDb.getApps();
        const detailed = await discoverInstalledWindowsAppsDetailed(existing);
        this.memoryDb.saveDiscoveredApps(detailed.apps, detailed.status);
        const persistedApps = this.memoryDb.getApps();
        const persistedStatus = this.memoryDb.getAppDiscoveryStatus();
        return { apps: persistedApps, status: persistedStatus };
      } finally {
        this.isScanningApps = false;
        this.activeRescanPromise = null;
      }
    })();
    return this.activeRescanPromise;
  }

  public async getSystemStatus(forceRefresh = false): Promise<SystemStatusSnapshot> {
    return this.systemControl.collectSystemStatus(forceRefresh);
  }

  public async getBrowserStatuses(forceRefresh = false): Promise<BrowserInstallationStatus[]> {
    return this.browserManager.getBrowserStatuses(forceRefresh);
  }

  public async executeDirectBrowserAction(req: BrowserCommandRequest): Promise<AgentTask> {
    return this.executeDirectSystemAction('browser_control', req as unknown as Record<string, unknown>);
  }

  public async getSnapshot(forceStatusRefresh = false): Promise<SystemSnapshot> {
    const [systemStatus, health, browsers] = await Promise.all([
      this.systemControl.collectSystemStatus(forceStatusRefresh),
      this.diagnostics.collectHealthReport(),
      this.browserManager.getBrowserStatuses(forceStatusRefresh),
    ]);
    const permissions = this.memoryDb.getPermissions();
    const appDiscovery = {
      ...this.memoryDb.getAppDiscoveryStatus(),
      isScanning: this.isScanningApps,
    };
    const routingMode =
      permissions.modelRoutingMode ??
      (permissions.reasoningModel === 'gemini-4-hydrogen' ? 'prefer_hydrogen' : 'auto');

    return {
      runtime: this.runtime,
      platform: process.platform,
      geminiConfigured: isGeminiConfigured(),
      workspaceRoot: this.fileService.workspaceRoot,
      sqlitePath: this.memoryDb.dbPath,
      activeTask: this.activeTask,
      recentTasks: this.memoryDb.getRecentTasks(25),
      apps: this.memoryDb.getApps(),
      appDiscovery,
      browsers,
      geminiStatus: geminiQuotaRouter.getStatus(isGeminiConfigured(), routingMode),
      adapters: UNIVERSAL_APP_ADAPTERS,
      skills: this.memoryDb.getSkills(),
      skillRuns: this.memoryDb.getSkillRuns(20),
      preferences: this.memoryDb.getPreferences(),
      permissions,
      workspaceFiles: this.fileService.listAllWorkspaceEntries(),
      discoveredProjects: this.codingAgent.discoverProjects(),
      fileBackups: this.codingAgent.listBackups(),
      scheduledTasks: this.memoryDb.getScheduledTasks(),
      notifications: this.memoryDb.getNotifications(20),
      clipboardHistory: this.memoryDb.getClipboardHistory(15),
      systemStatus,
      systemLogs: this.memoryDb.getSystemLogs(25),
      health,
    };
  }

  private upsertAgentActivity(
    task: AgentTask,
    agent: AgentRole,
    status: AgentActivityEntry['status'],
    summary: string,
    stepIndex?: number,
  ): void {
    const list = task.agentActivities ?? [];
    const existing = list.find((a) => a.agent === agent);
    const now = new Date().toISOString();
    if (existing) {
      existing.status = status;
      existing.summary = summary;
      existing.updatedAt = now;
      if (stepIndex !== undefined && !existing.stepIndices.includes(stepIndex)) {
        existing.stepIndices.push(stepIndex);
      }
    } else {
      list.push({
        agent,
        status,
        summary,
        stepIndices: stepIndex !== undefined ? [stepIndex] : [],
        updatedAt: now,
      });
    }
    task.agentActivities = list;
  }

  private buildVerificationReport(task: AgentTask): VerificationReport {
    const verifiedSteps = task.steps.filter((s) => s.status === 'verified').length;
    const hostPendingSteps = task.steps.filter((s) => s.status === 'requires_windows_host').length;
    const failedSteps = task.steps.filter((s) => s.status === 'failed' || s.status === 'rejected').length;
    const awaitingSteps = task.steps.filter((s) => s.status === 'awaiting_confirmation').length;
    const stoppedSteps = task.steps.filter((s) => s.status === 'stopped').length;

    const notes: string[] = [];
    if (verifiedSteps > 0) {
      notes.push(`Verified ${verifiedSteps} live step(s) with explicit post-action checks.`);
    }
    if (hostPendingSteps > 0) {
      notes.push(`${hostPendingSteps} Windows-native step(s) validated and awaiting local Windows 11 Electron runtime.`);
    }
    if (failedSteps > 0) {
      notes.push(`${failedSteps} step(s) failed or were declined; task was not marked verified.`);
    }
    if (task.researchReport) {
      notes.push(
        `Research report verified with ${task.researchReport.sources.length} real Google Search grounding source(s)${task.researchReport.savedFilePath ? ` and saved to "${task.researchReport.savedFilePath}"` : ''}.`,
      );
    }

    let verdict: VerificationReport['verdict'] = 'verified';
    if (awaitingSteps > 0) verdict = 'awaiting_confirmation';
    else if (stoppedSteps > 0 || task.status === 'stopped') verdict = 'stopped';
    else if (failedSteps > 0 || task.status === 'failed') verdict = 'failed';
    else if (hostPendingSteps > 0) verdict = 'partial';

    if (verdict === 'failed' && notes.length === 0) {
      notes.push(`Task failed before completing verification: ${task.summary.slice(0, 180)}`);
    }

    const report: VerificationReport = {
      verdict,
      checkedSteps: task.steps.length,
      verifiedSteps,
      hostPendingSteps,
      failedSteps: failedSteps > 0 ? failedSteps : verdict === 'failed' ? Math.max(1, task.steps.length) : 0,
      notes: notes.length > 0 ? notes : ['No execution steps required verification.'],
      verifiedAt: new Date().toISOString(),
    };

    this.upsertAgentActivity(
      task,
      'verification',
      verdict === 'failed' ? 'failed' : verdict === 'partial' || verdict === 'awaiting_confirmation' ? 'warning' : 'completed',
      notes[0] ?? `Verdict: ${verdict}`,
    );

    return report;
  }

  public emergencyStop(): { stopped: boolean; task: AgentTask | null; message: string } {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    abortAllWindowsAutomation();

    if (
      this.activeTask &&
      (this.activeTask.status === 'executing' ||
        this.activeTask.status === 'planning' ||
        this.activeTask.status === 'awaiting_confirmation')
    ) {
      const now = new Date().toISOString();
      for (const step of this.activeTask.steps) {
        if (
          step.status === 'planned' ||
          step.status === 'running' ||
          step.status === 'awaiting_confirmation'
        ) {
          step.status = 'stopped';
          step.verification = 'Halted immediately by Emergency STOP.';
          step.completedAt = now;
        }
      }
      this.activeTask.status = 'stopped';
      this.activeTask.pendingConfirmation = null;
      this.activeTask.verificationReport = this.buildVerificationReport(this.activeTask);
      this.activeTask.summary = 'Automation halted immediately via Emergency STOP.';
      this.activeTask.spokenResponse = 'Emergency stop activated. All active automation has been halted.';
      this.activeTask.updatedAt = now;
      this.memoryDb.saveTask(this.activeTask);
    }

    return {
      stopped: true,
      task: this.activeTask,
      message: 'Emergency stop completed. No automation is running.',
    };
  }

  public cancelActiveTask(): { cancelled: boolean; task: AgentTask | null; message: string } {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    if (!this.activeTask) {
      return { cancelled: false, task: null, message: 'No active task to cancel.' };
    }
    if (
      this.activeTask.status === 'executing' ||
      this.activeTask.status === 'planning' ||
      this.activeTask.status === 'awaiting_confirmation'
    ) {
      const now = new Date().toISOString();
      for (const step of this.activeTask.steps) {
        if (step.status === 'planned' || step.status === 'running' || step.status === 'awaiting_confirmation') {
          step.status = 'stopped';
          step.verification = 'Cancelled by user.';
          step.completedAt = now;
        }
      }
      this.activeTask.status = 'stopped';
      this.activeTask.pendingConfirmation = null;
      this.activeTask.verificationReport = this.buildVerificationReport(this.activeTask);
      this.activeTask.summary = 'Task cancelled at your request.';
      this.activeTask.spokenResponse = 'Task cancelled.';
      this.activeTask.updatedAt = now;
      this.memoryDb.saveTask(this.activeTask);
      return { cancelled: true, task: this.activeTask, message: 'Active task cancelled.' };
    }
    return { cancelled: false, task: this.activeTask, message: 'Current task has already finished.' };
  }

  public saveTaskAsSkill(params: {
    taskId: string;
    name: string;
    triggerPhrase: string;
    description?: string;
  }): AppSkill {
    const task =
      (this.activeTask?.id === params.taskId ? this.activeTask : null) ??
      this.memoryDb.getTaskById(params.taskId);
    if (!task) {
      throw new Error('Task not found to convert into a skill.');
    }

    const stepTemplates = task.steps.map((s) => ({
      tool: s.tool,
      description: s.title,
      defaultArgs: s.args,
    }));

    const driver: AppSkill['driver'] = task.steps.some((s) => s.tool === 'browser_navigate' || s.tool === 'browser_search')
      ? 'playwright'
      : task.steps.every((s) => s.agentRole === 'file' || s.agentRole === 'coding' || s.agentRole === 'research')
        ? 'filesystem'
        : 'hybrid';

    return this.memoryDb.createSkill({
      name: params.name.trim(),
      targetApp: task.activeApp || 'Workspace & Multi-App',
      driver,
      description: params.description?.trim() || `Reusable workflow learned from: "${task.command}"`,
      triggerExamples: [params.triggerPhrase.trim() || task.command],
      steps: stepTemplates.length > 0 ? stepTemplates : undefined,
    });
  }

  public async analyzeClipboardSnippet(params: {
    content?: string;
    imageBase64?: string;
    instruction?: string;
  }): Promise<{
    analysis: string;
    classification: ReturnType<typeof classifyClipboardContent>;
    savedToHistory: ClipboardItemRecord | null;
  }> {
    if (params.imageBase64?.trim()) {
      const analysis = await analyzeScreenImageWithGemini(
        params.imageBase64.trim(),
        params.instruction || 'Describe this clipboard image clearly and highlight any text, errors, or actionable details.',
      );
      return {
        analysis,
        classification: { contentType: 'image', detectedLanguage: null, containsSecret: false },
        savedToHistory: null,
      };
    }

    let text = params.content?.trim() ?? '';
    if (!text) {
      const hostRes = await readHostClipboard();
      if (!hostRes.verified || !hostRes.content) {
        const imgRes = await readHostClipboardImage();
        if (imgRes.verified && imgRes.imageBase64) {
          const analysis = await analyzeScreenImageWithGemini(
            imgRes.imageBase64,
            params.instruction || 'Describe this clipboard image clearly and highlight any text or errors.',
          );
          return {
            analysis,
            classification: { contentType: 'image', detectedLanguage: null, containsSecret: false },
            savedToHistory: null,
          };
        }
        throw new Error(hostRes.message);
      }
      text = hostRes.content;
    }

    const classification = classifyClipboardContent(text);
    const savedToHistory = this.memoryDb.addClipboardItem({
      contentType: classification.contentType,
      content: text,
      detectedLanguage: classification.detectedLanguage,
    });

    if (classification.containsSecret) {
      return {
        analysis:
          'Sensitive credential or secret pattern detected in clipboard content. BABYMONSTER redacted it from history and skipped external AI transmission to protect your credentials.',
        classification,
        savedToHistory: null,
      };
    }

    const analysis = await analyzeClipboardWithGemini({
      content: text,
      contentType: classification.contentType,
      detectedLanguage: classification.detectedLanguage,
      instruction: params.instruction,
    });

    return { analysis, classification, savedToHistory };
  }

  public async executeDirectSystemAction(
    tool: ToolName,
    rawArgs: Record<string, unknown>,
  ): Promise<AgentTask> {
    const validation = validateToolCall(tool, rawArgs);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    this.activeAbortController = new AbortController();
    const signal = this.activeAbortController.signal;

    const now = new Date().toISOString();
    const title = describeStepTitle(validation.tool, validation.args);
    const settings = this.memoryDb.getPermissions();
    const policy = evaluateActionPolicy(validation.tool, validation.args, settings, true);

    const task: AgentTask = {
      id: `task-${crypto.randomUUID().slice(0, 8)}`,
      command: title,
      source: 'quick_action',
      status: 'executing',
      summary: `Executing ${title}...`,
      spokenResponse: '',
      activeApp: 'Windows 11 System Control',
      currentAgent: policy.agentRole,
      progressPercent: 10,
      steps: [
        {
          id: `step-${crypto.randomUUID().slice(0, 6)}`,
          index: 1,
          tool: validation.tool,
          title,
          args: validation.args,
          risk: policy.risk,
          autonomyLevel: policy.autonomyLevel,
          agentRole: policy.agentRole,
          permissionCategory: policy.category,
          status: 'planned',
          verification: 'Queued for execution',
          startedAt: now,
        },
      ],
      agentActivities: [
        {
          agent: 'master',
          status: 'completed',
          summary: `Routed direct system command to ${policy.agentRole} agent.`,
          stepIndices: [1],
          updatedAt: now,
        },
      ],
      verificationReport: null,
      researchReport: null,
      recalledMemories: [],
      pendingConfirmation: null,
      createdAt: now,
      updatedAt: now,
    };

    this.activeTask = task;
    this.memoryDb.saveTask(task);
    return this.runPlannedSteps(task, 0, signal);
  }

  public async executeCommand(
    command: string,
    source: 'text' | 'voice' | 'quick_action' | 'scheduler',
  ): Promise<AgentTask> {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    this.activeAbortController = new AbortController();
    const signal = this.activeAbortController.signal;

    const taskStartMs = Date.now();
    const now = new Date().toISOString();
    const task: AgentTask = {
      id: `task-${crypto.randomUUID().slice(0, 8)}`,
      command,
      source,
      status: 'planning',
      summary: 'Master Agent analyzing objective and coordinating specialists...',
      spokenResponse: '',
      activeApp: null,
      currentAgent: 'master',
      progressPercent: 5,
      steps: [],
      agentActivities: [
        {
          agent: 'master',
          status: 'active',
          summary: 'Decomposing user objective into verified steps.',
          stepIndices: [],
          updatedAt: now,
        },
      ],
      verificationReport: null,
      researchReport: null,
      recalledMemories: [],
      pendingConfirmation: null,
      createdAt: now,
      updatedAt: now,
    };
    this.activeTask = task;

    try {
      const apps = this.memoryDb.getApps();
      const skills = this.memoryDb.getSkills();
      const preferences = this.memoryDb.getPreferences();
      const settings = this.memoryDb.getPermissions();
      const workspaceFiles = this.fileService.listAllWorkspaceEntries();
      const discoveredProjects = this.codingAgent.discoverProjects();

      // Memory Agent pre-retrieval only when auto-retrieve is enabled and command isn't a direct quick action
      const recalled =
        source !== 'quick_action' && settings.memoryAutoRetrieve !== false
          ? this.memoryDb.retrieveRelevantMemories(command, 5)
          : [];
      task.recalledMemories = recalled.map((m) => `${m.key}: ${m.value}`);
      if (recalled.length > 0) {
        this.upsertAgentActivity(
          task,
          'memory',
          'completed',
          `Recalled ${recalled.length} relevant memory record(s).`,
        );
      }

      // Check if an enabled reusable skill matches the command
      const matchedSkill = skills.find(
        (s) =>
          s.enabled &&
          s.triggerExamples.some(
            (ex) => ex.toLowerCase().trim() === command.toLowerCase().trim(),
          ),
      );

      let plannedCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
      let assistantText = '';

      const quickMatch = source === 'quick_action' ? command.match(/^Open\s+(.+)$/i) : null;
      if (quickMatch) {
        plannedCalls = [{ name: 'launch_application', args: { appName: quickMatch[1].trim() } }];
        task.selectedModel = 'direct-local-dispatch';
        task.modelRouteReason = 'Quick Action bypassed LLM to save Gemini quota.';
      } else {
        const plan = await planCommandWithGemini({
          command,
          runtime: this.runtime,
          apps,
          skills,
          preferences,
          recalledMemories: recalled,
          workspaceFiles,
          discoveredProjects,
          settings,
        });
        this.diagnostics.clearGeminiError();
        plannedCalls = plan.toolCalls;
        assistantText = plan.assistantText;
        task.selectedModel = plan.modelUsed;
        task.modelRouteReason = plan.routeReason;
      }

      if (signal.aborted) {
        return this.finalizeStoppedTask(task);
      }

      if (plannedCalls.length === 0) {
        task.status = 'completed';
        task.progressPercent = 100;
        task.totalDurationMs = Date.now() - taskStartMs;
        task.summary = assistantText || 'Ready for your next desktop command.';
        task.spokenResponse = task.summary;
        this.upsertAgentActivity(task, 'master', 'completed', 'Responded directly without external side effects.');
        task.verificationReport = this.buildVerificationReport(task);
        task.updatedAt = new Date().toISOString();
        this.memoryDb.saveTask(task);
        return task;
      }

      const validatedSteps: ExecutionStep[] = [];
      for (let i = 0; i < plannedCalls.length; i++) {
        const raw = plannedCalls[i];
        const validation = validateToolCall(raw.name, raw.args);
        if (!validation.valid) {
          task.status = 'failed';
          task.summary = `Blocked unsafe or malformed tool call: ${validation.error}`;
          task.spokenResponse = 'I could not execute that plan because an action parameter failed safety validation.';
          task.verificationReport = this.buildVerificationReport(task);
          task.updatedAt = new Date().toISOString();
          this.memoryDb.saveTask(task);
          return task;
        }

        let stepArgs = validation.args;
        if (validation.tool === 'launch_applications') {
          const previewSelection = resolveAppGroupSelection(this.memoryDb.getApps(), {
            appNames: Array.isArray(stepArgs.appNames) ? stepArgs.appNames.map(String) : undefined,
            category: stepArgs.category as InstalledAppRecord['category'] | undefined,
            group: stepArgs.group as AppGroupFilter | undefined,
          });
          if (previewSelection.resolved.length > 0) {
            stepArgs = {
              ...stepArgs,
              _bulkPreviewApps: previewSelection.resolved.map((a) => a.name),
            };
          }
        }

        const matchedApp =
          validation.tool === 'launch_application'
            ? this.memoryDb.findAppByNameOrAlias(String(stepArgs.appName ?? ''))
            : undefined;
        const policy = evaluateActionPolicy(
          validation.tool,
          stepArgs,
          settings,
          matchedApp ? matchedApp.autoLaunchAllowed : true,
        );

        if (policy.blockedPermanently) {
          task.status = 'failed';
          task.summary = policy.reason;
          task.spokenResponse = policy.reason;
          this.upsertAgentActivity(task, 'master', 'failed', policy.reason);
          task.verificationReport = this.buildVerificationReport(task);
          task.updatedAt = new Date().toISOString();
          this.memoryDb.saveTask(task);
          return task;
        }

        validatedSteps.push({
          id: `step-${crypto.randomUUID().slice(0, 6)}`,
          index: i + 1,
          tool: validation.tool,
          title: describeStepTitle(validation.tool, stepArgs),
          args: stepArgs,
          risk: policy.risk,
          autonomyLevel: policy.autonomyLevel,
          agentRole: policy.agentRole,
          permissionCategory: policy.category,
          status: 'planned',
          verification: 'Queued for execution',
          dependsOn: i > 0 ? [i] : undefined,
          retryCount: 0,
          maxRetries: policy.autonomyLevel <= 3 ? 1 : 0,
          startedAt: new Date().toISOString(),
        });
      }

      task.steps = validatedSteps;
      task.status = 'executing';
      task.progressPercent = 15;
      this.upsertAgentActivity(
        task,
        'master',
        'completed',
        `Planned ${validatedSteps.length} ordered step(s) across ${new Set(validatedSteps.map((s) => s.agentRole)).size} specialist agent(s).`,
      );
      task.updatedAt = new Date().toISOString();
      this.memoryDb.saveTask(task);

      const resultTask = await this.runPlannedSteps(task, 0, signal);
      resultTask.totalDurationMs = Date.now() - taskStartMs;
      this.memoryDb.saveTask(resultTask);

      if (matchedSkill && resultTask.status !== 'awaiting_confirmation') {
        this.memoryDb.recordSkillExecution({
          skillId: matchedSkill.id,
          skillName: matchedSkill.name,
          taskId: resultTask.id,
          status:
            resultTask.status === 'completed' ||
            resultTask.status === 'partial_host_required' ||
            resultTask.status === 'failed' ||
            resultTask.status === 'stopped'
              ? resultTask.status
              : 'completed',
          summary: resultTask.summary,
        });
      }

      return resultTask;
    } catch (err) {
      const classified =
        err instanceof GeminiRoutedError
          ? { code: err.statusCode, category: err.category, userMessage: err.message }
          : classifyGeminiError(err);
      const message = formatGeminiErrorMessage(err);
      const failNow = new Date().toISOString();
      task.errorCode = classified.code;
      task.errorCategory = classified.category;
      if (err instanceof GeminiRoutedError) {
        task.selectedModel = err.model;
      }
      this.diagnostics.recordFailure(
        'gemini',
        message,
        `Gemini API ${classified.category}${classified.code ? ` (HTTP ${classified.code})` : ''}.`,
        classified.category === 'auth_permission'
          ? 'Verify GEMINI_API_KEY and API key permissions.'
          : classified.category === 'daily_quota_exhausted'
            ? 'Switch routing mode to Flash Lite Only in Settings or wait for daily quota reset.'
            : 'Wait briefly and retry.',
        false,
      );
      for (const step of task.steps) {
        if (step.status === 'running' || step.status === 'planned') {
          step.status = 'failed';
          step.verification = message;
          step.completedAt = failNow;
        }
      }
      for (const act of task.agentActivities ?? []) {
        if (act.status === 'active') {
          act.status = 'failed';
          act.summary = message;
          act.updatedAt = failNow;
        }
      }
      task.status = 'failed';
      task.summary = message;
      task.spokenResponse = `Task failed: ${message}`;
      task.totalDurationMs = Date.now() - taskStartMs;
      this.upsertAgentActivity(task, 'master', 'failed', message);
      task.verificationReport = this.buildVerificationReport(task);
      task.updatedAt = failNow;
      this.memoryDb.saveTask(task);
      return task;
    }
  }

  public async resolveConfirmation(
    taskId: string,
    stepId: string,
    approved: boolean,
  ): Promise<AgentTask> {
    const task =
      (this.activeTask?.id === taskId ? this.activeTask : null) ??
      this.memoryDb.getTaskById(taskId);

    if (!task) {
      throw new Error('Task not found.');
    }

    const stepIndex = task.steps.findIndex((s) => s.id === stepId);
    if (stepIndex === -1 || task.steps[stepIndex].status !== 'awaiting_confirmation') {
      throw new Error('No pending confirmation found for this step.');
    }

    this.activeTask = task;
    task.pendingConfirmation = null;

    if (!approved) {
      const now = new Date().toISOString();
      task.steps[stepIndex].status = 'rejected';
      task.steps[stepIndex].verification = 'Cancelled by user at Level 4 consequential action confirmation gate.';
      task.steps[stepIndex].completedAt = now;

      if (SYSTEM_TOOLS.has(task.steps[stepIndex].tool)) {
        this.memoryDb.logSystemChange({
          tool: task.steps[stepIndex].tool,
          actionSummary: task.steps[stepIndex].title,
          status: 'rejected',
          resultMessage: 'Cancelled by user before execution.',
        });
      }

      for (let i = stepIndex + 1; i < task.steps.length; i++) {
        task.steps[i].status = 'stopped';
        task.steps[i].verification = 'Skipped because prior confirmation was declined.';
        task.steps[i].completedAt = now;
      }

      task.status = 'stopped';
      task.progressPercent = 100;
      task.verificationReport = this.buildVerificationReport(task);
      task.summary = `Cancelled ${task.steps[stepIndex].title} at your request. No destructive changes were made.`;
      task.spokenResponse = 'Action cancelled. No changes were made.';
      task.updatedAt = now;
      this.memoryDb.saveTask(task);
      return task;
    }

    this.activeAbortController = new AbortController();
    task.status = 'executing';
    return await this.runPlannedSteps(task, stepIndex, this.activeAbortController.signal, true);
  }

  private async runPlannedSteps(
    task: AgentTask,
    startIndex: number,
    signal: AbortSignal,
    bypassConfirmationForStartIndex = false,
  ): Promise<AgentTask> {
    const settings = this.memoryDb.getPermissions();
    const context: WorkflowContext = {};

    for (let i = startIndex; i < task.steps.length; i++) {
      if (signal.aborted) {
        return this.finalizeStoppedTask(task);
      }

      const step = task.steps[i];
      task.currentAgent = step.agentRole;
      task.progressPercent = Math.min(95, Math.round(((i + 0.5) / task.steps.length) * 85) + 10);

      const matchedApp =
        step.tool === 'launch_application'
          ? this.memoryDb.findAppByNameOrAlias(String(step.args.appName ?? ''))
          : undefined;
      const policy = evaluateActionPolicy(
        step.tool,
        step.args,
        settings,
        matchedApp ? matchedApp.autoLaunchAllowed : true,
      );

      if (policy.blockedPermanently) {
        step.status = 'failed';
        step.verification = policy.reason;
        step.completedAt = new Date().toISOString();
        task.status = 'failed';
        task.summary = policy.reason;
        task.spokenResponse = policy.reason;
        this.upsertAgentActivity(task, step.agentRole, 'failed', policy.reason, step.index);
        task.verificationReport = this.buildVerificationReport(task);
        task.updatedAt = new Date().toISOString();
        this.memoryDb.saveTask(task);
        return task;
      }

      // Level 4 safety gate (including scheduled background tasks — never silently run Level 4)
      const needsConfirm =
        policy.requiresConfirmation || (task.source === 'scheduler' && policy.autonomyLevel >= 4);
      if (needsConfirm && !(bypassConfirmationForStartIndex && i === startIndex)) {
        const now = new Date().toISOString();
        step.status = 'awaiting_confirmation';
        step.verification = policy.reason;
        task.status = 'awaiting_confirmation';
        task.pendingConfirmation = {
          taskId: task.id,
          stepId: step.id,
          tool: step.tool,
          title: step.title,
          reason: policy.reason,
          args: step.args,
          createdAt: now,
        };
        this.upsertAgentActivity(task, step.agentRole, 'warning', `Waiting for Level 4 confirmation: ${step.title}`, step.index);
        task.verificationReport = this.buildVerificationReport(task);
        task.summary = `Confirmation required before executing: ${step.title}.`;
        task.spokenResponse = `Before I ${step.title.toLowerCase()}, please confirm that you want to proceed.`;
        task.updatedAt = now;
        this.memoryDb.saveTask(task);
        return task;
      }

      const stepStartMs = Date.now();
      step.status = 'running';
      step.startedAt = new Date().toISOString();
      this.upsertAgentActivity(task, step.agentRole, 'active', `Running: ${step.title}`, step.index);

      // Cross-app context hydration (Module 2)
      const hydratedArgs = this.hydrateStepArgsFromContext(step.tool, step.args, context);
      let outcome = await this.executeSingleTool(step.tool, hydratedArgs, context, signal);

      // Safe 1-retry recovery for transient non-destructive errors (Module 1 & 11)
      if (outcome.status === 'failed' && (step.maxRetries ?? 0) > 0 && !signal.aborted) {
        step.retryCount = 1;
        this.diagnostics.recordFailure(
          step.agentRole,
          `Step ${step.index} (${step.tool}) failed on attempt 1: ${outcome.verification}`,
          'Transient tool or workspace error.',
          'Retried step automatically once.',
          false,
        );
        outcome = await this.executeSingleTool(step.tool, hydratedArgs, context, signal);
        if (outcome.status === 'verified') {
          this.diagnostics.recordFailure(
            step.agentRole,
            `Step ${step.index} (${step.tool}) recovered on retry.`,
            'Transient error resolved on second attempt.',
            'Automatic retry succeeded and verified.',
            true,
          );
        }
      }

      step.durationMs = Date.now() - stepStartMs;
      step.completedAt = new Date().toISOString();
      step.verification = outcome.verification;
      step.windowsCommandPreview = outcome.windowsCommandPreview;
      step.status = outcome.status;
      if (outcome.outputData !== undefined) {
        step.outputData = outcome.outputData;
      }
      if (outcome.researchReport) {
        task.researchReport = outcome.researchReport;
      }

      if (SYSTEM_TOOLS.has(step.tool)) {
        this.memoryDb.logSystemChange({
          tool: step.tool,
          actionSummary: step.title,
          status: step.status,
          resultMessage: step.verification,
        });
      }

      if (outcome.activeApp) {
        task.activeApp = outcome.activeApp;
      }

      this.upsertAgentActivity(
        task,
        step.agentRole,
        outcome.status === 'failed'
          ? 'failed'
          : outcome.status === 'requires_windows_host'
            ? 'warning'
            : 'completed',
        outcome.verification.slice(0, 160),
        step.index,
      );

      if (signal.aborted) {
        return this.finalizeStoppedTask(task);
      }

      if (outcome.status === 'failed') {
        task.status = 'failed';
        task.progressPercent = 100;
        task.summary = `Step ${step.index} failed: ${outcome.verification}`;
        task.spokenResponse = `I ran into a problem while attempting to ${step.title.toLowerCase()}. ${outcome.verification}`;
        task.verificationReport = this.buildVerificationReport(task);
        task.updatedAt = new Date().toISOString();
        this.memoryDb.saveTask(task);
        return task;
      }
    }

    const verifiedCount = task.steps.filter((s) => s.status === 'verified').length;
    const hostRequiredCount = task.steps.filter((s) => s.status === 'requires_windows_host').length;
    const unsupportedCount = task.steps.filter((s) => s.status === 'unsupported_hardware').length;

    task.progressPercent = 100;
    task.currentAgent = 'verification';

    if (hostRequiredCount > 0 && verifiedCount > 0) {
      task.status = 'partial_host_required';
      task.summary = `Verified ${verifiedCount} action(s) live. ${hostRequiredCount} Windows-native step(s) are validated and ready for your local Windows 11 Electron host.`;
      task.spokenResponse = task.summary;
    } else if (hostRequiredCount > 0) {
      task.status = 'partial_host_required';
      task.summary = `Prepared ${hostRequiredCount} validated Windows 11 action(s). Native desktop & hardware control requires running BABYMONSTER in Electron on Windows 11.`;
      task.spokenResponse = `I prepared ${hostRequiredCount} validated Windows actions for your local Windows 11 Electron runtime.`;
    } else if (unsupportedCount > 0) {
      task.status = 'completed';
      task.summary = task.steps[task.steps.length - 1]?.verification ?? 'Hardware control not supported on this device.';
      task.spokenResponse = task.summary;
    } else {
      task.status = 'completed';
      const lastVerification = task.steps[task.steps.length - 1]?.verification ?? 'Task completed.';
      task.summary =
        task.steps.length === 1
          ? lastVerification
          : `Completed and verified all ${verifiedCount} steps. ${lastVerification}`;
      task.spokenResponse = task.summary;
    }

    task.verificationReport = this.buildVerificationReport(task);
    task.updatedAt = new Date().toISOString();
    this.memoryDb.saveTask(task);
    return task;
  }

  private hydrateStepArgsFromContext(
    tool: ToolName,
    args: Record<string, unknown>,
    context: WorkflowContext,
  ): Record<string, unknown> {
    const next = { ...args };
    if (
      (tool === 'create_file' || tool === 'modify_file_with_backup') &&
      context.lastResearchMarkdown &&
      typeof next.content === 'string' &&
      (next.content.includes('{{last_research}}') || next.content.trim().length < 20)
    ) {
      next.content = context.lastResearchMarkdown;
    }
    if (
      tool === 'write_clipboard' &&
      context.lastResearchMarkdown &&
      typeof next.text === 'string' &&
      next.text.includes('{{last_research}}')
    ) {
      next.text = context.lastResearchMarkdown;
    }
    if (
      tool === 'analyze_clipboard' &&
      !next.content &&
      context.lastClipboardText
    ) {
      next.content = context.lastClipboardText;
    }
    return next;
  }

  private finalizeStoppedTask(task: AgentTask): AgentTask {
    const now = new Date().toISOString();
    for (const s of task.steps) {
      if (s.status === 'planned' || s.status === 'running') {
        s.status = 'stopped';
        s.verification = 'Stopped by Emergency STOP.';
        s.completedAt = now;
      }
    }
    task.status = 'stopped';
    task.progressPercent = 100;
    task.pendingConfirmation = null;
    task.verificationReport = this.buildVerificationReport(task);
    task.summary = 'Task halted by Emergency STOP.';
    task.spokenResponse = 'Stopped.';
    task.updatedAt = now;
    this.memoryDb.saveTask(task);
    return task;
  }

  private async executeSingleTool(
    tool: ToolName,
    args: Record<string, unknown>,
    context: WorkflowContext,
    signal: AbortSignal,
  ): Promise<{
    status: ExecutionStep['status'];
    verification: string;
    activeApp?: string;
    windowsCommandPreview?: string;
    outputData?: unknown;
    researchReport?: ResearchReport;
  }> {
    // 1. Advanced Agentic Intelligence Specialist Tools (Modules 3-10)
    switch (tool) {
      case 'run_web_research': {
        const settings = this.memoryDb.getPermissions();
        const result = await this.researchAgent.runGroundedResearch({
          topic: String(args.topic ?? ''),
          format: (args.format as 'report' | 'comparison' | 'presentation' | undefined) ?? 'report',
          saveToFile: args.saveToFile ? String(args.saveToFile) : undefined,
          model: settings.reasoningModel,
          routingMode: settings.modelRoutingMode,
        });
        context.lastResearchReport = result.report;
        context.lastResearchMarkdown = result.markdown;
        context.lastResearchFile = result.savedFilePath;
        return {
          status: 'verified',
          verification: `Completed grounded web research via ${result.modelUsed} with ${result.report.sources.length} verified source(s)${result.savedFilePath ? ` and saved report to "${result.savedFilePath}"` : ''}.`,
          activeApp: 'Research Agent',
          researchReport: result.report,
          outputData: { savedFilePath: result.savedFilePath, sourceCount: result.report.sources.length, modelUsed: result.modelUsed },
        };
      }
      case 'discover_projects': {
        const projects = this.codingAgent.discoverProjects();
        return {
          status: 'verified',
          verification:
            projects.length > 0
              ? `Discovered ${projects.length} coding project(s): ${projects.map((p) => `${p.name} (${p.languages.join('/')})`).join(', ')}.`
              : 'No coding projects found in the BABYMONSTER workspace yet.',
          activeApp: 'Coding Agent',
          outputData: projects,
        };
      }
      case 'inspect_project': {
        const inspected = this.codingAgent.inspectProject(String(args.projectPath ?? '.'));
        return {
          status: 'verified',
          verification: inspected.summary,
          activeApp: 'Coding Agent',
          outputData: inspected,
        };
      }
      case 'modify_file_with_backup': {
        const res = this.codingAgent.modifyFileWithBackup(
          String(args.filePath),
          String(args.content ?? ''),
          args.reason ? String(args.reason) : undefined,
        );
        return {
          status: res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: 'Coding Agent',
          outputData: { backup: res.backup, relativePath: res.relativePath },
        };
      }
      case 'run_project_tests': {
        const res = await this.codingAgent.runProjectTests(
          String(args.projectPath ?? '.'),
          (args.runner as 'auto' | 'python_unittest' | 'pytest' | 'node_test' | 'npm_test' | 'tsc') ?? 'auto',
        );
        return {
          status: res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: 'Coding Agent',
          outputData: { runner: res.runner, exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr },
        };
      }
      case 'analyze_code': {
        const fileRes = this.fileService.readFile(String(args.filePath));
        if (!fileRes.success || !fileRes.data) {
          return { status: 'failed', verification: fileRes.message };
        }
        const { content, relativePath } = fileRes.data as { content: string; relativePath: string };
        const analysis = await analyzeCodeWithGemini({
          filePath: relativePath,
          content,
          task: (args.task as 'explain' | 'debug' | 'improve' | 'document') ?? 'explain',
          instruction: args.instruction ? String(args.instruction) : undefined,
        });
        return {
          status: 'verified',
          verification: analysis.slice(0, 600),
          activeApp: 'Coding Agent',
          outputData: { relativePath, analysis },
        };
      }
      case 'observe_screen': {
        const res = await observeWindowsScreen({
          appName: args.appName ? String(args.appName) : undefined,
          question: args.question ? String(args.question) : undefined,
          captureVisionFallback: Boolean(args.captureVisionFallback),
          signal,
        });
        return {
          status: res.status,
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'find_and_click_ui': {
        const res = await findAndClickUiWithVerification({
          appName: args.appName ? String(args.appName) : undefined,
          elementName: String(args.elementName ?? ''),
          controlType: args.controlType ? String(args.controlType) : 'Any',
          signal,
        });
        return {
          status: res.status,
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'save_memory': {
        const key = String(args.key ?? '');
        const value = String(args.value ?? '');
        if (containsSensitiveSecret(`${key}=${value}`)) {
          return {
            status: 'failed',
            verification: 'Blocked: passwords, API keys, and tokens cannot be stored in long-term memory.',
          };
        }
        this.memoryDb.upsertPreference({
          key,
          value,
          category: (args.category as Parameters<BabymonsterMemoryDb['upsertPreference']>[0]['category']) ?? 'user_preference',
          pinned: Boolean(args.pinned),
          expiresAt: args.expiresAt ? String(args.expiresAt) : null,
        });
        return {
          status: 'verified',
          verification: `Saved "${key}" to SQLite long-term memory.`,
          activeApp: 'Memory Agent',
        };
      }
      case 'search_memory': {
        const matches = this.memoryDb.searchMemories(
          String(args.query ?? ''),
          args.category ? String(args.category) : undefined,
        );
        return {
          status: 'verified',
          verification:
            matches.length > 0
              ? `Found ${matches.length} memory record(s): ${matches.slice(0, 4).map((m) => `${m.key}=${m.value}`).join('; ')}.`
              : 'No matching long-term memory records found.',
          activeApp: 'Memory Agent',
          outputData: matches,
        };
      }
      case 'schedule_task': {
        const created = this.scheduler.createTask({
          title: String(args.title ?? 'Scheduled Task'),
          command: String(args.command ?? ''),
          taskType: args.taskType === 'reminder' ? 'reminder' : 'workflow',
          frequency: (args.frequency as ScheduleFrequency) ?? 'once',
          scheduleLabel: String(args.scheduleLabel ?? args.frequency ?? 'once'),
          runAtIso: args.runAtIso ? String(args.runAtIso) : undefined,
        });
        return {
          status: 'verified',
          verification: `Scheduled "${created.title}" (${created.scheduleLabel}). Next run: ${new Date(created.nextRunAt).toLocaleString()}.`,
          activeApp: 'Background Scheduler',
          windowsCommandPreview: created.windowsTaskHint,
          outputData: created,
        };
      }
      case 'save_workflow_as_skill': {
        const skill = this.memoryDb.createSkill({
          name: String(args.name ?? 'Custom Skill'),
          targetApp: String(args.targetApp ?? 'Workspace'),
          driver: (args.driver as AppSkill['driver']) ?? 'hybrid',
          description: String(args.description ?? ''),
          triggerExamples: [String(args.triggerPhrase ?? '')],
        });
        return {
          status: 'verified',
          verification: `Saved reusable skill "${skill.name}" (${skill.id}) in SQLite.`,
          activeApp: 'Skill Learning',
          outputData: skill,
        };
      }
      case 'read_clipboard': {
        const res = await readHostClipboard(signal);
        if (res.verified && res.content) {
          context.lastClipboardText = res.content;
          const cls = classifyClipboardContent(res.content);
          this.memoryDb.addClipboardItem({
            contentType: cls.contentType,
            content: res.content,
            detectedLanguage: cls.detectedLanguage,
          });
        }
        return {
          status: res.status,
          verification: res.message,
          activeApp: 'Clipboard Intelligence',
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'write_clipboard': {
        const text = String(args.text ?? '');
        const res = await writeHostClipboard(text, signal);
        context.lastClipboardText = text;
        return {
          status: res.status,
          verification: res.message,
          activeApp: 'Clipboard Intelligence',
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'analyze_clipboard': {
        try {
          const result = await this.analyzeClipboardSnippet({
            content: args.content ? String(args.content) : context.lastClipboardText,
            instruction: args.instruction ? String(args.instruction) : undefined,
          });
          return {
            status: 'verified',
            verification: result.analysis.slice(0, 600),
            activeApp: 'Clipboard Intelligence',
            outputData: result,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to analyze clipboard.';
          return {
            status: process.platform !== 'win32' && !args.content ? 'requires_windows_host' : 'failed',
            verification: msg,
            activeApp: 'Clipboard Intelligence',
          };
        }
      }
      default:
        break;
    }

    // 2. Windows 11 System Control & Real Host Diagnostics
    if (SYSTEM_TOOLS.has(tool)) {
      const res = await this.systemControl.executeSystemTool(tool, args, signal);
      return {
        status: res.status,
        verification: res.message,
        activeApp: 'Windows 11 System Control',
        windowsCommandPreview: res.windowsCommandPreview,
      };
    }

    // 3. Universal Third-Party App Interaction Adapter
    if (tool === 'interact_with_app') {
      const appName = String(args.appName ?? '');
      const appRecord = this.memoryDb.findAppByNameOrAlias(appName);
      const res = await executeUniversalAppInteraction({
        appName,
        action: String(args.action ?? 'open') as
          | 'open'
          | 'ask_prompt'
          | 'type_message'
          | 'search'
          | 'click_control'
          | 'read_elements'
          | 'media_control',
        promptOrText: args.promptOrText ? String(args.promptOrText) : undefined,
        targetElement: args.targetElement ? String(args.targetElement) : undefined,
        submit: args.submit !== false,
        allowWebFallback: args.allowWebFallback !== false,
        appRecord,
        signal,
      });
      if (res.verified && appRecord) {
        this.memoryDb.recordAppLaunch(appRecord.id);
      }
      return {
        status: res.status,
        verification: res.message,
        activeApp: res.activeApp,
        windowsCommandPreview: res.windowsCommandPreview,
      };
    }

    // 4. Cross-platform workspace file & folder operations
    switch (tool) {
      case 'create_folder': {
        const res = this.fileService.createFolder(String(args.folderPath));
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'create_file': {
        const res = this.fileService.createFile(
          String(args.filePath),
          String(args.content ?? ''),
          Boolean(args.overwrite),
        );
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'read_file': {
        const res = this.fileService.readFile(String(args.filePath));
        if (res.verified && res.data) {
          const d = res.data as { relativePath: string; content: string };
          context.lastReadFilePath = d.relativePath;
          context.lastReadFileContent = d.content;
        }
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'list_folder': {
        const res = this.fileService.listFolder(String(args.folderPath ?? '.'));
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'search_files': {
        const res = this.fileService.searchFiles(
          String(args.query),
          String(args.folderPath ?? '.'),
        );
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'rename_file': {
        const res = this.fileService.renameFile(
          String(args.sourcePath),
          String(args.targetPath),
          Boolean(args.overwrite),
        );
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'delete_file': {
        const res = this.fileService.deleteFile(String(args.filePath));
        return { status: res.verified ? 'verified' : 'failed', verification: res.message };
      }
      case 'summarize_document': {
        const extracted = this.fileService.extractDocumentText(String(args.filePath));
        if (!extracted.verified || !extracted.data) {
          return { status: 'failed', verification: extracted.message };
        }
        const doc = extracted.data as { relativePath: string; content: string };
        const summary = await summarizeDocumentWithGemini({
          filePath: doc.relativePath,
          content: doc.content,
          focus: args.focus ? String(args.focus) : undefined,
        });
        context.lastReadFilePath = doc.relativePath;
        context.lastReadFileContent = doc.content;
        return { status: 'verified', verification: summary };
      }
      default:
        break;
    }

    // 5. Native Windows 11 desktop / UIA / Playwright browser operations
    const isWindowsHost = process.platform === 'win32';

    switch (tool) {
      case 'refresh_installed_apps': {
        const refreshed = await this.rescanInstalledApps();
        const s = refreshed.status;
        return {
          status: s.lastError ? 'failed' : 'verified',
          verification: s.lastError
            ? `Application refresh encountered an error: ${s.lastError}`
            : `Refreshed installed application catalog: ${s.totalDiscovered} total (${s.verifiedCount} verified on host, ${s.newlyDiscoveredCount} newly discovered).`,
          activeApp: 'Application Discovery',
          outputData: s,
        };
      }
      case 'search_installed_apps': {
        const query = args.query ? String(args.query) : undefined;
        const category = args.category ? String(args.category) : undefined;
        const recentlyInstalledOnly = Boolean(args.recentlyInstalledOnly);
        const matches = this.memoryDb.searchApps({ query, category, recentlyInstalledOnly });
        const previewNames = matches.slice(0, 12).map((a) => a.name).join(', ');
        return {
          status: 'verified',
          verification:
            matches.length > 0
              ? `Found ${matches.length} matching application(s): ${previewNames}${matches.length > 12 ? ` (+${matches.length - 12} more)` : ''}.`
              : recentlyInstalledOnly
                ? 'No newly discovered or recently installed applications found yet. Try refreshing your installed apps list.'
                : `No installed applications matched "${query ?? category ?? 'your query'}".`,
          activeApp: 'Application Discovery',
          outputData: matches.slice(0, 25).map((a) => ({
            id: a.id,
            name: a.name,
            category: a.category,
            verifiedOnHost: a.verifiedOnHost,
            discoverySource: a.discoverySource,
          })),
        };
      }
      case 'launch_application': {
        const requestedName = String(args.appName ?? '').trim();
        let match = resolveNaturalLanguageAppMatch(requestedName, this.memoryDb.getApps());

        // If not found on Windows host, perform a fresh dynamic scan once to detect newly installed apps
        if (match.confidence === 'none' && isWindowsHost) {
          await this.rescanInstalledApps();
          match = resolveNaturalLanguageAppMatch(requestedName, this.memoryDb.getApps());
        }

        if (match.confidence === 'ambiguous' && match.candidates.length > 1) {
          const names = match.candidates.slice(0, 4).map((c) => c.name).join(', ');
          return {
            status: 'failed',
            verification: `Multiple installed applications matched "${requestedName}": ${names}. Please specify which application you want to open.`,
            activeApp: 'Application Agent',
          };
        }

        if (!match.matchedApp) {
          return {
            status: 'failed',
            verification: `Could not find an installed application matching "${requestedName}" in BABYMONSTER's catalog. Click "Refresh Apps" in the Apps tab after installing new software.`,
            activeApp: 'Application Agent',
          };
        }

        const appRecord = match.matchedApp;
        const launchArgs = Array.isArray(args.arguments) ? args.arguments.map(String) : [];
        const res = await this.appLauncher.launchSingleApp(appRecord, {
          args: launchArgs,
          focusIfRunning: true,
          signal,
        });
        if (res.verified) {
          this.memoryDb.recordAppLaunch(appRecord.id);
        }
        return {
          status: res.requiresWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: res.verified ? appRecord.name : undefined,
          windowsCommandPreview: res.windowsCommandPreview,
          outputData: res,
        };
      }
      case 'launch_applications': {
        let selection = resolveAppGroupSelection(this.memoryDb.getApps(), {
          appNames: Array.isArray(args.appNames) ? args.appNames.map(String) : undefined,
          category: args.category as InstalledAppRecord['category'] | undefined,
          group: args.group as AppGroupFilter | undefined,
        });

        if (selection.missing.length > 0 && isWindowsHost) {
          await this.rescanInstalledApps();
          selection = resolveAppGroupSelection(this.memoryDb.getApps(), {
            appNames: Array.isArray(args.appNames) ? args.appNames.map(String) : undefined,
            category: args.category as InstalledAppRecord['category'] | undefined,
            group: args.group as AppGroupFilter | undefined,
          });
        }

        if (selection.ambiguous.length > 0) {
          const detail = selection.ambiguous
            .map((a) => `"${a.query}" (${a.candidates.slice(0, 3).map((c) => c.name).join(', ')})`)
            .join('; ');
          return {
            status: 'failed',
            verification: `Clarification needed — multiple installed apps matched: ${detail}. Please specify the exact app names.`,
            activeApp: 'Application Agent',
          };
        }

        if (selection.resolved.length === 0) {
          return {
            status: 'failed',
            verification:
              selection.missing.length > 0
                ? `Could not find installed application(s): ${selection.missing.join(', ')}. Refresh the Apps catalog after installing new software.`
                : `No installed applications matched ${selection.groupLabel ?? 'your request'}.`,
            activeApp: 'Application Agent',
          };
        }

        const batch = await this.appLauncher.launchMultipleApps(selection.resolved, {
          focusIfRunning: args.focusIfRunning !== false,
          signal,
        });

        for (const r of batch.results) {
          if (r.verified) {
            this.memoryDb.recordAppLaunch(r.appId);
          }
        }

        const missingNote =
          selection.missing.length > 0
            ? ` Not found / unavailable: ${selection.missing.join(', ')}.`
            : '';

        return {
          status: batch.requiresWindowsHost
            ? 'requires_windows_host'
            : batch.allSucceeded && selection.missing.length === 0
              ? 'verified'
              : batch.anyVerified
                ? 'verified'
                : 'failed',
          verification: `${batch.summary}${missingNote}`.trim(),
          activeApp: batch.results.find((r) => r.verified)?.appName ?? 'Application Agent',
          windowsCommandPreview: batch.windowsCommandPreview || undefined,
          outputData: {
            launched: batch.results,
            missing: selection.missing,
            alreadyRunning: selection.alreadyRunning.map((a) => a.name),
          },
        };
      }
      case 'close_application':
      case 'switch_application':
      case 'manage_window': {
        const action =
          tool === 'close_application'
            ? 'close'
            : tool === 'switch_application'
              ? 'focus'
              : (String(args.action) as 'minimize' | 'maximize' | 'restore' | 'focus');
        const res = await manageWindowsWindow(String(args.appName ?? ''), action, signal);
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'list_running_applications': {
        const res = await listRunningWindowsApps(signal);
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'type_text': {
        const res = await sendWindowsKeyboardInput(
          'type',
          String(args.text ?? ''),
          Boolean(args.pressEnter),
          signal,
        );
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'press_shortcut': {
        const res = await sendWindowsKeyboardInput('shortcut', String(args.keys ?? ''), false, signal);
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'read_ui_elements': {
        const res = await inspectWindowsUiElements(
          args.appName ? String(args.appName) : undefined,
          Number(args.maxDepth ?? 3),
          signal,
        );
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'click_ui_element': {
        const res = await invokeWindowsUiElement(
          String(args.elementName ?? ''),
          String(args.controlType ?? 'Any'),
          args.appName ? String(args.appName) : undefined,
          signal,
        );
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'mouse_action': {
        const res = await performWindowsMouseAction(
          String(args.action) as 'move' | 'click' | 'double_click' | 'right_click' | 'scroll',
          args.x !== undefined ? Number(args.x) : undefined,
          args.y !== undefined ? Number(args.y) : undefined,
          args.deltaY !== undefined ? Number(args.deltaY) : undefined,
          signal,
        );
        return {
          status: !isWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          windowsCommandPreview: res.windowsCommandPreview,
        };
      }
      case 'browser_navigate': {
        const browser = (args.browser as SupportedBrowserId) ?? 'chrome';
        const res = await this.browserManager.execute(
          {
            browser,
            operation: 'open_tabs',
            urls: [String(args.url)],
            reuseExistingWindow: true,
          },
          signal,
        );
        return {
          status: res.requiresWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
          outputData: { urls: res.openedUrls, tabs: res.tabs },
        };
      }
      case 'browser_search': {
        const browser = (args.browser as SupportedBrowserId) ?? 'chrome';
        const res = await this.browserManager.execute(
          {
            browser,
            operation: 'search',
            query: String(args.query),
            reuseExistingWindow: true,
          },
          signal,
        );
        return {
          status: res.requiresWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
          outputData: { urls: res.openedUrls, tabs: res.tabs },
        };
      }
      case 'browser_control': {
        const req: BrowserCommandRequest = {
          browser: ((args.browser as SupportedBrowserId) ?? 'chrome'),
          operation: args.operation as BrowserCommandRequest['operation'],
          urls: Array.isArray(args.urls) ? args.urls.map(String) : undefined,
          query: args.query ? String(args.query) : undefined,
          tabQuery: args.tabQuery ? String(args.tabQuery) : undefined,
          windowIndex: typeof args.windowIndex === 'number' ? args.windowIndex : undefined,
          reuseExistingWindow: args.reuseExistingWindow !== false,
          newWindow: Boolean(args.newWindow),
        };
        const res = await this.browserManager.execute(req, signal);
        return {
          status: res.requiresWindowsHost ? 'requires_windows_host' : res.verified ? 'verified' : 'failed',
          verification: res.message,
          activeApp: res.activeApp,
          windowsCommandPreview: res.windowsCommandPreview,
          outputData: {
            browser: res.browser,
            openedUrls: res.openedUrls,
            tabs: res.tabs,
            matchedTab: res.matchedTab,
          },
        };
      }
      case 'open_path': {
        return {
          status: 'requires_windows_host',
          verification: `Prepared Windows Shell openPath for "${String(args.targetPath)}" (executes via Electron shell.openPath on Windows 11).`,
          windowsCommandPreview: `shell.openPath("${String(args.targetPath)}")`,
        };
      }
      case 'send_message':
      case 'install_software':
      case 'complete_purchase': {
        return {
          status: 'requires_windows_host',
          verification: `User confirmed "${tool}". Dispatching to external Windows application requires the local Windows 11 Electron runtime.`,
          windowsCommandPreview: `Confirmed consequential action: ${tool}(${JSON.stringify(args)})`,
        };
      }
      default:
        return {
          status: 'failed',
          verification: `Unhandled tool "${tool}".`,
        };
    }
  }
}
