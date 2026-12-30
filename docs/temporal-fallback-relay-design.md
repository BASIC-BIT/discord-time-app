# Temporal fallback relay

HammerOverlay uses Clerk for sign-in and Convex for the guest and signed-in temporal action and usage records. The action calls OpenAI directly with `gpt-6-luna`. Responses requests use low reasoning for both guest and signed-in requests. The relay and its quotas run in Convex.

Deploy the Convex functions before releasing the desktop client that calls them. This relay replaces the earlier Lambda and Convex AI Gateway proposals.

## What users get

The hotkey starts the RunPod warmup. Once the desktop confirms that cloud fallback is enabled, it also asks Convex to load the relay. This request carries no expression, clipboard content, account token or install ID. The overlay can start parsing immediately, even if the relay is slow or unavailable.

After a typed edit clears the debounce, the desktop asks for a sign-in token alongside the local parse. The [native token cache](../src-tauri/src/hosted_auth.rs) reuses a token with more than 60 seconds left. It serializes refreshes and checks the cache again under the lock. Without a stored refresh credential, a cache miss returns signed out without contacting Clerk.

Only an eligible local failure starts the signed-out guest availability query. The query carries no expression or install ID and runs during any remaining idle wait. Superseding the edit cancels its fetch. A local result skips the query. Clipboard preload skips preparation. [Native settings](../src-tauri/src/lib.rs) supply a boolean `use_llm_parsing` even for older profiles, defaulting to `true` when the stored field is absent. If the desktop cannot load a valid preference, it keeps the relay off for that open.

Luna runs only if parsing fails during warmup or a ready RunPod returns a rejected plan. The one-second idle period starts at the last edit, so the initial debounce and parsing time count toward it. A local result or clarification ends the request. Model answers pass schema and deterministic execution checks. OpenAI instant answers also receive a separate final semantic check. Ranges rely on range execution and reference guards.

Cloud fallback waits for at least one second of idle input, discards superseded text before making a request, and is unavailable when the build has no relay URL. Convex's maintained rate-limiter component allows ten calls per minute per identity, with capacity for three immediate calls so an early prefix cannot consume the only token. Throttle and outage states show the relay diagnosis and offer an explicit retry where useful. The signed-in pool retains its shared refill and an immediate capacity of 100 requests. While guest access is enabled, Convex caps each account at 25 signed-in requests per UTC day. An account that reaches its individual cap can use the guest allowance if it sends a valid install ID and its input fits the guest limit. The client sends its install ID only for guest requests or after the relay returns an individual account cap rejection before model work. Guest overflow still appears in the account's usage. The shared signed-in limit and the short burst limit stay within their own pool. Deployments with guest access disabled use the original signed-in limits. Enabling guests applies the 25-request cap to all signed-in clients. Version 0.1.11 and later supply the install ID required for guest overflow. Earlier versions show the account quota message and wait until the quota resets. Exhaustion recovers gradually instead of locking everyone out until a daily boundary. It counts an attempt before model work, including attempts that later fail or time out. This bounds rapid repeats and account multiplication without a budget ledger. Client cancellation still cannot cancel work already running in Convex.

Settings and the inline fallback prompt offer Sign in with browser. Clerk's public OAuth device grant opens the default browser, where Google and other configured sign-in methods work. The overlay shows the confirmation code and supports cancellation and retry. Approval automatically resumes the original parse. Local parsing works without an account.

The Windows native process stores the refresh credential in Windows Credential Manager and keeps identity tokens in memory. Restarting silently refreshes the session. Credentials are isolated by app instance and OAuth client. Sign out removes the local credential and requests provider revocation when discovery advertises it. It does not sign the user out of their browser.

Guest requests have a 1,024-character input limit, a burst of 10 that refills at 10 per minute, 100 requests per install per UTC day, and 10,000 guest requests per UTC day. Each install saves a random UUID. A caller can replace its UUID, so Convex also caps the shared guest burst at 100 requests and refills it at 10,000 per day. A second shared throttle refills at the configured monthly allowance over 31 days. The exact UTC daily and monthly counters cap total demand. Convex retries confirmed, rolled-back admission conflicts with short staggered delays and returns a temporary throttle if contention persists. Convex clears per-install counters after two days of inactivity. Signed-in accounts use separate quotas.

Set the server-only Convex variable `GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT` to enable guests. An unset value or zero disables guest access. The desktop makes a best-effort availability check without sending an expression or install ID. Convex checks the switch again during admission before any provider call. The monthly value cannot exceed 310,000, the most the daily limit could allow in one month. Convex admits at most that many guest requests per UTC month, including failed or cancelled attempts. Set this value from the budget remaining after RunPod and signed-in traffic, using a conservative maximum Luna cost per admitted request at the selected tier. Count up to four paid requests per parse across Responses and Decisions, each with a 64 KiB request-body limit. Responses also has a 2,048-token output cap. Decisions returns typed answers. Guest metrics contain outcome, token counts, and the remaining monthly allowance without an account, install ID, or input text.

### Guest production rollout

Guest fallback runs automatically while cloud fallback is enabled in Settings. Settings explains what is sent to Convex and OpenAI and links to the public privacy policy. Update the public policy to describe Settings and automatic guest fallback when shipping this change. Version 0.1.11 asks for one-time approval. Its Not now action dismissed that attempt without saving a preference. After updating, the saved Settings toggle controls cloud fallback. A guest install must be able to persist its random quota ID. If it cannot, the overlay offers browser sign-in and leaves local parsing available.

Before publishing or enabling guest access in production, update the public privacy policy to describe signed-out fallback, the expression, time zone and reference time sent to Convex and OpenAI, and the random per-install quota ID. Verify the policy and disclosure from the release build and smoke-test bare Easter signed out in the exact Windows MSI. Document the production allowance and verify that deployment before publishing. Merging the implementation does not enable the production allowance.

### Browser sign-in journey

```mermaid
flowchart TD
    O[Overlay fallback prompt] --> S[Sign in with browser]
    A[Settings Account] --> S
    S --> C[App requests device code and opens default browser]
    C --> B[User signs in and approves HammerOverlay]
    B --> P[Native polling receives tokens]
    P --> R[Save refresh credential securely and resume parsing]
    C --> E[Cancel, decline, or code expires]
    E --> T[Show retry; local parsing remains available]
```

```mermaid
flowchart TD
    H[Hotkey] --> W[Prewarm RunPod immediately]
    H --> S{Cloud fallback enabled?}
    S -->|Yes| P[Warm relay without sending text]
    S -->|No or unknown| L[Skip relay warmup and fallback]
    H --> D[Deterministic parsing while warming]
    D -->|Success or clarification| R[Display result]
    D -->|Eligible failure| I[Wait for any time left in the one-second idle period]
    I -->|Still current and allowed| C[Convex checks guest or account limits]
    C --> O[OpenAI Luna with low reasoning]
    O --> V[Execute and validate Plan-IR]
    V --> R
```

## Implementation

- The anonymous `limits:prewarm` mutation checks a separate deployment-wide token bucket. Each call costs a function invocation and a bucket read. Only an admitted call updates the bucket and schedules the internal `temporal:warm` action, at most once per 30 seconds. The action loads the same module as `temporal:parse` without consuming parse quota or calling a model. The desktop also applies a 30-second cooldown in each webview and bounds its fetch at 10 seconds. Convex can still route the parse to a different worker.
- Guest logs separate time before admission, admission itself, planning and verification. Verification includes any Decisions time. Count that time once. Tier counts use the service tier returned by Responses. Compare these values with the action duration and the desktop elapsed time to account for startup and transport.
- One Convex action accepts text, timezone, reference instant, and request ID. Server code fixes the model, prompts, schema, and reasoning. It checks guest install IDs, input sizes, timezones, and reference times before admitting a request.
- The desktop supplies a short-lived Clerk OIDC identity token with the desktop OAuth client as its audience. Convex verifies its signature, issuer, and audience. The OpenAI key stays in Convex environment variables.
- Reuse the existing parser from `api/src/temporal`. Fastify and SQLite stay local. The relay is a Node action because this parser uses Node packages and APIs.
- An internal mutation records user identity, token counts, latency, input length, and outcome. It does not save temporal input text. Users can query only their own aggregate usage. Completed model calls are counted even if a later call fails; incomplete usage is explicitly marked.
- Ambiguous timezone abbreviations remain question-only parser responses, preserving the required catalog contract. The overlay reuses the existing zone registry for explicit zone buttons. Choosing one replaces the abbreviation with its IANA name and reparses; no timestamp or timezone is silently selected. A structured debug flag replaces matching clarification prose.
- The desktop preserves the reference time across local parsing and fallback, discards cancelled results, and skips redundant post-display LLM verification for server-validated results.
- A 30-second server timeout bounds stalled requests. It is a safety guard, not the five-second product SLO. Client cancellation cannot stop a running Convex action.
- Provider failures log diagnostic name/status without raw prompts or credentials. Returned validation warnings are generic, and raw final-validation details stay off the client. Usage tracking is best effort and cannot replace a successful parse. Structured auth and throttle failures retain their actionable client messages. The shared limit tells users to try later without offering an immediate retry. Deployment requires both Clerk issuer and OAuth audience configuration.
- A plan can receive one repair attempt for a guard rejection, execution failure, or a concrete contradiction reported by independent validation. The repair receives the prior plan and the reported errors. No-plan and provider errors end the attempt. Both attempts remain in diagnostics and token totals; repaired answers still require independent validation. Rejected deterministic preflight validation is also included in usage totals. This can increase fallback latency. The relay keeps its 30-second abort and supplies an absolute deadline. Repair requires at least fifteen seconds remaining, or twice the observed planner latency if larger; otherwise it stops with the original failure and records why repair was skipped.
- Auto-loaded clipboard text requires an explicit smart-parsing action before this client uses the hosted relay. Editing the text also establishes intent. Already signed-in account panels do not trigger a new parse merely by mounting.
- Planning and semantic validation use separate requests to Luna alongside deterministic schema and executor checks.
- Clipboard preload remains off if its saved preference cannot be loaded, so a settings failure cannot override a user's disabled preference. This is deliberate; it does not change the Rust default for a new profile.

## Comparing Luna plans

Three server settings are enabled in development as of December 30, 2026. Each requires the exact value `true`. The deployment controls the settings for signed-in and guest requests. The client cannot choose them.

- `TEMPORAL_FAST_SERVICE_TIER` requests [Fast mode](https://developers.openai.com/api/docs/guides/fast-mode) for Luna Responses calls, including repairs and full verification. SDK retries are disabled on this path. Fast is billed separately from Standard.
- `TEMPORAL_DECISION_VERIFIER` enables the [Decisions API](https://developers.openai.com/api/docs/guides/decisions) for a single, independently checked shift on the first attempt. Decisions receives the original expression and a rendering of the executed operations. It uses no Responses tier or reasoning parameter.
- `TEMPORAL_COMPACT_PLAN_STEPS` enables operation-specific step fields. Both schemas validate the complete plan before execution. The evaluation-only `fastFirstPlan` option tests a first plan without reasoning. The relay leaves it off.

**Rollback.** To restore the original Luna verification path, disable **both** `TEMPORAL_DECISION_VERIFIER` and `TEMPORAL_COMPACT_PLAN_STEPS` by removing them or setting them to `false`. Either setting alone checks standalone numeric offsets such as `in 2 hours` against calendar arithmetic and can reject a conflicting plan before model verification. Either also makes the full verifier give evidence before its verdict, including on complex inputs. Decisions adds a weekday qualifier check to that prompt. `TEMPORAL_FAST_SERVICE_TIER` controls the Responses tier separately.

To qualify for Decisions, one plan must produce a single validated instant in the request zone. Its two operations must resolve an anchor and shift it by one nonzero unit. The executor must independently confirm the instant from an explicit numeric offset or the original Discord timestamp and requested shift. Other plans requiring verification go straight to the full verifier. This keeps a speculative request off the critical path for complex cases.

Decisions checks equivalence and whether any detail changed. Accept only a well-formed pair of answers from the expected model with equivalence at least 0.97 and change probability at most 0.30. An uncertain result, invalid response, provider failure or 1.5-second timeout goes to full low-reasoning verification. Cancelling the parse stops this sequence.

Every dispatched guest request counts against the four-request limit, including a timeout. The common case uses one plan and one Decisions check. If Decisions escalates and the full verifier rejects the result, only one request remains. A fresh plan and its verifier need two, so the guest gets no automatic repair in that case. Disabling Decisions preserves room for a repair after a full rejection. Signed-in requests outside the guest pool retain the usual repair attempt and deadline. Repairs always use full verification. Usage totals include reported Decisions input even if the response omits the output count. An unknown receipt leaves metering incomplete because the provider may have processed a timed-out request.

In compact mode, Luna writes the operations before selecting result steps and a display format. A clock adjustment uses either a literal or a reference to a clock step. The parser restores unused fields for validation and rejects a final clock without a date. The verifier still sees the original input, calendar facts, operations, alternatives and proposed result. Its request omits unused fields, timing and token counters, and a duplicate copy of the selected result. The internal trace remains complete.

Measure both input and output tokens. The compact schema describes more operation types separately, so a shorter answer can require a larger request. Compare time from the last edit through the verified result. Relay warmup overlaps typing and can run on a different worker, so count only delays that the user waits through.

To measure the compact planner with an authorized key, run the following in `api/`. Use a fresh output path for each run. Set `compactPlanSteps=false` for the full schema. Check every required case before changing the relay default. Direct measurements exclude the desktop idle period, Convex and network travel to the relay.

```powershell
$env:TEMPORAL_EVAL_MODELS = 'gpt-6-luna:low'
$env:TEMPORAL_EVAL_EXPERIMENTS = 'fast-checked:planIr=true,deterministicPreflight=false,discordReferenceRouting=true,compactPlanSteps=true,fastServiceTier=true,decisionVerifier=true,fastFirstPlan=false'
$env:TEMPORAL_EVAL_REQUIRE_OPENAI = '1'
$env:TEMPORAL_EVAL_OUTPUT = ".cache/luna-$(Get-Date -Format yyyyMMddTHHmmss).json"
$env:LANGFUSE_ENABLED = 'false'
Remove-Item Env:TEMPORAL_EVAL_CASE_IDS -ErrorAction SilentlyContinue
npm run eval:temporal
```

## Development setup

The current development project is `basic-bit/hammeroverlay`, deployment `effervescent-oyster-428`. The Clerk application is `app_3MJJje32108M4DP1qNgUkspF6wY`, development issuer `https://sterling-griffon-6475.clerk.accounts.dev`. The public HammerOverlay Desktop OAuth client is `XM0ds3RI7HGhMKAo`, with device authorization enabled and scopes `openid offline_access`.

In ignored `.env.local`, set `CONVEX_DEPLOYMENT`, `VITE_CONVEX_URL`, `VITE_CLERK_ISSUER`, and `VITE_CLERK_OAUTH_CLIENT_ID`. The native build reads the issuer and public client ID; CI can supply them through the environment. Native discovery requires HTTPS endpoints on the configured issuer's origin. Private device codes and refresh credentials never cross the webview boundary. The embedded Clerk SDK and transport plugins are removed.

Configure server-only `OPENAI_API_KEY`, `CLERK_JWT_ISSUER_DOMAIN`, and `CLERK_OAUTH_CLIENT_ID` through the Convex dashboard or `npx convex env set`. Never put the OpenAI key in a `VITE_` variable. Deploy development with `npx convex dev --once --typecheck enable`. Run `npm test`, `npm run build:api`, `npm run build`, and `cargo test --manifest-path src-tauri/Cargo.toml --locked hosted_auth::tests`.

Desktop tests use the same signed-in relay as the installed app. Direct OpenAI credentials are used by the standalone eval and smoke scripts.

## Evidence and remaining acceptance

On December 30, 2026, a live direct evaluation with all three settings enabled passed 202 of 202 required cases and 6 of 6 diagnostics. Fast with the full planning and verification schemas passed 199 required cases and all 6 diagnostics. Decisions accepted 41 of 55 eligible shifts. The other 14 received full verification. The 55 Decisions requests had a median duration of 135 ms. All 41 directly accepted cases finished in under five seconds in the parser. Across the 171 model-backed cases, 150 finished in under five seconds.

Two development guest probes used the desktop request code with simulated typing, a forced local miss and the real relay. The first returned the correct signed one-hour shift in 7.679 seconds from the last edit. The second returned the correct result for another timestamp in 4.565 seconds. The shared guest limit stopped a third before the model ran. These samples leave cold-start latency above target. They do not establish installed Windows or production performance.

Checked November 19, 2026:

- The full offline suite passes, including cancellation, fake-provider warmup, validation rejection/repair, and 51/51 reference-routing cases. All 62 related frontend and relay tests pass. API, frontend, and Convex strict typechecks pass, and the frontend production build passes without exceptions for unused declarations.
- Earlier native validation passed compilation, 66 Rust tests, clippy, formatting, and four auth-specific tests. A synthetic Windows credential survived a fresh native state and was deleted. These tests do not prove installed-app authentication.
- The explicitly approved synthetic Clerk user called the deployed relay successfully with a real JWT. Anonymous requests were rejected. The successful request took 13,371 ms and recorded 5,268 input and 786 output tokens. Its test session was revoked. The named synthetic user remains available for repeat tests.
- The user confirmed default-browser sign-in and a local-overlay result resolving 5pms to 5 PM. Real-account refresh after restart, cross-window behavior, and exact installed-MSI acceptance remain unverified. The previous MSI install was canceled; it was not accepted as installed proof.
- The [sign-in previews](screenshots/sign-in/README.md) show actual React/CSS with synthetic auth states, including waiting, expiry, retry, and code-copy confirmation. They are component previews, not screenshots of native Windows or Clerk's browser approval page. Desktop automation is currently unavailable.
- Active fallback progress takes priority over the background warmup notice and remains visible during delayed requests. A successful result hides the warmup notice. Browser approval restores the initiating overlay's always-on-top state and focus without reopening it or resetting its text; cancellation, browser-open failure, and panel removal also restore its window state. Cleanup covers a native lowering operation still in flight.
- Luna low at `ead8692` passed 202/202 required cases and 5/5 diagnostics with deterministic preflight disabled. The required catalog is unchanged. Earlier runs preserved validation rejection of a future shift for `1 year ago`, yearless month rollover, and an explicit-noon format mismatch. The planner now documents signed offsets and can repair a concrete validation contradiction within its existing budget. See the [qualification record](handoffs/2026-11-19-luna-qualification.md) for the report and historical runs.
- Live fallback requests still exceed the five-second SLO on harder expressions. A passing correctness suite does not establish latency qualification. Cost estimates in the eval are unconfigured; zero is not a measured dollar cost.

The shared limit is a request ceiling, not a dollar cap. Token counters are a lower bound when provider usage is unavailable on errors; daily enforcement does not depend on those counters. Clerk signup mode is unchanged after the proposed invite-only change was rejected by automatic approval review for lacking explicit owner approval.

Development Convex `effervescent-oyster-428` serves the qualified model-first parser from `ead8692`. An anonymous call returned `sign_in_required` after deployment. Installed Windows sign-in and refresh after restart remain open, along with the final CI and review audit.

## References

- [Clerk and Convex authentication](https://docs.convex.dev/auth/clerk)
- [Clerk device authorization grant](https://clerk.com/docs/guides/configure/auth-strategies/oauth/device-authorization-grant)
- [Convex actions](https://docs.convex.dev/functions/actions)

Release builds require dedicated public repository variables `RELEASE_CONVEX_URL`, `RELEASE_CLERK_ISSUER`, and `RELEASE_CLERK_OAUTH_CLIENT_ID`. These must select production services. Debug CI keeps its `VITE_*` configuration. The release gate rejects missing values and Clerk development issuers, so development settings cannot be inherited accidentally. Production setup and an actual release remain separate from this development relay.

Detailed hosted usage rows are retained for 30 days, matching the sidecar default. A daily Convex job deletes expired rows in batches of 200 and schedules another batch whenever a batch is full. Lifetime per-user totals remain. Usage is per admitted attempt, not per caller-supplied request ID: a paid retry is another attempt and must not disappear from accounting. Rejected admission consumes no quota or usage row. Failed-result ambiguity diagnostics are generic, and clarification questions are returned only for actual clarification responses.

The saved Use cloud AI fallback preference gates the Convex relay. Unknown or unreadable settings keep it disabled until settings load successfully. Native device polling accepts intervals from 1 to 60 seconds, caps each wait at the authorization deadline, and uses saturating backoff.

A relay deadline is returned as `parse_timeout` and recorded as a timeout attempt. The overlay explains the timeout without a paid retry button; rewording or the manual date/time picker remains available. Late parser returns cannot escape the deadline.

Independent semantic validation receives the original input, candidate, calendar facts, arithmetic trace, and deterministic checks. Derived display strings and Plan-IR presentation fields are excluded so a valid instant is not rejected for an initial display style. Existing default-format evals remain unchanged.

A plan-execution error invalidates the whole interpretation set instead of dropping an alternative. The existing one-repair limit and remaining-budget check apply. Independent validation receives explicitly computed local clocks, avoiding a second timezone conversion. Month-boundary anchors and supplied clocks are separate operations.
