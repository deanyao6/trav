/**
 * Live web search for suggestion and current-info asks (T-233, D-062).
 *
 * `TRAV_WEB_SEARCH=on` lets the main chat model use Anthropic's server-side
 * web search tool on turns that ask for ideas or for something that depends
 * on now: "what should we do this afternoon", "is the tile museum open
 * monday", "what's on tonight", "good seafood near Alfama". Never on
 * expense, balance, settings, approval, roster or onboarding turns. Off by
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
import { parseBalanceAsk } from '../balances/ask.js';
import { isBookingAsk, isIdeasAsk } from '../booking/disabled.js';
import { detectRollCall, parseRosterUpdate } from '../roster/index.js';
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
  DEFAULT_WEB_SEARCH_TOOL_TYPE,
  WEB_SEARCH_MAX_CONTINUATIONS,
  WEB_SEARCH_READ_ONLY_TOOLS,
  WEB_SEARCH_TOOL_TYPES,
} from '../model/webSearch.js';
import { withWebSearchPrompt } from '../prompts/index.js';
import { parseSuggestAsk } from '../tiers/suggest.js';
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

export type WebSearchAskKind = 'suggestion' | 'current_info';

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
  /\b(?:paid|pay|paying|spent|split|owe|owes|owed|log|logged|undo|refund|settle|balances?|tab|cap|roast|family mode|quiet mode|settings?|approve|approval|approvals|confirm|vote|votes|voting|poll|polls|book|booked|booking|reserve|buy|bought|remember|forget|expense|expenses|receipt|receipts|card|cards|charge|charges|charged|transaction|transactions|statement|pending|share|shares|agenda|itinerary|add|put|remove|cancel|swap|count me|i'?m (?:in|out)|we'?re (?:in|out)|(?:is|are) (?:in|out) (?:for|tonight))\b|\b[a-z]+'s (?:in|out)\b(?! (?:the|this|there|here|town|lisbon)\b)|\b(?:the|our|my|tomorrow's|today's|tonight's|trip|group) plans?\b|\b(?:to|on|off|into|from) (?:the|our|my) plan\b/;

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
const MONEY: readonly RegExp[] = [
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
function changesState(text: string, t: string): boolean {
  return (
    NEVER.test(t) ||
    CONTROL.test(t) ||
    STATE_CHANGE.some((re) => re.test(t)) ||
    carriesMoney(t) ||
    parseBalanceAsk(text) !== undefined ||
    classifyApprovalText(text) !== undefined ||
    parseRosterUpdate(text) !== undefined ||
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
  if (isBookingAsk(text)) return undefined;
  if (CURRENT_INFO.some((re) => re.test(t))) return 'current_info';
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

function foldAsk(text: string): string {
  return text
    .replace(/@trav\b/gi, ' ')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether a member's message is an ask web search may help with, and which
 * kind. Rules, never the model. Undefined for anything that logs, pays,
 * settles, changes a setting, answers an approval or books.
 */
export function webSearchAskKind(
  text: string,
  memberNames?: readonly string[],
): WebSearchAskKind | undefined {
  const t = foldAsk(text);
  if (t.length === 0 || t.length > 300) return undefined;
  if (changesState(text, t)) return undefined;
  return askKindOf(text, t, nameWords(memberNames));
}

/**
 * r3: a message that asks something a search could answer AND changes state
 * ("dinner was 64, what's on tonight"). The turn runs as usual, write tools
 * and all, with `WEB_SEARCH_HELD_BACK_LINE` in its prompt.
 */
export function webSearchHeldBack(text: string, memberNames?: readonly string[]): boolean {
  const t = foldAsk(text);
  if (t.length === 0 || t.length > 300) return false;
  return (
    !CONTROL.test(t) &&
    changesState(text, t) &&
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
