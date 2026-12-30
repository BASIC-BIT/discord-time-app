import { SystemMessage, HumanMessage, AIMessage } from '@langchain/core/messages';
import { collectTemporalAgentContext } from '../deterministic';
import { expandPlanStep, TemporalPlanPlannerSchema, type TemporalPlanPlannerOutput, type TemporalPlan } from '../plan-ir';
import { createPlanModels, validatePlanOffset } from './openai-plan';
import type { TemporalParseRequest, TemporalParseResponse, TemporalAgentTraceStep, TemporalMethod } from '../types';
import { contentChars } from './agent';
import { planIrSystemPrompt } from './agent-prompts';
import { groundBareClockPlanClarification, runPlanIrAmbiguityPolicy } from './ambiguity';
import { parsePredictedPlanIr } from './endpoint-contract';
import { validateFinalAnswer, responseFromRejectedFinalValidation } from './final-validation';
import { checkedShift, verifyCheckedShift } from './decision-verifier';
import {
  nowMs,
  elapsedMs,
  DEFAULT_TEMPORAL_GRAPH_LIMITS,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_REASONING_EFFORT,
  appendTrace,
  TemporalCancellationError,
  errorMessage,
  reindexTrace,
  type TemporalGraphOptions,
} from './graph-context';
import {
  attachModelUsageDebug,
  createLangfuseHandler,
  getLangfuseTraceId,
  modelUsageFromUnknown,
  summarizeValue,
} from './model';
import { formatEndpointPlanPrompt, invokePlanIrEndpoint, planIrEndpointUrl, type EndpointCompletion } from './plan-endpoint';
import { normalizeTemporalPlan, executeTemporalPlan } from './plan-execution';
import {
  responseFromFailedPlanIr,
  responseBeforePlanExecution,
  selectRange,
  selectCandidate,
  executeTemporalPlanPlannerOutput,
  type PlanSelection,
  type CandidateSelection,
} from './plan-results';
import { responseFromEnrichedCandidate } from './response';
import { applySemanticConsistencyGateIfConfigured } from './semantic-consistency';

export async function runPlanIrPath(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  const startedAt = nowMs();
  const first = await runPlanIrAttempt(request, options);
  if (!first.debug?.trace || !isRepairablePlanAttempt(first, options)) return first;
  // Reserve both a plan and a verifier only when the caller caps requests.
  // The guest transport counts attempts even if their responses are lost.
  if (options.maxModelRequests !== undefined && (first.debug.modelCalls ?? 0) + 2 > options.maxModelRequests) {
    first.debug.trace.push({ index: first.debug.trace.length + 1, type: 'router', name: 'plan_ir_repair_skipped', output: { reason: 'insufficient_call_budget' } });
    return first;
  }

  // Retry concrete plan errors once, including contradictions found by final validation.
  const feedback = JSON.stringify({
    errors: first.validation.warnings,
    previousPlan: first.debug.trace.find((step) => step.name === 'plan_ir_planner')?.output,
  });
  const repairStartedAt = elapsedMs(startedAt);
  const remainingMs = options.deadlineMs === undefined ? Infinity : options.deadlineMs - Date.now();
  // Observed planner/validator rounds peaked at 13.8s; reserve 15s or twice the planner latency.
  if (remainingMs < Math.max(15_000, (first.debug.firstLlmResponseMs ?? repairStartedAt) * 2)) {
    first.debug.trace.push({ index: first.debug.trace.length + 1, type: 'router', name: 'plan_ir_repair_skipped', output: { reason: 'insufficient_request_budget', remainingMs } });
    return first;
  }
  const repaired = await runPlanIrAttempt(request, options, feedback);
  const previous = first.debug;
  attachRepairDebug(first, repaired, previous, startedAt, repairStartedAt, options);
  return repaired;
}

function isRepairablePlanAttempt(first: TemporalParseResponse, options: TemporalGraphOptions): boolean {
  const trace = first.debug?.trace;
  const plannerOutput = trace?.find((step) => step.name === 'plan_ir_planner')?.output as { planResult?: { outcome?: string } } | undefined;
  const outcome = plannerOutput?.planResult?.outcome;
  const rejectedCandidate = first.debug?.finalValidation;
  const hasCorrection = rejectedCandidate?.accepted === false && rejectedCandidate.missingOrContradictedSignals.length > 0;
  if (first.status !== 'failed' && !hasCorrection) return false;
  if ((options.maxAgentAttempts ?? DEFAULT_TEMPORAL_GRAPH_LIMITS.maxAgentAttempts) < 2) return false;
  return outcome === 'plans' || outcome === 'clarification';
}

function attachRepairDebug(
  first: TemporalParseResponse,
  repaired: TemporalParseResponse,
  previous: NonNullable<TemporalParseResponse['debug']>,
  startedAt: number,
  repairStartedAt: number,
  options: TemporalGraphOptions,
): void {
  const next = repaired.debug ?? {};
  repaired.debug = {
    ...next,
    agentAttempts: 2,
    toolPasses: (previous.toolPasses ?? 0) + (next.toolPasses ?? 0),
    ...(previous.firstLlmResponseMs === undefined ? {} : { firstLlmResponseMs: previous.firstLlmResponseMs }),
    ...(next.firstCandidateMs === undefined ? {} : { firstCandidateMs: repairStartedAt + next.firstCandidateMs }),
    finalResponseMs: elapsedMs(startedAt),
    trace: [
      ...previous.trace!,
      { index: 0, type: 'router' as const, name: 'plan_ir_repair_requested', output: { errors: first.validation.warnings } },
      ...(next.trace ?? []),
    ].map((step, index) => ({ ...step, index: index + 1 })),
  };
  attachModelUsageDebug(repaired,
    (previous.modelCalls ?? 0) + (next.modelCalls ?? 0),
    (previous.inputTokens ?? 0) + (next.inputTokens ?? 0),
    (previous.outputTokens ?? 0) + (next.outputTokens ?? 0),
    options.modelCost);
}

function recordPlanAmbiguity(
  modelPlanResult: TemporalPlanPlannerOutput,
  text: string,
  trace: TemporalAgentTraceStep[],
): TemporalPlanPlannerOutput {
  const planResult = groundBareClockPlanClarification(modelPlanResult, text);
  if (planResult !== modelPlanResult) {
    trace.push({
      index: trace.length + 1,
      type: 'router',
      name: 'plan_ir_ambiguity_guard',
      output: { outcome: planResult.outcome, clarificationQuestion: planResult.clarificationQuestion },
    });
  }
  return planResult;
}

async function runPlanIrAttempt(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
  repairFeedback?: string,
): Promise<TemporalParseResponse> {
  if (!options.openaiApiKey) {
    return responseFromFailedPlanIr('Plan IR requires an OpenAI API key.', [], 0, 0, 0);
  }

  const planStartedAt = nowMs();
  const modelName = options.openaiModel ?? DEFAULT_OPENAI_MODEL;
  const reasoningEffort = options.openaiReasoningEffort ?? DEFAULT_OPENAI_REASONING_EFFORT;
  const trace: TemporalAgentTraceStep[] = [];
  const agentContext = collectTemporalAgentContext(request);
  const langfuseHandler = await createLangfuseHandler(options, request);
  const callbacks = langfuseHandler === null ? undefined : [langfuseHandler];
  const { planner, verifier, compactSteps, decisions, traceOptions } = createPlanModels(
    options, options.openaiApiKey, modelName, reasoningEffort, repairFeedback !== undefined,
  );
  const system = planIrSystemPrompt(request, agentContext, compactSteps);
  const human = JSON.stringify({ text: request.text, calendarContext: request.calendarContext });
  let modelCalls = 1;
  let inputTokens = 0;
  let outputTokens = 0;

  let firstLlmResponseMs: number | undefined;
  let firstCandidateMs: number | undefined;
  const attachPlanDebug = (response: TemporalParseResponse) => {
    response.debug = response.debug ?? {};
    response.debug.model = modelName;
    response.debug.reasoningEffort = reasoningEffort;
    response.debug.trace = response.debug.trace ?? trace;
    if (firstLlmResponseMs !== undefined) {
      response.debug.firstLlmResponseMs = firstLlmResponseMs;
    }
    if (firstCandidateMs !== undefined) {
      response.debug.firstCandidateMs = firstCandidateMs;
    }
    response.debug.finalResponseMs = elapsedMs(planStartedAt);
    attachModelUsageDebug(response, modelCalls, inputTokens, outputTokens, options.modelCost);
    const traceId = getLangfuseTraceId(langfuseHandler);
    if (traceId !== undefined) {
      response.debug.langfuseTraceId = traceId;
    }
  };

  const llmStartedAt = nowMs();
  const plannerMessages = [
    new SystemMessage(system),
    new HumanMessage(human),
    ...(repairFeedback === undefined ? [] : [new HumanMessage(`The previous plan failed execution or validation. Correct the reported errors without dropping any input meaning. Reuse the existing operations; return no_plan if the meaning cannot be represented. Previous attempt: ${repairFeedback}`)]),
  ];
  const { parsed: structuredPlanResult, raw } = await planner.invoke(plannerMessages, {
    ...(callbacks === undefined ? {} : { callbacks }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    runName: 'temporal-plan-ir',
  });
  const modelPlanResult = TemporalPlanPlannerSchema.parse({
    ...structuredPlanResult,
    plans: structuredPlanResult.plans.map((plan) => ({
      ...plan,
      kind: plan.kind ?? undefined,
      steps: plan.steps.map(expandPlanStep),
    })),
  });
  const rawMessage = raw as AIMessage;
  const usage = modelUsageFromUnknown(rawMessage.usage_metadata ?? rawMessage.response_metadata);
  inputTokens += usage.inputTokens;
  outputTokens += usage.outputTokens;
  firstLlmResponseMs = elapsedMs(planStartedAt);
  trace.push({
    index: trace.length + 1,
    type: 'llm',
    name: 'plan_ir_planner',
    durationMs: elapsedMs(llmStartedAt),
    input: {
      messageCount: plannerMessages.length,
      ...traceOptions,
      systemPromptChars: system.length,
      totalMessageChars: plannerMessages.reduce((total, message) => total + contentChars(message.content), 0),
    },
    output: {
      planResult: summarizeValue(modelPlanResult),
      usage: summarizeValue(rawMessage.usage_metadata ?? rawMessage.response_metadata),
    },
  });

  const planResult = recordPlanAmbiguity(modelPlanResult, request.text, trace);

  const plans = (planResult.plans ?? []).map(normalizeTemporalPlan);
  const terminalResponse = responseBeforePlanExecution(planResult, plans, request, trace, 'agent+plan', langfuseHandler);
  if (terminalResponse !== undefined) {
    attachPlanDebug(terminalResponse);
    return terminalResponse;
  }

  const ambiguityPolicyResponse = await runPlanIrAmbiguityPolicy(
    planResult,
    request,
    options.implementations,
    options.features,
  );
  if (ambiguityPolicyResponse !== null) {
    attachPlanDebug(ambiguityPolicyResponse);
    return ambiguityPolicyResponse;
  }

  const executions = await Promise.all(plans.map((plan, index) => executeTemporalPlan(plan, index, request, options, true)));
  for (const execution of executions) {
    appendTrace(trace, execution.trace);
  }

  const toolPasses = executions.reduce((total, execution) => total + execution.toolPasses, 0);
  const selection: PlanSelection = { executions, planResult, trace, method: 'agent+plan', request, toolPasses, langfuseHandler };
  const result = selectPlannedInterpretation(selection, plans);
  firstCandidateMs = result.firstCandidateMs;
  if ('response' in result) {
    attachPlanDebug(result.response);
    return result.response;
  }

  const { candidate: selected, count } = result;
  return validatePlannedCandidate();

  async function checkSimpleShift(offsetMatched: boolean, recordUsage: NonNullable<TemporalGraphOptions['onModelUsage']>) {
    if (!decisions || count !== 1 || plans.length !== 1 || repairFeedback !== undefined) return;
    const program = checkedShift(request, selected.plan, selected.enriched, offsetMatched);
    if (!program) return;
    return verifyCheckedShift(request.text, program, options, trace, usage => {
      recordUsage(usage);
      options.onModelUsage?.(usage);
    });
  }

  async function validatePlannedCandidate(): Promise<TemporalParseResponse> {
    const offset = compactSteps || decisions ? validatePlanOffset(request, selected.enriched.candidate, trace) : undefined;
    if (offset?.matched === false) {
      const response = responseFromFailedPlanIr(offset.reason, trace, count, toolPasses, 1, getLangfuseTraceId(langfuseHandler));
      attachPlanDebug(response);
      return response;
    }
    const finalValidationStartedAt = nowMs();
    const recordUsage: NonNullable<TemporalGraphOptions['onModelUsage']> = usage => {
      modelCalls += 1;
      inputTokens += usage?.inputTokens ?? 0;
      outputTokens += usage?.outputTokens ?? 0;
    };
    const decision = await checkSimpleShift(offset?.matched === true, recordUsage);
    const finalValidation = decision ?? await validateFinalAnswer(
      verifier,
      request,
      selected.enriched,
      selected.plan.rationale,
      trace,
      callbacks,
      options.signal,
      recordUsage,
      compactSteps,
      decisions,
    );
    trace.push({
      index: trace.length + 1,
      type: 'final_validation',
      name: 'plan_ir_final_validation',
      durationMs: elapsedMs(finalValidationStartedAt),
      output: finalValidation,
    });
    if (!finalValidation.accepted) {
      const response = responseFromRejectedFinalValidation(
        selected.enriched,
        finalValidation,
        count,
        toolPasses,
        1,
        trace,
        'agent+plan',
        getLangfuseTraceId(langfuseHandler),
      );
      attachPlanDebug(response);
      return response;
    }

    const response = responseFromEnrichedCandidate(
      selected.enriched,
      'agent+plan',
      Math.min(0.9, Math.max(0.5, finalValidation.confidence, selected.plan.confidence)),
      selected.plan.rationale,
      count,
      toolPasses,
      1,
      trace,
      finalValidation,
      getLangfuseTraceId(langfuseHandler),
      request.text,
      selected.plan.presentationFormat ?? undefined,
    );
    attachPlanDebug(response);
    return response;
  }
}

type AttemptSelection = (CandidateSelection | { response: TemporalParseResponse }) & { firstCandidateMs: number | undefined };

function selectPlannedInterpretation(selection: PlanSelection, plans: TemporalPlan[]): AttemptSelection {
  const { executions, trace, toolPasses, langfuseHandler } = selection;
  const executionErrors = executions.map(execution => execution.error).filter((error): error is string => error !== undefined);
  if (executionErrors.length > 0) {
    const producedCount = executions.reduce((total, execution) => total + (execution.candidates?.length ?? 0) + (execution.ranges?.length ?? 0), 0);
    const response = responseFromFailedPlanIr(['Not all planned interpretations could be executed.', ...executionErrors].join(' '), trace, producedCount, toolPasses, 1, getLangfuseTraceId(langfuseHandler!));
    return { response, firstCandidateMs: undefined };
  }
  const selected = selectRange(selection, plans) ?? selectCandidate(selection);
  const firstCandidateMs = selected.count === 0 ? undefined : executions.reduce((min, execution) => {
    if (execution.firstCandidateMs === undefined) return min;
    return min === undefined ? execution.firstCandidateMs : Math.min(min, execution.firstCandidateMs);
  }, undefined as number | undefined);
  return { ...selected, firstCandidateMs };
}

export async function runEndpointPlanIrPath(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  const endpoint = options.planIrEndpoint;
  if (endpoint === undefined) {
    return responseFromFailedPlanIr('Plan IR endpoint is not configured.', [], 0, 0, 0);
  }

  const prompt = formatEndpointPlanPrompt(request, endpoint.instructionPreset, endpoint.promptFormat);
  const planningStartedAt = nowMs();
  let completion: EndpointCompletion;
  try {
    completion = await invokePlanIrEndpoint(endpoint, prompt, options.requestId, options.signal);
  } catch (error) {
    // Cancellation says nothing about endpoint warmth; transport, timeout, and HTTP failures do.
    if (!(error instanceof TemporalCancellationError)) {
      options.planIrEndpointObserver?.onFailure(errorMessage(error));
    }
    throw error;
  }
  // The model answered; a Plan-IR content parse failure below still means the endpoint is warm.
  options.planIrEndpointObserver?.onSuccess();
  const planningDurationMs = elapsedMs(planningStartedAt);
  let planResult: TemporalPlanPlannerOutput;
  try {
    planResult = parsePredictedPlanIr(completion.content);
  } catch (error) {
    throw new Error(`Endpoint Plan-IR parse failed: ${errorMessage(error)}. Content preview: ${completion.content.slice(0, 1000)}`);
  }

  const executionOptions: Pick<TemporalGraphOptions, 'features' | 'implementations'> & {
    method?: TemporalMethod;
    modelName?: string;
    planningDurationMs?: number;
  } = {
    implementations: options.implementations,
    method: 'agent+plan',
    modelName: endpoint.model,
    planningDurationMs,
  };
  if (options.features !== undefined) {
    executionOptions.features = options.features;
  }
  const response = await executeTemporalPlanPlannerOutput(
    planResult,
    request,
    executionOptions,
  );
  const llmTrace: TemporalAgentTraceStep = {
    index: 1,
    type: 'llm',
    name: 'local_endpoint_plan',
    durationMs: planningDurationMs,
    input: {
      endpoint: planIrEndpointUrl(endpoint),
      totalMessageChars: prompt.length,
      instructionPreset: endpoint.instructionPreset,
      api: endpoint.api,
      promptFormat: endpoint.promptFormat,
    },
    output: summarizeValue({ content: completion.content, finishReason: completion.finishReason, usage: completion.usage }),
  };
  response.debug = response.debug ?? {};
  response.debug.instructionPreset = endpoint.instructionPreset;
  response.debug.promptFormat = endpoint.promptFormat;
  response.debug.firstLlmResponseMs = planningDurationMs;
  const usage = modelUsageFromUnknown(completion.usage);
  attachModelUsageDebug(response, 1, usage.inputTokens, usage.outputTokens, options.modelCost);
  response.debug.trace = reindexTrace([llmTrace, ...(response.debug.trace ?? [])]);
  const validatedResponse = await applySemanticConsistencyGateIfConfigured(request, response, options, {
    solverStage: 'local_endpoint_plan_ir',
    modelName: endpoint.model,
    planResult,
    endpointCompletion: completion,
  });
  markRejectedEndpointPlan(planResult, validatedResponse);
  return validatedResponse;
}

function markRejectedEndpointPlan(planResult: TemporalPlanPlannerOutput, validatedResponse: TemporalParseResponse): void {
  // Only enriched candidates and ranges are counted, after validateCandidate or validateRange ran.
  if (planResult.outcome === 'plans' && validatedResponse.status === 'failed' &&
      !validatedResponse.validation.passed && (validatedResponse.debug?.candidateCount ?? 0) > 0) {
    validatedResponse.debug = { ...validatedResponse.debug, endpointPlanRejected: true };
  }
}
