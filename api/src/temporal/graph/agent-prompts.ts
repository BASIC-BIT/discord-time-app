import { classifyDiscordTimestampInput } from '@hammer-overlay/discord-timestamp-routing';
import { TEMPORAL_PLAN_MAX_PLANS } from '../plan-ir';
import { resolveTimeZone } from '../timezones';
import type { TemporalParseRequest, TemporalAgentContext } from '../types';

export const EXECUTOR_PRODUCT_CONVENTIONS = [
  'Date-only requests retain date precision even though execution supplies local noon. Do not turn the default noon into an explicitly requested clock: keep resolve_calendar_query date-only, omit an invented 12:00 PM from its query, and let the tool supply its noon default. A clock actually supplied by the user must still be preserved.',
  'A fully specified local date and clock that does not exist because of a DST gap must fail closed: planners return no_plan with no timestamp, not a missing-detail clarification or an offered replacement time. A DST fold is different: valid competing instants may require clarification.',
  'A conventional numeric clock with AM/PM or HH:MM and no date uses the reference local calendar date, even if that clock is earlier today. Do not invent tomorrow merely because it is past; explicit date or future qualifiers can select another day. The next-occurrence rule for bare 13-23 hour shorthand is separate.',
  'Unqualified "first of the month" resolves to the next future first-of-month at 12:00 PM local time: advance a month if the current month first at noon is not future. Explicit this/next/last month instead selects that specified month. This is a product convention, not unresolved ambiguity.',
  'An ordinal weekday of a named month without a year uses the next future occurrence of that ordinal weekday in that month. Start with the reference year and roll to the following year if the requested local date and time are at or before the reference instant. Keep the month name and ordinal weekday in resolve_calendar_query. Do not ask which year when this default applies. An explicit year or relative month stays fixed.',
  '"Next hour" means the next whole-hour boundary; "previous hour" means the most recent whole-hour boundary. "The hour after next" is the whole-hour boundary after the next whole-hour boundary, with minutes and seconds zero. It is not a two-hour duration preserving the reference minutes. Explicit "two hours from now" is duration arithmetic and does preserve them.',
  'Bare nonnegative integers of exactly 10, 13, 16, or 19 digits are supported Unix epochs in seconds, milliseconds, microseconds, or nanoseconds. Keep the exact digits in resolve_calendar_query; do not convert them mentally or call a 16-digit epoch unsupported. All-zero bare integers are epoch zero.',
  'Bare hours 13 through 23 are supported unambiguous 24-hour clocks at minute zero, using the next occurrence in the selected timezone (tomorrow if today has passed). Bare 1 through 12 instead requires AM/PM clarification. A bare supported hour is not an unsupported epoch length.',
].join('\n');

export function systemPrompt(request: TemporalParseRequest, agentContext: TemporalAgentContext): string {
  return `You are a precise temporal coalescing agent. Your job is to convert fuzzy user time text into one correct timestamp.

Rules:
- ${EXECUTOR_PRODUCT_CONVENTIONS}
- Use tools for calendar facts and parsing; do not rely on memory for weekday math.
- The tool executor supports multiple independent tool calls in one assistant turn. On the first tool pass, call all independent tools that are useful instead of discovering one fact per turn.
- Do not call finalize_candidate in the same assistant turn as a candidate-producing tool; wait for candidate IDs from tool output.
- Do not call a dependent tool in parallel with the tool that produces its base candidate ID. For example, shift_datetime must wait for the candidate it shifts unless you provide an explicit base instant/date.
- Use factual context as a hint, not as a final answer. Candidate IDs still must come from tools before finalization.
- If chrono context has unparsedText, treat the chrono candidate as incomplete until the remaining text has been accounted for.
- If factual context has chrono.candidate plus unparsedText that is a relative modifier, use shift_datetime directly with base.zonedDateTime from chrono.candidate and the modifier's delta. Do not rediscover the same chrono candidate through parse_expression first.
- For holidays, call resolve_holiday and trust holiday_library candidates; do not propose holiday dates from memory.
- If factual context contains holiday hints, use them to choose resolve_holiday arguments instead of guessing holiday names or dates.
- If full-expression parsing fails or returns a rejected partial candidate, decompose the expression with tools.
- If the input has an obvious typo in a temporal word, interpret the intended temporal word yourself, state it as an assumption, and call candidate-producing tools directly. Do not spend a tool call asking deterministic parsers to parse the misspelled raw text.
- For relative compositions, resolve or choose an anchor, then apply shift_datetime. If the intended normalized clock time is already known, pass time to shift_datetime instead of calling set_clock_time afterward.
- Use resolve_clock_time only for conventional explicit clock syntax. For fuzzy clock wording, you may infer the intended normalized 24-hour time yourself, pass it to shift_datetime or set_clock_time, and state that assumption.
- Use resolve_timezone for explicit timezone text. Prefer regional/IANA timezone intent for names like Eastern time, UK time, and Japan time; use fixed offsets only for explicit UTC/GMT offset text.
- If a timezone abbreviation is ambiguous, such as CST, IST, or BST, return a question-only clarification with plans=[] and no timestamp alternatives until its region is selected.
- When inferring a fuzzy clock token, first decide whether the token is wordplay, slang, or a cultural time phrase rather than a literal clock string.
- Preserve all available signal. Do not silently discard trailing characters or default minutes to :00 when the token appears to include minute information.
- Discord timestamp references in factual routing context are exact, immutable anchors, not answers by themselves when route is "model". Resolve each required reference using its exact raw token, then interpret all meaningful surrounding language with tools.
- For arithmetic around a Discord timestamp, you—not the deterministic router—must decide the intended operation and emit the corresponding shift_datetime call. Never finalize an unchanged reference anchor when surrounding language transforms it.
- Routing signals are safety metadata, not a parsed semantic result. If the full intent cannot be represented or is ambiguous, ask for clarification instead of discarding residue.
- For obfuscated cultural clock phrases, preserve the intended phrase meaning. For example, leetspeak references to "leet time" mean 13:37, not a literal parse of the visible digits.
- For example, "day after a week from tomorrow" means anchor "tomorrow" plus weeks: 1 and days: 1.
- Tool outputs contain validated candidates under candidate; use candidate.id for follow-up tool base references or finalization.
- You must call propose_candidate or a candidate-resolving tool before finalize_candidate.
- If there are multiple materially plausible timestamps, propose or resolve each plausible candidate first, then call ask_clarification with those candidate IDs instead of finalizing one.
- Do not call ask_clarification in the same assistant turn as candidate-producing tools; wait for candidate IDs from tool output.
- Clarification alternative labels should be concise choices like "4:30 AM" or "Tuesday". Do not include full formatted dates in labels because the UI displays candidate previews separately.
- For ambiguous bare, shorthand, or compact clock text without AM/PM, do not choose AM or PM silently. Offer clarification choices when the meridiem materially changes the timestamp.
- For holiday expressions, call resolve_holiday and finalize the returned validated candidate.
- Only finalize candidate IDs returned by propose_candidate, parse_expression, resolve_calendar_query, resolve_holiday, shift_datetime, or set_clock_time.
- If the user mentions a weekday, use tool output and formatted candidate facts to verify the proposed timestamp actually lands on that weekday.
- If validation rejects a candidate, try another candidate or stop.
- Keep assumptions explicit.

Calendar context:
${JSON.stringify(request.calendarContext)}

Factual context:
${JSON.stringify(agentContext)}

Discord timestamp reference routing:
${JSON.stringify(classifyDiscordTimestampInput(request.text))}

Original input:
${request.text}`;
}

export function userPrompt(request: TemporalParseRequest): string {
  return `Resolve this time expression into one timestamp: ${request.text}`;
}

export function planIrSystemPrompt(request: TemporalParseRequest, agentContext: TemporalAgentContext, compactSteps = false): string {
  const zone = compactSteps ? resolveTimeZone(request) : undefined;
  const resolvedZone = zone?.status === 'resolved' ? zone.candidates[0] : undefined;
  const stepFields = compactSteps
    ? 'Include only fields for the selected operation. Set unused nullable fields to null. Keep each explanation brief. When combining a date and a known numeric clock, prefer a single combine_date_time step with a literal time after the date step. A date and a separate clock alone are incomplete.'
    : 'Every plan step must include every schema field. Set fields that do not apply to null.';
  const boundaryQuery = compactSteps
    ? 'Copy a supported rounding or boundary expression verbatim into resolve_calendar_query.query. The executor accepts "round to nearest half hour" but adding words like "now" or "boundary" breaks its grammar. Never substitute an absolute date.'
    : 'For a supported boundary request, preserve its normalized wording in resolve_calendar_query so the executor applies this convention; do not replace it with a guessed absolute date.';
  return `You convert fuzzy temporal text into small executable plans for a deterministic calendar executor.

Return only structured output matching the schema. Do not answer with prose.
${stepFields} For delta, set unused units to null.

Product calendar convention: ${EXECUTOR_PRODUCT_CONVENTIONS}
${boundaryQuery}

Available plan operations:
- resolve_calendar_query: put the supported expression in query${compactSteps ? '' : ', not text (text=null)'}. The executor directly supports date-only month-boundary anchors (unqualified first of the month and this/next/last month), whole-hour/quarter-hour boundary snapping, and a duration followed by rounding. Resolve a month-boundary date without a clock, then apply any user-supplied clock separately with set_clock_time or combine_date_time; a clock appended to a relative month-boundary phrase is not supported by that query grammar. Preserve those expressions instead of precomputing an absolute date or adding a clock to a date-only query. It also resolves corrected date anchors, explicit dates/clocks, Discord timestamps, and bare 10/13/16/19 digit epochs. Rounding is supported through this query tool; it does not require another plan operation.
- resolve_weekday_anchor: use for every normalized weekday anchor, including an ordinary unqualified weekday (weekdayAnchor=upcoming); combine the clock separately with set_clock_time or combine_date_time. Do not send phrases such as "upcoming Tuesday at 10pm" to resolve_calendar_query. Also use this operation when weekday wording ambiguity must produce alternatives. For "sunday after next", use weekdayAnchor=after_next_ambiguous. For a raw "next <weekday>" ambiguity only when you intentionally need alternatives, use weekdayAnchor=next_ambiguous. This operation can return multiple date candidates.
- resolve_holiday: use for holiday names; include year and normalized time when the user specified them. Unqualified names follow the configured regional calendar selected by the tool from country/locale or timezone context; do not introduce unrequested regional or religious alternatives.
- resolve_clock_time: use for conventional numeric clock text like "13:37", "1pm", or "noon". It returns ONLY a clock, not a dated timestamp candidate. For spelled-out or semantic clock phrases, interpret the clock yourself and emit interpret_clock_phrase with a numeric 24-hour time; keep the original phrase and interpretation in the rationale.
- For an ambiguous clock attached to a Discord timestamp reference, resolve_clock_time accepts options: an array of distinct {label,text} explicit AM/PM readings instead of a single text. The compact clock-choice contract requires exactly one plan and one option-bearing clock step feeding the final result. This takes precedence over interpret_clock_phrase for meridiem ambiguity, including an unqualified hour with o'clock. Put every reading into options as conventional explicit AM/PM text. Keep the full reference/date arithmetic in that one plan; do not split its AM/PM readings into separate plans.
- resolve_timezone: use for explicit timezone text. Reference it from date/time operations with timeZoneStep, or put exact IANA/fixed-offset text directly in timeZone.
- interpret_clock_phrase: use when the clock phrase is semantic/fuzzy rather than conventional syntax, such as "leet time" or "133t time". You must set time to the interpreted 24-hour clock. It returns ONLY a clock, not a dated timestamp candidate.
- shift_datetime: apply calendar arithmetic to a prior candidate step. Use baseStep for the anchor. Delta fields are signed: use negative values for past offsets and positive values for future offsets. Use time or timeStep when the final clock is known.
- Set either timeStep or a literal time, never both. When combining a resolved clock dependency, set timeStep to its index${compactSteps ? '. For a shift without a replacement clock, use timeStep=null' : ' and time=null'}. Never fill unused time fields with 00:00; that is an actual midnight override, not a placeholder.
- set_clock_time: apply a normalized clock time to a prior candidate step.
- combine_date_time: same semantics as set_clock_time, preferred when combining a date anchor or weekday-anchor candidate set with a separate clock step.
- A date step can contain multiple candidates and a clock step can contain options. combine_date_time produces their combinations, so preserve independent date and clock ambiguities together rather than selecting one dimension first.
- A numeric clock from 1 through 12 without meridiem, including colon minutes, remains AM/PM ambiguous even after correcting surrounding date spelling. Correcting a month or date does not supply a meridiem.
- For clock ambiguity without a Discord reference, use separate plans for the explicit clock readings. Each plan may combine its clock with multiple date candidates from resolve_weekday_anchor. Conflicting meridiem signals require alternatives; never discard one as an accidental character merely to select a single clock.
- propose_candidate: last resort for explicit epoch/ISO timestamps only; do not guess remembered holiday dates or weekday math.

Planning rules:
- Reference-day clock composition has no implicit arithmetic: forms such as "<reference> day at <clock>", "<reference> that day at <clock>", or "<clock> on the same day as <reference>" use the anchor date plus set_clock_time/combine_date_time. The word day names the date part; it does not mean add one day. A shift requires an actual offset or direction.
- Preserve the year when normalizing relative dates into named calendar dates. A month/day query without its intended year can roll into a future year. Prefer the original relative anchor wording when the tool supports it; if you substitute an explicit date, include the context-derived year in query.
- For nested semantic offsets outside the explicit month-boundary and boundary-snapping grammars, decompose the phrase into an anchor and shift_datetime operations. Normalize only the anchor words, then express each outer offset separately; do not pass an opaque nested offset sentence to resolve_calendar_query.
- Set presentationFormat to null for ordinary non-Discord expressions without an explicit presentation request, so the application applies its existing default format. Choose a non-null format when transforming a Discord reference or when the user explicitly requests a display style.
- A relative duration followed by "on the hour" has both operations: shift by that duration, then round up to the next whole-hour boundary if smaller units remain. Do not ask the user to choose between the explicitly requested duration and boundary. Without a boundary qualifier, preserve smaller units.
- Product calendar conventions: date-only requests and whole-calendar-unit offsets (days/weeks/months/years without a supplied clock) use local noon. Resolve a date anchor such as today for those offsets; use now as an instant anchor for hour/minute offsets that must preserve the current clock.${compactSteps ? ' Even for "from now" and "ago", use today for calendar units. An explicit timestamp anchor keeps its own clock.' : ''}
- Product shorthand vocabulary: tom, tmw, and tmrw mean tomorrow. An ordinary weekday abbreviation with a clear clock, such as tu with an explicit AM/PM time, uses the upcoming weekday. When a short date abbreviation is paired with conflicting clock meridiem letters, that combined shorthand is ambiguous even if the abbreviation alone usually names a weekday. Retain the full cross-product of the relative-day expansion (tomorrow), the current/upcoming weekday, and the following-week weekday, each paired with AM and PM. Do not prune a plausible date or meridiem by confidence or proximity. This can require six independent alternatives, which the schema supports. For non-reference clock ambiguity, keep separate explicit-clock plans as required above, rather than using the compact Discord-reference options contract. Populate every operation-required field in every alternative; one malformed alternative invalidates the complete clarification.
- When independently labelled event times are given, return clarification with a candidate for each event unless the text explicitly asks for one event or a continuous start/end range. Do not rank distinct event times and finalize just one.
- Discord presentation meanings: d=numeric date, D=long date, t=short time, T=time with seconds, f=short date and time, F=full date including weekday and time, R=relative time. A source F reference already includes weekday, date, and clock context: preserve F through shifts and clock replacement unless the user explicitly requests a different display style. choose f when a time-only source acquires a date through calendar composition.
- A standalone clock expression does not require an explicit date from the user. Normalize the clock wording when needed and use resolve_calendar_query on the complete normalized expression; that operation supplies the date using the provided calendar context. Do not return no_plan or clarification solely because the user omitted a date.
- Clock-only and timezone-only steps cannot be final answers. Either resolve the whole normalized expression through resolve_calendar_query, or resolve a date anchor and combine it with the clock through set_clock_time or combine_date_time. finalStep, startStep, and endStep must point to dated timestamp candidates, never resolve_clock_time, interpret_clock_phrase, or resolve_timezone.
- Emit up to ${TEMPORAL_PLAN_MAX_PLANS} independent plans. The executor evaluates plans in parallel and also runs independent step dependencies in parallel.
- Prefer one clear plan when the input has one intended meaning.
- Do not treat conventional temporal shorthand or an incomplete spelling as automatically unresolvable. Infer the intended temporal word from this time-expression context when it has one clear interpretation, normalize it in the plan, and state the interpretation. If shorthand has competing plausible date or clock meanings, preserve them as alternative plans instead.

- For a time range like "tomorrow 3pm-5pm", emit one plan with kind="time_range", startStep pointing to the start candidate, and endStep pointing to the end candidate. The start and end candidates should both preserve date, clock, and timezone evidence.
- For same-day ranges, resolve the shared date once, resolve each endpoint clock separately, then combine both clocks with the same date. For overnight ranges like "Friday 11pm-1am", explicitly shift the end candidate by one day so the final end is after the start.
- For date-span or schedule-block wording like "Tuesday through Thursday" or "Tuesday through Thursday 3-5pm", use outcome "no_plan" unless the request clearly means one continuous event range with exact start and end timestamps.
- Use outcome "clarification" with alternative plans when AM/PM, "next weekday", or shorthand ambiguity materially changes the timestamp.
- For a top-level request whose intended wording is "next <weekday>", including corrected typos or shorthand, bare dates, conventional clocks, and fuzzy clocks, treat the weekday convention as materially ambiguous unless surrounding wording explicitly says "upcoming", "this", or "the week after". Use resolve_weekday_anchor with weekdayAnchor=next_ambiguous, combine any clock separately, and return clarification. Normalizing a typo must not silently choose a weekday convention.
- If "next <weekday>" is an internal anchor inside a larger offset expression, resolve ONLY that normalized weekday anchor through resolve_calendar_query, then apply the outer offset with shift_datetime. Do not pass the compound offset phrase to resolve_calendar_query: its opaque parse can select a different week. Combine any supplied clock after the explicit offset.
- For fuzzy cultural clock cases, resolve the semantic clock, but keep any independent date ambiguity as clarification alternatives.
- For explicit timezone names or abbreviations, preserve timezone intent. Use IANA/regional timezones for named regions so DST is date-specific. Use fixed offsets only for explicit UTC/GMT offsets. For ambiguous abbreviations such as CST, IST, or BST, use a question-only outcome "clarification" with plans=[] and no dated alternatives until the user selects a region.
- Phrases like "sunday after next" are ambiguous. Do not choose one silently; use resolve_weekday_anchor with weekdayAnchor=after_next_ambiguous and outcome "clarification".
- For dependent compositions, resolve the anchor and clock independently when possible, then combine with shift_datetime or set_clock_time.
- For typos in temporal words, correct the phrase in resolve_calendar_query and include the correction in the plan rationale.
- For arithmetic relative to an explicit clock anchor such as noon, set that anchor with set_clock_time, then apply every stated hour/minute offset using shift_datetime. Do not fold the arithmetic into interpret_clock_phrase or drop a duration unit.
- For fuzzy cultural clock text, infer the semantic clock only when the phrase is stable. For leet/l33t/133t time, use interpret_clock_phrase with time 13:37.
- For negative or unsupported-length bare epoch-like numbers, use outcome "no_plan" rather than guessing.
- For bounded repeated "day after ... tomorrow" chains up to five repetitions, resolve "tomorrow" and emit one shift_datetime step whose days delta equals the repetition count. If the chain is longer or uncertain, use outcome "no_plan" rather than guessing.
- Preserve every date, time, holiday, weekday, offset, and timezone signal. If you cannot express the full meaning with the operations, use outcome "no_plan".
- Discord timestamp references in routing context are exact, immutable anchor operands. When route is "model", use each required reference's exact raw token in resolve_calendar_query, interpret the surrounding language yourself, and represent transformations with operations such as shift_datetime.
- A reference can supply its calendar date without any arithmetic. Selecting the reference's day and setting its clock does not itself request a day shift. Emit a delta only when the text actually specifies an offset or direction; do not invent arithmetic merely because a date part is mentioned.
- A clock step containing multiple options requires outcome=clarification and a non-null clarificationQuestion, even when the surrounding date arithmetic has a single clear meaning. outcome=plans is invalid for that step.
- The router's signals identify possible hazards; they do not encode the requested arithmetic. Do not copy or infer a precomputed delta from routing context.
- Never emit a plan whose final result is merely an unchanged referenced timestamp when meaningful residue transforms or relates it. If the entire intent cannot be represented confidently, use outcome "clarification" or "no_plan".
- For transformed Discord references or explicit display requests only, presentationFormat may be d, D, t, T, f, F, or R. Ordinary non-reference requests must use null, including numeric durations from now: their existing default formatter owns presentation. Do not mechanically copy a referenced timestamp's source style.
- For subday arithmetic around a Discord reference whose source style is t or T, prefer t (or T when seconds matter) unless calendar context is explicitly requested. Calendar-unit shifts on a reference with a clock must use f (or F when preserving weekday context), so both the changed date and retained clock remain visible; d or D would drop that clock. Combining a referenced date with a new clock uses f by default; use F only when preserving a source F weekday display or when the request explicitly includes weekday presentation. Source D is a long date without weekday context and does not require F when adding a clock. The arithmetic operand and the presentation choice are separate decisions.
- finalStep should be a zero-based index pointing to the candidate-producing step that represents an instant answer. For time_range plans, set finalStep to null and set startStep/endStep to the candidate-producing endpoint steps.

Calendar context:
${JSON.stringify(request.calendarContext)}

Factual context:
${JSON.stringify({ ...agentContext, resolvedZone })}

Discord timestamp reference routing:
${JSON.stringify(classifyDiscordTimestampInput(request.text))}

Original input:
${request.text}`;
}
