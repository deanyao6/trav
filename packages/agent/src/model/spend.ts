/**
 * Spend guard (CLAUDE.md §3): every live model call records token usage and an
 * estimated USD cost to `.trav/spend.json`; live calls are refused once the
 * estimate reaches `TRAV_LIVE_BUDGET_USD`. The file is re-read on every check
 * and write, so several processes (evals + simulator) share one running total.
 * An unreadable or malformed file fails CLOSED (throws), never open. That
 * throw, and a lock that can't be taken, is `spend_unavailable`: a fault to
 * log and retry, not `budget_exhausted` (T-228 r2), so Trav never tells a
 * chat its budget is gone because of a file problem.
 *
 * The file is per machine: a fresh clone starts at $0 whatever the Console
 * workspace has already spent (docs/MACMINI.md "Spend").
 *
 * Costs are USD estimates (floats, rounded to 1e-6); they are not ledger money.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clock, IsoDateTime } from '@trav/core';
import { parseIso, TravError } from '@trav/core';
import type {
  FileSpendGuard,
  ModelPricing,
  SpendAlertClaim,
  SpendAlertLevel,
  SpendHour,
  SpendRecord,
  TokenUsage,
  WebSearchSpend,
} from './client.js';

/**
 * USD per million tokens. Deliberately conservative; unknown models use the
 * most expensive ('default') row so the guard over-estimates rather than under.
 */
export const DEFAULT_MODEL_PRICING: ModelPricing = {
  'claude-haiku-5-5': { inputPerMTok: 1, outputPerMTok: 5 },
  'claude-sonnet-5-5': { inputPerMTok: 3, outputPerMTok: 15 },
  'claude-opus-5-5': { inputPerMTok: 15, outputPerMTok: 75 },
  default: { inputPerMTok: 15, outputPerMTok: 75 },
};

export const DEFAULT_LIVE_BUDGET_USD = 45;

/**
 * T-233 (D-062): USD per server-side web search, on top of the call's tokens
 * (search results come back as input tokens, which `usage.input_tokens`
 * already counts). Source: Anthropic's Claude API pricing page, "Web search
 * tool" section: $10 per 1,000 searches, the price as of the builder's
 * knowledge (2026-06; the page could not be opened from the build sandbox on
 * 2026-12-12, so check it before relying on the figure). Override with
 * `TRAV_WEB_SEARCH_USD_PER_SEARCH`.
 */
export const WEB_SEARCH_USD_PER_SEARCH = 0.01;

type ModelTotals = SpendRecord['byModel'][string];

/** T-244: how many days of hourly spend the file keeps (a trip's worth and then some). */
export const SPEND_HOURS_KEPT_DAYS = 62;

const HOUR_MS = 60 * 60 * 1000;
const FAR_FUTURE = '9999-12-31T23:59:59.999Z';
const HOUR_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}$/;

/** T-244: the UTC hour bucket (`YYYY-MM-DDTHH`) an instant falls in. */
export function spendHourKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 13);
}

/** T-244: epoch ms at the start of an hour bucket. */
export function spendHourStartMs(key: string): number {
  return Date.parse(`${key}:00:00Z`);
}

const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const LOCK_RETRY_MS = 10;

/** Synchronous sleep without spinning (the guard is synchronous by design). */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A lock is stale when it names a pid that no longer exists. Unreadable/empty ⇒ not stale (owner may be mid-write). */
function lockIsStale(lockPath: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(lockPath, 'utf8').trim());
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** T-244 r3: the sidecar's file name (beside `spend.json`). */
export const SPEND_ALERTS_FILE = 'spend-alerts.json';

/**
 * T-244 r3: `spend-alerts.json`'s text as claims, or 'unreadable' (not JSON,
 * not `{claims: [...]}`, or any claim malformed). One parser for the guard
 * and `pnpm server:doctor`.
 */
export function parseSpendAlertClaims(text: string): SpendAlertClaim[] | 'unreadable' {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return 'unreadable';
  }
  const list = typeof v === 'object' && v !== null ? (v as { claims?: unknown }).claims : undefined;
  if (!Array.isArray(list)) return 'unreadable';
  const nonNeg = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  const out: SpendAlertClaim[] = [];
  for (const c of list as unknown[]) {
    const o = (typeof c === 'object' && c !== null ? c : {}) as Record<string, unknown>;
    const lv = o['level'];
    const at = o['at'];
    if (
      (lv !== 80 && lv !== 100) ||
      !nonNeg(o['budgetUsd']) ||
      !nonNeg(o['totalUsd']) ||
      typeof at !== 'string' ||
      !Number.isFinite(Date.parse(at))
    )
      return 'unreadable';
    out.push({ level: lv, budgetUsd: o['budgetUsd'], totalUsd: o['totalUsd'], at });
  }
  return out;
}

function isNonNegNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function emptyRecord(): SpendRecord {
  return { calls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0, byModel: {}, updatedAt: '' };
}

function isTotals(v: unknown): v is ModelTotals {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    isNonNegNumber(o['calls']) &&
    isNonNegNumber(o['inputTokens']) &&
    isNonNegNumber(o['outputTokens']) &&
    isNonNegNumber(o['estimatedUsd'])
  );
}

/**
 * T-233: the optional `webSearch` totals. Absent (a file from before T-233)
 * ⇒ undefined; present but malformed ⇒ throws (the guard fails closed).
 */
function parseWebSearch(v: unknown): WebSearchSpend | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null) throw new Error('bad webSearch');
  const o = v as Record<string, unknown>;
  if (!isNonNegNumber(o['requests']) || !isNonNegNumber(o['estimatedUsd']))
    throw new Error('bad webSearch');
  return { requests: o['requests'], estimatedUsd: o['estimatedUsd'] };
}

function addWebSearch(
  prev: WebSearchSpend | undefined,
  requests: number,
  usd: number,
): WebSearchSpend | undefined {
  if (prev === undefined && requests === 0) return undefined;
  return {
    requests: (prev?.requests ?? 0) + requests,
    estimatedUsd: round6((prev?.estimatedUsd ?? 0) + usd),
  };
}

function parseRecord(raw: string): SpendRecord {
  const v: unknown = JSON.parse(raw);
  if (!isTotals(v)) throw new Error('bad totals');
  const o = v as unknown as Record<string, unknown>;
  const byModelRaw = o['byModel'];
  if (typeof byModelRaw !== 'object' || byModelRaw === null) throw new Error('bad byModel');
  const byModel: Record<string, ModelTotals> = {};
  for (const [k, t] of Object.entries(byModelRaw)) {
    if (!isTotals(t)) throw new Error('bad model row');
    const ws = parseWebSearch((t as unknown as Record<string, unknown>)['webSearch']);
    byModel[k] = {
      calls: t.calls,
      inputTokens: t.inputTokens,
      outputTokens: t.outputTokens,
      estimatedUsd: t.estimatedUsd,
      ...(ws !== undefined ? { webSearch: ws } : {}),
    };
  }
  const ws = parseWebSearch(o['webSearch']);
  const updatedAt = typeof o['updatedAt'] === 'string' ? o['updatedAt'] : '';
  const hours = parseHours(o['byHour'], o['hourlyFrom'], updatedAt);
  return {
    calls: v.calls,
    inputTokens: v.inputTokens,
    outputTokens: v.outputTokens,
    estimatedUsd: v.estimatedUsd,
    ...(ws !== undefined ? { webSearch: ws } : {}),
    byModel,
    updatedAt,
    ...hours,
  };
}

function isIsoInstant(v: unknown): v is IsoDateTime {
  return typeof v === 'string' && Number.isFinite(Date.parse(v));
}

/**
 * T-244: the hourly breakdown is for showing spend, never for the guard (the
 * guard reads `estimatedUsd` alone and stays fail-closed on it). A malformed
 * breakdown is dropped and marked as not covering anything up to the file's
 * last write, so no window is ever reported from half a record.
 */
function parseHours(
  raw: unknown,
  fromRaw: unknown,
  updatedAt: string,
): Pick<SpendRecord, 'byHour' | 'hourlyFrom'> {
  if (raw === undefined) return {};
  const bad = (): Pick<SpendRecord, 'byHour' | 'hourlyFrom'> => ({
    byHour: {},
    // no usable last write: nothing is covered until the next call (`nextHours` clamps to now)
    hourlyFrom: isIsoInstant(updatedAt) ? updatedAt : FAR_FUTURE,
  });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad();
  const byHour: Record<string, SpendHour> = {};
  for (const [k, h] of Object.entries(raw)) {
    if (!HOUR_KEY.test(k) || !Number.isFinite(spendHourStartMs(k))) return bad();
    if (typeof h !== 'object' || h === null) return bad();
    const o = h as Record<string, unknown>;
    if (!isNonNegNumber(o['calls']) || !isNonNegNumber(o['estimatedUsd'])) return bad();
    byHour[k] = { calls: o['calls'], estimatedUsd: o['estimatedUsd'] };
  }
  if (fromRaw !== undefined && !isIsoInstant(fromRaw)) return bad();
  return { byHour, ...(fromRaw !== undefined ? { hourlyFrom: fromRaw } : {}) };
}

/**
 * T-244: the hourly breakdown after one more call of `cost` USD at `now`.
 * A file from before T-244 (spend but no breakdown) starts one, marked as
 * covering only what comes after its last write; hours older than
 * `SPEND_HOURS_KEPT_DAYS` are dropped and `hourlyFrom` moves past them.
 */
function nextHours(
  prev: SpendRecord,
  cost: number,
  now: IsoDateTime,
): Pick<SpendRecord, 'byHour' | 'hourlyFrom'> {
  const nowMs = parseIso(now);
  let from: number | undefined =
    prev.hourlyFrom !== undefined ? Date.parse(prev.hourlyFrom) : undefined;
  if (prev.byHour === undefined && prev.calls > 0) {
    from = isIsoInstant(prev.updatedAt) ? Date.parse(prev.updatedAt) : nowMs;
  }
  // nothing recorded before now is ever in a later hour
  if (from !== undefined) from = Math.min(from, nowMs);
  const key = spendHourKey(nowMs);
  const cutoff = nowMs - SPEND_HOURS_KEPT_DAYS * 24 * HOUR_MS;
  const byHour: Record<string, SpendHour> = {};
  for (const [k, h] of Object.entries(prev.byHour ?? {})) {
    const start = spendHourStartMs(k);
    if (start + HOUR_MS <= cutoff) {
      from = Math.max(from ?? 0, start + HOUR_MS);
      continue;
    }
    byHour[k] = h;
  }
  const was = byHour[key];
  byHour[key] = {
    calls: (was?.calls ?? 0) + 1,
    estimatedUsd: round6((was?.estimatedUsd ?? 0) + cost),
  };
  return {
    byHour,
    ...(from !== undefined ? { hourlyFrom: new Date(from).toISOString() } : {}),
  };
}

/** T-233: the web search fee for one call (`usage.webSearchRequests` × the per-search price). */
export function webSearchCostUsd(
  usage: TokenUsage,
  usdPerSearch: number = WEB_SEARCH_USD_PER_SEARCH,
): number {
  return round6((usage.webSearchRequests ?? 0) * usdPerSearch);
}

/** Estimated USD for one call (tokens plus any web search fee). Exported for tests and reports. */
export function estimateCostUsd(
  pricing: ModelPricing,
  modelId: string,
  usage: TokenUsage,
  usdPerSearch: number = WEB_SEARCH_USD_PER_SEARCH,
): number {
  const row = pricing[modelId] ?? pricing['default'];
  if (!row) throw new TravError('invalid_argument', 'pricing table has no default row');
  return round6(
    (usage.inputTokens * row.inputPerMTok + usage.outputTokens * row.outputPerMTok) / 1_000_000 +
      webSearchCostUsd(usage, usdPerSearch),
  );
}

export function createFileSpendGuard(opts: {
  readonly filePath: string;
  readonly budgetUsd: number;
  readonly pricing: ModelPricing;
  readonly clock: Clock;
  /** How long `record` waits for another process's lock before failing closed. Default 5000. */
  readonly lockTimeoutMs?: number;
  /** T-233: USD per web search. Default `WEB_SEARCH_USD_PER_SEARCH`. */
  readonly webSearchUsdPerSearch?: number;
}): FileSpendGuard {
  const { filePath, budgetUsd, pricing, clock } = opts;
  const perSearch = opts.webSearchUsdPerSearch ?? WEB_SEARCH_USD_PER_SEARCH;
  if (!Number.isFinite(perSearch) || perSearch < 0) {
    throw new TravError('invalid_argument', 'web search price must be a non-negative number');
  }
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
    throw new TravError('invalid_argument', 'spend budget must be a non-negative number');
  }
  if (!pricing['default']) {
    throw new TravError('invalid_argument', 'pricing table must have a default row');
  }

  const read = (): SpendRecord => {
    if (!existsSync(filePath)) return emptyRecord();
    try {
      return parseRecord(readFileSync(filePath, 'utf8'));
    } catch {
      throw new TravError(
        'spend_unavailable',
        'spend file is unreadable or malformed; refusing live calls until it is fixed',
      );
    }
  };

  const write = (rec: SpendRecord): void => {
    const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
    writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
    renameSync(tmp, filePath);
  };

  const lockPath = `${filePath}.lock`;
  /** T-244 r2: the budget DM claims, beside the spend file. */
  const alertsPath = join(dirname(filePath), SPEND_ALERTS_FILE);
  const timeoutMs = opts.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;

  /**
   * Exclusive lock via `O_CREAT|O_EXCL` (`'wx'`), holding our pid. A lock whose
   * pid is no longer alive is stale and is broken. If the lock cannot be taken
   * within `lockTimeoutMs`, the call fails CLOSED (`spend_unavailable`).
   */
  const withLock = <T>(fn: () => T): T => {
    mkdirSync(dirname(filePath), { recursive: true });
    const attempts = Math.max(1, Math.ceil(timeoutMs / LOCK_RETRY_MS));
    for (let i = 0; i < attempts; i += 1) {
      let fd: number | undefined;
      try {
        fd = openSync(lockPath, 'wx');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      if (fd !== undefined) {
        try {
          writeSync(fd, String(process.pid));
          closeSync(fd);
          return fn();
        } finally {
          rmSync(lockPath, { force: true });
        }
      }
      if (lockIsStale(lockPath)) {
        rmSync(lockPath, { force: true });
        continue;
      }
      sleepSync(LOCK_RETRY_MS);
    }
    throw new TravError(
      'spend_unavailable',
      'could not lock the spend file; refusing to record or spend until it is free',
    );
  };

  return {
    record(modelId: string, usage: TokenUsage): SpendRecord {
      if (
        !Number.isInteger(usage.inputTokens) ||
        !Number.isInteger(usage.outputTokens) ||
        usage.inputTokens < 0 ||
        usage.outputTokens < 0
      ) {
        throw new TravError('invalid_argument', 'token usage must be non-negative integers');
      }
      const searches = usage.webSearchRequests ?? 0;
      if (!Number.isInteger(searches) || searches < 0) {
        throw new TravError('invalid_argument', 'web search count must be a non-negative integer');
      }
      const cost = estimateCostUsd(pricing, modelId, usage, perSearch);
      return withLock(() => recordLocked(modelId, usage, cost));
    },
    canSpend(): boolean {
      return read().estimatedUsd < budgetUsd;
    },
    current(): SpendRecord {
      return read();
    },
    budgetUsd,
    alertClaims(): readonly SpendAlertLevel[] | 'unreadable' {
      const total = read().estimatedUsd;
      const claims = readClaims();
      if (claims === 'unreadable') return 'unreadable';
      const live = claims.filter((c) => stands(c, total));
      // a reset spend file or another budget: drop the old marks (once, under the lock)
      if (live.length < claims.length) withLock(() => pruneLocked());
      return live.map((c) => c.level);
    },
    claimAlert(level: SpendAlertLevel): boolean {
      return withLock(() => {
        const total = read().estimatedUsd;
        const claims = readClaims();
        if (claims === 'unreadable') return false;
        const live = claims.filter((c) => stands(c, total));
        if (live.some((c) => c.level === level)) return false;
        writeClaims([...live, { level, budgetUsd, totalUsd: total, at: clock.now() }]);
        return true;
      });
    },
  };

  /** A claim counts for this budget while the spend file has not gone below its total. */
  function stands(c: SpendAlertClaim, total: number): boolean {
    return c.budgetUsd === budgetUsd && c.totalUsd <= total + 1e-9;
  }

  function pruneLocked(): void {
    const total = read().estimatedUsd;
    const claims = readClaims();
    if (claims === 'unreadable') return;
    const live = claims.filter((c) => stands(c, total));
    if (live.length < claims.length) writeClaims(live);
  }

  /**
   * T-244 r2: `spend-alerts.json` (old writers of `spend.json` never touch
   * it). Missing: no claims. Damaged: 'unreadable', which counts as claimed,
   * so a broken file can only ever silence a DM, never repeat one.
   */
  function readClaims(): SpendAlertClaim[] | 'unreadable' {
    if (!existsSync(alertsPath)) return [];
    try {
      return parseSpendAlertClaims(readFileSync(alertsPath, 'utf8'));
    } catch {
      return 'unreadable';
    }
  }

  function writeClaims(claims: readonly SpendAlertClaim[]): void {
    const tmp = `${alertsPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
    writeFileSync(tmp, `${JSON.stringify({ claims }, null, 2)}\n`, 'utf8');
    renameSync(tmp, alertsPath);
  }

  function recordLocked(modelId: string, usage: TokenUsage, cost: number): SpendRecord {
    const prev = read();
    const prevModel: ModelTotals = prev.byModel[modelId] ?? {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedUsd: 0,
    };
    const searches = usage.webSearchRequests ?? 0;
    const searchUsd = webSearchCostUsd(usage, perSearch);
    const totalSearch = addWebSearch(prev.webSearch, searches, searchUsd);
    const modelSearch = addWebSearch(prevModel.webSearch, searches, searchUsd);
    const now = clock.now();
    const next: SpendRecord = {
      ...prev,
      calls: prev.calls + 1,
      inputTokens: prev.inputTokens + usage.inputTokens,
      outputTokens: prev.outputTokens + usage.outputTokens,
      estimatedUsd: round6(prev.estimatedUsd + cost),
      ...(totalSearch !== undefined ? { webSearch: totalSearch } : {}),
      byModel: {
        ...prev.byModel,
        [modelId]: {
          calls: prevModel.calls + 1,
          inputTokens: prevModel.inputTokens + usage.inputTokens,
          outputTokens: prevModel.outputTokens + usage.outputTokens,
          estimatedUsd: round6(prevModel.estimatedUsd + cost),
          ...(modelSearch !== undefined ? { webSearch: modelSearch } : {}),
        },
      },
      updatedAt: now,
      ...nextHours(prev, cost, now), // T-244
    };
    write(next);
    return next;
  }
}
