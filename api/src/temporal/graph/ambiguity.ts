import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalPlanPlannerOutput } from '../plan-ir';
import type { TemporalToolImplementations } from '../tools';
import type { TemporalClarificationAlternative, TemporalParseRequest, TemporalFeatureFlags, TemporalParseResponse } from '../types';
import {
  ambiguousBareClockMentions,
  parseExplicitDatedTimeRangeParts,
  parseExplicitBareTimeRangeParts,
  MONTH_DATE_QUERY_PATTERN,
  explicitAmPmClockMentions,
  TOP_LEVEL_NEXT_WEEKDAY_PATTERN,
  trailingBareHour,
  type ExplicitClockMention,
  type AmbiguousBareClockMention,
} from './clock-mentions';
import { nowMs, elapsedMs } from './graph-context';
import {
  responseFromQuestionOnlyPlanClarification,
  compactClarificationAlternative,
  enrichCandidate,
  alternativeFromEnrichedCandidate,
} from './response';

type AmbiguityPolicyResult = {
  name: string;
  question: string;
  alternatives: TemporalClarificationAlternative[];
};

export async function runAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  const ambiguousRange = ambiguousBareClockRangePolicy(request.text);
  if (ambiguousRange !== null) {
    return ambiguousRange;
  }
  const bareClock = await bareMeridiemClockAmbiguityPolicy(request, implementations, features);
  if (bareClock !== null) {
    return bareClock;
  }

  const multiClock = await multiClockDateAmbiguityPolicy(request, implementations, features);
  if (multiClock !== null) {
    return multiClock;
  }
  return null;
}

function ambiguousBareClockRangePolicy(text: string): AmbiguityPolicyResult | null {
  const mentions = ambiguousBareClockMentions(text);
  if (mentions.length < 2 || (parseExplicitDatedTimeRangeParts(text) === null && parseExplicitBareTimeRangeParts(text) === null)) {
    return null;
  }
  return {
    name: 'ambiguous_bare_clock_range',
    question: 'Please specify AM or PM for each range endpoint.',
    alternatives: [],
  };
}

export async function runPlanIrAmbiguityPolicy(
  planResult: TemporalPlanPlannerOutput,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalParseResponse | null> {
  if (hasGroundedBareClockChoice(planResult, request.text)) {
    return null;
  }

  const ambiguityPolicyStartedAt = nowMs();
  const ambiguityPolicyResult = await runAmbiguityPolicy(request, implementations, features);
  if (ambiguityPolicyResult !== null) {
    return responseFromAmbiguityPolicy(ambiguityPolicyResult, elapsedMs(ambiguityPolicyStartedAt));
  }
  if (
    classifyDiscordTimestampInput(request.text).route === 'model'
    && ambiguousBareClockMentions(request.text).length > 0
  ) {
    return responseFromQuestionOnlyPlanClarification(
      'Did you mean AM or PM?',
      'The clock time needs an explicit meridiem.',
      [],
      'fallback',
    );
  }
  return null;
}

function hasGroundedBareClockChoice(
  planResult: TemporalPlanPlannerOutput,
  text: string,
): boolean {
  if (
    planResult.outcome !== 'clarification'
    || classifyDiscordTimestampInput(text).route !== 'model'
    || planResult.plans.length !== 1
  ) {
    return false;
  }

  const mentions = ambiguousBareClockMentions(text);
  if (mentions.length !== 1) {
    return false;
  }

  const clockSteps = planResult.plans[0]!.steps.filter((step) => step.operation === 'resolve_clock_time');
  if (clockSteps.length !== 1 || clockSteps[0]!.options === null) {
    return false;
  }

  const expectedTexts = new Set([
    `${mentions[0]!.replacementBase}am`,
    `${mentions[0]!.replacementBase}pm`,
  ]);
  const optionTexts = clockSteps[0]!.options.map((option) => option.text.toLowerCase().replace(/\s+/g, ''));
  return optionTexts.length === expectedTexts.size
    && optionTexts.every((optionText) => expectedTexts.has(optionText));
}

export function groundBareClockPlanClarification(
  planResult: TemporalPlanPlannerOutput,
  text: string,
): TemporalPlanPlannerOutput {
  if (planResult.outcome === 'no_plan' || classifyDiscordTimestampInput(text).route !== 'model') {
    return planResult;
  }

  const mentions = ambiguousBareClockMentions(text);
  if (mentions.length !== 1 || planResult.plans.length !== 1) {
    return planResult;
  }

  const clockStepIndexes = planResult.plans[0]!.steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.operation === 'resolve_clock_time');
  if (clockStepIndexes.length !== 1) {
    return planResult;
  }

  const mention = mentions[0]!;
  const amLabel = formatBareMeridiemLabel(mention, 'am');
  const pmLabel = formatBareMeridiemLabel(mention, 'pm');
  const shouldProduceClarification = planResult.outcome === 'clarification'
    || clockStepIndexes[0]!.step.options === null;
  const clockStepIndex = clockStepIndexes[0]!.index;
  const plans = planResult.plans.map((plan) => ({
    ...plan,
    steps: plan.steps.map((step, index) => index === clockStepIndex
      ? {
          ...step,
          query: null,
          text: null,
          options: [
            { label: amLabel, text: `${mention.replacementBase}am` },
            { label: pmLabel, text: `${mention.replacementBase}pm` },
          ],
        }
      : step),
  }));
  return {
    ...planResult,
    outcome: shouldProduceClarification ? 'clarification' : planResult.outcome,
    clarificationQuestion: shouldProduceClarification
      ? `Did you mean ${amLabel} or ${pmLabel}?`
      : planResult.clarificationQuestion,
    plans,
  };
}

export function responseFromAmbiguityPolicy(policy: AmbiguityPolicyResult, durationMs: number): TemporalParseResponse {
  return {
    status: 'needs_clarification',
    confidence: 0,
    method: 'fallback',
    assumptions: [],
    ambiguity: [policy.question],
    validation: { passed: false, warnings: [policy.question], checks: ['ambiguity_policy'] },
    clarificationQuestion: policy.question,
    clarificationAlternatives: policy.alternatives,
    debug: {
      candidateCount: policy.alternatives.length,
      ambiguityPolicyDurationMs: durationMs,
      trace: [{
        index: 1,
        type: 'router',
        name: 'ambiguity_policy',
        durationMs,
        output: {
          policy: policy.name,
          alternatives: policy.alternatives.map(compactClarificationAlternative),
        },
      }],
    },
  };
}

async function multiClockDateAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  if (parseExplicitDatedTimeRangeParts(request.text) !== null) {
    return null;
  }

  const dateText = MONTH_DATE_QUERY_PATTERN.exec(request.text)?.[0];
  if (dateText === undefined) {
    return null;
  }

  const clocks = explicitAmPmClockMentions(request.text);
  if (clocks.length < 2) {
    return null;
  }
  if (hasExplicitRangeConnectorBetweenClocks(request.text, clocks)) {
    return null;
  }

  const dateResolved = await implementations.resolveCalendarQuery({
    query: dateText,
    calendarContext: request.calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const dateCandidate = dateResolved.candidates[0];
  if (dateCandidate === undefined) {
    return null;
  }

  const alternatives = await Promise.all(clocks.map(async (clock) => {
    const candidate = await implementations.setClockTime({
      base: { zonedDateTime: dateCandidate.zonedDateTime },
      time: clock.time,
      calendarContext: request.calendarContext,
    });
    const enriched = await enrichCandidate(candidate, { ...request, text: `${dateText} at ${clock.text}` }, implementations);
    return alternativeFromEnrichedCandidate(clock.label, enriched, 'deterministic', 0.85, request.text);
  }));

  return {
    name: 'multi_clock_date',
    question: 'Which event time should the Discord timestamp use?',
    alternatives: alternatives.sort((a, b) => a.epoch - b.epoch),
  };
}

function hasExplicitRangeConnectorBetweenClocks(text: string, clocks: ExplicitClockMention[]): boolean {
  for (let index = 0; index < clocks.length - 1; index += 1) {
    const left = clocks[index]!;
    const right = clocks[index + 1]!;
    const connector = text.slice(left.index + left.text.length, right.index);
    if (/^\s*(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)\s*$/i.test(connector)) {
      return true;
    }
  }
  return false;
}

async function bareMeridiemClockAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  if (TOP_LEVEL_NEXT_WEEKDAY_PATTERN.test(request.text)) {
    return null;
  }

  const mentions = ambiguousBareClockMentions(request.text);
  if (mentions.length !== 1) {
    return null;
  }

  const mention = mentions[0]!;
  const alternatives = await Promise.all([
    meridiemClarificationAlternative(mention, 'am', request, implementations, features),
    meridiemClarificationAlternative(mention, 'pm', request, implementations, features),
  ]);
  const distinctAlternatives = distinctEpochAlternatives(
    alternatives.filter((alternative): alternative is TemporalClarificationAlternative => alternative !== null),
  );

  if (distinctAlternatives.length <= 1) {
    return null;
  }

  return {
    name: 'bare_meridiem_clock',
    question: 'Did you mean AM or PM?',
    alternatives: distinctAlternatives.sort((a, b) => a.epoch - b.epoch),
  };
}

async function meridiemClarificationAlternative(
  mention: AmbiguousBareClockMention,
  meridiem: 'am' | 'pm',
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative | null> {
  const replacement = `${mention.replacementBase}${meridiem}`;
  const text = `${request.text.slice(0, mention.index)}${replacement}${request.text.slice(mention.index + mention.text.length)}`;
  return clarificationAlternative(text, formatBareMeridiemLabel(mention, meridiem), request, implementations, features);
}

function formatBareMeridiemLabel(mention: AmbiguousBareClockMention, meridiem: 'am' | 'pm'): string {
  const suffix = meridiem.toUpperCase();
  return mention.minute === 0
    ? `${mention.hour} ${suffix}`
    : `${mention.hour}:${String(mention.minute).padStart(2, '0')} ${suffix}`;
}

function distinctEpochAlternatives(alternatives: TemporalClarificationAlternative[]): TemporalClarificationAlternative[] {
  const seen = new Set<number>();
  const distinct: TemporalClarificationAlternative[] = [];
  for (const alternative of alternatives) {
    if (!seen.has(alternative.epoch)) {
      seen.add(alternative.epoch);
      distinct.push(alternative);
    }
  }
  return distinct;
}

export async function bareHourAlternatives(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative[]> {
  const trailingHour = trailingBareHour(request.text);
  if (trailingHour === null || trailingHour < 1 || trailingHour > 12) {
    return [];
  }

  const prefix = request.text.trim().replace(/\b\d{1,2}\s*$/, '').trimEnd();
  const alternatives = await Promise.all([
    clarificationAlternative(`${prefix} ${trailingHour}am`, `${trailingHour} AM`, request, implementations, features),
    clarificationAlternative(`${prefix} ${trailingHour}pm`, `${trailingHour} PM`, request, implementations, features),
  ]);
  return alternatives.filter((alternative): alternative is TemporalClarificationAlternative => alternative !== null);
}

async function clarificationAlternative(
  text: string,
  label: string,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative | null> {
  const parsed = await implementations.parseExpression({
    text,
    calendarContext: request.calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const candidate = parsed.candidates[0];
  if (!candidate) {
    return null;
  }

  const enriched = await enrichCandidate(candidate, { ...request, text }, implementations);
  if (!enriched.finalizable) {
    return null;
  }

  return alternativeFromEnrichedCandidate(label, enriched, 'deterministic', 0.85, text);
}
