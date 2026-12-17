import type { TemporalPlan } from '../plan-ir';
import type { TimeZoneResolutionCandidate, Candidate, EnrichedCandidate, TemporalValidation } from '../types';

export type TemporalPlanStepOutput =
  | { kind: 'candidates'; candidates: PlanCandidateOutput[] }
  | { kind: 'time'; time: { hour: number; minute: number } }
  | { kind: 'time_options'; options: PlanTimeOptionOutput[] }
  | { kind: 'timezone'; timeZone: TimeZoneResolutionCandidate };
export type PlanCandidateOutput = { candidate: Candidate; label?: string | undefined; lineage?: string[] | undefined };
type PlanTimeOptionOutput = { label: string; time: { hour: number; minute: number } };
export type PlanCandidateResult = { enriched: EnrichedCandidate; label?: string | undefined };
export type PlanRangeResult = {
  start: PlanCandidateResult;
  end: PlanCandidateResult;
  label?: string | undefined;
  validation: TemporalValidation;
  finalizable: boolean;
};

export function isTimeRangePlan(plan: TemporalPlan): boolean {
  return plan.kind === 'time_range' || plan.startStep !== undefined && plan.startStep !== null || plan.endStep !== undefined && plan.endStep !== null;
}

export function planCandidateLineage(output: PlanCandidateOutput): string[] {
  return output.lineage ?? [output.candidate.id];
}

export function planFinalStepExecutesExplicitClockTransform(plan: TemporalPlan): boolean {
  const finalStepIndex = plan.finalStep ?? plan.steps.length - 1;
  const operation = plan.steps[finalStepIndex]?.operation;
  return operation === 'set_clock_time' || operation === 'combine_date_time';
}

export function cleanDelta(input: {
  years?: number | null | undefined;
  months?: number | null | undefined;
  weeks?: number | null | undefined;
  days?: number | null | undefined;
  hours?: number | null | undefined;
  minutes?: number | null | undefined;
}): { years?: number; months?: number; weeks?: number; days?: number; hours?: number; minutes?: number } {
  const delta: { years?: number; months?: number; weeks?: number; days?: number; hours?: number; minutes?: number } = {};
  if (input.years !== undefined && input.years !== null) {
    delta.years = input.years;
  }
  if (input.months !== undefined && input.months !== null) {
    delta.months = input.months;
  }
  if (input.weeks !== undefined && input.weeks !== null) {
    delta.weeks = input.weeks;
  }
  if (input.days !== undefined && input.days !== null) {
    delta.days = input.days;
  }
  if (input.hours !== undefined && input.hours !== null) {
    delta.hours = input.hours;
  }
  if (input.minutes !== undefined && input.minutes !== null) {
    delta.minutes = input.minutes;
  }
  return delta;
}
