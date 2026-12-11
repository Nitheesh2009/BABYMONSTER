import { AlertTriangle, CheckCircle2, Mic, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AudioInputDeviceInfo,
  GeminiRoutingStatus,
  MicDiagnosticReport,
  PermissionCategory,
  PermissionSettings,
  RuntimeEnvironment,
} from '../shared/types';
import { babymonsterClient } from '../services/apiClient';
import {
  listAudioInputDevices,
  listSpeechVoices,
  queryBrowserMicPermission,
  recordVoiceTestSample,
  runMicrophoneDiagnostics,
  type RecordingTestResult,
} from '../services/voiceService';

interface SettingsViewProps {
  permissions: PermissionSettings;
  geminiConfigured: boolean;
  geminiStatus: GeminiRoutingStatus;
  runtime: RuntimeEnvironment;
  onUpdatePermissions: (patch: Partial<PermissionSettings>) => Promise<void>;
}

const SCOPE_DESCRIPTIONS: Array<{
  key: PermissionCategory;
  label: string;
  description: string;
}> = [
  {
    key: 'app_launch',
    label: 'Direct Application Launching',
    description: 'Open, switch, and close approved Windows applications without repetitive prompts.',
  },
  {
    key: 'ui_automation',
    label: 'Windows UI Automation (UIA)',
    description: 'Read accessible UI controls and invoke buttons, menus, and dialogs directly.',
  },
  {
    key: 'keyboard_mouse',
    label: 'Keyboard & Mouse Input',
    description: 'Type text, press validated shortcuts, and click/scroll inside active windows.',
  },
  {
    key: 'browser_automation',
    label: 'Playwright Browser Control',
    description: 'Navigate and search inside Google Chrome and Microsoft Edge.',
  },
  {
    key: 'file_operations',
    label: 'Workspace File & Coding Intelligence',
    description: 'Create folders, modify files with automatic backups, run allowlisted tests, and search inside approved paths.',
  },
  {
    key: 'system_control',
    label: 'Windows 11 System & Device Control',
    description:
      'Manage Wi-Fi, Bluetooth, display brightness, audio volume, touchpad/keyboard settings, diagnostics, and allowlisted Windows Settings.',
  },
];

const AUTONOMY_LEVELS = [
  {
    level: 'Level 1 — Read',
    policy: 'Automatic',
    examples: 'Read files, inspect projects, observe screen UI, search memory, web research, diagnostics.',
  },
  {
    level: 'Level 2 — Routine Actions',
    policy: 'Automatic (within enabled scopes)',
    examples: 'Launch approved apps, browser search, Wi-Fi/Bluetooth/audio/display adjustments, clipboard read/write.',
  },
  {
    level: 'Level 3 — File Modification',
    policy: 'Automatic with Backup & Verification',
    examples: 'Create/edit/rename workspace files, modify code with automatic .babymonster_backups snapshot, run allowlisted tests.',
  },
  {
    level: 'Level 4 — Consequential Actions',
    policy: 'Explicit Confirmation Required',
    examples: 'Delete files, restart/shut down PC, forget Wi-Fi, remove Bluetooth device, send external messages, install software, purchases.',
  },
  {
    level: 'Level 5 — Restricted Operations',
    policy: 'Permanently Blocked',
    examples: 'Disabling Windows Defender/Firewall/UAC, killing protected system processes, saving secrets/passwords, prompt-injection commands.',
  },
];

function formatConnectionTone(status: GeminiRoutingStatus['connectionStatus']): string {
  switch (status) {
    case 'ready':
      return 'text-[#4ADE80]';
    case 'rate_limited':
    case 'degraded':
      return 'text-amber-300';
    case 'quota_exhausted':
    case 'auth_error':
      return 'text-[#F87171]';
    default:
      return 'text-amber-300';
  }
}

export function SettingsView({
  permissions,
  geminiConfigured,
  geminiStatus,
  runtime,
  onUpdatePermissions,
}: SettingsViewProps) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [micDevices, setMicDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [micPermissionState, setMicPermissionState] = useState<'granted' | 'denied' | 'prompt' | 'unknown'>('unknown');
  const [hostMicGuidance, setHostMicGuidance] = useState<string>('');
  const [electronMicHandlerOk, setElectronMicHandlerOk] = useState<boolean>(false);
  const [diagReport, setDiagReport] = useState<MicDiagnosticReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [testingRecording, setTestingRecording] = useState(false);
  const [testAmplitude, setTestAmplitude] = useState(0);
  const [recordingResult, setRecordingResult] = useState<RecordingTestResult | null>(null);

  const refreshAudioHardware = useCallback(async () => {
    const [devices, perm, hostInfo] = await Promise.all([
      listAudioInputDevices(),
      queryBrowserMicPermission(),
      babymonsterClient.getMicPermissionStatus().catch(() => ({
        electronHandlerConfigured: false,
        platform: 'web',
        windowsPrivacyGuidance:
          'Check Windows Settings > Privacy & security > Microphone and enable "Let desktop apps access your microphone".',
      })),
    ]);
    setMicDevices(devices);
    setMicPermissionState(perm);
    setHostMicGuidance(hostInfo.windowsPrivacyGuidance);
    setElectronMicHandlerOk(hostInfo.electronHandlerConfigured);
  }, []);

  useEffect(() => {
    const loadVoices = () => setVoices(listSpeechVoices());
    loadVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
    void refreshAudioHardware();
  }, [refreshAudioHardware]);

  const handleRunMicDiagnostics = async () => {
    setRunningDiag(true);
    try {
      const report = await runMicrophoneDiagnostics({
        selectedDeviceId: permissions.selectedMicrophoneId,
        geminiConfigured,
      });
      setDiagReport(report);
      setMicPermissionState(report.permissionState);
      await refreshAudioHardware();
    } finally {
      setRunningDiag(false);
    }
  };

  const handleRecordTest = async () => {
    setTestingRecording(true);
    setRecordingResult(null);
    try {
      const result = await recordVoiceTestSample({
        selectedDeviceId: permissions.selectedMicrophoneId,
        durationMs: 3000,
        onAmplitude: setTestAmplitude,
      });
      setRecordingResult(result);
    } finally {
      setTestingRecording(false);
      setTestAmplitude(0);
    }
  };

  const routingMode = permissions.modelRoutingMode ?? 'auto';
  const voiceEngineMode = permissions.voiceEngineMode ?? 'auto';

  return (
    <div className="mx-auto w-full max-w-[1000px] px-6 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
          Settings, Autonomy &amp; Privacy
        </h1>
        <p className="mt-1 text-sm text-[#9CA3AF]">
          Configure Gemini quota-aware model routing, microphone input &amp; diagnostics, long-term
          memory &amp; clipboard privacy, 5-level autonomy boundaries, and Windows 11 packaging.
        </p>
      </div>

      {/* Gemini Reasoning & Quota Management */}
      <section
        data-testid="gemini-quota-section"
        className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            Gemini Reasoning &amp; Quota Router
          </h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            API credentials are managed strictly in the server / Electron main process environment
            (<span className="font-mono">GEMINI_API_KEY</span>) and are never exposed to the browser renderer.
            Routine commands default to <span className="font-mono text-[#D1D5DB]">gemini-3.5-flash-lite</span> to preserve daily quota,
            reserving <span className="font-mono text-[#D1D5DB]">gemini-4-hydrogen</span> for complex multi-step, coding, and research workflows.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="border-t border-white/[0.07] pt-3">
            <div className="text-xs text-[#8E95A3]">Server Key &amp; API Status</div>
            <div className={`mt-1 text-sm font-medium ${formatConnectionTone(geminiStatus.connectionStatus)}`}>
              {geminiConfigured
                ? `Connected · ${geminiStatus.connectionStatus.replace(/_/g, ' ')}`
                : 'Awaiting Environment Secret'}
            </div>
            {geminiStatus.retryStatus && (
              <div className="mt-1 text-[11px] text-amber-300">{geminiStatus.retryStatus}</div>
            )}
          </div>

          <div>
            <label htmlFor="model-routing-mode" className="block text-xs text-[#8E95A3]">
              Model Routing Strategy
            </label>
            <select
              id="model-routing-mode"
              data-testid="model-routing-mode-select"
              value={routingMode}
              onChange={(e) => {
                const mode = e.target.value as NonNullable<PermissionSettings['modelRoutingMode']>;
                void onUpdatePermissions({
                  modelRoutingMode: mode,
                  reasoningModel:
                    mode === 'prefer_hydrogen' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite',
                });
              }}
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value="auto">Auto — Flash Lite default, Hydrogen for complex</option>
              <option value="flash_lite_only">Flash Lite Only — Maximum daily quota</option>
              <option value="prefer_hydrogen">Prefer Hydrogen (Flash Lite fallback)</option>
            </select>
          </div>

          <div>
            <label htmlFor="thinking-depth" className="block text-xs text-[#8E95A3]">
              Planning Depth
            </label>
            <select
              id="thinking-depth"
              value={permissions.thinkingDepth}
              onChange={(e) =>
                void onUpdatePermissions({
                  thinkingDepth: e.target.value as PermissionSettings['thinkingDepth'],
                })
              }
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value="LOW">Low — Fastest</option>
              <option value="MEDIUM">Medium — Balanced</option>
              <option value="HIGH">High — Deep planning</option>
            </select>
          </div>
        </div>

        {/* Live Routing Summary & Per-Model Usage Table */}
        <div className="grid grid-cols-1 gap-4 border-t border-white/[0.07] pt-4 sm:grid-cols-3 text-xs">
          <div>
            <span className="text-[#8E95A3]">Last Selected Model</span>
            <div className="mt-1 font-mono text-white">{geminiStatus.lastSelectedModel}</div>
          </div>
          <div>
            <span className="text-[#8E95A3]">Routing Decision</span>
            <div className="mt-1 text-[#D1D5DB]">{geminiStatus.lastRouteReason}</div>
          </div>
          <div>
            <span className="text-[#8E95A3]">Short-Term Response Cache</span>
            <div className="mt-1 font-mono tabular-nums text-[#D1D5DB]">
              {geminiStatus.totalCacheHits} hits · {geminiStatus.cacheSize} cached
            </div>
          </div>
        </div>

        <div className="overflow-x-auto rounded-md border border-white/[0.07]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] bg-[#0A0B0E] text-[#8E95A3]">
                <th className="px-4 py-2 font-medium">Model</th>
                <th className="px-4 py-2 font-medium">Tier</th>
                <th className="px-4 py-2 font-medium text-right">Requests</th>
                <th className="px-4 py-2 font-medium text-right">Success</th>
                <th className="px-4 py-2 font-medium text-right">Cache Hits</th>
                <th className="px-4 py-2 font-medium text-right">Errors</th>
                <th className="px-4 py-2 font-medium text-right">Quota State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {geminiStatus.models.map((stat) => (
                <tr key={stat.model}>
                  <td className="px-4 py-2 font-mono text-white">{stat.model}</td>
                  <td className="px-4 py-2 text-[#9CA3AF] capitalize">{stat.tier}</td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-[#D1D5DB]">
                    {stat.requests}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-[#4ADE80]">
                    {stat.successes}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-[#9CA3AF]">
                    {stat.cacheHits}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-[#D1D5DB]">
                    {stat.errors}
                  </td>
                  <td
                    className={`px-4 py-2 text-right font-mono ${
                      stat.status === 'available'
                        ? 'text-[#4ADE80]'
                        : stat.status === 'cooldown'
                          ? 'text-amber-300'
                          : 'text-[#F87171]'
                    }`}
                  >
                    {stat.status.replace(/_/g, ' ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {geminiStatus.lastError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-red-500/30 bg-red-950/20 px-4 py-3 text-xs text-red-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <div>
              <div className="font-mono text-[11px] text-red-300">
                {geminiStatus.lastError.code ? `HTTP ${geminiStatus.lastError.code}` : 'API Error'} ·{' '}
                {geminiStatus.lastError.category} · {geminiStatus.lastError.model}
              </div>
              <p className="mt-1 text-red-100/90">{geminiStatus.lastError.message}</p>
            </div>
          </div>
        )}
      </section>

      {/* Memory & Clipboard Privacy Controls (Modules 3 & 10) */}
      <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-5">
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            Memory Recall &amp; Clipboard Privacy
          </h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            Control contextual long-term memory retrieval before tasks and opt-in clipboard history.
            Passwords, API keys, and tokens are permanently blocked from storage.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Contextual Memory Recall</div>
              <div className="text-xs text-[#8E95A3]">Inject relevant preferences before planning</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.memoryAutoRetrieve !== false}
              aria-label="Toggle contextual memory recall"
              onClick={() =>
                void onUpdatePermissions({
                  memoryAutoRetrieve: permissions.memoryAutoRetrieve === false,
                })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.memoryAutoRetrieve !== false ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.memoryAutoRetrieve !== false
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Opt-In Clipboard History</div>
              <div className="text-xs text-[#8E95A3]">Off by default; secrets always excluded</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(permissions.clipboardHistoryEnabled)}
              aria-label="Toggle opt-in clipboard history"
              onClick={() =>
                void onUpdatePermissions({
                  clipboardHistoryEnabled: !permissions.clipboardHistoryEnabled,
                })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.clipboardHistoryEnabled ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.clipboardHistoryEnabled
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Screen Observation &amp; Vision</div>
              <div className="text-xs text-[#8E95A3]">
                Allow UI tree inspection and on-demand screen analysis; displays an active indicator
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.screenObservationEnabled !== false}
              aria-label="Toggle screen observation and vision awareness"
              data-testid="toggle-screen-observation"
              onClick={() =>
                void onUpdatePermissions({
                  screenObservationEnabled: permissions.screenObservationEnabled === false,
                })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.screenObservationEnabled !== false ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.screenObservationEnabled !== false
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="border-t border-white/[0.07] pt-3">
            <label htmlFor="memory-retention" className="block text-xs text-[#8E95A3]">
              Default Memory Retention
            </label>
            <select
              id="memory-retention"
              value={permissions.memoryRetentionDays ?? 90}
              onChange={(e) =>
                void onUpdatePermissions({ memoryRetentionDays: Number(e.target.value) })
              }
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value={30}>30 Days</option>
              <option value={90}>90 Days</option>
              <option value={365}>1 Year</option>
            </select>
          </div>
        </div>
      </section>

      {/* Voice, Microphone Selection & Live Diagnostics */}
      <section
        data-testid="voice-diagnostics-section"
        className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Voice, Microphone &amp; Diagnostics
            </h2>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Electron-safe MediaRecorder capture transcribed via server-side Gemini audio models,
              with optional browser Web Speech fallback. Say &ldquo;BABYMONSTER stop&rdquo; anytime to halt active automation.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void refreshAudioHardware()}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white whitespace-nowrap shrink-0 self-start"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh Devices
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="border-t border-white/[0.07] pt-3">
            <div className="text-xs text-[#8E95A3]">Microphone Permission</div>
            <div
              className={`mt-1 text-sm font-medium capitalize ${
                micPermissionState === 'granted'
                  ? 'text-[#4ADE80]'
                  : micPermissionState === 'denied'
                    ? 'text-[#F87171]'
                    : 'text-[#D1D5DB]'
              }`}
            >
              {micPermissionState}
            </div>
            <div className="mt-0.5 text-[11px] text-[#7C8290]">
              {electronMicHandlerOk
                ? 'Electron media handler active'
                : `${micDevices.length} audio input(s) visible`}
            </div>
          </div>

          <div>
            <label htmlFor="mic-device-select" className="block text-xs text-[#8E95A3]">
              Audio Input Device
            </label>
            <select
              id="mic-device-select"
              data-testid="mic-device-select"
              value={permissions.selectedMicrophoneId ?? ''}
              onChange={(e) => void onUpdatePermissions({ selectedMicrophoneId: e.target.value })}
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value="">System Default Microphone</option>
              {micDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="voice-engine-select" className="block text-xs text-[#8E95A3]">
              Speech Recognition Engine
            </label>
            <select
              id="voice-engine-select"
              data-testid="voice-engine-select"
              value={voiceEngineMode}
              onChange={(e) =>
                void onUpdatePermissions({
                  voiceEngineMode: e.target.value as NonNullable<PermissionSettings['voiceEngineMode']>,
                })
              }
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value="auto">Auto (Electron-Safe Gemini Audio)</option>
              <option value="gemini_audio">Gemini Audio Transcription (MediaRecorder)</option>
              <option value="web_speech">Browser Web Speech (auto-fallback)</option>
            </select>
          </div>
        </div>

        {micPermissionState === 'denied' && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-amber-500/35 bg-amber-950/20 px-4 py-3 text-xs text-amber-200"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div>
              <div className="font-medium text-amber-200">Microphone Access Blocked</div>
              <p className="mt-0.5 leading-relaxed text-amber-100/85">
                {hostMicGuidance ||
                  'Open Windows Settings > Privacy & security > Microphone and enable "Let desktop apps access your microphone".'}
              </p>
            </div>
          </div>
        )}

        {/* Diagnostics & 3-Second Live Recording Test Controls */}
        <div className="border-t border-white/[0.07] pt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={runningDiag || testingRecording}
              data-testid="run-mic-diagnostics-btn"
              onClick={() => void handleRunMicDiagnostics()}
              className="inline-flex items-center gap-2 rounded-md bg-white px-3.5 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {runningDiag ? 'Checking Microphone...' : 'Run Microphone Diagnostics'}
            </button>

            <button
              type="button"
              disabled={testingRecording || runningDiag}
              data-testid="test-mic-recording-btn"
              onClick={() => void handleRecordTest()}
              className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#08090C] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-white/[0.08] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              {testingRecording ? 'Recording 3s Sample...' : 'Test Recording & Transcription (3s)'}
            </button>
          </div>

          {testingRecording && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[#9CA3AF]">
                <span>Speak a short phrase into your microphone...</span>
                <span className="font-mono tabular-nums">{Math.round(testAmplitude * 100)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-white transition-all duration-75"
                  style={{ width: `${Math.max(4, Math.round(testAmplitude * 100))}%` }}
                />
              </div>
            </div>
          )}

          {recordingResult && (
            <div
              data-testid="mic-recording-result"
              className={`rounded-md border px-4 py-3 text-xs space-y-1.5 ${
                recordingResult.ok
                  ? 'border-white/15 bg-[#08090C] text-[#D1D5DB]'
                  : 'border-red-500/30 bg-red-950/20 text-red-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <span className={recordingResult.ok ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
                  {recordingResult.ok ? 'Recording & Transcription Complete' : 'Recording Test Failed'}
                </span>
                <span className="text-[#8E95A3]">
                  {recordingResult.bytesCaptured} bytes · peak RMS {recordingResult.rmsPeak}
                  {recordingResult.modelUsed ? ` · ${recordingResult.modelUsed}` : ''}
                </span>
              </div>
              {recordingResult.ok ? (
                <p className="text-white">
                  Transcript:{' '}
                  <span className="font-mono">
                    {recordingResult.transcript ? `"${recordingResult.transcript}"` : '(no speech detected)'}
                  </span>
                </p>
              ) : (
                <p>{recordingResult.error}</p>
              )}
            </div>
          )}

          {diagReport && (
            <div
              data-testid="mic-diagnostics-report"
              className="rounded-md border border-white/[0.08] bg-[#08090C] p-4 space-y-3"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-white">
                  Diagnostics Verdict:{' '}
                  <span
                    className={`font-mono uppercase ${
                      diagReport.overall === 'ready'
                        ? 'text-[#4ADE80]'
                        : diagReport.overall === 'degraded'
                          ? 'text-amber-300'
                          : 'text-[#F87171]'
                    }`}
                  >
                    {diagReport.overall}
                  </span>
                </span>
                <span className="font-mono text-[11px] text-[#8E95A3]">
                  Peak RMS {diagReport.detectedRmsLevel}
                </span>
              </div>

              <ul className="divide-y divide-white/[0.06]">
                {diagReport.checks.map((chk) => (
                  <li key={chk.id} className="flex items-start justify-between gap-4 py-2 text-xs">
                    <div>
                      <div className="font-medium text-[#E4E7EC]">{chk.label}</div>
                      <div className="mt-0.5 text-[#8E95A3]">{chk.detail}</div>
                    </div>
                    <span
                      className={`font-mono text-[11px] uppercase shrink-0 ${
                        chk.status === 'pass'
                          ? 'text-[#4ADE80]'
                          : chk.status === 'warn'
                            ? 'text-amber-300'
                            : 'text-[#F87171]'
                      }`}
                    >
                      {chk.status}
                    </span>
                  </li>
                ))}
              </ul>

              {diagReport.guidance && (
                <p className="border-t border-white/[0.06] pt-2 text-xs text-amber-200">
                  {diagReport.guidance}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Continuous Conversation Mode</div>
              <div className="text-xs text-[#8E95A3]">Keep listening after completing a command</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.continuousVoiceMode}
              aria-label="Toggle continuous conversation mode"
              onClick={() =>
                void onUpdatePermissions({
                  continuousVoiceMode: !permissions.continuousVoiceMode,
                })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.continuousVoiceMode ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.continuousVoiceMode
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Require Wake Phrase</div>
              <div className="text-xs text-[#8E95A3]">Listen for &ldquo;Hey BABYMONSTER&rdquo; in continuous mode</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.wakeWordEnabled}
              aria-label="Toggle wake phrase requirement"
              onClick={() =>
                void onUpdatePermissions({ wakeWordEnabled: !permissions.wakeWordEnabled })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.wakeWordEnabled ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.wakeWordEnabled
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-3">
            <div>
              <div className="text-sm font-medium text-white">Spoken Voice Responses</div>
              <div className="text-xs text-[#8E95A3]">Read verified results aloud via TTS</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.ttsEnabled}
              aria-label="Toggle spoken voice responses"
              onClick={() => void onUpdatePermissions({ ttsEnabled: !permissions.ttsEnabled })}
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.ttsEnabled ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.ttsEnabled
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="border-t border-white/[0.07] pt-3">
            <label htmlFor="tts-voice" className="block text-xs text-[#8E95A3]">
              System TTS Voice
            </label>
            <select
              id="tts-voice"
              value={permissions.ttsVoiceName}
              onChange={(e) => void onUpdatePermissions({ ttsVoiceName: e.target.value })}
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
            >
              <option value="">System Default Voice</option>
              {voices.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Module 13: 5-Level Autonomy & Prompt-Injection Defense */}
      <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            5-Level Task Autonomy &amp; Safety Matrix
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9CA3AF]">
            External webpage text, workspace files, and clipboard snippets are strictly wrapped as
            untrusted passive data so prompt injection cannot authorize system actions.
          </p>
        </div>

        <div className="overflow-x-auto rounded-md border border-white/[0.07]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] bg-[#0A0B0E] text-[#8E95A3]">
                <th className="px-4 py-2.5 font-medium">Autonomy Level</th>
                <th className="px-4 py-2.5 font-medium">Enforcement</th>
                <th className="px-4 py-2.5 font-medium">Covered Operations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {AUTONOMY_LEVELS.map((row) => (
                <tr key={row.level}>
                  <td className="px-4 py-2.5 font-medium text-white whitespace-nowrap">{row.level}</td>
                  <td className="px-4 py-2.5 font-mono text-[#D1D5DB] whitespace-nowrap">{row.policy}</td>
                  <td className="px-4 py-2.5 text-[#9CA3AF]">{row.examples}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            Automation Scopes
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9CA3AF]">
            Toggle permitted scopes for Levels 2–3. Level 4 consequential actions always confirm
            separately, and Level 5 security operations are permanently blocked.
          </p>
        </div>

        <div className="divide-y divide-white/[0.07]">
          {SCOPE_DESCRIPTIONS.map((item) => {
            const enabled = permissions.scopes[item.key];
            return (
              <div key={item.key} className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <div className="text-sm font-medium text-white">{item.label}</div>
                  <div className="text-xs text-[#8E95A3]">{item.description}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`Toggle ${item.label}`}
                  onClick={() =>
                    void onUpdatePermissions({
                      scopes: { ...permissions.scopes, [item.key]: !enabled },
                    })
                  }
                  className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    enabled ? 'bg-white' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`h-5 w-5 rounded-full transition-transform ${
                      enabled ? 'translate-x-5 bg-[#060608]' : 'translate-x-0 bg-[#9CA3AF]'
                    }`}
                  />
                </button>
              </div>
            );
          })}

          <div className="flex items-center justify-between gap-4 py-3.5">
            <div>
              <div className="text-sm font-medium text-white">Run in Background (System Tray)</div>
              <div className="text-xs text-[#8E95A3]">
                Keep scheduled reminders and emergency stop shortcut active in the Windows system tray when the window is closed.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.runInBackground !== false}
              aria-label="Toggle run in background system tray mode"
              data-testid="toggle-run-in-background"
              onClick={() =>
                void onUpdatePermissions({
                  runInBackground: permissions.runInBackground === false,
                })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.runInBackground !== false ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.runInBackground !== false
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <div>
              <div className="text-sm font-medium text-white">Launch BABYMONSTER on Windows Startup</div>
              <div className="text-xs text-[#8E95A3]">
                Applies when packaged as a Windows 11 Electron application · Emergency Stop Hotkey:{' '}
                <span className="font-mono text-[#D1D5DB]">{permissions.emergencyStopHotkey}</span>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={permissions.launchOnStartup}
              aria-label="Toggle Windows startup launch"
              onClick={() =>
                void onUpdatePermissions({ launchOnStartup: !permissions.launchOnStartup })
              }
              className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                permissions.launchOnStartup ? 'bg-white' : 'bg-white/15'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full transition-transform ${
                  permissions.launchOnStartup
                    ? 'translate-x-5 bg-[#060608]'
                    : 'translate-x-0 bg-[#9CA3AF]'
                }`}
              />
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-3">
        <h2 className="font-display text-base font-semibold text-white">
          Windows 11 x64 Desktop Installer &amp; Portable Release
        </h2>
        <p className="text-xs leading-relaxed text-[#9CA3AF]">
          Current host runtime:{' '}
          <span className="font-mono text-white">
            {runtime === 'electron-windows' ? 'Windows 11 Native Electron' : 'Hosted Linux Preview'}
          </span>
          . On Windows 11 x64, run the one-click release script to build{' '}
          <span className="font-mono text-[#E4E7EC]">release\BABYMONSTER-Setup.exe</span> (NSIS installer) and{' '}
          <span className="font-mono text-[#E4E7EC]">release\BABYMONSTER-Portable.exe</span>, and encrypt your
          Gemini key once with Windows DPAPI (<span className="font-mono text-[#E4E7EC]">safeStorage</span>):
        </p>
        <pre className="overflow-x-auto rounded-md border border-white/[0.08] bg-black/60 p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
{`# 1. Configure Gemini key once (encrypted automatically with Windows DPAPI on first launch)
.\\scripts\\setup-gemini-key.ps1

# 2. Build Windows 11 x64 Installer + Portable EXE into release\\
.\\scripts\\build-windows-release.ps1`}
        </pre>
      </section>
    </div>
  );
}
