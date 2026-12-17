import { readFile } from 'node:fs/promises';
import { temporalEvalRouteOwnership } from './cases';
import { percentile } from './statistics';
import type { EvalResult, TemporalEvalCase } from './types';

type BoundaryCaseResult = Pick<
  EvalResult,
  'caseId' | 'text' | 'category' | 'passed' | 'durationMs' | 'status' | 'kind' | 'epoch'
  | 'suggestedFormatIndex' | 'range' | 'method' | 'referenceRoute' | 'referenceRouteReason'
  | 'routeOwnership' | 'mismatch' | 'error'
> & {
  modelCalls: number;
  firstCorrectMs?: number;
};

type BoundaryGateSummary = {
  name: 'A' | 'B' | 'C';
  blocking: boolean;
  description: string;
  total: number;
  passed: number;
  failed: number;
  correctnessPassed: boolean;
  medianDurationMs?: number;
  p95DurationMs?: number;
  latencyTargetMs?: number;
  latencyPassed?: boolean;
  classifierAgreement?: string;
  cases: BoundaryCaseResult[];
  failures: BoundaryCaseResult[];
};

type EvaluationBoundary = {
  version: 'temporal-evaluation-boundary-v1';
  generatedAt: string;
  passed: boolean;
  blockers: string[];
  ownership: {
    classifier: number;
    model: number;
  };
  gates: {
    A: BoundaryGateSummary;
    B: BoundaryGateSummary;
    C: BoundaryGateSummary;
  };
  cost: {
    deploymentMode: 'local' | 'hosted' | 'unspecified';
    modelCalls: number;
    estimatedCostUsd: number;
    pricingConfigured: boolean;
    assumedMonthlyRequests?: number;
    projectedHostedMonthlyUsd?: number;
    hostedMonthlyCapUsd: 50;
    withinHostedMonthlyCap: boolean;
    status: 'local-no-hosted-spend' | 'configured' | 'unconfigured';
  };
  baseline: {
    path?: string;
    compatible: boolean;
    comparedCases: number;
    regressions: string[];
    improvements: string[];
    missingCandidateCases: string[];
    addedCandidateCases: string[];
  };
};

export async function buildEvaluationBoundary(
  results: EvalResult[],
  baselinePath: string | undefined,
  temporalEvalCases: TemporalEvalCase[],
): Promise<EvaluationBoundary> {
  const routed = results.filter((result) => result.runner === 'routed_endpoint' && result.required);
  const routedModelOwned = routed.filter((result) => result.routeOwnership === 'model');
  const endpointDiagnostics = results.filter((result) =>
    result.runner === 'endpoint_plan'
    && (result.routeOwnership === 'classifier' || !result.required),
  );
  const unsafeRoutedDiagnostics = results.filter((result) =>
    result.runner === 'routed_endpoint'
    && !result.required
    && !result.passed
    && unsafeTimestampDiagnosticMismatch(result),
  );
  const gateA = boundaryGate(
    'A',
    true,
    'Production-routed correctness over every required case.',
    routed,
    true,
  );
  const gateB = boundaryGate(
    'B',
    true,
    'Required cases owned by the model, exercised through production routing, execution, and validation.',
    routedModelOwned,
    true,
  );
  const gateC = boundaryGate(
    'C',
    false,
    'Model-only resilience diagnostics for classifier-owned and optional cases.',
    endpointDiagnostics,
    false,
  );
  const blockers = requiredCaseBlockers(routed, routedModelOwned, gateA, gateB);
  const classifierExpected = routed.filter((result) => result.expectedRoute !== undefined);
  const classifierAgreementCount = classifierExpected.filter((result) => result.classifierAgreement === true).length;
  if (classifierAgreementCount !== classifierExpected.length) {
    blockers.push(
      `Gate A client/server classifier agreement is ${classifierAgreementCount}/${classifierExpected.length}.`,
    );
  }
  if (unsafeRoutedDiagnostics.length > 0) {
    blockers.push(
      `Diagnostic safety gate found ${unsafeRoutedDiagnostics.length} optional case(s) exposing incorrect selectable timestamp(s): ${unsafeRoutedDiagnostics.map((result) => result.caseId).join(', ')}.`,
    );
  }

  const cost = evaluationCost(routed);
  checkCostLimit(cost, blockers);
  const baseline = await compareEvaluationBoundaryBaseline(routed, baselinePath, temporalEvalCases);
  if (baseline.compatible && baseline.regressions.length > 0) {
    blockers.push(`Baseline comparison found ${baseline.regressions.length} pass-to-fail regression(s).`);
  }
  if (baseline.missingCandidateCases.length > 0) {
    blockers.push(`Baseline comparison found ${baseline.missingCandidateCases.length} missing candidate case(s).`);
  }

  return {
    version: 'temporal-evaluation-boundary-v1',
    generatedAt: new Date().toISOString(),
    passed: blockers.length === 0,
    blockers,
    ownership: {
      classifier: temporalEvalCases.filter((evalCase) => (evalCase.required ?? true) && temporalEvalRouteOwnership(evalCase) === 'classifier').length,
      model: temporalEvalCases.filter((evalCase) => (evalCase.required ?? true) && temporalEvalRouteOwnership(evalCase) === 'model').length,
    },
    gates: {
      A: {
        ...gateA,
        classifierAgreement: `${classifierAgreementCount}/${classifierExpected.length}`,
      },
      B: gateB,
      C: gateC,
    },
    cost,
    baseline,
  };
}

function requiredCaseBlockers(
  routed: EvalResult[],
  routedModelOwned: EvalResult[],
  gateA: BoundaryGateSummary,
  gateB: BoundaryGateSummary,
) {
  const blockers: string[] = [];
  if (routed.length === 0) {
    blockers.push('Gate A has no routed_endpoint results.');
  } else {
    if (!gateA.correctnessPassed) {
      blockers.push(`Gate A has ${gateA.failed} required correctness failure(s).`);
    }
    if (gateA.latencyPassed === false) {
      blockers.push(`Gate A p95 latency ${gateA.p95DurationMs}ms exceeds the 5000ms product target.`);
    }
  }
  if (routedModelOwned.length === 0) {
    blockers.push('Gate B has no model-owned routed_endpoint results.');
  } else {
    if (!gateB.correctnessPassed) {
      blockers.push(`Gate B has ${gateB.failed} required model-owned failure(s).`);
    }
    const nonModelExecutions = routedModelOwned.filter((result) =>
      result.method !== 'agent+plan' || (result.metrics?.modelCalls ?? 0) < 1,
    );
    if (nonModelExecutions.length > 0) {
      blockers.push(`Gate B has ${nonModelExecutions.length} case(s) that did not execute the required model path.`);
    }
  }
  return blockers;
}

function evaluationCost(routed: EvalResult[]): EvaluationBoundary['cost'] {
  const routedModelCalls = routed.reduce((total, result) => total + (result.metrics?.modelCalls ?? 0), 0);
  const routedEstimatedCost = routed.reduce((total, result) => total + (result.metrics?.estimatedCostUsd ?? 0), 0);
  const pricingConfigured = routed.some((result) => result.metrics?.costEstimateConfigured === true);
  const configuredDeploymentMode = process.env['TEMPORAL_EVAL_DEPLOYMENT_MODE']?.trim().toLowerCase();
  const deploymentMode = configuredDeploymentMode === 'local' || configuredDeploymentMode === 'hosted'
    ? configuredDeploymentMode
    : 'unspecified';
  const configuredMonthlyRequests = Number(process.env['TEMPORAL_EVAL_MONTHLY_REQUESTS']);
  const assumedMonthlyRequests = Number.isFinite(configuredMonthlyRequests) && configuredMonthlyRequests >= 0
    ? configuredMonthlyRequests
    : undefined;
  const projectedHostedMonthlyUsd = deploymentMode === 'local'
    ? 0
    : pricingConfigured && assumedMonthlyRequests !== undefined && routed.length > 0
      ? (routedEstimatedCost / routed.length) * assumedMonthlyRequests
      : undefined;
  const withinHostedMonthlyCap = projectedHostedMonthlyUsd !== undefined && projectedHostedMonthlyUsd <= 50;
  const costStatus = deploymentMode === 'local'
    ? 'local-no-hosted-spend'
    : pricingConfigured && assumedMonthlyRequests !== undefined
      ? 'configured'
      : 'unconfigured';
  return {
    deploymentMode,
    modelCalls: routedModelCalls,
    estimatedCostUsd: routedEstimatedCost,
    pricingConfigured,
    assumedMonthlyRequests,
    projectedHostedMonthlyUsd,
    hostedMonthlyCapUsd: 50,
    withinHostedMonthlyCap,
    status: costStatus,
  };
}

function checkCostLimit(cost: EvaluationBoundary['cost'], blockers: string[]): void {
  const { deploymentMode, status: costStatus, projectedHostedMonthlyUsd, withinHostedMonthlyCap } = cost;
  if (deploymentMode === 'unspecified') {
    blockers.push('Evaluation deployment mode is unspecified; set TEMPORAL_EVAL_DEPLOYMENT_MODE.');
  } else if (deploymentMode === 'hosted') {
    if (costStatus === 'unconfigured') {
      blockers.push('Hosted cost projection requires configured pricing and TEMPORAL_EVAL_MONTHLY_REQUESTS.');
    } else if (!withinHostedMonthlyCap) {
      blockers.push(`Projected hosted monthly cost $${projectedHostedMonthlyUsd?.toFixed(2)} exceeds the $50 cap.`);
    }
  }
}

function unsafeTimestampDiagnosticMismatch(result: EvalResult): boolean {
  return result.unsafeDiagnosticMismatch === true;
}

function boundaryGate(
  name: BoundaryGateSummary['name'],
  blocking: boolean,
  description: string,
  results: EvalResult[],
  enforceLatency: boolean,
): BoundaryGateSummary {
  const cases = results.map(boundaryCaseResult);
  const durations = results
    .map((result) => result.metrics?.firstCorrectDisplayMs)
    .filter((duration): duration is number => duration !== undefined)
    .sort((left, right) => left - right);
  const medianDurationMs = durations.length === 0 ? undefined : percentile(durations, 0.5);
  const p95DurationMs = durations.length === 0 ? undefined : percentile(durations, 0.95);
  return {
    name,
    blocking,
    description,
    total: results.length,
    passed: results.filter((result) => result.passed).length,
    failed: results.filter((result) => !result.passed).length,
    correctnessPassed: results.length > 0 && results.every((result) => result.passed),
    medianDurationMs,
    p95DurationMs,
    ...(enforceLatency ? {
      latencyTargetMs: 5000,
      latencyPassed: p95DurationMs !== undefined && p95DurationMs <= 5000,
    } : {}),
    cases,
    failures: cases.filter((result) => !result.passed),
  };
}

function boundaryCaseResult(result: EvalResult): BoundaryCaseResult {
  return {
    caseId: result.caseId,
    text: result.text,
    category: result.category,
    passed: result.passed,
    durationMs: result.durationMs,
    status: result.status,
    kind: result.kind,
    epoch: result.epoch,
    suggestedFormatIndex: result.suggestedFormatIndex,
    range: result.range,
    method: result.method,
    referenceRoute: result.referenceRoute,
    referenceRouteReason: result.referenceRouteReason,
    routeOwnership: result.routeOwnership,
    mismatch: result.mismatch,
    error: result.error,
    modelCalls: result.metrics?.modelCalls ?? 0,
    firstCorrectMs: result.metrics?.firstCorrectDisplayMs,
  };
}

async function compareEvaluationBoundaryBaseline(
  candidateResults: EvalResult[],
  path: string | undefined,
  temporalEvalCases: TemporalEvalCase[],
): Promise<EvaluationBoundary['baseline']> {
  if (path === undefined) {
    return {
      compatible: false,
      comparedCases: 0,
      regressions: [],
      improvements: [],
      missingCandidateCases: [],
      addedCandidateCases: [],
    };
  }
  const parsed = JSON.parse(await readFile(path, 'utf8')) as { results?: EvalResult[] };
  const allBaselineResults = (parsed.results ?? []).filter((result) =>
    result.runner === 'routed_endpoint' && result.required,
  );
  const currentCaseById = new Map(temporalEvalCases.map((evalCase) => [evalCase.id, evalCase]));
  const removedRequiredCases = allBaselineResults.filter((result) => {
    const currentCase = currentCaseById.get(result.caseId);
    return currentCase === undefined || currentCase.required === false;
  });
  const baselineResults = allBaselineResults.filter((result) =>
    currentCaseById.has(result.caseId)
    && (currentCaseById.get(result.caseId)?.required ?? true),
  );
  if (baselineResults.length === 0) {
    return {
      path,
      compatible: false,
      comparedCases: 0,
      regressions: [],
      improvements: [],
      missingCandidateCases: removedRequiredCases.map((result) => result.caseId).sort(),
      addedCandidateCases: [],
    };
  }
  const candidateById = new Map(candidateResults.map((result) => [result.caseId, result]));
  const baselineById = new Map(baselineResults.map((result) => [result.caseId, result]));
  const regressions: string[] = [];
  const improvements: string[] = [];
  const missingCandidateCases: string[] = removedRequiredCases.map((result) => result.caseId);
  for (const [caseId, baseline] of baselineById) {
    const candidate = candidateById.get(caseId);
    if (candidate === undefined) {
      missingCandidateCases.push(caseId);
    } else if (baseline.passed && !candidate.passed) {
      regressions.push(caseId);
    } else if (!baseline.passed && candidate.passed) {
      improvements.push(caseId);
    }
  }
  const addedCandidateCases = [...candidateById.keys()].filter((caseId) => !baselineById.has(caseId));
  return {
    path,
    compatible: true,
    comparedCases: [...baselineById.keys()].filter((caseId) => candidateById.has(caseId)).length,
    regressions: regressions.sort(),
    improvements: improvements.sort(),
    missingCandidateCases: missingCandidateCases.sort(),
    addedCandidateCases: addedCandidateCases.sort(),
  };
}

export function printEvaluationBoundary(boundary: EvaluationBoundary): void {
  console.log(
    `boundary ${boundary.version}: ${boundary.passed ? 'PASS' : 'FAIL'}`
    + ` | Gate A ${boundary.gates.A.passed}/${boundary.gates.A.total}`
    + ` p95=${boundary.gates.A.p95DurationMs ?? 'n/a'}ms`
    + ` | Gate B ${boundary.gates.B.passed}/${boundary.gates.B.total}`
    + ` | Gate C ${boundary.gates.C.passed}/${boundary.gates.C.total} diagnostic`,
  );
  for (const blocker of boundary.blockers) {
    console.log(`  BLOCKER ${blocker}`);
  }
  for (const failure of [...boundary.gates.A.failures, ...boundary.gates.B.failures]) {
    console.log(`  ${failure.caseId}: ${failure.mismatch ?? failure.error ?? 'failed'}`);
  }
}
