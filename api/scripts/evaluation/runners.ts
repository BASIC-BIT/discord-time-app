import { SystemMessage, HumanMessage, type AIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { readFile } from 'node:fs/promises';
import { normalizeReasoningEffort } from '../../src/temporal/graph/model';
import * as z from 'zod';
import { parseTemporalExpression } from '../../src/temporal';
import { parseCalendarContext } from '../../src/temporal/deterministic';
import { executeTemporalPlanPlannerOutput } from '../../src/temporal/graph';
import { parsePredictedPlanIr } from '../../src/temporal/graph/endpoint-contract';
import { createDeterministicTemporalToolImplementations } from '../../src/temporal/tools';
import type { TemporalAgentTraceStep } from '../../src/temporal/types';
import { formatEndpointPlanPrompt, invokeOpenAiCompatibleEndpoint, endpointUrl, endpointTokenUsage } from './endpoint';
import { referenceInstant, timeZone, openaiApiKey, agentTimeoutMs, isTruthy, parseFiniteNumber } from './settings';
import type {
  TrainedPlanPrediction,
  EvalRunnerSpec,
  EvalExperimentSpec,
  TemporalEvalCase,
  EvalParsed,
  TrainedPlanSpec,
  EndpointPlanSpec,
  ModelSpec,
} from './types';

let trainedPlanPredictionCache: Promise<Map<string, TrainedPlanPrediction>> | undefined;

const SingleCallResponseSchema = z.object({
  status: z.enum(['resolved', 'needs_clarification', 'failed']),
  epoch: z.number().int().nullable(),
  suggestedFormatIndex: z.number().int().min(0).max(6).nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  alternatives: z.array(z.object({
    label: z.string(),
    epoch: z.number().int(),
  })),
});

export async function instructionPresetForCase(modelSpec: EvalRunnerSpec, caseId: string): Promise<string | undefined> {
  if (modelSpec.runner === 'endpoint_plan' || modelSpec.runner === 'routed_endpoint') {
    return modelSpec.instructionPreset;
  }
  if (modelSpec.runner === 'trained_plan') {
    try {
      return (await trainedPlanPredictionForCase(modelSpec, caseId)).instructionPreset;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function runEvalRunner(modelSpec: EvalRunnerSpec, experimentSpec: EvalExperimentSpec, evalCase: TemporalEvalCase): Promise<EvalParsed> {
  const caseReferenceInstant = evalCase.referenceInstant ?? referenceInstant;
  const caseTimeZone = evalCase.timeZone ?? timeZone;
  if (modelSpec.runner === 'deterministic') {
    return parseTemporalExpression({ text: evalCase.text, timeZone: caseTimeZone, referenceInstant: caseReferenceInstant, features: experimentSpec.featureFlags });
  }

  if (modelSpec.runner === 'trained_plan') {
    return runTrainedPlanPrediction(modelSpec, experimentSpec, evalCase);
  }

  if (modelSpec.runner === 'endpoint_plan') {
    return runEndpointPlanPrediction(modelSpec, experimentSpec, evalCase);
  }

  if (modelSpec.runner === 'routed_endpoint') {
    if (modelSpec.transport !== 'openai') {
      throw new Error('The production-routed endpoint runner currently requires an OpenAI-compatible HTTP endpoint.');
    }
    return parseTemporalExpression({
      text: evalCase.text,
      timeZone: caseTimeZone,
      referenceInstant: caseReferenceInstant,
      features: {
        deterministicPreflight: false,
        ordinalWeekdayGrammar: true,
        planIr: true,
        semanticConsistencyGate: false,
        discordReferenceRouting: true,
        discordReferenceShadow: false,
        ...experimentSpec.featureFlags,
      },
      planIrEndpoint: {
        baseUrl: modelSpec.baseUrl,
        model: modelSpec.model,
        ...(modelSpec.apiKey === undefined ? {} : { apiKey: modelSpec.apiKey }),
        instructionPreset: modelSpec.instructionPreset,
        api: modelSpec.api,
        promptFormat: modelSpec.promptFormat,
        maxTokens: modelSpec.maxTokens,
        timeoutMs: modelSpec.timeoutMs,
      },
      modelCost: evalModelCost(),
    });
  }

  if (modelSpec.runner === 'single_call') {
    return runSingleCallBaseline(modelSpec, experimentSpec, evalCase);
  }

  return parseTemporalExpression({
    text: evalCase.text,
    timeZone: caseTimeZone,
    referenceInstant: caseReferenceInstant,
    openaiApiKey: openaiApiKey!,
    openaiModel: modelSpec.model,
    openaiReasoningEffort: modelSpec.reasoningEffort,
    // Bound provider outages independently of the live relay's shorter deadline.
    signal: AbortSignal.timeout(agentTimeoutMs),
    features: experimentSpec.featureFlags,
    langfuse: { enabled: isTruthy(process.env['LANGFUSE_ENABLED']) },
    modelCost: evalModelCost(),
  });
}

async function runTrainedPlanPrediction(modelSpec: TrainedPlanSpec, experimentSpec: EvalExperimentSpec, evalCase: TemporalEvalCase): Promise<EvalParsed> {
  const prediction = await trainedPlanPredictionForCase(modelSpec, evalCase.id);
  if (prediction.error !== undefined) {
    throw new Error(prediction.error);
  }
  const predicted = parsePredictedPlanIr(prediction.predicted);
  const caseReferenceInstant = evalCase.referenceInstant ?? referenceInstant;
  const caseTimeZone = evalCase.timeZone ?? timeZone;
  const response = await executeTemporalPlanPlannerOutput(
    predicted,
    { text: evalCase.text, calendarContext: parseCalendarContext(caseTimeZone, caseReferenceInstant) },
    {
      ...planExecutionOptions(experimentSpec),
      method: 'agent+plan',
      modelName: prediction.model ?? modelSpec.model,
      planningDurationMs: prediction.predictionDurationMs,
    },
  );
  response.debug = response.debug ?? {};
  response.debug.reasoningEffort = modelSpec.reasoningEffort;
  response.debug.instructionPreset = prediction.instructionPreset;
  response.debug.featureFlags = experimentSpec.featureFlags;
  return response;
}

function planExecutionOptions(experimentSpec: EvalExperimentSpec) {
  return {
    implementations: createDeterministicTemporalToolImplementations(),
    features: experimentSpec.featureFlags,
    ...(openaiApiKey === undefined ? {} : {
      openaiApiKey,
      openaiModel: process.env['OPENAI_MODEL'] ?? 'gpt-5.5',
      openaiReasoningEffort: process.env['OPENAI_REASONING_EFFORT'] ?? 'low',
      langfuse: { enabled: isTruthy(process.env['LANGFUSE_ENABLED']) },
    }),
  };
}

async function runEndpointPlanPrediction(modelSpec: EndpointPlanSpec, experimentSpec: EvalExperimentSpec, evalCase: TemporalEvalCase): Promise<EvalParsed> {
  const caseReferenceInstant = evalCase.referenceInstant ?? referenceInstant;
  const caseTimeZone = evalCase.timeZone ?? timeZone;
  const prompt = formatEndpointPlanPrompt({
    text: evalCase.text,
    referenceInstant: caseReferenceInstant,
    timeZone: caseTimeZone,
  }, modelSpec.instructionPreset, modelSpec.promptFormat);
  const llmStartedAt = Date.now();
  const completion = await invokeOpenAiCompatibleEndpoint(modelSpec, prompt);
  const planningDurationMs = Date.now() - llmStartedAt;
  if (process.env['TEMPORAL_EVAL_DEBUG_CASE'] === evalCase.id) {
    console.log(`DEBUG ${evalCase.id} endpoint completion: ${completion.content}`);
  }
  let predicted: ReturnType<typeof parsePredictedPlanIr>;
  try {
    predicted = parsePredictedPlanIr(completion.content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Endpoint Plan-IR parse failed: ${message}. Content preview: ${completion.content.slice(0, 1000)}`);
  }
  const response = await executeTemporalPlanPlannerOutput(
    predicted,
    { text: evalCase.text, calendarContext: parseCalendarContext(caseTimeZone, caseReferenceInstant) },
    {
      ...planExecutionOptions(experimentSpec),
      method: 'agent+plan',
      modelName: modelSpec.model,
      planningDurationMs,
    },
  );
  const llmTrace: TemporalAgentTraceStep = {
    index: 1,
    type: 'llm',
    name: `${modelSpec.api}_endpoint_plan`,
    durationMs: planningDurationMs,
    input: {
      endpoint: endpointUrl(modelSpec),
      messageCount: modelSpec.api === 'chat' ? 1 : 0,
      systemPromptChars: 0,
      totalMessageChars: prompt.length,
      responseFormat: modelSpec.responseFormat,
      promptFormat: modelSpec.promptFormat,
    },
    output: {
      content: completion.content,
      finishReason: completion.finishReason,
      usage: completion.usage,
    },
  };
  response.debug = response.debug ?? {};
  response.debug.reasoningEffort = modelSpec.reasoningEffort;
  response.debug.instructionPreset = modelSpec.instructionPreset;
  response.debug.promptFormat = modelSpec.promptFormat;
  response.debug.featureFlags = experimentSpec.featureFlags;
  response.debug.firstLlmResponseMs = planningDurationMs;
  const usage = endpointTokenUsage(completion.usage);
  const modelCost = evalModelCost();
  response.debug.modelCalls = (response.debug.modelCalls ?? 0) + 1;
  response.debug.inputTokens = (response.debug.inputTokens ?? 0) + usage.inputTokens;
  response.debug.outputTokens = (response.debug.outputTokens ?? 0) + usage.outputTokens;
  response.debug.estimatedCostUsd = (response.debug.estimatedCostUsd ?? 0)
    + usage.inputTokens * modelCost.inputUsdPerMillionTokens / 1_000_000
    + usage.outputTokens * modelCost.outputUsdPerMillionTokens / 1_000_000
    + modelCost.fixedUsdPerCall;
  response.debug.costEstimateConfigured = modelCost.configured;
  response.debug.trace = reindexTrace([llmTrace, ...(response.debug.trace ?? [])]);
  return response;
}

async function runSingleCallBaseline(modelSpec: ModelSpec, experimentSpec: EvalExperimentSpec, evalCase: TemporalEvalCase): Promise<EvalParsed> {
  const startedAt = Date.now();
  const caseReferenceInstant = evalCase.referenceInstant ?? referenceInstant;
  const caseTimeZone = evalCase.timeZone ?? timeZone;
  const system = `Convert natural language temporal text into one exact timestamp or an explicit clarification request.

Return JSON matching the requested schema only.
Use epoch seconds for all timestamps.
Reference instant: ${caseReferenceInstant}
Time zone: ${caseTimeZone}
Discord format indexes: 0 short date, 1 long date, 2 short time, 3 long time, 4 short date/time, 5 long date/time, 6 relative.
If AM/PM, "next weekday", or another phrase is materially ambiguous, return needs_clarification with alternatives.
Do not call tools. Do not explain outside the schema.`;
  const human = JSON.stringify({ text: evalCase.text, referenceInstant: caseReferenceInstant, timeZone: caseTimeZone });
  const model = createChatModel(modelSpec.model, modelSpec.reasoningEffort).withStructuredOutput(
    SingleCallResponseSchema,
    { includeRaw: true },
  );
  const { parsed: result, raw } = await model.invoke([new SystemMessage(system), new HumanMessage(human)]);
  const durationMs = Date.now() - startedAt;
  const usage = (raw as AIMessage).usage_metadata;
  const inputTokens = usage?.input_tokens;
  const outputTokens = usage?.output_tokens;
  const modelCost = evalModelCost();
  const estimatedCostUsd = (inputTokens ?? 0) * modelCost.inputUsdPerMillionTokens / 1_000_000
    + (outputTokens ?? 0) * modelCost.outputUsdPerMillionTokens / 1_000_000
    + modelCost.fixedUsdPerCall;
  const parsed: EvalParsed = {
    status: result.status,
    confidence: result.confidence,
    method: 'single-call',
    debug: {
      model: modelSpec.model,
      reasoningEffort: modelSpec.reasoningEffort,
      featureFlags: experimentSpec.featureFlags,
      totalDurationMs: durationMs,
      agentDurationMs: durationMs,
      firstLlmResponseMs: durationMs,
      finalResponseMs: durationMs,
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      estimatedCostUsd,
      costEstimateConfigured: modelCost.configured,
      trace: [{
        index: 1,
        type: 'llm',
        name: 'single_call',
        durationMs,
        input: {
          messageCount: 2,
          systemPromptChars: system.length,
          totalMessageChars: system.length + human.length,
        },
        output: result,
      }],
    },
  };
  if (result.epoch !== null) {
    parsed.epoch = result.epoch;
  }
  if (result.suggestedFormatIndex !== null) {
    parsed.suggestedFormatIndex = result.suggestedFormatIndex;
  }
  if (result.status !== 'failed') {
    parsed.debug!.firstCandidateMs = durationMs;
  }
  if (result.alternatives.length > 0) {
    parsed.clarificationAlternatives = result.alternatives.map((alternative) => ({ epoch: alternative.epoch }));
  }
  return parsed;
}

function evalModelCost() {
  const configuredValues = [
    process.env['TEMPORAL_MODEL_INPUT_USD_PER_MILLION'],
    process.env['TEMPORAL_MODEL_OUTPUT_USD_PER_MILLION'],
    process.env['TEMPORAL_MODEL_FIXED_USD_PER_CALL'],
  ];
  return {
    inputUsdPerMillionTokens: parseFiniteNumber(configuredValues[0]) ?? 0,
    outputUsdPerMillionTokens: parseFiniteNumber(configuredValues[1]) ?? 0,
    fixedUsdPerCall: parseFiniteNumber(configuredValues[2]) ?? 0,
    configured: configuredValues.some((value) => value !== undefined && value.trim() !== ''),
  };
}

function reindexTrace(trace: TemporalAgentTraceStep[]): TemporalAgentTraceStep[] {
  return trace.map((step, index) => ({ ...step, index: index + 1 }));
}

function createChatModel(model: string, reasoningEffort: string): ChatOpenAI {
  if (model.startsWith('gpt-5') || model.startsWith('gpt-6')) {
    return new ChatOpenAI({ apiKey: openaiApiKey!, model, reasoning: { effort: normalizeReasoningEffort(reasoningEffort), summary: 'auto' }, useResponsesApi: true });
  }
  return new ChatOpenAI({ apiKey: openaiApiKey!, model, temperature: 0 });
}

async function trainedPlanPredictionForCase(modelSpec: TrainedPlanSpec, caseId: string): Promise<TrainedPlanPrediction> {
  trainedPlanPredictionCache ??= readTrainedPlanPredictions(modelSpec.predictionsPath);
  const predictions = await trainedPlanPredictionCache;
  const prediction = predictions.get(caseId);
  if (prediction === undefined) {
    throw new Error(`No trained Plan-IR prediction found for ${caseId} in ${modelSpec.predictionsPath}.`);
  }
  return prediction;
}

async function readTrainedPlanPredictions(path: string): Promise<Map<string, TrainedPlanPrediction>> {
  const rows = (await readFile(path, 'utf8'))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as TrainedPlanPrediction);
  const predictions = new Map<string, TrainedPlanPrediction>();
  for (const row of rows) {
    const key = row.caseId ?? row.id;
    if (key === undefined || key.length === 0) {
      throw new Error(`Trained Plan-IR prediction row is missing id/caseId in ${path}.`);
    }
    predictions.set(key, row);
  }
  return predictions;
}
