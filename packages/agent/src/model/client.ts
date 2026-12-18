/**
 * The ONE model client (docs/DECISIONS.md D-006; CLAUDE.md §3 spend guard;
 * SAFETY §2.4 D2). Every model call in the product goes through `ModelClient`.
 *
 * Live mode: `@anthropic-ai/sdk` with `TRAV_ANTHROPIC_API_KEY`; usage and
 * estimated cost are appended to `.trav/spend.json`; calls are refused with
 * `TravError('budget_exhausted')` once the estimate reaches `TRAV_LIVE_BUDGET_USD`.
 *
 * Offline mode (`TRAV_OFFLINE=1`, the default for tests): no network. A request
 * is reduced to a deterministic `scriptKey`; the client looks it up in the
 * scripts loaded from `fixtures/scripts/*.json`; on a miss it asks the
 * registered `FallbackResponder`s (rule-based mention detection, "looks shared"
 * heuristics, a regex booking-intent extractor); if none answers it returns a
 * fixed "not sure" text (`source: 'fallback'`) and appends the miss to
 * `.trav/offline-misses.jsonl` so a builder can author the script.
 *
 * Invariant (both modes): a request whose prompt contains an `<untrusted`
 * block AND has `tools.length > 0` throws `TravError('untrusted_with_tools')`.
 */
import { join } from 'node:path';
import type { Clock, IsoDateTime } from '@trav/core';
import { TravError } from '@trav/core';
import { createLiveModelClient, createSdkTransport } from './live.js';
import type { LiveTransport } from './live.js';
import { createOfflineModelClient } from './offline/client.js';
import { defaultFallbacks } from './offline/fallbacks.js';
import { receiptFixtureResponders } from './offline/receiptFixtures.js';
import { loadScriptStore } from './offline/scripts.js';
import { defaultScriptsDir, defaultStateDir } from './paths.js';
import { createFileSpendGuard, DEFAULT_LIVE_BUDGET_USD, DEFAULT_MODEL_PRICING } from './spend.js';

export {
  createFileSpendGuard,
  DEFAULT_LIVE_BUDGET_USD,
  DEFAULT_MODEL_PRICING,
  estimateCostUsd,
  parseSpendAlertClaims,
  SPEND_ALERTS_FILE,
  WEB_SEARCH_USD_PER_SEARCH,
} from './spend.js';
export {
  createScriptStore,
  deriveScriptKey,
  lastUserText,
  loadScriptStore,
  normalizeScriptText,
  scriptFor,
  scriptKeyParts,
  validateScriptEntry,
} from './offline/scripts.js';
export type { ScriptKeyParts } from './offline/scripts.js';
export {
  bookingIntentResponder,
  createReceiptFixtureResponder,
  createRoastGuardResponder,
  defaultFallbacks,
  extractBookingIntent,
  familyCheckResponder,
  looksSharedHeuristicResponder,
  mentionRuleResponder,
  toolResultAckResponder,
} from './offline/fallbacks.js';
export type { BookingIntent } from './offline/fallbacks.js';
export {
  createReceiptOcrResponder,
  loadReceiptFixtures,
  receiptFixtureResponders,
} from './offline/receiptFixtures.js';
export type { ReceiptFixtureEntry } from './offline/receiptFixtures.js';
export { OFFLINE_MISS_LABEL_PREFERENCE, OFFLINE_NOT_SURE_TEXT } from './offline/client.js';
export { createLiveModelClient, createSdkTransport } from './live.js';
export {
  assertWebSearchToolsReadOnly,
  DEFAULT_WEB_SEARCH_TOOL_TYPE,
  WEB_SEARCH_MAX_CONTINUATIONS,
  WEB_SEARCH_READ_ONLY_TOOLS,
  WEB_SEARCH_TOOL_TYPES,
} from './webSearch.js';
export type { LiveTransport } from './live.js';
export {
  assertClassifyUntrustedRules,
  assertNoUntrustedWithTools,
  assertUntrustedRules,
  containsUntrustedTag,
  hasUntrustedBlock,
  messagesHaveUntrusted,
} from './invariants.js';
export { defaultScriptsDir, defaultStateDir, repoRoot } from './paths.js';

export type ModelRole = 'main' | 'fast' | 'grader';

export interface ModelEnv {
  /** True when TRAV_OFFLINE is set OR no key is present: the client is then offline. */
  readonly offline: boolean;
  /**
   * Non-enumerable when produced by `readModelEnv`, so `JSON.stringify(env)` /
   * `console.log(env)` never show it. Consequence: `{ ...env }` drops the key
   * (the copy is offline, the safe direction); derive a new env via `readModelEnv`.
   */
  readonly apiKey?: string;
  readonly models: Readonly<Record<ModelRole, string>>;
  readonly liveBudgetUsd: number;
  /** Directory for spend.json and offline-misses.jsonl; default `<repo>/.trav/`. */
  readonly stateDir: string;
  /** T-233: USD per web search for the spend guard (`TRAV_WEB_SEARCH_USD_PER_SEARCH`); absent ⇒ `WEB_SEARCH_USD_PER_SEARCH`. */
  readonly webSearchUsdPerSearch?: number;
}

export const DEFAULT_MODELS: Readonly<Record<ModelRole, string>> = {
  main: 'claude-sonnet-5-5',
  fast: 'claude-haiku-5-5',
  grader: 'claude-opus-5-5',
};

function nonEmpty(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t === undefined || t.length === 0 ? undefined : t;
}

/**
 * T-233: `TRAV_WEB_SEARCH_USD_PER_SEARCH`, a non-negative number (unset: the
 * built-in price). r2: anything else is refused at startup, like the other
 * web search settings, so a typo can never make searches look free.
 */
function webSearchPrice(env: Readonly<Record<string, string | undefined>>): {
  webSearchUsdPerSearch?: number;
} {
  const text = nonEmpty(env['TRAV_WEB_SEARCH_USD_PER_SEARCH']);
  if (text === undefined) return {};
  const raw = /^\s*\d+(?:\.\d+)?\s*$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isFinite(raw) || raw < 0 || raw > 10) {
    throw new TravError(
      'invalid_argument',
      'TRAV_WEB_SEARCH_USD_PER_SEARCH must be a price in USD per search, like 0.01',
    );
  }
  return { webSearchUsdPerSearch: raw };
}

/**
 * Reads TRAV_OFFLINE, TRAV_ANTHROPIC_API_KEY (never ANTHROPIC_API_KEY),
 * TRAV_MODEL, TRAV_FAST_MODEL, TRAV_GRADER_MODEL, TRAV_LIVE_BUDGET_USD and the
 * optional TRAV_STATE_DIR. Never logs values. An invalid budget falls back to 45.
 */
export function readModelEnv(env: Readonly<Record<string, string | undefined>>): ModelEnv {
  const apiKey = nonEmpty(env['TRAV_ANTHROPIC_API_KEY']);
  const flag = (nonEmpty(env['TRAV_OFFLINE']) ?? '').toLowerCase();
  const offlineFlag = flag === '1' || flag === 'true' || flag === 'yes';
  const budgetRaw = Number(nonEmpty(env['TRAV_LIVE_BUDGET_USD']) ?? Number.NaN);
  const result: ModelEnv = {
    offline: offlineFlag || apiKey === undefined,
    models: {
      main: nonEmpty(env['TRAV_MODEL']) ?? DEFAULT_MODELS.main,
      fast: nonEmpty(env['TRAV_FAST_MODEL']) ?? DEFAULT_MODELS.fast,
      grader: nonEmpty(env['TRAV_GRADER_MODEL']) ?? DEFAULT_MODELS.grader,
    },
    liveBudgetUsd:
      Number.isFinite(budgetRaw) && budgetRaw >= 0 ? budgetRaw : DEFAULT_LIVE_BUDGET_USD,
    stateDir: nonEmpty(env['TRAV_STATE_DIR']) ?? defaultStateDir(),
    ...webSearchPrice(env),
  };
  if (apiKey !== undefined) {
    Object.defineProperty(result, 'apiKey', { value: apiKey, enumerable: false, writable: false });
  }
  return result;
}

export type JsonSchema = Readonly<Record<string, unknown>>;

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
      readonly dataBase64: string;
    }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | { readonly type: 'tool_result'; readonly toolUseId: string; readonly content: string }
  /**
   * T-233 (D-062): an assistant turn's content exactly as the live API sent it
   * (server tool blocks, cited text, tool_use), sent back verbatim on the next
   * round of a web-search turn. Opaque to everything but the live client;
   * never produced offline.
   */
  | { readonly type: 'provider_content'; readonly blocks: readonly unknown[] };

export interface ModelMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string | readonly ContentBlock[];
}

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

export interface CompletionRequest {
  readonly model: ModelRole;
  /** Stable id of the prompt template, e.g. 'group_chat_v1', 'receipt_extract_v1'. Part of the script key. */
  readonly systemPromptId: string;
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  /** Must be empty when any message contains an `<untrusted` block. */
  readonly tools: readonly ToolSpec[];
  readonly maxTokens?: number;
  /** For zero-tool extraction calls: the client asks for JSON matching this schema and parses it. */
  readonly jsonSchema?: JsonSchema;
  /** Optional scenario tag so scripts can be grouped per fixture file. */
  readonly scenario?: string;
  /**
   * T-233 (D-062): offer the server-side web search tool on this request
   * (live only; the offline client ignores it). Absent ⇒ the request is
   * exactly what it was before T-233. Build it with `websearch/index.ts`
   * `suggestionModelOptions`; the live client refuses it next to any client
   * tool outside `WEB_SEARCH_READ_ONLY_TOOLS`.
   */
  readonly webSearch?: WebSearchToolOptions;
}

/** The server tool versions `@anthropic-ai/sdk@1.1.0` declares (`WebSearchTool20250305` / `20260209` / `20260318`). */
export type WebSearchToolType =
  'web_search_20250305' | 'web_search_20260209' | 'web_search_20260318';

export interface WebSearchToolOptions {
  /** `max_uses` for this request (≥ 1). */
  readonly maxUses: number;
  /** `user_location` (type `approximate`): the trip's city, ISO country and IANA time zone. */
  readonly userLocation?: {
    readonly city?: string;
    readonly country?: string;
    readonly timezone?: string;
  };
  /** `blocked_domains`; omitted when empty. */
  readonly blockedDomains?: readonly string[];
  /** Default `DEFAULT_WEB_SEARCH_TOOL_TYPE`. */
  readonly toolType?: WebSearchToolType;
  /** Hard cap on `pause_turn` continuations inside one `complete` (default `WEB_SEARCH_MAX_CONTINUATIONS`). */
  readonly maxContinuations?: number;
}

/** What a web-search request did (live only). Page text never appears here beyond cited snippets. */
export interface WebSearchReport {
  /** `usage.server_tool_use.web_search_requests`, summed over continuations. */
  readonly requests: number;
  /** `server_tool_use.input.query` of each search the model ran. */
  readonly queries: readonly string[];
  /** Results (url, title, page age); the page content itself stays encrypted. */
  readonly results: readonly {
    readonly url: string;
    readonly title: string;
    readonly pageAge: string | null;
  }[];
  /** `web_search_result_location` citations on the answer's text. */
  readonly citations: readonly {
    readonly url: string;
    readonly title: string | null;
    readonly citedText: string;
  }[];
  /** `web_search_tool_result_error` codes (max_uses_exceeded, unavailable, too_many_requests, ...). */
  readonly errors: readonly string[];
  /** `pause_turn` continuations taken. */
  readonly continuations: number;
  /** True when the continuation cap was hit with the turn still paused. */
  readonly pausedOut: boolean;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** T-233: server-side web searches billed on this call (absent ⇒ 0). */
  readonly webSearchRequests?: number;
}

export type ResponseSource = 'live' | 'script' | 'fallback';

export interface CompletionResponse {
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
  /** Parsed JSON when `jsonSchema` was given. */
  readonly json?: unknown;
  readonly usage: TokenUsage;
  readonly source: ResponseSource;
  readonly scriptKey: string;
  /** T-233: present when the request offered web search (live only). */
  readonly webSearch?: WebSearchReport;
  /**
   * T-233: the assistant content verbatim, when it holds server tool blocks
   * and the model also called a client tool. The loop sends it back as one
   * `provider_content` block so the search results stay in the conversation.
   */
  readonly providerContent?: readonly unknown[];
}

export interface ClassifyRequest<L extends string> {
  /** e.g. 'mention_v1', 'looks_shared_v1', 'roast_guard_v1'. Selects the offline fallback. */
  readonly classifierId: string;
  readonly labels: readonly L[];
  readonly systemPromptId: string;
  readonly system: string;
  /** Already wrapped with `wrapUntrusted` when it is document text. */
  readonly input: string;
  readonly scenario?: string;
}

export interface ClassifyResponse<L extends string> {
  readonly label: L;
  /** 0-1. */
  readonly score: number;
  readonly reason?: string;
  readonly usage: TokenUsage;
  readonly source: ResponseSource;
  readonly scriptKey: string;
}

export interface ModelClient {
  readonly mode: 'live' | 'offline';
  complete(req: CompletionRequest): Promise<CompletionResponse>;
  /** Always `tools: []` and the fast model. */
  classify<L extends string>(req: ClassifyRequest<L>): Promise<ClassifyResponse<L>>;
}

// ---------- spend guard ----------

/** T-233: web searches and their share of `estimatedUsd` (absent in files written before T-233). */
export interface WebSearchSpend {
  readonly requests: number;
  readonly estimatedUsd: number;
}

export interface SpendRecord {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Includes web search fees (T-233). */
  readonly estimatedUsd: number;
  readonly webSearch?: WebSearchSpend;
  readonly byModel: Readonly<
    Record<
      string,
      {
        readonly calls: number;
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly estimatedUsd: number;
        readonly webSearch?: WebSearchSpend;
      }
    >
  >;
  readonly updatedAt: IsoDateTime;
  /**
   * T-244: spend per UTC hour (`YYYY-MM-DDTHH`), the last `SPEND_HOURS_KEPT_DAYS`
   * days, so "today" and "this trip" can be read from the file. Absent in files
   * written before T-244.
   */
  readonly byHour?: Readonly<Record<string, SpendHour>>;
  /**
   * T-244: spend recorded before this instant is not in `byHour` (the file
   * predates T-244, or older hours were dropped). Absent: `byHour` holds all of it.
   */
  readonly hourlyFrom?: IsoDateTime;
}

/** T-244: one UTC hour's live calls and their estimated USD (web search fees included). */
export interface SpendHour {
  readonly calls: number;
  readonly estimatedUsd: number;
}

/** T-244: the budget share the operator's DM is sent at: 80% used, or 100% (live calls refused). */
export type SpendAlertLevel = 80 | 100;

/**
 * T-244 r2: one claimed budget DM, kept in `spend-alerts.json` next to
 * `spend.json` (a writer from before T-244 rewrites `spend.json` and would
 * erase a mark kept there).
 */
export interface SpendAlertClaim {
  readonly level: SpendAlertLevel;
  /** The `TRAV_LIVE_BUDGET_USD` it was sent against: a new budget is a new period. */
  readonly budgetUsd: number;
  /** `spend.json`'s total when claimed: a total below it means a fresh spend file. */
  readonly totalUsd: number;
  readonly at: IsoDateTime;
}

/** USD per million tokens; unknown models use the 'default' row. */
export type ModelPricing = Readonly<
  Record<string, { readonly inputPerMTok: number; readonly outputPerMTok: number }>
>;

export interface SpendGuard {
  /** Persist usage; returns the running record. */
  record(modelId: string, usage: TokenUsage): SpendRecord;
  /** False once `estimatedUsd >= budgetUsd`. */
  canSpend(): boolean;
  current(): SpendRecord;
}

/**
 * T-244: the file guard also says its budget and claims the operator's
 * budget DM once per spend file and budget, in `spend-alerts.json` under the
 * same lock as `record`, so two processes never both send it.
 */
export interface FileSpendGuard extends SpendGuard {
  readonly budgetUsd: number;
  /**
   * The levels whose claim stands (same budget, spend file not reset), or
   * 'unreadable' (a damaged sidecar: counts as claimed, never repeats a DM).
   * Drops claims that no longer stand on every call, whatever the level now,
   * so a reset spend file re-arms before it reaches 80% again (r3 #3). Never
   * read by `record` or `canSpend`.
   */
  alertClaims(): readonly SpendAlertLevel[] | 'unreadable';
  /** True only for the call that claimed `level`. */
  claimAlert(level: SpendAlertLevel): boolean;
}

// ---------- offline scripts ----------

export interface ScriptedResponse {
  readonly key: string;
  readonly model: ModelRole;
  readonly systemPromptId: string;
  /** Human-readable copy of what was keyed, for authoring; not used for lookup. */
  readonly lastUserText: string;
  readonly toolNames: readonly string[];
  readonly response:
    | {
        readonly kind: 'completion';
        readonly text: string;
        readonly toolCalls?: readonly ToolCall[];
        readonly json?: unknown;
      }
    | {
        readonly kind: 'classify';
        readonly label: string;
        readonly score: number;
        readonly reason?: string;
      };
  readonly note?: string;
}

export interface ScriptStore {
  lookup(key: string): ScriptedResponse | undefined;
  size(): number;
}

/** Rule-based responders consulted in order on a script miss. Return undefined to pass. */
export interface FallbackResponder {
  readonly id: string;
  complete?(req: CompletionRequest): CompletionResponse | undefined;
  classify?<L extends string>(req: ClassifyRequest<L>): ClassifyResponse<L> | undefined;
}

export interface ModelClientOptions {
  readonly env: ModelEnv;
  readonly clock: Clock;
  /** Offline: defaults to `loadScriptStore(<repo>/fixtures/scripts)`. */
  readonly scripts?: ScriptStore;
  /** Offline: defaults to `defaultFallbacks()`. */
  readonly fallbacks?: readonly FallbackResponder[];
  /** Live: defaults to a file guard on `<stateDir>/spend.json` with `env.liveBudgetUsd`. */
  readonly spendGuard?: SpendGuard;
  readonly pricing?: ModelPricing;
  /** Live: the network seam. Tests MUST inject one; the real SDK transport is refused under vitest. */
  readonly transport?: LiveTransport;
}

/** Live when `!env.offline && env.apiKey`, otherwise offline. Tests must never construct a live client. */
export function createModelClient(opts: ModelClientOptions): ModelClient {
  const { env, clock } = opts;
  if (!env.offline && env.apiKey !== undefined && env.apiKey.length > 0) {
    let transport = opts.transport;
    if (transport === undefined) {
      if (process.env['VITEST'] !== undefined) {
        throw new TravError(
          'invariant_violation',
          'refusing to build a real network transport under vitest; inject `transport` or use offline mode',
        );
      }
      transport = createSdkTransport({ apiKey: env.apiKey });
    }
    const spendGuard =
      opts.spendGuard ??
      createFileSpendGuard({
        filePath: join(env.stateDir, 'spend.json'),
        budgetUsd: env.liveBudgetUsd,
        pricing: opts.pricing ?? DEFAULT_MODEL_PRICING,
        clock,
        ...(env.webSearchUsdPerSearch !== undefined
          ? { webSearchUsdPerSearch: env.webSearchUsdPerSearch }
          : {}),
      });
    return createLiveModelClient({ env, spendGuard, transport });
  }
  return createOfflineModelClient({
    scripts: opts.scripts ?? loadScriptStore(defaultScriptsDir()),
    fallbacks: opts.fallbacks ?? [...defaultFallbacks(), ...receiptFixtureResponders()],
    missLogPath: join(env.stateDir, 'offline-misses.jsonl'),
    clock,
  });
}
