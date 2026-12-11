import {
  Activity,
  Battery,
  Bell,
  Bluetooth,
  CalendarClock,
  Check,
  Cpu,
  Globe,
  HardDrive,
  HeartPulse,
  Keyboard,
  Lock,
  Moon,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  Sliders,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AgentTask,
  BackgroundNotification,
  PendingConfirmation,
  RuntimeEnvironment,
  ScheduleFrequency,
  ScheduledTaskRecord,
  StepStatus,
  SystemChangeLogEntry,
  SystemHealthReport,
  SystemStatusSnapshot,
  WindowsSettingsPage,
} from '../shared/types';
import type { DirectSystemToolName } from '../services/apiClient';

interface SystemDashboardViewProps {
  runtime: RuntimeEnvironment;
  status: SystemStatusSnapshot;
  systemLogs: SystemChangeLogEntry[];
  scheduledTasks: ScheduledTaskRecord[];
  notifications: BackgroundNotification[];
  health: SystemHealthReport;
  pendingConfirmation: PendingConfirmation | null;
  lastSystemTask: AgentTask | null;
  isBusy: boolean;
  onRefreshStatus: () => Promise<void>;
  onExecuteSystemAction: (tool: DirectSystemToolName, args: Record<string, unknown>) => Promise<void>;
  onResolveConfirmation: (taskId: string, stepId: string, approved: boolean) => Promise<void>;
  onCreateScheduledTask: (payload: {
    title: string;
    command: string;
    taskType: 'reminder' | 'workflow';
    frequency: ScheduleFrequency;
    scheduleLabel: string;
  }) => Promise<void>;
  onUpdateScheduledTask: (id: string, status: 'active' | 'paused' | 'cancelled') => Promise<void>;
  onRunScheduledTask: (id: string) => Promise<void>;
  onDeleteScheduledTask: (id: string) => Promise<void>;
  onMarkNotificationsRead: () => Promise<void>;
  onRunDiagnosticsRecovery: () => Promise<string[]>;
}

type SystemSubTab = 'controls' | 'scheduler' | 'diagnostics';

const SETTINGS_DEEP_LINKS: Array<{ page: WindowsSettingsPage; label: string }> = [
  { page: 'main', label: 'Windows Settings' },
  { page: 'wifi', label: 'Wi-Fi' },
  { page: 'network', label: 'Network & Internet' },
  { page: 'ethernet', label: 'Ethernet' },
  { page: 'bluetooth', label: 'Bluetooth & Devices' },
  { page: 'display', label: 'Display' },
  { page: 'sound', label: 'Sound' },
  { page: 'battery', label: 'Battery' },
  { page: 'power', label: 'Power' },
  { page: 'personalization', label: 'Personalization' },
  { page: 'apps', label: 'Apps' },
  { page: 'accounts', label: 'Accounts' },
  { page: 'privacy', label: 'Privacy & Security' },
  { page: 'windows_update', label: 'Windows Update' },
  { page: 'storage', label: 'Storage' },
  { page: 'accessibility', label: 'Accessibility' },
  { page: 'time_language', label: 'Time & Language' },
];

function formatLogStatus(status: StepStatus): { label: string; toneClass: string } {
  switch (status) {
    case 'verified':
      return { label: 'Verified', toneClass: 'text-[#4ADE80]' };
    case 'requires_windows_host':
      return { label: 'Windows 11 host required', toneClass: 'text-[#D1D5DB]' };
    case 'unsupported_hardware':
      return { label: 'Unsupported hardware', toneClass: 'text-[#9CA3AF]' };
    case 'awaiting_confirmation':
      return { label: 'Awaiting confirmation', toneClass: 'text-[#F59E0B]' };
    case 'rejected':
      return { label: 'Declined', toneClass: 'text-[#9CA3AF]' };
    case 'failed':
      return { label: 'Failed', toneClass: 'text-[#F87171]' };
    case 'stopped':
      return { label: 'Stopped', toneClass: 'text-[#F87171]' };
    default:
      return { label: status.replace(/_/g, ' '), toneClass: 'text-[#9CA3AF]' };
  }
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function SystemDashboardView({
  runtime,
  status,
  systemLogs,
  scheduledTasks,
  notifications,
  health,
  pendingConfirmation,
  lastSystemTask,
  isBusy,
  onRefreshStatus,
  onExecuteSystemAction,
  onResolveConfirmation,
  onCreateScheduledTask,
  onUpdateScheduledTask,
  onRunScheduledTask,
  onDeleteScheduledTask,
  onMarkNotificationsRead,
  onRunDiagnosticsRecovery,
}: SystemDashboardViewProps) {
  const [subTab, setSubTab] = useState<SystemSubTab>('controls');
  const [brightnessTarget, setBrightnessTarget] = useState<number>(
    status.brightness.supported && status.brightness.value ? status.brightness.value.percent : 65,
  );
  const [volumeTarget, setVolumeTarget] = useState<number>(
    status.volume.supported && status.volume.value ? status.volume.value.percent : 40,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Scheduler form state
  const [schedTitle, setSchedTitle] = useState('');
  const [schedCommand, setSchedCommand] = useState('');
  const [schedType, setSchedType] = useState<'reminder' | 'workflow'>('reminder');
  const [schedFreq, setSchedFreq] = useState<ScheduleFrequency>('weekdays');
  const [schedLabel, setSchedLabel] = useState('Weekdays at 09:00');
  const [schedError, setSchedError] = useState<string | null>(null);
  const [schedSubmitting, setSchedSubmitting] = useState(false);

  // Diagnostics recovery state
  const [recovering, setRecovering] = useState(false);
  const [recoveryActions, setRecoveryActions] = useState<string[]>([]);

  const confirmationRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (pendingConfirmation?.stepId) {
      confirmationRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [pendingConfirmation?.stepId]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setIsRefreshing(false);
    }
  };

  const runAction = (tool: DirectSystemToolName, args: Record<string, unknown>) => {
    void onExecuteSystemAction(tool, args);
  };

  async function handleCreateSchedule(e: FormEvent) {
    e.preventDefault();
    setSchedError(null);
    if (!schedTitle.trim() || !schedCommand.trim() || !schedLabel.trim()) {
      setSchedError('Provide a title, command or reminder message, and schedule label.');
      return;
    }
    setSchedSubmitting(true);
    try {
      await onCreateScheduledTask({
        title: schedTitle.trim(),
        command: schedCommand.trim(),
        taskType: schedType,
        frequency: schedFreq,
        scheduleLabel: schedLabel.trim(),
      });
      setSchedTitle('');
      setSchedCommand('');
    } catch (err) {
      setSchedError(err instanceof Error ? err.message : 'Unable to schedule task.');
    } finally {
      setSchedSubmitting(false);
    }
  }

  async function handleRecovery() {
    setRecovering(true);
    try {
      const actions = await onRunDiagnosticsRecovery();
      setRecoveryActions(actions);
    } finally {
      setRecovering(false);
    }
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 py-8 space-y-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
            System Control, Scheduler &amp; Diagnostics
          </h1>
          <p className="mt-1 text-sm text-[#9CA3AF]">
            Live Windows 11 hardware controls, background task scheduling, and self-diagnostic
            health monitoring. Host runtime:{' '}
            <span className="font-mono text-[#E4E7EC]">
              {runtime === 'electron-windows' ? 'Windows 11 Electron' : `Hosted ${status.hostPlatform}`}
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="System sections"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0C0D10] p-1"
          >
            {(
              [
                ['controls', 'Device Controls'],
                ['scheduler', `Scheduler (${scheduledTasks.length})`],
                ['diagnostics', `Diagnostics (${health.overall})`],
              ] as const
            ).map(([id, label]) => {
              const active = subTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`system-subtab-${id}`}
                  onClick={() => setSubTab(id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-[#060608]'
                      : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={isRefreshing || isBusy}
            onClick={() => void handleRefresh()}
            data-testid="refresh-system-status"
            className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#060608] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Inline Consequential Confirmation Gate */}
      {pendingConfirmation && (
        <section
          ref={confirmationRef}
          aria-label="System Action Confirmation Required"
          data-testid="system-confirmation-gate"
          className="rounded-lg border border-amber-500/45 bg-amber-950/25 p-5 space-y-3"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-amber-200">
                Explicit Confirmation Required
              </h2>
              <p className="mt-1 text-sm text-white">{pendingConfirmation.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-[#C6CBD4]">
                {pendingConfirmation.reason}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                void onResolveConfirmation(
                  pendingConfirmation.taskId,
                  pendingConfirmation.stepId,
                  true,
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Approve Action
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                void onResolveConfirmation(
                  pendingConfirmation.taskId,
                  pendingConfirmation.stepId,
                  false,
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-white/20 px-4 py-2 text-xs font-medium text-[#E4E7EC] transition-colors hover:bg-white/[0.08] disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Reject
            </button>
          </div>
        </section>
      )}

      {subTab === 'controls' && (
        <div className="space-y-8">
          {lastSystemTask && !pendingConfirmation && (
            <div
              role="status"
              data-testid="system-action-feedback"
              className="flex flex-col gap-1 rounded-lg border border-white/[0.1] bg-[#0E0F12]/90 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-0.5">
                <div className="font-medium text-white">{lastSystemTask.command}</div>
                <div className="text-[#B4BAC6]">{lastSystemTask.summary}</div>
              </div>
              <span className="font-mono text-[11px] tabular-nums text-[#8E95A3] shrink-0">
                {formatTime(lastSystemTask.updatedAt)}
              </span>
            </div>
          )}

          {/* Live Host Telemetry Strip */}
          <section aria-label="Live System Status" className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-sm font-semibold text-white">Live System Status</h2>
              <span className="font-mono text-[11px] tabular-nums text-[#7C8290]">
                Sampled {formatTime(status.collectedAt)}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.08] sm:grid-cols-2 lg:grid-cols-4">
              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>CPU Load</span>
                  <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div
                  data-testid="metric-cpu"
                  className="font-mono text-2xl font-semibold tabular-nums text-white"
                >
                  {status.cpu.usagePercent}%
                </div>
                <div className="truncate text-xs text-[#8E95A3]">
                  {status.cpu.cores} logical cores · {status.cpu.model}
                </div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Memory</span>
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div
                  data-testid="metric-memory"
                  className="font-mono text-2xl font-semibold tabular-nums text-white"
                >
                  {status.memory.usagePercent}%
                </div>
                <div className="font-mono text-xs tabular-nums text-[#8E95A3]">
                  {status.memory.usedGb} / {status.memory.totalGb} GB used
                </div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Storage ({status.disk.mount})</span>
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div
                  data-testid="metric-disk"
                  className="font-mono text-2xl font-semibold tabular-nums text-white"
                >
                  {status.disk.freeGb} GB
                </div>
                <div className="font-mono text-xs tabular-nums text-[#8E95A3]">
                  Free of {status.disk.totalGb} GB ({status.disk.usagePercent}% used)
                </div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Internet</span>
                  <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div
                  data-testid="metric-internet"
                  className={`font-display text-xl font-semibold ${
                    status.internet.value?.connected ? 'text-[#4ADE80]' : 'text-[#F87171]'
                  }`}
                >
                  {status.internet.value?.connected ? 'Connected' : 'Offline'}
                </div>
                <div className="truncate text-xs text-[#8E95A3]">{status.internet.detail}</div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.08] sm:grid-cols-2 lg:grid-cols-5">
              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Wi-Fi</span>
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="text-sm font-semibold text-white">
                  {status.wifi.supported && status.wifi.value
                    ? status.wifi.value.enabled
                      ? status.wifi.value.ssid || 'Enabled'
                      : 'Off'
                    : 'Windows 11 Required'}
                </div>
                <div className="text-xs text-[#8E95A3]">{status.wifi.detail}</div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Bluetooth</span>
                  <Bluetooth className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="text-sm font-semibold text-white">
                  {status.bluetooth.supported && status.bluetooth.value
                    ? status.bluetooth.value.enabled
                      ? `${status.bluetooth.value.connectedDevices.length} Connected`
                      : 'Off'
                    : 'Windows 11 Required'}
                </div>
                <div className="text-xs text-[#8E95A3]">{status.bluetooth.detail}</div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Battery</span>
                  <Battery className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums text-white">
                  {status.battery.supported && status.battery.value
                    ? `${status.battery.value.percent}%${status.battery.value.charging ? ' · Charging' : ''}`
                    : 'Windows 11 Required'}
                </div>
                <div className="text-xs text-[#8E95A3]">{status.battery.detail}</div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>Brightness</span>
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums text-white">
                  {status.brightness.supported && status.brightness.value
                    ? `${status.brightness.value.percent}%`
                    : 'Windows 11 Required'}
                </div>
                <div className="text-xs text-[#8E95A3]">{status.brightness.detail}</div>
              </div>

              <div className="bg-[#0C0D10] p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-[#8E95A3]">
                  <span>System Volume</span>
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums text-white">
                  {status.volume.supported && status.volume.value
                    ? status.volume.value.muted
                      ? 'Muted'
                      : `${status.volume.value.percent}%`
                    : 'Windows 11 Required'}
                </div>
                <div className="text-xs text-[#8E95A3]">{status.volume.detail}</div>
              </div>
            </div>
          </section>

          {/* Interactive Device Control Panels */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">Network &amp; Wi-Fi</h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    Radio controls, saved networks, and connectivity checks. Stored Wi-Fi passwords are
                    never accessed or exposed.
                  </p>
                </div>
                <Wifi className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_wifi', { action: 'enable' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  Wi-Fi On
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_wifi', { action: 'disable' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  Wi-Fi Off
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="btn-check-internet"
                  onClick={() => runAction('control_wifi', { action: 'internet_status' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  Check Internet
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_wifi', { action: 'list_networks' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Available Networks
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_wifi', { action: 'open_wifi_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Wi-Fi Settings
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_wifi', { action: 'open_ethernet_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Ethernet Settings
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">Bluetooth</h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    Toggle radio, inspect connected devices, or open pairing. Unknown devices always
                    require user-driven pairing.
                  </p>
                </div>
                <Bluetooth className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_bluetooth', { action: 'enable' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  Bluetooth On
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_bluetooth', { action: 'disable' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  Bluetooth Off
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_bluetooth', { action: 'list_connected' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Connected Devices
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_bluetooth', { action: 'open_pairing' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Open Pairing
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_bluetooth', { action: 'open_add_device' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Add Device
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Display &amp; Brightness
                  </h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    WMI display brightness, Night Light, multi-monitor detection, and projection modes.
                  </p>
                </div>
                <Sun className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex items-center gap-3">
                <label htmlFor="brightness-slider" className="text-xs text-[#9CA3AF] shrink-0">
                  Brightness
                </label>
                <input
                  id="brightness-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={brightnessTarget}
                  onChange={(e) => setBrightnessTarget(Number(e.target.value))}
                  className="flex-1 accent-white"
                />
                <span className="w-10 text-right font-mono text-xs tabular-nums text-white">
                  {brightnessTarget}%
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    runAction('control_display', {
                      action: 'set_brightness',
                      percent: brightnessTarget,
                    })
                  }
                  className="rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50 shrink-0"
                >
                  Apply
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_display', { action: 'night_light_on' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  Night Light On
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_display', { action: 'detect_displays' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Detect Displays
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_display', { action: 'open_display_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Display Settings
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">Audio &amp; Volume</h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    Windows CoreAudio endpoint volume, mute toggle, and audio output/input routing.
                  </p>
                </div>
                <Volume2 className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex items-center gap-3">
                <label htmlFor="volume-slider" className="text-xs text-[#9CA3AF] shrink-0">
                  Volume
                </label>
                <input
                  id="volume-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={volumeTarget}
                  onChange={(e) => setVolumeTarget(Number(e.target.value))}
                  className="flex-1 accent-white"
                />
                <span className="w-10 text-right font-mono text-xs tabular-nums text-white">
                  {volumeTarget}%
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    runAction('control_audio', {
                      action: 'set_volume',
                      percent: volumeTarget,
                    })
                  }
                  className="rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50 shrink-0"
                >
                  Apply
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_audio', { action: 'mute' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                  Mute
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_audio', { action: 'unmute' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Unmute
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_audio', { action: 'list_devices' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Audio Devices
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_audio', { action: 'open_sound_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Sound Settings
                </button>
              </div>
            </section>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">Power Management</h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    Restart and Shut Down always trigger Level 4 confirmation before execution.
                  </p>
                </div>
                <Power className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_power', { action: 'lock' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Lock PC
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_power', { action: 'sleep' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  Sleep
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_power', { action: 'battery_status' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  <Battery className="h-3.5 w-3.5" aria-hidden="true" />
                  Battery Status
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="btn-power-restart"
                  onClick={() => runAction('system_power', { action: 'restart' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-950/20 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Restart (Confirm)
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="btn-power-shutdown"
                  onClick={() => runAction('system_power', { action: 'shutdown' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-950/20 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                >
                  <Power className="h-3.5 w-3.5" aria-hidden="true" />
                  Shut Down (Confirm)
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Input &amp; System Tools
                  </h2>
                  <p className="mt-0.5 text-xs text-[#8E95A3]">
                    Touchpad/keyboard settings, Task Manager, disk checks, and unresponsive process
                    inspection. Critical Windows processes are strictly protected.
                  </p>
                </div>
                <Keyboard className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_diagnostics', { action: 'system_usage' })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50"
                >
                  <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                  CPU / RAM / Disk
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_diagnostics', { action: 'open_task_manager' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Task Manager
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('system_diagnostics', { action: 'unresponsive_apps' })}
                  className="rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/[0.09] hover:text-white disabled:opacity-50"
                >
                  Unresponsive Apps
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_input_device', { action: 'open_touchpad_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Touchpad Settings
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('control_input_device', { action: 'open_keyboard_settings' })}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-white/25 hover:text-white disabled:opacity-50"
                >
                  Keyboard Settings
                </button>
              </div>
            </section>
          </div>

          {/* Allowlisted Windows 11 Settings Deep-Links */}
          <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Windows 11 Settings Deep-Links
                </h2>
                <p className="mt-0.5 text-xs text-[#8E95A3]">
                  Direct allowlisted <span className="font-mono">ms-settings:</span> URI launchers.
                </p>
              </div>
              <Settings className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
            </div>

            <div className="flex flex-wrap gap-2">
              {SETTINGS_DEEP_LINKS.map((item) => (
                <button
                  key={item.page}
                  type="button"
                  disabled={isBusy}
                  onClick={() => runAction('open_windows_settings', { page: item.page })}
                  className="rounded-md border border-white/10 bg-[#090A0D] px-3 py-1.5 text-xs text-[#C6CBD4] transition-colors hover:border-white/25 hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>

          {/* Persisted SQLite System Change Log */}
          <section aria-label="System Change Log" className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-base font-semibold text-white">System Change Log</h2>
              <span className="font-mono text-xs tabular-nums text-[#8E95A3]">
                {systemLogs.length} {systemLogs.length === 1 ? 'entry' : 'entries'}
              </span>
            </div>

            <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#8E95A3]">
                    <th className="px-4 py-3 font-medium">Time</th>
                    <th className="px-4 py-3 font-medium">Tool</th>
                    <th className="px-4 py-3 font-medium">Action</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {systemLogs.slice(0, 20).map((entry) => {
                    const badge = formatLogStatus(entry.status);
                    return (
                      <tr key={entry.id} className="hover:bg-white/[0.025]">
                        <td className="px-4 py-3 font-mono tabular-nums text-[#8E95A3] whitespace-nowrap">
                          {formatTime(entry.createdAt)}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#D1D5DB] whitespace-nowrap">
                          {entry.tool}
                        </td>
                        <td className="px-4 py-3 text-white font-medium">{entry.actionSummary}</td>
                        <td className={`px-4 py-3 font-medium whitespace-nowrap ${badge.toneClass}`}>
                          {badge.label}
                        </td>
                        <td className="px-4 py-3 text-[#9CA3AF] max-w-[380px] truncate">
                          {entry.resultMessage}
                        </td>
                      </tr>
                    );
                  })}
                  {systemLogs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[#8E95A3]">
                        No system changes logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Module 7: Background Agent & Scheduler */}
      {subTab === 'scheduler' && (
        <div className="space-y-6">
          <section className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Schedule Background Reminder or Workflow
                </h2>
                <p className="mt-0.5 text-xs text-[#8E95A3]">
                  Runs safe recurring routines or reminders automatically. Level 4 consequential
                  actions are never executed silently in the background.
                </p>
              </div>
              <CalendarClock className="h-4 w-4 text-[#8E95A3] shrink-0" aria-hidden="true" />
            </div>

            <form onSubmit={handleCreateSchedule} className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="sched-title" className="block text-xs font-medium text-[#B4BAC6]">
                  Task Title
                </label>
                <input
                  id="sched-title"
                  type="text"
                  value={schedTitle}
                  onChange={(e) => setSchedTitle(e.target.value)}
                  placeholder="e.g. Morning Coding Workspace"
                  className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sched-type" className="block text-xs font-medium text-[#B4BAC6]">
                    Type
                  </label>
                  <select
                    id="sched-type"
                    value={schedType}
                    onChange={(e) => setSchedType(e.target.value as 'reminder' | 'workflow')}
                    className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
                  >
                    <option value="reminder">Reminder</option>
                    <option value="workflow">Safe Workflow</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="sched-freq" className="block text-xs font-medium text-[#B4BAC6]">
                    Frequency
                  </label>
                  <select
                    id="sched-freq"
                    value={schedFreq}
                    onChange={(e) => setSchedFreq(e.target.value as ScheduleFrequency)}
                    className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
                  >
                    <option value="once">Once</option>
                    <option value="hourly">Hourly</option>
                    <option value="daily">Daily</option>
                    <option value="weekdays">Weekdays</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="sched-cmd" className="block text-xs font-medium text-[#B4BAC6]">
                  Reminder Text or Natural-Language Workflow
                </label>
                <input
                  id="sched-cmd"
                  type="text"
                  value={schedCommand}
                  onChange={(e) => setSchedCommand(e.target.value)}
                  placeholder="e.g. Discover workspace coding projects and check system usage"
                  className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
                />
              </div>

              <div>
                <label htmlFor="sched-label" className="block text-xs font-medium text-[#B4BAC6]">
                  Schedule Time Label
                </label>
                <input
                  id="sched-label"
                  type="text"
                  value={schedLabel}
                  onChange={(e) => setSchedLabel(e.target.value)}
                  placeholder="e.g. Weekdays at 09:00"
                  className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
                />
              </div>

              {schedError && (
                <p role="alert" className="md:col-span-2 text-xs text-red-300">
                  {schedError}
                </p>
              )}

              <div className="md:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={schedSubmitting}
                  data-testid="create-scheduled-task-btn"
                  className="inline-flex items-center gap-1.5 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Schedule Task
                </button>
              </div>
            </form>
          </section>

          <section className="space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Scheduled Tasks</h2>
            <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#8E95A3]">
                    <th className="px-4 py-3 font-medium">Task</th>
                    <th className="px-4 py-3 font-medium">Schedule</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Runs</th>
                    <th className="px-4 py-3 font-medium text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {scheduledTasks.map((task) => (
                    <tr key={task.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3">
                        <div className="font-medium text-white">{task.title}</div>
                        <div className="mt-0.5 text-[#8E95A3] max-w-[340px] truncate">
                          {task.command}
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-[#646A78] max-w-[360px] truncate">
                          {task.windowsTaskHint}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[#C6CBD4]">
                        <div>{task.scheduleLabel}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#7C8290]">
                          Next: {new Date(task.nextRunAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono">
                        <span
                          className={
                            task.status === 'active'
                              ? 'text-[#4ADE80]'
                              : task.status === 'paused'
                                ? 'text-amber-300'
                                : 'text-[#8E95A3]'
                          }
                        >
                          {task.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#C6CBD4]">
                        {task.runCount}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void onRunScheduledTask(task.id)}
                            title="Run now"
                            className="rounded border border-white/15 px-2.5 py-1 text-[11px] text-white hover:bg-white hover:text-[#060608]"
                          >
                            Run Now
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateScheduledTask(
                                task.id,
                                task.status === 'active' ? 'paused' : 'active',
                              )
                            }
                            aria-label={task.status === 'active' ? `Pause ${task.title}` : `Resume ${task.title}`}
                            className="rounded border border-white/15 p-1.5 text-[#D1D5DB] hover:bg-white/[0.08]"
                          >
                            {task.status === 'active' ? (
                              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteScheduledTask(task.id)}
                            aria-label={`Delete ${task.title}`}
                            className="rounded border border-white/15 p-1.5 text-[#8E95A3] hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {scheduledTasks.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[#8E95A3]">
                        No scheduled tasks yet. Create a recurring reminder or safe background
                        workflow above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-[#8E95A3]" aria-hidden="true" />
                <h2 className="font-display text-base font-semibold text-white">
                  Background Notifications ({unreadCount} unread)
                </h2>
              </div>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void onMarkNotificationsRead()}
                  className="text-xs font-medium text-white underline-offset-4 hover:underline"
                >
                  Mark All Read
                </button>
              )}
            </div>

            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              {notifications.slice(0, 10).map((n) => (
                <div key={n.id} className="flex items-start justify-between gap-4 px-4 py-3 text-xs">
                  <div>
                    <div className={`font-medium ${n.read ? 'text-[#B4BAC6]' : 'text-white'}`}>
                      {n.title}
                    </div>
                    <p className="mt-0.5 text-[#8E95A3]">{n.message}</p>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-[#7C8290] shrink-0">
                    {formatTime(n.createdAt)}
                  </span>
                </div>
              ))}
              {notifications.length === 0 && (
                <p className="px-4 py-6 text-center text-xs text-[#8E95A3]">
                  No background notifications recorded yet.
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Module 11: Self-Diagnostics & Error Recovery */}
      {subTab === 'diagnostics' && (
        <div className="space-y-6">
          <div className="flex flex-col gap-4 rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <HeartPulse className="mt-0.5 h-5 w-5 text-white shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Self-Diagnostics &amp; Health Monitor
                </h2>
                <p className="mt-0.5 text-xs text-[#9CA3AF]">
                  Overall status:{' '}
                  <span
                    className={`font-mono font-semibold ${
                      health.overall === 'healthy'
                        ? 'text-[#4ADE80]'
                        : health.overall === 'degraded'
                          ? 'text-amber-300'
                          : 'text-[#F87171]'
                    }`}
                  >
                    {health.overall}
                  </span>{' '}
                  · Uptime{' '}
                  <span className="font-mono tabular-nums text-[#E4E7EC]">
                    {health.uptimeSeconds}s
                  </span>{' '}
                  · Process RSS{' '}
                  <span className="font-mono tabular-nums text-[#E4E7EC]">
                    {health.processMemoryMb} MB
                  </span>
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={recovering}
              data-testid="run-safe-recovery-btn"
              onClick={() => void handleRecovery()}
              className="inline-flex items-center gap-2 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              {recovering ? 'Running Recovery...' : 'Run Safe Recovery'}
            </button>
          </div>

          {recoveryActions.length > 0 && (
            <div
              role="status"
              data-testid="recovery-result-banner"
              className="rounded-lg border border-white/15 bg-[#0C0D10] p-4 space-y-1.5 text-xs"
            >
              <div className="font-medium text-[#4ADE80]">Recovery Pass Completed</div>
              <ul className="list-disc pl-4 space-y-0.5 text-[#C6CBD4]">
                {recoveryActions.map((act, idx) => (
                  <li key={idx}>{act}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.08] sm:grid-cols-2 lg:grid-cols-3">
            {health.probes.map((probe) => (
              <div key={probe.id} className="bg-[#0C0D10] p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-white">{probe.label}</span>
                  <span
                    className={`font-mono text-[11px] ${
                      probe.status === 'healthy'
                        ? 'text-[#4ADE80]'
                        : probe.status === 'degraded'
                          ? 'text-amber-300'
                          : 'text-[#F87171]'
                    }`}
                  >
                    {probe.status}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[#8E95A3]">{probe.detail}</p>
              </div>
            ))}
          </div>

          <section className="space-y-3">
            <h2 className="font-display text-base font-semibold text-white">
              Diagnostic &amp; Recovery Events
            </h2>
            <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#8E95A3]">
                    <th className="px-4 py-3 font-medium">Time</th>
                    <th className="px-4 py-3 font-medium">Component</th>
                    <th className="px-4 py-3 font-medium">Event &amp; Likely Cause</th>
                    <th className="px-4 py-3 font-medium">Recovery</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {health.recentEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono tabular-nums text-[#8E95A3] whitespace-nowrap">
                        {formatTime(ev.createdAt)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[#D1D5DB] whitespace-nowrap">
                        {ev.component}
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-white">{ev.message}</div>
                        <div className="mt-0.5 text-[#8E95A3]">{ev.likelyCause}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className={ev.recovered ? 'text-[#4ADE80]' : 'text-amber-300'}>
                          {ev.recovered ? 'Recovered' : 'Attention needed'}
                        </div>
                        <div className="mt-0.5 text-[#9CA3AF] max-w-[300px] truncate">
                          {ev.recoveryAction}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {health.recentEvents.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-[#8E95A3]">
                        No diagnostic anomalies recorded. Run Safe Recovery to perform a verified
                        SQLite &amp; telemetry maintenance pass.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
