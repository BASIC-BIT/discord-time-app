import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import type { FastifyBaseLogger } from 'fastify';
import { createHmac } from 'node:crypto';
import { config } from './config';
import { db } from './database';
import type { TemporalParseResponse } from './temporal/types';

export function logParseResult(
  logger: FastifyBaseLogger,
  requestId: string,
  text: string,
  tz: string,
  parsed: TemporalParseResponse,
  hostedPlanRejected: boolean,
): void {
  const debug = parsed.debug ?? {};
  logger.info({
    requestId,
    inputTextHmac: hashInputText(text),
    inputLength: text.length,
    tz,
    status: parsed.status,
    generationId: parsed.generationId,
    method: parsed.method,
    epoch: parsed.epoch,
    confidence: parsed.confidence,
    route: debug.referenceRouting,
    timing: {
      deterministicDurationMs: debug.deterministicDurationMs,
      agentDurationMs: debug.agentDurationMs,
      firstCandidateMs: debug.firstCandidateMs,
      finalResponseMs: debug.finalResponseMs,
      totalDurationMs: debug.totalDurationMs,
    },
    model: debug.model,
    modelCalls: debug.modelCalls,
    inputTokens: debug.inputTokens,
    outputTokens: debug.outputTokens,
    estimatedCostUsd: debug.estimatedCostUsd,
    validationPassed: parsed.validation.passed,
    hostedPlanRejected,
    validationChecks: parsed.validation.checks,
    clarificationAlternativeCount: parsed.clarificationAlternatives?.length ?? 0,
  }, 'parse result');
}

export function logTemporalGeneration(text: string, timeZone: string, referenceInstant: string | undefined, parsed: TemporalParseResponse): void {
  if (parsed.generationId === undefined) {
    return;
  }

  const diagnostics = generationDiagnostics(parsed);
  const reference = generationReference(text, parsed);
  db.logGeneration({
    generationId: parsed.generationId,
    surface: 'api',
    flowVersion: 'temporal-cascade-v1',
    requestTimeZone: timeZone,
    referenceInstant: referenceInstant ?? new Date().toISOString(),
    inputTextHash: hashInputText(text),
    inputTextRetained: false,
    finalStatus: parsed.status,
    finalMethod: parsed.method,
    ...(parsed.epoch === undefined ? {} : { finalEpoch: parsed.epoch }),
    ...diagnostics,
    ...reference,
    ...generationModelUsage(parsed),
  });
}

function generationDiagnostics(parsed: TemporalParseResponse) {
  const errorClass = generationErrorClass(parsed);
  const firstCorrectDurationMs = parsed.debug?.firstCandidateMs ?? parsed.debug?.totalDurationMs;
  return {
    ...(parsed.debug?.candidateCount === undefined ? {} : { candidateCount: parsed.debug.candidateCount }),
    clarificationAlternativeCount: parsed.clarificationAlternatives?.length ?? 0,
    ...(parsed.debug?.totalDurationMs === undefined ? {} : { totalDurationMs: parsed.debug.totalDurationMs }),
    ...(firstCorrectDurationMs === undefined ? {} : { firstCorrectDurationMs }),
    ...(errorClass === undefined ? {} : { errorClass }),
  };
}

function generationReference(text: string, parsed: TemporalParseResponse) {
  const referenceRouting = parsed.debug?.referenceRouting;
  const classification = classifyDiscordTimestampInput(text);
  const legacyFirstMatchWouldResolve = classification.references.length > 0;
  const legacyFirstMatchWouldDiffer = legacyFirstMatchWouldResolve && (
    parsed.status !== 'resolved'
    || parsed.kind === 'time_range'
    || parsed.epoch !== classification.references[0]?.epochSeconds
  );

  return referenceRouting === undefined ? {} : {
      classifierVersion: referenceRouting.classifierVersion,
      route: referenceRouting.route,
      routeReason: referenceRouting.reason,
      referenceCount: referenceRouting.referenceCount,
      malformedCount: referenceRouting.malformedCount,
      contextClass: referenceRouting.contextClass,
      inputLengthBucket: referenceRouting.inputLengthBucket,
      shadow: referenceRouting.shadow,
      legacyFirstMatchWouldResolve,
      legacyFirstMatchWouldDiffer,
  };
}

function generationModelUsage(parsed: TemporalParseResponse) {
  const debug = parsed.debug ?? {};
  const planOperations = debug.trace?.filter((step) => step.type === 'tool').map((step) => step.name).join(',');
  return {
    ...(debug.model === undefined ? {} : { modelName: debug.model }),
    ...(planOperations === undefined || planOperations.length === 0 ? {} : { planOperations }),
    modelCalls: debug.modelCalls ?? 0,
    inputTokens: debug.inputTokens ?? 0,
    outputTokens: debug.outputTokens ?? 0,
    ...(debug.estimatedCostUsd === undefined ? {} : { estimatedCostUsd: debug.estimatedCostUsd }),
    costEstimateConfigured: debug.costEstimateConfigured ?? true,
    validationPassed: parsed.validation.passed,
    ...(debug.shortCircuitReason === undefined ? {} : { fallbackReason: debug.shortCircuitReason }),
  };
}

export function hashInputText(text: string): string {
  return `${config.telemetryHmacKeyId}:${createHmac('sha256', config.telemetryHmacKey).update(text, 'utf8').digest('hex')}`;
}

function generationErrorClass(parsed: TemporalParseResponse): string | undefined {
  if (parsed.status === 'resolved') {
    return undefined;
  }
  const message = parsed.ambiguity[0] ?? parsed.validation.warnings[0] ?? '';
  if (/Semantic Consistency Gate/i.test(message)) {
    return 'semantic_consistency_gate';
  }
  if (/No deterministic parse candidate/i.test(message)) {
    return 'no_deterministic_candidate';
  }
  if (/validation rejected/i.test(message)) {
    return 'validation_rejected';
  }
  if (parsed.status === 'needs_clarification') {
    return 'needs_clarification';
  }
  return 'parse_failed';
}
