export type RelativeOffsetUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months' | 'years';
export type RelativeOffsetDirection = 'ago' | 'from_now' | 'in';

export type RelativeOffsetSpec = {
  amount: number;
  unit: RelativeOffsetUnit;
  direction: RelativeOffsetDirection;
};

export const relativeOffsetUnits: RelativeOffsetUnit[] = ['minutes', 'hours', 'days', 'weeks', 'months', 'years'];

export function relativeOffsetText(spec: RelativeOffsetSpec): string {
  const unitText = pluralUnit(spec.amount, spec.unit);
  if (spec.direction === 'ago') {
    return `${spec.amount} ${unitText} ago`;
  }
  if (spec.direction === 'in') {
    return `in ${spec.amount} ${unitText}`;
  }
  return `${spec.amount} ${unitText} from now`;
}

function pluralUnit(amount: number, unit: RelativeOffsetUnit): string {
  return amount === 1 ? unit.slice(0, -1) : unit;
}
