import { PLAN_MONTH_NAMES } from '../../src/temporal/plan-ir';
import {
  weekdayTypoClockPlanner, bareHourClarificationPlanner, eventPostPlanner,
  calendarClockPlanner, nextWeekdayClockPlanner, dayAfterNextPlanner,
} from './clocks';
import { timeRangeRow } from './ranges';
import { row, splitForRandomIndex, planner, plan, step, type TemporalIrTrainingRow, type Split } from './row';
import {
  pick,
  weekdays,
  weekdayTypoVariants,
  randomClock,
  maybeDirty,
  title,
  randomCase,
  clockTags,
  tomorrowTypoVariants,
  dirtySpacing,
  randomInt,
  nextTypoVariants,
  monthTypoVariants,
  bareClockSurface,
  noisyToken,
  ordinalTypoVariants,
  noisyJoin,
  decorateNoisyPhrase,
  actualWeekday2026,
  afterTypoVariants,
} from './vocabulary';

export function randomWeekdayTypoClock(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const typo = pick(weekdayTypoVariants[weekday], rng);
  const clock = randomClock(rng);
  const phrase = maybeDirty(`${typo} ${clock.text}`, rng);
  return row({
    id: `random-weekday-typo-clock-${index}`,
    text: phrase,
    split: splitForRandomIndex(index),
    tags: ['random', 'weekday-anchor', 'weekday-typo', 'explicit-clock'],
    output: weekdayTypoClockPlanner(weekday, clock.text, `${title(weekday)} ${clock.label}`),
  });
}

export function randomClockFirstWeekdayTypo(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const typo = pick(weekdayTypoVariants[weekday], rng);
  const clock = randomClock(rng);
  const phrase = maybeDirty(`${randomCase(clock.text, rng)} ${typo}`, rng);
  return row({
    id: `random-clock-first-weekday-typo-${index}`,
    text: phrase,
    split: splitForRandomIndex(index),
    tags: ['random', 'weekday-anchor', 'weekday-typo', 'clock-first', 'explicit-clock', ...clockTags(clock.text)],
    output: weekdayTypoClockPlanner(weekday, clock.text, `${title(weekday)} ${clock.label}`),
  });
}

export function randomRelativeTypoClock(index: number, rng: () => number): TemporalIrTrainingRow {
  const typo = pick(tomorrowTypoVariants, rng);
  const clock = randomClock(rng);
  const noisy = dirtySpacing(`${typo} ${clock.text}`, rng);
  return row({
    id: `random-relative-typo-clock-${index}`,
    text: maybeDirty(noisy, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'relative', 'relative-typo', 'explicit-clock', ...clockTags(clock.text)],
    output: calendarClockPlanner(
      'Correct the relative-date typo, then resolve the normalized date and explicit clock separately.',
      `Tomorrow ${clock.label}`, 'tomorrow', clock.text,
    ),
  });
}

export function randomRelativeTypoBareHour(index: number, rng: () => number): TemporalIrTrainingRow {
  const typo = pick(tomorrowTypoVariants, rng);
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const bare = minute === 0 ? String(hour) : `${hour}${String(minute).padStart(2, '0')}`;
  return row({
    id: `random-relative-typo-bare-hour-${index}`,
    text: maybeDirty(dirtySpacing(`${typo} ${bare}`, rng), rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'relative', 'relative-typo', 'ambiguity', 'bare-hour'],
    output: bareHourClarificationPlanner('tomorrow', hour, minute),
  });
}

export function randomNextWeekdayTypoClockAmbiguity(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const nextWord = pick(nextTypoVariants, rng);
  const weekdayText = pick(weekdayTypoVariants[weekday], rng);
  const clock = randomClock(rng);
  return row({
    id: `random-next-weekday-typo-clock-ambiguous-${index}`,
    text: maybeDirty(dirtySpacing(`${nextWord} ${weekdayText} at ${clock.text}`, rng), rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'weekday-anchor', 'weekday-typo', 'relative-typo', 'ambiguity', 'explicit-clock', ...clockTags(clock.text)],
    output: nextWeekdayClockPlanner(weekday, clock, 'Correct typo variants while preserving top-level next-weekday ambiguity.'),
  });
}

export function randomMonthTypoDateClock(index: number, rng: () => number): TemporalIrTrainingRow {
  const month = pick(monthTypoVariants, rng);
  const day = randomInt(1, 28, rng);
  const year = randomInt(2026, 2032, rng);
  const clock = randomClock(rng);
  const clockText = rng() < 0.35 ? clock.text.replace(':', '.') : clock.text;
  const text = maybeDirty(dirtySpacing(`${pick(month.variants, rng)} ${day} ${year} ${randomCase(clockText, rng)}`, rng), rng);
  return row({
    id: `random-month-typo-date-clock-${index}`,
    text,
    split: splitForRandomIndex(index),
    tags: ['random', 'month-typo', 'explicit-clock', ...clockTags(clockText)],
    output: planner('plans', 'Correct the month typo and clock separator before deterministic date-time parsing.', [plan('Explicit date and time', [
      step({ operation: 'resolve_calendar_query', query: `${month.name} ${day} ${year} ${clock.text}`, precision: 'datetime' }),
    ])]),
  });
}

export function randomNoisyHumanInput(index: number, rng: () => number): TemporalIrTrainingRow {
  const split = splitForRandomIndex(index);
  const variant = pick([
    'month-boundary-bare',
    'month-boundary-explicit',
    'weekday-bare',
    'weekday-explicit',
    'relative-bare',
    'relative-explicit',
    'next-weekday-run-together',
  ] as const, rng);

  switch (variant) {
    case 'month-boundary-bare':
    case 'month-boundary-explicit':
      return randomNoisyMonth(index, split, variant === 'month-boundary-bare', rng);
    case 'weekday-bare':
    case 'weekday-explicit':
      return randomNoisyWeekday(index, split, variant === 'weekday-bare', rng);
    case 'relative-bare':
    case 'relative-explicit':
      return randomNoisyRelative(index, split, variant === 'relative-bare', rng);
    case 'next-weekday-run-together':
      return randomRunTogetherWeekday(index, split, rng);
  }
}

function noisyClockSurface(rng: () => number) {
  const hour = randomInt(1, 12, rng);
  const minute = pick([15, 30, 45], rng);
  const clock = bareClockSurface(hour, minute, rng).replace(':', rng() < 0.35 ? '.' : ':');
  return { hour, minute, clock };
}

function randomNoisyMonth(index: number, split: Split, bare: boolean, rng: () => number): TemporalIrTrainingRow {
  const month = pick(monthTypoVariants, rng);
  const ordinal = noisyToken('first', ordinalTypoVariants.first, rng);
  const monthText = noisyToken(month.name, month.variants, rng);
  const join = noisyJoin([ordinal.text, 'of', monthText.text], rng);
  const tags = ['random', 'noisy-human-input', 'month-boundary', 'month-typo', ...ordinal.tags, ...monthText.tags, ...join.tags];
  if (bare) {
    const { hour, minute, clock } = noisyClockSurface(rng);
    const text = decorateNoisyPhrase(`${join.text} ${clock}`, rng);
    return row({
      id: `random-noisy-human-input-month-boundary-bare-${index}`,
      text,
      split,
      tags: [...tags, 'ambiguity', 'bare-hour', ...(clock.includes('.') ? ['clock-separator-variance'] : [])],
      output: bareHourClarificationPlanner(`first of ${month.name}`, hour, minute),
    });
  }

  const clock = randomClock(rng);
  const clockText = rng() < 0.35 ? clock.text.replace(':', '.') : clock.text;
  const text = decorateNoisyPhrase(noisyJoin([join.text, 'at', randomCase(clockText, rng)], rng).text, rng);
  return row({
    id: `random-noisy-human-input-month-boundary-explicit-${index}`,
    text,
    split,
    tags: [...tags, 'explicit-clock', ...clockTags(clockText)],
    output: calendarClockPlanner(
      'Normalize noisy temporal spelling, then resolve the date and explicit clock separately.',
      `First of ${month.name} ${clock.label}`, `first of ${month.name}`, clock.text,
    ),
  });
}

function randomNoisyWeekday(index: number, split: Split, bare: boolean, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const weekdayText = noisyToken(weekday, weekdayTypoVariants[weekday], rng);
  const tags = ['random', 'noisy-human-input', 'weekday-anchor', 'weekday-typo', ...weekdayText.tags];
  if (bare) {
    const { hour, minute, clock } = noisyClockSurface(rng);
    const join = noisyJoin([weekdayText.text, clock], rng);
    return row({
      id: `random-noisy-human-input-weekday-bare-${index}`,
      text: decorateNoisyPhrase(join.text, rng),
      split,
      tags: [...tags, ...join.tags, 'ambiguity', 'bare-hour', ...(clock.includes('.') ? ['clock-separator-variance'] : [])],
      output: bareHourClarificationPlanner(weekday, hour, minute),
    });
  }

  const clock = randomClock(rng);
  const join = noisyJoin([weekdayText.text, randomCase(clock.text, rng)], rng);
  return row({
    id: `random-noisy-human-input-weekday-explicit-${index}`,
    text: decorateNoisyPhrase(join.text, rng),
    split,
    tags: [...tags, ...join.tags, 'explicit-clock', ...clockTags(clock.text)],
    output: weekdayTypoClockPlanner(weekday, clock.text, `${title(weekday)} ${clock.label}`),
  });
}

function randomNoisyRelative(index: number, split: Split, bare: boolean, rng: () => number): TemporalIrTrainingRow {
  const relativeText = noisyToken('tomorrow', tomorrowTypoVariants, rng);
  const tags = ['random', 'noisy-human-input', 'relative', 'relative-typo', ...relativeText.tags];
  if (bare) {
    const { hour, minute, clock } = noisyClockSurface(rng);
    const join = noisyJoin([relativeText.text, clock], rng);
    return row({
      id: `random-noisy-human-input-relative-bare-${index}`,
      text: decorateNoisyPhrase(join.text, rng),
      split,
      tags: [...tags, ...join.tags, 'ambiguity', 'bare-hour', ...(clock.includes('.') ? ['clock-separator-variance'] : [])],
      output: bareHourClarificationPlanner('tomorrow', hour, minute),
    });
  }

  const clock = randomClock(rng);
  const join = noisyJoin([relativeText.text, 'at', randomCase(clock.text, rng)], rng);
  return row({
    id: `random-noisy-human-input-relative-explicit-${index}`,
    text: decorateNoisyPhrase(join.text, rng),
    split,
    tags: [...tags, ...join.tags, 'explicit-clock', ...clockTags(clock.text)],
    output: calendarClockPlanner(
      'Normalize noisy relative-date spelling, then resolve the date and explicit clock separately.',
      `Tomorrow ${clock.label}`, 'tomorrow', clock.text,
    ),
  });
}

function randomRunTogetherWeekday(index: number, split: Split, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const nextText = noisyToken('next', nextTypoVariants, rng);
  const weekdayText = noisyToken(weekday, weekdayTypoVariants[weekday], rng);
  const clock = randomClock(rng);
  const join = noisyJoin([`${nextText.text}${weekdayText.text}`, randomCase(clock.text, rng)], rng);
  return row({
    id: `random-noisy-human-input-next-weekday-run-together-${index}`,
    text: decorateNoisyPhrase(join.text, rng),
    split,
    tags: ['random', 'noisy-human-input', 'weekday-anchor', 'weekday-typo', 'relative-typo', 'run-together', 'ambiguity', 'explicit-clock', ...nextText.tags, ...weekdayText.tags, ...join.tags, ...clockTags(clock.text)],
    output: nextWeekdayClockPlanner(weekday, clock, 'Normalize noisy run-together next-weekday text while preserving top-level next-weekday ambiguity.'),
  });
}

export function randomDateSeparatorVariant(index: number, rng: () => number): TemporalIrTrainingRow {
  const year = randomInt(2026, 2032, rng);
  const month = randomInt(1, 12, rng);
  const day = randomInt(1, 28, rng);
  const hour = randomInt(0, 23, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const monthName = PLAN_MONTH_NAMES[month - 1]!;
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  const clock24 = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const variants = [
    { text: `${year}.${mm}.${dd} ${clock24}`, query: `${year}-${mm}-${dd} ${clock24}`, tags: ['date-separator-variance', 'clock-24h'] },
    { text: `${year}   ${mm}   ${dd}   ${clock24}`, query: `${year}-${mm}-${dd} ${clock24}`, tags: ['date-separator-variance', 'whitespace', 'clock-24h'] },
    { text: `${monthName.toUpperCase()} ${day} ${year} ${clock24}`, query: `${monthName} ${day} ${year} ${clock24}`, tags: ['casing', 'clock-24h'] },
    { text: `${monthName}     ${day}     ${year}     ${clock24}`, query: `${monthName} ${day} ${year} ${clock24}`, tags: ['whitespace', 'clock-24h'] },
  ];
  const variant = pick(variants, rng);
  return row({
    id: `random-date-separator-variant-${index}`,
    text: maybeDirty(variant.text, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'explicit-clock', ...variant.tags],
    output: planner('plans', 'Normalize date separators, casing, or spacing before deterministic date-time parsing.', [plan('Explicit date and time', [
      step({ operation: 'resolve_calendar_query', query: variant.query, precision: 'datetime' }),
    ])]),
  });
}

export function randomTimeRange(index: number, rng: () => number): TemporalIrTrainingRow {
  const anchor = pick([
    { text: 'tomorrow', query: 'tomorrow', tags: ['relative'] },
    { text: 'tmw', query: 'tomorrow', tags: ['relative', 'relative-typo', 'shorthand'] },
    { text: 'friday', query: 'friday', tags: ['weekday-anchor'] },
    { text: 'May 29 2026', query: 'May 29 2026', tags: ['explicit-date'] },
  ], rng);
  const clocks = pick([
    { start: '3pm', end: '5pm', label: '3 PM to 5 PM', tags: [] },
    { start: '4:15pm', end: '6:45pm', label: '4:15 PM to 6:45 PM', tags: [] },
    { start: '13:00', end: '15:30', label: '13:00 to 15:30', tags: ['clock-24h'] },
    { start: '8pm', end: '10pm', label: '8 PM to 10 PM', tags: [] },
  ], rng);
  const connector = pick([
    `${anchor.text} ${clocks.start}-${clocks.end}`,
    `${anchor.text} from ${clocks.start} to ${clocks.end}`,
    `${anchor.text} ${clocks.start} until ${clocks.end}`,
    `between ${clocks.start} and ${clocks.end} ${anchor.text}`,
  ], rng);
  const zone = rng() < 0.25 ? pick(['UK time', 'Pacific time', 'UTC+2'], rng) : undefined;
  const text = maybeDirty(dirtySpacing(`${connector}${zone === undefined ? '' : ` ${zone}`}`, rng), rng);
  return timeRangeRow({
    id: `random-time-range-${index}`,
    text,
    query: anchor.query,
    startClock: clocks.start,
    endClock: clocks.end,
    label: `${title(anchor.query)} ${clocks.label}${zone === undefined ? '' : ` ${zone}`}`,
    zoneText: zone,
    tags: ['random', ...anchor.tags, ...clocks.tags],
    split: splitForRandomIndex(index),
  });
}

export function randomNoisyEventPost(index: number, rng: () => number): TemporalIrTrainingRow {
  const month = pick(['May', 'June', 'July'], rng);
  const day = randomInt(1, 28, rng);
  const weekday = actualWeekday2026(month, day);
  const weekdayText = rng() < 0.45 ? pick(weekdayTypoVariants[weekday], rng) : title(weekday);
  const monthText = rng() < 0.35 ? pick(monthTypoVariants.find((entry) => entry.name === month)?.variants ?? [month], rng) : month;
  const doors = randomClock(rng);
  const main = randomClock(rng);
  const query = `${title(weekday)} ${month} ${day}`;
  const layouts = [
    `Club night:\n${weekdayText} ${monthText} ${day}\nDoors ${doors.text}\nMain set ${main.text}`,
    `poster copy says ${weekdayText} ${monthText} ${day}; doors ${doors.text}; main ${main.text}; lineup TBD`,
    `${weekdayText} ${monthText} ${day} - doors ${doors.text} - headline ${main.text} - ticket link soon`,
  ];
  return row({
    id: `random-noisy-event-post-${index}`,
    text: pick(layouts, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'event-post', 'ambiguity', 'multi-time', 'noise', 'weekday-typo', 'month-typo'],
    output: eventPostPlanner(query, doors.text, main.text),
  });
}

export function randomCompoundTypoAnchorOffsetClock(index: number, rng: () => number): TemporalIrTrainingRow {
  const weekday = pick(weekdays, rng);
  const weekdayText = pick(weekdayTypoVariants[weekday], rng);
  const after = pick(afterTypoVariants, rng);
  const clock = randomClock(rng);
  const phrase = maybeDirty(dirtySpacing(`day ${after} next ${weekdayText} at ${clock.text}`, rng), rng);
  return row({
    id: `random-compound-typo-anchor-offset-clock-${index}`,
    text: phrase,
    split: splitForRandomIndex(index),
    tags: ['random', 'weekday-anchor', 'weekday-typo', 'relative-typo', 'offset', 'explicit-clock', ...clockTags(clock.text)],
    output: dayAfterNextPlanner(weekday, clock, 'Correct typo variants, use next weekday as the anchor, apply the clock, and shift by one day.'),
  });
}

export function randomWhitespaceCasingVariant(index: number, rng: () => number): TemporalIrTrainingRow {
  const clock = randomClock(rng);
  const base = pick([
    { text: `tomorrow at ${clock.text}`, query: 'tomorrow', tags: ['relative'] },
    { text: `next monday at ${clock.text}`, query: 'next monday', tags: ['weekday-anchor'] },
    { text: `June 4 2026 ${clock.text}`, query: `June 4 2026 ${clock.text}`, tags: ['date-format-variance'] },
  ], rng);
  const text = randomCase(dirtySpacing(base.text, rng), rng);
  if (base.query === 'tomorrow' || base.query === 'next monday') {
    return row({
      id: `random-whitespace-casing-variant-${index}`,
      text: maybeDirty(text, rng),
      split: splitForRandomIndex(index),
      tags: ['random', 'whitespace', 'casing', 'explicit-clock', ...base.tags, ...clockTags(clock.text)],
      output: calendarClockPlanner(
        'Normalize casing and whitespace, then resolve date and clock separately.',
        `${title(base.query)} ${clock.label}`, base.query, clock.text,
      ),
    });
  }
  return row({
    id: `random-whitespace-casing-variant-${index}`,
    text: maybeDirty(text, rng),
    split: splitForRandomIndex(index),
    tags: ['random', 'whitespace', 'casing', 'explicit-clock', ...base.tags, ...clockTags(clock.text)],
    output: planner('plans', 'Normalize casing and whitespace before deterministic date-time parsing.', [plan('Explicit date and time', [
      step({ operation: 'resolve_calendar_query', query: base.query, precision: 'datetime' }),
    ])]),
  });
}
