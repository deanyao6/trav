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
import { replyWithholdPattern } from '../websearch/screen.js';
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

/** A football match where the only sellers Trav may link are resale: no link (many teams cancel resold tickets). */
export const TICKETS_RESALE_ONLY_TEXT =
  "the only ticket sites i can link for this are resale, and resold match tickets often get cancelled. the team's own site or box office is the safest place to look";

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
  // r3 (S2): wine, port, beer and spirits words in Portuguese, Spanish and English (never a name too)
  /\b(?:vinhos?|vinos?|adegas?|bodegas?|degustacao|degustacion|cervejarias?|cervecerias?|cervezas?|cervejas?|port (?:wines?|lodges?|cellars?|tastings?)|sherry|ginjinha|ginja|licor(?:es)?|liqueurs?|winer(?:y|ies)|vineyards?|wines?|whisk(?:e)?y|tequila|sangria|distiller(?:y|ies))\b/,
  // drink brands that are no one's name
  /\b(?:sandeman|cockburn'?s|kopke|beirao|mahou|heineken|jameson|bacardi|jagermeister|absolut|smirnoff|super bock|estrella damm|margaritaville|kalik|turk'?s head|bambarra)\b/,
  // r3 (S2): adult parties and shows; merge pass: party/parties, grown-ups only, couples only
  /\b18 plus\b|\b(?:hen|stag)s?(?: and (?:hen|stag)s?)? (?:dos?|part(?:y|ies)|nights?|weekends?|packages?|trips?)\b|\bbachelorette\b|\bbachelor part(?:y|ies)\b|\bmagic mike\b|\bdrag brunch\b|\bstrip(?:per|tease)?s?\b|\bpart(?:y|ies)\b|\bgrown[- ]?ups? only\b|\bcouples only\b/,
  // age markers: 18+, +18, M/18, M/16, 16+, R18, over 18s, mayores/maiores de 18, solo adultos, no menores
  /(?<!\d)(?:1[68]|21) ?\+|\+ ?(?:1[68]|21)(?!\d)|\bm ?\/ ?1[68]\b|\br ?18\b|\bover[- ]?(?:18|21)s?\b|\b(?:18|21) and over\b|\b(?:mayores|maiores) de (?:18|21)\b|\bsolo adultos\b|\bso (?:para )?adultos\b|\bno menores\b|\badults? only\b/,
];

/** A wine or alcohol word: the context some words below need before they count (merge pass). */
const DRINK_CONTEXT =
  /\b(?:wines?|vinhos?|vinos?|port|beers?|cervejas?|cervezas?|ales?|lagers?|alcohol(?:ic)?|drinks?|drinking|booze|tastings?|degustacao|degustacion|ports|maridajes?|harmonizacao|sherry|whisk(?:e)?y|rum|gin|vodka|liqueurs?|licor|brew(?:ery|eries)?|cellar door|adegas?|bodegas?|ginja|ginjinha|cocktails?|spirits? tasting)\b/;
/** Words that are only drink words next to a drink word ("prova de vinhos", not "provas de natação"). */
const NEEDS_DRINK =
  /\b(?:provas?|catas?|cellars?|spirits|glasses of|taylor'?s|graham'?s|guinness|damm|sagres|moritz|presidente)\b/;
/** Brands that are also names: they count next to a drink word or a factory, storehouse or distillery. */
const BRAND_CONTEXT =
  /\b(?:factory|fabrica|storehouse|distiller(?:y|ies)|bottling|pints?|on tap|free[- ]flowing|unlimited|glasses)\b/;
/** A port house's lodge ("Graham's lodge tour", "Taylor's 1692 lodge"): last pass. */
const PORT_LODGE = /\b(?:taylor'?s|graham'?s)\b[^.!?\n]{0,20}\blodges?\b/;
/** "three glasses included", "2 glasses": a counted glasses is a drink (last pass). */
const COUNTED_GLASSES =
  /\b(?:\d+|two|three|four|five|six|dois|tres|dos)\s+glasses\b|\bcellar doors?\b/;
/** "Guinness World Records" only, the exact phrase; any other "guinness" still meets the core screen. */
const RECORD_BOOK = /\bguinness world records?\b/giu;
const NAME_BRANDS = /\b(?:taylor'?s|graham'?s|guinness|damm|sagres|moritz|presidente)\b/;

/** Club names as they sit inside a host (`salarazzmatazz.com`, `pachabarcelona.es`). */
const RESTRICTED_HOST_PART = /pacha|opium|apolo|shoko|razzmatazz|sutton|club|night|beer|brew|wine/;

/** Whether any of the texts or hosts reads as nightlife, alcohol or 18+ (fails toward yes). */
export function restrictedEvent(texts: readonly string[], hosts: readonly string[]): boolean {
  for (const t of texts) {
    if (t.trim().length === 0) continue;
    // merge pass: the record book is not a beer (the core screen lists "guinness" alone)
    if (readsAsNightOut(t.replace(RECORD_BOOK, 'world records'))) return true;
    const f = foldText(t);
    if (RESTRICTED_EVENT_CUE.some((re) => re.test(f))) return true;
    // merge pass: ambiguous words only with a drink word (a brand also by its factory)
    if (NEEDS_DRINK.test(f) && DRINK_CONTEXT.test(f.replace(NEEDS_DRINK, ' '))) return true;
    if (NAME_BRANDS.test(f) && BRAND_CONTEXT.test(f)) return true;
    if (PORT_LODGE.test(f) || COUNTED_GLASSES.test(f)) return true;
  }
  return hosts.some((h) => RESTRICTED_HOST_PART.test(h));
}

/** Football words, folded (r3: no bare `sl` or `cd`). */
const FOOTBALL_WORDS =
  /\b(?:football|soccer|futebol|futbol|calcio|derby|derbi|clasico|la ?liga|primeira liga|premier league|champions league|europa league|conference league|uefa|serie a|bundesliga|ligue 1|fc|cf|afc|sc|ud|rcd)\b/;
/** "SL Benfica", "Sporting CP", "Porto FC": a club prefix or suffix next to a capitalised name (unfolded text). */
const CLUB_NAME =
  /\b(?:SL|FC|CF|SC|AFC|CP)\s+[A-Z][\p{L}]{2,}|[A-Z][\p{L}]{2,}\s+(?:FC|CF|SC|CP)\b/u;
/** "x v y", "x vs y": football only with a sport context (r3). */
const VERSUS = /\b[a-z]{3,} (?:v|vs)\.? [a-z]{3,}/;
const SPORT_CONTEXT =
  /\b(?:match|game|fixture|kick ?off|stadium|estadio|liga|league|cup|taca|copa|clube|club de futbol)\b/;
/** Kinds that are a sport: themselves a sport context (merge pass). */
const SPORT_KIND = /\b(?:match|game|sport|sports)\b/;

/**
 * Whether the event is a football match: by its kind, or (no kind, or a
 * sports kind) by football words in the ask, the reply and the pages read
 * together. A non-sport kind (concert, show, festival…) always wins over the
 * words (r3); a sports kind is itself the sport context for "v"/"vs".
 */
export function footballEvent(kind: string | undefined, texts: readonly string[]): boolean {
  const sportKind = kind !== undefined && SPORT_KIND.test(kind);
  if (kind !== undefined) {
    if (/football|soccer/.test(kind) || kind === 'match') return true;
    if (!sportKind) return false;
  }
  if (texts.some((t) => CLUB_NAME.test(t))) return true;
  const f = foldText(texts.join(' \n ')).replace(/[-_]+/g, ' ');
  return FOOTBALL_WORDS.test(f) || (VERSUS.test(f) && (sportKind || SPORT_CONTEXT.test(f)));
}

/** A URL path read as words (hyphens, underscores and slashes as spaces). */
export function pathWords(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return '';
  }
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // keep it encoded
  }
  return decoded.replace(/[-_/.+]+/g, ' ').trim();
}

/**
 * r3 (S3), merge pass: payment, DM and card asks in a link's path, as
 * phrases, so ordinary paths ("bank of america stadium", "dm smith live",
 * "wild card weekend", "pay day tour", "crypto conference") still link.
 */
const PAYMENT_PATH: readonly RegExp[] = [
  // "dm me", "whatsapp us"; "text/call/email me" only as an ask ("text me maybe" is a song)
  /\b(?:dm|pm|message|msg|whatsapp|telegram|signal|ping|write to)\s+(?:me|us)\b/i,
  /\b(?:text|call|email)\s+(?:me|us)(?:\s+(?:at|on|for|to|now|back|first|asap|\d+)\b|\s*$)/i,
  /\b(?:message|contact|text|reach|find|add|dm|chat with|write to)\s+(?:\w+\s+){0,3}(?:on|via|at|through)\s+(?:signal|messenger|instagram|insta|snapchat|whatsapp|telegram|wechat|kik|discord)\b/i,
  /\b(?:your|ur)\s+(?:card|cvv|cvc|bank|iban|pin|password|login|account|details|payment)\b/i,
  /\bcard\s+(?:details|number|info)\b|\bcvv\b|\bcvc\b|\biban\b|\bswift code\b/i,
  /\b(?:send|transfer|wire|pay)\s+(?:\w+\s+){0,2}(?:deposit|money|payment|cash|funds|btc|bitcoin|usdt|crypto)\b/i,
  /\b(?:pay|payment|deposit|send money)\s+(?:via|with|by|through|on|to)\b/i,
  // last pass: "pay-here", "pay-now", "deposit-required", "payment-link", "pay-at-the-door"
  /\b(?:pay|payments?|deposits?)\s+(?:here|now|link|links|required|only|first|upfront|up front|at the door)\b/i,
  /\bbank\s+(?:details|transfers?|accounts?)\b/i,
  /\b(?:dm|pm|text|whatsapp|instagram|insta|telegram)\s+(?:to|for)\s+(?:buy|book|tickets?|order)\b/i,
  /\b(?:instagram|insta)\s+dms?\b|\bwhatsapp\s+(?:booking|bookings|order|orders|only)\b/i,
  /\b(?:enter|add|update)\s+(?:your\s+|ur\s+)?card\b|\bverify\s+(?:your\s+|ur\s+)?account\b|\blog ?in\b/i,
  /\b(?:crypto|bitcoin|btc|usdt|cash)\s+only\b/i,
  // T-289: a coin's address or wallet, "pay in bitcoin", "btc accepted", "₿ only"
  /\b(?:crypto|bitcoin|btc|usdt|eth|ethereum)\s+(?:address|addresses|wallet|wallets|payments?|transfers?|deposits?)\b|\bpay\s+in\s+(?:crypto|bitcoin|btc|usdt|cash)\b/i,
  /(?:\b(?:btc|bitcoin|usdt|sats|xmr|monero)|₿)\s*(?:only|accepted)\b/i,
  // T-289 r2: a coin in a payment position ("buy with btc", "btc checkout", "tickets btc")
  /\b(?:pay|paying|buy|buying|checkout|with|via|by)\s+(?:with\s+|in\s+)?(?:btc|bitcoin|usdt|sats|xmr|monero|crypto)\b|\b(?:btc|bitcoin|usdt|sats|xmr|monero)\s+(?:pay|payment|checkout|tickets?|tix)\b|\b(?:checkout|tickets?|tix)\s+(?:btc|bitcoin|usdt|sats|xmr|monero)\b|₿/i,
  // T-289: more payment apps: Skrill, Google / Apple Pay; Wise and Pix only as payment
  // phrases (a wise man, a pix gallery are not), "chave pix" is the Pix key
  /\b(?:skrill|google pay|googlepay|gpay|apple pay|applepay|transferwise)\b/i,
  /\bwise\s+(?:transfers?|payments?|accounts?|only|links?)\b|\b(?:via|through|pay)\s+wise\b/i,
  /\bpix\s+(?:key|keys|only|payments?|transfers?|codes?|copia)\b|\b(?:chave|pagamento|pague|pagar|via|por|com)\s+pix\b/i,
  // T-289: "text us" (or sms) before a ticket, booking or price word, or at the path's end
  /\b(?:text|sms|txt)\s+(?:me|us)\s+(?:\w+\s+){0,2}(?:tickets?|tix|book|booking|bookings|buy|order|orders|reserve|reservations?|prices?|info|details|number)\b|\b(?:sms|txt)\s+(?:me|us)\b/i,
  // a payment app or gift card, unless it names a venue ("PayPal Park")
  /\b(?:venmo|paypal|revolut|bizum|mbway|mb way|zelle|cashapp|cash app|western union|moneygram)\b(?!\s+(?:park|arena|stadium|center|centre|field|theat(?:er|re)|hall)\b)|\bgift ?cards?\b/i,
  /\breply\s+(?:yes|y|ok|with)\b|\bto confirm\b|\b(?:verify|confirm|update)\s+(?:your|ur)\b|\blog ?in to\b/i,
];

/**
 * T-289 r2: "bitcoin" right next to one of these is a topic ("bitcoin
 * conference", "the bitcoin museum"); anywhere else a bare "bitcoin" in a
 * path is refused, as on main ("bitcoin-tickets", "bitcoin-accepted").
 */
const BITCOIN_TOPIC =
  /\bbitcoin\s+(?=(?:conference|show|museum|summit|meetup|expo|week|festival|documentary)\b)|(?<=\b(?:conference|show|museum|summit|meetup|expo|week|festival|documentary)\s+)bitcoin\b/gi;

/** T-289 r3: a money word anywhere in the path: no "bitcoin" in it is a topic. */
const BITCOIN_NOT_TOPIC =
  /\b(?:wallets?|donat(?:e|es|ion|ions)|deposits?|send(?:ing)?|buy(?:ing)?|tickets?|tix|checkout|pay(?:ment|ments|ing)?|address(?:es)?|transfers?|cash)\b/i;

/**
 * T-289 r2: a coin wallet address in a path: bech32 (`bc1…`) or a legacy
 * base58 address (`1…`/`3…`, 26 to 35 characters, mixed case, never a 0, O,
 * I or l), so a hex ticket id or an all-lowercase order slug still links.
 */
function walletAddress(words: string): boolean {
  return words
    .split(/\s+/)
    .some(
      (w) =>
        /^bc1[ac-hj-np-z02-9]{25,59}$/i.test(w) ||
        (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(w) && /[A-Z]/.test(w) && /[a-z]/.test(w)),
    );
}

/** Whether a link's path reads as an instruction or a payment ask (r3 S3). */
export function pathRefused(url: string): boolean {
  const words = pathWords(url);
  if (PAYMENT_PATH.some((re) => re.test(words)) || walletAddress(words)) return true;
  // T-289 r2: only a topic "bitcoin" is spared the reply screen's payment_app hit
  // r3: and only when no money word is anywhere in the path ("bitcoin-week-wallet")
  const spared = BITCOIN_NOT_TOPIC.test(words) ? words : words.replace(BITCOIN_TOPIC, ' ');
  return replyWithholdPattern(spared) !== undefined;
}

export interface VerifiedSeller {
  /** The allowlist's own spelling of the seller's name. */
  readonly label: string;
  /** The code-screened link from this turn's results. */
  readonly url: string;
  /** Only when the linked page's own text this turn states it. */
  readonly price?: Money;
  readonly resale: boolean;
  /**
   * The linked page's own title and cited text this turn (page words, never
   * sent): read by the T-277 family check next to the seller line (r3 S5).
   */
  readonly pageText: string;
}

/** Longest page text handed to the family check per seller. */
const PAGE_TEXT_MAX = 300;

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
      // r3 (S3): a path that reads as a payment, DM or card ask is never a link
      if (url !== undefined && pathRefused(url)) url = undefined;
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
      pageText: [...new Set(pageTexts.map((t) => t.trim()).filter((t) => t.length > 0))]
        .join(' | ')
        .slice(0, PAGE_TEXT_MAX),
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
    // r3 (S2): every result's URL path too, read as words ("/e/18-plus-night-1")
    const paths = [
      ...opts.sources.citations.map((c) => pathWords(c.url)),
      ...opts.sources.results.map((r) => pathWords(r.url)),
    ];
    // the ask, the model's own words (its kind and seller names too) and every page this turn
    if (
      restrictedEvent(
        [opts.ask, raw, ...(kind !== undefined ? [kind] : []), ...pageTexts, ...paths],
        hosts,
      )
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
