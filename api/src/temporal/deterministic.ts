import { classifyDiscordTimestampInput, DISCORD_TIMESTAMP_MAX_EPOCH_SECONDS } from '@hammer-overlay/discord-timestamp-routing';
import { Temporal, Intl as TemporalIntl } from '@js-temporal/polyfill';
import { parseBoundarySnap } from './deterministic/boundary';
import { WEEKDAY_AFTER_NEXT_PATTERN, parseOrdinalWeekdayOfMonth, parseDayAfterTomorrow, parseMonthBoundary } from './deterministic/calendar';
import {
  referenceZdt,
  weekdayFromTemporal,
  getBaseZonedDateTime,
  requireZonedDateTimeFromPlain,
  createCandidate,
  extractWeekday,
  suggestedFormatIndex,
} from './deterministic/candidates';
import {
  chronoContextFromText,
  hasBareNumericTimeSignal,
  parseBareTwentyFourHour,
  parseWithChrono,
  hasAmbiguousBareMeridiemTimeSignal,
} from './deterministic/chrono';
import { resolveClockTimeCandidates, formatRequestedTime, isDefaultDateOnlyNoon, extractTimeOfDay } from './deterministic/clocks';
import { holidayHintsFromText, resolveHolidayByName, candidateFromHoliday, resolveHolidayFromText } from './deterministic/holidays';
import {
  resolveTimeZone as resolveTimeZoneFromText,
  hasContextualTimeZoneAbbreviation,
  stripResolvedTimeZoneText,
  timeZoneValidationForCandidate,
} from './timezones';
import type {
  ParseExpressionInput,
  ParseExpressionOutput,
  ResolveCalendarQueryInput,
  ResolveCalendarQueryOutput,
  ResolveHolidayInput,
  ResolveHolidayOutput,
  ResolveClockTimeInput,
  ResolveClockTimeOutput,
  ResolveTimeZoneInput,
  ResolveTimeZoneOutput,
  ShiftDateTimeInput,
  SetClockTimeInput,
  FormatCandidateInput,
  CandidateFactsInput,
  ValidateCandidateInput,
  ValidateCandidateOutput,
} from './tools';
import type {
  CalendarContext,
  TemporalAgentContext,
  Candidate,
  CandidateFacts,
  TemporalPrecision,
  TemporalFeatureFlags,
} from './types';

const BARE_EPOCH_PATTERN = /^\d+$/;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

export function parseCalendarContext(timeZone: string, referenceInstant = new Date().toISOString()): CalendarContext {
  return { referenceInstant: normalizeReferenceInstant(referenceInstant), timeZone };
}

function normalizeReferenceInstant(referenceInstant: string): string {
  return Temporal.Instant.from(referenceInstant)
    .round({ smallestUnit: 'second', roundingMode: 'trunc' })
    .toString();
}

export function collectTemporalAgentContext(input: { text: string; calendarContext: CalendarContext }): TemporalAgentContext {
  const reference = referenceZdt(input.calendarContext);
  return {
    reference: {
      instant: input.calendarContext.referenceInstant,
      timeZone: input.calendarContext.timeZone,
      localDate: reference.toPlainDate().toString(),
      localTime: reference.toPlainTime().toString({ smallestUnit: 'minute' }),
      localWeekday: weekdayFromTemporal(reference.dayOfWeek),
    },
    chrono: chronoContextFromText(input.text, input.calendarContext),
    holidays: holidayHintsFromText(input.text, input.calendarContext),
  };
}

export async function parseExpression(input: ParseExpressionInput): Promise<ParseExpressionOutput> {
  const explicit = parseExplicitTimestamp(input.text, input.calendarContext);
  if (explicit) {
    return { candidates: [explicit], parserNotes: ['Matched explicit timestamp.'] };
  }

  const zoned = parseTimeZoneExpression(input);
  if (zoned !== undefined) return zoned;

  return parseLocalExpression(input);
}

function parseTimeZoneExpression(input: ParseExpressionInput): ParseExpressionOutput | Promise<ParseExpressionOutput> | undefined {
  const timeZoneResolution = resolveTimeZoneFromText({ text: input.text, calendarContext: input.calendarContext });
  if (timeZoneResolution.status === 'ambiguous') {
    return { candidates: [], parserNotes: [timeZoneResolution.clarificationQuestion ?? 'Input contains an ambiguous timezone reference.', ...timeZoneResolution.notes] };
  }
  if (hasContextualTimeZoneAbbreviation(input.text)) {
    return { candidates: [], parserNotes: ['A possible timezone abbreviation requires semantic interpretation.'] };
  }
  const timeZoneCandidate = timeZoneResolution.status === 'resolved' ? timeZoneResolution.candidates[0] : undefined;
  if (timeZoneCandidate === undefined) return undefined;
  const strippedText = stripResolvedTimeZoneText(input.text, timeZoneCandidate);
  if (!strippedText || strippedText === input.text.trim()) return undefined;

  return parseExpression({
    text: strippedText,
    calendarContext: { ...input.calendarContext, timeZone: timeZoneCandidate.timeZone },
    ...(input.features === undefined ? {} : { features: input.features }),
  }).then((parsed) => ({
    candidates: parsed.candidates.map((candidate) => ({
      ...candidate,
      assumptions: [...candidate.assumptions, ...timeZoneCandidate.assumptions],
    })),
    parserNotes: [...timeZoneResolution.notes, ...parsed.parserNotes],
  }));
}

function parseLocalExpression(input: ParseExpressionInput): ParseExpressionOutput {
  if (hasBareNumericTimeSignal(input.text)) {
    return { candidates: [], parserNotes: ['Input contains a bare number that looks like an unresolved time signal.'] };
  }

  if (WEEKDAY_AFTER_NEXT_PATTERN.test(input.text)) {
    return { candidates: [], parserNotes: ['Input contains ambiguous weekday-after-next phrase.'] };
  }

  const ordinalWeekday = featureEnabled(input.features, 'ordinalWeekdayGrammar')
    ? parseOrdinalWeekdayOfMonth(input.text, input.calendarContext)
    : null;
  if (ordinalWeekday) {
    return { candidates: [ordinalWeekday], parserNotes: ['Matched ordinal weekday-of-month expression.'] };
  }

  const dayAfterTomorrow = parseDayAfterTomorrow(input.text, input.calendarContext);
  if (dayAfterTomorrow) {
    return { candidates: [dayAfterTomorrow], parserNotes: ['Matched day-after-tomorrow expression.'] };
  }

  const monthBoundary = parseMonthBoundary(input.text, input.calendarContext);
  if (monthBoundary) {
    return { candidates: [monthBoundary], parserNotes: ['Matched month-boundary expression.'] };
  }

  const boundarySnap = parseBoundarySnap(input.text, input.calendarContext);
  if (boundarySnap) {
    return { candidates: [boundarySnap], parserNotes: ['Matched relative boundary snap expression.'] };
  }

  const bareTwentyFourHour = parseBareTwentyFourHour(input.text, input.calendarContext);
  if (bareTwentyFourHour) {
    return { candidates: [bareTwentyFourHour], parserNotes: ['Matched bare 24-hour clock expression.'] };
  }

  const chronoCandidate = parseWithChrono(input.text, input.calendarContext);
  if (chronoCandidate) {
    return { candidates: [chronoCandidate], parserNotes: ['Matched chrono-node parse.'] };
  }

  return { candidates: [], parserNotes: ['No deterministic parse candidate found.'] };
}

export async function resolveCalendarQuery(input: ResolveCalendarQueryInput): Promise<ResolveCalendarQueryOutput> {
  const parsed = await parseExpression({
    text: input.query,
    calendarContext: input.calendarContext,
    ...(input.features === undefined ? {} : { features: input.features }),
  });
  return {
    candidates: parsed.candidates,
    source: parsed.candidates[0]?.provenance ?? 'chrono',
    notes: parsed.parserNotes,
  };
}

export async function resolveHoliday(input: ResolveHolidayInput): Promise<ResolveHolidayOutput> {
  const time = input.time === undefined
    ? { hour: 12, minute: 0, explicit: false }
    : { hour: input.time.hour, minute: input.time.minute, explicit: true };
  const holiday = resolveHolidayByName({
    holidayName: input.holidayName,
    year: input.year ?? null,
    time,
    calendarContext: input.calendarContext,
  });
  if (!holiday) {
    return { candidates: [], source: 'holiday_library', notes: [`No holiday calendar match for ${input.holidayName}.`] };
  }

  return {
    candidates: [candidateFromHoliday(holiday, input.calendarContext, time)],
    source: 'holiday_library',
    notes: [`Matched ${holiday.name} in ${holiday.country} holiday calendar.`],
  };
}

export async function resolveClockTime(input: ResolveClockTimeInput): Promise<ResolveClockTimeOutput> {
  const candidates = resolveClockTimeCandidates(input.text);
  return {
    candidates,
    notes: candidates.length === 0
      ? ['No explicit clock time found.']
      : [`Found ${candidates.length} explicit clock time candidate(s).`],
  };
}

export async function resolveTimeZone(input: ResolveTimeZoneInput): Promise<ResolveTimeZoneOutput> {
  return resolveTimeZoneFromText(input);
}

export async function shiftDateTime(input: ShiftDateTimeInput): Promise<Candidate> {
  const base = getBaseZonedDateTime(input);
  let shifted = base.add(input.delta);
  const assumptions = ['Applied timezone-aware duration shift.'];
  if (input.time !== undefined) {
    shifted = requireZonedDateTimeFromPlain(shifted.toPlainDate(), shifted.timeZoneId, Temporal.PlainTime.from({ hour: input.time.hour, minute: input.time.minute }));
    assumptions.push(`Applied explicit clock time ${formatRequestedTime(input.time)} to shifted date.`);
  }
  return createCandidate(shifted, input.time === undefined && isDefaultDateOnlyNoon(base) ? 'relative' : 'datetime', assumptions, 'shift_math');
}

export async function setClockTime(input: SetClockTimeInput): Promise<Candidate> {
  const base = getBaseZonedDateTime(input);
  const zonedDateTime = requireZonedDateTimeFromPlain(base.toPlainDate(), base.timeZoneId, Temporal.PlainTime.from({ hour: input.time.hour, minute: input.time.minute }));
  return createCandidate(
    zonedDateTime,
    'datetime',
    [`Applied explicit clock time ${formatRequestedTime(input.time)} to candidate date.`],
    'shift_math',
  );
}

export async function formatCandidate(input: FormatCandidateInput): Promise<string> {
  const zdt = Temporal.ZonedDateTime.from(input.candidate.zonedDateTime).withTimeZone(input.candidate.timeZone);
  const locale = input.calendarContext.locale ?? 'en-US';

  if (input.style === 'discord-preview') {
    const epoch = Math.floor(Number(zdt.epochMilliseconds) / 1000);
    return `<t:${epoch}:f> / <t:${epoch}:R>`;
  }

  if (input.style === 'weekday-check') {
    return `${weekdayFromTemporal(zdt.dayOfWeek)}, ${zdt.toPlainDate().toString()} at ${zdt.toPlainTime().toString({ smallestUnit: 'minute' })} ${zdt.timeZoneId}`;
  }

  const formatter = new TemporalIntl.DateTimeFormat(locale, {
    dateStyle: input.style === 'full' ? 'full' : 'medium',
    timeStyle: input.candidate.precision === 'date' ? undefined : 'short',
    timeZone: input.candidate.timeZone,
  });

  return formatter.format(zdt.toInstant());
}

export async function candidateFacts(input: CandidateFactsInput): Promise<CandidateFacts> {
  const zdt = Temporal.ZonedDateTime.from(input.candidate.zonedDateTime).withTimeZone(input.candidate.timeZone);
  const facts: CandidateFacts = {
    weekday: weekdayFromTemporal(zdt.dayOfWeek),
    isoDate: zdt.toPlainDate().toString(),
    isoInstant: zdt.toInstant().toString(),
    dayOfWeek: zdt.dayOfWeek,
    month: zdt.month,
    year: zdt.year,
    timeZone: zdt.timeZoneId,
  };
  if (zdt.weekOfYear !== undefined) {
    facts.weekOfYear = zdt.weekOfYear;
  }
  return facts;
}

export async function validateCandidate(input: ValidateCandidateInput): Promise<ValidateCandidateOutput> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ambiguity: string[] = [];
  const facts = await candidateFacts({ candidate: input.candidate, calendarContext: input.calendarContext });
  const requestedWeekday = extractWeekday(input.originalText);
  const requestedHoliday = resolveHolidayFromText(input.originalText, input.calendarContext);
  const requestedTime = extractTimeOfDay(input.originalText);
  const timeZoneValidation = timeZoneValidationForCandidate(input.originalText, input.candidate);
  warnings.push(...timeZoneValidation.warnings);
  errors.push(...timeZoneValidation.errors);
  ambiguity.push(...timeZoneValidation.ambiguity);

  if (requestedWeekday && requestedWeekday !== facts.weekday) {
    const message = `Input mentioned ${requestedWeekday}, but candidate is ${facts.weekday}.`;
    if (input.candidate.provenance === 'shift_math') {
      warnings.push(message);
    } else {
      errors.push(message);
    }
  }

  if (requestedHoliday && requestedHoliday.isoDate !== facts.isoDate) {
    errors.push(`Input mentioned ${requestedHoliday.name}, but candidate date is ${facts.isoDate} instead of ${requestedHoliday.isoDate}.`);
  }

  validateRequestedClock(input, requestedTime, errors);
  validateDiscordReference(input, errors);

  if (input.candidate.precision === 'date') {
    warnings.push('Date-only input is represented at noon in the selected timezone for Discord timestamp compatibility.');
  }

  return {
    passed: errors.length === 0,
    warnings,
    errors,
    ambiguity,
    suggestedFormatIndex: suggestedFormatIndex(input.originalText, input.candidate.precision),
  };
}

function validateDiscordReference(input: ValidateCandidateInput, errors: string[]): void {
  const routing = classifyDiscordTimestampInput(input.originalText);
  if (routing.route === 'clarify' || routing.route === 'reject') {
    errors.push(`Discord timestamp reference routing requires ${routing.route}: ${routing.reason}.`);
  }
  if (routing.route !== 'model' || !routing.meaningfulResidue) return;
  const epoch = candidateToEpoch(input.candidate);
  if (epoch < 0 || epoch > DISCORD_TIMESTAMP_MAX_EPOCH_SECONDS) {
    errors.push('The transformed Discord timestamp is outside the supported range.');
  }
  if (input.explicitClockTransformExecuted !== true && routing.references.some(reference => reference.epochSeconds === epoch)) {
    errors.push('Candidate equals the bare Discord timestamp anchor even though meaningful surrounding language was not consumed.');
  }
}

function validateRequestedClock(
  input: ValidateCandidateInput,
  requestedTime: ReturnType<typeof extractTimeOfDay>,
  errors: string[],
): void {
  if (hasAmbiguousBareMeridiemTimeSignal(input.originalText)) {
    errors.push('Input contains a bare 1-12 clock without AM/PM; refusing to choose a meridiem silently.');
  } else if (requestedTime.explicit) {
    const candidateTime = Temporal.ZonedDateTime.from(input.candidate.zonedDateTime).withTimeZone(input.candidate.timeZone).toPlainTime();
    if (candidateTime.hour !== requestedTime.hour || candidateTime.minute !== requestedTime.minute) {
      errors.push(`Input mentioned ${formatRequestedTime(requestedTime)}, but candidate time is ${candidateTime.toString({ smallestUnit: 'minute' })}.`);
    }
  } else if (hasBareNumericTimeSignal(input.originalText)) {
    errors.push('Input contains a bare number that looks like an unresolved time signal; refusing to treat it as date-only noon.');
  }
}

export function candidateToEpoch(candidate: Candidate): number {
  return Math.floor(Number(Temporal.Instant.from(candidate.isoInstant).epochMilliseconds) / 1000);
}

export function candidateFromProposal(params: {
  isoInstant: string;
  timeZone: string;
  precision: TemporalPrecision;
  assumptions: string[];
}): Candidate {
  const instant = Temporal.Instant.from(params.isoInstant);
  return createCandidate(
    instant.toZonedDateTimeISO(params.timeZone),
    params.precision,
    params.assumptions,
    'explicit',
  );
}

function parseExplicitTimestamp(text: string, calendarContext: CalendarContext): Candidate | null {
  const referenceRouting = classifyDiscordTimestampInput(text);
  const discordReference = (
    referenceRouting.route === 'direct_instant'
    || referenceRouting.route === 'copied_prose'
  )
    ? referenceRouting.references[0]
    : undefined;
  if (discordReference !== undefined) {
    try {
      return candidateFromExplicitInstant(
        Temporal.Instant.fromEpochNanoseconds(BigInt(discordReference.epochSeconds) * 1_000_000_000n),
        calendarContext,
        'Used explicit Discord timestamp from input.',
      );
    } catch {
      return null;
    }
  }

  try {
    const trimmed = text.trim();
    const bareEpoch = parseBareEpochInstant(trimmed);
    if (bareEpoch !== null) {
      return candidateFromExplicitInstant(
        bareEpoch.instant,
        calendarContext,
        `Used explicit Unix epoch ${bareEpoch.unit} from input.`,
      );
    }

    if (!ISO_INSTANT_PATTERN.test(trimmed)) {
      return null;
    }

    const instant = Temporal.Instant.from(trimmed);
    return candidateFromExplicitInstant(instant, calendarContext, 'Used explicit ISO instant from input.');
  } catch {
    return null;
  }
}

function parseBareEpochInstant(text: string): { instant: Temporal.Instant; unit: string } | null {
  if (!BARE_EPOCH_PATTERN.test(text)) {
    return null;
  }
  const normalized = text.replace(/^0+(?=\d)/, '');
  const epoch = BigInt(normalized);
  if (normalized === '0' || normalized.length === 10) {
    return { instant: Temporal.Instant.fromEpochNanoseconds(epoch * 1_000_000_000n), unit: 'seconds' };
  }
  if (normalized.length === 13) {
    return { instant: Temporal.Instant.fromEpochNanoseconds(epoch * 1_000_000n), unit: 'milliseconds' };
  }
  if (normalized.length === 16) {
    return { instant: Temporal.Instant.fromEpochNanoseconds(epoch * 1_000n), unit: 'microseconds' };
  }
  if (normalized.length === 19) {
    return { instant: Temporal.Instant.fromEpochNanoseconds(epoch), unit: 'nanoseconds' };
  }
  return null;
}

function candidateFromExplicitInstant(instant: Temporal.Instant, calendarContext: CalendarContext, assumption: string): Candidate {
  return createCandidate(
    instant.toZonedDateTimeISO(calendarContext.timeZone),
    'datetime',
    [assumption],
    'explicit',
  );
}

function featureEnabled(features: TemporalFeatureFlags | undefined, key: keyof TemporalFeatureFlags): boolean {
  return features?.[key] !== false;
}
