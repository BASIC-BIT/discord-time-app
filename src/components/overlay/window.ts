import { getCurrentWindow, currentMonitor, LogicalSize, PhysicalPosition } from '@tauri-apps/api/window';
import { useEffect } from 'react';
import type { ParseRangeResult, ParseAlternative } from '../../lib/api-client';
import type { ManualDraft } from '../../lib/manualDateTime';

type OverlayWindow = {
  overlayRef: React.RefObject<HTMLDivElement | null>;
  revisionRef: React.RefObject<number>;
  restoreOpenerRef: React.RefObject<boolean>;
  editorOpenerRef: React.RefObject<HTMLElement | null>;
  focusResultRef: React.RefObject<boolean>;
  draft: ManualDraft | null;
  epoch: number | null;
  range: ParseRangeResult | null;
  loading: boolean;
  error: string | null;
  clarificationQuestion: string | null;
  clarificationAlternatives: ParseAlternative[];
  selectedIndex: number;
};

export function useOverlayWindow({
  overlayRef, revisionRef, restoreOpenerRef, editorOpenerRef, focusResultRef,
  draft, epoch, range, loading, error, clarificationQuestion, clarificationAlternatives, selectedIndex,
}: OverlayWindow) {
  // Observe editor validation as well as result changes, and fit the physical desktop.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    const element = overlayRef.current;
    if (appWindow.label !== 'main' || !element) return;
    let disposed = false;
    let timer: number | undefined;
    const resize = () => {
      window.clearTimeout(timer);
      const revision = revisionRef.current;
      timer = window.setTimeout(async () => {
        const active = () => !disposed && revisionRef.current === revision;
        try {
          const monitor = await currentMonitor();
          if (!active()) return;
          const scale = monitor?.scaleFactor ?? 1;
          const maxHeight = monitor ? monitor.size.height / scale - 32 : window.screen.availHeight - 32;
          element.style.maxHeight = `${maxHeight - 2}px`;
          const height = Math.min(maxHeight, Math.max(100, element.scrollHeight + 2));
          await appWindow.setSize(new LogicalSize(480, height));
          if (!active() || !monitor) return;
          const position = await appWindow.outerPosition();
          if (!active()) return;
          const x = Math.max(monitor.position.x, Math.min(position.x, monitor.position.x + monitor.size.width - 480 * scale));
          const y = Math.max(monitor.position.y, Math.min(position.y, monitor.position.y + monitor.size.height - height * scale));
          if (x !== position.x || y !== position.y) await appWindow.setPosition(new PhysicalPosition(x, y));
        } catch (resizeError) {
          if (active()) console.error('Error resizing window:', resizeError);
        }
      }, 0);
    };
    const observer = new ResizeObserver(resize);
    for (const child of element.children) observer.observe(child);
    resize();
    return () => { disposed = true; window.clearTimeout(timer); observer.disconnect(); };
  }, [draft !== null, epoch, range, loading, error, clarificationQuestion, clarificationAlternatives]);

  useEffect(() => {
    if (draft === null && restoreOpenerRef.current) {
      restoreOpenerRef.current = false;
      const selector = editorOpenerRef.current?.classList.contains('edit-result') ? '.edit-result' : '.calendar-button';
      overlayRef.current?.querySelector<HTMLElement>(selector)?.focus();
    }
    if (draft === null && focusResultRef.current) {
      focusResultRef.current = false;
      overlayRef.current?.querySelector<HTMLElement>('.row.selected')?.focus();
    }
  }, [draft, epoch]);

  useEffect(() => {
    if (document.activeElement?.classList.contains('row')) {
      overlayRef.current?.querySelector<HTMLElement>('.row.selected')?.focus();
    }
  }, [selectedIndex]);
}
