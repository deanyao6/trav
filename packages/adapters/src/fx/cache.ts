/**
 * T-261: a rate cache in front of any `FxRatesAdapter`, so a live source is
 * asked at most once per currency pair and date per day, and a published
 * rate is never fetched twice.
 *
 * Keyed by `BASE/QUOTE/<asked date>` (the asked date is clamped to today in
 * Frankfurt, as the adapter does). An entry records when it was fetched
 * (`fetchedOn`, Frankfurt's date) and what came back (a rate and its date, or
 * nothing). Reuse rules:
 *
 * - A rate for the asked date itself, or one fetched after the asked day was
 *   over (a weekend or holiday already resolved to the previous business
 *   day), is final: reused forever.
 * - Anything else (a miss, or today's ask answered with yesterday's rate
 *   because today's isn't published yet) is reused for the rest of the day
 *   it was fetched, then asked once more. A miss from a blip (network error,
 *   timeout, 5xx: the adapter marks it retryable) is reused for only 15
 *   minutes (T-261 r2 #5).
 *
 * Concurrent asks for one key share a single request. A stored entry that
 * fails validation is ignored (asked again), never trusted. The store is the
 * runtime state table (`fxRateCacheOver`), so the cache survives a restart.
 */
import { localDate } from '@trav/core';
import type { Clock, CurrencyCode, IsoDate, RuntimeStateRepository } from '@trav/core';
import type { Result } from '../interfaces/common.js';
import type { FxRate, FxRatesAdapter } from '../interfaces/context.js';
import { checkPlausible } from './bands.js';
import { FX_REFERENCE_TIME_ZONE, isIsoDate, rateString } from './frankfurter.js';

export interface FxRateCacheEntry {
  readonly fetchedOn: IsoDate;
  /** `null`: the source had no usable rate when asked. */
  readonly found: { readonly rate: string; readonly asOf: IsoDate; readonly source: string } | null;
  /**
   * T-261 r2 #5: a miss from a blip (network error, timeout, 5xx) is kept
   * only until this instant (epoch ms, `FX_TRANSIENT_MISS_MS` after it),
   * not for the rest of the day.
   */
  readonly retryAtMs?: number;
}

/** How long a transient miss (network error, timeout, 5xx) stands before asking again. */
export const FX_TRANSIENT_MISS_MS = 15 * 60 * 1000;

export interface FxRateCacheStore {
  get(key: string): unknown;
  put(key: string, entry: FxRateCacheEntry): void;
}

export const FX_CACHE_NAMESPACE = 'fx_rate';

/** The cache over the runtime state table (runtime-wide rows, not tied to a group or trip). */
export function fxRateCacheOver(runtime: RuntimeStateRepository): FxRateCacheStore {
  return {
    get: (key) => runtime.get(FX_CACHE_NAMESPACE, null, key)?.value,
    put: (key, entry) => {
      runtime.put({ namespace: FX_CACHE_NAMESPACE, groupId: null, key, value: entry });
    },
  };
}

/** An in-memory store (tests, or a runtime without stores). */
export function memoryFxRateCache(): FxRateCacheStore & { readonly size: () => number } {
  const m = new Map<string, FxRateCacheEntry>();
  return {
    get: (key) => m.get(key),
    put: (key, entry) => {
      m.set(key, entry);
    },
    size: () => m.size,
  };
}

const SOURCE_RE = /^[a-z0-9-]{1,40}$/;

/** A stored value read back strictly; anything off ⇒ undefined (ask again). */
export function readCacheEntry(v: unknown): FxRateCacheEntry | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!isIsoDate(o['fetchedOn'])) return undefined;
  const found = o['found'];
  if (found === null) {
    const retry = o['retryAtMs'];
    if (retry === undefined) return { fetchedOn: o['fetchedOn'], found: null };
    if (typeof retry !== 'number' || !Number.isSafeInteger(retry) || retry < 0) return undefined;
    return { fetchedOn: o['fetchedOn'], found: null, retryAtMs: retry };
  }
  if (typeof found !== 'object' || found === undefined) return undefined;
  const f = found as Record<string, unknown>;
  const rate = rateString(f['rate']);
  const source = f['source'];
  if (rate === undefined || typeof f['rate'] !== 'string' || !isIsoDate(f['asOf']))
    return undefined;
  if (typeof source !== 'string' || !SOURCE_RE.test(source)) return undefined;
  return { fetchedOn: o['fetchedOn'], found: { rate, asOf: f['asOf'], source } };
}

function usable(entry: FxRateCacheEntry, asked: IsoDate, today: IsoDate, nowMs: number): boolean {
  if (entry.found !== null && (entry.found.asOf === asked || entry.fetchedOn > asked)) return true;
  if (entry.found === null && entry.retryAtMs !== undefined && nowMs >= entry.retryAtMs)
    return false;
  return entry.fetchedOn === today;
}

export interface CachedFxOptions {
  readonly clock: Clock;
  readonly store: FxRateCacheStore;
}

export function withFxRateCache(inner: FxRatesAdapter, options: CachedFxOptions): FxRatesAdapter {
  const inflight = new Map<string, Promise<Result<FxRate>>>();

  function answer(
    base: CurrencyCode,
    quote: CurrencyCode,
    entry: FxRateCacheEntry,
    asked: IsoDate,
  ): Result<FxRate> {
    if (entry.found === null) {
      return {
        ok: false,
        error: {
          code: 'not_found',
          message: `no ${base}/${quote} rate for ${asked}`,
          retryable: false,
        },
      };
    }
    return {
      ok: true,
      value: {
        base,
        quote,
        rate: entry.found.rate,
        asOf: entry.found.asOf,
        source: entry.found.source,
      },
    };
  }

  return {
    info: inner.info,
    getRate(base, quote, on) {
      const today = localDate(options.clock.now(), FX_REFERENCE_TIME_ZONE);
      // Bad input and same-currency asks never reach the source: no cache row for them.
      if (base === quote || (on !== undefined && !isIsoDate(on)))
        return inner.getRate(base, quote, on);
      const asked = on === undefined || on > today ? today : on;
      const key = `${base}/${quote}/${asked}`;
      let stored: FxRateCacheEntry | undefined;
      try {
        stored = readCacheEntry(options.store.get(key));
      } catch {
        stored = undefined;
      }
      // r2 #1: a stored rate must still be believable (a row written before the bands, or tampered).
      if (stored?.found != null && checkPlausible(base, quote, stored.found.rate) !== 'ok')
        stored = undefined;
      if (stored !== undefined && usable(stored, asked, today, options.clock.nowMs())) {
        return Promise.resolve(answer(base, quote, stored, asked));
      }
      const pending = inflight.get(key);
      if (pending !== undefined) return pending;
      const run = (async (): Promise<Result<FxRate>> => {
        let res: Result<FxRate>;
        try {
          res = await inner.getRate(base, quote, asked);
        } catch {
          res = {
            ok: false,
            error: {
              code: 'provider_unavailable',
              message: 'the rates lookup failed',
              retryable: true,
            },
          };
        }
        if (res.ok && res.value.base === base && res.value.quote === quote) {
          const entry: FxRateCacheEntry = {
            fetchedOn: today,
            found: { rate: res.value.rate, asOf: res.value.asOf, source: res.value.source },
          };
          // Only a rate that reads back cleanly is kept (and returned).
          const clean = readCacheEntry(entry);
          if (clean === undefined) {
            res = {
              ok: false,
              error: { code: 'not_found', message: 'unusable rate', retryable: false },
            };
          }
          try {
            options.store.put(key, clean ?? { fetchedOn: today, found: null });
          } catch {
            // a cache that can't write still answers; the next ask fetches again
          }
          return res;
        }
        if (!res.ok && res.error.code !== 'invalid_request') {
          // r2 #5: "not covered", 4xx and unusable answers stand for the day;
          // a blip (retryable: network, timeout, 5xx) for 15 minutes.
          const miss: FxRateCacheEntry = res.error.retryable
            ? {
                fetchedOn: today,
                found: null,
                retryAtMs: options.clock.nowMs() + FX_TRANSIENT_MISS_MS,
              }
            : { fetchedOn: today, found: null };
          try {
            options.store.put(key, miss);
          } catch {
            // as above
          }
        }
        return res.ok
          ? {
              ok: false,
              error: { code: 'not_found', message: 'mismatched rate', retryable: false },
            }
          : res;
      })().finally(() => inflight.delete(key));
      inflight.set(key, run);
      return run;
    },
  };
}
