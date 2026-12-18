/**
 * Tolerant readers for Open-Meteo's forecast and geocoding JSON (T-260).
 *
 * Written from what we know of the API without browsing it, so it trusts
 * nothing: unknown fields are ignored, a missing or malformed field means
 * that value is absent, and nothing here ever throws. Only numbers and
 * `YYYY-MM-DD` dates come out; no string from the payload (a timezone name,
 * a unit label, a place name, or anything an attacker put in a field) is
 * ever copied into the result, so provider text can never reach a prompt.
 *
 * Confirmed against Open-Meteo's docs by a research read (research/action-
 * links.md, 2026-12-18): the forecast URL and its daily variables
 * `temperature_2m_max`, `precipitation_probability_max`, `uv_index_max`,
 * `wind_speed_10m_max`, `sunrise`, `sunset`, `weather_code`; the marine URL
 * with daily `wave_height_max`, `swell_wave_height_max` and hourly
 * `sea_surface_temperature`; geocoding by `name` and `countryCode`. The
 * response layout (column arrays under `daily` / `hourly` keyed by `time`)
 * and the rest below were not re-checked.
 *
 * Fields read (UNCERTAIN marks what we could not check against the docs):
 * - forecast: `daily.time` (dates), `daily.temperature_2m_max`,
 *   `daily.temperature_2m_min`, `daily.precipitation_probability_max`,
 *   `daily.precipitation_sum`, `daily.wind_speed_10m_max` (UNCERTAIN: older
 *   API versions called it `windspeed_10m_max`; both are read),
 *   `daily.uv_index_max`, `daily.weather_code` (UNCERTAIN: older name
 *   `weathercode`; both are read), and the top-level `latitude` / `longitude`.
 *   Units are the API defaults (°C, mm, km/h); `daily_units` is not trusted,
 *   and a temperature unit other than Celsius drops the temperatures
 *   (UNCERTAIN: we read `daily_units.temperature_2m_max` only to refuse
 *   "°F"; we never ask for Fahrenheit).
 *   `daily.sunrise` / `daily.sunset` are read only when they are exactly
 *   `YYYY-MM-DDTHH:MM` (UNCERTAIN: local ISO without seconds or offset
 *   assumed; seconds are tolerated) and only the "HH:MM" is kept.
 *   `daily.temperature_2m_min` and `daily.precipitation_sum` are UNCERTAIN
 *   (not in the confirmed list; read when present).
 * - marine: `daily.time`, `daily.wave_height_max`,
 *   `daily.swell_wave_height_max`, and `hourly.time` +
 *   `hourly.sea_surface_temperature` (the day's highest hourly value; the
 *   hourly time format `YYYY-MM-DDTHH:MM` is UNCERTAIN).
 * - geocoding: `results[].latitude`, `results[].longitude`,
 *   `results[].country_code` (UNCERTAIN: upper-case ISO alpha-2 assumed;
 *   compared case-insensitively).
 */
import type { GeoPoint, IsoDate } from '../interfaces/common.js';
import type { DayWeather, WeatherForecast } from '../interfaces/weather.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
/** More days than any forecast we ask for (16 is Open-Meteo's own maximum). */
const MAX_DAYS = 16;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finite(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
}

function column(daily: Record<string, unknown>, ...names: string[]): readonly unknown[] {
  for (const n of names) {
    const v = daily[n];
    if (Array.isArray(v)) return v;
  }
  return [];
}

function validDate(v: unknown): v is IsoDate {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Coordinates in range, or undefined. */
export function geoOf(lat: unknown, lon: unknown): GeoPoint | undefined {
  const la = finite(lat, -90, 90);
  const lo = finite(lon, -180, 180);
  return la === undefined || lo === undefined ? undefined : { lat: la, lon: lo };
}

function celsiusUnits(raw: Record<string, unknown>): boolean {
  const units = raw['daily_units'];
  if (!isRecord(units)) return true;
  const u = units['temperature_2m_max'];
  return typeof u !== 'string' || !/f/i.test(u);
}

/**
 * The days in an Open-Meteo `/v1/forecast` body. Anything unreadable is an
 * empty forecast. A day keeps only the values that are finite numbers in a
 * plausible range; a day with no value at all is dropped.
 */
export function parseOpenMeteoForecast(raw: unknown): WeatherForecast {
  if (!isRecord(raw)) return { days: [] };
  const geo = geoOf(raw['latitude'], raw['longitude']);
  const daily = raw['daily'];
  if (!isRecord(daily)) return geo === undefined ? { days: [] } : { days: [], geo };
  const time = column(daily, 'time');
  const temps = celsiusUnits(raw);
  const hi = column(daily, 'temperature_2m_max');
  const lo = column(daily, 'temperature_2m_min');
  const rain = column(daily, 'precipitation_probability_max');
  const mm = column(daily, 'precipitation_sum');
  const wind = column(daily, 'wind_speed_10m_max', 'windspeed_10m_max');
  const uv = column(daily, 'uv_index_max');
  const code = column(daily, 'weather_code', 'weathercode');
  const rise = column(daily, 'sunrise');
  const set = column(daily, 'sunset');
  const days: DayWeather[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(time.length, MAX_DAYS); i += 1) {
    const date = time[i];
    if (!validDate(date) || seen.has(date)) continue;
    const highC = temps ? finite(hi[i], -90, 60) : undefined;
    const lowC = temps ? finite(lo[i], -90, 60) : undefined;
    const weatherCode = finite(code[i], 0, 99);
    const day: DayWeather = {
      date,
      ...(highC !== undefined ? { highC } : {}),
      ...(lowC !== undefined ? { lowC } : {}),
      ...optional('rainChancePct', finite(rain[i], 0, 100)),
      ...optional('precipitationMm', finite(mm[i], 0, 2000)),
      ...optional('windMaxKmh', finite(wind[i], 0, 500)),
      ...optional('uvIndexMax', finite(uv[i], 0, 30)),
      ...(weatherCode !== undefined && Number.isInteger(weatherCode) ? { weatherCode } : {}),
      ...clockOn('sunrise', rise[i], date),
      ...clockOn('sunset', set[i], date),
    };
    if (Object.keys(day).length === 1) continue;
    seen.add(date);
    days.push(day);
  }
  days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return geo === undefined ? { days } : { days, geo };
}

/** "HH:MM" from a local ISO time on `date`; anything else is absent. */
function clockOn<K extends string>(
  key: K,
  v: unknown,
  date: string,
): { readonly [P in K]?: string } {
  if (typeof v !== 'string') return {};
  const m = LOCAL_TIME_RE.exec(v);
  if (m === null || m[1] !== date) return {};
  return { [key]: `${m[2]!}:${m[3]!}` } as { readonly [P in K]?: string };
}

function optional<K extends string>(key: K, v: number | undefined): { readonly [P in K]?: number } {
  return (v === undefined ? {} : { [key]: v }) as { readonly [P in K]?: number };
}

/**
 * The first geocoding match in `countryCode` (any match when no country is
 * given), or undefined. Names and other strings in the body are never read.
 */
export function parseOpenMeteoGeocoding(raw: unknown, countryCode?: string): GeoPoint | undefined {
  if (!isRecord(raw)) return undefined;
  const results = raw['results'];
  if (!Array.isArray(results)) return undefined;
  const want = countryCode?.trim().toUpperCase();
  for (const r of results.slice(0, 20)) {
    if (!isRecord(r)) continue;
    if (want !== undefined && want.length > 0) {
      const cc = r['country_code'];
      if (typeof cc !== 'string' || cc.trim().toUpperCase() !== want) continue;
    }
    const geo = geoOf(r['latitude'], r['longitude']);
    if (geo !== undefined) return geo;
  }
  return undefined;
}

/** Sea state per date from an Open-Meteo `/v1/marine` body. Unreadable: an empty map. */
export function parseOpenMeteoMarine(
  raw: unknown,
): ReadonlyMap<IsoDate, Pick<DayWeather, 'waveHeightMaxM' | 'swellWaveHeightMaxM' | 'seaTempC'>> {
  const out = new Map<
    IsoDate,
    { waveHeightMaxM?: number; swellWaveHeightMaxM?: number; seaTempC?: number }
  >();
  if (!isRecord(raw)) return out;
  const daily = raw['daily'];
  if (isRecord(daily)) {
    const time = column(daily, 'time');
    const wave = column(daily, 'wave_height_max');
    const swell = column(daily, 'swell_wave_height_max');
    for (let i = 0; i < Math.min(time.length, MAX_DAYS); i += 1) {
      const date = time[i];
      if (!validDate(date)) continue;
      const day = {
        ...optional('waveHeightMaxM', finite(wave[i], 0, 40)),
        ...optional('swellWaveHeightMaxM', finite(swell[i], 0, 40)),
      };
      if (Object.keys(day).length > 0) out.set(date, { ...out.get(date), ...day });
    }
  }
  const hourly = raw['hourly'];
  if (isRecord(hourly)) {
    const time = column(hourly, 'time');
    const sst = column(hourly, 'sea_surface_temperature');
    for (let i = 0; i < Math.min(time.length, MAX_DAYS * 24); i += 1) {
      const t = time[i];
      if (typeof t !== 'string') continue;
      const m = LOCAL_TIME_RE.exec(t);
      if (m === null || !validDate(m[1])) continue;
      const v = finite(sst[i], -3, 40);
      if (v === undefined) continue;
      const date = m[1];
      const prev = out.get(date);
      if (prev?.seaTempC === undefined || v > prev.seaTempC)
        out.set(date, { ...prev, seaTempC: v });
    }
  }
  return out;
}
