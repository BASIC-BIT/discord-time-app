import { repeats } from './settings';
import { percentile } from './statistics';
import type { EvalResult } from './types';

export function printSummary(results: EvalResult[]) {
  for (const modelKey of unique(results.map(summaryKey))) {
    const modelResults = results.filter(result => summaryKey(result) === modelKey);
    const firstResult = modelResults[0]!;
    const requiredResults = modelResults.filter((result) => result.required);
    const diagnosticResults = modelResults.filter((result) => !result.required);
    const passed = requiredResults.filter((result) => result.passed).length;
    const diagnosticPassed = diagnosticResults.filter((result) => result.passed).length;
    const durations = modelResults.map((result) => result.durationMs).sort((a, b) => a - b);
    const firstCorrectDurations = modelResults
      .map((result) => result.metrics?.firstCorrectDisplayMs)
      .filter((value): value is number => value !== undefined)
      .sort((a, b) => a - b);
    const median = percentile(durations, 0.5);
    const p95 = percentile(durations, 0.95);
    const medianFirstCorrect = firstCorrectDurations.length === 0 ? undefined : percentile(firstCorrectDurations, 0.5);
    const p95FirstCorrect = firstCorrectDurations.length === 0 ? undefined : percentile(firstCorrectDurations, 0.95);
    const maxPromptChars = Math.max(0, ...modelResults.map((result) => result.metrics?.maxTotalMessageChars ?? 0));
    const meanTools = mean(modelResults.map((result) => result.metrics?.toolCallCount ?? 0));
    const meanLlmTurns = mean(modelResults.map((result) => result.metrics?.llmTurns ?? 0));
    const meanFirstLlm = mean(modelResults.map((result) => result.metrics?.firstLlmResponseMs ?? 0));
    const totalInputTokens = modelResults.reduce((total, result) => total + (result.metrics?.inputTokens ?? 0), 0);
    const totalOutputTokens = modelResults.reduce((total, result) => total + (result.metrics?.outputTokens ?? 0), 0);
    const totalEstimatedCost = modelResults.reduce((total, result) => total + (result.metrics?.estimatedCostUsd ?? 0), 0);
    const unconfiguredCostRows = modelResults.filter((result) => result.metrics?.modelCalls && result.metrics.costEstimateConfigured !== true).length;
    const diagnosticSummary = diagnosticResults.length > 0 ? `, diagnostics=${diagnosticPassed}/${diagnosticResults.length}` : '';
    const promptSummary = firstResult.instructionPreset === undefined ? '' : ` prompt=${firstResult.instructionPreset}`;
    console.log(`${firstResult.experimentLabel} ${firstResult.runner}/${firstResult.model}${promptSummary}: required=${passed}/${requiredResults.length}${diagnosticSummary}, firstCorrectMedian=${formatMs(medianFirstCorrect)}, firstCorrectP95=${formatMs(p95FirstCorrect)}, finalMedian=${median}ms, finalP95=${p95}ms, tools=${meanTools.toFixed(1)}, llmTurns=${meanLlmTurns.toFixed(1)}, firstLlm=${Math.round(meanFirstLlm)}ms, maxPromptChars=${maxPromptChars}, tokens=${totalInputTokens}/${totalOutputTokens}, estimatedCostUsd=${totalEstimatedCost.toFixed(6)}, unconfiguredCostRows=${unconfiguredCostRows}`);
    for (const result of modelResults) printCase(result);
  }
}

function summaryKey(result: EvalResult): string {
  return `${result.experimentLabel}:${result.runner}:${result.model}:${result.reasoningEffort}:${result.instructionPreset ?? ''}`;
}

function printCase(result: EvalResult): void {
  const status = result.required ? (result.passed ? 'PASS' : 'FAIL') : (result.passed ? 'DIAG-PASS' : 'DIAG');
  const detail = result.error ?? result.mismatch ?? `${result.status} epoch=${result.epoch ?? 'none'}`;
  const repeatSuffix = repeats > 1 ? `#${result.repeat}` : '';
  console.log(`  ${status} ${result.caseId}${repeatSuffix}: ${detail} (${result.durationMs}ms)`);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function mean(values: number[]): number {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) {
    return 0;
  }
  return finite.reduce((total, value) => total + value, 0) / finite.length;
}

function formatMs(value: number | undefined): string {
  return value === undefined ? 'n/a' : `${value}ms`;
}
