import { AIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import type { TemporalParseRequest, TemporalAgentTraceStep, TemporalParseResponse, TemporalModelCostConfig } from '../types';
import {
  DEFAULT_OPENAI_MODEL,
  cleanUndefined,
  type TemporalGraphOptions,
  type LangfuseHandler,
  type LangfuseCallbackParams,
} from './graph-context';

export function createChatModel(
  apiKey: string, model: string, reasoningEffort: string,
  { onModelUsage: onUsage, openaiFetch, features }: Pick<TemporalGraphOptions, 'onModelUsage' | 'openaiFetch' | 'features'>,
): ChatOpenAI {
  const callbacks: ChatOpenAI['callbacks'] = onUsage === undefined ? [] : [{
    handleLLMEnd(output) {
      const generation = output.generations[0]?.[0];
      const usage = generation && 'message' in generation && generation.message instanceof AIMessage
        ? generation.message.usage_metadata : undefined;
      onUsage(usage === undefined ? null : modelUsageFromUnknown(usage));
    },
    handleLLMError() { onUsage(null); },
  }];
  if (model.startsWith('gpt-5') || model.startsWith('gpt-6')) {
    const fast = features?.fastServiceTier && model === 'gpt-6-luna';
    const reasoning = { effort: normalizeReasoningEffort(reasoningEffort), summary: 'auto' as const };
    return new ChatOpenAI({
      apiKey, model, callbacks, useResponsesApi: true, reasoning,
      // This SDK version does not recognize GPT-6 in its reasoning-model check.
      ...(model.startsWith('gpt-6') ? { modelKwargs: {
        reasoning,
        ...(fast ? { service_tier: 'fast' } : {}),
      } } : {}),
      ...(openaiFetch ? { configuration: { fetch: openaiFetch } } : {}),
      // The parser already has a bounded repair. Retrying a capped response
      // inside the SDK can repeatedly pay for the same incomplete plan.
      ...(openaiFetch || fast ? { maxRetries: 0 } : {}),
    });
  }
  if (openaiFetch) throw new Error('A guarded OpenAI request requires a Responses API model.');
  return new ChatOpenAI({ apiKey, model, callbacks, temperature: 0 });
}

export async function createLangfuseHandler(options: TemporalGraphOptions, request: TemporalParseRequest): Promise<LangfuseHandler | null> {
  if (options.langfuse?.enabled !== true) {
    return null;
  }
  const { CallbackHandler } = await import('@langfuse/langchain');
  const params: LangfuseCallbackParams = {
    tags: ['temporal-parse', ...(options.langfuse.tags ?? [])],
    traceMetadata: {
      timeZone: request.calendarContext.timeZone,
      referenceInstant: request.calendarContext.referenceInstant,
      model: options.openaiModel ?? DEFAULT_OPENAI_MODEL,
    },
  };
  if (options.langfuse.sessionId !== undefined) {
    params.sessionId = options.langfuse.sessionId;
  }
  if (options.langfuse.userId !== undefined) {
    params.userId = options.langfuse.userId;
  }
  if (options.langfuse.baseUrl !== undefined) {
    params.baseUrl = options.langfuse.baseUrl;
  }
  return new CallbackHandler(params) as LangfuseHandler;
}

export function getLangfuseTraceId(handler: LangfuseHandler | null): string | undefined {
  return handler?.last_trace_id ?? undefined;
}

export function normalizeReasoningEffort(effort: string): 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' {
  if (effort === 'none' || effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh') {
    return effort;
  }
  return 'low';
}

export function summarizeAiMessage(message: AIMessage): unknown {
  return cleanUndefined({
    content: summarizeValue(message.content),
    toolCalls: message.tool_calls?.map((call) => ({ name: call.name, args: summarizeValue(call.args), id: call.id })),
    reasoning: summarizeValue((message.additional_kwargs as { reasoning?: unknown }).reasoning),
    usage: summarizeValue(message.usage_metadata ?? message.response_metadata),
  });
}

export function countTraceSteps(trace: TemporalAgentTraceStep[], type: TemporalAgentTraceStep['type']): number {
  return trace.filter((step) => step.type === type).length;
}

export function modelUsageFromUnknown(value: unknown): { inputTokens: number; outputTokens: number } {
  if (typeof value !== 'object' || value === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const usage = value as Record<string, unknown>;
  return {
    inputTokens: firstFiniteNumber(usage, ['input_tokens', 'prompt_tokens', 'inputTokens']),
    outputTokens: firstFiniteNumber(usage, ['output_tokens', 'completion_tokens', 'outputTokens']),
  };
}

function firstFiniteNumber(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return Math.round(value);
    }
  }
  return 0;
}

export function attachModelUsageDebug(
  response: TemporalParseResponse,
  modelCalls: number,
  inputTokens: number,
  outputTokens: number,
  cost: TemporalModelCostConfig | undefined,
): void {
  response.debug = response.debug ?? {};
  response.debug.modelCalls = modelCalls;
  response.debug.inputTokens = inputTokens;
  response.debug.outputTokens = outputTokens;
  response.debug.costEstimateConfigured = cost?.configured === true;
  if (cost !== undefined) {
    response.debug.estimatedCostUsd = modelCalls * cost.fixedUsdPerCall
      + inputTokens * cost.inputUsdPerMillionTokens / 1_000_000
      + outputTokens * cost.outputUsdPerMillionTokens / 1_000_000;
  }
}

export function summarizeValue(value: unknown): unknown {
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 1200 ? `${value.slice(0, 1200)}...` : value;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 10).map(summarizeValue);
  }

  const record = value as Record<string, unknown>;
  if (isCandidateLike(record)) {
    return summarizeCandidateRecord(record);
  }
  if (isEnrichedCandidateLike(record)) {
    return summarizeEnrichedCandidateRecord(record);
  }
  if (Array.isArray(record['candidates'])) {
    return cleanUndefined({
      ...Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'candidates')),
      candidates: record['candidates'].map(summarizeValue),
    });
  }

  return cleanUndefined(Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, summarizeValue(entry)]),
  ));
}

function isCandidateLike(record: Record<string, unknown>): boolean {
  return typeof record['id'] === 'string' && typeof record['isoInstant'] === 'string' && typeof record['zonedDateTime'] === 'string';
}

function isEnrichedCandidateLike(record: Record<string, unknown>): boolean {
  return record['candidate'] !== undefined && typeof record['finalizable'] === 'boolean';
}

function summarizeCandidateRecord(record: Record<string, unknown>): Record<string, unknown> {
  return cleanUndefined({
    id: record['id'],
    isoInstant: record['isoInstant'],
    zonedDateTime: record['zonedDateTime'],
    timeZone: record['timeZone'],
    precision: record['precision'],
    provenance: record['provenance'],
    assumptions: record['assumptions'],
  });
}

function summarizeEnrichedCandidateRecord(record: Record<string, unknown>): Record<string, unknown> {
  return cleanUndefined({
    candidate: summarizeValue(record['candidate']),
    facts: summarizeValue(record['facts']),
    validation: summarizeValue(record['validation']),
    finalizable: record['finalizable'],
  });
}
