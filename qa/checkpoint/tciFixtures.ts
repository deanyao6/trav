/**
 * QA checkpoint helpers: the TCI example groups file (deploy/groups.tci.example.json,
 * as shipped or with one change), a recorded-shape Open-Meteo fetch (no network), and a
 * Frankfurter-shaped FX fetch (no network). Rates and weather numbers are made up.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TCI_EXAMPLE_PATH = join(process.cwd(), 'deploy', 'groups.tci.example.json');

export function tciExample(): {
  groups: {
    groupId: string;
    chatId: string;
    familyMode?: boolean;
    allAdults?: boolean;
    members: { name: string; addresses: string[]; birthDate?: string }[];
    trip: Record<string, unknown>;
  }[];
} {
  return JSON.parse(readFileSync(TCI_EXAMPLE_PATH, 'utf8')) as never;
}

const enc = new TextEncoder();
function body(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(text));
      c.close();
    },
  });
}

/** Open-Meteo-shaped answers for whatever dates the clock says (7 sunny-ish days). */
export function fakeOpenMeteoFetch(today: () => string, calls: string[]) {
  return async (url: string): Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }> => {
    calls.push(new URL(url).host);
    const start = new Date(`${today()}T12:00:00Z`);
    const days = Array.from({ length: 7 }, (_, i) =>
      new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10),
    );
    if (url.includes('marine')) {
      return {
        ok: true,
        status: 200,
        body: body(
          JSON.stringify({
            latitude: 21.77,
            longitude: -72.27,
            daily_units: { time: 'iso8601', wave_height_max: 'm', swell_wave_height_max: 'm' },
            daily: {
              time: days,
              wave_height_max: [0.4, 1.6, 0.3, 0.9, 0.5, 0.4, 0.6],
              swell_wave_height_max: [0.2, 1.1, 0.2, 0.6, 0.3, 0.2, 0.3],
            },
            hourly_units: { time: 'iso8601', sea_surface_temperature: '°C' },
            hourly: { time: [], sea_surface_temperature: [] },
          }),
        ),
      };
    }
    return {
      ok: true,
      status: 200,
      body: body(
        JSON.stringify({
          latitude: 21.77,
          longitude: -72.27,
          timezone: 'America/Grand_Turk',
          daily_units: {
            time: 'iso8601',
            weather_code: 'wmo code',
            temperature_2m_max: '°C',
            temperature_2m_min: '°C',
            precipitation_probability_max: '%',
            precipitation_sum: 'mm',
            wind_speed_10m_max: 'km/h',
            uv_index_max: '',
            sunrise: 'iso8601',
            sunset: 'iso8601',
          },
          daily: {
            time: days,
            weather_code: [1, 80, 0, 2, 1, 3, 0],
            temperature_2m_max: [28.4, 27.8, 29.1, 28, 28.5, 27.9, 28.8],
            temperature_2m_min: [23.2, 22.9, 23.8, 23, 23.4, 22.8, 23.5],
            precipitation_probability_max: [10, 70, 5, 20, 10, 30, 5],
            precipitation_sum: [0, 4.2, 0, 0.3, 0, 0.8, 0],
            wind_speed_10m_max: [24, 33, 19, 22, 25, 28, 20],
            uv_index_max: [8.4, 6.1, 9, 8.2, 8.5, 7.9, 8.8],
            sunrise: days.map((d) => `${d}T06:55`),
            sunset: days.map((d) => `${d}T17:41`),
          },
        }),
      ),
    };
  };
}

/** Frankfurter-shaped: GET {base}/rate/{from}/{to}?date=…; made-up rates. */
export function fakeFrankfurterFetch(calls: string[]) {
  const rates: Record<string, number> = { 'eur/usd': 1.0842, 'usd/eur': 0.9223, 'gbp/usd': 1.2711, 'cad/usd': 0.7311 };
  return async (url: string) => {
    calls.push(url.replace(/^https?:\/\/[^/]+/, ''));
    const m = /\/rate\/([a-z]{3})\/([a-z]{3})\?date=(\d{4}-\d{2}-\d{2})/i.exec(url);
    const key = m === null ? '' : `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}`;
    const rate = rates[key];
    if (m === null || rate === undefined) {
      return { ok: false, status: 404, body: null, text: async () => '' };
    }
    const text = JSON.stringify({
      date: m[3],
      base: m[1]!.toUpperCase(),
      quote: m[2]!.toUpperCase(),
      rate,
      provider: 'ECB',
    });
    return { ok: true, status: 200, body: body(text), text: async () => text };
  };
}
