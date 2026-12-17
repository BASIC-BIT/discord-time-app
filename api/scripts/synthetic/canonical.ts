import type { TemporalPlanStep } from '../../src/temporal/plan-ir';
import { relativeOffsetText, type RelativeOffsetSpec } from '../relative-offsets';
import { calendarClockPlanner } from './clocks';
import { relativeClockRow } from './noisy';
import { row, planner, plan, step, type TemporalIrTrainingRow, type Split } from './row';
import { title } from './vocabulary';

export function standardGroundingSeedRows(): TemporalIrTrainingRow[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const clock = `${String(hour).padStart(2, '0')}:15`;
    return row({
      id: `standard-grounding-tomorrow-clock-${String(hour).padStart(2, '0')}`,
      text: `tomorrow at ${clock}`,
      split: 'train',
      tags: ['relative', 'explicit-clock', 'clock-24h', 'standard-grounding'],
      output: calendarClockPlanner(
        'Resolve the relative date and explicit 24-hour clock separately.',
        `Tomorrow ${clock}`, 'tomorrow', clock,
      ),
    });
  });
}

export function bareTwentyFourHourSeedRows(): TemporalIrTrainingRow[] {
  const specs: Array<{ text: string; query: string; split: Split }> = [
    ...Array.from({ length: 11 }, (_, index) => {
      const hour = index + 13;
      const split: Split = hour === 19 ? 'validation' : hour === 23 ? 'holdout' : 'train';
      return { text: String(hour), query: `${hour}:00`, split };
    }),
  ];
  return specs.map((spec) => row({
    id: `bare-24h-hour-${spec.text}-${spec.split}`,
    text: spec.text,
    split: spec.split,
    tags: ['bare-hour', 'clock-24h', 'next-occurrence', 'manual-input'],
    output: planner('plans', 'Normalize the bare 24-hour number to a conventional clock query, then let deterministic parsing choose the next occurrence.', [plan(`Bare ${spec.query}`, [
      step({ operation: 'resolve_calendar_query', query: spec.query, precision: 'datetime' }),
    ])]),
  }));
}

export function relativeOffsetSeedRows(): TemporalIrTrainingRow[] {
  const specs: Array<RelativeOffsetSpec & { split: Split }> = [
    { amount: 1, unit: 'days', direction: 'from_now', split: 'train' },
    { amount: 60, unit: 'days', direction: 'from_now', split: 'train' },
    { amount: 100, unit: 'days', direction: 'ago', split: 'validation' },
    { amount: 60, unit: 'months', direction: 'from_now', split: 'train' },
    { amount: 12, unit: 'months', direction: 'ago', split: 'train' },
    { amount: 60, unit: 'years', direction: 'from_now', split: 'train' },
    { amount: 10, unit: 'years', direction: 'ago', split: 'validation' },
    { amount: 60, unit: 'weeks', direction: 'from_now', split: 'train' },
    { amount: 60, unit: 'hours', direction: 'from_now', split: 'train' },
    { amount: 60, unit: 'minutes', direction: 'ago', split: 'holdout' },
  ];
  return specs.map((spec) => relativeOffsetRow(spec));
}

function relativeOffsetRow(spec: RelativeOffsetSpec & { split?: Split }): TemporalIrTrainingRow {
  const query = relativeOffsetText(spec);
  return row({
    id: `relative-offset-${spec.direction.replace('_', '-')}-${spec.amount}-${spec.unit}-${spec.split ?? 'train'}`,
    text: query,
    split: spec.split ?? 'train',
    tags: ['relative', 'duration', 'offset'],
    output: planner('plans', 'Resolve the relative duration directly with deterministic calendar arithmetic.', [plan(title(query), [
      step({ operation: 'resolve_calendar_query', query, precision: 'relative' }),
    ])]),
  });
}

export function relativeShorthandSeedRows(): TemporalIrTrainingRow[] {
  return [
    relativeDateRow('relative-shorthand-tom-date-train', 'tom', 'tomorrow', ['relative-typo', 'shorthand']),
    relativeDateRow('relative-shorthand-tmw-date-train', 'tmw', 'tomorrow', ['relative-typo', 'shorthand']),
    relativeDateRow('relative-shorthand-tom-thanks-validation', 'tom thanks', 'tomorrow', ['relative-typo', 'shorthand', 'noise'], 'validation'),
    relativeClockRow('relative-shorthand-tom-5pm-train', 'tom at 5pm', 'tomorrow', '5pm', 'Tomorrow 5 PM', ['relative-typo', 'shorthand']),
    relativeClockRow('relative-shorthand-tmw-1630-train', 'tmw 16:30', 'tomorrow', '16:30', 'Tomorrow 16:30', ['relative-typo', 'shorthand', 'clock-24h']),
    relativeClockRow('relative-shorthand-tom-415pm-validation', 'tom 4:15pm', 'tomorrow', '4:15pm', 'Tomorrow 4:15 PM', ['relative-typo', 'shorthand'], 'validation'),
  ];
}

export function monthBoundarySeedRows(): TemporalIrTrainingRow[] {
  return [
    calendarQueryRow('month-boundary-first-of-month-train', 'first of the month', 'first of the month', 'date', ['month-boundary'], 'train'),
    calendarQueryRow('month-boundary-first-of-this-month-train', 'first of this month', 'first of this month', 'date', ['month-boundary', 'direction-this'], 'train'),
    calendarQueryRow('month-boundary-first-of-next-month-train', 'first of next month', 'first of next month', 'date', ['month-boundary', 'direction-next'], 'train'),
    calendarQueryRow('month-boundary-first-of-last-month-validation', 'first of last month', 'first of last month', 'date', ['month-boundary', 'direction-last'], 'validation'),
    monthBoundaryClockRow('month-boundary-first-of-last-month-5pm-train', 'first of last month at 5pm', 'first of last month', '5pm', 'First of last month 5 PM', ['direction-last'], 'train'),
    monthBoundaryClockRow('month-boundary-leading-clock-first-of-last-month-5pm-train', '5pm the first of last month', 'first of last month', '5pm', 'First of last month 5 PM', ['direction-last', 'clock-leading'], 'train'),
    monthBoundaryClockRow('month-boundary-leading-clock-first-of-last-month-spaced-train', '5 pm first of last month', 'first of last month', '5 pm', 'First of last month 5 PM', ['direction-last', 'clock-leading', 'whitespace'], 'train'),
    monthBoundaryClockRow('month-boundary-leading-clock-first-of-last-month-holdout', '5pm the first of last month', 'first of last month', '5pm', 'First of last month 5 PM', ['direction-last', 'clock-leading'], 'holdout'),
    monthBoundaryClockRow('month-boundary-first-of-next-month-1630-train', 'first of next month 16:30', 'first of next month', '16:30', 'First of next month 16:30', ['direction-next', 'clock-24h'], 'train'),
    monthBoundaryClockRow('month-boundary-leading-clock-first-of-this-month-validation', '9am first of this month', 'first of this month', '9am', 'First of this month 9 AM', ['direction-this', 'clock-leading'], 'validation'),
  ];
}

export function monthBoundaryClockRow(
  id: string,
  text: string,
  query: string,
  clockText: string,
  label: string,
  tags: string[],
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['month-boundary', 'explicit-clock', ...tags],
    output: calendarClockPlanner(
      'Resolve the month-boundary date and explicit clock separately, then combine them.',
      label, query, clockText,
    ),
  });
}

export function boundarySnapSeedRows(): TemporalIrTrainingRow[] {
  return [
    calendarQueryRow('boundary-snap-relative-hour-word-train', 'in five hours on the hour', 'in five hours on the hour', 'datetime', ['boundary-snap', 'relative', 'duration', 'word-number'], 'train'),
    calendarQueryRow('boundary-snap-relative-top-of-hour-train', 'in 5 hours at the top of the hour', 'in 5 hours at the top of the hour', 'datetime', ['boundary-snap', 'relative', 'duration'], 'train'),
    calendarQueryRow('boundary-snap-nearest-hour-train', 'round to nearest hour', 'round to nearest hour', 'datetime', ['boundary-snap', 'nearest'], 'train'),
    calendarQueryRow('boundary-snap-nearest-quarter-train', 'round to nearest 15 minutes', 'round to nearest 15 minutes', 'datetime', ['boundary-snap', 'nearest', 'quarter-hour'], 'train'),
    calendarQueryRow('boundary-snap-relative-nearest-quarter-train', 'in 23 minutes round to nearest 15 minutes', 'in 23 minutes round to nearest 15 minutes', 'datetime', ['boundary-snap', 'relative', 'duration', 'quarter-hour'], 'train'),
    calendarQueryRow('boundary-snap-next-hour-train', 'next hour', 'next hour', 'datetime', ['boundary-snap', 'direction-next'], 'train'),
    calendarQueryRow('boundary-snap-previous-hour-validation', 'previous hour', 'previous hour', 'datetime', ['boundary-snap', 'direction-previous'], 'validation'),
    calendarQueryRow('boundary-snap-hour-after-next-train', 'the hour after next', 'the hour after next', 'datetime', ['boundary-snap', 'direction-next', 'after-next'], 'train'),
  ];
}

function relativeDateRow(id: string, text: string, normalizedQuery: string, tags: string[], split: Split = 'train'): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['relative', ...tags],
    output: planner('plans', 'Resolve the shorthand relative date directly.', [plan(title(normalizedQuery), [
      step({ operation: 'resolve_calendar_query', query: normalizedQuery, precision: 'date' }),
    ])]),
  });
}

export function calendarQueryRow(
  id: string,
  text: string,
  query: string,
  precision: TemporalPlanStep['precision'],
  tags: string[],
  split: Split = 'train',
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags,
    output: planner('plans', 'Delegate this calendar phrase to the deterministic parser.', [plan(title(query), [
      step({ operation: 'resolve_calendar_query', query, precision }),
    ])]),
  });
}
