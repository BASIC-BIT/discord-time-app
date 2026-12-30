import assert from 'node:assert/strict';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import { clockChoices, shiftedClockChoices, calendarContext, executeModelReferenceRangeShift, executeModelReferenceShift } from './fixtures';

export async function checkRequiredOperands() {
  const unusedDiscordReferenceBranch = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3 AM or 3 PM?',
    plans: [{
      label: 'Unrelated final date with an unused Discord-reference branch',
      finalStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'shift_datetime', baseStep: 0, delta: { days: 1 }, precision: 'date' },
        { op: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' },
        { op: 'resolve_clock_time', text: '3 am' },
        { op: 'combine_date_time', baseStep: 2, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const rejectedUnusedDiscordReferenceBranch = await executeTemporalPlanPlannerOutput(
    unusedDiscordReferenceBranch,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUnusedDiscordReferenceBranch.status, 'failed');
  assert.equal(rejectedUnusedDiscordReferenceBranch.clarificationAlternatives, undefined);
  assert.match(
    rejectedUnusedDiscordReferenceBranch.validation.warnings.join(' '),
    /final output did not derive from an explicit Discord timestamp reference operand/,
  );

  const unusedReferenceOnIgnoredOperand = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3 AM or 3 PM?',
    plans: [{
      label: 'Unrelated final date with reference attached to an ignored timezone operand',
      finalStep: 4,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_timezone', text: 'UTC', baseStep: 0 },
        { op: 'resolve_calendar_query', query: 'tomorrow', timeZoneStep: 1, precision: 'date' },
        { op: 'resolve_clock_time', text: '3 am' },
        { op: 'combine_date_time', baseStep: 2, timeStep: 3, timeZoneStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const rejectedIgnoredOperandReference = await executeTemporalPlanPlannerOutput(
    unusedReferenceOnIgnoredOperand,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedIgnoredOperandReference.status, 'failed');
  assert.equal(rejectedIgnoredOperandReference.clarificationAlternatives, undefined);
  assert.match(
    rejectedIgnoredOperandReference.validation.warnings.join(' '),
    /final output did not derive from an explicit Discord timestamp reference operand/,
  );

  const wrongDiscordReferenceShift = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Wrong three-day shift for a one-day request',
      finalStep: 2,
      steps: shiftedClockChoices('<t:1785643200:t>', -3),
    }],
  });
  const rejectedWrongDiscordReferenceShift = await executeTemporalPlanPlannerOutput(
    wrongDiscordReferenceShift,
    { text: '<t:1785643200:t> 1 day earlier at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedWrongDiscordReferenceShift.status, 'failed');
  assert.equal(rejectedWrongDiscordReferenceShift.clarificationAlternatives, undefined);
  assert.match(
    rejectedWrongDiscordReferenceShift.validation.warnings.join(' '),
    /shift did not match the requested Discord-reference transformation/,
  );

  const wrongExplicitDiscordReferenceShift = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Wrong explicit-clock shift',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: '2 pm' },
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: -3 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedWrongExplicitShift = await executeTemporalPlanPlannerOutput(
    wrongExplicitDiscordReferenceShift,
    { text: '<t:1785643200:t> 1 day earlier at 2 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedWrongExplicitShift.status, 'failed');
  assert.equal(rejectedWrongExplicitShift.epoch, undefined);
}

export async function checkSignedReferenceShifts() {
  const reference = '<t:1798794000:F>';
  for (const [anchor, suffix, delta, epoch] of [
    [reference, ' + 1 hour', { hours: 1 }, 1798797600],
    ['<t:1798797600:F>', ' + 1 hour', { hours: 1 }, 1798801200],
    [reference, '-30 mins', { minutes: -30 }, 1798792200],
    ['<t:1772951400:t>', ' + 1 day', { days: 1 }, 1773034200],
    ['<t:60:F>', ' - 1 minute', { minutes: -1 }, 0],
    ['<t:253402300739:F>', ' + 1 minute', { minutes: 1 }, 253402300799],
  ] as const) {
    const text = anchor + suffix;
    const result = await executeModelReferenceShift(text, anchor, delta);
    assert.equal(result.status, 'resolved', text);
    assert.equal(result.epoch, epoch, text);
    assert.equal(result.validation.passed, true, text);
  }

  for (const [anchor, suffix, delta] of [
    [reference, ' + 1 hour', { hours: -1 }],
    [reference, ' + 1 hour', { hours: 2 }],
    [reference, ' + 1 hour', { minutes: 1 }],
    [reference, ' + 1 hour', { hours: 0 }],
    [reference, ' + 1 hour and 10 minutes', { hours: 1 }],
    [reference, ' + 1 hour earlier', { hours: -1 }],
    [reference, ' - go forward one hour', { hours: 1 }],
    [reference, ' - about one hour later', { hours: 1 }],
    [reference, ' + 1.5 hours', { hours: 1 }],
    [reference, ' - 30 minutes', { minutes: 30 }],
    ['<t:59:F>', ' - 1 minute', { minutes: -1 }],
    ['<t:253402300740:F>', ' + 1 minute', { minutes: 1 }],
  ] as const) {
    const text = anchor + suffix;
    const result = await executeModelReferenceShift(text, anchor, delta);
    assert.equal(result.status, 'failed', text);
    assert.equal(result.epoch, undefined, text);
  }

  // A dash followed by a relative endpoint denotes a range, never a forward instant.
  for (const text of [`${reference} - 1 hour later`, `  ${reference} - 1 hour later  `]) {
    const instant = await executeModelReferenceShift(text, reference, { hours: 1 });
    assert.equal(instant.status, 'failed', text);
    const range = await executeModelReferenceRangeShift(text, reference, reference, 'end', { hours: 1 });
    assert.equal(range.range?.start.epoch, 1798794000, text);
    assert.equal(range.range?.end.epoch, 1798797600, text);
  }
}

export async function checkShiftValidation() {
  const partiallyParsedCompoundShift = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Only the final component of a compound shift',
      finalStep: 2,
      steps: shiftedClockChoices('<t:1785643200:t>', -3),
    }],
  });
  const rejectedPartialCompoundShift = await executeTemporalPlanPlannerOutput(
    partiallyParsedCompoundShift,
    { text: '<t:1785643200:t> two weeks and three days earlier at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedPartialCompoundShift.status, 'failed');
  assert.equal(rejectedPartialCompoundShift.clarificationAlternatives, undefined);

  const ungroundedConsumedTimeZone = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Correct shift in an unrequested timezone',
      finalStep: 3,
      steps: [
        { op: 'resolve_timezone', text: 'America/Los_Angeles' },
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', timeZoneStep: 0, precision: 'date' },
        clockChoices('2 AM', '2 PM'),
        { op: 'shift_datetime', baseStep: 1, timeStep: 2, timeZoneStep: 0, delta: { days: -1 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedUngroundedTimeZone = await executeTemporalPlanPlannerOutput(
    ungroundedConsumedTimeZone,
    { text: '<t:1785643200:t> 1 day earlier at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUngroundedTimeZone.status, 'failed');
  assert.equal(rejectedUngroundedTimeZone.clarificationAlternatives, undefined);
  assert.match(rejectedUngroundedTimeZone.validation.warnings.join(' '), /timezone step.*not grounded/);

  const cancellingDiscordReferenceShifts = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Offsetting shift chain with different calendar semantics',
      finalStep: 5,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1706504400:t>', precision: 'date' },
        { op: 'shift_datetime', baseStep: 0, delta: { days: 1 }, precision: 'date' },
        { op: 'shift_datetime', baseStep: 1, delta: { months: 1 }, precision: 'date' },
        { op: 'shift_datetime', baseStep: 2, delta: { days: -1 }, precision: 'date' },
        clockChoices('2 AM', '2 PM'),
        { op: 'combine_date_time', baseStep: 3, timeStep: 4, precision: 'datetime' },
      ],
    }],
  });
  const rejectedCancellingShifts = await executeTemporalPlanPlannerOutput(
    cancellingDiscordReferenceShifts,
    { text: '<t:1706504400:t> one month later at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedCancellingShifts.status, 'failed');
  assert.equal(rejectedCancellingShifts.clarificationAlternatives, undefined);
  assert.match(rejectedCancellingShifts.validation.warnings.join(' '), /shift structure did not match/);

  const unmatchedFollowingMonthShift = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Only the first of two shift clauses',
      finalStep: 2,
      steps: shiftedClockChoices('<t:1785643200:t>', -1),
    }],
  });
  const rejectedUnmatchedFollowingMonth = await executeTemporalPlanPlannerOutput(
    unmatchedFollowingMonthShift,
    { text: '<t:1785643200:t> one day earlier, then the following month at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUnmatchedFollowingMonth.status, 'failed');
  assert.equal(rejectedUnmatchedFollowingMonth.clarificationAlternatives, undefined);

  const wrongRangeShiftEndpoint = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Shifted the start instead of the requested end',
      startStep: 1,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { hours: 1 }, precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785650400:t>', precision: 'datetime' },
      ],
    }],
  });
  const rejectedWrongRangeEndpoint = await executeTemporalPlanPlannerOutput(
    wrongRangeShiftEndpoint,
    { text: '<t:1785643200:t> to <t:1785650400:t>, but move the end one hour later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedWrongRangeEndpoint.status, 'failed');
  assert.equal(rejectedWrongRangeEndpoint.range, undefined);
  assert.match(rejectedWrongRangeEndpoint.validation.warnings.join(' '), /end endpoint only/);
}

export async function checkRangeArithmetic() {
  for (const rangeCase of [
    {
      text: '<t:1785643200:t> to <t:1785650400:t>, extend the end by two hours',
      target: 'end' as const,
      delta: { hours: 2 },
    },
    {
      text: '<t:1785643200:t> to <t:1785650400:t>, add three hours to the end',
      target: 'end' as const,
      delta: { hours: 3 },
    },
    {
      text: '<t:1785643200:t> to <t:1785654000:t>; push the end by one hour later',
      target: 'end' as const,
      delta: { hours: 1 },
    },
    {
      text: '<t:1785643200:t> to <t:1785650400:t>, shift the start back two hours',
      target: 'start' as const,
      delta: { hours: -2 },
    },
    {
      text: '<t:1785643200:t> to <t:1785650400:t>, extend the start by two hours',
      target: 'start' as const,
      delta: { hours: -2 },
    },
    {
      text: '<t:1785643200:t> to <t:1785650400:t>, extend the starting point by two hours',
      target: 'start' as const,
      delta: { hours: -2 },
    },
    {
      text: 'from <t:1785643200:t> until one hour after <t:1785643200:t>',
      target: 'end' as const,
      delta: { hours: 1 },
    },
    {
      text: 'from <t:1785643200:t> until four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: '<t:1785643200:t> to four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: '<t:1785643200:t> to one hour after <t:1785643200:t>',
      target: 'end' as const,
      delta: { hours: 1 },
    },
    {
      text: '<t:1785643200:t> to one hour afetr <t:1785643200:t>',
      target: 'end' as const,
      delta: { hours: 1 },
    },
    {
      text: 'starting at <t:1785643200:t> and ending two hours later',
      target: 'end' as const,
      delta: { hours: 2 },
    },
    {
      text: 'starting at <t:1785643200:t> and ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starting at <t:1785643200:t>, ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'start at <t:1785643200:t>; end four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starting at <t:1785643200:t>: ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starting at <t:1785643200:t> \u2014 ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starting at <t:1785643200:t>, then ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starting at <t:1785643200:t> and then ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'beginning at <t:1785643200:t>, ending four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'begin at <t:1785643200:t> and then end four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'starts at <t:1785643200:t>, ends four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: 'begins at <t:1785643200:t> and ends four hours later',
      target: 'end' as const,
      delta: { hours: 4 },
    },
    {
      text: '<t:1785643200:t> through 30 minutes before <t:1785650400:t>',
      target: 'end' as const,
      delta: { minutes: -30 },
    },
    {
      text: '15 minutes before <t:1785643200:t> until <t:1785650400:t>',
      target: 'start' as const,
      delta: { minutes: -15 },
    },
  ]) {
    const rangeReferences = [...rangeCase.text.matchAll(/<t:\d+(?::[tTdDfFR])?>/giu)].map((match) => match[0]);
    const supportedRangeShift = await executeModelReferenceRangeShift(
      rangeCase.text,
      '<t:1785643200:t>',
      rangeReferences[1] ?? '<t:1785643200:t>',
      rangeCase.target,
      rangeCase.delta,
    );
    assert.equal(
      supportedRangeShift.status,
      'resolved',
      `${rangeCase.text}: ${supportedRangeShift.validation.warnings.join(' ')}`,
    );
    assert.notEqual(supportedRangeShift.range, undefined);
  }
}

export async function checkRangeOwnership() {
  const rejectedShrinkingStartExtension = await executeModelReferenceRangeShift(
    '<t:1785643200:t> to <t:1785650400:t>, extend the start by two hours',
    '<t:1785643200:t>',
    '<t:1785650400:t>',
    'start',
    { hours: 2 },
  );
  assert.equal(rejectedShrinkingStartExtension.status, 'failed');
  const rejectedSingularRelationalRange = await executeModelReferenceShift(
    'starting at <t:1785643200:t> and ending two hours later',
    '<t:1785643200:t>',
    { hours: 2 },
  );
  assert.equal(rejectedSingularRelationalRange.status, 'failed');
  const rejectedSingularWordNumberRelationalRange = await executeModelReferenceShift(
    'starting at <t:1785643200:t> and ending four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(rejectedSingularWordNumberRelationalRange.status, 'failed');
  for (const text of [
    'starting at <t:1785643200:t>, ending four hours later',
    'start at <t:1785643200:t>; end four hours later',
    'starting at <t:1785643200:t>: ending four hours later',
    'starting at <t:1785643200:t> \u2014 ending four hours later',
    'starting at <t:1785643200:t>, then ending four hours later',
    'starting at <t:1785643200:t> and then ending four hours later',
    'beginning at <t:1785643200:t>, ending four hours later',
    'begin at <t:1785643200:t> and then end four hours later',
    'starts at <t:1785643200:t>, ends four hours later',
    'begins at <t:1785643200:t> and ends four hours later',
  ]) {
    const rejectedSingularPunctuatedRelationalRange = await executeModelReferenceShift(
      text,
      '<t:1785643200:t>',
      { hours: 4 },
    );
    assert.equal(rejectedSingularPunctuatedRelationalRange.status, 'failed');
  }
  const rejectedSingularDuplicatedReferenceRange = await executeModelReferenceShift(
    'from <t:1785643200:t> until one hour after <t:1785643200:t>',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(rejectedSingularDuplicatedReferenceRange.status, 'failed');
  const rejectedSingularImplicitReferenceRange = await executeModelReferenceShift(
    'from <t:1785643200:t> until four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(rejectedSingularImplicitReferenceRange.status, 'failed');
  const rejectedSingularBareImplicitReferenceRange = await executeModelReferenceShift(
    '<t:1785643200:t> to four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(rejectedSingularBareImplicitReferenceRange.status, 'failed');

  const swappedRangeReferences = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      kind: 'time_range',
      label: 'Swapped source references while shifting the end',
      startStep: 1,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785646800:t>', precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta: { hours: 3 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedSwappedRangeReferences = await executeTemporalPlanPlannerOutput(
    swappedRangeReferences,
    { text: '<t:1785643200:t> to <t:1785646800:t>, move the end three hours later', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedSwappedRangeReferences.status, 'failed');
  assert.equal(rejectedSwappedRangeReferences.range, undefined);
  assert.match(rejectedSwappedRangeReferences.validation.warnings.join(' '), /endpoint order/);

  const unrequestedClockOnShift = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    plans: [{
      label: 'Correct day shift with an unrequested clock',
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'shift_datetime', baseStep: 0, time: { hour: 5, minute: 0 }, delta: { days: -1 }, precision: 'datetime' },
      ],
    }],
  });
  const rejectedUnrequestedClock = await executeTemporalPlanPlannerOutput(
    unrequestedClockOnShift,
    { text: '<t:1785643200:t> 1 day earlier', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUnrequestedClock.status, 'failed');
  assert.equal(rejectedUnrequestedClock.epoch, undefined);
  assert.match(rejectedUnrequestedClock.validation.warnings.join(' '), /clock change.*not requested/);
}

export async function checkRelativeDayShifts() {
  const yesterdayReferenceShift = await executeModelReferenceShift(
    '<t:1785643200:t> yesterday',
    '<t:1785643200:t>',
    { days: -1 },
  );
  assert.equal(yesterdayReferenceShift.status, 'resolved');
  const tomorrowReferenceShift = await executeModelReferenceShift(
    '<t:1785643200:t> tomorrow',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(tomorrowReferenceShift.status, 'resolved');
  const wordNumberReferenceShift = await executeModelReferenceShift(
    '<t:1785643200:t> four hours later',
    '<t:1785643200:t>',
    { hours: 4 },
  );
  assert.equal(wordNumberReferenceShift.status, 'resolved');
  const underShiftedCompoundRelativeDay = await executeModelReferenceShift(
    '<t:1785643200:t> tomorrow, then one day later',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(underShiftedCompoundRelativeDay.status, 'failed');
  const compoundRelativeDay = await executeModelReferenceShift(
    '<t:1785643200:t> tomorrow, then one day later',
    '<t:1785643200:t>',
    { days: 2 },
  );
  assert.equal(compoundRelativeDay.status, 'resolved');
  const compoundRelativeDayAndHour = await executeModelReferenceShift(
    '<t:1785643200:t> tomorrow, then one hour later',
    '<t:1785643200:t>',
    { days: 1, hours: 1 },
  );
  assert.equal(compoundRelativeDayAndHour.status, 'resolved');
  const mixedUnitRelativeDay = await executeModelReferenceShift(
    '<t:1785643200:t> tomorrow, then one month later',
    '<t:1785643200:t>',
    { days: 1, months: 1 },
  );
  assert.equal(mixedUnitRelativeDay.status, 'failed');
  const collapsedRepeatedMonthShift = await executeModelReferenceShift(
    '<t:1706688000:t> one month later, then one month later',
    '<t:1706688000:t>',
    { months: 2 },
  );
  assert.equal(collapsedRepeatedMonthShift.status, 'failed');
  const unsupportedLastMonthShift = await executeModelReferenceShift(
    '<t:1706688000:t> last month',
    '<t:1706688000:t>',
    { months: -1 },
  );
  assert.equal(unsupportedLastMonthShift.status, 'failed');
  const unsupportedLastCalendarMonthShift = await executeModelReferenceShift(
    '<t:1706688000:t> last calendar month',
    '<t:1706688000:t>',
    { months: -1 },
  );
  assert.equal(unsupportedLastCalendarMonthShift.status, 'failed');
  const unsupportedWordAmountAgoShift = await executeModelReferenceShift(
    '<t:1785643200:t> four days ago at 2 pm',
    '<t:1785643200:t>',
    {},
  );
  assert.equal(unsupportedWordAmountAgoShift.status, 'failed');
}

export async function checkCompoundShiftLanguage() {
  const unsupportedFractionalShift = await executeModelReferenceShift(
    '<t:1785643200:t> half an hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(unsupportedFractionalShift.status, 'failed');
  const unsupportedSupersededShift = await executeModelReferenceShift(
    '<t:1785643200:t> was one day later; actually make it two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(unsupportedSupersededShift.status, 'failed');
  const unsupportedMakeThatShift = await executeModelReferenceShift(
    '<t:1785643200:t> was one day later; make that two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(unsupportedMakeThatShift.status, 'failed');
  const unsupportedNoCorrectionShift = await executeModelReferenceShift(
    '<t:1785643200:t> one day later—no, two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(unsupportedNoCorrectionShift.status, 'failed');
  const unsupportedSorryCorrectionShift = await executeModelReferenceShift(
    '<t:1785643200:t> one day later—sorry, two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(unsupportedSorryCorrectionShift.status, 'failed');
  const supportedExplicitAdditiveShift = await executeModelReferenceShift(
    '<t:1785643200:t> one day later, then two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(supportedExplicitAdditiveShift.status, 'resolved');
  const supportedForwardBeforeAmountShift = await executeModelReferenceShift(
    '<t:1785643200:t>, go forward one day',
    '<t:1785643200:t>',
    { days: 1 },
  );
  assert.equal(supportedForwardBeforeAmountShift.status, 'resolved');
  const unsupportedCorrectionAfterAdditiveShift = await executeModelReferenceShift(
    '<t:1785643200:t> one day later, then no, two days later',
    '<t:1785643200:t>',
    { days: 3 },
  );
  assert.equal(unsupportedCorrectionAfterAdditiveShift.status, 'failed');
  const unsupportedRoundingTransform = await executeModelReferenceShift(
    '<t:1785644100:t> rounded to the nearest hour',
    '<t:1785644100:t>',
    {},
  );
  assert.equal(unsupportedRoundingTransform.status, 'failed');
}
