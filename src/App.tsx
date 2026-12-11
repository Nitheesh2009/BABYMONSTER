import {
  ArrowUp,
  Code2,
  FileText,
  FolderOpen,
  Globe,
  Mic,
  MicOff,
  OctagonX,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AgentOrbState,
  AgentTask,
  AppSkill,
  BrowserCommandRequest,
  MemoryPreference,
  PermissionSettings,
  ScheduleFrequency,
  SystemSnapshot,
} from './shared/types';
import { parseVoiceTranscript } from './shared/policy';
import { babymonsterClient, type DirectSystemToolName } from './services/apiClient';
import {
  speakResponse,
  stopSpeaking,
  VoiceSessionController,
  type VoicePhase,
} from './services/voiceService';
import { AiOrb } from './components/AiOrb';
import { ActivityPanel } from './components/ActivityPanel';
import { SystemDashboardView } from './components/SystemDashboardView';
import { ApplicationsView } from './components/ApplicationsView';
import { MemoryView } from './components/MemoryView';
import { SettingsView } from './components/SettingsView';

type NavTab = 'operator' | 'system' | 'apps' | 'memory' | 'settings';

const APP_ICON_URL = './src/assets/images/babymonster_app_icon_1796874430428.jpg';

const QUICK_ACTIONS = [
  { label: 'Chrome', command: 'Open Chrome', icon: Globe },
  { label: 'VS Code', command: 'Open VS Code', icon: Code2 },
  { label: 'Explorer', command: 'Open File Explorer', icon: FolderOpen },
  { label: 'Notepad', command: 'Open Notepad', icon: FileText },
  {
    label: 'Research Android',
    command: 'Research the best Android development technologies and create a comparison report',
    icon: Search,
  },
] as const;

export default function App() {
  const [nav, setNav] = useState<NavTab>('operator');
  const [snapshot, setSnapshot] = useState<SystemSnapshot | null>(null);
  const [selectedTask, setSelectedTask] = useState<AgentTask | null>(null);
  const [lastSystemTask, setLastSystemTask] = useState<AgentTask | null>(null);
  const [commandInput, setCommandInput] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [iconLoaded, setIconLoaded] = useState(true);

  // Voice & app discovery state
  const [isListening, setIsListening] = useState(false);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isRefreshingApps, setIsRefreshingApps] = useState(false);
  const [isRefreshingBrowsers, setIsRefreshingBrowsers] = useState(false);
  const [micAmplitude, setMicAmplitude] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [showMicExplanation, setShowMicExplanation] = useState(false);

  const voiceControllerRef = useRef<VoiceSessionController | null>(null);
  const autostartSkipped =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1';

  const refreshSnapshot = useCallback(async () => {
    try {
      const data = await babymonsterClient.getSnapshot();
      setSnapshot(data);
      setSelectedTask((prev) => {
        if (data.activeTask) return data.activeTask;
        if (prev) {
          const updated = data.recentTasks.find((t) => t.id === prev.id);
          return updated ?? data.recentTasks[0] ?? null;
        }
        return data.recentTasks[0] ?? null;
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to connect to BABYMONSTER engine.');
    }
  }, []);

  useEffect(() => {
    void refreshSnapshot();
  }, [refreshSnapshot]);

  const handleRefreshSystemStatus = useCallback(async () => {
    try {
      const liveStatus = await babymonsterClient.getSystemStatus(true);
      setSnapshot((prev) => (prev ? { ...prev, systemStatus: liveStatus } : prev));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to refresh system telemetry.');
    }
  }, []);

  // Poll real host telemetry every 8 seconds only while System Control view is active
  useEffect(() => {
    if (nav !== 'system') return;
    let active = true;
    const refreshLive = async () => {
      try {
        const liveStatus = await babymonsterClient.getSystemStatus(true);
        if (active) {
          setSnapshot((prev) => (prev ? { ...prev, systemStatus: liveStatus } : prev));
        }
      } catch {
        // Keep last valid telemetry snapshot on transient error
      }
    };
    const timer = window.setInterval(() => void refreshLive(), 8000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [nav]);

  const handleExecuteSystemAction = useCallback(
    async (tool: DirectSystemToolName, args: Record<string, unknown>) => {
      setIsBusy(true);
      setErrorMessage(null);
      try {
        const res = await babymonsterClient.executeSystemAction(tool, args);
        setSnapshot(res.snapshot);
        setSelectedTask(res.task);
        setLastSystemTask(res.task);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'System control action failed.');
      } finally {
        setIsBusy(false);
      }
    },
    [],
  );

  const handleEmergencyStop = useCallback(async () => {
    voiceControllerRef.current?.stop();
    setIsListening(false);
    setVoicePhase('idle');
    setMicAmplitude(0);
    setInterimTranscript('');
    stopSpeaking();
    setIsSpeaking(false);
    setIsBusy(false);

    try {
      const res = await babymonsterClient.emergencyStop();
      setSnapshot(res.snapshot);
      if (res.snapshot.activeTask) {
        setSelectedTask(res.snapshot.activeTask);
      }
      setErrorMessage(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Emergency stop failed.');
    }
  }, []);

  const handleCancelActiveTask = useCallback(async () => {
    setIsBusy(false);
    try {
      const res = await babymonsterClient.cancelTask();
      setSnapshot(res.snapshot);
      if (res.snapshot.activeTask) {
        setSelectedTask(res.snapshot.activeTask);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to cancel active task.');
    }
  }, []);

  // Global keyboard emergency stop (Ctrl+Shift+Escape) & Electron IPC subscription
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key === 'Escape') {
        event.preventDefault();
        void handleEmergencyStop();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const unsub = window.babymonster?.onEmergencyStopTriggered?.(() => {
      void handleEmergencyStop();
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unsub?.();
      voiceControllerRef.current?.stop();
      stopSpeaking();
    };
  }, [handleEmergencyStop]);

  const dispatchCommand = useCallback(
    async (rawCommand: string, source: 'text' | 'voice' | 'quick_action') => {
      const cleaned = rawCommand.trim();
      if (!cleaned) return;

      setNav('operator');
      setErrorMessage(null);
      setIsBusy(true);
      stopSpeaking();

      try {
        const res = await babymonsterClient.executeCommand(cleaned, source);
        setSnapshot(res.snapshot);
        setSelectedTask(res.task);
        if (source === 'text') setCommandInput('');

        const perms = res.snapshot.permissions;
        if (perms.ttsEnabled && res.task.spokenResponse) {
          speakResponse(res.task.spokenResponse, {
            voiceName: perms.ttsVoiceName,
            rate: perms.ttsRate,
            onStart: () => setIsSpeaking(true),
            onEnd: () => setIsSpeaking(false),
          });
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Command execution failed.');
      } finally {
        setIsBusy(false);
      }
    },
    [],
  );

  const startVoiceSession = useCallback(async () => {
    if (!voiceControllerRef.current) {
      voiceControllerRef.current = new VoiceSessionController();
    }
    const perms = snapshot?.permissions;
    const continuous = perms?.continuousVoiceMode ?? false;
    const requireWake = continuous && (perms?.wakeWordEnabled ?? true);

    setErrorMessage(null);
    await voiceControllerRef.current.start(
      {
        continuous,
        selectedDeviceId: perms?.selectedMicrophoneId,
        engineMode: perms?.voiceEngineMode ?? 'auto',
      },
      {
        onInterimTranscript: (text) => setInterimTranscript(text),
        onFinalTranscript: (transcript) => {
          setInterimTranscript('');
          const parsed = parseVoiceTranscript(transcript, requireWake);
          if (parsed.isStopCommand) {
            void handleEmergencyStop();
            return;
          }
          if (parsed.command) {
            void dispatchCommand(parsed.command, 'voice');
          }
        },
        onAmplitude: (level) => setMicAmplitude(level),
        onStatusChange: (listening) => {
          setIsListening(listening);
          if (!listening) setMicAmplitude(0);
        },
        onPhaseChange: (phase) => setVoicePhase(phase),
        onError: (msg) => setErrorMessage(msg),
      },
    );
  }, [dispatchCommand, handleEmergencyStop, snapshot?.permissions]);

  const handleToggleMicrophone = useCallback(async () => {
    if (isListening) {
      // Stop recording cleanly and trigger Gemini transcription immediately
      voiceControllerRef.current?.finishRecordingAndTranscribe();
      return;
    }

    if (voicePhase === 'transcribing') {
      return;
    }

    if (snapshot && !snapshot.permissions.microphoneExplained) {
      setShowMicExplanation(true);
      return;
    }

    await startVoiceSession();
  }, [isListening, voicePhase, snapshot, startVoiceSession]);

  const handleRescanApps = useCallback(async () => {
    setIsRefreshingApps(true);
    setErrorMessage(null);
    try {
      const updated = await babymonsterClient.rescanApps();
      setSnapshot(updated);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to refresh installed applications.');
    } finally {
      setIsRefreshingApps(false);
    }
  }, []);

  const handleRefreshBrowsers = useCallback(async () => {
    setIsRefreshingBrowsers(true);
    setErrorMessage(null);
    try {
      const browsers = await babymonsterClient.refreshBrowsers();
      setSnapshot((prev) => (prev ? { ...prev, browsers } : prev));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to refresh installed browsers.');
    } finally {
      setIsRefreshingBrowsers(false);
    }
  }, []);

  const handleDirectBrowserAction = useCallback(async (request: BrowserCommandRequest) => {
    setIsBusy(true);
    setErrorMessage(null);
    try {
      const res = await babymonsterClient.executeBrowserAction(request);
      setSnapshot(res.snapshot);
      setSelectedTask(res.task);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Browser command failed.');
      throw err;
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleConfirmMicrophoneAccess = useCallback(async () => {
    setShowMicExplanation(false);
    try {
      const updated = await babymonsterClient.updatePermissions({ microphoneExplained: true });
      setSnapshot(updated);
    } catch {
      // Proceed even if preference write fails
    }
    await startVoiceSession();
  }, [startVoiceSession]);

  const handleCompleteInitialSetup = useCallback(async () => {
    try {
      const updated = await babymonsterClient.updatePermissions({
        initialSetupCompleted: true,
        microphoneExplained: true,
        autoApproveRoutineApps: true,
      });
      setSnapshot(updated);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save setup preferences.');
    }
  }, []);

  const handleResolveConfirmation = useCallback(
    async (taskId: string, stepId: string, approved: boolean) => {
      setIsBusy(true);
      setErrorMessage(null);
      try {
        const res = await babymonsterClient.resolveConfirmation(taskId, stepId, approved);
        setSnapshot(res.snapshot);
        setSelectedTask(res.task);
        setLastSystemTask((prev) => (prev && prev.id === res.task.id ? res.task : prev));
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to process confirmation.');
      } finally {
        setIsBusy(false);
      }
    },
    [],
  );

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!commandInput.trim() || isBusy) return;
    void dispatchCommand(commandInput, 'text');
  };

  // Derive Orb visual state strictly from live system state
  const currentTask = selectedTask ?? snapshot?.activeTask ?? null;
  let orbState: AgentOrbState = 'idle';
  if (isListening) {
    orbState = 'listening';
  } else if (voicePhase === 'transcribing' || isBusy) {
    orbState = 'thinking';
  } else if (currentTask?.status === 'awaiting_confirmation') {
    orbState = 'awaiting_confirmation';
  } else if (isSpeaking) {
    orbState = 'speaking';
  } else if (currentTask?.status === 'stopped') {
    orbState = 'stopped';
  } else if (errorMessage || currentTask?.status === 'failed') {
    orbState = 'error';
  }

  const showInitialSetupBanner =
    snapshot && !snapshot.permissions.initialSetupCompleted && !autostartSkipped;

  return (
    <div className="flex min-h-screen flex-col bg-[#060608] text-[#F4F5F7] lg:h-screen lg:overflow-hidden">
      {/* Strict 3-Zone Top Bar (5 single-line links + Emergency Stop) */}
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-8 border-b border-white/[0.08] bg-[#060608]/90 px-6 backdrop-blur-md">
        <button
          type="button"
          onClick={() => setNav('operator')}
          className="flex items-center gap-3 text-left whitespace-nowrap shrink-0"
        >
          {iconLoaded ? (
            <img
              src={APP_ICON_URL}
              alt="BABYMONSTER emblem"
              referrerPolicy="no-referrer"
              onError={() => setIconLoaded(false)}
              className="h-7 w-7 rounded-md border border-white/15 object-cover"
            />
          ) : (
            <span
              className="flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/[0.06] font-display text-xs font-bold text-white"
              aria-hidden="true"
            >
              B
            </span>
          )}
          <span className="font-display text-base font-semibold tracking-[0.14em] text-white">
            BABYMONSTER
          </span>
        </button>

        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6">
          {(
            [
              ['operator', 'Operator'],
              ['system', 'System'],
              ['apps', 'Apps'],
              ['memory', 'Memory'],
              ['settings', 'Settings'],
            ] as const
          ).map(([id, label]) => {
            const active = nav === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setNav(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-white' : 'text-[#8E95A3] hover:text-white'
                }`}
              >
                {label}
                {active && (
                  <span
                    className="absolute inset-x-0 -bottom-[21px] h-[2px] bg-white"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => void handleEmergencyStop()}
            data-testid="emergency-stop-btn"
            className="inline-flex items-center gap-2 rounded-md border border-red-500/45 bg-red-600/15 px-3.5 py-2 text-xs font-semibold text-red-200 transition-colors hover:bg-red-600 hover:text-white whitespace-nowrap shrink-0"
          >
            <OctagonX className="h-3.5 w-3.5" aria-hidden="true" />
            Emergency Stop
          </button>
        </div>
      </header>

      {/* Mobile navigation strip */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center gap-2 overflow-x-auto border-b border-white/[0.08] px-4 py-2"
      >
        {(
          [
            ['operator', 'Operator'],
            ['system', 'System'],
            ['apps', 'Apps'],
            ['memory', 'Memory'],
            ['settings', 'Settings'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setNav(id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              nav === id ? 'bg-white text-[#060608]' : 'text-[#9CA3AF]'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* Main Content Area */}
      {nav === 'operator' && (
        <main className="flex min-h-0 flex-1 flex-col lg:flex-row lg:overflow-hidden">
          <section
            aria-label="Command Console"
            className="relative flex flex-1 flex-col justify-between overflow-y-auto px-6 py-6 sm:px-10"
          >
            {showInitialSetupBanner ? (
              <div className="mx-auto w-full max-w-2xl rounded-lg border border-white/[0.1] bg-[#0E0F13]/90 px-5 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-white" aria-hidden="true" />
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      One-Time Desktop &amp; Voice Authorization
                    </h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#9CA3AF]">
                      Approve routine app launching and workspace automation once so BABYMONSTER
                      never interrupts you with repetitive dialogs. Microphone access is only used
                      when you toggle voice listening. Destructive actions always confirm separately.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCompleteInitialSetup()}
                  className="rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 whitespace-nowrap shrink-0"
                >
                  Authorize Routine Access
                </button>
              </div>
            ) : (
              <div className="h-2" aria-hidden="true" />
            )}

            {/* Central AI Orb Focal Stage */}
            <div className="my-auto flex flex-col items-center justify-center py-6 text-center">
              <AiOrb
                state={orbState}
                amplitude={micAmplitude}
                isListening={isListening}
                onToggleListen={() => void handleToggleMicrophone()}
              />

              <div className="mt-5 max-w-xl space-y-2">
                {interimTranscript ? (
                  <p className="font-mono text-sm text-white">&ldquo;{interimTranscript}&rdquo;</p>
                ) : currentTask ? (
                  <p className="text-sm leading-relaxed text-[#D1D5DB]">{currentTask.summary}</p>
                ) : (
                  <p className="text-sm leading-relaxed text-[#9CA3AF]">
                    Speak or enter a high-level goal. BABYMONSTER coordinates Research, Coding,
                    System, File, Memory, and Verification agents to plan and verify every step.
                  </p>
                )}

                {showMicExplanation && (
                  <div
                    role="region"
                    aria-label="Microphone permission explanation"
                    className="mt-3 rounded-lg border border-white/15 bg-[#111318] p-4 text-left space-y-3"
                  >
                    <div className="text-xs font-semibold text-white">
                      Microphone Permission Required for Voice Commands
                    </div>
                    <p className="text-xs leading-relaxed text-[#9CA3AF]">
                      BABYMONSTER only activates your microphone when you press the Microphone
                      button or enable Continuous Voice in Settings. Say &ldquo;BABYMONSTER
                      stop&rdquo; anytime to halt active automation.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleConfirmMicrophoneAccess()}
                        className="rounded-md bg-white px-3.5 py-1.5 text-xs font-semibold text-[#060608] hover:bg-neutral-200"
                      >
                        Enable Microphone &amp; Listen
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowMicExplanation(false)}
                        className="rounded-md border border-white/15 px-3 py-1.5 text-xs text-[#C6CBD4] hover:bg-white/[0.06]"
                      >
                        Not Now
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Quick Actions + Large Command Input */}
            <div className="mx-auto w-full max-w-3xl space-y-4 pb-2">
              <div className="flex flex-wrap items-center justify-center gap-2">
                {QUICK_ACTIONS.map(({ label, command, icon: Icon }) => (
                  <button
                    key={label}
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void dispatchCommand(
                        command,
                        command.startsWith('Open ') ? 'quick_action' : 'text',
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#0E0F13]/90 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-white/25 hover:bg-white/[0.06] hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Icon className="h-3.5 w-3.5 text-[#8E95A3]" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>

              <form
                onSubmit={handleFormSubmit}
                className="glass-surface flex items-center gap-2 rounded-xl border border-white/[0.12] p-2 shadow-2xl shadow-black/50"
              >
                <button
                  type="button"
                  onClick={() => void handleToggleMicrophone()}
                  aria-label={isListening ? 'Stop voice listening' : 'Start voice listening'}
                  aria-pressed={isListening}
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors ${
                    isListening
                      ? 'bg-white text-[#060608]'
                      : 'bg-white/[0.05] text-[#D1D5DB] hover:bg-white/[0.12] hover:text-white'
                  }`}
                >
                  {isListening ? (
                    <MicOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Mic className="h-5 w-5" aria-hidden="true" />
                  )}
                </button>

                <label htmlFor="command-input" className="sr-only">
                  Enter desktop command
                </label>
                <input
                  id="command-input"
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder='Command BABYMONSTER... e.g. "Research Android technologies and save a report"'
                  className="h-11 min-w-0 flex-1 bg-transparent px-2 text-sm text-white placeholder-[#7C8290] focus:outline-none"
                />

                <button
                  type="submit"
                  disabled={isBusy || !commandInput.trim()}
                  aria-label="Send command"
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-4 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <span>Send</span>
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          </section>

          <ActivityPanel
            runtime={snapshot?.runtime ?? 'hosted-workspace'}
            activeTask={currentTask}
            recentTasks={snapshot?.recentTasks ?? []}
            isBusy={isBusy}
            errorMessage={errorMessage}
            onSelectTask={(task) => setSelectedTask(task)}
            onResolveConfirmation={(taskId, stepId, approved) =>
              void handleResolveConfirmation(taskId, stepId, approved)
            }
            onCancelTask={() => void handleCancelActiveTask()}
            onSaveTaskAsSkill={async (taskId, payload) => {
              const updated = await babymonsterClient.saveTaskAsSkill(taskId, payload);
              setSnapshot(updated);
            }}
          />
        </main>
      )}

      {nav === 'system' && snapshot && (
        <main className="flex-1 overflow-y-auto">
          <SystemDashboardView
            runtime={snapshot.runtime}
            status={snapshot.systemStatus}
            systemLogs={snapshot.systemLogs}
            scheduledTasks={snapshot.scheduledTasks}
            notifications={snapshot.notifications}
            health={snapshot.health}
            pendingConfirmation={currentTask?.pendingConfirmation ?? null}
            lastSystemTask={lastSystemTask}
            isBusy={isBusy}
            onRefreshStatus={handleRefreshSystemStatus}
            onExecuteSystemAction={handleExecuteSystemAction}
            onResolveConfirmation={handleResolveConfirmation}
            onCreateScheduledTask={async (payload: {
              title: string;
              command: string;
              taskType: 'reminder' | 'workflow';
              frequency: ScheduleFrequency;
              scheduleLabel: string;
            }) => {
              const updated = await babymonsterClient.createScheduledTask(payload);
              setSnapshot(updated);
            }}
            onUpdateScheduledTask={async (id, status) => {
              const updated = await babymonsterClient.updateScheduledTask(id, status);
              setSnapshot(updated);
            }}
            onRunScheduledTask={async (id) => {
              const updated = await babymonsterClient.runScheduledTaskNow(id);
              setSnapshot(updated);
            }}
            onDeleteScheduledTask={async (id) => {
              const updated = await babymonsterClient.deleteScheduledTask(id);
              setSnapshot(updated);
            }}
            onMarkNotificationsRead={async () => {
              const updated = await babymonsterClient.markNotificationsRead();
              setSnapshot(updated);
            }}
            onRunDiagnosticsRecovery={async () => {
              const res = await babymonsterClient.runDiagnosticsRecovery();
              setSnapshot(res.snapshot);
              return res.actions;
            }}
          />
        </main>
      )}

      {nav === 'apps' && snapshot && (
        <main className="flex-1 overflow-y-auto">
          <ApplicationsView
            apps={snapshot.apps}
            browsers={snapshot.browsers ?? []}
            adapters={snapshot.adapters}
            skills={snapshot.skills}
            skillRuns={snapshot.skillRuns}
            appDiscovery={snapshot.appDiscovery}
            runtime={snapshot.runtime}
            isBusy={isBusy}
            isRefreshingApps={isRefreshingApps}
            isRefreshingBrowsers={isRefreshingBrowsers}
            onRescanApps={handleRescanApps}
            onRefreshBrowsers={handleRefreshBrowsers}
            onBrowserAction={handleDirectBrowserAction}
            onTogglePermission={(appId, allowed) => {
              void babymonsterClient.toggleAppPermission(appId, allowed).then(setSnapshot);
            }}
            onLaunchApp={(appName) => void dispatchCommand(`Open ${appName}`, 'quick_action')}
            onCreateSkill={async (payload: {
              name: string;
              targetApp: string;
              driver: AppSkill['driver'];
              description: string;
              triggerExamples: string[];
            }) => {
              const updated = await babymonsterClient.createSkill(payload);
              setSnapshot(updated);
            }}
            onUpdateSkill={async (skillId, patch) => {
              const updated = await babymonsterClient.updateSkill(skillId, patch);
              setSnapshot(updated);
            }}
            onImportSkills={async (skills) => {
              const updated = await babymonsterClient.importSkills(skills);
              setSnapshot(updated);
            }}
            onDeleteSkill={async (skillId) => {
              const updated = await babymonsterClient.deleteSkill(skillId);
              setSnapshot(updated);
            }}
            onRunExample={(exampleCmd) => {
              setNav('operator');
              setCommandInput(exampleCmd);
            }}
          />
        </main>
      )}

      {nav === 'memory' && snapshot && (
        <main className="flex-1 overflow-y-auto">
          <MemoryView
            sqlitePath={snapshot.sqlitePath}
            workspaceRoot={snapshot.workspaceRoot}
            preferences={snapshot.preferences}
            workspaceFiles={snapshot.workspaceFiles}
            discoveredProjects={snapshot.discoveredProjects}
            fileBackups={snapshot.fileBackups}
            clipboardHistory={snapshot.clipboardHistory}
            permissions={snapshot.permissions}
            recentTasks={snapshot.recentTasks}
            onUpsertPreference={async (payload: {
              key: string;
              value: string;
              category: MemoryPreference['category'];
              expiresAt?: string | null;
              pinned?: boolean;
            }) => {
              const updated = await babymonsterClient.upsertPreference(payload);
              setSnapshot(updated);
            }}
            onDeletePreference={async (prefId) => {
              const updated = await babymonsterClient.deletePreference(prefId);
              setSnapshot(updated);
            }}
            onClearHistory={async () => {
              const updated = await babymonsterClient.clearHistory();
              setSnapshot(updated);
              setSelectedTask(null);
            }}
            onRunProjectTests={async (projectPath) => {
              const res = await babymonsterClient.runProjectTests(projectPath);
              setSnapshot(res.snapshot);
              return res.result;
            }}
            onRestoreBackup={async (backupId) => {
              const res = await babymonsterClient.restoreBackup(backupId);
              setSnapshot(res.snapshot);
              return res.result.message;
            }}
            onAnalyzeClipboard={async (payload) => {
              const res = await babymonsterClient.analyzeClipboard(payload);
              setSnapshot(res.snapshot);
              return { analysis: res.analysis, classification: res.classification };
            }}
            onClearClipboard={async () => {
              const updated = await babymonsterClient.clearClipboardHistory();
              setSnapshot(updated);
            }}
            onUpdatePermissions={async (patch) => {
              const updated = await babymonsterClient.updatePermissions(patch);
              setSnapshot(updated);
            }}
          />
        </main>
      )}

      {nav === 'settings' && snapshot && (
        <main className="flex-1 overflow-y-auto">
          <SettingsView
            permissions={snapshot.permissions}
            geminiConfigured={snapshot.geminiConfigured}
            geminiStatus={snapshot.geminiStatus}
            runtime={snapshot.runtime}
            onUpdatePermissions={async (patch: Partial<PermissionSettings>) => {
              const updated = await babymonsterClient.updatePermissions(patch);
              setSnapshot(updated);
            }}
          />
        </main>
      )}
    </div>
  );
}
