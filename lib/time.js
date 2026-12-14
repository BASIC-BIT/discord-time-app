import {
  Temporal, resolveManualDraft, seedManualDraft, resolveTimeZone, stripResolvedTimeZoneText,
  DISCORD_TIMESTAMP_MAX_EPOCH_SECONDS as MAX
} from './calendar.js';
import { first, last, regions, dates } from './holiday-data.js';
import { normalizeName } from './holiday-name.js';

export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const supportedEpoch = n => Number.isInteger(n) && n >= 0 && n <= MAX;
export const formats = {
  f: 'Date & time', R: 'Relative', t: 'Short time', T: 'Long time', d: 'Short date',
  D: 'Long date', F: 'Full date & time', s: 'Compact date & time', S: 'Compact with seconds'
};
const desktopCodes = ['d', 'D', 't', 'T', 'f', 'F', 'R'];
const clock = { hour: 'numeric', minute: '2-digit' };
const date = { month: 'long', day: 'numeric', year: 'numeric' };
const short = { month: '2-digit', day: '2-digit', year: 'numeric' };
const styles = {
  t: clock, T: { ...clock, second: '2-digit' }, d: short, D: date,
  f: { ...date, ...clock }, F: { weekday: 'long', ...date, ...clock },
  s: { ...short, ...clock }, S: { ...short, ...clock, second: '2-digit' }
};
const locale = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
const labels = Object.fromEntries(Object.entries(styles).map(([key, options]) =>
  [key, new Intl.DateTimeFormat(locale, options)]));
const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });
const units = [[31557600, 'year'], [2629800, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];

export function label(epoch, code, now = Date.now()) {
  if (code !== 'R') return labels[code].format(epoch * 1000);
  const diff = epoch - now / 1000;
  if (Math.abs(diff) < 1) return 'now';
  const [scale, unit] = units.find(([seconds]) => Math.abs(diff) >= seconds);
  return relative.format(Math.round(diff / scale), unit);
}

export function format(result, code, formatPart = label) {
  const start = formatPart(result.epoch, code);
  return result.end == null ? start : start + ' - ' + formatPart(result.end, code);
}

export const markup = (result, code) => format(result, code, (t, f) => '<t:' + t + ':' + f + '>');
const failure = message => ({ status: 'invalid', message });
const instant = (epoch, code = 'f') => supportedEpoch(epoch)
  ? { status: 'resolved', epoch, code }
  : failure('Choose a date between 1970 and 9999.');
const choices = (message, items) => ({ status: 'choose', message, items });

export function draftFor(epoch, now = new Date()) {
  return seedManualDraft({ epochSeconds: epoch ?? null, now, timeZone: zone });
}

export function manual(date, time, timeZone = zone, code = 'f') {
  const result = resolveManualDraft({ date, time, timeZone, offset: null });
  if (result.kind === 'invalid') return failure(result.message);
  if (result.kind === 'valid') return instant(result.choice.epochSeconds, code);
  return choices('This time happens twice. Which UTC offset?', result.choices.map(c =>
    ({ ...instant(c.epochSeconds, code), caption: 'UTC' + c.offset })));
}

const weekday = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const dayPattern = /^(today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)(?:(?:,?\s+(?:at\s+)?)(.+))?$/;
const clockPattern = /^(?:at\s+)?(\d{1,2})(?::(\d\d)(?::(\d\d))?)?\s*(am|pm)?$/;
const discordPattern = /^<t:(\d{1,12})(?::([dDtTfFsSR]))?>$/;
const pad = value => String(value).padStart(2, '0');

// Only accept complete, unambiguous syntax here. Defer other language to the
// deployed parser instead of silently dropping qualifiers, offsets or a second time.
export function parseLocal(input, now = new Date(), timeZone = zone) {
  const raw = input.trim();
  if (!raw) return { status: 'empty' };
  if (raw.length > 1024) return failure('Use 1,024 characters or fewer.');
  const token = raw.match(discordPattern);
  if (token) return instant(Number(token[1]), token[2] || 'f');
  if (/^\d{10}$/.test(raw)) return instant(Number(raw));
  const local = parseExact(raw, now, timeZone);
  if (local.status !== 'cloud') return local;

  // Reuse the desktop resolver. A final named zone may omit the word "time".
  const calendarContext = { timeZone, referenceInstant: now.toISOString() };
  let withZone = raw;
  let lookup = resolveTimeZone({ text: raw, calendarContext });
  if (lookup.status === 'not_found') {
    withZone = raw + ' time';
    lookup = resolveTimeZone({ text: withZone, calendarContext });
  }
  if (lookup.status === 'invalid') return failure('Check the UTC offset.');
  if (!lookup.candidates.length) return local;
  const uniqueText = new Set(lookup.candidates.map(item => item.matchedText.toLowerCase()));
  if (uniqueText.size !== 1) return local;
  const options = lookup.candidates.map(candidate => {
    const remainder = stripResolvedTimeZoneText(withZone, candidate);
    const result = parseExact(remainder, now, candidate.timeZone);
    if (result.status === 'choose') {
      result.items = result.items.map(item => ({ ...item, sourceZone: candidate.timeZone }));
    }
    return { ...result, caption: candidate.label, sourceZone: candidate.timeZone };
  });
  if (options.length === 1 && lookup.status === 'resolved') return options[0];
  if (options.every(item => item.status === 'resolved')) return choices(lookup.clarificationQuestion, options);
  return local;
}

// Match an entire named date in the region's calendar. No partial matches,
// inferred geography for shared zones, or guesses past the generated window.
function calendarDate(text, localNow, timeZone) {
  const region = regions[timeZone];
  if (!region) return null;
  const calendar = dates[region];
  const [, name, specificYear] = normalizeName(text).match(/^(.+?)(?: (\d{4}))?$/) ?? [];
  if (!name || !Object.hasOwn(calendar, name)) return null;
  const entry = calendar[name];
  const year = specificYear ? Number(specificYear) : localNow.year;
  if (year < first || year > last) return null;
  // The desktop defaults a named date to noon and chooses its next occurrence
  // unless a particular year was requested.
  const occurrence = y => {
    const monthDay = String(Array.isArray(entry) ? entry[y - first] : entry).padStart(4, '0');
    return manual(y + '-' + monthDay.slice(0, 2) + '-' + monthDay.slice(2), '12:00', timeZone, 'D');
  };
  let result = occurrence(year);
  if (!specificYear && result.status === 'resolved' && result.epoch * 1000 <= localNow.epochMilliseconds) {
    if (year === last) return null;
    result = occurrence(year + 1);
  }
  return { ...result, region };
}

function parseExact(raw, now, timeZone) {
  const text = raw.toLowerCase().replace(/\s+/g, ' ');
  if (text === 'now') return instant(Math.floor(now.getTime() / 1000));
  const duration = text.match(/^in (\d{1,5})\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)$/);
  if (duration) {
    const seconds = { h: 3600, m: 60, s: 1 }[duration[2][0]];
    return instant(Math.floor(now.getTime() / 1000) + Number(duration[1]) * seconds, 'R');
  }

  const localNow = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone);
  const days = text.match(/^in (\d{1,3}) (day|week)s?$/);
  if (days) {
    const target = localNow.toPlainDate().add({ days: Number(days[1]) * (days[2] === 'week' ? 7 : 1) });
    return manual(target.toString(), localNow.toPlainTime().toString({ smallestUnit: 'second' }), timeZone, 'R');
  }
  const day = text.match(dayPattern);
  let date = localNow.toPlainDate();
  if (day) {
    const index = weekday.indexOf(day[1]);
    if (index >= 0) date = date.add({ days: (index + 1 - date.dayOfWeek + 7) % 7 });
    else if (/^\d/.test(day[1])) {
      try { date = Temporal.PlainDate.from(day[1]); }
      catch { return failure('Check the month and day, or use the calendar.'); }
    } else date = date.add({ days: { today: 0, tomorrow: 1, yesterday: -1 }[day[1]] });
    if (!day[2]) return manual(date.toString(), '12:00', timeZone, 'D');
  }
  const value = day?.[2] ?? text;
  if (/^(?:at )?(noon|midnight)$/.test(value)) {
    return manual(date.toString(), value.endsWith('noon') ? '12:00' : '00:00', timeZone);
  }
  const match = value.match(clockPattern);
  if (!match) return calendarDate(text, localNow, timeZone) ?? { status: 'cloud' };
  const [, hour, minute, second, period] = match;
  const h = Number(hour);
  if (h > 23 || (period && (h === 0 || h > 12)) || Number(minute) > 59 || Number(second) > 59) {
    return failure('Check the time, or pick one on the calendar.');
  }
  const resolve = hh => manual(date.toString(), pad(hh) + ':' + (minute ?? '00') + ':' + (second ?? '00'), timeZone);
  if (!period && h >= 1 && h <= 12) {
    const options = [resolve(h % 12), resolve(h % 12 + 12)];
    if (options.every(option => option.status === 'resolved')) {
      const wall = String(h) + ':' + (minute ?? '00') + (second ? ':' + second : '');
      return choices('Did you mean AM or PM?', options.map((option, i) => ({
        ...option, caption: wall + (i ? ' PM' : ' AM')
      })));
    }
    return failure('Add AM or PM to check this time near the clock change.');
  }
  return resolve(period ? h % 12 + (period === 'pm' ? 12 : 0) : h);
}

function fromEndpoint(response) {
  const range = response.kind === 'time_range';
  const start = range ? response.range?.start : response;
  const end = range ? response.range?.end?.epoch : null;
  if (!supportedEpoch(start?.epoch) || (range && (!supportedEpoch(end) || end <= start.epoch))) return null;
  const code = desktopCodes[start.suggestedFormatIndex] ?? 'f';
  return { ...instant(start.epoch, code), ...(range && { end }) };
}

export function readHosted(response) {
  if (response?.status === 'resolved' && response.validation?.passed === true) {
    const result = fromEndpoint(response);
    if (result) return result;
  }
  if (response?.status === 'needs_clarification') {
    const question = response.clarificationQuestion || 'Which time did you mean?';
    const alternatives = response.clarificationAlternatives;
    if (Array.isArray(alternatives) && alternatives.length) {
      const items = alternatives.map(option => {
        const item = fromEndpoint(option);
        return item && { ...item, caption: option.label || format(item, 'f') };
      });
      if (items.every(Boolean)) return choices(question, items);
    }
    return failure(question);
  }
  return failure('Couldn’t verify that time. Add a day and AM or PM, or use the calendar.');
}
