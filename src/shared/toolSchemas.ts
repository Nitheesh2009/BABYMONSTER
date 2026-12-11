import { z } from 'zod';
import { isProtectedSystemProcess } from './policy';
import type { ToolName } from './types';

const SAFE_IDENTIFIER_REGEX = /^[a-zA-Z0-9 ._\-+()/:\\]+$/;
const SAFE_NETWORK_NAME_REGEX = /^[a-zA-Z0-9 ._\-+()&'!@#]+$/;

export const ALLOWED_SHORTCUT_KEYS = new Set([
  'ctrl',
  'alt',
  'shift',
  'win',
  'enter',
  'tab',
  'escape',
  'esc',
  'backspace',
  'delete',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
]);

export const shortcutSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (val) => {
      const parts = val
        .toLowerCase()
        .split('+')
        .map((p) => p.trim())
        .filter(Boolean);
      return parts.length >= 1 && parts.length <= 4 && parts.every((k) => ALLOWED_SHORTCUT_KEYS.has(k));
    },
    { message: 'Shortcut must use valid key names separated by +' },
  );

export const safeHttpUrlSchema = z
  .string()
  .url()
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use http or https protocol' },
  );

export const WINDOWS_SETTINGS_PAGES = [
  'main',
  'bluetooth',
  'bluetooth_add',
  'network',
  'wifi',
  'ethernet',
  'display',
  'sound',
  'battery',
  'power',
  'keyboard',
  'touchpad',
  'personalization',
  'apps',
  'accounts',
  'privacy',
  'windows_update',
  'storage',
  'accessibility',
  'time_language',
] as const;

export const MEMORY_CATEGORIES = [
  'preference',
  'app_path',
  'workflow_pattern',
  'user_preference',
  'personal_workflow',
  'active_project',
  'frequent_app',
  'frequent_folder',
  'previous_task',
  'custom_instruction',
  'reusable_skill',
] as const;

export const SCHEDULE_FREQUENCIES = ['once', 'daily', 'weekdays', 'weekly', 'hourly'] as const;

export const toolSchemas: Record<ToolName, z.ZodType<Record<string, unknown>>> = {
  launch_application: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX),
    arguments: z.array(z.string().max(260)).max(8).optional(),
  }),
  launch_applications: z.object({
    appNames: z.array(z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX)).max(25).optional(),
    category: z
      .enum(['AI Assistant', 'Browser', 'Communication', 'Development', 'Productivity', 'System', 'Media'])
      .optional(),
    group: z
      .enum([
        'development',
        'microsoft_office',
        'browsers',
        'communication',
        'media',
        'productivity',
        'ai_assistant',
        'recently_installed',
        'recently_launched',
        'running',
      ])
      .optional(),
    focusIfRunning: z.boolean().default(true).optional(),
  }),
  close_application: z.object({
    appName: z
      .string()
      .min(1)
      .max(120)
      .regex(SAFE_IDENTIFIER_REGEX)
      .refine((v) => !isProtectedSystemProcess(v), {
        message: 'Protected Windows system processes cannot be terminated.',
      }),
  }),
  switch_application: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX),
  }),
  manage_window: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX),
    action: z.enum(['minimize', 'maximize', 'restore', 'focus']),
  }),
  list_running_applications: z.object({}),
  refresh_installed_apps: z.object({}),
  search_installed_apps: z.object({
    query: z.string().max(120).optional(),
    category: z
      .enum(['AI Assistant', 'Browser', 'Communication', 'Development', 'Productivity', 'System', 'Media'])
      .optional(),
    recentlyInstalledOnly: z.boolean().optional(),
  }),
  type_text: z.object({
    text: z.string().min(1).max(8000),
    pressEnter: z.boolean().optional(),
  }),
  press_shortcut: z.object({
    keys: shortcutSchema,
  }),
  click_ui_element: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX).optional(),
    elementName: z.string().min(1).max(200),
    controlType: z
      .enum(['Button', 'MenuItem', 'Edit', 'CheckBox', 'ComboBox', 'TabItem', 'ListItem', 'Hyperlink', 'Any'])
      .default('Any'),
  }),
  read_ui_elements: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX).optional(),
    maxDepth: z.number().int().min(1).max(6).default(3),
  }),
  mouse_action: z.object({
    action: z.enum(['move', 'click', 'double_click', 'right_click', 'scroll']),
    x: z.number().int().min(0).max(7680).optional(),
    y: z.number().int().min(0).max(4320).optional(),
    deltaY: z.number().int().min(-2400).max(2400).optional(),
  }),
  browser_navigate: z.object({
    browser: z.enum(['chrome', 'opera', 'opera_gx', 'edge']).default('chrome'),
    url: safeHttpUrlSchema,
  }),
  browser_search: z.object({
    browser: z.enum(['chrome', 'opera', 'opera_gx', 'edge']).default('chrome'),
    query: z.string().min(1).max(300),
    openFirstResult: z.boolean().default(true),
  }),
  browser_control: z.object({
    browser: z.enum(['chrome', 'opera', 'opera_gx', 'edge']).default('chrome'),
    operation: z.enum([
      'open',
      'open_tabs',
      'search',
      'list_tabs',
      'switch_tab',
      'find_tab',
      'close_tab',
      'new_window',
    ]),
    urls: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
    query: z.string().trim().min(1).max(400).optional(),
    tabQuery: z.string().trim().min(1).max(200).optional(),
    windowIndex: z.number().int().min(0).max(20).optional(),
    reuseExistingWindow: z.boolean().default(true).optional(),
    newWindow: z.boolean().default(false).optional(),
  }),
  interact_with_app: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX),
    action: z.enum(['open', 'ask_prompt', 'type_message', 'search', 'click_control', 'read_elements', 'media_control']),
    promptOrText: z.string().max(4000).optional(),
    targetElement: z.string().max(200).optional(),
    submit: z.boolean().default(true),
    allowWebFallback: z.boolean().default(true),
  }),
  create_folder: z.object({
    folderPath: z.string().min(1).max(260),
  }),
  create_file: z.object({
    filePath: z.string().min(1).max(260),
    content: z.string().max(100000),
    overwrite: z.boolean().optional(),
  }),
  read_file: z.object({
    filePath: z.string().min(1).max(260),
  }),
  list_folder: z.object({
    folderPath: z.string().max(260).default('.'),
  }),
  search_files: z.object({
    query: z.string().min(1).max(120),
    folderPath: z.string().max(260).default('.'),
  }),
  rename_file: z.object({
    sourcePath: z.string().min(1).max(260),
    targetPath: z.string().min(1).max(260),
    overwrite: z.boolean().optional(),
  }),
  open_path: z.object({
    targetPath: z.string().min(1).max(260),
  }),
  delete_file: z.object({
    filePath: z.string().min(1).max(260),
  }),
  send_message: z.object({
    appName: z.string().min(1).max(120),
    recipient: z.string().min(1).max(200),
    body: z.string().min(1).max(4000),
  }),
  install_software: z.object({
    packageName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX),
  }),
  complete_purchase: z.object({
    merchant: z.string().min(1).max(120),
    description: z.string().min(1).max(400),
  }),
  // Windows 11 System Control & Device Management schemas
  control_wifi: z.object({
    action: z.enum([
      'enable',
      'disable',
      'status',
      'list_networks',
      'connect_saved',
      'disconnect',
      'airplane_on',
      'airplane_off',
      'internet_status',
      'open_wifi_settings',
      'open_ethernet_settings',
    ]),
    networkName: z.string().min(1).max(64).regex(SAFE_NETWORK_NAME_REGEX).optional(),
  }),
  forget_wifi_network: z.object({
    networkName: z.string().min(1).max(64).regex(SAFE_NETWORK_NAME_REGEX),
  }),
  control_bluetooth: z.object({
    action: z.enum([
      'enable',
      'disable',
      'status',
      'list_connected',
      'disconnect_device',
      'open_settings',
      'open_pairing',
      'open_add_device',
    ]),
    deviceName: z.string().min(1).max(120).regex(SAFE_NETWORK_NAME_REGEX).optional(),
  }),
  remove_bluetooth_device: z.object({
    deviceName: z.string().min(1).max(120).regex(SAFE_NETWORK_NAME_REGEX),
  }),
  control_display: z.object({
    action: z.enum([
      'set_brightness',
      'increase_brightness',
      'decrease_brightness',
      'get_brightness',
      'night_light_on',
      'night_light_off',
      'detect_displays',
      'switch_display_mode',
      'open_resolution_settings',
      'open_display_settings',
    ]),
    percent: z.number().int().min(0).max(100).optional(),
    step: z.number().int().min(5).max(50).default(15).optional(),
    displayMode: z.enum(['internal', 'clone', 'extend', 'external']).optional(),
  }),
  control_audio: z.object({
    action: z.enum([
      'set_volume',
      'increase_volume',
      'decrease_volume',
      'mute',
      'unmute',
      'get_volume',
      'list_devices',
      'set_output_device',
      'set_input_device',
      'open_sound_settings',
    ]),
    percent: z.number().int().min(0).max(100).optional(),
    step: z.number().int().min(2).max(50).default(10).optional(),
    deviceName: z.string().min(1).max(120).regex(SAFE_NETWORK_NAME_REGEX).optional(),
  }),
  system_power: z.object({
    action: z.enum([
      'lock',
      'sleep',
      'restart',
      'shutdown',
      'battery_status',
      'power_mode',
      'open_battery_settings',
      'open_power_settings',
    ]),
  }),
  control_input_device: z.object({
    action: z.enum([
      'touchpad_enable',
      'touchpad_disable',
      'open_touchpad_settings',
      'open_keyboard_settings',
      'change_keyboard_language',
      'keyboard_backlight',
    ]),
    languageTag: z.string().min(2).max(20).regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/).optional(),
    backlightLevel: z.number().int().min(0).max(100).optional(),
  }),
  open_windows_settings: z.object({
    page: z.enum(WINDOWS_SETTINGS_PAGES),
  }),
  system_diagnostics: z.object({
    action: z.enum([
      'system_usage',
      'disk_space',
      'unresponsive_apps',
      'open_task_manager',
    ]),
  }),
  // Advanced Agentic Intelligence tools (Modules 1-11)
  observe_screen: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX).optional(),
    captureVisionFallback: z.boolean().default(false).optional(),
    question: z.string().max(400).optional(),
  }),
  find_and_click_ui: z.object({
    appName: z.string().min(1).max(120).regex(SAFE_IDENTIFIER_REGEX).optional(),
    elementName: z.string().min(1).max(200),
    controlType: z
      .enum(['Button', 'MenuItem', 'Edit', 'CheckBox', 'ComboBox', 'TabItem', 'ListItem', 'Hyperlink', 'Any'])
      .default('Button'),
  }),
  run_web_research: z.object({
    topic: z.string().min(3).max(400),
    format: z.enum(['report', 'comparison', 'presentation']).default('report'),
    saveToFile: z.string().max(260).optional(),
  }),
  discover_projects: z.object({
    folderPath: z.string().max(260).default('.').optional(),
  }),
  inspect_project: z.object({
    projectPath: z.string().max(260).default('.'),
  }),
  modify_file_with_backup: z.object({
    filePath: z.string().min(1).max(260),
    content: z.string().max(100000),
    reason: z.string().max(300).optional(),
  }),
  run_project_tests: z.object({
    projectPath: z.string().max(260).default('.'),
    runner: z.enum(['auto', 'python_unittest', 'pytest', 'node_test', 'npm_test', 'tsc']).default('auto').optional(),
  }),
  analyze_code: z.object({
    filePath: z.string().min(1).max(260),
    task: z.enum(['explain', 'debug', 'improve', 'document']).default('explain'),
    instruction: z.string().max(400).optional(),
  }),
  save_memory: z.object({
    key: z.string().trim().min(2).max(80),
    value: z.string().trim().min(1).max(600),
    category: z.enum(MEMORY_CATEGORIES).default('user_preference'),
    pinned: z.boolean().optional(),
    expiresAt: z.string().max(64).nullable().optional(),
  }),
  search_memory: z.object({
    query: z.string().trim().max(200).default(''),
    category: z.enum(MEMORY_CATEGORIES).optional(),
  }),
  schedule_task: z.object({
    title: z.string().trim().min(2).max(120),
    command: z.string().trim().min(2).max(400),
    taskType: z.enum(['reminder', 'workflow']).default('reminder'),
    frequency: z.enum(SCHEDULE_FREQUENCIES).default('once'),
    scheduleLabel: z.string().trim().min(2).max(120),
    runAtIso: z.string().max(64).optional(),
  }),
  save_workflow_as_skill: z.object({
    name: z.string().trim().min(2).max(80),
    targetApp: z.string().trim().min(2).max(80).default('Multi-App'),
    description: z.string().trim().min(4).max(400),
    triggerPhrase: z.string().trim().min(2).max(160),
    driver: z.enum(['playwright', 'uia', 'filesystem', 'hybrid']).default('hybrid').optional(),
  }),
  read_clipboard: z.object({}),
  write_clipboard: z.object({
    text: z.string().min(1).max(16000),
  }),
  analyze_clipboard: z.object({
    instruction: z.string().min(2).max(400).default('Explain and summarize the copied content.').optional(),
    content: z.string().max(16000).optional(),
  }),
  summarize_document: z.object({
    filePath: z.string().min(1).max(260),
    focus: z.string().max(300).optional(),
  }),
};

export function validateToolCall(
  toolName: string,
  rawArgs: unknown,
): { valid: true; tool: ToolName; args: Record<string, unknown> } | { valid: false; error: string } {
  if (!(toolName in toolSchemas)) {
    return { valid: false, error: `Unrecognized tool "${toolName}".` };
  }
  const typedName = toolName as ToolName;
  const schema = toolSchemas[typedName];
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      valid: false,
      error: `Invalid arguments for ${typedName}: ${issue?.path.join('.') || 'root'} ${issue?.message ?? 'failed validation'}`,
    };
  }
  return { valid: true, tool: typedName, args: parsed.data };
}

export const commandRequestSchema = z.object({
  command: z.string().trim().min(1, 'Command cannot be empty').max(2000),
  source: z.enum(['text', 'voice', 'quick_action', 'scheduler']).default('text'),
});

export const confirmationDecisionSchema = z.object({
  taskId: z.string().min(1).max(100),
  stepId: z.string().min(1).max(100),
  approved: z.boolean(),
});

export const skillStepTemplateSchema = z.object({
  tool: z.string().refine((t) => t in toolSchemas, { message: 'Skill step must use a validated tool name' }),
  description: z.string().trim().min(2).max(240),
  defaultArgs: z.record(z.string(), z.unknown()).optional(),
});

export const createSkillSchema = z.object({
  name: z.string().trim().min(2).max(80),
  targetApp: z.string().trim().min(2).max(80),
  driver: z.enum(['playwright', 'uia', 'filesystem', 'hybrid']).default('hybrid'),
  description: z.string().trim().min(4).max(400),
  triggerExamples: z.array(z.string().trim().min(2).max(160)).min(1).max(6),
  steps: z.array(skillStepTemplateSchema).max(12).optional(),
});

export const updateSkillSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  targetApp: z.string().trim().min(2).max(80).optional(),
  driver: z.enum(['playwright', 'uia', 'filesystem', 'hybrid']).optional(),
  description: z.string().trim().min(4).max(400).optional(),
  triggerExamples: z.array(z.string().trim().min(2).max(160)).min(1).max(6).optional(),
  enabled: z.boolean().optional(),
});

export const importSkillsSchema = z.object({
  skills: z.array(createSkillSchema).min(1).max(25),
});

export const upsertPreferenceSchema = z.object({
  key: z.string().trim().min(2).max(80),
  value: z.string().trim().min(1).max(600),
  category: z.enum(MEMORY_CATEGORIES).default('user_preference'),
  expiresAt: z.string().max(64).nullable().optional(),
  pinned: z.boolean().optional(),
});

export const createScheduledTaskSchema = z.object({
  title: z.string().trim().min(2).max(120),
  command: z.string().trim().min(2).max(400),
  taskType: z.enum(['reminder', 'workflow']).default('reminder'),
  frequency: z.enum(SCHEDULE_FREQUENCIES).default('once'),
  scheduleLabel: z.string().trim().min(2).max(120),
  nextRunAt: z.string().max(64).optional(),
});

export const clipboardAnalyzeSchema = z
  .object({
    text: z.string().max(16000).optional(),
    imageBase64: z.string().max(4_500_000).optional(),
    instruction: z.string().min(2).max(400).default('Explain this copied content clearly.'),
  })
  .refine((v) => Boolean(v.text?.trim() || v.imageBase64?.trim()), {
    message: 'Provide clipboard text or an image to analyze.',
  });

export const directSystemActionSchema = z.object({
  tool: z.enum([
    'control_wifi',
    'forget_wifi_network',
    'control_bluetooth',
    'remove_bluetooth_device',
    'control_display',
    'control_audio',
    'system_power',
    'control_input_device',
    'open_windows_settings',
    'system_diagnostics',
  ]),
  args: z.record(z.string(), z.unknown()).default({}),
});

export const transcribeAudioSchema = z.object({
  audioBase64: z.string().min(64, 'Audio recording is empty').max(12_000_000, 'Audio recording exceeds size limit'),
  mimeType: z
    .string()
    .regex(/^audio\/(?:webm|ogg|mp4|mpeg|wav|x-wav|mp3|flac)(?:;\s*codecs=[a-zA-Z0-9._-]+)?$/i, 'Unsupported audio MIME type')
    .default('audio/webm'),
});

export const browserActionRequestSchema = z.object({
  browser: z.enum(['chrome', 'opera', 'opera_gx', 'edge']),
  operation: z.enum([
    'open',
    'open_tabs',
    'search',
    'list_tabs',
    'switch_tab',
    'find_tab',
    'close_tab',
    'new_window',
  ]),
  urls: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
  query: z.string().trim().min(1).max(400).optional(),
  tabQuery: z.string().trim().min(1).max(200).optional(),
  windowIndex: z.number().int().min(0).max(20).optional(),
  reuseExistingWindow: z.boolean().optional(),
  newWindow: z.boolean().optional(),
});
