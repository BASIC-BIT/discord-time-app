import type { TemporalPlanStep } from '../../src/temporal/plan-ir';
import {
  discordTimestampShiftClockCompositionRows,
  discordTimestampClockCompositionRows,
  discordTimestampShiftClockAmbiguityReinforcementRows,
  discordTimestampShiftClockPrefixAmbiguityRows,
  discordTimestampClockAmbiguityRows,
  discordTimestampShiftClockLanguageVariationRows,
  presentationFormatForShift,
} from './reference-clock';
import { row, planner, plan, step, rangePlan, delta, type TemporalIrTrainingRow, type Split } from './row';

export function explicitTimestampRows(): TemporalIrTrainingRow[] {
  return [
    explicitTimestampRow('direct-discord-timestamp', '<t:1779724800:F>', 'Discord timestamp'),
    explicitTimestampRow('direct-epoch-seconds', '1779724800', 'Unix epoch seconds'),
    explicitTimestampRow('direct-epoch-milliseconds', '1779724800000', 'Unix epoch milliseconds'),
    explicitTimestampRow('direct-epoch-microseconds', '1779724800000000', 'Unix epoch microseconds'),
    explicitTimestampRow('direct-epoch-nanoseconds', '1779724800000000000', 'Unix epoch nanoseconds'),
    explicitTimestampRow('direct-epoch-zero', '0', 'Unix epoch zero', 'train'),
    explicitTimestampRow('padded-epoch-zero-train', '0000000000', 'Padded Unix epoch zero', 'train'),
    explicitTimestampRow('discord-epoch-zero-train', '<t:0:F>', 'Discord epoch zero', 'train'),
    unsupportedEpochRow('negative-epoch-unsupported', '-1', 'holdout'),
    unsupportedEpochRow('negative-epoch-repeat-train', '-1', 'train'),
    unsupportedEpochRow('negative-hour-shaped-unsupported-train', '-12', 'train'),
    unsupportedEpochRow('negative-compact-clock-shaped-unsupported-validation', '-430', 'validation'),
    unsupportedEpochRow('negative-large-epoch-unsupported-train', '-1779724800', 'train'),
  ];
}

export function discordTimestampReferenceRows(): TemporalIrTrainingRow[] {
  const anchor = '<t:1785643200:t>';
  const end = '<t:1785646800:F>';
  const alternateAnchor = '<t:1785733200:F>';
  return [
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-train',
      `${anchor} 1 hour later`,
      anchor,
      { hours: 1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-minutes-earlier-train',
      `${alternateAnchor} 30 minutes earlier`,
      alternateAnchor,
      { minutes: -30 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-day-earlier-train',
      `${anchor} 1 day earlier`,
      anchor,
      { days: -1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-day-earlier-typo-ebefore-train',
      `${anchor} 1 day ebefore`,
      anchor,
      { days: -1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-prefix-hours-before-typo-befoer-train',
      `2 hours befoer ${alternateAnchor}`,
      alternateAnchor,
      { hours: -2 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-minutes-before-typo-befor-validation',
      `${alternateAnchor} 45 minutes befor`,
      alternateAnchor,
      { minutes: -45 },
      'validation',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-days-earlier-typo-eariler-holdout',
      `${anchor} 2 days eariler`,
      anchor,
      { days: -2 },
      'holdout',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-prefix-hours-after-typo-afetr-train',
      `3 hours afetr ${anchor}`,
      anchor,
      { hours: 3 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-suffix-minutes-later-typo-ltaer-validation',
      `${anchor} 20 minutes ltaer`,
      anchor,
      { minutes: 20 },
      'validation',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-prefix-hours-before-train',
      `2 hours before ${alternateAnchor}`,
      alternateAnchor,
      { hours: -2 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-prefix-days-after-train',
      `two days after ${anchor}`,
      anchor,
      { days: 2 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-infix-hours-earlier-train',
      `two hours earlier than ${alternateAnchor}`,
      alternateAnchor,
      { hours: -2 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-fall-back-hour-train',
      '<t:1793511000:t> one hour later',
      '<t:1793511000:t>',
      { hours: 1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-spring-forward-day-train',
      '<t:1772951400:t> one day later',
      '<t:1772951400:t>',
      { days: 1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-weeks-train',
      `${anchor} three weeks later`,
      anchor,
      { weeks: 3 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-month-train',
      `${alternateAnchor} one month later`,
      alternateAnchor,
      { months: 1 },
      'train',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-prefix-validation',
      `1 hour after ${anchor}`,
      anchor,
      { hours: 1 },
      'validation',
    ),
    discordTimestampShiftRow(
      'discord-reference-shift-infix-holdout',
      `one hour earlier than ${anchor}`,
      anchor,
      { hours: -1 },
      'holdout',
    ),
    discordTimestampShiftRow(
      'discord-reference-fuzzy-shift-train',
      `${anchor} roughly an hour later`,
      anchor,
      { hours: 1 },
      'train',
    ),
    ...discordTimestampShiftPresentationReinforcementRows(),
    ...discordTimestampInfixShiftReinforcementRows(),
    ...discordTimestampShiftClockCompositionRows(),
    ...discordTimestampClockCompositionRows(),
    ...discordTimestampShiftClockAmbiguityReinforcementRows(),
    ...discordTimestampShiftClockPrefixAmbiguityRows(),
    ...discordTimestampClockAmbiguityRows(),
    ...discordTimestampShiftClockLanguageVariationRows(),
    row({
      id: 'discord-reference-copied-prose-train',
      text: `The event starts at ${anchor}; bring a friend and use the north entrance.`,
      split: 'train',
      tags: ['discord-reference', 'copied-prose', 'presentation'],
      output: planner('plans', 'The affirmative copied announcement presents one timestamp without transforming it.', [
        plan('Event timestamp', [
          step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        ]),
      ]),
    }),
    row({
      id: 'discord-reference-transformed-range-end-train',
      text: `${anchor} to ${alternateAnchor}, extend the end by two hours`,
      split: 'train',
      tags: ['discord-reference', 'time-range', 'offset'],
      output: planner('plans', 'Resolve both explicit endpoints and shift only the requested end endpoint.', [
        rangePlan('Extended Discord timestamp range', [
          step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
          step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
          step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ hours: 2 }), precision: 'datetime' }),
        ], 0, 2),
      ]),
    }),
    row({
      id: 'discord-reference-transformed-range-start-train',
      text: `${anchor} to ${alternateAnchor}, move the start 30 minutes earlier`,
      split: 'train',
      tags: ['discord-reference', 'time-range', 'offset'],
      output: planner('plans', 'Resolve both explicit endpoints and shift only the requested start endpoint.', [
        rangePlan('Adjusted Discord timestamp range', [
          step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
          step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
          step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ minutes: -30 }), precision: 'datetime' }),
        ], 2, 1),
      ]),
    }),
    row({
      id: 'discord-reference-transformed-range-validation',
      text: `${anchor} to ${end}, but move the end one hour later`,
      split: 'validation',
      tags: ['discord-reference', 'time-range', 'offset'],
      output: planner('plans', 'Resolve both explicit endpoints and shift only the requested end endpoint.', [
        rangePlan('Shifted Discord timestamp range', [
          step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
          step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
          step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ hours: 1 }), precision: 'datetime' }),
        ], 0, 2),
      ]),
    }),
    ...discordTimestampTransformedRangeReinforcementRows(anchor, end, alternateAnchor),
    row({
      id: 'discord-reference-comparison-unsupported-train',
      text: `Compare ${anchor} with ${end}`,
      split: 'train',
      tags: ['discord-reference', 'comparison', 'unsupported'],
      output: planner('no_plan', 'Timestamp comparison is outside the current instant and time-range result contract.', []),
    }),
    row({
      id: 'discord-reference-timezone-presentation-unsupported-train',
      text: `Show ${anchor} in Pacific time`,
      split: 'train',
      tags: ['discord-reference', 'timezone-presentation', 'unsupported'],
      output: planner('no_plan', 'Discord timestamps render in each viewer local timezone and the current result contract has no timezone-only preview.', []),
    }),
    row({
      id: 'discord-reference-unrelated-multiple-clarification-train',
      text: `${anchor} and ${end}`,
      split: 'train',
      tags: ['discord-reference', 'multiple-reference', 'clarification'],
      output: planner('clarification', 'Two timestamp references are present without a stated relationship.', [], 'How should these two timestamps be related?'),
    }),
  ];
}

function discordTimestampTransformedRangeReinforcementRows(
  anchor: string,
  end: string,
  alternateAnchor: string,
): TemporalIrTrainingRow[] {
  const variants = [
    {
      text: `from ${anchor} until one hour after ${anchor}`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ hours: 1 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
    {
      text: `starting at ${anchor} and ending two hours later`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ hours: 2 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 1,
    },
    {
      text: `${anchor} through 30 minutes before ${end}`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ minutes: -30 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
    {
      text: `15 minutes before ${anchor} until ${end}`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ minutes: -15 }), precision: 'datetime' }),
      ],
      startStep: 2,
      endStep: 1,
    },
    {
      text: `${anchor} to ${alternateAnchor}, add three hours to the end`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ hours: 3 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
    {
      text: `${anchor} to ${alternateAnchor}, shift the start back two hours`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ hours: -2 }), precision: 'datetime' }),
      ],
      startStep: 2,
      endStep: 1,
    },
    {
      text: `${anchor} to ${alternateAnchor}, but move the end two hours later`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ hours: 2 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
    {
      text: `${alternateAnchor} to ${end}, but pull the end 45 minutes earlier`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ minutes: -45 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
    {
      text: `${anchor} to ${end}, but push the start one hour later`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta({ hours: 1 }), precision: 'datetime' }),
      ],
      startStep: 2,
      endStep: 1,
    },
    {
      text: `${alternateAnchor} through ${end}, with the ending point moved 30 minutes later`,
      steps: [
        step({ operation: 'resolve_calendar_query', query: alternateAnchor, precision: 'datetime' }),
        step({ operation: 'resolve_calendar_query', query: end, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 1, delta: delta({ minutes: 30 }), precision: 'datetime' }),
      ],
      startStep: 0,
      endStep: 2,
    },
  ];

  return variants.flatMap((variant, variantIndex) =>
    Array.from({ length: 4 }, (_, repetition) => row({
      id: `discord-reference-transformed-range-reinforcement-${variantIndex + 1}-${repetition + 1}`,
      text: variant.text,
      split: 'train',
      tags: ['discord-reference', 'time-range', 'offset', 'reinforcement'],
      output: planner('plans', 'Resolve the exact Discord timestamp endpoints and shift only the requested endpoint.', [
        rangePlan('Transformed Discord timestamp range', variant.steps, variant.startStep, variant.endStep),
      ]),
    })),
  );
}

function discordTimestampShiftRow(
  id: string,
  text: string,
  anchor: string,
  shift: Partial<TemporalPlanStep['delta']>,
  split: Split,
): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['discord-reference', 'offset', 'explicit-epoch'],
    output: planner('plans', 'Resolve the exact Discord timestamp reference, then apply the requested duration shift.', [
      plan('Shifted Discord timestamp', [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'datetime' }),
        step({ operation: 'shift_datetime', baseStep: 0, delta: delta(shift), precision: 'datetime' }),
      ], 1, 0.9, presentationFormatForShift(anchor, shift)),
    ]),
  });
}

function discordTimestampShiftPresentationReinforcementRows(): TemporalIrTrainingRow[] {
  const specs: ReadonlyArray<{
    id: string;
    text: string;
    anchor: string;
    shift: Partial<TemporalPlanStep['delta']>;
  }> = [
    { id: 'time-suffix-hours', text: '<t:1785643200:t> two hours later', anchor: '<t:1785643200:t>', shift: { hours: 2 } },
    { id: 'time-prefix-minutes', text: '45 minutes after <t:1785643200:t>', anchor: '<t:1785643200:t>', shift: { minutes: 45 } },
    { id: 'time-infix-before', text: 'an hour before <t:1793511000:t>', anchor: '<t:1793511000:t>', shift: { hours: -1 } },
    { id: 'time-typo-after', text: '3 hours afetr <t:1785733200:t>', anchor: '<t:1785733200:t>', shift: { hours: 3 } },
    { id: 'time-fallback-minutes', text: '<t:1793511000:t> 30 minutes later', anchor: '<t:1793511000:t>', shift: { minutes: 30 } },
    { id: 'long-datetime-subday', text: '<t:1785733200:F> 90 minutes later', anchor: '<t:1785733200:F>', shift: { minutes: 90 } },
    { id: 'date-subday-needs-clock', text: '<t:1772951400:D> one hour later', anchor: '<t:1772951400:D>', shift: { hours: 1 } },
    { id: 'time-calendar-day', text: '<t:1785643200:t> one day later', anchor: '<t:1785643200:t>', shift: { days: 1 } },
    { id: 'time-calendar-week', text: 'one week before <t:1785643200:t>', anchor: '<t:1785643200:t>', shift: { weeks: -1 } },
    { id: 'time-calendar-two-days', text: '<t:1793511000:t> two days earlier', anchor: '<t:1793511000:t>', shift: { days: -2 } },
    { id: 'time-calendar-month', text: 'one month after <t:1785643200:t>', anchor: '<t:1785643200:t>', shift: { months: 1 } },
    { id: 'time-calendar-week-typo', text: '<t:1785733200:t> one week ltaer', anchor: '<t:1785733200:t>', shift: { weeks: 1 } },
    { id: 'long-datetime-calendar-day', text: '<t:1785733200:F> one day later', anchor: '<t:1785733200:F>', shift: { days: 1 } },
    { id: 'date-calendar-day', text: '<t:1772951400:D> one day earlier', anchor: '<t:1772951400:D>', shift: { days: -1 } },
    { id: 'spring-time-calendar-two-days', text: '<t:1772955000:t> two days later', anchor: '<t:1772955000:t>', shift: { days: 2 } },
    { id: 'spring-time-calendar-week-prefix', text: 'one week after <t:1772947800:t>', anchor: '<t:1772947800:t>', shift: { weeks: 1 } },
    { id: 'spring-time-calendar-day-before', text: 'the day before <t:1772958600:t>', anchor: '<t:1772958600:t>', shift: { days: -1 } },
    { id: 'fall-time-calendar-day', text: '<t:1793511000:t> one day later', anchor: '<t:1793511000:t>', shift: { days: 1 } },
    { id: 'fall-time-calendar-two-days-prefix', text: 'two days before <t:1793514600:t>', anchor: '<t:1793514600:t>', shift: { days: -2 } },
    { id: 'fall-time-calendar-week', text: '<t:1793518200:t> one week later', anchor: '<t:1793518200:t>', shift: { weeks: 1 } },
  ];

  const validationSpecIds = new Set([
    'time-calendar-two-days',
    'time-calendar-week-typo',
    'date-calendar-day',
    'spring-time-calendar-day-before',
    'fall-time-calendar-two-days-prefix',
  ]);

  return specs.flatMap((spec, specIndex) => Array.from({ length: specIndex < 5 ? 3 : specIndex < 7 ? 2 : 3 }, (_, repetition) =>
    discordTimestampShiftRow(
      `discord-reference-shift-presentation-${spec.id}-${repetition + 1}`,
      spec.text,
      spec.anchor,
      spec.shift,
      validationSpecIds.has(spec.id) ? 'validation' : 'train',
    )));
}

function discordTimestampInfixShiftReinforcementRows(): TemporalIrTrainingRow[] {
  const specs = [
    { id: 'hour-earlier-alternate', text: 'an hour earlier than <t:1793511000:t>', anchor: '<t:1793511000:t>', shift: { hours: -1 } },
    { id: 'three-hours-earlier-long', text: 'three hours earlier than <t:1785733200:F>', anchor: '<t:1785733200:F>', shift: { hours: -3 } },
    { id: 'two-hours-later-time', text: 'two hours later than <t:1785643200:t>', anchor: '<t:1785643200:t>', shift: { hours: 2 } },
    { id: 'half-hour-earlier-long', text: '30 minutes earlier than <t:1785733200:F>', anchor: '<t:1785733200:F>', shift: { minutes: -30 } },
    { id: 'forty-five-later-time', text: '45 minutes later than <t:1793511000:t>', anchor: '<t:1793511000:t>', shift: { minutes: 45 } },
    { id: 'two-hours-before-spring', text: 'two hours before <t:1772955000:t>', anchor: '<t:1772955000:t>', shift: { hours: -2 } },
  ];

  return specs.flatMap((spec, specIndex) => Array.from({ length: 3 }, (_, repetition) =>
    discordTimestampShiftRow(
      `discord-reference-shift-infix-reinforcement-${spec.id}-${repetition + 1}`,
      spec.text,
      spec.anchor,
      spec.shift,
      specIndex === specs.length - 1 ? 'validation' : 'train',
    )));
}

function unsupportedEpochRow(id: string, text: string, split: Split): TemporalIrTrainingRow {
  return row({
    id,
    text,
    split,
    tags: ['explicit-epoch', 'unsupported', 'negative'],
    output: planner('no_plan', 'Negative Unix epochs are outside supported product behavior.', []),
  });
}

export function explicitTimestampRow(id: string, text: string, label: string, split?: Split): TemporalIrTrainingRow {
  return row({
    id,
    text,
    ...(split === undefined ? {} : { split }),
    tags: ['explicit-epoch'],
    output: planner('plans', 'Resolve the explicit timestamp with deterministic epoch parsing.', [plan(label, [step({ operation: 'resolve_calendar_query', query: text, precision: 'datetime' })])]),
  });
}
