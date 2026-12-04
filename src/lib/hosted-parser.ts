import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';
import { getHostedAuthToken, hostedConfigured } from './hosted-auth';
import { ConvexError } from 'convex/values';
import { TimeParserAPIError, type ParseResponse } from './api-client';
import { isGuestInstallId } from '../../shared/guest-install-id';

let guestInstallId: string | undefined;

function getGuestInstallId(): string {
  if (guestInstallId) return guestInstallId;
  try {
    const key = 'hammeroverlay-guest-install-id';
    const stored = localStorage.getItem(key) ?? '';
    guestInstallId = isGuestInstallId(stored) ? stored : crypto.randomUUID();
    localStorage.setItem(key, guestInstallId);
  } catch {
    guestInstallId ??= crypto.randomUUID();
  }
  return guestInstallId;
}

function relayErrorData(error: unknown): { code?: string; message?: string } | undefined {
  if (error instanceof ConvexError && error.data && typeof error.data === 'object') return error.data as { code?: string; message?: string };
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
  const relayUrl = import.meta.env.VITE_CONVEX_URL;
  const args = { text, tz, now, requestId };
  const parseAsGuest = () => new ConvexHttpClient(relayUrl).action(api.temporal.parse, { ...args, installId: getGuestInstallId() });
  const parse = async () => {
    if (!token) return parseAsGuest();
    const client = new ConvexHttpClient(relayUrl);
    client.setAuth(token);
    try {
      return await client.action(api.temporal.parse, args);
    } catch (error) {
      const code = relayErrorData(error)?.code;
      // Both codes come from admission, so the account attempt did no model work.
      if (signal.aborted || (code !== 'shared_limit' && code !== 'rate_limited')) throw error;
      try {
        return await parseAsGuest();
      } catch (guestError) {
        const guestCode = relayErrorData(guestError)?.code;
        if (guestCode === 'sign_in_required' || guestCode === 'guest_input_limit') throw error;
        throw guestError;
      }
    }
  };
  // shortcut: Convex actions cannot be cancelled by the client; discard stale results and bound server work.
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  let result;
  try { result = await Promise.race([parse(), aborted]); }
  catch (error) {
    const data = relayErrorData(error);
    if (data) {
      if (data.code === 'sign_in_required') throw new TimeParserAPIError(data.message ?? 'Please sign in again.', 401, 'sign_in_required');
      if (data.code === 'rate_limited') throw new TimeParserAPIError(data.message ?? 'Please try again shortly.', 429, 'rate_limited');
      if (data.code === 'shared_limit') throw new TimeParserAPIError(data.message ?? 'Smart parsing has reached its shared limit. Try again later.', 429, 'shared_limit');
      if (data.code === 'guest_input_limit' || data.code === 'guest_invalid' || data.code === 'guest_model_limit') throw new TimeParserAPIError(data.message ?? 'Guest smart parsing could not accept this input.', 400, data.code);
      if (data.code === 'admission_unavailable') throw new TimeParserAPIError(data.message ?? 'Smart parsing is temporarily unavailable.', 503, data.code);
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
