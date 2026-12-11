import type {
  HealthProbeStatus,
  RuntimeEnvironment,
  SystemHealthReport,
} from '../shared/types';
import { SystemControlService } from '../../electron/services/systemControlService';
import { isGeminiConfigured } from './geminiClient';
import { BabymonsterMemoryDb } from './memoryDb';

export class DiagnosticsService {
  private readonly memoryDb: BabymonsterMemoryDb;
  private readonly systemControl: SystemControlService;
  private readonly runtime: RuntimeEnvironment;
  private lastGeminiError: string | null = null;

  constructor(
    memoryDb: BabymonsterMemoryDb,
    systemControl: SystemControlService,
    runtime: RuntimeEnvironment,
  ) {
    this.memoryDb = memoryDb;
    this.systemControl = systemControl;
    this.runtime = runtime;
  }

  public recordFailure(
    component: string,
    message: string,
    likelyCause: string,
    recoveryAction: string,
    recovered = false,
  ): void {
    if (component === 'gemini') {
      this.lastGeminiError = message;
    }
    this.memoryDb.logDiagnosticEvent({
      component,
      severity: recovered ? 'warning' : 'error',
      message,
      likelyCause,
      recoveryAction,
      recovered,
    });
  }

  public clearGeminiError(): void {
    this.lastGeminiError = null;
  }

  public async collectHealthReport(): Promise<SystemHealthReport> {
    const checkedAt = new Date().toISOString();
    const uptimeSeconds = Math.round(process.uptime());
    const processMemoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const dbCheck = this.memoryDb.checkIntegrity();
    const sys = await this.systemControl.collectSystemStatus(false);
    const geminiReady = isGeminiConfigured();

    const probes: HealthProbeStatus[] = [
      {
        id: 'process',
        label: 'Operator Process',
        status: processMemoryMb > 1200 ? 'degraded' : 'healthy',
        detail: `PID ${process.pid} · Uptime ${uptimeSeconds}s · RSS ${processMemoryMb} MB`,
        checkedAt,
      },
      {
        id: 'gemini',
        label: 'Gemini Reasoning API',
        status: !geminiReady ? 'unavailable' : this.lastGeminiError ? 'degraded' : 'healthy',
        detail: !geminiReady
          ? 'GEMINI_API_KEY not configured in server environment.'
          : this.lastGeminiError
            ? `Recent error: ${this.lastGeminiError.slice(0, 120)}`
            : 'Server-side Gemini API key active and ready.',
        checkedAt,
      },
      {
        id: 'database',
        label: 'SQLite Memory Store',
        status: dbCheck.ok ? 'healthy' : 'unavailable',
        detail: dbCheck.detail,
        checkedAt,
      },
      {
        id: 'automation',
        label: 'Desktop Automation Engine',
        status: this.runtime === 'electron-windows' ? 'healthy' : 'degraded',
        detail:
          this.runtime === 'electron-windows'
            ? 'Windows 11 UI Automation, Playwright, and System Control active.'
            : 'Hosted Linux workspace mode: Coding, Research, Files, Memory, Scheduler & Diagnostics live; Windows UIA executes in local Electron.',
        checkedAt,
      },
      {
        id: 'voice',
        label: 'Voice Recognition & TTS',
        status: 'healthy',
        detail: 'Browser/Electron SpeechRecognition & SpeechSynthesis bridge available.',
        checkedAt,
      },
      {
        id: 'resources',
        label: 'Host CPU, RAM & Storage',
        status:
          sys.memory.usagePercent >= 92 || sys.disk.usagePercent >= 92 ? 'degraded' : 'healthy',
        detail: `CPU ${sys.cpu.usagePercent}% · RAM ${sys.memory.usedGb}/${sys.memory.totalGb} GB · Disk ${sys.disk.freeGb} GB free`,
        checkedAt,
      },
    ];

    const hasUnavailable = probes.some((p) => p.status === 'unavailable');
    const hasDegraded = probes.some((p) => p.status === 'degraded');
    const overall: SystemHealthReport['overall'] = hasUnavailable
      ? 'critical'
      : hasDegraded
        ? 'degraded'
        : 'healthy';

    return {
      checkedAt,
      overall,
      uptimeSeconds,
      processMemoryMb,
      probes,
      recentEvents: this.memoryDb.getDiagnosticEvents(15),
    };
  }

  public async runSafeRecovery(): Promise<{ actions: string[]; report: SystemHealthReport }> {
    const actions: string[] = [];

    // 1. SQLite WAL checkpoint
    try {
      const walMsg = this.memoryDb.runWalCheckpoint();
      actions.push(walMsg);
    } catch (err) {
      actions.push(`SQLite checkpoint warning: ${err instanceof Error ? err.message : 'failed'}`);
    }

    // 2. Prune expired long-term memories
    const pruned = this.memoryDb.pruneExpiredMemories();
    actions.push(`Pruned ${pruned} expired long-term memory record(s).`);

    // 3. Force refresh host telemetry cache
    await this.systemControl.collectSystemStatus(true);
    actions.push('Refreshed host CPU, RAM, and storage telemetry.');

    // 4. Clear transient Gemini error flag if key is configured
    if (isGeminiConfigured() && this.lastGeminiError) {
      this.lastGeminiError = null;
      actions.push('Reset transient Gemini API error flag.');
    }

    // 5. Log recovery audit event
    this.memoryDb.logDiagnosticEvent({
      component: 'self_diagnostics',
      severity: 'info',
      message: 'Executed safe self-diagnostic recovery pass.',
      likelyCause: 'Routine maintenance or user-initiated health recovery.',
      recoveryAction: actions.join(' '),
      recovered: true,
    });

    const report = await this.collectHealthReport();
    return { actions, report };
  }
}
