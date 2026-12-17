import assert from 'node:assert/strict';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import { clockChoices, executeModelReferenceClockComposition, calendarContext, executeModelReferenceShiftClockClarification } from './fixtures';

export async function checkClockCorrections() {
  const unsupportedMultiClockCorrection = await executeModelReferenceClockComposition(
    '<t:1785643200:t> was at 2 pm; change it to 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(unsupportedMultiClockCorrection.status, 'failed');
  const unsupportedNamedClockCorrection = await executeModelReferenceClockComposition(
    '<t:1785643200:t> was at noon; change it to 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(unsupportedNamedClockCorrection.status, 'failed');
  const unsupportedTwentyFourHourCorrection = await executeModelReferenceClockComposition(
    '<t:1785643200:t> was at 14:00; use 15:00',
    '<t:1785643200:t>',
    '15:00',
  );
  assert.equal(unsupportedTwentyFourHourCorrection.status, 'failed');
  const unsupportedBareHourCorrection = await executeModelReferenceClockComposition(
    '<t:1785643200:t> was at 7; change it to 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(unsupportedBareHourCorrection.status, 'failed');
  for (const text of [
    'use <t:1785643200:t> for the same day at 3 pm',
    'set <t:1785643200:t> to 3 pm',
    'set the time of <t:1785643200:t> to 3 pm',
    'change the time of <t:1785643200:t> to 3 pm',
    'change the time of <t:1785643200:t> to 3 p.m.',
    'move <t:1785643200:t> to 3 pm without changing the day',
    '<t:1785643200:t> move it to 3 pm without changing the day',
  ]) {
    const supportedSameDayComposition = await executeModelReferenceClockComposition(
      text,
      '<t:1785643200:t>',
      '3 pm',
    );
    assert.equal(supportedSameDayComposition.status, 'resolved', `${text}: ${supportedSameDayComposition.validation.warnings.join(' | ')}`);
  }
  const rejectedUnscopedCopiedProseClock = await executeModelReferenceClockComposition(
    'I copied <t:1785643200:t> at 3 pm',
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(rejectedUnscopedCopiedProseClock.status, 'failed');
  assert.match(
    rejectedUnscopedCopiedProseClock.validation.warnings.join(' '),
    /clock relationship could not be validated safely/,
  );
}

export async function checkClockSetters() {
  const unchangedMalformedClockSetter = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Ignored malformed clock setter', finalStep: 0,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
      ],
    }],
  });
  for (const text of [
    'set <t:1785643200:t> to 25:00',
    'set the time of <t:1785643200:t> to 25:00',
    '<t:1785643200:t> set it to 2:75',
    'set <t:1785643200:t> to 2500',
  ]) {
    const rejectedMalformedClockSetter = await executeTemporalPlanPlannerOutput(
      unchangedMalformedClockSetter,
      { text, calendarContext },
      { implementations: createDeterministicTemporalToolImplementations() },
    );
    assert.equal(rejectedMalformedClockSetter.status, 'failed');
    assert.match(
      rejectedMalformedClockSetter.validation.warnings.join(' '),
      /malformed clock value/,
      `${text}: ${rejectedMalformedClockSetter.validation.warnings.join(' | ')}`,
    );
  }
  const rejectedPunctuatedClockSetter = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 3.5 pm',
    '<t:1785643200:t>',
    '5 pm',
  );
  assert.equal(rejectedPunctuatedClockSetter.status, 'failed');
  assert.match(rejectedPunctuatedClockSetter.validation.warnings.join(' '), /malformed clock value/);
  const unchangedExtraSegmentClockSetter = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Ignored extra clock segment', finalStep: 0,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
      ],
    }],
  });
  const rejectedExtraSegmentClockSetter = await executeTemporalPlanPlannerOutput(
    unchangedExtraSegmentClockSetter,
    { text: 'set <t:1785643200:t> to 3:30:45 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedExtraSegmentClockSetter.status, 'failed');
  assert.match(rejectedExtraSegmentClockSetter.validation.warnings.join(' '), /malformed clock value/);
  const supportedDottedBareClockSetter = await executeModelReferenceClockComposition(
    'set <t:1785643200:t> to 3.05',
    '<t:1785643200:t>',
    '3:05 pm',
  );
  assert.equal(supportedDottedBareClockSetter.status, 'needs_clarification');
  const compactClockSetterClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3:30 AM or 3:30 PM?',
    plans: [{
      label: 'Compact setter clock', finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        clockChoices('3:30 AM', '3:30 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const supportedCompactClockSetter = await executeTemporalPlanPlannerOutput(
    compactClockSetterClarification,
    { text: 'set <t:1785643200:t> to 330', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(supportedCompactClockSetter.status, 'needs_clarification');
  const singularSetterAsRange = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Incorrect setter range', startStep: 0, endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '3 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const rejectedSingularSetterRange = await executeTemporalPlanPlannerOutput(
    singularSetterAsRange,
    { text: 'set <t:1785643200:t> to 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedSingularSetterRange.status, 'failed');
  assert.match(rejectedSingularSetterRange.validation.warnings.join(' '), /range for a singular/);
}

export async function checkSetterRanges() {
  const discardedDateMutation = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Discarded the requested day-of-month mutation',
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 14, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  for (const text of [
    '<t:1785643200:t> set the day to 15 at 2 pm',
    '<t:1785643200:t> set the month to 5 at 2 pm',
    '<t:1785643200:t> set the year to 2027 at 2 pm',
    '<t:1785643200:t> on 2027-05-01 at 2 pm',
    '<t:1785643200:t> on 5/1 at 2 pm',
    '<t:1785643200:t> on Christmas at 2 pm',
    '<t:1785643200:t> on Juneteenth at 2 pm',
    "<t:1785643200:t> on St. Patrick's Day at 2 pm",
    '<t:1785643200:t> on Martin Luther King, Jr. Day at 2 pm',
    '<t:1785643200:t> move it to Juneteenth at 2 pm',
    '<t:1785643200:t> move it to Juneteenth',
    '<t:1785643200:t> at the end of the quarter',
  ]) {
    const rejectedDiscardedDateMutation = await executeTemporalPlanPlannerOutput(
      discardedDateMutation,
      { text, calendarContext },
      { implementations: createDeterministicTemporalToolImplementations() },
    );
    assert.equal(rejectedDiscardedDateMutation.status, 'failed');
    assert.match(rejectedDiscardedDateMutation.validation.warnings.join(' '), /calendar transformation.*validated safely/);
  }
  const rejectedInstantForRange = await executeTemporalPlanPlannerOutput(
    discardedDateMutation,
    { text: '<t:1785643200:t> to 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedInstantForRange.status, 'failed');
  assert.match(rejectedInstantForRange.validation.warnings.join(' '), /instant.*range request/);
  const singularQuantifiedShift = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Move two days later',
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { days: 2 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedSingularQuantifiedShift = await executeTemporalPlanPlannerOutput(
    singularQuantifiedShift,
    { text: '<t:1785643200:t> move it to 2 days later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedSingularQuantifiedShift.status, 'resolved');
  assert.equal(acceptedSingularQuantifiedShift.range, undefined);
  const rejectedSetterRange = await executeTemporalPlanPlannerOutput(
    discardedDateMutation,
    { text: 'change <t:1785643200:t> to 3 pm through 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedSetterRange.status, 'failed');
  assert.equal(rejectedSetterRange.range, undefined);
  const rejectedBetweenRange = await executeTemporalPlanPlannerOutput(
    discardedDateMutation,
    { text: 'between <t:1785643200:t> and 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedBetweenRange.status, 'failed');
  assert.equal(rejectedBetweenRange.range, undefined);

  const compactUnrequestedClock = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Correct day shift with compact unrequested clock',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '1p' },
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: -1 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedCompactUnrequestedClock = await executeTemporalPlanPlannerOutput(
    compactUnrequestedClock,
    { text: '<t:1785643200:t> 1 day earlier', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedCompactUnrequestedClock.status, 'failed');
  assert.equal(rejectedCompactUnrequestedClock.epoch, undefined);
  assert.match(rejectedCompactUnrequestedClock.validation.warnings.join(' '), /clock change.*not requested/);
}

export async function checkClockEndpointOrder() {
  const wrongRangeClockEndpoint = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Moved the start clock instead of the requested end',
      startStep: 2,
      endStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785650400:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 14, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedWrongRangeClockEndpoint = await executeTemporalPlanPlannerOutput(
    wrongRangeClockEndpoint,
    { text: '<t:1785643200:t> to <t:1785650400:t>, move the end to 2 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedWrongRangeClockEndpoint.status, 'failed');
  assert.equal(rejectedWrongRangeClockEndpoint.range, undefined);
  assert.match(rejectedWrongRangeClockEndpoint.validation.warnings.join(' '), /clock.*end endpoint only/);

  const reversedOneReferenceRangeClock = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Applied the trailing range clock to the start',
      startStep: 1,
      endStep: 0,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 15, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  for (const text of ['<t:1785643200:t> to 3 pm', '<t:1785643200:t> ending at 3 pm']) {
    const rejectedReversedOneReferenceRangeClock = await executeTemporalPlanPlannerOutput(
      reversedOneReferenceRangeClock,
      { text, calendarContext },
      { implementations: createDeterministicTemporalToolImplementations() },
    );
    assert.equal(rejectedReversedOneReferenceRangeClock.status, 'failed');
    assert.equal(rejectedReversedOneReferenceRangeClock.range, undefined);
    assert.match(rejectedReversedOneReferenceRangeClock.validation.warnings.join(' '), /end endpoint only/);
  }
  const rejectedReversedBetweenRangeClock = await executeTemporalPlanPlannerOutput(
    reversedOneReferenceRangeClock,
    { text: 'between <t:1785643200:t> and 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedReversedBetweenRangeClock.status, 'failed');
  assert.equal(rejectedReversedBetweenRangeClock.range, undefined);

  const swappedAdjacentRangeClocks = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Swapped clocks adjacent to each range reference',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_calendar_query', query: '<t:1785650400:t>', precision: 'date' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 15, minute: 0 }, precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 1, time: { hour: 14, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedSwappedAdjacentRangeClocks = await executeTemporalPlanPlannerOutput(
    swappedAdjacentRangeClocks,
    { text: 'from <t:1785643200:t> at 2 pm to <t:1785650400:t> at 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedSwappedAdjacentRangeClocks.status, 'failed');
  assert.equal(rejectedSwappedAdjacentRangeClocks.range, undefined);
  assert.match(rejectedSwappedAdjacentRangeClocks.validation.warnings.join(' '), /clock ownership.*each endpoint/);

  const missingDuplicateRangeClock = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Applied duplicate requested clock to only one endpoint',
      startStep: 2,
      endStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_calendar_query', query: '<t:1785729600:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 14, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedMissingDuplicateRangeClock = await executeTemporalPlanPlannerOutput(
    missingDuplicateRangeClock,
    { text: 'from <t:1785643200:t> at 2 pm to <t:1785729600:t> at 2 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMissingDuplicateRangeClock.status, 'failed');
  assert.equal(rejectedMissingDuplicateRangeClock.range, undefined);
  assert.match(rejectedMissingDuplicateRangeClock.validation.warnings.join(' '), /clock ownership.*each endpoint/);
}

export async function checkShiftedClockValidation() {
  const followingDayAfterClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 5 AM or 5 PM?',
    plans: [{
      label: 'Following day with a bare clock',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        clockChoices('5 AM', '5 PM'),
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedFollowingDayAfter = await executeTemporalPlanPlannerOutput(
    followingDayAfterClarification,
    { text: 'at 5 use the following day after <t:1785643200:t>', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedFollowingDayAfter.status, 'needs_clarification');
  assert.equal(acceptedFollowingDayAfter.clarificationAlternatives?.length, 2);

  const dstGapClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Spring-forward day at a bare clock',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1772866800:t>', precision: 'date' },
        clockChoices('2 AM', '2 PM'),
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const normalizingImplementations = createDeterministicTemporalToolImplementations();
  const shiftDateTimeWithoutNormalizationGuard = normalizingImplementations.shiftDateTime;
  normalizingImplementations.shiftDateTime = async (input) => input.time?.hour === 2
    ? {
      id: 'normalized-dst-gap',
      isoInstant: '2026-03-08T07:00:00Z',
      zonedDateTime: '2026-03-08T03:00:00-04:00[America/New_York]',
      timeZone: 'America/New_York',
      precision: 'datetime',
      assumptions: [],
      provenance: 'shift_math',
    }
    : shiftDateTimeWithoutNormalizationGuard(input);
  const rejectedDstGapClarification = await executeTemporalPlanPlannerOutput(
    dstGapClarification,
    { text: '<t:1772866800:t> one day later at 2', calendarContext },
    { implementations: normalizingImplementations },
  );
  assert.equal(rejectedDstGapClarification.status, 'failed');
  assert.equal(rejectedDstGapClarification.clarificationAlternatives, undefined);
  assert.match(rejectedDstGapClarification.validation.warnings.join(' '), /normalized the requested clock/i);

  const orderedCompoundShift = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Collapsed an ordered compound calendar shift',
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1706688000:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { days: -1, months: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedOrderedCompoundShift = await executeTemporalPlanPlannerOutput(
    orderedCompoundShift,
    { text: '<t:1706688000:t> one day earlier, then one month later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedOrderedCompoundShift.status, 'failed');
  assert.equal(rejectedOrderedCompoundShift.epoch, undefined);
  assert.match(rejectedOrderedCompoundShift.validation.warnings.join(' '), /could not be validated safely/);
}

export async function checkClockChoiceDependencies(selectableCleanShiftClockClarification: Awaited<ReturnType<typeof executeModelReferenceShiftClockClarification>>) {
  const forwardReferencedClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Forward-referenced equivalent plan',
      finalStep: 0,
      steps: [
        { op: 'shift_datetime', baseStep: 1, timeStep: 2, delta: { days: -1 }, precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        clockChoices('2 AM', '2 PM'),
      ],
    }],
  });
  const forwardReferencedResult = await executeTemporalPlanPlannerOutput(
    forwardReferencedClarification,
    { text: '<t:1785643200:t> 1 day earlier at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.deepEqual(
    forwardReferencedResult.clarificationAlternatives?.map((alternative) => alternative.epoch),
    selectableCleanShiftClockClarification.clarificationAlternatives?.map((alternative) => alternative.epoch),
  );

  const invalidNonClarificationChoices = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Invalid choice usage',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        clockChoices('2 AM', '2 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const invalidNonClarificationResult = await executeTemporalPlanPlannerOutput(
    invalidNonClarificationChoices,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(invalidNonClarificationResult.status, 'failed');
  assert.match(invalidNonClarificationResult.ambiguity.join(' '), /require a clarification outcome/i);

  const duplicateClockChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Which clock?',
    plans: [{
      label: 'Duplicate resolved clocks',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', options: [
          { label: '2 PM', text: '2 pm' },
          { label: 'Fourteen hundred', text: '14:00' },
        ] },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const duplicateClockChoiceResult = await executeTemporalPlanPlannerOutput(
    duplicateClockChoices,
    { text: '<t:1785643200:t> at either 2 pm or 14:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(duplicateClockChoiceResult.status, 'failed');
  assert.match(duplicateClockChoiceResult.ambiguity.join(' '), /distinct clocks|clock ownership/i);

  const disconnectedClockChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 9 AM or 3 PM?',
    plans: [{
      label: 'Disconnected clock choices',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' },
        clockChoices('9 AM', '3 PM'),
        { op: 'combine_date_time', baseStep: 0, time: { hour: 9, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const disconnectedClockChoiceResult = await executeTemporalPlanPlannerOutput(
    disconnectedClockChoices,
    { text: 'tomorrow at either 9 am or 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(disconnectedClockChoiceResult.status, 'failed');
  assert.match(disconnectedClockChoiceResult.ambiguity.join(' '), /option step must feed a final result/i);
}
