import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clipboardAnalyzeSchema,
  createScheduledTaskSchema,
  importSkillsSchema,
  validateToolCall,
} from './toolSchemas';

test('validateToolCall accepts valid structured desktop commands', () => {
  const launch = validateToolCall('launch_application', { appName: 'Google Chrome' });
  assert.equal(launch.valid, true);

  const shortcut = validateToolCall('press_shortcut', { keys: 'Ctrl+Shift+S' });
  assert.equal(shortcut.valid, true);

  const nav = validateToolCall('browser_navigate', {
    browser: 'chrome',
    url: 'https://docs.python.org/3/',
  });
  assert.equal(nav.valid, true);
});

test('validateToolCall rejects unknown tools, shell metacharacters, and unsafe URLs', () => {
  const unknown = validateToolCall('exec_shell', { cmd: 'whoami' });
  assert.equal(unknown.valid, false);

  const injection = validateToolCall('launch_application', { appName: 'notepad.exe; calc.exe' });
  assert.equal(injection.valid, false);

  const badUrl = validateToolCall('browser_navigate', {
    browser: 'chrome',
    url: 'javascript:alert(1)',
  });
  assert.equal(badUrl.valid, false);

  const badShortcut = validateToolCall('press_shortcut', { keys: 'Ctrl+$(whoami)' });
  assert.equal(badShortcut.valid, false);
});

test('validateToolCall validates Windows 11 system controls, bounds, and third-party app interactions', () => {
  assert.equal(validateToolCall('control_wifi', { action: 'enable' }).valid, true);
  assert.equal(validateToolCall('control_display', { action: 'set_brightness', percent: 70 }).valid, true);
  assert.equal(validateToolCall('control_audio', { action: 'set_volume', percent: 30 }).valid, true);
  assert.equal(validateToolCall('open_windows_settings', { page: 'windows_update' }).valid, true);
  assert.equal(
    validateToolCall('interact_with_app', {
      appName: 'ChatGPT',
      action: 'ask_prompt',
      promptOrText: 'Explain Python loops',
    }).valid,
    true,
  );

  // Reject out-of-range percentage, disallowed settings pages, shell injection, and critical processes
  assert.equal(validateToolCall('control_display', { action: 'set_brightness', percent: 150 }).valid, false);
  assert.equal(validateToolCall('control_audio', { action: 'set_volume', percent: -10 }).valid, false);
  assert.equal(validateToolCall('open_windows_settings', { page: 'defender_disable' }).valid, false);
  assert.equal(
    validateToolCall('control_wifi', { action: 'connect_saved', networkName: 'Home; rm -rf /' }).valid,
    false,
  );
  assert.equal(validateToolCall('close_application', { appName: 'lsass.exe' }).valid, false);
});

test('validateToolCall accepts Module 1-14 agentic tools and rejects invalid runner or memory categories', () => {
  assert.equal(
    validateToolCall('run_web_research', {
      topic: 'Android development technologies 2026',
      format: 'comparison',
      saveToFile: 'Reports/android-comparison.md',
    }).valid,
    true,
  );
  assert.equal(
    validateToolCall('modify_file_with_backup', {
      filePath: 'SampleApp/index.ts',
      content: 'export const ok = true;\n',
      reason: 'Fix return type',
    }).valid,
    true,
  );
  assert.equal(
    validateToolCall('run_project_tests', { projectPath: 'SampleApp', runner: 'auto' }).valid,
    true,
  );
  assert.equal(
    validateToolCall('run_project_tests', { projectPath: 'SampleApp', runner: 'bash -c rm' }).valid,
    false,
  );
  assert.equal(
    validateToolCall('observe_screen', { captureVisionFallback: true, question: 'Find Save button' }).valid,
    true,
  );
  assert.equal(
    validateToolCall('schedule_task', {
      title: 'Morning Standup',
      command: 'Open my workspace notes',
      taskType: 'workflow',
      frequency: 'weekdays',
      scheduleLabel: 'Weekdays at 09:00',
    }).valid,
    true,
  );
  assert.equal(
    validateToolCall('save_memory', {
      key: 'editor_theme',
      value: 'Dark Monochrome',
      category: 'user_preference',
      pinned: true,
    }).valid,
    true,
  );
  assert.equal(
    validateToolCall('save_memory', {
      key: 'bad_cat',
      value: 'value',
      category: 'not_a_real_category',
    }).valid,
    false,
  );
  assert.equal(
    validateToolCall('analyze_clipboard', { instruction: 'Explain this code', content: 'const x = 1;' }).valid,
    true,
  );

  // API schemas
  assert.equal(
    createScheduledTaskSchema.safeParse({
      title: 'Daily Digest',
      command: 'Check system diagnostics',
      taskType: 'workflow',
      frequency: 'daily',
      scheduleLabel: 'Every day at 08:30',
    }).success,
    true,
  );
  assert.equal(
    createScheduledTaskSchema.safeParse({
      title: 'Bad Frequency',
      command: 'Check diagnostics',
      frequency: 'every_second',
      scheduleLabel: 'Every second',
    }).success,
    false,
  );
  assert.equal(
    importSkillsSchema.safeParse({
      skills: [
        {
          name: 'Imported Skill',
          targetApp: 'VS Code',
          driver: 'hybrid',
          description: 'Opens project and runs tests.',
          triggerExamples: ['Run project check'],
        },
      ],
    }).success,
    true,
  );
  assert.equal(
    clipboardAnalyzeSchema.safeParse({ text: 'Some copied article text.', instruction: 'Summarize this text.' }).success,
    true,
  );
  assert.equal(
    clipboardAnalyzeSchema.safeParse({
      imageBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      instruction: 'Describe this screenshot.',
    }).success,
    true,
  );
  assert.equal(clipboardAnalyzeSchema.safeParse({ instruction: 'Empty payload' }).success, false);
  assert.equal(
    validateToolCall('summarize_document', { filePath: 'Research/ai-brief.pdf', focus: 'key takeaways' }).valid,
    true,
  );
  assert.equal(validateToolCall('summarize_document', { filePath: '' }).valid, false);
});



