import { Temporal } from '@js-temporal/polyfill';
import {
  relativeOffsetUnits, relativeOffsetText,
  type RelativeOffsetDirection, type RelativeOffsetSpec, type RelativeOffsetUnit,
} from '../relative-offsets';
import { referenceInstant, timeZone } from './settings';
import type { TemporalEvalCase, ExpectedRange } from './types';

type BareHourDateAnchorEvalSpec = {
  id: string;
  text: string;
  plainDate: { year: number; month: number; day: number };
  hour: number;
  minute?: number;
  referenceInstant?: string;
  timeZone?: string;
};

type BoundarySnapMode = 'ceil' | 'ceil_strict' | 'floor_strict' | 'nearest';

type BoundarySnapEvalSpec = {
  referenceInstant: string;
  timeZone: string;
  delta?: Temporal.DurationLike;
  boundaryMinutes: number;
  mode: BoundarySnapMode;
};

const dateLikeRelativeOffsetUnits = new Set<RelativeOffsetUnit>(['days', 'weeks', 'months', 'years']);
export const boundarySnapReferenceInstant = '2026-06-02T18:55:00Z';
export const boundarySnapTimeZone = 'America/New_York';

export function relativeOffsetEvalCases(): TemporalEvalCase[] {
  const specs: RelativeOffsetSpec[] = [
    ...relativeOffsetSpecs([1, 60, 100], ['days'], ['from_now', 'ago', 'in']),
    ...relativeOffsetSpecs([2, 60, 100], ['weeks'], ['from_now', 'ago']),
    ...relativeOffsetSpecs([1, 12, 60, 100], ['months'], ['from_now', 'ago']),
    ...relativeOffsetSpecs([1, 10, 60, 100], ['years'], ['from_now', 'ago']),
    ...relativeOffsetSpecs([1, 60, 100], ['hours', 'minutes'], ['from_now', 'ago']),
  ];
  return specs.map(relativeOffsetEvalCase);
}

export function exhaustiveRelativeOffsetEvalCases(): TemporalEvalCase[] {
  const specs: RelativeOffsetSpec[] = [];
  for (let amount = 1; amount <= 100; amount += 1) {
    specs.push(...relativeOffsetSpecs([amount], relativeOffsetUnits, ['from_now', 'ago', 'in']));
  }
  return specs.map((spec) => ({
    ...relativeOffsetEvalCase(spec),
    id: `exhaustive-${relativeOffsetEvalCase(spec).id}`,
    category: 'relative-offset-exhaustive',
    required: false,
  }));
}

function relativeOffsetSpecs(amounts: number[], units: RelativeOffsetUnit[], directions: RelativeOffsetDirection[]): RelativeOffsetSpec[] {
  return amounts.flatMap((amount) => units.flatMap((unit) => directions.map((direction) => ({ amount, unit, direction }))));
}

function relativeOffsetEvalCase(spec: RelativeOffsetSpec): TemporalEvalCase {
  return {
    id: `relative-offset-${spec.direction.replace('_', '-')}-${spec.amount}-${spec.unit}`,
    text: relativeOffsetText(spec),
    category: 'relative-offset-numeric',
    expected: {
      status: 'resolved',
      epoch: epochForRelativeOffset(spec, referenceInstant, timeZone),
      suggestedFormatIndex: 6,
    },
  };
}

function epochForRelativeOffset(spec: RelativeOffsetSpec, caseReferenceInstant: string, zone: string): number {
  const signedAmount = spec.direction === 'ago' ? -spec.amount : spec.amount;
  let target = Temporal.Instant.from(caseReferenceInstant).toZonedDateTimeISO(zone).add(relativeOffsetDuration(spec.unit, signedAmount));
  if (dateLikeRelativeOffsetUnits.has(spec.unit)) {
    target = target.with({ hour: 12, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  }
  return Math.floor(Number(target.epochMilliseconds) / 1000);
}

function relativeOffsetDuration(unit: RelativeOffsetUnit, amount: number): Temporal.DurationLike {
  switch (unit) {
    case 'minutes':
      return { minutes: amount };
    case 'hours':
      return { hours: amount };
    case 'days':
      return { days: amount };
    case 'weeks':
      return { weeks: amount };
    case 'months':
      return { months: amount };
    case 'years':
      return { years: amount };
  }
}

export function boundarySnapEvalCases(): TemporalEvalCase[] {
  return [
    {
      id: 'boundary-snap-relative-hour-word',
      text: 'in five hours on the hour',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ delta: { hours: 5 }, boundaryMinutes: 60, mode: 'ceil', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 6 },
    },
    {
      id: 'boundary-snap-relative-top-of-hour',
      text: 'in 5 hours at the top of the hour',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ delta: { hours: 5 }, boundaryMinutes: 60, mode: 'ceil', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 6 },
    },
    {
      id: 'boundary-snap-nearest-hour',
      text: 'round to nearest hour',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ boundaryMinutes: 60, mode: 'nearest', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 4 },
    },
    {
      id: 'boundary-snap-nearest-quarter',
      text: 'round to nearest 15 minutes',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ boundaryMinutes: 15, mode: 'nearest', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 4 },
    },
    {
      id: 'boundary-snap-relative-nearest-quarter',
      text: 'in 23 minutes round to nearest 15 minutes',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ delta: { minutes: 23 }, boundaryMinutes: 15, mode: 'nearest', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 6 },
    },
    {
      id: 'boundary-snap-next-hour',
      text: 'next hour',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ boundaryMinutes: 60, mode: 'ceil_strict', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 4 },
    },
    {
      id: 'boundary-snap-previous-hour',
      text: 'previous hour',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ boundaryMinutes: 60, mode: 'floor_strict', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 4 },
    },
    {
      id: 'boundary-snap-hour-after-next',
      text: 'the hour after next',
      category: 'boundary-snap',
      referenceInstant: boundarySnapReferenceInstant,
      timeZone: boundarySnapTimeZone,
      expected: { status: 'resolved', epoch: epochForBoundarySnap({ delta: { hours: 1 }, boundaryMinutes: 60, mode: 'ceil_strict', referenceInstant: boundarySnapReferenceInstant, timeZone: boundarySnapTimeZone }), suggestedFormatIndex: 4 },
    },
  ];
}

function epochForBoundarySnap(spec: BoundarySnapEvalSpec): number {
  const reference = Temporal.Instant.from(spec.referenceInstant).toZonedDateTimeISO(spec.timeZone);
  const shifted = spec.delta === undefined ? reference : reference.add(spec.delta);
  const snapped = snapBoundaryForEval(shifted, spec.boundaryMinutes, spec.mode);
  return Math.floor(Number(snapped.epochMilliseconds) / 1000);
}

export function epochForFirstOfMonth(caseReferenceInstant: string, zone: string, relativeMonth?: 'this' | 'next' | 'last', plainTime = '12:00'): number {
  const reference = Temporal.Instant.from(caseReferenceInstant).toZonedDateTimeISO(zone);
  let targetDate = reference.toPlainDate().with({ day: 1 });
  if (relativeMonth === 'next') {
    targetDate = targetDate.add({ months: 1 });
  } else if (relativeMonth === 'last') {
    targetDate = targetDate.subtract({ months: 1 });
  }
  let target = targetDate.toZonedDateTime({ timeZone: zone, plainTime: Temporal.PlainTime.from(plainTime) });
  if (relativeMonth === undefined && Temporal.Instant.compare(target.toInstant(), reference.toInstant()) <= 0) {
    targetDate = targetDate.add({ months: 1 });
    target = targetDate.toZonedDateTime({ timeZone: zone, plainTime: Temporal.PlainTime.from(plainTime) });
  }
  return Math.floor(Number(target.epochMilliseconds) / 1000);
}

function snapBoundaryForEval(zonedDateTime: Temporal.ZonedDateTime, boundaryMinutes: number, mode: BoundarySnapMode): Temporal.ZonedDateTime {
  const floor = floorBoundaryForEval(zonedDateTime, boundaryMinutes);
  const isExact = Temporal.Instant.compare(zonedDateTime.toInstant(), floor.toInstant()) === 0;
  if (mode === 'floor_strict') {
    return isExact ? floor.subtract({ minutes: boundaryMinutes }) : floor;
  }

  if (mode === 'ceil' && isExact) return floor;
  const next = floor.add({ minutes: boundaryMinutes });
  if (mode !== 'nearest') return next;

  // The midpoint belongs to the later boundary, including exact ties.
  const elapsed = zonedDateTime.epochMilliseconds - floor.epochMilliseconds;
  const span = next.epochMilliseconds - floor.epochMilliseconds;
  return 2 * elapsed >= span ? next : floor;
}

function floorBoundaryForEval(zonedDateTime: Temporal.ZonedDateTime, boundaryMinutes: number): Temporal.ZonedDateTime {
  // Keep the expected epoch independent of the parser's boundary arithmetic.
  return boundaryMinutes === 60
    ? zonedDateTime.round({ smallestUnit: 'hour', roundingMode: 'floor' })
    : zonedDateTime.round({ smallestUnit: 'minute', roundingIncrement: boundaryMinutes, roundingMode: 'floor' });
}

export function shorthandRelativeEvalCases(): TemporalEvalCase[] {
  return [
    {
      id: 'relative-shorthand-tom-date',
      text: 'tom',
      category: 'relative-shorthand',
      expected: { status: 'resolved', epoch: epochForReferenceDateShift({ days: 1, hour: 12, minute: 0 }), suggestedFormatIndex: 1 },
    },
    {
      id: 'relative-shorthand-tmw-date',
      text: 'tmw',
      category: 'relative-shorthand',
      expected: { status: 'resolved', epoch: epochForReferenceDateShift({ days: 1, hour: 12, minute: 0 }), suggestedFormatIndex: 1 },
    },
    {
      id: 'relative-shorthand-tom-clock',
      text: 'tom at 5pm',
      category: 'relative-shorthand',
      expected: { status: 'resolved', epoch: epochForReferenceDateShift({ days: 1, hour: 17, minute: 0 }), suggestedFormatIndex: 4 },
    },
    {
      id: 'relative-shorthand-tmw-clock',
      text: 'tmw at 5pm',
      category: 'relative-shorthand',
      expected: { status: 'resolved', epoch: epochForReferenceDateShift({ days: 1, hour: 17, minute: 0 }), suggestedFormatIndex: 4 },
    },
  ];
}

export function epochForReferenceDateShift(spec: { days: number; hour: number; minute: number }, caseReferenceInstant = referenceInstant, zone = timeZone): number {
  const shiftedDate = Temporal.Instant.from(caseReferenceInstant).toZonedDateTimeISO(zone).toPlainDate().add({ days: spec.days });
  return epochForLocalDateTime({ year: shiftedDate.year, month: shiftedDate.month, day: shiftedDate.day }, spec.hour, spec.minute, zone);
}

export function bareHourDateAnchorEvalCases(): TemporalEvalCase[] {
  const monthDayHourSweep: BareHourDateAnchorEvalSpec[] = Array.from({ length: 12 }, (_, index) => {
    const hour = index + 1;
    const day = index + 10;
    return {
      id: `month-day-bare-hour-sweep-${hour}`,
      text: `june ${day} ${hour}`,
      plainDate: { year: 2026, month: 6, day },
      hour,
    };
  });
  return [
    ...monthDayHourSweep,
    {
      id: 'month-day-at-bare-hour-matrix',
      text: 'july 8 at 7',
      plainDate: { year: 2026, month: 7, day: 8 },
      hour: 7,
    },
    {
      id: 'full-date-bare-hour-matrix',
      text: 'July 15 2026 8',
      plainDate: { year: 2026, month: 7, day: 15 },
      hour: 8,
    },
    {
      id: 'iso-date-bare-hour-matrix',
      text: '2026-07-16 9',
      plainDate: { year: 2026, month: 7, day: 16 },
      hour: 9,
    },
    {
      id: 'month-day-bare-compact-minute-matrix',
      text: 'june 21 930',
      plainDate: { year: 2026, month: 6, day: 21 },
      hour: 9,
      minute: 30,
    },
  ].map(bareHourDateAnchorEvalCase);
}

function bareHourDateAnchorEvalCase(spec: BareHourDateAnchorEvalSpec): TemporalEvalCase {
  const caseTimeZone = spec.timeZone ?? timeZone;
  const minute = spec.minute ?? 0;
  const amHour = spec.hour === 12 ? 0 : spec.hour;
  const pmHour = spec.hour === 12 ? 12 : spec.hour + 12;
  return {
    id: spec.id,
    text: spec.text,
    category: 'date-bare-hour-clarification',
    routeOwnership: 'classifier',
    ...(spec.referenceInstant === undefined ? {} : { referenceInstant: spec.referenceInstant }),
    ...(spec.timeZone === undefined ? {} : { timeZone: spec.timeZone }),
    expected: {
      status: 'needs_clarification',
      alternativeEpochs: [
        epochForLocalDateTime(spec.plainDate, amHour, minute, caseTimeZone),
        epochForLocalDateTime(spec.plainDate, pmHour, minute, caseTimeZone),
      ],
    },
  };
}

export function epochForLocalDateTime(plainDate: { year: number; month: number; day: number }, hour: number, minute: number, zone: string): number {
  const zonedDateTime = Temporal.ZonedDateTime.from({
    timeZone: zone,
    year: plainDate.year,
    month: plainDate.month,
    day: plainDate.day,
    hour,
    minute,
  });
  return Math.floor(Number(zonedDateTime.epochMilliseconds) / 1000);
}

export function timezoneEvalCases(): TemporalEvalCase[] {
  return [
    {
      id: 'timezone-iana-los-angeles',
      text: 'tomorrow at 5pm America/Los_Angeles',
      category: 'timezone-explicit-iana',
      expected: { status: 'resolved', epoch: epochForLocalDateTime({ year: 2026, month: 5, day: 25 }, 17, 0, 'America/Los_Angeles'), suggestedFormatIndex: 4 },
    },
    {
      id: 'timezone-named-uk-time',
      text: 'tomorrow at 5pm UK time',
      category: 'timezone-named-region',
      expected: { status: 'resolved', epoch: epochForLocalDateTime({ year: 2026, month: 5, day: 25 }, 17, 0, 'Europe/London'), suggestedFormatIndex: 4 },
    },
    {
      id: 'timezone-offset-utc-plus-two',
      text: 'tomorrow at 5pm UTC+2',
      category: 'timezone-fixed-offset',
      expected: { status: 'resolved', epoch: epochForLocalDateTime({ year: 2026, month: 5, day: 25 }, 17, 0, '+02:00'), suggestedFormatIndex: 4 },
    },
    {
      id: 'timezone-ambiguous-cst',
      text: 'tomorrow at 5pm CST',
      category: 'timezone-ambiguous-abbreviation',
      expected: { status: 'needs_clarification', alternativeEpochs: [] },
    },
    {
      id: 'timezone-dst-gap-fail-closed',
      text: '2026-03-08 at 2:30am Eastern time',
      category: 'timezone-dst-gap',
      expected: { status: 'failed' },
    },
  ];
}

export function timeRangeEvalCases(): TemporalEvalCase[] {
  return [
    {
      id: 'range-relative-same-day-hyphen',
      text: 'tomorrow 3pm-5pm',
      category: 'time-range-relative',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 15, 0, { year: 2026, month: 5, day: 25 }, 17, 0, timeZone, 4, 2) },
    },
    {
      id: 'range-relative-same-day-from-to',
      text: 'tomorrow from 3pm to 5pm',
      category: 'time-range-relative',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 15, 0, { year: 2026, month: 5, day: 25 }, 17, 0, timeZone, 4, 2) },
    },
    {
      id: 'range-weekday-same-day',
      text: 'Friday 8pm-10:30pm',
      category: 'time-range-weekday',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 29 }, 20, 0, { year: 2026, month: 5, day: 29 }, 22, 30, timeZone, 5, 2) },
    },
    {
      id: 'range-explicit-date-same-day',
      text: 'May 29 2026 8pm-10:30pm',
      category: 'time-range-explicit-date',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 29 }, 20, 0, { year: 2026, month: 5, day: 29 }, 22, 30, timeZone, 4, 2) },
    },
    {
      id: 'range-24h-same-day',
      text: 'tomorrow 13:00-15:30',
      category: 'time-range-24h',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 13, 0, { year: 2026, month: 5, day: 25 }, 15, 30, timeZone, 4, 2) },
    },
    {
      id: 'range-overnight-explicit',
      text: 'Friday 11pm-1am',
      category: 'time-range-overnight',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 29 }, 23, 0, { year: 2026, month: 5, day: 30 }, 1, 0, timeZone, 5, 5) },
    },
    {
      id: 'range-timezone-named-uk',
      text: 'tomorrow 3pm-5pm UK time',
      category: 'time-range-timezone',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 15, 0, { year: 2026, month: 5, day: 25 }, 17, 0, 'Europe/London', 4, 2) },
    },
    {
      id: 'range-timezone-fixed-offset',
      text: 'tomorrow 3pm-5pm UTC+2',
      category: 'time-range-timezone',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 15, 0, { year: 2026, month: 5, day: 25 }, 17, 0, '+02:00', 4, 2) },
    },
    {
      id: 'range-timezone-iana',
      text: 'May 25 2026 3pm-5pm America/Los_Angeles',
      category: 'time-range-timezone',
      expected: { status: 'resolved', range: rangeExpected({ year: 2026, month: 5, day: 25 }, 15, 0, { year: 2026, month: 5, day: 25 }, 17, 0, 'America/Los_Angeles', 4, 2) },
    },
    {
      id: 'range-next-weekday-clarification',
      text: 'next saturday 3pm-5pm',
      category: 'time-range-clarification',
      expected: {
        status: 'needs_clarification',
        alternativeEpochs: [],
        alternativeRanges: [
          rangeExpected({ year: 2026, month: 5, day: 30 }, 15, 0, { year: 2026, month: 5, day: 30 }, 17, 0, timeZone, 5, 2),
          rangeExpected({ year: 2026, month: 6, day: 6 }, 15, 0, { year: 2026, month: 6, day: 6 }, 17, 0, timeZone, 5, 2),
        ],
      },
    },
    {
      id: 'range-date-span-unsupported',
      text: 'Tuesday through Thursday',
      category: 'time-range-unsupported-date-span',
      expected: { status: 'failed' },
    },
    {
      id: 'range-schedule-block-unsupported',
      text: 'Tuesday through Thursday 3pm-5pm',
      category: 'time-range-unsupported-schedule-block',
      expected: { status: 'failed' },
    },
  ];
}

function rangeExpected(
  startDate: { year: number; month: number; day: number },
  startHour: number,
  startMinute: number,
  endDate: { year: number; month: number; day: number },
  endHour: number,
  endMinute: number,
  zone: string,
  startFormatIndex?: number,
  endFormatIndex?: number,
): ExpectedRange {
  return {
    startEpoch: epochForLocalDateTime(startDate, startHour, startMinute, zone),
    endEpoch: epochForLocalDateTime(endDate, endHour, endMinute, zone),
    ...(startFormatIndex === undefined ? {} : { startFormatIndex }),
    ...(endFormatIndex === undefined ? {} : { endFormatIndex }),
  };
}
