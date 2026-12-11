import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGeminiError,
  classifyTaskComplexity,
  GEMINI_MODELS,
  GeminiQuotaRouter,
  GeminiRoutedError,
} from './geminiRouter';

test('classifyTaskComplexity routes routine commands to gemini-3.5-flash-lite and complex/research/audio appropriately', () => {
  const greeting = classifyTaskComplexity({ taskKind: 'plan', command: 'Hello BABYMONSTER' });
  assert.equal(greeting.preferredModel, GEMINI_MODELS.routine);
  assert.equal(greeting.tier, 'routine');

  const simpleApp = classifyTaskComplexity({ taskKind: 'plan', command: 'Open Chrome' });
  assert.equal(simpleApp.preferredModel, GEMINI_MODELS.routine);

  const systemToggle = classifyTaskComplexity({ taskKind: 'plan', command: 'Turn on Wi-Fi' });
  assert.equal(systemToggle.preferredModel, GEMINI_MODELS.routine);

  const research = classifyTaskComplexity({
    taskKind: 'plan',
    command: 'Research the best Android development technologies and create a comparison report',
  });
  assert.equal(research.preferredModel, GEMINI_MODELS.complex);
  assert.ok(research.fallbackModels.includes(GEMINI_MODELS.routine));

  const codeDebug = classifyTaskComplexity({
    taskKind: 'code_analysis',
    command: 'Debug the race condition and refactor',
    contentLength: 3200,
  });
  assert.equal(codeDebug.preferredModel, GEMINI_MODELS.complex);

  const audio = classifyTaskComplexity({ taskKind: 'audio' });
  assert.equal(audio.preferredModel, GEMINI_MODELS.audio);
  assert.ok(audio.fallbackModels.includes(GEMINI_MODELS.routine));

  // Quota-saver override always uses flash-lite for text tasks
  const quotaSaver = classifyTaskComplexity({
    taskKind: 'research',
    command: 'Deep dive into Rust vs Go',
    routingMode: 'flash_lite_only',
  });
  assert.equal(quotaSaver.preferredModel, GEMINI_MODELS.routine);
});

test('classifyGeminiError distinguishes 400, 401/403 permission (NOT quota), 429 RPM, 429 RPD daily exhaustion, 503, and timeout', () => {
  const badReq = classifyGeminiError({ status: 400, message: 'INVALID_ARGUMENT: malformed tool call' });
  assert.equal(badReq.code, 400);
  assert.equal(badReq.category, 'invalid_request');
  assert.equal(badReq.retryable, false);

  const forbidden = classifyGeminiError({ status: 403, message: 'PERMISSION_DENIED: API key referrer restriction' });
  assert.equal(forbidden.code, 403);
  assert.equal(forbidden.category, 'auth_permission');
  assert.equal(forbidden.isDailyQuota, false);
  assert.equal(forbidden.retryable, false);
  assert.ok(forbidden.userMessage.includes('NOT a quota error'));

  const rpm = classifyGeminiError({
    status: 429,
    message: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Rate limit exceeded. Retry in 2s."}}',
  });
  assert.equal(rpm.code, 429);
  assert.equal(rpm.category, 'rate_limit');
  assert.equal(rpm.isDailyQuota, false);
  assert.equal(rpm.retryable, true);
  assert.equal(rpm.retryAfterMs, 2000);

  const rpd = classifyGeminiError({
    status: 429,
    message: 'Quota exceeded for quota metric GenerateRequestsPerDayPerProjectPerModel-FreeTier',
  }, GEMINI_MODELS.complex);
  assert.equal(rpd.code, 429);
  assert.equal(rpd.category, 'daily_quota_exhausted');
  assert.equal(rpd.isDailyQuota, true);
  assert.equal(rpd.retryable, false);

  const unavailable = classifyGeminiError({ status: 503, message: 'UNAVAILABLE: model overloaded' });
  assert.equal(unavailable.code, 503);
  assert.equal(unavailable.category, 'temporary_service');
  assert.equal(unavailable.retryable, true);

  const timeout = classifyGeminiError(new Error('Request timed out after 25000ms'));
  assert.equal(timeout.category, 'timeout');
  assert.equal(timeout.retryable, true);
});

test('GeminiQuotaRouter caches repeat prompts, retries transient 429/503 with backoff, and opens daily circuit breaker with Flash Lite fallback', async () => {
  let fakeNow = Date.UTC(2026, 11, 10, 12, 0, 0);
  const sleeps: number[] = [];
  const router = new GeminiQuotaRouter({
    nowFn: () => fakeNow,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });

  // 1. Short-term cache prevents duplicate calls for identical routine prompts
  let routineCalls = 0;
  const first = await router.execute({
    taskKind: 'plan',
    command: 'Open Chrome',
    cacheKey: 'open chrome',
    invoke: async () => {
      routineCalls += 1;
      return 'opened';
    },
  });
  const second = await router.execute({
    taskKind: 'plan',
    command: 'Open Chrome',
    cacheKey: 'open chrome',
    invoke: async () => {
      routineCalls += 1;
      return 'should-not-run';
    },
  });
  assert.equal(routineCalls, 1);
  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
  assert.equal(second.modelUsed, GEMINI_MODELS.routine);

  // 2. Transient 503 retries and succeeds on 2nd attempt
  let transientAttempts = 0;
  const recovered = await router.execute({
    taskKind: 'plan',
    command: 'Turn on Bluetooth',
    invoke: async () => {
      transientAttempts += 1;
      if (transientAttempts === 1) {
        throw { status: 503, message: 'UNAVAILABLE: temporary overload' };
      }
      return 'bluetooth-ok';
    },
  });
  assert.equal(transientAttempts, 2);
  assert.equal(recovered.result, 'bluetooth-ok');
  assert.ok(sleeps.length >= 1);

  // 3. Daily 429 on gemini-4-hydrogen immediately falls back to gemini-3.5-flash-lite and trips circuit breaker
  const invokedModels: string[] = [];
  const fallbackRes = await router.execute({
    taskKind: 'research',
    command: 'Research Android Jetpack Compose vs Flutter',
    invoke: async (model) => {
      invokedModels.push(model);
      if (model === GEMINI_MODELS.complex) {
        throw {
          status: 429,
          message: 'RESOURCE_EXHAUSTED: GenerateRequestsPerDay quota exceeded',
        };
      }
      return `answered-by-${model}`;
    },
  });
  assert.deepEqual(invokedModels, [GEMINI_MODELS.complex, GEMINI_MODELS.routine]);
  assert.equal(fallbackRes.modelUsed, GEMINI_MODELS.routine);
  assert.equal(fallbackRes.result, `answered-by-${GEMINI_MODELS.routine}`);

  // Subsequent complex call skips exhausted Hydrogen completely (circuit breaker active!)
  const secondComplexModels: string[] = [];
  await router.execute({
    taskKind: 'research',
    command: 'Research TypeScript 6 compiler changes',
    invoke: async (model) => {
      secondComplexModels.push(model);
      return 'ok';
    },
  });
  assert.deepEqual(secondComplexModels, [GEMINI_MODELS.routine]);

  const status = router.getStatus(true, 'auto');
  const hydrogenStat = status.models.find((m) => m.model === GEMINI_MODELS.complex);
  assert.equal(hydrogenStat?.status, 'daily_exhausted');
  assert.equal(status.totalCacheHits, 1);
});

test('GeminiQuotaRouter fails immediately on 403 auth/permission without retries or blaming quota', async () => {
  const router = new GeminiQuotaRouter({ sleepFn: async () => {} });
  let attempts = 0;

  await assert.rejects(
    async () => {
      await router.execute({
        taskKind: 'plan',
        command: 'Open Notepad',
        invoke: async () => {
          attempts += 1;
          throw { status: 403, message: 'PERMISSION_DENIED: API key restriction' };
        },
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof GeminiRoutedError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.category, 'auth_permission');
      return true;
    },
  );

  assert.equal(attempts, 1);
  assert.equal(router.getStatus(true, 'auto').connectionStatus, 'auth_error');
});
