import type { ParseRangeResult, ParseAlternative } from '../../lib/api-client';
import { rangeFormats, formats } from '../../lib/formats';

type KeyActions = {
  editing: boolean;
  cancelEditor: () => void;
  onClose: () => void;
  recordParserOutcome: (action: 'dismissed') => Promise<void>;
  range: ParseRangeResult | null;
  selectedIndex: number;
  hasSelectableClarification: boolean;
  hasClarification: boolean;
  clarificationAlternatives: ParseAlternative[];
  selectedAlternativeIndex: number;
  handleClarificationAlternative: (alternative: ParseAlternative) => void;
  moveAlternativeSelection: (delta: number) => void;
  selectionTouchedRef: React.RefObject<boolean>;
  hasResolvedResult: boolean;
  handleCopy: () => Promise<void>;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
};

export function handleOverlayKey(e: React.KeyboardEvent, actions: KeyActions) {
  const { editing, cancelEditor, range, selectedIndex, onClose, recordParserOutcome } = actions;
  if (editing) {
    if (e.key === 'Escape') { e.preventDefault(); cancelEditor(); }
    return;
  }
  // Ordinary actions keep native keys; clarification options retain their advertised shortcuts.
  if (e.target instanceof HTMLButtonElement && !e.target.classList.contains('clarification-option') && e.key !== 'Escape') return;
  const formatCount = range !== null ? rangeFormats.length : formats.length;
  const onResult = e.target instanceof HTMLElement && e.target.classList.contains('row');
  if (leavesFormatGroup(e, onResult, selectedIndex, formatCount)) return;
  if (e.key === 'Escape') {
    // Consume before hiding: WebKitGTK can otherwise replay this key after unmap
    // and discard the first keydown on the next open.
    e.preventDefault();
    void recordParserOutcome('dismissed');
    onClose();
  } else if (actions.hasSelectableClarification) {
    handleChoiceKey(e, actions);
  } else if (!actions.hasClarification) {
    handleFormatKey(e, actions, onResult, formatCount);
  }
}

function leavesFormatGroup(e: React.KeyboardEvent, onResult: boolean, selectedIndex: number, formatCount: number) {
  // Tab traverses formats, then leaves the group at either end. Arrows still wrap.
  return e.key === 'Tab' && onResult && (e.shiftKey ? selectedIndex === 0 : selectedIndex === formatCount - 1);
}

function handleChoiceKey(e: React.KeyboardEvent, actions: KeyActions) {
  const { clarificationAlternatives, selectedAlternativeIndex, handleClarificationAlternative, moveAlternativeSelection, selectionTouchedRef } = actions;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    const alternative = clarificationAlternatives[selectedAlternativeIndex];
    if (alternative) {
      handleClarificationAlternative(alternative);
    }
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
    e.preventDefault();
    selectionTouchedRef.current = true;
    moveAlternativeSelection(-1);
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
    e.preventDefault();
    selectionTouchedRef.current = true;
    moveAlternativeSelection(1);
  } else {
    const alternativeIndex = clarificationIndexForKey(e.key);
    if (alternativeIndex === null) {
      return;
    }
    const alternative = clarificationAlternatives[alternativeIndex];
    if (alternative) {
      e.preventDefault();
      handleClarificationAlternative(alternative);
    }
  }
}

function handleFormatKey(e: React.KeyboardEvent, actions: KeyActions, onResult: boolean, formatCount: number) {
  const { hasResolvedResult, handleCopy, selectionTouchedRef, setSelectedIndex } = actions;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (hasResolvedResult) {
      handleCopy();
    }
  } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey && onResult)) {
    e.preventDefault();
    selectionTouchedRef.current = true;
    setSelectedIndex((prev) => (prev > 0 ? prev - 1 : formatCount - 1));
  } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey && onResult)) {
    e.preventDefault();
    selectionTouchedRef.current = true;
    setSelectedIndex((prev) => (prev < formatCount - 1 ? prev + 1 : 0));
  }
}

function clarificationIndexForKey(key: string): number | null {
  if (key === '0') {
    return 9;
  }
  if (/^[1-9]$/.test(key)) {
    return Number(key) - 1;
  }
  return null;
}
