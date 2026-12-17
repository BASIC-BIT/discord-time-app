import { Temporal } from '@js-temporal/polyfill';
import type { ResolveClockTimeOutput } from '../tools';

export const TWELVE_HOUR_TIME_PATTERN = /\b(\d{1,2})(?:(?::|\.)([0-5]\d))?\s*(am|pm)\b/i;
const COMPACT_MERIDIEM_TIME_PATTERN = /\b(\d{1,2})(?:(?::|\.)([0-5]\d))?\s*([ap])\b/i;
export const TWENTY_FOUR_HOUR_TIME_PATTERN = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;
export const AMBIGUOUS_BARE_COLON_CLOCK_PATTERN = /(?<![\d.])\b(0?[1-9]|1[0-2])[:.]([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?\b|:))/i;
export const AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN = /\b(0?[1-9]|1[0-2])([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)/i;
export const NUMBER_TEXT_PATTERN = String.raw`(?:\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?|thirty(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?|forty(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?|fifty(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?)`;
const RELATIVE_NOON_TIME_PATTERN = new RegExp(String.raw`\b(?:(?<hours>${NUMBER_TEXT_PATTERN})\s+hours?\s+)?(?:past|after)\s+noon(?:\s+and\s+(?<minutes>${NUMBER_TEXT_PATTERN})\s+minutes?)?\b`, 'i');
const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
};

export function extractTimeOfDay(text: string): { hour: number; minute: number; explicit: boolean } {
  const resolved = resolveClockTimeCandidates(text)[0];
  if (resolved) {
    return { hour: resolved.hour, minute: resolved.minute, explicit: true };
  }

  return { hour: 12, minute: 0, explicit: false };
}

export function formatRequestedTime(time: { hour: number; minute: number }): string {
  return `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
}

export function isDefaultDateOnlyNoon(zonedDateTime: Temporal.ZonedDateTime): boolean {
  return zonedDateTime.hour === 12
    && zonedDateTime.minute === 0
    && zonedDateTime.second === 0
    && zonedDateTime.millisecond === 0
    && zonedDateTime.microsecond === 0
    && zonedDateTime.nanosecond === 0;
}

export function resolveClockTimeCandidates(text: string): ResolveClockTimeOutput['candidates'] {
  const candidates = new Map<string, ResolveClockTimeOutput['candidates'][number]>();
  const addCandidate = (candidate: ResolveClockTimeOutput['candidates'][number]) => {
    const key = `${candidate.hour}:${candidate.minute}`;
    const existing = candidates.get(key);
    if (!existing || candidate.confidence > existing.confidence) {
      candidates.set(key, candidate);
    }
  };

  if (/\bmidnight\b/i.test(text)) {
    addCandidate({ hour: 0, minute: 0, normalized: '00:00', assumptions: ['Interpreted midnight as 00:00.'], confidence: 0.95 });
  }
  if (/\bnoon\b/i.test(text)) {
    addCandidate({ hour: 12, minute: 0, normalized: '12:00', assumptions: ['Interpreted noon as 12:00.'], confidence: 0.95 });
  }

  addRelativeNoonCandidate(text, addCandidate);
  const twelveHour = TWELVE_HOUR_TIME_PATTERN.exec(text);
  addMeridiemCandidate(twelveHour, 'pm', addCandidate);
  const compactMeridiem = COMPACT_MERIDIEM_TIME_PATTERN.exec(text);
  addMeridiemCandidate(compactMeridiem, 'p', addCandidate);

  const twentyFourHour = TWENTY_FOUR_HOUR_TIME_PATTERN.exec(text);
  const overlapsTwelveHour = clockMatchesOverlap(twentyFourHour, twelveHour);
  const overlapsCompactMeridiem = clockMatchesOverlap(twentyFourHour, compactMeridiem);
  if (twentyFourHour?.[1] && twentyFourHour[2] && !overlapsTwelveHour && !overlapsCompactMeridiem) {
    const hour = Number(twentyFourHour[1]);
    const minute = Number(twentyFourHour[2]);
    addCandidate({ hour, minute, normalized: formatRequestedTime({ hour, minute }), assumptions: [`Interpreted ${twentyFourHour[0]} as a 24-hour clock time.`], confidence: 0.95 });
  }

  return [...candidates.values()].sort((a, b) => b.confidence - a.confidence);
}

type AddClockCandidate = (candidate: ResolveClockTimeOutput['candidates'][number]) => void;

function addRelativeNoonCandidate(text: string, addCandidate: AddClockCandidate): void {
  const relativeNoon = RELATIVE_NOON_TIME_PATTERN.exec(text);
  if (relativeNoon?.groups) {
    const hours = relativeNoon.groups['hours'] === undefined ? 0 : numberFromText(relativeNoon.groups['hours']);
    const minutes = relativeNoon.groups['minutes'] === undefined ? 0 : numberFromText(relativeNoon.groups['minutes']);
    if (hours !== null && minutes !== null && hours >= 0 && minutes >= 0 && minutes < 60) {
      const totalMinutes = 12 * 60 + hours * 60 + minutes;
      const hour = Math.floor(totalMinutes / 60) % 24;
      const minute = totalMinutes % 60;
      addCandidate({ hour, minute, normalized: formatRequestedTime({ hour, minute }), assumptions: [`Interpreted ${relativeNoon[0]} relative to noon.`], confidence: 0.98 });
    }
  }
}

function addMeridiemCandidate(match: RegExpExecArray | null, pm: 'p' | 'pm', addCandidate: AddClockCandidate): void {
  if (!match?.[1] || !match[3]) return;
  const hour = Number(match[1]) % 12 + (match[3].toLowerCase() === pm ? 12 : 0);
  const minute = Number(match[2] ?? 0);
  const description = pm === 'pm' ? 'a 12-hour clock time' : 'compact AM/PM clock time';
  addCandidate({
    hour,
    minute,
    normalized: formatRequestedTime({ hour, minute }),
    assumptions: [`Interpreted ${match[0]} as ${description}.`],
    confidence: pm === 'pm' ? 0.95 : 0.94,
  });
}

function clockMatchesOverlap(a: RegExpExecArray | null, b: RegExpExecArray | null): boolean {
  return a !== null && b !== null && a.index < b.index + b[0].length && b.index < a.index + a[0].length;
}

export function numberFromText(text: string): number | null {
  const normalized = text.toLowerCase().trim().replace(/-/g, ' ').replace(/\s+/g, ' ');
  if (/^\d{1,2}$/.test(normalized)) {
    return Number(normalized);
  }

  const direct = NUMBER_WORDS[normalized];
  if (direct !== undefined) {
    return direct;
  }

  const [tensWord, onesWord] = normalized.split(' ');
  const tens = tensWord === undefined ? undefined : NUMBER_WORDS[tensWord];
  const ones = onesWord === undefined ? undefined : NUMBER_WORDS[onesWord];
  if (tens !== undefined && tens >= 20 && ones !== undefined && ones > 0 && ones < 10) {
    return tens + ones;
  }

  return null;
}
