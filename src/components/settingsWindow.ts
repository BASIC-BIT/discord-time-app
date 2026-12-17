import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';

const windowWidths = { settings: 500, updater: 400 };

export function observeSettingsWindow(label: keyof typeof windowWidths) {
  const width = windowWidths[label];
  const appWindow = getCurrentWindow();
  if (appWindow.label !== label) return;

  const container = document.querySelector('.settings-container');
  if (!container) return;

  const resize = () => {
    appWindow.setSize(new LogicalSize(width, container.scrollHeight)).catch(console.error);
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  return () => observer.disconnect();
}
