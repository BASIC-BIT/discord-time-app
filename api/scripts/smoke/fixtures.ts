import { parseTemporalExpression } from '../../src/temporal';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parseTemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';

export const referenceInstant = '2026-05-15T16:00:00Z';
// Friday noon in America/New_York.
export const timeZone = 'America/New_York';
export const calendarContext = { referenceInstant, timeZone };

export function clockChoices(...labels: string[]) {
  return {
    op: 'resolve_clock_time',
    options: labels.map(label => ({ label, text: label.toLowerCase() })),
  };
}

export function shiftedClockChoices(reference: string, days: number) {
  return [
    { op: 'resolve_calendar_query', query: reference, precision: 'date' },
    clockChoices('2 AM', '2 PM'),
    { op: 'shift_datetime', baseStep: 0, timeStep: 1, delta: { days }, precision: 'datetime' },
  ];
}

export async function parse(text: string) {
  return parseTemporalExpression({ text, timeZone, referenceInstant });
}

export async function executeModelReferenceShift(
  text: string,
  reference: string,
  delta: Record<string, number>,
) {
  const plan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Test fixture representing a model-interpreted Discord reference transformation.',
    clarificationQuestion: null,
    plans: [{
      label: 'Model-interpreted Discord reference shift',
      rationale: 'Resolve the explicit anchor and apply the semantic transformation.',
      assumptions: [],
      confidence: 1,
      finalStep: 1,
      steps: [
        { op: 'resolve_calendar_query', query: reference, precision: 'datetime' },
        { op: 'shift_datetime', baseStep: 0, delta, precision: 'datetime' },
      ],
    }],
  });
  return executeTemporalPlanPlannerOutput(
    plan,
    { text, calendarContext },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'model-plan-fixture',
    },
  );
}

export async function executeModelReferenceClockComposition(
  text: string,
  reference: string,
  clock: string,
) {
  const plan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Test fixture representing a model-composed Discord timestamp date and explicit clock.',
    clarificationQuestion: null,
    plans: [{
      format: 'f',
      label: 'Discord timestamp date with requested clock',
      rationale: 'Resolve the explicit timestamp as the date anchor, then replace its local clock.',
      assumptions: [],
      confidence: 1,
      finalStep: 2,
      steps: [
        { op: 'resolve_calendar_query', query: reference, precision: 'date' },
        { op: 'resolve_clock_time', text: clock },
        { op: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' },
      ],
    }],
  });
  return executeTemporalPlanPlannerOutput(
    plan,
    { text, calendarContext },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'model-plan-fixture',
    },
  );
}

export async function executeModelReferenceRangeShift(
  text: string,
  startReference: string,
  endReference: string,
  target: 'start' | 'end',
  delta: Partial<Record<'years' | 'months' | 'weeks' | 'days' | 'hours' | 'minutes', number>>,
) {
  const sharedReference = startReference === endReference;
  const baseStep = sharedReference ? 0 : (target === 'start' ? 0 : 1);
  const shiftedStep = sharedReference ? 1 : 2;
  const steps = sharedReference
    ? [
      { op: 'resolve_calendar_query' as const, query: startReference, precision: 'datetime' as const },
      { op: 'shift_datetime' as const, baseStep, delta, precision: 'datetime' as const },
    ]
    : [
      { op: 'resolve_calendar_query' as const, query: startReference, precision: 'datetime' as const },
      { op: 'resolve_calendar_query' as const, query: endReference, precision: 'datetime' as const },
      { op: 'shift_datetime' as const, baseStep, delta, precision: 'datetime' as const },
    ];
  const plan = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Test fixture representing a model-interpreted Discord reference range transformation.',
    clarificationQuestion: null,
    plans: [{
      kind: 'time_range',
      label: 'Model-interpreted Discord reference range shift',
      rationale: 'Resolve both exact endpoints and shift only the requested endpoint.',
      assumptions: [],
      confidence: 1,
      startStep: target === 'start' ? shiftedStep : 0,
      endStep: target === 'end' ? shiftedStep : (sharedReference ? 0 : 1),
      steps,
    }],
  });
  return executeTemporalPlanPlannerOutput(
    plan,
    { text, calendarContext },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'model-range-plan-fixture',
    },
  );
}

export async function executeModelReferenceShiftClockClarification(
  text: string,
  reference: string,
) {
  const clarification = parseTemporalPlanPlannerOutput({
    outcome: 'clarification',
    reason: 'Test fixture representing selectable AM/PM alternatives after a Discord-reference shift.',
    clarificationQuestion: 'Did you mean 2 AM or 2 PM?',
    plans: [{
      format: 'f',
      label: 'Shifted date at 2',
      rationale: 'Resolve the reference date, set an explicit meridiem, and apply the requested day shift.',
      assumptions: [],
      confidence: 0.85,
      finalStep: 2,
      steps: shiftedClockChoices(reference, -1),
    }],
  });
  return executeTemporalPlanPlannerOutput(
    clarification,
    { text, calendarContext },
    {
      implementations: createDeterministicTemporalToolImplementations(),
      method: 'agent+plan',
      modelName: 'model-plan-clarification-fixture',
    },
  );
}
