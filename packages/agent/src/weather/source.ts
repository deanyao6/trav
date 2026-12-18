/**
 * T-260: the forecast a group's turns read, at most one successful fetch per
 * group per trip-local day (r2: a transient failure is retried after an hour).
 *
 * The day's forecast (or the fact that the fetch failed) is kept in the
 * group's runtime state (`weather_day`, SQLite on the server), keyed by the
 * trip-local date, so a restart doesn't fetch again; earlier days' entries
 * are deleted. Concurrent turns share one in-flight fetch. Coordinates a
 * geocoding lookup found are kept per city (`weather_geo`), so a city is
 * geocoded once.
 *
 * A failed fetch, an empty forecast, a thrown adapter: no weather (undefined),
 * never an error anywhere. A transient failure (provider down, rate limit,
 * timeout, a throw) is retried after `FAILED_RETRY_MS` (one hour); a city
 * the provider doesn't know or an empty forecast waits for the next day. The request carries the
 * trip's city, country code, time zone and the coordinates only.
 */
import { formatIso, localDate, parseIso } from '@trav/core';
import type { GroupId, IsoDate, IsoDateTime, Stores, Trip } from '@trav/core';
import type { DayWeather, GeoPoint, WeatherAdapter } from '@trav/adapters';
import { isBeachTrip } from './say.js';

export const WEATHER_DAY_NAMESPACE = 'weather_day';
export const WEATHER_GEO_NAMESPACE = 'weather_geo';
/** Days asked for: a week covers "saturday" and "the weekend" from any day. */
export const FORECAST_DAYS = 7;
/** r2 #8: a transient failure (provider down, timeout) is retried after this long. */
export const FAILED_RETRY_MS = 60 * 60 * 1000;

export interface WeatherEvent {
  /** T-280: `weather.unanswered`: an ask went to the normal turn (`reason` says why). */
  readonly type: 'weather.fetched' | 'weather.failed' | 'weather.unanswered';
  readonly groupId: GroupId;
  /** Days kept (fetched) or an error or fallthrough code; never provider text. */
  readonly count?: number;
  readonly reason?: string;
}

export interface WeatherSource {
  readonly sourceLabel: string;
  /** T-280: made-up days (a mock adapter): never said or used without their label. */
  readonly demo: boolean;
  /** Today's forecast days for the trip's city, or undefined (no weather). */
  forecast(
    groupId: GroupId,
    trip: Trip,
    now: IsoDateTime,
  ): Promise<readonly DayWeather[] | undefined>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{2}:\d{2}$/;
const NUMBER_KEYS = [
  'highC',
  'lowC',
  'rainChancePct',
  'precipitationMm',
  'windMaxKmh',
  'uvIndexMax',
  'weatherCode',
  'waveHeightMaxM',
  'swellWaveHeightMaxM',
  'seaTempC',
] as const;

/** A stored day, re-checked on the way out (the row is ours, but never trusted blindly). */
function dayFrom(v: unknown): DayWeather | undefined {
  if (!isRecord(v) || typeof v['date'] !== 'string' || !DATE_RE.test(v['date'])) return undefined;
  const out: Record<string, unknown> = { date: v['date'] };
  for (const k of NUMBER_KEYS) {
    const n = v[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
  }
  for (const k of ['sunrise', 'sunset'] as const) {
    const s = v[k];
    if (typeof s === 'string' && HHMM_RE.test(s)) out[k] = s;
  }
  return out as unknown as DayWeather;
}

/** T-280: the provider and its label (a kept day is said only under the label it came with). */
export function sourceKey(adapter: Pick<WeatherAdapter, 'info' | 'sourceLabel'>): string {
  return `${adapter.info.provider}|${adapter.info.mode}|${adapter.sourceLabel}`;
}

function geoKey(trip: Trip): string {
  return `${trip.city.trim().toLowerCase()}|${trip.countryCode.toUpperCase()}`;
}

export function createWeatherSource(deps: {
  readonly adapter: WeatherAdapter;
  readonly stores: Stores;
  readonly onEvent?: (e: WeatherEvent) => void;
}): WeatherSource {
  const { adapter, stores } = deps;
  const runtime = stores.group.runtime;
  const inFlight = new Map<string, Promise<readonly DayWeather[] | undefined>>();
  /** T-280: which provider a kept day came from, so its label always matches it. */
  const source = sourceKey(adapter);

  function cached(
    groupId: GroupId,
    day: IsoDate,
    city: string,
    now: IsoDateTime,
  ): readonly DayWeather[] | undefined | 'miss' {
    const v = runtime.get(WEATHER_DAY_NAMESPACE, groupId, day)?.value;
    if (!isRecord(v) || v['city'] !== city) return 'miss';
    // T-280: days kept from another provider (the made-up demo forecast before
    // a restart on Open-Meteo, or the other way round) are never said under
    // this one's label: fetched again from this one.
    if (v['source'] !== source) return 'miss';
    // r2 #8: a provider that was down is asked again after an hour, not tomorrow
    const retryAt = v['retryAt'];
    if (
      v['status'] === 'failed' &&
      typeof retryAt === 'string' &&
      parseIso(now) >= parseIso(retryAt)
    )
      return 'miss';
    if (v['status'] !== 'ok' || !Array.isArray(v['days'])) return undefined;
    const days = v['days'].map(dayFrom).filter((d): d is DayWeather => d !== undefined);
    return days.length === 0 ? undefined : days;
  }

  function store(groupId: GroupId, trip: Trip, day: IsoDate, value: Record<string, unknown>): void {
    for (const e of runtime.list(WEATHER_DAY_NAMESPACE, { groupId }))
      if (e.key !== day) runtime.delete(WEATHER_DAY_NAMESPACE, groupId, e.key);
    runtime.put({
      namespace: WEATHER_DAY_NAMESPACE,
      groupId,
      tripId: trip.tripId,
      key: day,
      value: { ...value, city: geoKey(trip), source },
    });
  }

  function storedGeo(groupId: GroupId, trip: Trip): GeoPoint | undefined {
    const v = runtime.get(WEATHER_GEO_NAMESPACE, groupId, geoKey(trip))?.value;
    if (!isRecord(v)) return undefined;
    const lat = v['lat'];
    const lon = v['lon'];
    return typeof lat === 'number' &&
      typeof lon === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lon)
      ? { lat, lon }
      : undefined;
  }

  async function fetchDay(
    groupId: GroupId,
    trip: Trip,
    day: IsoDate,
    now: IsoDateTime,
  ): Promise<readonly DayWeather[] | undefined> {
    const geo = storedGeo(groupId, trip);
    let days: readonly DayWeather[] = [];
    let reason: string | undefined;
    try {
      const res = await adapter.getDailyForecast(
        {
          city: trip.city,
          countryCode: trip.countryCode,
          timeZone: trip.timeZone,
          ...(geo !== undefined ? { geo } : {}),
          ...(isBeachTrip(trip.city, trip.countryCode) ? { sea: true } : {}),
        },
        FORECAST_DAYS,
      );
      if (res.ok) {
        days = res.value.days;
        const g = res.value.geo;
        if (g !== undefined && geo === undefined)
          runtime.put({
            namespace: WEATHER_GEO_NAMESPACE,
            groupId,
            tripId: trip.tripId,
            key: geoKey(trip),
            value: { lat: g.lat, lon: g.lon },
          });
        if (days.length === 0) reason = 'empty';
      } else {
        reason = res.error.code;
      }
    } catch {
      reason = 'threw';
    }
    if (reason !== undefined) {
      // r2 #8: the provider down, a timeout or a throw: retry after an hour.
      // A city it doesn't know, or no days: no weather for the rest of the day.
      const transient =
        reason === 'provider_unavailable' || reason === 'rate_limited' || reason === 'threw';
      store(groupId, trip, day, {
        status: 'failed',
        ...(transient ? { retryAt: formatIso(parseIso(now) + FAILED_RETRY_MS, 0) } : {}),
      });
      deps.onEvent?.({ type: 'weather.failed', groupId, reason });
      return undefined;
    }
    const kept = days.map(dayFrom).filter((d): d is DayWeather => d !== undefined);
    store(groupId, trip, day, { status: 'ok', days: kept });
    deps.onEvent?.({ type: 'weather.fetched', groupId, count: kept.length });
    return kept;
  }

  return {
    sourceLabel: adapter.sourceLabel,
    demo: adapter.info.mode === 'mock',
    async forecast(groupId, trip, now) {
      try {
        const day = localDate(now, trip.timeZone);
        const hit = cached(groupId, day, geoKey(trip), now);
        if (hit !== 'miss') return hit;
        // r2 #8: the city is in the key (a trip whose city changed never shares a fetch)
        const key = `${groupId}|${day}|${geoKey(trip)}`;
        let p = inFlight.get(key);
        if (p === undefined) {
          p = fetchDay(groupId, trip, day, now).finally(() => inFlight.delete(key));
          inFlight.set(key, p);
        }
        return await p;
      } catch {
        return undefined;
      }
    },
  };
}
