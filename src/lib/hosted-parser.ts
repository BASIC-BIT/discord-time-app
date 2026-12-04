import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';
import { getHostedAuthToken, hostedConfigured } from './hosted-auth';
import { ConvexError } from 'convex/values';
import { TimeParserAPIError, type ParseResponse } from './api-client';
import { isGuestInstallId } from '../../shared/guest-install-id';

const GUEST_CONSENT_KEY = 'hammeroverlay-guest-cloud-consent-v1';

export function allowGuestCloudFallback(): boolean {
  try {
    localStorage.setItem(GUEST_CONSENT_KEY, 'true');
    return true;
  } catch {
    return false;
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

export async function parseHostedTime(text: string, tz: string, now: string, requestId: string, signal: AbortSignal): Promise<ParseResponse | null> {
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  if (!hostedConfigured) throw new TimeParserAPIError('Smart fallback is not configured in this build.', 503);
  const token = await getHostedAuthToken().catch(() => {
    if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    throw new TimeParserAPIError('Could not refresh smart parsing sign-in. Please sign in again.', 401, 'sign_in_required');
  });
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL);
  if (token) client.setAuth(token);
  // shortcut: Convex actions cannot be cancelled by the client; discard stale results and bound server work.
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const args = { text, tz, now, requestId };
  const parse = async () => {
    let installId: string | undefined;
    if (!token) {
      // Check the rollout switch before sending any expression or install ID.
      const enabled = await client.query(api.limits.guestFallbackEnabled, {});
      if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      if (!enabled) throw new TimeParserAPIError('Sign in to use smart parsing while guest access is disabled.', 401, 'sign_in_required');
      installId = getGuestInstallId();
      if (!installId) {
        throw new TimeParserAPIError('Guest smart parsing could not save its install ID. You can sign in to continue.', 401, 'sign_in_required');
      }
      if (localStorage.getItem(GUEST_CONSENT_KEY) !== 'true') {
        throw new TimeParserAPIError('Allow smart fallback to send your expression, time zone, and reference time to Convex and OpenAI when local parsing cannot finish?', 403, 'guest_consent_required');
      }
    }
    try {
      return await client.action(api.temporal.parse, installId ? { ...args, installId } : args);
    } catch (error) {
      // The account cap is checked before any paid work. Only this rejection can use guest overflow.
      if (!token || signal.aborted || !(error instanceof ConvexError) ||
        typeof error.data !== 'object' || error.data?.code !== 'account_daily_limit') throw error;
      const overflowInstallId = getGuestInstallId();
      if (!overflowInstallId) throw error;
      return client.action(api.temporal.parse, { ...args, installId: overflowInstallId });
    }
  };
  let result;
  try { result = await Promise.race([parse(), aborted]); }
  catch (error) {
    if (error instanceof ConvexError && error.data && typeof error.data === 'object') {
      const data = error.data as { code?: string; message?: string };
      if (data.code === 'sign_in_required') throw new TimeParserAPIError(data.message ?? 'Please sign in again.', 401, 'sign_in_required');
      if (data.code === 'rate_limited' || data.code === 'shared_limit' || data.code === 'account_daily_limit') {
        throw new TimeParserAPIError(data.message ?? 'Smart parsing is busy. Try again later.', 429,
          data.code === 'account_daily_limit' ? 'shared_limit' : data.code,
          undefined, undefined, false, false, false, !token);
      }
      if (data.code === 'guest_input_limit' || data.code === 'guest_invalid' || data.code === 'guest_model_limit') {
        throw new TimeParserAPIError(data.message ?? 'Guest smart parsing could not accept this input.', 400, data.code,
          undefined, undefined, false, false, false, !token && data.code !== 'guest_invalid');
      }
      if (data.code === 'admission_unavailable') {
        throw new TimeParserAPIError(data.message ?? 'Smart parsing is temporarily unavailable.', 503, data.code,
          undefined, undefined, false, false, false, !token);
      }
      if (data.code === 'parse_timeout') throw new TimeParserAPIError(data.message ?? 'Smart parsing took too long.', 504, 'parse_timeout');
    }
    throw error;
  }
  finally { signal.removeEventListener('abort', onAbort); }
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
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
