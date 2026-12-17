import { applyTimeZoneChoice } from '../../api/src/temporal/timezones';
import { getRangeLabel, getFormatLabel, formats, rangeFormats } from '../lib/formats';
import { HostedAccount } from './HostedAccount';
import { ManualDateTimePicker } from './ManualDateTimePicker';
import { overlayTone, inlineStatus, statusTone, isLowConfidence, availableTimeZones, footerHint } from './overlay/presentation';
import { useOverlay, type OverlayProps, type OverlayView } from './overlay/useOverlay';
import { RangeRow } from './RangeRow';
import { Row } from './Row';

function clarificationKeyLabel(index: number): string {
  return index === 9 ? '0' : String(index + 1);
}

export function Overlay(props: OverlayProps) {
  const view = useOverlay(props);
  const { draft, inputText, overlayRef, textareaRef, handleKeyDown, handleInputChange, openEditor, applyManual, cancelEditor } = view;
  const tone = overlayTone(view);
  return (
    <div ref={overlayRef} className={`overlay ${tone}`} onKeyDown={handleKeyDown} tabIndex={-1}>
      <div className="input-section">
        <div className="input-controls">
          <textarea
            ref={textareaRef}
            disabled={draft !== null}
            aria-label="Time expression"
            value={inputText}
            onChange={event => handleInputChange(event.target.value)}
            placeholder="Enter date/time (e.g., 'tomorrow at 2pm', 'next Friday')"
            className="input-textarea"
            rows={2}
          />
          <button className="calendar-button" type="button" aria-label="Choose date and time"
            aria-expanded={draft !== null} aria-controls="manual-picker" disabled={draft !== null}
            onClick={event => openEditor(event.currentTarget)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 11h18M7 15h3M14 15h3"/></svg>
          </button>
        </div>
        {draft !== null && <div id="manual-picker"><ManualDateTimePicker initialDraft={draft} onApply={applyManual} onCancel={cancelEditor} /></div>}
        <ResultHeading view={view} />
        <StatusCard view={view} />
      </div>
      <FormatList view={view} />
      <OverlayFooter view={view} />
    </div>
  );
}

function ResultHeading({ view }: { view: OverlayView }) {
  const { draft, hasClarification, epoch, range, selectedIndex, manual, openEditor, useText } = view;
  return (
    <>
      {range !== null && draft === null && !hasClarification && (
        <div className="found-time-card" aria-live="polite">
          <div className="found-time-value">{getRangeLabel(range, selectedIndex)}</div>
        </div>
      )}
      {epoch !== null && range === null && draft === null && !hasClarification && (
        <div className="result-heading">
          <button type="button" className="found-time-card edit-result" aria-label="Edit date and time"
            onClick={event => openEditor(event.currentTarget)}>
            <span className="found-time-value">{getFormatLabel(epoch, 5)}</span>
            <span className="edit-result-hint">Edit</span>
          </button>
          {manual && <div className="manual-provenance"><span className="manual-label">Manual</span><button type="button" onClick={useText}>Use text</button></div>}
        </div>
      )}
    </>
  );
}

function StatusCard({ view }: { view: OverlayView }) {
  const { draft, error, signInRequired, canRetryFallback, loading, isClipboardText, hasResolvedResult, isBusy,
    hasClarification, dismissSignIn, afterSignIn, retryParsing } = view;
  if (draft !== null || !inlineStatus(view)) return null;
  return (
    <div className={`status-card ${statusTone(view)}`}>
      {error && <div className="status-line">{error}</div>}
      {signInRequired && (
        <HostedAccount compact dismissWhenIdle={hasResolvedResult && !isBusy && !error}
          onDismiss={dismissSignIn} onSignedIn={afterSignIn} />
      )}
      {error && canRetryFallback && (
        <button type="button" className="secondary-button account-button" disabled={loading} onClick={retryParsing}>
          {isClipboardText ? 'Parse clipboard with smart parsing' : 'Try smart parsing again'}
        </button>
      )}
      {hasClarification && <Clarification view={view} />}
      {isLowConfidence(view) && (
        <div className="status-line">Low confidence. Check the timestamp before copying.</div>
      )}
    </div>
  );
}

function Clarification({ view }: { view: OverlayView }) {
  const { clarificationQuestion, hasSelectableClarification, clarificationAlternatives,
    selectedAlternativeIndex, setSelectedAlternativeIndex, handleClarificationAlternative, handleInputChange, inputText } = view;
  const timeZoneChoices = availableTimeZones(view);
  return (
    <div className="clarification">
      <div className="clarification-title">{clarificationQuestion}</div>
      {hasSelectableClarification ? (
        <>
          <div className="clarification-help">Use ←/→, Tab, or number keys to choose, then Enter.</div>
          <div className="clarification-options">
            {clarificationAlternatives.map((alternative, index) => (
                <button
                  key={`${alternative.label}-${alternative.range?.start.epoch ?? alternative.epoch}-${alternative.range?.end.epoch ?? 'instant'}`}
                  type="button"
                  className={`clarification-option ${index === selectedAlternativeIndex ? 'selected' : ''}`}
                  aria-pressed={index === selectedAlternativeIndex}
                  onClick={() => handleClarificationAlternative(alternative)}
                  onFocus={() => setSelectedAlternativeIndex(index)}
                  onMouseEnter={() => setSelectedAlternativeIndex(index)}
                >
                  <span className="clarification-key">{clarificationKeyLabel(index)}</span>
                  <span className="clarification-label">{alternative.label}</span>
                  <span className="clarification-preview">{alternative.range ? getRangeLabel(alternative.range) : getFormatLabel(alternative.epoch, alternative.suggestedFormatIndex)}</span>
                </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="clarification-help">{timeZoneChoices.length ? 'Choose a timezone, or edit the expression above.' : 'Add the missing detail in the expression above.'}</div>
          {timeZoneChoices.length > 0 && <div className="account-actions" role="group" aria-label="Choose timezone">
            {timeZoneChoices.map(zone => <button key={zone.timeZone} type="button" className="secondary-button account-button" onClick={() => handleInputChange(applyTimeZoneChoice(inputText, zone))}>{zone.label}</button>)}
          </div>}
        </>
      )}
    </div>
  );
}

function FormatList({ view }: { view: OverlayView }) {
  const { draft, epoch, range, selectedIndex, isBusy, handleCopy, handleRowMouseEnter } = view;
  return (
    <>
      {draft === null && epoch !== null && range === null && (
        <div className="results-section">
          <div className="format-list">
            {formats.map((_, index) => (
              <Row
                key={index}
                epoch={epoch}
                formatIndex={index}
                isSelected={index === selectedIndex}
                isTentative={isBusy && index === selectedIndex}
                onCopyAndClose={() => handleCopy(index)}
                onMouseEnter={() => handleRowMouseEnter(index)}
              />
            ))}
          </div>
        </div>
      )}

      {draft === null && range !== null && (
        <div className="results-section">
          <div className="format-list">
            {rangeFormats.map((_, index) => (
              <RangeRow
                key={index}
                range={range}
                formatIndex={index}
                isSelected={index === selectedIndex}
                isTentative={isBusy && index === selectedIndex}
                onCopyAndClose={() => handleCopy(index)}
                onMouseEnter={() => handleRowMouseEnter(index)}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function OverlayFooter({ view }: { view: OverlayView }) {
  const { isBusy, hasClarification, error, verifying, parseProgressMessage, hasResolvedResult, endpointWarming } = view;
  const hasInlineStatus = inlineStatus(view);
  const showVerifyingTab = isBusy && !hasClarification && !error;
  const progressText = verifying ? 'Verifying' : parseProgressMessage ?? (hasResolvedResult ? 'Checking' : 'Parsing');
  const hint = footerHint(view);
  return (
    <div className="footer">
      <div className="footer-status-slot" aria-live="polite">
        <div className={`verifying-tab ${showVerifyingTab ? 'visible' : ''}`} role={showVerifyingTab ? 'status' : undefined}>
          <span className="progress-dot" />
          <span className="verifying-label">{progressText}</span>
        </div>
        <div className={`warming-notice ${endpointWarming && !isBusy && !hasResolvedResult && !hasInlineStatus ? 'visible' : ''}`}>
          Smart parsing is warming up. You can keep typing.
        </div>
      </div>
      <span className="hint">{hint}</span>
    </div>
  );
}
