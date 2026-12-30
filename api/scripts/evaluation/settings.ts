import type { TemporalFeatureFlags } from '../../src/temporal/types';
import type { ModelSpec, EvalRunnerSpec, EvalExperimentSpec, EndpointPlanSpec } from './types';

const defaultReferenceInstant = '2026-05-24T12:00:00Z';
const defaultTimeZone = 'America/New_York';
export let referenceInstant = defaultReferenceInstant;
export let timeZone = defaultTimeZone;
export let openaiApiKey: string | undefined;
export let requireEval = false;
export let modelSpecs: ModelSpec[] = [];
let trainedPlanPredictionsPath: string | undefined;
let trainedPlanModelName = 'trained-plan-ir';
export let baselineSpecs: EvalRunnerSpec[] = [];
export let experimentSpecs: EvalExperimentSpec[] = [];
export const agentTimeoutMs = 120_000;
export let outputPath: string | undefined;
export let evalInputOutputPath: string | undefined;
export let selectedCaseIds = new Set<string>();
export let limit: number | undefined;
export let offset = 0;
export let repeats = 1;
export let progressEvery: number | undefined;
export let blockingRunners = ['agent'];
export let includeExhaustiveRelativeOffsetEvals = false;
export let boundaryEnabled = false;
export let boundaryBaselineReportPath: string | undefined;

export function loadEvaluationSettings(): void {
  referenceInstant = process.env['TEMPORAL_EVAL_NOW'] ?? defaultReferenceInstant;
  timeZone = process.env['TEMPORAL_EVAL_TZ'] ?? defaultTimeZone;
  openaiApiKey = nonBlank(process.env['OPENAI_API_KEY']);
  requireEval = isTruthy(process.env['TEMPORAL_EVAL_REQUIRE_OPENAI']);
  modelSpecs = parseModelSpecs(process.env['TEMPORAL_EVAL_MODELS']);
  trainedPlanPredictionsPath = process.env['TEMPORAL_EVAL_TRAINED_PLAN_PREDICTIONS'];
  trainedPlanModelName = process.env['TEMPORAL_EVAL_TRAINED_PLAN_MODEL'] ?? 'trained-plan-ir';
  baselineSpecs = parseBaselineSpecs(process.env['TEMPORAL_EVAL_BASELINES']);
  experimentSpecs = parseExperimentSpecs(process.env['TEMPORAL_EVAL_EXPERIMENTS']);
  outputPath = process.env['TEMPORAL_EVAL_OUTPUT'];
  evalInputOutputPath = process.env['TEMPORAL_EVAL_EXPORT_INPUT'];
  selectedCaseIds = new Set(splitList(process.env['TEMPORAL_EVAL_CASE_IDS'] ?? ''));
  limit = parsePositiveInt(process.env['TEMPORAL_EVAL_LIMIT']);
  offset = parseNonNegativeInt(process.env['TEMPORAL_EVAL_OFFSET']) ?? 0;
  repeats = parsePositiveInt(process.env['TEMPORAL_EVAL_REPEATS']) ?? 1;
  progressEvery = parsePositiveInt(process.env['TEMPORAL_EVAL_PROGRESS_EVERY']);
  blockingRunners = splitList(process.env['TEMPORAL_EVAL_BLOCKING_RUNNERS'] ?? 'agent');
  includeExhaustiveRelativeOffsetEvals = isTruthy(process.env['TEMPORAL_EVAL_EXHAUSTIVE_RELATIVE_OFFSETS']);
  boundaryEnabled = isTruthy(process.env['TEMPORAL_EVAL_BOUNDARY']);
  boundaryBaselineReportPath = nonBlank(process.env['TEMPORAL_EVAL_BASELINE_REPORT']);
}

function parseExperimentSpecs(value: string | undefined): EvalExperimentSpec[] {
  const entries = splitSemicolonList(value);
  if (entries.length === 0) {
    return [{ label: 'default', featureFlags: {} }];
  }

  return entries.map((entry, index) => {
    const separator = entry.indexOf(':');
    const label = separator >= 0 ? entry.slice(0, separator).trim() : `experiment-${index + 1}`;
    const flagsText = separator >= 0 ? entry.slice(separator + 1).trim() : entry;
    return {
      label: label.length > 0 ? label : `experiment-${index + 1}`,
      featureFlags: parseFeatureFlags(flagsText),
    };
  });
}

function parseFeatureFlags(value: string): TemporalFeatureFlags {
  const flags: TemporalFeatureFlags = {};
  for (const assignment of splitList(value)) {
    const [rawName, rawValue] = assignment.split('=');
    if (rawName === undefined || rawValue === undefined) {
      throw new Error(`Feature flag assignment must be name=value: ${assignment}`);
    }
    flags[normalizeFeatureName(rawName)] = parseBooleanFlag(rawValue);
  }
  return flags;
}

function normalizeFeatureName(value: string): keyof TemporalFeatureFlags {
  const normalized = value.trim().toLowerCase().replace(/^temporal_feature_/, '').replace(/[-_]/g, '');
  if (normalized === 'ordinalweekdaygrammar') {
    return 'ordinalWeekdayGrammar';
  }
  if (normalized === 'deterministicpreflight') {
    return 'deterministicPreflight';
  }
  if (normalized === 'planir') {
    return 'planIr';
  }
  if (normalized === 'compactplansteps') return 'compactPlanSteps';
  if (normalized === 'fastfirstplan') return 'fastFirstPlan';
  if (normalized === 'fastservicetier') return 'fastServiceTier';
  if (normalized === 'decisionverifier') return 'decisionVerifier';
  if (normalized === 'semanticconsistencygate') {
    return 'semanticConsistencyGate';
  }
  if (normalized === 'discordreferencerouting') {
    return 'discordReferenceRouting';
  }
  if (normalized === 'discordreferenceshadow') {
    return 'discordReferenceShadow';
  }
  throw new Error(`Unknown temporal feature flag: ${value}`);
}

function parseBooleanFlag(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  throw new Error(`Feature flag value must be boolean-like, got: ${value}`);
}

function parseModelSpecs(value: string | undefined): ModelSpec[] {
  return splitList(value).map((entry) => {
    const [model, reasoningEffort] = entry.split(':');
    return {
      runner: 'agent',
      provider: 'openai',
      model: model ?? entry,
      reasoningEffort: reasoningEffort ?? process.env['OPENAI_REASONING_EFFORT'] ?? 'low',
    };
  });
}

function parseBaselineSpecs(value: string | undefined): EvalRunnerSpec[] {
  return splitList(value).map((entry) => {
    if (entry === 'deterministic') {
      return { runner: 'deterministic', provider: 'local', model: 'deterministic', reasoningEffort: 'none' };
    }

    if (entry === 'trained-plan') {
      if (trainedPlanPredictionsPath === undefined || trainedPlanPredictionsPath.trim() === '') {
        throw new Error('TEMPORAL_EVAL_TRAINED_PLAN_PREDICTIONS is required for TEMPORAL_EVAL_BASELINES=trained-plan.');
      }
      return {
        runner: 'trained_plan',
        provider: 'local',
        model: trainedPlanModelName,
        reasoningEffort: 'none',
        predictionsPath: trainedPlanPredictionsPath,
      };
    }

    if (entry === 'endpoint-plan') {
      return parseEndpointPlanSpec();
    }

    if (entry === 'routed-endpoint' || entry === 'routed_endpoint') {
      return { ...parseEndpointPlanSpec(), runner: 'routed_endpoint' };
    }

    const [kind, model, reasoningEffort] = entry.split(':');
    if ((kind === 'single' || kind === 'single-call') && model !== undefined && model.length > 0) {
      return {
        runner: 'single_call',
        provider: 'openai',
        model,
        reasoningEffort: reasoningEffort ?? process.env['OPENAI_REASONING_EFFORT'] ?? 'low',
      };
    }

    throw new Error(`Unknown TEMPORAL_EVAL_BASELINES entry: ${entry}`);
  });
}

function parseEndpointPlanSpec(): EndpointPlanSpec {
  const baseUrl = nonBlank(process.env['TEMPORAL_EVAL_ENDPOINT_BASE_URL']);
  if (baseUrl === undefined) {
    throw new Error('TEMPORAL_EVAL_ENDPOINT_BASE_URL is required for TEMPORAL_EVAL_BASELINES=endpoint-plan.');
  }
  const model = nonBlank(process.env['TEMPORAL_EVAL_ENDPOINT_MODEL']);
  if (model === undefined) {
    throw new Error('TEMPORAL_EVAL_ENDPOINT_MODEL is required for TEMPORAL_EVAL_BASELINES=endpoint-plan.');
  }
  return {
    runner: 'endpoint_plan',
    provider: process.env['TEMPORAL_EVAL_ENDPOINT_PROVIDER'] ?? 'openai-compatible',
    model,
    reasoningEffort: 'none',
    baseUrl,
    apiKey: nonBlank(process.env['TEMPORAL_EVAL_ENDPOINT_API_KEY']),
    api: parseEndpointApi(process.env['TEMPORAL_EVAL_ENDPOINT_API']),
    transport: parseEndpointTransport(process.env['TEMPORAL_EVAL_ENDPOINT_TRANSPORT'], process.env['TEMPORAL_EVAL_ENDPOINT_PROVIDER']),
    instructionPreset: parseEndpointInstructionPreset(process.env['TEMPORAL_EVAL_ENDPOINT_INSTRUCTION_PRESET']),
    promptFormat: parseEndpointPromptFormat(process.env['TEMPORAL_EVAL_ENDPOINT_PROMPT_FORMAT']),
    maxTokens: parsePositiveInt(process.env['TEMPORAL_EVAL_ENDPOINT_MAX_TOKENS']) ?? 512,
    temperature: parseFiniteNumber(process.env['TEMPORAL_EVAL_ENDPOINT_TEMPERATURE']) ?? 0,
    timeoutMs: parsePositiveInt(process.env['TEMPORAL_EVAL_ENDPOINT_TIMEOUT_MS']) ?? 30000,
    responseFormat: parseEndpointResponseFormat(process.env['TEMPORAL_EVAL_ENDPOINT_RESPONSE_FORMAT']),
    extraBody: parseOptionalJsonObject(process.env['TEMPORAL_EVAL_ENDPOINT_EXTRA_BODY'], 'TEMPORAL_EVAL_ENDPOINT_EXTRA_BODY'),
  };
}

function parseEndpointApi(value: string | undefined): EndpointPlanSpec['api'] {
  const normalized = value?.trim().toLowerCase() || 'chat';
  if (normalized === 'chat' || normalized === 'chat-completions' || normalized === 'chat_completions') {
    return 'chat';
  }
  if (normalized === 'completion' || normalized === 'completions') {
    return 'completions';
  }
  throw new Error(`TEMPORAL_EVAL_ENDPOINT_API must be chat or completions, got: ${value}`);
}

function parseEndpointTransport(value: string | undefined, provider: string | undefined): EndpointPlanSpec['transport'] {
  const normalized = value?.trim().toLowerCase();
  if (normalized === undefined || normalized === '') {
    return provider?.includes('runpod-peft') || provider?.includes('runpod-queue') ? 'runpod_queue' : 'openai';
  }
  if (normalized === 'openai' || normalized === 'openai-compatible' || normalized === 'http') {
    return 'openai';
  }
  if (normalized === 'runpod_queue' || normalized === 'runpod-queue' || normalized === 'runpod') {
    return 'runpod_queue';
  }
  throw new Error(`TEMPORAL_EVAL_ENDPOINT_TRANSPORT must be openai or runpod_queue, got: ${value}`);
}

function parseEndpointInstructionPreset(value: string | undefined): EndpointPlanSpec['instructionPreset'] {
  const normalized = value?.trim().toLowerCase() || 'minimal';
  if (normalized === 'detailed' || normalized === 'minimal') {
    return normalized;
  }
  throw new Error(`TEMPORAL_EVAL_ENDPOINT_INSTRUCTION_PRESET must be detailed or minimal, got: ${value}`);
}

function parseEndpointPromptFormat(value: string | undefined): EndpointPlanSpec['promptFormat'] {
  const normalized = value?.trim().toLowerCase() || 'custom';
  if (normalized === 'custom' || normalized === 'chat') {
    return normalized;
  }
  throw new Error(`TEMPORAL_EVAL_ENDPOINT_PROMPT_FORMAT must be custom or chat, got: ${value}`);
}

function parseEndpointResponseFormat(value: string | undefined): EndpointPlanSpec['responseFormat'] {
  const normalized = value?.trim().toLowerCase() || 'json_schema';
  if (normalized === 'none' || normalized === 'off') {
    return 'none';
  }
  if (normalized === 'json_schema' || normalized === 'response_format' || normalized === 'response-format') {
    return 'json_schema';
  }
  if (normalized === 'structured_outputs_json' || normalized === 'structured-output-json' || normalized === 'structured_outputs') {
    return 'structured_outputs_json';
  }
  throw new Error(`TEMPORAL_EVAL_ENDPOINT_RESPONSE_FORMAT must be none, json_schema, or structured_outputs_json, got: ${value}`);
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function splitSemicolonList(value: string | undefined): string[] {
  return (value ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseInteger(value: string | undefined, minimum: number): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum ? parsed : undefined;
}

export function parsePositiveInt(value: string | undefined): number | undefined {
  return parseInteger(value, 1);
}

export function parseNonNegativeInt(value: string | undefined): number | undefined {
  return parseInteger(value, 0);
}

export function parseFiniteNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseOptionalJsonObject(value: string | undefined, name: string): Record<string, unknown> | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') {
    return undefined;
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTruthy(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true' || value?.toLowerCase() === 'yes';
}

function nonBlank(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  return value;
}
