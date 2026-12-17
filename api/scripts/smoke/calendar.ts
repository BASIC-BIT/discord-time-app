import assert from 'node:assert/strict';
import { parseTemporalExpression } from '../../src/temporal';
import { collectTemporalAgentContext, parseExpression } from '../../src/temporal/deterministic';
import { resolveTimeZone, hasContextualTimeZoneAbbreviation, applyTimeZoneChoice } from '../../src/temporal/timezones';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import { parse, timeZone, referenceInstant, calendarContext } from './fixtures';

export async function checkCalendarParsing() {
  const explicitIsoInstant = await parse('2026-05-17T10:00:00Z');
  assert.equal(explicitIsoInstant.status, 'resolved');
  assert.equal(explicitIsoInstant.canonical?.isoInstant, '2026-05-17T10:00:00Z');

  const tomorrowAtFive = await parse('tomorrow at 5pm');
  assert.equal(tomorrowAtFive.status, 'resolved');
  assert.equal(tomorrowAtFive.canonical?.zonedDateTime.startsWith('2026-05-16T17:00'), true);

  const tuesdayCompactPm = await parse('tuesday 5p');
  assert.equal(tuesdayCompactPm.status, 'resolved');
  assert.equal(tuesdayCompactPm.suggestedFormatIndex, 5);
  assert.equal(tuesdayCompactPm.canonical?.zonedDateTime.startsWith('2026-05-19T17:00'), true);

  const weekdayDateTimeFormat = await parse('4:30 Tuesday');
  assert.equal(weekdayDateTimeFormat.status, 'needs_clarification');
  assert.deepEqual(
    weekdayDateTimeFormat.clarificationAlternatives?.map((alternative) => alternative.label),
    ['4:30 AM', '4:30 PM'],
  );

  const eventWithMultipleTimes = await parseTemporalExpression({
    text: 'Club night: Friday May 29, doors 8pm, main set 10:30pm',
    timeZone,
    referenceInstant: '2026-05-24T12:00:00Z',
  });
  assert.equal(eventWithMultipleTimes.status, 'needs_clarification');
  assert.deepEqual(
    [...(eventWithMultipleTimes.clarificationAlternatives ?? [])].map((alternative) => alternative.epoch).sort((a, b) => a - b),
    [1780099200, 1780108200],
  );

  const relativeFormat = await parse('in 3 days');
  assert.equal(relativeFormat.status, 'resolved');
  assert.equal(relativeFormat.suggestedFormatIndex, 6);

  const relativeFromNowFormat = await parse('60 days from now');
  assert.equal(relativeFromNowFormat.status, 'resolved');
  assert.equal(relativeFromNowFormat.suggestedFormatIndex, 6);

  const bareTwentyFourHour = await parse('19');
  assert.equal(bareTwentyFourHour.status, 'resolved');
  assert.equal(bareTwentyFourHour.epoch, 1778886000);

  const negativeEpoch = await parse('-1');
  assert.equal(negativeEpoch.status, 'failed');

  const bareTwentyFourHourRollover = await parseTemporalExpression({
    text: '19',
    timeZone,
    referenceInstant: '2026-05-16T01:00:00Z',
  });
  assert.equal(bareTwentyFourHourRollover.status, 'resolved');
  assert.equal(bareTwentyFourHourRollover.epoch, 1778972400);
}

export async function checkCalendarAnchors() {
  const firstSundayNextMonth = await parse('first sunday of next month at 1pm');
  assert.equal(firstSundayNextMonth.status, 'resolved');
  assert.equal(firstSundayNextMonth.method, 'deterministic');
  assert.equal(firstSundayNextMonth.canonical?.zonedDateTime.startsWith('2026-06-07T13:00'), true);

  const dayAfterFirstSunday = await parse('the day after the first sunday of next month at one hour past noon and 10 minutes');
  assert.equal(dayAfterFirstSunday.status, 'resolved');
  assert.equal(dayAfterFirstSunday.method, 'deterministic');
  assert.equal(dayAfterFirstSunday.canonical?.zonedDateTime.startsWith('2026-06-08T13:10'), true);

  const dateOnlyNoon = await parseTemporalExpression({
    text: 'tomorrow',
    timeZone,
    referenceInstant: '2026-05-15T16:34:56Z',
  });
  assert.equal(dateOnlyNoon.status, 'resolved');
  assert.equal(dateOnlyNoon.canonical?.zonedDateTime.startsWith('2026-05-16T12:00:00'), true);

  for (const text of ['Dinner: Friday 8pm', 'Dinner Friday 8pm']) {
    const labelled = await parseTemporalExpression({ text, timeZone, referenceInstant: '2026-05-24T12:00:00Z' });
    assert.equal(labelled.status, 'resolved', text);
    assert.equal(labelled.method, 'deterministic', text);
    assert.equal(labelled.canonical?.zonedDateTime.startsWith('2026-05-29T20:00'), true, text);
  }

  const ambiguousTimeZone = await parseTemporalExpression({ text: 'tomorrow at 5pm CST', timeZone, referenceInstant, openaiApiKey: 'sk-test', features: { deterministicPreflight: true, planIr: true } });
  assert.equal(ambiguousTimeZone.status, 'needs_clarification');
  assert.equal(ambiguousTimeZone.debug?.modelCalls, undefined);
  assert.equal(ambiguousTimeZone.clarificationAlternatives?.length ?? 0, 0);
  assert.equal(ambiguousTimeZone.debug?.ambiguousTimeZone, true);
  assert.equal(ambiguousTimeZone.clarificationQuestion, 'Which timezone did you mean by CST?');
}

export async function checkExplicitRanges() {
  const explicitDatedRange = await parseTemporalExpression({
    text: 'June 10 2026 3pm-5pm America/Los_Angeles',
    timeZone,
    referenceInstant: '2026-06-08T06:50:00Z',
  });
  assert.equal(explicitDatedRange.status, 'resolved');
  assert.equal(explicitDatedRange.kind, 'time_range');
  assert.equal(explicitDatedRange.method, 'deterministic');
  assert.equal(explicitDatedRange.range?.start.epoch, 1781128800);
  assert.equal(explicitDatedRange.range?.end.epoch, 1781136000);

  for (const text of ['from 3pm to 5pm', 'between 3pm and 5pm', 'tomorrow from 3pm to 5pm', 'Friday 8pm-10:30pm', 'May 29, 2026 8pm-10:30pm']) {
    const result = await parseTemporalExpression({ text, timeZone, referenceInstant: '2026-05-24T12:00:00Z' });
    assert.equal(result.status, 'resolved', text);
    assert.equal(result.kind, 'time_range', text);
    assert.ok(result.range!.end.epoch > result.range!.start.epoch, text);
  }
  for (const text of ['Tuesday through Thursday 3pm-5pm', 'Tuesday through Thursday', 'tomorrow at 5pm, confirmed Nov 1', '3pm and 5pm']) {
    const result = await parseTemporalExpression({ text, timeZone, referenceInstant: '2026-05-24T12:00:00Z' });
    assert.notEqual(result.status, 'resolved', `Partial text must not finalize: ${text}`);
  }

  const explicitDatedRangeWithConfiguredOpenAi = await parseTemporalExpression({
    text: 'June 10 2026 3pm-5pm America/Los_Angeles',
    timeZone,
    referenceInstant: '2026-06-08T06:50:00Z',
    openaiApiKey: 'sk-test',
    features: { deterministicPreflight: true },
  });
  assert.equal(explicitDatedRangeWithConfiguredOpenAi.status, 'resolved');
  assert.equal(explicitDatedRangeWithConfiguredOpenAi.kind, 'time_range');
  assert.equal(explicitDatedRangeWithConfiguredOpenAi.method, 'deterministic');
  assert.equal(explicitDatedRangeWithConfiguredOpenAi.debug?.finalValidation, undefined);
}

export async function checkBareRanges() {
  const explicitDiscordTimestampRange = await parseTemporalExpression({
    text: '<t:1781038800:f> - <t:1781046000:t>',
    timeZone,
    referenceInstant,
  });
  assert.equal(explicitDiscordTimestampRange.status, 'resolved');
  assert.equal(explicitDiscordTimestampRange.kind, 'time_range');
  assert.equal(explicitDiscordTimestampRange.method, 'deterministic');
  assert.equal(explicitDiscordTimestampRange.range?.start.epoch, 1781038800);
  assert.equal(explicitDiscordTimestampRange.range?.start.suggestedFormatIndex, 4);
  assert.equal(explicitDiscordTimestampRange.range?.end.epoch, 1781046000);
  assert.equal(explicitDiscordTimestampRange.range?.end.suggestedFormatIndex, 2);
  assert.equal(explicitDiscordTimestampRange.range?.discord, '<t:1781038800:f> - <t:1781046000:t>');

  const bareTimeRange = await parseTemporalExpression({
    text: '5pm-7pm',
    timeZone,
    referenceInstant,
  });
  assert.equal(bareTimeRange.status, 'resolved');
  assert.equal(bareTimeRange.kind, 'time_range');
  assert.equal(bareTimeRange.method, 'deterministic');
  assert.equal(bareTimeRange.range?.start.canonical.zonedDateTime.startsWith('2026-05-15T17:00'), true);
  assert.equal(bareTimeRange.range?.end.canonical.zonedDateTime.startsWith('2026-05-15T19:00'), true);

  const bareTimeRangeWithConfiguredOpenAi = await parseTemporalExpression({
    text: '5pm-7pm',
    timeZone,
    referenceInstant,
    openaiApiKey: 'sk-test',
    features: { deterministicPreflight: true },
  });
  assert.equal(bareTimeRangeWithConfiguredOpenAi.status, 'resolved');
  assert.equal(bareTimeRangeWithConfiguredOpenAi.kind, 'time_range');
  assert.equal(bareTimeRangeWithConfiguredOpenAi.method, 'deterministic');
  assert.equal(bareTimeRangeWithConfiguredOpenAi.debug?.finalValidation, undefined);
}

export async function checkCalendarTools() {
  const deterministicEaster = await parse('easter');
  assert.equal(deterministicEaster.status, 'failed');
  assert.match(deterministicEaster.generationId ?? '', /^tp_[0-9a-f-]+$/);

  const tools = createDeterministicTemporalToolImplementations();
  const bareAnchor = await tools.resolveCalendarQuery({ query: '<t:1785643200:t>', calendarContext });
  const ignoredResidueValidation = await tools.validateCandidate({
    originalText: 'Use <t:1785643200:t> adjusted for the launch delay',
    candidate: bareAnchor.candidates[0]!,
    calendarContext,
  });
  assert.equal(ignoredResidueValidation.passed, false);
  assert.equal(
    ignoredResidueValidation.errors.some((error) => error.includes('bare Discord timestamp anchor')),
    true,
  );
  const agentContext = collectTemporalAgentContext({ text: 'easter 2026 noon', calendarContext });
  assert.equal(agentContext.reference.localDate, '2026-05-15');
  assert.equal(agentContext.holidays[0]?.name, 'Easter Sunday');
  assert.equal(agentContext.holidays[0]?.isoDate, '2026-04-05');

  const easter = await tools.resolveHoliday({ holidayName: 'easter', calendarContext });
  assert.equal(easter.candidates[0]?.zonedDateTime.startsWith('2027-03-28T12:00'), true);

  const easterMidnight = await tools.resolveHoliday({ holidayName: 'easter', time: { hour: 0, minute: 0 }, calendarContext });
  assert.equal(easterMidnight.candidates[0]?.zonedDateTime.startsWith('2027-03-28T00:00'), true);

  const easter2026 = await tools.resolveHoliday({ holidayName: 'easter', year: 2026, calendarContext });
  assert.equal(easter2026.candidates[0]?.zonedDateTime.startsWith('2026-04-05T12:00'), true);

  const easterIndianapolis = await tools.resolveHoliday({
    holidayName: 'easter',
    year: 2056,
    calendarContext: { ...calendarContext, timeZone: 'America/Indianapolis' },
  });
  assert.equal(easterIndianapolis.candidates[0]?.zonedDateTime.startsWith('2056-04-02T12:00'), true);

  const noUsFallbackHoliday = await tools.resolveHoliday({
    holidayName: 'thanksgiving',
    calendarContext: { ...calendarContext, timeZone: 'Europe/Paris' },
  });
  assert.equal(noUsFallbackHoliday.candidates.length, 0);

  const parsedCompound = await parse('day after a week from tomorrow at 133t time');
  assert.equal(parsedCompound.status, 'failed');

  const parsedCompoundTool = await tools.parseExpression({ text: 'day after a week from tomorrow at 133t time', calendarContext });
  assert.equal(parsedCompoundTool.candidates.length, 0);

  const clock = await tools.resolveClockTime({ text: '13:37', calendarContext });
  assert.equal(clock.candidates[0]?.hour, 13);
  assert.equal(clock.candidates[0]?.minute, 37);

  const meridiemClock = await tools.resolveClockTime({ text: '4:30 pm', calendarContext });
  assert.deepEqual(
    meridiemClock.candidates.map(({ hour, minute }) => ({ hour, minute })),
    [{ hour: 16, minute: 30 }],
  );

  const compactClock = await tools.resolveClockTime({ text: '5p', calendarContext });
  assert.equal(compactClock.candidates[0]?.hour, 17);
  assert.equal(compactClock.candidates[0]?.minute, 0);

  const shifted = await tools.shiftDateTime({ base: { isoInstant: referenceInstant }, delta: { weeks: 1, days: 2 }, calendarContext });
  const combined = await tools.setClockTime({
    base: { zonedDateTime: shifted.zonedDateTime },
    time: { hour: 13, minute: 37 },
    calendarContext,
  });
  assert.equal(combined.zonedDateTime.startsWith('2026-05-24T13:37'), true);
  const shiftedWithTime = await tools.shiftDateTime({
    base: { isoInstant: referenceInstant },
    delta: { weeks: 1, days: 2 },
    time: { hour: 13, minute: 37 },
    calendarContext,
  });
  assert.equal(shiftedWithTime.zonedDateTime.startsWith('2026-05-24T13:37'), true);

  const nextSaturdayAnchor = await tools.resolveCalendarQuery({ query: 'next saturday', calendarContext });
  const dayAfterNextSaturday = await tools.shiftDateTime({
    base: { zonedDateTime: nextSaturdayAnchor.candidates[0]!.zonedDateTime },
    delta: { days: 1 },
    time: { hour: 13, minute: 37 },
    calendarContext,
  });
  const shiftedWeekdayValidation = await tools.validateCandidate({
    originalText: 'day after next saturday at 13:37',
    candidate: dayAfterNextSaturday,
    calendarContext,
  });
  assert.equal(shiftedWeekdayValidation.passed, true);
  assert.equal(shiftedWeekdayValidation.warnings.some((warning) => warning.includes('candidate is sunday')), true);

  const validation = await tools.validateCandidate({
    originalText: 'May 24 at 13:37',
    candidate: combined,
    calendarContext,
  });
  assert.equal(validation.passed, true);
}

export async function checkTimeZoneAbbreviations() {
  for (const text of ['the standup ist tomorrow um seventeen hundred', 'dinner 456 oak ct, 7ish']) {
    assert.equal(resolveTimeZone({ text, calendarContext }).status, 'not_found');
    assert.equal(hasContextualTimeZoneAbbreviation(text), true);
    assert.equal((await parseExpression({ text, calendarContext })).candidates.length, 0);
    assert.notEqual((await parse(text)).debug?.ambiguousTimeZone, true);
  }
  for (const text of ['5pm cst', '5pm CST', 'cst']) {
    const resolution = resolveTimeZone({ text, calendarContext });
    assert.equal(resolution.status, 'ambiguous');
  }
  for (const text of ['Tuesday May 26th 2026 at 5pm', 'May 26th, 2026 at 5pm']) {
    const result = await parse(text);
    assert.equal(result.status, 'resolved');
    assert.equal(result.epoch, 1779829200);
  }
  const fragmentedOrdinal = await parse('May 26th (Tuesday) 2026 at 5pm');
  assert.equal(fragmentedOrdinal.status, 'failed', 'separate chrono fragments require model composition');
  assert.equal(fragmentedOrdinal.epoch, undefined);
  assert.equal(resolveTimeZone({text: 'tomorrow at 5pm in est', calendarContext}).status, 'resolved');
  assert.equal((await parse('tomorrow at 5pm in est')).status, 'resolved');
  for (const text of ['friday in est at 3pm', 'monday est 3pm', 'tomorrow 5pm for pst', 'est noon']) {
    assert.equal(resolveTimeZone({text, calendarContext}).status, 'resolved');
    assert.equal((await parse(text)).status, 'resolved');
  }
  for (const text of ['tomorrow 5pm, cst', 'tomorrow 5pm (cst)']) {
    assert.equal(resolveTimeZone({text, calendarContext}).status, 'ambiguous');
    assert.equal(hasContextualTimeZoneAbbreviation(text), false);
  }
  const lowerCst = await createDeterministicTemporalToolImplementations().resolveCalendarQuery({query:'tomorrow 5pm cst', calendarContext});
  assert.equal(lowerCst.candidates.length, 0);
  assert((lowerCst.notes ?? []).some(note => note.includes('Which timezone')));
  assert.equal((await parse('3pm EST to 5pm PST')).status, 'needs_clarification');
  const zoneChoice = resolveTimeZone({ text: 'tomorrow 5pm CST', calendarContext }).candidates[0]!;
  assert.equal(applyTimeZoneChoice('tomorrow 5pm CST or Friday 7pm CST', zoneChoice), 'tomorrow 5pm America/Chicago or Friday 7pm America/Chicago');
  assert.notEqual((await parse('3pm EST to 5pm PST')).debug?.ambiguousTimeZone, true);
}
