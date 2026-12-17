import { formatEndpointInputJson } from '../../src/temporal/graph';
import { ENDPOINT_PLAN_INSTRUCTION_PRESETS } from '../../src/temporal/graph/endpoint-contract';
import { TEMPORAL_PLAN_MAX_PLANS, TEMPORAL_PLAN_MAX_STEPS, PLAN_WEEKDAYS } from '../../src/temporal/plan-ir';
import { isJsonObject } from './settings';
import type { EndpointPlanSpec } from './types';

const CompactTemporalPlanPlannerJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['outcome', 'plans'],
  properties: {
    outcome: { type: 'string', enum: ['plans', 'clarification', 'no_plan'] },
    reason: { type: 'string' },
    clarificationQuestion: { type: ['string', 'null'] },
    plans: {
      type: 'array',
      maxItems: TEMPORAL_PLAN_MAX_PLANS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'steps'],
        properties: {
          kind: { type: 'string', enum: ['instant', 'time_range'] },
          format: { type: 'string', enum: ['d', 'D', 't', 'T', 'f', 'F', 'R'] },
          label: { type: 'string' },
          rationale: { type: 'string' },
          assumptions: { type: 'array', items: { type: 'string' } },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          finalStep: { type: ['integer', 'null'], minimum: 0 },
          startStep: { type: ['integer', 'null'], minimum: 0 },
          endStep: { type: ['integer', 'null'], minimum: 0 },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: TEMPORAL_PLAN_MAX_STEPS,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['op'],
              properties: {
                op: {
                  type: 'string',
                  enum: [
                    'resolve_calendar_query',
                    'resolve_weekday_anchor',
                    'resolve_holiday',
                    'resolve_clock_time',
                    'resolve_timezone',
                    'interpret_clock_phrase',
                    'shift_datetime',
                    'set_clock_time',
                    'combine_date_time',
                    'propose_candidate',
                  ],
                },
                query: { type: 'string' },
                text: { type: 'string' },
                options: {
                  type: 'array',
                  minItems: 2,
                  maxItems: 6,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['label', 'text'],
                    properties: {
                      label: { type: 'string', minLength: 1, maxLength: 48 },
                      text: { type: 'string', minLength: 1, maxLength: 48 },
                    },
                  },
                },
                holidayName: { type: 'string' },
                weekday: { type: 'string', enum: PLAN_WEEKDAYS },
                weekdayAnchor: { type: 'string', enum: ['upcoming', 'this', 'next', 'last', 'next_ambiguous', 'after_next_ambiguous'] },
                year: { type: 'integer', minimum: 1900, maximum: 2200 },
                baseStep: { type: 'integer', minimum: 0 },
                time: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['hour', 'minute'],
                  properties: {
                    hour: { type: 'integer', minimum: 0, maximum: 23 },
                    minute: { type: 'integer', minimum: 0, maximum: 59 },
                  },
                },
                timeStep: { type: 'integer', minimum: 0 },
                timeZoneStep: { type: 'integer', minimum: 0 },
                delta: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    years: { type: 'integer' },
                    months: { type: 'integer' },
                    weeks: { type: 'integer' },
                    days: { type: 'integer' },
                    hours: { type: 'integer' },
                    minutes: { type: 'integer' },
                  },
                },
                isoInstant: { type: 'string' },
                epochSeconds: { type: 'integer' },
                timeZone: { type: 'string' },
                precision: { type: 'string', enum: ['date', 'time', 'datetime', 'relative'] },
                assumptions: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  },
} as const;

export function endpointTokenUsage(usage: unknown): { inputTokens: number; outputTokens: number } {
  if (usage === null || typeof usage !== 'object') {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const record = usage as Record<string, unknown>;
  return {
    inputTokens: finiteUsageTokenCount(record['prompt_tokens'] ?? record['input_tokens']),
    outputTokens: finiteUsageTokenCount(record['completion_tokens'] ?? record['output_tokens']),
  };
}

function finiteUsageTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

type EndpointCompletion = {
  content: string;
  finishReason?: string;
  usage?: unknown;
};

export async function invokeOpenAiCompatibleEndpoint(modelSpec: EndpointPlanSpec, prompt: string): Promise<EndpointCompletion> {
  const queued = modelSpec.transport === 'runpod_queue';
  const service = queued ? 'RunPod queue' : 'Endpoint';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), modelSpec.timeoutMs);
  try {
    const payload = endpointPayload(modelSpec, prompt);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (modelSpec.apiKey !== undefined) {
      headers['Authorization'] = `Bearer ${modelSpec.apiKey}`;
    }
    const url = queued ? runPodQueueUrl(modelSpec) : endpointUrl(modelSpec);
    const request = queued ? { input: { openai_route: openAiRoute(modelSpec), openai_input: payload } } : payload;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    if (!response.ok) {
      throw new Error(`${service} returned HTTP ${response.status}: ${bodyText.slice(0, 1000)}`);
    }
    const body = queued ? runPodOutput(bodyText) : JSON.parse(bodyText) as OpenAiCompatibleResponse;
    return endpointCompletionFromResponse(body, modelSpec.api);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`${service} request timed out after ${modelSpec.timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

type RunPodQueueResponse = {
  status?: unknown;
  output?: unknown;
  error?: unknown;
};

function runPodOutput(bodyText: string): OpenAiCompatibleResponse {
  const body = JSON.parse(bodyText) as RunPodQueueResponse;
  if (body.status !== 'COMPLETED') {
    throw new Error(`RunPod queue returned status ${String(body.status)}: ${JSON.stringify(body.error ?? body).slice(0, 1000)}`);
  }
  if (!isJsonObject(body.output)) {
    throw new Error(`RunPod queue response did not include object output: ${JSON.stringify(body).slice(0, 1000)}`);
  }
  return body.output as OpenAiCompatibleResponse;
}

type OpenAiCompatibleResponse = {
  choices?: Array<{
    text?: unknown;
    finish_reason?: unknown;
    message?: {
      content?: unknown;
    };
  }>;
  usage?: unknown;
};

function endpointCompletionFromResponse(body: OpenAiCompatibleResponse, api: EndpointPlanSpec['api']): EndpointCompletion {
  const choice = body.choices?.[0];
  if (choice === undefined) {
    throw new Error('Endpoint response did not include choices[0].');
  }
  const content = api === 'chat' ? choice.message?.content : choice.text;
  if (typeof content !== 'string') {
    throw new Error(`Endpoint response did not include string ${api === 'chat' ? 'choices[0].message.content' : 'choices[0].text'}.`);
  }
  return {
    content: content.trim(),
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined,
    usage: body.usage,
  };
}

function endpointPayload(modelSpec: EndpointPlanSpec, prompt: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: modelSpec.model,
    temperature: modelSpec.temperature,
  };
  if (modelSpec.api === 'chat') {
    payload['messages'] = [{ role: 'user', content: prompt }];
    payload[modelSpec.model.startsWith('gpt-5') ? 'max_completion_tokens' : 'max_tokens'] = modelSpec.maxTokens;
  } else {
    payload['prompt'] = prompt;
    payload['max_tokens'] = modelSpec.maxTokens;
  }

  applyEndpointResponseFormat(payload, modelSpec.responseFormat);
  if (modelSpec.extraBody !== undefined) {
    Object.assign(payload, modelSpec.extraBody);
  }
  return payload;
}

function applyEndpointResponseFormat(payload: Record<string, unknown>, responseFormat: EndpointPlanSpec['responseFormat']): void {
  if (responseFormat === 'none') {
    return;
  }
  if (responseFormat === 'json_schema') {
    payload['response_format'] = {
      type: 'json_schema',
      json_schema: {
        name: 'compact_temporal_plan_ir',
        schema: CompactTemporalPlanPlannerJsonSchema,
      },
    };
    return;
  }
  payload['structured_outputs'] = {
    json: CompactTemporalPlanPlannerJsonSchema,
  };
}

export function endpointUrl(modelSpec: EndpointPlanSpec): string {
  if (modelSpec.transport === 'runpod_queue') {
    return runPodQueueUrl(modelSpec);
  }
  const baseUrl = modelSpec.baseUrl.replace(/\/+$/, '');
  const versionedBaseUrl = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  return `${versionedBaseUrl}/${modelSpec.api === 'chat' ? 'chat/completions' : 'completions'}`;
}

function openAiRoute(modelSpec: EndpointPlanSpec): '/v1/chat/completions' | '/v1/completions' {
  return modelSpec.api === 'chat' ? '/v1/chat/completions' : '/v1/completions';
}

function runPodQueueUrl(modelSpec: EndpointPlanSpec): string {
  const baseUrl = modelSpec.baseUrl.replace(/\/+$/, '');
  return `${baseUrl}/runsync`;
}

export function formatEndpointPlanPrompt(input: { text: string; referenceInstant: string; timeZone: string }, instructionPreset: EndpointPlanSpec['instructionPreset'], promptFormat: EndpointPlanSpec['promptFormat']): string {
  const instruction = ENDPOINT_PLAN_INSTRUCTION_PRESETS[instructionPreset];
  if (promptFormat === 'chat') {
    return `${instruction}\n\nInput:\n${formatEndpointInputJson(input)}`;
  }
  return `### Instruction:\n${instruction}\n\n### Input:\n${formatEndpointInputJson(input)}\n\n### Response:\n`;
}
