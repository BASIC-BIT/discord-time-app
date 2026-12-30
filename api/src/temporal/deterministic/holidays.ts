/// <reference path="./date-holidays-data.d.ts" />
import { Temporal } from '@js-temporal/polyfill';
import Holidays, { type HolidaysTypes } from 'date-holidays';
import { data as holidayData } from 'date-holidays/data';
import type { CalendarContext, Candidate, TemporalHolidayHint } from '../types';
import { requireZonedDateTimeFromPlain, createCandidate, referenceZdt, zonedDateTimeFromPlain, isWeekday } from './candidates';
import { extractTimeOfDay, TWELVE_HOUR_TIME_PATTERN, TWENTY_FOUR_HOUR_TIME_PATTERN } from './clocks';

const HOLIDAY_TYPES: HolidaysTypes.HolidayType[] = ['observance', 'optional', 'bank', 'public'];
const IANA_TIME_ZONE_ALIASES: Record<string, string> = {
  'America/Indianapolis': 'America/Indiana/Indianapolis',
};
let supportedHolidayCountryCache: Set<string> | undefined;
const timeZoneCountryCache = new Map<string, string | null>();

interface HolidayMatch {
  name: string;
  isoDate: string;
  country: string;
  instant: Temporal.Instant;
}

export function candidateFromHoliday(
  holiday: { name: string; isoDate: string; country: string },
  calendarContext: CalendarContext,
  time: { hour: number; minute: number; explicit: boolean },
): Candidate {
  const zonedDateTime = requireZonedDateTimeFromPlain(
    Temporal.PlainDate.from(holiday.isoDate),
    calendarContext.timeZone,
    Temporal.PlainTime.from({ hour: time.hour, minute: time.minute }),
  );
  const assumptions = [`Resolved ${holiday.name} using the ${holiday.country} holiday calendar.`];
  if (!time.explicit) {
    assumptions.push('Defaulted date-only expression to 12:00 PM local time.');
  }

  return createCandidate(zonedDateTime, time.explicit ? 'datetime' : 'date', assumptions, 'holiday_library');
}

export function resolveHolidayFromText(text: string, calendarContext: CalendarContext): { name: string; isoDate: string; country: string } | null {
  const query = holidayQuery(text);
  if (!query) {
    return null;
  }

  const reference = referenceZdt(calendarContext);
  const time = extractTimeOfDay(text);
  const explicitYear = extractExplicitYear(text);
  return resolveHolidayByName({ holidayName: query, year: explicitYear, time, calendarContext, reference });
}

export function resolveHolidayByName(input: {
  holidayName: string;
  year: number | null;
  time: { hour: number; minute: number; explicit: boolean };
  calendarContext: CalendarContext;
  reference?: Temporal.ZonedDateTime;
}): { name: string; isoDate: string; country: string } | null {
  return findHolidayMatches(input)[0] ?? null;
}

export function holidayHintsFromText(text: string, calendarContext: CalendarContext): TemporalHolidayHint[] {
  const query = holidayQuery(text);
  if (!query) {
    return [];
  }

  const matches = findHolidayMatches({
    holidayName: query,
    year: extractExplicitYear(text),
    time: { hour: 12, minute: 0, explicit: false },
    calendarContext,
  });

  return matches.slice(0, 5).map((match) => ({
    name: match.name,
    isoDate: match.isoDate,
    country: match.country,
    source: 'date-holidays',
  }));
}

function findHolidayMatches(input: {
  holidayName: string;
  year: number | null;
  time: { hour: number; minute: number; explicit: boolean };
  calendarContext: CalendarContext;
  reference?: Temporal.ZonedDateTime;
}): HolidayMatch[] {
  const query = normalizeHolidayText(input.holidayName);
  if (query.length < 3) {
    return [];
  }

  const reference = input.reference ?? referenceZdt(input.calendarContext);
  const country = holidayCountryFromContext(input.calendarContext);
  if (country === null) {
    return [];
  }
  const holidays = new Holidays(country, {
    timezone: input.calendarContext.timeZone,
    types: HOLIDAY_TYPES,
    languages: input.calendarContext.locale?.slice(0, 2) ?? 'en',
  });
  const years = input.year === null ? [reference.year, reference.year + 1] : [input.year];
  return years
    .flatMap((year) => holidays.getHolidays(year, 'en'))
    .filter((holiday) => holidayNameMatches(query, holiday.name))
    .map((holiday) => {
      const isoDate = holiday.date.slice(0, 10);
      const zonedDateTime = zonedDateTimeFromPlain(
        Temporal.PlainDate.from(isoDate),
        input.calendarContext.timeZone,
        Temporal.PlainTime.from({ hour: input.time.hour, minute: input.time.minute }),
      );
      if (zonedDateTime === null) {
        return null;
      }
      return { name: holiday.name, isoDate, instant: zonedDateTime.toInstant(), country };
    })
    .filter((holiday): holiday is HolidayMatch => holiday !== null)
    .filter((holiday) => input.year !== null || Temporal.Instant.compare(holiday.instant, reference.toInstant()) > 0)
    .sort((a, b) => Temporal.Instant.compare(a.instant, b.instant));
}

function holidayQuery(text: string): string | null {
  const withoutTimes = text
    .replace(TWELVE_HOUR_TIME_PATTERN, ' ')
    .replace(TWENTY_FOUR_HOUR_TIME_PATTERN, ' ')
    .replace(/\b\d{4}\b/g, ' ')
    .replace(/\b(?:midnight|noon|morning|afternoon|evening|tonight)\b/gi, ' ')
    .replace(/\b(?:at|on|the|a|an|this|next|last|coming|upcoming)\b/gi, ' ');
  const normalized = normalizeHolidayText(withoutTimes);
  if (isWeekday(normalized)) {
    return null;
  }
  return normalized.length >= 3 ? normalized : null;
}

function extractExplicitYear(text: string): number | null {
  const match = /\b(\d{4})\b/.exec(text);
  if (!match?.[1]) {
    return null;
  }

  const year = Number(match[1]);
  return year >= 1900 && year <= 2200 ? year : null;
}

function holidayNameMatches(query: string, holidayName: string): boolean {
  const normalizedName = normalizeHolidayText(holidayName);
  if (normalizedName.includes(query)) {
    return true;
  }

  const queryWords = query.split(' ').filter(Boolean);
  return queryWords.length > 0 && queryWords.every((word) => normalizedName.includes(word));
}

function normalizeHolidayText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function holidayCountryFromContext(calendarContext: CalendarContext): string | null {
  const explicitCountry = normalizeCountryCode(calendarContext.country);
  if (explicitCountry !== null && supportedHolidayCountries().has(explicitCountry)) {
    return explicitCountry;
  }

  const localeCountry = countryFromLocale(calendarContext.locale);
  if (localeCountry !== null && countryHasTimeZone(localeCountry, calendarContext.timeZone)) {
    return localeCountry;
  }

  return countryFromTimeZone(calendarContext.timeZone);
}

function countryFromTimeZone(timeZone: string): string | null {
  const cached = timeZoneCountryCache.get(timeZone);
  if (cached !== undefined) {
    return cached;
  }

  const matches = [...supportedHolidayCountries()].filter((country) => countryHasTimeZone(country, timeZone));
  const country = matches.length === 1 ? matches[0]! : null;
  timeZoneCountryCache.set(timeZone, country);
  return country;
}

function countryHasTimeZone(country: string, timeZone: string): boolean {
  const zones = holidayTimeZones(country);
  return candidateHolidayTimeZones(timeZone).some((candidate) => zones.includes(candidate));
}

function holidayTimeZones(country: string): readonly string[] {
  // Avoid constructing every country's holiday rules while the published data matches the API.
  const zones = holidayData.holidays?.[country]?.zones;
  if (Array.isArray(zones) && zones.every(zone => typeof zone === 'string')) return zones;
  try {
    return new Holidays(country).getTimezones() ?? [];
  } catch {
    return [];
  }
}

function candidateHolidayTimeZones(timeZone: string): string[] {
  const alias = IANA_TIME_ZONE_ALIASES[timeZone];
  return alias === undefined || alias === timeZone ? [timeZone] : [timeZone, alias];
}

function supportedHolidayCountries(): Set<string> {
  if (supportedHolidayCountryCache === undefined) {
    supportedHolidayCountryCache = new Set(Object.keys(new Holidays().getCountries('en')));
  }
  return supportedHolidayCountryCache;
}

function countryFromLocale(locale: string | undefined): string | null {
  if (locale === undefined) {
    return null;
  }

  const parts = locale.split(/[-_]/);
  for (const part of parts.slice(1)) {
    const country = normalizeCountryCode(part);
    if (country !== null && supportedHolidayCountries().has(country)) {
      return country;
    }
  }

  return null;
}

function normalizeCountryCode(country: string | undefined): string | null {
  if (country === undefined) {
    return null;
  }

  const normalized = country.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(normalized) ? normalized : null;
}
