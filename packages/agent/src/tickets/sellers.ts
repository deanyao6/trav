/**
 * T-243: where a ticket link may point, decided by code. Pure.
 *
 * A link goes out only when (1) this turn's web search itself returned the
 * URL (a citation or a result; never a URL the model wrote), (2) its host is
 * a known ticket seller on `TICKET_SELLERS` or passes the official-site
 * pattern (`officialHostFor`), and (3) it survives `safeTicketUrl`: https
 * only, no credentials, no port, no IP or punycode host, plain path
 * characters, length cap, and with the query string, fragment and path
 * parameters removed (so tracking and affiliate parameters never go out).
 * Trav never adds an affiliate code.
 */

export interface TicketSeller {
  /** How Trav names it in chat (the seller's own spelling). */
  readonly name: string;
  /** Registrable hosts; a subdomain of one counts (`www.`, `m.`, `tickets.`). */
  readonly hosts: readonly string[];
  /** Folded names the model may use for it (letters and digits only). */
  readonly aliases: readonly string[];
}

/**
 * Well-known primary sellers and resale marketplaces (T-243). Viagogo is left
 * out on purpose (repeated consumer-protection findings in the UK and EU);
 * shorteners and link hubs can never be here.
 */
export const TICKET_SELLERS: readonly TicketSeller[] = [
  {
    name: 'Ticketmaster',
    hosts: [
      'ticketmaster.com',
      'ticketmaster.co.uk',
      'ticketmaster.ie',
      'ticketmaster.es',
      'ticketmaster.de',
      'ticketmaster.fr',
      'ticketmaster.nl',
      'ticketmaster.be',
      'ticketmaster.ca',
      'ticketmaster.com.mx',
      'ticketmaster.com.au',
    ],
    aliases: ['ticketmaster'],
  },
  {
    name: 'SeatGeek',
    hosts: ['seatgeek.com'],
    aliases: ['seatgeek'],
  },
  {
    name: 'StubHub',
    hosts: ['stubhub.com', 'stubhub.co.uk', 'stubhub.ie', 'stubhub.ca'],
    aliases: ['stubhub'],
  },
  { name: 'AXS', hosts: ['axs.com'], aliases: ['axs'] },
  {
    name: 'Eventbrite',
    hosts: ['eventbrite.com', 'eventbrite.co.uk', 'eventbrite.es', 'eventbrite.pt'],
    aliases: ['eventbrite'],
  },
  { name: 'DICE', hosts: ['dice.fm'], aliases: ['dice', 'dicefm'] },
  { name: 'See Tickets', hosts: ['seetickets.com'], aliases: ['seetickets'] },
  { name: 'Live Nation', hosts: ['livenation.com'], aliases: ['livenation'] },
  { name: 'Vivid Seats', hosts: ['vividseats.com'], aliases: ['vividseats'] },
  { name: 'TicketSwap', hosts: ['ticketswap.com'], aliases: ['ticketswap'] },
  { name: 'Ticketline', hosts: ['ticketline.sapo.pt'], aliases: ['ticketline'] },
  { name: 'BOL', hosts: ['bol.pt'], aliases: ['bol', 'bolpt'] },
  { name: 'Entradas.com', hosts: ['entradas.com'], aliases: ['entradas', 'entradascom'] },
  { name: 'Fever', hosts: ['feverup.com'], aliases: ['fever', 'feverup'] },
  { name: 'Tiqets', hosts: ['tiqets.com'], aliases: ['tiqets'] },
];

/** The longest link Trav sends (characters). */
export const TICKET_LINK_MAX = 150;

/** Hosts that hide where a link goes, or are link hubs: never a ticket link. */
const NEVER_HOSTS: readonly string[] = [
  'bit.ly',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
  'rb.gy',
  'tiny.cc',
  'lnkd.in',
  't.ly',
  's.id',
  'linktr.ee',
  'qrco.de',
  'viagogo.com',
  'google.com',
  'bing.com',
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'tiktok.com',
  'reddit.com',
  'wa.me',
  'whatsapp.com',
  'telegram.me',
  't.me',
];

/** Second-level labels of a public suffix with two parts (`co.uk`, `com.au`, `sapo.pt` is not one). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'gob', 'or', 'ne']);

/** Whether `host` is `of` or a subdomain of it. */
export function hostIs(host: string, of: string): boolean {
  return host === of || host.endsWith(`.${of}`);
}

/** The seller on the allowlist that serves `host`, if any. */
export function sellerForHost(host: string): TicketSeller | undefined {
  return TICKET_SELLERS.find((s) => s.hosts.some((h) => hostIs(host, h)));
}

function foldName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** The seller on the allowlist the model's name for it means, if any. */
export function sellerForName(name: string): TicketSeller | undefined {
  const f = foldName(name);
  if (f.length === 0) return undefined;
  return TICKET_SELLERS.find((s) => s.aliases.includes(f));
}

/**
 * The URL as Trav would send it, or undefined when it may not go out:
 * `https://host/path` only, never credentials, a port, an IP or punycode
 * host, odd path characters, or anything over `TICKET_LINK_MAX`. The query
 * string, fragment and `;params` are always dropped.
 */
export function safeTicketUrl(raw: string): string | undefined {
  if (raw.length > 2000) return undefined;
  // characters a URL parser would quietly percent-encode are refused, not cleaned
  if (/[\s<>"'`\\{}|^]/.test(raw.trim())) return undefined;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:') return undefined;
  if (u.username !== '' || u.password !== '') return undefined;
  if (u.port !== '') return undefined;
  const host = u.hostname.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/.test(host)) return undefined;
  if (!host.includes('.') || host.includes('..')) return undefined;
  if (/^[\d.]+$/.test(host) || host.split('.').some((l) => l.startsWith('xn--'))) return undefined;
  const bare = host.replace(/^www\./, '');
  if (NEVER_HOSTS.some((h) => hostIs(bare, h))) return undefined;
  const path = u.pathname.replace(/;[^/]*/g, '').replace(/\/{2,}/g, '/');
  if (!/^[A-Za-z0-9\-._~/%]*$/.test(path)) return undefined;
  if (/%(?![0-9A-Fa-f]{2})/.test(path)) return undefined;
  const clean = path === '/' ? '' : path.replace(/\/$/, '');
  const out = `https://${host}${clean}`;
  return out.length <= TICKET_LINK_MAX ? out : undefined;
}

/** The host Trav compares (lowercase, no `www.`); undefined when the URL does not parse. */
export function hostOfUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** Labels of a host without its public suffix (`ticketing.slbenfica.pt` → `ticketing`, `slbenfica`). */
function ownLabels(host: string): string[] {
  const labels = host.split('.');
  if (labels.length < 2) return [];
  const drop =
    labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 2 : 1;
  return labels.slice(0, -drop);
}

/** Words that never appear in an official site's own domain name: resale, ticket-shop and lure words. */
const NOT_OFFICIAL =
  /ticket|tix|seat|resale|resell|reseller|exchange|official|cheap|deal|discount|promo|secure|verify|login|account|pay|bonus|free|gift|win|offer|outlet|hub|swap|vip|book/;

/** Generic words in a seller name that say nothing about which site it is. */
const GENERIC_NAME_WORDS = new Set([
  'official',
  'site',
  'website',
  'web',
  'page',
  'club',
  'team',
  'store',
  'shop',
  'ticket',
  'tickets',
  'office',
  'box',
  'online',
  'the',
  'and',
  'stadium',
  'arena',
  'venue',
  'football',
  'futbol',
  'futebol',
  'sport',
  'sports',
  'museum',
  'museu',
  'museo',
  'theatre',
  'theater',
  'teatro',
  'from',
  'with',
]);

/** The name words (4+ letters, not generic) an official host must carry. */
export function officialNameTokens(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !GENERIC_NAME_WORDS.has(w));
}

/**
 * The official-site pattern (T-243): a host this turn's search returned that
 * is no marketplace on the allowlist and no host on the never list, whose own
 * registrable label carries a word of the seller name the model gave
 * ("Benfica" → `slbenfica.pt`, `ticketing.slbenfica.pt`), has no resale or
 * lure word ("benfica-tickets-official.com" fails) and at most one hyphen. A
 * name only on a subdomain never passes ("benfica.blogspot.com"; also the
 * real `museupicasso.bcn.cat`, which then gets no official link: fail closed).
 * Residual, accepted and documented: a look-alike domain with a clean name
 * ("benficaclub.com") that the search returned and the model called official.
 */
export function officialHostMatches(host: string, name: string): boolean {
  const bare = host.replace(/^www\./, '');
  if (sellerForHost(bare) !== undefined) return false;
  if (NEVER_HOSTS.some((h) => hostIs(bare, h))) return false;
  const labels = ownLabels(bare);
  const registrable = labels.at(-1);
  if (registrable === undefined || registrable.length < 3) return false;
  if (NOT_OFFICIAL.test(registrable)) return false;
  if ((registrable.match(/-/g) ?? []).length > 1) return false;
  const tokens = officialNameTokens(name);
  if (tokens.length === 0) return false;
  // the name is in the registrable label itself: "benfica.blogspot.com" or
  // "benfica-tickets.example.com" never pass on a subdomain alone
  return tokens.some((t) => registrable.replace(/-/g, '').includes(t));
}
