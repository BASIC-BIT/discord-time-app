import { createDeterministicTemporalToolImplementations } from './tools';
import { parseCalendarContext } from './deterministic';
import { runTemporalCoalescingGraph, type TemporalGraphOptions } from './graph';
import type { TemporalFeatureFlags, TemporalModelCostConfig, TemporalParseResponse, TemporalPlanIrEndpointConfig } from './types';

type ParseTemporalParams = {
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
  maxModelRequests?: number;
  onModelUsage?: TemporalGraphOptions['onModelUsage'];
};

export async function parseTemporalExpression(params: ParseTemporalParams): Promise<TemporalParseResponse> {
  const implementations = createDeterministicTemporalToolImplementations();
  const options: TemporalGraphOptions = params.openaiApiKey === undefined
    ? { implementations }
    : { openaiApiKey: params.openaiApiKey, implementations };
  if (params.openaiFetch !== undefined) options.openaiFetch = params.openaiFetch;
  if (params.maxModelRequests !== undefined) options.maxModelRequests = params.maxModelRequests;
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
  if ('openaiApiKey' in options) configureOpenAi(options, params);
  return runTemporalCoalescingGraph(
    {
      text: params.text,
      calendarContext: parseCalendarContext(params.timeZone, params.referenceInstant),
    },
    options,
  );
}

function configureOpenAi(options: TemporalGraphOptions, params: ParseTemporalParams): void {
  if (params.openaiModel !== undefined) options.openaiModel = params.openaiModel;
  if (params.openaiReasoningEffort !== undefined) options.openaiReasoningEffort = params.openaiReasoningEffort;
  if (params.langfuse !== undefined) options.langfuse = params.langfuse;
}
