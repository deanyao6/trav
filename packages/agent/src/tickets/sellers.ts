/**
 * T-243: where a ticket link may point, decided by code. Pure.
 *
 * A link goes out only when (1) this turn's web search itself returned the
 * URL (a citation or a result; never a URL the model wrote), (2) its host is
 * a seller on `TICKET_SELLERS` (r2: nothing else, ever; no "official site"
 * guess from a domain name), and (3) it survives `safeTicketUrl`: https only,
 * no credentials, no port, no IP or punycode host, plain path characters, no
 * encoded slash or colon, no redirect-style segment, a real page (never a
 * bare homepage), a length cap, and with the query string, fragment and path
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
  /**
   * A resale marketplace (fans reselling, prices set by the seller, not the
   * organiser): labelled "(resale)" in chat, listed after primary sellers,
   * and left out entirely for football matches (many clubs cancel resold
   * tickets).
   */
  readonly resale: boolean;
}

/**
 * Well-known primary sellers and resale marketplaces (T-243). Viagogo is left
 * out on purpose (repeated consumer-protection findings in the UK and EU);
 * shorteners and link hubs can never be here. Resale (r2): StubHub, Vivid
 * Seats, TicketSwap, and SeatGeek (a marketplace for most events; a link
 * cannot tell its primary listings apart, so it is always labelled resale).
 * Ticketmaster's own resale pages share its hosts; it is listed as primary.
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
    resale: false,
  },
  { name: 'AXS', hosts: ['axs.com'], aliases: ['axs'], resale: false },
  {
    name: 'Eventbrite',
    hosts: ['eventbrite.com', 'eventbrite.co.uk', 'eventbrite.es', 'eventbrite.pt'],
    aliases: ['eventbrite'],
    resale: false,
  },
  { name: 'DICE', hosts: ['dice.fm'], aliases: ['dice', 'dicefm'], resale: false },
  { name: 'See Tickets', hosts: ['seetickets.com'], aliases: ['seetickets'], resale: false },
  { name: 'Live Nation', hosts: ['livenation.com'], aliases: ['livenation'], resale: false },
  { name: 'Ticketline', hosts: ['ticketline.sapo.pt'], aliases: ['ticketline'], resale: false },
  { name: 'BOL', hosts: ['bol.pt'], aliases: ['bol', 'bolpt'], resale: false },
  {
    name: 'Entradas.com',
    hosts: ['entradas.com'],
    aliases: ['entradas', 'entradascom'],
    resale: false,
  },
  { name: 'Fever', hosts: ['feverup.com'], aliases: ['fever', 'feverup'], resale: false },
  { name: 'Tiqets', hosts: ['tiqets.com'], aliases: ['tiqets'], resale: false },
  { name: 'SeatGeek', hosts: ['seatgeek.com'], aliases: ['seatgeek'], resale: true },
  {
    name: 'StubHub',
    hosts: ['stubhub.com', 'stubhub.co.uk', 'stubhub.ie', 'stubhub.ca'],
    aliases: ['stubhub'],
    resale: true,
  },
  { name: 'Vivid Seats', hosts: ['vividseats.com'], aliases: ['vividseats'], resale: true },
  { name: 'TicketSwap', hosts: ['ticketswap.com'], aliases: ['ticketswap'], resale: true },
];

/** The longest link Trav sends (characters). */
export const TICKET_LINK_MAX = 150;

/** Hosts that hide where a link goes, or are link hubs: never a ticket link. */
const NEVER_HOSTS: readonly string[] = [
  'bit.ly',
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
  'x.com',
  'wa.me',
  't.me',
];

/**
 * Names that are never a ticket link on any domain ending (r2): `viagogo.pt`
 * and `google.co.uk` as much as `viagogo.com`. Matched on the registrable
 * label (the part before the public suffix).
 */
const NEVER_LABELS: ReadonlySet<string> = new Set([
  'viagogo',
  'google',
  'bing',
  'yahoo',
  'duckduckgo',
  'facebook',
  'instagram',
  'twitter',
  'tiktok',
  'reddit',
  'youtube',
  'pinterest',
  'whatsapp',
  'telegram',
  'bitly',
  'tinyurl',
  'linktree',
]);

/** Second-level labels of a two-part public suffix (`co.uk`, `com.au`). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'gob', 'or', 'ne']);

/** The registrable label of a host (`www.viagogo.co.uk` → `viagogo`). */
export function registrableLabel(host: string): string | undefined {
  const labels = host.toLowerCase().split('.');
  if (labels.length < 2) return undefined;
  const drop =
    labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 2 : 1;
  return labels.at(-1 - drop);
}

/** Whether a host may never carry a ticket link (shortener, hub, search, social, viagogo). */
export function neverHost(host: string): boolean {
  const bare = host.toLowerCase().replace(/^www\./, '');
  if (NEVER_HOSTS.some((h) => hostIs(bare, h))) return true;
  const label = registrableLabel(bare);
  return label !== undefined && NEVER_LABELS.has(label);
}

/** Path segments that bounce somewhere else (r2): never linked. */
const REDIRECT_SEGMENT = /^(?:redirect|redir|out|outbound|go|r|click|away|exit|track|tracking)$/i;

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
 * host, odd path characters, an encoded slash, colon, backslash or dot
 * (r2), a redirect-style segment (`/redirect`, `/out`, `/go`, `/r/`,
 * `/click`), a bare homepage (an empty or `/` path once cleaned: r2, so
 * `https://www.stubhub.com/?event=4123` is no link), or anything over
 * `TICKET_LINK_MAX`. The query string, fragment and `;params` are always
 * dropped.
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
  if (neverHost(host)) return undefined;
  const path = u.pathname.replace(/;[^/]*/g, '').replace(/\/{2,}/g, '/');
  if (!/^[A-Za-z0-9\-._~/%]*$/.test(path)) return undefined;
  if (/%(?![0-9A-Fa-f]{2})/.test(path)) return undefined;
  // r2: an encoded slash, colon, backslash or dot hides where the path goes
  if (/%(?:2f|3a|5c|2e)/i.test(path)) return undefined;
  const clean = path.replace(/\/+$/, '');
  // r2: a homepage is no ticket page
  if (clean.length === 0) return undefined;
  if (clean.split('/').some((seg) => REDIRECT_SEGMENT.test(seg))) return undefined;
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
