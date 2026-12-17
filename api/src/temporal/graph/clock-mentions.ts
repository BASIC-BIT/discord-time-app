import { PLAN_WEEKDAYS } from '../plan-ir';

export const WEEKDAY_TEXT_PATTERN = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
export const TOP_LEVEL_NEXT_WEEKDAY_PATTERN = new RegExp(`^\\s*next\\s+(?:${PLAN_WEEKDAYS.join('|')})(?:\\b[\\s\\S]*)?$`, 'i');
export const MONTH_DATE_QUERY_PATTERN = /\b(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:,?\s+\d{4})?\b/i;
const AM_PM_CLOCK_MENTION_PATTERN = /\b(0?[1-9]|1[0-2])(?:[:.]([0-5]\d))?\s*([ap])(?:\.?m\.?)?(?![\w.])/gi;
const AMBIGUOUS_BARE_COLON_CLOCK_PATTERN = /(?<![\d.])\b(0?[1-9]|1[0-2])[:.]([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?\b|:))/gi;
const AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN = /\b(0?[1-9]|1[0-2])([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)/gi;
const AMBIGUOUS_OCLOCK_PATTERN = /\b(0?[1-9]|1[0-2])\s+o['\u2019]clock\b(?!\s*(?:[ap](?:\.?m)?\b))/gi;
const AMBIGUOUS_BOUNDED_BARE_HOUR_PATTERN = /\b(0?[1-9]|1[0-2])\b(?=\s*,?\s*(?:keeping\s+the\s+same\s+calendar\s+day|on\s+(?:the\s+)?(?:following|previous|prior|next)\s+day))/gi;
const EXPLICIT_RANGE_CLOCK_PATTERN = String.raw`(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?|am|pm|a|p)|(?:[01]?\d|2[0-3])[:.][0-5]\d)`;
const EXPLICIT_DATED_TIME_RANGE_PATTERN = new RegExp(String.raw`^\s*(?<dateText>.+?)\s+(?:from\s+)?(?<startText>${EXPLICIT_RANGE_CLOCK_PATTERN})\s*(?:-|–|—|\bto\b|\buntil\b)\s*(?<endText>${EXPLICIT_RANGE_CLOCK_PATTERN})(?<suffixText>.*)$`, 'i');
const EXPLICIT_BARE_TIME_RANGE_PATTERN = new RegExp(String.raw`^\s*(?:(?<prefix>from|between)\s+)?(?<startText>${EXPLICIT_RANGE_CLOCK_PATTERN})\s*(?<separator>-|–|—|\bto\b|\buntil\b|\band\b)\s*(?<endText>${EXPLICIT_RANGE_CLOCK_PATTERN})(?<suffixText>.*)$`, 'i');
const EXPLICIT_RANGE_DATE_SIGNAL_PATTERN = new RegExp(String.raw`\b(?:${MONTH_DATE_QUERY_PATTERN.source}|\d{4}-\d{2}-\d{2}|today|tomorrow|tonight|(?:${PLAN_WEEKDAYS.join('|')}))\b`, 'i');
export type AmbiguousBareClockMention = {
  text: string;
  index: number;
  hour: number;
  minute: number;
  replacementBase: string;
};
export type ExplicitClockMention = { text: string; index: number; label: string; time: { hour: number; minute: number } };
export type ExplicitDatedTimeRangeParts = {
  dateText: string;
  startText: string;
  endText: string;
  suffixText: string;
};
export type ExplicitBareTimeRangeParts = Omit<ExplicitDatedTimeRangeParts, 'dateText'>;

export function parseExplicitDatedTimeRangeParts(text: string): ExplicitDatedTimeRangeParts | null {
  const match = EXPLICIT_DATED_TIME_RANGE_PATTERN.exec(text);
  const groups = match?.groups as Partial<ExplicitDatedTimeRangeParts> | undefined;
  if (groups?.dateText === undefined || groups.startText === undefined || groups.endText === undefined) {
    return null;
  }
  const dateText = groups.dateText.trim();
  if (!EXPLICIT_RANGE_DATE_SIGNAL_PATTERN.test(dateText)) {
    return null;
  }
  return {
    dateText,
    startText: groups.startText.trim(),
    endText: groups.endText.trim(),
    suffixText: groups.suffixText?.trim() ?? '',
  };
}

export function parseExplicitBareTimeRangeParts(text: string): ExplicitBareTimeRangeParts | null {
  const match = EXPLICIT_BARE_TIME_RANGE_PATTERN.exec(text);
  const groups = match?.groups as (Partial<ExplicitBareTimeRangeParts> & {prefix?: string; separator?: string}) | undefined;
  if (groups?.startText === undefined || groups.endText === undefined) {
    return null;
  }
  if (groups.separator?.toLowerCase() === 'and' && groups.prefix?.toLowerCase() !== 'between') return null;
  return {
    startText: groups.startText.trim(),
    endText: groups.endText.trim(),
    suffixText: groups.suffixText?.trim() ?? '',
  };
}

export function ambiguousBareClockMentions(text: string): AmbiguousBareClockMention[] {
  const mentions: AmbiguousBareClockMention[] = [];
  const clockText = maskRecognizedFixedOffsetText(text);
  for (const match of clockText.matchAll(AMBIGUOUS_BARE_COLON_CLOCK_PATTERN)) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (match.index !== undefined) {
      mentions.push({ text: match[0], index: match.index, hour, minute, replacementBase: `${hour}:${String(minute).padStart(2, '0')}` });
    }
  }

  const addUnique = (mention: AmbiguousBareClockMention | null) => {
    if (mention === null) return;
    if (!mentions.some((prior) => rangesOverlap(prior.index, prior.text.length, mention.index, mention.text.length))) {
      mentions.push(mention);
    }
  };

  for (const match of text.matchAll(AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN)) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (match.index !== undefined) {
      addUnique({ text: match[0], index: match.index, hour, minute, replacementBase: `${hour}:${String(minute).padStart(2, '0')}` });
    }
  }
  for (const pattern of [AMBIGUOUS_OCLOCK_PATTERN, AMBIGUOUS_BOUNDED_BARE_HOUR_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      const hour = Number(match[1]);
      if (match.index !== undefined) {
        addUnique({ text: match[0], index: match.index, hour, minute: 0, replacementBase: String(hour) });
      }
    }
  }
  addUnique(trailingBareHourMention(text));
  addUnique(leadingBareHourMention(text));

  return mentions.sort((a, b) => a.index - b.index);
}

export function rangesOverlap(leftIndex: number, leftLength: number, rightIndex: number, rightLength: number): boolean {
  return leftIndex < rightIndex + rightLength && rightIndex < leftIndex + leftLength;
}

function leadingBareHourMention(text: string): AmbiguousBareClockMention | null {
  const match = /^(\s*)(0?[1-9]|1[0-2])\s+(?=(?:today|tomorrow|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|next|last|this|coming|upcoming)\b)/i.exec(text);
  if (!match?.[2]) {
    return null;
  }
  const hour = Number(match[2]);
  return { text: match[2], index: match[1]!.length, hour, minute: 0, replacementBase: String(hour) };
}

function trailingBareHourMention(text: string): AmbiguousBareClockMention | null {
  const trimmed = text.trimEnd();
  const match = /\b(\d{1,2})\s*$/.exec(trimmed);
  if (!match?.[1] || match.index === undefined) {
    return null;
  }

  const precedingCharacter = match.index > 0 ? trimmed[match.index - 1] : undefined;
  if (precedingCharacter === '-' || precedingCharacter === '+') {
    return null;
  }

  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) {
    return null;
  }
  return { text: match[1], index: match.index, hour, minute: 0, replacementBase: String(hour) };
}

export function explicitAmPmClockMentions(text: string): ExplicitClockMention[] {
  return [...text.matchAll(AM_PM_CLOCK_MENTION_PATTERN)].map((match) => {
    const hourText = match[1]!;
    const suffix = match[3]!.toLowerCase();
    let hour = Number(hourText) % 12;
    if (suffix === 'p') {
      hour += 12;
    }
    const minute = Number(match[2] ?? 0);
    return {
      text: match[0],
      index: match.index ?? 0,
      label: formatClockMentionLabel(hour, minute),
      time: { hour, minute },
    };
  });
}

export function formatClockMentionLabel(hour: number, minute: number): string {
  const hour12 = hour % 12 || 12;
  const suffix = hour < 12 ? 'AM' : 'PM';
  return minute === 0 ? `${hour12} ${suffix}` : `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

export function trailingBareHour(text: string): number | null {
  const match = /\b(\d{1,2})\s*$/.exec(text.trim());
  if (!match?.[1]) {
    return null;
  }
  return Number(match[1]);
}

export function maskRecognizedFixedOffsetText(text: string): string {
  return text.replace(/(?:\b(?:utc|gmt)\s*|(?:^|[\s(]))[+-]\d{2}:\d{2}\b/giu, (offset) => ' '.repeat(offset.length));
}
