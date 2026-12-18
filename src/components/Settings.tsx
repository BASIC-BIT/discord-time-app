import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { observeSettingsWindow } from './settingsWindow';
import { HostedAccount } from './HostedAccount';
import { DEVELOPER_SETTINGS } from '../lib/developerSettings';

interface AppSettings {
  settings_schema_version: number;
  auto_start: boolean;
  global_hotkey: string;
  auto_close_on_focus_loss: boolean;
  auto_load_clipboard: boolean;
  use_llm_parsing: boolean;
  deterministic_preflight: boolean;
  discord_reference_routing: boolean;
  discord_reference_shadow: boolean;
  theme: string; // "dark", "light", "system"
  local_slm_enabled: boolean;
  local_slm_auto_start: boolean;
  local_slm_prewarm: boolean;
  local_slm_endpoint_base_url: string;
  local_slm_model: string;
  local_slm_launcher_path: string;
  local_slm_adapter_path: string;
  local_slm_docker_image: string;
  local_slm_startup_timeout_seconds: number;
  slm_mode: 'local' | 'hosted';
  hosted_slm_endpoint_base_url: string;
  hosted_slm_model: string;
  hosted_slm_api_key: string;
}

interface LocalSlmStatus {
  enabled: boolean;
  autoStart: boolean;
  ready: boolean;
  state: string;
  message: string;
  mode: 'local' | 'hosted';
  apiKeyConfigured: boolean;
  endpointBaseUrl: string;
  model: string;
  adapterPath: string;
  installRoot?: string;
  runtimeInstalled: boolean;
  adapterInstalled: boolean;
  dockerAvailable: boolean;
  dockerImage: string;
  dockerImageInstalled: boolean;
  adapterPackageUrl?: string;
  launcherPath?: string;
  lastOutput?: string;
}

const defaultSettings: AppSettings = {
  settings_schema_version: 2,
  auto_start: false,
  global_hotkey: "ctrl+shift+h",
  auto_close_on_focus_loss: false,
  auto_load_clipboard: true,
  use_llm_parsing: true,
  deterministic_preflight: false,
  discord_reference_routing: true,
  discord_reference_shadow: false,
  theme: "dark",
  local_slm_enabled: true,
  local_slm_auto_start: false,
  local_slm_prewarm: true,
  local_slm_endpoint_base_url: "http://127.0.0.1:8770/v1",
  local_slm_model: "qwen-temporal-ir-qwen35-08b-bf16-chat-range-format-infix-v22",
  local_slm_launcher_path: "",
  local_slm_adapter_path: "ml/temporal-ir/outputs/qwen-temporal-ir-qwen35-08b-bf16-chat-range-format-infix-v22-lora",
  local_slm_docker_image: "ghcr.io/basic-bit/discord-time-app-temporal-ir-qwen35:cuda12.8",
  local_slm_startup_timeout_seconds: 360,
  slm_mode: 'hosted',
  hosted_slm_endpoint_base_url: "",
  hosted_slm_model: "qwen-temporal-ir-qwen35-08b-bf16-chat-range-format-infix-v22",
  hosted_slm_api_key: "",
};

interface SettingsProps {
  onClose: () => void;
}

interface SlmStatusProps {
  slmStatus: LocalSlmStatus | null;
  hostedSelected: boolean;
  settingsDirty: boolean;
}

function SlmDetails({ slmStatus }: Pick<SlmStatusProps, 'slmStatus'>) {
  return (
    <>
      {slmStatus?.mode === 'hosted' && <div className="local-slm-detail">Endpoint: {slmStatus.endpointBaseUrl}</div>}
      {slmStatus?.mode === 'hosted' && <div className="local-slm-detail">Model: {slmStatus.model}</div>}
      {slmStatus?.mode !== 'hosted' && slmStatus?.installRoot && <div className="local-slm-detail">Install root: {slmStatus.installRoot}</div>}
      {slmStatus?.launcherPath && <div className="local-slm-detail">Launcher: {slmStatus.launcherPath}</div>}
      {slmStatus?.adapterPath && <div className="local-slm-detail">Adapter: {slmStatus.adapterPath}</div>}
      {slmStatus?.dockerImage && <div className="local-slm-detail">Docker image: {slmStatus.dockerImage}</div>}
    </>
  );
}

function SlmCheck({ label, ready, available = 'installed' }: {
  label: string;
  ready: boolean;
  available?: string;
}) {
  return <span className={ready ? 'local-slm-check-ok' : 'local-slm-check-missing'}>{label}: {ready ? available : 'missing'}</span>;
}

function SlmChecks({ slmStatus, hostedSelected }: Omit<SlmStatusProps, 'settingsDirty'>) {
  return (
    <>
      {slmStatus?.mode === 'hosted' && (
        <div className="local-slm-checks">
          <span className="local-slm-check-ok">Endpoint: configured</span>
          <SlmCheck label="API key" ready={slmStatus.apiKeyConfigured} available="configured" />
        </div>
      )}
      {slmStatus && slmStatus.mode !== 'hosted' && !hostedSelected && (
        <div className="local-slm-checks">
          <SlmCheck label="Runtime files" ready={slmStatus.runtimeInstalled} />
          <SlmCheck label="Model" ready={slmStatus.adapterInstalled} />
          {slmStatus.ready ? (
            <span className="local-slm-check-ok">Endpoint: ready</span>
          ) : (
            <>
              <SlmCheck label="Docker" ready={slmStatus.dockerAvailable} available="available" />
              <SlmCheck label="Image" ready={slmStatus.dockerImageInstalled} />
            </>
          )}
        </div>
      )}
    </>
  );
}

function SlmStatus({ slmStatus, hostedSelected, settingsDirty }: SlmStatusProps) {
  return (
    <div className={`local-slm-status local-slm-status-${slmStatus?.state ?? 'unknown'}`}>
      <div>
        <strong>Status:</strong> {slmStatus?.state ?? 'unknown'}
      </div>
      <div>{slmStatus?.message ?? 'Status has not loaded yet.'}</div>
      {hostedSelected && slmStatus?.mode === 'local' && !settingsDirty && (
        <div className="local-slm-detail">Hosted endpoint is not available (no URL and key in this build, or not https), so SLM parsing is off.</div>
      )}
      <SlmDetails slmStatus={slmStatus} />
      <SlmChecks slmStatus={slmStatus} hostedSelected={hostedSelected} />
      {settingsDirty && (
        <div className="local-slm-detail">Save settings before installing, pulling, or starting so those actions use the values shown here.</div>
      )}
    </div>
  );
}

// Release builds show a short Settings screen; development builds show everything.
function DeveloperOnly({ children }: { children: ReactNode }) {
  return DEVELOPER_SETTINGS ? <>{children}</> : null;
}

function ReleaseOnly({ children }: { children: ReactNode }) {
  return DEVELOPER_SETTINGS ? null : <>{children}</>;
}

export function Settings({ onClose }: SettingsProps) {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [persistedSettings, setPersistedSettings] = useState<AppSettings>(defaultSettings);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [slmBusy, setSlmBusy] = useState(false);
  const [slmStatus, setSlmStatus] = useState<LocalSlmStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const successTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Load settings on component mount
  useEffect(() => {
    loadSettings();
  }, []);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (successTimeoutRef.current) {
        clearTimeout(successTimeoutRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => observeSettingsWindow('settings'), [loading, error, success, slmStatus, slmBusy]);

  const loadSettings = async () => {
    try {
      setLoading(true);
      const loadedSettings = await invoke<AppSettings>('get_settings');
      setSettings(loadedSettings);
      setPersistedSettings(loadedSettings);
      if (DEVELOPER_SETTINGS) await refreshSlmStatus();
    } catch (err) {
      console.error('Failed to load settings:', err);
      setError('Failed to load settings. Using defaults.');
    } finally {
      setLoading(false);
    }
  };

  const refreshSlmStatus = async () => {
    try {
      const status = await invoke<LocalSlmStatus>('get_local_slm_status');
      setSlmStatus(status);
      return status;
    } catch (err) {
      console.error('Failed to load Local SLM status:', err);
      setSlmStatus({
        enabled: settings.local_slm_enabled,
        autoStart: settings.local_slm_auto_start,
        ready: false,
        state: 'unknown',
        message: 'Could not read SLM status.',
        mode: settings.slm_mode,
        apiKeyConfigured: false,
        endpointBaseUrl: settings.local_slm_endpoint_base_url,
        model: settings.local_slm_model,
        adapterPath: settings.local_slm_adapter_path,
        runtimeInstalled: false,
        adapterInstalled: false,
        dockerAvailable: false,
        dockerImage: settings.local_slm_docker_image,
        dockerImageInstalled: false,
      });
      return null;
    }
  };

  const runSlmAction = async (command: string, genericError: string) => {
    try {
      setSlmBusy(true);
      setError(null);
      const status = await invoke<LocalSlmStatus>(command);
      setSlmStatus(status);
      const loadedSettings = await invoke<AppSettings>('get_settings');
      setSettings(loadedSettings);
      setPersistedSettings(loadedSettings);
      if (status.state === 'failed') {
        setError(status.message);
      }
      return status;
    } catch (err) {
      console.error(`${command} failed:`, err);
      setError(genericError);
      return null;
    } finally {
      setSlmBusy(false);
    }
  };

  const installRuntimeFiles = async () => {
    await runSlmAction('install_local_slm_runtime_files', 'Failed to install Local SLM runtime files.');
  };

  const downloadLocalSlmModel = async () => {
    await runSlmAction('download_local_slm_model', 'Failed to download Local SLM model package.');
  };

  const pullDockerImage = async () => {
    await runSlmAction('pull_local_slm_docker_image', 'Failed to pull Local SLM Docker image.');
  };

  const startLocalSlm = async () => {
    try {
      setSlmBusy(true);
      setError(null);
      const status = await invoke<LocalSlmStatus>('start_local_slm');
      setSlmStatus(status);
      if (status.state === 'failed') {
        setError(status.message);
      }
    } catch (err) {
      console.error('Failed to start Local SLM:', err);
      setError('Failed to start Local SLM. Check Docker and model runtime settings.');
    } finally {
      setSlmBusy(false);
    }
  };

  const stopLocalSlm = async () => {
    try {
      setSlmBusy(true);
      setError(null);
      const status = await invoke<LocalSlmStatus>('stop_local_slm');
      setSlmStatus(status);
    } catch (err) {
      console.error('Failed to stop Local SLM:', err);
      setError('Failed to stop Local SLM.');
    } finally {
      setSlmBusy(false);
    }
  };

  const localSlmParserSettingsChanged = (nextSettings: AppSettings) => {
    return (
      persistedSettings.local_slm_enabled !== nextSettings.local_slm_enabled ||
      persistedSettings.local_slm_endpoint_base_url !== nextSettings.local_slm_endpoint_base_url ||
      persistedSettings.local_slm_model !== nextSettings.local_slm_model ||
      persistedSettings.slm_mode !== nextSettings.slm_mode ||
      persistedSettings.hosted_slm_endpoint_base_url !== nextSettings.hosted_slm_endpoint_base_url ||
      persistedSettings.hosted_slm_model !== nextSettings.hosted_slm_model ||
      persistedSettings.hosted_slm_api_key !== nextSettings.hosted_slm_api_key
    );
  };

  const settingsDirty = JSON.stringify(settings) !== JSON.stringify(persistedSettings);
  const slmActionDisabled = slmBusy || settingsDirty;
  const hostedSelected = settings.slm_mode === 'hosted';

  const saveSettings = async () => {
    try {
      setSaving(true);
      setError(null);
      const shouldRestartParser = localSlmParserSettingsChanged(settings);
      
      await invoke('save_settings', { settings });
      
      // Handle auto-start toggle (don't fail if this errors in dev mode)
      try {
        await invoke('toggle_autostart', { enable: settings.auto_start });
      } catch (autoStartError) {
        console.warn('Auto-start toggle failed (this is normal in development):', autoStartError);
        // Don't show this error to the user - settings still saved successfully
      }
      
      // Reload global shortcuts with new settings
      await invoke('reload_global_shortcuts');
      if (shouldRestartParser) {
        await invoke('restart_time_parser_service').catch((parserError) => {
          console.warn('Parser restart failed after Local SLM settings save:', parserError);
        });
      }
      setPersistedSettings(settings);
      // Release hides the Local SLM controls, so it neither polls nor starts the runtime from here.
      if (DEVELOPER_SETTINGS) {
        const status = await refreshSlmStatus();
        if (settings.local_slm_enabled && settings.local_slm_auto_start && status?.state !== 'ready' && status?.mode !== 'hosted') {
          void startLocalSlm();
        }
      }
      
      // Clear any existing timeout
      if (successTimeoutRef.current) {
        clearTimeout(successTimeoutRef.current);
      }
      
      setSuccess('Settings saved.');
      successTimeoutRef.current = setTimeout(() => setSuccess(null), 3000);
    } catch (err) {
      console.error('Failed to save settings:', err);
      setError('Failed to save settings. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleSettingChange = (key: keyof AppSettings, value: boolean | string | number) => {
    setSettings(prev => ({
      ...prev,
      [key]: value
    }));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    }
  };

  if (loading) {
    return (
      <div className="settings-container" onKeyDown={handleKeyDown} tabIndex={-1}>
        <div className="loading">Loading settings...</div>
      </div>
    );
  }

  return (
    <div className="settings-container" onKeyDown={handleKeyDown} tabIndex={-1}>
        <div className="settings-header">
          <h2>Settings</h2>
          <button className="close-button" onClick={onClose} aria-label="Close settings">
            ×
          </button>
        </div>

        <div className="settings-content">
          <HostedAccount />
          <div className="setting-group">
            <h3>Startup</h3>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.auto_start}
                onChange={(e) => handleSettingChange('auto_start', e.target.checked)}
              />
              <span>Start HammerOverlay automatically when Windows starts</span>
            </label>
          </div>

          <div className="setting-group">
            <h3>Global Hotkey</h3>
            <div className="setting-item">
              <label htmlFor="hotkey">Hotkey to show overlay:</label>
              <input
                type="text"
                id="hotkey"
                value={settings.global_hotkey}
                onChange={(e) => handleSettingChange('global_hotkey', e.target.value)}
                placeholder="e.g., ctrl+shift+h"
                className="hotkey-input"
              />
            </div>
          </div>

          <div className="setting-group">
            <h3>Behavior</h3>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.auto_close_on_focus_loss}
                onChange={(e) => handleSettingChange('auto_close_on_focus_loss', e.target.checked)}
              />
              <span>Auto-close when overlay loses focus</span>
            </label>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.auto_load_clipboard}
                onChange={(e) => handleSettingChange('auto_load_clipboard', e.target.checked)}
              />
              <span>Automatically load clipboard content when opening</span>
            </label>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.use_llm_parsing}
                aria-describedby="cloud-fallback-help"
                onChange={(e) => handleSettingChange('use_llm_parsing', e.target.checked)}
              />
              <span>Use cloud AI fallback</span>
            </label>
            <p className="setting-help" id="cloud-fallback-help">
              If the first parser can’t resolve a time, cloud fallback can send your expression, time zone, and reference time to Convex and OpenAI.{' '}
              <a className="account-link" href="https://hammeroverlay.basicbit.net/privacy.html" target="_blank" rel="noopener noreferrer"
                onClick={event => {
                  if (!isTauri()) return;
                  event.preventDefault();
                  void openUrl(event.currentTarget.href).catch(() => setError('Could not open the privacy policy.'));
                }}>Privacy policy</a>
            </p>
            <ReleaseOnly>
                <label className="setting-item">
                  <input
                    type="checkbox"
                    checked={settings.local_slm_enabled}
                    aria-describedby="slm-parsing-help"
                    // Release only offers the hosted model, so the toggle always means hosted.
                    onChange={(e) => setSettings(prev => ({ ...prev, local_slm_enabled: e.target.checked, slm_mode: 'hosted' }))}
                  />
                  <span>Enable SLM parsing</span>
                </label>
                <p className="setting-help" id="slm-parsing-help">
                  Sends harder times to HammerOverlay’s hosted model on RunPod.
                </p>
            </ReleaseOnly>
            <DeveloperOnly>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.deterministic_preflight}
                onChange={(e) => handleSettingChange('deterministic_preflight', e.target.checked)}
              />
              <span>Run deterministic preflight before AI parsing</span>
            </label>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.discord_reference_routing}
                onChange={(e) => handleSettingChange('discord_reference_routing', e.target.checked)}
              />
              <span>Use safe Discord timestamp reference routing</span>
            </label>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.discord_reference_shadow}
                disabled={!settings.discord_reference_routing}
                onChange={(e) => handleSettingChange('discord_reference_shadow', e.target.checked)}
              />
              <span>Record legacy-versus-safe routing comparisons</span>
            </label>
            </DeveloperOnly>
          </div>

          <DeveloperOnly>
          <div className="setting-group local-slm-group">
            <h3>SLM Parsing</h3>
            <p className="setting-help">
              The small language model proposes Temporal Plan-IR. HammerOverlay still validates and executes timestamps deterministically. Run it on this machine through Docker, or point the parser at a hosted endpoint.
            </p>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.local_slm_enabled}
                onChange={(e) => handleSettingChange('local_slm_enabled', e.target.checked)}
              />
              <span>Enable SLM parsing</span>
            </label>
            <div className="setting-item">
              <label htmlFor="slm-mode">Runtime:</label>
              <select
                id="slm-mode"
                value={settings.slm_mode}
                disabled={!settings.local_slm_enabled}
                onChange={(e) => handleSettingChange('slm_mode', e.target.value)}
              >
                <option value="local">Local Docker runtime</option>
                <option value="hosted">Hosted endpoint</option>
              </select>
            </div>
            {hostedSelected && (
              <>
                <div className="setting-item setting-item-column">
                  <label htmlFor="hosted-slm-endpoint">Hosted endpoint:</label>
                  <input
                    type="text"
                    id="hosted-slm-endpoint"
                    value={settings.hosted_slm_endpoint_base_url}
                    onChange={(e) => handleSettingChange('hosted_slm_endpoint_base_url', e.target.value)}
                    className="wide-input"
                    placeholder="https://slm.example.com/v1"
                  />
                  <p className="setting-help setting-help-compact">
                    OpenAI-compatible chat completions base URL. Must be https. Leave blank to use the built-in HammerOverlay endpoint.
                  </p>
                </div>
                <div className="setting-item setting-item-column">
                  <label htmlFor="hosted-slm-model">Hosted model:</label>
                  <input
                    type="text"
                    id="hosted-slm-model"
                    value={settings.hosted_slm_model}
                    onChange={(e) => handleSettingChange('hosted_slm_model', e.target.value)}
                    className="wide-input"
                  />
                </div>
                <div className="setting-item setting-item-column">
                  <label htmlFor="hosted-slm-api-key">API key:</label>
                  <input
                    type="password"
                    id="hosted-slm-api-key"
                    value={settings.hosted_slm_api_key}
                    onChange={(e) => handleSettingChange('hosted_slm_api_key', e.target.value)}
                    className="wide-input"
                    autoComplete="off"
                    placeholder="Leave blank to use the built-in key"
                  />
                </div>
              </>
            )}
            {!hostedSelected && (
            <>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.local_slm_auto_start}
                disabled={!settings.local_slm_enabled}
                onChange={(e) => handleSettingChange('local_slm_auto_start', e.target.checked)}
              />
              <span>Start the Local SLM automatically with HammerOverlay</span>
            </label>
            <label className="setting-item">
              <input
                type="checkbox"
                checked={settings.local_slm_prewarm}
                disabled={!settings.local_slm_enabled}
                onChange={(e) => handleSettingChange('local_slm_prewarm', e.target.checked)}
              />
              <span>Warm the model when the overlay opens</span>
            </label>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-endpoint">Endpoint:</label>
              <input
                type="text"
                id="local-slm-endpoint"
                value={settings.local_slm_endpoint_base_url}
                onChange={(e) => handleSettingChange('local_slm_endpoint_base_url', e.target.value)}
                className="wide-input"
                placeholder="http://127.0.0.1:8765/v1"
              />
            </div>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-model">Model:</label>
              <input
                type="text"
                id="local-slm-model"
                value={settings.local_slm_model}
                onChange={(e) => handleSettingChange('local_slm_model', e.target.value)}
                className="wide-input"
              />
            </div>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-launcher">Launcher script:</label>
              <input
                type="text"
                id="local-slm-launcher"
                value={settings.local_slm_launcher_path}
                onChange={(e) => handleSettingChange('local_slm_launcher_path', e.target.value)}
                className="wide-input"
                placeholder="Path to scripts/start-temporal-peft-server.ps1"
              />
              <p className="setting-help setting-help-compact">
                Use Install Runtime Files to prepare an app-data launcher for installed builds.
              </p>
            </div>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-adapter">Adapter path:</label>
              <input
                type="text"
                id="local-slm-adapter"
                value={settings.local_slm_adapter_path}
                onChange={(e) => handleSettingChange('local_slm_adapter_path', e.target.value)}
                className="wide-input"
              />
            </div>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-docker-image">Docker image:</label>
              <input
                type="text"
                id="local-slm-docker-image"
                value={settings.local_slm_docker_image}
                onChange={(e) => handleSettingChange('local_slm_docker_image', e.target.value)}
                className="wide-input"
              />
            </div>
            <div className="setting-item setting-item-column">
              <label htmlFor="local-slm-timeout">Startup timeout seconds:</label>
              <input
                type="number"
                id="local-slm-timeout"
                min="30"
                max="900"
                value={settings.local_slm_startup_timeout_seconds}
                onChange={(e) => handleSettingChange('local_slm_startup_timeout_seconds', Number(e.target.value))}
                className="number-input"
              />
            </div>
            </>
            )}
            <SlmStatus slmStatus={slmStatus} hostedSelected={hostedSelected} settingsDirty={settingsDirty} />
            <div className="local-slm-actions">
              <button className="secondary-button" onClick={() => void refreshSlmStatus()} disabled={slmBusy}>
                Refresh
              </button>
              {!hostedSelected && (
              <>
              <button className="secondary-button" onClick={installRuntimeFiles} disabled={slmActionDisabled}>
                Install Runtime Files
              </button>
              <button className="secondary-button" onClick={downloadLocalSlmModel} disabled={slmActionDisabled || !slmStatus?.adapterPackageUrl}>
                Download Model
              </button>
              <button className="secondary-button" onClick={pullDockerImage} disabled={slmActionDisabled || !settings.local_slm_docker_image}>
                Pull Docker Image
              </button>
              <button className="secondary-button" onClick={startLocalSlm} disabled={slmActionDisabled || !settings.local_slm_enabled}>
                {slmBusy ? 'Working...' : 'Start Local SLM'}
              </button>
              <button className="secondary-button" onClick={stopLocalSlm} disabled={slmBusy}>
                Stop
              </button>
              </>
              )}
            </div>
          </div>
          </DeveloperOnly>

          <div className="setting-group">
            <h3>Appearance</h3>
            <div className="setting-item">
              <label htmlFor="theme">Theme:</label>
              <select
                id="theme"
                value={settings.theme}
                onChange={(e) => handleSettingChange('theme', e.target.value)}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">Use System Default</option>
              </select>
            </div>
          </div>
        </div>

        <div className="settings-footer">
          <button
            className="cancel-button"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            className="save-button"
            onClick={saveSettings}
            disabled={saving}
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>

        {/* Toast Messages */}
        {success && (
          <div className="toast toast-success">
            {success}
          </div>
        )}
        {error && (
          <div className="toast toast-error">
            {error}
          </div>
        )}
    </div>
  );
}
