/**
 * Live web search for suggestion and current-info asks (T-233, D-062).
 *
 * `TRAV_WEB_SEARCH=on` lets the main chat model use Anthropic's server-side
 * web search tool on addressed group questions: "what should we do this
 * afternoon", "is the tile museum open monday", "any benfica games coming
 * up?", "good seafood near Alfama". Since T-238 (D-068) the gate is deny
 * first: any question that passes every deny rule is offered the tool and
 * the model decides whether to search. Never on expense, balance, settings,
 * approval, roster or onboarding turns, or on anything that changes state. Off by
 * default, and always off offline (`TRAV_OFFLINE=1` or no key), under Vitest
 * unless a test passes a config, and in evals (they pass their own env).
 *
 * For other features (the morning-ideas job, T-232), the whole contract is:
 *
 *   const ws = suggestionModelOptions({ config, modelMode: model.mode, stores, groupId, trip, now });
 *   const req = ws === undefined ? base : webSearchRequest(base, ws);
 *   const res = await model.complete(req);
 *   const done = afterWebSearch({ config, stores, groupId, trip, now, members }, res);
 *   // send done.text (it already has links cleaned and any "couldn't check live" note);
 *   // hand done.events to the runtime's `onWebSearchEvent`.
 *
 * `suggestionModelOptions` returns undefined whenever search is not allowed
 * (switch off, offline, daily cap reached): the caller's request is then the
 * same request it always was. The same per-turn and per-day caps apply to
 * every caller because the count lives in the group's runtime state.
 *
 * Safety (SAFETY §2.4, CLAUDE.md §2): a web-search request carries only the
 * read-only tools in `WEB_SEARCH_READ_ONLY_TOOLS` (enforced three times: here
 * when the request is built, in the live client before any spend, and in the
 * loop before any tool runs). Result titles and cited text are screened with
 * the injection patterns; a hit is logged (domain and pattern name, a short
 * quote) to the runtime log and `.trav/injection-log.jsonl`, and the model is
 * told nothing extra. Queries are screened for member names, handles, phone
 * numbers and emails (logged by type and count only). The reply still goes
 * through the outbound screen (family mode, roast gates).
 */
import type { GroupId, IsoDateTime, Member, Stores, Trip } from '@trav/core';
import { localDate, TravError } from '@trav/core';
import { classifyApprovalText } from '../approval/events.js';
import { detectInjection } from '../untrusted.js';
import { alreadyDoneScan, NO_ALREADY_DONE, type AlreadyDoneScan } from '../places/alreadyDone.js';
import { parseBalanceAsk } from '../balances/ask.js';
import { isBookingAsk, isIdeasAsk } from '../booking/disabled.js';
import { detectRollCall, parseRosterUpdate, saysAttendance } from '../roster/index.js';
import type {
  CompletionRequest,
  CompletionResponse,
  ModelEnv,
  ToolSpec,
  WebSearchToolOptions,
  WebSearchToolType,
} from '../model/client.js';
import { join } from 'node:path';
import {
  NEEDS_NORMAL_TURN_TOOL,
  DEFAULT_WEB_SEARCH_TOOL_TYPE,
  WEB_SEARCH_MAX_CONTINUATIONS,
  WEB_SEARCH_READ_ONLY_TOOLS,
  WEB_SEARCH_TOOL_TYPES,
} from '../model/webSearch.js';
import { withWebSearchPrompt } from '../prompts/index.js';
import { parseSuggestAsk } from '../tiers/suggest.js';
import { ticketsGateText, ticketsInfoAsk } from '../tickets/ask.js'; // T-243
import type { WebSearchEvent } from './screen.js';
import { finishWebSearchReply, screenWebSearchReport } from './screen.js';

export type { LinkLimits, LinkSources, WebSearchEvent } from './screen.js';
export {
  COULDNT_CHECK_LIVE_TEXT,
  WEB_SEARCH_WITHHELD_TEXT,
  appendInjectionLog,
  cleanLinks,
  finishWebSearchReply,
  linkSourcesOf,
  replyWithholdPattern,
  screenQueries,
  screenWebSearchReport,
} from './screen.js';

/**
 * Said when a web-search turn fails outright (r2 flaw 4). Not the general
 * "no charge went through" line: a search turn can't buy anything, so
 * bringing up money there only confuses.
 */
export const WEB_SEARCH_TURN_FAILED_TEXT = "couldn't get to that just now. @ me again in a minute";

const WEB_SEARCH_TURN_ERRORS = new WeakSet<object>();

/** Marks an error as thrown on a web-search turn, so the failure line fits. Returns it for `throw`. */
export function markWebSearchTurnError(e: unknown): unknown {
  if (typeof e === 'object' && e !== null) WEB_SEARCH_TURN_ERRORS.add(e);
  return e;
}

export function isWebSearchTurnError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && WEB_SEARCH_TURN_ERRORS.has(e);
}

// ---------- config ----------

export const DEFAULT_WEB_SEARCH_MAX_PER_TURN = 3;
export const DEFAULT_WEB_SEARCH_MAX_PER_DAY = 40;

export interface WebSearchConfig {
  readonly enabled: boolean;
  /** `max_uses` for one turn, across rounds and `pause_turn` continuations. */
  readonly maxPerTurn: number;
  /** Searches per group per trip-local day. */
  readonly maxPerDay: number;
  /** `blocked_domains` (empty by default). */
  readonly blockedDomains: readonly string[];
  readonly toolType: WebSearchToolType;
  readonly maxContinuations: number;
  /** Where injection hits are appended (`<stateDir>/injection-log.jsonl`); absent ⇒ runtime log only. */
  readonly injectionLogPath?: string;
}

export const WEB_SEARCH_OFF: WebSearchConfig = {
  enabled: false,
  maxPerTurn: DEFAULT_WEB_SEARCH_MAX_PER_TURN,
  maxPerDay: DEFAULT_WEB_SEARCH_MAX_PER_DAY,
  blockedDomains: [],
  toolType: DEFAULT_WEB_SEARCH_TOOL_TYPE,
  maxContinuations: WEB_SEARCH_MAX_CONTINUATIONS,
};

function trimmed(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t === undefined || t.length === 0 ? undefined : t;
}

function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  const t = trimmed(raw);
  if (t === undefined) return fallback;
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 1000) {
    throw new TravError('invalid_argument', `${name} must be a whole number from 1 to 1000`);
  }
  return n;
}

/** `TRAV_WEB_SEARCH`: `on`, `off`, or unset. Anything else is refused at startup. */
export function parseWebSearchSwitch(raw: string | undefined): 'on' | 'off' | undefined {
  const t = trimmed(raw)?.toLowerCase();
  if (t === undefined) return undefined;
  if (t === 'on' || t === 'off') return t;
  throw new TravError('invalid_argument', 'TRAV_WEB_SEARCH must be on or off');
}

/** A domain list entry: a bare host, no scheme, path or wildcard tricks. */
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Reads `TRAV_WEB_SEARCH`, `TRAV_WEB_SEARCH_MAX_PER_TURN`,
 * `TRAV_WEB_SEARCH_MAX_PER_DAY`, `TRAV_WEB_SEARCH_BLOCKED_DOMAINS` (comma
 * separated) and `TRAV_WEB_SEARCH_TOOL`. Enabled only when the switch is `on`
 * and the model env is live (no `TRAV_OFFLINE`, a key present).
 */
export function readWebSearchConfig(
  env: Readonly<Record<string, string | undefined>>,
  modelEnv: Pick<ModelEnv, 'offline' | 'stateDir'> & { readonly apiKey?: string },
): WebSearchConfig {
  const on = parseWebSearchSwitch(env['TRAV_WEB_SEARCH']) === 'on';
  const blocked = (trimmed(env['TRAV_WEB_SEARCH_BLOCKED_DOMAINS']) ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length > 0);
  const bad = blocked.find((d) => !DOMAIN.test(d));
  if (bad !== undefined) {
    throw new TravError(
      'invalid_argument',
      'TRAV_WEB_SEARCH_BLOCKED_DOMAINS takes bare domains like example.com, comma separated',
    );
  }
  const toolRaw = trimmed(env['TRAV_WEB_SEARCH_TOOL']);
  const toolType = WEB_SEARCH_TOOL_TYPES.find((t) => t === toolRaw);
  if (toolRaw !== undefined && toolType === undefined) {
    throw new TravError(
      'invalid_argument',
      `TRAV_WEB_SEARCH_TOOL must be one of ${WEB_SEARCH_TOOL_TYPES.join(', ')}`,
    );
  }
  const live = !modelEnv.offline && modelEnv.apiKey !== undefined && modelEnv.apiKey.length > 0;
  return {
    enabled: on && live,
    maxPerTurn: positiveInt(
      'TRAV_WEB_SEARCH_MAX_PER_TURN',
      env['TRAV_WEB_SEARCH_MAX_PER_TURN'],
      DEFAULT_WEB_SEARCH_MAX_PER_TURN,
    ),
    maxPerDay: positiveInt(
      'TRAV_WEB_SEARCH_MAX_PER_DAY',
      env['TRAV_WEB_SEARCH_MAX_PER_DAY'],
      DEFAULT_WEB_SEARCH_MAX_PER_DAY,
    ),
    blockedDomains: blocked,
    toolType: toolType ?? DEFAULT_WEB_SEARCH_TOOL_TYPE,
    maxContinuations: WEB_SEARCH_MAX_CONTINUATIONS,
    injectionLogPath: join(modelEnv.stateDir, 'injection-log.jsonl'),
  };
}

// ---------- which turns may search ----------

/**
 * `question` (T-238): any other addressed question or request that passed
 * every deny rule; the model decides whether it needs a search.
 */
export type WebSearchAskKind = 'suggestion' | 'current_info' | 'question';

/** Asks whose answer depends on now: hours, closures, what's on, entry prices, weather. */
const CURRENT_INFO: readonly RegExp[] = [
  // "is the tile museum open monday", never "is dad open to sushi"
  /\b(?:is|are|was|will)\b[^?.!\n]{1,60}\b(?:open|closed)\b(?! to\b)/,
  /\b(?:opening |closing )?(?:hours|times)\b[^?.!\n]{0,12}\b(?:for|of|at)\b/,
  /\bopen(?:ing)? (?:hours|times)\b/,
  /\b(?:when|what time) (?:does|do|is|are|will)\b[^?.!\n]{1,80}\b(?:open|opens|close|closes|closing|start|starts|on|leave|leaves|depart|departs|run|runs|arrive|arrives|finish|finishes|end|ends)\b/,
  /\b(?:last|first|next) (?:train|tram|bus|metro|ferry|boat|funicular)\b/,
  // "what's on tonight", never "what's going on with my card charge"
  /\bwhat(?:'s| is|s) (?:on|happening|going on)\b(?! with\b)/,
  /\bany (?:good |live |free |big |local |fun )?(?:events?|concerts?|shows?|gigs?|exhibitions?|markets?|festivals?|fado|music|jazz|parties|games?|matches)\b/,
  /\b(?:events?|concerts?|gigs?|exhibitions?|festivals?|markets?) (?:on )?(?:tonight|today|tomorrow|this (?:week|weekend|afternoon|evening))\b/,
  /\bhow much (?:is|are|does|do|for)\b/,
  /\b(?:entry|admission) (?:price|fee|cost)s?\b/,
  /\bweather\b|\bforecast\b|\b(?:rain|raining|snow|sunny|hot|cold|windy)\b[^?.!\n]{0,20}\b(?:today|tonight|tomorrow|this (?:week|weekend|afternoon|evening))\b|\bgoing to (?:rain|snow|be (?:hot|cold|sunny|windy))\b/,
  /\bhow (?:do|can|should|would) (?:we|i|you|people) (?:get|go) (?:to|from|there|back)\b|\bhow to get (?:to|from|there|back)\b|\bbest way to get\b/,
  /\b(?:strikes?|delays?|disruptions?|closures?)\b[^?.!\n]{0,40}\b(?:today|tonight|tomorrow|metro|train|trains|tram|bus|buses|airport|flights?)\b/,
  /\bwhere (?:can|could|do) (?:we|i|you) (?:get|find|eat|buy|try|see|hear|watch|grab)\b/,
  // r3: running, late opening, matches tonight, how long, sunset, day trips,
  // what a place has, busy/worth it, rainy days
  /\b(?:is|are)\b[^?.!\n]{1,60}\b(?:running|operating)\b/,
  /\bopen (?:late|now|today|tonight|tomorrow|on (?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/,
  /\bis there (?:a|an|any)\b[^?.!\n]{0,40}\b(?:tonight|today|tomorrow|this (?:week|weekend|afternoon|evening)|match|game|concert|festival|strike)\b/,
  /\bhow long (?:does|do|is|will|would)\b/,
  /\b(?:sunset|sunrise)\b/,
  /\bday trips?\b/,
  /\bdoes (?:the|this|that)\b[^?.!\n]{1,60}\bhave\b/,
  /\b(?:is|are)\b[^?.!\n]{1,60}\b(?:busy|crowded|packed|quiet|worth it|worth (?:a|the) (?:visit|trip|wait|money))\b/,
  /\brainy day\b|\bif it rains\b/,
  /\b(?:find|recommend) (?:us|me)\b/,
  // live dogfood (2026-12-18): what people say about a place is on the web, not in the model.
  // "what are the reviews for manteigaria", "a couple of spots for pastel de nata near alfama
  // and what people are saying", "is manteigaria any good"
  // T-237 review: "review" alone is also a verb ("review the rules"); only the noun counts
  /\b(?:reviews|reviewers?|ratings?|rated)\b|\b(?:a|any|the|good|bad|great|mixed|google|tripadvisor|yelp|recent|latest) review\b/,
  // "what did everyone think of dinner", "what are others saying": the group's own talk, not
  // the web. r2: "people" needs a place or food, never the group's own meal or day ("what did
  // people think of dinner"); "where do people say the best nata is" counts.
  /\b(?:what|where) (?:do |are |did |does |would )?(?:people|folks|locals|reviewers|tourists|travell?ers|critics)\b[^?.!\n]{0,20}?\b(?:say|says|saying|said|think|thinks|thought|reckon|recommend|go)\b(?!\s+(?:of|about|on|abt|ab)\s+(?:(?:the|our|my|your|his|her|their|last night'?s|tonight'?s|today'?s|yesterday'?s|this morning'?s)\s+)?(?:dinner|lunch|breakfast|brunch|meal|food|trip|day|night|evening|morning|plan|plans|idea|it|that|this|us|me|him|her)\b)/,
  // "which places in alfama have we visited", "what places have dad and i been to": the trip
  // journal, not the web
  /\b(?![^?.!\n]*\b(?:(?:did|have|had)\b[^?.!\n]{0,30}\b(?:been|gone|go|went|visit|visited|see|seen|try|tried)|(?:we|i) (?:went|visited|were)|we'?ve been)\b)(?:a couple(?: of)?|couple of|a few|any|which|what|top)\s+(?:\w+\s+){0,2}?(?:spots?|places?)\b[^?.!\n]{0,60}\b(?:for|near|around|in|by|close to)\b/,
];

/**
 * T-238 (live dogfood): sports fixtures, schedules and anything "coming up"
 * depend on now: "any benfica or sporting home games coming up?", "when do
 * porto play next", "fixtures this weekend", "what's the ferry schedule".
 * Read only in a sentence that asks, so "dad's birthday is coming up" stays
 * a statement.
 */
const SPORTS_AND_SCHEDULES: readonly RegExp[] = [
  // "any benfica or sporting home games coming up?", "when do porto play next",
  // "fixtures this weekend", "what's the ferry schedule"
  /\bany (?:[\w'-]+ ){1,4}(?:games?|matches|fixtures?|concerts?|gigs?|shows?|events?|festivals?|exhibitions?|races?|fights?)\b/,
  /\b(?:games?|matches|match|fixtures?|derby|kick-?offs?|tip-?offs?)\b[^?.!\n]{0,40}\b(?:today|tonight|tomorrow|this (?:week|weekend|month)|next week|coming up|upcoming|while we'?re|when we'?re)\b/,
  /\b(?:coming up|upcoming|fixtures?|kick-?off times?|line-?ups?)\b(?! (?:on|in) (?:the|our|my) (?:plan|agenda|itinerary)\b)/,
  /\b(?:when|what time|what day)\b[^?.!\n]{1,40}\b(?:play|plays|playing|kick off|kicks off|kick-off|race|races|racing|fight|fights|perform|performs|performing|on stage)\b/,
  /\b(?:play|plays|playing)\b(?: at)? (?:at home|home|away|tonight|today|tomorrow|this (?:week|weekend)|next)\b/,
  /\b(?:train|trains|bus|buses|ferry|ferries|tram|trams|metro|boat|flight|match|game|fixture|concert|festival|event|opening|season|league|tour) (?:schedules?|timetables?|dates?)\b|\b(?:schedules?|timetables?) (?:for|of)\b/,
  // T-238 r3: "when's sporting's next match at alvalade", "what time is the benfica game
  // saturday?", "match at the luz": never left to the catch-all
  /\bnext (?:home |away |league |cup )?(?:match|game|fixture|race|fight|gig|concert|show)\b|\b(?:play|plays|playing|on) next\b/,
  /\b(?:games?|match(?:es)?|fixtures?|derby)\b (?:on |this |next |for )?(?:mon|tues|wednes|thurs|fri|satur|sun)(?:day)?s?\b/,
  /\b(?:match|game|fixture|concert|gig|show)(?:es|s)? (?:at|in) (?:the )?[a-z]/,
  /\b(?:scores?|results?|standings)\b[^?.!\n]{0,30}\b(?:game|match|race|fight|last night|today|yesterday|league|cup)\b|\bwho (?:won|is winning|'s winning)\b/,
];

/**
 * T-237 r2: a verdict on a place ("is manteigaria any good", "is time out
 * market good", "is ramiro worth the hype", "thoughts on cervejaria
 * ramiro?", "what's the word on ramiro"). Never when the subject is a person
 * ("is dad any good at fado", "was chase overrated as a cook"): a member's
 * name, a family word or a pronoun, or a skill ("any good at", "as a").
 */
const VERDICT_ANY =
  /\b(?:is|are|was|were)\s+([^?.!\n]{1,60}?)\s+(?:any good|overrated|overhyped|underrated|touristy|a tourist trap|tourist traps|worth the hype)\b(?!\s+(?:at|as|with|to|for (?:a|an))\b)/;
const VERDICT_GOOD =
  /\b(?:is|are)\s+([^?.!\n]{1,60}?)\s+(?:actually |really |even )?good\s*(?:[?.!]|$)/;
const THOUGHTS_ON = /^(?:any |your |ur )?thoughts on\s+([^?.!\n]{1,60})/;
const WORD_ON = /\bwhat(?:'s| is|s) the (?:word|verdict|consensus|buzz) on\s+([^?.!\n]{1,60})/;
const PERSON_WORDS: ReadonlySet<string> = new Set([
  'dad',
  'mom',
  'mum',
  'mother',
  'father',
  'sister',
  'brother',
  'bro',
  'sis',
  'wife',
  'husband',
  'son',
  'daughter',
  'kid',
  'kids',
  'grandma',
  'grandpa',
  'aunt',
  'uncle',
  'cousin',
  'friend',
  'boyfriend',
  'girlfriend',
  'partner',
  'he',
  'she',
  'they',
  'it',
  'that',
  'this',
  'i',
  'we',
  'you',
  'everyone',
  'anyone',
  'someone',
  'everybody',
  'him',
  'her',
  'them',
  'me',
  'us',
]);

function namesPerson(phrase: string, names: readonly string[]): boolean {
  const w = phrase.trim().replace(/^(?:my|your|our|his|her|their|the|ur)\s+/, '');
  const first = w.split(/[\s']/)[0] ?? '';
  return PERSON_WORDS.has(first) || names.includes(first);
}

function verdictAsk(t: string, names: readonly string[]): boolean {
  for (const re of [VERDICT_ANY, VERDICT_GOOD, THOUGHTS_ON, WORD_ON]) {
    const m = re.exec(t);
    if (m !== null && !namesPerson(m[1] ?? '', names)) return true;
  }
  return false;
}

/** First names of the group's members, lowercased, for the verdict ask's subject check. */
function nameWords(names: readonly string[] | undefined): string[] {
  return (names ?? []).flatMap((n) => n.toLowerCase().split(/\s+/)).filter((w) => w.length >= 2);
}

/** "how do we get to belem from the hotel": directions, even when a hotel is named (r3). */
const DIRECTIONS =
  /\bhow (?:do|can|should|would) (?:we|i|you|people) (?:get|go) (?:to|from|there|back)\b|\bhow to get (?:to|from|there|back)\b|\bbest way to get\b/;

/** "what should dad and i do", "what can we do": an ideas ask the shared readers miss. */
const WHAT_TO_DO = /\bwhat (?:should|can|could|shall) [^?.!\n]{1,24}\bdo\b/;

/** Idea asks beyond the shared readers: "good seafood near Alfama", "best pastel de nata around here". */
const NEAR_ASK =
  /\b(?:good|best|nice|decent|cheap|great|famous|local)\b[^?.!\n]{0,40}\b(?:near|around|in|by|close to)\b/;

/**
 * Never a search turn, whatever else the message says (T-233 r2): money,
 * the tab, expenses, receipts, cards, attendance, the plan, settings,
 * approvals and votes, pending items, memory, bookings. A message that both
 * changes state and asks for ideas ("dad's in for dinner tonight, any good
 * spots") changes state: the state change wins, so the turn keeps its write
 * tools and nothing is searched.
 */
const NEVER =
  /\b(?:paid|pay|paying|spent|split|owe|owes|owed|log|logged|undo|refund|settle|balances?|tab|cap|roast|family mode|quiet mode|settings?|approve|approval|approvals|confirm|vote|votes|voting|poll|polls|book|booked|booking|reserve|buy|bought|(?<!\b(?:i|we) (?:can'?t|cannot|don'?t|do not|didn'?t|barely) |\bif (?:i|we) )remember|(?<!\b(?:i|we) (?:always |sometimes |often |totally |completely )?)forget|expense|expenses|receipt|receipts|card|cards|charge|charges|charged|transaction|transactions|statement|pending|share|shares|agenda|itinerary|add|put|remove|cancel|swap|count me|i'?m (?:in|out)|we'?re (?:in|out)|(?:is|are) (?:in|out) (?:for|tonight))\b|\b[a-z]+'s (?:in|out)\b(?! (?:the|this|there|here|town|lisbon|bed)\b)|\b(?:the|our|my|tomorrow's|today's|tonight's|trip|group) plans?\b|\b(?:to|on|off|into|from) (?:the|our|my) plan\b/;

/**
 * r3: attendance, preferences and Trav's own settings, beyond `NEVER`.
 * "dad's joining for dinner", "count dad in", "note dad hates cilantro",
 * "dad's vegetarian now", "stop sending ideas in the morning".
 */
const STATE_CHANGE: readonly RegExp[] = [
  /\b(?:join|joins|joining|joined|skip|skips|skipping|skipped|sitting out|sits out|bailing|bail(?:s|ed)? on|dropping out|drops out|tagging along|tags along)\b/,
  /\b(?:is|are|am|'s|'re|'m) (?:also |now |still )?coming\b(?! up\b)|\bcoming (?:to|for|along|with)\b(?! (?:the|a) (?:city|town)\b)/,
  /\bcount \w+(?: \w+)? (?:in|out)\b|\bcount (?:in|out)\b/,
  /\b(?:note|noted|notes that|jot|save that|keep in mind|fyi)\b/,
  /\b(?:is|are|am|'s|'re|'m|went|gone|turned|now|still) (?:now |still |also |a |an )?(?:vegetarian|veggie|vegan|pescatarian|gluten[- ]free|coeliac|celiac|lactose[- ]intolerant|kosher|halal|teetotal|sober|allergic)\b/,
  /\b(?:allergic|allergy|allergies|intolerant|intolerance)\b/,
  // T-237 r2: who is out ("dad's not coming tonight", "henry is sick", "dad flew home")
  /(?:\bnot|n't|\bnever) coming\b|\b(?:is|are|am|'s|'re|'m|feeling|feels|got|gotten|fell) (?:so |really |still |too )?(?:sick|ill|unwell|poorly|hungover|rough)\b|\b(?:flew|flown|flying|went|gone|headed|heading|going|left for|leaving for) home\b|\bflew back\b/,
  /\b(?:hates|loves|dislikes|prefers|can'?t stand|can'?t eat|doesn'?t eat|won'?t eat|doesn'?t drink|don'?t eat|can'?t have)\b/,
  // T-237 r2: "dad doesn't like touristy spots", "we hate chains": a preference to keep;
  // "move dinner to 9", "mark it as done": the plan
  /\b(?:doesn'?t like|don'?t like|do not like|does not like|isn'?t into|not a fan of|(?:we|i|they) hate)\b|\b(?:move|moving|push|pushing|shift|shifting) (?:it|that|this|dinner|lunch|breakfast|the \w+) (?:to|back|forward|later|earlier)\b|\bmark (?:\w+ )?(?:as )?(?:done|visited)\b/,
];

/** Asks about what Trav itself sends ("stop sending ideas in the morning"): a setting, never a lookup. */
const CONTROL =
  /\bfrom now on\b|\bno (?:more )?(?:reviews?|ratings?|stars)\b|\bgoing forward\b|\bstop with\b|\b(?:less|fewer) (?:reviews?|ratings?|messages?|texts?|links?|emojis?|ideas?|suggestions?|recaps?|pics?|photos?|words|detail)\b|\bkeep (?:the |your |ur )?(?:reviews?|ratings?|replies|messages|answers|texts) (?:to|under|short|shorter)\b|\bstop (?:sending|posting|messaging|doing|the)\b|\bdon'?t send\b|\bno more (?:ideas|messages|suggestions|recaps)\b|\b(?:turn|switch) (?:on|off)\b|\bmute\b|\bunsubscribe\b/;

/**
 * r3: a money amount means the message logs (or may log) spend, so it keeps
 * the write tools: a currency sign or word next to a digit, "was 64", "came
 * to 30", "dad got it", "got the tickets". Only a plain "how much is/are/does"
 * question with no past-tense spend verb is still a price ask.
 */
/** Amounts written as words ("was thirty", "came to forty-five"). */
const NUMBER_WORD =
  '(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a hundred|hundred)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?';
/** Things people pay for ("uber to the stadium, 25?", "museum tickets 12 each"). */
const COST_NOUN =
  '(?:uber|ubers|taxi|taxis|cab|cabs|lyft|bolt|ride|tickets?|entry|admission|dinner|lunch|breakfast|brunch|drinks?|coffees?|tram|train|bus|ferry|boat|tour|groceries|parking|tip|bill|fare|rental|gas|petrol|snacks|food)';

const MONEY: readonly RegExp[] = [
  // T-238 r3: a bare amount next to something paid for is a spend to log
  new RegExp(
    `\\b${COST_NOUN}\\b[^?.!\\n]{0,40}(?:[\\s,:]|^)(?<!\\b(?:till|until|at|after|before|by|from|around|about|line|number|no|route|gate|platform|bus|tram) )(?:\\d+(?:[.,]\\d{1,2})?|${NUMBER_WORD})(?:\\s*(?:each|pp|per person|a head|apiece|total|all in|altogether))?\\s*[?!.]*$`,
  ),
  new RegExp(`\\b(?:\\d+(?:[.,]\\d{1,2})?|${NUMBER_WORD}) (?:each|apiece|pp|per person|a head)\\b`),
  new RegExp(
    `\\b(?:was|were|came to|come to|cost us|costs us|totall?ed|ran us|set us back)\\s+(?:about |like |around |roughly |just )?${NUMBER_WORD}\\b`,
  ),
  /[€$£]\s?\d|\d\s?[€$£]|\b\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|bucks|gbp|pounds?|quid)\b/,
  /\b(?:was|were|came to|come to|cost us|costs us|totall?ed|ran us|set us back)\s+[€$£]?\d/,
  /\bgot (?:it|that|this|us|the (?:bill|check|tab|round|tickets?|drinks?|dinner|lunch|breakfast|taxi|uber|cab|coffees?|food|groceries|tram))\b/,
  /\b(?:covered|grabbed the (?:bill|check|tab)|picked up the (?:bill|check|tab)|treated us|on me|on dad)\b/,
];
const SPEND_VERB = /\b(?:paid|spent|got|was|were|came to|cost us|covered|bought|charged)\b/;
const HOW_MUCH = /\bhow much (?:is|are|does|do)\b/;

function carriesMoney(t: string): boolean {
  if (!MONEY.some((re) => re.test(t))) return false;
  return !(HOW_MUCH.test(t) && !SPEND_VERB.test(t));
}

/** Logs, pays, changes attendance, a preference, a setting or the plan: never a search turn. */
/**
 * T-238 r2: questions about the group's own money ("are we even?", "how much
 * did we spend on food?", "what did dinner cost?", "whats everyone at?"):
 * `get_balances` answers them, never the web.
 */
const MONEY_ASK =
  /\bwhat (?:did|does|do|has|have) [^?.!\n]{1,30} (?:come to|came to|cost(?: us| me)?|set us back|run us)\b|\bhow much (?:did|does|was|were|has|have|had) [^?.!\n]{1,30}\b(?:cost|come to|set us back|run us)\b|\b(?:are|r) we (?:even|square|squared|settled|all square|good on money|quits)\b|\b(?:how much|what) (?:did|have|has|do) (?:we|i|you|u|everyone|everybody|\w+) (?:spend|spent|spending)\b|\bspend(?:ing)? (?:on|so far)\b|\btotal spend\b|\bwhat (?:did|does|do) (?:the |our |my |that |this )?\w+(?: \w+)? cost\b|\b(?:what'?s|whats|what is|where'?s|wheres|where is) (?:every(?:one|body)|every1|each of us|every person) at\b|\bhow much (?:each|per person|a head|pp)\b|\bwho(?:'s| is|s)? (?:ahead|behind|up|down)\b|\bkitty\b|\b(?:the|our|family|group) pot\b/;

function changesState(text: string, t: string): boolean {
  return (
    NEVER.test(t) ||
    MONEY_ASK.test(t) ||
    CONTROL.test(t) ||
    STATE_CHANGE.some((re) => re.test(t)) ||
    carriesMoney(t) ||
    parseBalanceAsk(text) !== undefined ||
    classifyApprovalText(text) !== undefined ||
    parseRosterUpdate(text) !== undefined ||
    saysAttendance(text) || // T-289: "dad can't make it. how much are benfica tickets?"
    detectRollCall(text) !== undefined
  );
}

/** The search kind the ask's wording has, before the state-change gate. */
function askKindOf(
  text: string,
  t: string,
  names: readonly string[] = [],
): WebSearchAskKind | undefined {
  // r3: directions win over the booking reader ("... from the hotel" is not a booking)
  if (DIRECTIONS.test(t)) return 'current_info';
  // T-243: "where can we buy tickets for the benfica game?", "tickets and prices?": a lookup, never a buy
  if (ticketsInfoAsk(text)) return 'current_info';
  if (isBookingAsk(text)) return undefined;
  if (CURRENT_INFO.some((re) => re.test(t))) return 'current_info';
  if (
    sentencesOf(t)
      .filter(isAskSentence)
      .some((x) => !aboutPerson(x, names) && SPORTS_AND_SCHEDULES.some((re) => re.test(x)))
  )
    return 'current_info';
  if (verdictAsk(t, names)) return 'current_info';
  if (
    isIdeasAsk(text) ||
    parseSuggestAsk(text) !== undefined ||
    NEAR_ASK.test(t) ||
    WHAT_TO_DO.test(t)
  )
    return 'suggestion';
  return undefined;
}

/** "Trav, …", "hey trav …", "… trav?": the name said to Trav, not part of the ask. */
const VOCATIVE_LEAD =
  /^(?:(?:hey|hi|yo|ok|okay|so|and|also|oh|ah|um|uh)[\s,]+)?@?trav\b(?!')[\s,:;!.-]*/;
const VOCATIVE_TAIL = /[\s,]+@?trav\s*([?!.]*)$/;

function foldAsk(text: string): string {
  return text
    .replace(/@trav\b/gi, ' ')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(VOCATIVE_LEAD, '')
    .replace(VOCATIVE_TAIL, '$1')
    .trim();
}

/**
 * T-243: the folded text the deny rules read. For a tickets ask only, the
 * info frames' buy and book verbs read as "find" ("where can we buy tickets"
 * is a lookup); every other message is read exactly as before.
 */
function gateFold(text: string, t: string): string {
  return ticketsInfoAsk(text) ? ticketsGateText(t) : t;
}

/**
 * T-243 (last pass): whether the deny rules hold on a tickets ask as the gate
 * reads it. `ticketsInfoAsk` is vetoed when they do, so "where can i confirm
 * tickets prices for benfica?" keeps main's turn exactly.
 */
export function ticketsAskChangesState(text: string): boolean {
  return changesState(text, ticketsGateText(foldAsk(text)));
}

// ---------- T-238: the length rule ----------

/** A message up to this long (folded) may search on any ask. */
export const WEB_SEARCH_ASK_MAX = 300;
/**
 * T-238: a longer message (up to this) may search only when it reads as the
 * member's own words ending in an ask: a few lines of chat, no link, handle,
 * email, phone number or instruction-like text, and the last sentence is the
 * ask. Longer than this: never (pasted text). The cap exists so a paste or an
 * injected block can't turn a turn into a read-only search turn.
 */
export const WEB_SEARCH_LONG_ASK_MAX = 700;
/** The closing ask of a long message is at most this long. */
const LONG_ASK_LAST_MAX = 200;
const LONG_ASK_MAX_LINES = 4;
/** Links, bare domains, handles, emails and phone numbers: pasted, never typed in a chat ask. */
const PASTED =
  /https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|pt|es|uk|fr|de|it|app|ly|me|info)\b|(?<![\w.])@[a-z_]|[\w.+-]+@[\w-]+\.|\+?\d[\d\s().-]{7,}\d/;

/** Whether a message longer than `WEB_SEARCH_ASK_MAX` still reads as a member's own ask. */
function longAskOk(text: string, t: string): boolean {
  if (t.length > WEB_SEARCH_LONG_ASK_MAX) return false;
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length > LONG_ASK_MAX_LINES) return false;
  if (PASTED.test(t)) return false;
  if (detectInjection(text.replace(/@trav\b/gi, ' ')).length > 0) return false;
  const last = sentencesOf(t).at(-1);
  return last !== undefined && last.length <= LONG_ASK_LAST_MAX && isAskSentence(last);
}

/** Within the length rule (`WEB_SEARCH_ASK_MAX`, or a long message that is still the member's own ask). */
function withinLength(text: string, t: string): boolean {
  return t.length > 0 && (t.length <= WEB_SEARCH_ASK_MAX || longAskOk(text, t));
}

// ---------- T-238: any other addressed question ----------

/**
 * Sentences, each keeping its own end mark ("can you be more specific?",
 * "also …"); a comma that opens a new question starts one too ("i can't
 * remember the name, what's it called?").
 */
function sentencesOf(t: string): string[] {
  return t
    .split(
      /(?<=[?!.])\s+|\n+|,\s+(?=(?:what|what's|whats|where|where's|when|which|who|how|is|are|any|can|could|should|does|do (?:you|they))\b)/,
    )
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Lead-in words before the ask itself ("also can you…", "ok so where…"). */
const ASK_LEAD =
  /^(?:(?:also|and|so|ok|okay|oh|hey|hi|yo|pls|please|plz|btw|but|then|maybe|actually|quick q|quick question|q|question|real quick)[\s,:]+)+/;

/** A sentence that opens like a question or a request. */
const ASK_START =
  /^(?:what|what's|whats|where|where's|wheres|when|when's|which|who|who's|whos|whose|why|how|how's|hows|is|are|was|were|will|would|could|can|should|shall|do (?:you|u|we|i|they|people|locals|any)|does|did|any|anything|anywhere|anyone know|got any|know any|find|recommend|suggest|tell (?:us|me)|show (?:us|me)|give (?:us|me)|look up|search|google|check (?:if|whether|when|what|how)|list|name (?:a|some|the)|pick|help (?:us|me)|ideas?|recs?|thoughts on|cheapest|nearest|closest)\b(?!')/;

function isAskSentence(s: string): boolean {
  if (/\?\s*$/.test(s)) return true;
  return ASK_START.test(s.replace(ASK_LEAD, ''));
}

/** Questions about Trav itself: answered from what Trav is, never searched. */
const SELF =
  /\bwhat (?:else |all |other stuff |other things )?(?:can|could|do|does|will) (?:you|u|trav) (?:actually |really |even |else |exactly |all )?do\b(?!\s+(?:in|at|around|near|on|over|for (?:a|the|fun)|with|when|if|about)\b)|\bwhat (?:are|r) (?:you|u)\b(?!\s+(?:up to|doing|thinking|saying)\b)|\bwho (?:are|r) (?:you|u)\b|\bhow (?:do|does) (?:you|u|trav|this|this thing) work\b|\bare (?:you|u) (?:a |an )?(?:bot|ai|robot|real|human|there|alive|awake|up|ok|okay|working|on|online|listening)\b|\byour (?:name|features|commands|abilities|skills|limits|rules|settings|job|deal)\b|^(?:help|commands|menu|features)\W*$|\bwhat (?:can|could) (?:you|u|trav) help\b|\bhow (?:can|do|should) (?:i|we) use (?:you|u|trav|this)\b|\bwhat (?:are|r) (?:you|u) (?:able|good|for)\b|\bcan (?:you|u) do (?:anything|more|other)\b|\b(?:did|have|do|can) (?:you|u) (?:get|see|catch|hear|read|save|understand|follow) (?:that|this|it|me|my|what)\b/;

/** What the group itself thinks, says or wants: their own talk, not the web. */
const GROUP_TALK =
  /\b(?:what|how|where|which)\b[^?.!\n]{0,12}\b(?:everyone|everybody|others|other people|they|y'?all|you guys|u guys|the group|the others|people|folks|we|guys)\b[^?.!\n]{0,20}\b(?:think|thinks|thought|say|says|said|saying|feel|feels|felt|want|wants|wanted|like|liked|reckon|prefer|vote|voted|decide|decided)\b/;

/** The trip journal: where the group went, what it did ("which places did we go to"). */
const JOURNAL =
  /\b(?:did|have|had|has)\b[^?.!\n]{0,30}\b(?:been|gone|go|went|visit|visited|see|seen|saw|try|tried|eat|ate|eaten|do|done|order|ordered|drink|drank)\b|\b(?:we|i) (?:went|visited|were|ate|saw)\b|\b(?:we|i)'?ve (?:been|done|seen|tried|visited|eaten)\b|\bwhere (?:were|was) (?:we|i)\b|\bwhat did (?:we|i|you|u)\b/;

/** Trav's own features and the group's own records: never a web question. */
const TRAV_DOMAIN =
  /\b(?:kitty|the pot|our pot|family pot|reminders?|remind|recaps?|wrapped|prefs|preferences|roster|ledger|proposals?|qr codes?|group chat|this chat|the chat|admins?|the lead|group lead|trip lead|invite|invites|inviting|join (?:the|this|our) (?:group|chat|trip))\b|\b(?:group|trip|chat|our) members?\b|\bwho(?:'s| is| are|s)? in (?:the|this|our) (?:group|chat|trip)\b|\b(?:our|my|the|trip|group|everyone'?s|dad'?s|mom'?s) (?:photos|pics|pictures|albums?)\b|\b(?:our|my|the|a|group|daily|food|trip|weekly) budgets?\b(?![- ]friendly)|\b(?:the|our|my|group|trav'?s) rules\b(?!\s+(?:for|at|of|in|on|about)\b)|\b(?:roast|family|quiet|group|chill|party) mode\b/;

/** The group's own plan and bookings ("what time is dinner", "when is our flight home"): the chat knows, the web doesn't. */
const OWN_PLAN =
  /\b(?:are|r) we still\b|\bis (?:our|my|the group'?s) [\w' -]{1,30} still\b|\bstill on for (?:us|tomorrow|tonight|today)\b|\bis (?:dinner|lunch|breakfast|brunch|the \w+|it|that) still (?:at|on|happening)\b|\bwhat (?:are|r) we (?:doing|up to|getting up to)\b|\bwhat(?:'s| is|s) (?:tomorrow|today|tonight|the plan|the day)(?:'s plan)?(?: look(?:ing)? like)?\W*$|\bwhat (?:does|do) (?:tomorrow|today|tonight|the day|the weekend) look like\b|\bwhen (?:are|r|do|should) we (?:leaving|leave|meeting|meet|heading out|head out|going|eating)\b|\bwhere (?:are|r|do|should) we (?:meeting|meet|staying|eating tonight)\b|\b(?:when|what time|what day)\b[^?.!\n]{0,16}\b(?:our|my|the group'?s)\s+(?:\w+\s+)?(?:flights?|trains?|dinner|lunch|breakfast|brunch|reservations?|table|booking|tickets?|tour|pickup|pick-up|transfer|check-?in|check-?out|plans?)\b|^(?:when|what time)(?:'s| is|s)? (?:dinner|lunch|breakfast|brunch)(?: tonight| today| tomorrow)?\W*$/;

/**
 * A request for Trav to do something ("can you mark dad out", "please rename
 * the trip", "send everyone the plan"): it may need a write tool, so it never
 * becomes a read-only search turn, whatever it asks.
 */
const ACTION_REQUEST =
  /(?:^|\b(?:can|could|would|will|pls|please|plz|go ahead and|just)\s+(?:you\s+|u\s+)?(?:please\s+|pls\s+|just\s+)?)(?:mark|set|change|update|rename|edit|delete|clear|reset|move|kick|invite|send|dm|text|message|ping|schedule|create|save|track|record|note|include|exclude|switch|enable|disable|unmute|pin|tag|assign|nudge|chase|lock|unlock|fix|correct|redo|merge|connect|sync|import|upload|share|tell (?:dad|mom|everyone|everybody|him|her|them|the group)|(?:make|start|end|close|post|hold|keep|drop|link) (?:it|this|that|these|those|the|a|an|my|our|his|her|their|everyone|everybody|me|us|him|them|[a-z]+'s)\b)\b/;

/** A member, a family word or a pronoun for a person right after the opening verb. */
const SUBJECT_AFTER_AUX =
  /(?:^|\b(?:what|where|when|how|why|which|who)\s+)(?:is|are|was|were|does|did|do|has|have|can|could|will|would|should|isn'?t|aren'?t|doesn'?t|didn'?t|won'?t|can'?t)\s+(?:my |our |your |ur |the )?([a-z']+)/;
/** Pronouns that are the group asking about the world, not a person being asked about. */
const ASKER_WORDS: ReadonlySet<string> = new Set([
  'we',
  'i',
  'you',
  'u',
  'it',
  'that',
  'this',
  'there',
  'anyone',
  'everyone',
  'everybody',
  'someone',
]);

function aboutPerson(s: string, names: readonly string[]): boolean {
  const m = SUBJECT_AFTER_AUX.exec(s);
  if (m === null) return false;
  const w = (m[1] ?? '').replace(/'s$/, '');
  if (ASKER_WORDS.has(w)) return false;
  return PERSON_WORDS.has(w) || names.includes(w);
}

/** A verdict ask whose subject is a person ("is henry any good", "thoughts on dad", "what's the word on it"). */
function verdictOnPerson(t: string, names: readonly string[]): boolean {
  for (const re of [VERDICT_ANY, VERDICT_GOOD, THOUGHTS_ON, WORD_ON]) {
    const m = re.exec(t);
    if (m !== null && namesPerson(m[1] ?? '', names)) return true;
  }
  return false;
}

/** An ask sentence about the group, a member or Trav itself: the chat and Trav's tools answer it. */
function internalAsk(s: string, names: readonly string[]): boolean {
  return (
    SELF.test(s) ||
    GROUP_TALK.test(s) ||
    JOURNAL.test(s) ||
    TRAV_DOMAIN.test(s) ||
    OWN_PLAN.test(s) ||
    aboutPerson(s, names) ||
    verdictOnPerson(s, names)
  );
}

/**
 * T-238: any other addressed question or ask, once every deny rule has passed.
 * Undefined when nothing in the message asks, or when an ask is about the
 * group, a member or Trav itself (`internalAsk`).
 */
function openAskKind(
  text: string,
  t: string,
  names: readonly string[],
): WebSearchAskKind | undefined {
  if (isBookingAsk(text)) return undefined;
  if (TRAV_DOMAIN.test(t) || ANSWER_OR_CHANGE.test(t)) return undefined;
  const sentences = sentencesOf(t);
  if (sentences.some((s) => ACTION_REQUEST.test(s.replace(ASK_LEAD, '')))) return undefined;
  // r2: a sentence that opens with its own subject ("we're not big on
  // museums?", "dad can't do stairs?") is a statement, whatever its end mark
  const asks = sentences.filter((s) => isAskSentence(s) && !statementStart(s, names));
  if (asks.length === 0) return undefined;
  if (asks.some((s) => internalAsk(s, names))) return undefined;
  // r2: positive evidence only. An ask sentence must name the outside world;
  // a bare fragment ("both?", "option 2?", "the museum one?") is an answer.
  const outside = asks.filter((s) => !isFragment(s) && EXTERNAL.some((re) => re.test(s)));
  return outside.length > 0 ? 'question' : undefined;
}

/**
 * T-238 r2: positive evidence that an open question is about the outside
 * world: a place or venue, an event or team, hours, a schedule, the price of
 * something out there, weather, transport and distance, "near", "around
 * here", "in town", local customs and facts. Meals, money, people, dates and
 * times alone are never evidence ("can we do dinner at 9 instead?").
 */
const EXTERNAL: readonly RegExp[] = [
  /\b(?:restaurants?|cafes?|cafés?|coffee shops?|bakery|bakeries|pastelarias?|bars?|pubs?|clubs?|museums?|galler(?:y|ies)|beach(?:es)?|parks?|gardens?|markets?|shops?|stores?|supermarkets?|pharmac(?:y|ies)|chemists?|hospitals?|clinics?|doctors?|atms?|cash machines?|churches|church|cathedrals?|castles?|towers?|monaster(?:y|ies)|palaces?|viewpoints?|miradouros?|lookouts?|stadiums?|stadia|arenas?|zoo|aquarium|oceanarium|theat(?:re|er)s?|cinemas?|venues?|neighbou?rhoods?|old town|downtown|city cent(?:re|er)|post office|laundr(?:y|omat)|launderettes?|pools?|spas?|gyms?|hostels?|trails?|hikes?|islands?|lakes?|rivers?|waterfront|promenade|boardwalk|piers?|harbou?r|port|marina|landmarks?|attractions?|sights?|tours?|spots?|places?|somewhere|anywhere)\b/,
  /\b(?:games?|match(?:es)?|fixtures?|concerts?|gigs?|shows?|festivals?|events?|exhibitions?|parades?|fireworks|performances?|plays?|operas?|ballets?|fado|teams?|league|tickets? for)\b/,
  /\b(?:open|opens|opening|closed|closes|closing|hours)\b/,
  /\b(?:weather|forecast|rain|raining|sunny|temperature|degrees|windy|humid|tide|tides|waves|sunset|sunrise)\b/,
  /\b(?:metro|subway|tram|trams|trains?|bus|buses|ferr(?:y|ies)|funicular|airport|stations?|flights?|strikes?|delays?|traffic|parking|how far|how long (?:to|does it take)|walk(?:ing|able)? (?:to|from|distance)|get (?:to|from|there|back)|drive (?:to|from))\b/,
  /\b(?:near|nearby|nearest|closest|close to|around here|near here|close by|in town|in the area|in the city|locally|local|from here|this area)\b/,
  /\b(?:tipping|tip (?:here|in)|customs?|etiquette|dress code|currency|exchange rate|language|in portuguese|in spanish|in catalan|in french|capital|history|population|safe to|safe (?:at|in|for)|swim|swimming|surf|surfing|tap water|plug|adapter|visa|holiday|public holiday|christmas|easter|new year)\b/,
  // T-238 r3: sea, wildlife, rentals, rideshare and seasons (a Turks and Caicos trip)
  /\b(?:water|sea|ocean|bay|cay|reef|reefs|surf|current|currents|rip|visibility|calm|choppy|jellyfish|sharks?|turtles?|rays?|stingrays?|dolphins?|whales?|iguanas?|wildlife|birds?|mosquito(?:e)?s|bugs|snorkel(?:ing|ling)?|dive|diving|scuba|kayak(?:s|ing)?|paddle ?boards?|sup|boat trips?|excursions?|rent|rental|rentals|hire|gear|uber|lyft|taxi|taxis|rideshare|ride share|car rental|hurricane|hurricanes|season|seasons|sunscreen|reef safe|sargassum|seaweed)\b/,
];

/** Subjects that open a statement, not a question ("we're…", "i'm…", "my sister…", "dad…"). */
const STATEMENT_SUBJECT =
  /^(?:we|i|we're|were|i'm|im|we've|i've|we'll|i'll|we'd|i'd|he|she|they|he's|she's|they're|my|our|his|her|their|everyone|everybody|nobody|no one|none of us|all of us)\b(?!')/;

function statementStart(s: string, names: readonly string[]): boolean {
  const body = s.replace(ASK_LEAD, '');
  if (STATEMENT_SUBJECT.test(body)) return true;
  const first = (body.split(/[\s,]/)[0] ?? '').replace(/'s$|'ll$|'d$/, '');
  return PERSON_WORDS.has(first) && !ASKER_WORDS.has(first) ? true : names.includes(first);
}

/**
 * T-238 r3: a whole message that is a bare fragment ("the old town one?",
 * "both?", "the museum one?"), place word or not: one short sentence with no
 * question word or verb to open it. Read as an answer when Trav just asked.
 */
export function isBareFragment(text: string): boolean {
  const sentences = sentencesOf(foldAsk(text));
  if (sentences.length !== 1) return false;
  const body = sentences[0]!.replace(ASK_LEAD, '').replace(/[?!.\s]+$/, '');
  const words = body.split(/\s+/).filter((w) => w.length > 0);
  return words.length > 0 && words.length <= 5 && !FRAGMENT_OPENER.test(body);
}

/** Words that open a real question or request, never a fragment. */
const FRAGMENT_OPENER =
  /^(?:what|what's|whats|where|where's|wheres|when|when's|which|who|who's|whos|why|how|how's|hows|is|are|was|were|will|would|could|can|should|do|does|did|any|anything|anywhere|find|recommend|suggest|tell|show|give|look|search|check|best|good|nearest|closest|cheapest)\b/;

/** A bare fragment: a few words with no question word or verb to open it ("both?", "the museum one?", "just me and maria?"). */
function isFragment(s: string): boolean {
  const body = s.replace(ASK_LEAD, '').replace(/[?!.\s]+$/, '');
  const words = body.split(/\s+/).filter((w) => w.length > 0);
  if (words.length > 5) return false;
  // "post office near us?", "close to alfama, any bakeries?": a place, said briefly
  if (EXTERNAL[0]!.test(body) || EXTERNAL[5]!.test(body)) return false;
  return !/^(?:what|what's|whats|where|where's|wheres|when|when's|which|who|who's|whos|why|how|how's|hows|is|are|was|were|will|would|could|can|should|do|does|did|any|anything|anywhere|find|recommend|suggest|tell|show|give|look|search|check|best|good|nearest|closest|cheapest)\b/.test(
    body,
  );
}

/**
 * T-238 r2: answers to Trav's own split, pick and plan questions, and plan
 * changes ("everyone but henry?", "just me and maria?", "option 2?",
 * "can we do dinner at 9 instead?", "how about thursday instead?"): they need
 * the normal turn and its write tools.
 */
const ANSWER_OR_CHANGE =
  /^(?:no|no more|nothing|only|just|stop|less|fewer|more) [^?.!\n]{0,50}\b(?:for (?:me|us|him|her|them|the kids|the group|everyone|\w+)(?: please| pls)?|from now(?: on)?|anymore|any more|going forward|please|pls)\W*$|\bfrom now\b|\ball of us\W*$|\binstead\b|\b(?:everyone|everybody|all of us|all) (?:but|except|minus|apart from|besides)\b|\bexcept (?:for )?\w+|\b(?:just|only) (?:me|us|the \w+ of us|the two of us|\w+ and (?:me|i|\w+))\b|\bthe (?:\w+ )?(?:of us|one|ones)\b(?! (?:near|in|at|by|on)\b)|\boption \w+\b|\b(?:first|second|third|last|other) one\b|^(?:both|neither|either|all|none|yes|yeah|yep|no|nope|sure|ok|okay)\W*$|\bhow about (?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\bhow about (?:tomorrow|tonight|today|at \d|\d)/;

/**
 * Whether a member's message is an ask web search may help with, and which
 * kind. Rules, never the model. Deny first, then allow (T-238):
 *
 *  1. the length rule (`WEB_SEARCH_ASK_MAX`; a longer message only when it is
 *     still the member's own ask, `longAskOk`);
 *  2. anything that logs, pays, settles, changes attendance, a preference,
 *     a setting or the plan, answers an approval or a roll call, or carries
 *     money (`changesState`: NEVER, CONTROL, STATE_CHANGE, MONEY, the balance,
 *     approval, roster and roll-call readers);
 *  3. a question about Trav itself or Trav's own features and records
 *     (`SELF`, `TRAV_DOMAIN`);
 *  4. the named rules (`askKindOf`: directions, booking asks out, current
 *     info, sports and schedules in an ask sentence, verdicts, ideas);
 *  5. any other question or request (`openAskKind`, kind `question`), unless
 *     it is a booking ask, any sentence asks Trav to act (`ACTION_REQUEST`),
 *     or an ask sentence is about the group, a member or Trav (`internalAsk`).
 *
 * The model then decides whether to search (`WEB_SEARCH_SECTION`).
 */
export function webSearchAskKind(
  text: string,
  memberNames?: readonly string[],
): WebSearchAskKind | undefined {
  const t = foldAsk(text);
  if (!withinLength(text, t)) return undefined;
  if (changesState(text, gateFold(text, t))) return undefined;
  // T-238: Trav itself is never a web question, whatever rule fires. (r2: Trav's
  // own features and records veto only the open path, so "a budget dinner near
  // alfama" and "our photos at sunset" still search.)
  if (SELF.test(t)) return undefined;
  const names = nameWords(memberNames);
  return askKindOf(text, t, names) ?? openAskKind(text, t, names);
}

/**
 * T-238 r2 flaw 7: what the member says the group already did, read only from
 * a message that passes the search gate (so nothing from a message that logs,
 * books, roasts or changes anything ever reaches the prompt). Empty otherwise.
 * T-272 (SAFETY SC-19): only place-shaped items survive (`alreadyDoneScan`),
 * with what was left out as counts and pattern names, never the text.
 */
export function alreadyDoneScanForAsk(
  text: string,
  memberNames?: readonly string[],
): AlreadyDoneScan {
  return webSearchAskKind(text, memberNames) === undefined
    ? NO_ALREADY_DONE
    : alreadyDoneScan(text, memberNames);
}

/**
 * T-238: an ideas ask that closes a longer message ("we're here till the
 * 23rd, so far we've done … what should we do today?"). `isIdeasAsk` reads
 * only messages up to 200 characters; this reads the closing sentence of a
 * message that passes every deny rule here. Used offline, where the bookings-
 * off ideas line answers it.
 */
export function closingIdeasAsk(text: string, memberNames?: readonly string[]): boolean {
  if (isIdeasAsk(text)) return true;
  if (webSearchAskKind(text, memberNames) === undefined) return false;
  const last = sentencesOf(foldAsk(text)).at(-1);
  return last !== undefined && isIdeasAsk(last);
}

/**
 * r3: a message that asks something a search could answer AND changes state
 * ("dinner was 64, what's on tonight"). The turn runs as usual, write tools
 * and all, with `WEB_SEARCH_HELD_BACK_LINE` in its prompt. Only the named
 * rules count here (T-238): an open question next to a state change is just
 * answered, with no "ask me on its own" clause.
 */
export function webSearchHeldBack(text: string, memberNames?: readonly string[]): boolean {
  const t = foldAsk(text);
  if (!withinLength(text, t)) return false;
  return (
    !CONTROL.test(t) &&
    !SELF.test(t) &&
    !TRAV_DOMAIN.test(t) &&
    changesState(text, gateFold(text, t)) && // T-243
    askKindOf(text, t, nameWords(memberNames)) !== undefined
  );
}

/** Prompt line for a held-back turn (VOICE: one short clause, after the state change). */
export const WEB_SEARCH_HELD_BACK_LINE =
  'web search, this turn: off, because this message also logs or changes something. do that first. for the question that needs live info (hours, what\'s on, prices), answer from what you know if you can and add one short clause like "ask me that on its own and i\'ll check live".';

/** The system prompt of a held-back turn. */
export function withWebSearchHeldBackPrompt(system: string): string {
  return `${system}\n\n${WEB_SEARCH_HELD_BACK_LINE}`;
}

// ---------- the per-day count ----------

const QUOTA_NAMESPACE = 'web_search_day';

function dayKey(trip: Trip | null, now: IsoDateTime): string {
  return localDate(now, trip?.timeZone ?? 'UTC');
}

/** Searches this group ran on the trip-local day of `now`. */
export function webSearchesToday(
  stores: Stores,
  groupId: GroupId,
  trip: Trip | null,
  now: IsoDateTime,
): number {
  const v = stores.group.runtime.get(QUOTA_NAMESPACE, groupId, dayKey(trip, now))?.value;
  const n =
    typeof v === 'object' && v !== null ? (v as Record<string, unknown>)['count'] : undefined;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Adds `count` searches to today's total (kept in the group's runtime state, so it survives a restart). */
export function recordWebSearches(
  stores: Stores,
  groupId: GroupId,
  trip: Trip | null,
  now: IsoDateTime,
  count: number,
): number {
  const key = dayKey(trip, now);
  const total = webSearchesToday(stores, groupId, trip, now) + Math.max(0, Math.floor(count));
  // Earlier days go: one entry per group at a time.
  for (const e of stores.group.runtime.list(QUOTA_NAMESPACE, { groupId }))
    if (e.key !== key) stores.group.runtime.delete(QUOTA_NAMESPACE, groupId, e.key);
  stores.group.runtime.put({
    namespace: QUOTA_NAMESPACE,
    groupId,
    tripId: null,
    key,
    value: { count: total },
  });
  return total;
}

// ---------- building the request ----------

export interface WebSearchContext {
  readonly config: WebSearchConfig;
  /** The model client's mode; offline never searches. */
  readonly modelMode: 'live' | 'offline';
  readonly stores: Stores;
  readonly groupId: GroupId;
  readonly trip: Trip | null;
  readonly now: IsoDateTime;
  /** Searches this turn already used (a later tool round of the same turn). */
  readonly usedThisTurn?: number;
}

/**
 * The web search options for one request, or undefined when this request may
 * not search (switch off, offline, the turn's or the day's cap reached).
 * `max_uses` is the smaller of what the turn and the day have left.
 */
export function suggestionModelOptions(ctx: WebSearchContext): WebSearchToolOptions | undefined {
  const { config } = ctx;
  if (!config.enabled || ctx.modelMode !== 'live') return undefined;
  const turnLeft = config.maxPerTurn - (ctx.usedThisTurn ?? 0);
  const dayLeft = config.maxPerDay - webSearchesToday(ctx.stores, ctx.groupId, ctx.trip, ctx.now);
  const maxUses = Math.min(turnLeft, dayLeft);
  if (maxUses < 1) return undefined;
  const trip = ctx.trip;
  return {
    maxUses,
    ...(trip !== null
      ? {
          userLocation: {
            city: trip.city,
            country: trip.countryCode,
            timezone: trip.timeZone,
          },
        }
      : {}),
    ...(config.blockedDomains.length > 0 ? { blockedDomains: config.blockedDomains } : {}),
    toolType: config.toolType,
    maxContinuations: config.maxContinuations,
  };
}

/**
 * T-238 r3: offered only on a catch-all search turn (kind `question`). No
 * input, no handler: the loop reads the call and reruns the member's message
 * as a normal turn (`loop.ts`). Nothing from the search turn reaches the rerun.
 */
export const NEEDS_NORMAL_TURN_SPEC: ToolSpec = {
  name: NEEDS_NORMAL_TURN_TOOL,
  description:
    'call this, alone, when the message is not a question about the outside world: the member is telling you something, changing something or answering you. no input.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

/** The prompt line on a catch-all search turn (short; VOICE: no user-facing text). */
export const NEEDS_NORMAL_TURN_LINE =
  '- if this message is not a lookup (they are telling you something, changing something or answering you), call needs_normal_turn and nothing else.';

/** Only the read-only tools (`WEB_SEARCH_READ_ONLY_TOOLS`) of a tool list. */
export function readOnlyToolSpecs(specs: readonly ToolSpec[]): readonly ToolSpec[] {
  return specs.filter((s) => WEB_SEARCH_READ_ONLY_TOOLS.has(s.name));
}

/** `req` with web search on: read-only tools only, the web-search prompt, `webSearch` set. */
export function webSearchRequest(
  req: CompletionRequest,
  options: WebSearchToolOptions,
): CompletionRequest {
  return {
    ...req,
    system: withWebSearchPrompt(req.system),
    tools: readOnlyToolSpecs(req.tools),
    webSearch: options,
  };
}

// ---------- after the response ----------

export interface AfterWebSearchContext {
  readonly config: WebSearchConfig;
  readonly stores: Stores;
  readonly groupId: GroupId;
  readonly trip: Trip | null;
  readonly now: IsoDateTime;
  /** The group's members, for the query screen (names and handles). */
  readonly members: readonly Member[];
  readonly maxLines?: number;
  readonly maxChars?: number;
}

export interface AfterWebSearch {
  /** The reply to send: links cleaned, a "couldn't check live" note when search failed, or the withheld line. */
  readonly text: string;
  readonly searches: number;
  /** For the runtime log (ids, hosts, pattern names, counts; never page text or queries). */
  readonly events: readonly WebSearchEvent[];
  /** The search failed or found nothing (the reply is from model knowledge). */
  readonly degraded: boolean;
  /** The reply repeated an instruction-like line and was replaced. */
  readonly withheld: boolean;
}

/**
 * Counts the searches against the day, screens results and queries, and
 * finishes the reply text. Call once per model response that had
 * `webSearch` set (a response without a report counts nothing).
 */
export function afterWebSearch(
  ctx: AfterWebSearchContext,
  res: CompletionResponse,
): AfterWebSearch {
  const report = res.webSearch;
  if (report === undefined) {
    return { text: res.text, searches: 0, events: [], degraded: false, withheld: false };
  }
  const events: WebSearchEvent[] = [];
  if (report.requests > 0) {
    const total = recordWebSearches(ctx.stores, ctx.groupId, ctx.trip, ctx.now, report.requests);
    events.push({ type: 'websearch.used', groupId: ctx.groupId, count: report.requests });
    if (total >= ctx.config.maxPerDay)
      events.push({ type: 'websearch.capped', groupId: ctx.groupId, count: total });
  }
  events.push(
    ...screenWebSearchReport(report, {
      groupId: ctx.groupId,
      members: ctx.members,
      now: ctx.now,
      ...(ctx.config.injectionLogPath !== undefined
        ? { injectionLogPath: ctx.config.injectionLogPath }
        : {}),
    }),
  );
  const done = finishWebSearchReply(res.text, report, {
    ...(ctx.maxLines !== undefined ? { maxLines: ctx.maxLines } : {}),
    ...(ctx.maxChars !== undefined ? { maxChars: ctx.maxChars } : {}),
  });
  if (done.withheld)
    events.push({
      type: 'websearch.reply_withheld',
      groupId: ctx.groupId,
      ...(done.pattern !== undefined ? { pattern: done.pattern } : {}),
    });
  if (done.degraded)
    events.push({
      type: 'websearch.degraded',
      groupId: ctx.groupId,
      reason: report.errors[0] ?? (report.pausedOut ? 'paused_out' : 'no_results'),
    });
  return {
    text: done.text,
    searches: report.requests,
    events,
    degraded: done.degraded,
    withheld: done.withheld,
  };
}

// ---------- T-239 r2 (D-069): the same evidence, read by the follow-up rule ----------

/**
 * Positive evidence that a member's line is an ask Trav can answer, from this
 * gate's own vocabulary (no second list). `named`: one of the named search
 * rules (`askKindOf`: directions, current info, sports and schedules about no
 * member, verdicts, ideas) after every deny rule; `outside`: the whole gate
 * (named or the open path's outside-world evidence); `travDomain`: Trav's own
 * features and the group's money (`TRAV_DOMAIN`, `MONEY_ASK`, the balance
 * reader).
 */
export function askEvidence(
  text: string,
  memberNames?: readonly string[],
): { readonly named: boolean; readonly outside: boolean; readonly travDomain: boolean } {
  const t = foldAsk(text);
  const names = nameWords(memberNames);
  const open = withinLength(text, t) && !changesState(text, gateFold(text, t)) && !SELF.test(t);
  const named = open && askKindOf(text, t, names) !== undefined;
  return {
    named,
    outside: named || (open && openAskKind(text, t, names) !== undefined),
    travDomain: TRAV_DOMAIN.test(t) || MONEY_ASK.test(t) || parseBalanceAsk(text) !== undefined,
  };
}

/**
 * T-239 r2: the gate's deny rules and write-intent checks on one line alone:
 * anything that logs, pays, settles, books, changes a setting, attendance or
 * the plan, asks Trav to act, is about Trav's own features or records, or is
 * an answer or plan change. True ⇒ the line keeps the normal turn.
 */
export function deniedForSearch(text: string): boolean {
  const t = foldAsk(text);
  return (
    changesState(text, t) ||
    SELF.test(t) ||
    TRAV_DOMAIN.test(t) ||
    ANSWER_OR_CHANGE.test(t) ||
    isBookingAsk(text) ||
    sentencesOf(t).some((s) => ACTION_REQUEST.test(s.replace(ASK_LEAD, '')))
  );
}

/** T-239 r2: whether the line (its last sentence) reads as a question or an ask, the gate's `isAskSentence`. */
export function readsAsAsk(text: string): boolean {
  const last = sentencesOf(foldAsk(text)).at(-1);
  return last !== undefined && isAskSentence(last);
}

/** T-239 r2: Trav's own settings and controls (`CONTROL`, the modes): a command, never an ask to follow up on. */
export function isControlText(text: string): boolean {
  const t = foldAsk(text);
  return CONTROL.test(t) || /\b(?:roast|family|quiet|group|chill|party) mode\b/.test(t);
}

/**
 * T-239 r3: the gate's own outside-world place and event words (`EXTERNAL`:
 * venues and places, events and teams, nearness), for "is the thing a line is
 * about a place?". No second vocabulary.
 */
export function namesPlace(phrase: string): boolean {
  const t = foldAsk(phrase);
  return EXTERNAL[0]!.test(t) || EXTERNAL[1]!.test(t) || EXTERNAL[5]!.test(t);
}
