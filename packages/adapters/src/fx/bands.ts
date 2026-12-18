/**
 * T-261 r2: plausibility bands for live reference rates. A well-formed answer
 * can still be wrong (a typo upstream, a hostile `TRAV_FX_URL`, a pair served
 * the wrong way round), and a rate goes straight onto the tab, so every live
 * rate must fall inside a broad static band before it is used. Outside it is
 * "no rate": Trav asks for the amount in the trip currency (the T-235 ask).
 *
 * The table: units of each currency per 1 EUR, low and high, for the
 * currencies the ECB publishes. Bands are wide enough for years of normal
 * movement and narrow enough to refuse a rate off by an order of magnitude
 * and, for most currencies, the inverse of the true rate. A band that turns
 * out too narrow fails safe (Trav asks); widen it here.
 *
 * Cross pairs come from the table: A→B lies in [lo(B)/hi(A), hi(B)/lo(A)].
 * A currency not in the table is never converted.
 *
 * Direction: when a rate is outside the band but its inverse is inside, the
 * service answered the pair the wrong way round. That is also no rate (never
 * silently inverted). Near parity (EUR/USD, EUR/CHF, CAD/SGD) a rate and
 * its inverse can both lie inside the band; the answer's own base and quote
 * labels must match (checked in the parser), and then:
 *
 * T-281 (the near-parity rule): when both `r` and `1/r` are inside the band,
 * `r` is used only if it lies on the same side of 1 as the band's centre
 * (the geometric mean of its ends). The centre is only as good as the two
 * table rows behind it: for most pairs it sits well clear of 1, but for some
 * it is close to the line (RON/MYR, MXN/ZAR, CAD/SGD, DKK/CNY, ILS/PLN:
 * centres between about 0.95 and 1.07), so a modest move in either currency
 * can put the real rate on the refused side; and SEK/NOK passes only
 * because the two rows are identical (centre exactly 1, so the rule cannot
 * decide and keeps the rate, inverse included). The real-rates test in
 * `frankfurter.test.ts` pins today's levels for these pairs. A rate
 * on the other side of parity is read as served the wrong way round:
 * `inverted`, no rate, and Trav asks for the amount in the trip currency. So
 * USD→EUR (band 0.69–1.06, centre 0.86) at 1.05 is refused, never booked as
 * €105 for $100. Exactly 1 is its own inverse and is kept. The cost: if a
 * pair really crosses parity (EUR/USD under 1 as in 2022, EUR/CHF over 1),
 * its live rate is refused and Trav asks until the band here is moved. That
 * fails safe, like a band that is too narrow.
 */
import type { CurrencyCode } from '@trav/core';

/** Units per 1 EUR: [low, high]. ECB reference currencies (2026), plus EUR itself. */
export const FX_BANDS_PER_EUR: Readonly<Record<string, readonly [number, number]>> = {
  EUR: [1, 1],
  USD: [0.94, 1.45],
  JPY: [110, 230],
  BGN: [1.9, 2.0],
  CZK: [20, 32],
  DKK: [7.2, 7.7],
  GBP: [0.7, 1.0],
  HUF: [300, 500],
  PLN: [3.6, 5.2],
  RON: [4.4, 6.0],
  SEK: [9, 13.5],
  CHF: [0.8, 1.15],
  ISK: [120, 190],
  NOK: [9, 13.5],
  TRY: [25, 120],
  AUD: [1.35, 2.1],
  BRL: [4.5, 8.5],
  CAD: [1.25, 1.9],
  CNY: [6.5, 9.5],
  HKD: [7.3, 11],
  IDR: [14000, 23000],
  ILS: [3.3, 5],
  INR: [75, 130],
  KRW: [1200, 1950],
  MXN: [16, 26],
  MYR: [4.2, 5.8],
  NZD: [1.5, 2.3],
  PHP: [52, 78],
  SGD: [1.25, 1.75],
  THB: [30, 44],
  ZAR: [16, 25],
};

/** The plausible band for `base`→`quote` (units of quote per 1 base), or undefined (not covered). */
export function plausibleBand(
  base: CurrencyCode,
  quote: CurrencyCode,
): readonly [number, number] | undefined {
  const b = FX_BANDS_PER_EUR[base];
  const q = FX_BANDS_PER_EUR[quote];
  if (b === undefined || q === undefined) return undefined;
  return [q[0] / b[1], q[1] / b[0]];
}

export type Plausibility = 'ok' | 'not_covered' | 'implausible' | 'inverted';

/** Whether `rate` (decimal string, units of quote per 1 base) is believable for the pair. */
export function checkPlausible(
  base: CurrencyCode,
  quote: CurrencyCode,
  rate: string,
): Plausibility {
  const band = plausibleBand(base, quote);
  if (band === undefined) return 'not_covered';
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return 'implausible';
  const inside = (x: number): boolean => x >= band[0] && x <= band[1];
  if (inside(r)) return nearParityInverted(band, r) ? 'inverted' : 'ok';
  return inside(1 / r) ? 'inverted' : 'implausible';
}

/**
 * T-281: a rate inside a band that also holds its inverse, on the other side
 * of 1 from the band's centre (the near-parity rule above). False when the
 * band can tell a rate from its inverse on its own, at exactly 1, or when
 * the centre is 1 itself.
 */
export function nearParityInverted(band: readonly [number, number], r: number): boolean {
  if (r === 1 || !(r >= band[0] && r <= band[1])) return false;
  const inv = 1 / r;
  if (!(inv >= band[0] && inv <= band[1])) return false;
  const centre = Math.sqrt(band[0] * band[1]);
  if (centre === 1) return false;
  return r > 1 !== centre > 1;
}

/** Both currencies are in the table (worth asking the service about). */
export function isCovered(base: CurrencyCode, quote: CurrencyCode): boolean {
  return plausibleBand(base, quote) !== undefined;
}
