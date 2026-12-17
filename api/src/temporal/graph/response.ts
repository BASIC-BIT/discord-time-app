import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import { Temporal } from '@js-temporal/polyfill';
import { candidateToEpoch } from '../deterministic';
import type { PlanPresentationFormat } from '../plan-ir';
import type { TemporalToolImplementations } from '../tools';
import type {
  TemporalAgentTraceStep,
  TemporalMethod,
  TemporalParseResponse,
  EnrichedCandidate,
  TemporalClarificationAlternative,
  TemporalRangeResult,
  TemporalRangeEndpoint,
  Candidate,
  TemporalParseRequest,
  TemporalFinalValidation,
} from '../types';
import { WEEKDAY_TEXT_PATTERN } from './clock-mentions';
import { cleanUndefined } from './graph-context';
import type { PlanRangeResult } from './plan-types';

export const DISCORD_TIMESTAMP_FORMAT_CODES = [':d', ':D', ':t', ':T', ':f', ':F', ':R'] as const;

export function responseFromQuestionOnlyPlanClarification(
  question: string,
  reason: string,
  trace: TemporalAgentTraceStep[],
  method: TemporalMethod,
): TemporalParseResponse {
  return {
    status: 'needs_clarification',
    confidence: 0,
    method,
    assumptions: [],
    ambiguity: [reason],
    validation: {
      passed: false,
      warnings: [reason],
      checks: ['plan_ir_clarification'],
    },
    clarificationQuestion: question,
    debug: { candidateCount: 0, agentAttempts: 0, toolPasses: 0, trace },
  };
}

function canonicalFromEnriched(enriched: EnrichedCandidate): TemporalRangeEndpoint['canonical'] {
  const canonical: TemporalRangeEndpoint['canonical'] = {
    isoInstant: enriched.candidate.isoInstant,
    zonedDateTime: enriched.candidate.zonedDateTime,
    timeZone: enriched.candidate.timeZone,
    precision: enriched.candidate.precision,
  };
  if (enriched.facts !== undefined) {
    canonical.weekday = enriched.facts.weekday;
  }
  return canonical;
}

export function alternativeFromEnrichedCandidate(
  label: string,
  enriched: EnrichedCandidate,
  method: TemporalClarificationAlternative['method'],
  confidence: number,
  originalText: string,
): TemporalClarificationAlternative {
  const canonical = canonicalFromEnriched(enriched);

  return {
    label,
    epoch: candidateToEpoch(enriched.candidate),
    suggestedFormatIndex: suggestedFormatIndex(originalText, enriched.candidate.precision),
    confidence,
    method,
    canonical,
    assumptions: enriched.candidate.assumptions,
  };
}

export function alternativeFromEnrichedRange(
  label: string,
  range: PlanRangeResult,
  method: TemporalClarificationAlternative['method'],
  confidence: number,
  originalText: string,
): TemporalClarificationAlternative {
  const rangeResult = temporalRangeResultFromPlanRange(range, originalText);
  return {
    label,
    kind: 'time_range',
    epoch: rangeResult.start.epoch,
    suggestedFormatIndex: rangeResult.start.suggestedFormatIndex,
    range: rangeResult,
    confidence,
    method,
    canonical: rangeResult.start.canonical,
    assumptions: rangeAssumptions(range),
  };
}

function temporalRangeResultFromPlanRange(range: PlanRangeResult, originalText: string): TemporalRangeResult {
  const formats = rangeDisplayFormatIndexes(range.start.enriched, range.end.enriched, originalText);
  const start = temporalRangeEndpointFromEnriched(range.start.enriched, formats.startFormatIndex);
  const end = temporalRangeEndpointFromEnriched(range.end.enriched, formats.endFormatIndex);
  return {
    start,
    end,
    discord: `${discordTimestamp(start.epoch, start.suggestedFormatIndex)} - ${discordTimestamp(end.epoch, end.suggestedFormatIndex)}`,
  };
}

function temporalRangeEndpointFromEnriched(enriched: EnrichedCandidate, suggestedFormatIndexValue: number): TemporalRangeEndpoint {
  const canonical = canonicalFromEnriched(enriched);
  return {
    epoch: candidateToEpoch(enriched.candidate),
    suggestedFormatIndex: suggestedFormatIndexValue,
    canonical,
  };
}

function rangeDisplayFormatIndexes(start: EnrichedCandidate, end: EnrichedCandidate, originalText: string): { startFormatIndex: number; endFormatIndex: number } {
  const startFormatIndex = suggestedFormatIndex(originalText, start.candidate.precision);
  const startZdt = Temporal.ZonedDateTime.from(start.candidate.zonedDateTime).withTimeZone(start.candidate.timeZone);
  const endZdt = Temporal.ZonedDateTime.from(end.candidate.zonedDateTime).withTimeZone(end.candidate.timeZone);
  const sameDate = start.candidate.timeZone === end.candidate.timeZone && Temporal.PlainDate.compare(startZdt.toPlainDate(), endZdt.toPlainDate()) === 0;
  const endFormatIndex = sameDate && start.candidate.precision !== 'date' && end.candidate.precision !== 'date'
    ? 2
    : suggestedFormatIndex(originalText, end.candidate.precision);
  return { startFormatIndex, endFormatIndex };
}

export function discordTimestamp(epoch: number, formatIndex: number): string {
  return `<t:${epoch}${DISCORD_TIMESTAMP_FORMAT_CODES[formatIndex] ?? ':f'}>`;
}

function rangeAssumptions(range: PlanRangeResult): string[] {
  return [...range.start.enriched.candidate.assumptions, ...range.end.enriched.candidate.assumptions];
}

export function canUseForClarification(enriched: EnrichedCandidate): boolean {
  if (enriched.finalizable) {
    return true;
  }

  const warnings = enriched.validation?.warnings ?? [];
  return enriched.candidate.precision === 'datetime'
    && warnings.length > 0
    && warnings.every((warning) => /trailing bare number|unresolved time signal|bare 1-12 clock/i.test(warning));
}

export function canUseForPlanClarification(enriched: EnrichedCandidate): boolean {
  if (canUseForClarification(enriched)) {
    return true;
  }

  return enriched.candidate.precision === 'date' || enriched.candidate.precision === 'datetime';
}

function conciseClarificationLabel(label: string, enriched: EnrichedCandidate): string {
  const trimmed = label.trim();
  if (trimmed.length > 0 && trimmed.length <= 24 && !/[,-]/.test(trimmed)) {
    return trimmed;
  }

  const zdt = Temporal.ZonedDateTime.from(enriched.candidate.zonedDateTime);
  if (enriched.candidate.precision === 'datetime' || enriched.candidate.precision === 'time') {
    return formatClockLabel(zdt);
  }
  if (enriched.candidate.precision === 'date') {
    return `${zdt.month}/${zdt.day}`;
  }
  return trimmed.length > 0 ? trimmed.slice(0, 24) : 'Use this time';
}

function formatClockLabel(zdt: Temporal.ZonedDateTime): string {
  const hour12 = zdt.hour % 12 || 12;
  const suffix = zdt.hour < 12 ? 'AM' : 'PM';
  return `${hour12}:${String(zdt.minute).padStart(2, '0')} ${suffix}`;
}

export async function enrichCandidate(
  candidate: Candidate,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  validationText = request.text,
  explicitClockTransformExecuted = false,
): Promise<EnrichedCandidate> {
  const [facts, shortFormat, fullFormat, weekdayFormat, discordFormat, validation] = await Promise.all([
    implementations.candidateFacts({ candidate, calendarContext: request.calendarContext }),
    implementations.formatCandidate({ candidate, calendarContext: request.calendarContext, style: 'short' }),
    implementations.formatCandidate({ candidate, calendarContext: request.calendarContext, style: 'full' }),
    implementations.formatCandidate({ candidate, calendarContext: request.calendarContext, style: 'weekday-check' }),
    implementations.formatCandidate({ candidate, calendarContext: request.calendarContext, style: 'discord-preview' }),
    implementations.validateCandidate({
      originalText: validationText,
      candidate,
      calendarContext: request.calendarContext,
      explicitClockTransformExecuted,
    }),
  ]);

  return {
    candidate,
    facts,
    formats: [
      { style: 'short', formatted: shortFormat },
      { style: 'full', formatted: fullFormat },
      { style: 'weekday-check', formatted: weekdayFormat },
      { style: 'discord-preview', formatted: discordFormat },
    ],
    validation: {
      passed: validation.passed,
      warnings: [...validation.warnings, ...validation.errors, ...validation.ambiguity],
      checks: ['candidate_facts', 'format_candidate', 'validate_candidate'],
    },
    finalizable: validation.passed,
  };
}

export function responseFromEnrichedCandidate(
  enriched: EnrichedCandidate,
  method: TemporalParseResponse['method'],
  confidence: number,
  rationale: string,
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace?: TemporalAgentTraceStep[],
  finalValidation?: TemporalFinalValidation,
  langfuseTraceId?: string,
  originalText = '',
  presentationFormat?: PlanPresentationFormat,
): TemporalParseResponse {
  const validation = enriched.validation ?? { passed: false, warnings: ['Candidate was not validated.'], checks: [] };
  const canonical = canonicalFromEnriched(enriched);
  const debug: NonNullable<TemporalParseResponse['debug']> = { chosenCandidateId: enriched.candidate.id, candidateCount, agentAttempts, toolPasses };
  if (trace !== undefined) {
    debug.trace = trace;
  }
  if (finalValidation !== undefined) {
    debug.finalValidation = finalValidation;
  }
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  const response: TemporalParseResponse = {
    status: validation.passed ? 'resolved' : 'ambiguous',
    epoch: candidateToEpoch(enriched.candidate),
    suggestedFormatIndex: presentationFormat === undefined
      ? suggestedFormatIndex(originalText, enriched.candidate.precision)
      : presentationFormatIndex(presentationFormat),
    confidence: validation.passed ? confidence : Math.min(confidence, 0.4),
    method,
    canonical,
    assumptions: rationale ? [...enriched.candidate.assumptions, rationale] : enriched.candidate.assumptions,
    ambiguity: validation.passed ? [] : validation.warnings,
    validation,
    debug,
  };

  return response;
}

export function responseFromEnrichedRange(
  range: PlanRangeResult,
  method: TemporalParseResponse['method'],
  confidence: number,
  rationale: string,
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace: TemporalAgentTraceStep[] | undefined,
  langfuseTraceId: string | undefined,
  originalText: string,
): TemporalParseResponse {
  const rangeResult = temporalRangeResultFromPlanRange(range, originalText);
  const debug: NonNullable<TemporalParseResponse['debug']> = { chosenCandidateId: `${range.start.enriched.candidate.id}:${range.end.enriched.candidate.id}`, candidateCount, agentAttempts, toolPasses };
  if (trace !== undefined) {
    debug.trace = trace;
  }
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    kind: 'time_range',
    status: range.validation.passed ? 'resolved' : 'ambiguous',
    epoch: rangeResult.start.epoch,
    suggestedFormatIndex: rangeResult.start.suggestedFormatIndex,
    range: rangeResult,
    confidence: range.validation.passed ? confidence : Math.min(confidence, 0.4),
    method,
    canonical: rangeResult.start.canonical,
    assumptions: rationale ? [...rangeAssumptions(range), rationale] : rangeAssumptions(range),
    ambiguity: range.validation.passed ? [] : range.validation.warnings,
    validation: range.validation,
    debug,
  };
}

export function compactEnrichedCandidate(enriched: EnrichedCandidate): Record<string, unknown> {
  return cleanUndefined({
    candidate: {
      id: enriched.candidate.id,
      isoInstant: enriched.candidate.isoInstant,
      zonedDateTime: enriched.candidate.zonedDateTime,
      timeZone: enriched.candidate.timeZone,
      precision: enriched.candidate.precision,
      provenance: enriched.candidate.provenance,
      assumptions: enriched.candidate.assumptions,
    },
    facts: compactCandidateFacts(enriched.facts),
    validation: enriched.validation,
    finalizable: enriched.finalizable,
  });
}

export function compactRangeResult(range: PlanRangeResult, originalText: string): Record<string, unknown> {
  return {
    start: compactEnrichedCandidate(range.start.enriched),
    end: compactEnrichedCandidate(range.end.enriched),
    validation: range.validation,
    finalizable: range.finalizable,
    display: temporalRangeResultFromPlanRange(range, originalText),
  };
}

function compactCandidateFacts(facts: EnrichedCandidate['facts']): Record<string, unknown> | undefined {
  if (facts === undefined) {
    return undefined;
  }
  return cleanUndefined({
    weekday: facts.weekday,
    isoDate: facts.isoDate,
    isoInstant: facts.isoInstant,
    dayOfWeek: facts.dayOfWeek,
    weekOfYear: facts.weekOfYear,
    month: facts.month,
    year: facts.year,
    timeZone: facts.timeZone,
  });
}

export function compactClarificationAlternative(alternative: TemporalClarificationAlternative): Record<string, unknown> {
  return {
    label: alternative.label,
    kind: alternative.kind,
    epoch: alternative.epoch,
    suggestedFormatIndex: alternative.suggestedFormatIndex,
    range: alternative.range,
    confidence: alternative.confidence,
    method: alternative.method,
  };
}

export function uniqueAlternativesByEpoch(alternatives: TemporalClarificationAlternative[]): TemporalClarificationAlternative[] {
  const seen = new Map<string, TemporalClarificationAlternative>();
  for (const alternative of alternatives) {
    const key = alternativeKey(alternative);
    if (!seen.has(key)) {
      seen.set(key, alternative);
    }
  }
  return [...seen.values()];
}

function alternativeKey(alternative: TemporalClarificationAlternative): string {
  if (alternative.range !== undefined) {
    return `${alternative.range.start.epoch}:${alternative.range.end.epoch}`;
  }
  return String(alternative.epoch);
}

export function rangeAlternativeSortKey(alternative: TemporalClarificationAlternative): number {
  return alternative.range?.start.epoch ?? alternative.epoch;
}

export function rangeKey(range: PlanRangeResult): string {
  return `${candidateToEpoch(range.start.enriched.candidate)}:${candidateToEpoch(range.end.enriched.candidate)}`;
}

function suggestedFormatIndex(text: string, precision: Candidate['precision']): number {
  if (/\b(?:in|ago)\b|\bfrom\s+now\b/i.test(text)) {
    return 6;
  }
  if (precision === 'datetime' && WEEKDAY_TEXT_PATTERN.test(text)) {
    return 5;
  }
  if (precision === 'date') {
    return 1;
  }
  if (precision === 'time') {
    return 2;
  }
  if (precision === 'relative') {
    return 6;
  }
  return 4;
}

export function clarificationLabelForCandidate(
  label: string,
  enriched: EnrichedCandidate,
  originalText: string,
  timeZone: string,
): string {
  const classification = classifyDiscordTimestampInput(originalText);
  if (classification.route === 'model' && classification.references.length > 0) {
    return formatClockLabel(Temporal.ZonedDateTime.from(enriched.candidate.zonedDateTime).withTimeZone(timeZone));
  }
  return conciseClarificationLabel(label, enriched);
}

function presentationFormatIndex(format: PlanPresentationFormat): number {
  const index = ['d', 'D', 't', 'T', 'f', 'F', 'R'].indexOf(format);
  return index >= 0 ? index : 4;
}
