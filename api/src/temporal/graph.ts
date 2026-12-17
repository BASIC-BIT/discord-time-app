import { classifyDiscordTimestampInput, type DiscordTimestampClassification } from '@hammer-overlay/discord-timestamp-routing';
import { runAgentGraph } from './graph/agent';
import { runAmbiguityPolicy, responseFromAmbiguityPolicy } from './graph/ambiguity';
import {
  planIrEnabled,
  throwIfCancelled,
  nowMs,
  discordReferenceRoutingEnabled,
  deterministicPreflightEnabled,
  isExplicitUnixEpochZero,
  attachTopLevelTiming,
  elapsedMs,
  DEFAULT_TEMPORAL_GRAPH_LIMITS,
  shouldEscalateAfterSemanticConsistencyGate,
  TemporalCancellationError,
  errorMessage,
  type TemporalGraphState,
  type TemporalGraphOptions,
} from './graph/graph-context';
import {
  deterministicParse,
  deterministicShortCircuitBypassReason,
  shouldShortCircuitDeterministic,
  validateDeterministicResolvedResponse,
} from './graph/initial-parse';
import { attachModelUsageDebug } from './graph/model';
import { runPlanIrPath, runEndpointPlanIrPath } from './graph/plan-parser';
import { executeTemporalPlanPlannerOutput } from './graph/plan-results';
import { discordTimestamp } from './graph/response';
import { parseTemporalPlanPlannerOutput } from './plan-ir';
import type { TemporalParseRequest, TemporalParseResponse, TemporalFeatureFlags } from './types';

export {
  DEFAULT_TEMPORAL_GRAPH_LIMITS,
  type TemporalGraphState,
  type TemporalGraphOptions,
  TemporalCancellationError,
} from './graph/graph-context';
export { executeTemporalPlanPlannerOutput } from './graph/plan-results';
export { planIrEndpointUrl, formatEndpointInputJson } from './graph/plan-endpoint';

export function createInitialTemporalGraphState(request: TemporalParseRequest): TemporalGraphState {
  return {
    request,
    agentAttempts: 0,
    toolPasses: 0,
    candidates: [],
    finalizableCandidateIds: [],
    decisions: [],
    validationFeedback: [],
  };
}

type GraphRun = {
  request: TemporalParseRequest;
  options: TemporalGraphOptions;
  referenceRouting: DiscordTimestampClassification;
  totalStartedAt: number;
};

function availableAgentPath(options: TemporalGraphOptions): boolean {
  return options.openaiApiKey !== undefined || (planIrEnabled(options.features) && options.planIrEndpoint !== undefined);
}

export async function runTemporalCoalescingGraph(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  throwIfCancelled(options.signal);
  const totalStartedAt = nowMs();
  const hasAgentPath = availableAgentPath(options);
  const referenceRouting = classifyDiscordTimestampInput(request.text);
  const referenceRoutingEnabled = discordReferenceRoutingEnabled(options.features);
  const run: GraphRun = { request, options, referenceRouting, totalStartedAt };
  const forceSemanticReferencePath = referenceRouting.references.length > 0 && (
    referenceRouting.route === 'model'
    || (!referenceRoutingEnabled && referenceRouting.route === 'copied_prose')
  );
  const useDeterministicPreflight = !forceSemanticReferencePath && (
    deterministicPreflightEnabled(options.features)
    || !hasAgentPath
    || isExplicitUnixEpochZero(request.text)
  );

  const terminalReferenceResponse = responseFromTerminalReferenceRouting(referenceRouting);
  if (terminalReferenceResponse !== null) return finishRouting(run, terminalReferenceResponse);
  if (referenceRoutingEnabled && isDirectReference(referenceRouting)) {
    const direct = await executeDirectDiscordReferenceRoute(referenceRouting, request, options);
    return finishRouting(run, direct, direct.debug?.deterministicDurationMs);
  }

  if (!forceSemanticReferencePath) {
    const clarification = await checkAmbiguity(run);
    if (clarification !== null) return clarification;
  }

  const preflight = await prepareFallback(run, forceSemanticReferencePath, useDeterministicPreflight, hasAgentPath);
  if (preflight.complete) return preflight.response;
  return runModelPaths(run, preflight.response);
}

function isDirectReference({ route }: DiscordTimestampClassification): boolean {
  return route === 'direct_instant' || route === 'direct_range' || route === 'copied_prose';
}

function finishRouting(
  { referenceRouting, totalStartedAt, options }: GraphRun,
  response: TemporalParseResponse,
  deterministicMs?: number,
  agentMs?: number,
): TemporalParseResponse {
  attachReferenceRoutingDebug(response, referenceRouting, options.features);
  attachTopLevelTiming(response, totalStartedAt, deterministicMs, agentMs, options.features);
  return response;
}

async function checkAmbiguity(run: GraphRun): Promise<TemporalParseResponse | null> {
  const { options, request } = run;
  const ambiguityPolicyStartedAt = nowMs();
  throwIfCancelled(options.signal);
  const ambiguityPolicyResult = await runAmbiguityPolicy(request, options.implementations, options.features);
  if (ambiguityPolicyResult === null) return null;
  const response = responseFromAmbiguityPolicy(ambiguityPolicyResult, elapsedMs(ambiguityPolicyStartedAt));
  return finishRouting(run, response);
}

type Preflight = { response: TemporalParseResponse; complete: boolean };

async function prepareFallback(
  run: GraphRun,
  forceSemanticReferencePath: boolean,
  useDeterministicPreflight: boolean,
  hasAgentPath: boolean,
): Promise<Preflight> {
  const { referenceRouting, request, options } = run;
  if (forceSemanticReferencePath) {
    const response = responseFromUnresolvedReferenceRouting(referenceRouting);
    response.debug ??= {};
    response.debug.shortCircuitReason = 'discord_reference_semantic_residue';
    return { response, complete: false };
  }

  const response = await deterministicParse(request, options.implementations, options.features);
  if (!useDeterministicPreflight) {
    response.debug ??= {};
    response.debug.shortCircuitReason = 'deterministic_preflight_disabled';
    return { response, complete: false };
  }
  if (!hasAgentPath) {
    applyReferenceFormatPreference(response, referenceRouting);
    return { response: finishRouting(run, response), complete: true };
  }

  const bypassReason = deterministicShortCircuitBypassReason(request, response);
  if (shouldShortCircuitDeterministic(response) && bypassReason === undefined) {
    return finishDeterministicPreflight(run, response);
  }
  if (bypassReason !== undefined) {
    response.debug ??= {};
    response.debug.shortCircuitReason = bypassReason;
  }
  return { response, complete: false };
}

async function finishDeterministicPreflight(run: GraphRun, fallback: TemporalParseResponse): Promise<Preflight> {
  const { request, options, referenceRouting } = run;
  fallback.debug = fallback.debug ?? {};
  fallback.debug.shortCircuitReason = fallback.status === 'needs_clarification'
    ? 'deterministic_clarification_ready'
    : 'deterministic_resolved_validation_passed';
  if (fallback.status === 'resolved' && options.openaiApiKey !== undefined) {
    const validationStartedAt = nowMs();
    const validated = await validateDeterministicResolvedResponse(request, fallback, options);
    attachReferenceRoutingDebug(validated, referenceRouting, options.features);
    attachTopLevelTiming(validated, run.totalStartedAt, fallback.debug.deterministicDurationMs, elapsedMs(validationStartedAt), options.features);
    return { response: validated, complete: validated.status === 'resolved' || !planIrEnabled(options.features) };
  }
  applyReferenceFormatPreference(fallback, referenceRouting);
  return { response: finishRouting(run, fallback, fallback.debug.deterministicDurationMs), complete: true };
}

async function runModelPaths(run: GraphRun, fallback: TemporalParseResponse): Promise<TemporalParseResponse> {
  const { request, options } = run;
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_TEMPORAL_GRAPH_LIMITS.maxToolCalls;
  const agentStartedAt = nowMs();
  const finish = (response: TemporalParseResponse) => {
    attachReferenceRoutingDebug(response, run.referenceRouting, options.features);
    attachTopLevelTiming(response, run.totalStartedAt, fallback.debug?.deterministicDurationMs, elapsedMs(agentStartedAt), options.features);
    return response;
  };

  if (planIrEnabled(options.features)) {
    try {
      throwIfCancelled(options.signal);
      const planResult = options.planIrEndpoint === undefined
        ? await runPlanIrPath(request, options)
        : await runEndpointPlanIrPath(request, options);
      includeFallbackModelUsage(planResult, fallback, options);
      finish(planResult);
      if (!shouldEscalateAfterSemanticConsistencyGate(planResult) || options.openaiApiKey === undefined) {
        return planResult;
      }
      // The configured in-process model owns this retry. Its response determines the outcome.
    } catch (error) {
      return finish(modelFailureFallback(fallback, 'Plan-IR path', error));
    }
  }

  try {
    throwIfCancelled(options.signal);
    const agentResult = await runAgentGraph(request, options, maxToolCalls);
    if (agentResult) {
      return finish(agentResult);
    }
  } catch (error) {
    return finish(modelFailureFallback(fallback, 'Agent graph', error));
  }
  return finish(fallback);
}

function includeFallbackModelUsage(planResult: TemporalParseResponse, fallback: TemporalParseResponse, options: TemporalGraphOptions): void {
  if (fallback.debug?.modelCalls) {
    attachModelUsageDebug(planResult,
      fallback.debug.modelCalls + (planResult.debug?.modelCalls ?? 0),
      (fallback.debug.inputTokens ?? 0) + (planResult.debug?.inputTokens ?? 0),
      (fallback.debug.outputTokens ?? 0) + (planResult.debug?.outputTokens ?? 0),
      options.modelCost);
  }
}

function modelFailureFallback(fallback: TemporalParseResponse, stage: string, error: unknown): TemporalParseResponse {
  if (error instanceof TemporalCancellationError || (error instanceof Error && error.name === 'AbortError')) {
    throw error;
  }
  return {
    ...fallback,
    method: fallback.method === 'deterministic' ? 'fallback' : fallback.method,
    validation: {
      ...fallback.validation,
      warnings: [...fallback.validation.warnings, `${stage} failed; returned only the previously validated safe fallback: ${errorMessage(error)}`],
    },
  };
}

function responseFromTerminalReferenceRouting(
  classification: DiscordTimestampClassification,
): TemporalParseResponse | null {
  if (classification.route !== 'clarify' && classification.route !== 'reject') {
    return null;
  }
  const message = referenceRoutingMessage(classification);
  return {
    status: classification.route === 'clarify' ? 'needs_clarification' : 'failed',
    confidence: 0,
    method: 'fallback',
    assumptions: [],
    ambiguity: [message],
    validation: {
      passed: false,
      warnings: [message],
      checks: ['discord_reference_routing'],
    },
    ...(classification.route === 'clarify' ? { clarificationQuestion: message } : {}),
    debug: {
      candidateCount: 0,
      agentAttempts: 0,
      toolPasses: 0,
      trace: [{
        index: 1,
        type: 'router',
        name: 'discord_reference_terminal',
        output: {
          route: classification.route,
          reason: classification.reason,
        },
      }],
    },
  };
}

function responseFromUnresolvedReferenceRouting(
  classification: DiscordTimestampClassification,
): TemporalParseResponse {
  const message = classification.modelEligible
    ? 'Timestamp reference has meaningful surrounding language that requires semantic interpretation.'
    : 'Timestamp reference input is too long for safe semantic interpretation.';
  return {
    status: 'failed',
    confidence: 0,
    method: 'fallback',
    assumptions: [],
    ambiguity: [message],
    validation: {
      passed: false,
      warnings: [message],
      checks: ['discord_reference_semantic_residue'],
    },
    debug: {
      candidateCount: 0,
      agentAttempts: 0,
      toolPasses: 0,
      trace: [{
        index: 1,
        type: 'router',
        name: 'discord_reference_requires_semantic_path',
        output: {
          route: classification.route,
          reason: classification.reason,
        },
      }],
    },
  };
}

async function executeDirectDiscordReferenceRoute(
  classification: DiscordTimestampClassification,
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  const startedAt = nowMs();
  const [startReference, endReference] = classification.references;
  if (startReference === undefined) {
    return responseFromUnresolvedReferenceRouting(classification);
  }

  const isRange = classification.route === 'direct_range';
  const planResult = parseTemporalPlanPlannerOutput({
    outcome: 'plans',
    reason: 'Execute classifier-approved Discord timestamp references without semantic interpretation.',
    clarificationQuestion: null,
    plans: [{
      ...(isRange ? {
        kind: 'time_range',
        finalStep: null,
        startStep: 0,
        endStep: 1,
      } : {
        finalStep: 0,
      }),
      label: isRange ? 'Discord timestamp range' : 'Discord timestamp',
      rationale: 'Use only the exact classifier-approved timestamp reference operands.',
      assumptions: [],
      confidence: 1,
      steps: [
        {
          op: 'resolve_calendar_query',
          query: startReference.raw,
          precision: 'datetime',
        },
        ...(isRange && endReference !== undefined ? [{
          op: 'resolve_calendar_query' as const,
          query: endReference.raw,
          precision: 'datetime' as const,
        }] : []),
      ],
    }],
  });
  const response = await executeTemporalPlanPlannerOutput(planResult, request, {
    implementations: options.implementations,
    ...(options.features === undefined ? {} : { features: options.features }),
    method: 'deterministic',
    modelName: 'discord-reference-fast-path-v2',
  });
  if (response.status === 'resolved' && response.range !== undefined && endReference !== undefined) {
    response.range.start.suggestedFormatIndex = startReference.formatIndex;
    response.range.end.suggestedFormatIndex = endReference.formatIndex;
    response.range.discord = `${discordTimestamp(response.range.start.epoch, startReference.formatIndex)} - ${discordTimestamp(response.range.end.epoch, endReference.formatIndex)}`;
    response.suggestedFormatIndex = startReference.formatIndex;
    response.confidence = 1;
  } else if (response.status === 'resolved') {
    response.suggestedFormatIndex = startReference.formatIndex;
    response.confidence = 1;
  }
  response.debug = response.debug ?? {};
  response.debug.deterministicDurationMs = elapsedMs(startedAt);
  response.debug.shortCircuitReason = `discord_reference_${classification.route}`;
  return response;
}

function applyReferenceFormatPreference(
  response: TemporalParseResponse,
  classification: DiscordTimestampClassification,
): void {
  if (response.status !== 'resolved' || response.kind === 'time_range') {
    return;
  }
  if (classification.references.length === 1) {
    const reference = classification.references[0];
    if (reference !== undefined) {
      response.suggestedFormatIndex = (
        (reference.formatIndex === 0 || reference.formatIndex === 1)
        && classification.signals.includes('subday_duration')
      )
        ? 4
        : reference.formatIndex;
    }
  }
}

function attachReferenceRoutingDebug(
  response: TemporalParseResponse,
  classification: DiscordTimestampClassification,
  features?: TemporalFeatureFlags,
): void {
  response.debug = response.debug ?? {};
  response.debug.referenceRouting = {
    classifierVersion: classification.version,
    route: classification.route,
    reason: classification.reason,
    referenceCount: classification.references.length,
    malformedCount: classification.malformedCount,
    contextClass: classification.contextClass,
    signals: classification.signals,
    inputLengthBucket: classification.inputLengthBucket,
    modelEligible: classification.modelEligible,
    meaningfulResidue: classification.meaningfulResidue,
    legacyFirstMatchWouldResolve: classification.references.length > 0,
    shadow: features?.discordReferenceShadow === true,
  };
}

function referenceRoutingMessage(classification: DiscordTimestampClassification): string {
  switch (classification.reason) {
    case 'multiple_timestamps_without_relationship':
      return 'I found multiple Discord timestamps. Please say how they are related or choose one.';
    case 'invalid_timestamp_range':
      return 'The Discord timestamp range must end after it starts.';
    case 'unsupported_comparison':
      return 'I found a timestamp comparison, but this app currently returns only one timestamp or one time range.';
    case 'unsupported_scheduling':
      return 'I can calculate a timestamp, but I cannot create reminders or calendar events.';
    case 'unsupported_timezone_presentation':
      return 'Discord timestamps already display in each viewer’s local timezone. Please ask for a timestamp calculation instead of a timezone-only conversion.';
    case 'negated_or_corrected_reference':
      return 'The surrounding text appears to reject or correct this timestamp. Please provide the intended time explicitly.';
    case 'conditional_or_uncertain_reference':
      return 'The timestamp is conditional or uncertain. Please clarify which time should be used.';
    case 'ambiguous_code_or_url_context':
      return 'The timestamp appears inside code or a URL with other text. Please paste the timestamp or intended calculation by itself.';
    case 'malformed_timestamp_syntax':
      return 'The Discord timestamp syntax is malformed or outside the supported epoch range.';
    case 'input_too_long':
    case 'model_input_too_long':
      return 'The pasted text is too long to interpret safely. Please paste the relevant timestamp sentence.';
    default:
      return 'I could not safely determine how the surrounding text should affect this timestamp.';
  }
}
