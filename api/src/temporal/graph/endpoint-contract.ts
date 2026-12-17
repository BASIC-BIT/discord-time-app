import { parseTemporalPlanPlannerOutput, type TemporalPlanPlannerOutput } from '../plan-ir';
import type { TemporalPlanIrInstructionPreset } from '../types';

export const ENDPOINT_PLAN_INSTRUCTION_PRESETS: Record<TemporalPlanIrInstructionPreset, string> = {
  detailed: 'Translate the temporal user input into compact Temporal Plan-IR JSON. Return JSON only. For time ranges, set plan kind=time_range with startStep and endStep candidate steps; explicitly shift overnight end times. For explicit 24-hour clock text like 13:37, preserve that clock text exactly; do not append am or pm. For explicit timezone text, emit resolve_timezone and reference it with timeZoneStep. Use fixed offsets only for explicit UTC/GMT offsets. Return clarification for ambiguous timezone abbreviations. For Discord timestamps or bare 10/13/16/19 digit epoch-like numbers, pass the timestamp text to resolve_calendar_query. For instant plans, set format to d, D, t, T, f, F, or R when surrounding intent makes a presentation style meaningful. For negative or unsupported-length bare epoch-like numbers, return no_plan. For up to five repeated day-after modifiers before tomorrow, resolve tomorrow and emit one shift_datetime days delta equal to the repetition count; for longer chains return no_plan.',
  minimal: 'Translate the temporal user input into compact Temporal Plan-IR JSON. Return JSON only.',
};

export function parsePredictedPlanIr(value: unknown): TemporalPlanPlannerOutput {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    try {
      return parseTemporalPlanPlannerOutput(JSON.parse(trimmed));
    } catch {
      return parseTemporalPlanPlannerOutput(JSON.parse(extractFirstJsonObject(trimmed)));
    }
  }
  return parseTemporalPlanPlannerOutput(value);
}

function extractFirstJsonObject(text: string): string {
  const start = text.indexOf('{');
  if (start < 0) {
    throw new Error('Prediction did not contain a JSON object.');
  }
  let depth = 0;
  let inString = false;
  let escaping = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (escaping) {
      escaping = false;
      continue;
    }
    if (char === '\\') {
      escaping = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) {
      continue;
    }
    if (char === '{') {
      depth += 1;
    } else if (char === '}' && --depth === 0) {
      return text.slice(start, index + 1);
    }
  }
  throw new Error('Prediction JSON object was not balanced.');
}
