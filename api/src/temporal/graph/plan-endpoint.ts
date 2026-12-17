import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalPlanIrEndpointConfig, TemporalParseRequest, TemporalPlanIrInstructionPreset } from '../types';
import { ENDPOINT_PLAN_INSTRUCTION_PRESETS } from './endpoint-contract';
import { throwIfCancelled, TemporalCancellationError } from './graph-context';

export type EndpointCompletion = {
  content: string;
  finishReason?: string;
  usage?: unknown;
};

type OpenAiCompatibleCompletionResponse = {
  choices?: Array<{
    text?: unknown;
    finish_reason?: unknown;
    message?: {
      content?: unknown;
    };
  }>;
  usage?: unknown;
};

export async function invokePlanIrEndpoint(
  endpoint: TemporalPlanIrEndpointConfig,
  prompt: string,
  requestId?: string,
  parentSignal?: AbortSignal,
): Promise<EndpointCompletion> {
  throwIfCancelled(parentSignal);
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, endpoint.timeoutMs);
  try {
    const { headers, payload } = endpointRequest(endpoint, prompt, requestId);
    const response = await fetch(planIrEndpointUrl(endpoint), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    throwIfCancelled(parentSignal);
    if (!response.ok) {
      throw new Error(`Endpoint returned HTTP ${response.status}: ${bodyText.slice(0, 1000)}`);
    }
    return parseEndpointCompletion(endpoint, bodyText);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      if (requestId !== undefined) {
        await cancelPlanIrEndpointRequest(endpoint, requestId);
      }
      if (parentSignal?.aborted && !timedOut) {
        throw new TemporalCancellationError();
      }
      throw new Error(`Endpoint request timed out after ${endpoint.timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

function endpointRequest(endpoint: TemporalPlanIrEndpointConfig, prompt: string, requestId?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (requestId !== undefined) {
    headers['x-request-id'] = requestId;
  }
  if (endpoint.apiKey !== undefined) {
    headers['Authorization'] = `Bearer ${endpoint.apiKey}`;
  }
  const payload: Record<string, unknown> = {
    model: endpoint.model,
    max_tokens: endpoint.maxTokens,
    temperature: 0,
  };
  if (endpoint.api === 'chat') {
    payload['messages'] = [{ role: 'user', content: prompt }];
  } else {
    payload['prompt'] = prompt;
  }
  return { headers, payload };
}

function parseEndpointCompletion(endpoint: TemporalPlanIrEndpointConfig, bodyText: string): EndpointCompletion {
  const body = JSON.parse(bodyText) as OpenAiCompatibleCompletionResponse;
  const choice = body.choices?.[0];
  const content = endpoint.api === 'chat' ? choice?.message?.content : choice?.text;
  if (typeof content !== 'string') {
    throw new Error(`Endpoint response did not include ${endpoint.api === 'chat' ? 'choices[0].message.content' : 'choices[0].text'}: ${bodyText.slice(0, 1000)}`);
  }
  const completion: EndpointCompletion = {
    content: content.trim(),
  };
  if (choice !== undefined && typeof choice.finish_reason === 'string') {
    completion.finishReason = choice.finish_reason;
  }
  if (body.usage !== undefined) {
    completion.usage = body.usage;
  }
  return completion;
}

async function cancelPlanIrEndpointRequest(endpoint: TemporalPlanIrEndpointConfig, requestId: string): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (endpoint.apiKey !== undefined) {
    headers['Authorization'] = `Bearer ${endpoint.apiKey}`;
  }
  const baseUrl = endpoint.baseUrl.replace(/\/+$/, '');
  const versionedBaseUrl = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  try {
    await fetch(`${versionedBaseUrl}/cancel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ request_id: requestId }),
    });
  } catch {
    // Best effort: the original request is already locally aborted.
  }
}

export function planIrEndpointUrl(endpoint: Pick<TemporalPlanIrEndpointConfig, 'baseUrl' | 'api'>): string {
  const baseUrl = endpoint.baseUrl.replace(/\/+$/, '');
  const versionedBaseUrl = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  return `${versionedBaseUrl}/${endpoint.api === 'chat' ? 'chat/completions' : 'completions'}`;
}

export function formatEndpointPlanPrompt(request: TemporalParseRequest, instructionPreset: TemporalPlanIrInstructionPreset, promptFormat: TemporalPlanIrEndpointConfig['promptFormat']): string {
  const input = {
    referenceInstant: request.calendarContext.referenceInstant,
    text: request.text,
    timeZone: request.calendarContext.timeZone,
  };
  const instruction = ENDPOINT_PLAN_INSTRUCTION_PRESETS[instructionPreset];
  if (promptFormat === 'chat') {
    return `${instruction}\n\nInput:\n${formatEndpointInputJson(input)}`;
  }
  return `### Instruction:\n${instruction}\n\n### Input:\n${formatEndpointInputJson(input)}\n\n### Response:\n`;
}

export function formatEndpointInputJson(input: { referenceInstant: string; text: string; timeZone: string }): string {
  return stringifySortedJson({
    discordTimestampRouting: classifyDiscordTimestampInput(input.text),
    referenceInstant: input.referenceInstant,
    text: input.text,
    timeZone: input.timeZone,
  });
}

function stringifySortedJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stringifySortedJson(item)).join(', ')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}: ${stringifySortedJson(record[key])}`)
      .join(', ')}}`;
  }
  return JSON.stringify(value);
}
