# HammerOverlay

A desktop overlay application for quickly converting natural language time expressions into Discord timestamp formats.

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure Smart Fallback for desktop development:**
   Set `VITE_CONVEX_URL`, `VITE_CLERK_ISSUER`, and `VITE_CLERK_OAUTH_CLIENT_ID` in `.env.local` for your development relay. Sign in from the overlay to use the same Convex-to-Luna flow as the installed app. Basic parsing works without an account.

3. **Run in development mode:**
    ```bash
    npm run dev:desktop
    ```

    This starts the API through `tsx watch` on `127.0.0.1:8858`, waits for `/health`, then starts Tauri dev with `VITE_API_BASE_URL` and `VITE_API_KEY` pointed at that live-reloading API. Both desktop modes use the relay for OpenAI calls. Use the standalone eval and smoke scripts for direct provider experiments.

    To exercise RunPod's production routing in the dev watcher, configure its endpoint URL, model, and key in `api/.env` and set `TEMPORAL_FEATURE_PLAN_IR=true`, `TEMPORAL_PLAN_IR_ENDPOINT_API=chat`, `TEMPORAL_PLAN_IR_ENDPOINT_HOSTED=true`, and `TEMPORAL_PLAN_IR_ENDPOINT_WARMUP=true`. Set `TEMPORAL_PLAN_IR_ENDPOINT_PROMPT_FORMAT=chat` and `TEMPORAL_PLAN_IR_ENDPOINT_TIMEOUT_MS=15000` to match the shipped RunPod settings.

    If you are testing the local release executable instead, rebuild and restart its supervised parser child with:

    ```bash
    npm run reload:api
    ```

4. **Build for production:**
   ```bash
   npm run tauri build
   ```

## Usage

- **Global Hotkey:** Press `Ctrl+Shift+H` to open the overlay
- **Input:** Type a natural language time expression (e.g., "tomorrow at 2pm", "next Friday")
- **Choose or adjust:** Open the calendar button for a manual date/time, or activate a single timestamp result to adjust it. The editor uses your device timezone and preserves seconds. Apply previews the result; a separate Enter copies it. Cancel discards the draft, and **Use text** returns a manual result to parsing.
- **Navigate:** Use ↑/↓ arrows to see all 7 Discord timestamp formats
- **Copy:** Press Enter to copy the selected format to clipboard
- **Close:** Press Escape to close the overlay

## Discord Timestamp Formats

- **:d** - Short Date (07/05/2025)
- **:D** - Long Date (July 5, 2025)  
- **:t** - Short Time (9:30 AM)
- **:T** - Long Time (9:30:00 AM)
- **:f** - Short Date/Time (July 5, 2025 9:30 AM)
- **:F** - Long Date/Time (Saturday, July 5, 2025 9:30 AM)
- **:R** - Relative Time (in 2 hours)

## Features

- **Parsing** through the bundled local API, with RunPod available in hosted mode
- **Smart Fallback** through the signed-in Luna relay
- **Usage statistics** tracking in local SQLite database
- **Smart suggestions** based on your most-used formats
- **Global hotkey** support
- **Clipboard integration** for seamless workflow
- **Manual date/time picker** with seven previews, timezone offsets, and explicit daylight-saving choices; works without the parser API

## Desktop verification

On a supported Linux environment, run `npm run test:desktop -- --suite all` for
the actual Tauri app, bundled API, native keyboard/clipboard, and picker checks.
See [Linux setup, coverage, evidence, and qualification status](docs/linux-desktop-testing.md).
Shared desktop PR/merge validation uses native Linux evidence and coding-agent
visual review. The Escape keydown and WebDriver transport causes are fixed;
clean-checkout restoration passed all 32 native checks and all 12 runner boundary
tests in a fresh supported container. Hosted run
[39557777802](https://github.com/BASIC-BIT/discord-time-app/actions/runs/39557777802)
at head `4fb4a3a` passed offline tests, all 12 boundaries, all 32 native checks,
four readable recordings, empty cleanup error lists, evidence upload/download,
and cache save. Run
[39622968439](https://github.com/BASIC-BIT/discord-time-app/actions/runs/39622968439)
at head `4a53871` also passed Linux and Windows CI. The operating guide records
commands, source revisions, review limits, and retained failures.

The [installed Windows MSI checklist and result](docs/manual-picker-windows-smoke.md)
is **NOT RUN** because Windows access is unavailable. It tracks WebView2 and
Windows behavior that Linux cannot prove. The shared picker does not change
Windows packaging, so this limitation alone does not block its PR/merge.
`AGENTS.md` requires exact installed-MSI evidence for Windows-specific changes
before PR/merge and for every Windows release.

## Architecture

- **Frontend:** React + TypeScript + Vite
- **Backend:** Rust + Tauri plus bundled local Node API sidecar
- **Database:** SQLite for usage statistics
- **Parsing:** Basic parsing, optional Plan-IR endpoints, and the signed-in Luna relay
- **Clipboard:** Tauri clipboard plugin

## License

MIT License
