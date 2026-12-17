import { Temporal } from '@js-temporal/polyfill';
import * as chrono from 'chrono-node';
import type { CalendarContext, Candidate, TemporalAgentContext, TemporalChronoCandidateContext } from '../types';
import { referenceZdt, zonedDateTimeFromPlain, createCandidate } from './candidates';
import { extractTimeOfDay, AMBIGUOUS_BARE_COLON_CLOCK_PATTERN, AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN } from './clocks';
import { hasTrailingBareHour, isPartialChronoParse, removeParsedText } from '../chrono-coverage';

export function parseWithChrono(text: string, calendarContext: CalendarContext): Candidate | null {
  const reference = referenceZdt(calendarContext);
  const referenceDate = chronoReferenceDate(reference);
  const results = chrono.parse(text, referenceDate, { forwardDate: true });
  const first = results[0];
  if (!first) {
    return null;
  }
  // A single-candidate tool must not silently discard another date or range endpoint.
  if (results.length !== 1 || first.end != null) {
    return null;
  }

  const start = first.start;
  if (isPartialChronoParse(text, first.text, start, hasBareNumericTimeSignal)) {
    return null;
  }

  const resolved = resolveChronoDateTime(start, text, calendarContext);
  if (resolved === null) return null;
  const { zonedDateTime, time } = resolved;
  const assumptions = ['Parsed with chrono-node using user calendar context.'];
  if (!time.hasTime) {
    assumptions.push('Defaulted date-only expression to 12:00 PM local time.');
  }

  return createCandidate(zonedDateTime, time.hasTime ? 'datetime' : 'date', assumptions, 'chrono');
}

export function chronoContextFromText(text: string, calendarContext: CalendarContext): TemporalAgentContext['chrono'] {
  const reference = referenceZdt(calendarContext);
  const first = chrono.parse(text, chronoReferenceDate(reference), { forwardDate: true })[0];
  if (!first) {
    return { status: 'no_match' };
  }

  const context: TemporalAgentContext['chrono'] = {
    status: 'matched',
    matchedText: first.text,
    index: first.index,
    coverage: {
      matchedChars: first.text.length,
      inputChars: text.trim().length,
    },
  };
  const unparsedText = removeParsedText(text, first.text).replace(/\s+/g, ' ').trim();
  if (unparsedText.length > 0) {
    context.unparsedText = unparsedText;
  }
  const candidate = chronoCandidateContext(first.start, text, calendarContext);
  if (candidate) {
    context.candidate = candidate;
  }

  return context;
}

function resolveChronoDateTime(start: chrono.ParsedComponents, originalText: string, calendarContext: CalendarContext) {
  const year = start.get('year');
  const month = start.get('month');
  const day = start.get('day');
  if (!year || !month || !day) {
    return null;
  }

  const time = chronoTimeFields(start, originalText);
  const zonedDateTime = zonedDateTimeFromPlain(
    Temporal.PlainDate.from({ year, month, day }),
    calendarContext.timeZone,
    Temporal.PlainTime.from({ hour: time.hour, minute: time.minute, second: time.second, millisecond: time.millisecond }),
  );
  if (zonedDateTime === null) {
    return null;
  }
  return { zonedDateTime, time };
}

function chronoCandidateContext(
  start: chrono.ParsedComponents,
  originalText: string,
  calendarContext: CalendarContext,
): TemporalChronoCandidateContext | null {
  const resolved = resolveChronoDateTime(start, originalText, calendarContext);
  if (resolved === null) return null;
  const { zonedDateTime, time } = resolved;
  return {
    isoInstant: zonedDateTime.toInstant().toString(),
    zonedDateTime: zonedDateTime.toString(),
    timeZone: zonedDateTime.timeZoneId,
    precision: time.hasTime ? 'datetime' : 'date',
  };
}

function chronoTimeFields(start: chrono.ParsedComponents, originalText: string): {
  hasTime: boolean;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
} {
  const requestedTime = extractTimeOfDay(originalText);
  const hasTime = start.isCertain('hour') || requestedTime.explicit;
  if (!hasTime) {
    return { hasTime, hour: 12, minute: 0, second: 0, millisecond: 0 };
  }

  return {
    hasTime,
    hour: start.isCertain('hour') ? start.get('hour') ?? requestedTime.hour : requestedTime.hour,
    minute: start.isCertain('minute') ? start.get('minute') ?? 0 : requestedTime.minute,
    second: start.isCertain('second') ? start.get('second') ?? 0 : 0,
    millisecond: start.isCertain('millisecond') ? start.get('millisecond') ?? 0 : 0,
  };
}

function chronoReferenceDate(reference: Temporal.ZonedDateTime): Date {
  return new Date(
    reference.year,
    reference.month - 1,
    reference.day,
    reference.hour,
    reference.minute,
    reference.second,
    reference.millisecond,
  );
}

const LEADING_BARE_HOUR_BEFORE_DATE_PATTERN = /^\s*(?:0?[1-9]|1[0-2])\s+(?=(?:today|tomorrow|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|next|last|this|coming|upcoming)\b)/i;

function hasLeadingBareNumericTimeSignal(text: string): boolean {
  return LEADING_BARE_HOUR_BEFORE_DATE_PATTERN.test(text);
}

export function hasBareNumericTimeSignal(text: string): boolean {
  return hasTrailingBareNumericTimeSignal(text) || hasLeadingBareNumericTimeSignal(text);
}

function hasTrailingBareNumericTimeSignal(text: string): boolean {
  const trimmed = text.trim();
  if (/\b(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?[0-5]\d)?\s*$/i.test(trimmed) || /(?:^|\s)[+-]\d{2}(?::?[0-5]\d)\s*$/i.test(trimmed)) {
    return false;
  }
  if (/\b(?:[01]?\d|2[0-3]):[0-5]\d\s*$/.test(trimmed)) {
    return false;
  }
  return hasTrailingBareHour(trimmed);
}

export function hasAmbiguousBareMeridiemTimeSignal(text: string): boolean {
  const clockText = text.replace(/(?:\b(?:utc|gmt)\s*)?[+-]\d{2}:\d{2}\b/giu, ' ');
  return AMBIGUOUS_BARE_COLON_CLOCK_PATTERN.test(clockText)
    || AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN.test(clockText)
    || hasBareNumericTimeSignal(text);
}

export function parseBareTwentyFourHour(text: string, calendarContext: CalendarContext): Candidate | null {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) {
    return null;
  }

  const hour = Number(trimmed);
  if (hour < 13 || hour > 23) {
    return null;
  }

  return parseWithChrono(`${String(hour).padStart(2, '0')}:00`, calendarContext);
}
