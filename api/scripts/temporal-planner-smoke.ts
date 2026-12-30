import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTemporalExpression } from '../src/temporal';
import { candidateFromProposal, parseCalendarContext } from '../src/temporal/deterministic';
import { validatePlanOffset } from '../src/temporal/graph/openai-plan';
import { TemporalPlanStepSchema } from '../src/temporal/plan-ir';
import type { TemporalAgentTraceStep } from '../src/temporal/types';

const input = {
  text: '<t:1798794000:F> + 1 hour', timeZone: 'America/Indianapolis', referenceInstant: '2026-12-30T05:35:55Z',
  openaiApiKey: 'synthetic-test-key', openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'low',
  features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true },
  langfuse: { enabled: false },
};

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
      { operation: 'shift_datetime', baseStep: 0, time: null, timeStep: null, ...common,
        delta: { years: null, months: null, weeks: null, days: null, hours: 1, minutes: null } },
    ],
  }],
};

test('the shorter Luna plan preserves all operations, independent verification and repair effort', async () => {
  const efforts: string[] = [];
  const phases: string[] = [];
  const result = await parseTemporalExpression({
    ...input, features: { ...input.features, compactPlanSteps: true, fastFirstPlan: true },
    openaiFetch: async (_, init) => {
      assert.equal(typeof init?.body, 'string');
      const request = JSON.parse(String(init?.body));
      efforts.push(request.reasoning.effort);
      const fields = request.text.format.schema.properties;
      if (fields.accepted) {
        phases.push('verify');
        const accepted = phases.length === 4;
        return providerReply({ accepted, confidence: 1, reason: 'Fixture verdict',
          missingOrContradictedSignals: accepted ? [] : ['Check the shift again'] });
      }
      phases.push('plan');
      const variants = fields.plans.items.properties.steps.items.anyOf;
      assert.ok(Array.isArray(variants));
      const operations = variants.flatMap(variant => variant.properties.operation.enum);
      assert.deepEqual(operations.sort(), [...TemporalPlanStepSchema.shape.operation.options].sort());
      for (const variant of variants) {
        assert.equal(variant.additionalProperties, false);
        assert.deepEqual(variant.required.sort(), Object.keys(variant.properties).sort());
        if (variant.properties.operation.enum.includes('interpret_clock_phrase')) assert.ok(variant.properties.time);
        if (variant.properties.operation.enum.includes('resolve_calendar_query')) assert.equal(variant.properties.delta, undefined);
      }
      return providerReply(plan);
    },
  });
  assert.deepEqual(phases, ['plan', 'verify', 'plan', 'verify']);
  assert.deepEqual(efforts, ['none', 'low', 'low', 'low']);
  assert.equal(result.epoch, 1798797600);
  assert.equal(result.suggestedFormatIndex, 5);
  assert.equal(result.debug?.modelCalls, 4);
  assert.equal(result.debug?.outputTokens, 20);
  assert.equal(result.debug?.featureFlags?.compactPlanSteps, true);
  assert.equal(result.debug?.featureFlags?.fastFirstPlan, true);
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
          { operation: 'shift_datetime', baseStep: 0, time: null, timeStep: null, ...common,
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

test('numeric offset checks distinguish elapsed time and calendar noon across the DST change', () => {
  const timeZone = 'America/New_York';
  const calendarContext = parseCalendarContext(timeZone, '2026-03-08T06:30:05Z');
  function check(text: string, isoInstant: string) {
    const candidate = candidateFromProposal({ isoInstant, timeZone, precision: 'datetime', assumptions: [] });
    const trace: TemporalAgentTraceStep[] = [];
    const conflict = validatePlanOffset({ text, calendarContext }, candidate, trace);
    return { conflict, trace };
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
