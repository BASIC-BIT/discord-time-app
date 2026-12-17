import type { TemporalPlanPlannerOutput } from '../../src/temporal/plan-ir';
import { row, delta, planner, plan, step, type TemporalIrTrainingRow, type Split } from './row';
import { weekdays, hourLabel, title, displayClockText } from './vocabulary';

export function weekdayShortClockSuffixAmbiguitySeedRows(): TemporalIrTrainingRow[] {
  const rows: Array<{ id: string; text: string; hour: number; split: Split }> = [
    { id: 'weekday-short-clock-suffix-ambiguous-tue-5pma-train', text: 'tue 5pma', hour: 5, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tu-5pma-train', text: 'tu 5pma', hour: 5, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tu-6pma-validation', text: 'tu 6pma', hour: 6, split: 'validation' },
    { id: 'weekday-short-clock-suffix-ambiguous-tu-4pma-train', text: 'tu 4pma', hour: 4, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tues-7pma-train', text: 'tues 7pma', hour: 7, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tue-8ama-train', text: 'tue 8ama', hour: 8, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tu-9ama-train', text: 'tu 9ama', hour: 9, split: 'train' },
    { id: 'weekday-short-clock-suffix-ambiguous-tues-10pma-validation', text: 'tues 10pma', hour: 10, split: 'validation' },
    { id: 'weekday-short-clock-suffix-ambiguous-tue-11ama-holdout', text: 'tue 11ama', hour: 11, split: 'holdout' },
  ];

  return rows.map((entry) => row({
    id: entry.id,
    text: entry.text,
    referenceInstant: '2026-06-02T04:50:00Z',
    timeZone: 'America/New_York',
    split: entry.split,
    tags: ['weekday-anchor', 'weekday-typo', 'relative-typo', 'ambiguity', 'clock-suffix-ambiguity', 'multi-anchor'],
    output: weekdayShortClockSuffixAmbiguityPlanner('tuesday', 'tomorrow', entry.hour),
  }));
}

export function weekdayShortClockSuffixAmbiguityPlanner(weekday: typeof weekdays[number], relativeQuery: string, hour: number): TemporalPlanPlannerOutput {
  const hourLabelText = hourLabel(hour, 0);
  return planner('clarification', 'Short weekday text and malformed AM/PM suffix create multiple plausible anchors and clock interpretations.', [
    plan(`This ${title(weekday)} ${hourLabelText} AM`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'this', precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}am` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`This ${title(weekday)} ${hourLabelText} PM`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'this', precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}pm` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`${title(relativeQuery)} ${hourLabelText} AM`, [
      step({ operation: 'resolve_calendar_query', query: relativeQuery, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}am` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`${title(relativeQuery)} ${hourLabelText} PM`, [
      step({ operation: 'resolve_calendar_query', query: relativeQuery, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}pm` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`Next ${title(weekday)} ${hourLabelText} AM`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next', precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}am` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`Next ${title(weekday)} ${hourLabelText} PM`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next', precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: `${hour}pm` }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
  ], 'Did you mean Tuesday, tomorrow, or next Tuesday, and AM or PM?');
}

interface BareHourSeed {
  id: string;
  text: string;
  query: string;
  hour: number;
  minute: number;
  split: Split;
  tags: string[];
}

function bareHourRows(rows: BareHourSeed[], tags: string[] = []): TemporalIrTrainingRow[] {
  return rows.map((entry) => row({
    id: entry.id,
    text: entry.text,
    split: entry.split,
    tags: [...tags, 'ambiguity', 'bare-hour', ...entry.tags],
    output: bareHourClarificationPlanner(entry.query, entry.hour, entry.minute),
  }));
}

export function dateAnchorBareHourSeedRows(): TemporalIrTrainingRow[] {
  const hourRows: Array<{ hour: number; day: number; split: Split }> = Array.from({ length: 12 }, (_, index) => ({
    hour: index + 1,
    day: index + 11,
    split: index < 8 ? 'train' : index < 10 ? 'validation' : 'holdout',
  }));
  const rows: BareHourSeed[] = [
    {
      id: 'month-day-bare-hour-ambiguous-train',
      text: 'may 6 6',
      query: 'May 6',
      hour: 6,
      minute: 0,
      split: 'train',
      tags: ['month-day'],
    },
    ...hourRows.map(({ hour, day, split }) => ({
      id: `month-day-bare-hour-${hour}-${split}`,
      text: `june ${day} ${hour}`,
      query: `June ${day}`,
      hour,
      minute: 0,
      split,
      tags: ['month-day'],
    })),
    {
      id: 'month-day-bare-compact-minute-train',
      text: 'june 20 930',
      query: 'June 20',
      hour: 9,
      minute: 30,
      split: 'train',
      tags: ['month-day', 'compact-clock'],
    },
    {
      id: 'month-day-at-bare-hour-validation',
      text: 'july 8 at 7',
      query: 'July 8',
      hour: 7,
      minute: 0,
      split: 'validation',
      tags: ['month-day'],
    },
    {
      id: 'full-date-bare-hour-train',
      text: 'July 9 2026 8',
      query: 'July 9 2026',
      hour: 8,
      minute: 0,
      split: 'train',
      tags: ['full-date'],
    },
    {
      id: 'iso-date-bare-hour-validation',
      text: '2026-07-10 9',
      query: '2026-07-10',
      hour: 9,
      minute: 0,
      split: 'validation',
      tags: ['full-date', 'date-separator-variance'],
    },
    {
      id: 'full-date-bare-compact-minute-holdout',
      text: 'July 11 2026 1015',
      query: 'July 11 2026',
      hour: 10,
      minute: 15,
      split: 'holdout',
      tags: ['full-date', 'compact-clock'],
    },
  ];

  return bareHourRows(rows, ['date-anchor']);
}

export function relativeAndWeekdayBareMinuteSeedRows(): TemporalIrTrainingRow[] {
  const rows: BareHourSeed[] = [
    {
      id: 'relative-anchor-bare-minute-holdout',
      text: 'day after tomorrow 11:34',
      query: 'day after tomorrow',
      hour: 11,
      minute: 34,
      split: 'holdout',
      tags: ['relative-anchor', 'colon-clock'],
    },
    {
      id: 'weekday-leading-bare-minute-validation',
      text: '4:30 Tuesday',
      query: 'Tuesday',
      hour: 4,
      minute: 30,
      split: 'validation',
      tags: ['weekday-anchor', 'leading-clock', 'colon-clock'],
    },
  ];

  return bareHourRows(rows);
}

export function monthBoundaryTypoBareMinuteSeedRows(): TemporalIrTrainingRow[] {
  const rows: BareHourSeed[] = [
    {
      id: 'month-boundary-typo-suffix-bare-minute-holdout',
      text: 'first of Febuarysdf 2:30',
      query: 'first of February',
      hour: 2,
      minute: 30,
      split: 'holdout',
      tags: ['month-boundary', 'month-typo', 'noise-suffix', 'colon-clock'],
    },
    {
      id: 'month-boundary-typo-suffix-bare-minute-train',
      text: 'first of Febuaryzz 4:15',
      query: 'first of February',
      hour: 4,
      minute: 15,
      split: 'train',
      tags: ['month-boundary', 'month-typo', 'noise-suffix', 'colon-clock'],
    },
    {
      id: 'month-boundary-typo-suffix-bare-compact-validation',
      text: '1st of Septembersdf 745',
      query: 'first of September',
      hour: 7,
      minute: 45,
      split: 'validation',
      tags: ['month-boundary', 'month-typo', 'noise-suffix', 'compact-clock'],
    },
  ];

  return bareHourRows(rows);
}

export function eventPostPlanner(query: string, doorsText: string, mainText: string): TemporalPlanPlannerOutput {
  return planner('clarification', 'The event post has one date and two plausible event times.', [
    plan(`Doors ${displayClockText(doorsText)}`, [
      step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: doorsText }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`Main set ${displayClockText(mainText)}`, [
      step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: mainText }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
  ], 'Which event time should the Discord timestamp use?');
}

export function bareHourClarificationPlanner(query: string, hour: number, minute: number): TemporalPlanPlannerOutput {
  const am = `${hour}:${String(minute).padStart(2, '0')}am`;
  const pm = `${hour}:${String(minute).padStart(2, '0')}pm`;
  return planner('clarification', 'Bare hour requires AM/PM clarification.', [
    plan(`${title(query)} ${hourLabel(hour, minute)} AM`, [
      step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: am }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
    plan(`${title(query)} ${hourLabel(hour, minute)} PM`, [
      step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
      step({ operation: 'resolve_clock_time', text: pm }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2),
  ], 'Which time did you mean?');
}

export function calendarClockPlanner(reason: string, label: string, query: string, clockText: string): TemporalPlanPlannerOutput {
  return planner('plans', reason, [plan(label, [
    step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
    step({ operation: 'resolve_clock_time', text: clockText }),
    step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
  ], 2)]);
}

export function weekdayTypoClockPlanner(weekday: typeof weekdays[number], clockText: string, label: string): TemporalPlanPlannerOutput {
  return calendarClockPlanner(
    'Correct the weekday typo, then resolve the normalized weekday and explicit clock.',
    label, weekday, clockText,
  );
}

type LabeledClock = { text: string; label: string };

export function nextWeekdayClockPlanner(weekday: typeof weekdays[number], clock: LabeledClock, reason: string): TemporalPlanPlannerOutput {
  return planner('clarification', reason, [plan(`Which ${title(weekday)} at ${clock.label}?`, [
    step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next_ambiguous', precision: 'date' }),
    step({ operation: 'resolve_clock_time', text: clock.text }),
    step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
  ], 2)], `Do you mean the upcoming ${title(weekday)} or the ${title(weekday)} after that?`);
}

export function dayAfterNextPlanner(weekday: typeof weekdays[number], clock: LabeledClock, reason: string): TemporalPlanPlannerOutput {
  return planner('plans', reason, [plan(`Day after next ${title(weekday)} at ${clock.label}`, [
    step({ operation: 'resolve_calendar_query', query: `next ${weekday}`, precision: 'date' }),
    step({ operation: 'resolve_clock_time', text: clock.text }),
    step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta({ days: 1 }), precision: 'datetime' }),
  ], 2)]);
}
