import { Temporal } from '@js-temporal/polyfill';
import type { CalendarContext, Candidate } from '../types';
import { referenceZdt, createCandidate } from './candidates';
import { NUMBER_TEXT_PATTERN, numberFromText } from './clocks';

const RELATIVE_BOUNDARY_SNAP_PATTERN = new RegExp(String.raw`^\s*(?:in\s+)?(?<amount>${NUMBER_TEXT_PATTERN})\s+(?<unit>minutes?|hours?|days?|weeks?|months?|years?)(?:\s+(?<direction>from\s+now|ago))?(?:\s*,\s*|\s+)(?:then\s+)?(?:(?:on|at)\s+(?:the\s+)?(?:(?:top\s+of\s+the\s+)?(?<onBoundary>hour)|(?<onQuarter>quarter\s+hour)|(?<onHalf>half\s+hour))|round(?:ed)?\s+to\s+(?:the\s+)?(?<roundMode>nearest|next|previous)\s+(?<roundBoundary>hour|quarter\s+hour|half\s+hour|15\s+minutes?)|(?<directMode>next|previous)\s+(?<directBoundary>hour|quarter\s+hour|half\s+hour|15\s+minutes?))\s*$`, 'i');
const DIRECT_BOUNDARY_SNAP_PATTERN = new RegExp(String.raw`^\s*(?:(?:on|at)\s+(?:the\s+)?(?:(?:top\s+of\s+the\s+)?(?<onBoundary>hour)|(?<onQuarter>quarter\s+hour)|(?<onHalf>half\s+hour))|round(?:ed)?\s+to\s+(?:the\s+)?(?<roundMode>nearest|next|previous)\s+(?<roundBoundary>hour|quarter\s+hour|half\s+hour|15\s+minutes?)|(?<directMode>next|previous)\s+(?<directBoundary>hour|quarter\s+hour|half\s+hour|15\s+minutes?))\s*$`, 'i');
const HOUR_AFTER_NEXT_PATTERN = /^\s*(?:the\s+)?hour\s+after\s+next\s*$/i;

type BoundarySnapMode = 'ceil' | 'ceil_strict' | 'floor' | 'floor_strict' | 'nearest';

interface BoundarySnapSpec {
  boundaryMinutes: number;
  mode: BoundarySnapMode;
  label: string;
}

export function parseBoundarySnap(text: string, calendarContext: CalendarContext): Candidate | null {
  const reference = referenceZdt(calendarContext);
  if (HOUR_AFTER_NEXT_PATTERN.test(text)) {
    const nextHour = snapZonedDateTime(reference, { boundaryMinutes: 60, mode: 'ceil_strict', label: 'next whole-hour boundary' });
    const target = nextHour.add({ hours: 1 });
    return createCandidate(
      target,
      'datetime',
      ['Resolved hour after next as the whole-hour boundary after the next whole-hour boundary.'],
      'shift_math',
    );
  }

  const relativeMatch = RELATIVE_BOUNDARY_SNAP_PATTERN.exec(text);
  const relativeGroups = relativeMatch?.groups;
  if (relativeGroups) {
    const amount = relativeGroups['amount'] === undefined ? null : numberFromText(relativeGroups['amount']);
    const duration = amount === null || relativeGroups['unit'] === undefined
      ? null
      : relativeBoundaryDuration(relativeGroups['unit'], relativeGroups['direction']?.toLowerCase() === 'ago' ? -amount : amount);
    const snapSpec = boundarySnapSpecFromGroups(relativeGroups);
    if (duration === null || snapSpec === null) {
      return null;
    }

    const shifted = reference.add(duration);
    const target = snapZonedDateTime(shifted, snapSpec);
    return createCandidate(
      target,
      'datetime',
      [
        'Applied timezone-aware duration shift before boundary snap.',
        `Snapped shifted time to ${snapSpec.label}.`,
      ],
      'shift_math',
    );
  }

  const directMatch = DIRECT_BOUNDARY_SNAP_PATTERN.exec(text);
  const directGroups = directMatch?.groups;
  if (!directGroups) {
    return null;
  }

  const snapSpec = boundarySnapSpecFromGroups(directGroups);
  if (snapSpec === null) {
    return null;
  }

  return createCandidate(
    snapZonedDateTime(reference, snapSpec),
    'datetime',
    [`Snapped reference time to ${snapSpec.label}.`],
    'shift_math',
  );
}

function relativeBoundaryDuration(unitText: string, amount: number): Temporal.DurationLike | null {
  const unit = unitText.toLowerCase().replace(/s$/, '');
  switch (unit) {
    case 'minute':
      return { minutes: amount };
    case 'hour':
      return { hours: amount };
    case 'day':
      return { days: amount };
    case 'week':
      return { weeks: amount };
    case 'month':
      return { months: amount };
    case 'year':
      return { years: amount };
    default:
      return null;
  }
}

function boundarySnapSpecFromGroups(groups: Record<string, string | undefined>): BoundarySnapSpec | null {
  if (groups['onBoundary'] !== undefined) {
    return { boundaryMinutes: 60, mode: 'ceil', label: 'the hour' };
  }
  if (groups['onQuarter'] !== undefined) {
    return { boundaryMinutes: 15, mode: 'ceil', label: 'the next quarter hour' };
  }
  if (groups['onHalf'] !== undefined) {
    return { boundaryMinutes: 30, mode: 'ceil', label: 'the next half hour' };
  }

  const roundBoundary = groups['roundBoundary'];
  const roundMode = groups['roundMode']?.toLowerCase();
  if (roundBoundary !== undefined && roundMode !== undefined) {
    const boundaryMinutes = boundaryMinutesFromText(roundBoundary);
    const mode = snapModeFromText(roundMode);
    if (boundaryMinutes === null || mode === null) {
      return null;
    }
    return { boundaryMinutes, mode, label: `${roundMode} ${boundaryLabel(boundaryMinutes)}` };
  }

  const directBoundary = groups['directBoundary'];
  const directMode = groups['directMode']?.toLowerCase();
  if (directBoundary !== undefined && directMode !== undefined) {
    const boundaryMinutes = boundaryMinutesFromText(directBoundary);
    if (boundaryMinutes === null) {
      return null;
    }
    const mode = directMode === 'previous' ? 'floor_strict' : 'ceil_strict';
    return { boundaryMinutes, mode, label: `${directMode} ${boundaryLabel(boundaryMinutes)}` };
  }

  return null;
}

function snapModeFromText(mode: string): BoundarySnapMode | null {
  switch (mode) {
    case 'nearest':
      return 'nearest';
    case 'next':
      return 'ceil_strict';
    case 'previous':
      return 'floor_strict';
    default:
      return null;
  }
}

function boundaryMinutesFromText(text: string): number | null {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized === 'hour') {
    return 60;
  }
  if (normalized === 'half hour') {
    return 30;
  }
  if (normalized === 'quarter hour' || /^15 minutes?$/.test(normalized)) {
    return 15;
  }
  return null;
}

function boundaryLabel(boundaryMinutes: number): string {
  switch (boundaryMinutes) {
    case 60:
      return 'hour';
    case 30:
      return 'half hour';
    case 15:
      return 'quarter hour';
    default:
      return `${boundaryMinutes}-minute boundary`;
  }
}

function snapZonedDateTime(zonedDateTime: Temporal.ZonedDateTime, spec: BoundarySnapSpec): Temporal.ZonedDateTime {
  const floor = floorZonedDateTimeToBoundary(zonedDateTime, spec.boundaryMinutes);
  const isExact = Temporal.Instant.compare(zonedDateTime.toInstant(), floor.toInstant()) === 0;

  if (spec.mode === 'floor') {
    return floor;
  }
  if (spec.mode === 'floor_strict') {
    return isExact ? floor.subtract({ minutes: spec.boundaryMinutes }) : floor;
  }

  const next = floor.add({ minutes: spec.boundaryMinutes });
  if (spec.mode === 'ceil') {
    return isExact ? floor : next;
  }
  if (spec.mode === 'ceil_strict') {
    return next;
  }

  const previousDistanceMs = Number(zonedDateTime.epochMilliseconds) - Number(floor.epochMilliseconds);
  const nextDistanceMs = Number(next.epochMilliseconds) - Number(zonedDateTime.epochMilliseconds);
  return nextDistanceMs <= previousDistanceMs ? next : floor;
}

function floorZonedDateTimeToBoundary(zonedDateTime: Temporal.ZonedDateTime, boundaryMinutes: number): Temporal.ZonedDateTime {
  const totalMinutes = zonedDateTime.hour * 60 + zonedDateTime.minute;
  const floorTotalMinutes = Math.floor(totalMinutes / boundaryMinutes) * boundaryMinutes;
  return zonedDateTime.with({
    hour: Math.floor(floorTotalMinutes / 60),
    minute: floorTotalMinutes % 60,
    second: 0,
    millisecond: 0,
    microsecond: 0,
    nanosecond: 0,
  });
}
