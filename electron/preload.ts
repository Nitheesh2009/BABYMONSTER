import { contextBridge, ipcRenderer } from 'electron';

const babymonsterBridge = {
  getSnapshot: () => ipcRenderer.invoke('babymonster:get-snapshot'),
  getSystemStatus: (forceRefresh?: boolean) =>
    ipcRenderer.invoke('babymonster:get-system-status', Boolean(forceRefresh)),
  executeSystemAction: (payload: { tool: string; args: Record<string, unknown> }) =>
    ipcRenderer.invoke('babymonster:execute-system-action', payload),
  executeCommand: (payload: { command: string; source: 'text' | 'voice' | 'quick_action' }) =>
    ipcRenderer.invoke('babymonster:execute-command', payload),
  resolveConfirmation: (payload: { taskId: string; stepId: string; approved: boolean }) =>
    ipcRenderer.invoke('babymonster:resolve-confirmation', payload),
  emergencyStop: () => ipcRenderer.invoke('babymonster:emergency-stop'),
  cancelTask: () => ipcRenderer.invoke('babymonster:cancel-task'),
  saveTaskAsSkill: (payload: { taskId: string; name: string; triggerPhrase: string; description?: string }) =>
    ipcRenderer.invoke('babymonster:save-task-as-skill', payload),
  updatePermissions: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:update-permissions', patch),
  toggleAppPermission: (payload: { appId: string; autoLaunchAllowed: boolean }) =>
    ipcRenderer.invoke('babymonster:toggle-app-permission', payload),
  rescanApps: () => ipcRenderer.invoke('babymonster:rescan-apps'),
  getBrowsers: (forceRefresh = true) =>
    ipcRenderer.invoke('babymonster:get-browsers', Boolean(forceRefresh)),
  executeBrowserAction: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:browser-action', payload),
  createSkill: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:create-skill', payload),
  updateSkill: (payload: { skillId: string; patch: Record<string, unknown> }) =>
    ipcRenderer.invoke('babymonster:update-skill', payload),
  importSkills: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:import-skills', payload),
  deleteSkill: (skillId: string) => ipcRenderer.invoke('babymonster:delete-skill', skillId),
  upsertPreference: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:upsert-preference', payload),
  deletePreference: (prefId: string) => ipcRenderer.invoke('babymonster:delete-preference', prefId),
  clearHistory: () => ipcRenderer.invoke('babymonster:clear-history'),
  readWorkspaceFile: (relativePath: string) =>
    ipcRenderer.invoke('babymonster:read-file', relativePath),
  runProjectTests: (payload: { projectPath: string; runner?: string }) =>
    ipcRenderer.invoke('babymonster:run-project-tests', payload),
  restoreBackup: (backupId: string) => ipcRenderer.invoke('babymonster:restore-backup', backupId),
  createScheduledTask: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('babymonster:create-scheduled-task', payload),
  updateScheduledTask: (payload: { id: string; status: 'active' | 'paused' | 'cancelled' }) =>
    ipcRenderer.invoke('babymonster:update-scheduled-task', payload),
  runScheduledTask: (id: string) => ipcRenderer.invoke('babymonster:run-scheduled-task', id),
  deleteScheduledTask: (id: string) => ipcRenderer.invoke('babymonster:delete-scheduled-task', id),
  markNotificationsRead: () => ipcRenderer.invoke('babymonster:mark-notifications-read'),
  analyzeClipboard: (payload: { text?: string; imageBase64?: string; instruction?: string }) =>
    ipcRenderer.invoke('babymonster:analyze-clipboard', payload),
  clearClipboard: () => ipcRenderer.invoke('babymonster:clear-clipboard'),
  runDiagnosticsRecovery: () => ipcRenderer.invoke('babymonster:run-diagnostics-recovery'),
  getMicPermissionStatus: () => ipcRenderer.invoke('babymonster:get-mic-permission-status'),
  transcribeAudio: (payload: { audioBase64: string; mimeType: string }) =>
    ipcRenderer.invoke('babymonster:transcribe-audio', payload),
  onEmergencyStopTriggered: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('babymonster:emergency-stop-triggered', handler);
    return () => ipcRenderer.removeListener('babymonster:emergency-stop-triggered', handler);
  },
};

contextBridge.exposeInMainWorld('babymonster', babymonsterBridge);
