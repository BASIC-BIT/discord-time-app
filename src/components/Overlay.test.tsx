// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Overlay } from './Overlay';
import { TimeParserAPIError } from '../lib/api-client';
import { invoke } from '@tauri-apps/api/core';
import { readText } from '@tauri-apps/plugin-clipboard-manager';
const fake = vi.hoisted(() => ({ parse: vi.fn(), hosted: vi.fn(), access: vi.fn(), prepare: vi.fn(), prewarm: vi.fn(), authStatus: vi.fn(), endpointStatus: vi.fn(), eligible: true, developer: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ auto_load_clipboard: false })) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'test', setFocus: vi.fn() }), LogicalSize: class {}, PhysicalPosition: class {}, currentMonitor: vi.fn() }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock('@tauri-apps/plugin-notification', () => ({ sendNotification: vi.fn() }));
vi.mock('../lib/stats', () => ({ initStats: vi.fn(), getFormatStats: vi.fn(async () => []), getMostUsedFormatIndex: () => 0, incrementFormatUsage: vi.fn() }));
vi.mock('../lib/hosted-parser', () => ({
  canUseHostedFallback: (error: unknown) => fake.eligible && !(error && typeof error === 'object' && 'code' in error && error.code === 'needs_clarification'),
  parseHostedTime: fake.hosted,
  prepareHostedAccess: fake.access,
  prepareHostedParse: fake.prepare,
  prewarmHostedParser: fake.prewarm,
}));
vi.mock('../lib/hosted-auth', () => ({ getHostedAuthStatus: fake.authStatus, hostedConfigured: true }));
vi.mock('../lib/developerSettings', () => ({ get DEVELOPER_SETTINGS() { return fake.developer; } }));
vi.mock('./HostedAccount', () => ({ HostedAccount: () => <section aria-label="Account">Browser approval</section> }));
vi.mock('../lib/api-client', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/api-client')>(),
  createAPIClient: async () => ({ parseTime: fake.parse, getPlanIrEndpointStatus: fake.endpointStatus }),
}));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks(); fake.eligible = true; fake.developer = true;
  fake.authStatus.mockResolvedValue({ phase: 'signed_in' });
  fake.endpointStatus.mockResolvedValue({ warmupEnabled: true, state: 'warming' });
  vi.mocked(invoke).mockResolvedValue({ auto_load_clipboard: false, use_llm_parsing: true });
  vi.mocked(readText).mockResolvedValue('');
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  fake.parse.mockRejectedValue(new Error('cold endpoint'));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); });

async function renderOverlay(openToken = 0) {
  await act(async () => root.render(<Overlay openToken={openToken} onClose={() => {}} />));
  const input = container.querySelector('textarea')!;
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { input, type };
}

it('warms the relay only on a real open with cloud parsing enabled, without awaiting it', async () => {
  fake.prewarm.mockReturnValue(new Promise(() => {}));
  await renderOverlay();
  expect(fake.prewarm).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValue({ auto_load_clipboard: true, use_llm_parsing: true });
  vi.mocked(readText).mockResolvedValue('Synthetic clipboard prose');
  await renderOverlay(1);
  expect(fake.prewarm.mock.calls).toEqual([[]]);
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(fake.parse).toHaveBeenCalledOnce();
  expect(fake.hosted).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValue({ use_llm_parsing: false });
  await renderOverlay(2);
  vi.mocked(invoke).mockRejectedValue(new Error('settings unavailable'));
  await renderOverlay(3);
  expect(fake.prewarm).toHaveBeenCalledOnce();
  expect(fake.prepare).not.toHaveBeenCalled();
});

it('keeps the relay idle if settings lack a cloud preference or an earlier open resolves late', async () => {
  let finish!: (settings: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await renderOverlay(1);
  vi.mocked(invoke).mockResolvedValue({ auto_load_clipboard: false });
  const { type } = await renderOverlay(2);
  await act(async () => finish({ use_llm_parsing: true }));
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(fake.parse).toHaveBeenCalledOnce();
  expect(fake.prewarm).not.toHaveBeenCalled();
  expect(fake.prepare).not.toHaveBeenCalled();
  expect(fake.hosted).not.toHaveBeenCalled();
});

it('prepares access during the local parse and defers the expression until idle', async () => {
  const access = Promise.resolve({ token: null });
  fake.access.mockReturnValueOnce(access);
  const prepared = Promise.resolve({});
  fake.prepare.mockReturnValueOnce(prepared);
  fake.parse.mockImplementationOnce(() => new Promise((_, reject) => setTimeout(() => reject(new Error('warming')), 400)));
  fake.hosted.mockImplementation(() => new Promise(() => {}));
  const { type } = await renderOverlay();
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(fake.access.mock.calls).toEqual([[expect.any(AbortSignal)]]);
  expect(fake.prepare).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(fake.prepare.mock.calls).toEqual([[fake.access.mock.calls[0][0], access]]);
  expect(fake.hosted).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(fake.hosted).toHaveBeenCalledOnce();
  expect(fake.hosted.mock.calls[0][5]).toBe(prepared);
});

it('does not check guest availability when the local parser succeeds', async () => {
  fake.parse.mockResolvedValueOnce({ epoch: 1795125600, method: 'deterministic', confidence: 1, suggestedFormatIndex: 0 });
  const { type } = await renderOverlay();
  await type('5pm');
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(fake.access).toHaveBeenCalledOnce();
  expect(fake.prepare).not.toHaveBeenCalled();
  expect(fake.hosted).not.toHaveBeenCalled();
});

it.each([0, 450, 700, 1400])('counts a %i ms local attempt toward the full second of idle input', async localMs => {
  fake.parse.mockImplementationOnce(() => new Promise((_, reject) => {
    if (localMs === 0) reject(new Error('warming'));
    else setTimeout(() => reject(new Error('rejected')), localMs);
  }));
  fake.hosted.mockImplementation(() => new Promise(() => {}));
  const { type } = await renderOverlay();
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(Math.max(1000, 300 + localMs) - 1));
  expect(fake.hosted).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(fake.hosted).toHaveBeenCalledOnce();
});

it('ignores buffered movement on first mount and stationary picker motion after Escape', async () => {
  fake.parse.mockResolvedValueOnce({
    epoch: 1780000000, method: 'deterministic', confidence: 1, suggestedFormatIndex: 6,
    debug: { serverValidated: true },
  });
  const { type } = await renderOverlay();
  await type('<t:1780000000:R>');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  const selected = () => container.querySelector('.row.selected .format-code')?.textContent;
  expect(selected()).toBe('<t:1780000000:R>');
  const move = (selector: string, screenX: number, movementX: number, timeStamp = performance.now()) => act(async () => {
    const event = new MouseEvent('mousemove', { bubbles: true, screenX, screenY: 211 });
    Object.defineProperties(event, {
      movementX: { value: movementX }, movementY: { value: 0 }, timeStamp: { value: timeStamp },
    });
    container.querySelector(selector)!.dispatchEvent(event);
  });
  await move('.row .preview', 470, 15, 1);
  expect(selected()).toBe('<t:1780000000:R>');
  await act(async () => container.querySelector<HTMLButtonElement>('.calendar-button')!.click());
  await move('#manual-date', 440, 0);
  await act(async () => {
    container.querySelector('#manual-date')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await move('.row .preview', 440, -200);
  expect(selected()).toBe('<t:1780000000:R>');
  // WebKit reports a zero-delta layout event before the real move at the same position.
  await move('.row .preview', 441, 0);
  expect(selected()).toBe('<t:1780000000:R>');
  await move('.row .preview', 441, 1);
  expect(selected()).toBe('<t:1780000000:d>');
  await move('.row:nth-child(2) .preview', 442, 1);
  expect(selected()).toBe('<t:1780000000:D>');
});

it('shows fallback progress through a slow request and removes warmup messaging after success', async () => {
  let complete!: (value: unknown) => void;
  fake.hosted.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(fake.hosted).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(700));
  expect(fake.hosted).toHaveBeenCalledOnce();
  const status = container.querySelector('[role=status]');
  expect(status?.classList.contains('visible')).toBe(true);
  expect(status?.textContent).toContain('This may take a few seconds');
  expect(container.querySelector('.warming-notice')?.classList.contains('visible')).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(status?.textContent).toContain('Parsing with smart fallback');
  await act(async () => complete({ epoch: 1795125600, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } }));
  expect(container.querySelector('[role=status]')).toBeNull();
  expect(container.querySelector('.warming-notice')?.classList.contains('visible')).toBe(false);
  expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
});

it('displays the validated Luna result after a ready RunPod plan rejects bare Easter', async () => {
  fake.parse.mockRejectedValue(new TimeParserAPIError('Rejected RunPod plan', 400, 'endpoint_plan_rejected'));
  fake.hosted.mockResolvedValue({
    epoch: 1806249600, method: 'agent+plan', confidence: 0.9,
    suggestedFormatIndex: 1, debug: { serverValidated: true },
  });
  const { type } = await renderOverlay();
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledOnce();
  expect(fake.hosted.mock.calls[0][0]).toBe('easter');
  expect(container.querySelector('.format-code')?.textContent).toContain('<t:1806249600:');
  expect(fake.endpointStatus).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(fake.endpointStatus).toHaveBeenCalledOnce();
});

it('retrieves the same Easter result after warmup and after clearing and retyping with RunPod ready', async () => {
  fake.authStatus.mockResolvedValue({ phase: 'signed_out' });
  fake.parse.mockRejectedValueOnce(new TimeParserAPIError('RunPod is warming', 400, 'parse_failed', undefined, undefined, true));
  fake.hosted.mockResolvedValue({
    epoch: 1806249600, method: 'agent+plan', confidence: 1,
    suggestedFormatIndex: 1, debug: { serverValidated: true },
  });
  const { type } = await renderOverlay();
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.format-code')?.textContent).toContain('<t:1806249600:');
  await type('');
  fake.endpointStatus.mockResolvedValue({ warmupEnabled: true, state: 'ready' });
  fake.parse.mockRejectedValue(new TimeParserAPIError('Rejected RunPod plan', 400, 'endpoint_plan_rejected'));
  await type('easter');
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.format-code')?.textContent).toContain('<t:1806249600:');
  expect(container.querySelector('[aria-label=Account]')).toBeNull();
  expect(fake.authStatus).not.toHaveBeenCalled();
  expect(fake.hosted.mock.calls.map(call => call[0])).toEqual(['easter', 'easter']);
});

it('keeps the local error visible when hosted fallback is unavailable', async () => {
  fake.eligible = false;
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(fake.hosted).not.toHaveBeenCalled();
  expect(container.querySelector('.status-line')?.textContent).toContain('cold endpoint');
});

it('discards superseded input before starting cloud work', async () => {
  fake.hosted.mockImplementation(() => new Promise(() => {}));
  const { type } = await renderOverlay();
  await type('5pms'); await act(async () => vi.advanceTimersByTimeAsync(350));
  await type('6pms'); await act(async () => vi.advanceTimersByTimeAsync(650));
  expect(fake.prepare.mock.calls[0][0].aborted).toBe(true);
  expect(fake.prepare.mock.calls[1][0].aborted).toBe(false);
  expect(fake.hosted).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(fake.hosted).toHaveBeenCalledOnce(); expect(fake.hosted.mock.calls[0][0]).toBe('6pms');
});

it('shows the relay diagnosis and offers a usable retry after throttling', async () => {
  fake.hosted.mockRejectedValueOnce(new TimeParserAPIError('Wait a few seconds.', 429, 'rate_limited'))
    .mockResolvedValue({ epoch: 1795125600, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } });
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(container.querySelector('.status-line')?.textContent).toContain('Wait a few seconds');
  const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Try smart parsing again')!;
  expect(retry).toBeDefined(); await act(async () => retry.click());
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledTimes(2); expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
  expect(container.querySelector('.status-line')).toBeNull();
});

it('does not read the clipboard when its saved preference cannot be loaded', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('settings unavailable'));
  await renderOverlay();
  expect(readText).not.toHaveBeenCalled();
});
it('requires an explicit action before sending auto-loaded clipboard text to the relay', async () => {
  vi.mocked(invoke).mockResolvedValue({ auto_load_clipboard: true, use_llm_parsing: true });
  vi.mocked(readText).mockResolvedValue('Synthetic clipboard prose');
  fake.hosted.mockResolvedValue({ epoch: 1795125600, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } });
  await renderOverlay();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(fake.parse).toHaveBeenCalled();
  expect(fake.hosted).not.toHaveBeenCalled();
  expect(container.querySelector('.status-line')?.textContent).toContain('clipboard text in the cloud');
  const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Parse clipboard with smart parsing')!;
  expect(retry).toBeDefined();
  await act(async () => retry.click());
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledOnce();
  expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
});
it('lets the user clarify a timezone before parsing a timestamp', async () => {
  fake.eligible = false;
  fake.parse.mockRejectedValue(new TimeParserAPIError('Which timezone did you mean by CST?', 400, 'needs_clarification', [], undefined, false, false, true));
  const { input, type } = await renderOverlay();
  await type('tomorrow at 5pm CST');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  const choices = container.querySelector('[aria-label="Choose timezone"]')!;
  expect(choices.querySelectorAll('button')).toHaveLength(3);
  expect(container.querySelectorAll('.row')).toHaveLength(0);
  fake.parse.mockResolvedValue({ epoch: 1795125600, method: 'deterministic', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } });
  const central = [...choices.querySelectorAll('button')].find(button => button.textContent === 'US Central time')!;
  await act(async () => central.click());
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(input.value).toBe('tomorrow at 5pm America/Chicago');
  expect(fake.parse).toHaveBeenLastCalledWith(input.value, expect.anything(), expect.anything(), expect.anything());
  expect(fake.hosted).not.toHaveBeenCalled();
  expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
});
it('shows a relay clarification without prepending the local failure', async () => {
  fake.hosted.mockRejectedValue(new TimeParserAPIError('Did you mean AM or PM?', 400, 'needs_clarification', []));
  const { type } = await renderOverlay();
  await type('5pm cst a');
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(container.querySelector('.clarification-title')?.textContent).toBe('Did you mean AM or PM?');
  expect(container.querySelector('[aria-label="Choose timezone"]')).toBeNull();
  expect(container.querySelector('.status-line')).toBeNull();
});
it('can use the model for a fuzzy clock after the user clarifies its timezone', async () => {
  fake.parse.mockRejectedValueOnce(new TimeParserAPIError('Which timezone did you mean by CST?', 400, 'needs_clarification', [], undefined, false, false, true))
    .mockRejectedValue(new Error('cold endpoint'));
  fake.hosted.mockResolvedValue({ epoch: 1795125600, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } });
  const { type } = await renderOverlay();
  await type('tmrw at seventeen hundred CST');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(fake.hosted).not.toHaveBeenCalled();
  const central = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Choose timezone"] button')].find(button => button.textContent === 'US Central time')!;
  await act(async () => central.click());
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledOnce();
  expect(fake.hosted.mock.calls[0][0]).toBe('tmrw at seventeen hundred America/Chicago');
  expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
});

it('accepts finished input after a prefix call starts and ignores its late result', async () => {
  let finishPrefix!: (value: unknown) => void;
  fake.hosted.mockImplementationOnce(() => new Promise(resolve => { finishPrefix = resolve; }))
    .mockResolvedValue({ epoch: 1795129200, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } });
  const { type } = await renderOverlay();
  await type('5pms'); await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledOnce();
  await type('6pms'); await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(fake.hosted).toHaveBeenCalledTimes(2); expect(container.textContent).toContain('1795129200');
  await act(async () => finishPrefix({ epoch: 1795125600, method: 'agent+plan', confidence: 1, suggestedFormatIndex: 0, debug: { serverValidated: true } }));
  expect(container.textContent).toContain('1795129200'); expect(container.textContent).not.toContain('1795125600');
});

it('does not replace independent zones with one global timezone choice', async () => {
  fake.eligible = false;
  fake.parse.mockRejectedValue(new TimeParserAPIError('Which timezone should the timestamp use?', 400, 'needs_clarification', []));
  const { type } = await renderOverlay();
  await type('3pm EST to 5pm PST');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(container.querySelector('[aria-label="Choose timezone"]')).toBeNull();
});

it('honors the saved AI opt-out while local parsing remains available', async () => {
  vi.mocked(invoke).mockResolvedValue({auto_load_clipboard:false,use_llm_parsing:false});
  const { type } = await renderOverlay();
  await type('5pms'); await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(fake.hosted).not.toHaveBeenCalled();
  fake.parse.mockResolvedValue({epoch:1795125600,method:'deterministic',confidence:1,suggestedFormatIndex:0,debug:{serverValidated:true}});
  await type('5pm'); await act(async()=>vi.advanceTimersByTimeAsync(400));
  expect(container.querySelectorAll('.row').length).toBeGreaterThan(0);
  expect(fake.hosted).not.toHaveBeenCalled();
});

it('does not send typed text to the cloud when saved settings cannot be read', async () => {
  vi.mocked(invoke).mockRejectedValue(new Error('settings unavailable'));
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(fake.hosted).not.toHaveBeenCalled();
});

it('waits for the AI preference and then parses the latest typed text without clipboard overwrite', async () => {
  let finishSettings!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(command => command === 'get_settings' ? new Promise(resolve => {finishSettings=resolve;}) : Promise.resolve(undefined));
  fake.hosted.mockResolvedValue({epoch:1795125600,method:'agent+plan',confidence:1,suggestedFormatIndex:0,debug:{serverValidated:true}});
  const { input, type } = await renderOverlay();
  await type('5pms');
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(fake.hosted).not.toHaveBeenCalled();
  await act(async()=>finishSettings({auto_load_clipboard:true,use_llm_parsing:true}));
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(input.value).toBe('5pms');
  expect(readText).not.toHaveBeenCalled();
  expect(fake.hosted).toHaveBeenCalledOnce();
  expect(fake.hosted.mock.calls[0][0]).toBe('5pms');
  expect(vi.mocked(invoke).mock.calls.filter(call=>call[0]==='get_settings')).toHaveLength(1);
});

it('keeps the local error and offers sign-in while guest access is disabled', async () => {
  fake.authStatus.mockResolvedValue({ phase: 'signed_out' });
  fake.parse.mockRejectedValue(new TimeParserAPIError('RunPod is warming', 400, 'parse_failed', undefined, undefined, true));
  fake.hosted.mockRejectedValue(new TimeParserAPIError('Sign in.',401,'sign_in_required'));
  const { type } = await renderOverlay();
  await type('5pms'); await act(async()=>vi.advanceTimersByTimeAsync(1200));
  const account=container.querySelector('[aria-label="Account"]');
  expect(account).not.toBeNull();
  expect(container.querySelector('.status-line')?.textContent).toContain('RunPod is warming');
  expect(fake.authStatus).not.toHaveBeenCalled();
  fake.parse.mockImplementation(()=>new Promise(()=>{}));
  await type('6pms'); await act(async()=>vi.advanceTimersByTimeAsync(400));
  expect(container.querySelector('[aria-label="Account"]')).toBe(account);
});

it('offers optional sign-in when a signed-out guest hits the shared quota', async () => {
  fake.hosted.mockRejectedValue(new TimeParserAPIError('Guest smart parsing is busy. Try again later.', 429, 'shared_limit',
    undefined, undefined, false, false, false, true));
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.status-line')?.textContent).toContain('Try again later');
  expect(container.querySelector('[aria-label="Account"]')).not.toBeNull();
  expect([...container.querySelectorAll('button')].some(button=>button.textContent==='Try smart parsing again')).toBe(false);
});

it('shows release users a plain cloud limit message without sign-in', async () => {
  fake.developer = false;
  fake.hosted.mockRejectedValue(new TimeParserAPIError('This install has reached its daily smart parsing limit. Try again tomorrow.', 429, 'shared_limit',
    undefined, undefined, false, false, false, true));
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.status-line')?.textContent).toBe('Cloud limit reached. Simple times still work.');
  expect(container.querySelector('[aria-label="Account"]')).toBeNull();
  expect(container.textContent).not.toContain('Sign in');
});

it('tells release users plainly when guest access is disabled', async () => {
  fake.developer = false;
  fake.parse.mockRejectedValue(new TimeParserAPIError('RunPod is warming', 400, 'parse_failed', undefined, undefined, true));
  fake.hosted.mockRejectedValue(new TimeParserAPIError('Sign in.',401,'sign_in_required'));
  const { type } = await renderOverlay();
  await type('5pms'); await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.status-line')?.textContent).toBe('Cloud parsing is unavailable right now. Simple times still work.');
  expect(container.querySelector('[aria-label="Account"]')).toBeNull();
});

it.each([
  ['Smart parsing took too long.', 504, 'parse_timeout'],
  ['Smart parsing has reached its shared daily limit.', 429, 'shared_limit'],
] as const)('shows %s without offering an immediate retry', async (message, status, code) => {
  fake.hosted.mockRejectedValue(new TimeParserAPIError(message, status, code));
  const { type } = await renderOverlay();
  await type('5pms');
  await act(async()=>vi.advanceTimersByTimeAsync(1200));
  expect(container.querySelector('.status-line')?.textContent).toContain(message);
  expect([...container.querySelectorAll('button')].some(button=>button.textContent==='Try smart parsing again')).toBe(false);
  expect(fake.hosted).toHaveBeenCalledOnce();
});
