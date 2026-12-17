import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import {
  TemporalPlanPlannerSchema,
  type TemporalPlanPlannerOutput,
  type TemporalPlan,
  type TemporalPlanStep,
  type PlanPresentationFormat,
} from '../../src/temporal/plan-ir';

export type Split = 'train' | 'validation' | 'holdout';

export type TemporalIrTrainingRow = {
  id: string;
  split: Split;
  tags: string[];
  input: {
    text: string;
    referenceInstant: string;
    timeZone: string;
    discordTimestampRouting: ReturnType<typeof classifyDiscordTimestampInput>;
  };
  output: TemporalPlanPlannerOutput;
};
const referenceInstant = process.env['TEMPORAL_IR_SYNTHETIC_NOW'] ?? '2026-05-24T12:00:00Z';
const timeZone = process.env['TEMPORAL_IR_SYNTHETIC_TZ'] ?? 'America/New_York';

export function normalizedTrainingText(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US');
}

export function row(input: Omit<TemporalIrTrainingRow, 'split' | 'input'> & { text: string; split?: Split; referenceInstant?: string; timeZone?: string }): TemporalIrTrainingRow {
  const split = input.split ?? splitForId(input.id);
  return {
    id: input.id,
    split,
    tags: input.tags,
    input: {
      text: input.text,
      referenceInstant: input.referenceInstant ?? referenceInstant,
      timeZone: input.timeZone ?? timeZone,
      discordTimestampRouting: classifyDiscordTimestampInput(input.text),
    },
    output: input.output,
  };
}

function splitForId(id: string): Split {
  if (/ambiguous|unsupported|^direct-|^chained-day-after-tomorrow/.test(id)) {
    return 'holdout';
  }
  if (/holiday|ordinal/.test(id)) {
    return 'validation';
  }
  return 'train';
}

export function splitForRandomIndex(index: number): Split {
  const bucket = index % 10;
  if (bucket === 8) {
    return 'validation';
  }
  if (bucket === 9) {
    return 'holdout';
  }
  return 'train';
}

export function planner(
  outcome: TemporalPlanPlannerOutput['outcome'],
  reason: string,
  plans: TemporalPlan[],
  clarificationQuestion: string | null = null,
): TemporalPlanPlannerOutput {
  return TemporalPlanPlannerSchema.parse({ outcome, reason, clarificationQuestion, plans });
}

export function plan(
  label: string,
  steps: TemporalPlanStep[],
  finalStep: number | null = null,
  confidence = 0.9,
  presentationFormat?: PlanPresentationFormat,
): TemporalPlan {
  return {
    kind: 'instant',
    ...(presentationFormat === undefined ? {} : { presentationFormat }),
    label,
    rationale: label,
    assumptions: [],
    confidence,
    finalStep,
    startStep: null,
    endStep: null,
    steps,
  };
}

export function rangePlan(label: string, steps: TemporalPlanStep[], startStep: number, endStep: number, confidence = 0.9): TemporalPlan {
  return {
    kind: 'time_range',
    label,
    rationale: label,
    assumptions: [],
    confidence,
    finalStep: null,
    startStep,
    endStep,
    steps,
  };
}

export function step(overrides: Partial<TemporalPlanStep> & Pick<TemporalPlanStep, 'operation'>): TemporalPlanStep {
  return {
    ...stepOperands(overrides),
    baseStep: overrides.baseStep ?? null,
    time: overrides.time ?? null,
    timeStep: overrides.timeStep ?? null,
    timeZoneStep: overrides.timeZoneStep ?? null,
    delta: overrides.delta ?? delta({}),
    isoInstant: overrides.isoInstant ?? null,
    epochSeconds: overrides.epochSeconds ?? null,
    timeZone: overrides.timeZone ?? null,
    precision: overrides.precision ?? null,
    assumptions: overrides.assumptions ?? [],
  };
}

function stepOperands(overrides: Partial<TemporalPlanStep> & Pick<TemporalPlanStep, 'operation'>) {
  return {
    operation: overrides.operation,
    query: overrides.query ?? null,
    text: overrides.text ?? null,
    options: overrides.options ?? null,
    holidayName: overrides.holidayName ?? null,
    weekday: overrides.weekday ?? null,
    weekdayAnchor: overrides.weekdayAnchor ?? null,
    year: overrides.year ?? null,
  };
}

export function delta(overrides: Partial<TemporalPlanStep['delta']>): TemporalPlanStep['delta'] {
  return {
    years: overrides.years ?? null,
    months: overrides.months ?? null,
    weeks: overrides.weeks ?? null,
    days: overrides.days ?? null,
    hours: overrides.hours ?? null,
    minutes: overrides.minutes ?? null,
  };
}

export function validateRow(row: TemporalIrTrainingRow): TemporalIrTrainingRow {
  const validated = {
    ...row,
    output: TemporalPlanPlannerSchema.parse(row.output),
  };
  for (const plan of validated.output.plans) {
    for (const [stepIndex, planStep] of plan.steps.entries()) {
      for (const dependency of [planStep.baseStep, planStep.timeStep, planStep.timeZoneStep]) {
        if (dependency !== null && dependency >= stepIndex) {
          throw new Error(`${row.id} is not in canonical dependency-first order at step ${stepIndex}.`);
        }
      }
    }
  }
  return validated;
}
