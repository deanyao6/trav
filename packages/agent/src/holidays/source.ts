/**
 * T-262: a country's public holidays for a year, at most one successful fetch
 * per country per year (for the whole runtime, not per group).
 *
 * Kept in the runtime-wide state (`holiday_year`, groupId null, SQLite on the
 * server), keyed `<CC>|<year>`, so a restart doesn't fetch again; concurrent
 * turns share one in-flight fetch. A transient failure (provider down, rate
 * limit, timeout, a throw) is retried after `FAILED_RETRY_MS` (one hour);
 * anything else (an unknown country, an unreadable or empty list) after a
 * day. While a fetch has failed, the bundled static table answers when the
 * mode allows it (`fallback`), else there are no holidays (Trav says
 * nothing). The request carries the country code and the year only.
 */
import { cleanHolidayName, isCalendarDate, staticHolidaysFor } from '@trav/adapters';
import type { HolidaysAdapter, PublicHoliday } from '@trav/adapters';
import { formatIso, parseIso } from '@trav/core';
import type { IsoDateTime, Stores } from '@trav/core';

export const HOLIDAY_YEAR_NAMESPACE = 'holiday_year';
/** A transient failure is retried after this long (as T-260's weather). */
export const HOLIDAY_FAILED_RETRY_MS = 60 * 60 * 1000;
/** Any other failure waits a day. */
export const HOLIDAY_FAILED_WAIT_MS = 24 * 60 * 60 * 1000;

export interface HolidayEvent {
  readonly type: 'holidays.fetched' | 'holidays.failed';
  readonly countryCode: string;
  readonly year: number;
  /** Holidays kept (fetched) or an error code (failed); never provider text. */
  readonly count?: number;
  readonly reason?: string;
}

/** A year's list and what it can be used to say. */
export interface HolidayYear {
  readonly holidays: readonly PublicHoliday[];
  /** The full list (live): "no holiday tomorrow" may be said. False for the static table. */
  readonly complete: boolean;
  readonly sourceLabel: string;
}

export interface HolidaySource {
  year(countryCode: string, year: number, now: IsoDateTime): Promise<HolidayYear | undefined>;
}

const STATIC_LABEL = "Trav's built-in holiday list";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A stored row, re-checked on the way out (the row is ours, but never trusted blindly). */
function holidayFrom(v: unknown): PublicHoliday | undefined {
  if (!isRecord(v) || !isCalendarDate(v['date'])) return undefined;
  const name = cleanHolidayName(v['name']);
  const localName = cleanHolidayName(v['localName']);
  if (name.length === 0 && localName.length === 0) return undefined;
  return { date: v['date'], name, localName, nationwide: v['nationwide'] === true };
}

function staticYear(cc: string, year: number): HolidayYear | undefined {
  const list = staticHolidaysFor(cc, year);
  return list === undefined
    ? undefined
    : { holidays: list, complete: false, sourceLabel: STATIC_LABEL };
}

export function createHolidaySource(deps: {
  readonly adapter: HolidaysAdapter;
  /** On a failed fetch, answer from the bundled static table (TC, PT, ES; 2026–2027). */
  readonly fallback: boolean;
  readonly stores: Stores;
  readonly onEvent?: (e: HolidayEvent) => void;
}): HolidaySource {
  const { adapter, stores } = deps;
  const runtime = stores.group.runtime;
  const inFlight = new Map<string, Promise<HolidayYear | undefined>>();

  function onFailure(cc: string, year: number): HolidayYear | undefined {
    return deps.fallback ? staticYear(cc, year) : undefined;
  }

  function cached(key: string, now: IsoDateTime): HolidayYear | undefined | 'miss' | 'failed' {
    const v = runtime.get(HOLIDAY_YEAR_NAMESPACE, null, key)?.value;
    if (!isRecord(v)) return 'miss';
    if (v['status'] === 'failed') {
      const retryAt = v['retryAt'];
      return typeof retryAt === 'string' && parseIso(now) >= parseIso(retryAt) ? 'miss' : 'failed';
    }
    if (v['status'] !== 'ok' || !Array.isArray(v['holidays'])) return 'miss';
    const holidays = v['holidays']
      .map(holidayFrom)
      .filter((h): h is PublicHoliday => h !== undefined);
    if (holidays.length === 0) return 'miss';
    return {
      holidays,
      complete: v['complete'] === true,
      sourceLabel: typeof v['sourceLabel'] === 'string' ? v['sourceLabel'] : adapter.sourceLabel,
    };
  }

  async function fetchYear(
    cc: string,
    year: number,
    key: string,
    now: IsoDateTime,
  ): Promise<HolidayYear | undefined> {
    let reason: string;
    try {
      const res = await adapter.holidaysFor(cc, year);
      if (res.ok) {
        const kept = res.value
          .map(holidayFrom)
          .filter(
            (h): h is PublicHoliday => h !== undefined && h.date.startsWith(`${String(year)}-`),
          );
        if (kept.length > 0) {
          runtime.put({
            namespace: HOLIDAY_YEAR_NAMESPACE,
            groupId: null,
            key,
            value: {
              status: 'ok',
              holidays: kept,
              complete: adapter.complete,
              sourceLabel: adapter.sourceLabel,
            },
          });
          deps.onEvent?.({ type: 'holidays.fetched', countryCode: cc, year, count: kept.length });
          return { holidays: kept, complete: adapter.complete, sourceLabel: adapter.sourceLabel };
        }
        reason = 'empty';
      } else {
        reason = res.error.code;
      }
    } catch {
      reason = 'threw';
    }
    const transient =
      reason === 'provider_unavailable' || reason === 'rate_limited' || reason === 'threw';
    runtime.put({
      namespace: HOLIDAY_YEAR_NAMESPACE,
      groupId: null,
      key,
      value: {
        status: 'failed',
        retryAt: formatIso(
          parseIso(now) + (transient ? HOLIDAY_FAILED_RETRY_MS : HOLIDAY_FAILED_WAIT_MS),
          0,
        ),
      },
    });
    deps.onEvent?.({ type: 'holidays.failed', countryCode: cc, year, reason });
    return onFailure(cc, year);
  }

  return {
    async year(countryCode, year, now) {
      try {
        const cc = countryCode.trim().toUpperCase();
        if (!/^[A-Z]{2}$/u.test(cc) || !Number.isInteger(year)) return undefined;
        const key = `${cc}|${String(year)}`;
        const hit = cached(key, now);
        if (hit === 'failed') return onFailure(cc, year);
        if (hit !== 'miss') return hit;
        let p = inFlight.get(key);
        if (p === undefined) {
          p = fetchYear(cc, year, key, now).finally(() => inFlight.delete(key));
          inFlight.set(key, p);
        }
        return await p;
      } catch {
        return undefined;
      }
    },
  };
}
