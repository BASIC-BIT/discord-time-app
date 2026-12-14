# Desktop development

The Windows launcher starts the API with `tsx watch`, waits for `http://127.0.0.1:8858/health`, then starts Tauri with the matching `VITE_API_BASE_URL` and `VITE_API_KEY`. The app uses React, TypeScript and Vite for the overlay, Rust and Tauri for native controls, a Node API for parsing and SQLite for local usage statistics.

## Hosted parsing

Basic parsing and the calendar work without hosted credentials. To test the smart fallback, configure the [Convex relay](temporal-fallback-relay-design.md) and set `VITE_CONVEX_URL`, `VITE_CLERK_ISSUER` and `VITE_CLERK_OAUTH_CLIENT_ID` in an ignored `.env.local` at the repository root. The development and installed apps use the same relay. Keep provider keys out of the frontend.

To exercise RunPod from the development API, set the endpoint URL, model and key in `api/.env` along with the shipped routing settings.

```dotenv
TEMPORAL_FEATURE_PLAN_IR=true
TEMPORAL_PLAN_IR_ENDPOINT_API=chat
TEMPORAL_PLAN_IR_ENDPOINT_HOSTED=true
TEMPORAL_PLAN_IR_ENDPOINT_WARMUP=true
TEMPORAL_PLAN_IR_ENDPOINT_PROMPT_FORMAT=chat
TEMPORAL_PLAN_IR_ENDPOINT_TIMEOUT_MS=15000
```

Use the [evaluation scripts](temporal-evals.md) for provider experiments.

## Build and test

- `npm test` runs the routing, manual picker, relay, release configuration and API tests.
- `npm run reload:api` rebuilds and restarts the supervised parser for a local release executable.
- `npm run tauri:build` builds the desktop app.
- `npm run test:desktop -- --suite all` runs the [Linux desktop suite](linux-desktop-testing.md) in a supported environment.

The [Windows checklist](manual-picker-windows-smoke.md) covers installed MSI behavior. Follow [the repository guidance](../AGENTS.md) for Windows-specific changes and releases.

## Timestamp formats

The desktop app previews the seven formats below. The website also supports `s` and `S` for compact date and time.

| Code | Display |
| --- | --- |
| `d` | Short date |
| `D` | Long date |
| `t` | Time |
| `T` | Time with seconds |
| `f` | Date and time |
| `F` | Date and time with weekday |
| `R` | Relative time |

## Desktop icon

Edit [public/hammer.svg](../public/hammer.svg). The web view and README use this file directly. The executable and tray use [icon.ico](../src-tauri/icons/icon.ico).

Run `npm run tauri -- icon public/hammer.svg --output src-tauri/target/icon-preview` to build the icon set. Copy the matching files into [src-tauri/icons](../src-tauri/icons/). Keep the other platforms' extra output in the target directory. Run `npm run test:release-config` to check the bundled PNG sizes, the ICNS file length, and the Windows bundle and tray paths. The test also checks all six Windows sizes and the SHA-256 of the verified icon. An intentional artwork change will fail the hash check until you verify the new MSI.

### Check the installed Windows icon

Close any running routing smoke app before testing alongside the release. The two test builds share port `8858` and a single-instance ID. From the repository root in PowerShell, copy the [routing smoke configuration](../src-tauri/tauri.routing-smoke.conf.json) with a separate product name and app ID. This keeps the release icon paths.

```powershell
$config = Get-Content -Raw src-tauri/tauri.routing-smoke.conf.json | ConvertFrom-Json
$config.productName = 'HammerOverlay Icon Check'
$config.identifier = 'com.hammer-overlay.icon-check-1214'
$override = Join-Path $env:TEMP 'tauri.icon-check.json'
$config | ConvertTo-Json | Set-Content -Encoding ascii -LiteralPath $override
npm run tauri -- build --config $override --features routing-smoke --bundles msi
```

Install the **HammerOverlay Icon Check** MSI from `src-tauri/target/release/bundle/msi`. Before the first launch, create `%APPDATA%\com.hammer-overlay.icon-check-1214\settings.json` in a fresh test profile with the following settings. They give the test app its own shortcut and disable automatic clipboard loading and hosted parsing.

```json
{
  "settings": {
    "settings_schema_version": 2,
    "global_hotkey": "ctrl+alt+shift+f11",
    "auto_start": false,
    "auto_load_clipboard": false,
    "use_llm_parsing": false,
    "local_slm_enabled": false,
    "local_slm_auto_start": false,
    "local_slm_prewarm": false,
    "slm_mode": "local"
  }
}
```

Launch **HammerOverlay Icon Check** from the Start menu. Check the installed executable, shortcuts and small tray icon. Quit and uninstall only the test app when done.

After checking the new artwork in Windows, run `(Get-FileHash src-tauri/icons/icon.ico -Algorithm SHA256).Hash.ToLowerInvariant()` in PowerShell. Update `verifiedIconSha256` in [the icon test](../scripts/check-desktop-icon.test.mjs) with that value, then rerun `npm run test:release-config`.
