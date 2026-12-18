/**
 * T-243: the answer to "tickets and prices?" on a web-search turn. Pure.
 *
 * The model searches and marks each seller it found on its own line:
 * `[tickets: seller | the price the page states, or none]`, plus
 * `[event: kind]`. Nothing else the model writes is ever sent (r2): code
 * writes every line. One message per seller (at most 3), only sellers on
 * `TICKET_SELLERS`, primary sellers before resale marketplaces (labelled
 * "(resale)"), no resale at all for a football match. Each message ends in a
 * link from this turn's own search results (`sellers.ts`); a price only when
 * the same amount is in the text of the very page that is linked (`price.ts`),
 * worded "from about X as of today, check the page before you buy". A host
 * that had an injection hit this turn gets no link and no price. In an
 * age-restricted group only a few event kinds that cannot be nightlife or
 * alcohol get links (SAFETY §2.7.1); anything else is text only, and a
 * nightlife or age-marked event is held by the outbound screen. Nothing here
 * buys, holds, proposes or writes anything.
 */
import type { Money } from '@trav/core';
import { formatMoney } from '@trav/core';
import { readsAsNightOut } from '../places/maps.js';
import { claimedPrice, priceStated } from './price.js';
import type { TicketSeller } from './sellers.js';
import { hostIs, hostOfUrl, neverHost, safeTicketUrl, sellerForName } from './sellers.js';

/** Most sellers in one answer (one message each). */
export const MAX_TICKET_SELLERS = 3;

/**
 * Said instead of a model turn when a tickets ask gets no web search this
 * turn (search off, offline, the day's cap reached, a DM): no prices, no
 * links, nothing the model could make up.
 */
export const TICKETS_CANT_CHECK_TEXT =
  "can't check tickets or prices from here right now. the event's own site or box office is the safest place to look";

/** A search turn that found no seller page Trav can link to. */
export const TICKETS_NOT_FOUND_TEXT =
  "couldn't find a ticket page i trust for that. the event's own site or box office is the safest place to look";

/** An age-restricted group, an event whose kind is not on the family-safe list: no links, no prices. */
export const TICKETS_NO_LINKS_TEXT =
  "the event's own site or box office is the safest place to look for tickets and prices";

/** A football match where only resale pages came up: no resale link (many teams cancel resold tickets). */
export const TICKETS_RESALE_ONLY_TEXT =
  "only resale pages came up, and resold match tickets often get cancelled. the team's own site or box office is the safest place to look";

/**
 * One seller line (VOICE §4.15): the seller's own name, "(resale)" for a
 * resale marketplace, the price only when it was checked against the linked
 * page in this turn's results, always "as of today" and "check the page
 * before you buy". Never says available, held or bookable.
 */
export function ticketSellerLine(label: string, price?: Money, resale = false): string {
  const name = resale ? `${label} (resale)` : label;
  return price === undefined
    ? `tickets on ${name}. no price i could check, so look on the page before you buy`
    : `tickets on ${name}: from about ${formatMoney(price)} as of today, check the page before you buy`;
}

/** The prompt section of a tickets turn that offers web search (model-facing, never sent). */
export const TICKETS_SECTION = [
  'tickets, this turn: they want to know where tickets are sold and what they cost. you cannot buy, hold or book anything. code writes every word the group sees from the marker lines below; anything else you write is never sent.',
  '- search for ticket pages on the big ticket sites for this event.',
  '- first, on its own line, [event: kind], in a word or two: football match, sports match, museum, attraction, theme park, zoo, aquarium, landmark, family show, concert, festival, show, theatre, tour, tasting, club night, party. a club night, party, bar crawl, dj set, tasting or anything 18+ or 21+ is that, never anything else.',
  `- then one line per seller, at most ${String(MAX_TICKET_SELLERS)}, exactly: [tickets: seller name | the lowest ticket price that seller's page states, or none].`,
  "- only list a seller whose own page came up in this search. only give a price you saw stated on that seller's page in this search; otherwise write none. never guess a price, never give a fee or a deposit as the price.",
  '- write nothing else: no links, no prices outside the markers, never ask for card or payment details.',
].join('\n');

/** The system prompt of a tickets turn that offers web search. */
export function withTicketsPrompt(system: string): string {
  return `${system}\n\n${TICKETS_SECTION}`;
}

/** What this turn's searches returned (the loop's `webSeen`). */
export interface TicketSources {
  readonly citations: readonly {
    readonly url: string;
    readonly title: string | null;
    readonly citedText: string;
  }[];
  readonly results: readonly { readonly url: string; readonly title: string }[];
}

/**
 * Kinds of event that may get links and prices in an age-restricted group
 * (r2): only kinds that cannot be nightlife or alcohol. Show, festival,
 * concert, theatre and tour are text only there. Folded.
 */
export const FAMILY_SAFE_EVENT_KINDS: readonly string[] = [
  'museum',
  'attraction',
  'theme park',
  'zoo',
  'aquarium',
  'landmark',
  'family show',
  'sports match',
  'football match',
  'soccer match',
];

const MARKER = /\[tickets:\s*([^\]|\n]{1,80}?)\s*(?:\|\s*([^\]\n]{0,80}?)\s*)?\]/gi;
const EVENT_MARKER = /\[event:\s*([^\]\n]{1,60}?)\s*\]/i;

/** Lowercase, accents off, one space. */
function foldText(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Words and age markers that make an event nightlife or alcohol in an
 * age-restricted group (r2), on top of `readsAsNightOut` (the shared
 * nightlife screen and the bundled nightlife venue index). Folded text.
 */
const RESTRICTED_EVENT_CUE: readonly RegExp[] = [
  /\bby night\b|\bclub ?nights?\b|\bnight ?club|\bnight ?life\b|\bafter ?party\b|\bdj set\b|\brave\b/,
  /\btechno\b|\boktoberfest\b|\bbeers?\b|\bbrew(?:ery|eries|pub|house)\b|\btastings?\b|\bburlesque\b|\bcabaret\b|\bwine\b|\bcocktails?\b|\b(?:pub|bar) crawl\b|\bstrip\b/,
  /\b(?:pacha|opium|apolo|shoko|razzmatazz|input|sutton|bling bling|macarena club|moog)\b/,
  // age markers: 18+, +18, M/18, M/16, 16+, R18, over 18s, mayores/maiores de 18, solo adultos, no menores
  /(?<!\d)(?:1[68]|21) ?\+|\+ ?(?:1[68]|21)(?!\d)|\bm ?\/ ?1[68]\b|\br ?18\b|\bover[- ]?(?:18|21)s?\b|\b(?:18|21) and over\b|\b(?:mayores|maiores) de (?:18|21)\b|\bsolo adultos\b|\bso (?:para )?adultos\b|\bno menores\b|\badults? only\b/,
];

/** Club names as they sit inside a host (`salarazzmatazz.com`, `pachabarcelona.es`). */
const RESTRICTED_HOST_PART = /pacha|opium|apolo|shoko|razzmatazz|sutton|club|night|beer|brew|wine/;

/** Whether any of the texts or hosts reads as nightlife, alcohol or 18+ (fails toward yes). */
export function restrictedEvent(texts: readonly string[], hosts: readonly string[]): boolean {
  for (const t of texts) {
    if (t.trim().length === 0) continue;
    if (readsAsNightOut(t)) return true;
    const f = foldText(t);
    if (RESTRICTED_EVENT_CUE.some((re) => re.test(f))) return true;
  }
  return hosts.some((h) => RESTRICTED_HOST_PART.test(h));
}

/** A football match by its kind or its words: resale is left out. Folded text. */
const FOOTBALL_CUE =
  /\b(?:football|soccer|futebol|futbol|calcio|derby|derbi|clasico|la ?liga|primeira liga|premier league|champions league|europa league|conference league|uefa|serie a|bundesliga|ligue 1)\b|\b(?:fc|cf|sl|sc|afc|cd|ud|rcd)\b|\b[a-z]{3,} (?:v|vs)\.? [a-z]{3,}/;

/** Whether the event is a football match (kind or words in the ask, the reply or the pages). */
export function footballEvent(kind: string | undefined, texts: readonly string[]): boolean {
  if (kind !== undefined && (/football|soccer/.test(kind) || kind === 'match')) return true;
  return texts.some((t) => FOOTBALL_CUE.test(foldText(t)));
}

export interface VerifiedSeller {
  /** The allowlist's own spelling of the seller's name. */
  readonly label: string;
  /** The code-screened link from this turn's results. */
  readonly url: string;
  /** Only when the linked page's own text this turn states it. */
  readonly price?: Money;
  readonly resale: boolean;
}

interface Source {
  readonly url: string;
  readonly host: string;
  readonly texts: readonly string[];
}

function sourcesOf(s: TicketSources): Source[] {
  const out: Source[] = [];
  for (const c of s.citations) {
    const host = hostOfUrl(c.url);
    if (host !== undefined) out.push({ url: c.url, host, texts: [c.citedText, c.title ?? ''] });
  }
  for (const r of s.results) {
    const host = hostOfUrl(r.url);
    if (host !== undefined) out.push({ url: r.url, host, texts: [r.title] });
  }
  return out;
}

export interface VerifyOptions {
  /** Hosts with a `websearch.injection` hit this turn: no link, no price (r2). */
  readonly injectedHosts?: ReadonlySet<string>;
  /** A football match: resale marketplaces are left out (r2). */
  readonly football?: boolean;
}

/** The marked sellers, verified: link from this turn's results, price only when the linked page states it. */
export function verifiedSellers(
  raw: string,
  s: TicketSources,
  opts: VerifyOptions = {},
): VerifiedSeller[] {
  const injected = [...(opts.injectedHosts ?? [])].map((h) =>
    h.toLowerCase().replace(/^www\./, ''),
  );
  const sources = sourcesOf(s).filter(
    (src) =>
      !neverHost(src.host) && !injected.some((h) => hostIs(src.host, h) || hostIs(h, src.host)),
  );
  const found: (VerifiedSeller & { seller: TicketSeller })[] = [];
  for (const m of raw.matchAll(MARKER)) {
    const listed = sellerForName((m[1] ?? '').trim());
    // r2: only sellers on the allowlist, never a guessed "official" site
    if (listed === undefined) continue;
    if (found.some((f) => f.seller === listed)) continue;
    if (opts.football === true && listed.resale) continue;
    let url: string | undefined;
    for (const src of sources) {
      if (!listed.hosts.some((h) => hostIs(src.host, h))) continue;
      url = safeTicketUrl(src.url);
      if (url !== undefined) break;
    }
    if (url === undefined) continue;
    const linked = url;
    // r2: the price must be in the text of the very page that is linked
    const pageTexts = sources
      .filter((src) => safeTicketUrl(src.url) === linked)
      .flatMap((src) => src.texts);
    const claimed = claimedPrice((m[2] ?? '').trim());
    const price = claimed !== undefined && priceStated(claimed, pageTexts) ? claimed : undefined;
    found.push({
      seller: listed,
      label: listed.name,
      url: linked,
      ...(price !== undefined ? { price } : {}),
      resale: listed.resale,
    });
  }
  // primary sellers first, then resale, each in the model's order
  return [...found.filter((x) => !x.resale), ...found.filter((x) => x.resale)]
    .slice(0, MAX_TICKET_SELLERS)
    .map(({ seller: _seller, ...rest }) => rest);
}

/** Folded event kind from `[event: …]`, or undefined. */
export function eventKindOf(raw: string): string | undefined {
  const m = EVENT_MARKER.exec(raw);
  if (m === null) return undefined;
  return (m[1] ?? '')
    .toLowerCase()
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TicketAnswerOptions {
  readonly sources: TicketSources;
  /** Family mode or ages unconfirmed, and the answer goes to the group (SAFETY §2.7.1). */
  readonly ageRestricted: boolean;
  /** The member's own message. */
  readonly ask: string;
  /** Hosts with a `websearch.injection` hit this turn. */
  readonly injectedHosts?: ReadonlySet<string>;
}

export type TicketAnswer =
  /** One message per verified seller, each ending in its link. */
  | {
      readonly kind: 'sellers';
      readonly messages: readonly string[];
      readonly sellers: readonly VerifiedSeller[];
    }
  /** Nothing verified: `TICKETS_NOT_FOUND_TEXT`. */
  | { readonly kind: 'none'; readonly messages: readonly string[] }
  /** A football match where only resale pages verified: `TICKETS_RESALE_ONLY_TEXT`. */
  | { readonly kind: 'resale_only'; readonly messages: readonly string[] }
  /** Age-restricted group, an event kind not on the family-safe list: `TICKETS_NO_LINKS_TEXT`. */
  | { readonly kind: 'no_links'; readonly messages: readonly string[] }
  /**
   * Age-restricted group, the event reads as nightlife, alcohol or 18+: no
   * links, no prices; the message goes to the outbound screen tagged
   * nightlife, so it is held there and the family answer goes instead
   * (§2.7.1 D2).
   */
  | { readonly kind: 'held'; readonly messages: readonly string[] };

/** The finished tickets answer (see the module comment). Every word is code's. */
export function ticketMessages(raw: string, opts: TicketAnswerOptions): TicketAnswer {
  const kind = eventKindOf(raw);
  const pageTexts = opts.sources.citations
    .flatMap((c) => [c.title ?? '', c.citedText])
    .concat(opts.sources.results.map((r) => r.title));
  if (opts.ageRestricted) {
    const hosts = [
      ...opts.sources.citations.map((c) => hostOfUrl(c.url) ?? ''),
      ...opts.sources.results.map((r) => hostOfUrl(r.url) ?? ''),
    ];
    // the ask, the model's own words (its kind and seller names too) and every page this turn
    if (
      restrictedEvent([opts.ask, raw, ...(kind !== undefined ? [kind] : []), ...pageTexts], hosts)
    )
      return { kind: 'held', messages: [TICKETS_NOT_FOUND_TEXT] };
    if (kind === undefined || !FAMILY_SAFE_EVENT_KINDS.includes(kind))
      return { kind: 'no_links', messages: [TICKETS_NO_LINKS_TEXT] };
  }
  const football = footballEvent(kind, [opts.ask, raw, ...pageTexts]);
  const sellers = verifiedSellers(raw, opts.sources, {
    football,
    ...(opts.injectedHosts !== undefined ? { injectedHosts: opts.injectedHosts } : {}),
  });
  if (sellers.length === 0) {
    const resaleOnly =
      football &&
      verifiedSellers(raw, opts.sources, {
        ...(opts.injectedHosts !== undefined ? { injectedHosts: opts.injectedHosts } : {}),
      }).length > 0;
    return resaleOnly
      ? { kind: 'resale_only', messages: [TICKETS_RESALE_ONLY_TEXT] }
      : { kind: 'none', messages: [TICKETS_NOT_FOUND_TEXT] };
  }
  const messages = sellers.map((s) => `${ticketSellerLine(s.label, s.price, s.resale)}\n${s.url}`);
  return { kind: 'sellers', messages, sellers };
}
