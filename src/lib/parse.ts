import * as chrono from 'chrono-node';
import { isPartialChronoParse } from '../../api/src/temporal/chrono-coverage';

const EXPLICIT_TIME_PATTERN = /\b(?:noon|midnight)\b|\b\d{1,2}\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i;

/**
 * Fallback parser using chrono-node when LLM fails
 */
export function parseFallback(text: string): number | null {
  try {
    // Use chrono to parse the text with forward date preference
    const results = chrono.parse(text, new Date(), { forwardDate: true });
    const first = results[0];
    
    if (first && !isPartialChronoParse(text, first.text, first.start)) {
      // Convert to Unix timestamp (seconds)
      return Math.floor(normalizeChronoDate(first.start, text).getTime() / 1000);
    }
    
    return null;
  } catch (error) {
    console.error('Fallback parsing error:', error);
    return null;
  }
}

/**
 * Parse multiple formats and return the most confident result
 */
export function parseMultiple(text: string): number | null {
  try {
    // Try different parsing strategies
    const strategies = [
      () => parseChronoDate(text, text, { forwardDate: true }),
      () => parseChronoDate(text, text, { forwardDate: false }),
      () => parseChronoDate(text.trim(), text.trim(), { forwardDate: true }),
    ];
    
    for (const strategy of strategies) {
      const result = strategy();
      if (result) {
        return Math.floor(result.getTime() / 1000);
      }
    }
    
    return null;
  } catch (error) {
    console.error('Multiple parsing error:', error);
    return null;
  }
} 

function parseChronoDate(text: string, originalText: string, options: chrono.ParsingOption): Date | null {
  const first = chrono.parse(text, new Date(), options)[0];
  if (!first || isPartialChronoParse(originalText, first.text, first.start)) {
    return null;
  }

  return normalizeChronoDate(first.start, originalText);
}

function normalizeChronoDate(start: chrono.ParsedComponents, originalText: string): Date {
  const date = start.date();
  if (start.isCertain('hour') || EXPLICIT_TIME_PATTERN.test(originalText)) {
    return date;
  }

  date.setHours(12, 0, 0, 0);
  return date;
}
