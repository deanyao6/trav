/**
 * T-243: the answer to "tickets and prices?" on a web-search turn. Pure.
 *
 * The model searches and marks each seller it found on its own line:
 * `[tickets: seller | the price the page states, or none]` (official seller
 * first), plus `[event: kind]` in an age-restricted group. Code then builds
 * every seller message itself, one per seller (at most 3), each ending in a
 * link from this turn's own search results (`sellers.ts`), with a price only
 * when the same amount is on that seller's page in this turn's results
 * (`price.ts`), worded "from about X as of today, check the page before you
 * buy". At most two short lines the model wrote about the event itself ride
 * with the first message, with every price, link and booking or availability
 * claim cut. Nothing here buys, holds, proposes or writes anything.
 */
import type { Money } from '@trav/core';
import { formatMoney } from '@trav/core';
import { cleanLinks } from '../websearch/screen.js';
import { readsAsNightOut } from '../places/maps.js';
import { claimedPrice, priceStated, pricesIn } from './price.js';
import {
  hostIs,
  hostOfUrl,
  officialHostMatches,
  safeTicketUrl,
  sellerForHost,
  sellerForName,
} from './sellers.js';

/** Most sellers in one answer (one message each). */
export const MAX_TICKET_SELLERS = 3;

/**
 * Said instead of a model turn when a tickets ask gets no web search this
 * turn (search off, offline, the day's cap reached, a DM): no prices, no
 * links, nothing the model could make up.
 */
export const TICKETS_CANT_CHECK_TEXT =
  "can't check tickets or prices from here right now. the event's official site is the safest place to look";

/** A search turn that found no seller page Trav can link to. */
export const TICKETS_NOT_FOUND_TEXT =
  "couldn't find a ticket page i trust for that. the event's official site is the safest place to look";

/** An age-restricted group, an event whose kind is not on the family-safe list: no links, no prices. */
export const TICKETS_NO_LINKS_TEXT =
  "the event's official site is the safest place to look for tickets and prices";

/** How Trav names the official seller (the link shows whose site it is). */
export const OFFICIAL_SITE_LABEL = 'the official site';

/**
 * One seller line (VOICE §4.15): the price only when it was checked against
 * this turn's results, always "as of today" and "check the page before you
 * buy". Never says available, held or bookable.
 */
export function ticketSellerLine(label: string, price?: Money): string {
  return price === undefined
    ? `tickets on ${label}. no price i could check, so look on the page before you buy`
    : `tickets on ${label}: from about ${formatMoney(price)} as of today, check the page before you buy`;
}

/** The prompt section of a tickets turn that offers web search (model-facing, never sent). */
export function ticketsSection(kinds: boolean): string {
  return [
    'tickets, this turn: they want to know where tickets are sold and what they cost. you cannot buy, hold or book anything, and never say or hint that you can.',
    "- search for the event's official ticket page first, then the big ticket sites.",
    '- write at most 2 short lines about the event itself (who, when, where). no prices, links or seller names in those lines.',
    `- then one line per seller, at most ${String(MAX_TICKET_SELLERS)}, the official seller first, exactly: [tickets: seller name | the lowest price that seller's page states, or none]. for the official seller use the club's, venue's or organiser's own name.`,
    "- only list a seller whose own page came up in this search. only give a price you saw stated on that seller's page in this search; otherwise write none. never guess a price.",
    ...(kinds
      ? [
          '- first, on its own line, [event: kind], in a word or two: football match, match, game, sport, museum, gallery, exhibition, zoo, aquarium, theme park, show, theatre, musical, circus, concert, festival, tour. a club night, party, bar crawl, dj set or anything 18+ or 21+ is that, never anything else.',
        ]
      : []),
    '- code turns each [tickets: …] line into a message with the link; write no links yourself. never say tickets are available, held, reserved or sold out, never say you can book or buy them, never ask for card or payment details.',
  ].join('\n');
}

/** The tickets section without and with the event kind (fixed text, for tests and review). */
export const TICKETS_SECTION = ticketsSection(false);
export const TICKETS_SECTION_KINDS = ticketsSection(true);

/** The system prompt of a tickets turn that offers web search. */
export function withTicketsPrompt(system: string, kinds: boolean): string {
  return `${system}\n\n${ticketsSection(kinds)}`;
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

/** Kinds of event that may get links and prices in an age-restricted group. Folded. */
export const FAMILY_SAFE_EVENT_KINDS: readonly string[] = [
  'football match',
  'football game',
  'soccer match',
  'soccer game',
  'match',
  'game',
  'sport',
  'sports',
  'museum',
  'gallery',
  'exhibition',
  'zoo',
  'aquarium',
  'theme park',
  'show',
  'theatre',
  'theater',
  'musical',
  'circus',
  'concert',
  'festival',
  'tour',
];

const MARKER = /\[tickets:\s*([^\]|\n]{1,80}?)\s*(?:\|\s*([^\]\n]{0,80}?)\s*)?\]/gi;
const EVENT_MARKER = /\[event:\s*([^\]\n]{1,60}?)\s*\]/i;
/** Any marker-shaped remnant (ours or a place marker): never shown. */
const ANY_MARKER = /\[(?:tickets|event|map)\s*:[^\]\n]*\]?/gi;

/**
 * Wording that reads as Trav buying, holding or vouching for stock, or asks
 * for money or card details: a model line with it never goes out.
 */
const CLAIM =
  /\b(?:available|availability|in stock|on hold|held|hold (?:them|it|some|seats|tickets|those)|reserved?|reserving|booked|booking|book (?:them|it|those|for)|i can (?:book|buy|get|grab|hold|reserve|order|sort)|i'?ll (?:book|buy|get|grab|hold|reserve|order|sort)|want me to|shall i|should i|just say|reply|bought|purchased|sold out|selling fast|last few|card (?:details|number)|payment (?:details|info)|pay (?:me|trav|now|here)|checkout|add to cart)\b/i;

const MARKDOWN = /[*_`#>]+/g;

/** Up to two clean lines the model wrote about the event: no marker, link, price or claim. */
export function ticketLead(raw: string): string[] {
  const kept: string[] = [];
  for (const line of raw.split('\n')) {
    if (/\[(?:tickets|event)\s*:/i.test(line)) continue;
    const unmarked = line.replace(ANY_MARKER, ' ').replace(/\s+/g, ' ').trim();
    // a line that carried a link, a domain, an email, a handle or a phone number is dropped whole
    const cleaned = cleanLinks(unmarked, { maxLines: 1, maxChars: 400 });
    if (cleaned !== unmarked) continue;
    const l = cleaned
      .replace(MARKDOWN, '')
      .replace(/^\s*(?:[-•]|\d+[.)])\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (l.length === 0 || l.length > 160) continue;
    if (
      pricesIn(l).length > 0 ||
      /[€$£]/.test(l) ||
      /\d\s?(?:eur|euros?|usd|dollars?|gbp|pounds?)\b/i.test(l)
    )
      continue;
    if (CLAIM.test(l)) continue;
    kept.push(l);
    if (kept.length === 2) break;
  }
  return kept;
}

export interface VerifiedSeller {
  /** As Trav names it: the allowlist's spelling, or `OFFICIAL_SITE_LABEL`. */
  readonly label: string;
  /** The code-screened link from this turn's results. */
  readonly url: string;
  /** Only when this turn's page text from that host states it. */
  readonly price?: Money;
  readonly official: boolean;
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

/** The marked sellers, verified: link from this turn's results, price only when stated there. */
export function verifiedSellers(raw: string, s: TicketSources): VerifiedSeller[] {
  const sources = sourcesOf(s);
  const marked = [...raw.matchAll(MARKER)].map((m) => ({
    name: (m[1] ?? '').trim(),
    price: (m[2] ?? '').trim(),
  }));
  const found: VerifiedSeller[] = [];
  const seenHosts = new Set<string>();
  for (const m of marked) {
    if (m.name.length === 0) continue;
    const listed = sellerForName(m.name);
    const matches = sources.filter((src) =>
      listed !== undefined
        ? listed.hosts.some((h) => hostIs(src.host, h))
        : officialHostMatches(src.host, m.name),
    );
    let url: string | undefined;
    let linkHost: string | undefined;
    for (const src of matches) {
      url = safeTicketUrl(src.url);
      if (url !== undefined) {
        linkHost = hostOfUrl(url);
        break;
      }
    }
    if (url === undefined || linkHost === undefined) continue;
    // one message per site: a second marker for the same site adds nothing
    const siteKey = sellerForHost(linkHost)?.name ?? linkHost;
    if (seenHosts.has(siteKey)) continue;
    seenHosts.add(siteKey);
    const claimed = claimedPrice(m.price);
    const pageTexts = sources
      .filter((src) =>
        listed !== undefined
          ? listed.hosts.some((h) => hostIs(src.host, h))
          : hostIs(src.host, linkHost) || hostIs(linkHost, src.host),
      )
      .flatMap((src) => src.texts);
    const price = claimed !== undefined && priceStated(claimed, pageTexts) ? claimed : undefined;
    found.push({
      label: listed?.name ?? OFFICIAL_SITE_LABEL,
      url,
      ...(price !== undefined ? { price } : {}),
      official: listed === undefined,
    });
  }
  // the official seller first, then the rest in the model's order
  return [...found.filter((x) => x.official), ...found.filter((x) => !x.official)].slice(
    0,
    MAX_TICKET_SELLERS,
  );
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
  readonly maxLines: number;
  readonly maxChars: number;
}

export type TicketAnswer =
  /** One message per verified seller, each ending in its link. */
  | {
      readonly kind: 'sellers';
      readonly messages: readonly string[];
      readonly sellers: readonly VerifiedSeller[];
    }
  /** Nothing verified: the lead and `TICKETS_NOT_FOUND_TEXT`. */
  | { readonly kind: 'none'; readonly messages: readonly string[] }
  /** Age-restricted group, an event kind not on the family-safe list: the lead and `TICKETS_NO_LINKS_TEXT`. */
  | { readonly kind: 'no_links'; readonly messages: readonly string[] }
  /**
   * Age-restricted group, the event reads as nightlife or alcohol: no links,
   * no prices; the message goes to the outbound screen tagged nightlife, so
   * it is held there and the family answer goes instead (§2.7.1 D2).
   */
  | { readonly kind: 'held'; readonly messages: readonly string[] };

function fits(lines: readonly string[], maxLines: number, maxChars: number): boolean {
  return lines.length <= maxLines && lines.join('\n').length <= maxChars;
}

/** The finished tickets answer (see the module comment). */
export function ticketMessages(raw: string, opts: TicketAnswerOptions): TicketAnswer {
  const lead = ticketLead(raw);
  const sellers = verifiedSellers(raw, opts.sources);
  if (opts.ageRestricted) {
    const kind = eventKindOf(raw);
    // every page text this turn's searches showed: one club night among them holds the answer
    const sellerTexts = opts.sources.citations
      .map((c) => `${c.title ?? ''}\n${c.citedText}`)
      .concat(opts.sources.results.map((r) => r.title));
    const night =
      readsAsNightOut(opts.ask) ||
      readsAsNightOut(raw.replace(ANY_MARKER, ' ')) ||
      (kind !== undefined && readsAsNightOut(kind)) ||
      sellerTexts.some((t) => readsAsNightOut(t));
    if (night) return { kind: 'held', messages: [[...lead, TICKETS_NOT_FOUND_TEXT].join('\n')] };
    if (kind === undefined || !FAMILY_SAFE_EVENT_KINDS.includes(kind))
      return { kind: 'no_links', messages: [[...lead, TICKETS_NO_LINKS_TEXT].join('\n')] };
  }
  if (sellers.length === 0) {
    const lines = fits([...lead, TICKETS_NOT_FOUND_TEXT], opts.maxLines, opts.maxChars)
      ? [...lead, TICKETS_NOT_FOUND_TEXT]
      : [TICKETS_NOT_FOUND_TEXT];
    return { kind: 'none', messages: [lines.join('\n')] };
  }
  const messages = sellers.map((s, i) => {
    const body = [ticketSellerLine(s.label, s.price), s.url];
    if (i > 0) return body.join('\n');
    // the lead rides with the first seller, while it fits
    for (let n = lead.length; n >= 0; n -= 1) {
      const lines = [...lead.slice(0, n), ...body];
      if (fits(lines, opts.maxLines, opts.maxChars)) return lines.join('\n');
    }
    return body.join('\n');
  });
  return { kind: 'sellers', messages, sellers };
}
