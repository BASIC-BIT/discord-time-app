

export const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

export const weekdayTypoVariants: Record<typeof weekdays[number], readonly string[]> = {
  monday: ['mon', 'mnday', 'monn', 'mondayy'],
  tuesday: ['tu', 'tue', 'tues', 'tuee', 'tuseday'],
  wednesday: ['wed', 'weds', 'wedn', 'weddd', 'wensday'],
  thursday: ['thu', 'thur', 'thurs', 'thrs', 'thurr'],
  friday: ['fri', 'fr', 'frii', 'frday'],
  saturday: ['sat', 'satt', 'satdy', 'satrday'],
  sunday: ['sun', 'sund', 'sunnd', 'sundayy'],
};

export const tomorrowTypoVariants = ['tom', 'tmw', 'tmrw', 'tomrw', 'tomorow', 'tomorrrow', 'tommorrow', 'tomoroww'] as const;
export const nextTypoVariants = ['nxt', 'nextt', 'nexxt', 'neext'] as const;
export const afterTypoVariants = ['aftr', 'afterr', 'aftre'] as const;
export const ordinalTypoVariants = {
  first: ['frist', 'frst', 'firsst', 'firset'],
} as const;

const tokenJunkSuffixes = ['x', 'z', 'zz', 'sdf', 'rr', 'y'] as const;

const keyboardNeighbors: Record<string, readonly string[]> = {
  a: ['s', 'q', 'w'],
  c: ['x', 'v', 'd'],
  d: ['s', 'f', 'e'],
  e: ['w', 'r', 'd'],
  f: ['d', 'g', 'r'],
  h: ['g', 'j', 'u'],
  i: ['u', 'o', 'k'],
  l: ['k', 'o', 'p'],
  m: ['n', 'j', 'k'],
  n: ['b', 'm', 'h'],
  o: ['i', 'p', 'l'],
  r: ['e', 't', 'f'],
  s: ['a', 'd', 'w'],
  t: ['r', 'y', 'g'],
  u: ['y', 'i', 'j'],
  v: ['c', 'b', 'f'],
  w: ['q', 'e', 's'],
  x: ['z', 'c', 's'],
  y: ['t', 'u', 'h'],
};

export const monthTypoVariants: Array<{ name: string; variants: readonly string[] }> = [
  { name: 'January', variants: ['jan', 'janurary', 'januari', 'jnuary'] },
  { name: 'February', variants: ['feb', 'febuary', 'feburary', 'febrary'] },
  { name: 'March', variants: ['mar', 'mrach', 'marchh'] },
  { name: 'April', variants: ['apr', 'april', 'aprill', 'apirl'] },
  { name: 'May', variants: ['mayy', 'mya'] },
  { name: 'June', variants: ['jun', 'junee', 'jnu'] },
  { name: 'July', variants: ['jul', 'julyy', 'jly'] },
  { name: 'August', variants: ['aug', 'augst', 'auguest'] },
  { name: 'September', variants: ['sep', 'sept', 'septmber', 'septembar', 'setpember'] },
  { name: 'October', variants: ['oct', 'octber', 'octtober'] },
  { name: 'November', variants: ['nov', 'novemebr', 'novemeber'] },
  { name: 'December', variants: ['dec', 'decemeber', 'decmeber'] },
];

export function randomClock(rng: () => number): { text: string; label: string } {
  if (rng() < 0.35) {
    const hour = randomInt(0, 23, rng);
    const minute = pick([0, 15, 30, 37, 45], rng);
    const text = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    return { text, label: text };
  }
  const hour = randomInt(1, 12, rng);
  const minute = pick([0, 15, 30, 45], rng);
  const meridiem = pick(['am', 'pm'], rng);
  const text = minute === 0 ? `${hour}${meridiem}` : `${hour}:${String(minute).padStart(2, '0')}${meridiem}`;
  return { text, label: `${hourLabel(hour, minute)} ${meridiem.toUpperCase()}` };
}

export function hourLabel(hour: number, minute: number): string {
  return minute === 0 ? String(hour) : `${hour}:${String(minute).padStart(2, '0')}`;
}

export function bareClockSurface(hour: number, minute: number, rng: () => number): string {
  if (minute === 0) {
    return String(hour);
  }
  const minuteText = String(minute).padStart(2, '0');
  return rng() < 0.5 ? `${hour}${minuteText}` : `${hour}:${minuteText}`;
}

export function displayClockText(text: string): string {
  return text.replace(/([ap])m$/i, (_, meridiem: string) => ` ${meridiem.toUpperCase()}M`).replace('.', ':');
}

export function clockTags(text: string): string[] {
  const tags: string[] = [];
  if (/^\d{1,2}:\d{2}$/.test(text)) {
    tags.push('clock-24h');
  }
  if (text.includes('.')) {
    tags.push('clock-separator-variance');
  }
  return tags;
}

export function dirtySpacing(text: string, rng: () => number): string {
  if (rng() < 0.35) {
    return text;
  }
  return text.replace(/ /g, () => pick([' ', '  ', '   ', '\t'], rng));
}

export function randomCase(text: string, rng: () => number): string {
  const roll = rng();
  if (roll < 0.25) {
    return text;
  }
  if (roll < 0.45) {
    return text.toUpperCase();
  }
  if (roll < 0.65) {
    return text.toLowerCase();
  }
  return text.replace(/[a-z]/gi, (char) => (rng() < 0.5 ? char.toLowerCase() : char.toUpperCase()));
}

export function noisyToken(base: string, variants: readonly string[], rng: () => number): { text: string; tags: string[] } {
  const source = rng() < 0.55 ? pick(variants, rng) : base;
  const tags = source === base ? [] : ['lexical-typo'];
  const roll = rng();
  if (roll < 0.18) {
    return { text: repeatLetterTypo(source, rng), tags: [...tags, 'repeated-letter'] };
  }
  if (roll < 0.34) {
    return { text: missingLetterTypo(source, rng), tags: [...tags, 'missing-letter'] };
  }
  if (roll < 0.5) {
    return { text: transposedLetterTypo(source, rng), tags: [...tags, 'transposed-letter'] };
  }
  if (roll < 0.66) {
    return { text: keyboardAdjacentTypo(source, rng), tags: [...tags, 'keyboard-adjacent-typo'] };
  }
  if (roll < 0.82) {
    return { text: `${source}${pick(tokenJunkSuffixes, rng)}`, tags: [...tags, 'noise-suffix'] };
  }
  return { text: source, tags };
}

function repeatLetterTypo(text: string, rng: () => number): string {
  const index = randomInt(0, Math.max(0, text.length - 1), rng);
  return `${text.slice(0, index)}${text[index]}${text.slice(index)}`;
}

function missingLetterTypo(text: string, rng: () => number): string {
  if (text.length <= 3) {
    return text;
  }
  const index = randomInt(1, text.length - 2, rng);
  return `${text.slice(0, index)}${text.slice(index + 1)}`;
}

function transposedLetterTypo(text: string, rng: () => number): string {
  if (text.length <= 3) {
    return text;
  }
  const index = randomInt(0, text.length - 2, rng);
  return `${text.slice(0, index)}${text[index + 1]}${text[index]}${text.slice(index + 2)}`;
}

function keyboardAdjacentTypo(text: string, rng: () => number): string {
  const candidates = [...text].map((char, index) => ({ char: char.toLowerCase(), index })).filter((entry) => keyboardNeighbors[entry.char]);
  if (candidates.length === 0) {
    return text;
  }
  const candidate = pick(candidates, rng);
  const replacement = pick(keyboardNeighbors[candidate.char]!, rng);
  return `${text.slice(0, candidate.index)}${replacement}${text.slice(candidate.index + 1)}`;
}

export function noisyJoin(parts: string[], rng: () => number): { text: string; tags: string[] } {
  const tags = new Set<string>();
  let text = parts[0] ?? '';
  for (const part of parts.slice(1)) {
    const separator = pick([' ', ' ', '  ', '\t', ''] as const, rng);
    if (separator === '') {
      tags.add('run-together');
    } else if (separator !== ' ') {
      tags.add('spacing-damage');
    }
    text += `${separator}${part}`;
  }
  return { text, tags: [...tags] };
}

export function decorateNoisyPhrase(phrase: string, rng: () => number): string {
  const text = randomCase(phrase, rng);
  return rng() < 0.7 ? maybeDirty(text, rng) : text;
}

export function maybeDirty(phrase: string, rng: () => number): string {
  const roll = rng();
  if (roll < 0.2) {
    return phrase;
  }
  if (roll < 0.4) {
    return `${pick(prefixNoise, rng)} ${phrase}`;
  }
  if (roll < 0.6) {
    return `${phrase} ${pick(suffixNoise, rng)}`;
  }
  if (roll < 0.8) {
    return `${pick(prefixNoise, rng)} ${phrase} ${pick(suffixNoise, rng)}`;
  }
  return `${pick(prefixNoise, rng)} ${phrase}; ${pick(extraNoise, rng)}`;
}

const prefixNoise = [
  'remind me',
  'for discord use',
  'quick note',
  'calendar draft says',
  'ignore the rest but parse',
  'event blurb:',
];

const suffixNoise = [
  'thanks',
  'for the server',
  'please format it',
  'when you can',
  'for the announcement',
  'not the other dates',
];

const extraNoise = [
  'theme is still TBD',
  'venue copy comes later',
  'this is not a recurring event',
  'bring snacks maybe',
  'poster text is unfinished',
];

export function pick<T>(values: readonly T[], rng: () => number): T {
  return values[Math.floor(rng() * values.length)]!;
}

export function randomInt(min: number, max: number, rng: () => number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

export function title(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

export function actualWeekday2026(month: string, day: number): typeof weekdays[number] {
  const monthNumber = { May: 4, June: 5, July: 6 }[month as 'May' | 'June' | 'July'];
  const jsDay = new Date(Date.UTC(2026, monthNumber, day)).getUTCDay();
  return weekdays[(jsDay + 6) % 7]!;
}

export function mulberry32(seed: number): () => number {
  let value = seed;
  return () => {
    value += 0x6d2b79f5;
    let next = value;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}
