import {
  Clipboard,
  Code2,
  FileText,
  Folder,
  Image as ImageIcon,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from 'react';
import type {
  AgentTask,
  ClipboardItemRecord,
  DiscoveredProject,
  FileBackupRecord,
  MemoryPreference,
  PermissionSettings,
  WorkspaceFileEntry,
} from '../shared/types';
import { babymonsterClient, type ProjectTestRunClientResult } from '../services/apiClient';

interface MemoryViewProps {
  sqlitePath: string;
  workspaceRoot: string;
  preferences: MemoryPreference[];
  workspaceFiles: WorkspaceFileEntry[];
  discoveredProjects: DiscoveredProject[];
  fileBackups: FileBackupRecord[];
  clipboardHistory: ClipboardItemRecord[];
  permissions: PermissionSettings;
  recentTasks: AgentTask[];
  onUpsertPreference: (payload: {
    key: string;
    value: string;
    category: MemoryPreference['category'];
    expiresAt?: string | null;
    pinned?: boolean;
  }) => Promise<void>;
  onDeletePreference: (prefId: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onRunProjectTests: (projectPath: string) => Promise<ProjectTestRunClientResult>;
  onRestoreBackup: (backupId: string) => Promise<string>;
  onAnalyzeClipboard: (payload: {
    text?: string;
    imageBase64?: string;
    instruction?: string;
  }) => Promise<{
    analysis: string;
    classification: { contentType: string; detectedLanguage: string | null; containsSecret: boolean };
  }>;
  onClearClipboard: () => Promise<void>;
  onUpdatePermissions: (patch: Partial<PermissionSettings>) => Promise<void>;
}

type MemoryTab = 'preferences' | 'coding' | 'clipboard' | 'history';

const MEMORY_CATEGORY_OPTIONS: Array<{ value: MemoryPreference['category']; label: string }> = [
  { value: 'user_preference', label: 'User Preference' },
  { value: 'personal_workflow', label: 'Personal Workflow' },
  { value: 'active_project', label: 'Active Project' },
  { value: 'frequent_app', label: 'Frequent App' },
  { value: 'frequent_folder', label: 'Frequent Folder' },
  { value: 'previous_task', label: 'Previous Task' },
  { value: 'custom_instruction', label: 'Custom Instruction' },
  { value: 'reusable_skill', label: 'Reusable Skill' },
];

export function MemoryView({
  sqlitePath,
  workspaceRoot,
  preferences,
  workspaceFiles,
  discoveredProjects,
  fileBackups,
  clipboardHistory,
  permissions,
  recentTasks,
  onUpsertPreference,
  onDeletePreference,
  onClearHistory,
  onRunProjectTests,
  onRestoreBackup,
  onAnalyzeClipboard,
  onClearClipboard,
  onUpdatePermissions,
}: MemoryViewProps) {
  const [tab, setTab] = useState<MemoryTab>('preferences');

  // Long-Term Memory state
  const [prefKey, setPrefKey] = useState('');
  const [prefValue, setPrefValue] = useState('');
  const [prefCategory, setPrefCategory] = useState<MemoryPreference['category']>('user_preference');
  const [prefPinned, setPrefPinned] = useState(false);
  const [prefTtlDays, setPrefTtlDays] = useState<string>('');
  const [prefError, setPrefError] = useState<string | null>(null);
  const [memSearch, setMemSearch] = useState('');
  const [memCatFilter, setMemCatFilter] = useState<string>('all');

  // Coding Projects & File Inspector state
  const [selectedFile, setSelectedFile] = useState<{ relativePath: string; content: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [testingProject, setTestingProject] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ project: string; result: ProjectTestRunClientResult } | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);

  // Clipboard Intelligence state
  const [clipText, setClipText] = useState('');
  const [clipImageDataUrl, setClipImageDataUrl] = useState<string | null>(null);
  const [clipImageName, setClipImageName] = useState<string | null>(null);
  const [clipInstruction, setClipInstruction] = useState('Explain and summarize this clipboard content.');
  const [clipAnalyzing, setClipAnalyzing] = useState(false);
  const [clipAnalysis, setClipAnalysis] = useState<{
    text: string;
    contentType: string;
    detectedLanguage: string | null;
    containsSecret: boolean;
  } | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);

  // Automation History filter
  const [historyFilter, setHistoryFilter] = useState<'all' | 'completed' | 'partial_host_required' | 'failed' | 'stopped'>('all');

  const filteredMemories = useMemo(() => {
    const q = memSearch.trim().toLowerCase();
    return preferences.filter((pref) => {
      if (memCatFilter !== 'all' && pref.category !== memCatFilter) return false;
      if (!q) return true;
      return (
        pref.key.toLowerCase().includes(q) ||
        pref.value.toLowerCase().includes(q) ||
        pref.category.toLowerCase().includes(q)
      );
    });
  }, [preferences, memSearch, memCatFilter]);

  const filteredHistory = useMemo(() => {
    if (historyFilter === 'all') return recentTasks;
    return recentTasks.filter((t) => t.status === historyFilter);
  }, [recentTasks, historyFilter]);

  async function handleSavePref(e: FormEvent) {
    e.preventDefault();
    setPrefError(null);
    if (!prefKey.trim() || !prefValue.trim()) {
      setPrefError('Both key and value are required.');
      return;
    }
    const days = Number(prefTtlDays);
    const expiresAt =
      prefTtlDays.trim() && Number.isFinite(days) && days > 0
        ? new Date(Date.now() + days * 86_400_000).toISOString()
        : null;
    try {
      await onUpsertPreference({
        key: prefKey.trim(),
        value: prefValue.trim(),
        category: prefCategory,
        expiresAt,
        pinned: prefPinned,
      });
      setPrefKey('');
      setPrefValue('');
      setPrefTtlDays('');
      setPrefPinned(false);
    } catch (err) {
      setPrefError(err instanceof Error ? err.message : 'Unable to save preference.');
    }
  }

  async function handlePreviewFile(relativePath: string) {
    setFileError(null);
    try {
      const data = await babymonsterClient.readWorkspaceFile(relativePath);
      setSelectedFile(data);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not read file.');
    }
  }

  async function handleRunTests(projectPath: string) {
    setTestingProject(projectPath);
    try {
      const res = await onRunProjectTests(projectPath);
      setTestResult({ project: projectPath, result: res });
    } catch (err) {
      setTestResult({
        project: projectPath,
        result: {
          success: false,
          verified: false,
          runner: 'error',
          exitCode: 1,
          durationMs: 0,
          stdout: '',
          stderr: err instanceof Error ? err.message : 'Test run failed.',
          message: err instanceof Error ? err.message : 'Test run failed.',
        },
      });
    } finally {
      setTestingProject(null);
    }
  }

  async function handleRestore(backupId: string) {
    setBackupStatus(null);
    try {
      const msg = await onRestoreBackup(backupId);
      setBackupStatus(msg);
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'Backup restore failed.');
    }
  }

  function loadClipboardImageFile(file: File): void {
    if (!file.type.startsWith('image/')) {
      setClipError('Only PNG, JPEG, or WebP images are supported.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setClipError('Image exceeds 3 MB limit for clipboard analysis.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setClipImageDataUrl(reader.result);
        setClipImageName(file.name || 'pasted-image.png');
        setClipError(null);
      }
    };
    reader.readAsDataURL(file);
  }

  function handleClipboardFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) loadClipboardImageFile(file);
    e.target.value = '';
  }

  function handleClipboardPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          loadClipboardImageFile(file);
          return;
        }
      }
    }
  }

  async function handleAnalyzeClipboardSubmit(e: FormEvent) {
    e.preventDefault();
    setClipError(null);
    if (!clipText.trim() && !clipImageDataUrl) {
      setClipError('Paste text, code, a URL, or attach/paste an image to analyze.');
      return;
    }
    setClipAnalyzing(true);
    try {
      const res = await onAnalyzeClipboard({
        text: clipText.trim() || undefined,
        imageBase64: clipImageDataUrl ?? undefined,
        instruction: clipInstruction.trim() || undefined,
      });
      setClipAnalysis({
        text: res.analysis,
        contentType: res.classification.contentType,
        detectedLanguage: res.classification.detectedLanguage,
        containsSecret: res.classification.containsSecret,
      });
    } catch (err) {
      setClipError(err instanceof Error ? err.message : 'Clipboard analysis failed.');
    } finally {
      setClipAnalyzing(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 py-8 space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
            Long-Term Memory, Coding Projects &amp; Workspace
          </h1>
          <p className="mt-1 text-sm text-[#9CA3AF]">
            Inspect contextual SQLite memory, coding projects with automatic backups &amp; safe test
            execution, privacy-first clipboard intelligence, and automation history.
          </p>
        </div>
        <div className="font-mono text-xs text-[#7C8290]">
          DB: {sqlitePath.split(/[/\\]/).slice(-2).join('/')}
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Memory sections"
        className="flex flex-wrap items-center gap-1 border-b border-white/[0.08] pb-3"
      >
        {(
          [
            ['preferences', `Long-Term Memory (${preferences.length})`],
            ['coding', `Coding Projects & Files (${discoveredProjects.length})`],
            ['clipboard', `Clipboard (${clipboardHistory.length})`],
            ['history', `Automation History (${recentTasks.length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-testid={`memory-tab-${id}`}
            onClick={() => setTab(id)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              tab === id
                ? 'bg-white text-[#060608]'
                : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Long-Term Memory (All 8 Categories + Search + TTL) */}
      {tab === 'preferences' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSavePref}
            className="grid grid-cols-1 gap-4 rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 md:grid-cols-6"
          >
            <div className="md:col-span-2">
              <label htmlFor="pref-key" className="block text-xs font-medium text-[#B4BAC6]">
                Memory Key
              </label>
              <input
                id="pref-key"
                type="text"
                value={prefKey}
                onChange={(e) => setPrefKey(e.target.value)}
                placeholder="e.g. active_android_project"
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="pref-value" className="block text-xs font-medium text-[#B4BAC6]">
                Stored Value (secrets blocked automatically)
              </label>
              <input
                id="pref-value"
                type="text"
                value={prefValue}
                onChange={(e) => setPrefValue(e.target.value)}
                placeholder="e.g. Kotlin + Jetpack Compose in workspace/AndroidApp"
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
              />
            </div>

            <div>
              <label htmlFor="pref-cat" className="block text-xs font-medium text-[#B4BAC6]">
                Category
              </label>
              <select
                id="pref-cat"
                value={prefCategory}
                onChange={(e) => setPrefCategory(e.target.value as MemoryPreference['category'])}
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
              >
                {MEMORY_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pref-ttl" className="block text-xs font-medium text-[#B4BAC6]">
                Expire (days, opt.)
              </label>
              <input
                id="pref-ttl"
                type="number"
                min={1}
                max={3650}
                value={prefTtlDays}
                onChange={(e) => setPrefTtlDays(e.target.value)}
                placeholder="Never"
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
              />
            </div>

            {prefError && (
              <p role="alert" className="md:col-span-6 text-xs text-red-300">
                {prefError}
              </p>
            )}

            <div className="md:col-span-6 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-[#9CA3AF]">
                <input
                  type="checkbox"
                  checked={prefPinned}
                  onChange={(e) => setPrefPinned(e.target.checked)}
                  className="accent-white"
                />
                Pin memory for priority recall before planning tasks
              </label>
              <button
                type="submit"
                data-testid="save-memory-btn"
                className="inline-flex items-center gap-1.5 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Save Memory Entry
              </button>
            </div>
          </form>

          {/* Search & Category Filter */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:w-80">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7C8290]"
                aria-hidden="true"
              />
              <label htmlFor="memory-search" className="sr-only">
                Search long-term memory
              </label>
              <input
                id="memory-search"
                type="search"
                value={memSearch}
                onChange={(e) => setMemSearch(e.target.value)}
                placeholder="Search memory keys, values, categories..."
                className="w-full rounded-lg border border-white/[0.1] bg-[#0E0F13] py-2 pl-9 pr-3 text-xs text-white placeholder-[#7C8290]"
              />
            </div>

            <select
              aria-label="Filter memory by category"
              value={memCatFilter}
              onChange={(e) => setMemCatFilter(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#0E0F13] px-3 py-2 text-xs text-white"
            >
              <option value="all">All Categories</option>
              {MEMORY_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs font-medium text-[#8E95A3]">
                  <th className="px-4 py-3">Key</th>
                  <th className="px-4 py-3">Value</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Retention</th>
                  <th className="px-4 py-3 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredMemories.map((pref) => (
                  <tr key={pref.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono text-xs text-white">
                      {pref.key}
                      {pref.pinned && (
                        <span className="ml-2 text-[10px] text-[#4ADE80]">pinned</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#D1D5DB]">{pref.value}</td>
                    <td className="px-4 py-3 text-xs text-[#8E95A3]">
                      {pref.category.replace(/_/g, ' ')}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#7C8290]">
                      {pref.expiresAt
                        ? `Expires ${new Date(pref.expiresAt).toLocaleDateString()}`
                        : 'Persistent'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void onDeletePreference(pref.id)}
                        aria-label={`Delete preference ${pref.key}`}
                        className="rounded-md p-1.5 text-[#8E95A3] transition-colors hover:bg-white/[0.06] hover:text-red-300"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredMemories.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-xs text-[#8E95A3]">
                      No long-term memories match your search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Autonomous Coding Projects, Safe Test Runner, Backups & File Inspector */}
      {tab === 'coding' && (
        <div className="space-y-6">
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-[#8E95A3]" aria-hidden="true" />
                <h2 className="font-display text-base font-semibold text-white">
                  Discovered Coding Projects
                </h2>
              </div>
              <span className="font-mono text-xs text-[#7C8290]">
                {discoveredProjects.length} project(s)
              </span>
            </div>

            {discoveredProjects.length === 0 ? (
              <div className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6 text-xs text-[#8E95A3]">
                No coding projects detected in the workspace yet. Ask BABYMONSTER in Operator to
                create a Python, JS/TS, React, Java, Kotlin, or C++ project.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {discoveredProjects.map((proj) => (
                  <article
                    key={proj.relativePath}
                    data-testid={`project-card-${proj.name}`}
                    className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-display text-base font-semibold text-white">
                          {proj.name}
                        </h3>
                        <div className="mt-0.5 font-mono text-xs text-[#8E95A3]">
                          {proj.relativePath} · {proj.fileCount} files
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={testingProject === proj.relativePath}
                        onClick={() => void handleRunTests(proj.relativePath)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white hover:bg-white hover:text-[#060608] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3 w-3" aria-hidden="true" />
                        {testingProject === proj.relativePath ? 'Running...' : 'Run Tests'}
                      </button>
                    </div>

                    <div className="text-xs text-[#B4BAC6]">
                      Languages: <span className="text-white">{proj.languages.join(', ')}</span>
                    </div>
                    <div className="font-mono text-[11px] text-[#8E95A3]">
                      Runner: {proj.detectedTestRunner ?? 'Syntax check / auto-detect'}
                    </div>
                  </article>
                ))}
              </div>
            )}

            {testResult && (
              <div
                data-testid="coding-test-output"
                className="rounded-lg border border-white/15 bg-[#08090C] p-4 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-white">
                    Test Result: {testResult.project} ({testResult.result.runner})
                  </span>
                  <span
                    className={`font-mono ${testResult.result.verified ? 'text-[#4ADE80]' : 'text-[#F87171]'}`}
                  >
                    {testResult.result.verified ? 'PASS' : `FAIL (exit ${testResult.result.exitCode})`}
                  </span>
                </div>
                <p className="text-[#B4BAC6]">{testResult.result.message}</p>
                {(testResult.result.stdout || testResult.result.stderr) && (
                  <pre className="max-h-48 overflow-auto rounded border border-white/[0.06] bg-black/70 p-3 font-mono text-[11px] text-[#D1D5DB]">
                    {testResult.result.stdout || testResult.result.stderr}
                  </pre>
                )}
              </div>
            )}
          </section>

          {/* Automatic Pre-Edit Backups */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Automatic File Backups (.babymonster_backups)
              </h2>
              <span className="font-mono text-xs text-[#7C8290]">{fileBackups.length} backup(s)</span>
            </div>
            {backupStatus && (
              <p role="status" className="text-xs text-[#4ADE80]">
                {backupStatus}
              </p>
            )}
            <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#8E95A3]">
                    <th className="px-4 py-3 font-medium">Original File</th>
                    <th className="px-4 py-3 font-medium">Created</th>
                    <th className="px-4 py-3 font-medium text-right">Size</th>
                    <th className="px-4 py-3 font-medium text-right">Restore</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {fileBackups.slice(0, 12).map((bak) => (
                    <tr key={bak.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-white">{bak.originalPath}</td>
                      <td className="px-4 py-3 font-mono text-[#8E95A3]">
                        {new Date(bak.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#8E95A3]">
                        {bak.sizeBytes} B
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void handleRestore(bak.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-white underline-offset-4 hover:underline"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          Restore
                        </button>
                      </td>
                    </tr>
                  ))}
                  {fileBackups.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-[#8E95A3]">
                        Backups are created automatically whenever the Coding Agent modifies an
                        existing workspace file.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Existing Approved Workspace Files & Inspector */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Approved Workspace Files</h2>
                <span className="font-mono text-[11px] text-[#7C8290]">
                  {workspaceRoot.split(/[/\\]/).slice(-2).join('/')}
                </span>
              </div>

              {workspaceFiles.length === 0 ? (
                <p className="py-6 text-xs text-[#8E95A3]">Workspace is currently empty.</p>
              ) : (
                <ul className="divide-y divide-white/[0.06]">
                  {workspaceFiles.map((entry) => (
                    <li
                      key={entry.relativePath}
                      className="py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {entry.type === 'directory' ? (
                          <Folder className="h-4 w-4 shrink-0 text-[#9CA3AF]" aria-hidden="true" />
                        ) : (
                          <FileText className="h-4 w-4 shrink-0 text-[#D1D5DB]" aria-hidden="true" />
                        )}
                        <span className="truncate font-mono text-xs text-[#E4E7EC]">
                          {entry.relativePath}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {entry.type === 'file' && (
                          <>
                            <span className="font-mono text-[11px] tabular-nums text-[#7C8290]">
                              {entry.sizeBytes} B
                            </span>
                            <button
                              type="button"
                              onClick={() => void handlePreviewFile(entry.relativePath)}
                              className="text-xs font-medium text-white underline-offset-4 hover:underline"
                            >
                              Inspect
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">
                {selectedFile ? selectedFile.relativePath : 'File Inspector'}
              </h2>
              {fileError && <p className="text-xs text-red-300">{fileError}</p>}
              {selectedFile ? (
                <pre className="max-h-[420px] overflow-auto rounded-md border border-white/[0.07] bg-black/60 p-4 font-mono text-xs leading-relaxed text-[#E4E7EC]">
                  {selectedFile.content}
                </pre>
              ) : (
                <p className="py-6 text-xs text-[#8E95A3]">
                  Select any workspace file on the left to inspect its verified contents on disk.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Universal Clipboard Intelligence (Privacy-First Opt-In) */}
      {tab === 'clipboard' && (
        <div className="space-y-6">
          <div className="flex flex-col gap-3 rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <Clipboard className="mt-0.5 h-5 w-5 text-white shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Opt-In Clipboard History (Privacy-First)
                </h2>
                <p className="mt-0.5 text-xs text-[#9CA3AF]">
                  Disabled by default. Even when enabled, passwords, API keys, and tokens are
                  automatically detected and never stored.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(permissions.clipboardHistoryEnabled)}
              aria-label="Toggle opt-in clipboard history"
              data-testid="toggle-clipboard-history"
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

          <form
            onSubmit={handleAnalyzeClipboardSubmit}
            className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="clipboard-input" className="block text-xs font-medium text-[#B4BAC6]">
                  Paste Copied Text, Code, URL, or Screenshot Image
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#D1D5DB] hover:text-white">
                  <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Attach Image</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    data-testid="clipboard-image-input"
                    onChange={handleClipboardFileChange}
                    className="sr-only"
                  />
                </label>
              </div>
              <textarea
                id="clipboard-input"
                rows={4}
                value={clipText}
                onChange={(e) => setClipText(e.target.value)}
                onPaste={handleClipboardPaste}
                placeholder="Paste copied code, error stack trace, article text, URL, or Ctrl+V an image screenshot..."
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] p-3 font-mono text-xs text-white placeholder-[#646A78]"
              />
              {clipImageDataUrl && (
                <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-white/10 bg-[#08090C] px-3 py-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={clipImageDataUrl}
                      alt="Attached clipboard preview"
                      className="h-9 w-12 rounded object-cover border border-white/10 shrink-0"
                    />
                    <span className="truncate font-mono text-xs text-[#D1D5DB]">
                      {clipImageName ?? 'clipboard-image.png'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setClipImageDataUrl(null);
                      setClipImageName(null);
                    }}
                    aria-label="Remove attached clipboard image"
                    className="rounded p-1 text-[#8E95A3] hover:bg-white/[0.06] hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label
                  htmlFor="clipboard-instruction"
                  className="block text-xs font-medium text-[#B4BAC6]"
                >
                  Instruction
                </label>
                <input
                  id="clipboard-instruction"
                  type="text"
                  value={clipInstruction}
                  onChange={(e) => setClipInstruction(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={clipAnalyzing}
                data-testid="analyze-clipboard-btn"
                className="inline-flex items-center gap-1.5 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                {clipAnalyzing ? 'Analyzing...' : 'Analyze Clipboard'}
              </button>
            </div>

            {clipError && (
              <p role="alert" className="text-xs text-red-300">
                {clipError}
              </p>
            )}
          </form>

          {clipAnalysis && (
            <section
              data-testid="clipboard-analysis-result"
              className="rounded-lg border border-white/15 bg-[#08090C] p-5 space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-white">Clipboard Intelligence Result</span>
                <span className="font-mono text-[#8E95A3]">
                  {clipAnalysis.contentType}
                  {clipAnalysis.detectedLanguage ? ` · ${clipAnalysis.detectedLanguage}` : ''}
                </span>
              </div>
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#D1D5DB]">
                {clipAnalysis.text}
              </p>
            </section>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Stored Clipboard History
              </h2>
              {clipboardHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => void onClearClipboard()}
                  className="text-xs text-[#9CA3AF] hover:text-white underline-offset-4 hover:underline"
                >
                  Clear Clipboard History
                </button>
              )}
            </div>
            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
              {clipboardHistory.map((item) => (
                <div key={item.id} className="p-4 space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono text-[#D1D5DB]">
                      {item.contentType}
                      {item.detectedLanguage ? ` · ${item.detectedLanguage}` : ''}
                    </span>
                    <span className="font-mono text-[11px] text-[#7C8290]">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-[#9CA3AF] truncate">{item.preview}</p>
                </div>
              ))}
              {clipboardHistory.length === 0 && (
                <p className="p-6 text-center text-xs text-[#8E95A3]">
                  {permissions.clipboardHistoryEnabled
                    ? 'No clipboard items recorded yet.'
                    : 'Opt-in clipboard history is currently off. Toggle above to store non-sensitive snippets.'}
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Tab 4: Automation History (Filterable) */}
      {tab === 'history' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['all', 'All'],
                  ['completed', 'Completed'],
                  ['partial_host_required', 'Host Pending'],
                  ['failed', 'Failed'],
                  ['stopped', 'Stopped'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setHistoryFilter(id)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                    historyFilter === id
                      ? 'bg-white text-[#060608]'
                      : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void onClearHistory()}
              disabled={recentTasks.length === 0}
              className="rounded-md border border-white/15 px-3.5 py-1.5 text-xs font-medium text-[#E4E7EC] transition-colors hover:bg-white/[0.06] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Clear Task History
            </button>
          </div>

          <div className="divide-y divide-white/[0.07] rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
            {filteredHistory.map((task) => (
              <div key={task.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-medium text-white">{task.command}</span>
                  <span className="font-mono text-xs tabular-nums text-[#7C8290] shrink-0">
                    {new Date(task.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="text-xs text-[#9CA3AF]">{task.summary}</p>
                <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#7C8290]">
                  <span>Source: {task.source}</span>
                  <span>·</span>
                  <span>Status: {task.status.replace(/_/g, ' ')}</span>
                  <span>·</span>
                  <span>{task.steps.length} steps</span>
                  {typeof task.totalDurationMs === 'number' && (
                    <>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {(task.totalDurationMs / 1000).toFixed(1)}s
                      </span>
                    </>
                  )}
                  {task.verificationReport && (
                    <>
                      <span>·</span>
                      <span className="font-mono text-[#D1D5DB]">
                        Verification: {task.verificationReport.verdict}
                      </span>
                    </>
                  )}
                </div>
              </div>
            ))}
            {filteredHistory.length === 0 && (
              <p className="p-8 text-center text-xs text-[#8E95A3]">
                No tasks match this filter.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
