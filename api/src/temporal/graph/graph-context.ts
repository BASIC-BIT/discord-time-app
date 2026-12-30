import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { randomUUID } from 'node:crypto';
import type { TemporalToolImplementations } from '../tools';
import type {
  TemporalAgentTraceStep,
  TemporalParseRequest,
  EnrichedCandidate,
  AgentDecision,
  TemporalPlanIrEndpointConfig,
  TemporalModelCostConfig,
  TemporalFeatureFlags,
  TemporalParseResponse,
} from '../types';

export const DEFAULT_OPENAI_MODEL = 'gpt-5.5';
export const DEFAULT_OPENAI_REASONING_EFFORT = 'low';

export const DEFAULT_TEMPORAL_GRAPH_LIMITS = {
  maxAgentAttempts: 3,
  // Counts individual ToolMessages, not LLM round trips. Parallel tool calls
  // consume one budget unit per tool result.
  maxToolCalls: 20,
} as const;

export type LangfuseHandler = BaseCallbackHandler & { last_trace_id: string | null };
export type UnindexedTraceStep = Omit<TemporalAgentTraceStep, 'index'>;
export type LangfuseCallbackParams = {
  sessionId?: string;
  userId?: string;
  tags?: string[];
  traceMetadata?: Record<string, unknown>;
  baseUrl?: string;
};

export interface TemporalGraphState {
  request: TemporalParseRequest;
  agentAttempts: number;
  toolPasses: number;
  candidates: EnrichedCandidate[];
  finalizableCandidateIds: string[];
  decisions: AgentDecision[];
  validationFeedback: string[];
}

export interface TemporalGraphOptions {
  requestId?: string;
  signal?: AbortSignal;
  deadlineMs?: number;
  maxModelRequests?: number;
  onModelUsage?: (usage: { inputTokens: number; outputTokens: number } | null) => void;
  maxAgentAttempts?: number;
  maxToolCalls?: number;
  openaiApiKey?: string;
  openaiModel?: string;
  openaiReasoningEffort?: string;
  openaiFetch?: typeof fetch;
  planIrEndpoint?: TemporalPlanIrEndpointConfig;
  planIrEndpointObserver?: { onSuccess: () => void; onFailure: (error: string) => void };
  modelCost?: TemporalModelCostConfig;
  features?: TemporalFeatureFlags;
  langfuse?: {
    enabled: boolean;
    sessionId?: string;
    userId?: string;
    baseUrl?: string;
    tags?: string[];
  };
  implementations: TemporalToolImplementations;
}

export class TemporalCancellationError extends Error {
  constructor(message = 'Temporal parse was cancelled.') {
    super(message);
    this.name = 'AbortError';
  }
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new TemporalCancellationError();
  }
}

export function reindexTrace(trace: TemporalAgentTraceStep[]): TemporalAgentTraceStep[] {
  return trace.map((step, index) => ({ ...step, index: index + 1 }));
}

export function appendTrace(trace: TemporalAgentTraceStep[], entries: UnindexedTraceStep[]): void {
  for (const entry of entries) {
    trace.push({ index: trace.length + 1, ...entry });
  }
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function nowMs(): number {
  return Date.now();
}

export function elapsedMs(startedAt: number): number {
  return Math.max(0, nowMs() - startedAt);
}

export function attachTopLevelTiming(
  response: TemporalParseResponse,
  totalStartedAt: number,
  deterministicDurationMs?: number,
  agentDurationMs?: number,
  features?: TemporalFeatureFlags,
): void {
  ensureGenerationId(response);
  response.debug = response.debug ?? {};
  if (features !== undefined) {
    response.debug.featureFlags = compactFeatureFlags(features);
  }
  if (deterministicDurationMs !== undefined) {
    response.debug.deterministicDurationMs = deterministicDurationMs;
  }
  if (agentDurationMs !== undefined) {
    response.debug.agentDurationMs = agentDurationMs;
  }
  response.debug.totalDurationMs = elapsedMs(totalStartedAt);
}

function compactFeatureFlags(features: TemporalFeatureFlags): TemporalFeatureFlags {
  const compact: TemporalFeatureFlags = {};
  if (features.deterministicPreflight !== undefined) {
    compact.deterministicPreflight = features.deterministicPreflight;
  }
  if (features.ordinalWeekdayGrammar !== undefined) {
    compact.ordinalWeekdayGrammar = features.ordinalWeekdayGrammar;
  }
  if (features.planIr !== undefined) {
    compact.planIr = features.planIr;
  }
  if (features.compactPlanSteps !== undefined) compact.compactPlanSteps = features.compactPlanSteps;
  if (features.fastFirstPlan !== undefined) compact.fastFirstPlan = features.fastFirstPlan;
  if (features.fastServiceTier !== undefined) compact.fastServiceTier = features.fastServiceTier;
  if (features.decisionVerifier !== undefined) compact.decisionVerifier = features.decisionVerifier;
  if (features.semanticConsistencyGate !== undefined) {
    compact.semanticConsistencyGate = features.semanticConsistencyGate;
  }
  if (features.discordReferenceRouting !== undefined) {
    compact.discordReferenceRouting = features.discordReferenceRouting;
  }
  if (features.discordReferenceShadow !== undefined) {
    compact.discordReferenceShadow = features.discordReferenceShadow;
  }
  return compact;
}

export function planIrEnabled(features: TemporalFeatureFlags | undefined): boolean {
  return features?.planIr === true;
}

export function deterministicPreflightEnabled(features: TemporalFeatureFlags | undefined): boolean {
  return features?.deterministicPreflight !== false;
}

export function isExplicitUnixEpochZero(text: string): boolean {
  return /^\s*0+\s*$/.test(text);
}

export function semanticConsistencyGateEnabled(features: TemporalFeatureFlags | undefined): boolean {
  return features?.semanticConsistencyGate === true;
}

export function discordReferenceRoutingEnabled(features: TemporalFeatureFlags | undefined): boolean {
  return features?.discordReferenceRouting !== false;
}

export function shouldEscalateAfterSemanticConsistencyGate(response: TemporalParseResponse): boolean {
  const gate = response.debug?.semanticConsistencyGate;
  return gate !== undefined && gate.decision !== 'accept';
}

export function ensureGenerationId(response: TemporalParseResponse): void {
  response.generationId ??= `tp_${randomUUID()}`;
}

export function cleanUndefined<T extends Record<string, unknown>>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

export function epochSecondsToIso(epochSeconds: number | null | undefined): string {
  if (epochSeconds === undefined || epochSeconds === null) {
    throw new Error('Either isoInstant or epochSeconds is required.');
  }
  return new Date(epochSeconds * 1000).toISOString();
}
