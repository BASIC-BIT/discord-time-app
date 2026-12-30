import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TimeParserAPIClient, TimeParserAPIError } from './api-client';
import { canUseHostedFallback, parseHostedTime, prepareHostedAccess, prepareHostedParse, prewarmHostedParser } from './hosted-parser';
import { api } from '../../convex/_generated/api';
import { getFunctionName } from 'convex/server';
import { ConvexError } from 'convex/values';

const fake = vi.hoisted(() => ({ action: vi.fn(), mutation: vi.fn(), query: vi.fn(), getToken: vi.fn(), setAuth: vi.fn(), invoke: vi.fn(), configured: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: fake.invoke }));
vi.mock('./hosted-auth', () => ({ getHostedAuthToken: fake.getToken, get hostedConfigured() { return fake.configured; } }));
vi.mock('convex/browser', () => ({ ConvexHttpClient: class { action = fake.action; mutation = fake.mutation; query = fake.query; setAuth = fake.setAuth; } }));
const now = '2026-11-18T21:18:11.689Z';
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  vi.clearAllMocks(); fake.configured = true; fake.getToken.mockResolvedValue('test-session-token');
  fake.query.mockResolvedValue(true);
  fake.action.mockResolvedValue({ status: 'resolved', epoch: 1795125600, method: 'agent+plan', confidence: 0.9, validation: { passed: true } });
});
afterEach(() => vi.unstubAllGlobals());

test('relay warmup is anonymous, bounded across rapid opens and safe with an older deployment', async () => {
  const nowMs = vi.spyOn(performance, 'now').mockReturnValue(0);
  const readInstall = vi.spyOn(localStorage, 'getItem');
  try {
    fake.configured = false;
    await prewarmHostedParser();
    expect(fake.mutation).not.toHaveBeenCalled();
    fake.configured = true;
    fake.mutation.mockRejectedValueOnce(new Error('Missing mutation'));
    await Promise.all([prewarmHostedParser(), prewarmHostedParser()]);
    expect(fake.mutation).toHaveBeenCalledOnce();
    expect(getFunctionName(fake.mutation.mock.calls[0][0])).toBe(getFunctionName(api.limits.prewarm));
    expect(fake.mutation.mock.calls[0][1]).toEqual({});
    nowMs.mockReturnValue(30_000);
    await prewarmHostedParser();
    expect(fake.mutation).toHaveBeenCalledTimes(2);
    expect(fake.action).not.toHaveBeenCalled();
    expect(fake.getToken).not.toHaveBeenCalled();
    expect(readInstall).not.toHaveBeenCalled();
    expect(fake.query).not.toHaveBeenCalled();
    expect(fake.setAuth).not.toHaveBeenCalled();
  } finally { nowMs.mockRestore(); readInstall.mockRestore(); }
});

test('the native bridge preserves warmup failure metadata and the reference instant', async () => {
  fake.invoke.mockResolvedValue({ ok: false, status: 400, body: { error: 'parse_failed', debug: { endpointWarming: true } } });
  const client = new TimeParserAPIClient('http://127.0.0.1:8857', 'test-local-key');
  await expect(client.parseTime('test', 'UTC', undefined, { now, requestId: 'id' })).rejects.toSatisfy(canUseHostedFallback);
  expect(fake.invoke).toHaveBeenCalledWith('parse_time_with_local_service', expect.objectContaining({ request: expect.objectContaining({ now, requestId: 'id' }) }));
});

test('HTTP clients preserve the same warmup failure metadata', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'parse_failed', debug: { endpointWarming: true } }), { status: 400 })));
  const client = new TimeParserAPIClient('http://127.0.0.1:8857', 'test-local-key', 'unavailable', false);
  await expect(client.parseTime('test', 'UTC')).rejects.toSatisfy(canUseHostedFallback);
});

test('RunPod plan rejections survive both desktop transports and qualify for Luna', async () => {
  const body = { error: 'endpoint_plan_rejected', debug: { ambiguousTimeZone: false } };
  fake.invoke.mockResolvedValue({ ok: false, status: 400, body });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 400 })));
  for (const useNativeBridge of [true, false]) {
    const client = new TimeParserAPIClient('http://127.0.0.1:8857', 'test-local-key', 'unavailable', useNativeBridge);
    await expect(client.parseTime('easter', 'America/Indianapolis')).rejects.toSatisfy(
      (error: TimeParserAPIError) => !error.endpointWarming && canUseHostedFallback(error),
    );
  }
});

test('only recoverable parse failures qualify for the hosted retry', () => {
  expect(canUseHostedFallback(new TimeParserAPIError('failed', 400, 'parse_failed', undefined, undefined, true))).toBe(true);
  for (const error of [new Error('offline'), new TimeParserAPIError('clarify', 400, 'needs_clarification', undefined, undefined, true), new TimeParserAPIError('failed', 400), new TimeParserAPIError('unavailable', 503, undefined, undefined, undefined, true)]) {
    expect(canUseHostedFallback(error)).toBe(false);
  }
});

test('guest preparation only checks availability, then the eligible request uses it once', async () => {
  const readInstall = vi.spyOn(localStorage, 'getItem');
  fake.getToken.mockResolvedValueOnce(null);
  const { signal } = new AbortController();
  const access = prepareHostedAccess(signal);
  await access;
  expect(fake.query).not.toHaveBeenCalled();
  const preparation = prepareHostedParse(signal, access);
  await preparation;
  expect(fake.getToken).toHaveBeenCalledOnce();
  expect(fake.query).toHaveBeenCalledWith(api.limits.guestFallbackEnabled, {});
  expect(readInstall).not.toHaveBeenCalled();
  expect(fake.action).not.toHaveBeenCalled();
  await parseHostedTime('easter', 'UTC', now, 'id', signal, preparation);
  expect(fake.getToken).toHaveBeenCalledOnce();
  expect(fake.query).toHaveBeenCalledOnce();
  expect(readInstall).toHaveBeenCalledOnce();
  expect(fake.action).toHaveBeenCalledOnce();
});

test('unused preparation handles a sign-in failure without failing local parsing or sending guest data', async () => {
  fake.getToken.mockRejectedValueOnce(new Error('offline'));
  const { signal } = new AbortController();
  const preparation = prepareHostedParse(signal);
  await preparation;
  expect(fake.action).not.toHaveBeenCalled();
  await expect(parseHostedTime('easter', 'UTC', now, 'id', signal, preparation)).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(fake.query).not.toHaveBeenCalled();
  expect(fake.action).not.toHaveBeenCalled();
});

test('abandoned guest preparation cannot send text or allocate an install ID', async () => {
  const readInstall = vi.spyOn(localStorage, 'getItem');
  const controller = new AbortController();
  let resolveAvailability!: (enabled: boolean) => void;
  const availability = new Promise<boolean>(resolve => { resolveAvailability = resolve; });
  fake.getToken.mockResolvedValueOnce(null);
  fake.query.mockReturnValueOnce(availability);
  const preparation = prepareHostedParse(controller.signal);
  await vi.waitFor(() => expect(fake.query).toHaveBeenCalledOnce());
  controller.abort();
  resolveAvailability(true);
  await expect(parseHostedTime('easter', 'UTC', now, 'id', controller.signal, preparation)).rejects.toMatchObject({ name: 'AbortError' });
  expect(readInstall).not.toHaveBeenCalled();
  expect(fake.action).not.toHaveBeenCalled();
});

test('signed-out users replace an invalid install ID and reuse the replacement', async () => {
  let stored = 'invalid-install-id';
  const setItem = vi.fn((_, value: string) => { stored = value; });
  vi.stubGlobal('localStorage', { getItem: () => stored, setItem });
  fake.getToken.mockResolvedValue(null);
  await expect(parseHostedTime('easter', 'UTC', now, 'id', new AbortController().signal)).resolves.toMatchObject({ epoch: 1795125600 });
  const initial = fake.action.mock.calls[0][1].installId;
  expect(initial).toMatch(/^[0-9a-f-]{36}$/);
  expect(setItem).toHaveBeenCalledWith('hammeroverlay-guest-install-id', initial);
  await parseHostedTime('easter', 'UTC', now, 'retry', new AbortController().signal);
  expect(fake.action.mock.calls[1][1].installId).toBe(initial);
  expect(fake.setAuth).not.toHaveBeenCalled();
});

test('guests require a durable install ID and signed-in parsing survives storage failure', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => { throw new Error('Storage unavailable'); },
  });
  const signal = new AbortController().signal;
  fake.getToken.mockResolvedValueOnce(null);
  await expect(parseHostedTime('easter', 'UTC', now, 'guest', signal)).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(fake.action).not.toHaveBeenCalled();
  await expect(parseHostedTime('easter', 'UTC', now, 'signed-in', signal)).resolves.toMatchObject({ epoch: 1795125600 });
  expect(fake.action).toHaveBeenCalledWith(expect.anything(), { text: 'easter', tz: 'UTC', now, requestId: 'signed-in' });
});

test('disabled guest fallback never sends expression data to the deployment', async () => {
  fake.getToken.mockResolvedValueOnce(null);
  fake.query.mockResolvedValueOnce(false);
  await expect(parseHostedTime('easter', 'UTC', now, 'guest', new AbortController().signal)).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(fake.query).toHaveBeenCalledWith(expect.anything(), {});
  expect(fake.action).not.toHaveBeenCalled();
});

test('signed-out fallback reuses an install ID from an older build without a saved approval', async () => {
  const storage = new Map<string, string>([['hammeroverlay-guest-install-id', '0475ca35-260e-49be-93ef-8de18415edc6']]);
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  fake.getToken.mockResolvedValue(null);
  const signal = new AbortController().signal;
  await expect(parseHostedTime('easter', 'UTC', now, 'guest', signal)).resolves.toMatchObject({ epoch: 1795125600 });
  await expect(parseHostedTime('easter', 'UTC', now, 'later', signal)).resolves.toMatchObject({ epoch: 1795125600 });
  expect(fake.action).toHaveBeenCalledTimes(2);
  expect(fake.action).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
    installId: '0475ca35-260e-49be-93ef-8de18415edc6',
  }));
});

test('cancelled guest availability checks never send an expression', async () => {
  let completeCheck!: (enabled: boolean) => void;
  fake.getToken.mockResolvedValueOnce(null);
  fake.query.mockReturnValueOnce(new Promise<boolean>(resolve => { completeCheck = resolve; }));
  const controller = new AbortController();
  const result = parseHostedTime('easter', 'UTC', now, 'guest', controller.signal);
  await vi.waitFor(() => expect(fake.query).toHaveBeenCalled());
  controller.abort();
  completeCheck(true);
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(fake.action).not.toHaveBeenCalled();
});

test('a refresh failure keeps the signed-in quota separate', async () => {
  fake.getToken.mockRejectedValue(new Error('Could not refresh sign-in'));
  await expect(parseHostedTime('easter', 'UTC', now, 'id', new AbortController().signal)).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(fake.action).not.toHaveBeenCalled();
});

test('unconfigured builds keep the original local failure and make no auth request', async () => {
  fake.configured = false;
  expect(canUseHostedFallback(new TimeParserAPIError('original failure', 400, 'parse_failed', undefined, undefined, true))).toBe(false);
  await expect(parseHostedTime('test', 'UTC', now, 'id', new AbortController().signal)).rejects.toMatchObject({ status: 503 });
  expect(fake.getToken).not.toHaveBeenCalled();
});

test('relay auth and throttle rejections remain actionable', async () => {
  for (const [code, status] of [['sign_in_required', 401], ['rate_limited', 429], ['shared_limit', 429]] as const) {
    fake.action.mockRejectedValue(new ConvexError({ code, message: 'Actionable message' }));
    await expect(parseHostedTime('test', 'UTC', now, 'id', new AbortController().signal)).rejects.toMatchObject({ code, status, message: 'Actionable message' });
  }
});

test('guest quotas offer the separate signed-in pool without asking authenticated callers to sign in', async () => {
  fake.action.mockRejectedValue(new ConvexError({ code: 'shared_limit', message: 'Try later.' }));
  fake.getToken.mockResolvedValueOnce(null);
  for (const offerSignIn of [true, false]) {
    await expect(parseHostedTime('easter', 'UTC', now, 'id', new AbortController().signal)).rejects.toMatchObject({ code: 'shared_limit', offerSignIn });
  }
  expect(fake.action).toHaveBeenCalledTimes(2);
});

test('authenticated requests send an install ID only after reaching the account daily cap', async () => {
  fake.action.mockRejectedValueOnce(new ConvexError({ code: 'shared_limit', reason: 'account_daily_limit', message: 'Try later.' }));
  const signal = new AbortController().signal;
  await expect(parseHostedTime('easter', 'UTC', now, 'overflow', signal)).resolves.toMatchObject({ epoch: 1795125600 });
  const args = { text: 'easter', tz: 'UTC', now, requestId: 'overflow' };
  expect(fake.query).not.toHaveBeenCalled();
  expect(fake.action).toHaveBeenNthCalledWith(1, expect.anything(), args);
  expect(fake.action).toHaveBeenNthCalledWith(2, expect.anything(), { ...args, installId: expect.any(String) });
});

test('validated results skip redundant overlay verification', async () => {
  const result = await parseHostedTime('test', 'UTC', now, 'id', new AbortController().signal);
  expect(fake.action).toHaveBeenCalledWith(expect.anything(), { text: 'test', tz: 'UTC', now, requestId: 'id' });
  expect(fake.setAuth).toHaveBeenCalledWith('test-session-token');
  expect(result?.debug?.serverValidated).toBe(true);
  fake.action.mockResolvedValue({ status: 'resolved', epoch: 1, validation: { passed: false } });
  await expect(parseHostedTime('test', 'UTC', now, 'id', new AbortController().signal)).rejects.toThrow('Could not verify');
});

test('cancellation discards a cloud result without waiting for the provider', async () => {
  fake.action.mockReturnValue(new Promise(() => {}));
  const controller = new AbortController();
  const promise = parseHostedTime('test', 'UTC', now, 'id', controller.signal);
  await vi.waitFor(() => expect(fake.action).toHaveBeenCalled());
  controller.abort();
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
});
test('the action rejection remains handled after cancellation wins the race', async () => {
  let rejectAction!: (error: Error) => void;
  fake.action.mockReturnValue(new Promise((_, reject) => { rejectAction = reject; }));
  const unhandled = vi.fn(); process.on('unhandledRejection', unhandled);
  try {
    const controller = new AbortController();
    const promise = parseHostedTime('test', 'UTC', now, 'id', controller.signal);
    await vi.waitFor(() => expect(fake.action).toHaveBeenCalled());
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    rejectAction(new Error('late provider failure'));
    await new Promise(resolve => setImmediate(resolve));
    expect(unhandled).not.toHaveBeenCalled();
  } finally { process.off('unhandledRejection', unhandled); }
});

test('validated ranges survive fallback without requiring a singular epoch', async () => {
  const range = { start: { epoch: 1795125600 }, end: { epoch: 1795129200 } };
  fake.action.mockResolvedValue({ status: 'resolved', kind: 'time_range', range, method: 'agent+plan', confidence: 1, validation: { passed: true } });
  await expect(parseHostedTime('from 5pm to 6pm', 'UTC', now, 'range-id', new AbortController().signal)).resolves.toMatchObject({ kind: 'time_range', range, debug: { serverValidated: true } });
  fake.action.mockResolvedValue({ status: 'resolved', kind: 'time_range', validation: { passed: true } });
  await expect(parseHostedTime('from 5pm to 6pm', 'UTC', now, 'bad-range', new AbortController().signal)).rejects.toThrow('Could not verify');
});

test('cancelling during token refresh never starts a model call', async () => {
  let resolveToken: (token: string) => void = () => {};
  fake.getToken.mockReturnValue(new Promise<string>(resolve => { resolveToken = resolve; }));
  const controller = new AbortController();
  const promise = parseHostedTime('test', 'UTC', now, 'id', controller.signal);
  await vi.waitFor(() => expect(fake.getToken).toHaveBeenCalled());
  controller.abort();
  resolveToken('test-session-token');
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  expect(fake.action).not.toHaveBeenCalled();
});

test('native and HTTP errors do not trigger a second hosted attempt after local LLM work', async () => {
  const body = {error:'parse_failed',debug:{endpointWarming:true,llmFallbackAttempted:true,ambiguousTimeZone:true}};
  fake.invoke.mockResolvedValue({ok:false,status:400,body});
  const native = new TimeParserAPIClient('http://127.0.0.1:8857','test-local-key');
  await expect(native.parseTime('test','UTC')).rejects.toSatisfy((error: TimeParserAPIError) => error.llmFallbackAttempted && error.ambiguousTimeZone && !canUseHostedFallback(error));
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify(body),{status:400})));
  const http = new TimeParserAPIClient('http://127.0.0.1:8857','test-local-key','unavailable',false);
  await expect(http.parseTime('test','UTC')).rejects.toSatisfy((error: TimeParserAPIError) => error.llmFallbackAttempted && error.ambiguousTimeZone && !canUseHostedFallback(error));
});

test('preserves a server deadline as parse_timeout instead of a generic provider outage', async()=>{
  fake.action.mockRejectedValue(new ConvexError({code:'parse_timeout',message:'Smart parsing took too long.'}));
  await expect(parseHostedTime('test','UTC',now,'timeout',new AbortController().signal)).rejects.toMatchObject({code:'parse_timeout',status:504});
});
