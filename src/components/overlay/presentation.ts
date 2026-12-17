import { resolveTimeZone } from '../../../api/src/temporal/timezones';
import { getUserTimezone } from '../../lib/prompt';
import type { OverlayView } from './useOverlay';

export function availableTimeZones({ hasClarification, ambiguousTimeZone, inputText }: OverlayView) {
  const clarificationZones = hasClarification && ambiguousTimeZone ? resolveTimeZone({ text: inputText, calendarContext: { referenceInstant: new Date().toISOString(), timeZone: getUserTimezone() } }) : null;
  return clarificationZones?.status === 'ambiguous' && new Set(clarificationZones.candidates.map(zone => zone.matchedText.toLowerCase())).size === 1
    ? clarificationZones.candidates
    : [];
}

export function isLowConfidence({ loading, hasResolvedResult, confidence }: OverlayView) {
  return !loading && hasResolvedResult && confidence < 0.5;
}

export function inlineStatus(view: OverlayView) {
  return view.signInRequired || view.error || view.hasClarification || isLowConfidence(view);
}

export function statusTone(view: OverlayView) {
  const { error, signInRequired, isClipboardText, canRetryFallback, hasClarification } = view;
  if (error && !signInRequired && !(isClipboardText && canRetryFallback)) return 'error';
  if (hasClarification) return 'choice';
  return isLowConfidence(view) ? 'warning' : 'info';
}

export function overlayTone(view: OverlayView) {
  const { error, signInRequired, hasClarification, isBusy, hasResolvedResult, confidence } = view;
  if (error && !signInRequired) return 'error';
  if (hasClarification) return 'clarifying';
  if (isBusy) return 'verifying';
  if (isLowConfidence(view)) return 'low-confidence';
  if (!hasResolvedResult) return 'idle';
  return confidence >= 0.85 ? 'confident' : 'ready';
}

export function footerHint({ draft, hasSelectableClarification, hasClarification, range, epoch }: OverlayView) {
  return draft !== null ? 'Tab to move • Enter to use date/time • Esc to cancel' : hasSelectableClarification
    ? '←→/Tab or 1-9/0 to choose • Enter to use • Esc to close'
    : hasClarification
      ? 'Edit the expression to clarify • Esc to close'
    : range !== null
      ? '↑↓/Tab to choose range • Enter to copy • Esc to close'
    : epoch !== null
      ? '↑↓/Tab to choose format • Enter to copy • Esc to close'
      : 'Type a time expression • Esc to close';
}
