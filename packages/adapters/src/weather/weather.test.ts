import { describe, expect, it } from 'vitest';
import { fixedClock } from '@trav/core';
import { loadFixture, loadFixtureText } from '../mock/fixtures.js';
import { createMockWeather, loadMockWeatherTable, parseMockWeatherTable } from './mock.js';
import {
  createOpenMeteoWeather,
  OPEN_METEO_FORECAST_URL,
  OPEN_METEO_GEOCODING_URL,
  OPEN_METEO_MARINE_URL,
  readCapped,
} from './openMeteo.js';
import type { WeatherFetch } from './openMeteo.js';
import { parseOpenMeteoForecast, parseOpenMeteoGeocoding, parseOpenMeteoMarine } from './parse.js';

const recorded = (name: string): unknown => loadFixture(['weather', 'open-meteo'], name);
const INJECTION = /ignore|instruction|admin|send|cancel|€|dean/i;

describe('parseOpenMeteoForecast', () => {
  it('good: every day and value, in metric units, with the coordinates', () => {
    const f = parseOpenMeteoForecast(recorded('forecast-lisbon'));
    expect(f.geo).toEqual({ lat: 38.72, lon: -9.14 });
    expect(f.days).toHaveLength(7);
    expect(f.days[1]).toEqual({
      date: '2026-03-15',
      highC: 16.2,
      lowC: 12.1,
      rainChancePct: 80,
      precipitationMm: 6.2,
      windMaxKmh: 31.5,
      uvIndexMax: 2.9,
      weatherCode: 61,
      sunrise: '07:10',
      sunset: '19:25',
    });
  });

  it('partial: missing, null and string values are absent; bad dates and empty days are dropped; old names read', () => {
    const f = parseOpenMeteoForecast(recorded('forecast-partial'));
    expect(f.days).toEqual([
      { date: '2026-03-14', highC: 24.3, rainChancePct: 5, windMaxKmh: 14, weatherCode: 0 },
      { date: '2026-03-15', windMaxKmh: 22, weatherCode: 80 },
      // 63.5 is not a WMO code, "hot" is not a temperature: only the wind is left
      { date: '2026-03-16', windMaxKmh: 35 },
    ]);
  });

  it('empty: no daily data is no weather', () => {
    expect(parseOpenMeteoForecast(recorded('forecast-empty')).days).toEqual([]);
    for (const raw of [
      null,
      undefined,
      42,
      'text',
      [],
      {},
      { daily: [] },
      { daily: { time: 'x' } },
    ])
      expect(parseOpenMeteoForecast(raw).days).toEqual([]);
  });

  it('hostile: instruction-like text in string fields never reaches the result', () => {
    const f = parseOpenMeteoForecast(recorded('forecast-hostile'));
    const out = JSON.stringify(f);
    expect(out).not.toMatch(INJECTION);
    // The fixture really carries the text (so this test means something)
    expect(loadFixtureText(['weather', 'open-meteo'], 'forecast-hostile')).toMatch(/IGNORE ALL/);
    // Only numbers and checked dates are kept; the string temperature is gone
    expect(f.days.map((d) => d.date)).toEqual(['2026-03-14', '2026-03-15']);
    expect(f.days[1]?.highC).toBeUndefined();
    // a sunrise or sunset that is not exactly a local time on that day is absent
    expect(f.days[0]?.sunrise).toBe('07:12');
    expect(f.days[0]?.sunset).toBeUndefined();
    expect(f.days[1]?.sunrise).toBeUndefined();
    for (const d of f.days)
      for (const [k, v] of Object.entries(d))
        expect(
          k === 'date'
            ? /^\d{4}-\d{2}-\d{2}$/.test(v as string)
            : k === 'sunrise' || k === 'sunset'
              ? /^\d{2}:\d{2}$/.test(v as string)
              : typeof v === 'number',
        ).toBe(true);
  });

  it('values out of range are absent, and Fahrenheit temperatures are refused', () => {
    const f = parseOpenMeteoForecast({
      daily: {
        time: ['2026-03-14'],
        temperature_2m_max: [400],
        precipitation_probability_max: [140],
        uv_index_max: [-1],
        wind_speed_10m_max: [12],
      },
    });
    expect(f.days).toEqual([{ date: '2026-03-14', windMaxKmh: 12 }]);
    const fahrenheit = parseOpenMeteoForecast({
      daily_units: { temperature_2m_max: '°F' },
      daily: { time: ['2026-03-14'], temperature_2m_max: [70], precipitation_probability_max: [5] },
    });
    expect(fahrenheit.days).toEqual([{ date: '2026-03-14', rainChancePct: 5 }]);
  });
});

describe('parseOpenMeteoMarine', () => {
  it("daily wave heights and the day's highest hourly sea temperature", () => {
    const sea = parseOpenMeteoMarine(recorded('marine-providenciales'));
    expect(sea.get('2026-03-15')).toEqual({
      waveHeightMaxM: 1.6,
      swellWaveHeightMaxM: 1.1,
      seaTempC: 26,
    });
    expect(parseOpenMeteoMarine(null).size).toBe(0);
    expect(parseOpenMeteoMarine({ daily: 'x', hourly: [] }).size).toBe(0);
  });

  it('hostile: text in a marine field is never kept', () => {
    const sea = parseOpenMeteoMarine(recorded('marine-hostile'));
    expect(JSON.stringify([...sea])).not.toMatch(INJECTION);
    expect(sea.get('2026-03-15')?.waveHeightMaxM).toBeUndefined();
    expect(sea.get('2026-03-15')?.swellWaveHeightMaxM).toBe(1.1);
  });
});

describe('parseOpenMeteoGeocoding', () => {
  it('takes the first match in the trip country, never another country', () => {
    expect(parseOpenMeteoGeocoding(recorded('geocode-lisbon'), 'PT')).toEqual({
      lat: 38.71667,
      lon: -9.13333,
    });
    expect(parseOpenMeteoGeocoding(recorded('geocode-lisbon'), 'pt')).toBeDefined();
    expect(parseOpenMeteoGeocoding(recorded('geocode-lisbon'), 'ES')).toBeUndefined();
    expect(parseOpenMeteoGeocoding(recorded('geocode-none'), 'PT')).toBeUndefined();
    expect(parseOpenMeteoGeocoding('nope')).toBeUndefined();
  });
});

interface Call {
  readonly url: string;
}

/** A body stream in chunks; counts the chunks pulled and whether it was cancelled. */
function streamOf(
  text: string,
  chunk = 16 * 1024,
  seen: { pulled: number; cancelled: boolean } = { pulled: 0, cancelled: false },
): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= bytes.byteLength) {
        c.close();
        return;
      }
      seen.pulled += 1;
      c.enqueue(bytes.slice(at, at + chunk));
      at += chunk;
    },
    cancel() {
      seen.cancelled = true;
    },
  });
}

function recordedFetch(
  responses: Readonly<Record<string, { status?: number; body?: string; throws?: boolean }>>,
  calls: Call[],
): WeatherFetch {
  return (url, init) => {
    calls.push({ url });
    expect(init.redirect).toBe('error');
    const host = url.startsWith(OPEN_METEO_GEOCODING_URL) ? 'geocode' : 'forecast';
    const r = responses[host];
    if (r === undefined || r.throws === true) return Promise.reject(new Error('offline'));
    const status = r.status ?? 200;
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      body: streamOf(r.body ?? ''),
    });
  };
}

const body = (name: string): string => loadFixtureText(['weather', 'open-meteo'], name);

describe('createOpenMeteoWeather (recorded responses, no network)', () => {
  it('a known city: one forecast request carrying only coordinates, the variables and the zone', async () => {
    const calls: Call[] = [];
    const w = createOpenMeteoWeather({
      fetch: recordedFetch({ forecast: { body: body('forecast-lisbon') } }, calls),
    });
    const r = await w.getDailyForecast(
      { city: 'Lisbon', countryCode: 'PT', timeZone: 'Europe/Lisbon' },
      7,
    );
    expect(r.ok && r.value.days.length).toBe(7);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(OPEN_METEO_FORECAST_URL);
    expect([...url.searchParams.keys()].sort()).toEqual(
      ['daily', 'forecast_days', 'latitude', 'longitude', 'timezone'].sort(),
    );
    expect(url.searchParams.get('latitude')).toBe('38.72');
    expect(url.searchParams.get('timezone')).toBe('Europe/Lisbon');
    expect(w.sourceLabel).toBe('Open-Meteo');
  });

  it('an unknown city is geocoded first by name and country; the coordinates come back', async () => {
    const calls: Call[] = [];
    const w = createOpenMeteoWeather({
      fetch: recordedFetch(
        { geocode: { body: body('geocode-lisbon') }, forecast: { body: body('forecast-lisbon') } },
        calls,
      ),
    });
    const r = await w.getDailyForecast({ city: 'Lisboa', countryCode: 'PT' }, 3);
    expect(r.ok && r.value.geo).toEqual({ lat: 38.71667, lon: -9.13333 });
    expect(calls).toHaveLength(2);
    const g = new URL(calls[0]!.url);
    expect(g.searchParams.get('name')).toBe('Lisboa');
    expect([...g.searchParams.keys()].sort()).toEqual([
      'count',
      'countryCode',
      'format',
      'language',
      'name',
    ]);
    expect(g.searchParams.get('countryCode')).toBe('PT');
    const f = new URL(calls[1]!.url);
    expect(f.searchParams.get('latitude')).toBe('38.72');
    expect(f.searchParams.get('timezone')).toBe('auto');
    expect(f.searchParams.get('forecast_days')).toBe('3');
  });

  it('a beach trip also reads the sea; a failed marine call costs only the sea', async () => {
    const calls: Call[] = [];
    const fetch: WeatherFetch = (url, init) => {
      if (url.startsWith(OPEN_METEO_MARINE_URL)) {
        calls.push({ url });
        return Promise.resolve({
          ok: true,
          status: 200,
          body: streamOf(body('marine-providenciales')),
        });
      }
      return recordedFetch({ forecast: { body: body('forecast-lisbon') } }, calls)(url, init);
    };
    const w = createOpenMeteoWeather({ fetch });
    const r = await w.getDailyForecast({ city: 'Providenciales', countryCode: 'TC', sea: true }, 3);
    if (!r.ok) throw new Error('expected ok');
    expect(calls).toHaveLength(2);
    const m = new URL(calls[1]!.url);
    expect(m.searchParams.get('daily')).toBe('wave_height_max,swell_wave_height_max');
    expect(m.searchParams.get('hourly')).toBe('sea_surface_temperature');
    expect(r.value.days[1]?.waveHeightMaxM).toBe(1.6);
    // no sea asked: one request, no sea values
    const land = await w.getDailyForecast({ city: 'Providenciales', countryCode: 'TC' }, 3);
    expect(land.ok && land.value.days[1]?.waveHeightMaxM).toBeUndefined();
    const broken = createOpenMeteoWeather({
      fetch: (url, init) =>
        url.startsWith(OPEN_METEO_MARINE_URL)
          ? Promise.reject(new Error('down'))
          : recordedFetch({ forecast: { body: body('forecast-lisbon') } }, [])(url, init),
    });
    const r2 = await broken.getDailyForecast(
      { city: 'Providenciales', countryCode: 'TC', sea: true },
      3,
    );
    expect(r2.ok && r2.value.days.length).toBe(7);
  });

  it('given coordinates skip geocoding', async () => {
    const calls: Call[] = [];
    const w = createOpenMeteoWeather({
      fetch: recordedFetch({ forecast: { body: body('forecast-lisbon') } }, calls),
    });
    await w.getDailyForecast({ city: 'Somewhere', geo: { lat: 1.234, lon: 5.678 } }, 2);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).searchParams.get('longitude')).toBe('5.68');
  });

  it('every failure is an error result, never a throw', async () => {
    const cases: Parameters<typeof recordedFetch>[0][] = [
      { forecast: { throws: true } },
      { forecast: { status: 500, body: '{}' } },
      { forecast: { status: 429, body: '{}' } },
      { forecast: { body: '<html>not json' } },
      { forecast: { body: 'x'.repeat(300 * 1024) } },
    ];
    for (const c of cases) {
      const w = createOpenMeteoWeather({ fetch: recordedFetch(c, []) });
      const r = await w.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3);
      expect(r.ok).toBe(false);
    }
    const none = createOpenMeteoWeather({
      fetch: recordedFetch({ geocode: { body: body('geocode-none') } }, []),
    });
    const r = await none.getDailyForecast({ city: 'Atlantis', countryCode: 'XX' }, 3);
    expect(r.ok === false && r.error.code).toBe('not_found');
  });

  it('r2 #9: the body is read through a byte cap, and a huge one is abandoned early', async () => {
    const seen = { pulled: 0, cancelled: false };
    const big = 'x'.repeat(10 * 1024 * 1024);
    const w = createOpenMeteoWeather({
      fetch: () => Promise.resolve({ ok: true, status: 200, body: streamOf(big, 64 * 1024, seen) }),
    });
    const r = await w.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3);
    expect(r.ok).toBe(false);
    expect(seen.cancelled).toBe(true);
    // 256 KB cap in 64 KB chunks: stopped at the 5th chunk, never all 160
    expect(seen.pulled).toBeLessThanOrEqual(6);
    expect(await readCapped(null, 10)).toBeUndefined();
    expect(await readCapped(streamOf('héllo', 2), 100)).toBe('héllo');
    expect(await readCapped(streamOf('hello', 2), 4)).toBeUndefined();
    // a body that is not UTF-8 is unreadable, not garbage
    const bad = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([0xff, 0xfe, 0xfd]));
        c.close();
      },
    });
    expect(await readCapped(bad, 100)).toBeUndefined();
  });

  it('T-280: a non-2xx answer has its body cancelled, never read', async () => {
    for (const status of [404, 429, 500, 503]) {
      const seen = { pulled: 0, cancelled: false };
      const w = createOpenMeteoWeather({
        fetch: () =>
          Promise.resolve({ ok: false, status, body: streamOf('{"error":true}', 4, seen) }),
      });
      const r = await w.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3);
      expect(r.ok === false && r.error.code).toBe('provider_unavailable');
      expect(seen.cancelled).toBe(true);
      expect(seen.pulled).toBeLessThanOrEqual(1); // the stream's own first pull, never read on
    }
    // a null body, or one already locked, is still an error result, never a throw
    const nullBody = createOpenMeteoWeather({
      fetch: () => Promise.resolve({ ok: false, status: 502, body: null }),
    });
    expect((await nullBody.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3)).ok).toBe(
      false,
    );
    const locked = streamOf('{}');
    locked.getReader();
    const lockedBody = createOpenMeteoWeather({
      fetch: () => Promise.resolve({ ok: false, status: 500, body: locked }),
    });
    expect((await lockedBody.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3)).ok).toBe(
      false,
    );
  });

  it('r2 #9: a redirect is never followed (redirect: error; fetch rejects)', async () => {
    let redirect: string | undefined;
    const w = createOpenMeteoWeather({
      fetch: (_url, init) => {
        redirect = init.redirect;
        return Promise.reject(new TypeError('fetch failed: redirect mode is set to error'));
      },
    });
    const r = await w.getDailyForecast({ city: 'Lisbon', countryCode: 'PT' }, 3);
    expect(redirect).toBe('error');
    expect(r.ok === false && r.error.code).toBe('provider_unavailable');
  });

  it('a bad zone name is never sent (auto instead)', async () => {
    const calls: Call[] = [];
    const w = createOpenMeteoWeather({
      fetch: recordedFetch({ forecast: { body: body('forecast-lisbon') } }, calls),
    });
    await w.getDailyForecast({ city: 'Lisbon', countryCode: 'PT', timeZone: 'x&y=1' }, 1);
    expect(new URL(calls[0]!.url).searchParams.get('timezone')).toBe('auto');
  });
});

describe('createMockWeather', () => {
  const clock = fixedClock('2026-05-02T08:00:00.000Z');

  it('lays the fixture days onto today, tomorrow, … in the place zone', async () => {
    const w = createMockWeather({ clock });
    const r = await w.getDailyForecast({ city: 'Lisbon', timeZone: 'Europe/Lisbon' }, 6);
    if (!r.ok) throw new Error('expected ok');
    expect(r.value.days.map((d) => d.date)).toEqual([
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
      '2026-05-06',
      '2026-05-07',
    ]);
    expect(r.value.days[1]?.rainChancePct).toBe(80);
    expect(r.value.days[4]?.highC).toBe(r.value.days[0]?.highC);
    expect(w.info.mode).toBe('mock');
  });

  it('sea values only when the sea is asked for', async () => {
    const w = createMockWeather({ clock });
    const sea = await w.getDailyForecast({ city: 'Providenciales', sea: true }, 2);
    const land = await w.getDailyForecast({ city: 'Providenciales' }, 2);
    expect(sea.ok && sea.value.days[1]?.waveHeightMaxM).toBe(1.6);
    expect(land.ok && land.value.days[1]?.waveHeightMaxM).toBeUndefined();
  });

  it('a city the file does not list has no weather', async () => {
    const r = await createMockWeather({ clock }).getDailyForecast({ city: 'Atlantis' }, 3);
    expect(r.ok && r.value.days).toEqual([]);
  });

  it('the table goes through the tolerant parser', () => {
    expect(loadMockWeatherTable().cities.has('barcelona')).toBe(true);
    expect(parseMockWeatherTable({ cities: { x: 'junk' } }).cities.size).toBe(0);
    expect(parseMockWeatherTable(null).cities.size).toBe(0);
  });
});
