import type {
  AgentTask,
  AppSkill,
  BrowserCommandRequest,
  BrowserInstallationStatus,
  MemoryPreference,
  PermissionSettings,
  ScheduleFrequency,
  SystemHealthReport,
  SystemSnapshot,
  SystemStatusSnapshot,
  ToolName,
} from '../shared/types';

export type DirectSystemToolName = Extract<
  ToolName,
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
>;

export interface ProjectTestRunClientResult {
  success: boolean;
  verified: boolean;
  runner: string;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  message: string;
}

interface ElectronBridge {
  getSnapshot: () => Promise<SystemSnapshot>;
  getSystemStatus: (forceRefresh?: boolean) => Promise<SystemStatusSnapshot>;
  executeSystemAction: (payload: {
    tool: DirectSystemToolName;
    args: Record<string, unknown>;
  }) => Promise<AgentTask>;
  executeCommand: (payload: { command: string; source: 'text' | 'voice' | 'quick_action' }) => Promise<AgentTask>;
  resolveConfirmation: (payload: { taskId: string; stepId: string; approved: boolean }) => Promise<AgentTask>;
  emergencyStop: () => Promise<{ stopped: boolean; task: AgentTask | null; message: string }>;
  cancelTask: () => Promise<{ cancelled: boolean; task: AgentTask | null; message: string }>;
  saveTaskAsSkill: (payload: { taskId: string; name: string; triggerPhrase: string; description?: string }) => Promise<AppSkill>;
  updatePermissions: (patch: Partial<PermissionSettings>) => Promise<PermissionSettings>;
  toggleAppPermission: (payload: { appId: string; autoLaunchAllowed: boolean }) => Promise<unknown>;
  rescanApps: () => Promise<unknown>;
  getBrowsers?: (forceRefresh?: boolean) => Promise<BrowserInstallationStatus[]>;
  executeBrowserAction?: (payload: BrowserCommandRequest) => Promise<AgentTask>;
  createSkill: (payload: {
    name: string;
    targetApp: string;
    driver: AppSkill['driver'];
    description: string;
    triggerExamples: string[];
  }) => Promise<AppSkill>;
  updateSkill: (payload: {
    skillId: string;
    patch: Partial<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      enabled: boolean;
    }>;
  }) => Promise<AppSkill[]>;
  importSkills: (payload: { skills: unknown[] }) => Promise<AppSkill[]>;
  deleteSkill: (skillId: string) => Promise<AppSkill[]>;
  upsertPreference: (payload: {
    key: string;
    value: string;
    category: MemoryPreference['category'];
    expiresAt?: string | null;
    pinned?: boolean;
  }) => Promise<MemoryPreference[]>;
  deletePreference: (prefId: string) => Promise<MemoryPreference[]>;
  clearHistory: () => Promise<{ cleared: boolean }>;
  readWorkspaceFile: (relativePath: string) => Promise<{ success: boolean; data?: { content: string; relativePath: string } }>;
  runProjectTests: (payload: { projectPath: string; runner?: string }) => Promise<ProjectTestRunClientResult>;
  restoreBackup: (backupId: string) => Promise<{ success: boolean; verified: boolean; message: string }>;
  createScheduledTask: (payload: {
    title: string;
    command: string;
    taskType: 'reminder' | 'workflow';
    frequency: ScheduleFrequency;
    scheduleLabel: string;
    nextRunAt?: string;
  }) => Promise<unknown>;
  updateScheduledTask: (payload: { id: string; status: 'active' | 'paused' | 'cancelled' }) => Promise<unknown>;
  runScheduledTask: (id: string) => Promise<unknown>;
  deleteScheduledTask: (id: string) => Promise<unknown>;
  markNotificationsRead: () => Promise<unknown>;
  analyzeClipboard: (payload: { text?: string; imageBase64?: string; instruction?: string }) => Promise<{
    analysis: string;
    classification: { contentType: string; detectedLanguage: string | null; containsSecret: boolean };
  }>;
  clearClipboard: () => Promise<{ cleared: boolean }>;
  runDiagnosticsRecovery: () => Promise<{ actions: string[]; report: SystemHealthReport }>;
  getMicPermissionStatus?: () => Promise<{
    electronHandlerConfigured: boolean;
    platform: string;
    windowsPrivacyGuidance: string;
  }>;
  transcribeAudio?: (payload: { audioBase64: string; mimeType: string }) => Promise<{
    transcript: string;
    modelUsed: string;
    routeReason: string;
  }>;
  onEmergencyStopTriggered?: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    babymonster?: ElectronBridge;
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
  }
  return body as T;
}

export const babymonsterClient = {
  isElectron(): boolean {
    return typeof window !== 'undefined' && Boolean(window.babymonster);
  },

  async getSnapshot(): Promise<SystemSnapshot> {
    if (window.babymonster) {
      return window.babymonster.getSnapshot();
    }
    return apiJson<SystemSnapshot>('/api/snapshot');
  },

  async getSystemStatus(forceRefresh = false): Promise<SystemStatusSnapshot> {
    if (window.babymonster) {
      return window.babymonster.getSystemStatus(forceRefresh);
    }
    return apiJson<SystemStatusSnapshot>(`/api/system/status${forceRefresh ? '?force=1' : ''}`);
  },

  async executeSystemAction(
    tool: DirectSystemToolName,
    args: Record<string, unknown>,
  ): Promise<{ task: AgentTask; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const task = await window.babymonster.executeSystemAction({ tool, args });
      const snapshot = await window.babymonster.getSnapshot();
      return { task, snapshot };
    }
    return apiJson<{ task: AgentTask; snapshot: SystemSnapshot }>('/api/system/action', {
      method: 'POST',
      body: JSON.stringify({ tool, args }),
    });
  },

  async executeCommand(
    command: string,
    source: 'text' | 'voice' | 'quick_action',
  ): Promise<{ task: AgentTask; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const task = await window.babymonster.executeCommand({ command, source });
      const snapshot = await window.babymonster.getSnapshot();
      return { task, snapshot };
    }
    return apiJson<{ task: AgentTask; snapshot: SystemSnapshot }>('/api/agent/command', {
      method: 'POST',
      body: JSON.stringify({ command, source }),
    });
  },

  async resolveConfirmation(
    taskId: string,
    stepId: string,
    approved: boolean,
  ): Promise<{ task: AgentTask; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const task = await window.babymonster.resolveConfirmation({ taskId, stepId, approved });
      const snapshot = await window.babymonster.getSnapshot();
      return { task, snapshot };
    }
    return apiJson<{ task: AgentTask; snapshot: SystemSnapshot }>('/api/agent/confirm', {
      method: 'POST',
      body: JSON.stringify({ taskId, stepId, approved }),
    });
  },

  async emergencyStop(): Promise<{ stopped: boolean; message: string; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const res = await window.babymonster.emergencyStop();
      const snapshot = await window.babymonster.getSnapshot();
      return { stopped: res.stopped, message: res.message, snapshot };
    }
    return apiJson<{ stopped: boolean; message: string; snapshot: SystemSnapshot }>('/api/agent/stop', {
      method: 'POST',
    });
  },

  async cancelTask(): Promise<{ cancelled: boolean; message: string; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const res = await window.babymonster.cancelTask();
      const snapshot = await window.babymonster.getSnapshot();
      return { cancelled: res.cancelled, message: res.message, snapshot };
    }
    return apiJson<{ cancelled: boolean; message: string; snapshot: SystemSnapshot }>('/api/agent/cancel', {
      method: 'POST',
    });
  },

  async saveTaskAsSkill(
    taskId: string,
    payload: { name: string; triggerPhrase: string; description?: string },
  ): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.saveTaskAsSkill({ taskId, ...payload });
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/tasks/${encodeURIComponent(taskId)}/save-skill`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.snapshot;
  },

  async updatePermissions(patch: Partial<PermissionSettings>): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.updatePermissions(patch);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/permissions', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.snapshot;
  },

  async toggleAppPermission(appId: string, autoLaunchAllowed: boolean): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.toggleAppPermission({ appId, autoLaunchAllowed });
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/apps/${encodeURIComponent(appId)}/permission`, {
      method: 'PATCH',
      body: JSON.stringify({ autoLaunchAllowed }),
    });
    return res.snapshot;
  },

  async rescanApps(): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.rescanApps();
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/apps/rescan', {
      method: 'POST',
    });
    return res.snapshot;
  },

  async refreshBrowsers(): Promise<BrowserInstallationStatus[]> {
    if (window.babymonster?.getBrowsers) {
      return window.babymonster.getBrowsers(true);
    }
    const res = await apiJson<{ browsers: BrowserInstallationStatus[] }>('/api/browsers?force=1');
    return res.browsers;
  },

  async executeBrowserAction(
    payload: BrowserCommandRequest,
  ): Promise<{ task: AgentTask; snapshot: SystemSnapshot }> {
    if (window.babymonster?.executeBrowserAction) {
      const task = await window.babymonster.executeBrowserAction(payload);
      const snapshot = await window.babymonster.getSnapshot();
      return { task, snapshot };
    }
    return apiJson<{ task: AgentTask; snapshot: SystemSnapshot }>('/api/browsers/action', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getMicPermissionStatus(): Promise<{
    electronHandlerConfigured: boolean;
    platform: string;
    windowsPrivacyGuidance: string;
  }> {
    if (window.babymonster?.getMicPermissionStatus) {
      return window.babymonster.getMicPermissionStatus();
    }
    return {
      electronHandlerConfigured: false,
      platform: typeof navigator !== 'undefined' ? navigator.platform : 'web',
      windowsPrivacyGuidance:
        'Browser / Windows 11: Allow microphone permission in your browser site settings and Windows Settings > Privacy & security > Microphone.',
    };
  },

  async transcribeAudio(
    audioBase64: string,
    mimeType: string,
  ): Promise<{ transcript: string; modelUsed: string; routeReason: string }> {
    if (window.babymonster?.transcribeAudio) {
      return window.babymonster.transcribeAudio({ audioBase64, mimeType });
    }
    return apiJson<{ transcript: string; modelUsed: string; routeReason: string }>('/api/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audioBase64, mimeType }),
    });
  },

  async createSkill(payload: {
    name: string;
    targetApp: string;
    driver: AppSkill['driver'];
    description: string;
    triggerExamples: string[];
  }): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.createSkill(payload);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.snapshot;
  },

  async updateSkill(
    skillId: string,
    patch: Partial<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      enabled: boolean;
    }>,
  ): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.updateSkill({ skillId, patch });
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.snapshot;
  },

  async importSkills(skills: unknown[]): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.importSkills({ skills });
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/skills/import', {
      method: 'POST',
      body: JSON.stringify({ skills }),
    });
    return res.snapshot;
  },

  async deleteSkill(skillId: string): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.deleteSkill(skillId);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: 'DELETE',
    });
    return res.snapshot;
  },

  async upsertPreference(payload: {
    key: string;
    value: string;
    category: MemoryPreference['category'];
    expiresAt?: string | null;
    pinned?: boolean;
  }): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.upsertPreference(payload);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/memory/preferences', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.snapshot;
  },

  async deletePreference(prefId: string): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.deletePreference(prefId);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(
      `/api/memory/preferences/${encodeURIComponent(prefId)}`,
      { method: 'DELETE' },
    );
    return res.snapshot;
  },

  async clearHistory(): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.clearHistory();
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/memory/history', {
      method: 'DELETE',
    });
    return res.snapshot;
  },

  async readWorkspaceFile(relativePath: string): Promise<{ relativePath: string; content: string }> {
    if (window.babymonster) {
      const res = await window.babymonster.readWorkspaceFile(relativePath);
      return res.data ?? { relativePath, content: '' };
    }
    const res = await apiJson<{ data: { relativePath: string; content: string } }>(
      `/api/workspace/file?path=${encodeURIComponent(relativePath)}`,
    );
    return res.data;
  },

  async runProjectTests(
    projectPath: string,
    runner = 'auto',
  ): Promise<{ result: ProjectTestRunClientResult; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const result = await window.babymonster.runProjectTests({ projectPath, runner });
      const snapshot = await window.babymonster.getSnapshot();
      return { result, snapshot };
    }
    return apiJson<{ result: ProjectTestRunClientResult; snapshot: SystemSnapshot }>('/api/coding/run-tests', {
      method: 'POST',
      body: JSON.stringify({ projectPath, runner }),
    });
  },

  async restoreBackup(
    backupId: string,
  ): Promise<{ result: { success: boolean; verified: boolean; message: string }; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const result = await window.babymonster.restoreBackup(backupId);
      const snapshot = await window.babymonster.getSnapshot();
      return { result, snapshot };
    }
    return apiJson<{ result: { success: boolean; verified: boolean; message: string }; snapshot: SystemSnapshot }>(
      '/api/coding/restore-backup',
      {
        method: 'POST',
        body: JSON.stringify({ backupId }),
      },
    );
  },

  async createScheduledTask(payload: {
    title: string;
    command: string;
    taskType: 'reminder' | 'workflow';
    frequency: ScheduleFrequency;
    scheduleLabel: string;
    nextRunAt?: string;
  }): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.createScheduledTask(payload);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/scheduler', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.snapshot;
  },

  async updateScheduledTask(
    id: string,
    status: 'active' | 'paused' | 'cancelled',
  ): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.updateScheduledTask({ id, status });
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/scheduler/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    return res.snapshot;
  },

  async runScheduledTaskNow(id: string): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.runScheduledTask(id);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/scheduler/${encodeURIComponent(id)}/run`, {
      method: 'POST',
    });
    return res.snapshot;
  },

  async deleteScheduledTask(id: string): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.deleteScheduledTask(id);
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>(`/api/scheduler/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return res.snapshot;
  },

  async markNotificationsRead(): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.markNotificationsRead();
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/notifications/read', {
      method: 'POST',
    });
    return res.snapshot;
  },

  async analyzeClipboard(payload: {
    text?: string;
    imageBase64?: string;
    instruction?: string;
  }): Promise<{
    analysis: string;
    classification: { contentType: string; detectedLanguage: string | null; containsSecret: boolean };
    snapshot: SystemSnapshot;
  }> {
    if (window.babymonster) {
      const res = await window.babymonster.analyzeClipboard(payload);
      const snapshot = await window.babymonster.getSnapshot();
      return { ...res, snapshot };
    }
    return apiJson<{
      analysis: string;
      classification: { contentType: string; detectedLanguage: string | null; containsSecret: boolean };
      snapshot: SystemSnapshot;
    }>('/api/clipboard/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async clearClipboardHistory(): Promise<SystemSnapshot> {
    if (window.babymonster) {
      await window.babymonster.clearClipboard();
      return window.babymonster.getSnapshot();
    }
    const res = await apiJson<{ snapshot: SystemSnapshot }>('/api/clipboard', {
      method: 'DELETE',
    });
    return res.snapshot;
  },

  async runDiagnosticsRecovery(): Promise<{ actions: string[]; report: SystemHealthReport; snapshot: SystemSnapshot }> {
    if (window.babymonster) {
      const res = await window.babymonster.runDiagnosticsRecovery();
      const snapshot = await window.babymonster.getSnapshot();
      return { ...res, snapshot };
    }
    return apiJson<{ actions: string[]; report: SystemHealthReport; snapshot: SystemSnapshot }>('/api/health/recover', {
      method: 'POST',
    });
  },
};
