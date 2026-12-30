import { convexTest } from 'convex-test';
import { beforeEach, expect, test, vi } from 'vitest';
import schema from './schema';
import { rateLimiter as limits } from './limits';
import { api, internal } from './_generated/api';
import { parseTemporalExpression } from '../api/src/temporal/index';
import rateLimiter from '@convex-dev/rate-limiter/test';
import { DAY } from '@convex-dev/rate-limiter';
import { guestModelFetch } from './temporal';
import { admitWithConflictRetries } from './admission';
import { ConvexError } from 'convex/values';
import type { TemporalParseResponse } from '../api/src/temporal/types';

vi.mock('../api/src/temporal/index', () => ({ parseTemporalExpression: vi.fn() }));
const modules = import.meta.glob('./**/*.ts');
const args = { text: 'tmrw at seventeen hundred', tz: 'America/Indianapolis', now: '2026-11-18T21:18:11.689Z', requestId: 'test-request' };
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key'); vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '20000'); });

test('retries rolled-back admission conflicts and leaves quota and transport failures alone', async () => {
  const conflict = new Error('Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry.');
  vi.useFakeTimers();
  try {
    const admit = vi.fn<() => Promise<null>>().mockRejectedValueOnce(conflict).mockResolvedValueOnce(null);
    const successful = expect(admitWithConflictRetries(admit)).resolves.toBeNull();
    await vi.runAllTimersAsync();
    await successful;
    expect(admit).toHaveBeenCalledTimes(2);

    const ongoing = vi.fn<() => Promise<null>>().mockRejectedValue(conflict);
    const throttled = expect(admitWithConflictRetries(ongoing)).rejects.toMatchObject({ data: { code: 'rate_limited' } });
    await vi.runAllTimersAsync();
    await throttled;
    expect(ongoing).toHaveBeenCalledTimes(5);

    for (const failure of [new ConvexError({ code: 'shared_limit' }), new Error('transport disconnected')]) {
      const noRetry = vi.fn<() => Promise<null>>().mockRejectedValue(failure);
      await expect(admitWithConflictRetries(noRetry)).rejects.toBe(failure);
      expect(noRetry).toHaveBeenCalledOnce();
    }
  } finally {
    vi.useRealTimers();
  }
});

test('rejects unauthenticated and invalid requests before calling OpenAI', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  await expect(t.action(api.temporal.parse, args)).rejects.toThrow('Sign in');
  const user = t.withIdentity({ subject: 'user-a', issuer: 'https://clerk.example' });
  for (const invalid of [{ text: '' }, { text: 'x'.repeat(16385) }, { tz: 'invalid/zone' }, { now: 'bad-time' }, { now: '2026-02-30T12:00:00Z' }, { requestId: '' }]) {
    await expect(user.action(api.temporal.parse, { ...args, ...invalid })).rejects.toThrow();
  }
  expect(parseTemporalExpression).not.toHaveBeenCalled();
});

const installId = '0475ca35-260e-49be-93ef-8de18415edc6';
const guestArgs = { ...args, text: 'easter', installId };
const guestResult: TemporalParseResponse = {
  status: 'resolved', epoch: 1806249600, confidence: 1, method: 'agent+plan',
  assumptions: [], ambiguity: [], validation: { passed: true, warnings: [], checks: [] },
};

test('anonymous warmup shares one Node start per 30 seconds without using parse quotas or calling a model', async () => {
  vi.stubEnv('OPENAI_API_KEY', undefined);
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '0');
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.useFakeTimers();
  try {
    const scheduled = () => t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
    await expect(t.mutation(api.limits.prewarm, {})).resolves.toBeNull();
    await expect(t.withIdentity({ subject: 'warm-test' }).mutation(api.limits.prewarm, {})).resolves.toBeNull();
    expect(await scheduled()).toMatchObject([{ name: 'temporal:warm', args: [{}] }]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.advanceTimersByTime(30_000);
    await t.mutation(api.limits.prewarm, {});
    expect((await scheduled()).filter(row => row.state.kind === 'pending')).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  } finally { vi.useRealTimers(); }
  expect(parseTemporalExpression).not.toHaveBeenCalled();
  await t.run(async ctx => {
    for (const table of ['guestBudget', 'guestInstalls', 'usage', 'users'] as const) {
      expect(await ctx.db.query(table).first()).toBeNull();
    }
  });
});

test.each([undefined, 'true', 'false', 'invalid'])('selects the %s compact setting on the relay without lowering verification effort', async setting => {
  vi.stubEnv('TEMPORAL_COMPACT_PLAN_STEPS', setting);
  vi.stubEnv('TEMPORAL_FAST_SERVICE_TIER', setting);
  vi.stubEnv('TEMPORAL_DECISION_VERIFIER', setting);
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  try {
    await t.action(api.temporal.parse, guestArgs);
    const options = vi.mocked(parseTemporalExpression).mock.calls[0][0];
    expect(options.features?.compactPlanSteps).toBe(setting === 'true');
    expect(options.features?.fastServiceTier).toBe(setting === 'true');
    expect(options.features?.decisionVerifier).toBe(setting === 'true');
    expect(options.maxModelRequests).toBe(4);
    expect(options.features?.fastFirstPlan).toBeFalsy();
    expect(options.openaiReasoningEffort).toBe('low');
  } finally { vi.unstubAllEnvs(); }
});

test.each([
  ['TEMPORAL_COMPACT_PLAN_STEPS', 'compactPlanSteps'],
  ['TEMPORAL_FAST_SERVICE_TIER', 'fastServiceTier'],
  ['TEMPORAL_DECISION_VERIFIER', 'decisionVerifier'],
] as const)('enables only %s for signed-in requests', async (setting, feature) => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  vi.stubEnv('TEMPORAL_COMPACT_PLAN_STEPS', undefined);
  vi.stubEnv('TEMPORAL_FAST_SERVICE_TIER', undefined);
  vi.stubEnv('TEMPORAL_DECISION_VERIFIER', undefined);
  vi.stubEnv(setting, 'true');
  try {
    await t.withIdentity({ subject: 'flag-test' }).action(api.temporal.parse, args);
    const options = vi.mocked(parseTemporalExpression).mock.calls[0][0];
    expect(options.features).toMatchObject({
      compactPlanSteps: false, fastServiceTier: false, decisionVerifier: false, [feature]: true,
    });
    expect(options.openaiReasoningEffort).toBe('low');
    expect(options.openaiFetch).toBeUndefined();
    expect(options.maxModelRequests).toBeUndefined();
  } finally { vi.unstubAllEnvs(); }
});

test('rejects disabled and malformed guest requests ahead of Luna', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  await expect(t.query(api.limits.guestFallbackEnabled)).resolves.toBe(true);
  await expect(t.action(api.temporal.parse, { ...guestArgs, installId: installId + '\n' })).rejects.toMatchObject({ data: { code: 'guest_invalid' } });
  await expect(t.action(api.temporal.parse, { ...guestArgs, text: 'x'.repeat(1025) })).rejects.toMatchObject({ data: { code: 'guest_input_limit' } });
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '');
  await expect(t.query(api.limits.guestFallbackEnabled)).resolves.toBe(false);
  await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'sign_in_required' } });
  expect(parseTemporalExpression).not.toHaveBeenCalled();
});

test('gives signed-out installs a Luna burst of ten and meters guests separately', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  for (let i = 0; i < 10; i++) {
    await expect(t.action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  }
  await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'rate_limited' } });
  expect(parseTemporalExpression).toHaveBeenCalledTimes(10);
  expect(parseTemporalExpression).toHaveBeenCalledWith(expect.objectContaining({ openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'low', openaiFetch: expect.any(Function) }));
  await t.run(async ctx => { expect(await ctx.db.query('users').collect()).toEqual([]); });
});

test('enforces the install, global guest and monthly quotas before Luna', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  await t.run(async ctx => {
    expect((await limits.limit(ctx, 'guestInstallDaily', { key: installId, count: 100 })).ok).toBe(true);
  });
  await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'shared_limit', message: expect.stringContaining('This install') } });
  await t.run(async ctx => { expect((await limits.limit(ctx, 'guestDaily', { count: 10000 })).ok).toBe(true); });
  const another = { ...guestArgs, installId: '210f752b-1dd0-495a-808d-cb999c280d2c' };
  await expect(t.action(api.temporal.parse, another)).rejects.toMatchObject({ data: { code: 'shared_limit', message: expect.stringContaining('shared') } });
  expect(parseTemporalExpression).not.toHaveBeenCalled();
  const monthly = convexTest(schema, modules);
  rateLimiter.register(monthly);
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '1');
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  await expect(monthly.action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  await expect(monthly.action(api.temporal.parse, another)).rejects.toMatchObject({ data: { code: 'shared_limit' } });
  await expect(monthly.withIdentity({ subject: 'guest-budget-proof' }).action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  expect(parseTemporalExpression).toHaveBeenCalledTimes(2);
});

test('new install IDs share a deployment-wide guest burst limit', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  await t.run(async ctx => { expect((await limits.limit(ctx, 'guestGlobalBurst', { count: 100 })).ok).toBe(true); });
  const another = { ...guestArgs, installId: '210f752b-1dd0-495a-808d-cb999c280d2c' };
  for (const request of [guestArgs, another]) {
    await expect(t.action(api.temporal.parse, request)).rejects.toMatchObject({ data: { code: 'shared_limit', message: expect.stringContaining('Try again later') } });
  }
  expect(parseTemporalExpression).not.toHaveBeenCalled();
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  await expect(t.withIdentity({ subject: 'separate-account' }).action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  await t.run(async ctx => { expect(await ctx.db.query('guestBudget').collect()).toEqual([]); });
});

test('paces a small monthly allowance across distinct installs', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '31');
  await t.run(async ctx => {
    const spent = await limits.limit(ctx, 'guestMonthlyPace', {
      config: { kind: 'token bucket', rate: 31, period: 31 * DAY, capacity: 10 },
      count: 10,
    });
    expect(spent.ok).toBe(true);
  });
  await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'shared_limit', message: expect.stringContaining('Try again later') } });
  expect(parseTemporalExpression).not.toHaveBeenCalled();
  await t.run(async ctx => { expect(await ctx.db.query('guestBudget').collect()).toEqual([]); });
});

test('cleans up inactive guest limiter keys without clearing a live install', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const active = '210f752b-1dd0-495a-808d-cb999c280d2c';
  await t.run(async ctx => {
    await ctx.db.insert('guestInstalls', { installId, lastSeenAt: Date.now() - 3 * DAY });
    await ctx.db.insert('guestInstalls', { installId: active, lastSeenAt: Date.now() });
    for (const key of [installId, active]) await limits.limit(ctx, 'guestInstallDaily', { key, count: 5 });
  });
  await t.mutation(internal.limits.pruneGuestInstalls, {});
  await t.run(async ctx => {
    expect((await ctx.db.query('guestInstalls').collect()).map(row => row.installId)).toEqual([active]);
    expect((await limits.getValue(ctx, 'guestInstallDaily', { key: installId })).value).toBe(100);
    expect((await limits.getValue(ctx, 'guestInstallDaily', { key: active })).value).toBe(95);
  });
});

test('bounds paid guest provider requests and output', async () => {
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
  try {
    const send = guestModelFetch();
    const url = 'https://api.openai.com/v1/responses';
    for (let i = 0; i < 4; i++) {
      await send(url, { body: '{}', headers: { 'Content-Length': '2', 'Content-Type': 'application/json' } });
    }
    await expect(send(url, { body: '{}' })).rejects.toThrow('limit exceeded');
    const sizeLimit = vi.fn();
    await expect(guestModelFetch(sizeLimit)(url, { body: 'x'.repeat(65537) })).rejects.toThrow('limit exceeded');
    expect(sizeLimit).toHaveBeenCalledWith('body');
    await expect(guestModelFetch()('https://api.openai.com/v1/chat/completions', { body: '{}' })).rejects.toThrow('Responses API');
    expect(provider).toHaveBeenCalledTimes(4);
    expect(JSON.parse(provider.mock.calls[0]![1]!.body as string)).toMatchObject({ max_output_tokens: 2048 });
    expect(new Headers(provider.mock.calls[0]![1]!.headers).get('content-length')).toBeNull();
    expect(new Headers(provider.mock.calls[0]![1]!.headers).get('content-type')).toBe('application/json');
    const repair = JSON.stringify({ input: 'x'.repeat(40_000) });
    await expect(guestModelFetch(sizeLimit)(url, { body: repair })).resolves.toMatchObject({ status: 200 });
    expect(sizeLimit).toHaveBeenCalledOnce();
    expect(provider).toHaveBeenCalledTimes(5);
    const onLimit = vi.fn();
    await expect(guestModelFetch(onLimit)(url, { body: 'invalid' })).rejects.toThrow('Invalid guest model request JSON');
    expect(onLimit).not.toHaveBeenCalled();
    provider.mockImplementationOnce(async () => Response.json({ incomplete_details: { reason: 'max_output_tokens' } }));
    const response = await guestModelFetch(onLimit)(url, { body: '{}' });
    expect(await response.json()).toEqual({ incomplete_details: { reason: 'max_output_tokens' } });
    expect(onLimit).toHaveBeenCalledOnce();
  } finally { provider.mockRestore(); }
});

test('Decisions shares the guest request count and byte cap without receiving Responses parameters', async () => {
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  try {
    const send = guestModelFetch();
    const url = 'https://api.openai.com/v1/decisions';
    await expect(send('https://example.org/v1/decisions', { body: '{}' })).rejects.toThrow('Decisions API');
    await send(url, { body: '{}' });
    expect(JSON.parse(provider.mock.calls[0][1]!.body as string)).toEqual({});
    for (let i = 0; i < 3; i++) await send('https://api.openai.com/v1/responses', { body: '{}' });
    await expect(send(url, { body: '{}' })).rejects.toThrow('limit exceeded');
    await expect(guestModelFetch()(url, { body: JSON.stringify({ input: '日'.repeat(22_000) }) })).rejects.toThrow('limit exceeded');
    expect(provider).toHaveBeenCalledTimes(4);
  } finally { provider.mockRestore(); }
});

test('relay tier counts reflect the Responses receipt and exclude Decisions', async () => {
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => Response.json({ service_tier: 'fast' }))
    .mockImplementationOnce(async () => Response.json({ service_tier: 'default' }))
    .mockImplementationOnce(async () => Response.json({ answers: [] }));
  try {
    const receipt = vi.fn();
    const send = guestModelFetch(undefined, receipt);
    await send('https://api.openai.com/v1/responses', { body: '{}' });
    await send('https://api.openai.com/v1/responses', { body: JSON.stringify({ service_tier: 'fast' }) });
    await send('https://api.openai.com/v1/decisions', { body: '{}' });
    expect(receipt.mock.calls).toEqual([[true], [false]]);
  } finally { provider.mockRestore(); }
});

test('reports upstream output exhaustion as a guest processing limit', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ incomplete_details: { reason: 'max_output_tokens' } }));
  try {
    vi.mocked(parseTemporalExpression).mockImplementationOnce(async params => {
      await params.openaiFetch!('https://api.openai.com/v1/responses', { body: '{}' });
      return { ...guestResult, epoch: undefined, status: 'failed', validation: { passed: false, checks: [], warnings: [] } };
    });
    await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({
      data: { code: 'guest_model_limit', message: expect.stringContaining('could not finish') },
    });
    vi.mocked(parseTemporalExpression).mockImplementationOnce(async params => {
      await params.openaiFetch!('https://api.openai.com/v1/responses', { body: '{}' });
      return { ...guestResult, epoch: undefined, status: 'needs_clarification', clarificationQuestion: 'Which time zone?' };
    });
    await expect(t.action(api.temporal.parse, guestArgs)).resolves.toMatchObject({
      status: 'needs_clarification', clarificationQuestion: 'Which time zone?',
    });
  } finally { provider.mockRestore(); }
});

test.each([false, true])('sends low reasoning and the output limit in the real Luna SDK request (Fast %s)', async fastServiceTier => {
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify({ error: { message: 'Synthetic provider failure', type: 'invalid_request_error' } }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  ));
  try {
    const real = await vi.importActual<typeof import('../api/src/temporal/index')>('../api/src/temporal/index');
    await real.parseTemporalExpression({
      text: 'easter', timeZone: args.tz, referenceInstant: args.now,
      openaiApiKey: 'synthetic-test-key', openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'low',
      features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true, fastServiceTier },
      openaiFetch: guestModelFetch(),
    }).catch(() => undefined);
    expect(provider).toHaveBeenCalled();
    for (const [url, init] of provider.mock.calls) {
      expect(String(url).endsWith('/responses')).toBe(true);
      expect(JSON.parse(init!.body as string).service_tier).toBe(fastServiceTier ? 'fast' : undefined);
      expect(JSON.parse(init!.body as string)).toMatchObject({
        model: 'gpt-6-luna', reasoning: { effort: 'low' }, max_output_tokens: 2048,
      });
    }
  } finally { provider.mockRestore(); }
}, 15_000);

test('uses Luna low, strips traces, and tracks usage separately for each user', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockResolvedValue({
    status: 'resolved', epoch: 1795125600, confidence: 0.9, method: 'agent+plan',
    assumptions: [], ambiguity: [], validation: { passed: true, checks: [], warnings: [] },
    debug: { inputTokens: 100, outputTokens: 30, trace: [{ index: 0, type: 'llm', name: 'private' }] },
  });
  const a = t.withIdentity({ subject: 'user-a', issuer: 'https://clerk.example' });
  const result = await a.action(api.temporal.parse, args);
  expect(parseTemporalExpression).toHaveBeenCalledWith(expect.objectContaining({ openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'low', features: expect.objectContaining({ planIr: true, deterministicPreflight: false, discordReferenceRouting: true }) }));
  expect(result.debug?.trace).toBeUndefined();
  expect(await a.query(api.usage.mine, {})).toEqual({ requests: 1, inputTokens: 100, outputTokens: 30 });
  const b = t.withIdentity({ subject: 'user-b', issuer: 'https://clerk.example' });
  expect(await b.query(api.usage.mine, {})).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
  expect(await t.query(api.usage.mine, {})).toBeNull();
  await t.run(async ctx => {
    const [usage] = await ctx.db.query('usage').collect();
    expect(usage).not.toHaveProperty('text');
    expect(usage.status).toBe('resolved');
  });
});

test('provider errors stay generic and still record an unsuccessful attempt', async () => {
  const base = convexTest(schema, modules); rateLimiter.register(base);
  const t = base.withIdentity({ subject: 'user-a' });
  vi.mocked(parseTemporalExpression).mockRejectedValue(new Error('private provider error with credential'));
  await expect(t.action(api.temporal.parse, args)).rejects.toThrow('Hosted parsing is unavailable');
  expect(await t.query(api.usage.mine, {})).toEqual({ requests: 1, inputTokens: 0, outputTokens: 0 });
});
test('nonthrowing provider diagnostics and validation details do not cross into the client', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  const privateMessage = 'Incorrect API key sk-synthetic-fragment at private-provider.example';
  vi.mocked(parseTemporalExpression).mockResolvedValue({ status: 'failed', confidence: 0, method: 'fallback', assumptions: [], ambiguity: [privateMessage], clarificationQuestion: privateMessage, validation: { passed: false, warnings: [privateMessage], checks: [] }, debug: { finalValidation: { accepted: false, confidence: 0, reason: privateMessage, missingOrContradictedSignals: [] } } });
  const result = await t.withIdentity({ subject: 'provider-warning' }).action(api.temporal.parse, args);
  expect(JSON.stringify(result)).not.toContain(privateMessage);
  expect(result.validation.warnings).toEqual(['Smart parsing could not verify this expression.']);
  expect(result.debug?.finalValidation).toBeUndefined();
  expect(result.ambiguity).toEqual(['Smart parsing could not verify this expression.']);
  expect(result.clarificationQuestion).toBeUndefined();
});

test('throttles duplicate bursts before model work and isolates accounts', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  const a = t.withIdentity({ subject: 'burst-a' });
  const b = t.withIdentity({ subject: 'burst-b' });
  vi.mocked(parseTemporalExpression).mockResolvedValue({ status: 'failed', confidence: 0, method: 'agent+plan', assumptions: [], ambiguity: [], validation: { passed: false, warnings: [], checks: [] } });
  await a.action(api.temporal.parse, args);
  await a.action(api.temporal.parse, args);
  await a.action(api.temporal.parse, args);
  await expect(a.action(api.temporal.parse, args)).rejects.toThrow('Wait a few seconds');
  expect(parseTemporalExpression).toHaveBeenCalledTimes(3);
  await b.action(api.temporal.parse, args);
  expect(parseTemporalExpression).toHaveBeenCalledTimes(4);
});
test('one account cannot exhaust the reserved signed-in pool', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const a = t.withIdentity({ subject: 'reserved-a' });
  const b = t.withIdentity({ subject: 'reserved-b' });
  await a.run(async ctx => {
    const identity = await ctx.auth.getUserIdentity();
    expect((await limits.limit(ctx, 'fallbackAccountDaily', { key: identity!.tokenIdentifier, count: 25 })).ok).toBe(true);
  });
  await expect(a.action(api.temporal.parse, args)).rejects.toMatchObject({ data: { code: 'shared_limit', reason: 'account_daily_limit', message: expect.stringContaining('Try again tomorrow') } });
  await expect(a.action(api.temporal.parse, { ...guestArgs, text: 'x'.repeat(1025) })).rejects.toMatchObject({ data: { code: 'shared_limit', reason: 'account_daily_limit', message: expect.stringContaining('Try again tomorrow') } });
  expect(parseTemporalExpression).not.toHaveBeenCalled();
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  await expect(b.action(api.temporal.parse, args)).resolves.toMatchObject({ epoch: 1806249600 });
});

test('guest-funded account requests obey the guest limits and count in account usage', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const user = t.withIdentity({ subject: 'guest-funded-a' });
  await user.run(async ctx => {
    const identity = await ctx.auth.getUserIdentity();
    expect((await limits.limit(ctx, 'fallbackAccountDaily', { key: identity!.tokenIdentifier, count: 25 })).ok).toBe(true);
  });
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '0');
  await expect(user.action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  vi.clearAllMocks();
  vi.stubEnv('GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT', '1');
  vi.mocked(parseTemporalExpression).mockResolvedValue(guestResult);
  await expect(user.action(api.temporal.parse, guestArgs)).resolves.toMatchObject({ epoch: 1806249600 });
  await expect(t.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'shared_limit' } });
  await expect(user.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: { code: 'shared_limit', reason: 'account_daily_limit', message: expect.stringContaining('Try again tomorrow') } });
  expect(await user.query(api.usage.mine, {})).toMatchObject({ requests: 2 });
  expect(parseTemporalExpression).toHaveBeenCalledOnce();
  expect(parseTemporalExpression).toHaveBeenCalledWith(expect.objectContaining({ openaiFetch: expect.any(Function) }));
});

test('bounds deployment-wide model calls even across distinct admitted identities', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockResolvedValue({ status: 'failed', confidence: 0, method: 'agent+plan', assumptions: [], ambiguity: [], validation: { passed: false, warnings: [], checks: [] } });
  for (let index = 0; index < 100; index += 1) {
    await t.withIdentity({ subject: `daily-${index}` }).action(api.temporal.parse, args);
  }
  const capped = t.withIdentity({ subject: 'one-more-account' });
  await capped.run(async ctx => {
    const identity = await ctx.auth.getUserIdentity();
    expect((await limits.limit(ctx, 'fallbackAccountDaily', { key: identity!.tokenIdentifier, count: 25 })).ok).toBe(true);
  });
  await expect(capped.action(api.temporal.parse, guestArgs)).rejects.toMatchObject({ data: expect.objectContaining({ code: 'shared_limit' }) });
  await t.run(async ctx => { expect(await ctx.db.query('guestBudget').collect()).toEqual([]); });
  expect(parseTemporalExpression).toHaveBeenCalledTimes(100);
  const rejected = t.withIdentity({subject: 'one-more-account'});
  await rejected.run(async ctx => {
    const identity = await ctx.auth.getUserIdentity();
    const burst = await limits.getValue(ctx, 'fallback', {key: identity!.tokenIdentifier});
    expect(burst.value).toBe(3);
  });
});

test('tracking failure cannot replace a successful validated result', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(parseTemporalExpression).mockResolvedValue({ status: 'resolved', epoch: 1, confidence: 1, method: 'agent+plan', assumptions: [], ambiguity: [], validation: { passed: true, warnings: [], checks: [] }, debug: { inputTokens: 'invalid-counter' as unknown as number } });
  await expect(t.withIdentity({ subject: 'tracking-failure' }).action(api.temporal.parse, args)).resolves.toMatchObject({ status: 'resolved', epoch: 1 });
  expect(warning).toHaveBeenCalled(); warning.mockRestore();
});

test('keeps completed usage when a later provider call fails', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  vi.mocked(parseTemporalExpression).mockImplementation(async params => {
    params.onModelUsage?.({inputTokens: 123, outputTokens: 45});
    params.onModelUsage?.(null);
    throw new Error('later provider failure');
  });
  await expect(t.withIdentity({subject: 'partial-usage'}).action(api.temporal.parse, args)).rejects.toThrow('Hosted parsing is unavailable');
  await t.run(async ctx => {
    const [usage] = await ctx.db.query('usage').collect();
    expect(usage).toMatchObject({inputTokens: 123, outputTokens: 45, usageComplete: false, status: 'error'});
  });
});

test('one account can continue beyond twenty spaced attempts without a personal day-long lockout', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  let now = new Date('2026-11-19T12:00:00Z').getTime();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.mocked(parseTemporalExpression).mockResolvedValue({ status: 'failed', confidence: 0, method: 'agent+plan', assumptions: [], ambiguity: [], validation: { passed: false, warnings: [], checks: [] } });
  try {
    const user = t.withIdentity({subject: 'daily-user'});
    for (let index=0; index<20; index++) { await user.action(api.temporal.parse, args); now += 60_000; }
    await user.action(api.temporal.parse, args);
    expect(parseTemporalExpression).toHaveBeenCalledTimes(21);
    await t.withIdentity({subject: 'another-user'}).action(api.temporal.parse, args);
    expect(parseTemporalExpression).toHaveBeenCalledTimes(22);
  } finally { clock.mockRestore(); }
});

test('drains expired usage across batches while preserving recent rows', async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  vi.useFakeTimers();
  try {
    const now = Date.now();
    vi.setSystemTime(now - 31 * DAY);
    const userId = await t.run(async ctx => {
      const id = await ctx.db.insert('users', { identity: 'backlog', lastSeenAt: now, requests: 251, inputTokens: 0, outputTokens: 0 });
      for (let index = 0; index < 251; index++) {
        await ctx.db.insert('usage', { userId: id, requestId: String(index), model: 'test', status: 'resolved', durationMs: 0, inputLength: 0, inputTokens: 0, outputTokens: 0 });
      }
      return id;
    });
    vi.setSystemTime(now);
    await t.run(async ctx => {
      await ctx.db.insert('usage', { userId, requestId: 'recent', model: 'test', status: 'resolved', durationMs: 0, inputLength: 0, inputTokens: 0, outputTokens: 0 });
    });
    await t.mutation(internal.usage.prune, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.run(async ctx => {
      expect((await ctx.db.query('usage').collect()).map(row => row.requestId)).toEqual(['recent']);
    });
  } finally {
    vi.useRealTimers();
  }
});

test('retains 30 days of attempt rows while preserving lifetime usage totals', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  let now = new Date('2026-10-01T12:00:00Z').getTime();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.mocked(parseTemporalExpression).mockResolvedValue({status:'resolved',epoch:1,confidence:1,method:'agent+plan',assumptions:[],ambiguity:[],validation:{passed:true,warnings:[],checks:[]},debug:{inputTokens:5,outputTokens:2}});
  try {
    const user = t.withIdentity({subject:'retention-user'});
    await user.action(api.temporal.parse,args);
    now += 31*24*60*60*1000;
    await user.action(api.temporal.parse,args);
    expect(await user.query(api.usage.mine,{})).toEqual({requests:2,inputTokens:10,outputTokens:4});
    await t.mutation(internal.usage.prune,{});
    await t.run(async ctx => {expect(await ctx.db.query('usage').collect()).toHaveLength(1);});
    expect(await user.query(api.usage.mine,{})).toEqual({requests:2,inputTokens:10,outputTokens:4});
    expect(parseTemporalExpression).toHaveBeenCalledTimes(2);
  } finally {clock.mockRestore();}
});

test('shared exhaustion recovers with refill instead of waiting for a fixed daily boundary', async () => {
  const t = convexTest(schema, modules); rateLimiter.register(t);
  let now = new Date('2026-11-19T12:00:00Z').getTime();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.mocked(parseTemporalExpression).mockResolvedValue({status:'failed',confidence:0,method:'agent+plan',assumptions:[],ambiguity:[],validation:{passed:false,warnings:[],checks:[]}});
  try {
    for(let i=0;i<100;i++) await t.withIdentity({subject:'refill-'+i}).action(api.temporal.parse,args);
    await expect(t.withIdentity({subject:'before-refill'}).action(api.temporal.parse,args)).rejects.toThrow('shared daily limit');
    now += 15*60*1000;
    await t.withIdentity({subject:'after-refill'}).action(api.temporal.parse,args);
    await expect(t.withIdentity({subject:'no-second-token'}).action(api.temporal.parse,args)).rejects.toThrow('shared daily limit');
    expect(parseTemporalExpression).toHaveBeenCalledTimes(101);
  } finally {clock.mockRestore();}
});

test.each([false, true])('reports the server deadline distinctly, including late parser returns (%s)', async lateReturn => {
  const t=convexTest(schema,modules); rateLimiter.register(t);
  const controller=new AbortController();
  const timeout=vi.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal);
  vi.mocked(parseTemporalExpression).mockImplementation(async params=>{
    expect(params.signal).toBe(controller.signal);
    params.onModelUsage?.({inputTokens:10,outputTokens:2});
    controller.abort(new DOMException('private timeout diagnostic','TimeoutError'));
    if(!lateReturn) throw controller.signal.reason;
    return {status:'resolved',epoch:1,confidence:1,method:'agent+plan',assumptions:[],ambiguity:[],validation:{passed:true,warnings:[],checks:[]}};
  });
  try {
    const user=t.withIdentity({subject:'timeout-user'});
    await expect(user.action(api.temporal.parse,args)).rejects.toMatchObject({data:expect.objectContaining({code:'parse_timeout'})});
    expect(timeout).toHaveBeenCalledWith(30000);
    expect(await user.query(api.usage.mine,{})).toEqual({requests:1,inputTokens:10,outputTokens:2});
    await t.run(async ctx=>{const [usage]=await ctx.db.query('usage').collect();expect(usage.status).toBe('timeout');});
  } finally {timeout.mockRestore();}
});

test('new parser fields and nested diagnostics stay private by default',async()=>{
  const t=convexTest(schema,modules);rateLimiter.register(t);
  const canonical={isoInstant:'2026-01-01T00:00:00Z',zonedDateTime:'2026-01-01T00:00:00+00:00[UTC]',timeZone:'UTC',precision:'datetime' as const,privateField:'private-diagnostic'};
  const range={start:{epoch:1,suggestedFormatIndex:4,canonical,privateField:'private-diagnostic'},end:{epoch:2,suggestedFormatIndex:4,canonical},discord:'<t:1:f> - <t:2:f>',privateField:'private-diagnostic'};
  const raw={status:'resolved' as const,kind:'time_range' as const,range,confidence:1,method:'agent+plan' as const,assumptions:['private-diagnostic'],ambiguity:[],validation:{passed:true,warnings:[],checks:['private-diagnostic']},privateField:'private-diagnostic'};
  vi.mocked(parseTemporalExpression).mockResolvedValue(raw);
  const result=await t.withIdentity({subject:'allowlist-user'}).action(api.temporal.parse,args);
  expect(result.range?.start.epoch).toBe(1);expect(result.range?.end.epoch).toBe(2);
  expect(result.assumptions).toEqual([]);expect(result.validation.checks).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('private-diagnostic');
});
