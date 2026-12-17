import type { DiscordTimestampRoute, DiscordTimestampRouteReason } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalFeatureFlags, TemporalParseResponse } from '../../src/temporal/types';

export type ExpectedResolved = {
  status: 'resolved';
  kind?: 'time_range';
  epoch?: number;
  suggestedFormatIndex?: number;
  range?: ExpectedRange;
};

export type ExpectedClarification = {
  status: 'needs_clarification';
  alternativeEpochs?: number[];
  alternativeRanges?: ExpectedRange[];
};

export type ExpectedRange = {
  startEpoch: number;
  endEpoch: number;
  startFormatIndex?: number;
  endFormatIndex?: number;
};

export type ExpectedFailed = {
  status: 'failed';
};

export type TemporalEvalCase = {
  id: string;
  text: string;
  category: string;
  expected: ExpectedResolved | ExpectedClarification | ExpectedFailed;
  referenceInstant?: string;
  timeZone?: string;
  required?: boolean;
  routeOwnership?: 'classifier' | 'model';
  expectedRoute?: DiscordTimestampRoute;
  expectedRouteReason?: DiscordTimestampRouteReason;
};

export type ModelSpec = {
  runner: 'agent' | 'single_call' | 'deterministic';
  provider: 'openai';
  model: string;
  reasoningEffort: string;
};

type DeterministicSpec = {
  runner: 'deterministic';
  provider: 'local';
  model: 'deterministic';
  reasoningEffort: 'none';
};

export type TrainedPlanSpec = {
  runner: 'trained_plan';
  provider: 'local';
  model: string;
  reasoningEffort: 'none';
  predictionsPath: string;
};

export type EndpointPlanSpec = {
  runner: 'endpoint_plan';
  provider: string;
  model: string;
  reasoningEffort: 'none';
  baseUrl: string;
  apiKey?: string;
  api: 'chat' | 'completions';
  transport: 'openai' | 'runpod_queue';
  instructionPreset: 'detailed' | 'minimal';
  promptFormat: 'custom' | 'chat';
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  responseFormat: 'none' | 'json_schema' | 'structured_outputs_json';
  extraBody?: Record<string, unknown>;
};

type RoutedEndpointSpec = Omit<EndpointPlanSpec, 'runner'> & {
  runner: 'routed_endpoint';
};

export type EvalRunnerSpec = ModelSpec | DeterministicSpec | TrainedPlanSpec | EndpointPlanSpec | RoutedEndpointSpec;

export type EvalExperimentSpec = {
  label: string;
  featureFlags: TemporalFeatureFlags;
};

export type EvalParsed = {
  status: TemporalParseResponse['status'];
  kind?: TemporalParseResponse['kind'];
  epoch?: number;
  suggestedFormatIndex?: number;
  range?: TemporalParseResponse['range'];
  confidence: number;
  method: string;
  clarificationAlternatives?: Array<{ epoch: number; range?: TemporalParseResponse['range'] }>;
  debug?: TemporalParseResponse['debug'];
};

export type EvalResult = {
  experimentLabel: string;
  featureFlags: TemporalFeatureFlags;
  runner: EvalRunnerSpec['runner'];
  model: string;
  provider: string;
  reasoningEffort: string;
  caseId: string;
  repeat: number;
  text: string;
  category: string;
  required: boolean;
  passed: boolean;
  durationMs: number;
  status?: string;
  kind?: string;
  epoch?: number;
  suggestedFormatIndex?: number;
  range?: TemporalParseResponse['range'];
  confidence?: number;
  method?: string;
  referenceRoute?: string;
  referenceRouteReason?: string;
  expectedRoute?: string;
  expectedRouteReason?: string;
  routeOwnership: 'classifier' | 'model';
  classifierAgreement?: boolean;
  clientReferenceRoute?: string;
  clientReferenceRouteReason?: string;
  instructionPreset?: string;
  error?: string;
  mismatch?: string;
  failureResponse?: EvalParsed;
  clarificationAlternativeCount?: number;
  unsafeDiagnosticMismatch?: boolean;
  metrics?: {
    agentAttempts?: number;
    toolPasses?: number;
    totalDurationMs?: number;
    agentDurationMs?: number;
    deterministicDurationMs?: number;
    firstLlmResponseMs?: number;
    firstCandidateMs?: number;
    finalResponseMs?: number;
    llmDurationMs: number;
    toolDurationMs: number;
    finalValidationDurationMs: number;
    firstCorrectDisplayMs?: number;
    modelCalls?: number;
    inputTokens?: number;
    outputTokens?: number;
    estimatedCostUsd?: number;
    costEstimateConfigured?: boolean;
    llmTurns: number;
    toolCallCount: number;
    finalValidationCount: number;
    toolSequence: string[];
    toolCounts: Record<string, number>;
    maxSystemPromptChars: number;
    maxTotalMessageChars: number;
  };
};

export type TrainedPlanPrediction = {
  id?: string;
  caseId?: string;
  predicted?: unknown;
  predictionDurationMs?: number;
  model?: string;
  instructionPreset?: string;
  error?: string;
};
