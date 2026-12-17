import { config } from './config';
import type { parseTemporalExpression } from './temporal';
import type { PlanIrEndpointWarmth } from './temporal/endpoint-warmth';
import type { TemporalParseResponse } from './temporal/types';
import type { ParseRequest } from './types';

export function prepareParseInput(
  body: ParseRequest,
  requestId: string,
  signal: AbortSignal,
  planIrEndpointWarmth: PlanIrEndpointWarmth,
) {
  const { text, tz = 'UTC', now, features } = body;
  const parseInput: Parameters<typeof parseTemporalExpression>[0] = {
    text,
    timeZone: tz,
    requestId,
    signal,
    modelCost: config.temporalModelCost,
    features: requestedFeatures(features),
  };
  // Keep the cold endpoint out of the parse path while it warms in the background.
  const endpointWarming = planIrEndpointWarmth.shouldShortCircuit();
  const planIrEndpoint = config.temporalPlanIrEndpoint;
  if (endpointWarming) {
    void planIrEndpointWarmth.warm();
    parseInput.features = { ...parseInput.features, planIr: false };
  } else if (planIrEndpoint !== undefined) {
    parseInput.planIrEndpoint = planIrEndpoint;
    parseInput.planIrEndpointObserver = planIrEndpointWarmth.observer();
  }
  if (now !== undefined) {
    parseInput.referenceInstant = now;
  }
  return { parseInput, endpointWarming };
}

function requestedFeatures(features: ParseRequest['features']) {
  return {
    ...config.temporalFeatures,
    ...(features?.deterministicPreflight === undefined ? {} : { deterministicPreflight: features.deterministicPreflight }),
    ...(features?.ordinalWeekdayGrammar === undefined ? {} : { ordinalWeekdayGrammar: features.ordinalWeekdayGrammar }),
    ...(features?.discordReferenceRouting === undefined ? {} : { discordReferenceRouting: features.discordReferenceRouting }),
    ...(features?.discordReferenceShadow === undefined ? {} : { discordReferenceShadow: features.discordReferenceShadow }),
  };
}

export function parseSuccess(parsed: TemporalParseResponse, endpointWarming: boolean) {
  return {
    generationId: parsed.generationId ?? '',
    kind: parsed.kind ?? 'instant',
    epoch: parsed.epoch,
    suggestedFormatIndex: parsed.suggestedFormatIndex ?? 4,
    range: parsed.range,
    confidence: parsed.confidence,
    method: parsed.method,
    canonical: parsed.canonical,
    ...(endpointWarming ? { debug: { endpointWarming: true, shortCircuitReason: 'plan_ir_endpoint_warming' } } : {}),
  };
}

export function parseFailure(parsed: TemporalParseResponse, text: string, hostedPlanRejected: boolean, endpointWarming: boolean) {
  return {
    error: hostedPlanRejected ? 'endpoint_plan_rejected'
      : parsed.status === 'needs_clarification' ? 'needs_clarification' : 'Could not parse time expression',
    message: userFacingParseErrorMessage(parsed, text),
    generationId: parsed.generationId,
    debug: { ambiguousTimeZone: parsed.debug?.ambiguousTimeZone === true, ...(endpointWarming ? { endpointWarming: true } : {}) },
    alternatives: parsed.clarificationAlternatives?.map((alternative) => ({
      label: alternative.label,
      kind: alternative.kind,
      epoch: alternative.epoch,
      suggestedFormatIndex: alternative.suggestedFormatIndex,
      range: alternative.range,
      confidence: alternative.confidence,
      method: alternative.method,
    }))
  };
}

function userFacingParseErrorMessage(parsed: TemporalParseResponse, text: string): string {
  if (parsed.clarificationQuestion) {
    return parsed.clarificationQuestion;
  }

  const internalMessage = parsed.ambiguity[0] ?? parsed.validation.warnings[0] ?? '';
  if (parsed.status === 'needs_clarification') {
    if (/am\/pm|meridiem|bare time-like|compact time|bare number/i.test(internalMessage)) {
      return 'Please include AM or PM, or use 24-hour time like 16:30.';
    }
    return 'I need one more detail before making that timestamp.';
  }

  return genericParseFailureMessage(text, internalMessage);
}

function genericParseFailureMessage(text: string, internalMessage: string): string {
  if (/timed?\s*out|timeout/i.test(internalMessage)) {
    return 'The semantic time parser timed out before it could return a safe answer. Try again with a shorter phrase.';
  }
  if (/endpoint returned|fetch failed|connection|unavailable/i.test(internalMessage)) {
    return 'The semantic time parser is unavailable right now. No timestamp was returned.';
  }
  if (/am\/pm|meridiem|bare time-like|compact time|bare number|bare 1-12 clock|unresolved time signal/i.test(`${text} ${internalMessage}`)) {
    return 'I could not confidently turn that into a timestamp. Check the date and include AM or PM if needed.';
  }

  return 'I could not confidently turn that into a timestamp. Check the date, time, and spelling, then try again.';
}
