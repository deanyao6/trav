/**
 * T-261 r2 #1: settle-up pay links in a euro trip convert to dollars (Venmo)
 * at the live rate only when it is plausible; a well-formed but wrong rate
 * leaves the link without an amount (the DM says to type it), never a link
 * prefilled with a made-up number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrankfurterFxRates } from '@trav/adapters';
import { createRecordedFrankfurter } from '@trav/adapters/testing';
import { createDeterministicIdGenerator, createSimulatedClock, money } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { payDetailsFor } from './payDetails.js';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('network access attempted in a T-261 test');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = '2026-03-14T21:40:00+01:00';
const PATH = '/v2/rate/eur/usd?date=2026-03-14&providers=ECB';

async function detailsWith(rate: string | number) {
  const clock = createSimulatedClock(NOW);
  const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('t261p') });
  for (const [id, handle] of [
    ['mem_a', 'alex-pays'],
    ['mem_b', 'bea-gets'],
  ] as const) {
    stores.private.putPaymentProfile(id, {
      memberId: id,
      apps: ['venmo'],
      favourite: 'venmo',
      handles: { venmo: handle },
      updatedAt: clock.now(),
    });
  }
  const rec = createRecordedFrankfurter([
    {
      path: PATH,
      status: 200,
      body: JSON.stringify({
        date: '2026-03-13',
        base: 'EUR',
        quote: 'USD',
        rate,
        provider: 'ECB',
      }),
    },
  ]);
  const fx = createFrankfurterFxRates({ clock, fetch: rec.fetch });
  const [d] = await payDetailsFor({
    stores,
    trip: { name: 'lisbon', currency: 'EUR', timeZone: 'Europe/Lisbon' },
    transfers: [{ from: 'mem_a', to: 'mem_b', amount: money(2070, 'EUR') }],
    now: NOW,
    fx,
  });
  return d!;
}

describe('T-261 r2 #1: pay links never carry an implausible conversion', () => {
  it('a plausible rate prefills the dollar amount', async () => {
    const d = await detailsWith(1.0842);
    expect(d.send).toEqual(money(2244, 'USD'));
    expect(d.link).toContain('22.44');
  });

  it.each([['0.0001'], [10000], ['0.000000000001'], [999999999999], [0.92234]])(
    'rate %s: no amount, the link opens with the payee only',
    async (rate) => {
      const d = await detailsWith(rate);
      expect(d.send).toBeUndefined();
      expect(d.link).toBeDefined();
      expect(d.link).not.toMatch(/amount=/);
    },
  );
});
