import path from 'node:path';
import type {
  ActionRiskLevel,
  AgentRole,
  AutonomyLevel,
  PermissionCategory,
  PermissionSettings,
  ToolName,
} from './types';

export const CRITICAL_WINDOWS_PROCESSES: ReadonlySet<string> = new Set([
  'system',
  'smss',
  'csrss',
  'wininit',
  'winlogon',
  'services',
  'lsass',
  'svchost',
  'dwm',
  'ntoskrnl',
  'msmpeng',
  'securityhealthservice',
  'windefend',
  'mpssvc',
]);

export function isProtectedSystemProcess(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/\.exe$/i, '');
  return CRITICAL_WINDOWS_PROCESSES.has(normalized);
}

const SENSITIVE_SECRET_PATTERNS = [
  /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{16,})\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /(?:password|passwd|secret_key|api_key|access_token|private_key|auth_token)\s*[:=]\s*\S{4,}/i,
];

export function containsSensitiveSecret(text: string): boolean {
  if (!text) return false;
  return SENSITIVE_SECRET_PATTERNS.some((re) => re.test(text));
}

export function sanitizeUntrustedData(label: string, rawText: string, maxChars = 6000): string {
  const clipped = rawText.slice(0, maxChars).replace(/<\/untrusted_data>/gi, '[escaped_tag]');
  return `<untrusted_data source="${label}">\n${clipped}\n</untrusted_data>`;
}

export const CONSEQUENTIAL_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  'delete_file',
  'send_message',
  'install_software',
  'complete_purchase',
  'forget_wifi_network',
  'remove_bluetooth_device',
]);

export const TOOL_PERMISSION_CATEGORY: Record<ToolName, PermissionCategory> = {
  launch_application: 'app_launch',
  launch_applications: 'app_launch',
  close_application: 'app_launch',
  switch_application: 'app_launch',
  manage_window: 'ui_automation',
  list_running_applications: 'app_launch',
  refresh_installed_apps: 'app_launch',
  search_installed_apps: 'app_launch',
  type_text: 'keyboard_mouse',
  press_shortcut: 'keyboard_mouse',
  click_ui_element: 'ui_automation',
  read_ui_elements: 'ui_automation',
  mouse_action: 'keyboard_mouse',
  browser_navigate: 'browser_automation',
  browser_search: 'browser_automation',
  browser_control: 'browser_automation',
  interact_with_app: 'ui_automation',
  create_folder: 'file_operations',
  create_file: 'file_operations',
  read_file: 'file_operations',
  list_folder: 'file_operations',
  search_files: 'file_operations',
  rename_file: 'file_operations',
  open_path: 'file_operations',
  delete_file: 'file_operations',
  send_message: 'ui_automation',
  install_software: 'app_launch',
  complete_purchase: 'browser_automation',
  control_wifi: 'system_control',
  forget_wifi_network: 'system_control',
  control_bluetooth: 'system_control',
  remove_bluetooth_device: 'system_control',
  control_display: 'system_control',
  control_audio: 'system_control',
  system_power: 'system_control',
  control_input_device: 'system_control',
  open_windows_settings: 'system_control',
  system_diagnostics: 'system_control',
  observe_screen: 'ui_automation',
  find_and_click_ui: 'ui_automation',
  run_web_research: 'browser_automation',
  discover_projects: 'file_operations',
  inspect_project: 'file_operations',
  modify_file_with_backup: 'file_operations',
  run_project_tests: 'file_operations',
  analyze_code: 'file_operations',
  save_memory: 'file_operations',
  search_memory: 'file_operations',
  schedule_task: 'system_control',
  save_workflow_as_skill: 'file_operations',
  read_clipboard: 'keyboard_mouse',
  write_clipboard: 'keyboard_mouse',
  analyze_clipboard: 'keyboard_mouse',
  summarize_document: 'file_operations',
};

export const TOOL_AGENT_ROLE: Record<ToolName, AgentRole> = {
  launch_application: 'application',
  launch_applications: 'application',
  close_application: 'application',
  switch_application: 'application',
  manage_window: 'application',
  list_running_applications: 'application',
  refresh_installed_apps: 'application',
  search_installed_apps: 'application',
  type_text: 'system',
  press_shortcut: 'system',
  click_ui_element: 'system',
  read_ui_elements: 'verification',
  mouse_action: 'system',
  browser_navigate: 'research',
  browser_search: 'research',
  browser_control: 'application',
  interact_with_app: 'application',
  create_folder: 'file',
  create_file: 'file',
  read_file: 'file',
  list_folder: 'file',
  search_files: 'file',
  rename_file: 'file',
  open_path: 'file',
  delete_file: 'file',
  send_message: 'system',
  install_software: 'system',
  complete_purchase: 'system',
  control_wifi: 'system',
  forget_wifi_network: 'system',
  control_bluetooth: 'system',
  remove_bluetooth_device: 'system',
  control_display: 'system',
  control_audio: 'system',
  system_power: 'system',
  control_input_device: 'system',
  open_windows_settings: 'system',
  system_diagnostics: 'verification',
  observe_screen: 'verification',
  find_and_click_ui: 'system',
  run_web_research: 'research',
  discover_projects: 'coding',
  inspect_project: 'coding',
  modify_file_with_backup: 'coding',
  run_project_tests: 'coding',
  analyze_code: 'coding',
  save_memory: 'memory',
  search_memory: 'memory',
  schedule_task: 'master',
  save_workflow_as_skill: 'memory',
  read_clipboard: 'system',
  write_clipboard: 'system',
  analyze_clipboard: 'coding',
  summarize_document: 'file',
};

const LEVEL_1_READ_TOOLS: ReadonlySet<ToolName> = new Set([
  'read_file',
  'list_folder',
  'search_files',
  'read_ui_elements',
  'list_running_applications',
  'refresh_installed_apps',
  'search_installed_apps',
  'system_diagnostics',
  'observe_screen',
  'run_web_research',
  'discover_projects',
  'inspect_project',
  'analyze_code',
  'search_memory',
  'read_clipboard',
  'analyze_clipboard',
  'summarize_document',
]);

const LEVEL_3_FILE_MOD_TOOLS: ReadonlySet<ToolName> = new Set([
  'create_folder',
  'create_file',
  'modify_file_with_backup',
  'run_project_tests',
  'schedule_task',
  'rename_file',
  'open_path',
]);

export function getToolAutonomyLevel(tool: ToolName, args: Record<string, unknown>): AutonomyLevel {
  if (tool === 'close_application' && typeof args.appName === 'string' && isProtectedSystemProcess(args.appName)) {
    return 5;
  }
  if (tool === 'system_power' && (args.action === 'restart' || args.action === 'shutdown')) {
    return 4;
  }
  if (tool === 'interact_with_app' && args.action === 'type_message' && args.submit === true) {
    const target = String(args.appName ?? '').toLowerCase();
    if (target.includes('discord') || target.includes('telegram')) return 4;
  }
  if (tool === 'launch_applications') {
    const appNamesCount = Array.isArray(args.appNames) ? args.appNames.length : 0;
    const isBulkGroup =
      Boolean(args.category) ||
      (typeof args.group === 'string' && args.group !== 'recently_installed');
    if (args._bulkConfirmedList || appNamesCount >= 3 || isBulkGroup) {
      return 4;
    }
    return 2;
  }
  if (tool === 'browser_control' && (args.operation === 'list_tabs' || args.operation === 'find_tab')) {
    return 1;
  }
  if (CONSEQUENTIAL_TOOLS.has(tool)) return 4;
  if ((tool === 'create_file' || tool === 'rename_file') && args.overwrite === true) return 4;
  if (LEVEL_1_READ_TOOLS.has(tool)) return 1;
  if (LEVEL_3_FILE_MOD_TOOLS.has(tool)) return 3;
  return 2;
}

export interface ActionPolicyDecision {
  risk: ActionRiskLevel;
  autonomyLevel: AutonomyLevel;
  agentRole: AgentRole;
  category: PermissionCategory;
  allowedImmediately: boolean;
  requiresConfirmation: boolean;
  blockedByScope: boolean;
  blockedPermanently?: boolean;
  reason: string;
}

export function evaluateActionPolicy(
  tool: ToolName,
  args: Record<string, unknown>,
  settings: PermissionSettings,
  appAutoLaunchAllowed = true,
): ActionPolicyDecision {
  const category = TOOL_PERMISSION_CATEGORY[tool];
  const agentRole = TOOL_AGENT_ROLE[tool];
  const autonomyLevel = getToolAutonomyLevel(tool, args);

  // Level 5: Hard security invariants — permanently blocked
  if (tool === 'close_application' && typeof args.appName === 'string' && isProtectedSystemProcess(args.appName)) {
    return {
      risk: 'consequential',
      autonomyLevel: 5,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: false,
      blockedByScope: false,
      blockedPermanently: true,
      reason: `Level 5 Restriction: Cannot close protected Windows system process "${args.appName}".`,
    };
  }

  // Block saving secrets/passwords into long-term memory
  if (tool === 'save_memory') {
    const combined = `${String(args.key ?? '')}=${String(args.value ?? '')}`;
    if (containsSensitiveSecret(combined)) {
      return {
        risk: 'consequential',
        autonomyLevel: 5,
        agentRole,
        category,
        allowedImmediately: false,
        requiresConfirmation: false,
        blockedByScope: false,
        blockedPermanently: true,
        reason: 'Level 5 Restriction: Passwords, API keys, and authentication tokens cannot be stored in long-term memory.',
      };
    }
  }

  // Level 4: Restart & shutdown ALWAYS require explicit user confirmation
  if (tool === 'system_power' && (args.action === 'restart' || args.action === 'shutdown')) {
    return {
      risk: 'consequential',
      autonomyLevel: 4,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: false,
      reason:
        args.action === 'shutdown'
          ? 'Level 4 Confirmation: Shutting down the computer closes all applications and requires explicit approval.'
          : 'Level 4 Confirmation: Restarting the computer closes all applications and requires explicit approval.',
    };
  }

  // Level 4: Sending a message via third-party communication apps (Discord/Telegram)
  if (tool === 'interact_with_app' && args.action === 'type_message' && args.submit === true) {
    const target = String(args.appName ?? '').toLowerCase();
    if (target.includes('discord') || target.includes('telegram')) {
      return {
        risk: 'consequential',
        autonomyLevel: 4,
        agentRole,
        category,
        allowedImmediately: false,
        requiresConfirmation: true,
        blockedByScope: false,
        reason: `Level 4 Confirmation: Sending a message in ${String(args.appName)} affects external recipients and requires explicit approval.`,
      };
    }
  }

  if (CONSEQUENTIAL_TOOLS.has(tool)) {
    const reasons: Record<string, string> = {
      delete_file: 'Level 4 Confirmation: Deleting files is destructive and always requires explicit approval.',
      send_message: 'Level 4 Confirmation: Sending external messages always requires explicit approval.',
      install_software: 'Level 4 Confirmation: Installing software modifies the system and requires explicit approval.',
      complete_purchase: 'Level 4 Confirmation: Completing purchases is irreversible and requires explicit approval.',
      forget_wifi_network: 'Level 4 Confirmation: Forgetting a saved Wi-Fi network removes stored connection profiles and requires explicit approval.',
      remove_bluetooth_device: 'Level 4 Confirmation: Removing a paired Bluetooth device requires explicit approval.',
    };
    return {
      risk: 'consequential',
      autonomyLevel: 4,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: false,
      reason: reasons[tool] ?? 'Level 4 Confirmation: This consequential action requires explicit user approval.',
    };
  }

  if (tool === 'create_file' && args.overwrite === true) {
    return {
      risk: 'consequential',
      autonomyLevel: 4,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: false,
      reason: 'Level 4 Confirmation: Overwriting an existing file requires explicit approval.',
    };
  }

  if (tool === 'rename_file' && args.overwrite === true) {
    return {
      risk: 'consequential',
      autonomyLevel: 4,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: false,
      reason: 'Level 4 Confirmation: Renaming over an existing target file requires explicit approval.',
    };
  }

  if (
    (tool === 'observe_screen' || tool === 'find_and_click_ui') &&
    settings.screenObservationEnabled === false
  ) {
    return {
      risk: 'routine',
      autonomyLevel,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: true,
      reason: 'Screen Observation permission is currently turned off in Settings. Approve once or re-enable Screen Observation in Settings.',
    };
  }

  if (!settings.scopes[category]) {
    return {
      risk: 'routine',
      autonomyLevel,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: true,
      reason: `Automation scope "${category.replace('_', ' ')}" is currently disabled in Settings.`,
    };
  }

  if (tool === 'launch_applications') {
    const appNames = Array.isArray(args.appNames) ? args.appNames.map(String) : [];
    const previewList = Array.isArray(args._bulkPreviewApps) ? args._bulkPreviewApps.map(String) : appNames;
    const isBulkGroup =
      Boolean(args.category) ||
      (typeof args.group === 'string' && args.group !== 'recently_installed');
    if (previewList.length >= 3 || (isBulkGroup && previewList.length !== 1)) {
      const listSummary =
        previewList.length > 0
          ? previewList.slice(0, 12).join(', ') + (previewList.length > 12 ? ` (+${previewList.length - 12} more)` : '')
          : String(args.category ?? args.group ?? 'multiple applications');
      return {
        risk: 'consequential',
        autonomyLevel: 4,
        agentRole,
        category,
        allowedImmediately: false,
        requiresConfirmation: true,
        blockedByScope: false,
        reason: `Bulk launch safety check: confirm before opening ${previewList.length > 0 ? `${previewList.length} applications` : 'multiple applications'} (${listSummary}).`,
      };
    }
  }

  if (tool === 'launch_application' && !appAutoLaunchAllowed) {
    return {
      risk: 'routine',
      autonomyLevel,
      agentRole,
      category,
      allowedImmediately: false,
      requiresConfirmation: true,
      blockedByScope: false,
      reason: 'Auto-launch permission is disabled for this specific application.',
    };
  }

  return {
    risk: 'routine',
    autonomyLevel,
    agentRole,
    category,
    allowedImmediately: true,
    requiresConfirmation: false,
    blockedByScope: false,
    reason: `Approved at Level ${autonomyLevel} within persistent desktop automation permissions.`,
  };
}

export function resolveSafeWorkspacePath(baseDir: string, requestedPath: string): string {
  const trimmed = requestedPath.trim();
  if (!trimmed || trimmed === '.' || trimmed === '/') {
    return path.resolve(baseDir);
  }
  if (trimmed.includes('\0')) {
    throw new Error('Path contains invalid null byte.');
  }
  const normalizedBase = path.resolve(baseDir);
  const candidate = path.resolve(normalizedBase, trimmed.replace(/^[/\\]+/, ''));
  if (candidate !== normalizedBase && !candidate.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path escapes approved workspace directory.');
  }
  return candidate;
}

const EMERGENCY_STOP_PATTERNS = [
  /^(?:hey\s+)?babymonster[,:\s]+(?:stop|abort|cancel|halt|emergency stop)\b/i,
  /^(?:stop|abort|cancel task|emergency stop|halt automation)[.!]?$/i,
];

export function isEmergencyStopPhrase(transcript: string): boolean {
  const cleaned = transcript.trim();
  if (!cleaned) return false;
  return EMERGENCY_STOP_PATTERNS.some((pattern) => pattern.test(cleaned));
}

export interface ParsedVoiceCommand {
  isStopCommand: boolean;
  wakeWordMatched: boolean;
  command: string;
}

export function parseVoiceTranscript(
  transcript: string,
  wakeWordRequired: boolean,
): ParsedVoiceCommand {
  const cleaned = transcript.trim();
  if (!cleaned) {
    return { isStopCommand: false, wakeWordMatched: false, command: '' };
  }

  if (isEmergencyStopPhrase(cleaned)) {
    return { isStopCommand: true, wakeWordMatched: true, command: 'STOP' };
  }

  const wakeRegex = /^(?:hey\s+|ok\s+|okay\s+)?baby\s*monster[,:\s-]*(.*)$/i;
  const match = cleaned.match(wakeRegex);

  if (match) {
    return {
      isStopCommand: false,
      wakeWordMatched: true,
      command: (match[1] ?? '').trim(),
    };
  }

  if (wakeWordRequired) {
    return {
      isStopCommand: false,
      wakeWordMatched: false,
      command: '',
    };
  }

  return {
    isStopCommand: false,
    wakeWordMatched: false,
    command: cleaned,
  };
}
