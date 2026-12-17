import assert from 'node:assert/strict';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import { calendarContext, executeModelReferenceClockComposition, executeModelReferenceRangeShift } from './fixtures';

export async function checkMalformedSetters() {
  const malformedAtSetterPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Ignored malformed at-based setter',
      finalStep: 0,
      steps: [{ op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' }],
    }],
  });
  const rejectedMalformedAtSetter = await executeTemporalPlanPlannerOutput(
    malformedAtSetterPlan,
    { text: 'set <t:1785643200:t> at 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedAtSetter.status, 'failed');
  assert.equal(rejectedMalformedAtSetter.epoch, undefined);
  assert.match(rejectedMalformedAtSetter.validation.warnings.join(' '), /malformed clock value/);
  const rejectedMalformedChangeSetter = await executeTemporalPlanPlannerOutput(
    parseTemporalPlanPlannerOutput({
      outcome: 'plans',
      plans: [{
        label: 'Ignored malformed change setter',
        finalStep: 0,
        steps: [{ op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' }],
      }],
    }),
    { text: 'change <t:1785643200:t> to 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedChangeSetter.status, 'failed');
  assert.equal(rejectedMalformedChangeSetter.epoch, undefined);
  const rejectedMalformedPrepositionlessSetter = await executeTemporalPlanPlannerOutput(
    malformedAtSetterPlan,
    { text: 'make <t:1785643200:t> 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedPrepositionlessSetter.status, 'failed');
  assert.equal(rejectedMalformedPrepositionlessSetter.epoch, undefined);
  assert.match(rejectedMalformedPrepositionlessSetter.validation.warnings.join(' '), /malformed clock value/);
  const rejectedMalformedReferenceLeadingSetter = await executeTemporalPlanPlannerOutput(
    malformedAtSetterPlan,
    { text: '<t:1785643200:t> at 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedReferenceLeadingSetter.status, 'failed');
  assert.equal(rejectedMalformedReferenceLeadingSetter.epoch, undefined);
  assert.match(rejectedMalformedReferenceLeadingSetter.validation.warnings.join(' '), /malformed clock value/);
  const rejectedMalformedReferenceRangeOperand = await executeTemporalPlanPlannerOutput(
    malformedAtSetterPlan,
    { text: '<t:1785643200:t> to 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedReferenceRangeOperand.status, 'failed');
  assert.equal(rejectedMalformedReferenceRangeOperand.epoch, undefined);
  assert.match(rejectedMalformedReferenceRangeOperand.validation.warnings.join(' '), /malformed clock value/);
  const rejectedMalformedEndpointClock = await executeTemporalPlanPlannerOutput(
    malformedAtSetterPlan,
    { text: '<t:1785643200:t> finishes at 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedEndpointClock.status, 'failed');
  assert.equal(rejectedMalformedEndpointClock.epoch, undefined);
  assert.match(rejectedMalformedEndpointClock.validation.warnings.join(' '), /malformed clock value/);
  const rejectedFinishClockSingularRange = await executeModelReferenceClockComposition(
    'starts at <t:1785643200:t>, finishes at 5 pm',
    '<t:1785643200:t>',
    '5 pm',
  );
  assert.equal(rejectedFinishClockSingularRange.status, 'failed');
  assert.equal(rejectedFinishClockSingularRange.epoch, undefined);
}

export async function checkFinishClockRanges() {
  const finishClockRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Finish-clock range',
      startStep: 0,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const acceptedFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at <t:1785643200:t>, finishes at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedFinishClockRange.status, 'resolved');
  assert.equal(acceptedFinishClockRange.range?.start.epoch, 1785643200);
  assert.equal(acceptedFinishClockRange.range?.end.epoch, 1785704400);
  const rejectedMalformedConjoinedFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 25:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMalformedConjoinedFinishClockRange.status, 'failed');
  assert.match(rejectedMalformedConjoinedFinishClockRange.validation.warnings.join(' '), /malformed clock value/);
  const rejectedTrailingMalformedFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm:99', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedTrailingMalformedFinishClockRange.status, 'failed');
  assert.match(rejectedTrailingMalformedFinishClockRange.validation.warnings.join(' '), /malformed clock value/);
  const rejectedReversedTrailingMalformedClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at 5 pm:99 and ends at <t:1785643200:t>', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedReversedTrailingMalformedClockRange.status, 'failed');
  assert.match(rejectedReversedTrailingMalformedClockRange.validation.warnings.join(' '), /malformed clock value/);
  const misplacedDualClockTimeZonePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Timezone attached only to the wrong changed endpoint',
      startStep: 3,
      endStep: 6,
      steps: [
        { op: 'resolve_timezone', text: 'UTC' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 1, timeStep: 2, precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785654000:t>', timeZoneStep: 0, precision: 'date' },
        { op: 'resolve_clock_time', text: '6 pm' },
        { op: 'combine_date_time', baseStep: 4, timeStep: 5, timeZoneStep: 0, precision: 'datetime' },
      ],
    }],
  });
  const rejectedMisplacedDualClockTimeZone = await executeTemporalPlanPlannerOutput(
    misplacedDualClockTimeZonePlan,
    { text: '<t:1785643200:t> to <t:1785654000:t>; set the start to 5 pm UTC; set the end to 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMisplacedDualClockTimeZone.status, 'failed');
  assert.equal(rejectedMisplacedDualClockTimeZone.range, undefined);
  const acceptedConjoinedFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedConjoinedFinishClockRange.status,
    'resolved',
    acceptedConjoinedFinishClockRange.validation.warnings.join(' | '),
  );
  const acceptedAndThenFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'starts at <t:1785643200:t> and then ends at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAndThenFinishClockRange.status,
    'resolved',
    acceptedAndThenFinishClockRange.validation.warnings.join(' | '),
  );
  const rejectedDuplicateEndClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'ends at <t:1785643200:t> and ends at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedDuplicateEndClockRange.status, 'failed');
  assert.equal(rejectedDuplicateEndClockRange.range, undefined);
  return finishClockRangePlan;
}

export async function checkEndpointAlternatives() {
  const clockAndStartArithmeticRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'End clock with independent start arithmetic',
      startStep: 3,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { hours: -1 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedClockAndStartArithmeticRange = await executeTemporalPlanPlannerOutput(
    clockAndStartArithmeticRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm; move the start one hour earlier', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedClockAndStartArithmeticRange.status,
    'resolved',
    acceptedClockAndStartArithmeticRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedClockAndStartArithmeticRange.range?.start.epoch, 1785639600);
  assert.equal(acceptedClockAndStartArithmeticRange.range?.end.epoch, 1785704400);
  const unrelatedClockChainRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Incorrectly chained unrelated publishing clock',
      startStep: 0,
      endStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        { op: 'resolve_clock_time', text: '6 pm' },
        { op: 'combine_date_time', baseStep: 2, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const rejectedUnrelatedClockChainRange = await executeTemporalPlanPlannerOutput(
    unrelatedClockChainRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm; publish at 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUnrelatedClockChainRange.status, 'failed');
  assert.equal(rejectedUnrelatedClockChainRange.range, undefined);
  const rejectedSameEndpointUnrelatedClockRange = await executeTemporalPlanPlannerOutput(
    unrelatedClockChainRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm; the broadcast ends at 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedSameEndpointUnrelatedClockRange.status, 'failed');
  assert.equal(rejectedSameEndpointUnrelatedClockRange.range, undefined);
  const endpointClockAlternativesPlan = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Should the range end at 5 PM or 6 PM?',
    plans: [{
      kind: 'time_range',
      label: 'Explicit end-clock alternatives',
      startStep: 0,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', options: [
          { label: '5 PM', text: '5 pm' },
          { label: '6 PM', text: '6 pm' },
        ] },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const acceptedEndpointClockAlternatives = await executeTemporalPlanPlannerOutput(
    endpointClockAlternativesPlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm or 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedEndpointClockAlternatives.status,
    'needs_clarification',
    acceptedEndpointClockAlternatives.validation.warnings.join(' | '),
  );
  assert.equal(acceptedEndpointClockAlternatives.clarificationAlternatives?.length, 2);
  const compactEndpointClockAlternativesPlan = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 12:30 AM or 12:30 PM?',
    plans: [{
      kind: 'time_range',
      label: 'Compact end-clock alternatives',
      startStep: 0,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', options: [
          { label: '12:30 AM', text: '12:30 am' },
          { label: '12:30 PM', text: '12:30 pm' },
        ] },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const acceptedCompactEndpointClockAlternatives = await executeTemporalPlanPlannerOutput(
    compactEndpointClockAlternativesPlan,
    { text: '<t:1785643200:t> to 1230', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedCompactEndpointClockAlternatives.status,
    'needs_clarification',
    acceptedCompactEndpointClockAlternatives.validation.warnings.join(' | '),
  );
  assert.equal(acceptedCompactEndpointClockAlternatives.clarificationAlternatives?.length, 2);
  const multiClockTextRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Invalid singular multi-clock text operand',
      startStep: 0,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm or 6 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const rejectedMultiClockTextRange = await executeTemporalPlanPlannerOutput(
    multiClockTextRangePlan,
    { text: 'starts at <t:1785643200:t> and ends at 5 pm or 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedMultiClockTextRange.status, 'failed');
  assert.equal(rejectedMultiClockTextRange.range, undefined);
}

export async function checkIndependentSetters(finishClockRangePlan: ReturnType<typeof parseTemporalPlanPlannerOutput>) {
  const independentClockSetterAndArithmeticPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Independent start clock and end arithmetic',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785726000:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 17, minute: 0 }, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 1, delta: { hours: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedIndependentClockSetterAndArithmetic = await executeTemporalPlanPlannerOutput(
    independentClockSetterAndArithmeticPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 5 pm; move the end one hour later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedIndependentClockSetterAndArithmetic.status,
    'resolved',
    acceptedIndependentClockSetterAndArithmetic.validation.warnings.join(' | '),
  );
  const acceptedMoveClockSetterAndArithmetic = await executeTemporalPlanPlannerOutput(
    independentClockSetterAndArithmeticPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; move the start to 5 pm and move the end one hour later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedMoveClockSetterAndArithmetic.status,
    'resolved',
    acceptedMoveClockSetterAndArithmetic.validation.warnings.join(' | '),
  );
  const twoEndpointClockSettersPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Independent clocks for both endpoints',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785726000:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 17, minute: 0 }, precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 1, time: { hour: 18, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedTwoEndpointClockSetters = await executeTemporalPlanPlannerOutput(
    twoEndpointClockSettersPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 5 pm; set the end to 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedTwoEndpointClockSetters.status,
    'resolved',
    acceptedTwoEndpointClockSetters.validation.warnings.join(' | '),
  );
  const acceptedConjoinedEndpointClockSetters = await executeTemporalPlanPlannerOutput(
    twoEndpointClockSettersPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 5 pm and set the end to 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedConjoinedEndpointClockSetters.status,
    'resolved',
    acceptedConjoinedEndpointClockSetters.validation.warnings.join(' | '),
  );
  const acceptedAndThenEndpointClockSetters = await executeTemporalPlanPlannerOutput(
    twoEndpointClockSettersPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 5 pm and then set the end to 6 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAndThenEndpointClockSetters.status,
    'resolved',
    acceptedAndThenEndpointClockSetters.validation.warnings.join(' | '),
  );
  const copiedClockToUnownedEndPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Incorrectly copied start clock onto end',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785726000:t>', precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 17, minute: 0 }, precision: 'datetime' },
        { op: 'set_clock_time', baseStep: 1, time: { hour: 17, minute: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedCopiedClockToUnownedEnd = await executeTemporalPlanPlannerOutput(
    copiedClockToUnownedEndPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedCopiedClockToUnownedEnd.status, 'failed');
  assert.equal(rejectedCopiedClockToUnownedEnd.range, undefined);
  const malformedEndpointSetterRange = await executeTemporalPlanPlannerOutput(
    independentClockSetterAndArithmeticPlan,
    { text: '<t:1785643200:t> to <t:1785726000:t>; set the start to 25:00; move the end one hour later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(malformedEndpointSetterRange.status, 'failed');
  assert.equal(malformedEndpointSetterRange.range, undefined);
  assert.match(malformedEndpointSetterRange.validation.warnings.join(' '), /malformed clock value/);
  const rejectedUnrelatedEndpointClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: 'the copy starts at <t:1785643200:t>; the race finishes at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUnrelatedEndpointClockRange.status, 'failed');
  assert.equal(rejectedUnrelatedEndpointClockRange.range, undefined);
  const rejectedRangeWithUnrelatedDuration = await executeModelReferenceRangeShift(
    'starts at <t:1785643200:t>, finishes at 5 pm; publish one hour later',
    '<t:1785643200:t>',
    '<t:1785643200:t>',
    'end',
    { hours: 1 },
  );
  assert.equal(rejectedRangeWithUnrelatedDuration.status, 'failed');
  assert.equal(rejectedRangeWithUnrelatedDuration.range, undefined);
  const acceptedReferenceLeadingFinishClockRange = await executeTemporalPlanPlannerOutput(
    finishClockRangePlan,
    { text: '<t:1785643200:t> finishes at 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedReferenceLeadingFinishClockRange.status,
    'resolved',
    acceptedReferenceLeadingFinishClockRange.validation.warnings.join(' | '),
  );
}

export async function checkAnchoredRanges() {
  const beginClockRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Begin-clock range',
      startStep: 2,
      endStep: 0,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785726000:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const acceptedBeginClockRange = await executeTemporalPlanPlannerOutput(
    beginClockRangePlan,
    { text: 'begins at 5 pm, finishes at <t:1785726000:t>', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedBeginClockRange.status, 'resolved', acceptedBeginClockRange.validation.warnings.join(' | '));
  assert.equal(acceptedBeginClockRange.range?.start.epoch, 1785704400);
  assert.equal(acceptedBeginClockRange.range?.end.epoch, 1785726000);
  const anchoredTwoClockRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Reference-anchored two-clock range',
      startStep: 2,
      endStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '3 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const acceptedAnchoredTwoClockRange = await executeTemporalPlanPlannerOutput(
    anchoredTwoClockRangePlan,
    { text: 'on the same date as <t:1785643200:t>, from 3 pm to 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAnchoredTwoClockRange.status,
    'resolved',
    acceptedAnchoredTwoClockRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedAnchoredTwoClockRange.range?.start.epoch, 1785697200);
  assert.equal(acceptedAnchoredTwoClockRange.range?.end.epoch, 1785704400);
  const anchoredShiftClockRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Reference-anchored two-clock range using clock-only shifts',
      startStep: 2,
      endStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '3 pm' },
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: 0 }, precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'shift_datetime', baseStep: 0, timeStep: 3, delta: { days: 0 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedAnchoredShiftClockRange = await executeTemporalPlanPlannerOutput(
    anchoredShiftClockRangePlan,
    { text: 'on the same date as <t:1785643200:t>, from 3 pm to 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAnchoredShiftClockRange.status,
    'resolved',
    acceptedAnchoredShiftClockRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedAnchoredShiftClockRange.range?.start.epoch, 1785697200);
  assert.equal(acceptedAnchoredShiftClockRange.range?.end.epoch, 1785704400);
  const clockThenArithmeticRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Clock-composed range with an arithmetic end shift',
      startStep: 0,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: 0 }, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 2, delta: { days: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedClockThenArithmeticRange = await executeTemporalPlanPlannerOutput(
    clockThenArithmeticRangePlan,
    { text: '<t:1785643200:t> to 5 pm; move the end one day later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedClockThenArithmeticRange.status,
    'resolved',
    acceptedClockThenArithmeticRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedClockThenArithmeticRange.range?.start.epoch, 1785643200);
  assert.equal(acceptedClockThenArithmeticRange.range?.end.epoch, 1785790800);
}

export async function checkDualEndpointShifts() {
  const dualEndpointShiftPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Independently shifted reference endpoints',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785654000:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { hours: -1 }, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 1, delta: { hours: 2 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedDualEndpointShift = await executeTemporalPlanPlannerOutput(
    dualEndpointShiftPlan,
    { text: '<t:1785643200:t> to <t:1785654000:t>; move the start one hour earlier; move the end two hours later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedDualEndpointShift.status, 'resolved', acceptedDualEndpointShift.validation.warnings.join(' | '));
  assert.equal(acceptedDualEndpointShift.range?.start.epoch, 1785639600);
  assert.equal(acceptedDualEndpointShift.range?.end.epoch, 1785661200);
  const dualEndpointAddPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Independently added reference endpoint shifts',
      startStep: 2,
      endStep: 3,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785654000:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { hours: 1 }, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 1, delta: { hours: 2 }, precision: 'datetime' },
      ],
    }],
  });
  const acceptedDualEndpointAdd = await executeTemporalPlanPlannerOutput(
    dualEndpointAddPlan,
    { text: '<t:1785643200:t> to <t:1785654000:t>; add one hour to the start; add two hours to the end', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(acceptedDualEndpointAdd.status, 'resolved', acceptedDualEndpointAdd.validation.warnings.join(' | '));
  assert.equal(acceptedDualEndpointAdd.range?.start.epoch, 1785646800);
  assert.equal(acceptedDualEndpointAdd.range?.end.epoch, 1785661200);
  for (const text of [
    '<t:1785643200:t> to <t:1785654000:t>; pull the end by one hour',
    '<t:1785643200:t> to <t:1785654000:t>; shorten the end by one hour',
  ]) {
    const acceptedImpliedEndShift = await executeModelReferenceRangeShift(
      text,
      '<t:1785643200:t>',
      '<t:1785654000:t>',
      'end',
      { hours: -1 },
    );
    assert.equal(acceptedImpliedEndShift.status, 'resolved', `${text}: ${acceptedImpliedEndShift.validation.warnings.join(' | ')}`);
    assert.equal(acceptedImpliedEndShift.range?.end.epoch, 1785650400);
  }
}

export async function checkAnchoredClockFormats() {
  const anchoredTwentyFourHourRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Reference-anchored 24-hour range',
      startStep: 2,
      endStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '15:00' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        { op: 'resolve_clock_time', text: '17:00' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const acceptedAnchoredTwentyFourHourRange = await executeTemporalPlanPlannerOutput(
    anchoredTwentyFourHourRangePlan,
    { text: 'on the same date as <t:1785643200:t>, from 15:00 to 17:00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAnchoredTwentyFourHourRange.status,
    'resolved',
    acceptedAnchoredTwentyFourHourRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedAnchoredTwentyFourHourRange.range?.start.epoch, 1785697200);
  assert.equal(acceptedAnchoredTwentyFourHourRange.range?.end.epoch, 1785704400);
  const acceptedAnchoredDottedRange = await executeTemporalPlanPlannerOutput(
    anchoredTwentyFourHourRangePlan,
    { text: 'on the same date as <t:1785643200:t>, from 15.00 to 17.00', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAnchoredDottedRange.status,
    'resolved',
    acceptedAnchoredDottedRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedAnchoredDottedRange.range?.start.epoch, 1785697200);
  assert.equal(acceptedAnchoredDottedRange.range?.end.epoch, 1785704400);
  const anchoredNamedClockRangePlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Reference-anchored named-clock range',
      startStep: 2,
      endStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: 'noon' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        { op: 'resolve_clock_time', text: '5 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const acceptedAnchoredNamedClockRange = await executeTemporalPlanPlannerOutput(
    anchoredNamedClockRangePlan,
    { text: 'on the same date as <t:1785643200:t>, from noon to 5 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(
    acceptedAnchoredNamedClockRange.status,
    'resolved',
    acceptedAnchoredNamedClockRange.validation.warnings.join(' | '),
  );
  assert.equal(acceptedAnchoredNamedClockRange.range?.start.epoch, 1785686400);
  assert.equal(acceptedAnchoredNamedClockRange.range?.end.epoch, 1785704400);
}
