/**
 * T-261: the rate line under a "logged:" line for an expense converted at a
 * live ECB reference rate (`TRAV_FX=live`, D-0xx (T-261)). VOICE §3.4 already
 * shows what was paid and the trip amount ("$40 museum (≈€36.89)"); this line
 * says which rate made that number and for which day, and that it is a
 * reference rate, never what anyone's bank charged:
 *
 *   converted at the ECB reference rate for fri mar 13 (1.0842 per €1). your bank's may differ
 *
 * The rate is the stored one, unrounded, as "<rate> per <one trip unit>": the
 * voice lint (raw_money) allows no currency mark on a number that isn't a
 * `formatMoney` amount, and the line above already names the currency paid.
 *
 * On a family pot, where a correction edits the expense in place (T-226 r3),
 * it adds how to fix it: ", tell me the euro amount and i'll fix it".
 *
 * Only for a rate whose recorded source is the live ECB adapter: the fixture
 * table (`mock-fx`) and `TRAV_FX=none` render exactly as before.
 */
import type { Expense } from '@trav/core';
import { currencyExponent, formatDate, formatMoney, money } from '@trav/core';
import { ECB_REFERENCE_SOURCE } from '@trav/adapters';

const TRIP_CURRENCY_WORDS: Readonly<Record<string, string>> = {
  EUR: 'euro',
  USD: 'dollar',
  GBP: 'pound',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,12}(?:\.\d{1,12})?$/;

/** The rate line, or undefined when the expense was not converted at a live reference rate. */
export function referenceRateLine(
  expense: Expense,
  options: { readonly familyPot?: boolean } = {},
): string | undefined {
  const o = expense.original;
  if (o === undefined || o.source !== ECB_REFERENCE_SOURCE) return undefined;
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
  const base = `converted at the ECB reference rate for ${day} (${o.rate} per ${one}). your bank's may differ`;
  if (options.familyPot !== true) return base;
  const word = TRIP_CURRENCY_WORDS[expense.amount.currency] ?? expense.amount.currency;
  return `${base}, tell me the ${word} amount and i'll fix it`;
}
