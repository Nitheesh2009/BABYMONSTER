export type AgentOrbState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'executing'
  | 'speaking'
  | 'awaiting_confirmation'
  | 'error'
  | 'stopped';

export type RuntimeEnvironment = 'electron-windows' | 'hosted-workspace';

export type PermissionCategory =
  | 'app_launch'
  | 'ui_automation'
  | 'keyboard_mouse'
  | 'browser_automation'
  | 'file_operations'
  | 'system_control';

/**
 * 5-Level Autonomy Model (Module 13):
 * 1 = READ, 2 = ROUTINE ACTIONS, 3 = FILE MODIFICATION (with backup),
 * 4 = CONSEQUENT ACTIONS (explicit confirmation), 5 = RESTRICTED (permanently blocked)
 */
export type AutonomyLevel = 1 | 2 | 3 | 4 | 5;

export type AgentRole =
  | 'master'
  | 'application'
  | 'research'
  | 'coding'
  | 'system'
  | 'file'
  | 'memory'
  | 'verification';

export type StepStatus =
  | 'planned'
  | 'running'
  | 'verified'
  | 'requires_windows_host'
  | 'unsupported_hardware'
  | 'awaiting_confirmation'
  | 'rejected'
  | 'failed'
  | 'stopped';

export type ActionRiskLevel = 'routine' | 'consequential';

export type ToolName =
  | 'launch_application'
  | 'launch_applications'
  | 'close_application'
  | 'switch_application'
  | 'manage_window'
  | 'list_running_applications'
  | 'refresh_installed_apps'
  | 'search_installed_apps'
  | 'type_text'
  | 'press_shortcut'
  | 'click_ui_element'
  | 'read_ui_elements'
  | 'mouse_action'
  | 'browser_navigate'
  | 'browser_search'
  | 'browser_control'
  | 'interact_with_app'
  | 'create_folder'
  | 'create_file'
  | 'read_file'
  | 'list_folder'
  | 'search_files'
  | 'rename_file'
  | 'open_path'
  | 'delete_file'
  | 'send_message'
  | 'install_software'
  | 'complete_purchase'
  // Windows 11 System Control & Device Management tools
  | 'control_wifi'
  | 'forget_wifi_network'
  | 'control_bluetooth'
  | 'remove_bluetooth_device'
  | 'control_display'
  | 'control_audio'
  | 'system_power'
  | 'control_input_device'
  | 'open_windows_settings'
  | 'system_diagnostics'
  // Advanced Agentic Intelligence tools (Modules 1-11)
  | 'observe_screen'
  | 'find_and_click_ui'
  | 'run_web_research'
  | 'discover_projects'
  | 'inspect_project'
  | 'modify_file_with_backup'
  | 'run_project_tests'
  | 'analyze_code'
  | 'save_memory'
  | 'search_memory'
  | 'schedule_task'
  | 'save_workflow_as_skill'
  | 'read_clipboard'
  | 'write_clipboard'
  | 'analyze_clipboard'
  | 'summarize_document';

export type WindowsSettingsPage =
  | 'main'
  | 'bluetooth'
  | 'bluetooth_add'
  | 'network'
  | 'wifi'
  | 'ethernet'
  | 'display'
  | 'sound'
  | 'battery'
  | 'power'
  | 'keyboard'
  | 'touchpad'
  | 'personalization'
  | 'apps'
  | 'accounts'
  | 'privacy'
  | 'windows_update'
  | 'storage'
  | 'accessibility'
  | 'time_language';

export interface ExecutionStep {
  id: string;
  index: number;
  tool: ToolName;
  title: string;
  args: Record<string, unknown>;
  risk: ActionRiskLevel;
  autonomyLevel: AutonomyLevel;
  agentRole: AgentRole;
  permissionCategory: PermissionCategory;
  status: StepStatus;
  verification: string;
  windowsCommandPreview?: string;
  dependsOn?: number[];
  retryCount?: number;
  maxRetries?: number;
  outputData?: unknown;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
}

export interface AgentActivityEntry {
  agent: AgentRole;
  status: 'idle' | 'active' | 'completed' | 'warning' | 'failed';
  summary: string;
  stepIndices: number[];
  updatedAt: string;
}

export interface VerificationReport {
  verdict: 'verified' | 'partial' | 'failed' | 'awaiting_confirmation' | 'stopped';
  checkedSteps: number;
  verifiedSteps: number;
  hostPendingSteps: number;
  failedSteps: number;
  notes: string[];
  verifiedAt: string;
}

export interface ResearchSource {
  title: string;
  url: string;
}

export interface ResearchReport {
  objective: string;
  findings: string[];
  comparison: string;
  conflictingClaims: string[];
  recommendations: string[];
  sources: ResearchSource[];
  savedFilePath?: string;
  generatedAt: string;
}

export interface PendingConfirmation {
  taskId: string;
  stepId: string;
  tool: ToolName;
  title: string;
  reason: string;
  args: Record<string, unknown>;
  createdAt: string;
}

export interface AgentTask {
  id: string;
  command: string;
  source: 'text' | 'voice' | 'quick_action' | 'scheduler';
  status:
    | 'planning'
    | 'executing'
    | 'awaiting_confirmation'
    | 'completed'
    | 'partial_host_required'
    | 'failed'
    | 'stopped';
  summary: string;
  spokenResponse: string;
  activeApp: string | null;
  currentAgent?: AgentRole;
  selectedModel?: string;
  modelRouteReason?: string;
  errorCode?: number | null;
  errorCategory?: GeminiErrorCategory | null;
  progressPercent?: number;
  totalDurationMs?: number;
  steps: ExecutionStep[];
  agentActivities?: AgentActivityEntry[];
  verificationReport?: VerificationReport | null;
  researchReport?: ResearchReport | null;
  recalledMemories?: string[];
  pendingConfirmation: PendingConfirmation | null;
  createdAt: string;
  updatedAt: string;
}

export type AppDiscoverySource =
  | 'builtin'
  | 'start_menu_user'
  | 'start_menu_common'
  | 'desktop_shortcut'
  | 'registry_uninstall'
  | 'app_paths'
  | 'start_apps'
  | 'windows_apps'
  | 'protocol_handler'
  | 'known_dir';

export type SupportedBrowserId = 'chrome' | 'opera' | 'opera_gx' | 'edge';

export type BrowserOperation =
  | 'open'
  | 'open_tabs'
  | 'search'
  | 'list_tabs'
  | 'switch_tab'
  | 'find_tab'
  | 'close_tab'
  | 'new_window';

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  browser: SupportedBrowserId;
  windowIndex: number;
  active: boolean;
  source: 'cdp' | 'uia';
}

export interface BrowserInstallationStatus {
  browser: SupportedBrowserId;
  displayName: string;
  installed: boolean;
  executablePath: string | null;
  profilePath: string | null;
  profileDetected: boolean;
  isRunning: boolean;
  windowCount: number;
  tabs: BrowserTabInfo[];
  cdpConnected: boolean;
  cdpPort: number | null;
  discoverySource: string | null;
  lastCheckedAt: string;
  note?: string;
}

export interface BrowserCommandRequest {
  browser: SupportedBrowserId;
  operation: BrowserOperation;
  urls?: string[];
  query?: string;
  tabQuery?: string;
  windowIndex?: number;
  reuseExistingWindow?: boolean;
  newWindow?: boolean;
}

export interface InstalledAppRecord {
  id: string;
  name: string;
  aliases: string[];
  category: 'AI Assistant' | 'Browser' | 'Communication' | 'Development' | 'Productivity' | 'System' | 'Media';
  executablePath: string;
  appUserModelId?: string;
  webFallbackUrl?: string;
  adapterId?: string;
  automationDriver: 'playwright' | 'uia' | 'hybrid';
  autoLaunchAllowed: boolean;
  launchCount: number;
  lastLaunchedAt: string | null;
  isRunning: boolean;
  verifiedOnHost: boolean;
  discoverySource?: AppDiscoverySource;
  discoveredAt?: string;
  installedAt?: string | null;
  iconPath?: string | null;
  available?: boolean;
  isNewlyDiscovered?: boolean;
}

export interface AppDiscoveryStatus {
  lastScannedAt: string | null;
  totalDiscovered: number;
  verifiedCount: number;
  newlyDiscoveredCount: number;
  unavailableCount: number;
  isScanning: boolean;
  lastError: string | null;
  sourcesChecked: string[];
}

export type GeminiRoutingMode = 'auto' | 'flash_lite_only' | 'prefer_hydrogen';

export type GeminiErrorCategory =
  | 'invalid_request'
  | 'auth_permission'
  | 'rate_limit'
  | 'daily_quota_exhausted'
  | 'temporary_service'
  | 'timeout'
  | 'network'
  | 'unconfigured';

export interface GeminiModelUsageStat {
  model: string;
  tier: 'routine' | 'complex' | 'audio';
  requests: number;
  successes: number;
  cacheHits: number;
  errors: number;
  lastUsedAt: string | null;
  cooldownUntil: string | null;
  dailyExhaustedUntil: string | null;
  status: 'available' | 'cooldown' | 'daily_exhausted';
}

export interface GeminiRoutingStatus {
  configured: boolean;
  routingMode: GeminiRoutingMode;
  defaultRoutineModel: string;
  complexReasoningModel: string;
  transcriptionModel: string;
  lastSelectedModel: string;
  lastRouteReason: string;
  connectionStatus: 'ready' | 'degraded' | 'rate_limited' | 'quota_exhausted' | 'auth_error' | 'unconfigured';
  retryStatus: string | null;
  lastError: {
    code: number | null;
    category: GeminiErrorCategory;
    message: string;
    model: string;
    at: string;
  } | null;
  cacheSize: number;
  totalCacheHits: number;
  models: GeminiModelUsageStat[];
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
  isDefault: boolean;
}

export interface MicDiagnosticCheck {
  id: 'permission' | 'devices' | 'stream' | 'audio_level' | 'speech_engine';
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface MicDiagnosticReport {
  checkedAt: string;
  overall: 'ready' | 'degraded' | 'blocked';
  permissionState: 'granted' | 'denied' | 'prompt' | 'unknown';
  selectedDeviceLabel: string | null;
  detectedRmsLevel: number;
  checks: MicDiagnosticCheck[];
  guidance: string | null;
}

export interface ThirdPartyAppAdapter {
  id: string;
  name: string;
  aliases: string[];
  category: 'AI Assistant' | 'Communication' | 'Media' | 'Development' | 'Productivity' | 'Browser';
  preferredMode: 'desktop-first' | 'web-first';
  desktopExecutableCandidates: string[];
  appUserModelIds: string[];
  webUrl: string;
  supportedActions: Array<'open' | 'ask_prompt' | 'type_message' | 'search' | 'click_control' | 'read_elements' | 'media_control'>;
  uiaInputHints: string[];
  uiaSubmitHints: string[];
  webInputSelectors: string[];
  webSubmitSelectors: string[];
  authSafetyPolicy: string;
}

export interface AppSkillStepTemplate {
  tool: ToolName;
  description: string;
  defaultArgs?: Record<string, unknown>;
}

export interface AppSkill {
  id: string;
  name: string;
  targetApp: string;
  driver: 'playwright' | 'uia' | 'filesystem' | 'hybrid';
  description: string;
  triggerExamples: string[];
  steps: AppSkillStepTemplate[];
  builtIn: boolean;
  enabled: boolean;
  executionCount?: number;
  lastRunAt?: string | null;
  createdAt: string;
}

export interface SkillExecutionRecord {
  id: string;
  skillId: string;
  skillName: string;
  taskId: string | null;
  status: 'completed' | 'partial_host_required' | 'failed' | 'stopped';
  summary: string;
  executedAt: string;
}

export type LongTermMemoryCategory =
  | 'user_preference'
  | 'personal_workflow'
  | 'active_project'
  | 'frequent_app'
  | 'frequent_folder'
  | 'previous_task'
  | 'custom_instruction'
  | 'reusable_skill';

export interface MemoryPreference {
  id: string;
  key: string;
  value: string;
  category: 'preference' | 'app_path' | 'workflow_pattern' | LongTermMemoryCategory;
  tags?: string[];
  expiresAt?: string | null;
  pinned?: boolean;
  updatedAt: string;
}

export interface DiscoveredProject {
  name: string;
  relativePath: string;
  languages: string[];
  fileCount: number;
  hasTests: boolean;
  detectedTestRunner: string | null;
  entryFiles: string[];
  updatedAt: string;
}

export interface FileBackupRecord {
  id: string;
  originalPath: string;
  backupPath: string;
  createdAt: string;
  sizeBytes: number;
}

export type ScheduleFrequency = 'once' | 'daily' | 'weekdays' | 'weekly' | 'hourly';

export interface ScheduledTaskRecord {
  id: string;
  title: string;
  command: string;
  taskType: 'reminder' | 'workflow';
  frequency: ScheduleFrequency;
  scheduleLabel: string;
  nextRunAt: string;
  lastRunAt: string | null;
  runCount: number;
  status: 'active' | 'paused' | 'completed' | 'cancelled';
  lastResult: string | null;
  windowsTaskHint: string;
  createdAt: string;
}

export interface BackgroundNotification {
  id: string;
  scheduledTaskId: string | null;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'action_required';
  read: boolean;
  createdAt: string;
}

export interface ClipboardItemRecord {
  id: string;
  contentType: 'text' | 'code' | 'url' | 'image';
  preview: string;
  content: string;
  detectedLanguage?: string | null;
  createdAt: string;
}

export interface HealthProbeStatus {
  id: 'process' | 'gemini' | 'database' | 'automation' | 'voice' | 'resources';
  label: string;
  status: 'healthy' | 'degraded' | 'unavailable';
  detail: string;
  checkedAt: string;
}

export interface DiagnosticEvent {
  id: string;
  component: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  likelyCause: string;
  recoveryAction: string;
  recovered: boolean;
  createdAt: string;
}

export interface SystemHealthReport {
  checkedAt: string;
  overall: 'healthy' | 'degraded' | 'critical';
  uptimeSeconds: number;
  processMemoryMb: number;
  probes: HealthProbeStatus[];
  recentEvents: DiagnosticEvent[];
}

export interface SystemChangeLogEntry {
  id: string;
  tool: ToolName;
  actionSummary: string;
  status: StepStatus;
  resultMessage: string;
  createdAt: string;
}

export interface SensorReading<T> {
  supported: boolean;
  value: T | null;
  detail: string;
}

export interface SystemStatusSnapshot {
  collectedAt: string;
  hostPlatform: string;
  isWindowsHost: boolean;
  wifi: SensorReading<{ enabled: boolean; ssid: string | null; state: string }>;
  bluetooth: SensorReading<{ enabled: boolean; connectedDevices: string[] }>;
  internet: SensorReading<{ connected: boolean; interfaceName: string | null }>;
  battery: SensorReading<{ percent: number; charging: boolean; powerMode: string }>;
  brightness: SensorReading<{ percent: number }>;
  volume: SensorReading<{ percent: number; muted: boolean; outputDevice: string | null }>;
  cpu: { usagePercent: number; cores: number; model: string };
  memory: { usedGb: number; totalGb: number; usagePercent: number };
  disk: { usedGb: number; freeGb: number; totalGb: number; usagePercent: number; mount: string };
  unresponsiveApps: string[];
}

export interface PermissionSettings {
  initialSetupCompleted: boolean;
  microphoneExplained: boolean;
  autoApproveRoutineApps: boolean;
  scopes: Record<PermissionCategory, boolean>;
  launchOnStartup: boolean;
  emergencyStopHotkey: string;
  reasoningModel: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
  modelRoutingMode?: GeminiRoutingMode;
  thinkingDepth: 'LOW' | 'MEDIUM' | 'HIGH';
  continuousVoiceMode: boolean;
  wakeWordEnabled: boolean;
  selectedMicrophoneId?: string;
  voiceEngineMode?: 'auto' | 'gemini_audio' | 'web_speech';
  ttsEnabled: boolean;
  ttsVoiceName: string;
  ttsRate: number;
  // Module 3, 10, 13 user controls
  memoryAutoRetrieve?: boolean;
  memoryRetentionDays?: number;
  clipboardHistoryEnabled?: boolean;
  screenObservationEnabled?: boolean;
  runInBackground?: boolean;
}

export interface WorkspaceFileEntry {
  relativePath: string;
  name: string;
  type: 'file' | 'directory';
  sizeBytes: number;
  updatedAt: string;
}

export interface SystemSnapshot {
  runtime: RuntimeEnvironment;
  platform: string;
  geminiConfigured: boolean;
  workspaceRoot: string;
  sqlitePath: string;
  activeTask: AgentTask | null;
  recentTasks: AgentTask[];
  apps: InstalledAppRecord[];
  appDiscovery: AppDiscoveryStatus;
  browsers: BrowserInstallationStatus[];
  geminiStatus: GeminiRoutingStatus;
  adapters: ThirdPartyAppAdapter[];
  skills: AppSkill[];
  skillRuns: SkillExecutionRecord[];
  preferences: MemoryPreference[];
  permissions: PermissionSettings;
  workspaceFiles: WorkspaceFileEntry[];
  discoveredProjects: DiscoveredProject[];
  fileBackups: FileBackupRecord[];
  scheduledTasks: ScheduledTaskRecord[];
  notifications: BackgroundNotification[];
  clipboardHistory: ClipboardItemRecord[];
  systemStatus: SystemStatusSnapshot;
  systemLogs: SystemChangeLogEntry[];
  health: SystemHealthReport;
}
