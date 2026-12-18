/**
 * T-261 r2 #1: an amount in another currency that a live reference rate
 * would carry to less than one minor unit of the trip currency (₩5 on a euro
 * trip) is never logged as €0 or turned into a puzzled reply: it gets the
 * T-235 no-rate ask ("what was it in euros?"). Only for a live rate
 * (`LIVE_FX_SOURCES`), so the fixture table behaves exactly as before.
 */
import type { CurrencyCode, FxQuote } from '@trav/core';
import { convertMoney, parseDecimal } from '@trav/core';
import { LIVE_FX_SOURCES } from '@trav/adapters';

export function liveConversionRoundsToZero(
  amount: { readonly decimal: string; readonly currency?: CurrencyCode } | undefined,
  tripCurrency: CurrencyCode | null,
  quote: FxQuote | undefined,
): boolean {
  if (amount?.currency === undefined || tripCurrency === null || quote === undefined) return false;
  if (amount.currency === tripCurrency || !LIVE_FX_SOURCES.includes(quote.source)) return false;
  try {
    const said = parseDecimal(amount.decimal, amount.currency);
    if (said.amountMinor <= 0) return false;
    return convertMoney(said, tripCurrency, quote.rate).amountMinor <= 0;
  } catch {
    return true; // a rate that can't convert this amount is no rate
  }
}
