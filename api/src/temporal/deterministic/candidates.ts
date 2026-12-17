import { Temporal } from '@js-temporal/polyfill';
import type { ShiftDateTimeInput, SetClockTimeInput } from '../tools';
import type { Weekday, CalendarContext, TemporalPrecision, Candidate } from '../types';

export const WEEKDAY_LOOKUP: Record<Weekday, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 7,
};

const WEEKDAY_NAMES: Record<number, Weekday> = {
  1: 'monday',
  2: 'tuesday',
  3: 'wednesday',
  4: 'thursday',
  5: 'friday',
  6: 'saturday',
  7: 'sunday',
};

const WEEKDAY_PATTERN = /\b(?:(this|next|last)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

let candidateIdSequence = 0;

export function getBaseZonedDateTime(input: ShiftDateTimeInput | SetClockTimeInput): Temporal.ZonedDateTime {
  if ('isoInstant' in input.base) {
    return Temporal.Instant.from(input.base.isoInstant).toZonedDateTimeISO(input.calendarContext.timeZone);
  }

  if ('plainDate' in input.base) {
    return requireZonedDateTimeFromPlain(Temporal.PlainDate.from(input.base.plainDate), input.base.timeZone, Temporal.PlainTime.from('12:00'));
  }

  return Temporal.ZonedDateTime.from(input.base.zonedDateTime);
}

export function zonedDateTimeFromPlain(date: Temporal.PlainDate, timeZone: string, plainTime: Temporal.PlainTime): Temporal.ZonedDateTime | null {
  try {
    return date.toPlainDateTime(plainTime).toZonedDateTime(timeZone, { disambiguation: 'reject' });
  } catch {
    return null;
  }
}

export function requireZonedDateTimeFromPlain(date: Temporal.PlainDate, timeZone: string, plainTime: Temporal.PlainTime): Temporal.ZonedDateTime {
  const zonedDateTime = zonedDateTimeFromPlain(date, timeZone, plainTime);
  if (zonedDateTime === null) {
    throw new Error(`Local time ${date.toString()} ${plainTime.toString({ smallestUnit: 'minute' })} is invalid or ambiguous in ${timeZone}.`);
  }
  return zonedDateTime;
}

export function referenceZdt(calendarContext: CalendarContext): Temporal.ZonedDateTime {
  return Temporal.Instant.from(calendarContext.referenceInstant).toZonedDateTimeISO(calendarContext.timeZone);
}

export function createCandidate(
  zonedDateTime: Temporal.ZonedDateTime,
  precision: TemporalPrecision,
  assumptions: string[],
  provenance: Candidate['provenance'],
): Candidate {
  return {
    id: `cand_${zonedDateTime.epochMilliseconds}_${provenance}_${nextCandidateIdSequence()}`,
    isoInstant: zonedDateTime.toInstant().toString(),
    zonedDateTime: zonedDateTime.toString(),
    timeZone: zonedDateTime.timeZoneId,
    precision,
    assumptions,
    provenance,
  };
}

function nextCandidateIdSequence(): number {
  candidateIdSequence = (candidateIdSequence + 1) % Number.MAX_SAFE_INTEGER;
  return candidateIdSequence;
}

export function extractWeekday(text: string): Weekday | null {
  const match = WEEKDAY_PATTERN.exec(text);
  const weekday = match?.[2]?.toLowerCase() as Weekday | undefined;
  if (!weekday || !isWeekday(weekday)) {
    return null;
  }

  return weekday;
}

export function isWeekday(value: string): value is Weekday {
  return Object.prototype.hasOwnProperty.call(WEEKDAY_LOOKUP, value);
}

export function weekdayFromTemporal(dayOfWeek: number): Weekday {
  const weekday = WEEKDAY_NAMES[dayOfWeek];
  if (!weekday) {
    throw new Error(`Invalid Temporal dayOfWeek: ${dayOfWeek}`);
  }
  return weekday;
}

export function suggestedFormatIndex(text: string, precision: TemporalPrecision): number {
  if (/\b(?:in|ago)\b|\bfrom\s+now\b/i.test(text)) {
    return 6;
  }
  if (precision === 'datetime' && extractWeekday(text) !== null) {
    return 5;
  }
  if (precision === 'date') {
    return 1;
  }
  if (precision === 'time') {
    return 2;
  }
  return 4;
}
