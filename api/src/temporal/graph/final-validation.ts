import { Temporal } from '@js-temporal/polyfill';
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { SystemMessage, HumanMessage, AIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import * as z from 'zod';
import type {
  EnrichedCandidate,
  TemporalFinalValidation,
  TemporalAgentTraceStep,
  TemporalParseResponse,
  TemporalParseRequest,
} from '../types';
import { EXECUTOR_PRODUCT_CONVENTIONS } from './agent-prompts';
import { modelUsageFromUnknown } from './model';

const FinalValidationSchema = z.object({
  accepted: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  missingOrContradictedSignals: z.array(z.string()).default([]),
});

// Structured output follows field order. Choose the verdict after comparing the facts.
const EvidenceFirstSchema = z.object({
  reason: FinalValidationSchema.shape.reason,
  missingOrContradictedSignals: FinalValidationSchema.shape.missingOrContradictedSignals,
  confidence: FinalValidationSchema.shape.confidence,
  accepted: FinalValidationSchema.shape.accepted,
});

export function onlyFinalizableCandidate(enrichedCandidates: Map<string, EnrichedCandidate>): EnrichedCandidate | null {
  const finalizable = [...enrichedCandidates.values()].filter((candidate) => candidate.finalizable);
  return finalizable.length === 1 ? finalizable[0]! : null;
}

export function blocksAutoFinalize(enriched: EnrichedCandidate, originalText: string): boolean {
  return enriched.candidate.precision === 'date' && hasTrailingNonYearNumber(originalText);
}

function hasTrailingNonYearNumber(text: string): boolean {
  const match = /\b(\d{1,4})\s*$/.exec(text.trim());
  if (!match?.[1]) {
    return false;
  }
  const value = Number(match[1]);
  return !(match[1].length === 4 && value >= 1900 && value <= 2200);
}

export function responseFromRejectedFinalValidation(
  enriched: EnrichedCandidate,
  finalValidation: TemporalFinalValidation,
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace: TemporalAgentTraceStep[],
  method: TemporalParseResponse['method'],
  langfuseTraceId?: string,
): TemporalParseResponse {
  const warning = `Final LLM validation rejected candidate: ${finalValidation.reason}`;
  const debug: NonNullable<TemporalParseResponse['debug']> = {
    chosenCandidateId: enriched.candidate.id,
    candidateCount,
    agentAttempts,
    toolPasses,
    trace,
    finalValidation,
  };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'needs_clarification',
    confidence: Math.min(finalValidation.confidence, 0.3),
    method,
    assumptions: enriched.candidate.assumptions,
    ambiguity: [warning, ...finalValidation.missingOrContradictedSignals],
    validation: {
      passed: false,
      warnings: [warning, ...finalValidation.missingOrContradictedSignals],
      checks: [...(enriched.validation?.checks ?? []), 'llm_final_validation'],
    },
    debug,
  };
}

export function responseFromUnfinalizedAgent(
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace: TemporalAgentTraceStep[],
  langfuseTraceId?: string,
): TemporalParseResponse {
  const warning = 'Agent did not produce a validated final candidate.';
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'failed',
    confidence: 0,
    method: 'agent+tools',
    assumptions: [],
    ambiguity: [warning],
    validation: {
      passed: false,
      warnings: [warning],
      checks: ['agent_tool_chain'],
    },
    debug,
  };
}

export function shouldRunFinalValidation(finalized: EnrichedCandidate, agentProposedCandidateIds: Set<string>): boolean {
  if (agentProposedCandidateIds.has(finalized.candidate.id)) {
    return true;
  }
  return finalized.candidate.provenance === 'shift_math' || finalized.candidate.provenance === 'sandbox';
}

export function skippedFinalValidation(finalized: EnrichedCandidate): TemporalFinalValidation {
  return {
    accepted: true,
    confidence: 0.9,
    reason: `Skipped independent LLM validation because ${finalized.candidate.provenance} produced a deterministic candidate that passed built-in validation.`,
    missingOrContradictedSignals: [],
  };
}

function validationFacts(request: TemporalParseRequest, finalized: EnrichedCandidate, compactSteps: boolean) {
  const referenceLocal = Temporal.Instant.from(request.calendarContext.referenceInstant)
    .toZonedDateTimeISO(finalized.candidate.timeZone);
  const candidateLocal = Temporal.Instant.from(finalized.candidate.isoInstant)
    .toZonedDateTimeISO(finalized.candidate.timeZone);
  const referenceDate = referenceLocal.toPlainDate();
  const candidateDate = candidateLocal.toPlainDate();
  const referenceClock = referenceLocal.toPlainTime();
  const localClock = candidateLocal.toPlainTime();
  const clockOrder = Temporal.PlainTime.compare(localClock, referenceClock);
  const calendarDayOffsetFromReference = referenceDate.until(candidateDate, { largestUnit: 'day' }).days;
  return {
    ...finalized.facts, referenceLocalDate: referenceDate.toString(), referenceLocalTime: referenceClock.toString(),
    localTime: localClock.toString(), utcOffset: candidateLocal.offset, calendarDayOffsetFromReference,
    localClockComparedToReferenceIgnoringDate: compactSteps
      ? (clockOrder < 0 ? 'earlier' : clockOrder > 0 ? 'later' : 'same')
      : undefined,
  };
}

export async function validateFinalAnswer(
  model: ChatOpenAI,
  request: TemporalParseRequest,
  finalized: EnrichedCandidate,
  rationale: string,
  trace: TemporalAgentTraceStep[],
  callbacks: BaseCallbackHandler[] | undefined,
  signal?: AbortSignal,
  onUsage?: (usage: { inputTokens: number; outputTokens: number }) => void,
  compactSteps = false,
  decisionVerifier = false,
): Promise<TemporalFinalValidation> {
  const evidenceFirst = compactSteps || decisionVerifier;
  const validator = model.withStructuredOutput(evidenceFirst ? EvidenceFirstSchema : FinalValidationSchema, { includeRaw: true });
  // The selected candidate and its facts already appear at the top level. Keep the
  // operations and alternatives in the verifier input, and the full trace in debug.
  const agentTrace = compactSteps ? trace.filter(step => step.name !== 'plan_ir_select_candidate') : trace;
  const verdictRule = evidenceFirst
    ? `
- A Discord timestamp can supply an anchor for a requested edit. A new clock on the referenced day replaces the old clock. Check the date, timezone, requested shifts and new clock. Reject unrequested changes or unresolved clock ambiguity.
- Summarize the comparison in one short sentence. For nested offsets, show the anchor plus signed offsets and their total. List any specific missing or conflicting signals. The final verdict must agree with that evidence.${decisionVerifier ? '\n- Compare weekday qualifiers literally. An abbreviation or spelling correction does not introduce the word "next". Use the ordinary upcoming weekday unless the user actually requests a competing week.' : ''}`
    : '';
  const { parsed: result, raw } = await validator.invoke([
    new SystemMessage(`You are an independent final validation pass for a temporal parser.

Your job is not to be generous. Reject candidates that dropped, contradicted, or guessed around temporal signals in the original input.

Validation rules:
- ${EXECUTOR_PRODUCT_CONVENTIONS}
- An unqualified weekday or weekday abbreviation with a clear clock uses the executor upcoming-weekday convention. A weekday abbreviation alone is not a next-weekday request. Require competing-week clarification only when next is actually stated or clearly intended, not merely because a weekday was shortened. Product tomorrow forms tom/tmw/tmrw may be normalized in temporal context.
- Unqualified holiday names use the holiday tool's configured regional calendar, selected from country/locale or timezone context. Validate the date against that calendar; do not reject solely because another religious or regional tradition exists elsewhere. Explicitly requested regions or traditions must still be preserved, and actual tool-reported ambiguity requires clarification.
- Candidate facts (weekday, ISO date, local clock, timezone offset) come from deterministic calendar arithmetic. facts.localTime and facts.referenceLocalTime are already in the selected candidate timezone; compare those clocks directly and never apply utcOffset a second time. Use those computed facts to compare against the user's requested meaning; do not replace them with a mentally recomputed weekday or remembered calendar. If the user explicitly names a weekday, compare it with facts.weekday.
- For nested relative modifiers, derive the innermost anchor first (today is day offset 0, tomorrow +1, yesterday -1), then apply every outer modifier separately. Compare the total with facts.calendarDayOffsetFromReference, computed from facts.referenceLocalDate in the candidate timezone. Do not infer the modifier count from the proposed date or accept its rationale as arithmetic proof.
- Accept only if the candidate preserves every date and time signal in the input. Stating an assumption does not resolve competing temporal interpretations: reject if a materially different AM/PM, weekday, or timezone interpretation remains plausible.
- Apply this product's calendar conventions: a date-only expression, including an offset in whole calendar days, weeks, months, or years without an explicit clock, is represented at 12:00 PM local time. Calendar-unit counts are not clock signals. Offsets in hours or minutes preserve the reference clock; an explicitly supplied clock must always be preserved.
- Apply the executor's explicit numeric conventions: bare nonnegative integers of 10, 13, 16, or 19 digits are Unix timestamps in seconds, milliseconds, microseconds, or nanoseconds respectively; an all-zero bare integer is epoch zero. An epoch label is not required. A bare hour from 13 through 23 is an unambiguous 24-hour clock at minute zero. Reject unsupported numeric lengths instead of inventing another convention.
- Distinguish boundary snapping from duration arithmetic. In this product, "previous hour" means the most recent whole-hour boundary (round down), and "next hour" means the next whole-hour boundary. A duration followed by "on the hour" adds the duration, then rounds up to the whole-hour boundary if minutes or seconds remain. Without a boundary qualifier, duration arithmetic preserves smaller units. A duration such as "one hour ago" subtracts an hour while preserving minutes. Validate the requested operation instead of substituting the duration interpretation for a boundary request.
- Reject if a date-only noon default is used while the input contains a possible time signal, including an unconsumed bare number like "1" after a date phrase.
- Reject if the candidate's computed date, weekday, timezone, or clock time conflicts with the user's text.
- Validate the instant and temporal ambiguity, not the initial presentation style. A presentationFormat choice alone cannot change the instant and is not grounds to reject an otherwise correct timestamp; display defaults are checked separately.
- Do not reject solely because the final weekday differs from a mentioned weekday when the input uses that weekday as an anchor for a relative offset, such as "day after next Saturday" or "two days before Friday". In those cases, validate the full phrase semantics instead of requiring the anchor weekday to equal the final weekday.
- Validate the interpreted meaning, including supported typo corrections, rather than demanding literal preservation of every misspelled character. A contextual spelling correction with no competing temporal meaning is allowed when the rationale explains it. Conflicting AM/PM letters or competing date meanings still require alternatives; a correction cannot discard those meanings. Reject unresolved trailing tokens that materially affect the timestamp.
- A top-level next-weekday request, including corrected spelling or shorthand, requires clarification between materially different weekday conventions unless the input explicitly selects upcoming, this week, or the week after. A correct weekday alone does not resolve that ambiguity. A next-weekday phrase used only as an internal anchor inside an offset follows the standalone anchor resolver convention instead. Verify the outer offset from that anchor; accepting an opaque compound query is not proof that it used the same week.
- Do not reject solely because leetspeak is obfuscated. If the input uses a leet/l33t/133t time phrase and the agent explicitly interprets it as the cultural clock phrase 13:37, treat that interpretation as supported.
- Do not return a corrected timestamp; only accept or reject this exact candidate.${verdictRule}`),
    new HumanMessage(JSON.stringify({
      originalText: request.text,
      calendarContext: request.calendarContext,
      candidate: finalized.candidate,
      facts: validationFacts(request, finalized, compactSteps),
      deterministicValidation: finalized.validation,
      agentRationale: rationale,
      agentTrace,
    }, (key, value) => {
      if (key === 'presentationFormat') return undefined;
      if (compactSteps && (value === null || key === 'usage' || key === 'durationMs')) return undefined;
      return value;
    })),
  ], {
    ...(callbacks === undefined ? {} : { callbacks }),
    ...(signal === undefined ? {} : { signal }),
    runName: 'temporal-final-validation',
  });
  const rawMessage = raw as AIMessage;
  onUsage?.(modelUsageFromUnknown(rawMessage.usage_metadata ?? rawMessage.response_metadata));
  return {
    accepted: result.accepted,
    confidence: result.confidence,
    reason: result.reason,
    missingOrContradictedSignals: result.missingOrContradictedSignals ?? [],
  };
}
