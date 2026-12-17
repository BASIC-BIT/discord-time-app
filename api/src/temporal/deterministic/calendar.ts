import { Temporal } from '@js-temporal/polyfill';
import type { CalendarContext, Candidate, Weekday } from '../types';
import { referenceZdt, zonedDateTimeFromPlain, createCandidate, isWeekday, WEEKDAY_LOOKUP } from './candidates';
import { extractTimeOfDay, formatRequestedTime } from './clocks';

const WEEKDAY_NAME_PATTERN = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const MONTH_NAME_PATTERN = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
export const WEEKDAY_AFTER_NEXT_PATTERN = new RegExp(`^\\s*(?:the\\s+)?(?:${WEEKDAY_NAME_PATTERN})\\s+after\\s+next\\s*$`, 'i');
const FIRST_OF_MONTH_PATTERN = /^\s*(?:the\s+)?(?:first|1st)\s+(?:of\s+)?(?:(?<relativeMonth>this|next|last)\s+)?(?:the\s+)?month\s*$/i;
const DAY_AFTER_TOMORROW_PATTERN = /^\s*(?:the\s+)?day\s+after\s+tomorrow(?:\s+(?:at\s+)?(?<timeText>.+?))?\s*$/i;
const ORDINAL_WEEKDAY_OF_MONTH_PATTERN = new RegExp(
  `^\\s*(?:(?:the\\s+)?day\\s+(?<dayShift>after|before)\\s+)?(?:the\\s+)?(?<ordinal>first|second|third|fourth|fifth|last)\\s+(?<weekday>${WEEKDAY_NAME_PATTERN})\\s+(?:of|in)\\s+(?:(?<relativeMonth>this|next)\\s+month|(?<monthName>${MONTH_NAME_PATTERN})(?:,?\\s+(?<year>\\d{4}))?)(?:\\s+at\\s+(?<timeText>.+?))?\\s*$`,
  'i',
);
const ORDINAL_INDEX: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
};
const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function parseOrdinalWeekdayOfMonth(text: string, calendarContext: CalendarContext): Candidate | null {
  const match = ORDINAL_WEEKDAY_OF_MONTH_PATTERN.exec(text);
  const groups = match?.groups;
  if (!groups) {
    return null;
  }

  const request = ordinalWeekdayRequest(groups);
  if (!request) return null;
  const { weekday, ordinal, relativeMonth, monthName } = request;
  const reference = referenceZdt(calendarContext);
  const monthYear = ordinalWeekdayTargetMonth(reference, relativeMonth, monthName, groups['year']);
  if (monthYear === null) return null;
  const dayShift = groups['dayShift']?.toLowerCase();
  const targetDate = ordinalWeekdayDate(monthYear.year, monthYear.month, weekday, ordinal, dayShift);
  if (targetDate === null) return null;

  const time = ordinalWeekdayTime(groups['timeText']);
  if (time === null) return null;
  const clock = Temporal.PlainTime.from({ hour: time.hour, minute: time.minute });
  let finalZonedDateTime = zonedDateTimeFromPlain(targetDate, calendarContext.timeZone, clock);
  if (finalZonedDateTime === null) return null;
  if (!monthYear.explicitYear && monthName !== undefined && Temporal.Instant.compare(finalZonedDateTime.toInstant(), reference.toInstant()) <= 0) {
    const rolledTargetDate = ordinalWeekdayDate(monthYear.year + 1, monthYear.month, weekday, ordinal, dayShift);
    if (rolledTargetDate === null) return null;
    finalZonedDateTime = zonedDateTimeFromPlain(rolledTargetDate, calendarContext.timeZone, clock);
    if (finalZonedDateTime === null) return null;
  }

  const assumptions = ordinalWeekdayAssumptions(request, dayShift, time);
  return createCandidate(finalZonedDateTime, time.explicit ? 'datetime' : 'date', assumptions, 'shift_math');
}

function ordinalWeekdayRequest(groups: Record<string, string>) {
  const weekday = groups['weekday']?.toLowerCase() as Weekday | undefined;
  const ordinal = groups['ordinal']?.toLowerCase();
  const relativeMonth = groups['relativeMonth']?.toLowerCase();
  const monthName = groups['monthName']?.toLowerCase();
  if (!weekday || !isWeekday(weekday) || !ordinal || (relativeMonth === undefined && monthName === undefined)) {
    return null;
  }
  return { weekday, ordinal, relativeMonth, monthName };
}

function ordinalWeekdayTime(timeText: string | undefined) {
  if (timeText === undefined) return { hour: 12, minute: 0, explicit: false };
  const time = extractTimeOfDay(timeText);
  return time.explicit ? time : null;
}

function ordinalWeekdayAssumptions(
  { ordinal, weekday, relativeMonth, monthName }: NonNullable<ReturnType<typeof ordinalWeekdayRequest>>,
  dayShift: string | undefined,
  time: ReturnType<typeof extractTimeOfDay>,
): string[] {
  const monthDescription = relativeMonth === undefined ? monthName : `${relativeMonth} month`;
  const assumptions = [`Resolved ${ordinal} ${weekday} of ${monthDescription} with calendar arithmetic.`];
  if (dayShift !== undefined) {
    assumptions.push(`Applied one day ${dayShift} the resolved date.`);
  }
  if (time.explicit) {
    assumptions.push(`Applied explicit clock time ${formatRequestedTime(time)}.`);
  } else {
    assumptions.push('Defaulted date-only expression to 12:00 PM local time.');
  }
  return assumptions;
}

export function parseDayAfterTomorrow(text: string, calendarContext: CalendarContext): Candidate | null {
  const match = DAY_AFTER_TOMORROW_PATTERN.exec(text);
  const groups = match?.groups;
  if (!match) {
    return null;
  }

  const time = groups?.['timeText'] === undefined
    ? { hour: 12, minute: 0, explicit: false }
    : extractTimeOfDay(groups['timeText']);
  if (groups?.['timeText'] !== undefined && !time.explicit) {
    return null;
  }

  const reference = referenceZdt(calendarContext);
  const targetDate = reference.toPlainDate().add({ days: 2 });
  const target = zonedDateTimeFromPlain(targetDate, calendarContext.timeZone, Temporal.PlainTime.from({ hour: time.hour, minute: time.minute }));
  if (target === null) {
    return null;
  }
  const assumptions = ['Resolved day after tomorrow as two calendar days after the reference date.'];
  if (time.explicit) {
    assumptions.push(`Applied explicit clock time ${formatRequestedTime(time)}.`);
  } else {
    assumptions.push('Defaulted date-only expression to 12:00 PM local time.');
  }

  return createCandidate(target, time.explicit ? 'datetime' : 'date', assumptions, 'shift_math');
}

function ordinalWeekdayDate(
  year: number,
  month: number,
  weekday: Weekday,
  ordinal: string,
  dayShift: string | undefined,
): Temporal.PlainDate | null {
  const targetDay = ordinal === 'last'
    ? lastWeekdayOfMonth(year, month, weekday)
    : nthWeekdayOfMonth(year, month, weekday, ORDINAL_INDEX[ordinal] ?? 0);
  if (targetDay === null) {
    return null;
  }

  let targetDate = Temporal.PlainDate.from({ year, month, day: targetDay });
  if (dayShift === 'after') {
    targetDate = targetDate.add({ days: 1 });
  } else if (dayShift === 'before') {
    targetDate = targetDate.subtract({ days: 1 });
  }
  return targetDate;
}

function ordinalWeekdayTargetMonth(
  reference: Temporal.ZonedDateTime,
  relativeMonth: string | undefined,
  monthName: string | undefined,
  yearText: string | undefined,
): { year: number; month: number; explicitYear: boolean } | null {
  if (relativeMonth !== undefined) {
    const targetMonth = reference.toPlainDate().with({ day: 1 }).add({ months: relativeMonth === 'next' ? 1 : 0 });
    return { year: targetMonth.year, month: targetMonth.month, explicitYear: false };
  }

  const month = monthName === undefined ? undefined : MONTH_INDEX[monthName];
  if (month === undefined) {
    return null;
  }
  const explicitYear = yearText !== undefined;
  const year = explicitYear ? Number(yearText) : reference.year;
  if (!Number.isInteger(year) || year < 1) {
    return null;
  }
  return { year, month, explicitYear };
}

function nthWeekdayOfMonth(year: number, month: number, weekday: Weekday, ordinal: number): number | null {
  if (ordinal < 1) {
    return null;
  }
  const firstOfMonth = Temporal.PlainDate.from({ year, month, day: 1 });
  const delta = (WEEKDAY_LOOKUP[weekday] - firstOfMonth.dayOfWeek + 7) % 7;
  const day = 1 + delta + (ordinal - 1) * 7;
  return day <= firstOfMonth.daysInMonth ? day : null;
}

function lastWeekdayOfMonth(year: number, month: number, weekday: Weekday): number {
  const firstOfMonth = Temporal.PlainDate.from({ year, month, day: 1 });
  const lastOfMonth = firstOfMonth.with({ day: firstOfMonth.daysInMonth });
  const delta = (lastOfMonth.dayOfWeek - WEEKDAY_LOOKUP[weekday] + 7) % 7;
  return lastOfMonth.subtract({ days: delta }).day;
}

export function parseMonthBoundary(text: string, calendarContext: CalendarContext): Candidate | null {
  const match = FIRST_OF_MONTH_PATTERN.exec(text);
  if (!match) {
    return null;
  }

  const reference = referenceZdt(calendarContext);
  const relativeMonth = match.groups?.['relativeMonth']?.toLowerCase();
  let targetDate = reference.toPlainDate().with({ day: 1 });
  if (relativeMonth === 'next') {
    targetDate = targetDate.add({ months: 1 });
  } else if (relativeMonth === 'last') {
    targetDate = targetDate.subtract({ months: 1 });
  }
  let target = zonedDateTimeFromPlain(targetDate, calendarContext.timeZone, Temporal.PlainTime.from('12:00'));
  if (target === null) {
    return null;
  }
  if (relativeMonth === undefined && Temporal.Instant.compare(target.toInstant(), reference.toInstant()) <= 0) {
    targetDate = targetDate.add({ months: 1 });
    target = zonedDateTimeFromPlain(targetDate, calendarContext.timeZone, Temporal.PlainTime.from('12:00'));
    if (target === null) {
      return null;
    }
  }

  return createCandidate(
    target,
    'date',
    [relativeMonth === undefined
      ? 'Resolved first of the month to the next first-of-month at 12:00 PM local time.'
      : `Resolved first of ${relativeMonth} month at 12:00 PM local time.`],
    'shift_math',
  );
}
