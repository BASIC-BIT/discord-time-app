import { DISCORD_TIMESTAMP_AMOUNT_SOURCE } from '@hammer-overlay/discord-timestamp-routing';
import type { TemporalPlan, TemporalPlanStep } from '../plan-ir';
import { resolveTimeZone } from '../timezones';
import { maskRecognizedFixedOffsetText, ambiguousBareClockMentions, rangesOverlap, explicitAmPmClockMentions } from './clock-mentions';
import { DISCORD_SHIFT_DIRECTION_SOURCE } from './discord-shift';
import { isTimeRangePlan } from './plan-types';

export function discordReferenceClockSemanticsError(
  plan: TemporalPlan,
  terminalDependencies: Set<number>[],
  originalText: string,
): string | undefined {
  if (discordReferenceHasMalformedClockSetter(originalText)) {
    return 'Discord-reference clock setter contained a malformed clock value.';
  }
  const requestedClocks = requestedDiscordReferenceClocks(originalText);
  const singularClockMentionCount = discordReferenceClockMentionCount(originalText);
  if (!isTimeRangePlan(plan) && singularClockMentionCount > 1) {
    return 'Model plan clock ownership could not be validated safely for a singular multi-clock correction.';
  }
  const clocksByTerminal = terminalDependencies.map((dependencies) => {
    const consumed = [...dependencies].map((index) => consumedPlanStepClocks(plan, plan.steps[index]!));
    return consumed.some((clocks) => clocks === undefined)
      ? undefined
      : uniqueClocks(consumed.flatMap((clocks) => clocks ?? []));
  });
  if (!clocksByTerminal.every((clocks): clocks is ReferenceClock[] => clocks !== undefined)) {
    return 'Model plan used a consumed clock operand that could not be validated safely.';
  }
  const actualClocks = uniqueClocks(clocksByTerminal.flatMap((clocks) => clocks ?? []));
  const requestedKeys = new Set(requestedClocks.map(clockKey));
  const actualKeys = new Set(actualClocks.map(clockKey));
  if (requestedKeys.size > 0 && !discordReferenceHasSupportedClockRelationship(originalText)) {
    return 'Discord-reference clock relationship could not be validated safely.';
  }
  if (requestedKeys.size === 0) {
    return actualKeys.size === 0
      ? undefined
      : 'Model plan applied a clock change that was not requested for the Discord reference.';
  }
  if (!sameClockSet(actualKeys, requestedKeys)) {
    return !isTimeRangePlan(plan) && singularClockMentionCount === 1 && requestedClocks.length > 1
      ? `Model plan clock did not match the requested Discord-reference clock. Use one plan with one resolve_clock_time options step containing every requested reading: ${JSON.stringify(requestedClocks)}. Do not split readings across plans or interpret_clock_phrase steps.`
      : 'Model plan clock did not match the requested Discord-reference clock.';
  }
  if (!isTimeRangePlan(plan) || terminalDependencies.length !== 2) return undefined;
  return rangeClockError(originalText, clocksByTerminal, requestedClocks, singularClockMentionCount);
}

type ReferenceClock = { hour: number; minute: number };

function sameClockSet(actual: Set<string>, requested: Set<string>): boolean {
  return actual.size === requested.size && [...actual].every(key => requested.has(key));
}

function rangeClockError(
  originalText: string,
  clocksByTerminal: ReferenceClock[][],
  requestedClocks: ReferenceClock[],
  singularClockMentionCount: number,
): string | undefined {
  const orderedRangeClocks = requestedDiscordReferenceOrderedRangeClocks(originalText);
  if (orderedRangeClocks !== undefined) {
    const startKeys = new Set(clocksByTerminal[0]!.map(clockKey));
    const endKeys = new Set(clocksByTerminal[1]!.map(clockKey));
    return startKeys.size === 1
      && endKeys.size === 1
      && startKeys.has(clockKey(orderedRangeClocks[0]))
      && endKeys.has(clockKey(orderedRangeClocks[1]))
      ? undefined
      : 'Model range plan did not apply the requested clocks to their ordered endpoints.';
  }
  const ownedEndpointClocks = requestedDiscordOwnedEndpointClocks(originalText);
  if (ownedEndpointClocks.size > 0) {
    return ownedRangeClockError(originalText, clocksByTerminal, ownedEndpointClocks, singularClockMentionCount);
  }

  const target = requestedDiscordRangeClockEndpoint(originalText);
  if (target === undefined) {
    return requestedClocks.length > 1
      ? 'Model range plan clock ownership could not be validated safely for each endpoint.'
      : undefined;
  }
  if (singularClockMentionCount !== 1) {
    return 'Model range plan included clocks outside the validated Discord-reference endpoint clause.';
  }
  const targetIndex = target === 'start' ? 0 : 1;
  const targetKeys = new Set(clocksByTerminal[targetIndex]!.map(clockKey));
  if (!sameClockSet(targetKeys, new Set(requestedClocks.map(clockKey))) || clocksByTerminal[1 - targetIndex]!.length > 0) {
    return `Model range plan did not apply the requested clock to the ${target} endpoint only.`;
  }
  return undefined;
}

function ownedRangeClockError(
  originalText: string,
  clocksByTerminal: ReferenceClock[][],
  ownedEndpointClocks: Map<'start' | 'end', ReferenceClock[]>,
  singularClockMentionCount: number,
): string | undefined {
  const ownedClockCount = discordReferenceOwnedEndpointClockMentionCount(originalText);
  if (ownedClockCount !== singularClockMentionCount) {
    return 'Model range plan included clocks outside the validated Discord-reference endpoint clause.';
  }
  for (const [target, clocks] of ownedEndpointClocks) {
    const targetIndex = target === 'start' ? 0 : 1;
    const targetKeys = new Set(clocksByTerminal[targetIndex]!.map(clockKey));
    const ownedKeys = new Set(clocks.map(clockKey));
    if (!sameClockSet(targetKeys, ownedKeys)) {
      return `Model range plan did not apply the requested clock to the ${target} endpoint only.`;
    }
  }
  for (const target of ['start', 'end'] as const) {
    const targetIndex = target === 'start' ? 0 : 1;
    if (!ownedEndpointClocks.has(target) && clocksByTerminal[targetIndex]!.length > 0) {
      return `Model range plan applied a clock to the unrequested ${target} endpoint.`;
    }
  }
  return undefined;
}

function requestedDiscordReferenceOrderedRangeClocks(
  text: string,
): [{ hour: number; minute: number }, { hour: number; minute: number }] | undefined {
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const clock = String.raw`(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s*[ap](?:\.?m\.?)?|(?:[01]?\d|2[0-3])[:.][0-5]\d|noon|midnight)`;
  const separator = String.raw`(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)`;
  const anchoredRange = new RegExp(
    String.raw`\b(?:on|using)\s+(?:the\s+)?same\s+(?:day|date)\s+(?:as|of)\s+${reference}(?!\w)\s*[,;:]?\s*(?:from\s+)?(${clock})\s*${separator}\s*(${clock})`,
    'iu',
  ).exec(text);
  if (anchoredRange === null) return undefined;
  const start = parsePlanClockText(anchoredRange[1] ?? '');
  const end = parsePlanClockText(anchoredRange[2] ?? '');
  return start.length === 1 && end.length === 1 ? [start[0]!, end[0]!] : undefined;
}

function discordReferenceHasSupportedClockRelationship(text: string): boolean {
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const clock = String.raw`(?:noon\b|midnight\b|\d{1,2}\s+o['\u2019]clock\b|\d{1,2}(?::|\.)\d{2}|\d{3,4}\b|\d{1,2}\s*[ap](?:\.?m\.?)?\b|(?:0?[1-9]|1[0-2])\b)`;
  const amount = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const shift = String.raw`${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+${DISCORD_SHIFT_DIRECTION_SOURCE}`;
  const rangeSeparator = String.raw`(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)`;
  const endpoint = String.raw`(?:start(?:s|ing)?|begin(?:s|ning)?|end(?:s|ing)?|finish(?:es|ing)?)`;
  const startEndpoint = String.raw`(?:start(?:s|ing)?|begin(?:s|ning)?)`;
  const endEndpoint = String.raw`(?:end(?:s|ing)?|finish(?:es|ing)?)`;
  const endpointJoin = String.raw`(?:\s*,\s*(?:and(?:\s+then)?\s+)?|\s+and(?:\s+then)?\s+)`;
  const patterns = [
    String.raw`^\s*${reference}(?!\w)\s*(?:(?:(?:the|that|same)\s+)?(?:day|date)\s+)?at\s+${clock}`,
    String.raw`^\s*${reference}(?!\w)\s+${shift}\s+at\s+${clock}`,
    String.raw`\b(?:set|change)\s+(?:the\s+)?time\s+of\s+${reference}\s+(?:to|at)\s+${clock}`,
    String.raw`\b(?:set|change|move|make|use|keep)\s+${reference}\s+(?:(?:to|at)\s+)?${clock}`,
    String.raw`${reference}(?!\w)\s*(?:[,;:.!?-]\s*)?(?:(?:and\s+)?then\s+)?(?:set|change|move|make|use|keep)\s+(?:it|this|that|the\s+(?:timestamp|reference|time|date))\s+(?:(?:to|at)\s+)?${clock}`,
    String.raw`${reference}(?!\w)\s+(?:was|is)\s+at\s+${clock}\s*[,;:.!?-]\s*(?:(?:and\s+)?then\s+)?(?:set|change|move|make|use|keep)\s+it\s+(?:(?:to|at)\s+)?${clock}`,
    String.raw`\b(?:set|change|move|make|use|keep)\s+${reference}\s+(?:for|on)\s+(?:the\s+)?same\s+(?:day|date)\s+at\s+${clock}`,
    String.raw`\bkeep\s+${reference}(?:['\u2019]s)?\s+(?:day|date)\s+and\s+use\s+${clock}`,
    String.raw`\b${clock}\s+(?:on|for|using)\s+(?:the\s+)?(?:same\s+)?(?:day|date)\s+(?:as|of)\s+${reference}`,
    String.raw`\bat\s+${clock}[\s,;:\-]+(?:use|using)\s+(?:the\s+)?(?:same\s+(?:day|date)\s+(?:as|of)|(?:(?:following|next|previous|prior|preceding)\s+)?(?:day|date)(?:\s+(?:after|before|following|preceding))?)\s+${reference}`,
    String.raw`\b${clock}[\s,;:\-]+on\s+(?:the\s+)?(?:day|date)\s+(?:after|before|following|preceding)\s+${reference}`,
    String.raw`\b(?:from|to|through|thru|until|til|till|between|and)\s+${reference}\s+at\s+${clock}`,
    String.raw`${reference}\s+${endpoint}\s+at\s+${clock}`,
    String.raw`\bbetween\s+(?:${reference}\s+and\s+${clock}|${clock}\s+and\s+${reference})`,
    String.raw`\b(?:on|using)\s+(?:the\s+)?same\s+(?:day|date)\s+(?:as|of)\s+${reference}(?!\w)\s*[,;:]?\s*(?:from\s+)?${clock}\s*${rangeSeparator}\s*${clock}`,
    String.raw`\b(?:set|change|move|make)\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+(?:to|at)\s+${clock}`,
    String.raw`${reference}\s*${rangeSeparator}\s*${clock}`,
    String.raw`${clock}\s*${rangeSeparator}\s*${reference}`,
    String.raw`\b${startEndpoint}\s+at\s+${reference}${endpointJoin}${endEndpoint}\s+at\s+${clock}`,
    String.raw`\b${startEndpoint}\s+at\s+${clock}${endpointJoin}${endEndpoint}\s+at\s+${reference}`,
    String.raw`\b${endEndpoint}\s+at\s+${reference}${endpointJoin}${startEndpoint}\s+at\s+${clock}`,
    String.raw`\b${endEndpoint}\s+at\s+${clock}${endpointJoin}${startEndpoint}\s+at\s+${reference}`,
  ];
  return patterns.some(pattern => new RegExp(pattern, 'iu').test(text));
}

export function requestedDiscordRangeClockEndpoint(text: string): 'start' | 'end' | undefined {
  const targets = new Set<'start' | 'end'>();
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const clock = String.raw`(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?(?:\s*[ap](?:\.?m\.?)?)?|(?:[01]?\d|2[0-3])[:.][0-5]\d|(?:0?[1-9]|1[0-2])\s+o['’]clock\b|midnight\b|noon\b)`;
  const separator = String.raw`(?:[-–—]|to\b|through\b|thru\b|until\b|til\b|till\b)`;
  const referenceCount = [...text.matchAll(new RegExp(reference, 'giu'))].length;
  if (referenceCount === 1) {
    collectReferenceClockTargets(text, targets, reference, separator, clock);
  }
  if (new RegExp(String.raw`\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+at\s+${clock}`, 'iu').test(text)) targets.add('start');
  if (new RegExp(String.raw`\b(?:end(?:s|ing)?|finish(?:es|ing)?)\s+at\s+${clock}`, 'iu').test(text)) targets.add('end');
  for (const match of text.matchAll(new RegExp(String.raw`\b(?:set|change|move|make)\s+(?:the\s+)?(start|end)(?:ing\s+point)?\s+(?:to|at)\s+${clock}`, 'giu'))) {
    targets.add(match[1]!.toLowerCase() as 'start' | 'end');
  }
  return targets.size === 1 ? [...targets][0] : undefined;
}

function collectReferenceClockTargets(
  text: string,
  targets: Set<'start' | 'end'>,
  reference: string,
  separator: string,
  clock: string,
): void {
  if (new RegExp(String.raw`${reference}\s*${separator}\s*${clock}`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`${clock}\s*${separator}\s*${reference}`, 'iu').test(text)) targets.add('start');
  if (new RegExp(String.raw`\bbetween\s+${reference}\s+and\s+${clock}`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`\bbetween\s+${clock}\s+and\s+${reference}`, 'iu').test(text)) targets.add('start');
  if (new RegExp(String.raw`${reference}\s*${separator}\s*(?:0?[1-9]|1[0-2])[0-5]\d\b`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`\b(?:0?[1-9]|1[0-2])[0-5]\d\s*${separator}\s*${reference}`, 'iu').test(text)) targets.add('start');
}

function discordReferenceClockMentionCount(text: string): number {
  const clockText = maskRecognizedFixedOffsetText(text);
  const ambiguousClockMentions = ambiguousBareClockMentions(clockText);
  const embeddedBareHourMentionCount = [...clockText.matchAll(/\bat\s+(?:0?[1-9]|1[0-2])(?![:.]\d)\b(?!\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|a\.?m\.?|p\.?m\.?|am|pm))/giu)]
    .filter((match) => match.index !== undefined && !ambiguousClockMentions.some((mention) =>
      rangesOverlap(mention.index, mention.text.length, match.index!, match[0].length),
    ))
    .length;
  return explicitAmPmClockMentions(clockText).length
    + ambiguousClockMentions.length
    + [...clockText.matchAll(/\b(?:noon|midnight)\b/giu)].length
    + [...clockText.matchAll(/(?<![\d:.])(?:0?0|1[3-9]|2[0-3])[:.][0-5]\d(?!\s*(?:a\.?m\.?|p\.?m\.?|am|pm)\b)/giu)].length
    + embeddedBareHourMentionCount;
}

function requestedDiscordOwnedEndpointClocks(
  text: string,
): Map<'start' | 'end', Array<{ hour: number; minute: number }>> {
  const owned = new Map<'start' | 'end', Array<{ hour: number; minute: number }>>();
  const reference = /<t:\d+(?::[tTdDfFR])?>/iu;
  for (const clause of discordReferenceEndpointClockClauses(text)) {
    const target = requestedDiscordRangeClockEndpoint(clause);
    if (target === undefined) continue;
    const explicitEndpointSetter = /\b(?:set|change|move|make)\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+(?:to|at)\b/iu.test(clause);
    const referenceLinkedRange = reference.test(clause) && discordReferenceHasSupportedClockRelationship(clause);
    if (!explicitEndpointSetter && !referenceLinkedRange) continue;
    const clocks = requestedDiscordReferenceClocks(clause);
    if (clocks.length === 0) continue;
    owned.set(target, uniqueClocks([...(owned.get(target) ?? []), ...clocks]));
  }
  return owned;
}

function discordReferenceOwnedEndpointClockMentionCount(text: string): number {
  const reference = /<t:\d+(?::[tTdDfFR])?>/iu;
  return discordReferenceEndpointClockClauses(text).reduce((count, clause) => {
    if (requestedDiscordRangeClockEndpoint(clause) === undefined) return count;
    const explicitEndpointSetter = /\b(?:set|change|move|make)\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+(?:to|at)\b/iu.test(clause);
    const referenceLinkedRange = reference.test(clause) && discordReferenceHasSupportedClockRelationship(clause);
    return explicitEndpointSetter || referenceLinkedRange
      ? count + discordReferenceClockMentionCount(clause)
      : count;
  }, 0);
}

function discordReferenceEndpointClockClauses(text: string): string[] {
  return text.split(/[;.!?]+|\band(?:\s+then)?\s+(?=(?:set|change|move|make)\s+(?:the\s+)?(?:start|end)\b)/iu);
}

export function discordReferenceHasMalformedClockSetter(text: string): boolean {
  const normalized = text.replace(/<t:\d+(?::[tTdDfFR])?>/giu, ' reference ');
  if (/\b(?:start(?:s|ing)?|begin(?:s|ning)?|end(?:s|ing)?|finish(?:es|ing)?)\s+at\s+\d{1,2}\s*(?:[ap](?:\.?m\.?)?)?\s*[:.,]\s*\d+/iu.test(normalized)) {
    return true;
  }
  const setter = String.raw`(?:\breference\s+(?:(?:start(?:s|ing)?|begin(?:s|ning)?|end(?:s|ing)?|finish(?:es|ing)?)\s+)?at\s+|\breference\s+(?:to|through|thru|until|til|till)\s+|\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+at\s+reference\s+(?:,?\s*and(?:\s+then)?\s+)?(?:end(?:s|ing)?|finish(?:es|ing)?)\s+at\s+|\b(?:end(?:s|ing)?|finish(?:es|ing)?)\s+at\s+reference\s+(?:,?\s*and(?:\s+then)?\s+)?(?:start(?:s|ing)?|begin(?:s|ning)?)\s+at\s+|\b(?:set|change|move|make|use|keep)\s+(?:reference|it)\s+(?:(?:to|at)\s+)?|\b(?:set|change)\s+(?:the\s+)?time\s+of\s+reference\s+(?:to|at)\s+|\b(?:set|change|move|make)\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+(?:to|at)\s+)`;
  const setterClock = new RegExp(
    String.raw`${setter}(\d+(?:[:.,]\d+)*(?:\s*[ap](?:\.?m\.?)?)?)(?![\w:]|[.,]\d)`,
    'giu',
  );
  for (const match of normalized.matchAll(setterClock)) {
    const token = match[1]!.trim();
    const trailingText = match.index === undefined ? '' : normalized.slice(match.index + match[0].length);
    if (/^\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/iu.test(trailingText)) {
      continue;
    }
    const dottedBareClock = /^(\d{1,2})\.(\d{2})$/u.exec(token);
    const validDottedBareClock = dottedBareClock !== null
      && parsePlanClockText(`${dottedBareClock[1]}:${dottedBareClock[2]}`).length > 0;
    const validConventionalClock = /^(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s*[ap](?:\.?m\.?)?|(?:[01]?\d|2[0-3])[:.][0-5]\d)$/iu.test(token);
    const validCompactClock = /^(?:0?[1-9]|1[0-2])[0-5]\d$/u.test(token);
    if (
      !validDottedBareClock
      && !validConventionalClock
      && !validCompactClock
      && !/^(?:0?[1-9]|1[0-2])$/u.test(token)
    ) {
      return true;
    }
  }
  return false;
}

export function requestedDiscordReferenceClocks(text: string): Array<{ hour: number; minute: number }> {
  const clockText = maskRecognizedFixedOffsetText(text);
  const clocks: Array<{ hour: number; minute: number }> = explicitAmPmClockMentions(clockText).map(({ time }) => time);
  for (const match of clockText.matchAll(/\b(?:either\s+)?(0?[1-9]|1[0-2])(?::([0-5]\d))?\s+(?:or|\/)\s+(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*([ap])(?:\.?m\.?)?(?![\w.])/giu)) {
    let hour = Number(match[1]) % 12;
    if (match[3]!.toLowerCase() === 'p') hour += 12;
    clocks.push({ hour, minute: Number(match[2] ?? 0) });
  }
  for (const mention of ambiguousBareClockMentions(clockText)) {
    clocks.push(
      { hour: mention.hour % 12, minute: mention.minute },
      { hour: mention.hour % 12 + 12, minute: mention.minute },
    );
  }
  for (const match of clockText.matchAll(/\bat\s+(0?[1-9]|1[0-2])(?![:.]\d)\b(?!\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|a\.?m\.?|p\.?m\.?|am|pm))/giu)) {
    const hour = Number(match[1]) % 12;
    clocks.push({ hour, minute: 0 }, { hour: hour + 12, minute: 0 });
  }
  if (/\bmidnight\b/iu.test(clockText)) clocks.push({ hour: 0, minute: 0 });
  if (/\bnoon\b/iu.test(clockText)) clocks.push({ hour: 12, minute: 0 });
  for (const match of clockText.matchAll(/(?<![\d:.])([01]?\d|2[0-3])([:.])([0-5]\d)(?!\s*(?:a(?:\.?m\.?)?|p(?:\.?m\.?)?)\b)/giu)) {
    const hour = Number(match[1]);
    if (match[2] === '.' || hour === 0 || hour > 12) clocks.push({ hour, minute: Number(match[3]) });
  }
  return clocks;
}

export function requestedDiscordOwnedEndpointTimeZones(text: string, requestTimeZone: string): Map<'start' | 'end', string> {
  const result = new Map<'start' | 'end', string>();
  for (const clause of discordReferenceEndpointClockClauses(text)) {
    const target = requestedDiscordRangeClockEndpoint(clause);
    if (target === undefined) continue;
    const resolution = resolveTimeZone({
      text: clause,
      calendarContext: { referenceInstant: '2026-01-01T00:00:00Z', timeZone: requestTimeZone },
    });
    const timeZone = resolution.status === 'resolved' ? resolution.candidates[0]?.timeZone : undefined;
    if (timeZone !== undefined) result.set(target, timeZone);
  }
  return result;
}

function consumedPlanStepClocks(
  plan: TemporalPlan,
  step: TemporalPlanStep,
): Array<{ hour: number; minute: number }> | undefined {
  if (!['shift_datetime', 'set_clock_time', 'combine_date_time'].includes(step.operation)) {
    return [];
  }
  if (step.time !== null) {
    return [step.time];
  }
  if (step.timeStep === null) {
    return [];
  }
  const timeStep = plan.steps[step.timeStep];
  if (timeStep === undefined) {
    return [];
  }
  if (timeStep.operation === 'interpret_clock_phrase' && timeStep.time !== null) {
    return [timeStep.time];
  }
  if (timeStep.operation !== 'resolve_clock_time') {
    return [];
  }
  const texts = timeStep.options?.map((option) => option.text)
    ?? [timeStep.text ?? timeStep.query].filter((value): value is string => value !== null);
  const parsed = texts.map(parsePlanClockText);
  return parsed.some((clocks) => clocks.length === 0)
    || timeStep.options === null && parsed.some((clocks) => clocks.length !== 1)
    ? undefined
    : uniqueClocks(parsed.flat());
}

export function parsePlanClockText(text: string): Array<{ hour: number; minute: number }> {
  const explicit = explicitAmPmClockMentions(text).map(({ time }) => time);
  if (explicit.length > 0) return explicit;
  if (/^\s*midnight\s*$/iu.test(text)) return [{ hour: 0, minute: 0 }];
  if (/^\s*noon\s*$/iu.test(text)) return [{ hour: 12, minute: 0 }];
  const twentyFourHour = /^\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/u.exec(text);
  return twentyFourHour === null
    ? []
    : [{ hour: Number(twentyFourHour[1]), minute: Number(twentyFourHour[2]) }];
}

function uniqueClocks(clocks: Array<{ hour: number; minute: number }>): Array<{ hour: number; minute: number }> {
  return [...new Map(clocks.map((clock) => [clockKey(clock), clock])).values()];
}

export function clockKey(clock: { hour: number; minute: number }): string {
  return `${clock.hour}:${clock.minute}`;
}
