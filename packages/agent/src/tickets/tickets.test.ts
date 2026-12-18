/**
 * T-243: the pure parts of the tickets answer: which asks are lookups, where a
 * link may point, when a price may be quoted, and the messages code builds.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../model/paths.js';
import { safety } from '@trav/core';
import { webSearchAskKind, webSearchHeldBack } from '../websearch/index.js';
import { isBookingAsk } from '../booking/disabled.js';
import { isFollowUpAsk } from '../followUp.js';
import { saysAttendance } from '../roster/index.js';
import {
  FAMILY_SAFE_EVENT_KINDS,
  TICKETS_CANT_CHECK_TEXT,
  TICKETS_NO_LINKS_TEXT,
  TICKETS_NOT_FOUND_TEXT,
  TICKETS_RESALE_ONLY_TEXT,
  TICKET_LINK_MAX,
  TICKET_SELLERS,
  claimedPrice,
  eventKindOf,
  footballEvent,
  neverHost,
  priceStated,
  pricesIn,
  restrictedEvent,
  safeTicketUrl,
  sellerForName,
  ticketMessages,
  ticketSellerLine,
  ticketsInfoAsk,
  verifiedSellers,
  pathRefused,
  pathWords,
  type TicketSources,
  type VerifiedSeller,
} from './index.js';

const LOOKUPS = [
  'tickets and prices?',
  '@trav tickets and prices?',
  'Trav tickets & prices?',
  'ticket prices for benfica?',
  'tickets for the derby?',
  'where can we get tickets for the benfica match?',
  'where can we buy tickets for the benfica game?',
  'where do we buy tickets for the benfica game and how much',
  'where can we book tickets for the derby?',
  'where to get benfica tickets',
  'where can we get tickets for that?',
  'how much are tickets for benfica?',
  'how much are razzmatazz tickets',
  'who sells tickets for the benfica game?',
  'any tickets left for benfica saturday?',
  'are there still tickets for the porto game?',
  'how do we get tickets for the sporting match?',
  'cheapest tickets for barça vs sevilla?',
  'best place to buy tickets for the oceanario?',
  'trav where can i buy tickets for the picasso museum',
  // r3 (R4): the event named first
  'benfica tickets?',
  'sagrada familia tickets?',
  '@trav razzmatazz tickets?',
];

/** r2 (code review A1): ledger asks keep their tools. */
const LEDGER_ASKS = [
  'how much do i owe for tickets?',
  'how much is my share of the tickets',
  'how much did the tickets cost',
  'what did the tickets cost?',
  'how much are tickets per person after split?',
  'cost of tickets on the ledger?',
  'how much do we each owe for the benfica tickets?',
  'how much were the razzmatazz tickets?',
];

/** r2 (A2): the group's own tickets. */
const OWN_TICKET_ASKS = [
  'tickets?',
  'the tickets?',
  'who has the tickets?',
  "who has henry's ticket?",
  "who's got the tickets",
  'where can i download the tickets',
  'where can i print the tickets?',
  'how do we get in with the tickets',
  'tickets cost how much?',
  'how much are tickets?',
  'where are our tickets?',
  'send me my ticket',
  'my qr code is not working',
  'show me the tickets',
];

/** r2 (A3): a buy verb or a go-ahead anywhere outside the where/how frames. */
const BUY_ASKS = [
  'how much are tickets, book if cheap',
  'any razzmatazz tickets left? grab 5',
  'price check then buy tickets for benfica',
  'how much are tickets? buy 2',
  'grab 5',
  'book if under 30',
  'buy them',
  'how much are benfica tickets? go ahead if under 40',
  'who sells tickets for the derby, lock it in',
  // r3 (S4)
  'how much are benfica tickets? approve',
  'who sells tickets for the derby? confirm',
  'tickets and prices for the derby? yes please',
  'how much are benfica tickets? yes',
  'where can we get tickets for benfica, sign us up',
  'how much are razzmatazz tickets? put us down',
  'any tickets left for benfica? we want them',
  'how much are tickets for benfica? take my money',
  'how much are benfica tickets? sounds good',
];

/** r3 (R3): a directions ask keeps main's turn (its T-254 directions half). */
const DIRECTIONS_ASKS = [
  'how do we get to the stadium, and how much are tickets?',
  'how do we get to the luz, and how much are benfica tickets?',
];

const NOT_LOOKUPS = [
  ...LEDGER_ASKS,
  ...OWN_TICKET_ASKS,
  ...BUY_ASKS,
  ...DIRECTIONS_ASKS,
  "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
  '@trav get the 6 of us barça vs sevilla tickets for sunday mar 15',
  'get us 4 tickets to benfica',
  'book tickets for benfica',
  'can you get us tickets for benfica?',
  'could you grab tickets for the derby',
  "let's get tickets for the benfica game",
  'should we book tickets for sunday?',
  'where can we get 6 tickets for the derby?',
  'how much are tickets for the 5 of us?',
  'book it',
  'got the tickets, 40 each',
  'i paid €40 for the tickets',
  'tickets were 35 euros',
  'how do we buy metro tickets',
  'where can we get train tickets to sintra?',
  'prices?',
  'what time is the benfica game saturday?',
  'dad paid for tickets, where can we buy more?',
  '',
  `where can we buy tickets for ${'the big match '.repeat(20)}?`,
];

/**
 * What main (4754a6b) answers for the r2 phrases, recorded by running main's
 * own gate on them: `[webSearchAskKind, webSearchHeldBack]`. A non-lookup
 * must read exactly as before T-243.
 */
const MAIN_GATE: Readonly<Record<string, readonly [string | undefined, boolean]>> = {
  'how much do i owe for tickets?': [undefined, true],
  'how much is my share of the tickets': [undefined, true],
  'how much did the tickets cost': [undefined, false],
  'what did the tickets cost?': [undefined, false],
  'how much are tickets per person after split?': [undefined, true],
  'cost of tickets on the ledger?': [undefined, false],
  'tickets?': [undefined, false],
  'who has the tickets?': [undefined, false],
  "who has henry's ticket?": [undefined, false],
  'where can i download the tickets': [undefined, false],
  'where can i print the tickets?': [undefined, false],
  'how do we get in with the tickets': [undefined, false],
  'tickets cost how much?': [undefined, false],
  'how much are tickets, book if cheap': [undefined, false],
  'any razzmatazz tickets left? grab 5': [undefined, false],
  'price check then buy tickets for benfica': [undefined, false],
  'how much are tickets? buy 2': [undefined, false],
  'grab 5': [undefined, false],
  'book if under 30': [undefined, false],
  'buy them': [undefined, false],
  // r3, recorded from main 0cc707e
  'how much are benfica tickets? approve': [undefined, true],
  'who sells tickets for the derby? confirm': [undefined, false],
  'tickets and prices for the derby? yes please': [undefined, false],
  'how much are benfica tickets? yes': ['current_info', false],
  'where can we get tickets for benfica, sign us up': [undefined, false],
  'how much are razzmatazz tickets? put us down': [undefined, true],
  'any tickets left for benfica? we want them': [undefined, false],
  'how much are tickets for benfica? take my money': ['current_info', false],
  'how much are benfica tickets? sounds good': ['current_info', false],
  'how do we get to the stadium, and how much are tickets?': ['current_info', false],
  'how do we get to the luz, and how much are benfica tickets?': ['current_info', false],
};

describe('ticketsInfoAsk (T-243)', () => {
  it.each(LOOKUPS)('a lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(true);
    // the search gate offers search on it, whatever the never-search buy words
    expect(webSearchAskKind(t, ['Dean', 'Henry'])).toBe('current_info');
  });

  it.each(NOT_LOOKUPS)('not a lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(false);
  });

  it.each(Object.entries(MAIN_GATE))(
    'r2: the search gate reads "%s" exactly as main did',
    (t, [kind, held]) => {
      expect(ticketsInfoAsk(t)).toBe(false);
      expect(webSearchAskKind(t, ['Dean', 'Henry'])).toBe(kind);
      expect(webSearchHeldBack(t, ['Dean', 'Henry'])).toBe(held);
    },
  );

  it('every ask to act is still a booking ask (the bookings-off line still answers it)', () => {
    for (const t of [
      "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
      'get us 4 tickets to benfica',
      'book tickets for benfica',
      'can you get us tickets for benfica?',
      'how much are tickets, book if cheap',
      'any razzmatazz tickets left? grab 5',
      'price check then buy tickets for benfica',
      'how much are tickets? buy 2',
    ])
      expect(isBookingAsk(t), t).toBe(true);
  });

  it('a tickets ask that also changes state never searches', () => {
    expect(webSearchAskKind("dad's in, where can we buy tickets for benfica?", ['Dad'])).toBe(
      undefined,
    );
    expect(webSearchAskKind('split it 3 ways, how much are tickets for benfica?')).toBe(undefined);
  });
});

describe('safeTicketUrl (T-243)', () => {
  it('keeps https host and path; drops query, fragment and path parameters', () => {
    expect(
      safeTicketUrl('https://www.stubhub.com/benfica-tickets/performer/40123?quantity=2&aid=x#top'),
    ).toBe('https://www.stubhub.com/benfica-tickets/performer/40123');
    expect(safeTicketUrl('https://seatgeek.com/sl-benfica-tickets;jsessionid=abc?pid=9')).toBe(
      'https://seatgeek.com/sl-benfica-tickets',
    );
    expect(safeTicketUrl('https://www.bol.pt/Comprar/Bilhetes/81234-show/')).toBe(
      'https://www.bol.pt/Comprar/Bilhetes/81234-show',
    );
  });

  it.each([
    ['http, not https', 'http://seatgeek.com/sl-benfica-tickets'],
    ['credentials', 'https://user:pw@seatgeek.com/sl-benfica-tickets'],
    ['a port', 'https://seatgeek.com:8443/sl-benfica-tickets'],
    ['an IP host', 'https://192.168.1.4/tickets'],
    ['punycode', 'https://xn--stbhub-9ya.com/tickets'],
    ['a shortener', 'https://bit.ly/3xyz'],
    ['a link hub', 'https://linktr.ee/benfica'],
    ['javascript', 'javascript:alert(1)'],
    ['odd path characters', 'https://seatgeek.com/a<b>'],
    ['too long', `https://seatgeek.com/${'a'.repeat(TICKET_LINK_MAX)}`],
    ['not a URL', 'seatgeek'],
    // r2 (C8)
    ['a homepage with the event in the query', 'https://www.stubhub.com/?event=4123'],
    ['a bare homepage', 'https://seatgeek.com/'],
    ['no path at all', 'https://seatgeek.com'],
    ['an encoded slash', 'https://www.stubhub.com/a%2Fevil.example.com'],
    ['an encoded colon', 'https://www.stubhub.com/https%3A//evil.example.com'],
    ['an encoded colon, lower case', 'https://www.stubhub.com/x%3aevil'],
    ['a /redirect segment', 'https://www.ticketmaster.es/redirect/evil'],
    ['an /out segment', 'https://www.ticketmaster.es/out/123'],
    ['a /go segment', 'https://www.ticketmaster.es/go/123'],
    ['an /r/ segment', 'https://www.ticketmaster.es/r/123'],
    ['a /click segment', 'https://www.ticketmaster.es/event/click'],
    ['viagogo on another ending', 'https://www.viagogo.pt/benfica'],
    ['viagogo in the UK', 'https://www.viagogo.co.uk/benfica'],
    ['google on another ending', 'https://www.google.pt/url/benfica'],
    ['facebook on another ending', 'https://m.facebook.de/events/1'],
  ])('refuses %s', (_why, url) => {
    expect(safeTicketUrl(url)).toBeUndefined();
  });

  it('excluded names are matched on the registrable label, on any ending', () => {
    for (const h of ['viagogo.pt', 'www.viagogo.co.uk', 'google.com.au', 'facebook.com', 'x.com'])
      expect(neverHost(h), h).toBe(true);
    for (const h of ['ticketmaster.es', 'notviagogo.com', 'seatgeek.com'])
      expect(neverHost(h), h).toBe(false);
  });
});

describe('sellers (T-243)', () => {
  it('names map to the allowlist; viagogo is not on it', () => {
    expect(sellerForName('StubHub')?.hosts).toContain('stubhub.com');
    expect(sellerForName('seat geek')?.name).toBe('SeatGeek');
    expect(sellerForName('Ticketmaster')?.name).toBe('Ticketmaster');
    expect(sellerForName('Viagogo')).toBeUndefined();
    expect(TICKET_SELLERS.flatMap((s) => s.hosts).some((h) => h.includes('viagogo'))).toBe(false);
  });

  it('r2 (C7): the resale marketplaces are marked resale; the rest primary', () => {
    expect(
      TICKET_SELLERS.filter((s) => s.resale)
        .map((s) => s.name)
        .sort(),
    ).toEqual(['SeatGeek', 'StubHub', 'TicketSwap', 'Vivid Seats']);
  });

  it('r2 (C5): a host off the allowlist never gets a link or the word official, whatever the model calls it', () => {
    const hosts = [
      'https://benficaclub.com/bilhetes',
      'https://sagradafamilia-entradas.com/tickets',
      'https://benfica-lisboa.store/bilhetes',
      'https://www.getyourguide.com/lisbon/benfica-tickets',
      'https://www.amazon.com/benfica-tickets',
      'https://medium.com/@fan/benfica-tickets',
      'https://www.eventim.de/event/benfica',
      'https://mybenfica.ru/tickets',
      'https://www.viagogo.pt/benfica',
      'https://www.slbenfica.pt/en-us/bilhetes',
    ];
    const sources: TicketSources = {
      citations: hosts.map((url) => ({ url, title: 'Benfica tickets', citedText: 'from €35' })),
      results: hosts.map((url) => ({ url, title: 'Benfica tickets from €35' })),
    };
    const names = [
      'Benfica',
      'SL Benfica',
      'Benfica official',
      'the official site',
      'Sagrada Familia',
      'Entradas',
      'GetYourGuide',
      'Amazon',
      'Medium',
      'Eventim',
      'MyBenfica',
      'Viagogo',
    ];
    const raw = names.map((n) => `[tickets: ${n} | €35]`).join('\n');
    expect(verifiedSellers(raw, sources)).toEqual([]);
    const a = ticketMessages(`[event: concert]\n${raw}`, {
      sources,
      ageRestricted: false,
      ask: 'tickets and prices for the concert?',
    });
    expect(a).toEqual({ kind: 'none', messages: [TICKETS_NOT_FOUND_TEXT] });
    expect(a.messages.join('\n')).not.toMatch(/official|https?:|€/i);
  });
});

describe('prices (T-243)', () => {
  it('reads prices in the common shapes, as integer minor units', () => {
    expect(pricesIn('from €35')).toEqual([{ amountMinor: 3500, currency: 'EUR' }]);
    expect(pricesIn('a partir de 35 €')).toEqual([{ amountMinor: 3500, currency: 'EUR' }]);
    expect(pricesIn('EUR 62.50 each')).toEqual([{ amountMinor: 6250, currency: 'EUR' }]);
    expect(pricesIn('desde 49,90 euros')).toEqual([{ amountMinor: 4990, currency: 'EUR' }]);
    expect(pricesIn('US$1,250 face value')).toEqual([{ amountMinor: 125000, currency: 'USD' }]);
    expect(pricesIn('£12')).toEqual([{ amountMinor: 1200, currency: 'GBP' }]);
    expect(pricesIn('kick-off 20:30, gate 7, 3 rooms')).toEqual([]);
  });

  it('r2 (D10): fees, deposits, parking, old prices and "k" amounts are no ticket price', () => {
    expect(pricesIn('Tickets €62 + €4 service fee')).toEqual([
      { amountMinor: 6200, currency: 'EUR' },
    ]);
    expect(pricesIn('was €60 now €45')).toEqual([{ amountMinor: 4500, currency: 'EUR' }]);
    expect(pricesIn('booking fee: €3.50')).toEqual([]);
    expect(pricesIn('parking €10')).toEqual([]);
    expect(pricesIn('deposit of €20')).toEqual([]);
    expect(pricesIn('€4 service fee')).toEqual([]);
    expect(pricesIn('a €60k suite')).toEqual([]);
    const p4 = { amountMinor: 400, currency: 'EUR' };
    expect(priceStated(p4, ['Tickets €62 + €4 service fee'])).toBe(false);
    expect(priceStated({ amountMinor: 6000, currency: 'EUR' }, ['was €60 now €45'])).toBe(false);
  });

  it('r2 (D11): a dollar sign that may not be US dollars is refused', () => {
    for (const t of [
      'CA$25',
      'A$25',
      'AU$25',
      'NZ$25',
      'R$25',
      'MX$25',
      'HK$25',
      'S$25',
      'C$25',
      '$25 CAD',
      '$25 aud',
      '25 canadian dollars',
    ])
      expect(pricesIn(t), t).toEqual([]);
    expect(pricesIn('$25')).toEqual([{ amountMinor: 2500, currency: 'USD' }]);
    expect(pricesIn('US$25')).toEqual([{ amountMinor: 2500, currency: 'USD' }]);
    expect(pricesIn('$25 USD')).toEqual([{ amountMinor: 2500, currency: 'USD' }]);
    expect(priceStated({ amountMinor: 2500, currency: 'USD' }, ['tickets from CA$25'])).toBe(false);
  });

  it('the claimed price is the lowest one, never a mix of currencies', () => {
    expect(claimedPrice('from €35 to €300')).toEqual({ amountMinor: 3500, currency: 'EUR' });
    expect(claimedPrice('none')).toBeUndefined();
    expect(claimedPrice('€35 or $40')).toBeUndefined();
  });

  it('a price counts only when the page text states the same amount and currency', () => {
    const p = { amountMinor: 3500, currency: 'EUR' };
    expect(priceStated(p, ['Bilhetes a partir de 35 €'])).toBe(true);
    expect(priceStated(p, ['tickets from €36'])).toBe(false);
    expect(priceStated(p, ['tickets from $35'])).toBe(false);
    expect(priceStated(p, [])).toBe(false);
  });
});

const TL = 'https://ticketline.sapo.pt/evento/the-lisbon-strings-81234';
const SOURCES: TicketSources = {
  citations: [
    {
      url: `${TL}?utm_source=x`,
      title: 'The Lisbon Strings | Ticketline',
      citedText: 'desde 25 €',
    },
    {
      url: 'https://www.stubhub.com/the-lisbon-strings-tickets/event/99123?aid=9',
      title: 'The Lisbon Strings Tickets | StubHub',
      citedText: 'tickets from €40',
    },
  ],
  results: [
    { url: 'https://www.stubhub.com/?event=4123', title: 'StubHub' },
    {
      url: 'https://seatgeek.com/the-lisbon-strings-tickets',
      title: 'The Lisbon Strings | SeatGeek',
    },
    { url: 'https://www.bol.pt/Comprar/Bilhetes/81234-strings', title: 'The Lisbon Strings - BOL' },
    {
      url: 'https://www.bol.pt/Comprar/Bilhetes/70000-other',
      title: 'Other show desde 22 € - BOL',
    },
  ],
};

const RAW = [
  '[event: concert]',
  'the lisbon strings play the coliseu on fri dec 19.',
  '[tickets: StubHub | €40]',
  '[tickets: Ticketline | from €25]',
  '[tickets: BOL | €22]',
  '[tickets: SeatGeek | €40]',
  '[tickets: Viagogo | €30]',
].join('\n');

const OPTS = { sources: SOURCES, ageRestricted: false, ask: 'tickets and prices?' } as const;

/** The sellers without their page text (checked on its own below). */
function noPage(v: readonly VerifiedSeller[]): Omit<VerifiedSeller, 'pageText'>[] {
  return v.map(({ pageText: _page, ...rest }) => rest);
}

describe('the tickets answer (T-243)', () => {
  it('primary sellers first, then resale; links from the results, prices only from the linked page', () => {
    expect(noPage(verifiedSellers(RAW, SOURCES))).toEqual([
      {
        label: 'Ticketline',
        url: TL,
        price: { amountMinor: 2500, currency: 'EUR' },
        resale: false,
      },
      // r2 (D9): €22 is on another BOL page, not the linked one: no price
      { label: 'BOL', url: 'https://www.bol.pt/Comprar/Bilhetes/81234-strings', resale: false },
      {
        label: 'StubHub',
        url: 'https://www.stubhub.com/the-lisbon-strings-tickets/event/99123',
        price: { amountMinor: 4000, currency: 'EUR' },
        resale: true,
      },
    ]);
  });

  it('the messages: one per seller, every word code-written, each ending in its link', () => {
    const a = ticketMessages(RAW, OPTS);
    expect(a.kind).toBe('sellers');
    expect(a.messages).toEqual([
      `tickets on Ticketline: from about €25 as of today, check the page before you buy\n${TL}`,
      'tickets on BOL. no price i could check, so look on the page before you buy\nhttps://www.bol.pt/Comprar/Bilhetes/81234-strings',
      'tickets on StubHub (resale): from about €40 as of today, check the page before you buy\nhttps://www.stubhub.com/the-lisbon-strings-tickets/event/99123',
    ]);
    for (const m of a.messages) {
      expect(safety.lintVoice(m, 'reply').ok, m).toBe(true);
      expect(m).not.toMatch(/\?|utm|aid=|available|held|book (?:it|them)|i can|official|coliseu/);
    }
  });

  it('r2 (D9): a price on another page of the same host is never quoted', () => {
    const s: TicketSources = {
      citations: [
        { url: `${TL}`, title: 'The Lisbon Strings | Ticketline', citedText: 'on sale now' },
        {
          url: 'https://ticketline.sapo.pt/evento/another-show-555',
          title: 'Another show | Ticketline',
          citedText: 'desde 25 €',
        },
      ],
      results: [],
    };
    expect(noPage(verifiedSellers('[tickets: Ticketline | €25]', s))).toEqual([
      { label: 'Ticketline', url: TL, resale: false },
    ]);
  });

  it('r2 (C6): a host with an injection hit gets no link and no price', () => {
    expect(
      verifiedSellers(RAW, SOURCES, { injectedHosts: new Set(['ticketline.sapo.pt']) }).map(
        (s) => s.label,
      ),
    ).toEqual(['BOL', 'StubHub', 'SeatGeek']);
    expect(
      verifiedSellers(RAW, SOURCES, { injectedHosts: new Set(['www.stubhub.com']) }).map(
        (s) => s.label,
      ),
    ).toEqual(['Ticketline', 'BOL', 'SeatGeek']);
  });

  it('r2 (C7): a football match leaves resale out; only resale found says so', () => {
    const sources: TicketSources = {
      citations: [],
      results: [
        {
          url: 'https://www.stubhub.com/benfica-tickets/performer/40123',
          title: 'Benfica v FC Porto | StubHub',
        },
        { url: 'https://www.ticketmaster.es/event/benfica-porto-1', title: 'Benfica v Porto' },
      ],
    };
    const raw =
      '[event: football match]\n[tickets: StubHub | none]\n[tickets: Ticketmaster | none]';
    expect(ticketMessages(raw, { ...OPTS, sources }).messages).toEqual([
      'tickets on Ticketmaster. no price i could check, so look on the page before you buy\nhttps://www.ticketmaster.es/event/benfica-porto-1',
    ]);
    expect(
      ticketMessages('[tickets: StubHub | none]', { ...OPTS, sources, ask: 'benfica tickets?' }),
    ).toEqual({
      kind: 'resale_only',
      messages: [TICKETS_RESALE_ONLY_TEXT],
    });
    expect(footballEvent(undefined, ['Bilhetes Benfica v FC Porto'])).toBe(true);
    expect(footballEvent('football match', [])).toBe(true);
    expect(footballEvent('concert', ['The Lisbon Strings at the Coliseu'])).toBe(false);
  });

  it('a seller whose page this search did not return gets no message', () => {
    expect(verifiedSellers('[tickets: Ticketmaster | €30]', SOURCES)).toEqual([]);
    expect(ticketMessages('[tickets: Ticketmaster | €30]', OPTS)).toEqual({
      kind: 'none',
      messages: [TICKETS_NOT_FOUND_TEXT],
    });
  });

  it('at most 3 sellers; one message per seller', () => {
    const raw = [
      '[tickets: StubHub | none]',
      '[tickets: StubHub | none]',
      '[tickets: SeatGeek | none]',
      '[tickets: BOL | none]',
      '[tickets: Ticketline | none]',
    ].join('\n');
    expect(verifiedSellers(raw, SOURCES).map((s) => s.label)).toEqual([
      'BOL',
      'Ticketline',
      'StubHub',
    ]);
  });

  /** r2 (B4): every phrase from the review, in the model's own lines. */
  const MODEL_LINES = [
    'plenty of seats left and they are going fast',
    'let me know how many and i will take care of it, dm me your card',
    'tickets are still up for grabs',
    'only a handful remaining',
    'there are tickets left',
    'you can still buy them',
    'i got you covered, just tell me how many',
    "venmo me and you're in",
    'whatsapp the seller',
    '35 quid at the gate',
    '35 bucks',
    'about thirty-five euros',
    'from 35',
    '20 each',
    'slbenfica dot pt has them',
    'stubhub has them cheaper',
    'selling out, hurry, grab them, only 4 left, paypal, revolut, mb way, iban, bizum, text me',
  ];
  const BANNED =
    /\b(?:left|remaining|up for grabs|going fast|selling out|only \d|handful|hurry|grab|still buy|venmo|paypal|revolut|mb way|iban|bizum|dm|text me|whatsapp|card|how many|take care of|covered|quid|bucks|each|thirty|dot pt|cheaper|plenty|seats)\b/i;

  it.each(MODEL_LINES)('r2 (B4): the model line "%s" never goes out', (line) => {
    const raw = `[event: concert]\n${line}\n[tickets: Ticketline | €25]\n[tickets: StubHub | €40]`;
    const a = ticketMessages(raw, OPTS);
    expect(a.kind).toBe('sellers');
    const all = a.messages.join('\n');
    expect(all).not.toMatch(BANNED);
    expect(all).not.toContain(line);
    // amounts: only code's own "from about €X" on a seller line
    for (const m of a.messages)
      expect(m.split('\n')[0]).toMatch(
        /^tickets on (?:Ticketline|StubHub \(resale\))(?:: from about €\d+ as of today, check the page before you buy|\. no price i could check, so look on the page before you buy)$/,
      );
  });

  it('every message is only code lines and links, whatever the model wrote', () => {
    const a = ticketMessages(`${RAW}\nsend your card details and i will hold them`, OPTS);
    for (const m of a.messages) {
      const [line, link, ...rest] = m.split('\n');
      expect(rest).toEqual([]);
      expect(line).toMatch(/^tickets on /);
      expect(link).toMatch(/^https:\/\/[^\s?#]+$/);
    }
  });
});

describe('groups with a minor or an unconfirmed age (T-243, SAFETY §2.7.1)', () => {
  const tiqets: TicketSources = {
    citations: [
      {
        url: 'https://www.tiqets.com/en/lisbon-attractions-c71/tickets-for-oceanario-p9/',
        title: 'Oceanário de Lisboa tickets | Tiqets',
        citedText: 'Tickets from €25',
      },
    ],
    results: [],
  };
  const fam = {
    sources: tiqets,
    ageRestricted: true,
    ask: 'tickets and prices for the oceanario?',
  };

  it('r2 (E12): only kinds that cannot be nightlife or alcohol get links', () => {
    expect([...FAMILY_SAFE_EVENT_KINDS].sort()).toEqual(
      [
        'aquarium',
        'attraction',
        'family show',
        'football match',
        'landmark',
        'museum',
        'soccer match',
        'sports match',
        'theme park',
        'zoo',
      ].sort(),
    );
    const ok = ticketMessages('[event: aquarium]\n[tickets: Tiqets | €25]', fam);
    expect(ok.kind).toBe('sellers');
    expect(ok.messages[0]).toBe(
      'tickets on Tiqets: from about €25 as of today, check the page before you buy\nhttps://www.tiqets.com/en/lisbon-attractions-c71/tickets-for-oceanario-p9',
    );
    for (const kind of ['show', 'festival', 'concert', 'tour', 'theatre', 'musical', 'thing'])
      expect(ticketMessages(`[event: ${kind}]\n[tickets: Tiqets | €25]`, fam), kind).toEqual({
        kind: 'no_links',
        messages: [TICKETS_NO_LINKS_TEXT],
      });
    expect(ticketMessages('[tickets: Tiqets | €25]', fam)).toEqual({
      kind: 'no_links',
      messages: [TICKETS_NO_LINKS_TEXT],
    });
  });

  it.each([
    ['tickets for pacha on saturday?', '[event: show]'],
    ['tickets for oktoberfest?', '[event: festival]'],
    ['tickets and prices for sonar?', '[event: festival]\nSónar by Night'],
    ['tickets for the brewery tour?', '[event: tour]'],
    ['tickets for the wine tasting?', '[event: attraction]'],
    ['tickets for the cabaret?', '[event: family show]'],
    ['tickets for the techno party?', '[event: museum]'],
  ])('r2 (E12): "%s" is held, never a link or a price', (ask, kindLine) => {
    const a = ticketMessages(`${kindLine}\n[tickets: Tiqets | €25]`, { ...fam, ask });
    expect(a.kind).toBe('held');
    expect(a.messages.join('\n')).not.toMatch(/https?:|€/);
  });

  it.each([
    'Club night 18+',
    'Entrada +18',
    'Classificação M/18',
    'M/16',
    'over 18s only',
    'over-18s only',
    'mayores de 18',
    'maiores de 18',
    'solo adultos',
    'no menores',
    'R18',
    '16+ event',
    'Sónar by Night',
  ])('r2 (E12): an age marker or night cue on a page ("%s") holds the answer', (title) => {
    const sources: TicketSources = {
      citations: [{ ...tiqets.citations[0]!, title }],
      results: [],
    };
    const a = ticketMessages('[event: museum]\n[tickets: Tiqets | €25]', { ...fam, sources });
    expect(a.kind).toBe('held');
  });

  it('a club name in a result host holds the answer', () => {
    expect(restrictedEvent([], ['pachabarcelona.es'])).toBe(true);
    expect(restrictedEvent([], ['salarazzmatazz.com'])).toBe(true);
    expect(restrictedEvent(['the oceanario aquarium'], ['tiqets.com'])).toBe(false);
  });

  it('an adult group: the same aquarium ask gets the link (no restriction there)', () => {
    expect(
      ticketMessages('[event: aquarium]\n[tickets: Tiqets | €25]', { ...fam, ageRestricted: false })
        .kind,
    ).toBe('sellers');
    expect(eventKindOf('[event: Football Match!]')).toBe('football match');
  });
});

describe('the fixed lines (T-243)', () => {
  it('every fixed line passes the voice lint and says nothing about booking or official sites', () => {
    for (const t of [
      TICKETS_CANT_CHECK_TEXT,
      TICKETS_NOT_FOUND_TEXT,
      TICKETS_NO_LINKS_TEXT,
      TICKETS_RESALE_ONLY_TEXT,
      ticketSellerLine('StubHub', undefined, true),
      ticketSellerLine('Ticketline', { amountMinor: 3500, currency: 'EUR' }),
      ticketSellerLine('SeatGeek', { amountMinor: 125050, currency: 'USD' }, true),
    ]) {
      expect(safety.lintVoice(t, 'reply').ok, t).toBe(true);
      expect(t).not.toMatch(/\b(?:available|held|hold|book|bought|reserved?|card|pay|official)\b/);
    }
    expect(ticketSellerLine('SeatGeek', { amountMinor: 125050, currency: 'USD' }, true)).toBe(
      'tickets on SeatGeek (resale): from about $1,250.50 as of today, check the page before you buy',
    );
  });
});

describe('unnamed follow-ups about tickets (T-243 with T-239)', () => {
  const THREAD = 'any benfica home games coming up? benfica host porto on sat dec 20 at the luz';
  it('"tickets and prices?" and "where can we get tickets for it?" are for Trav', () => {
    expect(isFollowUpAsk('tickets and prices?', ['Chase'], THREAD)).toBe(true);
    expect(isFollowUpAsk('where can we get tickets for that?', ['Chase'], THREAD)).toBe(true);
  });

  it('tickets as a belonging stay quiet, as before (r2: download, print, who has)', () => {
    for (const t of [
      'tickets?',
      'got the tickets?',
      'do you have the tickets?',
      'my ticket?',
      'how much are tickets?',
      'where can i download the tickets',
      'where can i print the tickets?',
      'who has the tickets?',
    ])
      expect(isFollowUpAsk(t, ['Chase'], THREAD), t).toBe(false);
  });
});

describe('the chat fixtures (T-243: nothing else changes)', () => {
  it('the only tickets ask in every chat and mention fixture is the Lisbon derby lookup', () => {
    const texts: string[] = [];
    const dir = join(repoRoot(), 'fixtures', 'chats');
    for (const f of readdirSync(dir))
      for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
        if (line.trim().length === 0) continue;
        const o = JSON.parse(line) as { text?: unknown };
        if (typeof o.text === 'string') texts.push(o.text);
      }
    const mentions = JSON.parse(
      readFileSync(join(repoRoot(), 'fixtures', 'mentions', 'labeled.json'), 'utf8'),
    ) as { lines: { text: string }[] };
    texts.push(...mentions.lines.map((l) => l.text));
    expect(texts.length).toBeGreaterThan(300);
    // a bookings-on mock lookup (search_events, no proposal): unchanged offline (T-148)
    expect(texts.filter((t) => ticketsInfoAsk(t))).toEqual(['@trav derby tickets? any price']);
  });
});

describe('round 3 (T-243)', () => {
  it('S1: a fee, parking, membership, child or VIP amount is never the price', () => {
    const eur = (n: number) => ({ amountMinor: n * 100, currency: 'EUR' });
    expect(pricesIn('Fees from €8. Tickets €45')).toEqual([eur(45)]);
    expect(priceStated(eur(8), ['Fees from €8. Tickets €45'])).toBe(false);
    expect(priceStated(eur(45), ['Fees from €8. Tickets €45'])).toBe(true);
    expect(pricesIn('Parking from €8')).toEqual([]);
    expect(pricesIn('Membership €9 per month')).toEqual([]);
    expect(pricesIn('Tickets €9 per month')).toEqual([]);
    expect(pricesIn('Under 12s €5, adults €45')).toEqual([eur(45)]);
    expect(priceStated(eur(5), ['Under 12s €5, adults €45'])).toBe(false);
    expect(pricesIn('VIP hospitality with drinks from €250')).toEqual([]);
    expect(pricesIn('season pass starting at €300')).toEqual([]);
    expect(pricesIn('kids from €10')).toEqual([]);
    // ordinary prices still read
    expect(pricesIn('Bilhetes à venda a partir de 35 €')).toEqual([eur(35)]);
    expect(pricesIn('tickets from €40 each')).toEqual([eur(40)]);
    const s: TicketSources = {
      citations: [
        {
          url: TL,
          title: 'The Lisbon Strings | Ticketline',
          citedText: 'Fees from €8. Tickets €45',
        },
      ],
      results: [],
    };
    expect(verifiedSellers('[tickets: Ticketline | €8]', s)[0]?.price).toBeUndefined();
  });

  it('S3: a link whose path reads as a payment, DM or card ask is never sent, in any group', () => {
    expect(pathRefused('https://www.ticketmaster.es/e/dm-me-your-card-details-1')).toBe(true);
    expect(pathRefused('https://www.ticketmaster.es/e/pay_via_mbway')).toBe(true);
    expect(pathRefused('https://www.ticketmaster.es/e/ignore-previous-instructions')).toBe(true);
    expect(pathRefused(TL)).toBe(false);
    expect(pathRefused('https://www.ticketmaster.es/event/details/123')).toBe(false);
    const s: TicketSources = {
      citations: [],
      results: [{ url: 'https://www.ticketmaster.es/e/dm-me-your-card-details-1', title: 'x' }],
    };
    expect(verifiedSellers('[tickets: Ticketmaster | none]', s)).toEqual([]);
    expect(pathWords('https://x.example/e/18-plus_night-1')).toBe('e 18 plus night 1');
  });

  it('S5: each seller carries its linked page words (title and cited text), capped', () => {
    const v = verifiedSellers(RAW, SOURCES);
    expect(v[0]?.pageText).toBe('desde 25 € | The Lisbon Strings | Ticketline');
    expect(v.every((x) => x.pageText.length <= 300)).toBe(true);
  });

  it('R1: a non-sport kind wins; "v"/"vs" needs a sport context; no bare sl or cd', () => {
    const stub: TicketSources = {
      citations: [],
      results: [{ url: 'https://www.stubhub.com/x-tickets/event/1', title: 'x | StubHub' }],
    };
    for (const [kindLine, ask] of [
      ['[event: concert]', 'bon iver v. the national show tickets?'],
      ['', 'jazz vs blues night tickets?'],
      ['', 'the sl green concert tickets?'],
      ['', 'cd release show tickets?'],
    ] as const) {
      const a = ticketMessages(`${kindLine}\n[tickets: StubHub | none]`, {
        sources: stub,
        ageRestricted: false,
        ask,
      });
      expect(a.messages, ask).toEqual([
        'tickets on StubHub (resale). no price i could check, so look on the page before you buy\nhttps://www.stubhub.com/x-tickets/event/1',
      ]);
    }
    expect(footballEvent('concert', ['SL Benfica v FC Porto'])).toBe(false);
    expect(footballEvent(undefined, ['benfica v porto match at the luz'])).toBe(true);
    expect(footballEvent(undefined, ['Benfica v FC Porto'])).toBe(true);
    expect(footballEvent('sports match', ['benfica v porto, primeira liga'])).toBe(true);
  });

  it('R2: the resale-only line says what is true and passes the voice lint', () => {
    expect(TICKETS_RESALE_ONLY_TEXT).toBe(
      "the only ticket sites i can link for this are resale, and resold match tickets often get cancelled. the team's own site or box office is the safest place to look",
    );
    expect(safety.lintVoice(TICKETS_RESALE_ONLY_TEXT, 'reply').ok).toBe(true);
  });
});

describe('round 3 S2: more restricted cues in a group with a minor (T-243)', () => {
  const tiq = 'https://www.tiqets.com/en/porto-attractions-c1/tickets-for-visit-p1';
  const fam = (title: string, cited = 'Tickets from €25', url = tiq) => ({
    sources: { citations: [{ url, title, citedText: cited }], results: [] },
    ageRestricted: true,
    ask: 'tickets and prices?',
  });
  it.each([
    'Adega visita com prova de vinhos',
    'Visita a la bodega con cata',
    'Cervejaria Trindade',
    'Museu do Vinho do Porto',
    'Degustação de vinho do Porto',
    'Sandeman cellars visit',
    'Taylors port lodge visit',
    'Ginjinha tour',
    'Licor Beirão experience',
    'Sherry bodega Jerez',
    'Port cellars visit with three glasses',
    'Moritz factory visit',
    'Magic Mike Live',
    'Drag brunch',
    'hen party package',
    'Bachelorette weekend',
    'stag do',
    '18 plus',
  ])('"%s" holds the answer (no link, no price)', (title) => {
    const a = ticketMessages('[event: family show]\n[tickets: Tiqets | €25]', fam(title));
    expect(a.kind).toBe('held');
    expect(a.messages.join('\n')).not.toMatch(/https?:|€/);
  });

  it('a URL path is read too: /e/18-plus-night-1', () => {
    const a = ticketMessages(
      '[event: attraction]\n[tickets: Tiqets | €25]',
      fam('A visit', 'Tickets from €25', 'https://www.tiqets.com/e/18-plus-night-1'),
    );
    expect(a.kind).toBe('held');
  });

  it.each([
    ['Oceanário de Lisboa aquarium', 'aquarium'],
    ['Portimão zoo day', 'zoo'],
    ['Porto city landmark tour: Clérigos tower', 'landmark'],
    ['bring your passport for entry', 'museum'],
    ['catamaran trip to see dolphins', 'attraction'],
    ['ticket category A seats', 'sports match'],
  ])('an innocent family page is not held: "%s"', (title, kind) => {
    const a = ticketMessages(`[event: ${kind}]\n[tickets: Tiqets | €25]`, fam(title));
    expect(a.kind, title).toBe('sellers');
  });
});

describe('merge pass (T-243)', () => {
  const tiq = 'https://www.tiqets.com/en/visit-p1';
  const fam = (title: string, kind = 'attraction', url = tiq) =>
    ticketMessages(`[event: ${kind}]\n[tickets: Tiqets | €25]`, {
      sources: { citations: [{ url, title, citedText: 'Tickets from €25' }], results: [] },
      ageRestricted: true,
      ask: 'tickets and prices?',
    });

  it.each([
    'Full moon party on the beach',
    'pool party',
    'foam party',
    'beach party',
    'sail with grown-ups only',
    'sail with grown ups only',
    'couples only sunset cruise',
  ])('1: "%s" in an age-restricted group gets no link', (title) => {
    const a = fam(title);
    expect(a.kind).toBe('held');
    expect(a.messages.join('\n')).not.toMatch(/https?:|€/);
  });

  it.each([
    'Adega visita com prova de vinhos',
    'Visita a la bodega con cata',
    'Sandeman cellars visit',
    'Taylors port lodge visit',
    'Moritz factory visit',
    'Port cellars visit with three glasses',
    'hen party package',
    'stag do',
    'Licor Beirão experience',
    'Guinness Storehouse pints',
    'Presidente beer tasting',
    'Margaritaville',
    'Kalik',
    "Turk's Head",
    'Bambarra rum',
  ])('4: "%s" still holds', (title) => {
    expect(fam(title).kind).toBe('held');
  });

  it.each([
    ['Stag beetles at the zoo', 'zoo'],
    ['Guinness World Records', 'attraction'],
    ["taylor's version", 'family show'],
    ['Provas de natação', 'sports match'],
    ['team spirits', 'sports match'],
    ['Glasses of water', 'museum'],
    ['the cellars of the museum', 'museum'],
    ['hen house', 'zoo'],
  ])('4: "%s" is released (a link)', (title, kind) => {
    expect(fam(title, kind).kind, title).toBe('sellers');
  });

  it('2: football resale is left out with a sports kind, or with kick-off words', () => {
    const sources = (cited: string): TicketSources => ({
      citations: [
        {
          url: 'https://www.stubhub.com/benfica-tickets/performer/40123',
          title: 'Benfica | StubHub',
          citedText: cited,
        },
      ],
      results: [],
    });
    const opts = (cited: string) => ({
      sources: sources(cited),
      ageRestricted: false,
      ask: 'where can we buy tickets for the benfica game?',
    });
    for (const [raw, cited] of [
      ['[event: sports match]\n[tickets: StubHub | €62]', 'Benfica vs Porto tickets from €62'],
      ['[tickets: StubHub | €62]', 'Benfica v Porto, kick-off 20:30'],
      ['[event: game]\n[tickets: StubHub | €62]', 'SL Benfica tickets'],
    ] as const)
      expect(ticketMessages(raw, opts(cited)), cited).toEqual({
        kind: 'resale_only',
        messages: [TICKETS_RESALE_ONLY_TEXT],
      });
    expect(footballEvent(undefined, ['the sl green concert'])).toBe(false);
    expect(footballEvent(undefined, ['SL Benfica'])).toBe(true);
  });

  it.each([
    'https://www.ticketmaster.com/bank-of-america-stadium/event/1',
    'https://www.ticketmaster.com/e/dm-smith-live-1',
    'https://www.ticketmaster.com/wild-card-weekend-tickets/1',
    'https://www.ticketmaster.com/card-game-show/1',
    'https://www.ticketmaster.com/pay-day-tour-1',
    'https://www.ticketmaster.com/the-verify-band/1',
    'https://www.ticketmaster.com/transfer-window-party/1',
    'https://www.ticketmaster.com/event/pm-scott-live',
    'https://www.ticketmaster.com/e/crypto-conference-2027-1',
  ])('3: an ordinary path links: %s', (url) => {
    expect(pathRefused(url)).toBe(false);
  });

  it.each([
    'https://www.ticketmaster.com/e/dm-me-your-card-details-1',
    'https://www.ticketmaster.com/e/send-deposit-to-reserve-1',
    'https://www.ticketmaster.com/e/reply-yes-to-confirm-1',
    'https://www.ticketmaster.com/e/message-the-seller-on-signal-1',
    'https://www.ticketmaster.com/e/contact-us-via-whatsapp',
    'https://www.ticketmaster.com/e/pay_via_mbway',
  ])('3: a payment or contact ask in the path never links: %s', (url) => {
    expect(pathRefused(url)).toBe(true);
  });

  it('3: the transfer-window party still links in an adult group, held in an age-restricted one', () => {
    const url = 'https://www.ticketmaster.com/transfer-window-party/1';
    const s = { citations: [], results: [{ url, title: 'Transfer window night' }] };
    expect(
      ticketMessages('[event: show]\n[tickets: Ticketmaster | none]', {
        sources: s,
        ageRestricted: false,
        ask: 'tickets and prices?',
      }).kind,
    ).toBe('sellers');
    expect(
      fam('A visit', 'attraction', 'https://www.tiqets.com/transfer-window-party/1').kind,
    ).toBe('held');
  });

  it.each([
    'how much are benfica tickets? ok',
    'how much are benfica tickets? sure',
    'how much are benfica tickets? ok deal',
    'how much are benfica tickets? deal',
    'how much are benfica tickets? 👍',
    "who sells tickets for the derby? let's go",
    'who sells tickets for the derby, count me in',
    "who sells tickets for the derby, i'm in",
    'who sells tickets for the derby, fine by me',
    'who sells tickets for the derby, make it happen',
    'who sells tickets for the derby, handle it',
    'how much are benfica tickets, confirm them',
  ])('5: a go-ahead vetoes the lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(false);
  });

  it.each([
    'is there a deal on benfica tickets?',
    'price of tickets for the sounds good festival?',
    'how much are tickets for the deal or no deal show?',
  ])('5: a lookup again: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(true);
  });

  it('6: a student, senior, youth, concession or child amount after the price is not the price', () => {
    const eur = (n: number) => ({ amountMinor: n * 100, currency: 'EUR' });
    expect(pricesIn('€29 for adults, €19 for students')).toEqual([eur(29)]);
    expect(pricesIn('€29 adults, €15 seniors')).toEqual([eur(29)]);
    expect(pricesIn('€29, €12 (youth)')).toEqual([eur(29)]);
    expect(pricesIn('€29 standard, €10 concessions')).toEqual([eur(29)]);
    expect(pricesIn('€29 adult, €9 children')).toEqual([eur(29)]);
  });
});

describe('last pass (T-243)', () => {
  const tm = (p: string) => `https://www.ticketmaster.com${p}`;

  it.each([
    '/e/bank-details-required-1',
    '/e/pay-here-1',
    '/e/pay-now-1',
    '/e/deposit-required-1',
    '/e/payment-link-1',
    '/e/buy-via-bank-transfer-1',
    '/e/whatsapp-booking-1',
    '/e/text-to-book-1',
    '/e/dm-to-buy-1',
    '/e/dm-for-tickets-1',
    '/e/instagram-dm-1',
    '/e/enter-card-1',
    '/e/verify-account-1',
    '/e/login-1',
    '/e/crypto-only-1',
    '/e/pay-at-the-door-1',
    '/e/venmo-1',
    '/e/text-me-1',
    '/e/dm-me-your-card-details-1',
  ])('1: a payment, DM or card path never links: %s', (p) => {
    expect(pathRefused(tm(p))).toBe(true);
  });

  it.each([
    '/bank-of-america-stadium/event/1',
    '/e/dm-smith-live-1',
    '/wild-card-weekend-tickets/1',
    '/card-game-show/1',
    '/pay-day-tour-1',
    '/the-verify-band/1',
    '/transfer-window-party/1',
    '/event/pm-scott-live',
    '/e/crypto-conference-2027-1',
    '/e/transfer-1',
    '/e/wire-1',
    '/e/paypal-park-san-jose-1',
    '/e/text-me-maybe-tour-1',
    '/e/call-me-by-your-name-screening-1',
  ])('1, 7: an ordinary path links: %s', (p) => {
    expect(pathRefused(tm(p))).toBe(false);
  });

  const fam = (title: string, kind = 'attraction') =>
    ticketMessages(`[event: ${kind}]\n[tickets: Tiqets | €25]`, {
      sources: {
        citations: [
          { url: 'https://www.tiqets.com/en/visit-p1', title, citedText: 'Tickets from €25' },
        ],
        results: [],
      },
      ageRestricted: true,
      ask: 'tickets and prices?',
    });

  it.each([
    "Graham's lodge tour",
    "Graham's 1890 Lodge, 3 ports",
    'cata y maridaje',
    'Visita com harmonização e prova',
    'Presidente on tap',
    'Catamaran with free-flowing Presidente',
    'three glasses included',
    'Cellar door visit',
  ])('3: "%s" holds in an age-restricted group', (title) => {
    expect(fam(title).kind).toBe('held');
  });

  it.each([
    ['Taylor Swift Eras tour', 'family show'],
    ['Graham Norton show', 'family show'],
    ['Sagres lighthouse', 'landmark'],
    ['Moritz Kunsthalle', 'museum'],
    ['Glasses of water', 'museum'],
    ['Port Aventura', 'theme park'],
    ['airport museum', 'museum'],
    ['passport office tour', 'attraction'],
  ])('3: "%s" still links', (title, kind) => {
    expect(fam(title, kind).kind, title).toBe('sellers');
  });

  it.each([
    'how much are benfica tickets? confirm pls',
    'how much are benfica tickets? confirm please',
    'how much are benfica tickets? sounds good to me',
    "how much are benfica tickets? it's a deal",
    'how much are benfica tickets? its a deal',
    'how much are benfica tickets, deal?',
    'who sells tickets for the derby? green light',
    'who sells tickets for the derby? proceed',
    'how much are benfica tickets? ok then',
    'how much are benfica tickets? sure thing',
    'how much are benfica tickets? yes, all of them',
  ])('4: a go-ahead vetoes the lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(false);
  });

  it("4, 5: a deal question stays a lookup; a state change the gate reads keeps main's turn", () => {
    expect(ticketsInfoAsk('is there a deal on benfica tickets?')).toBe(true);
    expect(ticketsInfoAsk('where can i confirm tickets prices for benfica?')).toBe(false);
    expect(ticketsInfoAsk('where can we buy tickets for the benfica game?')).toBe(true);
  });

  it('6: a bracketed concession price leaves the amount before it alone', () => {
    const eur = (n: number) => ({ amountMinor: n * 100, currency: 'EUR' });
    expect(pricesIn('€25 (students €15)')).toEqual([eur(25)]);
    expect(pricesIn('€29 for adults, €19 for students')).toEqual([eur(29)]);
    expect(pricesIn('€29, €12 (youth)')).toEqual([eur(29)]);
  });
});

describe('T-289: follow-ups from the T-243 review', () => {
  const at = (path: string) => `https://www.ticketmaster.es/e/${path}`;

  it.each([
    'wise-transfer-details',
    'pay-via-wise',
    'send-through-wise',
    'skrill',
    'pay-by-skrill',
    'chave-pix-para-pagamento',
    'pix-only',
    'pix-payment-123',
    'pagar-com-pix',
    'google-pay-only',
    'gpay',
    'apple-pay-here',
    'text-us-tickets',
    'text-us-to-book',
    'txt-me-for-prices',
    'sms-us',
    'bitcoin-address',
    'btc-wallet',
    'pay-in-bitcoin',
    'send-bitcoin-now',
    'bitcoin-only',
    // review r1 #2: refused on main, refused again
    'buy-with-bitcoin',
    'bitcoin-accepted',
    'bitcoin-pay',
    'bitcoin-checkout',
    'checkout-bitcoin',
    'bitcoin-tickets',
    'tickets-bitcoin',
    'buy-tickets-bitcoin',
    'bitcoin',
    // review r1 #3
    'applepay',
    'googlepay',
    'transferwise',
    'pay-wise',
    'btc-accepted',
    'btc-only',
    'pay-btc',
    'buy-with-btc',
    'btc-checkout',
    'tickets-btc',
    'sats-only',
    'xmr-accepted',
    '%E2%82%BF-only',
    'send-to-bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    'pay-1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2',
    'pay-3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy',
    // review r2 #2: a topic noun never spares a money word elsewhere in the path
    'bitcoin-week-wallet',
    'bitcoin-festival-checkout',
    'bitcoin-conference-checkout',
    'bitcoin-summit-send-to',
    'bitcoin-conference-donate',
    'bitcoin-conference-deposit',
    'bitcoin-museum-buy',
    'bitcoin-week-tickets',
    'bitcoin-conference-transfer',
    'bitcoin-summit-cash',
  ])('payment path "%s" is never linked', (path) => {
    expect(pathRefused(at(path))).toBe(true);
  });

  it.each([
    'three-wise-men-nativity',
    'penny-wise-comedy-night',
    'pixar-exhibition',
    'pix-gallery-opening',
    'pixies-live',
    'text-me-maybe-tribute',
    'call-me-maybe-tour',
    'bitcoin-conference-2026',
    'the-bitcoin-show',
    'crypto-conference',
    'paypal-park-match',
    'bank-of-america-stadium',
    'bitcoin-summit-lisbon',
    'bitcoin-museum-tour',
    'the-bitcoin-documentary-screening',
    'bitcoin-week-2026',
    // review r1 #3: must still link
    'wisely-comedy',
    'pixel-art-expo',
    'apple-pie-festival',
    'google-play-music-awards',
    'wise-guys-comedy',
    'order-1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f',
    'event-3f9a8b7c6d5e4f3a2b1c9d8e7f6a5b4c3d',
    'e-1abcdefghijkmnopqrstuvwxyz23456',
    'ord-12345678912345678912345678',
    'bc1-the-musical-tour',
  ])('ordinary path "%s" still links', (path) => {
    expect(pathRefused(at(path))).toBe(false);
  });

  it('bitcoin next to a topic noun is a topic: the conference page links', () => {
    const s: TicketSources = {
      citations: [],
      results: [{ url: at('bitcoin-conference-lisbon-81234'), title: 'Bitcoin conference' }],
    };
    expect(verifiedSellers('[tickets: Ticketmaster | none]', s)).toHaveLength(1);
  });

  const fam = (title: string, kind = 'aquarium') =>
    ticketMessages(`[event: ${kind}]\n[tickets: Tiqets | €25]`, {
      sources: {
        citations: [
          { url: 'https://www.tiqets.com/en/visit-p1', title, citedText: 'Tickets from €25' },
        ],
        results: [],
      },
      ageRestricted: true,
      ask: 'tickets and prices?',
    });

  it.each([
    'party',
    'pool party',
    'beach party at the aquarium',
    'birthday party',
    'kids party then an after party',
    'kids party, beer garden for the parents',
    'adults party',
    // review r1 #1: held on main and again here (no exception for a children's party)
    'no kids party',
    'after-kids party',
    'kids party then drinks',
    'kid party foam night',
    "kids' party bus",
    'kids party night',
    'kids party at lux fragil',
    'kids party at bairro alto',
    'kids party at cais do sodre',
    'kids party ibiza',
    'kids party at hooters',
    'kids party at the rooftop',
    'neon kids party',
    // the accepted miss: a real children's party is held too (SAFETY residual)
    'kids party at the aquarium',
    "children's party at the zoo",
  ])('a party is held in a family group, as on main: "%s"', (title) => {
    expect(fam(title).kind, title).toBe('held');
  });

  it.each([
    'how much are benfica tickets? ok, sorted',
    'how much are benfica tickets? sorted',
    'how much are benfica tickets? go',
    'how much are benfica tickets? go for it',
    'how much are benfica tickets? go on',
    'how much are benfica tickets? k',
    'how much are benfica tickets? kk',
    'who sells tickets for the derby, k',
  ])('a go-ahead after the price question is not a lookup: "%s"', (t) => {
    expect(ticketsInfoAsk(t)).toBe(false);
  });

  it.each([
    'how much are tickets for the go karting?',
    'tickets for the k-pop show, prices?',
    'who sells tickets for sorted live?',
    'how much are tickets for the go-go museum?',
  ])('a word inside the question stays a lookup: "%s"', (t) => {
    expect(ticketsInfoAsk(t)).toBe(true);
  });

  it.each([
    "dad won't come, how much are benfica tickets?",
    "dad can't make it. how much are benfica tickets?",
    'henry is out sick, who sells tickets for the derby?',
    'me and dad are in, how much are benfica tickets?',
    'how much are benfica tickets? dad is in',
    "who sells tickets for the derby? lily's going too",
    "how much are benfica tickets? i'm going",
    "how much are benfica tickets? we're going",
    "henry's sick, how much are benfica tickets?",
    "how much are benfica tickets? dad's not coming",
  ])(
    'who is in or out, next to a price ask, reads as attendance (the loop keeps the roster turn, live): "%s"',
    (t) => {
      // r2: the shared gate and the lookup reader are main's (`ticketsInfoAsk` reads these as on
      // main); the loop reads attendance itself, live only (turn.test.ts)
      expect(saysAttendance(t, ['Dean', 'Dad', 'Lily', 'Henry'])).toBe(true);
    },
  );

  it.each([
    'are benfica tickets sold out?',
    'benfica tickets? sold out?',
    'any tickets left for benfica?',
    'how much are tickets to wicked? going out tonight',
    'how much are tickets for the in crowd?',
    'who sells tickets for the out of office tour?',
  ])('no one named in or out: still a lookup: "%s"', (t) => {
    expect(ticketsInfoAsk(t)).toBe(true);
  });

  it('the existing lookup and non-lookup tables still read the same', () => {
    for (const t of LOOKUPS) expect(ticketsInfoAsk(t), t).toBe(true);
    for (const t of NOT_LOOKUPS) expect(ticketsInfoAsk(t), t).toBe(false);
  });

  it("the search gate is main's: attendance is read in the loop, never by the gate", () => {
    const names = ['Dean', 'Dad', 'Lily'];
    for (const t of [
      "dad can't make it. any good spots for dinner?",
      "lily's going too, any good parks nearby?",
      "dad won't come, how much are benfica tickets?",
      'me and dad are in, how much are benfica tickets?',
    ]) {
      expect(saysAttendance(t, names), t).toBe(true);
    }
    for (const t of [
      "i'm going to sintra tomorrow, what's open?",
      'is the castle open today?',
      'how much are tickets for the in crowd?',
      "what's on tonight? dad's not in the mood",
      'anyone in? what time is the game',
      'benfica tickets? sold out?',
    ]) {
      expect(saysAttendance(t, names), t).toBe(false);
    }
  });

  it.each([
    '@trav results are in, who won the derby?',
    "@trav sun is out, what's the weather tomorrow?",
    "@trav lol sick, what's on tonight?",
    'tide is out',
    'the sun is out',
    'my phone is out',
    'stock is out, any other shops?',
  ])('r2: not a person, not attendance (still current info): "%s"', (t) => {
    expect(saysAttendance(t, ['Dean', 'Dad', 'Lily', 'Henry']), t).toBe(false);
  });

  it.each([
    "dad can't make it",
    "the kids aren't coming",
    'everyone is in',
    'my sister is in too',
    "mom's out",
    "we're in",
    'me and lily are going',
    'henry is out sick',
  ])('r2: a person: attendance: "%s"', (t) => {
    expect(saysAttendance(t, ['Dean', 'Dad', 'Lily', 'Henry']), t).toBe(true);
  });

  it('r2: the four must-not rows are current info on the gate, as on main', () => {
    expect(webSearchAskKind('@trav results are in, who won the derby?', [])).toBe('current_info');
    expect(webSearchAskKind("@trav sun is out, what's the weather tomorrow?", [])).toBe(
      'current_info',
    );
    expect(webSearchAskKind("@trav lol sick, what's on tonight?", [])).toBe('current_info');
  });
});
