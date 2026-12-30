import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { useState, useRef, useEffect } from 'react';
import {
  createAPIClient,
  TimeParserAPIError,
  TimeParserUnavailableError,
  TimeParserTimeoutError,
  type ParseRangeResult,
  type ParseAlternative,
  type ParseResponse,
} from '../../lib/api-client';
import { loadClipboardText } from '../../lib/clipboard';
import { formatDiscordRange, formats } from '../../lib/formats';
import { prewarmHostedParser } from '../../lib/hosted-parser';
import { seedManualDraft, type ManualDraft, type InstantChoice } from '../../lib/manualDateTime';
import { getUserTimezone } from '../../lib/prompt';
import { initStats, getFormatStats, getMostUsedFormatIndex, incrementFormatUsage } from '../../lib/stats';
import { handleOverlayKey } from './keyboard';
import { classifyInput, formatIndexForCode, recordClientRoute, type DirectRoute } from './reference';
import {
  containsReference,
  offlineEstimate,
  requestParse,
  shouldOfferSignIn,
  requiresVerification,
  warnAboutCopiedResult,
  type ParseOutcome,
  type ParseRequest,
} from './request';
import { useOverlayWindow } from './window';

const LOCAL_FALLBACK_CONFIDENCE = 0.65;

interface AppSettings {
  use_llm_parsing?: boolean;
  auto_load_clipboard: boolean;
  deterministic_preflight: boolean;
  discord_reference_routing: boolean;
  discord_reference_shadow: boolean;
}

export interface OverlayProps {
  onClose: () => void;
  openToken: number;
}

export function useOverlay({ onClose, openToken }: OverlayProps) {
  const [inputText, setInputText] = useState('');
  const [epoch, setEpoch] = useState<number | null>(null);
  const [range, setRange] = useState<ParseRangeResult | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInRequired, setSignInRequired] = useState(false);
  const [canRetryFallback, setCanRetryFallback] = useState(false);
  const [ambiguousTimeZone, setAmbiguousTimeZone] = useState(false);
  const [clarificationQuestion, setClarificationQuestion] = useState<string | null>(null);
  const [clarificationAlternatives, setClarificationAlternatives] = useState<ParseAlternative[]>([]);
  const [selectedAlternativeIndex, setSelectedAlternativeIndex] = useState(0);
  const [confidence, setConfidence] = useState(1);
  const [generationId, setGenerationId] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [isClipboardText, setIsClipboardText] = useState(false);
  const [parseProgressMessage, setParseProgressMessage] = useState<string | null>(null);
  const [useLlmParsing, setUseLlmParsing] = useState(false);
  const [deterministicPreflight, setDeterministicPreflight] = useState(false);
  const [discordReferenceRouting, setDiscordReferenceRouting] = useState(true);
  const [discordReferenceShadow, setDiscordReferenceShadow] = useState(false);
  const [endpointWarming, setEndpointWarming] = useState(false);

  const [manual, setManual] = useState(false);
  const [draft, setDraft] = useState<ManualDraft | null>(null);
  const [parseRequest, setParseRequest] = useState(0);
  const revisionRef = useRef(0);
  const ownershipRef = useRef<'text' | 'editor' | 'manual'>('text');
  const resumeTextRef = useRef(false);
  const editorOpenerRef = useRef<HTMLElement | null>(null);
  const restoreOpenerRef = useRef(false);
  const focusResultRef = useRef(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: NaN, y: NaN, moved: false });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const debounceTimeoutRef = useRef<number | null>(null);
  const lastEditAt = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const verificationAbortControllerRef = useRef<AbortController | null>(null);
  const copiedEpochRef = useRef<number | null>(null);
  const selectionTouchedRef = useRef(false);
  const progressTimeoutsRef = useRef<number[]>([]);
  // Text whose result came back deterministic because the hosted endpoint was still waking.
  const warmingTextRef = useRef<string | null>(null);
  const latestRef = useRef({ inputText, loading, verifying });
  latestRef.current = { inputText, loading, verifying };

  const clearProgressTimers = () => {
    for (const timeoutId of progressTimeoutsRef.current) {
      clearTimeout(timeoutId);
    }
    progressTimeoutsRef.current = [];
  };

  const invalidateWork = () => {
    revisionRef.current += 1;
    if (debounceTimeoutRef.current !== null) window.clearTimeout(debounceTimeoutRef.current);
    debounceTimeoutRef.current = null;
    abortControllerRef.current?.abort();
    verificationAbortControllerRef.current?.abort();
    clearProgressTimers();
    return revisionRef.current;
  };

  const startBackendProgress = (revision: number) => {
    clearProgressTimers();
    setParseProgressMessage('Checking…');
    progressTimeoutsRef.current = [
      window.setTimeout(() => { if (revisionRef.current === revision) setParseProgressMessage('Still checking…'); }, 5000),
    ];
  };

  const resetClarification = () => {
    setClarificationQuestion(null);
    setAmbiguousTimeZone(false);
    setClarificationAlternatives([]);
    setSelectedAlternativeIndex(0);
  };

  // Initialize and load clipboard content. Re-run when Rust reports a fresh overlay open.
  useEffect(() => {
    const revision = invalidateWork();
    ownershipRef.current = 'text';
    setDraft(null);
    setManual(false);
    setInputText('');
    setIsClipboardText(false);
    setParseRequest(value => value + 1);
    let disposed = false;
    setUseLlmParsing(false);
    const settingsPromise = invoke<AppSettings>('get_settings').then(settings => {
      if (!disposed) {
        const enabled = settings.use_llm_parsing !== false;
        setUseLlmParsing(enabled);
        // Token zero is the initial hidden webview, before the first show-overlay-view event.
        if (openToken > 0 && enabled) void prewarmHostedParser();
      }
      return settings;
    }, settingsError => {
      console.log('Settings unavailable; cloud fallback and clipboard preload disabled:', settingsError);
      return null;
    });
    let focusTimer: number | undefined;
    const active = () => revisionRef.current === revision;
    const initialize = async () => {
      try {
        // Initialize stats database
        await initStats();
        if (!active()) return;

        let autoLoadClipboard = false;
        const settings = await settingsPromise;
        if (!active()) return;
        if (settings) {
          autoLoadClipboard = settings.auto_load_clipboard;
          setDeterministicPreflight(settings.deterministic_preflight);
          setDiscordReferenceRouting(settings.discord_reference_routing);
          setDiscordReferenceShadow(settings.discord_reference_shadow);
        }

        // Load clipboard content (handle empty clipboard gracefully)
        const clipboardText = await loadClipboardText(autoLoadClipboard, readText);

        if (!active()) return;
        lastEditAt.current = performance.now();
        setInputText(clipboardText);
        setIsClipboardText(Boolean(clipboardText));
        setParseRequest(value => value + 1);

        // Focus the window
        const appWindow = getCurrentWindow();
        try {
          await appWindow.setFocus();
        } catch (error) {
          console.error('Error focusing window:', error);
        }

        // Then focus the textarea after a short delay
        if (!active()) return;
        focusTimer = window.setTimeout(() => {
          if (active() && textareaRef.current) {
            textareaRef.current.focus();
            if (clipboardText) {
              textareaRef.current.select();
            }
          }
        }, 10);

        // Window size is now properly set in tauri.conf.json
      } catch (error) {
        console.error('Error initializing overlay:', error);
      }
    };

    void initialize();
    return () => {
      disposed = true;
      window.clearTimeout(focusTimer);
      invalidateWork();
    };
  }, [openToken]);

  // Parse input text when it changes (with debounce)
  useEffect(() => {
    if (ownershipRef.current !== 'text') return;
    const revision = revisionRef.current;
    // Clear previous debounce timeout
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }
    clearProgressTimers();

    // Cancel any ongoing request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (verificationAbortControllerRef.current) {
      verificationAbortControllerRef.current.abort();
      verificationAbortControllerRef.current = null;
    }
    setVerifying(false);

    if (!inputText.trim()) {
      setEpoch(null);
      setRange(null);
      setError(null);
      resetClarification();
      setGenerationId(null);
      setVerifying(false);
      setConfidence(1);
      setParseProgressMessage(null);
      selectionTouchedRef.current = false;
      setLoading(false);
      return;
    }

    const route = classifyInput(inputText.trim(), discordReferenceRouting);
    if (route.kind !== 'parse') {
      displayDirectResult(route);
      return;
    }

    setEpoch(null);
    setRange(null);
    setConfidence(1);
    setError(null);
    resetClarification();
    setGenerationId(null);
    setVerifying(false);
    selectionTouchedRef.current = false;
    // Parse as natural language with debounce
    setLoading(true);
    setParseProgressMessage('Checking…');
    const debounceMs = 300;
    debounceTimeoutRef.current = window.setTimeout(() => {
      if (revisionRef.current === revision) void parseInput(inputText.trim(), isClipboardText, revision);
    }, debounceMs);
  }, [inputText, discordReferenceRouting, discordReferenceShadow, parseRequest, useLlmParsing]);

  const displayDirectResult = (route: DirectRoute) => {
    const clientGenerationId = `tp_client_${crypto.randomUUID()}`;
    setEpoch(route.kind === 'instant' ? route.instant.epoch : null);
    setRange(route.kind === 'range' ? route.range : null);
    setConfidence(1);
    resetClarification();
    setGenerationId(clientGenerationId);
    setVerifying(false);
    if (route.kind === 'range') setSelectedIndex(0);
    if (route.kind === 'instant') setSelectedIndex(formatIndexForCode(route.instant.formatCode));
    selectionTouchedRef.current = false;
    setError(route.kind === 'reject' ? route.message : null);
    setParseProgressMessage(null);
    setLoading(false);
    void recordClientRoute(route, clientGenerationId, discordReferenceShadow);
  };

  useOverlayWindow({
    overlayRef, revisionRef, restoreOpenerRef, editorOpenerRef, focusResultRef,
    draft, epoch, range, loading, error, clarificationQuestion, clarificationAlternatives, selectedIndex,
  });

  // Ask once per open whether the hosted endpoint is still waking.
  useEffect(() => {
    let disposed = false;
    void (async () => {
      const status = await (await createAPIClient())?.getPlanIrEndpointStatus();
      if (!disposed && status?.warmupEnabled && status.state !== 'ready') setEndpointWarming(true);
    })();
    return () => { disposed = true; };
  }, [openToken]);

  // While warming, poll; once ready, re-run the untouched, uncopied text so the model result lands.
  useEffect(() => {
    if (!endpointWarming) return;
    const controller = new AbortController();
    const poll = async () => {
      const status = await (await createAPIClient())?.getPlanIrEndpointStatus(controller.signal);
      if (controller.signal.aborted || !status) return;
      if (!status.warmupEnabled || status.state === 'disabled') {
        setEndpointWarming(false);
        return;
      }
      if (status.state !== 'ready') return;
      setEndpointWarming(false);
      const flaggedText = warmingTextRef.current;
      warmingTextRef.current = null;
      const current = latestRef.current;
      const text = current.inputText.trim();
      if (text && text === flaggedText && !current.loading && !current.verifying
        && copiedEpochRef.current === null && ownershipRef.current === 'text') {
        invalidateWork();
        setParseRequest(value => value + 1);
      }
    };
    const intervalId = window.setInterval(() => void poll(), 2500);
    return () => { controller.abort(); window.clearInterval(intervalId); };
  }, [endpointWarming]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      invalidateWork();
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (verificationAbortControllerRef.current) {
        verificationAbortControllerRef.current.abort();
      }
      clearProgressTimers();
    };
  }, []);

  const parseInput = async (text: string, isFromClipboard: boolean, revision: number) => {
    if (revisionRef.current !== revision) return;
    setCanRetryFallback(false);
    // Create new abort controller for this request
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const active = () => revisionRef.current === revision && !abortController.signal.aborted;

    setError(null);
    setRange(null);
    resetClarification();
    setGenerationId(null);
    setVerifying(false);
    setParseProgressMessage('Checking…');

    try {
      // Check if request was already cancelled
      if (!active()) {
        return;
      }

      // Get format stats for LLM context
      const stats = await getFormatStats();
      const timezone = getUserTimezone();

      // Check again if request was cancelled
      if (!active()) {
        return;
      }

      const apiClient = await createAPIClient();
      if (!active()) return;
      const hasDiscordReference = containsReference(text);
      const fallbackEpoch = offlineEstimate(text, Boolean(apiClient), isFromClipboard, hasDiscordReference);
      if (fallbackEpoch) {
        setEpoch(fallbackEpoch);
        setRange(null);
        setSelectedIndex(getMostUsedFormatIndex(stats));
        setConfidence(LOCAL_FALLBACK_CONFIDENCE);
      }

      // Prefer the supervised parser when available; local chrono is an offline fallback.
      const request = {
        text, timezone, isFromClipboard, active,
        lastEditAt: lastEditAt.current,
        signal: abortController.signal,
        requestId: crypto.randomUUID(),
        referenceInstant: new Date().toISOString(),
        deterministicPreflight, discordReferenceRouting, discordReferenceShadow, useLlmParsing,
      };
      if (apiClient) startBackendProgress(revision);
      else setParseProgressMessage(null);

      const outcome = apiClient ? await requestParse(apiClient, request, {
        setCanRetryFallback, clearProgressTimers, setParseProgressMessage, setGenerationId, setEndpointWarming,
        setWarmingText: value => { warmingTextRef.current = value; },
      }) : { result: null, apiError: null, canRetryClipboardWithCloud: false };
      if (!active() || outcome === undefined) return;
      displayOutcome(outcome, apiClient, request, revision, Boolean(fallbackEpoch), isFromClipboard && !hasDiscordReference);
    } catch (error) {
      if (active()) handleParseException(error);
    } finally {
      // Only set loading to false if this request wasn't aborted
      if (active()) {
        clearProgressTimers();
        setParseProgressMessage(null);
        setLoading(false);
      }
    }
  };

  const handleParseException = (error: unknown) => {
    // Don't show errors for aborted requests
    if (error instanceof Error && error.name === 'AbortError') {
      console.log('Parsing request aborted');
      return;
    }

    console.error('Error parsing input:', error);
    setError('Something went wrong. Try again, or use the calendar.');
  };

  const displayOutcome = (
    outcome: ParseOutcome,
    apiClient: Awaited<ReturnType<typeof createAPIClient>>,
    { text, timezone }: ParseRequest,
    revision: number,
    displayedFallback: boolean,
    ordinaryClipboard: boolean,
  ) => {
    const { result, apiError, canRetryClipboardWithCloud } = outcome;
    if (result?.kind === 'time_range' && result.range) {
      console.log('API parsed range successfully:', result);
      setEpoch(null);
      setRange(result.range);
      setSelectedIndex(0);
      setConfidence(result.confidence);
      resetClarification();
    } else if (result && typeof result.epoch === 'number') {
      console.log('API parsed successfully:', result);
      setEpoch(result.epoch);
      setRange(null);
      if (!selectionTouchedRef.current) {
        setSelectedIndex(result.suggestedFormatIndex);
      }
      setConfidence(result.confidence);
      resetClarification();
      void verifyDisplayedResult(apiClient, text, timezone, result, revision);
    } else {
      showParseFailure(apiError, displayedFallback, ordinaryClipboard, canRetryClipboardWithCloud);
    }
  };

  const showParseFailure = (
    apiError: Error | null,
    displayedFallback: boolean,
    ordinaryClipboard: boolean,
    canRetryClipboardWithCloud: boolean,
  ) => {
    const hardParseRejection = apiError instanceof TimeParserAPIError && apiError.status === 400;
    if (displayedFallback && !hardParseRejection) {
      setConfidence(LOCAL_FALLBACK_CONFIDENCE);
      return;
    }
    setEpoch(null);
    setRange(null);
    setConfidence(1);
    if (shouldOfferSignIn(apiError)) setSignInRequired(true);
    if (ordinaryClipboard) {
      setError(canRetryClipboardWithCloud ? 'Smart parsing can try this clipboard text in the cloud.' : null);
    } else if (apiError instanceof TimeParserAPIError && apiError.code === 'needs_clarification') {
      setClarificationQuestion(apiError.message);
      setAmbiguousTimeZone(apiError.ambiguousTimeZone);
      setClarificationAlternatives(apiError.alternatives ?? []);
      setSelectedAlternativeIndex(0);
      setError(null);
    } else if (apiError instanceof TimeParserUnavailableError || apiError instanceof TimeParserTimeoutError) {
      setError(apiError.message);
    } else {
      setError(apiError?.message ?? 'Couldn\'t read that time. Try "Jan 15 at 3pm" or "in 2 hours".');
    }
  };

  const verifyDisplayedResult = async (apiClient: Awaited<ReturnType<typeof createAPIClient>>, text: string, timezone: string, result: ParseResponse, revision: number) => {
    if (revisionRef.current !== revision || !apiClient || !requiresVerification(result)) return;

    const verificationController = new AbortController();
    verificationAbortControllerRef.current = verificationController;
    const active = () => revisionRef.current === revision && !verificationController.signal.aborted;
    setVerifying(true);

    try {
      const verification = await apiClient.verifyParse({ text, tz: timezone, ...result }, verificationController.signal);
      if (verification.decision === 'uncertain' && verification.reasonCodes.includes('missing_openai_api_key')) return;
      if (verification.decision !== 'accept') rejectDisplayedResult(result, active);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      if (!active()) return;
      console.log('Post-display verification failed:', error);
    } finally {
      if (verificationAbortControllerRef.current === verificationController) {
        verificationAbortControllerRef.current = null;
      }
      if (active()) {
        setVerifying(false);
      }
    }
  };

  const rejectDisplayedResult = (result: ParseResponse, active: () => boolean) => {
    // Copied before the verdict landed. Warn even after the overlay has closed.
    if (copiedEpochRef.current === result.epoch) {
      warnAboutCopiedResult();
      return;
    }
    if (!active()) return;
    setEpoch(null);
    setRange(null);
    setConfidence(1);
    setError('I could not verify that timestamp. Try adding AM/PM, a date, or more context.');
    resetClarification();
  };

  const hasClarification = clarificationQuestion !== null;
  const hasSelectableClarification = hasClarification && clarificationAlternatives.length > 0;
  const hasResolvedResult = epoch !== null || range !== null;
  const isBusy = loading || verifying;

  const moveAlternativeSelection = (delta: number) => {
    setSelectedAlternativeIndex((current) => {
      const count = clarificationAlternatives.length;
      if (count === 0) {
        return 0;
      }
      return (current + delta + count) % count;
    });
  };

  const handleClarificationAlternative = (alternative: ParseAlternative) => {
    if (alternative.kind === 'time_range' && alternative.range) {
      setEpoch(null);
      setRange(alternative.range);
      setSelectedIndex(0);
    } else {
      setEpoch(alternative.epoch);
      setRange(null);
      setSelectedIndex(alternative.suggestedFormatIndex);
    }
    setConfidence(alternative.confidence);
    setError(null);
    resetClarification();
  };

  const recordParserOutcome = async (action: 'copied' | 'dismissed', formatIndex = selectedIndex) => {
    if (generationId === null) {
      return;
    }
    try {
      const apiClient = await createAPIClient();
      await apiClient?.recordOutcome({ generationId, action, selectedFormatIndex: formatIndex });
    } catch (error) {
      console.log('Parser outcome logging failed:', error);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    handleOverlayKey(event, {
      editing: draft !== null, cancelEditor, onClose, recordParserOutcome, range, selectedIndex,
      hasSelectableClarification, hasClarification, clarificationAlternatives, selectedAlternativeIndex,
      handleClarificationAlternative, moveAlternativeSelection, selectionTouchedRef,
      hasResolvedResult, handleCopy, setSelectedIndex,
    });
  };

  const handleCopy = async (formatIndex = selectedIndex) => {
    const revision = revisionRef.current;
    if (ownershipRef.current === 'editor') {
      return;
    }

    if (range !== null) {
      try {
        await writeText(formatDiscordRange(range, formatIndex));
        if (revisionRef.current !== revision) return;
        void recordParserOutcome('copied', formatIndex);
        onClose();
      } catch (error) {
        console.error('Error copying range:', error);
      }
      return;
    }

    if (epoch !== null) {
      try {
        const discordCode = `<t:${epoch}${formats[formatIndex].code}>`;
        await writeText(discordCode);
        if (revisionRef.current !== revision) return;
        await incrementFormatUsage(formatIndex);
        if (revisionRef.current !== revision) return;
        void recordParserOutcome('copied', formatIndex);
        // Let an in-flight verification outlive the overlay: unmount cleanup aborts whatever this ref holds.
        copiedEpochRef.current = epoch;
        verificationAbortControllerRef.current = null;
        onClose();
      } catch (error) {
        console.error('Error copying:', error);
      }
    }
  };

  // WebKit can replay the editor's last move on a remounted row with spurious deltas.
  // Track actual screen coordinates across both views before the row receives the event.
  const trackPointer = ({ screenX: x, screenY: y, movementX, movementY }: React.MouseEvent) => {
    const previous = pointer.current;
    const hasDelta = movementX !== 0 || movementY !== 0;
    previous.moved = hasDelta && (x !== previous.x || y !== previous.y);
    // A recentered window can report new coordinates with zero physical movement.
    if (hasDelta || draft !== null) {
      previous.x = x;
      previous.y = y;
    }
  };

  const handleRowMouseEnter = (index: number) => {
    if (!pointer.current.moved) return;
    selectionTouchedRef.current = true;
    setSelectedIndex(index);
  };

  const handleInputChange = (newValue: string) => {
    lastEditAt.current = performance.now();
    invalidateWork();
    ownershipRef.current = 'text';
    setManual(false);

    // A real edit ends clipboard ownership; the browser already applied the edit.
    if (isClipboardText && newValue !== inputText) {
      setIsClipboardText(false);
      setRange(null);
      resetClarification();
    }
    setInputText(newValue);
  };

  const openEditor = (opener: HTMLElement) => {
    editorOpenerRef.current = opener;
    resumeTextRef.current = ownershipRef.current === 'text' && (loading || verifying);
    invalidateWork();
    ownershipRef.current = 'editor';
    setLoading(false);
    setVerifying(false);
    setParseProgressMessage(null);
    setDraft(seedManualDraft({ epochSeconds: epoch, now: new Date(), timeZone: getUserTimezone() }));
  };

  const cancelEditor = () => {
    invalidateWork();
    ownershipRef.current = manual ? 'manual' : 'text';
    setDraft(null);
    restoreOpenerRef.current = true;
    if (resumeTextRef.current) setParseRequest(value => value + 1);
    resumeTextRef.current = false;
  };

  const applyManual = (choice: InstantChoice) => {
    invalidateWork();
    ownershipRef.current = 'manual';
    setManual(true);
    if (epoch === null) setSelectedIndex(formatIndexForCode(':f'));
    setEpoch(choice.epochSeconds);
    setRange(null);
    setGenerationId(null);
    setConfidence(1);
    setError(null);
    setClarificationQuestion(null);
    setAmbiguousTimeZone(false);
    setClarificationAlternatives([]);
    setLoading(false);
    setVerifying(false);
    setParseProgressMessage(null);
    selectionTouchedRef.current = true;
    focusResultRef.current = true;
    resumeTextRef.current = false;
    setDraft(null);
  };

  const useText = () => {
    invalidateWork();
    ownershipRef.current = 'text';
    setManual(false);
    setParseRequest(value => value + 1);
    textareaRef.current?.focus();
  };

  return {
    inputText, draft, epoch, range, selectedIndex, error, signInRequired, canRetryFallback,
    ambiguousTimeZone, clarificationQuestion, clarificationAlternatives, selectedAlternativeIndex,
    confidence, loading, verifying, manual, isClipboardText, endpointWarming, parseProgressMessage,
    hasResolvedResult, isBusy, hasClarification, hasSelectableClarification,
    overlayRef, textareaRef, handleKeyDown, handleInputChange, openEditor, applyManual, cancelEditor, useText,
    handleCopy, trackPointer, handleRowMouseEnter, handleClarificationAlternative, setSelectedAlternativeIndex,
    dismissSignIn: () => setSignInRequired(false),
    afterSignIn: () => { setSignInRequired(false); setError(null); setParseRequest(value => value + 1); },
    retryParsing: () => { setIsClipboardText(false); setParseRequest(value => value + 1); },
  };
}

export type OverlayView = ReturnType<typeof useOverlay>;
