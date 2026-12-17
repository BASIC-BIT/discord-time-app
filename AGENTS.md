# Repo Agent Guidance

## Temporal Parsing Product Invariants

- Hotkey readiness matters more than backend elegance: when the overlay hotkey is pressed, any local or hosted model path should begin warming immediately so it is ready by the time the user finishes typing.
- User-visible temporal parsing should return within 5 seconds as a product-level SLO. Engineer the architecture around that target with prewarm, warm-start, validation, fallback, and latency measurement, but do not treat 5 seconds as a mandatory bail-out cutoff unless a specific code path needs a safety guard.
- Accuracy is non-negotiable: wrong singular timestamp answers are worse than clarification, no-plan, or fallback. Required evals must pass before changing parser defaults.
- Cost and complexity are product constraints. The hosted temporal-model budget is an absolute maximum of `$50/month`; do not choose 24/7 warm GPU workers, min replicas, or always-on containers as a default. Use scale-to-zero, parked-on-demand, hotkey prewarm, warm-start caching, measurement, and fallback unless the user explicitly approves a higher spend.
- Do not add routers, model services, warm pools, or provider abstractions unless measured evals show lower latency, lower wrong-answer risk, or materially lower operating cost within the `$50/month` cap.

Promotion note: chat-level product targets promoted to repo `AGENTS.md`; current tier was chat/session memory, target tier is repo guidance, reason is repeated high-cost parser optimization decisions, over-promotion cost is five visible bullets for all repo agents, demotion path is moving details back to `docs/temporal-ml-experiment-plan.md`, verification signal is future parser work preserving the 5-second SLO and eval-first default changes.

## Local Temporal SLM Deployment

- Use `scripts/start-temporal-peft-server.ps1` as the canonical local deployment command. It serves the current local adapter at `http://127.0.0.1:8770/v1`, prewarms by default, and uses the Docker bf16/chat Qwen3.5 path. Port `8765` is occupied by the local VRChat MCP service on the primary development machine; do not use port `8000` because other local Python/FastAPI tools can occupy it.
- Keep `api/.env` aligned with `docs/temporal-local-model-deployment.md` when changing the deployed adapter or endpoint port.
- Windows-specific installer, updater, runtime, native integration, local SLM launcher, and installed-path changes require smoke evidence from the exact installed MSI before PR/merge. Every Windows release requires that evidence. Local SLM runtime changes must verify that installed Settings can find or clearly require the launcher/runtime path.

Promotion note: local deployment convention promoted from chat/session memory to repo guidance on 2026-06-02; reason is repeated local port/WSL ambiguity during model deploys, over-promotion cost is two bullets, demotion path is relying only on `docs/temporal-local-model-deployment.md` if the workflow stabilizes enough, verification signal is future agents using `127.0.0.1:8765` and the launcher without rediscovering WSL IP/port behavior.

Promotion note: installed-app smoke-test gate added on 2026-06-13 after v0.1.2 exposed a Local SLM Runtime UI that was CI-green but untested in the installed MSI path and reported `not_configured` without a bundled launcher/runtime. Current tier was chat-level correction, target tier is repo guidance, reason is preventing repeated desktop packaging misses, over-promotion cost is an installed-MSI gate for Windows-specific work and Windows releases, demotion path is moving details to a release checklist if this becomes noisy, verification signal is Windows-specific PRs and Windows releases including exact installed-app smoke evidence. Scope clarified on 2026-10-21 for Linux cloud containers; the v0.1.2 launcher failure remains the reason for this gate.

## Linux cloud desktop validation

- Use [the Linux desktop operating guide](docs/linux-desktop-testing.md) for maintained setup, commands, evidence, and current blockers. A real Tauri Linux cloud-container run covering shared UI, native API, SQLite, clipboard, hotkey, and layout, with screenshots, finalized video, and coding-agent review, is sufficient PR/merge validation for shared desktop behavior. Linux cannot prove WebView2, MSI, or Windows-specific behavior.
- For UI changes, show a few representative screenshots inline in the PR description or deliver them directly for user review. Reuse native smoke captures; a ZIP artifact alone is not a visual preview. If committing selected PNGs, embed commit-pinned URLs and identify the source run and platform. Keep full captures and videos in the linked CI artifact.
- Shared picker/UI work that does not change Windows packaging may record installed Windows smoke as `NOT RUN` with its platform limitation; this alone does not block PR/merge. Apply the exact installed-MSI gate above to Windows-specific changes and Windows releases.
- After a causal fix, run the targeted regression and relevant full smoke suite. For lifecycle changes, justify a small repeat sample using the affected transitions. Preserve failures, stop on failure, and use no silent retries or arbitrary fixed passing streak.
- Prove restoration with maintained setup and a clean checkout in a fresh supported container. Explicit dependency caches are allowed; chat scratch runtime/sysroot files are not. A newly created managed task is not a separate acceptance gate.

## Temporal SLM Training Jobs

- Do not run long Temporal SLM LoRA/PEFT training as a foreground shell command that blocks the session. Start it detached and continue useful research, docs, eval preparation, or status monitoring while the GPU works.
- Use `scripts/start-temporal-ir-training-container.ps1` for current Qwen3.5 CUDA/Unsloth training jobs. Example start: `powershell -ExecutionPolicy Bypass -File scripts\start-temporal-ir-training-container.ps1 -AdapterName "qwen-temporal-ir-qwen35-08b-bf16-chat-next-lora" -PromptFormat chat -NoLoadIn4Bit`.
- Use the same container script for status/log tailing. Example status: `powershell -ExecutionPolicy Bypass -File scripts\start-temporal-ir-training-container.ps1 -AdapterName "qwen-temporal-ir-qwen35-08b-bf16-chat-next-lora" -Status -Tail 40`.
- `scripts/start-temporal-ir-training.ps1` is the legacy WSL venv lane. It now resolves the current repo root into WSL instead of assuming a D-drive checkout; do not hardcode `D:\bench` paths in new training or staging commands.
- The async launchers write `.log`, `.pid`, or container logs under ignored `api/reports/temporal-ml/`. Treat those as local experiment artifacts, not durable source. If a one-off manual WSL `nohup` command is unavoidable, avoid unescaped PowerShell `$!` / `$(...)` expansion; prefer the launcher script instead.

Promotion note: async training convention promoted from chat/session memory to repo `AGENTS.md` on 2026-06-02 after a foreground WSL training call blocked the session; current tier was chat/session memory, target tier is repo guidance, reason is preventing repeated shell blocking during multi-minute or multi-hour GPU jobs, over-promotion cost is four visible bullets, demotion path is moving details back to `docs/temporal-local-model-deployment.md` if the script becomes self-explanatory, verification signal is future training work using detached jobs plus `.pid`/`.log` status instead of blocking the main shell.

## Temporal SLM Experiment Discipline

- The local Temporal SLM path is intentionally experimental. When deterministic preflight is disabled, that is usually deliberate: the goal is to exercise the SLM's generalization and failure modes, not to make the immediate example pass by bypassing the SLM.
- Do not respond to an SLM miss by automatically adding a deterministic runtime shim, post-hoc override, or fuzzy matching rule. First classify the miss, preserve the failing example, add or adjust Plan-IR training/eval rows, and report whether retraining or model-family comparison is the right next experiment.
- Deterministic code is still valuable, but keep it in its lane: explicit syntax with a stable product rule, calendar/timezone arithmetic, validation, formatting, and execution of SLM-emitted Plan-IR. Do not move semantic interpretation, typo recovery, shorthand expansion, or arbitrary natural-language mapping into deterministic code just to improve one eval or screenshot.
- Evals are measurement, not a command to hill-climb forever. Not every runner/permutation must be 100%. Required evals gate parser default changes and releases; diagnostic evals expose baselines, regressions, latency, cost, and failure classes so we know whether an experiment is improving.
- Preserve runnable baselines and feature-flagged permutations: deterministic-only, SLM-only, LLM-only, and valid cascades should be comparable where the current architecture supports them. Include active feature flags, model identity, and endpoint details in eval output or logs so changes can be compared and rolled back.
- If the user gives an arbitrary failing temporal phrase while SLM experimentation is active, treat it as research signal. The correct stopping point may be a documented failure plus proposed data/training/model next steps, not a code patch that hides the failure behind deterministic fallback.

Promotion note: SLM experiment discipline promoted from chat/session memory to repo `AGENTS.md` on 2026-06-02; source is the user's explicit correction after a proposed bare-number deterministic guard plus `basics-agentic-dogfooding/docs/agentic/autoresearch-eval-loop.md`; current tier was chat/session memory, target tier is repo guidance, reason is preventing repeated agent hill-climbing that invalidates the SLM experiment, over-promotion cost is six visible bullets for all repo agents, demotion path is moving the longer experimental-loop detail to `docs/temporal-ml-experiment-plan.md` if this becomes too noisy, verification signal is future SLM misses being handled with data/eval/training or documented experiment decisions before deterministic bypasses are added.

## Code quality ratchet

[The PR check](.github/workflows/code-quality.yml) compares authored JavaScript and TypeScript,
including tests, with the merge base. [Repository policy](quality-ratchet.json) sets the file
limit at 1,000 lines, both complexity limits at 15 and duplication at 8 lines and 50 tokens.

Follow the [refactor guide](https://github.com/BASIC-BIT/quality-ratchet/blob/394db0993b260c864603507c87fad991512d2d63/.agents/skills/quality-refactor/SKILL.md)
when a check flags a change. For a file at 1,000 lines or more, split by responsibility and
keep each resulting file below 800 lines. Preserve case names and assertions when sharing
fixtures. Use the [pinned CLI](https://github.com/BASIC-BIT/quality-ratchet/blob/394db0993b260c864603507c87fad991512d2d63/docs/local-use.md)
to run `report-refactors` on committed code or `check` on a local change.
