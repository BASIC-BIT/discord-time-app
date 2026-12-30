import * as z from 'zod';
import { Temporal } from '@js-temporal/polyfill';
import type { Candidate, TemporalAgentTraceStep, TemporalParseRequest } from '../types';
import { createChatModel } from './model';
import type { TemporalGraphOptions } from './graph-context';
import {
  TEMPORAL_PLAN_MAX_PLANS, TEMPORAL_PLAN_MAX_STEPS,
  TemporalPlanSchema, TemporalPlanPlannerSchema, TemporalPlanStepSchema,
} from '../plan-ir';

// The provider requires every field in a selected object to be present.
// Keep the executor's constraints, but only generate operands this operation uses.
const { query, text, options, holidayName, weekday, weekdayAnchor, year, baseStep, time, timeStep,
  timeZoneStep, delta, isoInstant, epochSeconds, timeZone, precision, assumptions } = TemporalPlanStepSchema.shape;
const calendar = { timeZone, timeZoneStep, precision, assumptions };
const shift = { operation: z.enum(['shift_datetime']), baseStep: baseStep.unwrap(), delta };
const compose = { operation: z.enum(['set_clock_time', 'combine_date_time']), baseStep: baseStep.unwrap() };
const step = z.union([
  z.strictObject({ operation: z.enum(['resolve_calendar_query']), query, ...calendar }),
  z.strictObject({ operation: z.enum(['resolve_weekday_anchor']), weekday, weekdayAnchor, ...calendar }),
  z.strictObject({ operation: z.enum(['resolve_holiday']), holidayName, year, time, ...calendar }),
  z.strictObject({ operation: z.enum(['resolve_clock_time']), text, query, options, assumptions }),
  z.strictObject({ operation: z.enum(['interpret_clock_phrase']), text, query, time, assumptions }),
  z.strictObject({ operation: z.enum(['resolve_timezone']), text, query, timeZone, assumptions }),
  // Keep a literal clock and a clock reference mutually exclusive. Only a shift
  // can inherit its base clock, represented by a null timeStep.
  z.strictObject({ ...shift, timeStep, ...calendar }),
  z.strictObject({ ...shift, time: time.unwrap(), ...calendar }),
  z.strictObject({ ...compose, timeStep: timeStep.unwrap(), ...calendar }),
  z.strictObject({ ...compose, time: time.unwrap(), ...calendar }),
  z.strictObject({ operation: z.enum(['propose_candidate']), isoInstant, epochSeconds, ...calendar }),
]);

const plan = TemporalPlanSchema.extend({
  kind: TemporalPlanSchema.shape.kind.unwrap().nullable(),
  presentationFormat: TemporalPlanSchema.shape.presentationFormat.unwrap(),
  startStep: TemporalPlanSchema.shape.startStep.unwrap(),
  endStep: TemporalPlanSchema.shape.endStep.unwrap(),
});

const fullPlannerSchema = TemporalPlanPlannerSchema.extend({
  plans: z.array(plan).max(TEMPORAL_PLAN_MAX_PLANS),
});

// Choose endpoint indices and presentation after the operations. A time-only source
// can keep its format for a small shift but hide a whole-day change.
const compactPlan = plan.omit({ finalStep: true, startStep: true, endStep: true, presentationFormat: true }).extend({
  steps: z.array(step).min(1).max(TEMPORAL_PLAN_MAX_STEPS),
  finalStep: plan.shape.finalStep,
  startStep: plan.shape.startStep,
  endStep: plan.shape.endStep,
  presentationFormat: plan.shape.presentationFormat,
});
const compactPlannerSchema = TemporalPlanPlannerSchema.extend({
  plans: z.array(compactPlan).max(TEMPORAL_PLAN_MAX_PLANS),
});

export function createPlanModels(
  options: TemporalGraphOptions, apiKey: string, modelName: string, reasoningEffort: string, repairing: boolean,
) {
  const compactSteps = options.features?.compactPlanSteps === true;
  const decisions = options.features?.decisionVerifier === true && modelName === 'gpt-6-luna';
  const plannerEffort = options.features?.fastFirstPlan && !repairing ? 'none' : reasoningEffort;
  const create = (effort: string) => createChatModel(apiKey, modelName, effort, options);
  const verifier = create(reasoningEffort);
  const plannerModel = plannerEffort === reasoningEffort ? verifier : create(plannerEffort);
  const planner = compactSteps
    ? plannerModel.withStructuredOutput(compactPlannerSchema, { includeRaw: true })
    : plannerModel.withStructuredOutput(fullPlannerSchema, { includeRaw: true });
  const traceOptions = compactSteps || options.features?.fastFirstPlan
    ? { compactSteps, reasoningEffort: plannerEffort }
    : {};
  return { planner, verifier, compactSteps, decisions, traceOptions };
}

// Only veto a conflicting model result for an entire, explicit numeric offset.
// A reference timestamp, a clock, a timezone or any other modifier changes the contract.
export function validatePlanOffset(
  request: TemporalParseRequest, candidate: Candidate, trace: TemporalAgentTraceStep[],
): { matched: true } | { matched: false; reason: string } | undefined {
  const match = /^(in\s+)?(\d+)\s+(minute|hour|day|week|month|year)s?(?:\s+(ago|from\s+now))?$/i.exec(request.text.trim());
  if (!match || Boolean(match[1]) === Boolean(match[4])) return;
  const unit = match[3]!.toLowerCase();
  const count = Number(match[2]) * (match[4]?.toLowerCase() === 'ago' ? -1 : 1);
  const calendar = unit !== 'minute' && unit !== 'hour';
  const reference = Temporal.Instant.from(request.calendarContext.referenceInstant)
    .toZonedDateTimeISO(request.calendarContext.timeZone);
  try {
    const shifted = reference.add({ [unit + 's']: count });
    const expected = calendar ? shifted.withPlainTime('12:00') : shifted;
    const actual = Temporal.Instant.from(candidate.isoInstant);
    const matched = expected.toInstant().equals(actual);
    trace.push({
      index: trace.length + 1, type: 'router', name: 'plan_ir_offset_validation',
      output: {
        unit, signedAmount: count, matched,
        ...(calendar ? { clockRule: 'local noon' }
          : { elapsedSecondsFromReference: (actual.epochMilliseconds - reference.epochMilliseconds) / 1000 }),
      },
    });
    if (matched) return { matched: true };
  } catch {
    return { matched: false, reason: 'The requested offset is outside the supported calendar range.' };
  }
  const reason = calendar
    ? 'Use the signed calendar offset from today at local noon. A whole calendar offset without a clock must use local noon.'
    : 'Apply the signed elapsed duration to the reference instant, preserving all smaller clock units.';
  return { matched: false, reason };
}
