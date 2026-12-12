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

export type { WebSearchEvent } from './screen.js';
export {
  COULDNT_CHECK_LIVE_TEXT,
  WEB_SEARCH_WITHHELD_TEXT,
  appendInjectionLog,
  cleanLinks,
  finishWebSearchReply,
  screenQueries,
  screenWebSearchReport,
} from './screen.js';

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
  /\b(?:is|are|was|will)\b[^?.!\n]{1,60}\b(?:open|closed)\b/,
  /\bopen(?:ing)? (?:hours|times)\b/,
  /\b(?:when|what time) (?:does|do|is|are|will)\b[^?.!\n]{1,60}\b(?:open|close|closing|start|starts|on)\b/,
  /\bwhat(?:'s| is|s) (?:on|happening|going on)\b/,
  /\bany (?:events?|concerts?|shows?|gigs?|exhibitions?|markets?|festivals?|fado)\b/,
  /\b(?:events?|concerts?|gigs?|exhibitions?|festivals?|markets?) (?:on )?(?:tonight|today|tomorrow|this (?:week|weekend|afternoon|evening))\b/,
  /\bhow much (?:is|are|does)\b[^?.!\n]{0,40}\b(?:entry|admission|ticket|tickets|to get in|cost)\b/,
  /\b(?:entry|admission) (?:price|fee|cost)s?\b/,
  /\bweather\b/,
];

/** Idea asks beyond the shared readers: "good seafood near Alfama", "best pastel de nata around here". */
const NEAR_ASK =
  /\b(?:good|best|nice|decent|cheap|great|famous|local)\b[^?.!\n]{0,40}\b(?:near|around|in|by|close to)\b/;

/**
 * Never a search turn, whatever else the message says: money, the tab,
 * attendance, settings, approvals, memory, bookings.
 */
const NEVER =
  /\b(?:paid|pay|paying|spent|split|owe|owes|owed|log|logged|undo|refund|settle|balances?|tab|cap|roast|family mode|quiet mode|settings?|approve|confirm|book|booked|booking|reserve|buy|bought|remember|forget|count me|i'?m (?:in|out)|we'?re (?:in|out)|(?:is|are) (?:in|out) (?:for|tonight))\b/;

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
export function webSearchAskKind(text: string): WebSearchAskKind | undefined {
  const t = foldAsk(text);
  if (t.length === 0 || t.length > 300) return undefined;
  if (NEVER.test(t)) return undefined;
  if (parseBalanceAsk(text) !== undefined) return undefined;
  if (classifyApprovalText(text) !== undefined) return undefined;
  if (isBookingAsk(text)) return undefined;
  if (CURRENT_INFO.some((re) => re.test(t))) return 'current_info';
  if (isIdeasAsk(text) || parseSuggestAsk(text) !== undefined || NEAR_ASK.test(t))
    return 'suggestion';
  return undefined;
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
  if (done.withheld) events.push({ type: 'websearch.reply_withheld', groupId: ctx.groupId });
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
