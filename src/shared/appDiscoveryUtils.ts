import type { AppDiscoverySource, InstalledAppRecord } from './types';

export interface RawDiscoveredAppEntry {
  name: string;
  executablePath?: string | null;
  appUserModelId?: string | null;
  source: AppDiscoverySource;
  iconPath?: string | null;
  installedAt?: string | null;
  aliases?: string[];
}

export interface MergedDiscoveryResult {
  apps: InstalledAppRecord[];
  newlyDiscoveredCount: number;
  verifiedCount: number;
  unavailableCount: number;
}

export interface NaturalLanguageAppMatch {
  confidence: 'exact' | 'confident' | 'ambiguous' | 'none';
  matchedApp: InstalledAppRecord | null;
  candidates: InstalledAppRecord[];
}

const SHELL_METACHARS = /[;&|$`><\r\n\0]/;

const DISCOVERY_NOISE_PATTERNS = [
  /^uninstall\b/i,
  /\buninstall(?:er)?$/i,
  /^remove\s+/i,
  /^help\b/i,
  /^readme\b/i,
  /^license\b/i,
  /^release notes\b/i,
  /^website\b/i,
  /^documentation\b/i,
  /\bredistributable\b/i,
  /\bwindows sdk\b/i,
  /\bupdate for\b/i,
  /\bsecurity update\b/i,
  /\bhotfix\b/i,
  /\bdriver package\b/i,
  /\bmicrosoft visual c\+\+ \d{4}/i,
  /\.chm$/i,
];

const SOURCE_PRIORITY: Record<AppDiscoverySource, number> = {
  app_paths: 9,
  start_menu_user: 8,
  start_menu_common: 7,
  desktop_shortcut: 6,
  registry_uninstall: 5,
  known_dir: 4,
  windows_apps: 3,
  start_apps: 2,
  protocol_handler: 1,
  builtin: 0,
};

export function normalizeAppKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/\.exe$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function slugifyAppId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `app-disc-${slug || 'unknown'}`;
}

export function isNoiseAppName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 100) return true;
  return DISCOVERY_NOISE_PATTERNS.some((re) => re.test(trimmed));
}

export function cleanExecutablePath(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  let cleaned = rawPath.trim();
  // Strip outer quotes and trailing icon index (e.g. "C:\App\app.exe",0 or C:\App\app.exe,-101)
  if (cleaned.startsWith('"')) {
    const endQuote = cleaned.indexOf('"', 1);
    if (endQuote > 1) {
      cleaned = cleaned.slice(1, endQuote);
    } else {
      cleaned = cleaned.replace(/^"+|"+$/g, '');
    }
  }
  cleaned = cleaned.replace(/,\s*-?\d+$/, '').trim();
  // Strip common trailing arguments after .exe / .lnk
  const exeMatch = cleaned.match(/^(.+?\.(?:exe|lnk|appref-ms))(?:\s+.*)?$/i);
  if (exeMatch) {
    cleaned = exeMatch[1].trim();
  }
  return cleaned;
}

export function validateDiscoveredAppPath(rawPath: string | null | undefined): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  if (!rawPath || !rawPath.trim()) {
    return { valid: false, normalized: '', reason: 'Empty application path.' };
  }
  if (SHELL_METACHARS.test(rawPath)) {
    return { valid: false, normalized: '', reason: 'Path contains disallowed shell metacharacters.' };
  }
  const normalized = cleanExecutablePath(rawPath);
  if (!normalized) {
    return { valid: false, normalized: '', reason: 'Empty application path.' };
  }
  if (normalized.length > 320) {
    return { valid: false, normalized: '', reason: 'Application path exceeds maximum length.' };
  }
  if (SHELL_METACHARS.test(normalized)) {
    return { valid: false, normalized: '', reason: 'Path contains disallowed shell metacharacters.' };
  }
  if (normalized.includes('..')) {
    return { valid: false, normalized: '', reason: 'Path contains disallowed traversal segment.' };
  }
  if (/^ms-settings:[a-z0-9-]*$/i.test(normalized)) {
    return { valid: true, normalized };
  }
  if (/^https:\/\//i.test(normalized)) {
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol === 'https:') {
        return { valid: true, normalized: parsed.toString() };
      }
    } catch {
      return { valid: false, normalized: '', reason: 'Malformed https URL.' };
    }
  }
  // Windows absolute path (any drive letter or env var prefix) with spaces allowed, ending in .exe/.lnk/.appref-ms
  const isWindowsExecutable =
    /^(?:[A-Za-z]:\\|%[A-Za-z0-9_()]+%\\).+\.(?:exe|lnk|appref-ms)$/i.test(normalized);
  if (isWindowsExecutable) {
    return { valid: true, normalized };
  }
  return {
    valid: false,
    normalized: '',
    reason: 'Path is not a supported Windows executable, shortcut, ms-settings URI, or HTTPS web URL.',
  };
}

export function validateAppUserModelId(aumid: string | null | undefined): string | undefined {
  if (!aumid) return undefined;
  const trimmed = aumid.trim();
  if (!trimmed || trimmed.length > 220) return undefined;
  if (SHELL_METACHARS.test(trimmed)) return undefined;
  if (!/^[a-zA-Z0-9._!\\:{}\-\s()]+$/.test(trimmed)) return undefined;
  return trimmed;
}

export function inferAppCategory(
  name: string,
  executablePath = '',
): InstalledAppRecord['category'] {
  const combined = `${name} ${executablePath}`.toLowerCase();
  if (/\b(chatgpt|claude|gemini|copilot|ollama|lm studio|perplexity|cursor ai)\b/.test(combined)) {
    return 'AI Assistant';
  }
  if (/\b(chrome|edge|firefox|brave|opera|vivaldi|arc|waterfox|tor browser)\b/.test(combined)) {
    return 'Browser';
  }
  if (
    /\b(code|vscode|visual studio|android studio|intellij|pycharm|webstorm|goland|rider|eclipse|git|github desktop|postman|insomnia|docker|wsl|terminal|powershell|python|node|cursor|windsurf|sublime|notepad\+\+|dbeaver|pgadmin|figma)\b/.test(
      combined,
    )
  ) {
    return 'Development';
  }
  if (
    /\b(discord|telegram|slack|teams|whatsapp|zoom|skype|signal|outlook|thunderbird|mail)\b/.test(combined)
  ) {
    return 'Communication';
  }
  if (
    /\b(spotify|vlc|itunes|music|netflix|obs|audacity|blender|photoshop|premiere|davinci|steam|epic games|xbox|media player|photos)\b/.test(
      combined,
    )
  ) {
    return 'Media';
  }
  if (
    /\b(word|excel|powerpoint|onenote|office|libreoffice|notion|obsidian|notepad|acrobat|pdf|evernote|todo|calendar|trello)\b/.test(
      combined,
    )
  ) {
    return 'Productivity';
  }
  return 'System';
}

export function buildAppAliases(name: string, executablePath?: string): string[] {
  const aliases = new Set<string>();
  const lower = name.trim().toLowerCase();
  if (lower) aliases.add(lower);

  // Strip common vendor prefixes and version suffixes (e.g. "Microsoft Teams" -> "teams", "Blender 4.2" -> "blender")
  const withoutVendor = lower
    .replace(/^(?:microsoft|google|adobe|jetbrains|mozilla|oracle|apple)\s+/i, '')
    .trim();
  if (withoutVendor && withoutVendor.length >= 2) aliases.add(withoutVendor);

  const withoutVersion = lower.replace(/\s+\d+(?:\.\d+)*\s*$/i, '').trim();
  if (withoutVersion && withoutVersion.length >= 2) aliases.add(withoutVersion);

  if (executablePath && /\.(?:exe|lnk)$/i.test(executablePath)) {
    const base = executablePath
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(?:exe|lnk)$/i, '')
      .trim()
      .toLowerCase();
    if (base && base.length >= 2 && base !== 'update' && base !== 'launcher' && base !== 'app') {
      aliases.add(base);
    }
  }

  return Array.from(aliases).slice(0, 8);
}

export function mergeDiscoveredApplications(
  existingApps: InstalledAppRecord[],
  rawEntries: RawDiscoveredAppEntry[],
  runningNames: string[],
  nowIso: string = new Date().toISOString(),
): MergedDiscoveryResult {
  const runningSet = new Set(runningNames.map((n) => normalizeAppKey(n)).filter(Boolean));

  const byId = new Map<string, InstalledAppRecord>();
  const keyToId = new Map<string, string>();
  const exeToId = new Map<string, string>();
  const aumidToId = new Map<string, string>();

  const registerLookups = (app: InstalledAppRecord) => {
    keyToId.set(normalizeAppKey(app.name), app.id);
    for (const alias of app.aliases) {
      const k = normalizeAppKey(alias);
      if (k && !keyToId.has(k)) keyToId.set(k, app.id);
    }
    const cleanExe = cleanExecutablePath(app.executablePath).toLowerCase();
    if (cleanExe && !cleanExe.startsWith('http') && !cleanExe.startsWith('ms-settings:')) {
      exeToId.set(cleanExe, app.id);
    }
    if (app.appUserModelId) {
      aumidToId.set(app.appUserModelId.toLowerCase(), app.id);
    }
  };

  // Seed existing records first, resetting transient flags so we know what was verified this scan
  for (const app of existingApps) {
    const cloned: InstalledAppRecord = {
      ...app,
      aliases: [...app.aliases],
      verifiedOnHost: false,
      isRunning: false,
      available: app.available ?? true,
      isNewlyDiscovered: false,
      discoverySource: app.discoverySource ?? 'builtin',
    };
    byId.set(cloned.id, cloned);
    registerLookups(cloned);
  }

  // Sort raw entries by source priority descending so higher-quality executable paths win during merge
  const sortedEntries = [...rawEntries].sort(
    (a, b) => (SOURCE_PRIORITY[b.source] ?? 0) - (SOURCE_PRIORITY[a.source] ?? 0),
  );

  let newlyDiscoveredCount = 0;

  for (const raw of sortedEntries) {
    const cleanName = raw.name.trim();
    if (isNoiseAppName(cleanName)) continue;

    const pathCheck = validateDiscoveredAppPath(raw.executablePath);
    const validAumid = validateAppUserModelId(raw.appUserModelId);

    // Must have either a valid launchable path or a valid Windows AppUserModelId
    if (!pathCheck.valid && !validAumid) continue;

    const normName = normalizeAppKey(cleanName);
    const normExe = pathCheck.valid ? pathCheck.normalized.toLowerCase() : '';
    const normAumid = validAumid ? validAumid.toLowerCase() : '';

    const matchedId =
      (normExe && exeToId.get(normExe)) ||
      (normAumid && aumidToId.get(normAumid)) ||
      keyToId.get(normName);

    if (matchedId && byId.has(matchedId)) {
      const existing = byId.get(matchedId)!;
      const shouldReplacePath =
        pathCheck.valid &&
        (!existing.executablePath ||
          existing.executablePath.startsWith('http') ||
          existing.executablePath.includes('%') ||
          !existing.verifiedOnHost ||
          (SOURCE_PRIORITY[raw.source] ?? 0) > (SOURCE_PRIORITY[existing.discoverySource ?? 'builtin'] ?? 0));

      const mergedAliases = new Set([
        ...existing.aliases,
        ...buildAppAliases(cleanName, pathCheck.valid ? pathCheck.normalized : existing.executablePath),
        ...(raw.aliases ?? []).map((a) => a.toLowerCase().trim()).filter(Boolean),
      ]);

      const updated: InstalledAppRecord = {
        ...existing,
        executablePath: shouldReplacePath ? pathCheck.normalized : existing.executablePath,
        appUserModelId: validAumid ?? existing.appUserModelId,
        iconPath: raw.iconPath?.trim() || existing.iconPath || null,
        installedAt: raw.installedAt ?? existing.installedAt ?? null,
        discoveredAt: existing.discoveredAt ?? nowIso,
        discoverySource:
          existing.discoverySource === 'builtin' || shouldReplacePath
            ? raw.source
            : existing.discoverySource,
        aliases: Array.from(mergedAliases).slice(0, 10),
        verifiedOnHost: true,
        available: true,
      };
      byId.set(matchedId, updated);
      registerLookups(updated);
    } else {
      let id = slugifyAppId(cleanName);
      let suffix = 2;
      while (byId.has(id)) {
        id = `${slugifyAppId(cleanName)}-${suffix++}`;
      }
      const category = inferAppCategory(cleanName, pathCheck.normalized);
      const newRecord: InstalledAppRecord = {
        id,
        name: cleanName,
        aliases: buildAppAliases(cleanName, pathCheck.valid ? pathCheck.normalized : undefined),
        category,
        executablePath: pathCheck.valid ? pathCheck.normalized : '',
        appUserModelId: validAumid,
        automationDriver: category === 'Browser' ? 'playwright' : 'uia',
        autoLaunchAllowed: true,
        launchCount: 0,
        lastLaunchedAt: null,
        isRunning: false,
        verifiedOnHost: true,
        discoverySource: raw.source,
        discoveredAt: nowIso,
        installedAt: raw.installedAt ?? nowIso,
        iconPath: raw.iconPath?.trim() || null,
        available: true,
        isNewlyDiscovered: true,
      };
      byId.set(id, newRecord);
      registerLookups(newRecord);
      newlyDiscoveredCount += 1;
    }
  }

  let verifiedCount = 0;
  let unavailableCount = 0;

  const finalApps = Array.from(byId.values()).map((app) => {
    const normName = normalizeAppKey(app.name);
    const exeStem = app.executablePath
      ? normalizeAppKey(app.executablePath.split(/[\\/]/).pop() ?? '')
      : '';
    const isRunning =
      runningSet.has(normName) ||
      (exeStem.length > 1 && runningSet.has(exeStem)) ||
      app.aliases.some((alias) => runningSet.has(normalizeAppKey(alias)));

    const isWebApp = Boolean(app.webFallbackUrl && app.executablePath.startsWith('https://'));
    const available = app.verifiedOnHost || isRunning || isWebApp;
    if (app.verifiedOnHost) verifiedCount += 1;
    if (!available) unavailableCount += 1;

    return {
      ...app,
      isRunning,
      available,
    };
  });

  // Sort: verified & running first, then newly discovered, then verified alphabetical, then unavailable
  finalApps.sort((a, b) => {
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    if (Boolean(a.isNewlyDiscovered) !== Boolean(b.isNewlyDiscovered)) {
      return a.isNewlyDiscovered ? -1 : 1;
    }
    if (a.verifiedOnHost !== b.verifiedOnHost) return a.verifiedOnHost ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    apps: finalApps,
    newlyDiscoveredCount,
    verifiedCount,
    unavailableCount,
  };
}

/**
 * Confidence-scored natural-language application resolver.
 * Never guesses wildly when multiple unrelated apps match weakly; returns 'ambiguous'
 * so the agent can ask the user to clarify instead of launching the wrong executable.
 */
export function resolveNaturalLanguageAppMatch(
  query: string,
  apps: InstalledAppRecord[],
): NaturalLanguageAppMatch {
  const normQuery = normalizeAppKey(query);
  if (!normQuery) {
    return { confidence: 'none', matchedApp: null, candidates: [] };
  }

  const queryTokens = normQuery.split(' ').filter((t) => t.length > 0);
  const scored: Array<{ app: InstalledAppRecord; score: number }> = [];

  for (const app of apps) {
    const normName = normalizeAppKey(app.name);
    const normAliases = app.aliases.map((a) => normalizeAppKey(a)).filter(Boolean);
    const exeStem = app.executablePath
      ? normalizeAppKey(app.executablePath.split(/[\\/]/).pop() ?? '')
      : '';

    let score = 0;

    if (normName === normQuery || normAliases.includes(normQuery) || (exeStem && exeStem === normQuery)) {
      score = 100;
    } else if (normName.startsWith(normQuery + ' ') || normAliases.some((a) => a.startsWith(normQuery + ' '))) {
      score = 84;
    } else if (normName.includes(normQuery) && normQuery.length >= 3) {
      score = 72;
    } else if (normAliases.some((a) => a.includes(normQuery) && normQuery.length >= 3)) {
      score = 68;
    } else if (queryTokens.length > 0) {
      const nameTokens = new Set([
        ...normName.split(' '),
        ...normAliases.flatMap((a) => a.split(' ')),
      ]);
      const matchedTokens = queryTokens.filter((t) => nameTokens.has(t));
      if (matchedTokens.length === queryTokens.length) {
        score = 80;
      } else if (matchedTokens.length > 0 && matchedTokens.length / queryTokens.length >= 0.5) {
        score = Math.round((matchedTokens.length / queryTokens.length) * 60);
      }
    }

    if (score > 0) {
      // Slightly prefer verified & available apps on tie
      if (app.verifiedOnHost) score += 3;
      if (app.available !== false) score += 2;
      scored.push({ app, score });
    }
  }

  if (scored.length === 0) {
    return { confidence: 'none', matchedApp: null, candidates: [] };
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const second = scored[1];

  if (top.score >= 100 && (!second || second.score < 100)) {
    return { confidence: 'exact', matchedApp: top.app, candidates: scored.slice(0, 5).map((s) => s.app) };
  }

  if (top.score >= 70 && (!second || top.score - second.score >= 12)) {
    return { confidence: 'confident', matchedApp: top.app, candidates: scored.slice(0, 5).map((s) => s.app) };
  }

  if (top.score >= 45) {
    const closeCandidates = scored.filter((s) => top.score - s.score <= 15).slice(0, 5).map((s) => s.app);
    if (closeCandidates.length === 1 && top.score >= 65) {
      return { confidence: 'confident', matchedApp: closeCandidates[0], candidates: closeCandidates };
    }
    return { confidence: 'ambiguous', matchedApp: null, candidates: closeCandidates };
  }

  return { confidence: 'none', matchedApp: null, candidates: scored.slice(0, 3).map((s) => s.app) };
}
