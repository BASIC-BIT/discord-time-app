import { Temporal } from '@js-temporal/polyfill';
import assert from 'node:assert/strict';
import { parseTemporalExpression } from '../../src/temporal';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import { calendarContext, parse, timeZone, referenceInstant, executeModelReferenceShift } from './fixtures';

export async function checkReferenceFallback() {
  const unanchoredModelShiftPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Intentionally invalid model plan that shifts relative to now instead of the explicit reference.',
    clarificationQuestion: null,
    plans: [{
      label: 'Unanchored relative shift',
      rationale: 'Smoke validation backstop.',
      assumptions: [],
      confidence: 1,
      finalStep: 0,
      steps: [
        { op: 'resolve_calendar_query', query: '1 hour later', precision: 'relative' },
      ],
    }],
  });
  const unanchoredModelShift = await executeTemporalPlanPlannerOutput(
    unanchoredModelShiftPlan,
    {
      text: '<t:1785643200:t> 1 hour later',
      calendarContext,
    },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'invalid-unanchored-reference-smoke',
    },
  );
  assert.equal(unanchoredModelShift.status, 'failed');
  assert.equal(unanchoredModelShift.epoch, undefined);

  const copiedTimestampProse = await parse('The event starts at <t:1785643200:t>; bring a friend and use the north entrance.');
  assert.equal(copiedTimestampProse.status, 'resolved');
  assert.equal(copiedTimestampProse.epoch, 1785643200);
  assert.equal(copiedTimestampProse.debug?.referenceRouting?.route, 'copied_prose');

  const negatedTimestamp = await parse("Don't use <t:1785643200:t>; that time is wrong.");
  assert.equal(negatedTimestamp.status, 'needs_clarification');
  assert.equal(negatedTimestamp.epoch, undefined);

  const unrelatedTimestamps = await parse('<t:1785643200:t> and <t:1785646800:t>');
  assert.equal(unrelatedTimestamps.status, 'needs_clarification');
  assert.equal(unrelatedTimestamps.epoch, undefined);

  const transformedTimestampRange = await parse('<t:1785643200:t> to <t:1785646800:t>, but move the end one hour later');
  assert.equal(transformedTimestampRange.status, 'failed');
  assert.equal(transformedTimestampRange.range, undefined);
  assert.equal(transformedTimestampRange.debug?.referenceRouting?.route, 'model');

  const ignoredRangeModifierPlan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Intentionally invalid smoke candidate that ignores the range modifier.',
    clarificationQuestion: null,
    plans: [{
      kind: 'time_range',
      label: 'Ignored range modifier',
      rationale: 'Smoke validation backstop.',
      assumptions: [],
      confidence: 1,
      finalStep: null,
      startStep: 0,
      endStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: '<t:1785643200:t>', precision: 'datetime' },
        { op: 'resolve_calendar_query', query: '<t:1785646800:t>', precision: 'datetime' },
      ],
    }],
  });
  const ignoredRangeModifier = await executeTemporalPlanPlannerOutput(
    ignoredRangeModifierPlan,
    {
      text: '<t:1785643200:t> to <t:1785646800:t>, but move the end one hour later',
      calendarContext,
    },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'invalid-range-smoke',
    },
  );
  assert.equal(ignoredRangeModifier.status, 'failed');
  assert.equal(ignoredRangeModifier.range, undefined);

  const malformedTimestamp = await parse('<t:1785643200:x>');
  assert.equal(malformedTimestamp.status, 'failed');
  assert.equal(malformedTimestamp.epoch, undefined);

  const reversedTimestampRange = await parse('<t:1785646800:t> to <t:1785643200:t>');
  assert.equal(reversedTimestampRange.status, 'needs_clarification');
  assert.equal(reversedTimestampRange.range, undefined);

  const fuzzyReferenceWithoutModel = await parse('<t:1785643200:t> roughly an hour later');
  assert.equal(fuzzyReferenceWithoutModel.status, 'failed');
  assert.equal(fuzzyReferenceWithoutModel.epoch, undefined);
  assert.equal(fuzzyReferenceWithoutModel.debug?.referenceRouting?.route, 'model');

  const unavailableReferenceModel = await parseTemporalExpression({
    text: '<t:1785643200:t> roughly an hour later',
    timeZone,
    referenceInstant,
    features: { planIr: true, discordReferenceRouting: true },
    planIrEndpoint: {
      baseUrl: 'http://127.0.0.1:1',
      model: 'unavailable-test-model',
      instructionPreset: 'minimal',
      api: 'completions',
      promptFormat: 'custom',
      maxTokens: 64,
      timeoutMs: 100,
    },
  });
  assert.equal(unavailableReferenceModel.status, 'failed');
  assert.equal(unavailableReferenceModel.epoch, undefined);
  assert.equal(unavailableReferenceModel.debug?.referenceRouting?.route, 'model');
}

export async function checkCalendarTransitions() {
  const fallBackBase = Temporal.ZonedDateTime.from('2026-11-01T01:30:00-04:00[America/New_York]');
  const fallBackEpoch = Math.floor(Number(fallBackBase.epochMilliseconds) / 1000);
  const fallBackHourShift = await executeModelReferenceShift(
    `<t:${fallBackEpoch}:t> 1 hour later`,
    `<t:${fallBackEpoch}:t>`,
    { hours: 1 },
  );
  assert.equal(fallBackHourShift.epoch, fallBackEpoch + 3600);
  assert.match(fallBackHourShift.canonical?.zonedDateTime ?? '', /2026-11-01T01:30:00-05:00/);

  const fallBackDayShift = await executeModelReferenceShift(
    `<t:${fallBackEpoch}:t> 1 day later`,
    `<t:${fallBackEpoch}:t>`,
    { days: 1 },
  );
  assert.equal(
    fallBackDayShift.epoch,
    Math.floor(Number(fallBackBase.add({ days: 1 }).epochMilliseconds) / 1000),
  );
  assert.match(fallBackDayShift.canonical?.zonedDateTime ?? '', /2026-11-02T01:30:00-05:00/);

  const springForwardBase = Temporal.ZonedDateTime.from('2026-03-08T01:30:00-05:00[America/New_York]');
  const springForwardEpoch = Math.floor(Number(springForwardBase.epochMilliseconds) / 1000);
  const springForwardHourShift = await executeModelReferenceShift(
    `<t:${springForwardEpoch}:t> 1 hour later`,
    `<t:${springForwardEpoch}:t>`,
    { hours: 1 },
  );
  assert.equal(springForwardHourShift.epoch, springForwardEpoch + 3600);
  assert.match(springForwardHourShift.canonical?.zonedDateTime ?? '', /2026-03-08T03:30:00-04:00/);

  const springForwardDayShift = await executeModelReferenceShift(
    `<t:${springForwardEpoch}:t> 1 day later`,
    `<t:${springForwardEpoch}:t>`,
    { days: 1 },
  );
  assert.equal(
    springForwardDayShift.epoch,
    Math.floor(Number(springForwardBase.add({ days: 1 }).epochMilliseconds) / 1000),
  );
  assert.match(springForwardDayShift.canonical?.zonedDateTime ?? '', /2026-03-09T01:30:00-04:00/);

  const monthEndBase = Temporal.ZonedDateTime.from('2027-01-31T12:00:00-05:00[America/New_York]');
  const monthEndEpoch = Math.floor(Number(monthEndBase.epochMilliseconds) / 1000);
  const monthEndShift = await executeModelReferenceShift(
    `<t:${monthEndEpoch}:f> 1 month later`,
    `<t:${monthEndEpoch}:f>`,
    { months: 1 },
  );
  assert.equal(
    monthEndShift.epoch,
    Math.floor(Number(monthEndBase.add({ months: 1 }).epochMilliseconds) / 1000),
  );
  assert.match(monthEndShift.canonical?.zonedDateTime ?? '', /2027-02-28T12:00:00-05:00/);
}
