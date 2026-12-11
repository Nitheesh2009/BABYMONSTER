import crypto from 'node:crypto';
import type {
  GeminiErrorCategory,
  GeminiModelUsageStat,
  GeminiRoutingMode,
  GeminiRoutingStatus,
} from '../shared/types';

export const GEMINI_MODELS = {
  routine: 'gemini-3.5-flash-lite',
  complex: 'gemini-4-hydrogen',
  audio: 'gemini-3.5-transcribe',
} as const;

export type GeminiTaskKind =
  | 'plan'
  | 'research'
  | 'code_analysis'
  | 'document_summary'
  | 'clipboard'
  | 'vision'
  | 'audio';

export interface ClassifiedGeminiError {
  code: number | null;
  category: GeminiErrorCategory;
  retryable: boolean;
  isDailyQuota: boolean;
  retryAfterMs: number | null;
  userMessage: string;
}

export class GeminiRoutedError extends Error {
  public readonly statusCode: number | null;
  public readonly category: GeminiErrorCategory;
  public readonly model: string;

  constructor(message: string, statusCode: number | null, category: GeminiErrorCategory, model: string) {
    super(message);
    this.name = 'GeminiRoutedError';
    this.statusCode = statusCode;
    this.category = category;
    this.model = model;
  }
}

export interface ComplexityDecision {
  tier: 'routine' | 'complex' | 'audio';
  preferredModel: string;
  fallbackModels: string[];
  reason: string;
}

const COMPLEX_COMMAND_PATTERNS = [
  /\b(research|compare|comparison|presentation|slide deck|report|investigate|deep dive|benchmark)\b/i,
  /\b(debug|refactor|architect|root cause|code review|fix the bug|optimize|unit test|write tests)\b/i,
  /\b(summarize .*?(?:document|pdf|report|paper)|analyze .*?(?:codebase|project|architecture))\b/i,
  /\b(create a folder|scaffold|multi-step|workflow|schedule|automate)\b/i,
];

const SIMPLE_COMMAND_PATTERNS = [
  /^(?:hey\s+|ok\s+|okay\s+)?(?:baby\s*monster[,:\s]+)?(?:hi|hello|hey|good morning|good evening|thanks|thank you|status|what time is it)\b/i,
  /^(?:open|launch|start|close|quit|switch to|focus|minimize|maximize)\s+[a-z0-9 ._\-+]{2,40}$/i,
  /^(?:turn\s+(?:on|off)|enable|disable|mute|unmute|lock|sleep)\s+[a-z0-9 ._\-]{2,32}$/i,
  /^(?:set|increase|decrease)\s+(?:volume|brightness)\b/i,
  /^(?:refresh|rescan|scan|list|show)\s+(?:my\s+)?(?:installed\s+)?(?:apps|applications|running apps)\b/i,
  /^(?:am i connected|battery status|check battery|check wifi|check bluetooth)\b/i,
];

export function classifyTaskComplexity(params: {
  taskKind: GeminiTaskKind;
  command?: string;
  contentLength?: number;
  routingMode?: GeminiRoutingMode;
}): ComplexityDecision {
  const mode = params.routingMode ?? 'auto';

  if (params.taskKind === 'audio') {
    return {
      tier: 'audio',
      preferredModel: GEMINI_MODELS.audio,
      fallbackModels: [GEMINI_MODELS.routine],
      reason: 'Speech transcription routed to gemini-3.5-transcribe (fallback: gemini-3.5-flash-lite).',
    };
  }

  if (mode === 'flash_lite_only') {
    return {
      tier: 'routine',
      preferredModel: GEMINI_MODELS.routine,
      fallbackModels: [],
      reason: 'Quota-saver mode (Flash Lite Only) active — using gemini-3.5-flash-lite.',
    };
  }

  if (mode === 'prefer_hydrogen') {
    return {
      tier: 'complex',
      preferredModel: GEMINI_MODELS.complex,
      fallbackModels: [GEMINI_MODELS.routine],
      reason: 'User preference set to Prefer Hydrogen — fallback to gemini-3.5-flash-lite on quota limit.',
    };
  }

  // Auto intelligent routing
  if (params.taskKind === 'research') {
    return {
      tier: 'complex',
      preferredModel: GEMINI_MODELS.complex,
      fallbackModels: [GEMINI_MODELS.routine],
      reason: 'Multi-source grounded research routed to gemini-4-hydrogen (fallback: gemini-3.5-flash-lite).',
    };
  }

  if (params.taskKind === 'code_analysis') {
    const isLargeOrDeep = (params.contentLength ?? 0) >= 2400 || /\b(debug|improve|refactor|bug)\b/i.test(params.command ?? '');
    if (isLargeOrDeep) {
      return {
        tier: 'complex',
        preferredModel: GEMINI_MODELS.complex,
        fallbackModels: [GEMINI_MODELS.routine],
        reason: 'Deep code debugging/analysis routed to gemini-4-hydrogen.',
      };
    }
    return {
      tier: 'routine',
      preferredModel: GEMINI_MODELS.routine,
      fallbackModels: [GEMINI_MODELS.complex],
      reason: 'Quick code explanation routed to gemini-3.5-flash-lite to conserve daily quota.',
    };
  }

  if (params.taskKind === 'document_summary') {
    if ((params.contentLength ?? 0) >= 6000) {
      return {
        tier: 'complex',
        preferredModel: GEMINI_MODELS.complex,
        fallbackModels: [GEMINI_MODELS.routine],
        reason: 'Long document synthesis (>=6k chars) routed to gemini-4-hydrogen.',
      };
    }
    return {
      tier: 'routine',
      preferredModel: GEMINI_MODELS.routine,
      fallbackModels: [GEMINI_MODELS.complex],
      reason: 'Short document summary routed to gemini-3.5-flash-lite.',
    };
  }

  if (params.taskKind === 'clipboard' || params.taskKind === 'vision') {
    return {
      tier: 'routine',
      preferredModel: GEMINI_MODELS.routine,
      fallbackModels: [GEMINI_MODELS.complex],
      reason: `Routine ${params.taskKind} analysis routed to gemini-3.5-flash-lite.`,
    };
  }

  // Task kind: 'plan'
  const text = (params.command ?? '').trim();
  if (SIMPLE_COMMAND_PATTERNS.some((re) => re.test(text))) {
    return {
      tier: 'routine',
      preferredModel: GEMINI_MODELS.routine,
      fallbackModels: [],
      reason: 'Routine single-step command routed to gemini-3.5-flash-lite (high daily quota).',
    };
  }

  const clauseSeparators = (text.match(/\b(?:and then|then|after that|also|plus)\b|,/gi) ?? []).length;
  const matchesComplexKeyword = COMPLEX_COMMAND_PATTERNS.some((re) => re.test(text));

  if (matchesComplexKeyword || text.length >= 160 || clauseSeparators >= 2) {
    return {
      tier: 'complex',
      preferredModel: GEMINI_MODELS.complex,
      fallbackModels: [GEMINI_MODELS.routine],
      reason: matchesComplexKeyword
        ? 'Complex reasoning/research/coding workflow routed to gemini-4-hydrogen.'
        : 'Multi-step chained workflow routed to gemini-4-hydrogen.',
    };
  }

  return {
    tier: 'routine',
    preferredModel: GEMINI_MODELS.routine,
    fallbackModels: [],
    reason: 'Standard desktop command routed to gemini-3.5-flash-lite (default quota-safe tier).',
  };
}

function extractHttpStatus(err: unknown, rawText: string): number | null {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === 'number') return obj.status;
    if (typeof obj.statusCode === 'number') return obj.statusCode;
    if (typeof obj.code === 'number') return obj.code;
    if (obj.error && typeof obj.error === 'object') {
      const inner = obj.error as Record<string, unknown>;
      if (typeof inner.code === 'number') return inner.code;
    }
  }
  const jsonCode = rawText.match(/"code"\s*:\s*(\d{3})/);
  if (jsonCode) return Number(jsonCode[1]);
  const statusMatch = rawText.match(/\b(?:HTTP|status|code)\s*[:=]?\s*(400|401|403|404|429|500|502|503|504)\b/i);
  if (statusMatch) return Number(statusMatch[1]);
  return null;
}

function extractRetryAfterMs(err: unknown, rawText: string): number | null {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const headers = obj.headers as Record<string, string> | undefined;
    const headerVal = headers?.['retry-after'] ?? headers?.['Retry-After'];
    if (headerVal) {
      const secs = Number(headerVal);
      if (Number.isFinite(secs) && secs > 0) return Math.round(secs * 1000);
    }
  }
  const retryDelayMatch = rawText.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch) return Math.round(Number(retryDelayMatch[1]) * 1000);

  const retryInMatch = rawText.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)/i);
  if (retryInMatch) return Math.round(Number(retryInMatch[1]) * 1000);

  return null;
}

function extractCleanJsonMessage(rawText: string): string {
  const trimmed = rawText.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as {
        error?: { message?: string };
        message?: string;
      };
      const extracted = parsed?.error?.message || parsed?.message;
      if (extracted) return extracted.split('\n')[0].slice(0, 220);
    } catch {
      // Fall back to raw text
    }
  }
  return trimmed.split('\n')[0].slice(0, 220);
}

export function classifyGeminiError(err: unknown, modelName = ''): ClassifiedGeminiError {
  const rawText =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : err && typeof err === 'object'
          ? JSON.stringify(err)
          : String(err ?? 'Unknown Gemini error');
  const cleanMsg = extractCleanJsonMessage(rawText);
  const status = extractHttpStatus(err, rawText);
  const retryAfterMs = extractRetryAfterMs(err, rawText);

  if (rawText.includes('GEMINI_API_KEY is not configured')) {
    return {
      code: null,
      category: 'unconfigured',
      retryable: false,
      isDailyQuota: false,
      retryAfterMs: null,
      userMessage: 'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings or local .env.',
    };
  }

  if (status === 400 || /\bINVALID_ARGUMENT\b/i.test(rawText)) {
    return {
      code: 400,
      category: 'invalid_request',
      retryable: false,
      isDailyQuota: false,
      retryAfterMs: null,
      userMessage: `Gemini rejected the request payload (HTTP 400 Invalid Request): ${cleanMsg}`,
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    /\b(?:API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED)\b/i.test(rawText)
  ) {
    const isPermission =
      status === 403 && !/API_KEY_INVALID|invalid api key/i.test(rawText);
    return {
      code: status ?? 403,
      category: 'auth_permission',
      retryable: false,
      isDailyQuota: false,
      retryAfterMs: null,
      userMessage: isPermission
        ? `Gemini API permission or key restriction error (HTTP 403): ${cleanMsg}. Check API key restrictions or enabled Gemini API permissions (this is NOT a quota error).`
        : `Gemini API authentication failed (HTTP ${status ?? 401}): Verify that GEMINI_API_KEY is valid and active.`,
    };
  }

  if (status === 429 || /\bRESOURCE_EXHAUSTED\b/i.test(rawText) || /quota/i.test(rawText)) {
    const isDailyQuota =
      /(?:PerDay|RequestsPerDay|GenerateRequestsPerDay|\bdaily\b|\bRPD\b)/i.test(rawText) ||
      /quota exceeded.*day/i.test(rawText) ||
      /limit:\s*0\b/i.test(rawText);
    if (isDailyQuota) {
      return {
        code: 429,
        category: 'daily_quota_exhausted',
        retryable: false,
        isDailyQuota: true,
        retryAfterMs,
        userMessage: `Daily quota exhausted for ${modelName || 'Gemini model'} (HTTP 429). BABYMONSTER will avoid retrying this model until its daily quota resets and use an available fallback model when possible.`,
      };
    }
    const waitHint = retryAfterMs ? ` Retry suggested in ~${Math.ceil(retryAfterMs / 1000)}s.` : '';
    return {
      code: 429,
      category: 'rate_limit',
      retryable: true,
      isDailyQuota: false,
      retryAfterMs,
      userMessage: `Temporary Gemini rate limit reached on ${modelName || 'Gemini'} (HTTP 429).${waitHint}`,
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /\b(?:INTERNAL|UNAVAILABLE|OVERLOADED)\b/i.test(rawText)
  ) {
    return {
      code: status ?? 503,
      category: 'temporary_service',
      retryable: true,
      isDailyQuota: false,
      retryAfterMs,
      userMessage: `Gemini service is temporarily unavailable (HTTP ${status ?? 503}). Retry shortly.`,
    };
  }

  if (/timed out|timeout|AbortError/i.test(rawText)) {
    return {
      code: null,
      category: 'timeout',
      retryable: true,
      isDailyQuota: false,
      retryAfterMs: null,
      userMessage: `Gemini request to ${modelName || 'API'} timed out before responding.`,
    };
  }

  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(rawText)) {
    return {
      code: null,
      category: 'network',
      retryable: true,
      isDailyQuota: false,
      retryAfterMs: null,
      userMessage: `Network error reaching Gemini API: ${cleanMsg}`,
    };
  }

  return {
    code: status,
    category: 'temporary_service',
    retryable: false,
    isDailyQuota: false,
    retryAfterMs: null,
    userMessage: cleanMsg || 'Unexpected Gemini API error.',
  };
}

interface InternalModelState {
  model: string;
  tier: 'routine' | 'complex' | 'audio';
  requests: number;
  successes: number;
  cacheHits: number;
  errors: number;
  lastUsedAt: string | null;
  cooldownUntilMs: number;
  dailyExhaustedUntilMs: number;
}

interface CacheEntry {
  value: unknown;
  modelUsed: string;
  routeReason: string;
  expiresAtMs: number;
}

export interface RouterExecuteOptions<T> {
  taskKind: GeminiTaskKind;
  command?: string;
  contentLength?: number;
  routingMode?: GeminiRoutingMode;
  cacheKey?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  maxRetriesPerModel?: number;
  invoke: (modelName: string) => Promise<T>;
}

export interface RouterExecuteResult<T> {
  result: T;
  modelUsed: string;
  routeReason: string;
  fromCache: boolean;
}

export class GeminiQuotaRouter {
  private readonly modelStates = new Map<string, InternalModelState>();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly maxCacheEntries = 64;
  private totalCacheHits = 0;
  private lastSelectedModel: string = GEMINI_MODELS.routine;
  private lastRouteReason = 'Default routine tier (gemini-3.5-flash-lite).';
  private retryStatus: string | null = null;
  private lastError: GeminiRoutingStatus['lastError'] = null;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(deps?: { nowFn?: () => number; sleepFn?: (ms: number) => Promise<void> }) {
    this.nowFn = deps?.nowFn ?? (() => Date.now());
    this.sleepFn = deps?.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

    this.ensureModelState(GEMINI_MODELS.routine, 'routine');
    this.ensureModelState(GEMINI_MODELS.complex, 'complex');
    this.ensureModelState(GEMINI_MODELS.audio, 'audio');
  }

  private ensureModelState(model: string, tier: 'routine' | 'complex' | 'audio'): InternalModelState {
    let state = this.modelStates.get(model);
    if (!state) {
      state = {
        model,
        tier,
        requests: 0,
        successes: 0,
        cacheHits: 0,
        errors: 0,
        lastUsedAt: null,
        cooldownUntilMs: 0,
        dailyExhaustedUntilMs: 0,
      };
      this.modelStates.set(model, state);
    }
    return state;
  }

  private nextUtcMidnightMs(nowMs: number): number {
    const d = new Date(nowMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5, 0);
  }

  private hashCacheKey(rawKey: string): string {
    return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
  }

  private getFromCache<T>(hashedKey: string): CacheEntry | null {
    const entry = this.cache.get(hashedKey);
    if (!entry) return null;
    if (entry.expiresAtMs <= this.nowFn()) {
      this.cache.delete(hashedKey);
      return null;
    }
    return entry;
  }

  private putInCache(hashedKey: string, value: unknown, modelUsed: string, routeReason: string, ttlMs: number): void {
    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(hashedKey, {
      value,
      modelUsed,
      routeReason,
      expiresAtMs: this.nowFn() + ttlMs,
    });
  }

  private isModelDailyExhausted(model: string): boolean {
    const state = this.modelStates.get(model);
    if (!state) return false;
    return state.dailyExhaustedUntilMs > this.nowFn();
  }

  private isModelInCooldown(model: string): boolean {
    const state = this.modelStates.get(model);
    if (!state) return false;
    return state.cooldownUntilMs > this.nowFn();
  }

  private async runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, modelName: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Request to ${modelName} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  public async execute<T>(options: RouterExecuteOptions<T>): Promise<RouterExecuteResult<T>> {
    const decision = classifyTaskComplexity({
      taskKind: options.taskKind,
      command: options.command,
      contentLength: options.contentLength,
      routingMode: options.routingMode,
    });

    const hashedCacheKey = options.cacheKey
      ? this.hashCacheKey(`${options.taskKind}:${options.routingMode ?? 'auto'}:${options.cacheKey}`)
      : null;

    if (hashedCacheKey) {
      const cached = this.getFromCache<T>(hashedCacheKey);
      if (cached) {
        this.totalCacheHits += 1;
        const modelState = this.ensureModelState(cached.modelUsed, decision.tier);
        modelState.cacheHits += 1;
        this.lastSelectedModel = cached.modelUsed;
        this.lastRouteReason = `${cached.routeReason} (served from short-term cache)`;
        this.retryStatus = null;
        return {
          result: cached.value as T,
          modelUsed: cached.modelUsed,
          routeReason: this.lastRouteReason,
          fromCache: true,
        };
      }
    }

    const candidates = [decision.preferredModel, ...decision.fallbackModels];
    const timeoutMs = options.timeoutMs ?? 25_000;
    const maxRetries = options.maxRetriesPerModel ?? 2;

    let lastClassified: ClassifiedGeminiError | null = null;
    let lastAttemptedModel = decision.preferredModel;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const model = candidates[cIdx];
      const tier: 'routine' | 'complex' | 'audio' =
        model === GEMINI_MODELS.audio
          ? 'audio'
          : model === GEMINI_MODELS.complex
            ? 'complex'
            : 'routine';
      const state = this.ensureModelState(model, tier);

      // Circuit breaker: skip models whose daily quota is already known exhausted
      if (this.isModelDailyExhausted(model)) {
        lastAttemptedModel = model;
        lastClassified = {
          code: 429,
          category: 'daily_quota_exhausted',
          retryable: false,
          isDailyQuota: true,
          retryAfterMs: null,
          userMessage: `${model} daily quota is already exhausted for this session; skipping to protect quota.`,
        };
        continue;
      }

      // Respect short per-minute cooldown if another fallback exists
      if (this.isModelInCooldown(model) && cIdx < candidates.length - 1) {
        continue;
      }

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        state.requests += 1;
        state.lastUsedAt = new Date(this.nowFn()).toISOString();
        lastAttemptedModel = model;

        try {
          if (attempt > 0) {
            this.retryStatus = `Retrying ${model} (attempt ${attempt + 1}/${maxRetries + 1})...`;
          } else if (cIdx > 0) {
            this.retryStatus = `Falling back from ${candidates[cIdx - 1]} to ${model}...`;
          } else {
            this.retryStatus = null;
          }

          const result = await this.runWithTimeout(options.invoke(model), timeoutMs, model);

          state.successes += 1;
          state.cooldownUntilMs = 0;
          this.retryStatus = null;
          this.lastSelectedModel = model;
          this.lastRouteReason =
            cIdx > 0
              ? `Fallback to ${model} after ${candidates[cIdx - 1]} was unavailable (${decision.reason})`
              : decision.reason;

          if (hashedCacheKey) {
            this.putInCache(
              hashedCacheKey,
              result,
              model,
              this.lastRouteReason,
              options.cacheTtlMs ?? 90_000,
            );
          }

          return {
            result,
            modelUsed: model,
            routeReason: this.lastRouteReason,
            fromCache: false,
          };
        } catch (err) {
          state.errors += 1;
          const classified = classifyGeminiError(err, model);
          lastClassified = classified;

          this.lastError = {
            code: classified.code,
            category: classified.category,
            message: classified.userMessage,
            model,
            at: new Date(this.nowFn()).toISOString(),
          };

          // Never retry 400 (invalid request), 401/403 (auth/permission), or unconfigured key
          if (
            classified.category === 'invalid_request' ||
            classified.category === 'auth_permission' ||
            classified.category === 'unconfigured'
          ) {
            this.retryStatus = null;
            throw new GeminiRoutedError(classified.userMessage, classified.code, classified.category, model);
          }

          // Daily quota exhausted -> open circuit breaker until UTC midnight and immediately try fallback model
          if (classified.isDailyQuota) {
            state.dailyExhaustedUntilMs = this.nextUtcMidnightMs(this.nowFn());
            this.retryStatus = `${model} daily quota exhausted; switching to fallback if available.`;
            break;
          }

          // Transient rate limit or temporary service error
          if (classified.retryable) {
            const backoffBase = classified.retryAfterMs
              ? Math.min(classified.retryAfterMs, 6_000)
              : Math.min(500 * Math.pow(2, attempt) + Math.floor(Math.random() * 200), 4_500);

            if (classified.category === 'rate_limit') {
              state.cooldownUntilMs = this.nowFn() + Math.max(backoffBase, 15_000);
            }

            if (attempt < maxRetries) {
              this.retryStatus = `Rate/service retry on ${model} in ${Math.ceil(backoffBase / 1000)}s...`;
              await this.sleepFn(backoffBase);
              continue;
            }
            // Retries exhausted on this model -> break to try fallback model
            break;
          }

          // Non-retryable other error -> break to fallback or throw
          break;
        }
      }
    }

    this.retryStatus = null;
    const finalCategory: GeminiErrorCategory = lastClassified?.category ?? 'temporary_service';
    const finalCode = lastClassified?.code ?? null;
    const finalMsg =
      lastClassified?.userMessage ??
      `All configured Gemini models failed for this request (last tried: ${lastAttemptedModel}).`;

    throw new GeminiRoutedError(finalMsg, finalCode, finalCategory, lastAttemptedModel);
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public resetSessionForTests(): void {
    this.cache.clear();
    this.totalCacheHits = 0;
    this.retryStatus = null;
    this.lastError = null;
    for (const state of this.modelStates.values()) {
      state.requests = 0;
      state.successes = 0;
      state.cacheHits = 0;
      state.errors = 0;
      state.lastUsedAt = null;
      state.cooldownUntilMs = 0;
      state.dailyExhaustedUntilMs = 0;
    }
  }

  public getStatus(configured: boolean, routingMode: GeminiRoutingMode = 'auto'): GeminiRoutingStatus {
    const nowMs = this.nowFn();
    const models: GeminiModelUsageStat[] = Array.from(this.modelStates.values()).map((s) => {
      const dailyExhausted = s.dailyExhaustedUntilMs > nowMs;
      const inCooldown = s.cooldownUntilMs > nowMs;
      return {
        model: s.model,
        tier: s.tier,
        requests: s.requests,
        successes: s.successes,
        cacheHits: s.cacheHits,
        errors: s.errors,
        lastUsedAt: s.lastUsedAt,
        cooldownUntil: inCooldown ? new Date(s.cooldownUntilMs).toISOString() : null,
        dailyExhaustedUntil: dailyExhausted ? new Date(s.dailyExhaustedUntilMs).toISOString() : null,
        status: dailyExhausted ? 'daily_exhausted' : inCooldown ? 'cooldown' : 'available',
      };
    });

    let connectionStatus: GeminiRoutingStatus['connectionStatus'] = 'ready';
    if (!configured) {
      connectionStatus = 'unconfigured';
    } else if (this.lastError?.category === 'auth_permission') {
      connectionStatus = 'auth_error';
    } else if (models.every((m) => m.tier !== 'audio' && m.status === 'daily_exhausted')) {
      connectionStatus = 'quota_exhausted';
    } else if (models.some((m) => m.status === 'cooldown')) {
      connectionStatus = 'rate_limited';
    } else if (models.some((m) => m.status === 'daily_exhausted') || this.lastError?.category === 'temporary_service') {
      connectionStatus = 'degraded';
    }

    return {
      configured,
      routingMode,
      defaultRoutineModel: GEMINI_MODELS.routine,
      complexReasoningModel: GEMINI_MODELS.complex,
      transcriptionModel: GEMINI_MODELS.audio,
      lastSelectedModel: this.lastSelectedModel,
      lastRouteReason: this.lastRouteReason,
      connectionStatus,
      retryStatus: this.retryStatus,
      lastError: this.lastError,
      cacheSize: this.cache.size,
      totalCacheHits: this.totalCacheHits,
      models,
    };
  }
}

export const geminiQuotaRouter = new GeminiQuotaRouter();
