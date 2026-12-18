/**
 * T-243: a ticket price Trav may quote. Pure.
 *
 * The model says what a seller's page states (`[tickets: SeatGeek | €45]`);
 * code quotes it only when the same amount in the same currency is in this
 * turn's search text from that seller's own host (a citation's cited text or
 * title, or a result's title). Anything else is no price. Amounts are integer
 * minor units; Trav writes them with `formatMoney`.
 */
import type { Money } from '@trav/core';

/** Currencies a ticket price may be quoted in (symbol or word on the page). */
type PriceCurrency = 'EUR' | 'USD' | 'GBP';

/** Highest price Trav quotes (minor units): anything above is a misread. */
const PRICE_MAX_MINOR = 10_000_00;

const SYMBOL: Readonly<Record<string, PriceCurrency>> = { '€': 'EUR', $: 'USD', '£': 'GBP' };

function currencyOfWord(w: string): PriceCurrency | undefined {
  const f = w.toLowerCase();
  if (f === 'eur' || f === 'euro' || f === 'euros') return 'EUR';
  if (f === 'usd' || f === 'us$' || f === 'dollar' || f === 'dollars') return 'USD';
  if (f === 'gbp' || f === 'pound' || f === 'pounds') return 'GBP';
  return SYMBOL[w];
}

/**
 * "45", "45.50", "45,50", "1,250", "1.250,00", "1 250": to minor units, or
 * undefined when it does not read as a price.
 */
function minorOf(raw: string): number | undefined {
  const s = raw.replace(/[\s ]/g, '');
  let whole: string;
  let frac = '';
  const m = /^(\d{1,3}(?:[.,]\d{3})+|\d+)(?:([.,])(\d{1,2}))?$/.exec(s);
  if (m === null) return undefined;
  whole = m[1]!;
  if (m[3] !== undefined) frac = m[3];
  // "1,250" / "1.250": a thousands group; "12,50": decimals (handled by the group above)
  whole = whole.replace(/[.,]/g, '');
  const minor = Number(whole) * 100 + (frac.length === 0 ? 0 : Number(frac.padEnd(2, '0')));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > PRICE_MAX_MINOR) return undefined;
  return minor;
}

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const WORDS = 'eur|euros?|usd|dollars?|gbp|pounds?';
/** "€45", "€ 45", "US$45", "EUR 45" (symbol or code first). */
const PREFIX = new RegExp(String.raw`(US\$|[€$£]|\b(?:EUR|USD|GBP)\b)\s?(${NUM})`, 'gi');
/** "45€", "45 €", "45 EUR", "45 euros" (amount first). */
const SUFFIX = new RegExp(String.raw`(?<![\d.,])(${NUM})\s?([€$£]|\b(?:${WORDS})\b)`, 'gi');

/** Every price written in `text`, in order. */
export function pricesIn(text: string): Money[] {
  const out: { at: number; money: Money }[] = [];
  for (const m of text.matchAll(PREFIX)) {
    const cur = currencyOfWord(m[1]!);
    const minor = minorOf(m[2]!);
    if (cur !== undefined && minor !== undefined)
      out.push({ at: m.index, money: { amountMinor: minor, currency: cur } });
  }
  for (const m of text.matchAll(SUFFIX)) {
    const cur = currencyOfWord(m[2]!);
    const minor = minorOf(m[1]!);
    if (cur !== undefined && minor !== undefined)
      out.push({ at: m.index, money: { amountMinor: minor, currency: cur } });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.money);
}

/** The one price the model gave for a seller, or undefined ("none", no amount, two amounts). */
export function claimedPrice(text: string): Money | undefined {
  const found = pricesIn(text);
  if (found.length === 0) return undefined;
  const first = found[0]!;
  // "€45 to €300": the lowest is the "from" price; any other currency is a misread
  if (found.some((p) => p.currency !== first.currency)) return undefined;
  return found.reduce((a, b) => (b.amountMinor < a.amountMinor ? b : a));
}

/** Whether `price` is written in one of `pageTexts` (same currency, same minor units). */
export function priceStated(price: Money, pageTexts: readonly string[]): boolean {
  return pageTexts.some((t) =>
    pricesIn(t).some((p) => p.currency === price.currency && p.amountMinor === price.amountMinor),
  );
}
