import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import { Temporal } from '@js-temporal/polyfill';
import { candidateToEpoch } from '../deterministic';
import type { PlanPresentationFormat, RawTemporalPlanStep, TemporalPlan, TemporalPlanStep } from '../plan-ir';
import { parseExplicitDatedTimeRangeParts } from './clock-mentions';
import type { TemporalParseRequest, EnrichedCandidate, TemporalValidation } from '../types';
import { parsePlanClockText, clockKey } from './discord-clock';
import { nowMs, elapsedMs, errorMessage, type UnindexedTraceStep, type TemporalGraphOptions } from './graph-context';
import { summarizeValue } from './model';
import { executePlanStep } from './plan-steps';
import {
  isTimeRangePlan,
  planFinalStepExecutesExplicitClockTransform,
  planCandidateLineage,
  type PlanCandidateResult,
  type PlanRangeResult,
  type TemporalPlanStepOutput,
  type PlanCandidateOutput,
} from './plan-types';
import { compactRangeResult, enrichCandidate, compactEnrichedCandidate } from './response';

type RawTemporalPlan = {
  kind?: 'instant' | 'time_range' | undefined;
  presentationFormat?: PlanPresentationFormat | null | undefined;
  label: string;
  rationale: string;
  assumptions?: string[] | undefined;
  confidence?: number | undefined;
  finalStep?: number | null | undefined;
  startStep?: number | null | undefined;
  endStep?: number | null | undefined;
  steps: RawTemporalPlanStep[];
};

export type PlanExecution = {
  plan: TemporalPlan;
  planIndex: number;
  candidates?: PlanCandidateResult[];
  ranges?: PlanRangeResult[];
  error?: string;
  trace: UnindexedTraceStep[];
  toolPasses: number;
  firstCandidateMs?: number;
};

export async function executeTemporalPlan(
  plan: TemporalPlan,
  planIndex: number,
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
  preserveShiftClockPrecision = false,
): Promise<PlanExecution> {
  const startedAt = nowMs();
  const trace: UnindexedTraceStep[] = [];
  const executions = new Map<number, Promise<TemporalPlanStepOutput>>();

  const recordTool = (stepIndex: number, step: TemporalPlanStep, output: unknown, stepStartedAt: number) => {
    trace.push({
      type: 'tool',
      name: step.operation,
      durationMs: elapsedMs(stepStartedAt),
      input: summarizeValue({ planIndex, plan: plan.label, stepIndex, step }),
      output: summarizeValue(output),
    });
  };

  const executeStep = (stepIndex: number): Promise<TemporalPlanStepOutput> => {
    const existing = executions.get(stepIndex);
    if (existing !== undefined) {
      return existing;
    }
    const step = plan.steps[stepIndex];
    if (step === undefined) {
      throw new Error(`Plan ${plan.label} references missing step ${stepIndex}.`);
    }
    const execution = executePlanStep(step, stepIndex, executeStep, request, options, recordTool, preserveShiftClockPrecision);
    executions.set(stepIndex, execution);
    return execution;
  };

  try {
    validateTemporalPlanDependencies(plan);
    const outputs = await Promise.all(plan.steps.map((_, stepIndex) => executeStep(stepIndex)));
    if (isTimeRangePlan(plan)) {
      const ranges = await enrichedRangesFromPlanOutput(plan, outputs, request, options);
      trace.push({
        type: 'router',
        name: 'plan_ir_final_range',
        output: { planIndex, plan: plan.label, ranges: ranges.map((range) => compactRangeResult(range, request.text)) },
      });
      return {
        plan,
        planIndex,
        ranges,
        trace,
        toolPasses: trace.filter((step) => step.type === 'tool').length,
        firstCandidateMs: elapsedMs(startedAt),
      };
    }

    const finalOutput = options.features?.compactPlanSteps
      ? compactPlanOutput(plan, outputs)
      : finalPlanOutput(plan, outputs);
    if (finalOutput.kind !== 'candidates') {
      throw new Error(`Plan ${plan.label} final output was ${finalOutput.kind}, not candidates.`);
    }

    const candidates = await Promise.all(finalOutput.candidates.map(async (candidate) => ({
      label: candidate.label,
      enriched: await enrichCandidate(
        candidate.candidate,
        request,
        options.implementations,
        request.text,
        planFinalStepExecutesExplicitClockTransform(plan),
      ),
    })));
    trace.push({
      type: 'router',
      name: 'plan_ir_final_step',
      output: { planIndex, plan: plan.label, candidates: candidates.map((candidate) => ({ label: candidate.label, candidate: compactEnrichedCandidate(candidate.enriched) })) },
    });
    return {
      plan,
      planIndex,
      candidates,
      trace,
      toolPasses: trace.filter((step) => step.type === 'tool').length,
      firstCandidateMs: elapsedMs(startedAt),
    };
  } catch (error) {
    trace.push({
      type: 'router',
      name: 'plan_ir_plan_failed',
      output: { planIndex, plan: plan.label, error: errorMessage(error) },
    });
    return {
      plan,
      planIndex,
      error: errorMessage(error),
      trace,
      toolPasses: trace.filter((step) => step.type === 'tool').length,
    };
  }
}

function validateTemporalPlanDependencies(plan: TemporalPlan): void {
  const states = new Array<number>(plan.steps.length).fill(0);

  const visit = (stepIndex: number): void => {
    if (stepIndex < 0 || stepIndex >= plan.steps.length) {
      throw new Error(`Plan ${plan.label} references missing step ${stepIndex}.`);
    }
    if (states[stepIndex] === 1) {
      throw new Error(`Plan ${plan.label} contains a cyclic step dependency at step ${stepIndex}.`);
    }
    if (states[stepIndex] === 2) {
      return;
    }

    states[stepIndex] = 1;
    const step = plan.steps[stepIndex]!;
    for (const dependency of [step.baseStep, step.timeStep, step.timeZoneStep]) {
      if (dependency !== null) {
        visit(dependency);
      }
    }
    states[stepIndex] = 2;
  };

  for (let stepIndex = 0; stepIndex < plan.steps.length; stepIndex += 1) {
    visit(stepIndex);
  }
}

function compactPlanOutput(plan: TemporalPlan, outputs: TemporalPlanStepOutput[]) {
  // Falling back to an earlier date can silently replace a trailing clock with noon.
  const output = outputs[plan.finalStep ?? outputs.length - 1];
  if (output?.kind !== 'candidates') {
    throw new Error('The final step must produce a dated candidate. Use combine_date_time to attach each clock to its date.');
  }
  return output;
}

function finalPlanOutput(plan: TemporalPlan, outputs: TemporalPlanStepOutput[]): TemporalPlanStepOutput {
  if (plan.finalStep !== null) {
    const output = outputs[plan.finalStep];
    if (output?.kind === 'candidates') {
      return output;
    }
  }

  for (let index = outputs.length - 1; index >= 0; index -= 1) {
    const output = outputs[index];
    if (output?.kind === 'candidates') {
      return output;
    }
  }
  throw new Error(`Plan ${plan.label} did not produce a candidate.`);
}

async function enrichedRangesFromPlanOutput(
  plan: TemporalPlan,
  outputs: TemporalPlanStepOutput[],
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<PlanRangeResult[]> {
  const startStep = requireRangeStep(plan.startStep ?? null, plan, 'startStep');
  const endStep = requireRangeStep(plan.endStep ?? null, plan, 'endStep');
  const startOutput = outputs[startStep];
  const endOutput = outputs[endStep];
  if (startOutput?.kind !== 'candidates') {
    throw new Error(`Range plan ${plan.label} startStep ${startStep} did not produce candidates.`);
  }
  if (endOutput?.kind !== 'candidates') {
    throw new Error(`Range plan ${plan.label} endStep ${endStep} did not produce candidates.`);
  }

  const pairs = pairRangeCandidateOutputs(startOutput.candidates, endOutput.candidates);
  // A literal Plan-IR clock loses the user's AM/PM marker. Validate each endpoint
  // against its original clock, even if the model emitted a different meridiem.
  const parts = options.features?.compactPlanSteps ? parseExplicitDatedTimeRangeParts(request.text) : null;
  const { implementations } = options;
  return Promise.all(pairs.map(async (pair) => {
    const startValidationText = parts
      ? [parts.dateText, parts.startText, parts.suffixText].join(' ').trim()
      : rangeEndpointValidationText(plan, startStep, request.text, pair.start);
    const endValidationText = parts
      ? [parts.dateText, parts.endText, parts.suffixText].join(' ').trim()
      : rangeEndpointValidationText(plan, endStep, request.text, pair.end);
    const [start, end] = await Promise.all([
      enrichCandidate(pair.start.candidate, request, implementations, startValidationText),
      enrichCandidate(pair.end.candidate, request, implementations, endValidationText),
    ]);
    const range: PlanRangeResult = {
      start: { enriched: start, label: pair.start.label },
      end: { enriched: end, label: pair.end.label },
      label: pair.label ?? plan.label,
      validation: validateRange(start, end, request.text),
      finalizable: false,
    };
    range.finalizable = range.validation.passed;
    return range;
  }));
}

function rangeEndpointValidationText(plan: TemporalPlan, stepIndex: number, fallback: string, choice: PlanCandidateOutput): string {
  const zoned = Temporal.ZonedDateTime.from(choice.candidate.zonedDateTime);
  return planStepValidationText(plan, stepIndex, new Set(), choice.label, { hour: zoned.hour, minute: zoned.minute }) ?? fallback;
}

function planStepValidationText(
  plan: TemporalPlan,
  stepIndex: number,
  seen: Set<number>,
  choiceLabel?: string,
  choiceClock?: { hour: number; minute: number },
): string | null {
  if (seen.has(stepIndex)) {
    return null;
  }
  seen.add(stepIndex);
  const step = plan.steps[stepIndex];
  if (step === undefined) {
    return null;
  }

  const parts: string[] = [];
  for (const dependency of [step.baseStep, step.timeStep, step.timeZoneStep]) {
    if (dependency === null) continue;
    const text = planStepValidationText(plan, dependency, seen, choiceLabel, choiceClock);
    if (text !== null) parts.push(text);
  }
  parts.push(...stepValidationParts(step, choiceLabel, choiceClock));
  return parts.length > 0 ? parts.join(' ') : null;
}

function stepValidationParts(
  step: TemporalPlanStep,
  choiceLabel?: string,
  choiceClock?: { hour: number; minute: number },
): string[] {
  const parts: string[] = [];
  switch (step.operation) {
    case 'resolve_calendar_query':
      parts.push(...optionalPlanText(step.query));
      break;
    case 'resolve_clock_time':
      if (step.options !== null) {
        const matchingOption = choiceClock !== undefined
          ? step.options.find((option) => parsePlanClockText(option.text).some((clock) => clockKey(clock) === clockKey(choiceClock)))
          : step.options.find((option) => choiceLabel !== undefined && option.label.toLocaleLowerCase('en-US') === choiceLabel.toLocaleLowerCase('en-US'));
        parts.push(...(matchingOption === undefined ? step.options.map((option) => option.text) : [matchingOption.text]));
      }
      parts.push(...optionalPlanText(step.text));
      break;
    case 'interpret_clock_phrase':
    case 'resolve_timezone':
      parts.push(...optionalPlanText(step.text));
      break;
    case 'resolve_holiday':
      parts.push(...optionalPlanText(step.holidayName));
      break;
    case 'resolve_weekday_anchor':
      parts.push(...optionalPlanText([step.weekdayAnchor, step.weekday].filter((value) => value !== null).join(' ')));
      break;
    case 'set_clock_time':
    case 'combine_date_time':
    case 'propose_candidate':
      if (step.time !== null) {
        parts.push(formatPlanTimeForValidation(step.time));
      }
      break;
    case 'shift_datetime':
      break;
  }
  return parts;
}

function optionalPlanText(value: string | null): string[] {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? [] : [trimmed];
}

function formatPlanTimeForValidation(time: { hour: number; minute: number }): string {
  return `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
}

function requireRangeStep(value: number | null, plan: TemporalPlan, field: 'startStep' | 'endStep'): number {
  if (value === null) {
    throw new Error(`Range plan ${plan.label} requires ${field}.`);
  }
  return value;
}

function pairRangeCandidateOutputs(
  starts: PlanCandidateOutput[],
  ends: PlanCandidateOutput[],
): Array<{ start: PlanCandidateOutput; end: PlanCandidateOutput; label?: string | undefined }> {
  if (starts.length === 0 || ends.length === 0) {
    return [];
  }
  if (starts.length === ends.length) {
    return starts.map((start, index) => ({ start, end: ends[index]!, label: start.label ?? ends[index]?.label }));
  }
  if (starts.length === 1) {
    return ends.map((end) => ({ start: starts[0]!, end, label: end.label ?? starts[0]!.label }));
  }
  if (ends.length === 1) {
    return starts.map((start) => ({ start, end: ends[0]!, label: start.label ?? ends[0]!.label }));
  }
  const sharesLineage = (left: PlanCandidateOutput, right: PlanCandidateOutput) => {
    const rightLineage = new Set(planCandidateLineage(right));
    return planCandidateLineage(left).some((candidateId) => rightLineage.has(candidateId));
  };
  const startsCovered = starts.every((start) => ends.some((end) => sharesLineage(start, end)));
  const endsCovered = ends.every((end) => starts.some((start) => sharesLineage(start, end)));
  if (startsCovered && endsCovered) {
    return starts.flatMap((start) => ends
      .filter((end) => sharesLineage(start, end))
      .map((end) => ({ start, end, label: end.label ?? start.label })));
  }
  throw new Error(`Cannot pair ${starts.length} range starts with ${ends.length} range ends.`);
}

export function validateRange(start: EnrichedCandidate, end: EnrichedCandidate, originalText?: string): TemporalValidation {
  const warnings: string[] = [];
  if (!start.finalizable) {
    warnings.push(...(start.validation?.warnings ?? ['Range start is not finalizable.']).map((warning) => `Range start: ${warning}`));
  }
  if (!end.finalizable) {
    warnings.push(...(end.validation?.warnings ?? ['Range end is not finalizable.']).map((warning) => `Range end: ${warning}`));
  }
  const startEpoch = candidateToEpoch(start.candidate);
  const endEpoch = candidateToEpoch(end.candidate);
  if (endEpoch <= startEpoch) {
    warnings.push('Range end must be after range start; overnight ranges must explicitly shift the end date.');
  }
  if (originalText !== undefined) {
    const classification = classifyDiscordTimestampInput(originalText);
    const referenceEpochs = classification.references.map((reference) => reference.epochSeconds);
    if (
      classification.meaningfulResidue
      && classification.route === 'model'
      && referenceEpochs.length > 0
      && referenceEpochs.includes(startEpoch)
      && referenceEpochs.includes(endEpoch)
    ) {
      warnings.push('Range reused only bare Discord timestamp endpoints even though meaningful surrounding language was not consumed.');
    }
  }
  return {
    passed: warnings.length === 0,
    warnings,
    checks: ['range_endpoint_validation', 'range_order_validation'],
  };
}

export function normalizeTemporalPlan(plan: RawTemporalPlan): TemporalPlan {
  const normalized: TemporalPlan = {
    kind: plan.kind ?? 'instant',
    presentationFormat: plan.presentationFormat ?? null,
    label: plan.label,
    rationale: plan.rationale,
    assumptions: plan.assumptions ?? [],
    confidence: plan.confidence ?? 0.7,
    finalStep: plan.finalStep ?? null,
    startStep: plan.startStep ?? null,
    endStep: plan.endStep ?? null,
    steps: plan.steps.map(normalizeTemporalPlanStep),
  };
  return normalized;
}

function normalizeTemporalPlanStep(step: RawTemporalPlanStep): TemporalPlanStep {
  return {
    ...step,
    assumptions: step.assumptions ?? [],
  };
}
