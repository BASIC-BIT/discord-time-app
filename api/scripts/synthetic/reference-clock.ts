import type { PlanPresentationFormat, TemporalPlanStep, TemporalPlan } from '../../src/temporal/plan-ir';
import { plan, step, delta, row, planner, type TemporalIrTrainingRow, type Split } from './row';

function discordTimestampSourceFormat(anchor: string): PlanPresentationFormat {
  const format = /:([dDtTfFR])>$/u.exec(anchor)?.[1];
  return (format ?? 'f') as PlanPresentationFormat;
}

export function presentationFormatForShift(
  anchor: string,
  shift: Partial<TemporalPlanStep['delta']>,
): PlanPresentationFormat {
  const source = discordTimestampSourceFormat(anchor);
  const changesCalendarDate = [shift.years, shift.months, shift.weeks, shift.days]
    .some((value) => value !== undefined && value !== null && value !== 0);
  if (changesCalendarDate) {
    return source === 'd' || source === 'D' || source === 'f' || source === 'F' ? source : 'f';
  }
  return source === 'd' || source === 'D' ? 'f' : source;
}

function presentationFormatForClockComposition(anchor: string): PlanPresentationFormat {
  return discordTimestampSourceFormat(anchor) === 'F' ? 'F' : 'f';
}

function clockClarificationOptions(clockText: string): TemporalPlanStep['options'] {
  return (['am', 'pm'] as const).map((meridiem) => ({
    label: `${clockText} ${meridiem.toUpperCase()}`,
    text: `${clockText} ${meridiem}`,
  }));
}

function shiftedDiscordClockClarificationPlan(
  anchor: string,
  shift: Partial<TemporalPlanStep['delta']>,
  clockText: string,
): TemporalPlan {
  return plan(
    `Shifted date at ${clockText}`,
    [
      step({ operation: 'resolve_calendar_query', query: anchor, precision: 'date' }),
      step({ operation: 'resolve_clock_time', options: clockClarificationOptions(clockText) }),
      step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta(shift), precision: 'datetime' }),
    ],
    2,
    0.85,
    'f',
  );
}

function discordClockClarificationPlan(anchor: string, clockText: string): TemporalPlan {
  return plan(
    `Timestamp date at ${clockText}`,
    [
      step({ operation: 'resolve_calendar_query', query: anchor, precision: 'date' }),
      step({ operation: 'resolve_clock_time', options: clockClarificationOptions(clockText) }),
      step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
    ],
    2,
    0.85,
    'f',
  );
}

function typoRelativeDayShift(text: string): Partial<TemporalPlanStep['delta']> {
  const magnitudeMatch = /\b(\d+|a|one|two|three)\s+days?\b/iu.exec(text);
  if (magnitudeMatch === null) {
    throw new Error(`Unsupported relative-day magnitude in training row: ${text}`);
  }
  const magnitudeToken = magnitudeMatch[1]!.toLowerCase();
  const magnitude = magnitudeToken === 'a' || magnitudeToken === 'one'
    ? 1
    : magnitudeToken === 'two'
      ? 2
      : magnitudeToken === 'three'
        ? 3
        : Number(magnitudeToken);
  const direction = /\b(?:later|ltaer|afetr|latre|laetr|ater)\b/iu.test(text)
    ? 1
    : /\b(?:earlier|before|ebefore|befoer|eariler|befor|ealier)\b/iu.test(text)
      ? -1
      : undefined;
  if (direction === undefined) {
    throw new Error(`Unsupported relative-day direction in training row: ${text}`);
  }
  return { days: direction * magnitude };
}

export function discordTimestampShiftClockCompositionRows(): TemporalIrTrainingRow[] {
  const anchor = '<t:1785643200:t>';
  const shifts = [
    { id: 'day-earlier', text: '1 day earlier', delta: { days: -1 }, split: 'train' },
    { id: 'day-ebefore', text: '1 day ebefore', delta: { days: -1 }, split: 'train' },
    { id: 'two-days-eariler', text: '2 days eariler', delta: { days: -2 }, split: 'validation' },
    { id: 'day-later', text: '1 day later', delta: { days: 1 }, split: 'train' },
    { id: 'week-before', text: 'one week before', delta: { weeks: -1 }, split: 'holdout' },
  ] as const;
  const explicitClocks = [
    { id: 'two-pm', text: '2 pm' },
    { id: 'seven-thirty-am', text: '7:30 am' },
    { id: 'noon', text: 'noon' },
    { id: 'twenty-one-fifteen', text: '21:15' },
    { id: 'midnight', text: 'midnight' },
  ] as const;
  const ambiguousClocks = [
    { id: 'two', text: '2', question: 'Did you mean 2 AM or 2 PM?' },
    { id: 'seven-thirty', text: '7:30', question: 'Did you mean 7:30 AM or 7:30 PM?' },
    { id: 'nine', text: '9', question: 'Did you mean 9 AM or 9 PM?' },
  ] as const;

  const explicitRows = shifts.flatMap((shift) => explicitClocks.map((clock, clockIndex) => row({
    id: `discord-reference-shift-clock-${shift.id}-${clock.id}`,
    text: `${anchor} ${shift.text} at ${clock.text}`,
    split: clockIndex === explicitClocks.length - 1
      ? (shift.split === 'train' ? 'validation' : shift.split)
      : shift.split,
    tags: [
      'discord-reference',
      'offset',
      'clock-composition',
      'explicit-clock',
      ...(shift.text.includes('ebe') || shift.text.includes('eariler') ? ['relative-typo'] : []),
      ...(shift.split === 'train' ? [] : ['compositional-generalization']),
    ],
    output: planner(
      'plans',
      'Resolve the Discord timestamp as a date anchor, apply the requested calendar shift, and set the explicit clock on the shifted date.',
      [plan('Shifted Discord timestamp with requested clock', [
        step({ operation: 'resolve_calendar_query', query: anchor, precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: clock.text }),
        step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta(shift.delta), precision: 'datetime' }),
      ], 2, 0.9, 'f')],
    ),
  })));

  const ambiguousRows = shifts.flatMap((shift) => ambiguousClocks.map((clock, clockIndex) => row({
    id: `discord-reference-shift-clock-ambiguity-${shift.id}-${clock.id}`,
    text: `${anchor} ${shift.text} at ${clock.text}`,
    split: shift.id === 'day-ebefore' && clock.id === 'two'
      ? 'holdout'
      : clockIndex === ambiguousClocks.length - 1
        ? 'validation'
        : shift.split,
    tags: [
      'discord-reference',
      'offset',
      'clock-composition',
      'bare-clock',
      'ambiguity',
      ...(shift.text.includes('ebe') || shift.text.includes('eariler') ? ['relative-typo'] : []),
      ...(shift.split === 'train' ? [] : ['compositional-generalization']),
    ],
    output: planner(
      'clarification',
      'The timestamp and relative shift identify a date, but the requested 1-12 clock does not specify AM or PM.',
      [shiftedDiscordClockClarificationPlan(anchor, shift.delta, clock.text)],
      clock.question,
    ),
  })));

  return [...explicitRows, ...ambiguousRows];
}

const clockAnchors = [
  { id: 'summer-short-time', text: '<t:1785643200:t>' },
  { id: 'summer-long-date-time', text: '<t:1785733200:F>' },
  { id: 'spring-forward-date', text: '<t:1772951400:D>' },
  { id: 'fall-back-relative', text: '<t:1793511000:R>' },
] as const;

const clockTemplates: ReadonlyArray<{
  id: string;
  split: Split;
  render: (anchor: string, clock: string) => string;
  explicitOnly?: boolean;
}> = [
  { id: 'day-at', split: 'train', render: (anchor, clock) => `${anchor} day at ${clock}` },
  { id: 'that-day-at', split: 'train', render: (anchor, clock) => `${anchor} that day at ${clock}` },
  { id: 'set-to', split: 'train', render: (anchor, clock) => `set ${anchor} to ${clock}` },
  { id: 'change-time-to', split: 'train', explicitOnly: true, render: (anchor, clock) => `change the time of ${anchor} to ${clock}` },
  { id: 'but-at-that-day', split: 'train', explicitOnly: true, render: (anchor, clock) => `${anchor}, but at ${clock} that day` },
  { id: 'use-date-from', split: 'train', explicitOnly: true, render: (anchor, clock) => `use the date from ${anchor} at ${clock}` },
  { id: 'clock-first-keep-day', split: 'train', render: (anchor, clock) => `${clock}, keeping the same calendar day as ${anchor}` },
  { id: 'same-day-use-clock', split: 'train', render: (anchor, clock) => `on the same day as ${anchor}, use ${clock}` },
  { id: 'same-day-prefix', split: 'validation', explicitOnly: true, render: (anchor, clock) => `${clock} on the same day as ${anchor}` },
  { id: 'same-date-prefix', split: 'validation', render: (anchor, clock) => `same date as ${anchor}, at ${clock}` },
  { id: 'keep-date', split: 'holdout', render: (anchor, clock) => `keep ${anchor}'s date and use ${clock}` },
  { id: 'without-changing-day', split: 'holdout', explicitOnly: true, render: (anchor, clock) => `move ${anchor} to ${clock} without changing the day` },
];

export function discordTimestampClockCompositionRows(): TemporalIrTrainingRow[] {
  const clocks = [
    { id: 'twelve-pm', text: '12 pm' },
    { id: 'noon', text: 'noon' },
    { id: 'evening', text: '6:30pm' },
    { id: 'twenty-four-hour', text: '21:15' },
    { id: 'midnight', text: 'midnight' },
  ] as const;
  return clockTemplates.flatMap((template) => clockAnchors.flatMap((anchor) => clocks.map((clock) => row({
    id: `discord-reference-clock-${template.id}-${anchor.id}-${clock.id}`,
    text: template.render(anchor.text, clock.text),
    split: template.split,
    tags: [
      'discord-reference',
      'clock-composition',
      'explicit-epoch',
      'explicit-clock',
      ...(template.split === 'train' ? [] : ['compositional-generalization']),
    ],
    output: planner(
      'plans',
      'Use the Discord timestamp as the date anchor in the selected timezone, then replace its clock without changing that local calendar date.',
      [plan('Discord timestamp date with requested clock', [
        step({ operation: 'resolve_calendar_query', query: anchor.text, precision: 'date' }),
        step({ operation: 'resolve_clock_time', text: clock.text }),
        step({ operation: 'combine_date_time', baseStep: 0, timeStep: 1, precision: 'datetime' }),
      ], 2, 0.9, presentationFormatForClockComposition(anchor.text))],
    ),
  }))));
}

export function discordTimestampShiftClockAmbiguityReinforcementRows(): TemporalIrTrainingRow[] {
  const variants = [
    '<t:1785733200:F> one day ebefore at 2',
    '<t:1785643200:t> a day ebefore at 3',
    '<t:1785643200:t> 1 day ebefore at 4',
    '<t:1785733200:F> 1 day befoer at 2',
    '<t:1785643200:t> one day eariler at 5',
    '<t:1785733200:F> 2 days eariler at 7',
    '<t:1785643200:t> a day earlier at 8:30',
    '<t:1785733200:F> one day earlier at 10',
    '<t:1772951400:D> one day ebefore at 11',
    '<t:1793511000:R> one day befor at 6:15',
    '<t:1785733200:F> one day ltaer at 4',
    '<t:1772951400:D> a day afetr at 6',
    '<t:1793511000:R> one day ltaer at 9:30',
    '<t:1785733200:F> two days afetr at 11',
    '<t:1785643200:t> 1 day ltaer at 3',
    '<t:1785733200:F> one day afetr at 4:30',
    '<t:1772951400:D> two days ebefore at 6',
    '<t:1793511000:R> a day befoer at 9',
    '<t:1785733200:F> 3 days eariler at 1:15',
    '<t:1772951400:D> two days befor at 8',
    '<t:1793511000:R> 3 days ealier at 10:30',
    '<t:1785733200:F> two days ltaer at 5',
    '<t:1772951400:D> 3 days afetr at 7:15',
    '<t:1793511000:R> a day latre at 11',
    '<t:1785733200:F> two days laetr at 6:30',
    '<t:1772951400:D> 3 days ater at 9',
  ] as const;
  return variants.flatMap((text, index) => Array.from({ length: 2 }, (_, repetition) => {
    const clock = /\bat\s+(\d{1,2}(?::\d{2})?)\s*$/iu.exec(text)?.[1] ?? '2';
    return row({
      id: `discord-reference-shift-clock-ambiguity-reinforcement-${index + 1}-${repetition + 1}`,
      text,
      split: index < 14 || index >= 16 ? 'train' : 'validation',
      tags: [
        'discord-reference',
        'offset',
        'clock-composition',
        'bare-clock',
        'ambiguity',
        'relative-typo',
        'reinforcement',
        ...(index >= 16 ? ['critical-boundary', 'eval-sibling'] : []),
      ],
      output: planner(
        'clarification',
        'The timestamp and relative shift identify a date, but the requested 1-12 clock does not specify AM or PM.',
        [shiftedDiscordClockClarificationPlan(
          /<t:\d+:[dDtTfFR]>/u.exec(text)?.[0] ?? '<t:1785643200:t>',
          typoRelativeDayShift(text),
          clock,
        )],
        `Did you mean ${clock} AM or ${clock} PM?`,
      ),
    });
  }));
}

export function discordTimestampShiftClockPrefixAmbiguityRows(): TemporalIrTrainingRow[] {
  const anchors = [
    { id: 'summer-short-time', text: '<t:1785643200:t>' },
    { id: 'summer-long-date-time', text: '<t:1785733200:F>' },
    { id: 'spring-forward-date', text: '<t:1772951400:D>' },
    { id: 'fall-back-relative', text: '<t:1793511000:R>' },
  ] as const;
  const clocks = ['2', '4:30', '9'] as const;
  const templates = [
    { id: 'previous-day', delta: { days: -1 }, render: (anchor: string, clock: string) => `at ${clock}, use the previous day from ${anchor}` },
    { id: 'day-before', delta: { days: -1 }, render: (anchor: string, clock: string) => `${clock} on the date one day before ${anchor}` },
    { id: 'following-day', delta: { days: 1 }, render: (anchor: string, clock: string) => `make it ${clock} on the following day relative to ${anchor}` },
  ] as const;

  return templates.flatMap((template) => anchors.flatMap((anchor) => clocks.map((clock) => row({
    id: `discord-reference-shift-clock-prefix-ambiguity-${template.id}-${anchor.id}-${clock.replace(':', '-')}`,
    text: template.render(anchor.text, clock),
    split: 'train',
    tags: ['discord-reference', 'offset', 'clock-composition', 'bare-clock', 'ambiguity', 'clock-prefix', 'reinforcement'],
    output: planner(
      'clarification',
      'The timestamp and relative shift identify a date, but the requested 1-12 clock does not specify AM or PM.',
      [shiftedDiscordClockClarificationPlan(anchor.text, template.delta, clock)],
      `Did you mean ${clock} AM or ${clock} PM?`,
    ),
  }))));
}

export function discordTimestampClockAmbiguityRows(): TemporalIrTrainingRow[] {
  const clocks = [
    { id: 'twelve', text: '12', question: 'Did you mean 12 AM or 12 PM?' },
    { id: 'nine', text: '9', question: 'Did you mean 9 AM or 9 PM?' },
    { id: 'seven-thirty', text: '7:30', question: 'Did you mean 7:30 AM or 7:30 PM?' },
  ] as const;
  const templates = clockTemplates.filter((template) => !template.explicitOnly);
  return templates.flatMap((template) => clockAnchors.flatMap((anchor) => clocks.map((clock) => row({
    id: `discord-reference-clock-ambiguity-${template.id}-${anchor.id}-${clock.id}`,
    text: template.render(anchor.text, clock.text),
    split: template.split,
    tags: [
      'discord-reference',
      'clock-composition',
      'bare-clock',
      'ambiguity',
      ...(template.split === 'train' ? [] : ['compositional-generalization']),
    ],
    output: planner(
      'clarification',
      'The timestamp supplies a date anchor, but the requested 1-12 clock does not specify AM or PM.',
      [discordClockClarificationPlan(anchor.text, clock.text)],
      clock.question,
    ),
  }))));
}

export function discordTimestampShiftClockLanguageVariationRows(): TemporalIrTrainingRow[] {
  const variants: ReadonlyArray<{
    id: string;
    text: string;
    anchor: string;
    clock: string;
    shift: Partial<TemporalPlanStep['delta']>;
    split: Split;
    explicit?: boolean;
  }> = [
    { id: 'clock-prefix-before', text: 'at 2, use the day before <t:1785643200:t>', anchor: '<t:1785643200:t>', clock: '2', shift: { days: -1 }, split: 'train' },
    { id: 'clock-prefix-after', text: 'at 4:30 use the day after <t:1785733200:F>', anchor: '<t:1785733200:F>', clock: '4:30', shift: { days: 1 }, split: 'train' },
    { id: 'previous-day-infix', text: 'make <t:1785643200:t> 3 o’clock on the previous day', anchor: '<t:1785643200:t>', clock: '3', shift: { days: -1 }, split: 'train' },
    { id: 'following-day-infix', text: 'make <t:1785733200:F> 8 on the following day', anchor: '<t:1785733200:F>', clock: '8', shift: { days: 1 }, split: 'train' },
    { id: 'two-days-before-prefix', text: 'at 7 on the date two days before <t:1772951400:D>', anchor: '<t:1772951400:D>', clock: '7', shift: { days: -2 }, split: 'train' },
    { id: 'typo-prefix-before', text: 'at 5 use a day ebefore <t:1793511000:R>', anchor: '<t:1793511000:R>', clock: '5', shift: { days: -1 }, split: 'train' },
    { id: 'typo-infix-after', text: 'make <t:1785643200:t> 9:30 one day afetr', anchor: '<t:1785643200:t>', clock: '9:30', shift: { days: 1 }, split: 'train' },
    { id: 'explicit-prefix-before', text: 'at 2 pm, use the day before <t:1785643200:t>', anchor: '<t:1785643200:t>', clock: '2 pm', shift: { days: -1 }, split: 'train', explicit: true },
    { id: 'explicit-infix-after', text: 'make <t:1785733200:F> 7:30 am on the following day', anchor: '<t:1785733200:F>', clock: '7:30 am', shift: { days: 1 }, split: 'train', explicit: true },
    { id: 'validation-prefix', text: '2 o’clock, on the day preceding <t:1772951400:D>', anchor: '<t:1772951400:D>', clock: '2', shift: { days: -1 }, split: 'validation' },
    { id: 'validation-suffix', text: '<t:1793511000:R>, but use 6:15 on the next day', anchor: '<t:1793511000:R>', clock: '6:15', shift: { days: 1 }, split: 'validation' },
    { id: 'validation-explicit-prefix', text: 'noon on the day before <t:1785643200:t>', anchor: '<t:1785643200:t>', clock: 'noon', shift: { days: -1 }, split: 'validation', explicit: true },
    { id: 'holdout-prefix', text: 'use 11 on the prior day relative to <t:1785733200:F>', anchor: '<t:1785733200:F>', clock: '11', shift: { days: -1 }, split: 'holdout' },
    { id: 'holdout-infix', text: 'take <t:1772951400:D>, go forward one day, and make it 6', anchor: '<t:1772951400:D>', clock: '6', shift: { days: 1 }, split: 'holdout' },
    { id: 'holdout-explicit', text: 'the previous day from <t:1793511000:R> at midnight', anchor: '<t:1793511000:R>', clock: 'midnight', shift: { days: -1 }, split: 'holdout', explicit: true },
    { id: 'prefix-after-five', text: 'at 5 use the following day after <t:1785643200:t>', anchor: '<t:1785643200:t>', clock: '5', shift: { days: 1 }, split: 'train' },
    { id: 'prefix-after-nine-thirty', text: '9:30 on the next day relative to <t:1785733200:F>', anchor: '<t:1785733200:F>', clock: '9:30', shift: { days: 1 }, split: 'train' },
    { id: 'prefix-before-six', text: "6 o'clock on the day before <t:1772951400:D>", anchor: '<t:1772951400:D>', clock: '6', shift: { days: -1 }, split: 'train' },
    { id: 'prefix-preceding-ten', text: 'at 10, take the date preceding <t:1793511000:R>', anchor: '<t:1793511000:R>', clock: '10', shift: { days: -1 }, split: 'train' },
    { id: 'infix-following-seven', text: 'make <t:1772951400:D> 7 on the following day', anchor: '<t:1772951400:D>', clock: '7', shift: { days: 1 }, split: 'train' },
    { id: 'validation-prefix-after-one', text: 'at 1:30 use the day following <t:1793511000:R>', anchor: '<t:1793511000:R>', clock: '1:30', shift: { days: 1 }, split: 'validation' },
  ];

  return variants.map((variant) => row({
    id: `discord-reference-shift-clock-language-${variant.id}`,
    text: variant.text,
    split: variant.split,
    tags: ['discord-reference', 'offset', 'clock-composition', 'language-order-variation', ...(variant.explicit ? ['explicit-clock'] : ['bare-clock', 'ambiguity'])],
    output: variant.explicit
      ? planner('plans', 'Resolve the Discord timestamp, apply the requested calendar shift, and set the explicit clock on the shifted date.', [
        plan('Shifted Discord timestamp with requested clock', [
          step({ operation: 'resolve_calendar_query', query: variant.anchor, precision: 'date' }),
          step({ operation: 'resolve_clock_time', text: variant.clock }),
          step({ operation: 'shift_datetime', baseStep: 0, timeStep: 1, delta: delta(variant.shift), precision: 'datetime' }),
        ], 2, 0.9, 'f'),
      ])
      : planner('clarification', 'The timestamp and relative shift identify a date, but the requested 1-12 clock does not specify AM or PM.', [
        shiftedDiscordClockClarificationPlan(variant.anchor, variant.shift, variant.clock),
      ], `Did you mean ${variant.clock} AM or ${variant.clock} PM?`),
  }));
}
