import { classifyDiscordTimestampInput, DISCORD_TIMESTAMP_AMOUNT_SOURCE, type DiscordTimestampClassification } from '@hammer-overlay/discord-timestamp-routing';
import { Temporal } from '@js-temporal/polyfill';
import type { TemporalPlan, TemporalPlanStep } from '../plan-ir';
import { resolveTimeZone } from '../timezones';
import type { EnrichedCandidate } from '../types';
import {
  requestedDiscordReferenceClocks,
  clockKey,
  discordReferenceHasMalformedClockSetter,
  requestedDiscordRangeClockEndpoint,
  requestedDiscordOwnedEndpointTimeZones,
  discordReferenceClockSemanticsError,
} from './discord-clock';
import {
  discordReferenceRequestsRange,
  expectedDiscordReferenceShift,
  DISCORD_SHIFT_DIRECTION_SOURCE,
  discordReferenceHasSupportedRelativeDayRelationship,
  requestedDiscordRangeEndpointShifts,
  DISCORD_SHIFT_DELTA_KEYS,
  requestedDiscordRangeArithmeticEndpoint,
  type DiscordShiftDeltaKey,
} from './discord-shift';
import { isTimeRangePlan } from './plan-types';

export function discordReferenceClarificationCandidateIsGrounded(
  enriched: EnrichedCandidate,
  originalText: string,
  timeZone: string,
): boolean {
  return discordReferenceCandidateIsGrounded(enriched, originalText, timeZone, true);
}

export function discordReferenceFinalCandidateIsGrounded(
  enriched: EnrichedCandidate,
  originalText: string,
  timeZone: string,
): boolean {
  return discordReferenceCandidateIsGrounded(enriched, originalText, timeZone, false);
}

function discordReferenceCandidateIsGrounded(
  enriched: EnrichedCandidate,
  originalText: string,
  timeZone: string,
  requiresRequestedClock: boolean,
): boolean {
  const classification = classifyDiscordTimestampInput(originalText);
  if (classification.route !== 'model') {
    return true;
  }
  if (classification.references.length !== 1) {
    return false;
  }
  const reference = classification.references[0]!;
  if (discordReferenceRequestsRange(originalText, reference.raw)) {
    return false;
  }
  if (discordReferenceHasUnsupportedCalendarTransform(originalText, reference.raw)) {
    return false;
  }
  const expectedDelta = expectedDiscordReferenceShift(originalText, [reference.raw]);
  if (expectedDelta === undefined) {
    return false;
  }
  try {
    const anchor = Temporal.Instant.fromEpochMilliseconds(reference.epochSeconds * 1000).toZonedDateTimeISO(timeZone);
    const expected = anchor.add(expectedDelta);
    const candidate = Temporal.ZonedDateTime.from(enriched.candidate.zonedDateTime).withTimeZone(timeZone);
    const requestedClockKeys = new Set(requestedDiscordReferenceClocks(originalText).map(clockKey));
    if (requestedClockKeys.size === 0) {
      return !requiresRequestedClock && candidate.epochMilliseconds === expected.epochMilliseconds;
    }
    if (!requiresRequestedClock && requestedClockKeys.size !== 1) {
      return false;
    }
    return matchesRequestedWallClock(candidate, expected, requestedClockKeys, timeZone);
  } catch {
    return false;
  }
}

function matchesRequestedWallClock(
  candidate: Temporal.ZonedDateTime,
  expected: Temporal.ZonedDateTime,
  requestedClockKeys: Set<string>,
  timeZone: string,
): boolean {
  const candidateClock = { hour: candidate.hour, minute: candidate.minute };
  const requestedWallClock = Temporal.ZonedDateTime.from({
    timeZone,
    year: candidate.year,
    month: candidate.month,
    day: candidate.day,
    hour: candidateClock.hour,
    minute: candidateClock.minute,
  }, { disambiguation: 'reject' });
  return Temporal.PlainDate.compare(candidate.toPlainDate(), expected.toPlainDate()) === 0
    && requestedClockKeys.has(clockKey(candidateClock))
    && requestedWallClock.epochMilliseconds === candidate.epochMilliseconds
    && candidate.second === 0
    && candidate.millisecond === 0
    && candidate.microsecond === 0
    && candidate.nanosecond === 0;
}

function discordReferenceHasUnsupportedCalendarTransform(text: string, reference: string): boolean {
  let residue = text.replace(reference, ' ').toLowerCase();
  residue = residue
    .replace(new RegExp(String.raw`\b(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+${DISCORD_SHIFT_DIRECTION_SOURCE}\b`, 'giu'), ' ')
    .replace(/\b(?:previous|prior|preceding|following|next)\s+(?:calendar\s+)?(?:day|date)(?:\s+(?:after|relative\s+to|from))?\b|\b(?:day|date)\s+(?:before|previous|prior|preceding|after|following|next)\b/giu, ' ');
  if (discordReferenceHasSupportedRelativeDayRelationship(text)) {
    residue = residue.replace(/\b(?:tomorrow|yesterday)\b/giu, ' ');
  }
  if (/\b(?:set|change|move|use)\s+(?:the\s+)?(?:month|year)\s+(?:to|as)\s+\d{1,4}\b/iu.test(residue)) {
    return true;
  }
  if (/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b\d{1,2}[-/]\d{1,2}\b|\b(?:on|for|date)\s+\d{1,2}\.\d{1,2}\b/iu.test(residue)) {
    return true;
  }
  if (/\b(?:christmas|thanksgiving|easter|new\s+year(?:'s)?|memorial\s+day|labor\s+day|independence\s+day|halloween|hanukkah|kwanzaa|ramadan|eid(?:\s+al[- ](?:fitr|adha))?|valentine(?:'s)?\s+day|martin\s+luther\s+king(?:\s+jr\.?)?\s+day|presidents?\s+day|veterans?\s+day)\b/iu.test(residue)) {
    return true;
  }
  const namedCalendarResidue = residue.replace(
    /\b(?:(?:on|for)|(?:move|set|change|use)(?:\s+it)?\s+(?:to|for|as))\s+(?:the\s+)?same\s+(?:day|date)\s+(?:at|by|around)\b/giu,
    ' ',
  );
  if (/\b(?:(?:on|for)|(?:move|set|change|use)(?:\s+it)?\s+(?:to|for|as))\s+[a-z][a-z.,'’-]*(?:\s+[a-z][a-z.,'’-]*){0,5}\s+(?:at|by|around)\b/iu.test(namedCalendarResidue)) {
    return true;
  }
  if (/\b(?:move|set|change|use)(?:\s+it)?\s+(?:to|for|as)\s+(?!the\s+same\s+(?:day|date)\b)[a-z][a-z.,'’-]*(?:\s+[a-z][a-z.,'’-]*){0,5}(?:\s*$|\s*[,.!?;])/iu.test(namedCalendarResidue)) {
    return true;
  }
  return /\b(?:set|change|move|use)\s+(?:the\s+)?(?:day|date)(?:\s+of\s+(?:the\s+)?month)?\s+(?:to|as)\s+\d{1,2}\b|\b(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-first|twenty-second|twenty-third|twenty-fourth|twenty-fifth|twenty-sixth|twenty-seventh|twenty-eighth|twenty-ninth|thirtieth|thirty-first)\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(?:start|beginning|end|last)\s+of\s+(?:the\s+|that\s+|this\s+)?(?:day|week|month|quarter|year)\b|\b(?:of|in)\s+(?:the\s+|that\s+|this\s+)?(?:week|month|quarter|year)\b/iu.test(residue);
}

export function discordReferencePlanError(
  plans: TemporalPlan[],
  originalText: string,
  requestTimeZone: string,
): string | undefined {
  const classification = classifyDiscordTimestampInput(originalText);
  if (classification.route !== 'model' || classification.references.length === 0) {
    return undefined;
  }

  for (const plan of plans) {
    const indexes = referenceStepIndexesFor(plan, classification);
    const missingReferences = [...indexes.entries()]
      .filter(([, matches]) => matches.length === 0)
      .map(([raw]) => raw);
    if (missingReferences.length > 0) {
      return `Model plan did not preserve required Discord timestamp reference operand(s): ${missingReferences.join(', ')}.`;
    }

    if (!classification.meaningfulResidue) continue;
    const terminalIndexes = isTimeRangePlan(plan)
      ? [plan.startStep, plan.endStep].filter((index): index is number => index !== null)
      : [plan.finalStep ?? plan.steps.length - 1];
    const terminalDependencies = terminalIndexes.map((index) => temporalPlanStepDependencies(plan, index));
    const dependencyError = referenceDependencyError(indexes, terminalDependencies);
    if (dependencyError !== undefined) return dependencyError;
    const orderError = referenceOrderError(plan, classification, indexes, terminalDependencies);
    if (orderError !== undefined) return orderError;
    const semanticsError = discordReferencePlanSemanticsError(
      plan,
      terminalDependencies,
      originalText,
      classification.references.map((reference) => reference.raw),
      requestTimeZone,
    );
    if (semanticsError !== undefined) {
      return semanticsError;
    }
  }
  return undefined;
}

function referenceStepIndexesFor(plan: TemporalPlan, classification: DiscordTimestampClassification) {
  const referenceStepIndexes = new Map<string, number[]>();
  for (const reference of classification.references) {
    referenceStepIndexes.set(reference.raw, []);
  }
  plan.steps.forEach((step, index) => {
    if (step.operation !== 'resolve_calendar_query' || step.query === null) {
      return;
    }
    const indexes = referenceStepIndexes.get(step.query);
    if (indexes !== undefined) {
      indexes.push(index);
    }
  });
  return referenceStepIndexes;
}

function referenceDependencyError(referenceStepIndexes: Map<string, number[]>, terminalDependencies: Set<number>[]) {
  const allReferenceIndexes = new Set([...referenceStepIndexes.values()].flat());
  if (
    terminalDependencies.length === 0
    || terminalDependencies.some((dependencies) => ![...dependencies].some((index) => allReferenceIndexes.has(index)))
  ) {
    return 'Model plan final output did not derive from an explicit Discord timestamp reference operand.';
  }
  const usedReferenceIndexes = new Set(terminalDependencies.flatMap((dependencies) => [...dependencies]));
  const unusedReferences = [...referenceStepIndexes.entries()]
    .filter(([, indexes]) => !indexes.some((index) => usedReferenceIndexes.has(index)))
    .map(([raw]) => raw);
  if (unusedReferences.length > 0) {
    return `Model plan final output did not derive from required Discord timestamp reference operand(s): ${unusedReferences.join(', ')}.`;
  }
  return undefined;
}

function referenceOrderError(
  plan: TemporalPlan,
  classification: DiscordTimestampClassification,
  referenceStepIndexes: Map<string, number[]>,
  terminalDependencies: Set<number>[],
) {
  if (!isTimeRangePlan(plan) || terminalDependencies.length !== 2 || classification.references.length !== 2) {
    return undefined;
  }
  const [startReference, endReference] = classification.references;
  if (startReference!.raw !== endReference!.raw) {
    const startReferenceIndexes = referenceStepIndexes.get(startReference!.raw)!;
    const endReferenceIndexes = referenceStepIndexes.get(endReference!.raw)!;
    const startDependencies = terminalDependencies[0]!;
    const endDependencies = terminalDependencies[1]!;
    if (
      !startReferenceIndexes.some((index) => startDependencies.has(index))
      || endReferenceIndexes.some((index) => startDependencies.has(index))
      || !endReferenceIndexes.some((index) => endDependencies.has(index))
      || startReferenceIndexes.some((index) => endDependencies.has(index))
    ) {
      return 'Model range plan did not preserve the requested Discord-reference endpoint order.';
    }
  }
  return undefined;
}

export function temporalPlanStepDependencies(plan: TemporalPlan, stepIndex: number): Set<number> {
  const dependencies = new Set<number>();
  const visit = (index: number): void => {
    if (dependencies.has(index)) {
      return;
    }
    const planStep = plan.steps[index];
    if (planStep === undefined) {
      return;
    }
    dependencies.add(index);
    for (const dependency of temporalPlanStepConsumedDependencies(planStep)) {
      if (dependency !== null) {
        visit(dependency);
      }
    }
  };
  visit(stepIndex);
  return dependencies;
}

function temporalPlanStepConsumedDependencies(step: TemporalPlanStep): Array<number | null> {
  switch (step.operation) {
    case 'resolve_calendar_query':
    case 'resolve_weekday_anchor':
    case 'resolve_holiday':
    case 'propose_candidate':
      return [step.timeZoneStep];
    case 'shift_datetime':
    case 'set_clock_time':
    case 'combine_date_time':
      return [step.baseStep, step.time === null ? step.timeStep : null, step.timeZoneStep];
    case 'resolve_timezone':
    case 'resolve_clock_time':
    case 'interpret_clock_phrase':
      return [];
  }
}

function discordReferencePlanSemanticsError(
  plan: TemporalPlan,
  terminalDependencies: Set<number>[],
  originalText: string,
  references: string[],
  requestTimeZone: string,
): string | undefined {
  const shapeError = referenceShapeError(originalText, references, plan);
  if (shapeError !== undefined) return shapeError;
  const extractedEndpointShifts = isTimeRangePlan(plan) ? requestedDiscordRangeEndpointShifts(originalText) : new Map();
  const requestedEndpointShifts = extractedEndpointShifts.size > 1 ? extractedEndpointShifts : new Map();
  const expectedDelta = requestedEndpointShifts.size > 0
    ? Object.fromEntries(DISCORD_SHIFT_DELTA_KEYS.map((key) => [key, 0])) as Record<DiscordShiftDeltaKey, number>
    : expectedDiscordReferenceShift(originalText, references);
  if (expectedDelta === undefined) {
    return 'Model plan used surrounding Discord-reference shift language that could not be validated safely.';
  }

  const terminalIndexes = new Set(terminalDependencies.flatMap((dependencies) => [...dependencies]));
  const terminalSteps = plan.steps
    .map((step, index) => ({ step, index }))
    .filter(({ index }) => terminalIndexes.has(index));
  const zoneError = referenceTimeZoneError(plan, terminalDependencies, terminalSteps, originalText, requestTimeZone);
  if (zoneError !== undefined) return zoneError;
  return referenceShiftError(plan, terminalDependencies, terminalSteps, originalText, requestedEndpointShifts, expectedDelta);
}

type IndexedStep = { step: TemporalPlanStep; index: number };

function referenceShapeError(originalText: string, references: string[], plan: TemporalPlan): string | undefined {
  if (discordReferenceHasMalformedClockSetter(originalText)) {
    return 'Discord-reference clock setter contained a malformed clock value.';
  }
  if (references.some((reference) => discordReferenceHasUnsupportedCalendarTransform(originalText, reference))) {
    return 'Model plan used a Discord-reference calendar transformation that could not be validated safely.';
  }
  const explicitReferenceSpan = /<t:\d+(?::[tTdDfFR])?>\s*(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)\s*<t:\d+(?::[tTdDfFR])?>/iu.test(originalText);
  const requestsRange = explicitReferenceSpan
    || references.some((reference) => discordReferenceRequestsRange(originalText, reference));
  const returnsRange = isTimeRangePlan(plan);
  if (requestsRange && !returnsRange) {
    return 'Model plan returned an instant for a Discord-reference range request.';
  }
  if (!requestsRange && returnsRange) {
    return 'Model plan returned a range for a singular Discord-reference request.';
  }
  return undefined;
}

function referenceTimeZoneError(
  plan: TemporalPlan,
  terminalDependencies: Set<number>[],
  terminalSteps: IndexedStep[],
  originalText: string,
  requestTimeZone: string,
): string | undefined {
  const requestedTimeZoneResolution = resolveTimeZone({
    text: originalText,
    calendarContext: { referenceInstant: '2026-01-01T00:00:00Z', timeZone: requestTimeZone },
  });
  const hasExplicitTimeZoneSignal = classifyDiscordTimestampInput(originalText).signals.includes('timezone');
  if (requestedTimeZoneResolution.status === 'invalid') {
    return 'Discord-reference timezone suffix is malformed.';
  }
  if (hasExplicitTimeZoneSignal && requestedTimeZoneResolution.status === 'not_found') {
    return 'Discord-reference timezone suffix could not be resolved safely.';
  }
  const requestedTimeZone = requestedTimeZoneResolution.status === 'resolved'
    ? requestedTimeZoneResolution.candidates[0]?.timeZone
    : undefined;
  if (requestedTimeZoneResolution.status === 'ambiguous') {
    return 'Discord-reference timezone intent could not be validated safely.';
  }
  const timeZonesForDependencies = (dependencies: Set<number>): string[] => [...dependencies].flatMap((index) => {
    const step = plan.steps[index]!;
    if (step.operation === 'resolve_timezone') {
      const resolvedText = step.text ?? step.query ?? step.timeZone;
      if (resolvedText === null) return [];
      const resolution = resolveTimeZone({
        text: resolvedText,
        calendarContext: { referenceInstant: '2026-01-01T00:00:00Z', timeZone: requestTimeZone },
      });
      return resolution.status === 'resolved' ? resolution.candidates.map((candidate) => candidate.timeZone) : [];
    }
    return step.timeZone === null ? [] : [step.timeZone];
  });
  const terminalTimeZonesByTerminal = terminalDependencies.map(timeZonesForDependencies);
  const missingZone = missingReferenceZone(plan, terminalTimeZonesByTerminal, requestedTimeZone, originalText, requestTimeZone);
  if (missingZone !== undefined) return missingZone;
  for (const { step } of terminalSteps) {
    const error = referenceStepZoneError(step, requestedTimeZone ?? requestTimeZone, requestTimeZone);
    if (error !== undefined) return error;
  }
  return undefined;
}

function missingReferenceZone(
  plan: TemporalPlan,
  terminalTimeZonesByTerminal: string[][],
  requestedTimeZone: string | undefined,
  originalText: string,
  requestTimeZone: string,
): string | undefined {
  const terminalTimeZones = terminalTimeZonesByTerminal.flat();
  if (requestedTimeZone !== undefined && !terminalTimeZones.some((timeZone) => timeZone.toLowerCase() === requestedTimeZone.toLowerCase())) {
    return 'Model plan omitted the explicit timezone requested for the Discord-reference clock.';
  }
  const ownedClockEndpoint = isTimeRangePlan(plan) ? requestedDiscordRangeClockEndpoint(originalText) : undefined;
  if (
    requestedTimeZone !== undefined
    && ownedClockEndpoint !== undefined
    && !terminalTimeZonesByTerminal[ownedClockEndpoint === 'start' ? 0 : 1]!.some((timeZone) => timeZone.toLowerCase() === requestedTimeZone.toLowerCase())
  ) {
    return `Model range plan omitted the explicit timezone from the ${ownedClockEndpoint} clock endpoint.`;
  }
  if (isTimeRangePlan(plan)) {
    for (const [endpoint, timeZone] of requestedDiscordOwnedEndpointTimeZones(originalText, requestTimeZone)) {
      if (!terminalTimeZonesByTerminal[endpoint === 'start' ? 0 : 1]!.some((candidate) => candidate.toLowerCase() === timeZone.toLowerCase())) {
        return `Model range plan omitted the explicit timezone from the ${endpoint} clock endpoint.`;
      }
    }
  }
  return undefined;
}

function referenceStepZoneError(step: TemporalPlanStep, allowedTimeZone: string, requestTimeZone: string): string | undefined {
  if (step.timeZone !== null && step.timeZone.toLowerCase() !== allowedTimeZone.toLowerCase()) {
    return 'Model plan used a timezone override that was not grounded in the Discord-reference request.';
  }
  if (step.operation === 'resolve_timezone') {
    const resolvedText = step.text ?? step.query ?? step.timeZone;
    const resolution = resolvedText === null ? undefined : resolveTimeZone({
      text: resolvedText,
      calendarContext: { referenceInstant: '2026-01-01T00:00:00Z', timeZone: requestTimeZone },
    });
    if (resolution?.status !== 'resolved' || !resolution.candidates.some((candidate) => candidate.timeZone.toLowerCase() === allowedTimeZone.toLowerCase())) {
      return 'Model plan used a timezone step that was not grounded in the Discord-reference request.';
    }
  }
  return undefined;
}

function referenceShiftError(
  plan: TemporalPlan,
  terminalDependencies: Set<number>[],
  terminalSteps: IndexedStep[],
  originalText: string,
  requestedEndpointShifts: Map<'start' | 'end', Record<DiscordShiftDeltaKey, number>>,
  expectedDelta: Record<DiscordShiftDeltaKey, number>,
): string | undefined {
  const shiftSteps = terminalSteps.filter(({ step }) => step.operation === 'shift_datetime');
  const arithmeticShiftSteps = shiftSteps.filter(({ step }) =>
    DISCORD_SHIFT_DELTA_KEYS.some((key) => (step.delta[key] ?? 0) !== 0),
  );
  const endpointShiftError = requestedEndpointShifts.size > 0
    ? discordReferenceEndpointShiftsError(terminalDependencies, arithmeticShiftSteps, requestedEndpointShifts)
    : undefined;
  if (endpointShiftError !== undefined) {
    return endpointShiftError;
  }
  const rangeTargetError = requestedEndpointShifts.size === 0
    ? discordReferenceRangeShiftTargetError(plan, terminalDependencies, arithmeticShiftSteps, originalText)
    : undefined;
  if (rangeTargetError !== undefined) {
    return rangeTargetError;
  }
  const clockSemanticsError = discordReferenceClockSemanticsError(plan, terminalDependencies, originalText);
  if (clockSemanticsError !== undefined) {
    return clockSemanticsError;
  }
  return referenceShiftMismatch(requestedEndpointShifts.size, arithmeticShiftSteps, expectedDelta);
}

function referenceShiftMismatch(
  endpointCount: number,
  arithmeticShiftSteps: IndexedStep[],
  expectedDelta: Record<DiscordShiftDeltaKey, number>,
): string | undefined {
  const expectedIsZero = DISCORD_SHIFT_DELTA_KEYS.every((key) => expectedDelta[key] === 0);
  if (endpointCount > 0) {
    return undefined;
  }
  if (!expectedIsZero && arithmeticShiftSteps.length !== 1) {
    return 'Model plan shift structure did not match the requested Discord-reference transformation.';
  }
  if (expectedIsZero) {
    return arithmeticShiftSteps.length > 0
      ? 'Model plan shift did not match the requested Discord-reference transformation.'
      : undefined;
  }

  const actualDelta = arithmeticShiftSteps[0]!.step.delta;
  const mismatch = DISCORD_SHIFT_DELTA_KEYS.some((key) => (actualDelta[key] ?? 0) !== expectedDelta[key]);
  return mismatch
    ? 'Model plan shift did not match the requested Discord-reference transformation.'
    : undefined;
}

function discordReferenceRangeShiftTargetError(
  plan: TemporalPlan,
  terminalDependencies: Set<number>[],
  shiftSteps: Array<{ step: TemporalPlanStep; index: number }>,
  originalText: string,
): string | undefined {
  if (!isTimeRangePlan(plan) || terminalDependencies.length !== 2 || shiftSteps.length === 0) {
    return undefined;
  }
  const target = requestedDiscordRangeArithmeticEndpoint(originalText);
  if (target === undefined) {
    return 'Model range plan used a shift whose target endpoint could not be validated safely.';
  }
  const targetIndex = target === 'start' ? 0 : 1;
  const otherIndex = targetIndex === 0 ? 1 : 0;
  const shiftIndexes = new Set(shiftSteps.map(({ index }) => index));
  const targetHasShift = [...terminalDependencies[targetIndex]!].some((index) => shiftIndexes.has(index));
  const otherHasShift = [...terminalDependencies[otherIndex]!].some((index) => shiftIndexes.has(index));
  return targetHasShift && !otherHasShift
    ? undefined
    : `Model range plan did not apply the requested shift to the ${target} endpoint only.`;
}

function discordReferenceEndpointShiftsError(
  terminalDependencies: Set<number>[],
  shiftSteps: Array<{ step: TemporalPlanStep; index: number }>,
  requested: Map<'start' | 'end', Record<DiscordShiftDeltaKey, number>>,
): string | undefined {
  const shiftIndexes = new Set(shiftSteps.map(({ index }) => index));
  for (const target of ['start', 'end'] as const) {
    const targetSteps = shiftSteps.filter(({ index }) => terminalDependencies[target === 'start' ? 0 : 1]!.has(index));
    const expected = requested.get(target);
    if (expected === undefined) {
      if (targetSteps.length > 0) return `Model range plan applied an unrequested shift to the ${target} endpoint.`;
      continue;
    }
    const actual = Object.fromEntries(DISCORD_SHIFT_DELTA_KEYS.map((key) => [
      key,
      targetSteps.reduce((sum, { step }) => sum + (step.operation === 'shift_datetime' ? (step.delta[key] ?? 0) : 0), 0),
    ])) as Record<DiscordShiftDeltaKey, number>;
    if (targetSteps.length === 0 || DISCORD_SHIFT_DELTA_KEYS.some((key) => actual[key] !== expected[key])) {
      return `Model range plan did not apply the requested shift to the ${target} endpoint.`;
    }
  }
  const used = new Set(terminalDependencies.flatMap((dependencies) => [...dependencies]).filter((index) => shiftIndexes.has(index)));
  return used.size === shiftSteps.length ? undefined : 'Model range plan used a shift outside the requested endpoints.';
}
