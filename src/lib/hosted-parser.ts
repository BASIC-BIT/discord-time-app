import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';
import { getHostedAuthToken, hostedConfigured } from './hosted-auth';
import { ConvexError } from 'convex/values';
import { TimeParserAPIError, type ParseResponse } from './api-client';
import { isGuestInstallId } from '../../shared/guest-install-id';

const WARMUP_INTERVAL_MS = 30_000;
let lastWarmup = -Infinity;

// Share the cooldown across overlay remounts. A slow or older relay must never block parsing.
export async function prewarmHostedParser(): Promise<void> {
  const now = performance.now();
  if (!hostedConfigured || now - lastWarmup < WARMUP_INTERVAL_MS) return;
  lastWarmup = now;
  try {
    const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL, {
      logger: false,
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }),
    });
    await client.mutation(api.limits.prewarm, {});
  } catch {
    // Best effort. The actual fallback still checks availability, sign-in and quotas.
  }
}

function getGuestInstallId(): string | undefined {
  try {
    const key = 'hammeroverlay-guest-install-id';
    const stored = localStorage.getItem(key) ?? '';
    if (isGuestInstallId(stored)) return stored;
    const installId = crypto.randomUUID();
    localStorage.setItem(key, installId);
    return installId;
  } catch {
    return undefined;
  }
}

export function canUseHostedFallback(error: unknown): error is TimeParserAPIError {
  return hostedConfigured && error instanceof TimeParserAPIError && error.status === 400 &&
    !error.llmFallbackAttempted && error.code !== 'needs_clarification' &&
    (error.endpointWarming || error.code === 'endpoint_plan_rejected');
}

interface HostedParseArgs {
  text: string;
  tz: string;
  now: string;
  requestId: string;
}

function checkCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
}

function guestInstall(enabled: boolean) {
  if (!enabled) throw new TimeParserAPIError('Sign in to use smart parsing while guest access is disabled.', 401, 'sign_in_required');
  const installId = getGuestInstallId();
  if (!installId) {
    throw new TimeParserAPIError('Guest smart parsing could not save its install ID. You can sign in to continue.', 401, 'sign_in_required');
  }
  return installId;
}

async function requestHostedParse(session: Awaited<ReturnType<typeof prepareSession>>, args: HostedParseArgs, signal: AbortSignal) {
  const { client, guest, enabled } = session;
  const installId = guest ? guestInstall(enabled) : undefined;
  try {
    return await client.action(api.temporal.parse, installId ? { ...args, installId } : args);
  } catch (error) {
    // The account cap is checked before any paid work. Only this rejection can use guest overflow.
    if (guest || signal.aborted || !(error instanceof ConvexError) ||
      typeof error.data !== 'object' || error.data?.code !== 'shared_limit' || error.data.reason !== 'account_daily_limit') throw error;
    const overflowInstallId = getGuestInstallId();
    if (!overflowInstallId) throw error;
    return client.action(api.temporal.parse, { ...args, installId: overflowInstallId });
  }
}

function hostedServiceError(data: { code?: string; message?: string }, guest: boolean) {
  if (data.code === 'sign_in_required') return new TimeParserAPIError(data.message ?? 'Please sign in again.', 401, 'sign_in_required');
  if (data.code === 'rate_limited' || data.code === 'shared_limit') {
    return new TimeParserAPIError(data.message ?? 'Smart parsing is busy. Try again later.', 429,
      data.code,
      undefined, undefined, false, false, false, guest);
  }
  if (data.code === 'guest_input_limit' || data.code === 'guest_invalid' || data.code === 'guest_model_limit') {
    return new TimeParserAPIError(data.message ?? 'Guest smart parsing could not accept this input.', 400, data.code,
      undefined, undefined, false, false, false, guest && data.code !== 'guest_invalid');
  }
  if (data.code === 'admission_unavailable') {
    return new TimeParserAPIError(data.message ?? 'Smart parsing is temporarily unavailable.', 503, data.code,
      undefined, undefined, false, false, false, guest);
  }
  if (data.code === 'parse_timeout') return new TimeParserAPIError(data.message ?? 'Smart parsing took too long.', 504, 'parse_timeout');
}

function verifiedParse(result: Awaited<ReturnType<typeof requestHostedParse>>, requestId: string): ParseResponse {
  const hasResult = result.kind === 'time_range' ? result.range !== undefined : result.epoch !== undefined;
  if (result.status !== 'resolved' || !hasResult || !result.validation.passed) {
    throw new TimeParserAPIError(result.clarificationQuestion ?? 'Could not verify that time. Try adding a date or AM/PM.', 400,
      result.status === 'needs_clarification' ? 'needs_clarification' : 'parse_failed', result.clarificationAlternatives, requestId, false, false, result.debug?.ambiguousTimeZone);
  }
  return {
    generationId: requestId, kind: result.kind ?? 'instant', epoch: result.epoch ?? result.range!.start.epoch,
    suggestedFormatIndex: result.suggestedFormatIndex ?? 4, range: result.range,
    confidence: result.confidence, method: result.method, canonical: result.canonical,
    debug: { serverValidated: true },
  };
}

async function refreshAccess(signal: AbortSignal) {
  checkCancelled(signal);
  if (!hostedConfigured) throw new TimeParserAPIError('Smart fallback is not configured in this build.', 503);
  const token = await getHostedAuthToken().catch(() => {
    checkCancelled(signal);
    throw new TimeParserAPIError('Could not refresh smart parsing sign-in. Please sign in again.', 401, 'sign_in_required');
  });
  checkCancelled(signal);
  return { token };
}

// Only the token refresh overlaps a local parse. Its failure belongs to this
// edit and can be discarded if no hosted request is needed.
export function prepareHostedAccess(signal: AbortSignal) {
  return refreshAccess(signal).catch((error: unknown) => ({ error }));
}

async function prepareSession(signal: AbortSignal, access: ReturnType<typeof prepareHostedAccess>) {
  const session = await access;
  checkCancelled(signal);
  if ('error' in session) throw session.error;
  const { token } = session;
  const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL, {
    fetch: (input, init) => fetch(input, { ...init, signal }),
  });
  if (token) client.setAuth(token);
  const enabled = token ? true : await client.query(api.limits.guestFallbackEnabled, {});
  return { client, guest: !token, enabled };
}

// Check guest availability only after an eligible miss, during the idle wait.
export function prepareHostedParse(signal: AbortSignal, access = prepareHostedAccess(signal)) {
  return prepareSession(signal, access).catch((error: unknown) => ({ error }));
}

export async function parseHostedTime(
  text: string, tz: string, now: string, requestId: string, signal: AbortSignal,
  preparation = prepareHostedParse(signal),
): Promise<ParseResponse | null> {
  checkCancelled(signal);
  // shortcut: Convex actions cannot be cancelled by the client; discard stale results and bound server work.
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const args = { text, tz, now, requestId };
  let result;
  let guest = false;
  try {
    const session = await Promise.race([preparation, aborted]);
    checkCancelled(signal);
    if ('error' in session) throw session.error;
    guest = session.guest;
    result = await Promise.race([requestHostedParse(session, args, signal), aborted]);
  }
  catch (error) {
    if (error instanceof ConvexError && error.data && typeof error.data === 'object') {
      const translated = hostedServiceError(error.data as { code?: string; message?: string }, guest);
      if (translated) throw translated;
    }
    throw error;
  }
  finally { signal.removeEventListener('abort', onAbort); }
  checkCancelled(signal);
  return verifiedParse(result, requestId);
}
