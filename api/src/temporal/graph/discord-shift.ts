import { DISCORD_TIMESTAMP_AMOUNT_SOURCE, parseDiscordTimestampAmount } from '@hammer-overlay/discord-timestamp-routing';
import { rangesOverlap } from './clock-mentions';

export const DISCORD_SHIFT_DIRECTION_SOURCE = String.raw`(?:later|after|afetr|ltaer|latre|laetr|ater|earlier|before|ebefore|befoer|eariler|befor|ealier)`;

export function discordReferenceRequestsRange(originalText: string, reference: string): boolean {
  const text = originalText.trim();
  let residue = text.replace(reference, ' ');
  const amount = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const clock = String.raw`(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?(?:\s*[ap](?:\.?m\.?)?)?|(?:0?[1-9]|1[0-2])[0-5]\d|(?:[01]?\d|2[0-3])[:.][0-5]\d|(?:0?[1-9]|1[0-2])\s+o['’]clock\b|midnight\b|noon\b)`;
  const rangeClock = String.raw`(?:${clock})(?!\d)(?!\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)`;
  const separator = String.raw`(?:[-–—]|to\b|through\b|thru\b|until\b|til\b|till\b)`;
  residue = residue
    .replace(new RegExp(String.raw`\b(?:set|change|move|make|use|keep)\s+(?:it\s+)?to\s+${clock}`, 'giu'), ' ')
    .replace(new RegExp(String.raw`\b(?:set|change|move|make|use|keep)\s+<t:\d+(?::[tTdDfFR])?>\s+to\s+${clock}`, 'giu'), ' ')
    .replace(new RegExp(String.raw`\b(?:set|change)\s+(?:the\s+)?time\s+of\s+to\s+${clock}`, 'giu'), ' ')
    .replace(/(?:\b(?:utc|gmt)\s*|(?:^|[\s(]))[+-]\d{2}:\d{2}\b/giu, ' ');
  return new RegExp(String.raw`<t:\d+(?::[tTdDfFR])?>\s*${separator}\s*${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+${DISCORD_SHIFT_DIRECTION_SOURCE}\s+<t:\d+(?::[tTdDfFR])?>(?!\w)`, 'iu').test(text)
    || new RegExp(String.raw`(?:^|\s)${separator}\s*${rangeClock}`, 'iu').test(residue)
    || new RegExp(String.raw`(?:^|\s)${rangeClock}\s*${separator}(?:\s|$)`, 'iu').test(residue)
    || new RegExp(String.raw`\bbetween\s*(?:${rangeClock}\s*)?and(?:\s*${rangeClock})?`, 'iu').test(residue)
    || new RegExp(String.raw`\b(?:start(?:s|ing)?|begin(?:s|ning)?|end(?:s|ing)?|finish(?:es|ing)?)\s+at\s+${rangeClock}`, 'iu').test(residue)
    || new RegExp(String.raw`\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+at\s+<t:\d+(?::[tTdDfFR])?>\s*(?:(?:[,;:.!?]|[-\u2013\u2014])\s*(?:(?:and\s+)?then\s+|and\s+)?|\band(?:\s+then)?\s+)(?:it\s+)?(?:end(?:s|ing)?|finish(?:es|ing)?)\s+${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+${DISCORD_SHIFT_DIRECTION_SOURCE}\b`, 'iu').test(text)
    || new RegExp(String.raw`(?:^|\bfrom\s+)<t:\d+(?::[tTdDfFR])?>\s*${separator}\s*${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+${DISCORD_SHIFT_DIRECTION_SOURCE}(?:\s+<t:\d+(?::[tTdDfFR])?>(?!\w))?`, 'iu').test(text);
}

export const DISCORD_SHIFT_DELTA_KEYS = ['years', 'months', 'weeks', 'days', 'hours', 'minutes'] as const;
export type DiscordShiftDeltaKey = typeof DISCORD_SHIFT_DELTA_KEYS[number];

export function requestedDiscordRangeArithmeticEndpoint(originalText: string): 'start' | 'end' | undefined {
  const text = originalText.trim();
  const targets = new Set<'start' | 'end'>();
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const separator = String.raw`(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)`;
  const amount = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const duration = String.raw`${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)`;
  const shift = String.raw`${duration}\s+${DISCORD_SHIFT_DIRECTION_SOURCE}`;
  if (new RegExp(String.raw`${reference}\s*${separator}\s*${shift}\s+${reference}`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`(?:^|\bfrom\s+)${reference}\s*${separator}\s*${shift}(?!\s+${reference})`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`${shift}\s+${reference}\s*${separator}\s*${reference}`, 'iu').test(text)) targets.add('start');
  if (new RegExp(String.raw`\b(?:end(?:s|ing)?|finish(?:es|ing)?)\s+${shift}\b`, 'iu').test(text)) targets.add('end');
  if (new RegExp(String.raw`\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+${shift}\b`, 'iu').test(text)) targets.add('start');
  collectEndpointCommands(text, amount, duration, targets);
  return targets.size === 1 ? [...targets][0] : undefined;
}

function collectEndpointCommands(text: string, amount: string, duration: string, targets: Set<'start' | 'end'>): void {
  const commandSegments = text.split(/[,;.!?]+|\band\s+(?=(?:move|shift|extend|shorten|pull|push|add)\b)/iu);
  for (const segment of commandSegments) {
    for (const match of segment.matchAll(new RegExp(String.raw`\b(?:move|shift|extend|shorten|pull|push)\s+(?:the\s+)?(start(?:ing)?|end(?:ing)?|finish(?:es|ing)?)(?:\s+point)?\b[^,;.!?]*\b${duration}\b`, 'giu'))) {
      targets.add(match[1]!.toLowerCase().startsWith('start') ? 'start' : 'end');
    }
  }
  for (const match of text.matchAll(new RegExp(String.raw`\badd\s+${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+to\s+(?:the\s+)?(start|end)\b`, 'giu'))) {
    targets.add(match[1]!.toLowerCase() as 'start' | 'end');
  }
  for (const segment of commandSegments) {
    for (const match of segment.matchAll(new RegExp(String.raw`\b(?:the\s+)?(start(?:ing)?|end(?:ing)?|finish(?:es|ing)?)(?:\s+point)?\s+(?:is\s+|was\s+|gets?\s+)?(?:moved|shifted|extended|shortened|pulled|pushed)\b[^,;.!?]*\b${duration}\b`, 'giu'))) {
      targets.add(match[1]!.toLowerCase().startsWith('start') ? 'start' : 'end');
    }
  }
}

export function requestedDiscordRangeEndpointShifts(text: string): Map<'start' | 'end', Record<DiscordShiftDeltaKey, number>> {
  const result = new Map<'start' | 'end', Record<DiscordShiftDeltaKey, number>>();
  const amount = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const pattern = new RegExp(
    String.raw`\b(move|shift|push|pull|extend|shorten)\s+(?:the\s+)?(start|end)(?:ing\s+point)?\s*(?:by\s+)?(${amount})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)(?:\s+(${DISCORD_SHIFT_DIRECTION_SOURCE}))?\b`,
    'giu',
  );
  for (const match of text.matchAll(pattern)) {
    const verb = match[1]!.toLowerCase();
    const target = match[2]!.toLowerCase() as 'start' | 'end';
    const direction = endpointShiftDirection(verb, target, match[5]);
    if (direction === undefined || result.has(target)) return new Map();
    const delta = emptyDiscordShift();
    delta[discordShiftDeltaKey(match[4]!)] = direction * discordShiftAmount(match[3]!);
    result.set(target, delta);
  }
  const addPattern = new RegExp(
    String.raw`\badd\s+(${amount})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+to\s+(?:the\s+)?(start|end)(?:ing\s+point)?\b`,
    'giu',
  );
  for (const match of text.matchAll(addPattern)) {
    const target = match[3]!.toLowerCase() as 'start' | 'end';
    if (result.has(target)) return new Map();
    const delta = emptyDiscordShift();
    delta[discordShiftDeltaKey(match[2]!)] = discordShiftAmount(match[1]!);
    result.set(target, delta);
  }
  return result;
}

function endpointShiftDirection(verb: string, target: 'start' | 'end', explicitDirection: string | undefined): number | undefined {
  if (explicitDirection !== undefined) {
    return /^(?:later|after|afetr|ltaer|latre|laetr|ater)$/iu.test(explicitDirection) ? 1 : -1;
  }
  switch (verb) {
    case 'push': return 1;
    case 'pull': return -1;
    case 'extend': return target === 'start' ? -1 : 1;
    case 'shorten': return target === 'start' ? 1 : -1;
    default: return undefined;
  }
}

export function expectedDiscordReferenceShift(
  originalText: string,
  references: string[],
): Record<DiscordShiftDeltaKey, number> | undefined {
  const text = originalText.trim();
  const anchor = references[0];
  const suffix = references.length === 1 && anchor && text.startsWith(anchor)
    ? text.slice(anchor.length).trim()
    : '';
  // Check the model's delta only when the entire operand is a signed duration.
  // A dash can also introduce a range, so leave other forms to the existing checks.
  const signed = /^([+-])\s*([1-9]\d{0,2})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)$/iu.exec(suffix);
  if (signed) {
    const delta = emptyDiscordShift();
    delta[discordShiftDeltaKey(signed[3]!)] = (signed[1] === '-' ? -1 : 1) * Number(signed[2]);
    return delta;
  }

  const delta = expectedWordedReferenceShift(text, references);
  if (!delta) return undefined;
  // A dash in a range separates endpoints. Otherwise the sign and the words must agree.
  if (suffix.startsWith('+') && DISCORD_SHIFT_DELTA_KEYS.some(key => delta[key] < 0)) return undefined;
  if (suffix.startsWith('-') && anchor && !discordReferenceRequestsRange(text, anchor)
    && DISCORD_SHIFT_DELTA_KEYS.some(key => delta[key] > 0)) return undefined;
  return delta;
}

function emptyDiscordShift(): Record<DiscordShiftDeltaKey, number> {
  return { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0 };
}

function expectedWordedReferenceShift(
  originalText: string,
  references: string[],
): Record<DiscordShiftDeltaKey, number> | undefined {
  let residue = originalText.toLowerCase();
  for (const reference of references) {
    residue = residue.replace(reference.toLowerCase(), ' ');
  }
  if (
    /\b(?:half|quarter)\s+(?:an?\s+)?(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/iu.test(residue)
    || /\b\d+(?:\.\d+|\/\d+)\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/iu.test(residue)
  ) {
    return undefined;
  }
  const result = emptyDiscordShift();
  const shiftAmountSource = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const amountUnitMatches = [...residue.matchAll(new RegExp(String.raw`\b(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))];
  const { consumedRanges, matchedShiftKeys, matchedAmountUnitCount } = collectReferenceShifts(residue, result, shiftAmountSource);
  let matchedShift = matchedAmountUnitCount > 0;
  if (matchedShift && !discordReferenceHasSupportedDurationRelationship(originalText)) {
    return undefined;
  }

  const dayOffset = relativeReferenceDayOffset(residue, originalText, matchedShiftKeys);
  if (dayOffset === undefined) return undefined;
  if (dayOffset !== 0) {
    result.days += dayOffset;
    matchedShift = true;
  }
  if (amountUnitMatches.length !== matchedAmountUnitCount) return undefined;
  if (matchedAmountUnitCount > 1 && !isAdditiveShift(residue, matchedShiftKeys, consumedRanges)) return undefined;
  if (!matchedShift) {
    const calendarOffset = referenceCalendarDayOffset(residue, originalText);
    if (calendarOffset === undefined) return undefined;
    if (calendarOffset !== 0) {
      result.days = calendarOffset;
      matchedShift = true;
    }
  }
  return hasUnconsumedShift(residue, consumedRanges, matchedShift) ? undefined : result;
}

type ShiftSpan = { start: number; end: number };

function collectReferenceShifts(residue: string, result: Record<DiscordShiftDeltaKey, number>, shiftAmountSource: string) {
  const amountUnitDirection = new RegExp(String.raw`\b(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+(${DISCORD_SHIFT_DIRECTION_SOURCE})\b`, 'giu');
  let matchedAmountUnitCount = 0;
  const matchedShiftKeys = new Set<DiscordShiftDeltaKey>();
  const consumedRanges: ShiftSpan[] = [];
  const recordShift = (match: RegExpMatchArray, amountIndex: number, unitIndex: number, direction: number) => {
    const range = match.index === undefined ? undefined : { start: match.index, end: match.index + match[0].length };
    if (range !== undefined && consumedRanges.some((consumed) => rangesOverlap(consumed.start, consumed.end - consumed.start, range.start, range.end - range.start))) {
      return;
    }
    const amount = discordShiftAmount(match[amountIndex]!);
    const key = discordShiftDeltaKey(match[unitIndex]!);
    result[key] += direction * amount;
    matchedAmountUnitCount += 1;
    matchedShiftKeys.add(key);
    if (range !== undefined) consumedRanges.push(range);
  };
  recordDurationPhrases(residue, amountUnitDirection, shiftAmountSource, recordShift);
  return { consumedRanges, matchedShiftKeys, matchedAmountUnitCount };
}

function recordDurationPhrases(
  residue: string,
  amountUnitDirection: RegExp,
  shiftAmountSource: string,
  recordShift: (match: RegExpMatchArray, amountIndex: number, unitIndex: number, direction: number) => void,
): void {
  for (const match of residue.matchAll(amountUnitDirection)) {
    const direction = /^(?:later|after|afetr|ltaer|latre|laetr|ater)$/iu.test(match[3]!) ? 1 : -1;
    recordShift(match, 1, 2, direction);
  }
  recordRangeEndpointShifts(residue, shiftAmountSource, recordShift);
  for (const match of residue.matchAll(new RegExp(String.raw`\b(?:go|move|shift)\s+(forward|ahead|back|backward)\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 2, 3, /^(?:forward|ahead)$/iu.test(match[1]!) ? 1 : -1);
  }
}

function recordRangeEndpointShifts(
  residue: string,
  shiftAmountSource: string,
  recordShift: (match: RegExpMatchArray, amountIndex: number, unitIndex: number, direction: number) => void,
): void {
  for (const match of residue.matchAll(new RegExp(String.raw`\bextend\s+(?:the\s+)?(start|end)(?:ing\s+point)?\s+by\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 2, 3, match[1]!.toLowerCase() === 'start' ? -1 : 1);
  }
  for (const match of residue.matchAll(new RegExp(String.raw`\bpush\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+by\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 1, 2, 1);
  }
  for (const match of residue.matchAll(new RegExp(String.raw`\bpull\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+by\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 1, 2, -1);
  }
  for (const match of residue.matchAll(new RegExp(String.raw`\bshorten\s+(?:the\s+)?(start|end)(?:ing\s+point)?\s+by\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 2, 3, match[1]!.toLowerCase() === 'start' ? 1 : -1);
  }
  for (const match of residue.matchAll(new RegExp(String.raw`\badd\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+to\s+(?:the\s+)?(?:start|end)\b`, 'giu'))) {
    recordShift(match, 1, 2, 1);
  }
  for (const match of residue.matchAll(new RegExp(String.raw`\bshift\s+(?:the\s+)?(?:start|end)(?:ing\s+point)?\s+(back|backward|forward|ahead)\s+(${shiftAmountSource})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b`, 'giu'))) {
    recordShift(match, 2, 3, /^(?:forward|ahead)$/iu.test(match[1]!) ? 1 : -1);
  }
}

function relativeReferenceDayOffset(residue: string, originalText: string, matchedShiftKeys: Set<DiscordShiftDeltaKey>): number | undefined {
  const yesterdayCount = [...residue.matchAll(/\byesterday\b/giu)].length;
  const tomorrowCount = [...residue.matchAll(/\btomorrow\b/giu)].length;
  if (yesterdayCount > 0 || tomorrowCount > 0) {
    if (yesterdayCount + tomorrowCount > 1) {
      return undefined;
    }
    if (!discordReferenceHasSupportedRelativeDayRelationship(originalText)) {
      return undefined;
    }
    if ([...matchedShiftKeys].some((key) => !['days', 'hours', 'minutes'].includes(key))) {
      return undefined;
    }
  }
  return tomorrowCount - yesterdayCount;
}

function isAdditiveShift(residue: string, matchedShiftKeys: Set<DiscordShiftDeltaKey>, consumedRanges: ShiftSpan[]): boolean {
  if (matchedShiftKeys.size > 1 || matchedShiftKeys.has('months') || matchedShiftKeys.has('years')) return false;
  const orderedRanges = [...consumedRanges].sort((left, right) => left.start - right.start);
  return orderedRanges.slice(1).every((range, index) => {
    const gap = residue.slice(orderedRanges[index]!.end, range.start);
    return /^\s*(?:[,;:–—-]\s*)?(?:(?:and\s+)?then|plus|followed\s+by|after\s+that)\s*[,;:]?\s*$/iu.test(gap);
  });
}

function referenceCalendarDayOffset(residue: string, originalText: string): number | undefined {
  const previousCalendarDayPattern = /\b(?:previous|prior|preceding)\s+(?:calendar\s+)?(?:day|date)\b|\b(?:day|date)\s+(?:before|previous|prior|preceding)\b/giu;
  const followingCalendarDayPattern = /\b(?:following|next)\s+(?:calendar\s+)?(?:day|date)\b|\b(?:day|date)\s+(?:after|following|next)\b/giu;
  const previousCalendarDayCount = [...residue.matchAll(previousCalendarDayPattern)].length;
  const followingCalendarDayCount = [...residue.matchAll(followingCalendarDayPattern)].length;
  if (previousCalendarDayCount + followingCalendarDayCount > 1) {
    return undefined;
  }
  if (previousCalendarDayCount + followingCalendarDayCount === 0) return 0;
  if (!discordReferenceHasSupportedCalendarDayRelationship(originalText)) return undefined;
  return followingCalendarDayCount - previousCalendarDayCount;
}

function hasUnconsumedShift(residue: string, consumedRanges: ShiftSpan[], matchedShift: boolean): boolean {
  let unconsumedResidue = residue;
  for (const range of consumedRanges.sort((left, right) => right.start - left.start)) {
    unconsumedResidue = `${unconsumedResidue.slice(0, range.start)} ${unconsumedResidue.slice(range.end)}`;
  }
  unconsumedResidue = unconsumedResidue.replace(/\b(?:yesterday|tomorrow)\b/giu, ' ');
  if (matchedShift && consumedRanges.length === 0) {
    unconsumedResidue = unconsumedResidue
      .replace(/\b(?:previous|prior|preceding)\s+(?:calendar\s+)?(?:day|date)\b|\b(?:day|date)\s+(?:before|previous|prior|preceding)\b/giu, ' ')
      .replace(/\b(?:following|next)\s+(?:calendar\s+)?(?:day|date)(?:\s+(?:after|relative\s+to|from))?\b|\b(?:day|date)\s+(?:after|following|next)\b/giu, ' ');
  }
  const unconsumedShiftHint = /\b(?:later|after|afetr|ltaer|latre|laetr|ater|earlier|before|ebefore|befoer|eariler|befor|ealier|previous|prior|preceding|following|next|ago|round(?:ed|ing)?|nearest|floor(?:ed|ing)?|ceil(?:ed|ing)?|ceiling)\b|\blast\s+(?:calendar\s+)?(?:day|week|month|year)s?\b/iu.test(unconsumedResidue);
  return unconsumedShiftHint;
}

export function discordReferenceHasSupportedRelativeDayRelationship(text: string): boolean {
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const relativeDay = String.raw`(?:tomorrow|yesterday)`;
  const command = String.raw`(?:set|change|move|shift|make|use)`;
  return new RegExp(String.raw`^\s*${reference}(?!\w)\s+(?:on\s+)?${relativeDay}\b`, 'iu').test(text)
    || new RegExp(String.raw`\b${relativeDay}\s+(?:from|after|before|relative\s+to)\s+${reference}`, 'iu').test(text)
    || new RegExp(String.raw`\b${command}\s+${reference}(?!\w)\s+(?:to|for|by)\s+${relativeDay}\b`, 'iu').test(text)
    || new RegExp(String.raw`${reference}(?!\w)\s*(?:[,;:.!?-]\s*)?(?:(?:and\s+)?then\s+)?${command}\s+(?:it|this|that|the\s+(?:timestamp|reference|time|date))\s+(?:to|for|by)\s+${relativeDay}\b`, 'iu').test(text);
}

function discordReferenceHasSupportedCalendarDayRelationship(text: string): boolean {
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const relativeDay = String.raw`(?:(?:previous|prior|preceding|following|next)\s+(?:calendar\s+)?(?:day|date)|(?:day|date)\s+(?:before|previous|prior|preceding|after|following|next))`;
  return new RegExp(String.raw`^\s*${reference}(?!\w)[^,;.!?]*\b${relativeDay}\b`, 'iu').test(text)
    || new RegExp(String.raw`\b${relativeDay}(?:\s+(?:after|before|relative\s+to|from))?\s+${reference}(?!\w)`, 'iu').test(text)
    || new RegExp(String.raw`\b(?:make|set|change|move|shift|use|keep)\s+${reference}(?!\w)[^,;.!?]*\b${relativeDay}\b`, 'iu').test(text)
    || new RegExp(String.raw`\b(?:use|using|take)\s+(?:the\s+)?${relativeDay}(?:\s+(?:after|before|relative\s+to|from))?\s+${reference}(?!\w)`, 'iu').test(text);
}

function discordReferenceHasSupportedDurationRelationship(text: string): boolean {
  const reference = String.raw`<t:\d+(?::[tTdDfFR])?>`;
  const amount = String.raw`(?:a|an|${DISCORD_TIMESTAMP_AMOUNT_SOURCE})`;
  const duration = String.raw`${amount}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)`;
  const direction = DISCORD_SHIFT_DIRECTION_SOURCE;
  const endpoint = String.raw`(?:start(?:ing)?|end(?:ing)?|finish(?:es|ing)?)`;
  const rangeSeparator = String.raw`(?:to|through|thru|until|til|till)`;
  const endpointJoin = String.raw`(?:(?:[,;:.!?]|[-\u2013\u2014])\s*(?:(?:and\s+)?then\s+|and\s+)?|\band(?:\s+then)?\s+)`;
  const hasReferenceRange = new RegExp(String.raw`${reference}\s*(?:[-\u2013\u2014]|${rangeSeparator})\s*${reference}`, 'iu').test(text)
    || [...text.matchAll(new RegExp(reference, 'giu'))].some((match) => discordReferenceRequestsRange(text, match[0]));
  const durationPatterns = [
    String.raw`^\s*${reference}(?!\w)\s*(?:[-+]|,|;|and\s+then)?\s*(?:(?:about|around|roughly|approximately)\s+)?${duration}\s+${direction}\b`,
    String.raw`^\s*${reference}(?!\w)\s+(?:tomorrow|yesterday)\s*[,;]?\s*(?:(?:and\s+)?then|plus)\s+${duration}\s+${direction}\b`,
    String.raw`^\s*${duration}\s+(?:${direction})(?:\s+than)?\s+${reference}(?!\w)`,
    String.raw`^\s*${duration}\s+(?:before|after)\s+${reference}(?!\w)`,
    String.raw`\b(?:move|shift|change|set|push|pull|extend|shorten)\s+(?:the\s+(?:time|date)\s+of\s+)?${reference}(?!\w)\s*(?:(?:by|to|for)\s+)?(?:(?:about|around|roughly|approximately)\s+)?${duration}\s+${direction}\b`,
    String.raw`${reference}(?!\w)\s*(?:[,;:.!?-]\s*)?(?:(?:and\s+)?then\s+)?(?:move|shift|change|set|push|pull|extend|shorten)\s+(?:it|this|that|the\s+(?:timestamp|reference|time|date))\s*(?:(?:by|to|for)\s+)?(?:(?:about|around|roughly|approximately)\s+)?${duration}\s+${direction}\b`,
    String.raw`^\s*${reference}(?!\w)\s*[,;:.!?-]?\s*(?:go|move|shift)\s+(?:forward|ahead|back|backward)\s+${duration}\b`,
    String.raw`${reference}(?!\w)\s*${rangeSeparator}\s*${duration}\s+${direction}(?:\s+${reference}(?!\w))?`,
    String.raw`${duration}\s+${direction}\s+${reference}(?!\w)\s*${rangeSeparator}\s*${reference}(?!\w)`,
    String.raw`\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+at\s+${reference}(?!\w)\s*${endpointJoin}(?:it\s+)?(?:end(?:s|ing)?|finish(?:es|ing)?)\s+(?:it\s+)?${duration}\s+${direction}\b`,
  ];
  if (durationPatterns.some(pattern => new RegExp(pattern, 'iu').test(text))) return true;
  if (!hasReferenceRange) return false;

  const endpointPatterns = [
    String.raw`\badd\s+${duration}\s+to\s+(?:the\s+)?${endpoint}(?:\s+point)?\b`,
    String.raw`\b(?:move|shift|push|pull|extend|shorten|add)\s+(?:the\s+)?${endpoint}(?:\s+point)?\s*(?:(?:by|to|for)\s+)?(?:(?:about|around|roughly|approximately)\s+)?${duration}(?:\s+${direction})?\b`,
    String.raw`\b(?:the\s+)?${endpoint}(?:\s+point)?\s+(?:(?:is|was|gets?)\s+)?(?:moved|shifted|pushed|pulled|extended|shortened)\s*(?:(?:by|to|for)\s+)?(?:(?:about|around|roughly|approximately)\s+)?${duration}(?:\s+${direction})?\b`,
  ];
  return endpointPatterns.some(pattern => new RegExp(pattern, 'iu').test(text))
    || requestedDiscordRangeArithmeticEndpoint(text) !== undefined;
}

function discordShiftAmount(value: string): number {
  if (/^(?:a|an)$/iu.test(value)) return 1;
  const amount = parseDiscordTimestampAmount(value);
  if (amount === null) throw new Error(`Unsupported Discord shift amount ${value}.`);
  return amount;
}

function discordShiftDeltaKey(value: string): DiscordShiftDeltaKey {
  const normalized = value.toLowerCase();
  if (normalized.startsWith('min')) return 'minutes';
  if (normalized.startsWith('hr') || normalized.startsWith('hour')) return 'hours';
  if (normalized.startsWith('day')) return 'days';
  if (normalized.startsWith('week')) return 'weeks';
  if (normalized.startsWith('month')) return 'months';
  return 'years';
}
