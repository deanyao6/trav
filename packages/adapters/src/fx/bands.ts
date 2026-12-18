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
 * silently inverted). Near parity (EUR/USD around 1.0–1.06, EUR/CHF) a rate
 * and its inverse are both plausible and the two cannot be told apart by any
 * static band; the answer's own base and quote labels must match (checked in
 * the parser), and the error is then small (|r − 1/r| at most about 13% inside the
 * USD band's overlap).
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
  if (inside(r)) return 'ok';
  return inside(1 / r) ? 'inverted' : 'implausible';
}

/** Both currencies are in the table (worth asking the service about). */
export function isCovered(base: CurrencyCode, quote: CurrencyCode): boolean {
  return plausibleBand(base, quote) !== undefined;
}
