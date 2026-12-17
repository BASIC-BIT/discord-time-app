import { SystemMessage, AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { MessagesAnnotation, END, StateGraph, START } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import * as z from 'zod';
import { collectTemporalAgentContext, candidateFromProposal } from '../deterministic';
import { TimeOfDaySchema } from '../plan-ir';
import type { TemporalToolImplementations } from '../tools';
import type {
  TemporalParseRequest,
  TemporalParseResponse,
  EnrichedCandidate,
  Candidate,
  TemporalAgentTraceStep,
  TemporalClarificationAlternative,
  CalendarContext,
} from '../types';
import { systemPrompt, userPrompt } from './agent-prompts';
import { discordReferenceFinalCandidateIsGrounded, discordReferenceClarificationCandidateIsGrounded } from './discord-plan';
import {
  onlyFinalizableCandidate,
  blocksAutoFinalize,
  responseFromUnfinalizedAgent,
  shouldRunFinalValidation,
  validateFinalAnswer,
  skippedFinalValidation,
  responseFromRejectedFinalValidation,
} from './final-validation';
import {
  nowMs,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_REASONING_EFFORT,
  elapsedMs,
  epochSecondsToIso,
  type TemporalGraphOptions,
} from './graph-context';
import {
  createLangfuseHandler,
  summarizeValue,
  attachModelUsageDebug,
  countTraceSteps,
  createChatModel,
  modelUsageFromUnknown,
  summarizeAiMessage,
  getLangfuseTraceId,
} from './model';
import { cleanDelta } from './plan-types';
import {
  compactEnrichedCandidate,
  enrichCandidate,
  canUseForClarification,
  alternativeFromEnrichedCandidate,
  clarificationLabelForCandidate,
  uniqueAlternativesByEpoch,
  compactClarificationAlternative,
  responseFromEnrichedCandidate,
} from './response';

const CalendarContextSchema = z.object({
  referenceInstant: z.string(),
  timeZone: z.string(),
  locale: z.string().optional(),
  country: z.string().optional(),
  subdivision: z.string().optional(),
});

const AgentBaseDateTimeSchema = z.union([
  z.object({ candidateId: z.string() }),
  z.object({ isoInstant: z.string() }),
  z.object({ plainDate: z.string(), timeZone: z.string() }),
  z.object({ zonedDateTime: z.string() }),
]);

export async function runAgentGraph(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
  maxToolCalls: number,
): Promise<TemporalParseResponse | null> {
  if (!options.openaiApiKey) {
    return null;
  }

  const enrichedCandidates = new Map<string, EnrichedCandidate>();
  const agentProposedCandidateIds = new Set<string>();
  const agentGraphStartedAt = nowMs();
  const modelName = options.openaiModel ?? DEFAULT_OPENAI_MODEL;
  const reasoningEffort = options.openaiReasoningEffort ?? DEFAULT_OPENAI_REASONING_EFFORT;
  let firstLlmResponseMs: number | undefined;
  let firstCandidateMs: number | undefined;
  let agentInputTokens = 0;
  let agentOutputTokens = 0;
  let finalizedCandidateId: string | null = null;
  let finalizedRationale = '';
  const clarificationResponseRef: { current: TemporalParseResponse | null } = { current: null };
  const trace: TemporalAgentTraceStep[] = [];
  const agentContext = collectTemporalAgentContext(request);
  const langfuseHandler = await createLangfuseHandler(options, request);
  const callbacks = langfuseHandler === null ? undefined : [langfuseHandler];

  const recordTool = (name: string, input: unknown, output: unknown, startedAt: number) => {
    trace.push({ index: trace.length + 1, type: 'tool', name, durationMs: elapsedMs(startedAt), input: summarizeValue(input), output: summarizeValue(output) });
  };
  const markCandidate = () => {
    firstCandidateMs ??= elapsedMs(agentGraphStartedAt);
  };
  const attachAgentDebug = (response: TemporalParseResponse) => {
    response.debug = response.debug ?? {};
    response.debug.model = modelName;
    response.debug.reasoningEffort = reasoningEffort;
    if (firstLlmResponseMs !== undefined) {
      response.debug.firstLlmResponseMs = firstLlmResponseMs;
    }
    if (firstCandidateMs !== undefined) {
      response.debug.firstCandidateMs = firstCandidateMs;
    }
    response.debug.finalResponseMs = elapsedMs(agentGraphStartedAt);
    attachModelUsageDebug(response, countTraceSteps(trace, 'llm'), agentInputTokens, agentOutputTokens, options.modelCost);
  };
  const autoFinalizeSoleCandidate = (rationale: string) => {
    const autoFinalized = onlyFinalizableCandidate(enrichedCandidates);
    if (
      autoFinalized === null
      || blocksAutoFinalize(autoFinalized, request.text)
      || !discordReferenceFinalCandidateIsGrounded(autoFinalized, request.text, request.calendarContext.timeZone)
    ) {
      return false;
    }
    finalizedCandidateId = autoFinalized.candidate.id;
    finalizedRationale = rationale;
    trace.push({
      index: trace.length + 1,
      type: 'router',
      name: 'auto_finalize_candidate',
      output: compactEnrichedCandidate(autoFinalized),
    });
    return true;
  };

  const collectCandidates = async (candidates: Candidate[]) => {
    const enriched = await Promise.all(candidates.map((candidate) => enrichCandidate(candidate, request, options.implementations)));
    if (enriched.length > 0) {
      markCandidate();
    }
    for (const candidate of enriched) {
      enrichedCandidates.set(candidate.candidate.id, candidate);
    }
    return enriched.map(compactEnrichedCandidate);
  };

  const parseExpressionTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const parsed = await options.implementations.parseExpression({
        text: input.text,
        calendarContext: toCalendarContext(input.calendarContext),
        ...(options.features === undefined ? {} : { features: options.features }),
      });
      const candidates = await collectCandidates(parsed.candidates);
      const output = { parserNotes: parsed.parserNotes, candidates };
      recordTool('parse_expression', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'parse_expression',
      description: 'Generate, enrich, and validate candidate date/time interpretations from user text using deterministic parsing.',
      schema: z.object({ text: z.string(), calendarContext: CalendarContextSchema }),
    },
  );

  const resolveCalendarQueryTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const resolved = await options.implementations.resolveCalendarQuery({
        query: input.query,
        calendarContext: toCalendarContext(input.calendarContext),
        ...(options.features === undefined ? {} : { features: options.features }),
      });
      const candidates = await collectCandidates(resolved.candidates);
      const output = { source: resolved.source, notes: resolved.notes, candidates };
      recordTool('resolve_calendar_query', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'resolve_calendar_query',
      description: 'Resolve a broad calendar query, including weekday phrases or known calendar expressions, into candidates.',
      schema: z.object({ query: z.string(), calendarContext: CalendarContextSchema }),
    },
  );

  const resolveHolidayTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const holidayInput: Parameters<TemporalToolImplementations['resolveHoliday']>[0] = {
        holidayName: input.holidayName,
        calendarContext: toCalendarContext(input.calendarContext),
      };
      if (input.year !== undefined) {
        holidayInput.year = input.year;
      }
      if (input.time !== undefined) {
        holidayInput.time = input.time;
      }

      const resolved = await options.implementations.resolveHoliday(holidayInput);
      const candidates = await collectCandidates(resolved.candidates);
      const output = { source: resolved.source, notes: resolved.notes, candidates };
      recordTool('resolve_holiday', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'resolve_holiday',
      description: 'Resolve a named holiday from calendar data. Use this for holiday expressions; do not propose holiday dates from memory.',
      schema: z.object({
        holidayName: z.string(),
        year: z.number().int().min(1900).max(2200).optional(),
        time: TimeOfDaySchema.optional(),
        calendarContext: CalendarContextSchema,
      }),
    },
  );

  const resolveClockTimeTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const output = await options.implementations.resolveClockTime({
        text: input.text,
        calendarContext: toCalendarContext(input.calendarContext),
      });
      recordTool('resolve_clock_time', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'resolve_clock_time',
      description: 'Parse explicit conventional clock-time text such as noon, midnight, 13:37, or 1:37pm into 24-hour time candidates.',
      schema: z.object({ text: z.string(), calendarContext: CalendarContextSchema }),
    },
  );

  const resolveTimeZoneTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const output = await options.implementations.resolveTimeZone({
        text: input.text,
        calendarContext: toCalendarContext(input.calendarContext),
      });
      recordTool('resolve_timezone', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'resolve_timezone',
      description: 'Resolve explicit timezone text into validated IANA zones or fixed UTC/GMT offsets. Ambiguous abbreviations return clarification candidates instead of silently choosing.',
      schema: z.object({ text: z.string(), calendarContext: CalendarContextSchema }),
    },
  );

  const shiftDateTimeTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const candidate = await options.implementations.shiftDateTime({
        base: resolveAgentBase(input.base, enrichedCandidates),
        delta: cleanDelta(input.delta),
        ...(input.time === undefined ? {} : { time: input.time }),
        calendarContext: toCalendarContext(input.calendarContext),
      });
      const enriched = await enrichCandidate(candidate, request, options.implementations);
      markCandidate();
      enrichedCandidates.set(enriched.candidate.id, enriched);
      const output = compactEnrichedCandidate(enriched);
      recordTool('shift_datetime', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'shift_datetime',
      description: 'Apply timezone-aware date/time arithmetic to a base instant, date, or zoned date-time. If a normalized clock time is already known, include time to set it on the shifted date in the same tool call.',
      schema: z.object({
        base: AgentBaseDateTimeSchema,
        delta: z.object({
          years: z.number().optional(),
          months: z.number().optional(),
          weeks: z.number().optional(),
          days: z.number().optional(),
          hours: z.number().optional(),
          minutes: z.number().optional(),
        }),
        time: TimeOfDaySchema.optional(),
        calendarContext: CalendarContextSchema,
      }),
    },
  );

  const setClockTimeTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const candidate = await options.implementations.setClockTime({
        base: resolveAgentBase(input.base, enrichedCandidates),
        time: input.time,
        calendarContext: toCalendarContext(input.calendarContext),
      });
      const enriched = await enrichCandidate(candidate, request, options.implementations);
      markCandidate();
      enrichedCandidates.set(enriched.candidate.id, enriched);
      const output = compactEnrichedCandidate(enriched);
      recordTool('set_clock_time', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'set_clock_time',
      description: 'Apply a normalized 24-hour clock time to the date from a candidate, instant, plain date, or zoned date-time.',
      schema: z.object({
        base: AgentBaseDateTimeSchema,
        time: TimeOfDaySchema,
        calendarContext: CalendarContextSchema,
      }),
    },
  );

  const proposeCandidateTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const isoInstant = input.isoInstant ?? epochSecondsToIso(input.epochSeconds);
      const candidate = candidateFromProposal({
        isoInstant,
        timeZone: input.timeZone ?? request.calendarContext.timeZone,
        precision: input.precision,
        assumptions: input.assumptions,
      });
      const enriched = await enrichCandidate(candidate, request, options.implementations);
      markCandidate();
      enrichedCandidates.set(enriched.candidate.id, enriched);
      agentProposedCandidateIds.add(enriched.candidate.id);
      const output = compactEnrichedCandidate(enriched);
      recordTool('propose_candidate', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'propose_candidate',
      description: 'Propose a candidate timestamp. The graph will enrich and validate it; this does not finalize the answer.',
      schema: z.object({
        isoInstant: z.string().optional(),
        epochSeconds: z.number().optional(),
        timeZone: z.string().optional(),
        precision: z.enum(['date', 'time', 'datetime', 'relative']),
        assumptions: z.array(z.string()).default([]),
        rationale: z.string(),
      }).refine((value) => value.isoInstant !== undefined || value.epochSeconds !== undefined, {
        message: 'Either isoInstant or epochSeconds is required.',
      }),
    },
  );

  const finalizeCandidateTool = tool(
    async (input) => {
      const startedAt = nowMs();
      const candidate = enrichedCandidates.get(input.candidateId);
      if (
        !candidate
        || !candidate.finalizable
        || !discordReferenceFinalCandidateIsGrounded(candidate, request.text, request.calendarContext.timeZone)
      ) {
        const output = { accepted: false, error: 'Candidate must be proposed or resolved by a tool, enriched, and validation-passing before finalization.' };
        recordTool('finalize_candidate', input, output, startedAt);
        return JSON.stringify(output);
      }
      finalizedCandidateId = input.candidateId;
      finalizedRationale = input.rationale;
      clarificationResponseRef.current = null;
      const output = { accepted: true, candidate: compactEnrichedCandidate(candidate) };
      recordTool('finalize_candidate', input, output, startedAt);
      return JSON.stringify(output);
    },
    {
      name: 'finalize_candidate',
      description: 'Finalize one candidate that was previously proposed or resolved by a tool and validated. Only use candidate IDs returned by tool output.',
      schema: z.object({ candidateId: z.string(), rationale: z.string() }),
    },
  );

  const askClarificationTool = tool(
    async (input) => {
      const startedAt = nowMs();
      if (finalizedCandidateId) {
        const output = { accepted: false, error: 'A candidate has already been finalized; not asking for clarification.' };
        recordTool('ask_clarification', input, output, startedAt);
        return JSON.stringify(output);
      }

      const requestedAlternatives = input.alternatives
        .map((alternative) => {
          const enriched = enrichedCandidates.get(alternative.candidateId);
          if (
            !enriched
            || !canUseForClarification(enriched)
            || !discordReferenceClarificationCandidateIsGrounded(enriched, request.text, request.calendarContext.timeZone)
          ) {
            return null;
          }
          return alternativeFromEnrichedCandidate(
            clarificationLabelForCandidate(
              alternative.label,
              enriched,
              request.text,
              request.calendarContext.timeZone,
            ),
            enriched,
            'agent+tools',
            0.8,
            request.text,
          );
        })
        .filter((alternative): alternative is TemporalClarificationAlternative => alternative !== null);
      const alternatives = uniqueAlternativesByEpoch(requestedAlternatives);
      const output = requestedAlternatives.length === input.alternatives.length
        ? { accepted: true, question: input.question, alternatives: alternatives.map(compactClarificationAlternative) }
        : { accepted: false, error: 'All clarification alternatives must reference existing usable candidate IDs.' };
      recordTool('ask_clarification', input, output, startedAt);
      if (output.accepted) {
        clarificationResponseRef.current = {
          status: 'needs_clarification',
          confidence: 0,
          method: 'agent+tools',
          assumptions: [],
          ambiguity: [input.rationale],
          validation: {
            passed: false,
            warnings: [input.rationale],
            checks: ['agent_clarification'],
          },
          clarificationQuestion: input.question,
          clarificationAlternatives: alternatives,
          debug: { candidateCount: enrichedCandidates.size, agentAttempts: 0, toolPasses: 0, trace },
        };
      }
      return JSON.stringify(output);
    },
    {
      name: 'ask_clarification',
      description: 'Ask the user to choose between one or more plausible timestamp candidates. Only use candidate IDs returned by previous candidate-producing tools. Labels should be short choice text, not full formatted dates. Candidates can be validation-passing or candidates whose only validation issue is the ambiguity being clarified.',
      schema: z.object({
        question: z.string(),
        rationale: z.string(),
        alternatives: z.array(z.object({
          label: z.string(),
          candidateId: z.string(),
        })).min(1),
      }),
    },
  );

  const tools = [
    parseExpressionTool,
    resolveCalendarQueryTool,
    resolveHolidayTool,
    resolveClockTimeTool,
    resolveTimeZoneTool,
    shiftDateTimeTool,
    setClockTimeTool,
    proposeCandidateTool,
    finalizeCandidateTool,
    askClarificationTool,
  ];
  const model = createChatModel(options.openaiApiKey, modelName, reasoningEffort, options.onModelUsage, options.openaiFetch);
  const modelWithTools = model.bindTools(tools, { parallel_tool_calls: true });

  const llmCall = async (state: typeof MessagesAnnotation.State) => {
    const startedAt = nowMs();
    const system = systemPrompt(request, agentContext);
    const messages = [new SystemMessage(system), ...state.messages];
    const result = await modelWithTools.invoke(messages, {
      ...(callbacks === undefined ? {} : { callbacks }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const usage = modelUsageFromUnknown(result.usage_metadata ?? result.response_metadata);
    agentInputTokens += usage.inputTokens;
    agentOutputTokens += usage.outputTokens;
    firstLlmResponseMs ??= elapsedMs(agentGraphStartedAt);
    trace.push({
      index: trace.length + 1,
      type: 'llm',
      name: 'agent',
      durationMs: elapsedMs(startedAt),
      input: {
        messageCount: messages.length,
        systemPromptChars: system.length,
        totalMessageChars: messageContentChars(messages),
      },
      output: summarizeAiMessage(result),
    });
    return { messages: [result] };
  };
  const toolNode = new ToolNode(tools);
  const shouldContinue = (state: typeof MessagesAnnotation.State) => {
    const lastMessage = state.messages.at(-1);
    if (finalizedCandidateId || clarificationResponseRef.current) {
      return END;
    }
    if (countToolMessages(state.messages) >= maxToolCalls) {
      return END;
    }
    if (lastMessage instanceof AIMessage && lastMessage.tool_calls?.length) {
      return 'toolNode';
    }
    return END;
  };
  const graph = new StateGraph(MessagesAnnotation)
    .addNode('llmCall', llmCall)
    .addNode('toolNode', toolNode)
    .addEdge(START, 'llmCall')
    .addConditionalEdges('llmCall', shouldContinue, ['toolNode', END])
    .addConditionalEdges('toolNode', () => {
      if (finalizedCandidateId || clarificationResponseRef.current) {
        return END;
      }
      if (autoFinalizeSoleCandidate('Auto-finalized the only validated candidate after a tool pass.')) {
        return END;
      }
      return 'llmCall';
    }, ['llmCall', END])
    .compile();

  const finalState = await graph.invoke(
    { messages: [new HumanMessage(userPrompt(request))] },
    {
          ...(callbacks === undefined ? {} : { callbacks }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          runName: 'temporal-coalescing-graph',
          tags: ['temporal-parse'],
          metadata: {
            model: modelName,
            timeZone: request.calendarContext.timeZone,
          },
        },
  );
  const toolPasses = countToolMessages(finalState.messages);
  const agentAttempts = countAgentMessages(finalState.messages);

  function unfinishedResponse(): TemporalParseResponse {
  if (clarificationResponseRef.current) {
    const response = clarificationResponseRef.current;
    response.debug = response.debug ?? {};
    response.debug.candidateCount = enrichedCandidates.size;
    response.debug.agentAttempts = agentAttempts;
    response.debug.toolPasses = toolPasses;
    response.debug.trace = trace;
    attachAgentDebug(response);
    return response;
  }

  const response = responseFromUnfinalizedAgent(enrichedCandidates.size, toolPasses, agentAttempts, trace, getLangfuseTraceId(langfuseHandler));
  attachAgentDebug(response);
  return response;
  }

  if (!finalizedCandidateId && !autoFinalizeSoleCandidate('Auto-finalized the only validated candidate after the agent stopped without calling finalize_candidate.')) {
    return unfinishedResponse();
  }

  const finalizedId = finalizedCandidateId;
  if (finalizedId === null) {
    return null;
  }

  const finalized = enrichedCandidates.get(finalizedId);
  if (!finalized) {
    return null;
  }

  const finalValidationStartedAt = nowMs();
  const runFinalValidation = shouldRunFinalValidation(finalized, agentProposedCandidateIds);
  const finalValidation = runFinalValidation
    ? await validateFinalAnswer(model, request, finalized, finalizedRationale, trace, callbacks, options.signal)
    : skippedFinalValidation(finalized);
  trace.push({
    index: trace.length + 1,
    type: 'final_validation',
    name: runFinalValidation ? 'llm_final_validation' : 'skipped_final_validation',
    durationMs: elapsedMs(finalValidationStartedAt),
    output: finalValidation,
  });
  if (!finalValidation.accepted) {
    const response = responseFromRejectedFinalValidation(
      finalized,
      finalValidation,
      enrichedCandidates.size,
      toolPasses,
      agentAttempts,
      trace,
      'agent+tools',
      getLangfuseTraceId(langfuseHandler),
    );
    attachAgentDebug(response);
    return response;
  }

  const response = responseFromEnrichedCandidate(
    finalized,
    'agent+tools',
    Math.min(0.9, Math.max(0.5, finalValidation.confidence)),
    finalizedRationale,
    enrichedCandidates.size,
    toolPasses,
    agentAttempts,
    trace,
    finalValidation,
    getLangfuseTraceId(langfuseHandler),
    request.text,
  );
  attachAgentDebug(response);
  return response;
}

function countToolMessages(messages: BaseMessage[]): number {
  return messages.filter((message) => message.getType() === 'tool').length;
}

function countAgentMessages(messages: BaseMessage[]): number {
  return messages.filter((message) => message.getType() === 'ai').length;
}

function messageContentChars(messages: BaseMessage[]): number {
  return messages.reduce((total, message) => total + contentChars(message.content), 0);
}

export function contentChars(content: unknown): number {
  if (typeof content === 'string') {
    return content.length;
  }
  if (Array.isArray(content)) {
    return content.reduce((total, part) => total + contentChars(part), 0);
  }
  if (content === undefined || content === null) {
    return 0;
  }
  return JSON.stringify(content).length;
}

function toCalendarContext(input: z.infer<typeof CalendarContextSchema>): CalendarContext {
  const calendarContext: CalendarContext = {
    referenceInstant: input.referenceInstant,
    timeZone: input.timeZone,
  };
  if (input.locale !== undefined) {
    calendarContext.locale = input.locale;
  }
  if (input.country !== undefined) {
    calendarContext.country = input.country;
  }
  if (input.subdivision !== undefined) {
    calendarContext.subdivision = input.subdivision;
  }
  return calendarContext;
}

function resolveAgentBase(
  input: z.infer<typeof AgentBaseDateTimeSchema>,
  enrichedCandidates: Map<string, EnrichedCandidate>,
): Parameters<TemporalToolImplementations['shiftDateTime']>[0]['base'] {
  if ('candidateId' in input) {
    const enriched = enrichedCandidates.get(input.candidateId);
    if (!enriched) {
      throw new Error(`Unknown candidateId ${input.candidateId}.`);
    }
    return { zonedDateTime: enriched.candidate.zonedDateTime };
  }
  return input;
}
