import {
  normalizeAppKey,
  resolveNaturalLanguageAppMatch,
} from './appDiscoveryUtils';
import type {
  BrowserTabInfo,
  InstalledAppRecord,
  SupportedBrowserId,
} from './types';

const SHELL_METACHARS = /[;&|$`><\r\n\0]/;

export interface WellKnownWebsiteEntry {
  name: string;
  url: string;
  aliases: string[];
}

export const WELL_KNOWN_WEBSITES: readonly WellKnownWebsiteEntry[] = [
  { name: 'YouTube', url: 'https://www.youtube.com', aliases: ['youtube', 'yt', 'youtube.com'] },
  { name: 'GitHub', url: 'https://github.com', aliases: ['github', 'gh', 'github.com'] },
  { name: 'ChatGPT', url: 'https://chatgpt.com', aliases: ['chatgpt', 'chat gpt', 'openai chatgpt', 'chatgpt.com'] },
  { name: 'Google Gemini', url: 'https://gemini.google.com', aliases: ['gemini', 'google gemini', 'gemini.google.com'] },
  {
    name: 'Google AI Studio',
    url: 'https://aistudio.google.com',
    aliases: ['google ai studio', 'ai studio', 'aistudio', 'aistudio.google.com'],
  },
  { name: 'Gmail', url: 'https://mail.google.com', aliases: ['gmail', 'google mail', 'mail.google.com'] },
  {
    name: 'Stack Overflow',
    url: 'https://stackoverflow.com',
    aliases: ['stack overflow', 'stackoverflow', 'stackoverflow.com'],
  },
  {
    name: 'Spotify Web',
    url: 'https://open.spotify.com',
    aliases: ['spotify web', 'open.spotify.com', 'spotify.com'],
  },
  { name: 'Google', url: 'https://www.google.com', aliases: ['google', 'google search', 'google.com'] },
  { name: 'Wikipedia', url: 'https://www.wikipedia.org', aliases: ['wikipedia', 'wiki', 'wikipedia.org'] },
  { name: 'Reddit', url: 'https://www.reddit.com', aliases: ['reddit', 'reddit.com'] },
  { name: 'LinkedIn', url: 'https://www.linkedin.com', aliases: ['linkedin', 'linkedin.com'] },
  { name: 'Notion', url: 'https://www.notion.so', aliases: ['notion', 'notion.so'] },
  { name: 'Figma', url: 'https://www.figma.com', aliases: ['figma', 'figma.com'] },
  { name: 'Claude', url: 'https://claude.ai', aliases: ['claude', 'claude web', 'claude.ai'] },
  { name: 'X', url: 'https://x.com', aliases: ['x', 'twitter', 'x.com', 'twitter.com'] },
  {
    name: 'MDN Web Docs',
    url: 'https://developer.mozilla.org',
    aliases: ['mdn', 'mdn web docs', 'developer.mozilla.org'],
  },
  {
    name: 'Android Developers',
    url: 'https://developer.android.com',
    aliases: ['android developers', 'android docs', 'developer.android.com'],
  },
  { name: 'Python Docs', url: 'https://docs.python.org', aliases: ['python docs', 'python documentation', 'docs.python.org'] },
  { name: 'Google Drive', url: 'https://drive.google.com', aliases: ['google drive', 'drive', 'drive.google.com'] },
  { name: 'Google Docs', url: 'https://docs.google.com', aliases: ['google docs', 'docs.google.com'] },
  { name: 'Google Calendar', url: 'https://calendar.google.com', aliases: ['google calendar', 'calendar.google.com'] },
  { name: 'Outlook Web', url: 'https://outlook.live.com', aliases: ['outlook web', 'outlook.com', 'outlook.live.com'] },
  { name: 'Microsoft 365', url: 'https://www.office.com', aliases: ['microsoft 365', 'office web', 'office.com'] },
  { name: 'Discord Web', url: 'https://discord.com/app', aliases: ['discord web', 'discord.com'] },
  { name: 'WhatsApp Web', url: 'https://web.whatsapp.com', aliases: ['whatsapp web', 'web.whatsapp.com'] },
  { name: 'Telegram Web', url: 'https://web.telegram.org', aliases: ['telegram web', 'web.telegram.org'] },
  { name: 'Netflix', url: 'https://www.netflix.com', aliases: ['netflix', 'netflix.com'] },
  { name: 'Twitch', url: 'https://www.twitch.tv', aliases: ['twitch', 'twitch.tv'] },
  { name: 'Amazon', url: 'https://www.amazon.com', aliases: ['amazon', 'amazon.com'] },
  { name: 'Perplexity', url: 'https://www.perplexity.ai', aliases: ['perplexity', 'perplexity.ai'] },
];

export type WebsiteResolutionResult =
  | {
      valid: true;
      url: string;
      displayName: string;
      resolutionKind: 'explicit_url' | 'bare_domain' | 'well_known_site';
    }
  | {
      valid: false;
      kind: 'invalid_url' | 'unsafe_protocol' | 'uncertain_site';
      reason: string;
      input: string;
    };

const UNSAFE_SCHEME_REGEX = /^\s*([a-zA-Z][a-zA-Z0-9+.-]*):/;
const BARE_DOMAIN_REGEX =
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}(?::\d{2,5})?(?:\/[^\s]*)?$/;

function lookupWellKnownWebsite(raw: string): WellKnownWebsiteEntry | undefined {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\s+/g, ' ');
  for (const site of WELL_KNOWN_WEBSITES) {
    if (site.name.toLowerCase() === cleaned || site.aliases.includes(cleaned)) {
      return site;
    }
  }
  return undefined;
}

/**
 * Strictly resolves a user-provided URL or well-known website name.
 * - Accepts valid http:// and https:// URLs.
 * - Rejects unsafe protocols (javascript:, file:, data:, vbscript:, etc.) and shell metacharacters.
 * - Resolves well-known website names cleanly without inventing uncertain domains.
 * - Accepts valid explicit domains (e.g. "github.com/openai").
 * - Refuses to invent domains for unknown names (returns kind: 'uncertain_site').
 */
export function resolveWebsiteOrUrl(rawInput: string): WebsiteResolutionResult {
  const input = rawInput.trim();
  if (!input) {
    return {
      valid: false,
      kind: 'invalid_url',
      reason: 'Website or URL cannot be empty.',
      input: rawInput,
    };
  }

  if (input.length > 2048) {
    return {
      valid: false,
      kind: 'invalid_url',
      reason: 'URL exceeds maximum length.',
      input: rawInput,
    };
  }

  if (SHELL_METACHARS.test(input)) {
    return {
      valid: false,
      kind: 'invalid_url',
      reason: `Rejected "${input}" because it contains disallowed control or shell characters.`,
      input: rawInput,
    };
  }

  // 1. Check explicit scheme
  const schemeMatch = input.match(UNSAFE_SCHEME_REGEX);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return {
        valid: false,
        kind: 'unsafe_protocol',
        reason: `Blocked unsafe protocol "${scheme}:". Only http:// and https:// URLs are permitted.`,
        input: rawInput,
      };
    }

    try {
      const parsed = new URL(input);
      if (
        !parsed.hostname ||
        (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') ||
        /\s/.test(input)
      ) {
        return {
          valid: false,
          kind: 'invalid_url',
          reason: `Malformed URL "${input}". Please provide a complete hostname.`,
          input: rawInput,
        };
      }
      return {
        valid: true,
        url: parsed.toString(),
        displayName: parsed.hostname.replace(/^www\./, ''),
        resolutionKind: 'explicit_url',
      };
    } catch {
      return {
        valid: false,
        kind: 'invalid_url',
        reason: `Invalid URL syntax: "${input}".`,
        input: rawInput,
      };
    }
  }

  // 2. Check curated well-known websites
  const known = lookupWellKnownWebsite(input);
  if (known) {
    return {
      valid: true,
      url: known.url,
      displayName: known.name,
      resolutionKind: 'well_known_site',
    };
  }

  // 3. Check valid bare domain (e.g. "docs.rs/tokio" or "example.org")
  if (BARE_DOMAIN_REGEX.test(input)) {
    try {
      const parsed = new URL(`https://${input}`);
      return {
        valid: true,
        url: parsed.toString(),
        displayName: parsed.hostname.replace(/^www\./, ''),
        resolutionKind: 'bare_domain',
      };
    } catch {
      return {
        valid: false,
        kind: 'invalid_url',
        reason: `Invalid domain "${input}".`,
        input: rawInput,
      };
    }
  }

  // 4. Do NOT fabricate domains for uncertain website names
  return {
    valid: false,
    kind: 'uncertain_site',
    reason: `Could not verify an exact URL for "${input}". Provide the full https:// URL or ask BABYMONSTER to search for "${input}" instead.`,
    input: rawInput,
  };
}

export function buildBrowserSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query.trim())}`;
}

export function parseBrowserIdentifier(input: string | undefined | null): SupportedBrowserId | null {
  if (!input) return null;
  const norm = input.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!norm) return null;
  if (norm === 'opera gx' || norm === 'operagx' || norm === 'opera_gx' || norm.includes('opera gx')) {
    return 'opera_gx';
  }
  if (norm === 'opera' || norm === 'opera browser' || norm === 'opera stable') {
    return 'opera';
  }
  if (norm === 'chrome' || norm === 'google chrome' || norm === 'googlechrome') {
    return 'chrome';
  }
  if (norm === 'edge' || norm === 'microsoft edge' || norm === 'msedge') {
    return 'edge';
  }
  return null;
}

export function getBrowserDisplayName(browser: SupportedBrowserId): string {
  switch (browser) {
    case 'chrome':
      return 'Google Chrome';
    case 'opera':
      return 'Opera';
    case 'opera_gx':
      return 'Opera GX';
    case 'edge':
      return 'Microsoft Edge';
  }
}

export interface BrowserTabMatchResult {
  confidence: 'exact' | 'confident' | 'ambiguous' | 'none';
  matchedTab: BrowserTabInfo | null;
  candidates: BrowserTabInfo[];
}

export function matchBrowserTab(tabs: BrowserTabInfo[], query: string): BrowserTabMatchResult {
  const normQuery = query.trim().toLowerCase();
  if (!normQuery || tabs.length === 0) {
    return { confidence: 'none', matchedTab: null, candidates: [] };
  }

  // If the query is a well-known website, also match its canonical hostname
  const known = lookupWellKnownWebsite(normQuery);
  let knownHost = '';
  if (known) {
    try {
      knownHost = new URL(known.url).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      knownHost = '';
    }
  }

  const queryTokens = normQuery.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const scored: Array<{ tab: BrowserTabInfo; score: number }> = [];

  for (const tab of tabs) {
    const title = tab.title.toLowerCase();
    const url = tab.url.toLowerCase();
    let host = '';
    try {
      host = tab.url ? new URL(tab.url).hostname.replace(/^www\./, '').toLowerCase() : '';
    } catch {
      host = '';
    }

    let score = 0;
    if (title === normQuery || (host && host === normQuery) || (knownHost && host === knownHost)) {
      score = 100;
    } else if (knownHost && (host.endsWith(`.${knownHost}`) || url.includes(knownHost))) {
      score = 92;
    } else if (title.includes(normQuery)) {
      score = 86;
    } else if (url.includes(normQuery)) {
      score = 80;
    } else if (queryTokens.length > 0) {
      const hay = `${title} ${url}`;
      const hits = queryTokens.filter((t) => hay.includes(t)).length;
      if (hits === queryTokens.length) {
        score = 76;
      } else if (hits > 0 && hits / queryTokens.length >= 0.5) {
        score = Math.round((hits / queryTokens.length) * 60);
      }
    }

    if (score > 0) {
      scored.push({ tab, score });
    }
  }

  if (scored.length === 0) {
    return { confidence: 'none', matchedTab: null, candidates: [] };
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const second = scored[1];

  if (top.score >= 90 && (!second || second.score < top.score)) {
    return { confidence: 'exact', matchedTab: top.tab, candidates: scored.slice(0, 5).map((s) => s.tab) };
  }
  if (top.score >= 70 && (!second || top.score - second.score >= 10)) {
    return { confidence: 'confident', matchedTab: top.tab, candidates: scored.slice(0, 5).map((s) => s.tab) };
  }
  if (scored.length === 1 && top.score >= 60) {
    return { confidence: 'confident', matchedTab: top.tab, candidates: [top.tab] };
  }

  const close = scored.filter((s) => top.score - s.score <= 12).slice(0, 5).map((s) => s.tab);
  return {
    confidence: close.length === 1 ? 'confident' : 'ambiguous',
    matchedTab: close.length === 1 ? close[0] : null,
    candidates: close,
  };
}

export type AppGroupFilter =
  | 'development'
  | 'microsoft_office'
  | 'browsers'
  | 'communication'
  | 'media'
  | 'productivity'
  | 'ai_assistant'
  | 'recently_installed'
  | 'recently_launched'
  | 'running';

export interface MultiAppResolutionResult {
  resolved: InstalledAppRecord[];
  alreadyRunning: InstalledAppRecord[];
  ambiguous: Array<{ query: string; candidates: InstalledAppRecord[] }>;
  missing: string[];
  isBulkGroupRequest: boolean;
  requiresBulkConfirmation: boolean;
  groupLabel: string | null;
}

const OFFICE_KEYWORDS = ['word', 'excel', 'powerpoint', 'outlook', 'onenote', 'access', 'publisher', 'teams'];

export function resolveAppGroupSelection(
  apps: InstalledAppRecord[],
  request: {
    appNames?: string[];
    category?: InstalledAppRecord['category'];
    group?: AppGroupFilter;
    onlyAvailable?: boolean;
  },
): MultiAppResolutionResult {
  const onlyAvailable = request.onlyAvailable !== false;
  const candidatePool = onlyAvailable ? apps.filter((a) => a.available !== false) : apps;
  const seenIds = new Set<string>();
  const resolved: InstalledAppRecord[] = [];
  const ambiguous: Array<{ query: string; candidates: InstalledAppRecord[] }> = [];
  const missing: string[] = [];

  const addApp = (app: InstalledAppRecord) => {
    if (!seenIds.has(app.id)) {
      seenIds.add(app.id);
      resolved.push(app);
    }
  };

  let isBulkGroupRequest = false;
  let groupLabel: string | null = null;

  if (request.group) {
    isBulkGroupRequest = true;
    switch (request.group) {
      case 'development':
        groupLabel = 'Development applications';
        for (const app of candidatePool) {
          if (app.category === 'Development') addApp(app);
        }
        break;
      case 'microsoft_office':
        groupLabel = 'Microsoft Office applications';
        for (const app of candidatePool) {
          const hay = normalizeAppKey(`${app.name} ${app.executablePath} ${app.aliases.join(' ')}`);
          if (
            app.adapterId === 'adapter-office' ||
            hay.includes('microsoft office') ||
            OFFICE_KEYWORDS.some((kw) => hay.includes(`microsoft ${kw}`) || hay === kw || hay.includes(`office16 ${kw}`))
          ) {
            addApp(app);
          }
        }
        break;
      case 'browsers':
        groupLabel = 'Installed web browsers';
        for (const app of candidatePool) {
          if (app.category === 'Browser') addApp(app);
        }
        break;
      case 'communication':
        groupLabel = 'Communication applications';
        for (const app of candidatePool) {
          if (app.category === 'Communication') addApp(app);
        }
        break;
      case 'media':
        groupLabel = 'Media applications';
        for (const app of candidatePool) {
          if (app.category === 'Media') addApp(app);
        }
        break;
      case 'productivity':
        groupLabel = 'Productivity applications';
        for (const app of candidatePool) {
          if (app.category === 'Productivity') addApp(app);
        }
        break;
      case 'ai_assistant':
        groupLabel = 'AI Assistant applications';
        for (const app of candidatePool) {
          if (app.category === 'AI Assistant') addApp(app);
        }
        break;
      case 'recently_installed': {
        groupLabel = 'Recently installed applications';
        const recent = candidatePool
          .filter((a) => a.isNewlyDiscovered || Boolean(a.installedAt))
          .sort((a, b) => {
            if (Boolean(a.isNewlyDiscovered) !== Boolean(b.isNewlyDiscovered)) {
              return a.isNewlyDiscovered ? -1 : 1;
            }
            const aTime = a.installedAt ? Date.parse(a.installedAt) : 0;
            const bTime = b.installedAt ? Date.parse(b.installedAt) : 0;
            return bTime - aTime;
          });
        // If user asks for "the application I installed recently", take top 1 newly discovered/installed
        if (recent.length > 0) {
          addApp(recent[0]);
          isBulkGroupRequest = false;
        }
        break;
      }
      case 'recently_launched': {
        groupLabel = 'Recently launched applications';
        const recent = candidatePool
          .filter((a) => Boolean(a.lastLaunchedAt))
          .sort((a, b) => Date.parse(b.lastLaunchedAt!) - Date.parse(a.lastLaunchedAt!))
          .slice(0, 5);
        for (const app of recent) addApp(app);
        break;
      }
      case 'running':
        groupLabel = 'Running applications';
        for (const app of candidatePool) {
          if (app.isRunning) addApp(app);
        }
        break;
    }
  } else if (request.category) {
    isBulkGroupRequest = true;
    groupLabel = `${request.category} applications`;
    for (const app of candidatePool) {
      if (app.category === request.category) addApp(app);
    }
  }

  if (Array.isArray(request.appNames)) {
    for (const rawName of request.appNames) {
      const cleaned = rawName.trim();
      if (!cleaned) continue;
      const match = resolveNaturalLanguageAppMatch(cleaned, apps);
      if (match.confidence === 'exact' || match.confidence === 'confident') {
        if (match.matchedApp) {
          if (match.matchedApp.available === false) {
            missing.push(`${cleaned} (currently unavailable/uninstalled)`);
          } else {
            addApp(match.matchedApp);
          }
        }
      } else if (match.confidence === 'ambiguous' && match.candidates.length > 1) {
        ambiguous.push({ query: cleaned, candidates: match.candidates });
      } else {
        missing.push(cleaned);
      }
    }
  }

  const alreadyRunning = resolved.filter((a) => a.isRunning);
  const requiresBulkConfirmation =
    resolved.length >= 3 || (isBulkGroupRequest && resolved.length >= 2);

  return {
    resolved,
    alreadyRunning,
    ambiguous,
    missing,
    isBulkGroupRequest,
    requiresBulkConfirmation,
    groupLabel,
  };
}
