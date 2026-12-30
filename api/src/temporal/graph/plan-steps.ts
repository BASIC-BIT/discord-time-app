import { Temporal } from '@js-temporal/polyfill';
import { candidateFromProposal } from '../deterministic';
import { PLAN_WEEKDAY_INDEX, PLAN_WEEKDAYS, PLAN_MONTH_NAMES, type TemporalPlanStep } from '../plan-ir';
import type { TemporalToolImplementations } from '../tools';
import type { TemporalParseRequest, CalendarContext, TimeZoneResolutionCandidate, Candidate } from '../types';
import { formatClockMentionLabel } from './clock-mentions';
import { nowMs, epochSecondsToIso, type TemporalGraphOptions } from './graph-context';
import { planCandidateLineage, cleanDelta, type TemporalPlanStepOutput, type PlanCandidateOutput } from './plan-types';

// Return the tool promise directly so a rejected step keeps its order against parallel tools.
export function executePlanStep(
  step: TemporalPlanStep,
  stepIndex: number,
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>,
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
  recordTool: (stepIndex: number, step: TemporalPlanStep, output: unknown, startedAt: number) => void,
  preserveShiftClockPrecision: boolean,
): Promise<TemporalPlanStepOutput> {
  const startedAt = nowMs();
  const record = (value: unknown) => recordTool(stepIndex, step, value, startedAt);
  const context = { step, executeStep, request, options, record };
  switch (step.operation) {
    case 'resolve_calendar_query':
    case 'resolve_weekday_anchor':
    case 'resolve_holiday':
    case 'propose_candidate':
      return executeCalendarStep(context);
    case 'resolve_timezone':
      return executeTimeZoneStep(context);
    case 'resolve_clock_time':
    case 'interpret_clock_phrase':
      return executeClockStep(context);
    case 'shift_datetime':
    case 'set_clock_time':
    case 'combine_date_time':
      return executeTransformStep(context, preserveShiftClockPrecision);
  }
}

type PlanStepContext = {
  step: TemporalPlanStep;
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>;
  request: TemporalParseRequest;
  options: TemporalGraphOptions;
  record: (output: unknown) => void;
};

async function executeCalendarStep({ step, executeStep, request, options, record }: PlanStepContext): Promise<TemporalPlanStepOutput> {
  switch (step.operation) {
    case 'resolve_calendar_query': {
      const query = requirePlanString(step.query, step, 'query');
      const calendarContext = await calendarContextForPlanStep(step, executeStep, request, options.implementations);
      const resolved = await options.implementations.resolveCalendarQuery({
        query,
        calendarContext,
        ...(options.features === undefined ? {} : { features: options.features }),
      });
      const candidate = resolved.candidates[0];
      record(resolved);
      if (candidate === undefined) {
        throw new Error(`resolve_calendar_query returned no candidates for ${query}.`);
      }
      return { kind: 'candidates', candidates: [{ candidate }] };
    }
    case 'resolve_weekday_anchor': {
      const calendarContext = await calendarContextForPlanStep(step, executeStep, request, options.implementations);
      const resolved = resolveWeekdayAnchor(step, calendarContext);
      record(resolved);
      return { kind: 'candidates', candidates: resolved };
    }
    case 'resolve_holiday': {
      const holidayName = requirePlanString(step.holidayName, step, 'holidayName');
      const calendarContext = await calendarContextForPlanStep(step, executeStep, request, options.implementations);
      const holidayInput: Parameters<TemporalToolImplementations['resolveHoliday']>[0] = {
        holidayName,
        calendarContext,
      };
      if (step.year !== null) {
        holidayInput.year = step.year;
      }
      if (step.time !== null) {
        holidayInput.time = step.time;
      }
      const resolved = await options.implementations.resolveHoliday(holidayInput);
      const candidate = resolved.candidates[0];
      record(resolved);
      if (candidate === undefined) {
        throw new Error(`resolve_holiday returned no candidates for ${holidayName}.`);
      }
      return { kind: 'candidates', candidates: [{ candidate }] };
    }
    case 'propose_candidate': {
      const calendarContext = await calendarContextForPlanStep(step, executeStep, request, options.implementations);
      const isoInstant = step.isoInstant ?? epochSecondsToIso(step.epochSeconds);
      const candidate = candidateFromProposal({
        isoInstant,
        timeZone: calendarContext.timeZone,
        precision: requirePlanPrecision(step.precision, step),
        assumptions: [...planStepAssumptions(step)],
      });
      record(candidate);
      return { kind: 'candidates', candidates: [{ candidate }] };
    }
    default:
      throw new Error(`Expected a calendar step, received ${step.operation}.`);
  }
}

async function executeTimeZoneStep({ step, request, options, record }: PlanStepContext): Promise<TemporalPlanStepOutput> {
  const text = requirePlanString(step.text ?? step.query ?? step.timeZone, step, 'text');
  const resolved = await options.implementations.resolveTimeZone({ text, calendarContext: request.calendarContext });
  record(resolved);
  if (resolved.status === 'ambiguous') {
    throw new Error(resolved.clarificationQuestion ?? `resolve_timezone found ambiguous timezone text ${text}.`);
  }
  const timeZone = resolved.candidates[0];
  if (resolved.status !== 'resolved' || timeZone === undefined) {
    throw new Error(`resolve_timezone returned no timezone for ${text}.`);
  }
  return { kind: 'timezone', timeZone };
}

async function executeClockStep({ step, request, options, record }: PlanStepContext): Promise<TemporalPlanStepOutput> {
  if (step.operation === 'interpret_clock_phrase') {
    const time = requirePlanTime(step.time, step);
    const output = { time, phrase: step.text ?? step.query, assumptions: step.assumptions };
    record(output);
    return { kind: 'time', time };
  }
  if (step.options !== null) {
    const optionsOutput = await Promise.all(step.options.map(async (option) => {
      const resolved = await options.implementations.resolveClockTime({ text: option.text, calendarContext: request.calendarContext });
      const uniqueClocks = new Map(resolved.candidates.map((clock) => [`${clock.hour}:${clock.minute}`, clock]));
      if (uniqueClocks.size !== 1) {
        throw new Error(`resolve_clock_time option ${option.label} must resolve to exactly one unique clock.`);
      }
      const clock = uniqueClocks.values().next().value!;
      return { label: formatClockMentionLabel(clock.hour, clock.minute), time: { hour: clock.hour, minute: clock.minute } };
    }));
    const uniqueClocks = new Set(optionsOutput.map((option) => `${option.time.hour}:${option.time.minute}`));
    if (uniqueClocks.size !== optionsOutput.length) {
      throw new Error('resolve_clock_time options must resolve to distinct clocks.');
    }
    record(optionsOutput);
    return { kind: 'time_options', options: optionsOutput };
  }
  const text = requirePlanString(step.text ?? step.query, step, 'text');
  const resolved = await options.implementations.resolveClockTime({ text, calendarContext: request.calendarContext });
  const clock = resolved.candidates[0];
  record(resolved);
  if (clock === undefined) {
    throw new Error(`resolve_clock_time returned no candidates for ${text}.`);
  }
  return { kind: 'time', time: { hour: clock.hour, minute: clock.minute } };
}

async function executeTransformStep(
  { step, executeStep, request, options, record }: PlanStepContext,
  preserveShiftClockPrecision: boolean,
): Promise<TemporalPlanStepOutput> {
  const baseStep = requirePlanNumber(step.baseStep, step, 'baseStep');
  if (options.features?.compactPlanSteps && step.time !== null && step.timeStep !== null) {
    throw new Error(`${step.operation} must use one clock source. Provide timeStep or time, never both.`);
  }
  const calendarContext = await calendarContextForPlanStep(step, executeStep, request, options.implementations);
  const [base, times] = await Promise.all([
    candidateOutputsFromPlanStep(baseStep, executeStep),
    timeOptionsFromPlanStep(step, executeStep),
  ]);
  if (step.operation !== 'shift_datetime' && times.length === 1 && times[0]?.time === undefined) {
    throw new Error(`${step.operation} requires either time or timeStep.`);
  }

  const candidates = await Promise.all(base.flatMap((baseCandidate) => times.map(async (timeOption) => {
    if (step.operation !== 'shift_datetime') {
      const candidate = await options.implementations.setClockTime({
        base: baseForPlanCandidate(baseCandidate.candidate, calendarContext),
        time: timeOption.time!,
        calendarContext,
      });
      if (!candidateHasExactClock(candidate, timeOption.time!, calendarContext.timeZone)) {
        throw new Error(`${step.operation} normalized the requested clock to a different local time.`);
      }
      return { label: timeOption.label ?? baseCandidate.label, candidate, lineage: planCandidateLineage(baseCandidate) };
    }
    const shiftInput: Parameters<TemporalToolImplementations['shiftDateTime']>[0] = {
      base: baseForPlanCandidate(baseCandidate.candidate, calendarContext),
      delta: cleanDelta(step.delta),
      calendarContext,
    };
    if (timeOption.time !== undefined) {
      shiftInput.time = timeOption.time;
    }
    const candidate = await options.implementations.shiftDateTime(shiftInput);
    if (timeOption.time !== undefined && !candidateHasExactClock(candidate, timeOption.time, calendarContext.timeZone)) {
      throw new Error('shift_datetime normalized the requested clock to a different local time.');
    }
    return {
      label: timeOption.label ?? baseCandidate.label,
      // The clock value alone cannot distinguish explicit noon from a date-only default.
      candidate: preserveShiftClockPrecision && baseCandidate.candidate.precision === 'datetime' && candidate.precision === 'relative'
        ? { ...candidate, precision: 'datetime' as const }
        : candidate,
      lineage: planCandidateLineage(baseCandidate),
    };
  })));
  record(candidates);
  return { kind: 'candidates', candidates };
}

async function candidateOutputsFromPlanStep(
  stepIndex: number,
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>,
): Promise<PlanCandidateOutput[]> {
  const output = await executeStep(stepIndex);
  if (output.kind !== 'candidates') {
    throw new Error(`Step ${stepIndex} produced ${output.kind}, not candidates.`);
  }
  return output.candidates;
}

async function timeOptionsFromPlanStep(
  step: TemporalPlanStep,
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>,
): Promise<Array<{ label?: string; time?: { hour: number; minute: number } }>> {
  if (step.time !== null) {
    return [{ time: step.time }];
  }
  if (step.timeStep === null) {
    return [{}];
  }
  const output = await executeStep(step.timeStep);
  if (output.kind === 'time') {
    return [{ time: output.time }];
  }
  if (output.kind === 'time_options') {
    return output.options;
  }
  {
    throw new Error(`Step ${step.timeStep} produced ${output.kind}, not a time.`);
  }
}

async function calendarContextForPlanStep(
  step: TemporalPlanStep,
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
): Promise<CalendarContext> {
  const timeZone = await timeZoneFromPlanStep(step, executeStep, request, implementations);
  if (timeZone === undefined) {
    return request.calendarContext;
  }
  return { ...request.calendarContext, timeZone: timeZone.timeZone };
}

async function timeZoneFromPlanStep(
  step: TemporalPlanStep,
  executeStep: (stepIndex: number) => Promise<TemporalPlanStepOutput>,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
): Promise<TimeZoneResolutionCandidate | undefined> {
  if (step.timeZoneStep !== null) {
    const output = await executeStep(step.timeZoneStep);
    if (output.kind !== 'timezone') {
      throw new Error(`Step ${step.timeZoneStep} produced ${output.kind}, not a timezone.`);
    }
    return output.timeZone;
  }
  if (step.timeZone === null) {
    return undefined;
  }

  const resolved = await implementations.resolveTimeZone({ text: step.timeZone, calendarContext: request.calendarContext });
  if (resolved.status === 'ambiguous') {
    throw new Error(resolved.clarificationQuestion ?? `Plan timezone ${step.timeZone} is ambiguous.`);
  }
  const timeZone = resolved.candidates[0];
  if (resolved.status !== 'resolved' || timeZone === undefined) {
    throw new Error(`Plan timezone ${step.timeZone} could not be resolved.`);
  }
  return timeZone;
}

function baseForPlanCandidate(candidate: Candidate, calendarContext: CalendarContext): Parameters<TemporalToolImplementations['shiftDateTime']>[0]['base'] {
  if (candidate.timeZone === calendarContext.timeZone) {
    return { zonedDateTime: candidate.zonedDateTime };
  }
  const zonedDateTime = Temporal.ZonedDateTime.from(candidate.zonedDateTime);
  if (candidate.precision === 'date') {
    return { plainDate: zonedDateTime.toPlainDate().toString(), timeZone: calendarContext.timeZone };
  }
  return { zonedDateTime: zonedDateTime.withTimeZone(calendarContext.timeZone).toString() };
}

function planStepAssumptions(step: TemporalPlanStep): string[] {
  const assumptions = step.assumptions ?? [];
  return assumptions.length > 0 ? assumptions : ['Plan IR proposed an explicit candidate.'];
}

function requirePlanString(value: string | null, step: TemporalPlanStep, field: string): string {
  if (value === null || value.trim() === '') {
    throw new Error(`${step.operation} requires ${field}.`);
  }
  return value;
}

function requirePlanNumber(value: number | null, step: TemporalPlanStep, field: string): number {
  if (value === null) {
    throw new Error(`${step.operation} requires ${field}.`);
  }
  return value;
}

function requirePlanTime(value: { hour: number; minute: number } | null, step: TemporalPlanStep): { hour: number; minute: number } {
  if (value === null) {
    throw new Error(`${step.operation} requires time.`);
  }
  return value;
}

function requirePlanPrecision(value: Candidate['precision'] | null, step: TemporalPlanStep): Candidate['precision'] {
  if (value === null) {
    throw new Error(`${step.operation} requires precision.`);
  }
  return value;
}

function resolveWeekdayAnchor(step: TemporalPlanStep, calendarContext: CalendarContext): PlanCandidateOutput[] {
  const weekday = requirePlanWeekday(step.weekday, step);
  const anchor = step.weekdayAnchor ?? 'upcoming';
  const reference = Temporal.Instant.from(calendarContext.referenceInstant).toZonedDateTimeISO(calendarContext.timeZone);
  const targetDay = PLAN_WEEKDAY_INDEX[weekday];
  const rawDaysUntilUpcoming = (targetDay - reference.dayOfWeek + 7) % 7;
  const daysUntilUpcoming = anchor === 'after_next_ambiguous' && rawDaysUntilUpcoming === 0
    ? 7
    : rawDaysUntilUpcoming;
  const upcomingDate = reference.toPlainDate().add({ days: daysUntilUpcoming });
  const candidates = weekdayAnchorOffsets(anchor).map((weeksAfterUpcoming) => {
    const targetDate = upcomingDate.add({ weeks: weeksAfterUpcoming });
    const zonedDateTime = targetDate.toZonedDateTime({
      timeZone: calendarContext.timeZone,
      plainTime: Temporal.PlainTime.from('12:00'),
    });
    const label = weekdayAnchorLabel(weekday, anchor, weeksAfterUpcoming, targetDate);
    return {
      label,
      candidate: candidateFromProposal({
        isoInstant: zonedDateTime.toInstant().toString(),
        timeZone: calendarContext.timeZone,
        precision: 'date',
        assumptions: [`Resolved ${label} with explicit weekday-anchor calendar arithmetic.`],
      }),
    };
  });
  if (candidates.length === 0) {
    throw new Error(`resolve_weekday_anchor produced no candidates for ${weekday}.`);
  }
  return candidates;
}

function requirePlanWeekday(value: typeof PLAN_WEEKDAYS[number] | null, step: TemporalPlanStep): typeof PLAN_WEEKDAYS[number] {
  if (value === null) {
    throw new Error(`${step.operation} requires weekday.`);
  }
  return value;
}

function weekdayAnchorOffsets(anchor: NonNullable<TemporalPlanStep['weekdayAnchor']>): number[] {
  switch (anchor) {
    case 'last':
      return [-1];
    case 'this':
    case 'upcoming':
      return [0];
    case 'next':
      return [1];
    case 'next_ambiguous':
      return [0, 1];
    case 'after_next_ambiguous':
      return [1, 2];
  }
}

function weekdayAnchorLabel(weekday: typeof PLAN_WEEKDAYS[number], anchor: NonNullable<TemporalPlanStep['weekdayAnchor']>, weeksAfterUpcoming: number, date: Temporal.PlainDate): string {
  const titledWeekday = titleCase(weekday);
  if (anchor === 'next_ambiguous') {
    return weeksAfterUpcoming === 0 ? `This ${titledWeekday}` : `Next ${titledWeekday}`;
  }
  if (anchor === 'after_next_ambiguous') {
    return weeksAfterUpcoming === 1 ? `${titledWeekday} after next` : `${titledWeekday} two weeks after next`;
  }
  if (anchor === 'last') {
    return `Last ${titledWeekday}`;
  }
  if (anchor === 'next') {
    return `Next ${titledWeekday}`;
  }
  return `${titleCase(anchor)} ${titledWeekday} (${PLAN_MONTH_NAMES[date.month - 1]} ${date.day})`;
}

function titleCase(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function candidateHasExactClock(candidate: Candidate, clock: { hour: number; minute: number }, timeZone: string): boolean {
  const zdt = Temporal.ZonedDateTime.from(candidate.zonedDateTime).withTimeZone(timeZone);
  return zdt.hour === clock.hour
    && zdt.minute === clock.minute
    && zdt.second === 0
    && zdt.millisecond === 0
    && zdt.microsecond === 0
    && zdt.nanosecond === 0;
}
