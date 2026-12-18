/**
 * T-261: the rate line under a "logged:" line for an expense converted at a
 * live reference rate (`TRAV_FX=live`, D-0xx (T-261)). VOICE §3.4 already
 * shows what was paid and the trip amount ("$40 museum (≈€36.89)"); this line
 * says which rate made that number, for which day, that it is a reference
 * rate and never what anyone's bank charged, and how to fix it:
 *
 *   converted at the ECB reference rate for fri mar 13 (€1 = 1.0842 in dollars). your bank's may differ
 *   (family pot: …, tell me the euro amount and i'll fix it)
 *
 * - "ECB" only when the service's answer named the ECB as its provider
 *   (`ecb-reference`); otherwise "the reference rate" (r2 #3).
 * - The rate is the stored one, unrounded. "1.0842 dollars" is not allowed
 *   by the voice lint (raw_money: a number followed by a currency word must
 *   be a `formatMoney` amount), so it is "€1 = 1.0842 in dollars", with the
 *   paid currency's word, or its code for one with no word (r2 #7).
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

/** The paid currency, plural, as "1.0842 in dollars" reads. */
const PAID_WORDS: Readonly<Record<string, string>> = {
  USD: 'dollars',
  GBP: 'pounds',
  JPY: 'yen',
  EUR: 'euros',
  CHF: 'Swiss francs',
  CAD: 'Canadian dollars',
  AUD: 'Australian dollars',
  NZD: 'New Zealand dollars',
  MXN: 'pesos',
  SEK: 'Swedish kronor',
  NOK: 'Norwegian kroner',
  DKK: 'Danish kroner',
  CZK: 'koruna',
  PLN: 'złoty',
  HUF: 'forint',
  INR: 'rupees',
  KRW: 'won',
  THB: 'baht',
};

/** The trip currency, singular, as "the euro amount" reads. */
const TRIP_WORDS: Readonly<Record<string, string>> = {
  EUR: 'euro',
  USD: 'dollar',
  GBP: 'pound',
  JPY: 'yen',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,12}(?:\.\d{1,12})?$/;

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
  let one: string;
  try {
    day = formatDate(`${o.rateDate}T12:00:00Z`, 'UTC');
    one = formatMoney(
      money(10 ** currencyExponent(expense.amount.currency), expense.amount.currency),
    );
  } catch {
    return undefined;
  }
  const which = o.source === ECB_REFERENCE_SOURCE ? 'the ECB reference rate' : 'the reference rate';
  const paid = PAID_WORDS[o.amount.currency] ?? o.amount.currency;
  const head = `converted at ${which} for ${day} (${one} = ${o.rate} in ${paid}). your bank's may differ`;
  // T-261 r3: a friends trip's next line already says "reply "undo" or tell me
  // what to change", so the fix prompt is the family pot's alone.
  return options.familyPot === true
    ? `${head}, tell me ${tripAmountWords(expense.amount.currency)} and i'll fix it`
    : head;
}
