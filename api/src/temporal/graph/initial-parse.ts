import { Temporal } from '@js-temporal/polyfill';
import { candidateFromProposal, candidateToEpoch } from '../deterministic';
import { resolveTimeZone } from '../timezones';
import type { TemporalToolImplementations } from '../tools';
import type {
  TemporalParseRequest,
  TemporalFeatureFlags,
  TemporalParseResponse,
  TemporalClarificationAlternative,
  Candidate,
  CalendarContext,
  TemporalAgentTraceStep,
} from '../types';
import { bareHourAlternatives } from './ambiguity';
import {
  parseExplicitDatedTimeRangeParts,
  parseExplicitBareTimeRangeParts,
  TOP_LEVEL_NEXT_WEEKDAY_PATTERN,
  type ExplicitDatedTimeRangeParts,
  type ExplicitBareTimeRangeParts,
} from './clock-mentions';
import { validateFinalAnswer, responseFromRejectedFinalValidation } from './final-validation';
import {
  nowMs,
  elapsedMs,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_REASONING_EFFORT,
  uniqueStrings,
  errorMessage,
  type TemporalGraphOptions,
} from './graph-context';
import { createChatModel, createLangfuseHandler, getLangfuseTraceId, attachModelUsageDebug } from './model';
import { validateRange } from './plan-execution';
import type { PlanRangeResult } from './plan-types';
import {
  enrichCandidate,
  responseFromEnrichedCandidate,
  responseFromEnrichedRange,
  discordTimestamp,
  DISCORD_TIMESTAMP_FORMAT_CODES,
} from './response';

const DISCORD_TIMESTAMP_RANGE_PATTERN = /^\s*<t:(\d+)(:[tTdDfFR])?>\s*(?:-|–|—|\bto\b)\s*<t:(\d+)(:[tTdDfFR])?>\s*$/i;
type ExplicitDiscordTimestampRangeParts = {
  startEpochSeconds: string;
  startFormatCode: string;
  endEpochSeconds: string;
  endFormatCode: string;
};

export async function deterministicParse(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalParseResponse> {
  const startedAt = nowMs();
  const explicitRange = await deterministicExplicitRangeParse(request, implementations, features);
  if (explicitRange !== null) {
    explicitRange.debug = explicitRange.debug ?? {};
    explicitRange.debug.deterministicDurationMs = elapsedMs(startedAt);
    return explicitRange;
  }

  const parsed = await implementations.parseExpression({
    text: request.text,
    calendarContext: request.calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const candidate = parsed.candidates[0];
  if (!candidate) {
    return responseWithoutCandidate(request, implementations, features, parsed.parserNotes, startedAt);
  }

  const enriched = await enrichCandidate(candidate, request, implementations);
  const response = responseFromEnrichedCandidate(
    enriched,
    'deterministic',
    0.75,
    'Deterministic temporal parse.',
    1,
    0,
    0,
    undefined,
    undefined,
    undefined,
    request.text,
  );
  response.debug = response.debug ?? {};
  response.debug.deterministicDurationMs = elapsedMs(startedAt);
  return response;
}

async function responseWithoutCandidate(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features: TemporalFeatureFlags | undefined,
  parserNotes: string[],
  startedAt: number,
): Promise<TemporalParseResponse> {
  const needsTimeClarification = parserNotes.some((note) => note.includes('unresolved time signal'));
  const timeZones = resolveTimeZone(request);
  const needsTimeZoneClarification = timeZones.status === 'ambiguous'
    && parserNotes.includes(timeZones.clarificationQuestion ?? 'Input contains an ambiguous timezone reference.');
  const singleTimeZoneChoice = needsTimeZoneClarification
    && new Set(timeZones.candidates.map(zone => zone.matchedText.toLowerCase())).size === 1;
  const needsClarification = needsTimeClarification || needsTimeZoneClarification;
  const warning = parserNotes[0] ?? 'No deterministic parse candidate found.';
  const clarificationAlternatives = needsTimeClarification ? await bareHourAlternatives(request, implementations, features) : [];
  const response: TemporalParseResponse = {
    status: needsClarification ? 'needs_clarification' : 'failed',
    confidence: 0,
    method: 'fallback',
    assumptions: [],
    ambiguity: needsClarification ? [warning] : [],
    validation: { passed: false, warnings: parserNotes, checks: needsClarification ? ['deterministic_preflight'] : [] },
    debug: { candidateCount: 0, deterministicDurationMs: elapsedMs(startedAt), ambiguousTimeZone: singleTimeZoneChoice },
  };
  if (needsClarification) {
    response.clarificationQuestion = clarificationPrompt(needsTimeZoneClarification, timeZones.clarificationQuestion, warning, clarificationAlternatives);
    if (clarificationAlternatives.length > 0) {
      response.clarificationAlternatives = clarificationAlternatives;
    }
  }
  return response;
}

function clarificationPrompt(
  needsTimeZoneClarification: boolean,
  timeZoneQuestion: string | undefined,
  warning: string,
  alternatives: TemporalClarificationAlternative[],
): string {
  if (needsTimeZoneClarification) return timeZoneQuestion ?? warning;
  return alternatives.length > 0
    ? 'Which time did you mean?'
    : 'Please include AM or PM, or use 24-hour time like 13:00.';
}

async function deterministicExplicitRangeParse(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalParseResponse | null> {
  const discordParts = parseExplicitDiscordTimestampRangeParts(request.text);
  if (discordParts !== null) {
    return deterministicDiscordTimestampRangeParse(discordParts, request, implementations);
  }

  const datedParts = parseExplicitDatedTimeRangeParts(request.text);
  const parts = datedParts ?? parseExplicitBareTimeRangeParts(request.text);
  if (parts === null) return null;
  const zone = await resolveRangeZone(parts, request, implementations);
  if (zone === null) return null;

  const endpoints = datedParts !== null
    ? await datedRangeEndpoints(datedParts, zone.calendarContext, implementations, features)
    : await bareRangeEndpoints(parts, zone.calendarContext, implementations, features);
  if (endpoints === null) return null;
  const { startCandidate, endCandidate } = endpoints;
  return resolveExplicitRange(parts, request, implementations, startCandidate, endCandidate, zone.resolvedTimeZone?.matchedText ?? '');
}

async function deterministicDiscordTimestampRangeParse(
  parts: ExplicitDiscordTimestampRangeParts,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
): Promise<TemporalParseResponse | null> {
  const startCandidate = candidateFromDiscordTimestampRangePart(parts.startEpochSeconds, request, 'Used explicit Discord timestamp range start from input.');
  const endCandidate = candidateFromDiscordTimestampRangePart(parts.endEpochSeconds, request, 'Used explicit Discord timestamp range end from input.');
  if (startCandidate === null || endCandidate === null) {
    return null;
  }

  const [start, end] = await Promise.all([
    enrichCandidate(startCandidate, request, implementations, `<t:${parts.startEpochSeconds}${parts.startFormatCode}>`),
    enrichCandidate(endCandidate, request, implementations, `<t:${parts.endEpochSeconds}${parts.endFormatCode}>`),
  ]);
  const range: PlanRangeResult = {
    start: { enriched: start, label: 'Start' },
    end: { enriched: end, label: 'End' },
    label: 'Discord timestamp range',
    validation: validateRange(start, end, request.text),
    finalizable: false,
  };
  range.finalizable = range.validation.passed;

  const startFormatIndex = discordTimestampFormatIndex(parts.startFormatCode);
  const endFormatIndex = discordTimestampFormatIndex(parts.endFormatCode);
  const response = responseFromEnrichedRange(
    range,
    'deterministic',
    0.95,
    'Deterministic Discord timestamp range parse.',
    2,
    0,
    0,
    undefined,
    undefined,
    request.text,
  );
  if (response.range !== undefined) {
    response.suggestedFormatIndex = startFormatIndex;
    response.range.start.suggestedFormatIndex = startFormatIndex;
    response.range.end.suggestedFormatIndex = endFormatIndex;
    response.range.discord = `${discordTimestamp(response.range.start.epoch, startFormatIndex)} - ${discordTimestamp(response.range.end.epoch, endFormatIndex)}`;
  }
  return response;
}

function parseExplicitDiscordTimestampRangeParts(text: string): ExplicitDiscordTimestampRangeParts | null {
  const match = DISCORD_TIMESTAMP_RANGE_PATTERN.exec(text);
  if (!match?.[1] || !match[3]) {
    return null;
  }
  return {
    startEpochSeconds: match[1],
    startFormatCode: match[2] ?? ':f',
    endEpochSeconds: match[3],
    endFormatCode: match[4] ?? ':f',
  };
}

function candidateFromDiscordTimestampRangePart(epochSeconds: string, request: TemporalParseRequest, assumption: string): Candidate | null {
  try {
    const instant = Temporal.Instant.fromEpochNanoseconds(BigInt(epochSeconds) * 1_000_000_000n);
    return candidateFromProposal({
      isoInstant: instant.toString(),
      timeZone: request.calendarContext.timeZone,
      precision: 'datetime',
      assumptions: [assumption],
    });
  } catch {
    return null;
  }
}

function discordTimestampFormatIndex(formatCode: string): number {
  const normalized = formatCode === ':r' ? ':R' : formatCode;
  const formatIndex = DISCORD_TIMESTAMP_FORMAT_CODES.findIndex((code) => code === normalized);
  return formatIndex >= 0 ? formatIndex : 4;
}

type ExplicitRangeParts = ExplicitDatedTimeRangeParts | ExplicitBareTimeRangeParts;

async function resolveRangeZone(
  parts: ExplicitRangeParts,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
) {
  const timeZoneResolution = await implementations.resolveTimeZone({ text: request.text, calendarContext: request.calendarContext });
  if (timeZoneResolution.status === 'ambiguous') {
    return null;
  }
  const resolvedTimeZone = timeZoneResolution.status === 'resolved' ? timeZoneResolution.candidates[0] : undefined;
  if (parts.suffixText.length > 0 && resolvedTimeZone === undefined) {
    return null;
  }

  const calendarContext: CalendarContext = {
    ...request.calendarContext,
    timeZone: resolvedTimeZone?.timeZone ?? request.calendarContext.timeZone,
  };
  return { calendarContext, resolvedTimeZone };
}

async function datedRangeEndpoints(
  parts: ExplicitDatedTimeRangeParts,
  calendarContext: CalendarContext,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
) {
  const dateResolved = await implementations.resolveCalendarQuery({
    query: parts.dateText,
    calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const dateCandidate = dateResolved.candidates[0];
  if (dateCandidate === undefined) {
    return null;
  }

  const [startClockResolved, endClockResolved] = await Promise.all([
    implementations.resolveClockTime({ text: parts.startText, calendarContext }),
    implementations.resolveClockTime({ text: parts.endText, calendarContext }),
  ]);
  const startClock = startClockResolved.candidates[0];
  const endClock = endClockResolved.candidates[0];
  if (startClock === undefined || endClock === undefined) {
    return null;
  }

  const date = Temporal.ZonedDateTime.from(dateCandidate.zonedDateTime)
    .withTimeZone(calendarContext.timeZone)
    .toPlainDate()
    .toString();
  const [startCandidate, endCandidate] = await Promise.all([
    implementations.setClockTime({ base: { plainDate: date, timeZone: calendarContext.timeZone }, time: { hour: startClock.hour, minute: startClock.minute }, calendarContext }),
    implementations.setClockTime({ base: { plainDate: date, timeZone: calendarContext.timeZone }, time: { hour: endClock.hour, minute: endClock.minute }, calendarContext }),
  ]);
  return { startCandidate, endCandidate };
}

async function bareRangeEndpoints(
  parts: ExplicitBareTimeRangeParts,
  calendarContext: CalendarContext,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
) {
  const startResolved = await implementations.parseExpression({
    text: parts.startText,
    calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const startCandidate = startResolved.candidates[0];
  if (startCandidate === undefined) {
    return null;
  }

  const endClockResolved = await implementations.resolveClockTime({ text: parts.endText, calendarContext });
  const endClock = endClockResolved.candidates[0];
  if (endClock === undefined) {
    return null;
  }

  const startDate = Temporal.ZonedDateTime.from(startCandidate.zonedDateTime)
    .withTimeZone(calendarContext.timeZone)
    .toPlainDate()
    .toString();
  let endCandidate = await implementations.setClockTime({
    base: { plainDate: startDate, timeZone: calendarContext.timeZone },
    time: { hour: endClock.hour, minute: endClock.minute },
    calendarContext,
  });
  if (candidateToEpoch(endCandidate) <= candidateToEpoch(startCandidate)) {
    endCandidate = await implementations.shiftDateTime({
      base: { zonedDateTime: endCandidate.zonedDateTime },
      delta: { days: 1 },
      calendarContext,
    });
  }

  return { startCandidate, endCandidate };
}

async function resolveExplicitRange(
  parts: ExplicitRangeParts,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  startCandidate: Candidate,
  endCandidate: Candidate,
  timeZoneText: string,
) {
  const dateText = 'dateText' in parts ? parts.dateText : '';
  const validationText = (clockText: string) =>
    [dateText, clockText, timeZoneText].filter((part) => part.length > 0).join(' ');
  const [start, end] = await Promise.all([
    enrichCandidate(startCandidate, request, implementations, validationText(parts.startText)),
    enrichCandidate(endCandidate, request, implementations, validationText(parts.endText)),
  ]);
  const clocks = `${parts.startText}-${parts.endText}`;
  const range: PlanRangeResult = {
    start: { enriched: start, label: parts.startText },
    end: { enriched: end, label: parts.endText },
    label: 'dateText' in parts ? `${dateText} ${clocks}` : clocks,
    validation: validateRange(start, end, request.text),
    finalizable: false,
  };
  range.finalizable = range.validation.passed;
  return responseFromEnrichedRange(
    range,
    'deterministic',
    0.82,
    'Deterministic explicit time range parse.',
    2,
    0,
    0,
    undefined,
    undefined,
    request.text,
  );
}

export async function validateDeterministicResolvedResponse(
  request: TemporalParseRequest,
  response: TemporalParseResponse,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  if (response.kind === 'time_range') {
    return response;
  }
  if (response.status !== 'resolved' || response.canonical === undefined || response.epoch === undefined || options.openaiApiKey === undefined) {
    return response;
  }

  const modelName = options.openaiModel ?? DEFAULT_OPENAI_MODEL;
  const reasoningEffort = options.openaiReasoningEffort ?? DEFAULT_OPENAI_REASONING_EFFORT;
  const model = createChatModel(options.openaiApiKey, modelName, reasoningEffort, options.onModelUsage, options.openaiFetch);
  const trace: TemporalAgentTraceStep[] = [];
  const langfuseHandler = await createLangfuseHandler(options, request);
  const callbacks = langfuseHandler === null ? undefined : [langfuseHandler];
  const candidate = candidateFromResponse(response);
  const enriched = await enrichCandidate(candidate, request, options.implementations);

  try {
    const finalValidationStartedAt = nowMs();
    let usage = { inputTokens: 0, outputTokens: 0 };
    const finalValidation = await validateFinalAnswer(model, request, enriched, 'Deterministic temporal parse.', trace, callbacks, options.signal, (value) => { usage = value; });
    trace.push({
      index: trace.length + 1,
      type: 'final_validation',
      name: 'deterministic_final_validation',
      durationMs: elapsedMs(finalValidationStartedAt),
      output: finalValidation,
    });
    if (!finalValidation.accepted) {
      const rejected = responseFromRejectedFinalValidation(
        enriched,
        finalValidation,
        1,
        0,
        0,
        trace,
        'deterministic',
        getLangfuseTraceId(langfuseHandler),
      );
      attachModelUsageDebug(rejected, 1, usage.inputTokens, usage.outputTokens, options.modelCost);
      return rejected;
    }

    const validated: TemporalParseResponse = {
      ...response,
      confidence: Math.min(0.9, Math.max(response.confidence, finalValidation.confidence)),
      validation: {
        ...response.validation,
        checks: uniqueStrings([...response.validation.checks, 'llm_final_validation']),
      },
      debug: {
        ...response.debug,
        model: modelName,
        reasoningEffort,
        trace,
        finalValidation,
      },
    };
    const traceId = getLangfuseTraceId(langfuseHandler);
    if (traceId !== undefined) {
      validated.debug = validated.debug ?? {};
      validated.debug.langfuseTraceId = traceId;
    }
    attachModelUsageDebug(validated, 1, usage.inputTokens, usage.outputTokens, options.modelCost);
    return validated;
  } catch (error) {
    return {
      ...response,
      validation: {
        ...response.validation,
        warnings: [...response.validation.warnings, `LLM validation failed after deterministic parse: ${errorMessage(error)}`],
      },
      debug: {
        ...response.debug,
        model: modelName,
        reasoningEffort,
        trace,
      },
    };
  }
}

export function candidateFromResponse(response: TemporalParseResponse): Candidate {
  if (response.canonical === undefined) {
    throw new Error('Cannot reconstruct deterministic candidate without canonical response.');
  }
  return {
    id: response.debug?.chosenCandidateId ?? `deterministic_${response.epoch ?? 'unknown'}`,
    isoInstant: response.canonical.isoInstant,
    zonedDateTime: response.canonical.zonedDateTime,
    timeZone: response.canonical.timeZone,
    precision: response.canonical.precision,
    assumptions: response.assumptions,
    provenance: 'explicit',
  };
}

export function shouldShortCircuitDeterministic(response: TemporalParseResponse): boolean {
  if (response.status === 'needs_clarification') {
    return (response.clarificationAlternatives?.length ?? 0) > 0 || response.debug?.ambiguousTimeZone === true;
  }

  return response.status === 'resolved'
    && response.epoch !== undefined
    && response.method === 'deterministic'
    && response.validation.passed
    && response.ambiguity.length === 0;
}

export function deterministicShortCircuitBypassReason(request: TemporalParseRequest, response: TemporalParseResponse): string | undefined {
  if (response.status !== 'resolved' || response.method !== 'deterministic') {
    return undefined;
  }
  if (!TOP_LEVEL_NEXT_WEEKDAY_PATTERN.test(request.text)) {
    return undefined;
  }
  return 'bypass_deterministic_for_next_weekday_interpretation';
}
