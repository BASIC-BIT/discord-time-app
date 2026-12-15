# Backend API Setup Guide

The backend API has been integrated to resolve the security issue of exposing OpenAI API keys in the frontend.

## Quick Start

### 1. Backend Setup

Navigate to the API directory and set up environment variables:

```bash
cd api
cp .env.example .env
```

Edit `.env` and configure:
- `OPENAI_API_KEY`: optional OpenAI API key for agent-assisted parsing
- `STATIC_API_KEY`: API key for frontend authentication, defaulting to `STATIC_KEY_123` for local QA
- `TEMPORAL_FEATURE_PLAN_IR`: optional experimental structured plan/action-list parser, defaulting to `false`
- `TEMPORAL_FEATURE_DISCORD_REFERENCE_ROUTING`: enables complete-consumption timestamp-reference routing; semantic transformations are model-interpreted Plan-IR and fail closed when no model path is available, defaulting to `true`
- `TEMPORAL_FEATURE_DISCORD_REFERENCE_SHADOW`: records legacy-versus-classifier decision metadata without retaining prose, defaulting to `false`
- `TELEMETRY_HMAC_KEY` and `TELEMETRY_HMAC_KEY_ID`: keyed, rotatable input fingerprints; production should not reuse the local API key
- `TELEMETRY_RETENTION_DAYS`: metadata and keyed-fingerprint retention window, defaulting to 30 days
- `TEMPORAL_MODEL_*_USD_*`: current provider/model prices used by `/stats` for token-cost and 30-day spend projections

### 2. Install Dependencies & Run

```bash
cd api
npm install
npm run dev
```

The API will start on http://127.0.0.1:8857

### 3. Frontend Configuration

In Tauri desktop builds, HammerOverlay asks the Rust runtime for local parser service credentials, so a bundled `VITE_API_KEY` is not required. The Rust runtime generates a per-install local API key under the app data directory and passes it to the bundled sidecar API. For browser-only development or preview, update `.env` if you are not using the local defaults:

```env
VITE_API_BASE_URL=http://127.0.0.1:8857
VITE_API_KEY=STATIC_KEY_123
```

### 4. Run the Frontend

```bash
npm run start
```

The desktop build bundles the parser and its JavaScript dependencies into `api/dist/index.js`. It ships Node, the native SQLite addon, a CommonJS package marker and third-party notices alongside that file. Keep `node_modules` out of the installer. Windows Installer has to track and remove each file during upgrades.

From the repository root, run `npm run build:desktop` and then `npm --prefix api run test:sidecar`. The test copies the staged parser outside the checkout and runs it with its own Node executable, a temporary database and local test endpoints. To check an extracted MSI, append `-- "C:\path\to\HammerOverlay\api"` to the test command.

At runtime, the app starts the bundled sidecar API when the local parser service is not already healthy. Debug builds may use `HAMMEROVERLAY_API_ENTRYPOINT` or `HAMMEROVERLAY_NODE` to override the entrypoint or Node executable during development. Release builds ignore those development overrides unless `HAMMEROVERLAY_ALLOW_DEV_API_OVERRIDES=1` is set.

OpenAI and Langfuse secrets are not bundled. For local development, the launcher forwards values from `api/.env` when present. Installed builds need those values supplied through environment/config until a Settings UI for parser credentials exists.

On Windows, a user-scoped `OPENAI_API_KEY` is the shared local credential source
for development, evals, tests, and newly launched installed builds. An
`api/.env` assignment remains a per-checkout override. Store only
`OPENAI_API_KEY=<value>`—a raw key without the variable name is ignored by
dotenv—and never add the value to `.env.example`, tracked configuration, logs,
or reports.

### Local SLM Runtime

The Settings window has a **Local SLM Runtime** section for the fine-tuned Temporal Plan-IR model. It is disabled by default. When enabled, HammerOverlay injects the local Plan-IR endpoint configuration into the bundled parser sidecar before startup, so saving Local SLM settings restarts the local parser service.

Default runtime values:

- Endpoint: `http://127.0.0.1:8770/v1`
- Model: `qwen-temporal-ir-qwen35-08b-bf16-chat-range-format-infix-v22`
- Adapter: `ml/temporal-ir/outputs/qwen-temporal-ir-qwen35-08b-bf16-chat-range-format-infix-v22-lora`
- Docker image: `ghcr.io/basic-bit/discord-time-app-temporal-ir-qwen35:cuda12.8`

Installed MSI builds use the Settings actions to prepare the local runtime: `Install Runtime Files` copies bundled lightweight launch/server files into app data, `Download Model` retrieves the adapter package, and `Pull Docker Image` installs the serving backend. The model package must be published at the URL configured in `src-tauri/src/lib.rs` before installed-app smoke can pass. The SLM only proposes Temporal Plan-IR; schema validation, calendar arithmetic, and final timestamp rendering stay deterministic.

## How It Works

1. **Frontend** sends time parsing requests to the backend API
2. **Desktop runtime** supplies per-install local API credentials when running inside Tauri
3. **Sidecar API** runs from bundled Node/runtime resources
4. **Backend** securely handles OpenAI API calls when configured
5. **Response** includes parsed epoch, format suggestion, and confidence
6. **Security** - OpenAI API key never exposed to client

## API Endpoints

- `POST /parse` - Parse natural language time expressions
  - Headers: `x-api-key`, `x-api-version: 1`
  - Body: `{ text: string, tz?: string }`
  - Response: `{ epoch: number, suggestedFormatIndex: number, confidence: number, method: string }`

- `GET /health` - Health check endpoint

## Production Deployment

For production, deploy the backend API separately:
- Use Docker: `docker-compose up -d`
- Update `VITE_API_BASE_URL` to production URL
- Use environment-specific API keys

## Troubleshooting

- For Tauri, check `time-parser-api.out.log` and `time-parser-api.err.log` under the app data directory
- For Local SLM startup, verify Docker/WSL GPU prerequisites and check that `GET http://127.0.0.1:8765/v1/models` returns the configured model
- For development overrides, check that `api/dist/index.js` exists and `node` is on PATH, or set `HAMMEROVERLAY_API_ENTRYPOINT` / `HAMMEROVERLAY_NODE`. In release builds, also set `HAMMEROVERLAY_ALLOW_DEV_API_OVERRIDES=1` if you intentionally want to bypass the bundled sidecar.
- For browser-only development, ensure backend is running before starting frontend
- Check API key matches in both `.env` files when not using Tauri runtime credentials
- Verify CORS is properly configured for your domain
