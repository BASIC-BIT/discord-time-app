'use node';

import { v, ConvexError, type Infer } from 'convex/values';
import { action } from './_generated/server';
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

export function guestModelFetch(onLimit?: (reason: GuestModelLimit) => void): typeof fetch {
  let calls = 0;
  return async (input, init) => {
    if (!String(input).endsWith('/responses')) throw new Error('Guest model requests require the Responses API.');
    const limitExceeded = (reason: GuestModelLimit) => {
      onLimit?.(reason);
      return new Error('Guest model request limit exceeded.');
    };
    if (typeof init?.body !== 'string') throw new TypeError('Unsupported guest model request body.');
    if (++calls > GUEST_MAX_MODEL_REQUESTS) throw limitExceeded('calls');
    if (init.body.length > GUEST_MAX_PROVIDER_REQUEST_BYTES) throw limitExceeded('body');
    let body: string;
    try {
      body = JSON.stringify({ ...JSON.parse(init.body), max_output_tokens: GUEST_MAX_OUTPUT_TOKENS });
    } catch {
      throw new TypeError('Invalid guest model request JSON.');
    }
    if (new TextEncoder().encode(body).length > GUEST_MAX_PROVIDER_REQUEST_BYTES) throw limitExceeded('body');
    const headers = new Headers(init.headers);
    headers.delete('content-length');
    const response = await fetch(input, { ...init, headers, body });
    if (response.ok) {
      const parsed = await response.clone().json().catch(() => null);
      if (parsed?.incomplete_details?.reason === 'max_output_tokens') onLimit?.('output');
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

export const parse = action({
  args: { text: v.string(), tz: v.string(), now: v.string(), requestId: v.string(), installId: v.optional(v.string()) },
  returns: publicResponse,
  handler: async (ctx, args): Promise<Infer<typeof publicResponse>> => {
    const identity = await ctx.auth.getUserIdentity();
    let guest = !identity;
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
    const admit = async (useGuestQuota: boolean) => {
      try {
        return await admitWithConflictRetries(() => ctx.runMutation(internal.limits.admit, useGuestQuota ? { guestInstallId: installId } : {}));
      } catch (error) {
        if (error instanceof ConvexError) throw error;
        if (error && typeof error === 'object' && 'data' in error && error.data && typeof error.data === 'object'
          && 'code' in error.data && 'message' in error.data && typeof error.data.message === 'string'
          && (error.data.code === 'sign_in_required' || error.data.code === 'rate_limited' || error.data.code === 'shared_limit' || error.data.code === 'account_daily_limit' || error.data.code === 'admission_unavailable')) {
          throw new ConvexError({ code: error.data.code, message: error.data.message });
        }
        console.warn('Smart parsing admission failed', { name: error instanceof Error ? error.name : 'UnknownError' });
        throw new ConvexError({ code: 'admission_unavailable', message: 'Smart parsing is temporarily unavailable. Try again shortly.' });
      }
    };
    let admission;
    try {
      admission = await admit(guest);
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
        admission = await admit(true);
        guest = true;
      } catch (guestError) {
        const guestCode = admissionCode(guestError);
        if (guestCode === 'sign_in_required' || guestCode === 'rate_limited' || guestCode === 'shared_limit') throw accountLimit;
        throw guestError;
      }
    }
    const started = Date.now();
    const deadline = AbortSignal.timeout(30_000);
    let result: TemporalParseResponse | undefined;
    let usageEvents = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let usageComplete = true;
    const guard: { limit?: GuestModelLimit } = {};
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
        ...(guest ? { openaiFetch: guestModelFetch(reason => { guard.limit = reason; }) } : {}),
        features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true },
        signal: deadline,
        deadlineMs: started + 30_000,
        onModelUsage(usage) {
          usageEvents += 1;
          if (usage === null) usageComplete = false;
          else { inputTokens += usage.inputTokens; outputTokens += usage.outputTokens; }
        },
      });
      deadline.throwIfAborted();
      if (guard.limit && result.status !== 'needs_clarification' && (result.status !== 'resolved' || !result.validation.passed)) throw guestLimitError();
      // Parser additions are private until explicitly included here and in the return validator.
      return {status:result.status,confidence:result.confidence,method:result.method,assumptions:[],
        ...(result.status==='resolved'?{
          kind:result.kind??'instant',
          ...(result.epoch===undefined?{}:{epoch:result.epoch}),
          ...(result.suggestedFormatIndex===undefined?{}:{suggestedFormatIndex:result.suggestedFormatIndex}),
          ...(result.range===undefined?{}:{range:publicRange(result.range)}),
          ...(result.canonical===undefined?{}:{canonical:publicCanonical(result.canonical)}),
        }:{}),
        ...(result.status==='needs_clarification'?{
          ...(result.clarificationQuestion===undefined?{}:{clarificationQuestion:result.clarificationQuestion}),
          ...(result.clarificationAlternatives===undefined?{}:{clarificationAlternatives:result.clarificationAlternatives.map(publicAlternative)}),
        }:{}),
        ambiguity:result.validation.passed?[]:['Smart parsing could not verify this expression.'],
        validation:{passed:result.validation.passed,checks:[],warnings:result.validation.passed?[]:['Smart parsing could not verify this expression.']},
        debug:{model:MODEL,reasoningEffort:'low',ambiguousTimeZone:result.debug?.ambiguousTimeZone===true},
      };
    } catch (error) {
      // Log diagnostic metadata without raw prompts, provider messages, or credentials.
      console.error('Hosted parsing failed', { requestId: args.requestId, name: error instanceof Error ? error.name : 'UnknownError',
        status: error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null });
      if (deadline.aborted) throw new ConvexError({ code: 'parse_timeout', message: 'Smart parsing took too long. Try rewording the expression or choose the date and time.' });
      if (guard.limit) throw guestLimitError();
      throw new ConvexError('Hosted parsing is unavailable. Try again shortly.');
    } finally {
      const status = deadline.aborted ? 'timeout' : result?.status ?? 'error';
      const tokens = {
        inputTokens: usageEvents ? inputTokens : result?.debug?.inputTokens ?? 0,
        outputTokens: usageEvents ? outputTokens : result?.debug?.outputTokens ?? 0,
      };
      if (guest) {
        console.info('Guest smart parse', { status, durationMs: Date.now() - started, ...tokens, limit: guard.limit, monthlyRemaining: admission?.remainingGuestRequests, usageComplete: result !== undefined && usageComplete });
      }
      if (identity) {
        try {
          await ctx.runMutation(internal.usage.record, {
            requestId: args.requestId, model: MODEL, status,
            durationMs: Date.now() - started, inputLength: args.text.length,
            ...tokens,
            usageComplete: result !== undefined && usageComplete,
          });
        } catch { console.warn('Could not record parsing usage', { requestId: args.requestId }); }
      }
    }
  },
});
