import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTemporalPlanPlannerOutput } from '../src/temporal/plan-ir';
import { parseTemporalExpression } from '../src/temporal';

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address !== null && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

function checkStrictSchema(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  if ('properties' in value && value.properties !== null && typeof value.properties === 'object') {
    assert('required' in value && Array.isArray(value.required));
    assert.deepEqual([...value.required].sort(), Object.keys(value.properties).sort());
  }
  for (const nested of Object.values(value)) checkStrictSchema(nested);
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'temporal-warmup-fallback-'));
  assert(directory.startsWith(join(tmpdir(), 'temporal-warmup-fallback-')));
  const packaged = process.argv[2] === '--sidecar';
  const api = packaged ? join(directory, 'packaged api') : fileURLToPath(new URL('..', import.meta.url));
  const node = packaged ? join(api, 'bin', process.platform === 'win32' ? 'node.exe' : 'node') : process.execPath;
  const args = packaged ? ['--no-global-search-paths', join(api, 'dist', 'index.js')] : ['--import', 'tsx', 'src/index.ts'];
  let llmCalls = 0;
  let semanticPayloadChecks = 0;
  let slmCalls = 0;
  let slmReady = false;
  let stallNextSlmRequest = false;
  let rejectNextValidation = false;
  let validationContradictions: string[] = [];
  const plan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Synthetic clock interpretation.', plans: [{
    label: '5 PM', confidence: 0.9, finalStep: 0,
    steps: [{ op: 'resolve_calendar_query', query: 'November 18 2026 5pm', precision: 'datetime' }],
  }] });
  // RunPod supplied the current year even though Easter had already passed.
  const pastEasterPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Resolve the named holiday in the requested year.', plans: [{
    label: 'Easter 2026', confidence: 0.9,
    steps: [{ op: 'resolve_holiday', holidayName: 'easter', precision: 'date', year: 2026 }],
  }] });
  const noPlan = parseTemporalPlanPlannerOutput({ outcome: 'no_plan', reason: 'Synthetic no-plan result.', plans: [] });
  const unexecutablePlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Synthetic incomplete input.', plans: [{
    label: 'Unresolvable calendar query', confidence: 0.9, finalStep: 0,
    steps: [{ op: 'resolve_calendar_query', query: 'zzzxq', precision: 'datetime' }],
  }] });
  let endpointPlan = plan;
  let providerPlan = plan;
  let firstProviderPlan: typeof plan | undefined;
  function inspectValidationMessages(body: object): void {
    if (!('messages' in body) || !Array.isArray(body.messages)) return;
    for (const message of body.messages) {
      if (message.role !== 'user' || typeof message.content !== 'string') continue;
      const packet = JSON.parse(message.content);
      if (packet.candidate && packet.agentTrace) {
        assert.equal('formats' in packet, false);
        assert.equal(JSON.stringify(packet).includes('"presentationFormat":'), false);
        assert.equal(typeof packet.candidate.isoInstant, 'string');
        assert.equal(typeof packet.facts.calendarDayOffsetFromReference, 'number');
        assert.equal(typeof packet.facts.localTime, 'string');
        assert.equal(typeof packet.facts.referenceLocalTime, 'string');
        assert.equal(typeof packet.facts.utcOffset, 'string');
        semanticPayloadChecks += 1;
      }
      if (packet.originalText === 'May 26th (Tuesday) 2026 at 5pm') {
        assert.equal(packet.facts.referenceLocalDate, '2026-05-15');
        assert.equal(packet.facts.calendarDayOffsetFromReference, 11);
        assert.equal(packet.facts.localTime, '17:00:00');
        assert.equal(packet.facts.referenceLocalTime, '12:00:00');
      }
    }
  }

  const llm = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    llmCalls += 1;
    const body: unknown = JSON.parse(raw);
    assert(body !== null && typeof body === 'object');
    try {
      checkStrictSchema(body);
    } catch {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end('{"error":{"message":"Structured-output schema must require every property","type":"invalid_request_error"}}');
      return;
    }
    const tools = 'tools' in body ? body.tools : [];
    assert(Array.isArray(tools));
    const names = tools.map((entry: unknown) => {
      assert(entry !== null && typeof entry === 'object' && 'function' in entry);
      const fn = entry.function;
      assert(fn !== null && typeof fn === 'object' && 'name' in fn && typeof fn.name === 'string');
      return fn.name;
    });
    const planning = raw.includes('"outcome"');
    if (!planning) inspectValidationMessages(body);
    const selectedPlan = firstProviderPlan ?? providerPlan;
    const args = planning
      ? { ...selectedPlan, plans: selectedPlan.plans.map(entry => ({ ...entry, kind: 'instant', presentationFormat: null })) }
      : { accepted: !rejectNextValidation, confidence: 0.9, reason: 'Synthetic independent validation.', missingOrContradictedSignals: rejectNextValidation ? validationContradictions : [] };
    if (planning) firstProviderPlan = undefined;
    if (!planning) rejectNextValidation = false;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      id: `test-${llmCalls}`, object: 'chat.completion', created: 1, model: 'test-llm',
      choices: [{ index: 0, finish_reason: names.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: names.length ? null : JSON.stringify(args),
        ...(names.length ? { tool_calls: [{ id: `tool-${llmCalls}`, type: 'function', function: { name: names[0], arguments: JSON.stringify(args) } }] } : {}),
      } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
  const slm = createServer((_request, response) => {
    slmCalls += 1;
    if (stallNextSlmRequest) {
      stallNextSlmRequest = false;
      return;
    }
    response.writeHead(slmReady ? 200 : 503, { 'content-type': 'application/json' });
    response.end(slmReady ? JSON.stringify({ choices: [{ message: { content: JSON.stringify(endpointPlan) } }] }) : 'warming');
  });
  const llmUrl = await listen(llm);
  const slmUrl = await listen(slm);
  try {
    if (packaged) {
      // An installed sidecar cannot borrow the checkout's node_modules. Check
      // the file budget before copying so an accidental full install fails fast.
      const source = process.argv[3] ?? fileURLToPath(new URL('../../src-tauri/sidecars/hammer-overlay-api', import.meta.url));
      const files = await readdir(source, { recursive: true });
      assert(!files.includes('node_modules') && files.length <= 10, `Unexpected sidecar layout (${files.length} entries)`);
      assert(files.includes('THIRD-PARTY-NOTICES.txt'));
      await cp(source, api, { recursive: true });
    }
    for (const { warming, warmupEnabled, hosted } of [
      { warming: true, warmupEnabled: true, hosted: true },
      { warming: false, warmupEnabled: true, hosted: true },
      { warming: false, warmupEnabled: false, hosted: true },
      { warming: false, warmupEnabled: true, hosted: false },
    ]) {
      await exerciseSidecar(warming, warmupEnabled, hosted);
    }
    assert(slmCalls > 0, 'RunPod warming must continue alongside parsing');
    if (packaged) {
      console.log('Packaged sidecar passed SQLite, warmup, plan execution, relay handoff and cancellation checks.');
      return;
    }
    const previousBase = process.env.OPENAI_BASE_URL;
    try {
      process.env.OPENAI_BASE_URL = `${llmUrl}/v1`;
      await checkPreflight();
      await checkSemanticRepair();
      await checkExecutionRepair();
      await checkTerminalResponses();
    } finally {
      if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = previousBase;
    }
    assert(semanticPayloadChecks > 0, 'semantic validation still receives candidate facts without display metadata');
    console.log('HTTP warmup smoke passed: deterministic and clarification behavior, relay handoff, rejected hosted plans, and zero direct OpenAI calls.');
  } finally {
    llm.closeAllConnections();
    slm.closeAllConnections();
    llm.close();
    slm.close();
    await rm(directory, { recursive: true, force: true });
  }

  async function exerciseSidecar(warming: boolean, warmupEnabled: boolean, hosted: boolean) {
    slmReady = !warming;
    endpointPlan = plan;
    const reservation = createServer();
    const apiUrl = await listen(reservation);
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const child = spawn(node, args, {
      cwd: api,
      env: { ...process.env, NODE_ENV: 'production', PORT: new URL(apiUrl).port,
        STATIC_API_KEY: 'test-local-key', DB_PATH: join(directory, `${warming}-${warmupEnabled}-${hosted}.db`), LANGFUSE_ENABLED: 'false',
        TELEMETRY_HMAC_KEY: 'test-warmup-telemetry-key',
        OPENAI_API_KEY: 'sk-test-llm-key', OPENAI_MODEL: 'test-llm', OPENAI_BASE_URL: `${llmUrl}/v1`,
        TEMPORAL_FEATURE_PLAN_IR: 'true', TEMPORAL_FEATURE_DETERMINISTIC_PREFLIGHT: 'false',
        TEMPORAL_PLAN_IR_ENDPOINT_BASE_URL: slmUrl, TEMPORAL_PLAN_IR_ENDPOINT_MODEL: 'test-cold-slm',
        TEMPORAL_PLAN_IR_ENDPOINT_HOSTED: String(hosted),
        TEMPORAL_PLAN_IR_ENDPOINT_API: 'chat', TEMPORAL_PLAN_IR_ENDPOINT_WARMUP: String(warmupEnabled),
      }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', data => { output += String(data); });
    child.stderr.on('data', data => { output += String(data); });
    try {
      const deadline = Date.now() + 15_000;
      while (!output.includes('Server listening on port')) {
        assert(child.exitCode === null && Date.now() < deadline, output);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const requestId = 'warmup-fallback-test';
      const headers = { 'content-type': 'application/json', 'x-api-key': 'test-local-key', 'x-api-version': '1' };
      const parse = (text: string) => fetch(`${apiUrl}/parse`, {
        method: 'POST', headers,
        body: JSON.stringify({ requestId, text, tz: 'America/Indianapolis', now: '2026-11-18T21:18:11.689Z', features: { deterministicPreflight: false } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (warmupEnabled && !warming) await ensureReady(apiUrl);
      const before = llmCalls;
      const resolved = await parse('5pm');
      assert.equal(resolved.status, 200);
      const resolvedBody = await resolved.json();
      assert.equal(resolvedBody.epoch, 1795039200);
      if (packaged) {
        const health = await (await fetch(`${apiUrl}/health`)).json();
        assert.equal(health.runtime.pid, child.pid);
        assert(health.database.tables.includes('temporal_generations'));
        assert(health.database.totalRequests > 0, 'the bundled SQLite addon must persist successful parses');
      }
      if (warming) {
        await checkColdFallback();
      } else {
        await checkReadyPlans();
      }

      async function checkReadyPlans() {
        assert.equal(resolvedBody.method, 'agent+plan');
        assert.equal(resolvedBody.debug?.endpointWarming, undefined);
        assert.equal(llmCalls, before, 'the normal RunPod path must not invoke the LLM');

        endpointPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Next Easter.', plans: [{
          label: 'Easter 2027', confidence: 0.9,
          steps: [{ op: 'resolve_holiday', holidayName: 'easter', precision: 'date', year: 2027 }],
        }] });
        const upcoming = await parse('easter');
        assert.equal(upcoming.status, 200);
        assert.equal((await upcoming.json()).epoch, Date.parse('2027-03-28T16:00:00Z') / 1000);
        endpointPlan = pastEasterPlan;
        const easter = await parse('easter');
        assert.equal(easter.status, 400);
        const rejected = await easter.json();
        assert.equal(rejected.error, hosted ? 'endpoint_plan_rejected' : 'Could not parse time expression');
        assert.notEqual(rejected.debug?.endpointWarming, true);

        endpointPlan = noPlan;
        const unsupported = await parse('easter');
        assert.equal(unsupported.status, 400);
        assert.notEqual((await unsupported.json()).error, 'endpoint_plan_rejected');

        endpointPlan = unexecutablePlan;
        const noCandidate = await parse('tomorrow at');
        assert.equal(noCandidate.status, 400);
        assert.equal((await noCandidate.json()).error, 'Could not parse time expression');
        assert.equal(llmCalls, before, 'the sidecar leaves the hosted retry to the desktop client');
        if (hosted && !warmupEnabled) await checkCancellation();
      }

      async function checkCancellation() {
        stallNextSlmRequest = true;
        const pending = parse('5pm');
        const cancellationDeadline = Date.now() + 5_000;
        while (stallNextSlmRequest) {
          assert(Date.now() < cancellationDeadline, 'Plan-IR request did not reach the fixture');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const cancellation = await fetch(`${apiUrl}/parse/cancel`, {
          method: 'POST', headers, body: JSON.stringify({ requestId }), signal: AbortSignal.timeout(5_000),
        });
        assert.equal((await cancellation.json()).cancelled, true);
        const cancelled = await pending;
        assert.equal(cancelled.status, 499);
        assert.equal((await cancelled.json()).error, 'cancelled');
      }

      async function checkColdFallback() {
        const timezoneQuestion = await parse('tomorrow 5pm CST');
        assert.equal(timezoneQuestion.status, 400);
        assert.equal((await timezoneQuestion.json()).debug?.ambiguousTimeZone, true);
        const clarification = await parse('tomorrow at 3');
        assert.equal(clarification.status, 400);
        assert.equal((await clarification.json()).error, 'needs_clarification');
        assert.equal(llmCalls, before, 'resolved and clarification results must not call an LLM');

        const fallback = await parse('fuzzy evening marker');
        assert.equal(fallback.status, 400);
        const result = await fallback.json();
        assert.equal(result.debug?.endpointWarming, true, 'the overlay needs the warming signal to use the relay');
        assert.equal(llmCalls, before, 'the HTTP parser must leave the retry to the signed-in relay');

        const verification = await fetch(`${apiUrl}/parse/verify`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'test-local-key', 'x-api-version': '1' },
          body: JSON.stringify({ text: '5pm', generationId: resolvedBody.generationId, epoch: resolvedBody.epoch,
            suggestedFormatIndex: resolvedBody.suggestedFormatIndex, confidence: resolvedBody.confidence, method: resolvedBody.method }),
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(verification.status, 200);
        const verificationBody = await verification.json();
        assert.equal(verificationBody.decision, 'uncertain');
        assert.deepEqual(verificationBody.reasonCodes, ['missing_openai_api_key'], 'shipped overlays keep their result when verification is unavailable');
        assert.equal(llmCalls, before, 'HTTP verification must also avoid direct OpenAI calls');
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, 'exit');
      }
    }
  }

  async function checkPreflight() {
    const beforeContextualWord = llmCalls;
    const contextualWord = await parseTemporalExpression({ text: 'the standup ist tomorrow um seventeen hundred', timeZone: 'America/New_York', referenceInstant: '2026-11-17T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: true }, langfuse: { enabled: false } });
    assert.equal(contextualWord.status, 'resolved');
    assert.equal(contextualWord.canonical?.isoInstant, '2026-11-18T22:00:00Z');
    assert.equal(llmCalls - beforeContextualWord, 2, 'interpret the ordinary word with a model, then independently validate');
    providerPlan = parseTemporalPlanPlannerOutput({outcome:'plans', reason:'Interpret an ordinal date with an incidental weekday.', plans:[{label:'May 26 at 5pm',confidence:1,finalStep:0,steps:[{op:'resolve_calendar_query',query:'May 26 2026 at 5pm',precision:'datetime'}]}]});
    const beforeOrdinal = llmCalls;
    const ordinal = await parseTemporalExpression({text:'May 26th (Tuesday) 2026 at 5pm',timeZone:'America/New_York',referenceInstant:'2026-05-15T16:00:00Z',openaiApiKey:'synthetic-test-key',openaiModel:'test-llm',features:{planIr:true,deterministicPreflight:true},langfuse:{enabled:false}});
    assert.equal(ordinal.status,'resolved');
    assert.equal(ordinal.epoch,1779829200);
    assert.equal(llmCalls-beforeOrdinal,2,'model composes separate chrono fragments, followed by independent validation');
    rejectNextValidation = true;
    providerPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Repair a rejected heuristic.', plans: [{ label: 'Six days later', rationale: 'Resolve tomorrow then shift five calendar days.', confidence: 1, finalStep: 1, steps: [{ op: 'resolve_calendar_query', query: 'tomorrow' }, { op: 'shift_datetime', baseStep: 0, delta: { days: 5 } }] }] });
    const observedUsage: ({ inputTokens: number; outputTokens: number } | null)[] = [];
    const beforeRepair = llmCalls;
    const repaired = await parseTemporalExpression({ onModelUsage: usage => { observedUsage.push(usage); }, text: 'the day after the day after the day after the day after the day after tomorrow', timeZone: 'America/New_York', referenceInstant: '2026-05-24T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: true }, langfuse: { enabled: false } });
    assert.equal(repaired.status, 'resolved');
    assert.equal(repaired.method, 'agent+plan');
    assert.equal(repaired.canonical?.isoInstant, '2026-05-30T16:00:00Z');
    assert.equal(llmCalls - beforeRepair, 3, 'reject heuristic, plan repair, independently validate repair');
    assert.equal(repaired.debug?.modelCalls, 3, 'include the rejected preflight validation in usage');
    assert.equal(repaired.debug?.inputTokens, 3);
    assert.deepEqual(observedUsage, Array.from({length: 3}, () => ({inputTokens: 1, outputTokens: 1})));
    assert.equal(repaired.debug?.outputTokens, 3);
    rejectNextValidation = true;
    const beforeLegacy = llmCalls;
    const rejected = await parseTemporalExpression({ text: 'tomorrow at 5pm', timeZone: 'America/New_York', referenceInstant: '2026-05-24T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: false, deterministicPreflight: true }, langfuse: { enabled: false } });
    assert.equal(rejected.status, 'needs_clarification');
    assert.equal(llmCalls - beforeLegacy, 1, 'a rejected answer cannot escalate into the unvalidated legacy agent');
  }

  async function checkSemanticRepair() {
    const yearShift = (years: number) => parseTemporalPlanPlannerOutput({
      outcome: 'plans', reason: 'Shift one calendar year relative to today.',
      plans: [{ label: 'Year offset', confidence: 1, finalStep: 1, steps: [
        { op: 'resolve_calendar_query', query: 'today', precision: 'date' },
        { op: 'shift_datetime', baseStep: 0, delta: { years } },
      ] }],
    });
    const yearInput = {
      text: '1 year ago', timeZone: 'America/New_York', referenceInstant: '2026-05-24T12:00:00Z',
      openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm',
      features: { planIr: true, deterministicPreflight: false }, langfuse: { enabled: false },
    };
    validationContradictions = ['The requested year offset is past, but the candidate is in the future.'];
    rejectNextValidation = true;
    firstProviderPlan = yearShift(1);
    providerPlan = yearShift(-1);
    const beforeSemanticRepair = llmCalls;
    const correctedYear = await parseTemporalExpression(yearInput);
    assert.equal(correctedYear.status, 'resolved');
    assert.equal(correctedYear.canonical?.isoInstant, '2025-05-24T16:00:00Z');
    assert.equal(correctedYear.debug?.modelCalls, 4);
    assert.equal(llmCalls - beforeSemanticRepair, 4, 'validate both the original and repaired plan');
    rejectNextValidation = true;
    firstProviderPlan = yearShift(1);
    const beforeLateSemanticRepair = llmCalls;
    const rejectedYear = await parseTemporalExpression({ ...yearInput, deadlineMs: Date.now() + 10_000 });
    assert.equal(rejectedYear.status, 'needs_clarification');
    assert.equal(rejectedYear.epoch, undefined);
    assert.equal(llmCalls - beforeLateSemanticRepair, 2, 'do not repair a rejected answer without budget');
    validationContradictions = [];

    providerPlan = parseTemporalPlanPlannerOutput({
      outcome: 'plans', reason: 'Start at the explicitly named noon on Sunday, then shift the clock.',
      plans: [{ label: 'Sunday afternoon', confidence: 1, finalStep: 2, steps: [
        { op: 'resolve_calendar_query', query: 'May 24 2026', precision: 'date' },
        { op: 'set_clock_time', baseStep: 0, time: { hour: 12, minute: 0 } },
        { op: 'shift_datetime', baseStep: 1, delta: { hours: 1, minutes: 10 } },
      ] }],
    });
    const explicitNoon = await parseTemporalExpression({ ...yearInput, text: 'Sunday at one hour past noon and 10 minutes' });
    assert.equal(explicitNoon.canonical?.isoInstant, '2026-05-24T17:10:00Z');
    assert.equal(explicitNoon.canonical?.precision, 'datetime');
    assert.equal(explicitNoon.suggestedFormatIndex, 5);
  }

  async function checkExecutionRepair() {
    const invalidPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Synthetic empty final step.', plans: [{ label: 'Broken plan', finalStep: 0, steps: [{ op: 'propose_candidate', precision: 'datetime' }] }] });
    firstProviderPlan = invalidPlan;
    providerPlan = plan;
    const beforePlanRepair = llmCalls;
    const planRepair = await parseTemporalExpression({ text: 'fuzzy evening marker', timeZone: 'America/New_York', referenceInstant: '2026-11-18T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: false }, langfuse: { enabled: false } });
    assert.equal(planRepair.status, 'resolved');
    assert.equal(llmCalls - beforePlanRepair, 3, 'broken plan, feedback repair, independent validation');
    assert.equal(planRepair.debug?.agentAttempts, 2);
    assert.equal(planRepair.debug?.modelCalls, 3);
    assert.equal(planRepair.debug?.inputTokens, 3);
    assert.equal(planRepair.debug?.outputTokens, 3);
    assert.ok(planRepair.debug?.trace?.some(step => step.name === 'plan_ir_plan_failed'));
    assert.ok(planRepair.debug?.trace?.some(step => step.name === 'plan_ir_repair_requested'));
    assert.deepEqual(planRepair.debug?.trace?.map(step => step.index), planRepair.debug?.trace?.map((_, index) => index + 1));

    await checkPartialRepair();
    await checkReferenceRepair();

    providerPlan = invalidPlan;
    const beforeFailedRepair = llmCalls;
    const failedRepair = await parseTemporalExpression({ text: 'fuzzy evening marker', timeZone: 'America/New_York', referenceInstant: '2026-11-18T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: false }, langfuse: { enabled: false } });
    assert.equal(failedRepair.status, 'failed');
    assert.equal(llmCalls - beforeFailedRepair, 2, 'repair is bounded to one attempt');
    const beforeLateRepair = llmCalls;
    const lateRepair = await parseTemporalExpression({ text: 'fuzzy evening marker', timeZone: 'America/New_York', referenceInstant: '2026-11-18T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: false }, deadlineMs: Date.now() + 12_000, langfuse: { enabled: false } });
    assert.equal(lateRepair.status, 'failed');
    assert.equal(llmCalls - beforeLateRepair, 1, 'do not pay for repair without time to finish it');
    assert.ok(lateRepair.debug?.trace?.some(step => step.name === 'plan_ir_repair_skipped'));
  }

  async function checkPartialRepair() {
    const completeDates = parseTemporalPlanPlannerOutput({outcome:'clarification',reason:'Three date choices.',clarificationQuestion:'Which date?',plans:[25,26,27].map(day=>({label:`May ${day}`,finalStep:0,steps:[{op:'resolve_calendar_query' as const,query:`May ${day} 2026 at 5pm`}]}))});
    firstProviderPlan = {...completeDates,plans:completeDates.plans.map((entry,index)=>index===2?{...entry,steps:entry.steps.map(step=>({...step,query:null}))}:entry)};
    providerPlan = completeDates;
    const beforePartialRepair = llmCalls;
    const repairedChoices = await parseTemporalExpression({text:'May 25, May 26, or May 27 2026 at 5pm',timeZone:'America/New_York',referenceInstant:'2026-05-24T12:00:00Z',openaiApiKey:'synthetic-test-key',openaiModel:'test-llm',features:{planIr:true,deterministicPreflight:false},langfuse:{enabled:false}});
    assert.equal(repairedChoices.status,'needs_clarification');
    assert.equal(repairedChoices.clarificationAlternatives?.length,3,'repair restores the missing interpretation instead of returning two choices');
    assert.equal(repairedChoices.debug?.agentAttempts,2);
    assert.equal(llmCalls-beforePartialRepair,2,'one bounded repair, with no instant validation for a complete clarification');

  }

  async function checkReferenceRepair() {
    firstProviderPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Synthetic wrong field.', plans: [{ label: 'Reference in text instead of query', finalStep: 0, steps: [{ op: 'resolve_calendar_query', text: '<t:1785643200:t>' }] }] });
    providerPlan = parseTemporalPlanPlannerOutput({ outcome: 'plans', reason: 'Use the exact reference operand.', plans: [{ label: 'One hour later', finalStep: 1, steps: [{ op: 'resolve_calendar_query', query: '<t:1785643200:t>' }, { op: 'shift_datetime', baseStep: 0, delta: { hours: 1 } }] }] });
    const beforeGuardRepair = llmCalls;
    const guardRepair = await parseTemporalExpression({ text: '<t:1785643200:t> one hour later', timeZone: 'America/New_York', referenceInstant: '2026-11-18T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: false }, langfuse: { enabled: false } });
    assert.equal(guardRepair.status, 'resolved');
    assert.equal(guardRepair.epoch, 1785646800);
    assert.equal(llmCalls - beforeGuardRepair, 3, 'reference guard rejection receives the same bounded repair');
    assert.ok(guardRepair.debug?.trace?.some(step => step.name === 'plan_ir_repair_requested'));
    assert.equal(guardRepair.debug?.modelCalls, 3);

    const beforeSignedShift = llmCalls;
    const signedShift = await parseTemporalExpression({
      text: '<t:1785643200:t> + 1 hour', timeZone: 'America/Indianapolis', referenceInstant: '2026-11-18T12:00:00Z',
      openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm',
      features: { planIr: true, deterministicPreflight: false, discordReferenceRouting: true }, langfuse: { enabled: false },
    });
    assert.equal(signedShift.epoch, 1785646800);
    assert.equal(signedShift.debug?.finalValidation?.accepted, true);
    assert.equal(llmCalls - beforeSignedShift, 2, 'a correct signed shift needs one plan and one independent check');
  }

  async function checkTerminalResponses() {
    providerPlan = parseTemporalPlanPlannerOutput({outcome:'clarification',reason:'The timezone abbreviation requires a region.',clarificationQuestion:'Which region did you mean by CST?',plans:[]});
    const beforeQuestion = llmCalls;
    const question = await parseTemporalExpression({text:'tomorrow 5pm CST',timeZone:'America/New_York',referenceInstant:'2026-05-24T12:00:00Z',openaiApiKey:'synthetic-test-key',openaiModel:'test-llm',features:{planIr:true,deterministicPreflight:false},langfuse:{enabled:false}});
    assert.equal(question.status,'needs_clarification');
    assert.equal(question.clarificationQuestion,'Which region did you mean by CST?');
    assert.equal(question.epoch,undefined);
    assert.equal(question.clarificationAlternatives,undefined);
    assert.equal(question.debug?.agentAttempts,1);
    assert.equal(llmCalls-beforeQuestion,1,'a valid question-only answer needs no repair or timestamp validation');
    rejectNextValidation = true;
    providerPlan = parseTemporalPlanPlannerOutput({ outcome: 'no_plan', reason: 'Synthetic unrepresentable interpretation.', plans: [] });
    const beforeNoPlan = llmCalls;
    const noPlan = await parseTemporalExpression({ text: 'tomorrow at 5pm', timeZone: 'America/New_York', referenceInstant: '2026-05-24T12:00:00Z', openaiApiKey: 'synthetic-test-key', openaiModel: 'test-llm', features: { planIr: true, deterministicPreflight: true }, langfuse: { enabled: false } });
    assert.equal(noPlan.status, 'failed');
    assert.equal(noPlan.epoch, undefined, 'failed repair must not restore a rejected timestamp');
    assert.equal(llmCalls - beforeNoPlan, 2, 'no-plan remains terminal after rejected preflight validation');
  }
}

async function ensureReady(apiUrl: string) {
  const started = await fetch(`${apiUrl}/parse/warm`, {
    method: 'POST', headers: { 'x-api-key': 'test-local-key', 'x-api-version': '1' },
  });
  assert.equal(started.status, 202);
  const warmupDeadline = Date.now() + 15_000;
  while ((await (await fetch(`${apiUrl}/health`)).json()).planIrEndpoint.state !== 'ready') {
    assert(Date.now() < warmupDeadline, 'Synthetic hosted endpoint never became ready');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
