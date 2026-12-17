import { candidateToEpoch } from '../deterministic';
import type { TemporalPlanPlannerOutput, TemporalPlan, TemporalPlanStep } from '../plan-ir';
import type { TemporalParseRequest, TemporalMethod, TemporalParseResponse, TemporalAgentTraceStep, EnrichedCandidate } from '../types';
import { groundBareClockPlanClarification, runPlanIrAmbiguityPolicy } from './ambiguity';
import { requestedDiscordReferenceClocks, clockKey, parsePlanClockText } from './discord-clock';
import { discordReferencePlanError, temporalPlanStepDependencies } from './discord-plan';
import { nowMs, appendTrace, ensureGenerationId, elapsedMs, type TemporalGraphOptions, type LangfuseHandler } from './graph-context';
import { getLangfuseTraceId } from './model';
import { normalizeTemporalPlan, executeTemporalPlan, type PlanExecution } from './plan-execution';
import { isTimeRangePlan, type PlanRangeResult } from './plan-types';
import {
  responseFromQuestionOnlyPlanClarification,
  rangeKey,
  compactRangeResult,
  responseFromEnrichedRange,
  canUseForPlanClarification,
  compactEnrichedCandidate,
  responseFromEnrichedCandidate,
  uniqueAlternativesByEpoch,
  alternativeFromEnrichedCandidate,
  alternativeFromEnrichedRange,
  rangeAlternativeSortKey,
} from './response';
import { applySemanticConsistencyGateIfConfigured } from './semantic-consistency';

export async function executeTemporalPlanPlannerOutput(
  planResult: TemporalPlanPlannerOutput,
  request: TemporalParseRequest,
  options: Pick<TemporalGraphOptions, 'features' | 'implementations' | 'openaiApiKey' | 'openaiModel' | 'openaiReasoningEffort' | 'openaiFetch' | 'langfuse' | 'onModelUsage'> & {
    method?: TemporalMethod;
    modelName?: string;
    planningDurationMs?: number;
  },
): Promise<TemporalParseResponse> {
  const startedAt = nowMs();
  const trace: TemporalAgentTraceStep[] = [];
  const method = options.method ?? 'agent+plan';
  planResult = groundBareClockPlanClarification(planResult, request.text);
  const plans = (planResult.plans ?? []).map(normalizeTemporalPlan);

  const terminalResponse = responseBeforePlanExecution(planResult, plans, request, trace, method);
  if (terminalResponse !== undefined) {
    attachPlanExecutionDebug(terminalResponse, startedAt, options.modelName, options.planningDurationMs);
    return terminalResponse;
  }


  const graphOptions: TemporalGraphOptions = {
    implementations: options.implementations,
  };
  if (options.features !== undefined) {
    graphOptions.features = options.features;
  }

  const ambiguityPolicyResponse = await runPlanIrAmbiguityPolicy(
    planResult,
    request,
    options.implementations,
    options.features,
  );
  if (ambiguityPolicyResponse !== null) {
    attachPlanExecutionDebug(ambiguityPolicyResponse, startedAt, options.modelName, options.planningDurationMs);
    return ambiguityPolicyResponse;
  }

  const executions = await Promise.all(plans.map((plan, index) => executeTemporalPlan(plan, index, request, graphOptions)));
  for (const execution of executions) {
    appendTrace(trace, execution.trace);
  }

  const toolPasses = executions.reduce((total, execution) => total + execution.toolPasses, 0);
  const selection = { executions, planResult, trace, method, request, toolPasses };
  const result = selectRange(selection, plans) ?? selectCandidate(selection);
  const response = 'response' in result ? result.response : resolvedPlanCandidate(result, selection);
  attachPlanExecutionDebug(response, startedAt, options.modelName, options.planningDurationMs);
  if ('response' in result && !result.selected) return response;
  return applySemanticConsistencyGateIfConfigured(request, response, {
    ...options,
  }, {
    solverStage: 'execute_plan_ir',
    ...(options.modelName === undefined ? {} : { modelName: options.modelName }),
    planResult,
  });
}

export function responseBeforePlanExecution(
  planResult: TemporalPlanPlannerOutput,
  plans: TemporalPlan[],
  request: TemporalParseRequest,
  trace: TemporalAgentTraceStep[],
  method: TemporalMethod,
  handler?: LangfuseHandler | null,
): TemporalParseResponse | undefined {
  const failed = (reason: string) => responseFromFailedPlanIr(reason, trace, 0, 0, handler === undefined ? 0 : 1, getLangfuseTraceId(handler ?? null));
  const choiceError = temporalClockChoiceContractError(planResult, plans, request.text);
  if (choiceError !== undefined) return failed(choiceError);
  if (planResult.outcome === 'clarification' && plans.length === 0 && planResult.clarificationQuestion !== null) {
    const response = responseFromQuestionOnlyPlanClarification(planResult.clarificationQuestion, planResult.reason, trace, method);
    if (handler !== undefined) response.debug = { ...response.debug, agentAttempts: 1 };
    return response;
  }
  if (planResult.outcome === 'no_plan' || plans.length === 0) return failed(planResult.reason);
  const referenceError = discordReferencePlanError(plans, request.text, request.calendarContext.timeZone);
  return referenceError === undefined ? undefined : failed(referenceError);
}

export type PlanSelection = {
  executions: PlanExecution[];
  planResult: TemporalPlanPlannerOutput;
  trace: TemporalAgentTraceStep[];
  method: TemporalMethod;
  request: TemporalParseRequest;
  toolPasses: number;
  langfuseHandler?: LangfuseHandler | null;
};

type SelectionResult = { response: TemporalParseResponse; selected: boolean; count: number };
export type CandidateSelection = { candidate: { plan: TemporalPlan; enriched: EnrichedCandidate }; count: number };

function planAttempt(selection: PlanSelection): [number, string | undefined] {
  return selection.langfuseHandler === undefined ? [0, undefined] : [1, getLangfuseTraceId(selection.langfuseHandler)];
}

function missingPlanOutput(selection: PlanSelection, count: number, kind: 'range' | 'candidate'): SelectionResult {
  const { executions, planResult, trace, toolPasses } = selection;
  const reason = selection.langfuseHandler === undefined ? planResult.reason
    : planResult.reason || `Plan IR did not produce a validation-passing ${kind}.`;
  const errors = executions.map((execution) => execution.error).filter((error): error is string => error !== undefined);
  const response = responseFromFailedPlanIr([reason, ...errors].join(' '), trace, count, toolPasses, ...planAttempt(selection));
  return { response, selected: false, count };
}

export function selectRange(selection: PlanSelection, plans: TemporalPlan[]): SelectionResult | undefined {
  const { executions, planResult, trace, method, request, toolPasses } = selection;
  const ranges = executions.flatMap((execution) => (execution.ranges ?? []).map((range) => ({
    plan: execution.plan,
    planIndex: execution.planIndex,
    range,
  })));
  const finalizableRanges = ranges.filter((execution) => execution.range.finalizable);
  const count = ranges.length;
  if (count === 0 && !plans.some(isTimeRangePlan)) return undefined;
  if (finalizableRanges.length === 0) return missingPlanOutput(selection, count, 'range');

  const uniqueRangeKeys = [...new Set(finalizableRanges.map((execution) => rangeKey(execution.range)))];
  if (planResult.outcome === 'clarification' || uniqueRangeKeys.length > 1) {
    const response = responseFromRangePlanClarification(
      planResult.clarificationQuestion ?? 'Which time range did you mean?',
      finalizableRanges,
      trace,
      ranges.length,
      toolPasses,
      ...planAttempt(selection),
      request.text,
    );
    return { response, selected: true, count };
  }

  const selected = finalizableRanges[0]!;
  trace.push({
    index: trace.length + 1,
    type: 'router',
    name: 'plan_ir_select_range',
    output: { plan: selected.plan.label, range: compactRangeResult(selected.range, request.text) },
  });
  const [attempts, traceId] = planAttempt(selection);
  const response = responseFromEnrichedRange(
    selected.range,
    method,
    Math.min(0.9, Math.max(0.5, selected.plan.confidence)),
    selected.plan.rationale,
    ranges.length,
    toolPasses,
    attempts,
    trace,
    traceId,
    request.text,
  );
  return { response, selected: true, count };
}

export function selectCandidate(selection: PlanSelection): SelectionResult | CandidateSelection {
  const { executions, planResult, trace, request, toolPasses } = selection;
  const candidates = executions.flatMap((execution) => (execution.candidates ?? []).map((candidate) => ({
    plan: execution.plan,
    planIndex: execution.planIndex,
    enriched: candidate.enriched,
    label: candidate.label,
  })));
  const finalizable = candidates.filter((execution) => execution.enriched.finalizable);
  const clarificationCandidates = planResult.outcome === 'clarification'
    ? candidates.filter((execution) => canUseForPlanClarification(execution.enriched))
    : finalizable;

  const count = candidates.length;
  if (finalizable.length === 0 && clarificationCandidates.length <= 1) {
    return missingPlanOutput(selection, count, 'candidate');
  }

  const uniqueEpochs = [...new Set(finalizable.map((execution) => String(candidateToEpoch(execution.enriched.candidate))))];
  if (planResult.outcome === 'clarification' || uniqueEpochs.length > 1) {
    const response = responseFromPlanClarification(
      planResult.clarificationQuestion ?? 'Which interpretation did you mean?',
      planResult.outcome === 'clarification' ? clarificationCandidates : finalizable,
      trace,
      candidates.length,
      toolPasses,
      ...planAttempt(selection),
      request.text,
    );
    return { response, selected: true, count };
  }

  const selected = finalizable[0]!;
  trace.push({
    index: trace.length + 1,
    type: 'router',
    name: 'plan_ir_select_candidate',
    output: { plan: selected.plan.label, candidate: compactEnrichedCandidate(selected.enriched) },
  });
  return { candidate: selected, count };
}

function resolvedPlanCandidate(
  { candidate: selected, count }: CandidateSelection,
  { method, toolPasses, trace, request }: PlanSelection,
): TemporalParseResponse {
  return responseFromEnrichedCandidate(
    selected.enriched,
    method,
    Math.min(0.9, Math.max(0.5, selected.plan.confidence)),
    selected.plan.rationale,
    count,
    toolPasses,
    0,
    trace,
    undefined,
    undefined,
    request.text,
    selected.plan.presentationFormat ?? undefined,
  );
}

function responseFromPlanClarification(
  question: string,
  executions: Array<{ plan: TemporalPlan; enriched: EnrichedCandidate; label?: string | undefined }>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
  originalText: string,
): TemporalParseResponse {
  const alternatives = uniqueAlternativesByEpoch(executions
    .map((execution) => alternativeFromEnrichedCandidate(execution.label ?? execution.plan.label, execution.enriched, 'agent+plan', 0.75, originalText))
  ).sort((a, b) => a.epoch - b.epoch);
  return planClarification('instant', question, alternatives, trace, candidateCount, toolPasses, agentAttempts, langfuseTraceId);
}

function responseFromRangePlanClarification(
  question: string,
  executions: Array<{ plan: TemporalPlan; range: PlanRangeResult }>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
  originalText: string,
): TemporalParseResponse {
  const alternatives = uniqueAlternativesByEpoch(executions
    .map((execution) => alternativeFromEnrichedRange(execution.range.label ?? execution.plan.label, execution.range, 'agent+plan', 0.75, originalText))
  ).sort((a, b) => rangeAlternativeSortKey(a) - rangeAlternativeSortKey(b));
  return planClarification('range', question, alternatives, trace, candidateCount, toolPasses, agentAttempts, langfuseTraceId);
}

function planClarification(
  kind: 'instant' | 'range',
  question: string,
  alternatives: NonNullable<TemporalParseResponse['clarificationAlternatives']>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
): TemporalParseResponse {
  const isRange = kind === 'range';
  const insufficientAlternatives = isRange
    ? 'Plan IR produced multiple ranges but not enough usable clarification alternatives.'
    : 'Plan IR produced multiple candidates but not enough usable clarification alternatives.';
  const failure = isRange ? 'Plan IR range clarification failed.' : 'Plan IR clarification failed.';
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  const response: TemporalParseResponse = {
    status: alternatives.length > 1 ? 'needs_clarification' : 'failed',
    confidence: 0,
    method: 'agent+plan',
    assumptions: [],
    ambiguity: alternatives.length > 1 ? [question] : [insufficientAlternatives],
    validation: {
      passed: false,
      warnings: alternatives.length > 1 ? [question] : [failure],
      checks: [isRange ? 'plan_ir_range_clarification' : 'plan_ir_clarification'],
    },
    debug,
  };
  if (alternatives.length > 1) {
    response.clarificationQuestion = question;
    response.clarificationAlternatives = alternatives;
  }
  return response;
}

export function responseFromFailedPlanIr(
  reason: string,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId?: string,
): TemporalParseResponse {
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'failed',
    confidence: 0,
    method: 'agent+plan',
    assumptions: [],
    ambiguity: [reason],
    validation: {
      passed: false,
      warnings: [reason],
      checks: ['plan_ir'],
    },
    debug,
  };
}

function attachPlanExecutionDebug(
  response: TemporalParseResponse,
  executionStartedAt: number,
  modelName?: string,
  planningDurationMs?: number,
): void {
  ensureGenerationId(response);
  response.debug = response.debug ?? {};
  if (modelName !== undefined) {
    response.debug.model = modelName;
  }
  const executionDurationMs = elapsedMs(executionStartedAt);
  response.debug.firstCandidateMs = planningDurationMs === undefined ? executionDurationMs : planningDurationMs + executionDurationMs;
  response.debug.finalResponseMs = planningDurationMs === undefined ? executionDurationMs : planningDurationMs + executionDurationMs;
  response.debug.agentDurationMs = response.debug.finalResponseMs;
  response.debug.totalDurationMs = response.debug.finalResponseMs;
}

function temporalClockChoiceContractError(
  planResult: TemporalPlanPlannerOutput,
  plans: TemporalPlan[],
  originalText: string,
): string | undefined {
  const choiceSteps = plans.flatMap((plan) => plan.steps
    .map((step, stepIndex) => ({ plan, step, stepIndex }))
    .filter(({ step }) => step.options !== null));
  if (choiceSteps.length === 0) {
    return undefined;
  }
  if (planResult.outcome !== 'clarification' || planResult.clarificationQuestion === null) {
    return 'Clock options require a clarification outcome and question.';
  }
  if (plans.length !== 1 || choiceSteps.length !== 1) {
    return 'Compact clock clarification requires exactly one plan and one choice-bearing step.';
  }
  const { plan, step, stepIndex } = choiceSteps[0]!;
  const optionsError = validateClockOptions(step, originalText);
  if (optionsError !== undefined) return optionsError;
  const terminalIndexes = isTimeRangePlan(plan)
    ? [plan.startStep, plan.endStep].filter((index): index is number => index !== null)
    : [plan.finalStep ?? plan.steps.length - 1];
  if (!terminalIndexes.some((index) => temporalPlanStepDependencies(plan, index).has(stepIndex))) {
    return 'Clock option step must feed a final result.';
  }
  return undefined;
}

function validateClockOptions(step: TemporalPlanStep, originalText: string): string | undefined {
  if (step.operation !== 'resolve_clock_time') {
    return 'Only resolve_clock_time may contain clock options.';
  }
  if (step.text !== null || step.query !== null) {
    return 'resolve_clock_time must use either text or options, not both.';
  }
  const labels = new Set(step.options!.map((option) => option.label.trim().toLocaleLowerCase('en-US')));
  const texts = new Set(step.options!.map((option) => option.text.trim().toLocaleLowerCase('en-US')));
  if (labels.size !== step.options!.length || texts.size !== step.options!.length) {
    return 'Clock option labels and texts must be unique.';
  }
  const requestedClockKeys = new Set(requestedDiscordReferenceClocks(originalText).map(clockKey));
  const optionClockKeys = new Set(step.options!.flatMap((option) => parsePlanClockText(option.text).map(clockKey)));
  if (
    requestedClockKeys.size === 0
    || [...optionClockKeys].some((key) => !requestedClockKeys.has(key))
    || (/\b(?:either|or)\b/iu.test(originalText) && optionClockKeys.size !== requestedClockKeys.size)
  ) {
    return 'Clock options must match the clocks requested in the user input.';
  }
  return undefined;
}
