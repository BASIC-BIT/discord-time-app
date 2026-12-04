import { createDeterministicTemporalToolImplementations } from './tools';
import { parseCalendarContext } from './deterministic';
import { runTemporalCoalescingGraph, type TemporalGraphOptions } from './graph';
import type { TemporalFeatureFlags, TemporalModelCostConfig, TemporalParseResponse, TemporalPlanIrEndpointConfig } from './types';

export async function parseTemporalExpression(params: {
  text: string;
  timeZone: string;
  openaiApiKey?: string;
  openaiModel?: string;
  openaiReasoningEffort?: string;
  openaiFetch?: typeof fetch;
  langfuse?: TemporalGraphOptions['langfuse'];
  referenceInstant?: string;
  features?: TemporalFeatureFlags;
  planIrEndpoint?: TemporalPlanIrEndpointConfig;
  planIrEndpointObserver?: TemporalGraphOptions['planIrEndpointObserver'];
  modelCost?: TemporalModelCostConfig;
  requestId?: string;
  signal?: AbortSignal;
  deadlineMs?: number;
  onModelUsage?: TemporalGraphOptions['onModelUsage'];
}): Promise<TemporalParseResponse> {
  const implementations = createDeterministicTemporalToolImplementations();
  const options: TemporalGraphOptions = params.openaiApiKey === undefined
    ? { implementations }
    : { openaiApiKey: params.openaiApiKey, implementations };
  if (params.openaiFetch !== undefined) options.openaiFetch = params.openaiFetch;
  if (params.onModelUsage !== undefined) options.onModelUsage = params.onModelUsage;
  if (params.features !== undefined) {
    options.features = params.features;
  }
  if (params.planIrEndpoint !== undefined) {
    options.planIrEndpoint = params.planIrEndpoint;
  }
  if (params.planIrEndpointObserver !== undefined) {
    options.planIrEndpointObserver = params.planIrEndpointObserver;
  }
  if (params.modelCost !== undefined) {
    options.modelCost = params.modelCost;
  }
  if (params.requestId !== undefined) {
    options.requestId = params.requestId;
  }
  if (params.signal !== undefined) {
    options.signal = params.signal;
  }
  if (params.deadlineMs !== undefined) {
    options.deadlineMs = params.deadlineMs;
  }
  if (params.openaiModel !== undefined && 'openaiApiKey' in options) {
    options.openaiModel = params.openaiModel;
  }
  if (params.openaiReasoningEffort !== undefined && 'openaiApiKey' in options) {
    options.openaiReasoningEffort = params.openaiReasoningEffort;
  }
  if (params.langfuse !== undefined && 'openaiApiKey' in options) {
    options.langfuse = params.langfuse;
  }
  return runTemporalCoalescingGraph(
    {
      text: params.text,
      calendarContext: parseCalendarContext(params.timeZone, params.referenceInstant),
    },
    options,
  );
}
