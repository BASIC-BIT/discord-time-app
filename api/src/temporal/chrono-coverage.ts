import type { ParsedComponents } from 'chrono-node';

const TEMPORAL_SIGNAL_PATTERN = /\b(?:today|tomorrow|yesterday|tonight|noon|midnight|morning|afternoon|evening|day|days|week|weeks|month|months|year|years|hour|hours|minute|minutes|after|before|from|next|last|this|coming|upcoming|at|around|about|by|time|clock)\b|\b\d{1,2}\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i;
const MONTH_DAY_AT_END_PATTERN = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\s*$/i;
const DATE_SIGNAL_PATTERN = /\b(?:today|tomorrow|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|last|this|coming|upcoming)\b/i;

// Browser fallback and the server interpret bare clocks differently.
export function isPartialChronoParse(
  text: string,
  parsedText: string,
  start: ParsedComponents,
  hasBareTime = hasTrailingBareHour,
): boolean {
  if (isOnlyTimeWithExtraWords(text, parsedText, start)) {
    return true;
  }

  if (hasBareTime(text)) {
    return true;
  }

  const remainder = removeParsedText(text, parsedText)
    .replace(/\b(?:please|pls|for|me|us|remind|reminder|meeting|event|schedule|set)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return TEMPORAL_SIGNAL_PATTERN.test(remainder);
}

export function hasTrailingBareHour(text: string): boolean {
  const trimmed = text.trim();
  if (!/\b\d{1,2}\s*$/.test(trimmed)) {
    return false;
  }
  if (MONTH_DAY_AT_END_PATTERN.test(trimmed) || /\b\d{1,2}\/\d{1,2}\s*$/.test(trimmed)) {
    return false;
  }
  return DATE_SIGNAL_PATTERN.test(trimmed);
}

function isOnlyTimeWithExtraWords(text: string, parsedText: string, start: ParsedComponents): boolean {
  const hasDateComponent = start.isCertain('day') || start.isCertain('weekday') || start.isCertain('month') || start.isCertain('year');
  if (hasDateComponent) {
    return false;
  }

  const remainder = removeParsedText(text, parsedText).replace(/\b(?:at|on|the|a|an)\b/gi, ' ').trim();
  return /[a-z]/i.test(remainder);
}

export function removeParsedText(text: string, parsedText: string): string {
  const index = text.toLowerCase().indexOf(parsedText.toLowerCase());
  if (index < 0) {
    return text;
  }
  return `${text.slice(0, index)} ${text.slice(index + parsedText.length)}`;
}
