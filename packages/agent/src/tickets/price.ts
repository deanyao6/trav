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
 * "45", "45.50", "45,50", "1,250", "1.250,00": to minor units, or
 * undefined when it does not read as a price.
 */
function minorOf(raw: string): number | undefined {
  const s = raw.replace(/[\s\u00A0]/g, '');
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

/**
 * Words that make an amount no ticket price (r2, r3 S1): a fee, a deposit,
 * parking, an old price, a membership or season pass, a monthly or yearly
 * amount, hospitality, VIP or a package, a child's or under-N price.
 */
const NON_TICKET =
  "was|were|previously|fees?|service(?: charges?)?|booking(?: fees?)?|handling|surcharges?|parking|deposits?|memberships?|members?|subscriptions?|season(?: pass(?:es)?| tickets?)?|monthly|annual|yearly|per month|per year|hospitality|vip|packages?|under ?\\d{1,2}s?|u\\d{1,2}s?|kids?|child(?:ren)?|children's|infants?|juniors?|students?|seniors?|concessions?|toddlers?|bab(?:y|ies)|youth|menores|criancas|crianças|ninos|niños|infantil";
/**
 * A non-ticket word up to three words before the amount, with no sentence
 * break or other amount in between: "Fees from €8", "Parking from €8",
 * "VIP hospitality with drinks from €250", "Under 12s €5". A "+" or "plus"
 * right before the amount too ("€62 + €4").
 */
const NOT_A_PRICE_BEFORE = new RegExp(
  `(?:\\b(?:${NON_TICKET})\\b(?:[\\s,:\\-–/()]+[^\\s.;!?€$£\\d,:()]+){0,3}[\\s,:\\-–/()]*|(?:\\bplus|\\+)\\s*)$`,
  'iu',
);
/**
 * Words right after an amount that make it no ticket price: "€4 service fee",
 * "€60k", "€9 per month", "€19 students", "€12 (youth)". A bracket that opens on
 * another amount ("€25 (students €15)") leaves this one alone (last pass).
 */
const NOT_A_PRICE_AFTER =
  /^(?:k\b|m\b|\s*(?:k|m)\b|\s*(?:\/\s*|per\s+|a\s+)(?:month|mo|year|yr|week|wk)\b|\s*(?:monthly|yearly|annually|membership|season|subscription|hospitality|vip|package|service|booking|handling|surcharge|parking|deposit|fees?)\b|\s*(?:for|per)\s+(?:kids?|child(?:ren)?|under|members?|students?|seniors?|youth|concessions?|juniors?|infants?)\b|\s+(?:students?|seniors?|youth|concessions?|child(?:ren)?|kids?|juniors?)\b|\s*\(\s*(?:students?|seniors?|youth|concessions?|child(?:ren)?|kids?|juniors?)\s*\)|\s*\+\s*(?:fees?|service))/i;
/** A dollar sign with letters stuck to it is not USD (CA$, A$, AU$, NZ$, R$, MX$, HK$, S$, C$, NT$). */
const OTHER_DOLLAR_BEFORE = /[A-Za-z]$/;
/** "$45 CAD", "45 $ AUD": any code but USD after a dollar amount. */
const OTHER_CODE_AFTER =
  /^\s?(?:CAD|AUD|NZD|MXN|HKD|SGD|TWD|BRL|XCD|BSD|JMD|BBD|BMD|KYD|ARS|CLP|COP)\b/i;
/** "canadian dollars", "AUD 45" style words before a dollar word. */
const OTHER_DOLLAR_WORD_BEFORE =
  /\b(?:canadian|australian|aussie|kiwi|new zealand|hong kong|singapore|singaporean|mexican|taiwan|taiwanese|brazilian|east caribbean|caribbean|bahamian|jamaican|barbados|bermudian|cayman)\s*$/i;

function refused(text: string, start: number, end: number, dollar: boolean): boolean {
  const before = text.slice(Math.max(0, start - 60), start);
  const after = text.slice(end, end + 30);
  if (NOT_A_PRICE_BEFORE.test(before) || NOT_A_PRICE_AFTER.test(after)) return true;
  if (dollar && (OTHER_DOLLAR_BEFORE.test(before) || OTHER_CODE_AFTER.test(after))) return true;
  if (dollar && OTHER_DOLLAR_WORD_BEFORE.test(before)) return true;
  return false;
}

/**
 * Every ticket price written in `text`, in order. An amount next to a fee,
 * deposit, parking or an old price, an amount followed by "k", and a dollar
 * amount that may not be US dollars are not read (r2).
 */
export function pricesIn(text: string): Money[] {
  const out: { at: number; end: number; money: Money }[] = [];
  for (const m of text.matchAll(PREFIX)) {
    const sym = m[1]!;
    const cur = currencyOfWord(sym);
    const minor = minorOf(m[2]!);
    const dollar = /\$|usd/i.test(sym);
    if (refused(text, m.index, m.index + m[0].length, dollar)) continue;
    if (cur !== undefined && minor !== undefined)
      out.push({
        at: m.index,
        end: m.index + m[0].length,
        money: { amountMinor: minor, currency: cur },
      });
  }
  for (const m of text.matchAll(SUFFIX)) {
    const word = m[2]!;
    const cur = currencyOfWord(word);
    const minor = minorOf(m[1]!);
    const dollar = /\$|dollar/i.test(word);
    if (refused(text, m.index, m.index + m[0].length, dollar)) continue;
    if (cur !== undefined && minor !== undefined)
      out.push({
        at: m.index,
        end: m.index + m[0].length,
        money: { amountMinor: minor, currency: cur },
      });
  }
  // "$25 USD" is one amount, read by both shapes: keep the first of overlapping reads
  const kept: typeof out = [];
  for (const x of out.sort((a, b) => a.at - b.at))
    if (kept.length === 0 || x.at >= kept.at(-1)!.end) kept.push(x);
  return kept.map((x) => x.money);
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
