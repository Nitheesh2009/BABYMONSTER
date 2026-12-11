import type { ScheduleFrequency, ScheduledTaskRecord } from '../shared/types';
import { BabymonsterMemoryDb } from './memoryDb';

export function computeNextRunAt(
  frequency: ScheduleFrequency,
  fromDate = new Date(),
  preferredTimeHHMM?: string,
): string {
  const next = new Date(fromDate.getTime());

  if (preferredTimeHHMM && /^\d{1,2}:\d{2}$/.test(preferredTimeHHMM.trim())) {
    const [hStr, mStr] = preferredTimeHHMM.trim().split(':');
    const hours = Math.min(23, Math.max(0, Number(hStr)));
    const minutes = Math.min(59, Math.max(0, Number(mStr)));
    next.setHours(hours, minutes, 0, 0);
    if (next.getTime() <= fromDate.getTime()) {
      next.setDate(next.getDate() + 1);
    }
  } else {
    switch (frequency) {
      case 'hourly':
        next.setHours(next.getHours() + 1);
        break;
      case 'daily':
      case 'weekdays':
        next.setDate(next.getDate() + 1);
        break;
      case 'weekly':
        next.setDate(next.getDate() + 7);
        break;
      case 'once':
      default:
        next.setMinutes(next.getMinutes() + 15);
        break;
    }
  }

  if (frequency === 'weekdays') {
    while (next.getDay() === 0 || next.getDay() === 6) {
      next.setDate(next.getDate() + 1);
    }
  }

  return next.toISOString();
}

export function buildWindowsSchtasksHint(
  title: string,
  frequency: ScheduleFrequency,
  scheduleLabel: string,
): string {
  const safeName = title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36) || 'Task';
  const scMap: Record<ScheduleFrequency, string> = {
    once: 'ONCE',
    hourly: 'HOURLY',
    daily: 'DAILY',
    weekdays: 'WEEKLY /D MON,TUE,WED,THU,FRI',
    weekly: 'WEEKLY',
  };
  return `schtasks /Create /TN "BABYMONSTER\\${safeName}" /SC ${scMap[frequency]} /TR "babymonster-cli --run-scheduled" (${scheduleLabel})`;
}

export class SchedulerService {
  private readonly memoryDb: BabymonsterMemoryDb;
  private readonly onExecuteWorkflow: (task: ScheduledTaskRecord) => Promise<{ status: string; summary: string }>;
  private readonly onNotification?: (
    title: string,
    message: string,
    severity: 'info' | 'warning' | 'action_required',
  ) => void;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  constructor(
    memoryDb: BabymonsterMemoryDb,
    onExecuteWorkflow: (task: ScheduledTaskRecord) => Promise<{ status: string; summary: string }>,
    onNotification?: (
      title: string,
      message: string,
      severity: 'info' | 'warning' | 'action_required',
    ) => void,
  ) {
    this.memoryDb = memoryDb;
    this.onExecuteWorkflow = onExecuteWorkflow;
    this.onNotification = onNotification;
  }

  public start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processDueTasks();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public createTask(input: {
    title: string;
    command: string;
    taskType: 'reminder' | 'workflow';
    frequency: ScheduleFrequency;
    scheduleLabel: string;
    runAtIso?: string;
  }): ScheduledTaskRecord {
    const timeMatch = input.scheduleLabel.match(/\b(\d{1,2}:\d{2})\b/);
    const nextRunAt =
      input.runAtIso && !Number.isNaN(Date.parse(input.runAtIso))
        ? new Date(input.runAtIso).toISOString()
        : computeNextRunAt(input.frequency, new Date(), timeMatch?.[1]);

    const hint = buildWindowsSchtasksHint(input.title, input.frequency, input.scheduleLabel);
    const created = this.memoryDb.createScheduledTask({
      title: input.title,
      command: input.command,
      taskType: input.taskType,
      frequency: input.frequency,
      scheduleLabel: input.scheduleLabel,
      nextRunAt,
      windowsTaskHint: hint,
    });

    this.memoryDb.addNotification({
      scheduledTaskId: created.id,
      title: `Scheduled: ${created.title}`,
      message: `${created.scheduleLabel} — next run ${new Date(created.nextRunAt).toLocaleString()}`,
      severity: 'info',
    });

    return created;
  }

  public setTaskStatus(taskId: string, status: 'active' | 'paused' | 'cancelled'): ScheduledTaskRecord[] {
    return this.memoryDb.updateScheduledTask(taskId, { status });
  }

  public deleteTask(taskId: string): ScheduledTaskRecord[] {
    return this.memoryDb.deleteScheduledTask(taskId);
  }

  public async runTaskNow(taskId: string): Promise<ScheduledTaskRecord | null> {
    const task = this.memoryDb.getScheduledTasks().find((t) => t.id === taskId);
    if (!task) return null;
    await this.executeScheduledTask(task);
    return this.memoryDb.getScheduledTasks().find((t) => t.id === taskId) ?? null;
  }

  public async processDueTasks(now = new Date()): Promise<number> {
    if (this.isTicking) return 0;
    this.isTicking = true;
    let ran = 0;
    try {
      const tasks = this.memoryDb.getScheduledTasks();
      for (const task of tasks) {
        if (task.status !== 'active') continue;
        if (Date.parse(task.nextRunAt) <= now.getTime()) {
          await this.executeScheduledTask(task, now);
          ran += 1;
        }
      }
    } finally {
      this.isTicking = false;
    }
    return ran;
  }

  private async executeScheduledTask(task: ScheduledTaskRecord, now = new Date()): Promise<void> {
    const nowIso = now.toISOString();
    let resultSummary = '';
    let severity: 'info' | 'warning' | 'action_required' = 'info';

    if (task.taskType === 'reminder') {
      resultSummary = `Reminder triggered: ${task.command}`;
    } else {
      try {
        const outcome = await this.onExecuteWorkflow(task);
        resultSummary = outcome.summary;
        if (outcome.status === 'awaiting_confirmation') {
          severity = 'action_required';
        } else if (outcome.status === 'failed') {
          severity = 'warning';
        }
      } catch (err) {
        resultSummary = `Scheduled workflow error: ${err instanceof Error ? err.message : 'unknown error'}`;
        severity = 'warning';
      }
    }

    const nextStatus: ScheduledTaskRecord['status'] =
      task.frequency === 'once' ? 'completed' : task.status;
    const nextRunAt =
      task.frequency === 'once'
        ? task.nextRunAt
        : computeNextRunAt(task.frequency, new Date(now.getTime() + 60_000));

    this.memoryDb.updateScheduledTask(task.id, {
      status: nextStatus,
      lastRunAt: nowIso,
      runCount: task.runCount + 1,
      nextRunAt,
      lastResult: resultSummary.slice(0, 400),
    });

    const notifTitle =
      task.taskType === 'reminder' ? `Reminder: ${task.title}` : `Background Task: ${task.title}`;
    const notifMessage = resultSummary.slice(0, 320);

    this.memoryDb.addNotification({
      scheduledTaskId: task.id,
      title: notifTitle,
      message: notifMessage,
      severity,
    });

    try {
      this.onNotification?.(notifTitle, notifMessage, severity);
    } catch {
      // Desktop notification dispatch is best-effort and must not disrupt scheduler ticks.
    }
  }
}
