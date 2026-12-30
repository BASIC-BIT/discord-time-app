import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import { sendNotification } from '@tauri-apps/plugin-notification';
import { createAPIClient, TimeParserAPIError, type ParseResponse } from '../../lib/api-client';
import { canUseHostedFallback, parseHostedTime, prepareHostedAccess, prepareHostedParse } from '../../lib/hosted-parser';
import { parseFallback } from '../../lib/parse';
import { DEVELOPER_SETTINGS } from '../../lib/developerSettings';

export type ParseRequest = {
  text: string;
  timezone: string;
  lastEditAt: number;
  isFromClipboard: boolean;
  requestId: string;
  signal: AbortSignal;
  referenceInstant: string;
  deterministicPreflight: boolean;
  discordReferenceRouting: boolean;
  discordReferenceShadow: boolean;
  useLlmParsing: boolean;
  active: () => boolean;
};

type ParseEvents = {
  setCanRetryFallback: (value: boolean) => void;
  clearProgressTimers: () => void;
  setParseProgressMessage: (message: string) => void;
  setGenerationId: (value: string | null) => void;
  setEndpointWarming: (value: boolean) => void;
  setWarmingText: (value: string | null) => void;
};

export type ParseOutcome = {
  result: ParseResponse | null;
  apiError: Error | null;
  canRetryClipboardWithCloud: boolean;
};

export function containsReference(text: string): boolean {
  const referenceRouting = classifyDiscordTimestampInput(text);
  return referenceRouting.references.length > 0 || referenceRouting.malformedCount > 0;
}

function prepareForTypedInput({ useLlmParsing, isFromClipboard, signal }: ParseRequest) {
  return useLlmParsing && !isFromClipboard ? prepareHostedAccess(signal) : undefined;
}

export async function requestParse(
  apiClient: NonNullable<Awaited<ReturnType<typeof createAPIClient>>>,
  request: ParseRequest,
  events: ParseEvents,
): Promise<ParseOutcome | undefined> {
  const { text, timezone, signal, requestId, referenceInstant, deterministicPreflight, discordReferenceRouting, discordReferenceShadow, active } = request;
  const access = prepareForTypedInput(request);
  try {
    const result = await apiClient.parseTime(text, timezone, signal, {
      requestId,
      now: referenceInstant,
      deterministicPreflight,
      discordReferenceRouting,
      discordReferenceShadow,
    });
    if (!active()) return;
    events.setGenerationId(result.generationId);
    if (result.debug?.endpointWarming === true) {
      events.setWarmingText(result.method.startsWith('agent+') ? null : text);
      events.setEndpointWarming(true);
    }
    console.log("API Result: ", result);
    return { result, apiError: null, canRetryClipboardWithCloud: false };
  } catch (error) {
    if (!active()) return;
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (!request.useLlmParsing || !canUseHostedFallback(error)) return failedRequest(error, events, false);
    if (!request.isFromClipboard) return requestHostedParse(request, events, error, prepareHostedParse(signal, access));
    events.setCanRetryFallback(true);
    return failedRequest(error, events, true);
  }
}

function failedRequest(error: unknown, events: ParseEvents, canRetryClipboardWithCloud: boolean): ParseOutcome {
  const apiError = error instanceof Error ? error : new Error('Unknown API parsing error');
  if (error instanceof TimeParserAPIError) events.setGenerationId(error.generationId ?? null);
  console.error('API parsing failed:', error);
  return { result: null, apiError, canRetryClipboardWithCloud };
}

function hostedFailureMessage(failure: TimeParserAPIError, localMessage: string): string {
  // Release builds cannot sign in, so both sign-in prompts become plain messages.
  if (failure.code === 'sign_in_required') {
    return DEVELOPER_SETTINGS ? localMessage ?? failure.message : 'Cloud parsing is unavailable right now. Simple times still work.';
  }
  if (!DEVELOPER_SETTINGS && failure.offerSignIn && failure.code === 'shared_limit') {
    return 'Cloud limit reached. Simple times still work.';
  }
  return failure.message;
}

async function requestHostedParse(
  request: ParseRequest, events: ParseEvents, fallbackError: TimeParserAPIError,
  preparation: ReturnType<typeof prepareHostedParse>,
): Promise<ParseOutcome | undefined> {
  const { text, timezone, referenceInstant, requestId, signal, active } = request;
  const { clearProgressTimers, setParseProgressMessage, setGenerationId, setEndpointWarming, setCanRetryFallback } = events;
  const localMessage = fallbackError.message;
  clearProgressTimers();
  // Debounce and local parsing count toward the idle period before uncancellable cloud work.
  const remainingMs = Math.ceil(request.lastEditAt + 1000 - performance.now());
  if (remainingMs > 0) {
    setParseProgressMessage('Preparing smart fallback');
    await new Promise(resolve => window.setTimeout(resolve, remainingMs));
  }
  if (!active()) return;
  setParseProgressMessage('Parsing with smart fallback. This may take a few seconds');
  try {
    const result = await parseHostedTime(text, timezone, referenceInstant, requestId, signal, preparation);
    if (!active()) return;
    if (!result) return failedRequest(fallbackError, events, false);
    setGenerationId(result.generationId);
    setEndpointWarming(fallbackError.endpointWarming);
    events.setWarmingText(null);
    return { result, apiError: null, canRetryClipboardWithCloud: false };
  } catch (hostedError) {
    if (hostedError instanceof Error && hostedError.name === 'AbortError') throw hostedError;
    const failure = hostedError instanceof TimeParserAPIError ? hostedError : new TimeParserAPIError('Smart fallback is unavailable. Try again shortly.', 503);
    const message = hostedFailureMessage(failure, localMessage);
    const error = new TimeParserAPIError(message, failure.status, failure.code, failure.alternatives, failure.generationId,
      failure.endpointWarming, failure.llmFallbackAttempted, failure.ambiguousTimeZone, failure.offerSignIn);
    setCanRetryFallback(failure.code !== 'parse_timeout' && (failure.code === 'rate_limited' || (failure.status ?? 0) >= 500));
    return failedRequest(error, events, false);
  }
}

export function requiresVerification(result: ParseResponse): boolean {
  return !result.debug?.serverValidated && result.method === 'agent+plan' && result.kind !== 'time_range';
}

export function warnAboutCopiedResult(): void {
  try {
    sendNotification({ title: 'HammerOverlay', body: 'Heads up: that timestamp did not verify. Check it before sending.' });
  } catch (notifyError) {
    console.log('Verification toast failed:', notifyError);
  }
}

export function shouldOfferSignIn(error: Error | null): boolean {
  // Release builds never offer sign-in; stored credentials still work silently in hosted-parser.ts.
  return DEVELOPER_SETTINGS && error instanceof TimeParserAPIError && (error.code === 'sign_in_required' || !!error.offerSignIn);
}

export function offlineEstimate(text: string, hasClient: boolean, isFromClipboard: boolean, hasDiscordReference: boolean) {
  return hasClient || isFromClipboard || hasDiscordReference ? null : parseFallback(text);
}
