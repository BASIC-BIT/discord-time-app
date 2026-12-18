// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Settings } from './Settings';

import { invoke } from '@tauri-apps/api/core';

const fake = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}), developer: true }));
const saved = {
  use_llm_parsing: true,
  slm_mode: 'local',
  global_hotkey: 'Ctrl+Shift+H',
  local_slm_enabled: true,
  local_slm_docker_image: 'custom/image:tag',
  deterministic_preflight: true,
};
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (command: string) => command === 'get_settings' ? { ...saved } : null),
  isTauri: () => true,
}));
vi.mock('../lib/developerSettings', () => ({ get DEVELOPER_SETTINGS() { return fake.developer; } }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: fake.openUrl }));
vi.mock('./HostedAccount', () => ({ HostedAccount: () => <section aria-label="Account" /> }));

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

it('shows release users a short list and saves hidden values untouched', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fake.developer = false;
  vi.mocked(invoke).mockClear();
  try {
    await act(async () => root.render(<Settings onClose={() => {}} />));

    const text = container.textContent ?? '';
    expect(text).toContain('Use cloud AI fallback');
    expect(text).toContain('Enable SLM parsing');
    expect(text).toContain('hosted model on RunPod');
    for (const hidden of ['SLM Parsing', 'Runtime:', 'Refresh', 'Start Local SLM', 'deterministic preflight', 'reference routing', 'routing comparisons']) {
      expect(text).not.toContain(hidden);
    }
    expect(container.querySelector('[aria-label="Account"]')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.map(call => call[0])).not.toContain('get_local_slm_status');

    const slmToggle = container.querySelector<HTMLInputElement>('input[aria-describedby="slm-parsing-help"]')!;
    await act(async () => slmToggle.click());
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Save Settings')!.click());

    const saveCall = vi.mocked(invoke).mock.calls.find(call => call[0] === 'save_settings');
    expect(saveCall?.[1]).toEqual({ settings: { ...saved, local_slm_enabled: false } });
    expect(vi.mocked(invoke).mock.calls.map(call => call[0])).not.toContain('get_local_slm_status');
  } finally {
    fake.developer = true;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
