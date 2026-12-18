/**
 * The real `WeatherAdapter` (T-260): Open-Meteo's free forecast API, no key.
 *
 * - Forecast: `GET https://api.open-meteo.com/v1/forecast?latitude=…&longitude=…
 *   &daily=…&timezone=<trip zone or auto>&forecast_days=N`.
 * - Sea state, a beach trip only (`place.sea`): `GET https://marine-api.
 *   open-meteo.com/v1/marine?…&daily=wave_height_max,swell_wave_height_max
 *   &hourly=sea_surface_temperature`. A failed marine call costs the sea
 *   values, never the forecast. The provider says marine data is "not
 *   suitable for coastal navigation": a hint, never a safety call.
 * - A city without known coordinates is geocoded first:
 *   `GET https://geocoding-api.open-meteo.com/v1/search?name=<city>
 *   &countryCode=<cc>&count=10&language=en&format=json`, and the match is
 *   checked against the trip's country code again here. A few trip
 *   cities ship with coordinates (`KNOWN_PLACES`) so they never need it, and
 *   the agent keeps any coordinates it got (`WeatherForecast.geo`).
 *
 * Only the place leaves the machine: the city and country code (geocoding)
 * or coordinates rounded to 2 decimals, and the trip's time zone name.
 * Never a member, a message or a trip name. Node's built-in `fetch` with a
 * timeout and `redirect: 'error'`; the body is read as a stream and dropped
 * the moment it passes `MAX_BODY_BYTES`. Never throws: every
 * failure is an error result. Off unless `TRAV_WEATHER=live` (apps/server);
 * tests pass a recorded-response `fetch` and never reach the network.
 *
 * Terms (research/connectors.md row 42, research/action-links.md): the free
 * API is for non-commercial use only (evaluation and prototyping; a paid
 * plan is needed before Trav has paying users), under 10k calls a day, and
 * asks for CC BY 4.0 attribution, hence `sourceLabel`.
 */
import type { GeoPoint } from '../interfaces/common.js';
import type { Result } from '../interfaces/common.js';
import type { WeatherAdapter, WeatherForecast, WeatherPlace } from '../interfaces/weather.js';
import { parseOpenMeteoForecast, parseOpenMeteoGeocoding, parseOpenMeteoMarine } from './parse.js';

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const OPEN_METEO_GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const OPEN_METEO_MARINE_URL = 'https://marine-api.open-meteo.com/v1/marine';

/** The daily variables asked for (see `parse.ts` for which names are uncertain). */
export const OPEN_METEO_DAILY = [
  'weather_code',
  'temperature_2m_max',
  'temperature_2m_min',
  'precipitation_probability_max',
  'precipitation_sum',
  'wind_speed_10m_max',
  'uv_index_max',
  'sunrise',
  'sunset',
] as const;

/** Marine variables (a beach trip only): daily wave heights, hourly sea temperature. */
export const OPEN_METEO_MARINE_DAILY = ['wave_height_max', 'swell_wave_height_max'] as const;
export const OPEN_METEO_MARINE_HOURLY = ['sea_surface_temperature'] as const;

export const MAX_BODY_BYTES = 256 * 1024;
export const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_DAYS = 16;

/** Trip cities that never need geocoding (the reference trips and a few common ones). */
export const KNOWN_PLACES: Readonly<Record<string, GeoPoint>> = {
  'lisbon|PT': { lat: 38.72, lon: -9.14 },
  'barcelona|ES': { lat: 41.39, lon: 2.17 },
  'providenciales|TC': { lat: 21.77, lon: -72.27 },
  'turks and caicos|TC': { lat: 21.77, lon: -72.27 },
  'grace bay|TC': { lat: 21.8, lon: -72.2 },
  'madrid|ES': { lat: 40.42, lon: -3.7 },
  'porto|PT': { lat: 41.15, lon: -8.61 },
  'paris|FR': { lat: 48.86, lon: 2.35 },
  'london|GB': { lat: 51.51, lon: -0.13 },
  'rome|IT': { lat: 41.9, lon: 12.5 },
};

/** Just what the adapter needs from `fetch` (tests pass a recorded-response fake). */
export type WeatherFetch = (
  url: string,
  init: {
    readonly signal: AbortSignal;
    readonly headers: Record<string, string>;
    /** r2 #9: a redirect is an error, never followed to another host. */
    readonly redirect: 'error';
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  /** Read through a byte cap (`readCapped`), never whole. */
  readonly body: ReadableStream<Uint8Array> | null;
}>;

/**
 * r2 #9: the body as text, read chunk by chunk and abandoned (the stream
 * cancelled) as soon as it passes `cap` bytes. Undefined when too big or
 * unreadable.
 */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  cap: number,
): Promise<string | undefined> {
  if (body === null) return undefined;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    return undefined;
  }
}

/** T-280: drops a body that will not be read (a non-2xx answer), so the connection is freed. */
export async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (body === null) return;
  try {
    await body.cancel();
  } catch {
    // a body that is already closed or locked: nothing to free
  }
}

export interface OpenMeteoOptions {
  /** Default: Node's global `fetch`. */
  readonly fetch?: WeatherFetch;
  readonly timeoutMs?: number;
}

const TZ_RE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/;

function knownPlace(place: WeatherPlace): GeoPoint | undefined {
  const key = `${place.city.trim().toLowerCase()}|${(place.countryCode ?? '').trim().toUpperCase()}`;
  return KNOWN_PLACES[key];
}

function round2(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

type Failure = Extract<Result<never>, { ok: false }>;

function failure(code: 'not_found' | 'provider_unavailable', message: string): Failure {
  return { ok: false, error: { code, message, retryable: code === 'provider_unavailable' } };
}

export function createOpenMeteoWeather(options: OpenMeteoOptions = {}): WeatherAdapter {
  const doFetch: WeatherFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init as RequestInit));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function getJson(url: string): Promise<{ ok: true; body: unknown } | Failure> {
    let res: Awaited<ReturnType<WeatherFetch>>;
    try {
      res = await doFetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' },
        redirect: 'error',
      });
    } catch {
      return failure('provider_unavailable', 'weather request failed');
    }
    if (!res.ok) {
      // T-280: an error answer's body is never read, and never left open either.
      await cancelBody(res.body);
      return failure('provider_unavailable', `weather status ${String(res.status)}`);
    }
    const text = await readCapped(res.body, MAX_BODY_BYTES);
    if (text === undefined)
      return failure('provider_unavailable', 'weather body too big or unreadable');
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return failure('provider_unavailable', 'weather body is not json');
    }
  }

  async function geocode(place: WeatherPlace): Promise<GeoPoint | Failure> {
    const city = place.city.trim().slice(0, 80);
    if (city.length === 0) return failure('not_found', 'no city');
    const cc = (place.countryCode ?? '').trim().toUpperCase();
    const q = new URLSearchParams({
      name: city,
      ...(/^[A-Z]{2}$/.test(cc) ? { countryCode: cc } : {}),
      count: '10',
      language: 'en',
      format: 'json',
    });
    const got = await getJson(`${OPEN_METEO_GEOCODING_URL}?${q.toString()}`);
    if (!got.ok) return got;
    return (
      parseOpenMeteoGeocoding(got.body, place.countryCode) ?? failure('not_found', 'city not found')
    );
  }

  return {
    info: { provider: 'open-meteo', mode: 'live' },
    sourceLabel: 'Open-Meteo',
    async getDailyForecast(place, days): Promise<Result<WeatherForecast>> {
      try {
        let geo = place.geo ?? knownPlace(place);
        if (geo === undefined) {
          const g = await geocode(place);
          if ('ok' in g) return g;
          geo = g;
        }
        const where = {
          latitude: round2(geo.lat),
          longitude: round2(geo.lon),
          timezone:
            place.timeZone !== undefined && TZ_RE.test(place.timeZone) ? place.timeZone : 'auto',
          forecast_days: String(Math.min(MAX_DAYS, Math.max(1, Math.floor(days)))),
        };
        const q = new URLSearchParams({ ...where, daily: OPEN_METEO_DAILY.join(',') });
        const got = await getJson(`${OPEN_METEO_FORECAST_URL}?${q.toString()}`);
        if (!got.ok) return got;
        const parsed = parseOpenMeteoForecast(got.body);
        if (place.sea !== true || parsed.days.length === 0)
          return { ok: true, value: { days: parsed.days, geo } };
        const mq = new URLSearchParams({
          ...where,
          daily: OPEN_METEO_MARINE_DAILY.join(','),
          hourly: OPEN_METEO_MARINE_HOURLY.join(','),
        });
        const marine = await getJson(`${OPEN_METEO_MARINE_URL}?${mq.toString()}`);
        const sea = marine.ok ? parseOpenMeteoMarine(marine.body) : new Map();
        return {
          ok: true,
          value: { days: parsed.days.map((d) => ({ ...d, ...sea.get(d.date) })), geo },
        };
      } catch {
        return failure('provider_unavailable', 'weather failed');
      }
    },
  };
}
