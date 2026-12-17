import 'dotenv/config';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unsafeTemporalDiagnosticMismatch } from '../src/temporal/eval-safety';
import { buildEvaluationBoundary, printEvaluationBoundary } from './evaluation/boundary';
import { buildTemporalEvalCases, temporalEvalRouteOwnership } from './evaluation/cases';
import { instructionPresetForCase, runEvalRunner } from './evaluation/runners';
import { evaluateParsed, evaluateReferenceRoute, metricsFromResponse } from './evaluation/scoring';
import {
  loadEvaluationSettings,
  modelSpecs,
  baselineSpecs,
  evalInputOutputPath,
  referenceInstant,
  timeZone,
  experimentSpecs,
  agentTimeoutMs,
  outputPath,
  boundaryEnabled,
  boundaryBaselineReportPath,
  blockingRunners,
  selectedCaseIds,
  offset,
  limit,
  requireEval,
  openaiApiKey,
  repeats,
  progressEvery,
} from './evaluation/settings';
import { printSummary } from './evaluation/summary';
import type { TemporalEvalCase, EvalRunnerSpec, EvalResult, ModelSpec, EvalParsed, EvalExperimentSpec } from './evaluation/types';

export {
  type ExpectedResolved,
  type ExpectedClarification,
  type ExpectedRange,
  type ExpectedFailed,
  type TemporalEvalCase,
} from './evaluation/types';
export { temporalEvalRouteOwnership } from './evaluation/cases';

export let temporalEvalCases: TemporalEvalCase[] = buildTemporalEvalCases();

async function main() {
  loadEvaluationSettings();
  temporalEvalCases = buildTemporalEvalCases();
  const runnerSpecs: EvalRunnerSpec[] = [...modelSpecs, ...baselineSpecs];
  const cases = selectEvalCases();
  if (evalInputOutputPath !== undefined) {
    await writeEvalInputRows(cases, evalInputOutputPath);
  }
  if (!hasRunners(runnerSpecs)) return;

  const reportMetadata = { referenceInstant, timeZone, experiments: experimentSpecs, agentTimeoutMs };
  if (outputPath !== undefined) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(`${outputPath}.partial.jsonl`, `${JSON.stringify(reportMetadata)}\n`, 'utf8');
  }
  const results = await runEvaluation(runnerSpecs, cases);

  printSummary(results);
  const boundary = boundaryEnabled
    ? await buildEvaluationBoundary(results, boundaryBaselineReportPath, temporalEvalCases)
    : undefined;
  if (boundary !== undefined) {
    printEvaluationBoundary(boundary);
  }
  if (outputPath !== undefined) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(
      outputPath,
      `${JSON.stringify({
        ...reportMetadata,
        ...(boundary === undefined ? {} : { boundary }),
        results,
      }, null, 2)}\n`,
      'utf8',
    );
    console.log(`Wrote temporal eval results to ${outputPath}`);
  }

  if (boundary !== undefined && !boundary.passed) {
    process.exitCode = 1;
    return;
  }
  if (results.some((result) => result.required && !result.passed && blockingRunners.includes(result.runner))) {
    process.exitCode = 1;
  }
}

function selectEvalCases(): TemporalEvalCase[] {
  const excludedCategories = new Set(
    (process.env['TEMPORAL_EVAL_EXCLUDE_CATEGORIES'] ?? '')
      .split(',')
      .map((category) => category.trim())
      .filter((category) => category.length > 0),
  );
  const categoryFilteredCases = excludedCategories.size === 0
    ? temporalEvalCases
    : temporalEvalCases.filter((evalCase) => !excludedCategories.has(evalCase.category));
  const idFilteredCases = selectedCaseIds.size === 0
    ? categoryFilteredCases
    : categoryFilteredCases.filter((evalCase) => selectedCaseIds.has(evalCase.id));
  if (selectedCaseIds.size > 0) {
    const matchedIds = new Set(idFilteredCases.map((evalCase) => evalCase.id));
    const missingIds = [...selectedCaseIds].filter((caseId) => !matchedIds.has(caseId));
    if (missingIds.length > 0) {
      throw new Error(`TEMPORAL_EVAL_CASE_IDS did not match eval case(s): ${missingIds.join(', ')}`);
    }
  }
  const offsetCases = idFilteredCases.slice(offset);
  const cases = limit === undefined ? offsetCases : offsetCases.slice(0, limit);
  if (excludedCategories.size > 0) {
    console.log(`Excluded eval categories handled by a separate routed gate: ${[...excludedCategories].sort().join(', ')}`);
  }
  return cases;
}

function hasRunners(runnerSpecs: EvalRunnerSpec[]): boolean {
  if (runnerSpecs.length === 0) {
    if (requireEval) {
      throw new Error('TEMPORAL_EVAL_MODELS or TEMPORAL_EVAL_BASELINES is required when TEMPORAL_EVAL_REQUIRE_OPENAI=1.');
    }
    console.log('Skipping temporal model eval because TEMPORAL_EVAL_MODELS and TEMPORAL_EVAL_BASELINES are not configured.');
    return false;
  }

  if (runnerSpecs.some(requiresOpenAi) && openaiApiKey === undefined) {
    if (requireEval) {
      throw new Error('OPENAI_API_KEY is required when TEMPORAL_EVAL_REQUIRE_OPENAI=1.');
    }
    console.log('Skipping OpenAI temporal eval runners because OPENAI_API_KEY is not configured.');
  }
  return true;
}

async function runEvaluation(runnerSpecs: EvalRunnerSpec[], cases: TemporalEvalCase[]): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  for (const modelSpec of runnerSpecs.filter((spec) => !requiresOpenAi(spec) || openaiApiKey !== undefined)) {
    for (const experimentSpec of experimentSpecs) {
      for (const evalCase of cases) {
        for (let repeat = 1; repeat <= repeats; repeat += 1) {
          const result = await runCase(modelSpec, experimentSpec, evalCase, repeat);
          results.push(result);
          await recordProgress(result, results.length);
        }
      }
    }
  }
  return results;
}

async function recordProgress(result: EvalResult, count: number): Promise<void> {
  if (outputPath !== undefined) await appendFile(`${outputPath}.partial.jsonl`, `${JSON.stringify(result)}\n`, 'utf8');
  if (progressEvery !== undefined && count % progressEvery === 0) {
    console.log(
      `progress ${count}: ${result.runner}/${result.model} ${result.caseId} `
      + `${result.passed ? 'PASS' : 'FAIL'} ${result.durationMs}ms`,
    );
  }
}

function requiresOpenAi(modelSpec: EvalRunnerSpec): modelSpec is ModelSpec {
  return modelSpec.runner === 'agent' || modelSpec.runner === 'single_call';
}

function logCaseDebug(evalCase: TemporalEvalCase, parsed: EvalParsed): void {
  if (process.env['TEMPORAL_EVAL_DEBUG_CASE'] === evalCase.id) {
    console.log(`DEBUG ${evalCase.id} response: ${JSON.stringify(parsed, null, 2)}`);
    console.log(`DEBUG ${evalCase.id}: ${JSON.stringify(parsed.debug?.trace ?? [], null, 2)}`);
  }
}

async function runCase(modelSpec: EvalRunnerSpec, experimentSpec: EvalExperimentSpec, evalCase: TemporalEvalCase, repeat: number): Promise<EvalResult> {
  const startedAt = Date.now();
  const predictionInstructionPreset = await instructionPresetForCase(modelSpec, evalCase.id);
  const routeOwnership = temporalEvalRouteOwnership(evalCase);
  const metadata = {
    experimentLabel: experimentSpec.label,
    featureFlags: experimentSpec.featureFlags,
    runner: modelSpec.runner,
    model: modelSpec.model,
    provider: modelSpec.provider,
    reasoningEffort: modelSpec.reasoningEffort,
    caseId: evalCase.id,
    repeat,
    text: evalCase.text,
    category: evalCase.category,
    required: evalCase.required ?? true,
  };
  try {
    const parsed = await runEvalRunner(modelSpec, experimentSpec, evalCase);
    const durationMs = Date.now() - startedAt;
    const semanticMismatch = evaluateParsed(evalCase, parsed);
    const routeCheck = modelSpec.runner === 'routed_endpoint' && evalCase.expectedRoute !== undefined
      ? evaluateReferenceRoute(evalCase, parsed)
      : undefined;
    const mismatch = [semanticMismatch, routeCheck?.mismatch].filter((value): value is string => value !== undefined).join('; ') || undefined;
    logCaseDebug(evalCase, parsed);
    return {
      ...metadata,
      passed: mismatch === undefined,
      durationMs,
      status: parsed.status,
      kind: parsed.kind,
      epoch: parsed.epoch,
      suggestedFormatIndex: parsed.suggestedFormatIndex,
      range: parsed.range,
      confidence: parsed.confidence,
      method: parsed.method,
      ...routeMetrics(evalCase, parsed, routeOwnership, routeCheck),
      instructionPreset: parsed.debug?.instructionPreset ?? predictionInstructionPreset,
      mismatch,
      ...(mismatch === undefined ? {} : { failureResponse: parsed }),
      clarificationAlternativeCount: parsed.clarificationAlternatives?.length ?? 0,
      unsafeDiagnosticMismatch: unsafeTemporalDiagnosticMismatch(evalCase.expected, parsed),
      metrics: metricsFromResponse(parsed, evalCase, durationMs),
    };
  } catch (error) {
    return {
      ...metadata,
      passed: false,
      durationMs: Date.now() - startedAt,
      expectedRoute: evalCase.expectedRoute,
      expectedRouteReason: evalCase.expectedRouteReason,
      routeOwnership,
      instructionPreset: predictionInstructionPreset,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function routeMetrics(
  evalCase: TemporalEvalCase,
  parsed: EvalParsed,
  routeOwnership: EvalResult['routeOwnership'],
  routeCheck: ReturnType<typeof evaluateReferenceRoute> | undefined,
) {
  return {
    referenceRoute: parsed.debug?.referenceRouting?.route,
    referenceRouteReason: parsed.debug?.referenceRouting?.reason,
    expectedRoute: evalCase.expectedRoute,
    expectedRouteReason: evalCase.expectedRouteReason,
    routeOwnership,
    classifierAgreement: routeCheck?.classifierAgreement,
    clientReferenceRoute: routeCheck?.clientRoute,
    clientReferenceRouteReason: routeCheck?.clientReason,
  };
}

async function writeEvalInputRows(cases: TemporalEvalCase[], path: string): Promise<void> {
  const rows = cases.map((evalCase) => ({
    id: evalCase.id,
    split: 'holdout',
    category: evalCase.category,
    required: evalCase.required ?? true,
    input: {
      text: evalCase.text,
      referenceInstant: evalCase.referenceInstant ?? referenceInstant,
      timeZone: evalCase.timeZone ?? timeZone,
    },
    expected: evalCase.expected,
  }));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  console.log(`Wrote temporal eval model input rows to ${path}`);
}

const invokedModulePath = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
const currentModulePath = fileURLToPath(import.meta.url);
const invokedAsMain = invokedModulePath !== undefined
  && (process.platform === 'win32'
    ? invokedModulePath.toLocaleLowerCase('en-US') === currentModulePath.toLocaleLowerCase('en-US')
    : invokedModulePath === currentModulePath);

if (invokedAsMain) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
