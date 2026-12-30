'use node';

import { v, ConvexError, type Infer } from 'convex/values';
import { action, internalAction, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import { admitWithConflictRetries } from './admission';
import { parseTemporalExpression } from '../api/src/temporal/index';
import { DISCORD_TIMESTAMP_MAX_INPUT_CHARS } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalParseResponse, TemporalRangeResult, TemporalRangeEndpoint, TemporalClarificationAlternative } from '../api/src/temporal/types';
import { Temporal } from '@js-temporal/polyfill';
import { isGuestInstallId } from '../shared/guest-install-id';

const MODEL = 'gpt-6-luna';
const GUEST_INPUT_LIMIT = 1_024;
const GUEST_MAX_MODEL_REQUESTS = 4;
const GUEST_MAX_PROVIDER_REQUEST_BYTES = 65_536;
const GUEST_MAX_OUTPUT_TOKENS = 2_048;
type GuestModelLimit = 'calls' | 'body' | 'output';

function guestBody(raw: string, decision: boolean): string {
  try {
    const data = JSON.parse(raw);
    // Decisions has typed answers and does not accept an output token cap.
    return JSON.stringify(decision ? data : { ...data, max_output_tokens: GUEST_MAX_OUTPUT_TOKENS });
  } catch {
    throw new TypeError('Invalid guest model request JSON.');
  }
}

function recordResponse(parsed: unknown, onLimit?: (reason: GuestModelLimit) => void, onTier?: (fast: boolean) => void) {
  if (!parsed || typeof parsed !== 'object') return;
  const data = parsed as { incomplete_details?: { reason?: string }; service_tier?: string };
  if (data.incomplete_details?.reason === 'max_output_tokens') onLimit?.('output');
  if (data.service_tier) onTier?.(data.service_tier === 'fast' || data.service_tier === 'priority');
}

export function guestModelFetch(onLimit?: (reason: GuestModelLimit) => void, onTier?: (fast: boolean) => void): typeof fetch {
  let calls = 0;
  return async (input, init) => {
    const decision = String(input) === 'https://api.openai.com/v1/decisions';
    if (!decision && String(input) !== 'https://api.openai.com/v1/responses') {
      throw new Error('Guest model requests require the Responses API or Decisions API.');
    }
    const limitExceeded = (reason: GuestModelLimit) => {
      onLimit?.(reason);
      return new Error('Guest model request limit exceeded.');
    };
    if (typeof init?.body !== 'string') throw new TypeError('Unsupported guest model request body.');
    if (++calls > GUEST_MAX_MODEL_REQUESTS) throw limitExceeded('calls');
    if (init.body.length > GUEST_MAX_PROVIDER_REQUEST_BYTES) throw limitExceeded('body');
    const body = guestBody(init.body, decision);
    if (new TextEncoder().encode(body).length > GUEST_MAX_PROVIDER_REQUEST_BYTES) throw limitExceeded('body');
    const headers = new Headers(init.headers);
    headers.delete('content-length');
    const response = await fetch(input, { ...init, headers, body });
    if (!decision && response.ok) {
      const parsed = await response.clone().json().catch(() => null);
      recordResponse(parsed, onLimit, onTier);
    }
    return response;
  };
}
const precision = v.union(v.literal('date'), v.literal('time'), v.literal('datetime'), v.literal('relative'));
const canonical = v.object({ isoInstant:v.string(), zonedDateTime:v.string(), timeZone:v.string(), precision, weekday:v.optional(v.string()) });
const endpoint = v.object({ epoch:v.number(), suggestedFormatIndex:v.number(), canonical });
const range = v.object({ start:endpoint, end:endpoint, discord:v.string() });
const kind = v.union(v.literal('instant'),v.literal('time_range'));
const alternative = v.object({ label:v.string(), kind:v.optional(kind), epoch:v.number(), suggestedFormatIndex:v.number(), range:v.optional(range), confidence:v.number(), method:v.string(), canonical, assumptions:v.array(v.string()) });
const publicResponse = v.object({
  status:v.union(v.literal('resolved'),v.literal('ambiguous'),v.literal('needs_clarification'),v.literal('failed')),
  kind:v.optional(kind), epoch:v.optional(v.number()), suggestedFormatIndex:v.optional(v.number()), range:v.optional(range),
  confidence:v.number(), method:v.string(), canonical:v.optional(canonical), assumptions:v.array(v.string()), ambiguity:v.array(v.string()),
  validation:v.object({passed:v.boolean(),checks:v.array(v.string()),warnings:v.array(v.string())}),
  clarificationQuestion:v.optional(v.string()), clarificationAlternatives:v.optional(v.array(alternative)),
  debug:v.object({model:v.string(),reasoningEffort:v.string(),ambiguousTimeZone:v.boolean()}),
});
function publicCanonical(value: NonNullable<TemporalParseResponse['canonical']>) {
  return {isoInstant:value.isoInstant,zonedDateTime:value.zonedDateTime,timeZone:value.timeZone,precision:value.precision,...(value.weekday===undefined?{}:{weekday:value.weekday})};
}
function publicEndpoint(value: TemporalRangeEndpoint) {
  return {epoch:value.epoch,suggestedFormatIndex:value.suggestedFormatIndex,canonical:publicCanonical(value.canonical)};
}
function publicRange(value: TemporalRangeResult) {
  return {start:publicEndpoint(value.start),end:publicEndpoint(value.end),discord:value.discord};
}
function publicAlternative(value: TemporalClarificationAlternative) {
  return {label:value.label,...(value.kind===undefined?{}:{kind:value.kind}),epoch:value.epoch,suggestedFormatIndex:value.suggestedFormatIndex,
    ...(value.range===undefined?{}:{range:publicRange(value.range)}),confidence:value.confidence,method:value.method,canonical:publicCanonical(value.canonical),assumptions:[]};
}

function admissionCode(error: unknown): unknown {
  if (error instanceof ConvexError && error.data && typeof error.data === 'object' && 'code' in error.data) return error.data.code;
}

const parseArgs = v.object({
  text: v.string(),
  tz: v.string(),
  now: v.string(),
  requestId: v.string(),
  installId: v.optional(v.string()),
});

function validateInstall(args: Infer<typeof parseArgs>, guest: boolean) {
  const installId = args.installId ?? '';
  if (guest && !installId) {
    throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use hosted parsing.' });
  }
  const validInstall = isGuestInstallId(installId);
  if (guest && !validInstall) {
    throw new ConvexError({ code: 'guest_invalid', message: 'Guest smart parsing could not identify this install.' });
  }
  if (guest && args.text.length > GUEST_INPUT_LIMIT) {
    throw new ConvexError({ code: 'guest_input_limit', message: 'Guest smart parsing supports up to 1,024 characters. Shorten the input.' });
  }
  return { validInstall, installId };
}

function validateRequest(args: Infer<typeof parseArgs>, guest: boolean) {
  const { validInstall, installId } = validateInstall(args, guest);
  if (!args.text.trim() || args.text.length > DISCORD_TIMESTAMP_MAX_INPUT_CHARS || !args.requestId || args.requestId.length > 128) {
    throw new ConvexError('Invalid temporal request.');
  }
  try { Temporal.Instant.from(args.now); }
  catch { throw new ConvexError('Invalid reference time.'); }
  try { new Intl.DateTimeFormat('en-US', { timeZone: args.tz }); }
  catch { throw new ConvexError('Invalid timezone.'); }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new ConvexError('Hosted parsing is not configured yet.');
  const eligibleForGuestFallback = validInstall && args.text.length <= GUEST_INPUT_LIMIT;
  return { apiKey, installId, eligibleForGuestFallback };
}

function parseAdmissionError(error: unknown) {
  if (!error || typeof error !== 'object' || !('data' in error)) return;
  const data = error.data;
  if (!data || typeof data !== 'object' || !('code' in data) || !('message' in data) || typeof data.message !== 'string') return;
  const { code, message } = data;
  if (code === 'sign_in_required' || code === 'rate_limited' || code === 'shared_limit'
    || code === 'account_daily_limit' || code === 'admission_unavailable') {
    return new ConvexError({ code, message });
  }
}

async function requestAdmission(ctx: ActionCtx, guestInstallId?: string) {
  try {
    const quota = guestInstallId === undefined ? {} : { guestInstallId };
    return await admitWithConflictRetries(() => ctx.runMutation(internal.limits.admit, quota));
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    const known = parseAdmissionError(error);
    if (known) throw known;
    console.warn('Smart parsing admission failed', { name: error instanceof Error ? error.name : 'UnknownError' });
    throw new ConvexError({ code: 'admission_unavailable', message: 'Smart parsing is temporarily unavailable. Try again shortly.' });
  }
}

async function admitParse(ctx: ActionCtx, guest: boolean, installId: string, eligibleForGuestFallback: boolean) {
  try {
    const admission = await requestAdmission(ctx, guest ? installId : undefined);
    return { guest, admission };
  } catch (error) {
    const code = admissionCode(error);
    if (guest || code !== 'account_daily_limit') throw error;
    // Released clients recognize shared_limit. Keep the reason for guest-capable clients.
    const accountLimit = new ConvexError({
      code: 'shared_limit',
      reason: 'account_daily_limit',
      message: 'This account has reached its daily smart parsing limit. Try again tomorrow.',
    });
    if (!eligibleForGuestFallback) throw accountLimit;
    try {
      const admission = await requestAdmission(ctx, installId);
      return { guest: true, admission };
    } catch (guestError) {
      const guestCode = admissionCode(guestError);
      if (guestCode === 'sign_in_required' || guestCode === 'rate_limited' || guestCode === 'shared_limit') throw accountLimit;
      throw guestError;
    }
  }
}

function resolvedFields(result: TemporalParseResponse) {
  if (result.status !== 'resolved') return {};
  return {
    kind: result.kind ?? 'instant',
    ...(result.epoch === undefined ? {} : { epoch: result.epoch }),
    ...(result.suggestedFormatIndex === undefined ? {} : { suggestedFormatIndex: result.suggestedFormatIndex }),
    ...(result.range === undefined ? {} : { range: publicRange(result.range) }),
    ...(result.canonical === undefined ? {} : { canonical: publicCanonical(result.canonical) }),
  };
}

function publicResult(result: TemporalParseResponse): Infer<typeof publicResponse> {
  // Parser additions are private until explicitly included here and in the return validator.
  const unverified = 'Smart parsing could not verify this expression.';
  return {
    status: result.status,
    confidence: result.confidence,
    method: result.method,
    assumptions: [],
    ...resolvedFields(result),
    ...(result.status === 'needs_clarification' ? {
      ...(result.clarificationQuestion === undefined ? {} : { clarificationQuestion: result.clarificationQuestion }),
      ...(result.clarificationAlternatives === undefined ? {} : { clarificationAlternatives: result.clarificationAlternatives.map(publicAlternative) }),
    } : {}),
    ambiguity: result.validation.passed ? [] : [unverified],
    validation: { passed: result.validation.passed, checks: [], warnings: result.validation.passed ? [] : [unverified] },
    debug: { model: MODEL, reasoningEffort: 'low', ambiguousTimeZone: result.debug?.ambiguousTimeZone === true },
  };
}

function logParseError(requestId: string, error: unknown) {
  // Log diagnostic metadata without raw prompts, provider messages, or credentials.
  console.error('Hosted parsing failed', {
    requestId,
    name: error instanceof Error ? error.name : 'UnknownError',
    status: error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null,
  });
}

function usageTracker() {
  let usageEvents = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let usageComplete = true;
  return {
    record(usage: { inputTokens: number; outputTokens: number } | null) {
      usageEvents += 1;
      if (usage === null) usageComplete = false;
      else { inputTokens += usage.inputTokens; outputTokens += usage.outputTokens; }
    },
    totals(result: TemporalParseResponse | undefined) {
      return {
        inputTokens: usageEvents ? inputTokens : result?.debug?.inputTokens ?? 0,
        outputTokens: usageEvents ? outputTokens : result?.debug?.outputTokens ?? 0,
        usageComplete: result !== undefined && usageComplete,
      };
    },
  };
}

function shouldReportLimit(result: TemporalParseResponse) {
  return result.status !== 'needs_clarification' && (result.status !== 'resolved' || !result.validation.passed);
}

function modelTimings(result: TemporalParseResponse | undefined) {
  // Log durations only. The trace also contains the request and private model output.
  if (!result?.debug?.trace) return {};
  const timings = { planningMs: 0, verificationMs: 0, planAttempts: 0, decisionMs: 0, decisionAccepted: false };
  for (const step of result.debug.trace) {
    if (step.name === 'plan_ir_planner') {
      timings.planningMs += step.durationMs ?? 0;
      timings.planAttempts++;
    }
    if (step.name === 'plan_ir_final_validation') timings.verificationMs += step.durationMs ?? 0;
    if (step.name === 'plan_ir_decision') {
      timings.decisionMs += step.durationMs ?? 0;
      timings.decisionAccepted = (step.output as { accepted?: boolean })?.accepted === true;
    }
  }
  return timings;
}

// Load this same Node module on overlay open. No model, admission, identity or database access.
export const warm = internalAction({
  args: {},
  returns: v.null(),
  handler: () => null,
});

export const parse = action({
  args: parseArgs.fields,
  returns: publicResponse,
  handler: async (ctx, args): Promise<Infer<typeof publicResponse>> => {
    const handlerStarted = Date.now();
    const identity = await ctx.auth.getUserIdentity();
    const { apiKey, installId, eligibleForGuestFallback } = validateRequest(args, !identity);
    const admissionStarted = Date.now();
    const { guest, admission } = await admitParse(ctx, !identity, installId, eligibleForGuestFallback);
    const started = Date.now();
    const compactPlanSteps = process.env.TEMPORAL_COMPACT_PLAN_STEPS === 'true';
    const fastServiceTier = process.env.TEMPORAL_FAST_SERVICE_TIER === 'true';
    const decisionVerifier = process.env.TEMPORAL_DECISION_VERIFIER === 'true';
    const deadline = AbortSignal.timeout(30_000);
    let result: TemporalParseResponse | undefined;
    const usage = usageTracker();
    const guard: { limit?: GuestModelLimit; fastResponses: number; otherResponses: number } = { fastResponses: 0, otherResponses: 0 };
    const guestLimitError = () => new ConvexError({
      code: 'guest_model_limit',
      message: guard.limit === 'output'
        ? 'Smart parsing could not finish its answer. Try a shorter expression.'
        : guard.limit === 'body'
          ? 'Smart parsing needed too much context. Try a shorter expression.'
          : 'Smart parsing reached its processing limit. Try a simpler expression.',
    });
    try {
      result = await parseTemporalExpression({
        text: args.text, timeZone: args.tz, referenceInstant: args.now,
        requestId: args.requestId, openaiApiKey: apiKey,
        openaiModel: MODEL, openaiReasoningEffort: 'low',
        ...(guest ? { maxModelRequests: GUEST_MAX_MODEL_REQUESTS, openaiFetch: guestModelFetch(
          reason => { guard.limit = reason; },
          fast => { if (fast) guard.fastResponses++; else guard.otherResponses++; },
        ) } : {}),
        features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true, compactPlanSteps, fastServiceTier, decisionVerifier },
        signal: deadline,
        deadlineMs: started + 30_000,
        onModelUsage: usage.record,
      });
      deadline.throwIfAborted();
      if (guard.limit && shouldReportLimit(result)) throw guestLimitError();
      return publicResult(result);
    } catch (error) {
      logParseError(args.requestId, error);
      if (deadline.aborted) throw new ConvexError({ code: 'parse_timeout', message: 'Smart parsing took too long. Try rewording the expression or choose the date and time.' });
      if (guard.limit) throw guestLimitError();
      throw new ConvexError('Hosted parsing is unavailable. Try again shortly.');
    } finally {
      const status = deadline.aborted ? 'timeout' : result?.status ?? 'error';
      const { usageComplete, ...tokens } = usage.totals(result);
      if (guest) {
        console.info('Guest smart parse', {
          status, durationMs: Date.now() - started, ...tokens, ...guard,
          beforeAdmissionMs: admissionStarted - handlerStarted, admissionMs: started - admissionStarted,
          compactPlanSteps, fastServiceTier, decisionVerifier, ...modelTimings(result),
          monthlyRemaining: admission?.remainingGuestRequests, usageComplete,
        });
      }
      if (identity) {
        try {
          await ctx.runMutation(internal.usage.record, {
            requestId: args.requestId, model: MODEL, status,
            durationMs: Date.now() - started, inputLength: args.text.length,
            ...tokens,
            usageComplete,
          });
        } catch { console.warn('Could not record parsing usage', { requestId: args.requestId }); }
      }
    }
  },
});
