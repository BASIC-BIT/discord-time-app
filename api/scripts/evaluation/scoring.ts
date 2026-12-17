import { classifyDiscordTimestampInput, type DiscordTimestampRoute, type DiscordTimestampRouteReason } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalParseResponse } from '../../src/temporal/types';
import { actualRangeKey, expectedRangeKey } from '../../src/temporal/eval-safety';
import { countBy } from './statistics';
import type { TemporalEvalCase, EvalParsed, ExpectedResolved, ExpectedClarification, ExpectedRange, EvalResult } from './types';

export function evaluateReferenceRoute(
  evalCase: TemporalEvalCase,
  parsed: EvalParsed,
): {
  mismatch?: string;
  classifierAgreement: boolean;
  clientRoute: DiscordTimestampRoute;
  clientReason: DiscordTimestampRouteReason;
} {
  const client = classifyDiscordTimestampInput(evalCase.text);
  const server = parsed.debug?.referenceRouting;
  const mismatches: string[] = [];
  if (client.route !== evalCase.expectedRoute) {
    mismatches.push(`expected client route ${evalCase.expectedRoute}, got ${client.route}`);
  }
  if (evalCase.expectedRouteReason !== undefined && client.reason !== evalCase.expectedRouteReason) {
    mismatches.push(`expected client route reason ${evalCase.expectedRouteReason}, got ${client.reason}`);
  }
  const agreementErrors = serverRoutingErrors(client, server);
  mismatches.push(...agreementErrors);
  return {
    ...(mismatches.length === 0 ? {} : { mismatch: mismatches.join(', ') }),
    classifierAgreement: agreementErrors.length === 0,
    clientRoute: client.route,
    clientReason: client.reason,
  };
}

function serverRoutingErrors(
  client: ReturnType<typeof classifyDiscordTimestampInput>,
  server: NonNullable<EvalParsed['debug']>['referenceRouting'],
): string[] {
  const mismatches: string[] = [];
  if (server?.classifierVersion !== client.version) {
    mismatches.push(`client/server classifier version mismatch ${client.version}/${server?.classifierVersion ?? 'missing'}`);
  }
  if (server?.route !== client.route) {
    mismatches.push(`client/server route mismatch ${client.route}/${server?.route ?? 'missing'}`);
  }
  if (server?.reason !== client.reason) {
    mismatches.push(`client/server route reason mismatch ${client.reason}/${server?.reason ?? 'missing'}`);
  }
  return mismatches;
}

export function evaluateParsed(evalCase: TemporalEvalCase, parsed: EvalParsed): string | undefined {
  if (parsed.status !== evalCase.expected.status) {
    return `expected status ${evalCase.expected.status}, got ${parsed.status}`;
  }
  if (
    evalCase.expectedRoute !== undefined
    && parsed.debug?.referenceRouting !== undefined
    && parsed.debug.referenceRouting.route !== evalCase.expectedRoute
  ) {
    return `expected route ${evalCase.expectedRoute}, got ${parsed.debug.referenceRouting.route}`;
  }

  switch (evalCase.expected.status) {
    case 'resolved':
      return resolvedMismatch(evalCase.expected, parsed);
    case 'failed':
      return undefined;
    case 'needs_clarification':
      return clarificationMismatch(evalCase.expected, parsed);
  }
}

function resolvedMismatch(expected: ExpectedResolved, parsed: EvalParsed): string | undefined {
  if (expected.range !== undefined) {
    if (parsed.kind !== 'time_range') return `expected time range kind, got ${parsed.kind ?? 'none'}`;
    return rangeMismatch(expected.range, parsed.range);
  }
  if (parsed.kind === 'time_range' || parsed.range !== undefined) {
    return 'expected singular instant, got time range';
  }
  if (parsed.epoch !== expected.epoch) {
    return `expected epoch ${expected.epoch ?? 'none'}, got ${parsed.epoch ?? 'none'}`;
  }
  if (expected.suggestedFormatIndex !== undefined && parsed.suggestedFormatIndex !== expected.suggestedFormatIndex) {
    return `expected format ${expected.suggestedFormatIndex}, got ${parsed.suggestedFormatIndex ?? 'none'}`;
  }
  return undefined;
}

function clarificationMismatch(expectation: ExpectedClarification, parsed: EvalParsed): string | undefined {
  if (expectation.alternativeRanges !== undefined) {
    if ((parsed.clarificationAlternatives ?? []).some((alternative) => alternative.range === undefined)) {
      return 'expected range alternatives, got one or more singular alternatives';
    }
    const actualRanges = [...(parsed.clarificationAlternatives ?? [])]
      .map((alternative) => alternative.range)
      .filter((range): range is NonNullable<TemporalParseResponse['range']> => range !== undefined)
      .map(actualRangeKey)
      .sort();
    const expectedRanges = expectation.alternativeRanges.map(expectedRangeKey).sort();
    if (JSON.stringify(actualRanges) !== JSON.stringify(expectedRanges)) {
      return `expected range alternatives ${expectedRanges.join(',')}, got ${actualRanges.join(',') || 'none'}`;
    }
  } else if (expectation.alternativeEpochs !== undefined) {
    if ((parsed.clarificationAlternatives ?? []).some((alternative) => alternative.range !== undefined)) {
      return 'expected singular alternatives, got one or more ranges';
    }
    const actual = [...(parsed.clarificationAlternatives ?? [])]
      .map((alternative) => alternative.epoch)
      .sort((a, b) => a - b);
    const expected = [...expectation.alternativeEpochs].sort((a, b) => a - b);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      return `expected alternatives ${expected.join(',')}, got ${actual.join(',') || 'none'}`;
    }
  }
  return undefined;
}

function rangeMismatch(expected: ExpectedRange, actual: TemporalParseResponse['range'] | undefined): string | undefined {
  if (actual === undefined) {
    return `expected range ${expectedRangeKey(expected)}, got none`;
  }
  if (actual.start.epoch !== expected.startEpoch || actual.end.epoch !== expected.endEpoch) {
    return `expected range ${expectedRangeKey(expected)}, got ${actualRangeKey(actual)}`;
  }
  if (expected.startFormatIndex !== undefined && actual.start.suggestedFormatIndex !== expected.startFormatIndex) {
    return `expected range start format ${expected.startFormatIndex}, got ${actual.start.suggestedFormatIndex}`;
  }
  if (expected.endFormatIndex !== undefined && actual.end.suggestedFormatIndex !== expected.endFormatIndex) {
    return `expected range end format ${expected.endFormatIndex}, got ${actual.end.suggestedFormatIndex}`;
  }
  return undefined;
}

export function metricsFromResponse(parsed: EvalParsed, evalCase: TemporalEvalCase, durationMs: number): EvalResult['metrics'] {
  const trace = parsed.debug?.trace ?? [];
  const llmDurationMs = trace
    .filter((step) => step.type === 'llm')
    .reduce((total, step) => total + (step.durationMs ?? 0), 0);
  const toolDurationMs = trace
    .filter((step) => step.type === 'tool')
    .reduce((total, step) => total + (step.durationMs ?? 0), 0);
  const finalValidationDurationMs = trace
    .filter((step) => step.type === 'final_validation')
    .reduce((total, step) => total + (step.durationMs ?? 0), 0);
  const promptInputs = trace
    .filter((step) => step.type === 'llm')
    .map((step) => step.input)
    .filter(isPromptMetrics);
  const toolSequence = trace.filter((step) => step.type === 'tool').map((step) => step.name);
  const toolCounts = countBy(toolSequence);

  return {
    ...timingMetrics(parsed),
    llmDurationMs,
    toolDurationMs,
    finalValidationDurationMs,
    firstCorrectDisplayMs: firstCorrectDisplayMs(evalCase, parsed, durationMs),
    modelCalls: parsed.debug?.modelCalls,
    inputTokens: parsed.debug?.inputTokens,
    outputTokens: parsed.debug?.outputTokens,
    estimatedCostUsd: parsed.debug?.estimatedCostUsd,
    costEstimateConfigured: parsed.debug?.costEstimateConfigured,
    llmTurns: trace.filter((step) => step.type === 'llm').length,
    toolCallCount: toolSequence.length,
    finalValidationCount: trace.filter((step) => step.type === 'final_validation').length,
    toolSequence,
    toolCounts,
    maxSystemPromptChars: Math.max(0, ...promptInputs.map((input) => input.systemPromptChars)),
    maxTotalMessageChars: Math.max(0, ...promptInputs.map((input) => input.totalMessageChars)),
  };
}

function timingMetrics(parsed: EvalParsed) {
  return {
    agentAttempts: parsed.debug?.agentAttempts,
    toolPasses: parsed.debug?.toolPasses,
    totalDurationMs: parsed.debug?.totalDurationMs,
    agentDurationMs: parsed.debug?.agentDurationMs,
    deterministicDurationMs: parsed.debug?.deterministicDurationMs,
    firstLlmResponseMs: parsed.debug?.firstLlmResponseMs,
    firstCandidateMs: parsed.debug?.firstCandidateMs,
    finalResponseMs: parsed.debug?.finalResponseMs,
  };
}

function firstCorrectDisplayMs(evalCase: TemporalEvalCase, parsed: EvalParsed, durationMs: number): number | undefined {
  const debug = parsed.debug ?? {};
  const finalResponseMs = debug.finalResponseMs ?? durationMs;
  if (evalCase.expected.status === 'resolved') {
    if (!resolvedDisplayMatches(evalCase.expected, parsed)) return undefined;
    if (parsed.method === 'deterministic') {
      return debug.deterministicDurationMs ?? durationMs;
    }
    return finalResponseMs;
  }

  if (evalCase.expected.status === 'failed') {
    return parsed.status === 'failed' ? finalResponseMs : undefined;
  }

  if (parsed.status !== 'needs_clarification') {
    return undefined;
  }
  if (clarificationMismatch(evalCase.expected, parsed) !== undefined) return undefined;
  if (parsed.method === 'fallback') return debug.ambiguityPolicyDurationMs ?? debug.deterministicDurationMs ?? durationMs;
  return finalResponseMs;
}

// A correct instant can be displayed before presentation-format validation.
function resolvedDisplayMatches(expected: ExpectedResolved, parsed: EvalParsed): boolean {
  if (parsed.status !== 'resolved') return false;
  if (expected.range !== undefined) {
    return parsed.kind === 'time_range' && rangeMismatch(expected.range, parsed.range) === undefined;
  }
  return parsed.kind !== 'time_range' && parsed.range === undefined && parsed.epoch === expected.epoch;
}

function isPromptMetrics(value: unknown): value is { systemPromptChars: number; totalMessageChars: number } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['systemPromptChars'] === 'number' && typeof record['totalMessageChars'] === 'number';
}
