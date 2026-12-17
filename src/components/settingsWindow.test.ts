// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { observeSettingsWindow } from './settingsWindow';

const app = vi.hoisted(() => ({
  label: 'main',
  setSize: vi.fn(() => Promise.resolve()),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => app,
  LogicalSize: class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it.each([['settings', 500], ['updater', 400]] as const)(
  'sizes the %s window to its current content and disconnects on cleanup',
  (label, width) => {
    app.label = label;
    const panel = document.createElement('div');
    panel.className = 'settings-container';
    document.body.append(panel);
    let height = 250;
    Object.defineProperty(panel, 'scrollHeight', { get: () => height });

    const observe = vi.fn();
    const disconnect = vi.fn();
    let resize!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe = observe;
      disconnect = disconnect;
    });

    const cleanup = observeSettingsWindow(label);
    expect(observe).toHaveBeenCalledExactlyOnceWith(panel);
    expect(app.setSize).toHaveBeenCalledExactlyOnceWith({ width, height });
    height = 360;
    resize();
    expect(app.setSize).toHaveBeenNthCalledWith(2, { width, height });
    cleanup?.();
    expect(disconnect).toHaveBeenCalledTimes(1);
  },
);

it('ignores a different window or a missing settings container', () => {
  app.label = 'main';
  const panel = document.createElement('div');
  panel.className = 'settings-container';
  document.body.append(panel);
  expect(observeSettingsWindow('settings')).toBeUndefined();
  panel.remove();
  app.label = 'updater';
  expect(observeSettingsWindow('updater')).toBeUndefined();
  expect(app.setSize).not.toHaveBeenCalled();
});
