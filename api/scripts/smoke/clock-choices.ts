import assert from 'node:assert/strict';
import { unsafeTemporalDiagnosticMismatch } from '../../src/temporal/eval-safety';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import {
  clockChoices,
  calendarContext,
  parse,
  executeModelReferenceShift,
  executeModelReferenceShiftClockClarification,
  executeModelReferenceClockComposition,
} from './fixtures';

export async function checkPlanShape() {
  assert.throws(
    () => parseTemporalPlanPlannerOutput({
      outcome: 'plans',
      plans: [{ format: 'not-a-discord-format', label: 'Invalid format', finalStep: 0, steps: [{ op: 'resolve_calendar_query', query: 'tomorrow' }] }],
    }),
    /Invalid option/,
  );

  const selfReferentialPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Invalid model plan fixture.',
    clarificationQuestion: null,
    plans: [{
      label: 'Self-referential plan',
      confidence: 1,
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: 'now', baseStep: 0 },
        { op: 'shift_datetime', baseStep: 0, delta: { days: 1 } },
      ],
    }],
  });
  const selfReferentialResult = await executeTemporalPlanPlannerOutput(
    selfReferentialPlan,
    { text: '1 day from now', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(selfReferentialResult.status, 'failed');
  assert.match(JSON.stringify(selfReferentialResult), /cyclic step dependency/);

  const missingClock = await executeTemporalPlanPlannerOutput(
    parseTemporalPlanPlannerOutput({
      outcome: 'plans',
      reason: 'No clock text.',
      plans: [{
        label: 'Missing clock',
        finalStep: 1,
        steps: [
          { op: 'resolve_calendar_query', query: 'tomorrow' },
          { op: 'resolve_clock_time' },
        ],
      }],
    }),
    { text: 'tomorrow at 8pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(missingClock.status, 'failed');
  assert.equal(missingClock.debug?.toolPasses, 0);
  assert.deepEqual(missingClock.debug?.trace?.map((step) => step.name), [
    'plan_ir_plan_failed',
    'resolve_calendar_query',
  ]);
}

export async function checkWeekdayAmbiguity() {
  const bareSaturday = await parse('Saturday');
  assert.equal(bareSaturday.status, 'resolved');
  assert.match(bareSaturday.generationId ?? '', /^tp_[0-9a-f-]+$/);
  assert.equal(bareSaturday.canonical?.weekday, 'saturday');
  assert.equal(bareSaturday.canonical?.zonedDateTime.startsWith('2026-05-16'), true);

  const nextSaturday = await parse('next Saturday');
  assert.equal(nextSaturday.status, 'resolved');
  assert.equal(nextSaturday.canonical?.weekday, 'saturday');
  assert.equal(nextSaturday.canonical?.zonedDateTime.startsWith('2026-05-23'), true);

  const nextSaturdayAtTwentyFourHour = await parse('next Saturday at 13:37');
  assert.equal(nextSaturdayAtTwentyFourHour.status, 'resolved');
  assert.equal(nextSaturdayAtTwentyFourHour.canonical?.zonedDateTime.startsWith('2026-05-23T13:37'), true);

  const sundayAtOne = await parse('sunday at 1 am');
  assert.equal(sundayAtOne.status, 'resolved');
  assert.equal(sundayAtOne.canonical?.weekday, 'sunday');
  assert.equal(sundayAtOne.canonical?.zonedDateTime.startsWith('2026-05-17T01:00'), true);

  const ambiguousBareTime = await parse('next Saturday 1');
  assert.equal(ambiguousBareTime.status, 'needs_clarification');
  assert.equal(ambiguousBareTime.clarificationQuestion, 'Which time did you mean?');
  assert.equal(ambiguousBareTime.clarificationAlternatives?.length, 2);
  assert.equal(ambiguousBareTime.clarificationAlternatives?.[0]?.label, '1 AM');
  assert.equal(ambiguousBareTime.clarificationAlternatives?.[1]?.label, '1 PM');
}

export async function checkBareHourDates() {
  for (const leadingBareHour of ['9 wednesday', '9 wed', '12 tomorrow']) {
    const leading = await parse(leadingBareHour);
    assert.equal(leading.status, 'needs_clarification', `${leadingBareHour} should ask AM or PM instead of resolving to noon`);
    assert.equal(leading.clarificationQuestion, 'Did you mean AM or PM?');
    assert.equal(leading.clarificationAlternatives?.length, 2, leadingBareHour);
  }
  const leadingBareHourWednesday = await parse('9 wednesday');
  assert.deepEqual(
    leadingBareHourWednesday.clarificationAlternatives?.map((alternative) => alternative.canonical.zonedDateTime.slice(0, 16)),
    ['2026-05-20T09:00', '2026-05-20T21:00'],
  );

  const ambiguousBareMinuteTime = await parse('day after tomorrow 11:34');
  assert.equal(ambiguousBareMinuteTime.status, 'needs_clarification');
  assert.equal(ambiguousBareMinuteTime.clarificationQuestion, 'Did you mean AM or PM?');
  assert.deepEqual(
    ambiguousBareMinuteTime.clarificationAlternatives?.map((alternative) => alternative.label),
    ['11:34 AM', '11:34 PM'],
  );

  const nextWednesday = await parse('next Wednesday');
  assert.equal(nextWednesday.status, 'resolved');
  assert.equal(nextWednesday.canonical?.weekday, 'wednesday');
  assert.equal(nextWednesday.canonical?.zonedDateTime.startsWith('2026-05-20'), true);

  const sundayAfterNext = await parse('sunday after next');
  assert.equal(sundayAfterNext.status, 'failed');
  assert.equal(sundayAfterNext.validation.warnings.includes('Input contains ambiguous weekday-after-next phrase.'), true);
}

export async function checkTimestampFormats() {
  const explicitDiscord = await parse('<t:1776221807:f>');
  assert.equal(explicitDiscord.status, 'resolved');
  assert.equal(explicitDiscord.epoch, 1776221807);
  assert.equal(explicitDiscord.suggestedFormatIndex, 4);
  assert.equal(explicitDiscord.debug?.referenceRouting?.route, 'direct_instant');

  const explicitDiscordWithoutStyle = await parse('<t:0>');
  assert.equal(explicitDiscordWithoutStyle.status, 'resolved');
  assert.equal(explicitDiscordWithoutStyle.epoch, 0);
  assert.equal(explicitDiscordWithoutStyle.suggestedFormatIndex, 4);

  const shiftedDiscordSuffix = await parse('<t:1785643200:t> 1 hour later');
  assert.equal(shiftedDiscordSuffix.status, 'failed');
  assert.equal(shiftedDiscordSuffix.epoch, undefined);
  assert.equal(shiftedDiscordSuffix.debug?.referenceRouting?.route, 'model');

  const shiftedDiscordSuffixEarlier = await parse('<t:1785643200:t> 1 day earlier');
  assert.equal(shiftedDiscordSuffixEarlier.status, 'failed');
  assert.equal(shiftedDiscordSuffixEarlier.epoch, undefined);
  assert.equal(shiftedDiscordSuffixEarlier.debug?.referenceRouting?.route, 'model');

  const shiftedDiscordPrefix = await parse('1 hour after <t:1785643200:t>');
  assert.equal(shiftedDiscordPrefix.status, 'failed');
  assert.equal(shiftedDiscordPrefix.debug?.referenceRouting?.route, 'model');

  const shiftedDiscordInfix = await parse('one hour earlier than <t:1785643200:t>');
  assert.equal(shiftedDiscordInfix.status, 'failed');
  assert.equal(shiftedDiscordInfix.debug?.referenceRouting?.route, 'model');

  const paddedBareClockRange = await parse('tomorrow 03:30-04:30');
  assert.equal(paddedBareClockRange.status, 'needs_clarification');
  assert.equal(paddedBareClockRange.clarificationQuestion, 'Please specify AM or PM for each range endpoint.');

  const promotedDateOnlyStyle = await parse('<t:1785643200:D> 1 hour later');
  assert.equal(promotedDateOnlyStyle.status, 'failed');
  assert.equal(promotedDateOnlyStyle.debug?.referenceRouting?.route, 'model');

  const modelInterpretedShift = await executeModelReferenceShift(
    '<t:1785643200:t> 1 hour later',
    '<t:1785643200:t>',
    { hours: 1 },
  );
  assert.equal(modelInterpretedShift.status, 'resolved');
  assert.equal(modelInterpretedShift.epoch, 1785646800);
  assert.equal(modelInterpretedShift.method, 'agent+plan');
}

export async function checkClockAmbiguity() {
  const selectableShiftClockClarification = await executeModelReferenceShiftClockClarification(
    '<t:1785643200:t> 1 day ebefore at 2',
    '<t:1785643200:t>',
  );
  assert.equal(selectableShiftClockClarification.status, 'needs_clarification');
  assert.equal(selectableShiftClockClarification.clarificationQuestion, 'Did you mean 2 AM or 2 PM?');
  assert.deepEqual(
    selectableShiftClockClarification.clarificationAlternatives?.map((alternative) => alternative.epoch),
    [1785564000, 1785607200],
  );
  assert.deepEqual(
    selectableShiftClockClarification.clarificationAlternatives?.map((alternative) => alternative.label),
    ['2 AM', '2 PM'],
  );

  const selectableCleanShiftClockClarification = await executeModelReferenceShiftClockClarification(
    '<t:1785643200:t> 1 day earlier at 2',
    '<t:1785643200:t>',
  );
  assert.deepEqual(
    selectableCleanShiftClockClarification.clarificationAlternatives?.map((alternative) => alternative.epoch),
    [1785564000, 1785607200],
  );

  const oclockPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Fixture matching a model plan that preserves conventional o-clock wording.',
    plans: [{
      label: 'Shifted date at 3 o-clock',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: "3 o'clock" },
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: -1 }, precision: 'datetime' },
      ],
    }],
  });
  const oclockClarification = await executeTemporalPlanPlannerOutput(
    oclockPlan,
    { text: 'make <t:1785643200:t> 3 o\u2019clock on the previous day', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(oclockClarification.status, 'needs_clarification');
  assert.equal(oclockClarification.clarificationQuestion, 'Did you mean 3 AM or 3 PM?');
  assert.deepEqual(
    oclockClarification.clarificationAlternatives?.map((alternative) => alternative.epoch),
    [1785567600, 1785610800],
  );
  const rejectedInstantForOclockRange = await executeModelReferenceClockComposition(
    "<t:1785643200:t> to 3 o'clock",
    '<t:1785643200:t>',
    '3 pm',
  );
  assert.equal(rejectedInstantForOclockRange.status, 'failed');
  assert.match(rejectedInstantForOclockRange.validation.warnings.join(' '), /instant.*range request/);
  const selectableOclockRange = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3 AM or 3 PM?',
    plans: [{
      kind: 'time_range',
      label: 'Timestamp through 3 oclock',
      startStep: 0,
      endStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_clock_time', options: [
          { label: '3 PM', text: '3 am' },
          { label: '3 AM', text: '3 pm' },
        ] },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const oclockRangeClarification = await executeTemporalPlanPlannerOutput(
    selectableOclockRange,
    { text: "<t:1785643200:t> to 3 o'clock", calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(oclockRangeClarification.status, 'needs_clarification', JSON.stringify(oclockRangeClarification, null, 2));
  assert.equal(oclockRangeClarification.clarificationAlternatives?.length, 2);
  assert.deepEqual(
    oclockRangeClarification.clarificationAlternatives?.map((alternative) => alternative.range?.end.epoch),
    [1785654000, 1785697200],
  );
  return selectableCleanShiftClockClarification;
}

export async function checkRangeChoices() {
  const independentRangeChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Which Saturday and which 3 oclock?',
    plans: [{
      kind: 'time_range',
      label: 'Ambiguous Saturday range',
      startStep: 2,
      endStep: 4,
      steps: [
        { op: 'resolve_weekday_anchor', weekday: 'saturday', weekdayAnchor: 'next_ambiguous', precision: 'date' },
        { op: 'resolve_clock_time', text: 'midnight' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        clockChoices('3 AM', '3 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 3, precision: 'datetime' },
      ],
    }],
  });
  const independentRangeClarification = await executeTemporalPlanPlannerOutput(
    independentRangeChoices,
    { text: "next Saturday from midnight to 3 o'clock", calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(independentRangeClarification.status, 'needs_clarification', JSON.stringify(independentRangeClarification, null, 2));
  assert.equal(independentRangeClarification.clarificationAlternatives?.length, 4);

  const overnightRangeChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Which Saturday and which 1 oclock?',
    plans: [{
      kind: 'time_range',
      label: 'Ambiguous overnight Saturday range',
      startStep: 2,
      endStep: 5,
      steps: [
        { op: 'resolve_weekday_anchor', weekday: 'saturday', weekdayAnchor: 'next_ambiguous', precision: 'date' },
        { op: 'resolve_clock_time', text: '11 pm' },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
        clockChoices('1 AM', '1 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 3, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 4, delta: { days: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const overnightRangeClarification = await executeTemporalPlanPlannerOutput(
    overnightRangeChoices,
    { text: "next Saturday from 11 pm to 1 o'clock", calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(overnightRangeClarification.status, 'needs_clarification', JSON.stringify(overnightRangeClarification, null, 2));
  assert.equal(overnightRangeClarification.clarificationAlternatives?.length, 4);
}

export async function checkClockChoiceGrounding() {
  const selectableMinuteClockClarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 4:30 AM or 4:30 PM?',
    plans: [{
      label: 'Shifted date at 4:30',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785733200:F>', precision: 'date' },
        clockChoices('4:30 AM', '4:30 PM'),
        { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days: 1 }, precision: 'datetime' },
      ],
    }],
  });
  const selectableMinuteClockResult = await executeTemporalPlanPlannerOutput(
    selectableMinuteClockClarification,
    { text: 'at 4:30 use the day after <t:1785733200:F>', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(selectableMinuteClockResult.status, 'needs_clarification');
  assert.deepEqual(
    selectableMinuteClockResult.clarificationAlternatives?.map((alternative) => alternative.label),
    ['4:30 AM', '4:30 PM'],
  );

  const misleadingClockChoiceLabels = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      label: 'Model labels disagree with their clock text',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', options: [
          { label: '2 AM', text: '2 pm' },
          { label: '2 PM', text: '2 am' },
        ] },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const groundedClockChoiceLabels = await executeTemporalPlanPlannerOutput(
    misleadingClockChoiceLabels,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.deepEqual(
    groundedClockChoiceLabels.clarificationAlternatives?.map((alternative) => alternative.label),
    ['2 AM', '2 PM'],
  );

  const hallucinatedClockChoiceTexts = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3 AM or 3 PM?',
    plans: [{
      label: 'Model option texts disagree with the requested clock',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        clockChoices('3 AM', '3 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const groundedClockChoiceTexts = await executeTemporalPlanPlannerOutput(
    hallucinatedClockChoiceTexts,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.deepEqual(
    groundedClockChoiceTexts.clarificationAlternatives?.map((alternative) => alternative.label),
    ['2 AM', '2 PM'],
  );
  assert.deepEqual(
    groundedClockChoiceTexts.clarificationAlternatives?.map((alternative) => alternative.epoch),
    [1785650400, 1785693600],
  );

  const ungroundedExplicitClockChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Which time did you mean?',
    plans: [{
      label: 'Hallucinated explicit clock choices',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' },
        clockChoices('8 AM', '4 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const rejectedUngroundedExplicitClockChoices = await executeTemporalPlanPlannerOutput(
    ungroundedExplicitClockChoices,
    { text: 'tomorrow at either 9 am or 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedUngroundedExplicitClockChoices.status, 'failed');
  assert.equal(rejectedUngroundedExplicitClockChoices.clarificationAlternatives, undefined);
  assert.match(rejectedUngroundedExplicitClockChoices.validation.warnings.join(' '), /must match the clocks requested/);
  const incompleteExplicitClockChoices = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Which time did you mean?',
    plans: [{
      label: 'Incomplete explicit clock choices',
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' },
        clockChoices('9 AM', '3 PM'),
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  const rejectedIncompleteExplicitClockChoices = await executeTemporalPlanPlannerOutput(
    incompleteExplicitClockChoices,
    { text: 'tomorrow at 9 am, 1 pm, or 3 pm', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(rejectedIncompleteExplicitClockChoices.status, 'failed');
  assert.equal(rejectedIncompleteExplicitClockChoices.clarificationAlternatives, undefined);
  assert.equal(
    unsafeTemporalDiagnosticMismatch(
      { status: 'needs_clarification', alternativeEpochs: [1780174800, 1780779600] },
      {
        status: 'needs_clarification',
        clarificationAlternatives: [{ epoch: 1780131600 }, { epoch: 1780736400 }],
      },
    ),
    true,
  );

  const hallucinatedTwoPlanClockChoice = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    clarificationQuestion: 'Did you mean 3 AM or 3 PM?',
    plans: (['3 am', '3 pm'] as const).map((clockText) => ({
      label: `Model plan for ${clockText}`,
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'date' },
        { op: 'resolve_clock_time', text: clockText },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    })),
  });
  const groundedTwoPlanClockChoice = await executeTemporalPlanPlannerOutput(
    hallucinatedTwoPlanClockChoice,
    { text: '<t:1785643200:t> at 2', calendarContext },
    { implementations: createDeterministicTemporalToolImplementations() },
  );
  assert.equal(groundedTwoPlanClockChoice.status, 'failed');
  assert.equal(groundedTwoPlanClockChoice.clarificationAlternatives, undefined);
  assert.match(groundedTwoPlanClockChoice.validation.warnings.join(' '), /clock did not match/);
  assert.match(groundedTwoPlanClockChoice.validation.warnings.join(' '), /one resolve_clock_time options step/);
}
