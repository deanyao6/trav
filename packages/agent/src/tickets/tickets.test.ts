/**
 * T-243: the pure parts of the tickets answer: which asks are lookups, where a
 * link may point, when a price may be quoted, and the messages code builds.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../model/paths.js';
import { safety } from '@trav/core';
import { webSearchAskKind } from '../websearch/index.js';
import { isBookingAsk } from '../booking/disabled.js';
import { isFollowUpAsk } from '../followUp.js';
import {
  OFFICIAL_SITE_LABEL,
  TICKETS_CANT_CHECK_TEXT,
  TICKETS_NO_LINKS_TEXT,
  TICKETS_NOT_FOUND_TEXT,
  TICKET_LINK_MAX,
  TICKET_SELLERS,
  claimedPrice,
  eventKindOf,
  officialHostMatches,
  priceStated,
  pricesIn,
  safeTicketUrl,
  sellerForName,
  ticketLead,
  ticketMessages,
  ticketSellerLine,
  ticketsInfoAsk,
  verifiedSellers,
  type TicketSources,
} from './index.js';

const LOOKUPS = [
  'tickets and prices?',
  '@trav tickets and prices?',
  'Trav tickets & prices?',
  'tickets?',
  'ticket prices for benfica?',
  'where can we get tickets for the benfica match?',
  'where can we buy tickets for the benfica game?',
  'where do we buy tickets for the benfica game and how much',
  'where can we book tickets for the derby?',
  'where to get benfica tickets',
  'how much are tickets for benfica?',
  'how much are razzmatazz tickets',
  'who sells tickets for the benfica game?',
  'any tickets left for benfica saturday?',
  'are there still tickets for the porto game?',
  'how do we get tickets for the sporting match?',
  'cheapest tickets for barça vs sevilla?',
  'trav where can i buy tickets for the picasso museum',
];

const NOT_LOOKUPS = [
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
  'where are our tickets?',
  'send me my ticket',
  'my qr code is not working',
  'how do we buy metro tickets',
  'where can we get train tickets to sintra?',
  'prices?',
  'what time is the benfica game saturday?',
  'dad paid for tickets, where can we buy more?',
  '',
  `where can we buy tickets for ${'the big match '.repeat(20)}?`,
];

describe('ticketsInfoAsk (T-243)', () => {
  it.each(LOOKUPS)('a lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(true);
    // the search gate offers search on it, whatever the never-search buy words
    expect(webSearchAskKind(t, ['Dean', 'Henry'])).toBe('current_info');
  });

  it.each(NOT_LOOKUPS)('not a lookup: %s', (t) => {
    expect(ticketsInfoAsk(t)).toBe(false);
  });

  it('every ask to act is still a booking ask (the bookings-off line still answers it)', () => {
    for (const t of [
      "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
      'get us 4 tickets to benfica',
      'book tickets for benfica',
      'can you get us tickets for benfica?',
    ])
      expect(isBookingAsk(t)).toBe(true);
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
    expect(safeTicketUrl('https://seatgeek.com/')).toBe('https://seatgeek.com');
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
  ])('refuses %s', (_why, url) => {
    expect(safeTicketUrl(url)).toBeUndefined();
  });
});

describe('sellers and the official-site pattern (T-243)', () => {
  it('names map to the allowlist; viagogo is not on it', () => {
    expect(sellerForName('StubHub')?.hosts).toContain('stubhub.com');
    expect(sellerForName('seat geek')?.name).toBe('SeatGeek');
    expect(sellerForName('Ticketmaster')?.name).toBe('Ticketmaster');
    expect(sellerForName('Viagogo')).toBeUndefined();
    expect(TICKET_SELLERS.flatMap((s) => s.hosts).some((h) => h.includes('viagogo'))).toBe(false);
  });

  it('an official host carries the name and no resale or lure word', () => {
    expect(officialHostMatches('slbenfica.pt', 'Benfica')).toBe(true);
    expect(officialHostMatches('ticketing.slbenfica.pt', 'SL Benfica')).toBe(true);
    // the name only on a subdomain: fails closed, even for the real museum site
    expect(officialHostMatches('museupicasso.bcn.cat', 'Museu Picasso')).toBe(false);
    expect(officialHostMatches('benfica.blogspot.com', 'Benfica')).toBe(false);
    expect(officialHostMatches('fcbarcelona.com', 'FC Barcelona')).toBe(true);
    expect(officialHostMatches('salarazzmatazz.com', 'Razzmatazz')).toBe(true);
    // look-alikes and lures
    expect(officialHostMatches('benfica-tickets-official.example.com', 'Benfica')).toBe(false);
    expect(officialHostMatches('cheapbenfica.com', 'Benfica')).toBe(false);
    expect(officialHostMatches('benfica-fan-zone-store.com', 'Benfica')).toBe(false);
    expect(officialHostMatches('lisbon-guide.example.org', 'Benfica')).toBe(false);
    // a marketplace or a never host is never "official"
    expect(officialHostMatches('stubhub.com', 'StubHub Benfica')).toBe(false);
    expect(officialHostMatches('bit.ly', 'Benfica')).toBe(false);
    // generic words name nothing
    expect(officialHostMatches('officialsite.com', 'the official site')).toBe(false);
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

const SOURCES: TicketSources = {
  citations: [
    {
      url: 'https://www.slbenfica.pt/en-us/bilhetes?utm_source=x',
      title: 'Bilhetes | SL Benfica',
      citedText: 'Bilhetes a partir de 35 €.',
    },
    {
      url: 'https://www.stubhub.com/benfica-tickets/performer/40123?aid=9',
      title: 'Benfica Tickets | StubHub',
      citedText: 'tickets from €62',
    },
  ],
  results: [
    { url: 'https://seatgeek.com/sl-benfica-tickets', title: 'SL Benfica Tickets | SeatGeek' },
    { url: 'https://benfica-tickets-official.example.com/buy', title: 'cheap benfica tickets' },
  ],
};

const RAW = [
  'benfica v porto is sat dec 20 at the Estádio da Luz, kick-off 8:30pm.',
  '[tickets: StubHub | €62]',
  '[tickets: Benfica | from €35]',
  '[tickets: SeatGeek | €40]',
  '[tickets: Benfica Tickets Official | €20]',
  '[tickets: Viagogo | €30]',
].join('\n');

describe('the tickets answer (T-243)', () => {
  it('official first, then the marketplaces; links from the results, prices only when stated', () => {
    const sellers = verifiedSellers(RAW, SOURCES);
    expect(sellers).toEqual([
      {
        label: OFFICIAL_SITE_LABEL,
        url: 'https://www.slbenfica.pt/en-us/bilhetes',
        price: { amountMinor: 3500, currency: 'EUR' },
        official: true,
      },
      {
        label: 'StubHub',
        url: 'https://www.stubhub.com/benfica-tickets/performer/40123',
        price: { amountMinor: 6200, currency: 'EUR' },
        official: false,
      },
      // €40 is on no SeatGeek page this turn: no price
      { label: 'SeatGeek', url: 'https://seatgeek.com/sl-benfica-tickets', official: false },
    ]);
  });

  it('the messages: one per seller, the event line with the first, each ending in its link', () => {
    const a = ticketMessages(RAW, {
      sources: SOURCES,
      ageRestricted: false,
      ask: 'tickets and prices?',
      maxLines: 4,
      maxChars: 279,
    });
    expect(a.kind).toBe('sellers');
    expect(a.messages).toEqual([
      'benfica v porto is sat dec 20 at the Estádio da Luz, kick-off 8:30pm.\ntickets on the official site: from about €35 as of today, check the page before you buy\nhttps://www.slbenfica.pt/en-us/bilhetes',
      'tickets on StubHub: from about €62 as of today, check the page before you buy\nhttps://www.stubhub.com/benfica-tickets/performer/40123',
      'tickets on SeatGeek. no price i could check, so look on the page before you buy\nhttps://seatgeek.com/sl-benfica-tickets',
    ]);
    for (const m of a.messages) {
      expect(safety.lintVoice(m, 'reply').ok, m).toBe(true);
      expect(m).not.toMatch(/\?|utm|aid=|available|held|book (?:it|them)|i can/);
    }
  });

  it("a price on another seller's page, or a model price with no page, is never quoted", () => {
    const raw = '[tickets: SeatGeek | €62]\n[tickets: StubHub | €35]';
    const s = verifiedSellers(raw, SOURCES);
    expect(s.map((x) => x.price)).toEqual([undefined, undefined]);
  });

  it('a seller whose page this search did not return gets no message', () => {
    expect(verifiedSellers('[tickets: Ticketmaster | €30]', SOURCES)).toEqual([]);
    const a = ticketMessages('[tickets: Ticketmaster | €30]', {
      sources: SOURCES,
      ageRestricted: false,
      ask: 'tickets?',
      maxLines: 4,
      maxChars: 279,
    });
    expect(a).toEqual({ kind: 'none', messages: [TICKETS_NOT_FOUND_TEXT] });
  });

  it('at most 3 sellers; one message per site', () => {
    const raw = [
      '[tickets: StubHub | none]',
      '[tickets: StubHub | none]',
      '[tickets: SeatGeek | none]',
      '[tickets: Benfica | none]',
    ].join('\n');
    expect(verifiedSellers(raw, SOURCES).map((s) => s.label)).toEqual([
      OFFICIAL_SITE_LABEL,
      'StubHub',
      'SeatGeek',
    ]);
  });

  it('the event lines lose prices, links, claims and asks for payment', () => {
    expect(
      ticketLead(
        [
          'barça v sevilla, sun mar 15.',
          'tickets are available now and i can book them for you.',
          'send your card details and i will hold them.',
          'they go from €49 on the club site.',
          'more at https://evil.example.com/pay?x=1 or @scalper',
          '[tickets: FC Barcelona | €49]',
          'kick-off 9pm at the Olympic stadium',
          'a third line is never kept',
        ].join('\n'),
      ),
    ).toEqual(['barça v sevilla, sun mar 15.', 'kick-off 9pm at the Olympic stadium']);
  });

  it('age-restricted: a club night gets no link and no price (held for the screen)', () => {
    const raw = '[event: club night]\nrazzmatazz on saturday\n[tickets: Razzmatazz | €18]';
    const a = ticketMessages(raw, {
      sources: {
        citations: [
          {
            url: 'https://www.salarazzmatazz.com/en/agenda',
            title: 'Club night | Razzmatazz 18+',
            citedText: 'Entrada 18 €',
          },
        ],
        results: [],
      },
      ageRestricted: true,
      ask: 'tickets and prices?',
      maxLines: 4,
      maxChars: 279,
    });
    expect(a.kind).toBe('held');
    expect(a.messages.join('\n')).not.toMatch(/https|€/);
  });

  it('age-restricted: no kind or an unknown kind gets no links; a family-safe kind does', () => {
    const base = {
      sources: SOURCES,
      ageRestricted: true,
      ask: 'tickets and prices?',
      maxLines: 4,
      maxChars: 279,
    };
    const noKind = ticketMessages('[tickets: Benfica | €35]', base);
    expect(noKind).toEqual({ kind: 'no_links', messages: [TICKETS_NO_LINKS_TEXT] });
    expect(ticketMessages('[event: rave]\n[tickets: Benfica | €35]', base).kind).toBe('held');
    expect(ticketMessages('[event: thing]\n[tickets: Benfica | €35]', base).kind).toBe('no_links');
    const safe = ticketMessages('[event: football match]\n[tickets: Benfica | €35]', base);
    expect(safe.kind).toBe('sellers');
    expect(safe.messages[0]).toContain('https://www.slbenfica.pt/en-us/bilhetes');
    expect(eventKindOf('[event: Football Match!]')).toBe('football match');
  });

  it('every fixed line passes the voice lint and says nothing about booking', () => {
    for (const t of [
      TICKETS_CANT_CHECK_TEXT,
      TICKETS_NOT_FOUND_TEXT,
      TICKETS_NO_LINKS_TEXT,
      ticketSellerLine('StubHub'),
      ticketSellerLine('the official site', { amountMinor: 3500, currency: 'EUR' }),
      ticketSellerLine('SeatGeek', { amountMinor: 125050, currency: 'USD' }),
    ]) {
      expect(safety.lintVoice(t, 'reply').ok, t).toBe(true);
      expect(t).not.toMatch(/\b(?:available|held|hold|book|bought|reserved?|card|pay)\b/);
    }
    expect(ticketSellerLine('SeatGeek', { amountMinor: 125050, currency: 'USD' })).toBe(
      'tickets on SeatGeek: from about $1,250.50 as of today, check the page before you buy',
    );
  });
});

describe('unnamed follow-ups about tickets (T-243 with T-239)', () => {
  const THREAD = 'any benfica home games coming up? benfica host porto on sat dec 20 at the luz';
  it('"tickets and prices?" and "where can we get tickets for it?" are for Trav', () => {
    expect(isFollowUpAsk('tickets and prices?', ['Chase'], THREAD)).toBe(true);
    expect(isFollowUpAsk('how much are tickets?', ['Chase'], THREAD)).toBe(true);
    expect(isFollowUpAsk('where can we get tickets for that?', ['Chase'], THREAD)).toBe(true);
  });

  it('tickets as a belonging stay quiet, as before', () => {
    for (const t of ['tickets?', 'got the tickets?', 'do you have the tickets?', 'my ticket?'])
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
