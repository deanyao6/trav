/**
 * T-260: `TRAV_WEATHER` on the server (mirrors `TRAV_FX`, T-235) and the
 * doctor's line. No network: nothing here builds the live adapter's fetch.
 */
import { describe, expect, it } from 'vitest';
import { liveSourcesCheck } from './doctor.js';
import {
  parseWeatherEnv,
  resolveServerSources,
  WEATHER_FIXTURE_ON_LIVE_REFUSED,
} from './sources.js';

describe('TRAV_WEATHER', () => {
  it('a live line: none by default, live when asked, fixture refused', () => {
    expect(resolveServerSources({}, { live: true }).weather).toBe('none');
    expect(resolveServerSources({ TRAV_WEATHER: 'live' }, { live: true }).weather).toBe('live');
    expect(resolveServerSources({ TRAV_WEATHER: ' NONE ' }, { live: true }).weather).toBe('none');
    expect(() => resolveServerSources({ TRAV_WEATHER: 'fixture' }, { live: true })).toThrow(
      WEATHER_FIXTURE_ON_LIVE_REFUSED,
    );
  });

  it('off a live line: fixture by default; none and live by name', () => {
    expect(resolveServerSources({}, { live: false }).weather).toBe('fixture');
    expect(resolveServerSources({ TRAV_WEATHER: 'none' }, { live: false }).weather).toBe('none');
    expect(resolveServerSources({ TRAV_WEATHER: 'live' }, { live: false }).weather).toBe('live');
  });

  it('TRAV_OFFLINE=1 means no network call: live becomes none', () => {
    expect(
      resolveServerSources({ TRAV_WEATHER: 'live', TRAV_OFFLINE: '1' }, { live: true }).weather,
    ).toBe('none');
    expect(
      resolveServerSources({ TRAV_WEATHER: 'live', TRAV_OFFLINE: 'true' }, { live: false }).weather,
    ).toBe('none');
  });

  it('anything else is refused, naming the variable, never the value', () => {
    expect(parseWeatherEnv(undefined)).toBeUndefined();
    expect(parseWeatherEnv('  ')).toBeUndefined();
    expect(() => parseWeatherEnv('on')).toThrow(/^TRAV_WEATHER must be live, fixture or none$/);
  });
});

describe('pnpm server:doctor', () => {
  it('reports the weather setting with the other live sources', () => {
    const live = liveSourcesCheck({ TRAV_WEATHER: 'live' });
    expect(live.status).toBe('pass');
    expect(live.note).toContain(
      'weather live (Open-Meteo, free tier: non-commercial use only; the city or coordinates only, one fetch per chat per day)',
    );
    const offline = liveSourcesCheck({ TRAV_WEATHER: 'live', TRAV_OFFLINE: '1' });
    expect(offline.status).toBe('warn');
    expect(offline.note).toMatch(/TRAV_WEATHER=live but off in practice: TRAV_OFFLINE is set$/u);
    expect(liveSourcesCheck({ TRAV_WEATHER: 'fixture' })).toMatchObject({
      status: 'fail',
      note: WEATHER_FIXTURE_ON_LIVE_REFUSED,
    });
    expect(liveSourcesCheck({ TRAV_WEATHER: 'sunny-please' })).toMatchObject({
      status: 'fail',
      note: 'TRAV_WEATHER must be live, fixture or none',
    });
  });
});
