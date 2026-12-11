import { Download, Edit3, Plus, Trash2, Upload } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { AppSkill, SkillExecutionRecord } from '../shared/types';

interface SkillsViewProps {
  skills: AppSkill[];
  skillRuns: SkillExecutionRecord[];
  embedded?: boolean;
  onCreateSkill: (payload: {
    name: string;
    targetApp: string;
    driver: AppSkill['driver'];
    description: string;
    triggerExamples: string[];
  }) => Promise<void>;
  onUpdateSkill: (
    skillId: string,
    patch: Partial<{
      name: string;
      targetApp: string;
      driver: AppSkill['driver'];
      description: string;
      triggerExamples: string[];
      enabled: boolean;
    }>,
  ) => Promise<void>;
  onImportSkills: (skills: unknown[]) => Promise<void>;
  onDeleteSkill: (skillId: string) => Promise<void>;
  onRunExample: (command: string) => void;
}

export function SkillsView({
  skills,
  skillRuns,
  embedded = false,
  onCreateSkill,
  onUpdateSkill,
  onImportSkills,
  onDeleteSkill,
  onRunExample,
}: SkillsViewProps) {
  const [name, setName] = useState('');
  const [targetApp, setTargetApp] = useState('');
  const [driver, setDriver] = useState<AppSkill['driver']>('hybrid');
  const [description, setDescription] = useState('');
  const [example, setExample] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTrigger, setEditTrigger] = useState('');

  // Import/Export state
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim() || !targetApp.trim() || !description.trim() || !example.trim()) {
      setFormError('Fill in all fields to register a custom application skill.');
      return;
    }
    setSubmitting(true);
    try {
      await onCreateSkill({
        name: name.trim(),
        targetApp: targetApp.trim(),
        driver,
        description: description.trim(),
        triggerExamples: [example.trim()],
      });
      setName('');
      setTargetApp('');
      setDescription('');
      setExample('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save custom skill.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleExportSkills() {
    const exportPayload = {
      skills: skills.map((s) => ({
        name: s.name,
        targetApp: s.targetApp,
        driver: s.driver,
        description: s.description,
        triggerExamples: s.triggerExamples,
        steps: s.steps,
      })),
    };
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'babymonster-skills.json';
    a.click();
    URL.revokeObjectURL(url);
    setImportStatus(`Exported ${skills.length} skill(s) to babymonster-skills.json.`);
  }

  async function handleImportSubmit(e: FormEvent) {
    e.preventDefault();
    setImportStatus(null);
    try {
      const parsed = JSON.parse(importJson) as { skills?: unknown[] } | unknown[];
      const list = Array.isArray(parsed) ? parsed : parsed.skills;
      if (!Array.isArray(list) || list.length === 0) {
        setImportStatus('JSON must contain a non-empty "skills" array.');
        return;
      }
      await onImportSkills(list);
      setImportJson('');
      setShowImport(false);
      setImportStatus(`Imported ${list.length} validated skill(s) into SQLite.`);
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : 'Invalid JSON format.');
    }
  }

  async function handleSaveEdit(skillId: string) {
    await onUpdateSkill(skillId, {
      name: editName.trim(),
      description: editDescription.trim(),
      triggerExamples: editTrigger.trim() ? [editTrigger.trim()] : undefined,
    });
    setEditingId(null);
  }

  return (
    <div className={embedded ? 'space-y-6' : 'mx-auto w-full max-w-[1200px] px-6 py-8 space-y-8'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!embedded ? (
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
              Reusable Application Skills
            </h1>
            <p className="mt-1 text-sm text-[#9CA3AF]">
              Create, edit, toggle, import, export, and audit multi-step automation skills.
            </p>
          </div>
        ) : (
          <p className="text-xs text-[#9CA3AF]">
            Reusable multi-step workflows stored in SQLite and injected into Master Agent planning.
          </p>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportSkills}
            data-testid="export-skills-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#E4E7EC] hover:bg-white/[0.09] hover:text-white"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => setShowImport((v) => !v)}
            data-testid="toggle-import-skills-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#E4E7EC] hover:bg-white/[0.09] hover:text-white"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import JSON
          </button>
        </div>
      </div>

      {importStatus && (
        <p role="status" className="text-xs text-[#4ADE80]">
          {importStatus}
        </p>
      )}

      {showImport && (
        <form
          onSubmit={handleImportSubmit}
          className="rounded-lg border border-white/[0.1] bg-[#0E0F12]/90 p-5 space-y-3"
        >
          <label htmlFor="import-skills-json" className="block text-xs font-medium text-white">
            Paste Validated Skills JSON
          </label>
          <textarea
            id="import-skills-json"
            rows={5}
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder='{"skills":[{"name":"Daily Research","targetApp":"Research Agent","driver":"filesystem","description":"Research AI updates","triggerExamples":["Run daily AI research"]}]}'
            className="w-full rounded-md border border-white/10 bg-[#08090C] p-3 font-mono text-xs text-white placeholder-[#646A78]"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="rounded-md bg-white px-3.5 py-1.5 text-xs font-semibold text-[#060608] hover:bg-neutral-200"
            >
              Validate &amp; Import
            </button>
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="text-xs text-[#8E95A3] hover:text-white"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <section
        aria-label="Create Custom Application Skill"
        className="rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-6"
      >
        <h2 className="font-display text-base font-semibold text-white">
          Register Custom Application Skill
        </h2>
        <form onSubmit={handleSubmit} className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="skill-name" className="block text-xs font-medium text-[#B4BAC6]">
              Skill Name
            </label>
            <input
              id="skill-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Morning Dev Setup"
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="skill-app" className="block text-xs font-medium text-[#B4BAC6]">
                Target Application
              </label>
              <input
                id="skill-app"
                type="text"
                value={targetApp}
                onChange={(e) => setTargetApp(e.target.value)}
                placeholder="e.g. Visual Studio Code"
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
              />
            </div>

            <div>
              <label htmlFor="skill-driver" className="block text-xs font-medium text-[#B4BAC6]">
                Automation Driver
              </label>
              <select
                id="skill-driver"
                value={driver}
                onChange={(e) => setDriver(e.target.value as AppSkill['driver'])}
                className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white"
              >
                <option value="hybrid">Hybrid (UIA + Files)</option>
                <option value="uia">Windows UI Automation</option>
                <option value="playwright">Playwright Browser</option>
                <option value="filesystem">Workspace Filesystem</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="skill-desc" className="block text-xs font-medium text-[#B4BAC6]">
              Workflow Description
            </label>
            <input
              id="skill-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the steps BABYMONSTER should coordinate."
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
            />
          </div>

          <div>
            <label htmlFor="skill-trigger" className="block text-xs font-medium text-[#B4BAC6]">
              Example Voice / Text Trigger
            </label>
            <input
              id="skill-trigger"
              type="text"
              value={example}
              onChange={(e) => setExample(e.target.value)}
              placeholder="e.g. Start my morning coding workspace"
              className="mt-1.5 w-full rounded-md border border-white/10 bg-[#08090C] px-3 py-2 text-sm text-white placeholder-[#646A78]"
            />
          </div>

          {formError && (
            <p role="alert" className="md:col-span-2 text-xs text-red-300">
              {formError}
            </p>
          )}

          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#060608] transition-colors hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Save Custom Skill
            </button>
          </div>
        </form>
      </section>

      <section aria-label="Registered Application Skills" className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {skills.map((skill) => {
          const isEditing = editingId === skill.id;
          return (
            <article
              key={skill.id}
              className={`flex flex-col justify-between rounded-lg border border-white/[0.08] bg-[#0E0F12]/80 p-5 space-y-4 ${
                !skill.enabled ? 'opacity-65' : ''
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full rounded border border-white/15 bg-[#08090C] px-2.5 py-1 text-sm font-semibold text-white"
                      />
                    ) : (
                      <h3 className="font-display text-base font-semibold text-white">{skill.name}</h3>
                    )}
                    <div className="mt-0.5 text-xs text-[#8E95A3]">
                      {skill.targetApp}
                      <span className="mx-1.5 text-[#525866]" aria-hidden="true">·</span>
                      {skill.driver}
                      <span className="mx-1.5 text-[#525866]" aria-hidden="true">·</span>
                      {skill.builtIn ? 'Built-in' : 'Custom'}
                      <span className="mx-1.5 text-[#525866]" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{skill.executionCount ?? 0} runs</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={skill.enabled}
                      aria-label={`Enable or disable skill ${skill.name}`}
                      onClick={() => void onUpdateSkill(skill.id, { enabled: !skill.enabled })}
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                        skill.enabled ? 'bg-white' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full transition-transform ${
                          skill.enabled ? 'translate-x-4 bg-[#060608]' : 'translate-x-0 bg-[#9CA3AF]'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingId(null);
                        } else {
                          setEditingId(skill.id);
                          setEditName(skill.name);
                          setEditDescription(skill.description);
                          setEditTrigger(skill.triggerExamples[0] ?? '');
                        }
                      }}
                      aria-label={`Edit skill ${skill.name}`}
                      className="rounded-md p-1.5 text-[#8E95A3] transition-colors hover:bg-white/[0.06] hover:text-white"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>

                    {!skill.builtIn && (
                      <button
                        type="button"
                        onClick={() => void onDeleteSkill(skill.id)}
                        aria-label={`Delete skill ${skill.name}`}
                        className="rounded-md p-1.5 text-[#8E95A3] transition-colors hover:bg-white/[0.06] hover:text-red-300"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      className="w-full rounded border border-white/15 bg-[#08090C] px-2.5 py-1.5 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={editTrigger}
                      onChange={(e) => setEditTrigger(e.target.value)}
                      className="w-full rounded border border-white/15 bg-[#08090C] px-2.5 py-1.5 text-xs text-white"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit(skill.id)}
                        className="rounded bg-white px-3 py-1 text-xs font-semibold text-[#060608]"
                      >
                        Save Changes
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="text-xs text-[#8E95A3] hover:text-white"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-[#B4BAC6]">{skill.description}</p>
                )}

                <div className="pt-1 text-xs text-[#8E95A3]">
                  {skill.steps.map((st, idx) => (
                    <div key={`${skill.id}-step-${idx}`} className="py-0.5">
                      <span className="mr-1.5 font-mono text-[11px] tabular-nums text-[#646A78]">
                        {idx + 1}.
                      </span>
                      <span className="font-mono text-[11px] text-[#C6CBD4]">{st.tool}</span>
                      <span className="mx-1.5 text-[#525866]">—</span>
                      <span>{st.description}</span>
                    </div>
                  ))}
                </div>
              </div>

              {skill.triggerExamples[0] && (
                <div className="border-t border-white/[0.06] pt-3 flex items-center justify-between gap-3">
                  <span className="truncate text-xs text-[#9CA3AF]">
                    &ldquo;{skill.triggerExamples[0]}&rdquo;
                  </span>
                  <button
                    type="button"
                    disabled={!skill.enabled}
                    onClick={() => onRunExample(skill.triggerExamples[0])}
                    className="text-xs font-medium text-white underline-offset-4 hover:underline disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    Run in Operator
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </section>

      {skillRuns.length > 0 && (
        <section aria-label="Skill Execution History" className="space-y-3">
          <h2 className="font-display text-base font-semibold text-white">
            Skill Execution History
          </h2>
          <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0E0F12]/80">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[#8E95A3]">
                  <th className="px-4 py-3 font-medium">Skill</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Summary</th>
                  <th className="px-4 py-3 font-medium text-right">Executed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {skillRuns.map((run) => (
                  <tr key={run.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-medium text-white">{run.skillName}</td>
                    <td className="px-4 py-3 font-mono text-[#D1D5DB]">{run.status}</td>
                    <td className="px-4 py-3 text-[#9CA3AF] max-w-[360px] truncate">{run.summary}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#7C8290]">
                      {new Date(run.executedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
