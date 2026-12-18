import { describe, expect, it } from 'vitest';
import { ECB_REFERENCE_SOURCE, REFERENCE_SOURCE } from '@trav/adapters';
import { liveConversionRoundsToZero } from './fxZero.js';

const q = (rate: string, source = ECB_REFERENCE_SOURCE) => ({
  rate,
  rateDate: '2026-03-13',
  source,
});

describe('T-261 r2 #1: a live conversion that rounds to nothing is no rate', () => {
  it('¥1 at 220 per €1 is under half a cent: asked, not logged as €0', () => {
    expect(liveConversionRoundsToZero({ decimal: '1', currency: 'JPY' }, 'EUR', q('220'))).toBe(
      true,
    );
    expect(
      liveConversionRoundsToZero(
        { decimal: '5', currency: 'KRW' },
        'EUR',
        q('1500', REFERENCE_SOURCE),
      ),
    ).toBe(true);
  });

  it('a normal amount, the trip currency, the fixture table or no rate: not this rule', () => {
    expect(liveConversionRoundsToZero({ decimal: '40', currency: 'USD' }, 'EUR', q('1.0842'))).toBe(
      false,
    );
    expect(liveConversionRoundsToZero({ decimal: '1', currency: 'JPY' }, 'EUR', q('161.5'))).toBe(
      false,
    ); // €0.0062 rounds to €0.01
    expect(liveConversionRoundsToZero({ decimal: '1', currency: 'EUR' }, 'EUR', q('1'))).toBe(
      false,
    );
    expect(
      liveConversionRoundsToZero({ decimal: '1', currency: 'JPY' }, 'EUR', q('220', 'mock-fx')),
    ).toBe(false);
    expect(liveConversionRoundsToZero({ decimal: '1', currency: 'JPY' }, 'EUR', undefined)).toBe(
      false,
    );
    expect(liveConversionRoundsToZero(undefined, 'EUR', q('220'))).toBe(false);
  });

  it('a rate that cannot convert the amount at all counts as no rate', () => {
    expect(liveConversionRoundsToZero({ decimal: '1', currency: 'JPY' }, 'EUR', q('abc'))).toBe(
      true,
    );
  });
});
