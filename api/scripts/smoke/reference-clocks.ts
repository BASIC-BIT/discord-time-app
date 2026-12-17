import { Temporal } from '@js-temporal/polyfill';
import assert from 'node:assert/strict';
import { parseTemporalExpression } from '../../src/temporal';
import { parseExpression, parseCalendarContext } from '../../src/temporal/deterministic';
import { executeTemporalPlanPlannerOutput, formatEndpointInputJson } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { hasContextualTimeZoneAbbreviation } from '../../src/temporal/timezones';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import {
  calendarContext,
  timeZone,
  referenceInstant,
  parse,
  executeModelReferenceClockComposition,
  executeModelReferenceShift,
  executeModelReferenceRangeShift,
} from './fixtures';

export async function checkPreflight() {
  for (const text of [
    'in 23 minutes round to nearest 15 minutes',
    'in 23 minutes, round to nearest 15 minutes',
    '23 minutes from now, then round to the nearest 15 minutes',
    '23 minutes from now then round to nearest quarter hour',
  ]) {
    const parsed = await parseExpression({ text, calendarContext: { referenceInstant: '2026-06-02T18:55:00Z', timeZone: 'America/New_York' } });
    assert.equal(parsed.candidates.length, 1, text);
    assert.equal(Temporal.Instant.compare(parsed.candidates[0]!.isoInstant, '2026-06-02T19:15:00Z'), 0, text);
    assert(parsed.parserNotes.includes('Matched relative boundary snap expression.'), text);
  }

  const partialClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification', reason: 'Three requested date interpretations.', clarificationQuestion: 'May 25, May 26, or May 27?',
    plans: [
      { label: 'May 25', finalStep: 0, steps: [{ op: 'resolve_calendar_query', query: 'May 25 2026 at 5pm' }] },
      { label: 'May 26', finalStep: 0, steps: [{ op: 'resolve_calendar_query', query: 'May 26 2026 at 5pm' }] },
      { label: 'May 27', finalStep: 0, steps: [{ op: 'resolve_calendar_query' }] },
    ],
  });
  const incompleteChoices = await executeTemporalPlanPlannerOutput(partialClarification,
    { text: 'May 25, May 26, or May 27 2026 at 5pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() });
  assert.equal(incompleteChoices.status, 'needs_clarification', 'retain the existing endpoint behavior');
  assert.equal(incompleteChoices.clarificationAlternatives?.length, 2);
  assert.equal(incompleteChoices.epoch, undefined);

  for (const text of ['friday pst', '9/15/2027 est', 'tuesday mt']) {
    const dateZoneContext = {referenceInstant:'2026-05-24T12:00:00Z',timeZone:'UTC'};
    const lower = await parseExpression({text,calendarContext:dateZoneContext});
    const upper = await parseExpression({text:text.replace(/\S+$/,zone=>zone.toUpperCase()),calendarContext:dateZoneContext});
    assert.equal(lower.candidates.length,1,text);
    assert.equal(lower.candidates[0]!.isoInstant,upper.candidates[0]!.isoInstant,text);
    assert.equal(lower.candidates[0]!.timeZone,upper.candidates[0]!.timeZone,text);
    assert.equal(hasContextualTimeZoneAbbreviation(text),false,text);
  }
  assert.equal(hasContextualTimeZoneAbbreviation('the Mt Hood trip Friday 7pm'),true);

  const normalizedCalendarContext = parseCalendarContext(timeZone, '2026-06-08T06:50:00.123Z');
  assert.equal(normalizedCalendarContext.referenceInstant, '2026-06-08T06:50:00Z');
  const epochZeroWithPreflightDisabled = await parseTemporalExpression({
    text: '0',
    timeZone,
    referenceInstant,
    features: { deterministicPreflight: false, planIr: true },
    planIrEndpoint: {
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'must-not-be-called-for-explicit-epoch-zero',
      instructionPreset: 'minimal',
      api: 'chat',
      promptFormat: 'chat',
      maxTokens: 64,
      timeoutMs: 1,
    },
  });
  assert.equal(epochZeroWithPreflightDisabled.status, 'resolved');
  assert.equal(epochZeroWithPreflightDisabled.epoch, 0);
  assert.equal(epochZeroWithPreflightDisabled.method, 'deterministic');
  assert.equal(epochZeroWithPreflightDisabled.debug?.shortCircuitReason, 'deterministic_resolved_validation_passed');
  const ambiguousDottedRange = await parse('tomorrow 3.30-4.30');
  assert.equal(ambiguousDottedRange.status, 'needs_clarification');
  assert.match(ambiguousDottedRange.clarificationQuestion ?? '', /AM or PM/i);
  const referencePromptInput = JSON.parse(formatEndpointInputJson({
    text: '<t:1785643200:t> 1 hour later',
    referenceInstant,
    timeZone,
  })) as { discordTimestampRouting?: { route?: string; references?: unknown[] } };
  assert.equal(referencePromptInput.discordTimestampRouting?.route, 'model');
  assert.equal(referencePromptInput.discordTimestampRouting?.references?.length, 1);
}

export async function checkReferenceClockComposition() {
  const composedReferenceClock = await executeModelReferenceClockComposition(
    '<t:1785643200:t> day at 12 pm',
    '<t:1785643200:t>',
    '12 pm',
  );
  assert.equal(composedReferenceClock.status, 'resolved');
  assert.equal(composedReferenceClock.epoch, 1785686400);
  assert.equal(composedReferenceClock.method, 'agent+plan');
  assert.equal(composedReferenceClock.suggestedFormatIndex, 4);
  const ambiguousComposedReferenceClock = await executeModelReferenceClockComposition(
    '<t:1785643200:t> day at 12',
    '<t:1785643200:t>',
    '12 pm',
  );
  assert.equal(ambiguousComposedReferenceClock.status, 'needs_clarification');
  assert.deepEqual(
    ambiguousComposedReferenceClock.clarificationAlternatives?.map((alternative) => alternative.label),
    ['12 AM', '12 PM'],
  );
  assert.equal(ambiguousComposedReferenceClock.validation.checks.includes('plan_ir_clarification'), true);
  const noOpMidnightClockComposition = await executeModelReferenceClockComposition(
    '<t:1785643200:t> that day at midnight',
    '<t:1785643200:t>',
    'midnight',
  );
  assert.equal(noOpMidnightClockComposition.status, 'resolved');
  assert.equal(noOpMidnightClockComposition.epoch, 1785643200);
  assert.equal(noOpMidnightClockComposition.suggestedFormatIndex, 4);
  const rejectedCopiedProseClock = await executeModelReferenceClockComposition(
    '<t:1785643200:t> was copied at 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(rejectedCopiedProseClock.status, 'failed');
  assert.equal(rejectedCopiedProseClock.epoch, undefined);
  assert.match(rejectedCopiedProseClock.validation.warnings.join(' '), /clock relationship could not be validated safely/);
  const rejectedInterveningPronounClock = await executeModelReferenceClockComposition(
    'I copied <t:1785643200:t> into a reminder, then set it to 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(rejectedInterveningPronounClock.status, 'failed');
  assert.equal(rejectedInterveningPronounClock.epoch, undefined);
  const compactMeridiemClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 5p',
    '<t:1785643200:t>',
    '5p',
  );
  assert.equal(compactMeridiemClock.status, 'resolved', compactMeridiemClock.validation.warnings.join(' | '));
  assert.equal(compactMeridiemClock.epoch, 1785704400);
  const makeClockSetter = await executeModelReferenceClockComposition(
    'make <t:1785643200:t> to 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(makeClockSetter.status, 'resolved', makeClockSetter.validation.warnings.join(' | '));
  assert.equal(makeClockSetter.epoch, 1785697200);
  const dottedTwentyFourHourClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 15.00',
    '<t:1785643200:t>',
    '15:00',
  );
  assert.equal(dottedTwentyFourHourClock.status, 'resolved', dottedTwentyFourHourClock.validation.warnings.join(' | '));
  assert.equal(dottedTwentyFourHourClock.epoch, 1785697200);
  const omittedExplicitUtcClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 5 pm UTC',
    '<t:1785643200:t>',
    '5 pm',
  );
  assert.equal(omittedExplicitUtcClock.status, 'failed');
  const unresolvedPacificClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 5 pm Pacific',
    '<t:1785643200:t>',
    '5 pm',
  );
  assert.equal(unresolvedPacificClock.status, 'failed');
  assert.match(unresolvedPacificClock.validation.warnings.join(' '), /timezone suffix could not be resolved safely/);
}

export async function checkExplicitOffsets() {
  const explicitUtcClockPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Discord timestamp date at an explicit UTC clock',
      finalStep: 3,
      steps: [
        { op: 'resolve_timezone', text: 'UTC' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 1, timeStep: 2, timeZoneStep: 0, precision: 'datetime' },
      ],
    }],
  });
  const acceptedExplicitUtcClock = await executeTemporalPlanPlannerOutput(
    explicitUtcClockPlan,
    { text: 'set <t:1785643200:t> to 5 pm UTC', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedExplicitUtcClock.status, 'resolved', acceptedExplicitUtcClock.validation.warnings.join(' | '));
  const explicitOffsetClockPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Discord timestamp date at an explicit fixed-offset clock',
      finalStep: 3,
      steps: [
        { op: 'resolve_timezone', text: 'UTC+02:00' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 1, timeStep: 2, timeZoneStep: 0, precision: 'datetime' },
      ],
    }],
  });
  const acceptedExplicitOffsetClock = await executeTemporalPlanPlannerOutput(
    explicitOffsetClockPlan,
    { text: 'set <t:1785643200:t> to 5 pm UTC+02:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedExplicitOffsetClock.status, 'resolved', acceptedExplicitOffsetClock.validation.warnings.join(' | '));
  const explicitNegativeOffsetClockPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Discord timestamp date at an explicit negative fixed-offset clock',
      finalStep: 3,
      steps: [
        { op: 'resolve_timezone', text: '-04:00' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 1, timeStep: 2, timeZoneStep: 0, precision: 'datetime' },
      ],
    }],
  });
  const acceptedExplicitNegativeOffsetClock = await executeTemporalPlanPlannerOutput(
    explicitNegativeOffsetClockPlan,
    { text: 'set <t:1785643200:t> to 5 pm -04:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedExplicitNegativeOffsetClock.status, 'resolved', acceptedExplicitNegativeOffsetClock.validation.warnings.join(' | '));
  const rejectedMalformedOffsetClock = await executeTemporalPlanPlannerOutput(
    explicitOffsetClockPlan,
    { text: 'set <t:1785643200:t> to 5 pm UTC+02:99', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedOffsetClock.status, 'failed');
  assert.equal(rejectedMalformedOffsetClock.epoch, undefined);
  const misplacedRangeTimeZonePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Timezone attached only to the unchanged range start',
      startStep: 1,
      endStep: 4,
      steps: [
        { op: 'resolve_timezone', text: 'UTC' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 2, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const rejectedMisplacedRangeTimeZone = await executeTemporalPlanPlannerOutput(
    misplacedRangeTimeZonePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm UTC', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMisplacedRangeTimeZone.status, 'failed');
  assert.match(rejectedMisplacedRangeTimeZone.validation.warnings.join(' '), /timezone from the end clock endpoint/);
  const highNegativeOffsetClockPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Discord timestamp date at a high negative fixed-offset clock',
      finalStep: 3,
      steps: [
        { op: 'resolve_timezone', text: 'UTC-14:00' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 1, timeStep: 2, timeZoneStep: 0, precision: 'datetime' },
      ],
    }],
  });
  const acceptedHighNegativeOffsetClock = await executeTemporalPlanPlannerOutput(
    highNegativeOffsetClockPlan,
    { text: 'set <t:1785643200:t> to 5 pm UTC-14:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedHighNegativeOffsetClock.status, 'resolved', acceptedHighNegativeOffsetClock.validation.warnings.join(' | '));
}

export async function checkReferenceCommandScope() {
  const rejectedMixedMeridiemAlternative = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 3 or 4 pm',
    '<t:1785643200:t>',
    '4 pm',
  );
  assert.equal(rejectedMixedMeridiemAlternative.status, 'failed');
  assert.equal(rejectedMixedMeridiemAlternative.epoch, undefined);
  const rejectedCopiedProseRelativeDay = await executeModelReferenceShift(
    'I will copy <t:1785643200:t> tomorrow',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(rejectedCopiedProseRelativeDay.status, 'failed');
  assert.equal(rejectedCopiedProseRelativeDay.epoch, undefined);
  const rejectedCopiedProseDuration = await executeModelReferenceShift(
    'I copied <t:1785643200:t> one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedCopiedProseDuration.status, 'failed');
  assert.equal(rejectedCopiedProseDuration.epoch, undefined);
  const rejectedCopiedProseCalendarDay = await executeModelReferenceShift(
    'I copied <t:1785643200:t> on the following day',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(rejectedCopiedProseCalendarDay.status, 'failed');
  assert.equal(rejectedCopiedProseCalendarDay.epoch, undefined);
  const rejectedConflictingCalendarDays = await executeModelReferenceShift(
    '<t:1785643200:t> on the following day or the previous day',
    '<t:1785643200:t>',
    { days: -1 },
  );
  assert.equal(rejectedConflictingCalendarDays.status, 'failed');
  assert.equal(rejectedConflictingCalendarDays.epoch, undefined);
  const rejectedDottedClockAlternatives = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 15.00 or 16.00',
    '<t:1785643200:t>',
    '16:00',
  );
  assert.equal(rejectedDottedClockAlternatives.status, 'failed');
  assert.equal(rejectedDottedClockAlternatives.epoch, undefined);
  const compactMinuteMeridiemClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 5:30p',
    '<t:1785643200:t>',
    '5:30p',
  );
  assert.equal(compactMinuteMeridiemClock.status, 'resolved', compactMinuteMeridiemClock.validation.warnings.join(' | '));
  assert.equal(compactMinuteMeridiemClock.epoch, 1785706200);
  const dottedCompactMinuteMeridiemClock = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 5.30p',
    '<t:1785643200:t>',
    '5.30p',
  );
  assert.equal(
    dottedCompactMinuteMeridiemClock.status,
    'resolved',
    dottedCompactMinuteMeridiemClock.validation.warnings.join(' | '),
  );
  assert.equal(dottedCompactMinuteMeridiemClock.epoch, 1785706200);
  const rejectedUnrelatedDurationCommand = await executeModelReferenceShift(
    'I copied <t:1785643200:t>, then set the table one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedUnrelatedDurationCommand.status, 'failed');
  assert.equal(rejectedUnrelatedDurationCommand.epoch, undefined);
  const acceptedDirectDurationCommand = await executeModelReferenceShift(
    'move <t:1785643200:t> one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(acceptedDirectDurationCommand.status, 'resolved');
  assert.equal(acceptedDirectDurationCommand.epoch, 1785646800);
  const acceptedPronounDurationCommand = await executeModelReferenceShift(
    '<t:1785643200:t>, then move it one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(acceptedPronounDurationCommand.status, 'resolved');
  assert.equal(acceptedPronounDurationCommand.epoch, 1785646800);
  const rejectedCrossClauseDurationCommand = await executeModelReferenceShift(
    'move <t:1785643200:t> into the announcement; publish it one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedCrossClauseDurationCommand.status, 'failed');
  assert.equal(rejectedCrossClauseDurationCommand.epoch, undefined);
  const rejectedInterveningPronounRelativeDay = await executeModelReferenceShift(
    'I copied <t:1785643200:t> into a reminder, then set it to tomorrow',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(rejectedInterveningPronounRelativeDay.status, 'failed');
  assert.equal(rejectedInterveningPronounRelativeDay.epoch, undefined);
  const rejectedAlternativeRelativeDays = await executeModelReferenceShift(
    'move <t:1785643200:t> to tomorrow or yesterday',
    '<t:1785643200:t>',
    {},
  );
  assert.equal(rejectedAlternativeRelativeDays.status, 'failed');
  assert.equal(rejectedAlternativeRelativeDays.epoch, undefined);
  const rejectedCrossClauseEndpointDuration = await executeModelReferenceShift(
    'move the start marker beside <t:1785643200:t>; publish the marker one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedCrossClauseEndpointDuration.status, 'failed');
  assert.equal(rejectedCrossClauseEndpointDuration.epoch, undefined);
  const acceptedDirectRelativeDayCommand = await executeModelReferenceShift(
    'move <t:1785643200:t> to tomorrow',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(
    acceptedDirectRelativeDayCommand.status,
    'resolved',
    acceptedDirectRelativeDayCommand.validation.warnings.join(' | '),
  );
  const acceptedPronounRelativeDayCommand = await executeModelReferenceShift(
    '<t:1785643200:t>, then move it to tomorrow',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(
    acceptedPronounRelativeDayCommand.status,
    'resolved',
    acceptedPronounRelativeDayCommand.validation.warnings.join(' | '),
  );
}

export async function checkSingularRangeConflicts() {
  const rejectedPronounLinkedSingularRange = await executeModelReferenceShift(
    'starts at <t:1785643200:t>, and it ends four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(rejectedPronounLinkedSingularRange.status, 'failed');
  assert.equal(rejectedPronounLinkedSingularRange.epoch, undefined);
  const rejectedDuplicateRelativeDay = await executeModelReferenceShift(
    'move <t:1785643200:t> to tomorrow; publish the announcement tomorrow',
    '<t:1785643200:t>',
    { days: 2 },
  );
  assert.equal(rejectedDuplicateRelativeDay.status, 'failed');
  assert.equal(rejectedDuplicateRelativeDay.epoch, undefined);
  const rejectedDuplicateCalendarDay = await executeModelReferenceShift(
    '<t:1785643200:t> on the following day, then the next day',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(rejectedDuplicateCalendarDay.status, 'failed');
  assert.equal(rejectedDuplicateCalendarDay.epoch, undefined);
  const rejectedUnboundEndpointDuration = await executeModelReferenceShift(
    'The transcript contains <t:1785643200:t>; the ending point was moved one hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedUnboundEndpointDuration.status, 'failed');
  assert.equal(rejectedUnboundEndpointDuration.epoch, undefined);
  const rejectedUnboundAddEndpointDuration = await executeModelReferenceShift(
    'The transcript contains <t:1785643200:t>; add one hour to the end',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedUnboundAddEndpointDuration.status, 'failed');
  assert.equal(rejectedUnboundAddEndpointDuration.epoch, undefined);
  const rejectedThirdPersonClockSingularRange = await executeModelReferenceClockComposition(
    'starts at <t:1785643200:t>, ends at 5 pm',
    '<t:1785643200:t>',
    '5 pm',
  );
  assert.equal(rejectedThirdPersonClockSingularRange.status, 'failed');
  assert.equal(rejectedThirdPersonClockSingularRange.epoch, undefined);
  const rejectedFinishSingularRange = await executeModelReferenceShift(
    'starts at <t:1785643200:t>, finishes four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(rejectedFinishSingularRange.status, 'failed');
  assert.equal(rejectedFinishSingularRange.epoch, undefined);
  const acceptedFinishShiftRange = await executeModelReferenceRangeShift(
    'starts at <t:1785643200:t>, finishes four hours later',
    '<t:1785643200:t>',
    '<t:1785643200:t>',
    'end',
    { hours: 4 },
  );
  assert.equal(acceptedFinishShiftRange.status, 'resolved');
  assert.equal(acceptedFinishShiftRange.range?.start.epoch, 1785643200);
  assert.equal(acceptedFinishShiftRange.range?.end.epoch, 1785657600);
}
