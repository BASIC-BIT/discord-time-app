import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import * as z from 'zod';
import type { TemporalPlanPlannerOutput } from '../plan-ir';
import type {
  TemporalParseRequest,
  TemporalParseResponse,
  TemporalSemanticConsistencyGateResult,
  TemporalClarificationAlternative,
  Candidate,
} from '../types';
import { EXECUTOR_PRODUCT_CONVENTIONS } from './agent-prompts';
import {
  semanticConsistencyGateEnabled,
  uniqueStrings,
  nowMs,
  elapsedMs,
  errorMessage,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_REASONING_EFFORT,
  cleanUndefined,
  reindexTrace,
  type TemporalGraphOptions,
} from './graph-context';
import { candidateFromResponse } from './initial-parse';
import { createChatModel, createLangfuseHandler, summarizeValue } from './model';
import type { EndpointCompletion } from './plan-endpoint';
import { enrichCandidate, compactEnrichedCandidate } from './response';

const SemanticConsistencyGateSchema = z.object({
  decision: z.enum(['accept', 'reject', 'uncertain']),
  confidence: z.number().min(0).max(1),
  reasonCodes: z.array(z.string()).default([]),
  explanation: z.string(),
});
type SemanticConsistencyGateContext = {
  solverStage: string;
  modelName?: string;
  planResult?: TemporalPlanPlannerOutput;
  endpointCompletion?: EndpointCompletion;
};

export async function applySemanticConsistencyGateIfConfigured(
  request: TemporalParseRequest,
  response: TemporalParseResponse,
  options: TemporalGraphOptions,
  context: SemanticConsistencyGateContext,
): Promise<TemporalParseResponse> {
  if (!semanticConsistencyGateEnabled(options.features) || response.status === 'failed') {
    return response;
  }

  if (options.openaiApiKey === undefined) {
    response.debug = response.debug ?? {};
    response.debug.semanticConsistencyGate = {
      decision: 'uncertain',
      confidence: 0,
      reasonCodes: ['missing_openai_api_key'],
      explanation: 'Semantic Consistency Gate skipped because OPENAI_API_KEY is not configured.',
    };
    response.validation = {
      ...response.validation,
      warnings: uniqueStrings([...response.validation.warnings, 'Semantic Consistency Gate skipped because OPENAI_API_KEY is not configured.']),
    };
    return response;
  }

  const startedAt = nowMs();
  const packet = await buildSemanticConsistencyGatePacket(request, response, options, context);
  try {
    const gate = await runSemanticConsistencyGate(request, options, packet);
    appendSemanticConsistencyGateTrace(response, gate, packet, elapsedMs(startedAt));
    if (gate.decision === 'accept') {
      response.validation = {
        ...response.validation,
        checks: uniqueStrings([...response.validation.checks, 'semantic_consistency_gate']),
      };
      return response;
    }
    return responseFromSemanticConsistencyGateRejection(response, gate);
  } catch (error) {
    const gate: TemporalSemanticConsistencyGateResult = {
      decision: 'uncertain',
      confidence: 0,
      reasonCodes: ['gate_error'],
      explanation: `Semantic Consistency Gate failed: ${errorMessage(error)}`,
    };
    appendSemanticConsistencyGateTrace(response, gate, packet, elapsedMs(startedAt));
    return responseFromSemanticConsistencyGateRejection(response, gate);
  }
}

async function runSemanticConsistencyGate(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
  packet: Record<string, unknown>,
): Promise<TemporalSemanticConsistencyGateResult> {
  if (options.openaiApiKey === undefined) {
    throw new Error('OPENAI_API_KEY is required for the Semantic Consistency Gate.');
  }
  const modelName = options.openaiModel ?? DEFAULT_OPENAI_MODEL;
  const reasoningEffort = options.openaiReasoningEffort ?? DEFAULT_OPENAI_REASONING_EFFORT;
  const model = createChatModel(options.openaiApiKey, modelName, reasoningEffort, options.onModelUsage, options.openaiFetch);
  const validator = model.withStructuredOutput(SemanticConsistencyGateSchema);
  const langfuseHandler = await createLangfuseHandler(options, request);
  const callbacks = langfuseHandler === null ? undefined : [langfuseHandler];
  const result = await validator.invoke([
    new SystemMessage(`You are the Semantic Consistency Gate for a temporal parser.

Your job is to decide whether the solver output is semantically consistent with the original input and supplied deterministic facts.

Rules:
- Return accept only when the candidate or clarification alternatives preserve every material temporal signal in the original input.
- Return reject when the solver dropped, contradicted, guessed around, or overfit a date, weekday, clock, timezone, relative offset, or ambiguity signal.
- Return uncertain when the packet is insufficient to decide safely.
- Clarification alternatives can be accepted when they represent the materially plausible interpretations instead of choosing one silently.
- ${EXECUTOR_PRODUCT_CONVENTIONS}
- For date-like relative offsets using days, weeks, months, or years with no explicit clock time, the documented product convention is date precision at 12:00 PM local time. Do not reject those candidates solely because they do not preserve the reference clock time. Relative offsets using hours or minutes should preserve exact time arithmetic.
- A bare integer from 13 through 23 with no other meaningful tokens is a supported 24-hour clock shorthand in this product. It resolves to the next occurrence of that local hour, rolling forward to the next day if today's occurrence has passed. Do not reject that as generic day-of-month ambiguity. Bare 1 through 12 remains meridiem-ambiguous unless another explicit signal resolves it.
- Bare numeric "0" is a supported explicit Unix epoch-zero input when deterministic evidence shows epoch parsing. Do not reject it as an unsupported bare-number guess.
- Stable cultural clock phrases for leet time are supported. When the plan explicitly uses interpret_clock_phrase for leet/l33t/133t/1337 time, 13:37 is the intended clock and should not be rejected as unsupported inference.
- Do not repair the result, produce a new timestamp, rewrite Plan-IR, or suggest a better answer.
- Be stricter for a singular resolved timestamp than for a clarification response.`),
    new HumanMessage(JSON.stringify(packet)),
  ], {
    ...(callbacks === undefined ? {} : { callbacks }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    runName: 'semantic-consistency-gate',
  });
  return {
    decision: result.decision,
    confidence: result.confidence,
    reasonCodes: result.reasonCodes ?? [],
    explanation: result.explanation,
  };
}

async function buildSemanticConsistencyGatePacket(
  request: TemporalParseRequest,
  response: TemporalParseResponse,
  options: TemporalGraphOptions,
  context: SemanticConsistencyGateContext,
): Promise<Record<string, unknown>> {
  const candidate = response.status === 'resolved' && response.canonical !== undefined
    ? await enrichCandidate(candidateFromResponse(response), request, options.implementations)
    : undefined;
  const alternatives = await Promise.all((response.clarificationAlternatives ?? []).map(async (alternative) => {
    const enriched = await enrichCandidate(candidateFromAlternative(alternative), request, options.implementations);
    return cleanUndefined({
      label: alternative.label,
      epoch: alternative.epoch,
      suggestedFormatIndex: alternative.suggestedFormatIndex,
      confidence: alternative.confidence,
      method: alternative.method,
      canonical: alternative.canonical,
      assumptions: alternative.assumptions,
      facts: enriched.facts,
      formats: enriched.formats,
      deterministicValidation: enriched.validation,
    });
  }));

  return cleanUndefined({
    originalText: request.text,
    calendarContext: request.calendarContext,
    solver: cleanUndefined({
      stage: context.solverStage,
      model: context.modelName,
      method: response.method,
    }),
    planIr: context.planResult === undefined ? undefined : summarizeValue(context.planResult),
    endpointCompletion: context.endpointCompletion === undefined ? undefined : summarizeValue({ finishReason: context.endpointCompletion.finishReason, usage: context.endpointCompletion.usage }),
    result: cleanUndefined({
      status: response.status,
      epoch: response.epoch,
      suggestedFormatIndex: response.suggestedFormatIndex,
      confidence: response.confidence,
      canonical: response.canonical,
      assumptions: response.assumptions,
      ambiguity: response.ambiguity,
      validation: response.validation,
    }),
    candidate: candidate === undefined ? undefined : compactEnrichedCandidate(candidate),
    clarificationQuestion: response.clarificationQuestion,
    clarificationAlternatives: alternatives.length === 0 ? undefined : alternatives,
    trace: summarizeValue(response.debug?.trace ?? []),
  });
}

function candidateFromAlternative(alternative: TemporalClarificationAlternative): Candidate {
  return {
    id: `clarification_${alternative.epoch}`,
    isoInstant: alternative.canonical.isoInstant,
    zonedDateTime: alternative.canonical.zonedDateTime,
    timeZone: alternative.canonical.timeZone,
    precision: alternative.canonical.precision,
    assumptions: alternative.assumptions,
    provenance: 'explicit',
  };
}

function appendSemanticConsistencyGateTrace(
  response: TemporalParseResponse,
  gate: TemporalSemanticConsistencyGateResult,
  packet: Record<string, unknown>,
  durationMs: number,
): void {
  response.debug = response.debug ?? {};
  response.debug.semanticConsistencyGate = gate;
  response.debug.trace = reindexTrace([...(response.debug.trace ?? []), {
    index: 0,
    type: 'final_validation',
    name: 'semantic_consistency_gate',
    durationMs,
    input: summarizeValue(packet),
    output: gate,
  }]);
}

function responseFromSemanticConsistencyGateRejection(
  response: TemporalParseResponse,
  gate: TemporalSemanticConsistencyGateResult,
): TemporalParseResponse {
  const warning = `Semantic Consistency Gate ${gate.decision}: ${gate.explanation}`;
  const warnings = uniqueStrings([warning, ...gate.reasonCodes, ...response.validation.warnings]);
  const { epoch: _epoch, suggestedFormatIndex: _suggestedFormatIndex, canonical: _canonical, range: _range, kind: _kind, ...safeResponse } = response;
  return {
    ...safeResponse,
    status: response.clarificationAlternatives !== undefined && response.clarificationAlternatives.length > 1 ? 'needs_clarification' : 'failed',
    confidence: Math.min(response.confidence, gate.confidence, 0.3),
    ambiguity: uniqueStrings([warning, ...gate.reasonCodes, ...response.ambiguity]),
    validation: {
      passed: false,
      warnings,
      checks: uniqueStrings([...response.validation.checks, 'semantic_consistency_gate']),
    },
  };
}
