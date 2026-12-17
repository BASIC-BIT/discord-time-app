import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  relativeOffsetSeedRows,
  relativeShorthandSeedRows,
  monthBoundarySeedRows,
  boundarySnapSeedRows,
  standardGroundingSeedRows,
  bareTwentyFourHourSeedRows,
} from './synthetic/canonical';
import {
  weekdayShortClockSuffixAmbiguitySeedRows,
  dateAnchorBareHourSeedRows,
  relativeAndWeekdayBareMinuteSeedRows,
  monthBoundaryTypoBareMinuteSeedRows,
} from './synthetic/clocks';
import {
  noisyHumanInputSeedRows,
  weekdayTypoSeedRows,
  relativeTypoSeedRows,
  nextWeekdayTypoSeedRows,
  monthDateSeedRows,
  datePermutationSeedRows,
  eventPostPermutationSeedRows,
  compoundTypoSeedRows,
  criticalBoundarySeedRows,
} from './synthetic/noisy';
import { randomRows } from './synthetic/random';
import { timezoneSeedRows, timezoneReinforcementSeedRows, timeRangeSeedRows, timeRangeReinforcementSeedRows } from './synthetic/ranges';
import { explicitTimestampRows, discordTimestampReferenceRows } from './synthetic/reference';
import { parseNonNegativeInt } from './evaluation/settings';
import { countBy } from './evaluation/statistics';
import { normalizedTrainingText, validateRow, row, planner, plan, step, delta, type TemporalIrTrainingRow } from './synthetic/row';
import { temporalEvalCases } from './temporal-model-eval';

const apiRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const defaultOutputPath = join(apiRoot, 'reports', 'temporal-ml', 'temporal-ir-seeds.jsonl');
const outputPath = process.env['TEMPORAL_IR_SYNTHETIC_OUTPUT'] ?? defaultOutputPath;
const randomRowCount = parseNonNegativeInt(process.env['TEMPORAL_IR_SYNTHETIC_RANDOM_COUNT']) ?? 2400;

async function main() {
  const requiredEvalTexts = new Set(temporalEvalCases
    .filter((evalCase) => evalCase.required ?? true)
    .map((evalCase) => normalizedTrainingText(evalCase.text)));
  const rows = buildRows()
    .map((trainingRow) => requiredEvalTexts.has(normalizedTrainingText(trainingRow.input.text))
      ? { ...trainingRow, split: 'holdout' as const, tags: [...new Set([...trainingRow.tags, 'required-eval-holdout'])] }
      : trainingRow)
    .map(validateRow);
  const leakedRequiredEvalRows = rows.filter((trainingRow) =>
    trainingRow.split !== 'holdout'
    && requiredEvalTexts.has(normalizedTrainingText(trainingRow.input.text)),
  );
  if (leakedRequiredEvalRows.length > 0) {
    throw new Error(`Required eval phrases leaked outside holdout: ${leakedRequiredEvalRows.map((trainingRow) => trainingRow.id).join(', ')}`);
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

  const counts = countBy(rows.map((row) => row.split));
  console.log(`Wrote ${rows.length} Temporal IR seed rows to ${outputPath}`);
  console.log(`Splits: train=${counts.train ?? 0}, validation=${counts.validation ?? 0}, holdout=${counts.holdout ?? 0}`);
}

function buildRows(): TemporalIrTrainingRow[] {
  return [
    row({
      id: 'relative-tomorrow',
      text: 'tomorrow',
      tags: ['relative', 'date-only'],
      output: planner('plans', 'Resolve the relative date directly.', [plan('Tomorrow', [step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' })])]),
    }),
    row({
      id: 'relative-tomorrow-explicit-clock',
      text: 'tomorrow at 5pm',
      tags: ['relative', 'explicit-clock'],
      output: planner('plans', 'Resolve the relative date and explicit clock separately.', [plan('Tomorrow 5 PM', [
        step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: '5pm' }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2)]),
    }),
    ...timezoneSeedRows(),
    ...timezoneReinforcementSeedRows(),
    ...timeRangeSeedRows(),
    ...timeRangeReinforcementSeedRows(),
    row({
      id: 'relative-duration',
      text: 'in 3 days',
      tags: ['relative', 'duration'],
      output: planner('plans', 'Resolve the relative duration directly.', [plan('In 3 days', [step({ operation: 'resolve_calendar_query', query: 'in 3 days', precision: 'relative' })])]),
    }),
    ...relativeOffsetSeedRows(),
    ...relativeShorthandSeedRows(),
    ...monthBoundarySeedRows(),
    ...boundarySnapSeedRows(),
    row({
      id: 'chained-day-after-tomorrow-5',
      text: 'the day after the day after the day after the day after the day after tomorrow',
      tags: ['relative', 'recursive-composition', 'offset'],
      output: planner('plans', 'Collapse bounded repeated day-after modifiers into one day shift.', [plan('Five days after tomorrow', [
        step({ operation: 'resolve_calendar_query', query: 'tomorrow', precision: 'date' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ days: 5 }), precision: 'relative' }),
      ], 1)]),
    }),
    row({
      id: 'anchor-offset-date',
      text: 'day after next saturday',
      tags: ['weekday-anchor', 'offset'],
      output: planner('plans', 'Use next Saturday as the anchor and shift by one day.', [plan('Day after next Saturday', [
        step({ operation: 'resolve_calendar_query', query: 'next saturday', precision: 'date' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ days: 1 }), precision: 'relative' }),
      ], 1)]),
    }),
    row({
      id: 'anchor-offset-clock-24h',
      text: 'day after next saturday at 13:37',
      tags: ['weekday-anchor', 'offset', 'explicit-clock', 'clock-24h'],
      output: planner('plans', 'Use next Saturday as the anchor, preserve the explicit 24-hour clock, and shift by one day.', [plan('Day after next Saturday at 13:37', [
        step({ operation: 'resolve_calendar_query', query: 'next saturday', precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: '13:37' }),
        step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta({ days: 1 }), precision: 'datetime' }),
      ], 2)]),
    }),
    ...standardGroundingSeedRows(),
    ...bareTwentyFourHourSeedRows(),
    ...explicitTimestampRows(),
    ...discordTimestampReferenceRows(),
    row({
      id: 'anchor-offset-fuzzy-clock',
      text: 'day after next saturday at l33t time',
      tags: ['weekday-anchor', 'offset', 'fuzzy-clock'],
      output: planner('plans', 'Resolve the anchor, infer leet time as 13:37, and shift by one day.', [plan('Day after next Saturday at leet time', [
        step({ operation: 'resolve_calendar_query', query: 'next saturday', precision: 'date' }),
        step({ operation: 'interpret_clock_phrase', text: 'l33t time', time: { hour: 13, minute: 37 } }),
        step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta({ days: 1 }), precision: 'datetime' }),
      ], 2)]),
    }),
    row({
      id: 'next-weekday-bare-ambiguous',
      text: 'next tuesday',
      tags: ['weekday-anchor', 'ambiguity'],
      output: planner('clarification', 'Top-level next weekday is materially ambiguous.', [plan('Which Tuesday?', [
        step({ operation: 'resolve_weekday_anchor', weekday: 'tuesday', weekdayAnchor: 'next_ambiguous', precision: 'date' }),
      ])], 'Do you mean the upcoming Tuesday or the Tuesday after that?'),
    }),
    row({
      id: 'next-weekday-clock-ambiguous',
      text: 'next saturday at 5pm',
      tags: ['weekday-anchor', 'ambiguity', 'explicit-clock'],
      output: planner('clarification', 'Top-level next weekday with a clock is materially ambiguous.', [plan('Which Saturday at 5 PM?', [
        step({ operation: 'resolve_weekday_anchor', weekday: 'saturday', weekdayAnchor: 'next_ambiguous', precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: '5pm' }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2)], 'Do you mean the upcoming Saturday or the Saturday after that?'),
    }),
    ...weekdayShortClockSuffixAmbiguitySeedRows(),
    row({
      id: 'next-weekday-fuzzy-clock-ambiguous',
      text: 'next saturday at l33t time',
      tags: ['weekday-anchor', 'ambiguity', 'fuzzy-clock'],
      output: planner('clarification', 'Resolve the fuzzy clock while preserving weekday ambiguity.', [plan('Which Saturday at leet time?', [
        step({ operation: 'resolve_weekday_anchor', weekday: 'saturday', weekdayAnchor: 'next_ambiguous', precision: 'date' }),
        step({ operation: 'interpret_clock_phrase', text: 'l33t time', time: { hour: 13, minute: 37 } }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2)], 'Do you mean the upcoming Saturday or the Saturday after that?'),
    }),
    row({
      id: 'weekday-bare-hour-ambiguous',
      text: 'saturday at 3',
      tags: ['weekday-anchor', 'ambiguity', 'bare-hour'],
      output: planner('clarification', 'Bare hour requires AM/PM clarification.', [
        plan('Saturday 3 AM', [
          step({ operation: 'resolve_calendar_query', query: 'saturday', precision: 'date' }),
          step({ operation: 'resolve_clock_time', text: '3am' }),
          step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
        ], 2),
        plan('Saturday 3 PM', [
          step({ operation: 'resolve_calendar_query', query: 'saturday', precision: 'date' }),
          step({ operation: 'resolve_clock_time', text: '3pm' }),
          step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
        ], 2),
      ], 'Which time did you mean?'),
    }),
    ...dateAnchorBareHourSeedRows(),
    ...relativeAndWeekdayBareMinuteSeedRows(),
    ...monthBoundaryTypoBareMinuteSeedRows(),
    ...noisyHumanInputSeedRows(),
    ...weekdayTypoSeedRows(),
    ...relativeTypoSeedRows(),
    ...nextWeekdayTypoSeedRows(),
    ...monthDateSeedRows(),
    ...datePermutationSeedRows(),
    ...eventPostPermutationSeedRows(),
    ...compoundTypoSeedRows(),
    ...criticalBoundarySeedRows(),
    row({
      id: 'holiday-year',
      text: 'easter 2028',
      tags: ['holiday'],
      output: planner('plans', 'Resolve the named holiday in the requested year.', [plan('Easter 2028', [step({ operation: 'resolve_holiday', holidayName: 'easter', year: 2028, precision: 'date' })])]),
    }),
    row({
      id: 'ordinal-weekday-next-month-clock',
      text: 'first sunday of next month at 1pm',
      tags: ['ordinal-weekday', 'explicit-clock'],
      output: planner('plans', 'Use deterministic calendar grammar for the ordinal weekday phrase.', [plan('First Sunday next month at 1 PM', [step({ operation: 'resolve_calendar_query', query: 'first sunday of next month at 1pm', precision: 'datetime' })])]),
    }),
    row({
      id: 'ordinal-weekday-explicit-month-name-holdout',
      text: 'first tuesday of July',
      split: 'holdout',
      tags: ['ordinal-weekday', 'explicit-month-name'],
      output: planner('plans', 'Use deterministic calendar grammar for the ordinal weekday and explicit month phrase.', [plan('First Tuesday of July', [step({ operation: 'resolve_calendar_query', query: 'first tuesday of July', precision: 'date' })])]),
    }),
    row({
      id: 'ordinal-weekday-explicit-month-name-clock-train',
      text: 'second friday in August at 4pm',
      tags: ['ordinal-weekday', 'explicit-month-name', 'explicit-clock'],
      output: planner('plans', 'Use deterministic calendar grammar for the ordinal weekday, explicit month, and clock phrase.', [plan('Second Friday in August at 4 PM', [step({ operation: 'resolve_calendar_query', query: 'second friday in August at 4pm', precision: 'datetime' })])]),
    }),
    row({
      id: 'ordinal-weekday-explicit-month-name-year-validation',
      text: 'last monday of September 2027',
      split: 'validation',
      tags: ['ordinal-weekday', 'explicit-month-name', 'explicit-year'],
      output: planner('plans', 'Use deterministic calendar grammar for the ordinal weekday, explicit month, and year phrase.', [plan('Last Monday of September 2027', [step({ operation: 'resolve_calendar_query', query: 'last monday of September 2027', precision: 'date' })])]),
    }),
    row({
      id: 'event-post-two-times',
      text: 'Club night: Friday May 29, doors 8pm, main set 10:30pm',
      tags: ['event-post', 'ambiguity', 'multi-time'],
      output: planner('clarification', 'The event post has one date and two plausible event times.', [
        plan('Doors 8 PM', [
          step({ operation: 'resolve_calendar_query', query: 'Friday May 29', precision: 'date' }),
          step({ operation: 'resolve_clock_time', text: '8pm' }),
          step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
        ], 2),
        plan('Main set 10:30 PM', [
          step({ operation: 'resolve_calendar_query', query: 'Friday May 29', precision: 'date' }),
          step({ operation: 'resolve_clock_time', text: '10:30pm' }),
          step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
        ], 2),
      ], 'Which event time should the Discord timestamp use?'),
    }),
    row({
      id: 'recurrence-unsupported',
      text: 'every friday at 5pm',
      tags: ['recurrence', 'unsupported'],
      output: planner('no_plan', 'Recurring schedules are intentionally outside the first text-to-IR training target.', []),
    }),
    ...randomRows(randomRowCount),
];
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
