/**
 * Mock `WeatherAdapter` (T-260) over made-up days in
 * `fixtures/weather/mock-forecasts.json`. A city's list of days is laid onto
 * the dates asked for (day 0 is today on the clock in the place's time zone),
 * cycling when the list is shorter. A city the file doesn't list has no
 * weather (an empty forecast), exactly like a failed fetch would. No network.
 *
 * Off a live line only: apps/server refuses `TRAV_WEATHER=fixture` on a live
 * relay line, because this weather is made up.
 */
import { addDays, localDate } from '@trav/core';
import type { Clock } from '@trav/core';
import type { WeatherAdapter, DayWeather } from '../interfaces/weather.js';
import { loadFixture } from '../mock/fixtures.js';
import { parseOpenMeteoForecast, parseOpenMeteoMarine } from './parse.js';

export type MockWeatherDay = Omit<DayWeather, 'date'>;

export interface MockWeatherTable {
  /** Lowercase city → its days (in order). */
  readonly cities: ReadonlyMap<string, readonly MockWeatherDay[]>;
}

export interface MockWeatherOptions {
  readonly clock: Clock;
  /** Defaults to `loadMockWeatherTable()`. */
  readonly table?: MockWeatherTable;
  /** Called on every request (tests count fetches). */
  readonly onRequest?: (city: string) => void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Reads the table: `{ "cities": { "<city>": <an Open-Meteo-shaped forecast
 * body, optionally with a "marine" key holding a marine-shaped body> } }`.
 * Each body goes through the same tolerant parsers as the live one, so a
 * fixture day is exactly what a real response would give.
 */
export function parseMockWeatherTable(raw: unknown): MockWeatherTable {
  const cities = new Map<string, readonly MockWeatherDay[]>();
  const list = isRecord(raw) ? raw['cities'] : undefined;
  if (isRecord(list)) {
    for (const [city, body] of Object.entries(list)) {
      const sea = parseOpenMeteoMarine(isRecord(body) ? body['marine'] : undefined);
      const days = parseOpenMeteoForecast(body).days.map(({ date, ...rest }) => ({
        ...rest,
        ...sea.get(date),
      }));
      if (days.length > 0) cities.set(city.trim().toLowerCase(), days);
    }
  }
  return { cities };
}

export function loadMockWeatherTable(name = 'mock-forecasts'): MockWeatherTable {
  return parseMockWeatherTable(loadFixture('weather', name));
}

export function createMockWeather(options: MockWeatherOptions): WeatherAdapter {
  const table = options.table ?? loadMockWeatherTable();
  return {
    info: { provider: 'mock-weather', mode: 'mock' },
    sourceLabel: 'a made-up demo forecast',
    getDailyForecast(place, days) {
      options.onRequest?.(place.city);
      const list = table.cities.get(place.city.trim().toLowerCase());
      if (list === undefined || list.length === 0)
        return Promise.resolve({ ok: true, value: { days: [] } });
      const today = localDate(options.clock.now(), place.timeZone ?? 'UTC');
      const n = Math.min(16, Math.max(1, Math.floor(days)));
      const out: DayWeather[] = [];
      for (let i = 0; i < n; i += 1) {
        const { waveHeightMaxM, swellWaveHeightMaxM, seaTempC, ...land } = list[i % list.length]!;
        const sea = { waveHeightMaxM, swellWaveHeightMaxM, seaTempC };
        out.push({
          date: addDays(today, i),
          ...land,
          // As live: sea values only when the caller asked for the sea.
          ...(place.sea === true
            ? Object.fromEntries(Object.entries(sea).filter(([, v]) => v !== undefined))
            : {}),
        });
      }
      return Promise.resolve({ ok: true, value: { days: out } });
    },
  };
}
