import { PLAN_MONTH_NAMES } from '../../src/temporal/plan-ir';
import { relativeOffsetUnits, relativeOffsetText } from '../relative-offsets';
import { monthBoundaryClockRow, calendarQueryRow } from './canonical';
import { bareHourClarificationPlanner, calendarClockPlanner, nextWeekdayClockPlanner, dayAfterNextPlanner } from './clocks';
import {
  randomWeekdayTypoClock,
  randomClockFirstWeekdayTypo,
  randomRelativeTypoClock,
  randomMonthTypoDateClock,
  randomNoisyHumanInput,
  randomDateSeparatorVariant,
  randomTimeRange,
  randomWhitespaceCasingVariant,
  randomCompoundTypoAnchorOffsetClock,
  randomNextWeekdayTypoClockAmbiguity,
  randomRelativeTypoBareHour,
  randomNoisyEventPost,
} from './random-noise';
import { splitForRandomIndex, row, planner, plan, step, delta, type TemporalIrTrainingRow } from './row';
import {
  mulberry32,
  pick,
  weekdays,
  maybeDirty,
  title,
  randomClock,
  randomInt,
  bareClockSurface,
  clockTags,
  randomCase,
  dirtySpacing,
  monthNames,
  actualWeekday2026,
} from './vocabulary';

export function randomRows(count: number): TemporalIrTrainingRow[] {
  const rng = mulberry32(0x51f15e);
  const builders = [
    randomHoliday,
    randomHolidayNoon,
    randomAnchorOffsetClock,
    randomExplicitTimestamp,
    randomDateFormat,
    randomOrdinalWeekday,
    randomOrdinalWeekdayShiftNoon,
    randomHoliday,
    randomHolidayNoon,
    randomAnchorOffsetClock,
    randomExplicitTimestamp,
    randomDateFormat,
    randomOrdinalWeekday,
    randomOrdinalWeekdayShiftNoon,
    randomHoliday,
    randomHolidayNoon,
    randomAnchorOffsetClock,
    randomExplicitTimestamp,
    randomDateFormat,
    randomOrdinalWeekday,
    randomOrdinalWeekdayShiftNoon,
    randomHoliday,
    randomHolidayNoon,
    randomAnchorOffsetClock,
    randomExplicitTimestamp,
    randomDateFormat,
    randomOrdinalWeekday,
    randomOrdinalWeekdayShiftNoon,
    randomWeekdayTypoClock,
    randomClockFirstWeekdayTypo,
    randomRelativeOffset,
    randomRelativeShorthand,
    randomMonthBoundary,
    randomBoundarySnap,
    randomRelativeTypoClock,
    randomMonthTypoDateClock,
    randomNoisyHumanInput,
    randomDateSeparatorVariant,
    randomTimeRange,
    randomWhitespaceCasingVariant,
    randomCompoundTypoAnchorOffsetClock,
    randomCompoundRelativeLeet,
    randomWeekdayTypoClock,
    randomRelativeOffset,
    randomTimeRange,
    randomBoundarySnap,
    randomRelativeTypoClock,
    randomMonthTypoDateClock,
    randomNoisyHumanInput,
    randomDateSeparatorVariant,
    randomNextWeekdayAmbiguity,
    randomNextWeekdayClockAmbiguity,
    randomNextWeekdayTypoClockAmbiguity,
    randomNextWeekdayFuzzyClockAmbiguity,
    randomBareHourTomorrow,
    randomBareHourWeekday,
    randomBareHourMonthDay,
    randomBareHourFullDate,
    randomWeekdayAfterNext,
    randomRelativeTypoBareHour,
    randomEventPost,
    randomNoisyEventPost,
    randomUnsupportedEpoch,
    randomChainedDayAfterTomorrow,
    randomTimeRange,
    randomUnsupportedEpoch,
    randomChainedDayAfterTomorrow,
  ];
  const rows: TemporalIrTrainingRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const builder = builders[index % builders.length]!;
    rows.push({ ...builder(index, rng), split: splitForRandomIndex(index) });
  }
  return rows;
}

function randomNextWeekdayAmbiguity(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const phrase = maybeDirty(`next ${weekday}`, rng);
  return row({
    id: `random-next-weekday-ambiguous-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'ambiguity'],
    output: planner('clarification', 'Top-level next weekday is materially ambiguous.', [plan(`Which ${title(weekday)}?`, [step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next_ambiguous', precision: 'date' })])], `Do you mean the upcoming ${title(weekday)} or the ${title(weekday)} after that?`),
  });
}

function randomNextWeekdayClockAmbiguity(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const clock = randomClock(rng);
  const phrase = maybeDirty(`next ${weekday} at ${clock.text}`, rng);
  return row({
    id: `random-next-weekday-clock-ambiguous-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'ambiguity', 'explicit-clock'],
    output: nextWeekdayClockPlanner(weekday, clock, 'Top-level next weekday with a clock is materially ambiguous.'),
  });
}

function randomNextWeekdayFuzzyClockAmbiguity(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const leet = pick(['l33t time', '133t time', 'leet time'], rng);
  const phrase = maybeDirty(`next ${weekday} at ${leet}`, rng);
  return row({
    id: `random-next-weekday-fuzzy-clock-ambiguous-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'ambiguity', 'fuzzy-clock'],
    output: planner('clarification', 'Resolve the fuzzy clock while preserving weekday ambiguity.', [plan(`Which ${title(weekday)} at leet time?`, [
      step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'next_ambiguous', precision: 'date' }),
      step({ operation: 'interpret_clock_phrase', text: leet, time: { hour: 13, minute: 37 } }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ], 2)], `Do you mean the upcoming ${title(weekday)} or the ${title(weekday)} after that?`),
  });
}

function randomBareHourTomorrow(index: number, rng: () => number): TemporalIrTrainingRow {
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const bare = minute === 0 ? `${hour}` : `${hour}${String(minute).padStart(2, '0')}`;
  const phrase = maybeDirty(`tom ${bare}`, rng);
  return row({
    id: `random-bare-hour-tomorrow-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'relative', 'ambiguity', 'bare-hour'],
    output: bareHourClarificationPlanner('tomorrow', hour, minute),
  });
}

function randomBareHourWeekday(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const bare = minute === 0 ? `${hour}` : `${hour}:${String(minute).padStart(2, '0')}`;
  const phrase = maybeDirty(`${weekday} at ${bare}`, rng);
  return row({
    id: `random-bare-hour-weekday-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'ambiguity', 'bare-hour'],
    output: bareHourClarificationPlanner(weekday, hour, minute),
  });
}

function randomBareHourMonthDay(index: number, rng: () => number): TemporalIrTrainingRow {
  const month = pick(['May', 'June', 'July'], rng);
  const day = randomInt(1, 28, rng);
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const separator = rng() < 0.35 ? ' at ' : ' ';
  const phrase = `${month} ${day}${separator}${bareClockSurface(hour, minute, rng)}`;
  return row({
    id: `random-bare-hour-month-day-${index}`,
    text: maybeDirty(phrase, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'date-anchor', 'month-day', 'ambiguity', 'bare-hour'],
    output: bareHourClarificationPlanner(`${month} ${day}`, hour, minute),
  });
}

function randomBareHourFullDate(index: number, rng: () => number): TemporalIrTrainingRow {
  const year = randomInt(2026, 2032, rng);
  const month = randomInt(1, 12, rng);
  const day = randomInt(1, 28, rng);
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const monthName = PLAN_MONTH_NAMES[month - 1]!;
  const isoDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const query = rng() < 0.5 ? isoDate : `${monthName} ${day} ${year}`;
  const phrase = `${query} ${bareClockSurface(hour, minute, rng)}`;
  return row({
    id: `random-bare-hour-full-date-${index}`,
    text: maybeDirty(phrase, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'date-anchor', 'full-date', 'ambiguity', 'bare-hour'],
    output: bareHourClarificationPlanner(query, hour, minute),
  });
}

function randomWeekdayAfterNext(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const phrase = maybeDirty(`${weekday} after next`, rng);
  return row({
    id: `random-weekday-after-next-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'ambiguity'],
    output: planner('clarification', 'Weekday after next is materially ambiguous.', [plan(`${title(weekday)} after next`, [step({ operation: 'resolve_weekday_anchor', weekday, weekdayAnchor: 'after_next_ambiguous', precision: 'date' })])], `Which ${title(weekday)} did you mean?`),
  });
}

function randomHoliday(index: number, rng: () => number): TemporalIrTrainingRow {
  const year = randomInt(2026, 2032, rng);
  const phrase = maybeDirty(`easter ${year}`, rng);
  return row({
    id: `random-holiday-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'holiday'],
    output: planner('plans', 'Resolve the named holiday in the requested year.', [plan(`Easter ${year}`, [step({ operation: 'resolve_holiday', holidayName: 'easter', year, precision: 'date' })])]),
  });
}

function randomHolidayNoon(index: number, rng: () => number): TemporalIrTrainingRow {
  const year = randomInt(2026, 2032, rng);
  const phrase = maybeDirty(`easter ${year} noon`, rng);
  return row({
    id: `random-holiday-noon-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'holiday', 'explicit-clock'],
    output: planner('plans', 'Resolve the named holiday in the requested year with the requested clock time.', [plan(`Easter ${year} noon`, [step({ operation: 'resolve_holiday', holidayName: 'easter', year, time: { hour: 12, minute: 0 }, precision: 'datetime' })])]),
  });
}

function randomAnchorOffsetClock(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const clock = randomClock(rng);
  const phrase = maybeDirty(`day after next ${weekday} at ${clock.text}`, rng);
  return row({
    id: `random-anchor-offset-clock-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'weekday-anchor', 'offset', 'explicit-clock'],
    output: dayAfterNextPlanner(weekday, clock, 'Use next weekday as the anchor, apply the clock, and shift by one day.'),
  });
}

function randomExplicitTimestamp(index: number, rng: () => number): TemporalIrTrainingRow {
  const epochSeconds = 1779724800 + randomInt(-5_000_000, 5_000_000, rng);
  const variant = pick(['discord', 'seconds', 'milliseconds', 'microseconds', 'nanoseconds'] as const, rng);
  const text = explicitTimestampText(epochSeconds, variant);
  const inputText = variant === 'discord' ? maybeDirty(text, rng) : text;
  return row({
    id: `random-explicit-timestamp-${index}`,
    text: inputText,
    split: 'train',
    tags: ['random', 'explicit-epoch', variant],
    output: planner('plans', 'Resolve the explicit timestamp with deterministic epoch parsing.', [plan(`Explicit ${variant} timestamp`, [step({ operation: 'resolve_calendar_query', query: inputText, precision: 'datetime' })])]),
  });
}

function randomUnsupportedEpoch(index: number, rng: () => number): TemporalIrTrainingRow {
  const text = pick([
    `-${randomInt(1, 999999, rng)}`,
    '999999999999999999999999999999',
    String(randomInt(10000, 999999999, rng)),
  ], rng);
  return row({
    id: `random-unsupported-epoch-${index}`,
    text,
    split: 'train',
    tags: ['random', 'explicit-epoch', 'unsupported'],
    output: planner('no_plan', 'Unsupported epoch-like numeric input should not produce a timestamp.', []),
  });
}

function randomChainedDayAfterTomorrow(index: number, rng: () => number): TemporalIrTrainingRow {
  const count = randomInt(1, 5, rng);
  const phrase = `${'the day after '.repeat(count)}tomorrow`;
  return row({
    id: `random-chained-day-after-tomorrow-${index}`,
    text: maybeDirty(phrase, rng),
    split: 'train',
    tags: ['random', 'relative', 'recursive-composition', 'offset'],
    output: planner('plans', 'Collapse bounded repeated day-after modifiers into one day shift.', [plan(`${count} days after tomorrow`, [
      step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
      step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ days: count }), precision: 'relative' }),
    ], 1)]),
  });
}

function randomRelativeOffset(index: number, rng: () => number): TemporalIrTrainingRow {
  const spec = {
    amount: randomInt(1, 100, rng),
    unit: pick(relativeOffsetUnits, rng),
    direction: pick(['from_now', 'ago', 'in'] as const, rng),
    split: splitForRandomIndex(index),
  };
  const query = relativeOffsetText(spec);
  return row({
    id: `random-relative-offset-${index}`,
    text: query,
    split: spec.split,
    tags: ['random', 'relative', 'duration', 'offset'],
    output: planner('plans', 'Resolve the relative duration directly with deterministic calendar arithmetic.', [plan(title(query), [
      step({ operation: 'resolve_calendar_query', query, precision: 'relative' }),
    ])]),
  });
}

function randomRelativeShorthand(index: number, rng: () => number): TemporalIrTrainingRow {
  const shorthand = pick(['tom', 'tmw'] as const, rng);
  if (rng() < 0.45) {
    return row({
      id: `random-relative-shorthand-date-${index}`,
      text: shorthand,
      split: splitForRandomIndex(index),
      tags: ['random', 'relative', 'relative-typo', 'shorthand'],
      output: planner('plans', 'Resolve the shorthand relative date directly.', [plan('Tomorrow', [
        step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
      ])]),
    });
  }
  const clock = randomClock(rng);
  return row({
    id: `random-relative-shorthand-clock-${index}`,
    text: `${shorthand} at ${clock.text}`,
    split: splitForRandomIndex(index),
    tags: ['random', 'relative', 'relative-typo', 'shorthand', 'explicit-clock', ...clockTags(clock.text)],
    output: calendarClockPlanner(
      'Resolve the shorthand relative date and explicit clock separately.',
      `Tomorrow ${clock.label}`, 'tomorrow', clock.text,
    ),
  });
}

function randomMonthBoundary(index: number, rng: () => number): TemporalIrTrainingRow {
  const variant = pick([
    { text: 'first of the month', query: 'first of the month', tags: ['month-boundary'] },
    { text: 'first of this month', query: 'first of this month', tags: ['month-boundary', 'direction-this'] },
    { text: 'first of next month', query: 'first of next month', tags: ['month-boundary', 'direction-next'] },
    { text: 'first of last month', query: 'first of last month', tags: ['month-boundary', 'direction-last'] },
    { text: '1st of next month', query: 'first of next month', tags: ['month-boundary', 'direction-next', 'ordinal-numeric'] },
  ], rng);
  const split = splitForRandomIndex(index);
  if (rng() < 0.45) {
    const clock = randomClock(rng);
    const leadingClock = rng() < 0.5;
    const text = leadingClock ? `${clock.text} ${variant.text}` : `${variant.text} at ${clock.text}`;
    return monthBoundaryClockRow(
      `random-month-boundary-clock-${index}`,
      maybeDirty(randomCase(dirtySpacing(text, rng), rng), rng),
      variant.query,
      clock.text,
      `${title(variant.query)} ${clock.label}`,
      ['random', ...variant.tags, ...(leadingClock ? ['clock-leading'] : []), ...clockTags(clock.text)],
      split,
    );
  }
  return calendarQueryRow(
    `random-month-boundary-${index}`,
    maybeDirty(randomCase(dirtySpacing(variant.text, rng), rng), rng),
    variant.query,
    'date',
    ['random', ...variant.tags],
    split,
  );
}

function randomBoundarySnap(index: number, rng: () => number): TemporalIrTrainingRow {
  const amount = randomInt(1, 12, rng);
  const minuteAmount = randomInt(10, 55, rng);
  const variant = pick([
    { text: `in ${amount} hours on the hour`, query: `in ${amount} hours on the hour`, tags: ['relative', 'duration', 'hour'] },
    { text: `in ${amount} hours at the top of the hour`, query: `in ${amount} hours at the top of the hour`, tags: ['relative', 'duration', 'hour'] },
    { text: 'round to nearest hour', query: 'round to nearest hour', tags: ['nearest', 'hour'] },
    { text: 'round to nearest 15 minutes', query: 'round to nearest 15 minutes', tags: ['nearest', 'quarter-hour'] },
    { text: `in ${minuteAmount} minutes round to nearest 15 minutes`, query: `in ${minuteAmount} minutes round to nearest 15 minutes`, tags: ['relative', 'duration', 'quarter-hour'] },
    { text: 'next hour', query: 'next hour', tags: ['direction-next', 'hour'] },
    { text: 'previous hour', query: 'previous hour', tags: ['direction-previous', 'hour'] },
    { text: 'the hour after next', query: 'the hour after next', tags: ['direction-next', 'after-next', 'hour'] },
  ], rng);
  return calendarQueryRow(
    `random-boundary-snap-${index}`,
    maybeDirty(randomCase(dirtySpacing(variant.text, rng), rng), rng),
    variant.query,
    'datetime',
    ['random', 'boundary-snap', ...variant.tags],
    splitForRandomIndex(index),
  );
}

function randomDateFormat(index: number, rng: () => number): TemporalIrTrainingRow {
  const year = 2026;
  const month = randomInt(1, 12, rng);
  const day = randomInt(1, 28, rng);
  const clock = randomClock(rng);
  const hour = randomInt(0, 23, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const clock24 = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const monthName = PLAN_MONTH_NAMES[month - 1]!;
  const variants = [
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${clock24}`,
    `${monthName} ${day} ${year} ${clock.text}`,
    `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}/${year} ${clock.text}`,
    `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year} ${clock24}`,
  ];
  const query = pick(variants, rng);
  return row({
    id: `random-date-format-${index}`,
    text: maybeDirty(query, rng),
    split: 'train',
    tags: ['random', 'date-format-variance', 'explicit-clock'],
    output: planner('plans', 'Delegate conventional date format parsing to the deterministic calendar parser.', [plan('Explicit date and time', [step({ operation: 'resolve_calendar_query', query, precision: 'datetime' })])]),
  });
}

function explicitTimestampText(epochSeconds: number, variant: 'discord' | 'seconds' | 'milliseconds' | 'microseconds' | 'nanoseconds'): string {
  if (variant === 'discord') {
    return `<t:${epochSeconds}:F>`;
  }
  const epoch = BigInt(epochSeconds);
  if (variant === 'seconds') {
    return String(epoch);
  }
  if (variant === 'milliseconds') {
    return String(epoch * 1_000n);
  }
  if (variant === 'microseconds') {
    return String(epoch * 1_000_000n);
  }
  return String(epoch * 1_000_000_000n);
}

function randomCompoundRelativeLeet(index: number, rng: () => number): TemporalIrTrainingRow {
  const leet = pick(['l33t time', '133t time', 'leet time'], rng);
  const phrase = maybeDirty(`day after a week from tomorrow at ${leet}`, rng);
  return row({
    id: `random-compound-relative-leet-${index}`,
    text: phrase,
    split: 'train',
    tags: ['random', 'relative', 'offset', 'fuzzy-clock'],
    output: planner('plans', 'Resolve tomorrow, infer leet time as 13:37, then shift by eight days.', [plan('Day after a week from tomorrow at leet time', [
      step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
      step({ operation: 'interpret_clock_phrase', text: leet, time: { hour: 13, minute: 37 } }),
      step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta({ days: 8 }), precision: 'datetime' }),
    ], 2)]),
  });
}

function randomOrdinalWeekday(index: number, rng: () => number): TemporalIrTrainingRow {
  const ordinal = pick(['first', 'second', 'third', 'fourth'], rng);
  const weekday = pick(weekdays, rng);
  const clock = randomClock(rng);
  const month = pick(monthNames, rng);
  const usesExplicitMonth = rng() < 0.45;
  const query = usesExplicitMonth
    ? `${ordinal} ${weekday} of ${month}${rng() < 0.45 ? ` at ${clock.text}` : ''}`
    : `${ordinal} ${weekday} of next month at ${clock.text}`;
  return row({
    id: `random-ordinal-weekday-${index}`,
    text: maybeDirty(query, rng),
    split: 'train',
    tags: ['random', 'ordinal-weekday', ...(usesExplicitMonth ? ['explicit-month-name'] : []), ...(!usesExplicitMonth || query.includes(' at ') ? ['explicit-clock'] : [])],
    output: planner('plans', 'Use deterministic calendar grammar for the ordinal weekday phrase.', [plan(title(query), [step({ operation: 'resolve_calendar_query', query, precision: query.includes(' at ') ? 'datetime' : 'date' })])]),
  });
}

function randomOrdinalWeekdayShiftNoon(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const query = `the day after the first ${weekday} of next month at one hour past noon and 10 minutes`;
  return row({
    id: `random-ordinal-weekday-shift-noon-${index}`,
    text: maybeDirty(query, rng),
    split: 'train',
    tags: ['random', 'ordinal-weekday', 'offset', 'relative-clock'],
    output: planner('plans', 'Use deterministic calendar grammar for the shifted ordinal weekday phrase.', [plan(`Day after first ${title(weekday)} next month at 1:10 PM`, [step({ operation: 'resolve_calendar_query', query, precision: 'datetime' })])]),
  });
}

function randomEventPost(index: number, rng: () => number): TemporalIrTrainingRow {
  const month = pick(['May', 'June', 'July'], rng);
  const day = randomInt(1, 28, rng);
  const weekday = actualWeekday2026(month, day);
  const open = randomClock(rng);
  const main = randomClock(rng);
  const query = `${title(weekday)} ${month} ${day}`;
  const text = maybeDirty(`Club night: ${query}, doors ${open.text}, main set ${main.text}`, rng);
  return row({
    id: `random-event-post-${index}`,
    text,
    split: 'train',
    tags: ['random', 'event-post', 'ambiguity', 'multi-time'],
    output: planner('clarification', 'The event post has one date and two plausible event times.', [
      plan(`Doors ${open.label}`, [
        step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: open.text }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2),
      plan(`Main set ${main.label}`, [
        step({ operation: 'resolve_calendar_query', query, precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: main.text }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2),
    ], 'Which event time should the Discord timestamp use?'),
  });
}
