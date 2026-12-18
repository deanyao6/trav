/**
 * T-261: the rate line under a "logged:" line for an expense converted at a
 * live reference rate (`TRAV_FX=live`, D-073). VOICE §3.4 already
 * shows what was paid and the trip amount ("$40 museum (≈€36.89)"); this line
 * says which rate made that number, for which day, that it is a reference
 * rate and never what anyone's bank charged, and how to fix it:
 *
 *   $1 = €0.92 at the ECB reference rate for fri mar 13. your bank's may differ
 *   (family pot: …, tell me the euro amount and i'll fix it)
 *
 * - "ECB" only when the service's answer named the ECB as its provider
 *   (`ecb-reference`); otherwise "the reference rate" (r2 #3).
 * - T-301: the rate reads in the direction of the expense, one unit of the
 *   paid currency in the trip currency, both as `formatMoney` amounts
 *   ("€1 = $1.08", never "$1 = 0.9223 in euros"). It is the stored rate
 *   inverted with integer maths and rounded half up to the trip currency's
 *   minor unit. Where one unit is worth under 50 minor units of the trip
 *   currency it is ten, a hundred, … units ("¥100 = $0.67", "₹100 = $1.14"),
 *   so the printed figure is within 1% of the booked rate.
 * - The fix: a correction ("actually the museum was €37", or a reply to the
 *   logged line) replaces the converted amount on both a family pot and a
 *   friends trip (T-226 r3; T-261 r2 #2). On a family pot the line ends
 *   ", tell me the euro amount and i'll fix it" (the trip currency's word, or
 *   "the amount in <CODE>"); on a friends trip it doesn't, because the next
 *   line already says "tell me what to change" (T-261 r3).
 *
 * Only for a rate the live adapter recorded: the fixture table (`mock-fx`)
 * and `TRAV_FX=none` render exactly as before.
 */
import type { Expense } from '@trav/core';
import { currencyExponent, formatDate, formatMoney, money } from '@trav/core';
import { ECB_REFERENCE_SOURCE, LIVE_FX_SOURCES } from '@trav/adapters';

/** The trip currency, singular, as "the euro amount" reads. */
const TRIP_WORDS: Readonly<Record<string, string>> = {
  EUR: 'euro',
  USD: 'dollar',
  GBP: 'pound',
  JPY: 'yen',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,12}(?:\.\d{1,12})?$/;
/**
 * Fifty minor units of the trip currency: below this the rate is shown for
 * 10, 100, … paid units, so rounding to the minor unit moves the printed
 * figure by at most 1% (0.5 / 50) from the booked rate (T-301 review).
 */
const MIN_MINOR = 50n;
/** At most 10^9 paid units on the left of the "=". */
const MAX_SCALE = 9;

/**
 * T-301: "€1 = $1.08": one unit of the paid currency (or 10, 100, … of
 * them) in the trip currency at `rate` (paid units per one trip unit, as
 * stored). Integer maths only;
 * undefined for a zero rate or an amount too small to show.
 */
export function rateEquation(rate: string, paid: string, trip: string): string | undefined {
  if (!RATE.test(rate)) return undefined;
  const [whole = '', frac = ''] = rate.split('.');
  const r = BigInt(`${whole}${frac}`);
  if (r === 0n) return undefined;
  const paidExp = currencyExponent(paid);
  const tripExp = currencyExponent(trip);
  for (let k = 0; k <= MAX_SCALE; k += 1) {
    // trip minor = 10^k paid units × 10^tripExp ÷ (r ÷ 10^frac.length), half up
    const num = 10n ** BigInt(k + tripExp + frac.length);
    const minor = (2n * num + r) / (2n * r);
    if (minor < MIN_MINOR && k < MAX_SCALE) continue;
    if (minor === 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    const left = formatMoney(money(10 ** (k + paidExp), paid));
    return `${left} = ${formatMoney(money(Number(minor), trip))}`;
  }
  return undefined;
}

/** "the euro amount", or "the amount in CZK" for a trip currency with no word. */
export function tripAmountWords(currency: string): string {
  const w = TRIP_WORDS[currency];
  return w === undefined ? `the amount in ${currency}` : `the ${w} amount`;
}

/** The rate line, or undefined when the expense was not converted at a live reference rate. */
export function referenceRateLine(
  expense: Expense,
  options: { readonly familyPot?: boolean } = {},
): string | undefined {
  const o = expense.original;
  if (o === undefined || o.source === undefined || !LIVE_FX_SOURCES.includes(o.source))
    return undefined;
  if (o.amount.currency === expense.amount.currency) return undefined;
  if (!ISO_DATE.test(o.rateDate) || !RATE.test(o.rate)) return undefined;
  let day: string;
  let equation: string | undefined;
  try {
    day = formatDate(`${o.rateDate}T12:00:00Z`, 'UTC');
    equation = rateEquation(o.rate, o.amount.currency, expense.amount.currency);
  } catch {
    return undefined;
  }
  if (equation === undefined) return undefined;
  const which = o.source === ECB_REFERENCE_SOURCE ? 'the ECB reference rate' : 'the reference rate';
  const head = `${equation} at ${which} for ${day}. your bank's may differ`;
  // T-261 r3: a friends trip's next line already says "reply "undo" or tell me
  // what to change", so the fix prompt is the family pot's alone.
  return options.familyPot === true
    ? `${head}, tell me ${tripAmountWords(expense.amount.currency)} and i'll fix it`
    : head;
}
