import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Monitor,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  AgentRole,
  AgentTask,
  ExecutionStep,
  RuntimeEnvironment,
} from '../shared/types';

interface ActivityPanelProps {
  runtime: RuntimeEnvironment;
  activeTask: AgentTask | null;
  recentTasks: AgentTask[];
  isBusy: boolean;
  errorMessage: string | null;
  onSelectTask: (task: AgentTask) => void;
  onResolveConfirmation: (taskId: string, stepId: string, approved: boolean) => void;
  onCancelTask: () => void;
  onSaveTaskAsSkill: (
    taskId: string,
    payload: { name: string; triggerPhrase: string; description?: string },
  ) => Promise<void>;
}

const AGENT_LABELS: Record<AgentRole, string> = {
  master: 'Master',
  application: 'Application',
  memory: 'Memory',
  research: 'Research',
  coding: 'Coding',
  system: 'System',
  file: 'File',
  verification: 'Verification',
};

function formatStepStatus(status: ExecutionStep['status']): { label: string; toneClass: string } {
  switch (status) {
    case 'verified':
      return { label: 'Verified', toneClass: 'text-[#4ADE80]' };
    case 'requires_windows_host':
      return { label: 'Windows 11 host required', toneClass: 'text-[#D1D5DB]' };
    case 'unsupported_hardware':
      return { label: 'Hardware unsupported', toneClass: 'text-[#9CA3AF]' };
    case 'awaiting_confirmation':
      return { label: 'Awaiting confirmation', toneClass: 'text-[#F59E0B]' };
    case 'running':
      return { label: 'Running', toneClass: 'text-white' };
    case 'planned':
      return { label: 'Queued', toneClass: 'text-[#8E95A3]' };
    case 'rejected':
      return { label: 'Declined', toneClass: 'text-[#9CA3AF]' };
    case 'stopped':
      return { label: 'Stopped', toneClass: 'text-[#F87171]' };
    case 'failed':
      return { label: 'Failed', toneClass: 'text-[#F87171]' };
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

export function ActivityPanel({
  runtime,
  activeTask,
  recentTasks,
  isBusy,
  errorMessage,
  onSelectTask,
  onResolveConfirmation,
  onCancelTask,
  onSaveTaskAsSkill,
}: ActivityPanelProps) {
  const displayTask = activeTask ?? recentTasks[0] ?? null;
  const [showSkillForm, setShowSkillForm] = useState(false);
  const [skillName, setSkillName] = useState('');
  const [skillTrigger, setSkillTrigger] = useState('');
  const [skillSavedMsg, setSkillSavedMsg] = useState<string | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);

  const canCancel =
    (isBusy && displayTask?.status !== 'failed') ||
    displayTask?.status === 'executing' ||
    displayTask?.status === 'planning' ||
    displayTask?.status === 'awaiting_confirmation';

  const canSaveSkill =
    Boolean(displayTask) &&
    displayTask!.steps.length > 0 &&
    (displayTask!.status === 'completed' || displayTask!.status === 'partial_host_required');

  const isScreenObservationActive = Boolean(
    displayTask?.steps.some(
      (s) =>
        (s.tool === 'observe_screen' || s.tool === 'find_and_click_ui') &&
        (s.status === 'running' || (isBusy && s.status === 'planned')),
    ),
  );

  async function handleSaveSkillSubmit(e: FormEvent) {
    e.preventDefault();
    if (!displayTask || !skillName.trim()) return;
    setSavingSkill(true);
    setSkillSavedMsg(null);
    try {
      await onSaveTaskAsSkill(displayTask.id, {
        name: skillName.trim(),
        triggerPhrase: skillTrigger.trim() || displayTask.command,
      });
      setSkillSavedMsg(`Saved "${skillName.trim()}" to reusable skills.`);
      setShowSkillForm(false);
      setSkillName('');
      setSkillTrigger('');
    } catch (err) {
      setSkillSavedMsg(err instanceof Error ? err.message : 'Unable to save skill.');
    } finally {
      setSavingSkill(false);
    }
  }

  return (
    <aside
      aria-label="Activity Panel"
      className="flex flex-col border-t border-white/[0.08] bg-[#0B0C10]/90 lg:h-full lg:w-[430px] lg:shrink-0 lg:self-stretch lg:border-l lg:border-t-0"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
        <div>
          <h2 className="font-display text-base font-semibold tracking-tight text-white">
            Active Task &amp; Agents
          </h2>
          <p className="mt-0.5 text-xs text-[#8E95A3]">
            {runtime === 'electron-windows'
              ? 'Windows 11 Electron Host'
              : 'Hosted Workspace · Native Windows control on local Electron'}
          </p>
        </div>
        {displayTask?.activeApp && (
          <div className="flex items-center gap-1.5 text-xs text-[#D1D5DB]">
            <Monitor className="h-3.5 w-3.5 text-[#8E95A3]" aria-hidden="true" />
            <span className="max-w-[125px] truncate">{displayTask.activeApp}</span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {isScreenObservationActive && (
          <div
            role="status"
            data-testid="screen-observation-indicator"
            className="flex items-center gap-2.5 rounded-lg border border-white/20 bg-white/[0.06] px-4 py-2.5 text-xs text-white"
          >
            <Eye className="h-4 w-4 shrink-0 text-white animate-pulse" aria-hidden="true" />
            <span>Screen observation active — inspecting visible UI elements</span>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="border border-red-500/30 bg-red-950/25 px-4 py-3 text-sm text-red-200 rounded-lg"
          >
            <div className="flex items-center gap-2 font-medium text-red-300">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Execution Error</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-red-200/90">{errorMessage}</p>
          </div>
        )}

        {displayTask?.pendingConfirmation && (
          <section
            aria-label="Action Confirmation Required"
            data-testid="confirmation-gate"
            className="border border-amber-500/40 bg-amber-950/20 p-4 rounded-lg space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-semibold text-amber-200">
                  Level 4 Confirmation Required
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-amber-100/85">
                  {displayTask.pendingConfirmation.title}
                </p>
                <p className="mt-1 text-xs text-[#B4BAC6]">
                  {displayTask.pendingConfirmation.reason}
                </p>
                {Array.isArray(displayTask.pendingConfirmation.args?._bulkPreviewApps) &&
                  (displayTask.pendingConfirmation.args._bulkPreviewApps as string[]).length > 0 && (
                    <div
                      data-testid="bulk-launch-preview-list"
                      className="mt-2 rounded border border-amber-500/25 bg-black/40 px-2.5 py-2 text-[11px] text-amber-100"
                    >
                      <div className="font-medium text-amber-200 mb-1">
                        Intended applications (
                        {(displayTask.pendingConfirmation.args._bulkPreviewApps as string[]).length}):
                      </div>
                      <div className="font-mono leading-relaxed">
                        {(displayTask.pendingConfirmation.args._bulkPreviewApps as string[]).join(', ')}
                      </div>
                    </div>
                  )}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  onResolveConfirmation(
                    displayTask.pendingConfirmation!.taskId,
                    displayTask.pendingConfirmation!.stepId,
                    true,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-white px-3.5 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Approve Action
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  onResolveConfirmation(
                    displayTask.pendingConfirmation!.taskId,
                    displayTask.pendingConfirmation!.stepId,
                    false,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-transparent px-3.5 py-2 text-xs font-medium text-[#E4E7EC] transition-colors hover:bg-white/[0.06] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Reject
              </button>
            </div>
          </section>
        )}

        {displayTask ? (
          <section aria-label="Current Task" className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-[#8E95A3]">
                <span>
                  {displayTask.currentAgent
                    ? `${AGENT_LABELS[displayTask.currentAgent]} Agent`
                    : 'Current Task'}
                  {typeof displayTask.totalDurationMs === 'number' && (
                    <span className="ml-2 font-mono tabular-nums text-[#7C8290]">
                      {(displayTask.totalDurationMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </span>
                <span className="font-mono tabular-nums">{formatTime(displayTask.updatedAt)}</span>
              </div>

              <p className="text-sm font-medium leading-snug text-white">
                {displayTask.command}
              </p>

              {displayTask.selectedModel && (
                <div
                  data-testid="task-selected-model"
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#8E95A3]"
                >
                  <span className="font-mono text-[#D1D5DB]">{displayTask.selectedModel}</span>
                  {displayTask.modelRouteReason && (
                    <>
                      <span className="text-[#525866]" aria-hidden="true">·</span>
                      <span className="truncate">{displayTask.modelRouteReason}</span>
                    </>
                  )}
                </div>
              )}

              {/* Progress bar */}
              <div className="space-y-1">
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full transition-all duration-300 ${
                      displayTask.status === 'failed' || displayTask.status === 'stopped'
                        ? 'bg-red-400'
                        : displayTask.status === 'awaiting_confirmation'
                          ? 'bg-amber-400'
                          : 'bg-white'
                    }`}
                    style={{ width: `${displayTask.progressPercent ?? (isBusy ? 40 : 100)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#8E95A3]">
                  <span>{displayTask.status.replace(/_/g, ' ')}</span>
                  <span className="font-mono tabular-nums">
                    {displayTask.progressPercent ?? (isBusy ? 40 : 100)}%
                  </span>
                </div>
              </div>

              {displayTask.status === 'failed' && displayTask.errorCategory && (
                <div className="rounded border border-red-500/25 bg-red-950/20 px-2.5 py-1.5 font-mono text-[11px] text-red-300">
                  {displayTask.errorCode ? `HTTP ${displayTask.errorCode} · ` : ''}
                  {displayTask.errorCategory.replace(/_/g, ' ')}
                </div>
              )}

              <p className="text-xs leading-relaxed text-[#B4BAC6]">{displayTask.summary}</p>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canCancel && (
                  <button
                    type="button"
                    onClick={onCancelTask}
                    data-testid="cancel-active-task-btn"
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1 text-xs font-medium text-[#E4E7EC] hover:bg-white/[0.08]"
                  >
                    <Square className="h-3 w-3" aria-hidden="true" />
                    Cancel Task
                  </button>
                )}
                {canSaveSkill && (
                  <button
                    type="button"
                    data-testid="save-task-as-skill-btn"
                    onClick={() => {
                      setShowSkillForm((v) => !v);
                      setSkillName(displayTask.command.slice(0, 42));
                      setSkillTrigger(displayTask.command);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.08] hover:text-white"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Save as Skill
                  </button>
                )}
              </div>

              {skillSavedMsg && (
                <p className="text-xs text-[#4ADE80]" role="status">
                  {skillSavedMsg}
                </p>
              )}

              {showSkillForm && (
                <form
                  onSubmit={handleSaveSkillSubmit}
                  className="rounded-md border border-white/10 bg-[#08090C] p-3 space-y-2.5"
                >
                  <div>
                    <label htmlFor="save-skill-name" className="block text-[11px] text-[#8E95A3]">
                      Reusable Skill Name
                    </label>
                    <input
                      id="save-skill-name"
                      type="text"
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      className="mt-1 w-full rounded border border-white/10 bg-black/50 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="save-skill-trigger" className="block text-[11px] text-[#8E95A3]">
                      Trigger Phrase
                    </label>
                    <input
                      id="save-skill-trigger"
                      type="text"
                      value={skillTrigger}
                      onChange={(e) => setSkillTrigger(e.target.value)}
                      className="mt-1 w-full rounded border border-white/10 bg-black/50 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingSkill}
                      className="rounded bg-white px-3 py-1 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50"
                    >
                      Save Skill
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSkillForm(false)}
                      className="text-xs text-[#8E95A3] hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Multi-Agent Collaboration Strip */}
            {displayTask.agentActivities && displayTask.agentActivities.length > 0 && (
              <div className="border-t border-white/[0.07] pt-3 space-y-2" data-testid="agent-activity-panel">
                <div className="text-xs font-medium text-[#8E95A3]">Multi-Agent Activity</div>
                <ul className="space-y-1.5">
                  {displayTask.agentActivities.map((entry) => {
                    const tone =
                      entry.status === 'completed'
                        ? 'text-[#4ADE80]'
                        : entry.status === 'failed'
                          ? 'text-[#F87171]'
                          : entry.status === 'warning'
                            ? 'text-amber-300'
                            : 'text-white';
                    return (
                      <li
                        key={entry.agent}
                        className="flex items-baseline justify-between gap-2 text-xs"
                      >
                        <span className="font-medium text-[#E4E7EC] shrink-0">
                          {AGENT_LABELS[entry.agent]}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[#8E95A3]">
                          {entry.summary}
                        </span>
                        <span className={`font-mono text-[11px] shrink-0 ${tone}`}>
                          {entry.status}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {/* Recalled Long-Term Memory */}
            {displayTask.recalledMemories && displayTask.recalledMemories.length > 0 && (
              <div className="border-t border-white/[0.07] pt-3 space-y-1.5">
                <div className="text-xs font-medium text-[#8E95A3]">Recalled Memory Context</div>
                <ul className="space-y-1 text-xs text-[#9CA3AF]">
                  {displayTask.recalledMemories.slice(0, 4).map((mem, idx) => (
                    <li key={idx} className="truncate font-mono text-[11px]">
                      {mem}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Grounded Research Report & Verified URLs */}
            {displayTask.researchReport && (
              <section
                aria-label="Grounded Research Report"
                data-testid="research-report-card"
                className="rounded-lg border border-white/[0.1] bg-[#08090C] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-xs font-semibold text-white">
                    Grounded Research Report
                  </h3>
                  <span className="font-mono text-[11px] tabular-nums text-[#8E95A3]">
                    {displayTask.researchReport.sources.length} verified sources
                  </span>
                </div>

                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  {displayTask.researchReport.objective}
                </p>

                {displayTask.researchReport.savedFilePath && (
                  <div className="font-mono text-[11px] text-[#4ADE80]">
                    Saved to workspace: {displayTask.researchReport.savedFilePath}
                  </div>
                )}

                {displayTask.researchReport.findings.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1 text-xs text-[#B4BAC6]">
                    {displayTask.researchReport.findings.slice(0, 4).map((f, i) => (
                      <li key={i} className="leading-relaxed">
                        {f}
                      </li>
                    ))}
                  </ul>
                )}

                {displayTask.researchReport.sources.length > 0 && (
                  <div className="border-t border-white/[0.07] pt-2.5 space-y-1.5">
                    <div className="text-[11px] font-medium text-[#8E95A3]">Verified Sources</div>
                    <ul className="space-y-1">
                      {displayTask.researchReport.sources.slice(0, 6).map((src) => (
                        <li key={src.url} className="truncate">
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs text-[#E4E7EC] hover:text-white hover:underline"
                          >
                            <ExternalLink className="h-3 w-3 shrink-0 text-[#8E95A3]" aria-hidden="true" />
                            <span className="truncate">{src.title}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* Execution Steps */}
            <div className="border-t border-white/[0.07] pt-4">
              <div className="mb-3 flex items-center justify-between text-xs text-[#8E95A3]">
                <span>Execution Steps</span>
                <span className="font-mono tabular-nums">
                  {displayTask.steps.length} {displayTask.steps.length === 1 ? 'step' : 'steps'}
                </span>
              </div>

              {displayTask.steps.length === 0 ? (
                <p className="text-xs text-[#8E95A3]">
                  Direct conversational response — no desktop automation steps were invoked.
                </p>
              ) : (
                <ol className="space-y-3" data-testid="execution-steps-list">
                  {displayTask.steps.map((step) => {
                    const meta = formatStepStatus(step.status);
                    return (
                      <li
                        key={step.id}
                        className="border-b border-white/[0.06] pb-3 last:border-b-0 last:pb-0"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm font-medium text-[#F4F5F7]">
                            <span className="mr-2 font-mono text-xs tabular-nums text-[#7C8290]">
                              {String(step.index).padStart(2, '0')}.
                            </span>
                            {step.title}
                          </span>
                          {typeof step.durationMs === 'number' && (
                            <span className="font-mono text-[11px] tabular-nums text-[#7C8290] shrink-0">
                              {step.durationMs}ms
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          <span className={`font-medium ${meta.toneClass}`}>{meta.label}</span>
                          <span className="text-[#525866]" aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-[#8E95A3]">
                            L{step.autonomyLevel ?? 2} · {AGENT_LABELS[step.agentRole ?? 'master']}
                          </span>
                          <span className="text-[#525866]" aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-[#7C8290]">{step.tool}</span>
                          {(step.retryCount ?? 0) > 0 && (
                            <span className="text-[11px] text-amber-300">· retried</span>
                          )}
                        </div>

                        <p
                          className={`mt-1 text-xs leading-relaxed ${
                            step.status === 'failed' ? 'text-red-200/90' : 'text-[#9CA3AF]'
                          }`}
                        >
                          {step.verification}
                        </p>

                        {Boolean(
                          step.outputData &&
                            typeof step.outputData === 'object' &&
                            Array.isArray((step.outputData as { openedUrls?: unknown }).openedUrls) &&
                            (step.outputData as { openedUrls: string[] }).openedUrls.length > 0,
                        ) && (
                            <ul className="mt-1.5 space-y-0.5 text-[11px] font-mono text-[#B4BAC6]">
                              {(step.outputData as { openedUrls: string[] }).openedUrls
                                .slice(0, 6)
                                .map((url, idx) => (
                                  <li key={idx} className="truncate">
                                    Tab {idx + 1}: {url}
                                  </li>
                                ))}
                            </ul>
                          )}

                        {step.windowsCommandPreview && (
                          <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-black/50 px-2.5 py-1.5 font-mono text-[11px] text-[#B4BAC6] border border-white/[0.06]">
                            {step.windowsCommandPreview}
                          </pre>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            {/* Verification Agent Audit */}
            {displayTask.verificationReport && (
              <div
                data-testid="verification-audit"
                className="border-t border-white/[0.07] pt-3 space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#D1D5DB]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#8E95A3]" aria-hidden="true" />
                    Verification Audit
                  </span>
                  <span
                    className={`font-mono text-[11px] ${
                      displayTask.verificationReport.verdict === 'verified'
                        ? 'text-[#4ADE80]'
                        : displayTask.verificationReport.verdict === 'failed'
                          ? 'text-[#F87171]'
                          : 'text-amber-300'
                    }`}
                  >
                    {displayTask.verificationReport.verdict.replace(/_/g, ' ')}
                  </span>
                </div>
                {displayTask.verificationReport.notes.map((note, idx) => (
                  <p key={idx} className="text-xs text-[#8E95A3] leading-relaxed">
                    {note}
                  </p>
                ))}
              </div>
            )}
          </section>
        ) : (
          <div className="py-10 text-center space-y-2">
            <Clock className="mx-auto h-5 w-5 text-[#646A78]" aria-hidden="true" />
            <p className="text-sm font-medium text-[#D1D5DB]">No active task yet</p>
            <p className="text-xs leading-relaxed text-[#8E95A3]">
              Issue a high-level goal, voice command, or quick action to inspect live multi-agent
              planning, execution steps, and verified outcomes here.
            </p>
          </div>
        )}

        {recentTasks.length > 1 && (
          <section
            aria-label="Recent Completed Actions"
            className="border-t border-white/[0.08] pt-5"
          >
            <h3 className="mb-3 text-xs font-medium text-[#8E95A3]">Recent Tasks</h3>
            <ul className="space-y-1.5">
              {recentTasks.slice(0, 6).map((task) => {
                const isSelected = displayTask?.id === task.id;
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      onClick={() => onSelectTask(task)}
                      className={`w-full rounded-md px-3 py-2 text-left transition-colors ${
                        isSelected
                          ? 'bg-white/[0.08] text-white'
                          : 'text-[#B4BAC6] hover:bg-white/[0.04] hover:text-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium">{task.command}</span>
                        <span className="font-mono text-[11px] tabular-nums text-[#7C8290] shrink-0">
                          {formatTime(task.createdAt)}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#8E95A3]">
                        {task.status.replace(/_/g, ' ')} · {task.steps.length}{' '}
                        {task.steps.length === 1 ? 'step' : 'steps'}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}
