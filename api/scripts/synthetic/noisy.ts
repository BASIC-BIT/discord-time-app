import {
  calendarClockPlanner,
  bareHourClarificationPlanner,
  weekdayShortClockSuffixAmbiguityPlanner,
  weekdayTypoClockPlanner,
  eventPostPlanner,
} from './clocks';
import { explicitTimestampRow } from './reference';
import { row, planner, plan, step, delta, type TemporalIrTrainingRow, type Split } from './row';
import { weekdays, title } from './vocabulary';

export function noisyHumanInputSeedRows(): TemporalIrTrainingRow[] {
  return [
    noisyBareClockRow('noisy-frist-febuary-bare-minute-train', 'frist of Febuary 2:30', 'first of February', 2, 30, ['month-boundary', 'month-typo', 'ordinal-typo', 'colon-clock'], 'train'),
    noisyBareClockRow('noisy-septmber-suffix-bare-compact-validation', 'first of septmberrr 745', 'first of September', 7, 45, ['month-boundary', 'month-typo', 'noise-suffix', 'compact-clock'], 'validation'),
    noisyBareClockRow('noisy-decemeber-suffix-bare-dotted-holdout', 'first  of   Decemeberzz 9.45', 'first of December', 9, 45, ['month-boundary', 'month-typo', 'noise-suffix', 'clock-separator-variance'], 'holdout'),
    noisyBareClockRow('noisy-wensday-suffix-bare-minute-train', 'wensdayy 4:30', 'wednesday', 4, 30, ['weekday-anchor', 'weekday-typo', 'noise-suffix', 'colon-clock'], 'train'),
    noisyBareClockRow('noisy-tomorow-suffix-bare-compact-train', 'tomoroww 1130', 'tomorrow', 11, 30, ['relative', 'relative-typo', 'noise-suffix', 'compact-clock'], 'train'),
    noisyExplicitClockRow('noisy-frst-octber-explicit-clock-train', 'frst of octber at 6pm', 'first of October', '6pm', 'First of October 6 PM', ['month-boundary', 'month-typo', 'ordinal-typo', 'explicit-clock'], 'train'),
    noisyExplicitClockRow('noisy-monndayy-explicit-clock-validation', 'monndayy 10:15pm', 'monday', '10:15pm', 'Monday 10:15 PM', ['weekday-anchor', 'weekday-typo', 'noise-suffix', 'explicit-clock'], 'validation'),
    row({
      id: 'noisy-nextfriday-run-together-clock-holdout',
      text: 'nextfriday 4:30pm',
      split: 'holdout',
      tags: ['noisy-human-input', 'weekday-anchor', 'run-together', 'ambiguity', 'explicit-clock'],
      output: planner('clarification', 'Normalize the run-together next-weekday phrase while preserving top-level next-weekday ambiguity.', [plan('Which Friday at 4:30 PM?', [
        step({ operation: 'resolve_weekday_anchor', weekday: 'friday', weekdayAnchor: 'next_ambiguous', precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: '4:30pm' }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2)], 'Do you mean the upcoming Friday or the Friday after that?'),
    }),
  ];
}

function noisyBareClockRow(id: string, text: string, query: string, hour: number, minute: number, tags: string[], split: Split): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['noisy-human-input', 'ambiguity', 'bare-hour', ...tags],
    output: bareHourClarificationPlanner(query, hour, minute),
  });
}

function noisyExplicitClockRow(id: string, text: string, query: string, clockText: string, label: string, tags: string[], split: Split): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['noisy-human-input', ...tags],
    output: calendarClockPlanner(
      'Normalize noisy temporal spelling, then resolve the date and explicit clock separately.',
      label, query, clockText,
    ),
  });
}

export function weekdayTypoSeedRows(): TemporalIrTrainingRow[] {
  return [
    weekdayTypoClockRow('weekday-typo-tu-9pm-train', 'tu 9pm', 'tuesday', '9pm', 'Tuesday 9 PM'),
    weekdayTypoClockRow('weekday-typo-clock-first-tu-9pm-train', '9pm tu', 'tuesday', '9pm', 'Tuesday 9 PM'),
    weekdayTypoClockRow('weekday-typo-clock-first-tue-1015pm-train', '10:15pm tue', 'tuesday', '10:15pm', 'Tuesday 10:15 PM'),
    weekdayTypoClockRow('weekday-typo-weddd-6pm-train', 'weddd 6pm', 'wednesday', '6pm', 'Wednesday 6 PM'),
    weekdayTypoClockRow('weekday-typo-clock-first-weddd-7pm-train', '7pm weddd', 'wednesday', '7pm', 'Wednesday 7 PM'),
    weekdayTypoClockRow('weekday-typo-thrs-9pm-train', 'thrs 9pm', 'thursday', '9pm', 'Thursday 9 PM'),
    weekdayTypoClockRow('weekday-typo-thurr-8pm-train', 'thurr 8pm', 'thursday', '8pm', 'Thursday 8 PM'),
    weekdayTypoClockRow('weekday-typo-friii-7pm-validation', 'friii 7pm', 'friday', '7pm', 'Friday 7 PM', 'validation'),
    weekdayTypoClockRow('weekday-typo-satt-4pm-validation', 'satt 4pm', 'saturday', '4pm', 'Saturday 4 PM', 'validation'),
  ];
}

export function relativeTypoSeedRows(): TemporalIrTrainingRow[] {
  return [
    relativeClockRow('relative-typo-tmrw-5pm-train', 'tmrw 5pm', 'tomorrow', '5pm', 'Tomorrow 5 PM', ['relative-typo']),
    relativeClockRow('relative-typo-tomrw-1630-train', 'tomrw at 16:30', 'tomorrow', '16:30', 'Tomorrow 16:30', ['relative-typo', 'clock-24h']),
    relativeClockRow('relative-typo-tommorrow-430pm-validation', 'tommorrow 4:30pm', 'tomorrow', '4:30pm', 'Tomorrow 4:30 PM', ['relative-typo'], 'validation'),
    row({
      id: 'relative-typo-tomrw-bare-5-validation',
      text: 'tomrw 5',
      split: 'validation',
      tags: ['relative', 'relative-typo', 'ambiguity', 'bare-hour'],
      output: bareHourClarificationPlanner('tomorrow', 5, 0),
    }),
  ];
}

export function nextWeekdayTypoSeedRows(): TemporalIrTrainingRow[] {
  return [
    nextWeekdayTypoClockRow('next-weekday-typo-nexxt-frii-7pm-train', 'nexxt frii 7pm', 'friday', '7pm', '7 PM'),
    nextWeekdayTypoClockRow('next-weekday-typo-nxt-sat-6pm-train', 'nxt sat 6pm', 'saturday', '6pm', '6 PM'),
    nextWeekdayTypoClockRow('next-weekday-typo-nextt-tu-9pm-validation', 'nextt tu 9pm', 'tuesday', '9pm', '9 PM', 'validation'),
  ];
}

export function monthDateSeedRows(): TemporalIrTrainingRow[] {
  return [
    correctedCalendarRow('month-typo-septembar-date-train', 'septembar 4 2026 9pm', 'September 4 2026 9pm', ['month-typo', 'explicit-clock']),
    correctedCalendarRow('month-typo-febuary-date-train', 'febuary 12 2027 10am', 'February 12 2027 10am', ['month-typo', 'explicit-clock']),
    correctedCalendarRow('month-typo-novemebr-date-validation', 'novemebr 5 2028 18:45', 'November 5 2028 18:45', ['month-typo', 'explicit-clock', 'clock-24h'], 'validation'),
    correctedCalendarRow('month-abbrev-sep-dot-date-train', 'sep. 8 2026 7:15pm', 'September 8 2026 7:15pm', ['month-abbrev', 'punctuation', 'explicit-clock']),
  ];
}

export function datePermutationSeedRows(): TemporalIrTrainingRow[] {
  return [
    correctedCalendarRow('date-dot-separator-train', '2026.05.30 21:00', '2026-05-30 21:00', ['date-separator-variance', 'clock-24h']),
    correctedCalendarRow('date-space-separated-ymd-validation', '2026 05 31 20:15', '2026-05-31 20:15', ['date-separator-variance', 'whitespace', 'clock-24h'], 'validation'),
    correctedCalendarRow('date-uppercase-month-train', 'JUNE 4 2026 8PM', 'June 4 2026 8pm', ['casing', 'explicit-clock']),
    correctedCalendarRow('date-weird-spacing-train', 'May    30   2026    9pm', 'May 30 2026 9pm', ['whitespace', 'explicit-clock']),
    correctedCalendarRow('clock-dot-separator-train', 'June 3 2026 9.30pm', 'June 3 2026 9:30pm', ['clock-separator-variance', 'explicit-clock']),
  ];
}

export function eventPostPermutationSeedRows(): TemporalIrTrainingRow[] {
  return [
    eventPostRow('event-post-multiline-typo-train', 'Club night:\nFrii May 30\nDoors 7pm\nMain set 11pm', 'Friday May 30', '7pm', '11pm', ['event-post', 'weekday-typo', 'multiline']),
    eventPostRow('event-post-month-typo-train', 'sat mayy 30 doors 6pm main 10pm', 'Saturday May 30', '6pm', '10pm', ['event-post', 'month-typo', 'multi-time']),
    eventPostRow('event-post-link-noise-validation', 'Tickets soon - Sunday June 7 - doors 8:15pm - main 10:45pm - https://example.invalid', 'Sunday June 7', '8:15pm', '10:45pm', ['event-post', 'noise', 'multi-time'], 'validation'),
  ];
}

export function compoundTypoSeedRows(): TemporalIrTrainingRow[] {
  return [
    row({
      id: 'anchor-offset-typo-weekday-relative-train',
      text: 'day aftr next satturday at 12:45',
      tags: ['weekday-anchor', 'weekday-typo', 'relative-typo', 'offset', 'explicit-clock', 'clock-24h'],
      output: planner('plans', 'Correct the typo, use next Saturday as the anchor, preserve the explicit 24-hour clock, and shift by one day.', [plan('Day after next Saturday at 12:45', [
        step({ operation: 'resolve_calendar_query', query: 'next saturday', precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: '12:45' }),
        step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta({ days: 1 }), precision: 'datetime' }),
      ], 2)]),
    }),
    row({
      id: 'recursive-relative-typo-tomorow-train',
      text: 'the day after the day after tomorow',
      tags: ['relative', 'relative-typo', 'recursive-composition', 'offset'],
      output: planner('plans', 'Correct tomorrow typo and collapse two day-after modifiers into one day shift.', [plan('Two days after tomorrow', [
        step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ days: 2 }), precision: 'relative' }),
      ], 1)]),
    }),
  ];
}

export function criticalBoundarySeedRows(): TemporalIrTrainingRow[] {
  return [
    explicitTimestampRow('epoch-zero-boundary-repeat-1-train', '0', 'Unix epoch zero', 'train'),
    explicitTimestampRow('epoch-zero-boundary-repeat-2-train', '0', 'Unix epoch zero', 'train'),
    explicitTimestampRow('epoch-zero-boundary-padded-short-train', '00', 'Unix epoch zero', 'train'),
    explicitTimestampRow('epoch-zero-boundary-discord-relative-train', '<t:0:R>', 'Discord epoch zero', 'train'),
    relativeClockRow('relative-typo-uppercase-tmrw-430pm-train', 'TMRW 4:30pm', 'tomorrow', '4:30pm', 'Tomorrow 4:30 PM', ['relative-typo', 'casing', 'whitespace']),
    relativeClockRow('relative-typo-uppercase-spaced-tmrw-515pm-train', 'TMRW   5:15pm', 'tomorrow', '5:15pm', 'Tomorrow 5:15 PM', ['relative-typo', 'casing', 'whitespace']),
    relativeClockRow('relative-typo-lowercase-tmrw-415pm-train', 'tmrw at 4:15pm', 'tomorrow', '4:15pm', 'Tomorrow 4:15 PM', ['relative-typo']),
    recursiveDayAfterTomorrowRow('recursive-relative-typo-tomorow-2-repeat-train', 'the day after the day after tomorow', 2, ['relative-typo']),
    recursiveDayAfterTomorrowRow('recursive-relative-tomorrow-2-train', 'the day after the day after tomorrow', 2, []),
    recursiveDayAfterTomorrowRow('recursive-relative-typo-tomorow-3-train', 'the day after the day after the day after tomorow', 3, ['relative-typo']),
    recursiveDayAfterTomorrowRow('recursive-relative-tomorrow-5-no-articles-train', 'day after day after day after day after day after tomorrow', 5, ['critical-boundary']),
    recursiveDayAfterTomorrowRow('recursive-relative-tomorow-5-typo-train', 'the day after the day after the day after the day after the day after tomorow', 5, ['relative-typo', 'critical-boundary']),
    weekdayShortClockSuffixReinforcementRow('weekday-short-clock-suffix-tu-5pma-critical-repeat-1-train', 'tu 5pma', 5),
    weekdayShortClockSuffixReinforcementRow('weekday-short-clock-suffix-tu-5pma-critical-repeat-2-train', 'tu 5pma', 5),
    weekdayShortClockSuffixReinforcementRow('weekday-short-clock-suffix-tue-5pma-critical-train', 'tue 5pma', 5),
    weekdayShortClockSuffixReinforcementRow('weekday-short-clock-suffix-tu-6pma-critical-train', 'tu 6pma', 6),
  ];
}

function recursiveDayAfterTomorrowRow(id: string, text: string, count: number, tags: string[]): TemporalIrTrainingRow {
  return row({
    id,
    text,
    tags: ['relative', 'recursive-composition', 'offset', ...tags],
    output: planner('plans', 'Correct tomorrow typo if present and collapse repeated day-after modifiers into one day shift.', [plan(`${count} days after tomorrow`, [
      step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
      step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ days: count }), precision: 'relative' }),
    ], 1)]),
  });
}

function weekdayShortClockSuffixReinforcementRow(id: string, text: string, hour: number): TemporalIrTrainingRow {
  return row({
    id,
    text,
    referenceInstant: '2026-06-02T04:50:00Z',
    timeZone: 'America/New_York',
    split: 'train',
    tags: ['weekday-anchor', 'weekday-typo', 'relative-typo', 'ambiguity', 'clock-suffix-ambiguity', 'multi-anchor', 'critical-boundary'],
    output: weekdayShortClockSuffixAmbiguityPlanner('tuesday', 'tomorrow', hour),
  });
}

function weekdayTypoClockRow(
  id: string,
  text: string,
  weekday: typeof weekdays[number],
  clockText: string,
  label: string,
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['weekday-anchor', 'weekday-typo', 'explicit-clock'],
    output: weekdayTypoClockPlanner(weekday, clockText, label),
  });
}

export function relativeClockRow(
  id: string,
  text: string,
  normalizedQuery: string,
  clockText: string,
  label: string,
  tags: string[],
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['relative', 'explicit-clock', ...tags],
    output: calendarClockPlanner(
      'Correct the relative-date typo, then resolve the normalized date and explicit clock separately.',
      label, normalizedQuery, clockText,
    ),
  });
}

function nextWeekdayTypoClockRow(
  id: string,
  text: string,
  weekday: typeof weekdays[number],
  clockText: string,
  clockLabel: string,
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['weekday-anchor', 'weekday-typo', 'relative-typo', 'ambiguity', 'explicit-clock'],
    output: planner('clarification', 'Correct the typo while preserving top-level next-weekday ambiguity.', [plan(`Which ${title(weekday)} at ${clockLabel}?`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next_ambiguous', precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: clockText }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2)], `Do you mean the upcoming ${title(weekday)} or the ${title(weekday)} after that?`),
  });
}

function correctedCalendarRow(id: string, text: string, normalizedQuery: string, tags: string[], split: Split = 'train'): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags,
    output: planner('plans', 'Normalize the surface text, then delegate conventional date-time parsing to the deterministic calendar parser.', [plan('Explicit date and time', [step({ operation: 'resolve_calendar_query', query: normalizedQuery, precision: 'datetime' })])]),
  });
}

function eventPostRow(
  id: string,
  text: string,
  query: string,
  doorsText: string,
  mainText: string,
  tags: string[],
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['ambiguity', ...tags],
    output: eventPostPlanner(query, doorsText, mainText),
  });
}
