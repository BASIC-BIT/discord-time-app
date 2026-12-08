// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Settings } from './Settings';

const fake = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (command: string) => command === 'get_settings' ? {
    use_llm_parsing: true,
    slm_mode: 'hosted',
    global_hotkey: 'Ctrl+Shift+H',
  } : null),
  isTauri: () => true,
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: fake.openUrl }));
vi.mock('./HostedAccount', () => ({ HostedAccount: () => null }));

it('describes cloud fallback and opens the privacy policy in the browser', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(<Settings onClose={() => {}} />));

    const toggle = container.querySelector<HTMLInputElement>('input[aria-describedby="cloud-fallback-help"]');
    expect(toggle?.checked).toBe(true);
    const help = container.querySelector('#cloud-fallback-help');
    expect(help?.textContent).toContain('Convex and OpenAI');
    const link = help!.querySelector('a')!;
    expect(link.textContent).toBe('Privacy policy');

    await act(async () => link.click());

    expect(fake.openUrl).toHaveBeenCalledExactlyOnceWith('https://hammeroverlay.basicbit.net/privacy.html');
    expect(toggle?.checked).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
