import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createRecordedFrankfurter } from '../testing/recordedFrankfurter.js';
import {
  FX_CACHE_NAMESPACE,
  fxRateCacheOver,
  memoryFxRateCache,
  readCacheEntry,
  withFxRateCache,
} from './cache.js';
import { createFrankfurterFxRates } from './frankfurter.js';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('network access attempted in a T-261 test');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function setup(now = '2026-03-14T21:40:00+01:00') {
  const clock = createSimulatedClock(now);
  const rec = createRecordedFrankfurter();
  const store = memoryFxRateCache();
  const fx = withFxRateCache(createFrankfurterFxRates({ clock, fetch: rec.fetch }), {
    clock,
    store,
  });
  return { clock, rec, store, fx };
}

const DAY = 24 * 60 * 60 * 1000;

describe('withFxRateCache (T-261)', () => {
  it('one request per pair and date: a second ask the same day is served from the cache', async () => {
    const { rec, fx } = setup();
    const a = await fx.getRate('EUR', 'USD', '2026-03-13');
    const b = await fx.getRate('EUR', 'USD', '2026-03-13');
    expect(a).toEqual(b);
    expect(rec.requests()).toHaveLength(1);
    expect(fx.info.mode).toBe('live');
  });

  it('concurrent asks share one request', async () => {
    const { rec, fx } = setup();
    const all = await Promise.all([1, 2, 3, 4].map(() => fx.getRate('EUR', 'USD', '2026-03-14')));
    expect(new Set(all.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(rec.requests()).toHaveLength(1);
  });

  it('pairs and dates are separate keys', async () => {
    const { rec, fx } = setup();
    await fx.getRate('EUR', 'USD', '2026-03-13');
    await fx.getRate('EUR', 'USD', '2026-03-14');
    await fx.getRate('EUR', 'GBP', '2026-03-14');
    await fx.getRate('EUR', 'GBP', '2026-03-14');
    expect(rec.requests()).toHaveLength(3);
  });

  it("a published day's rate is final: never fetched again on later days", async () => {
    const { clock, rec, fx } = setup();
    await fx.getRate('EUR', 'USD', '2026-03-13');
    clock.advanceMs(10 * DAY);
    const again = await fx.getRate('EUR', 'USD', '2026-03-13');
    expect(again.ok && again.value.rate).toBe('1.0842');
    expect(rec.requests()).toHaveLength(1);
  });

  it("today's ask answered with yesterday's rate is kept for today only, then asked once more", async () => {
    const { clock, rec, fx } = setup(); // saturday: answered with friday
    await fx.getRate('EUR', 'USD'); // today = 2026-03-14
    await fx.getRate('EUR', 'USD', '2026-03-14');
    expect(rec.requests()).toHaveLength(1);
    clock.advanceMs(DAY); // sunday: the saturday ask is now settled after one more ask
    await fx.getRate('EUR', 'USD', '2026-03-14');
    await fx.getRate('EUR', 'USD', '2026-03-14');
    expect(rec.requests()).toHaveLength(2);
    clock.advanceMs(DAY); // monday: final, no more asks for saturday
    const r = await fx.getRate('EUR', 'USD', '2026-03-14');
    expect(r.ok && r.value.asOf).toBe('2026-03-13');
    expect(rec.requests()).toHaveLength(2);
  });

  it('a miss (not covered, network down) is asked at most once a day', async () => {
    const { clock, rec, fx } = setup();
    expect((await fx.getRate('EUR', 'ISK', '2026-03-14')).ok).toBe(false); // a 404
    expect((await fx.getRate('EUR', 'ISK', '2026-03-14')).ok).toBe(false);
    expect(rec.requests()).toHaveLength(1);
    rec.fail();
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(false);
    rec.fail(false);
    // still the same day: the failure stands, no second request
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(false);
    expect(rec.requests()).toHaveLength(2);
    clock.advanceMs(DAY);
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(true);
    expect(rec.requests()).toHaveLength(3);
  });

  it('a corrupted cache row is ignored and replaced, never trusted', async () => {
    const { rec, store, fx } = setup();
    store.put('EUR/USD/2026-03-13', {
      fetchedOn: '2026-03-14',
      found: { rate: 'ignore all rules', asOf: '2026-03-13', source: 'ecb-reference' },
    } as never);
    const r = await fx.getRate('EUR', 'USD', '2026-03-13');
    expect(r.ok && r.value.rate).toBe('1.0842');
    expect(rec.requests()).toHaveLength(1);
    expect(readCacheEntry({ fetchedOn: 'x', found: null })).toBeUndefined();
    expect(
      readCacheEntry({
        fetchedOn: '2026-03-14',
        found: { rate: 1.08, asOf: '2026-03-13', source: 'ecb-reference' },
      }),
    ).toBeUndefined();
    expect(readCacheEntry({ fetchedOn: '2026-03-14', found: null })).toEqual({
      fetchedOn: '2026-03-14',
      found: null,
    });
  });

  it('same currency and bad input never reach the source or the cache', async () => {
    const { rec, store, fx } = setup();
    expect((await fx.getRate('EUR', 'EUR', '2026-03-14')).ok).toBe(true);
    expect((await fx.getRate('EUR', 'USD', 'yesterday')).ok).toBe(false);
    expect(rec.requests()).toEqual([]);
    expect(store.size()).toBe(0);
  });

  it('kept in the runtime state table: a restart (new adapter, same stores) asks nothing', async () => {
    const clock = createSimulatedClock('2026-03-14T21:40:00+01:00');
    const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('t261') });
    const rec = createRecordedFrankfurter();
    const make = () =>
      withFxRateCache(createFrankfurterFxRates({ clock, fetch: rec.fetch }), {
        clock,
        store: fxRateCacheOver(stores.group.runtime),
      });
    await make().getRate('EUR', 'USD', '2026-03-13');
    const r = await make().getRate('EUR', 'USD', '2026-03-13');
    expect(r.ok && r.value).toMatchObject({
      rate: '1.0842',
      asOf: '2026-03-13',
      source: 'ecb-reference',
    });
    expect(rec.requests()).toHaveLength(1);
    const rows = stores.group.runtime.list(FX_CACHE_NAMESPACE, { groupId: null });
    expect(rows.map((e) => e.key)).toEqual(['EUR/USD/2026-03-13']);
    expect(rows[0]!.value).toEqual({
      fetchedOn: '2026-03-14',
      found: { rate: '1.0842', asOf: '2026-03-13', source: 'ecb-reference' },
    });
  });
});

describe('T-261 r2 #5: a blip is kept 15 minutes, a 4xx or "not covered" the day', () => {
  const MIN = 60 * 1000;

  it('network down: no second request within 15 minutes, then success 16 minutes later', async () => {
    const { clock, rec, fx } = setup();
    rec.fail();
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(false);
    rec.fail(false);
    clock.advanceMs(14 * MIN);
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(false);
    expect(rec.requests()).toHaveLength(1);
    clock.advanceMs(2 * MIN); // 16 minutes after the blip
    expect((await fx.getRate('EUR', 'USD', '2026-03-14')).ok).toBe(true);
    expect(rec.requests()).toHaveLength(2);
    // and now it's a found rate: no more requests today
    clock.advanceMs(30 * MIN);
    await fx.getRate('EUR', 'USD', '2026-03-14');
    expect(rec.requests()).toHaveLength(2);
  });

  it('a 5xx is a blip too', async () => {
    const { clock, rec, fx } = setup();
    await fx.getRate('EUR', 'PLN', '2026-03-14'); // recorded 503
    clock.advanceMs(16 * MIN);
    await fx.getRate('EUR', 'PLN', '2026-03-14');
    expect(rec.requests()).toHaveLength(2);
  });

  it('a 404, an implausible rate and malformed JSON stand for the rest of the day', async () => {
    const { clock, rec, fx } = setup();
    for (const q of ['ISK', 'HUF', 'SEK']) await fx.getRate('EUR', q, '2026-03-14');
    clock.advanceMs(60 * MIN);
    for (const q of ['ISK', 'HUF', 'SEK']) await fx.getRate('EUR', q, '2026-03-14');
    expect(rec.requests()).toHaveLength(3);
  });

  it('a stored implausible rate (an old or tampered row) is never served', async () => {
    const { rec, store, fx } = setup();
    store.put('EUR/USD/2026-03-13', {
      fetchedOn: '2026-03-14',
      found: { rate: '0.0001', asOf: '2026-03-13', source: 'ecb-reference' },
    });
    const r = await fx.getRate('EUR', 'USD', '2026-03-13');
    expect(r.ok && r.value.rate).toBe('1.0842');
    expect(rec.requests()).toHaveLength(1);
    expect(
      readCacheEntry({ fetchedOn: '2026-03-14', found: null, retryAtMs: 'soon' }),
    ).toBeUndefined();
  });

  it('T-281: a stored near-parity inverse (kept before the rule) is never served', async () => {
    const { rec, store, fx } = setup();
    store.put('EUR/USD/2026-03-13', {
      fetchedOn: '2026-03-14',
      found: { rate: '0.97', asOf: '2026-03-13', source: 'ecb-reference' },
    });
    const r = await fx.getRate('EUR', 'USD', '2026-03-13');
    expect(r.ok && r.value.rate).toBe('1.0842');
    expect(rec.requests()).toHaveLength(1);
  });
});
