import assert from 'node:assert/strict';
import { test } from 'node:test';
import Holidays from 'date-holidays';
import { data as holidayData } from 'date-holidays/data';
import { parseTemporalExpression } from '../src/temporal';
import { candidateFromProposal, parseCalendarContext } from '../src/temporal/deterministic';
import { holidayCountryFromContext } from '../src/temporal/deterministic/holidays';
import { validatePlanOffset } from '../src/temporal/graph/openai-plan';
import { TemporalPlanStepSchema } from '../src/temporal/plan-ir';
import type { TemporalAgentTraceStep } from '../src/temporal/types';

const input = {
  text: '<t:1798794000:F> + 1 hour', timeZone: 'America/Indianapolis', referenceInstant: '2026-12-30T05:35:55Z',
  openaiApiKey: 'synthetic-test-key', openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'low',
  features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true },
  langfuse: { enabled: false },
};

test('holiday country lookup agrees with the library across all supported timezones', () => {
  const expected = new Map<string, string | null>();
  for (const country of Object.keys(new Holidays().getCountries('en'))) {
    for (const zone of new Set(new Holidays(country).getTimezones())) {
      expected.set(zone, expected.has(zone) ? null : country);
    }
  }
  const context = { referenceInstant: input.referenceInstant, timeZone: input.timeZone };
  for (const [timeZone, country] of expected) {
    assert.equal(holidayCountryFromContext({ ...context, timeZone }), country, timeZone);
  }
  assert.equal(holidayCountryFromContext(context), 'US');
  assert.equal(holidayCountryFromContext({ ...context, country: 'gb' }), 'GB');
  assert.equal(holidayCountryFromContext({ ...context, locale: 'en-GB' }), 'US');
  assert.equal(holidayCountryFromContext({ ...context, timeZone: '+02:00' }), null);
});

test('holiday lookup falls back to the public API when published zones are missing', t => {
  const us = holidayData.holidays?.US;
  assert.ok(us);
  const zones = us.zones;
  t.after(() => { Reflect.set(us, 'zones', zones); });
  Reflect.deleteProperty(us, 'zones');
  const lookup = t.mock.method(Holidays.prototype, 'getTimezones', () => ['America/New_York']);
  const context = { referenceInstant: input.referenceInstant, timeZone: 'America/New_York', locale: 'en-US' };
  assert.equal(holidayCountryFromContext(context), 'US');
  assert.equal(lookup.mock.callCount(), 1);
});

function providerReply(value: unknown) {
  return Response.json({
    id: 'resp_test', object: 'response', model: input.openaiModel, status: 'completed',
    output: [{ type: 'message', role: 'assistant', status: 'completed', id: 'msg_test',
      content: [{ type: 'output_text', text: JSON.stringify(value), annotations: [] }] }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  });
}

const common = { timeZone: null, timeZoneStep: null, precision: 'datetime', assumptions: [] };
const plan = {
  outcome: 'plans', reason: 'Shift the given instant.', clarificationQuestion: null,
  plans: [{
    kind: 'instant', label: 'One hour later', rationale: 'Add an hour.', confidence: 1,
    assumptions: [], presentationFormat: 'F', finalStep: 1, startStep: null, endStep: null,
    steps: [
      { operation: 'resolve_calendar_query', query: '<t:1798794000:F>', ...common },
      { operation: 'shift_datetime', baseStep: 0, timeStep: null, ...common,
        delta: { years: null, months: null, weeks: null, days: null, hours: 1, minutes: null } },
    ],
  }],
};

const fastFeatures = { ...input.features, fastServiceTier: true, decisionVerifier: true, compactPlanSteps: true };
const acceptance = { accepted: true, confidence: 1, reason: 'Verified', missingOrContradictedSignals: [] };
function decisionData(equal = 1, changed = 0) {
  return {
    model: input.openaiModel, usage: { input_tokens: 120, output_tokens: 0 },
    answers: [{ type: 'predicate', name: 'equal', probability: equal }, { type: 'predicate', name: 'changed', probability: changed }],
  };
}

function decisionReply(equal = 1, changed = 0) {
  return Response.json(decisionData(equal, changed));
}

test('one Fast plan and a checked Decisions verdict preserve the timestamp, style, usage and evidence', async () => {
  const requests: string[] = [];
  const usage: unknown[] = [];
  const result = await parseTemporalExpression({
    ...input, features: fastFeatures, onModelUsage: value => usage.push(value),
    openaiFetch: async (url, init) => {
      requests.push(String(url));
      const body = JSON.parse(String(init?.body));
      if (requests.length === 1) {
        assert.equal(body.service_tier, 'fast');
        assert.equal(body.reasoning.effort, 'low');
        return providerReply(plan);
      }
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + input.openaiApiKey);
      assert.equal(body.service_tier, undefined);
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.questions.length, 2);
      assert.deepEqual(body.input[0].content[0].data, {
        user_request: input.text, calendar_program: '#0: <t:1798794000:F>; #1: shift #0 by +1 hours',
      });
      return decisionReply(0.99, 0.12);
    },
  });
  assert.deepEqual(requests, ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/decisions']);
  assert.equal(result.epoch, 1798797600);
  assert.equal(result.suggestedFormatIndex, 5);
  assert.equal(result.debug?.modelCalls, 2);
  assert.equal(result.debug?.inputTokens, 130);
  assert.equal(result.debug?.outputTokens, 5);
  assert.equal(result.debug?.featureFlags?.decisionVerifier, true);
  assert.equal(result.debug?.featureFlags?.fastServiceTier, true);
  assert.equal(result.debug?.finalValidation?.accepted, true);
  assert.deepEqual(usage, [{ inputTokens: 10, outputTokens: 5 }, { inputTokens: 120, outputTokens: 0 }]);
});

test('uncertain, refused, malformed and unavailable Decisions checks require the full verifier', async () => {
  const fallback = [
    () => decisionReply(0.96), () => decisionReply(1, 0.31), () => decisionReply(2),
    () => Response.json({ ...decisionData(), model: 'unexpected' }),
    () => Response.json({ ...decisionData(), answers: decisionData(0, 1).answers.reverse() }),
    () => Response.json({ answers: [{ type: 'refusal' }] }),
    () => Response.json({ answers: [] }, { status: 503 }),
    () => { throw new Error('offline'); },
  ];
  for (const respond of fallback) {
    const phases: string[] = [];
    const result = await parseTemporalExpression({
      ...input, features: fastFeatures,
      openaiFetch: async (url, init) => {
        if (String(url).endsWith('/decisions')) { phases.push('decision'); return respond(); }
        const body = JSON.parse(String(init?.body));
        assert.equal(body.service_tier, 'fast');
        if (body.text.format.schema.properties.accepted) {
          phases.push('verify');
          return providerReply(acceptance);
        }
        phases.push('plan');
        return providerReply(plan);
      },
    });
    assert.deepEqual(phases, ['plan', 'decision', 'verify']);
    assert.equal(result.epoch, 1798797600);
    assert.equal(result.debug?.modelCalls, 3);
  }
});

test('cancellation during Decisions discards a late approval and cannot start another paid call', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  let cancelled = false;
  await assert.rejects(parseTemporalExpression({
    ...input, features: fastFeatures, signal: controller.signal,
    openaiFetch: async (url, init) => {
      calls.push(String(url));
      if (calls.length === 1) return providerReply(plan);
      controller.abort();
      cancelled = init?.signal?.aborted === true;
      return decisionReply();
    },
  }), { name: 'AbortError' });
  assert.ok(cancelled);
  assert.deepEqual(calls, ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/decisions']);
});

test('a shift without independent arithmetic proof goes straight to full verification', async () => {
  const relative = structuredClone(plan);
  const anchor = relative.plans[0]!.steps[0]!;
  assert.ok('query' in anchor);
  anchor.query = 'now';
  const phases: string[] = [];
  const result = await parseTemporalExpression({
    ...input, features: fastFeatures, text: 'an hour from now',
    openaiFetch: async (url, init) => {
      if (String(url).endsWith('/decisions')) { phases.push('decision'); return decisionReply(); }
      const verify = JSON.parse(String(init?.body)).text.format.schema.properties.accepted;
      phases.push(verify ? 'verify' : 'plan');
      return providerReply(verify ? acceptance : relative);
    },
  });
  assert.deepEqual(phases, ['plan', 'verify']);
  assert.equal(result.debug?.modelCalls, 2);
  assert.equal(result.epoch, Date.parse(input.referenceInstant) / 1000 + 3600);
});

test('an escalated rejection stays unverified when a new plan and check would exceed four calls', async () => {
  const result = await parseTemporalExpression({
    ...input, features: fastFeatures, maxModelRequests: 4,
    openaiFetch: async (url, init) => {
      if (String(url).endsWith('/decisions')) return decisionReply(0.1, 0.8);
      return JSON.parse(String(init?.body)).text.format.schema.properties.accepted
        ? providerReply({ ...acceptance, accepted: false, reason: 'Conflict', missingOrContradictedSignals: ['clock'] })
        : providerReply(plan);
    },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.epoch, undefined);
  assert.equal(result.debug?.modelCalls, 3);
  assert.equal(result.validation.passed, false);
  assert.ok(result.debug?.trace?.some(step => step.name === 'plan_ir_repair_skipped'));
});

test('an uncapped request can repair after an unavailable Decisions check and a full rejection', async () => {
  const phases: string[] = [];
  const usage: unknown[] = [];
  const result = await parseTemporalExpression({
    ...input, features: fastFeatures, onModelUsage: value => usage.push(value),
    openaiFetch: async (url, init) => {
      if (String(url).endsWith('/decisions')) {
        phases.push('decision');
        throw new Error('network interrupted');
      }
      if (!JSON.parse(String(init?.body)).text.format.schema.properties.accepted) {
        phases.push('plan');
        return providerReply(plan);
      }
      phases.push('verify');
      return providerReply(phases.length === 3
        ? { ...acceptance, accepted: false, reason: 'Conflict', missingOrContradictedSignals: ['clock'] }
        : acceptance);
    },
  });
  assert.deepEqual(phases, ['plan', 'decision', 'verify', 'plan', 'verify']);
  assert.equal(result.epoch, 1798797600);
  assert.equal(result.debug?.modelCalls, 5);
  assert.equal(usage[1], null);
  assert.equal(result.debug?.inputTokens, 40);
  assert.equal(result.debug?.outputTokens, 20);
});

test('Decisions usage is independent of the verdict and retains input even without an output count', async () => {
  for (const [receipt, expected, http] of [
    [{ input_tokens: 42 }, { inputTokens: 42, outputTokens: 0 }, 200],
    [{ input_tokens: 0, output_tokens: 0 }, { inputTokens: 0, outputTokens: 0 }, 200],
    [{ input_tokens: 71, output_tokens: 3 }, { inputTokens: 71, outputTokens: 3 }, 200],
    [{ input_tokens: 33 }, { inputTokens: 33, outputTokens: 0 }, 503],
    [{}, null, 200],
  ] as const) {
    const usage: unknown[] = [];
    const result = await parseTemporalExpression({
      ...input, features: fastFeatures, onModelUsage: value => usage.push(value),
      openaiFetch: async (url, init) => {
        if (String(url).endsWith('/decisions')) {
          return Response.json({ ...decisionData(), usage: receipt }, { status: http });
        }
        const verify = JSON.parse(String(init?.body)).text.format.schema.properties.accepted;
        return providerReply(verify ? acceptance : plan);
      },
    });
    assert.equal(result.epoch, 1798797600);
    assert.deepEqual(usage[1], expected);
    assert.equal(result.debug?.modelCalls, http === 200 ? 2 : 3);
    assert.equal(result.debug?.inputTokens, (http === 200 ? 10 : 20) + (expected?.inputTokens ?? 0));
  }
});

test('an unmatched signed shift cannot use Decisions, even if a model would accept it', async () => {
  const urls: string[] = [];
  const result = await parseTemporalExpression({
    ...input, features: fastFeatures, text: '<t:1798794000:F> - 1 hour',
    openaiFetch: async (url, init) => {
      urls.push(String(url));
      const body = JSON.parse(String(init?.body));
      assert.equal(body.service_tier, 'fast');
      return providerReply(plan);
    },
  });
  assert.equal(result.epoch, undefined);
  assert.deepEqual(urls, Array(2).fill('https://api.openai.com/v1/responses'));
});

function checkPlannerSchema(payload: string) {
  const schema = JSON.parse(payload).text.format.schema;
  const fields = schema.properties.plans.items.properties;
  assert.deepEqual(Object.keys(fields).slice(-5), ['steps', 'finalStep', 'startStep', 'endStep', 'presentationFormat']);
  const variants = fields.steps.items.anyOf;
  assert.ok(Array.isArray(variants));
  const operations = new Set<string>();
  for (const { properties, additionalProperties, required } of variants) {
    assert.equal(additionalProperties, false);
    assert.deepEqual(required.sort(), Object.keys(properties).sort());
    assert.ok(!(properties.time && properties.timeStep), 'conflicting clock sources');
    const ref = properties.operation.$ref;
    const operation = ref ? schema.$defs[ref.split('/').at(-1)] : properties.operation;
    for (const name of operation.enum) operations.add(name);
    if (operation.enum.includes('interpret_clock_phrase')) assert.ok(properties.time);
    if (operation.enum.includes('resolve_calendar_query')) assert.equal(properties.delta, undefined);
  }
  assert.deepEqual([...operations].sort(), [...TemporalPlanStepSchema.shape.operation.options].sort());
}

test('the shorter Luna plan preserves all operations, independent verification and repair effort', async () => {
  const efforts: string[] = [];
  const phases: string[] = [];
  const plannerPayloads: string[] = [];
  const verifierInputs: string[] = [];
  const result = await parseTemporalExpression({
    ...input, features: { ...input.features, compactPlanSteps: true, fastFirstPlan: true },
    openaiFetch: async (_, init) => {
      assert.equal(typeof init?.body, 'string');
      const request = JSON.parse(String(init?.body));
      efforts.push(request.reasoning.effort);
      const fields = request.text.format.schema.properties;
      if (fields.accepted) {
        assert.deepEqual(Object.keys(fields), ['reason', 'missingOrContradictedSignals', 'confidence', 'accepted']);
        verifierInputs.push(request.input.at(-1).content);
        phases.push('verify');
        const accepted = phases.length === 4;
        return providerReply({ accepted, confidence: 1, reason: 'Fixture verdict',
          missingOrContradictedSignals: accepted ? [] : ['Check the shift again'] });
      }
      phases.push('plan');
      plannerPayloads.push(String(init?.body));
      return providerReply(plan);
    },
  });
  assert.deepEqual(phases, ['plan', 'verify', 'plan', 'verify']);
  plannerPayloads.forEach(checkPlannerSchema);
  for (const payload of verifierInputs) {
    const evidence = JSON.parse(payload);
    assert.equal(evidence.originalText, input.text);
    assert.equal(evidence.candidate.isoInstant, '2027-01-01T10:00:00Z');
    assert.equal(evidence.facts.localClockComparedToReferenceIgnoringDate, 'later');
    assert.ok(evidence.deterministicValidation.passed);
    assert.match(payload, /"hours":1/);
    assert.match(payload, /"baseStep":0/);
    assert.match(payload, /"name":"shift_datetime"/);
    assert.doesNotMatch(payload, /plan_ir_select_candidate|presentationFormat|"durationMs"|"usage"|"weekdayAnchor":null/);
  }
  assert.ok(result.debug?.trace?.some(step => step.name === 'plan_ir_select_candidate'));
  assert.deepEqual(efforts, ['none', 'low', 'low', 'low']);
  assert.equal(result.epoch, 1798797600);
  assert.equal(result.suggestedFormatIndex, 5);
  assert.equal(result.debug?.modelCalls, 4);
  assert.equal(result.debug?.outputTokens, 20);
  assert.equal(result.debug?.featureFlags?.compactPlanSteps, true);
  assert.equal(result.debug?.featureFlags?.fastFirstPlan, true);
});

test('a next-day clock can precede the reference clock even though the instant is later', async () => {
  const verifierInputs: string[] = [];
  const result = await parseTemporalExpression({
    ...input, text: '19', timeZone: 'America/New_York', referenceInstant: '2026-05-25T01:00:00Z',
    features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async (_, init) => {
      const request = JSON.parse(String(init?.body));
      if (request.text.format.schema.properties.accepted) {
        verifierInputs.push(request.input.at(-1).content);
        return providerReply({ accepted: true, confidence: 1, reason: 'Next occurrence', missingOrContradictedSignals: [] });
      }
      return providerReply({ ...plan, plans: [{
        ...plan.plans[0], label: 'Next 19:00', rationale: 'Next occurrence', finalStep: 0, presentationFormat: null,
        steps: [{ operation: 'resolve_calendar_query', query: '19', ...common }],
      }] });
    },
  });
  assert.equal(result.epoch, 1779750000);
  assert.equal(verifierInputs.length, 1);
  const { facts } = JSON.parse(verifierInputs[0]!);
  assert.equal(facts.calendarDayOffsetFromReference, 1);
  assert.equal(facts.referenceLocalTime, '21:00:00');
  assert.equal(facts.localTime, '19:00:00');
  assert.equal(facts.localClockComparedToReferenceIgnoringDate, 'earlier');
});

test('the verifier can still veto a compact plan without offering a correction', async () => {
  const phases: string[] = [];
  const result = await parseTemporalExpression({
    ...input, features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async (_, init) => {
      const request = JSON.parse(String(init?.body));
      if (!request.text.format.schema.properties.accepted) {
        phases.push('plan');
        return providerReply(plan);
      }
      phases.push('verify');
      return providerReply({ reason: 'Unclear interpretation', missingOrContradictedSignals: [],
        confidence: 1, accepted: false });
    },
  });
  assert.deepEqual(phases, ['plan', 'verify']);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.epoch, undefined);
  assert.equal(result.validation.passed, false);
});

test('the full plan remains available without the shorter plan flags', async () => {
  let checked = false;
  await parseTemporalExpression({ ...input, openaiFetch: async (_, init) => {
    const request = JSON.parse(String(init?.body));
    const step = request.text.format.schema.properties.plans.items.properties.steps.items;
    assert.deepEqual(Object.keys(step.properties).sort(), Object.keys(TemporalPlanStepSchema.shape).sort());
    assert.equal(request.reasoning.effort, 'low');
    checked = true;
    return providerReply({ outcome: 'no_plan', reason: 'Unresolved', clarificationQuestion: null, plans: [] });
  } });
  assert.ok(checked);
});

test('a wrong calendar clock is rejected before verification and its repair is independently checked', async () => {
  const phases: string[] = [];
  const result = await parseTemporalExpression({
    ...input, text: '12 months from now', referenceInstant: '2026-05-24T12:00:00Z',
    features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async (_, init) => {
      const request = JSON.parse(String(init?.body));
      if (request.text.format.schema.properties.accepted) {
        phases.push('verify');
        return providerReply({ accepted: true, confidence: 1, reason: 'Valid', missingOrContradictedSignals: [] });
      }
      const repair = phases.length > 0;
      if (repair) assert.match(request.input.at(-1).content, /local noon/);
      phases.push(repair ? 'repair' : 'plan');
      const offset = {
        ...plan.plans[0], presentationFormat: null, steps: [
          { operation: 'resolve_calendar_query', query: repair ? 'today' : 'now', ...common },
          { operation: 'shift_datetime', baseStep: 0, timeStep: null, ...common,
            delta: { years: null, months: 12, weeks: null, days: null, hours: null, minutes: null } },
        ],
      };
      return providerReply({ ...plan, plans: [offset] });
    },
  });
  assert.deepEqual(phases, ['plan', 'repair', 'verify']);
  assert.equal(result.epoch, 1811174400);
  assert.equal(result.debug?.modelCalls, 3);
});

function weekdayPlans(conflicting: boolean) {
  const weekday = {
    ...plan.plans[0], presentationFormat: null, finalStep: 2,
    label: 'Saturday', rationale: 'Use the interpreted clock with both Saturday dates.',
    steps: [
      { ...common, operation: 'resolve_weekday_anchor', weekday: 'saturday', weekdayAnchor: 'next_ambiguous', precision: 'date' },
      { operation: 'interpret_clock_phrase', text: 'l33t time', query: null, time: { hour: 13, minute: 37 }, assumptions: [] },
      { ...common, operation: 'combine_date_time', baseStep: 0, timeStep: 1,
        ...(conflicting ? { time: { hour: 0, minute: 0 } } : {}) },
    ],
  };
  return parseTemporalExpression({
    ...input, text: 'next saturday at l33t time', referenceInstant: '2026-05-24T12:00:00Z', timeZone: 'America/New_York',
    features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async () => providerReply({ outcome: 'clarification', reason: 'Two Saturdays',
      clarificationQuestion: 'Which Saturday?', plans: [weekday] }),
  });
}

test('a dangling clock must be combined on repair instead of displaying date-only noon', async () => {
  let requests = 0;
  const result = await parseTemporalExpression({
    ...input, text: 'tu 5pma', referenceInstant: '2026-06-02T04:50:00Z', timeZone: 'America/New_York',
    features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async (_, init) => {
      const repair = ++requests === 2;
      if (repair) assert.match(JSON.parse(String(init?.body)).input.at(-1).content, /combine_date_time/);
      const dates = [
        { operation: 'resolve_calendar_query', query: 'tomorrow', ...common, precision: 'date' },
        { operation: 'resolve_weekday_anchor', weekday: 'tuesday', weekdayAnchor: 'next_ambiguous', ...common, precision: 'date' },
      ];
      const plans = dates.flatMap(date => ['5 AM', '5 PM'].map(text => ({
        ...plan.plans[0], presentationFormat: null, label: text, rationale: 'Retain both clock readings.',
        finalStep: repair ? 2 : null, steps: [
          date, { operation: 'resolve_clock_time', text, query: null, options: null, assumptions: [] },
          ...(repair ? [{ operation: 'combine_date_time', baseStep: 0, timeStep: 1, ...common }] : []),
        ],
      })));
      return providerReply({ outcome: 'clarification', reason: 'Multiple readings', clarificationQuestion: 'Which date and clock?', plans });
    },
  });
  assert.equal(requests, 2);
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.clarificationAlternatives?.map(choice => choice.epoch).sort(),
    [1780390800, 1780434000, 1780477200, 1780520400, 1780995600, 1781038800]);
});

test('a clock dependency is preserved across both weekday alternatives', async () => {
  const result = await weekdayPlans(false);
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.clarificationAlternatives?.map(choice => choice.epoch), [1780162620, 1780767420]);
});

test('a contradictory midnight literal cannot overwrite a clock dependency', async () => {
  const result = await weekdayPlans(true);
  assert.notEqual(result.status, 'resolved');
  assert.ok(!result.clarificationAlternatives?.length);
});

function overnightPlan(endHour: number) {
  const clock = (hour: number) => ({ ...common, operation: 'combine_date_time', baseStep: 0,
    time: { hour, minute: 0 } });
  const overnight = {
    ...plan.plans[0], kind: 'time_range', presentationFormat: null, label: 'Overnight', rationale: 'End the next morning.',
    finalStep: null, startStep: 1, endStep: 3,
    steps: [
      { ...common, operation: 'resolve_weekday_anchor', weekday: 'friday', weekdayAnchor: 'upcoming', precision: 'date' },
      clock(23), clock(endHour),
      { ...common, operation: 'shift_datetime', baseStep: 2, timeStep: null,
        delta: { years: null, months: null, weeks: null, days: 1, hours: null, minutes: null } },
    ],
  };
  return parseTemporalExpression({
    ...input, text: 'Friday 11pm-1am', referenceInstant: '2026-05-24T12:00:00Z', timeZone: 'America/New_York',
    features: { ...input.features, compactPlanSteps: true },
    openaiFetch: async () => providerReply({ ...plan, plans: [overnight] }),
  });
}

test('range validation keeps the original meridiem when the planner emits a literal 24-hour clock', async () => {
  const result = await overnightPlan(1);
  assert.equal(result.range?.start.canonical.isoInstant, '2026-05-30T03:00:00Z');
  assert.equal(result.range?.end.canonical.isoInstant, '2026-05-30T05:00:00Z');
  assert.equal(result.debug?.modelCalls, 1);
});

test('range validation rejects an afternoon substituted for the requested morning', async () => {
  const result = await overnightPlan(13);
  assert.notEqual(result.status, 'resolved');
  assert.equal(result.range, undefined);
});

test('numeric offset checks distinguish elapsed time and calendar noon across the DST change', () => {
  const timeZone = 'America/New_York';
  const calendarContext = parseCalendarContext(timeZone, '2026-03-08T06:30:05Z');
  function check(text: string, isoInstant: string) {
    const candidate = candidateFromProposal({ isoInstant, timeZone, precision: 'datetime', assumptions: [] });
    const trace: TemporalAgentTraceStep[] = [];
    const result = validatePlanOffset({ text, calendarContext }, candidate, trace);
    return { conflict: result?.matched === false ? result.reason : undefined, trace };
  }
  const hour = check('1 hour from now', '2026-03-08T07:30:05Z');
  assert.equal(hour.conflict, undefined);
  assert.deepEqual(hour.trace[0]?.output, { unit: 'hour', signedAmount: 1, matched: true, elapsedSecondsFromReference: 3600 });
  assert.ok(check('1 hour ago', '2026-03-08T07:30:05Z').conflict);
  assert.ok(check('in 60 minutes', '2026-03-08T07:30:00Z').conflict);
  assert.equal(check('in 1 day', '2026-03-09T16:00:00Z').conflict, undefined);
  assert.equal(check('1 week ago', '2026-03-01T17:00:00Z').conflict, undefined);
  assert.ok(check('in 1 year', '2027-03-08T06:30:05Z').conflict);
  for (const text of ['1 day from now at 3pm', '1 day ago London time', 'in 1 day ago', '1 day', input.text]) {
    assert.deepEqual(check(text, '2026-03-09T07:30:05Z'), { conflict: undefined, trace: [] });
  }
});
