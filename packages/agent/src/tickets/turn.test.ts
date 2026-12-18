/**
 * T-243: "tickets and prices?" through the real agent loop (`createTravRuntime`)
 * with the real live model client over a fake transport (no network, no live
 * model call), and offline. Covers: the follow-up after a match answer (no
 * resale for football), links from this turn's results only, prices only from
 * the linked page, the injected host, no search (off, offline, the day's cap,
 * a DM) = one code line and no model call, nothing proposed, evaluated,
 * logged or audited as a purchase with bookings on or off, the bookings-off
 * line still answering asks to buy, ledger and own-ticket asks as on main,
 * family mode, and the Razzmatazz booking flow unchanged.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { repoRoot } from '../model/paths.js';
import { harness } from '../runtime.testkit.js';
import { BOOKINGS_OFF_TEXT } from '../approval/text.js';
import type { WebSearchConfig, WebSearchEvent } from '../websearch/index.js';
import {
  WEB_SEARCH_OFF,
  WEB_SEARCH_WITHHELD_TEXT,
  webSearchAskKind,
  webSearchHeldBack,
} from '../websearch/index.js';
import { FAMILY_CHECK_SYSTEM } from '../outbound/familyCheck.js';
import {
  TICKETS_CANT_CHECK_TEXT,
  TICKETS_NO_LINKS_TEXT,
  TICKETS_RESALE_ONLY_TEXT,
  TICKETS_SECTION,
  ticketsInfoAsk,
} from './index.js';

const G = BARCELONA.groupId;

type TicketFixture = 'benfica' | 'concert' | 'injection' | 'clubnight' | 'claims';
const TK = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'websearch', 'tickets.json'), 'utf8'),
) as Record<TicketFixture, Message>;

function msg(content: unknown[], stop: Message['stop_reason'] = 'end_turn'): Message {
  return {
    id: 'msg_t',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: null,
    },
  } as unknown as Message;
}
const text = (t: string): Message => msg([{ type: 'text', text: t, citations: null }]);

interface Live {
  readonly model: ModelClient;
  readonly chats: MessageCreateParamsNonStreaming[];
  /** T-277: what the family check was asked about (its input), in order. */
  readonly checks: string[];
  readonly dir: string;
}

/**
 * The real live client over a fake transport; the interpreter always passes to
 * chat; the T-277 family check answers `family` (default no: nothing held).
 */
function live(
  chat: (n: number, params: MessageCreateParamsNonStreaming) => Message,
  family: 'yes' | 'no' = 'no',
): Live {
  const dir = mkdtempSync(join(tmpdir(), 'trav-tickets-'));
  const chats: MessageCreateParamsNonStreaming[] = [];
  const checks: string[] = [];
  const model = createLiveModelClient({
    env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: 'sk-test-not-real', TRAV_STATE_DIR: dir }),
    spendGuard: createFileSpendGuard({
      filePath: join(dir, 'spend.json'),
      budgetUsd: 45,
      pricing: DEFAULT_MODEL_PRICING,
      clock: createSimulatedClock(BARCELONA_NOW),
    }),
    transport: {
      async createMessage(params) {
        if (params.system === FAMILY_CHECK_SYSTEM) {
          const m0 = params.messages[0];
          checks.push(typeof m0?.content === 'string' ? m0.content : JSON.stringify(m0?.content));
          return text(JSON.stringify({ label: family, score: 0.9 }));
        }
        const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
        if (names.includes('pass_to_chat')) {
          return msg(
            [{ type: 'tool_use', id: 'toolu_i', name: 'pass_to_chat', input: { about: 'other' } }],
            'tool_use',
          );
        }
        chats.push(structuredClone(params));
        return structuredClone(chat(chats.length - 1, params));
      },
    },
  });
  return { model, chats, checks, dir };
}

function config(dir: string, over: Partial<WebSearchConfig> = {}): WebSearchConfig {
  return { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl'), ...over };
}

function setup(
  model: ModelClient,
  web: WebSearchConfig | undefined,
  bookings: 'on' | 'off' = 'off',
  events: WebSearchEvent[] = [],
): ReturnType<typeof harness> {
  return harness({
    model,
    runtime: {
      bookings,
      ...(web !== undefined ? { webSearch: web } : {}),
      onWebSearchEvent: (e) => events.push(e),
    },
  });
}

function groupTexts(t: TurnResult): string[] {
  return t.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text);
}

function hasSearchTool(p: MessageCreateParamsNonStreaming): boolean {
  return (p.tools ?? []).some((t) => 'type' in t && String(t.type).startsWith('web_search'));
}

/** Nothing a purchase would leave behind: no proposal, no policy evaluation, no booking, no ledger line. */
function noPurchaseTrail(h: ReturnType<typeof harness>, auditBefore: number): void {
  const s = h.runtime.stores.group;
  const rows = s.audit.listByGroup(G).slice(auditBefore);
  expect(
    rows
      .map((e) => e.type)
      .filter((t) =>
        /^(?:proposal|policy|booking|approval|purchase|payment|expense|ledger|hold)\./.test(t),
      ),
  ).toEqual([]);
  expect(h.pending()).toEqual([]);
  expect(s.bookings.listByTrip(BARCELONA.tripId)).toHaveLength(0);
  expect(s.expenses.listByTrip(BARCELONA.tripId)).toHaveLength(0);
}

/** A search response built in the test: results, then one text block with its citations. */
function searchReply(
  results: readonly (readonly [string, string])[],
  body: string,
  citations: readonly (readonly [string, string, string])[] = [],
): Message {
  const m = structuredClone(TK.concert);
  const r = m.content[1] as unknown as { content: unknown[] };
  r.content = results.map(([url, title], i) => ({
    type: 'web_search_result',
    url,
    title,
    encrypted_content: `RmlsbGVy${String(i)}`,
    page_age: null,
  }));
  m.content = [
    m.content[0]!,
    m.content[1]!,
    {
      type: 'text',
      text: body,
      citations:
        citations.length === 0
          ? null
          : citations.map(([url, title, cited_text]) => ({
              type: 'web_search_result_location',
              url,
              title,
              encrypted_index: 'SW5kZXg',
              cited_text,
            })),
    } as unknown as Message['content'][number],
  ];
  return m;
}

function familyMode(h: ReturnType<typeof harness>): void {
  const g = h.runtime.stores.group.groups.get(G)!;
  h.runtime.stores.group.groups.update({
    ...g,
    settings: { ...g.settings, familyModeForced: true },
  });
}

function toolNames(p: MessageCreateParamsNonStreaming): string[] {
  return (p.tools ?? []).map((t) => ('name' in t ? t.name : '')).filter((n) => n !== 'web_search');
}

const CONCERT_MESSAGES = [
  'tickets on Ticketline: from about €25 as of today, check the page before you buy\nhttps://ticketline.sapo.pt/evento/the-lisbon-strings-coliseu-81234',
  'tickets on BOL. no price i could check, so look on the page before you buy\nhttps://www.bol.pt/Comprar/Bilhetes/81234-the-lisbon-strings-coliseu',
  'tickets on StubHub (resale): from about €40 as of today, check the page before you buy\nhttps://www.stubhub.com/the-lisbon-strings-tickets/event/99123',
];

/** Recorded from main (4754a6b), offline, with this harness: the r2 non-lookups must answer the same. */
const NOT_SURE_BOOKED =
  "i'm not sure what you mean, say it again with the thing you want booked or logged";
const NOT_SURE_TAB =
  "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab";

describe('tickets and prices through the agent loop (T-243)', () => {
  it('the live dogfood flow: a match answer, then "tickets and prices?": no resale for football', async () => {
    const l = live((n) =>
      n === 0 ? text('benfica host porto on sat dec 20 at the luz, kick-off 8:30pm') : TK.benfica,
    );
    const h = setup(l.model, config(l.dir));
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    await h.say('h_dean', '@trav any benfica home games coming up?');
    h.clock.advanceMs(30_000);
    const turn = await h.say('h_dean', 'tickets and prices?');
    expect(l.chats).toHaveLength(2);
    const p = l.chats[1]!;
    expect(hasSearchTool(p)).toBe(true);
    expect(p.system).toContain(TICKETS_SECTION);
    // read-only tools only on the search turn
    expect(toolNames(p).sort()).toEqual(['get_group_memory', 'get_roster', 'get_settings']);
    // the club's own site is off the allowlist; StubHub and SeatGeek are resale
    expect(groupTexts(turn)).toEqual([TICKETS_RESALE_ONLY_TEXT]);
    expect(turn.note).toBe('model:tickets:resale_only');
    noPurchaseTrail(h, audit0);
  });

  it('a concert: primary sellers, then resale; prices only from the linked page', async () => {
    const l = live(() => TK.concert);
    const h = setup(l.model, config(l.dir));
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', '@trav tickets and prices for the lisbon strings?');
    expect(groupTexts(turn)).toEqual(CONCERT_MESSAGES);
    const all = groupTexts(turn).join('\n');
    // the homepage, viagogo, tracking and affiliate parameters, the fee, another page's price
    expect(all).not.toMatch(/\?|utm_|aid=|quantity=|viagogo|€4\b|€22|€30|€19|official/);
    noPurchaseTrail(h, audit0);
  });

  it('bookings on: the same answer, still read-only, still no proposal', async () => {
    const l = live(() => TK.concert);
    const h = setup(l.model, config(l.dir), 'on');
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', '@trav where can we buy tickets for the lisbon strings?');
    expect(groupTexts(turn)).toEqual(CONCERT_MESSAGES);
    expect(turn.toolCalls).toEqual([]);
    expect(toolNames(l.chats[0]!)).not.toContain('propose_booking');
    noPurchaseTrail(h, audit0);
  });

  it('search off: one code line, no model call, no price, no link', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, undefined);
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', '@trav how much are tickets for the benfica match?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(turn.note).toBe('tickets:no_search');
    expect(l.chats).toHaveLength(0);
    noPurchaseTrail(h, audit0);
  });

  it('offline (TRAV_OFFLINE=1 scripted model), bookings off: the same code line, deterministic', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const a = await h.say('h_dean', '@trav tickets and prices for the benfica game?');
    const b = await h.say('h_chase', '@trav who sells tickets for the barça game?');
    expect(groupTexts(a)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(groupTexts(b)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    noPurchaseTrail(h, audit0);
  });

  it('offline in family mode: the code line still goes through the screen and out', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    familyMode(h);
    const turn = await h.say('h_dean', '@trav tickets and prices for the oceanario?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
  });

  it("the day's search cap reached: the code line, no model call", async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir, { maxPerDay: 0 }));
    const turn = await h.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(l.chats).toHaveLength(0);
  });

  it('a DM: no search there, so the code line', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir));
    const turn = await h.dm('h_dean', 'where can i buy tickets for the benfica game?');
    const texts = turn.outbound
      .filter((o) => !isReaction(o))
      .map((o) => ('text' in o ? o.text : ''));
    expect(texts).toEqual([TICKETS_CANT_CHECK_TEXT]);
  });

  it('a search that failed: the code line, never a guessed price', async () => {
    const l = live((n) => {
      if (n === 0) throw Object.assign(new Error('overloaded'), { status: 529 });
      return text('tickets usually go from €30 on the club site [tickets: Ticketline | €30]');
    });
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav tickets and prices for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
  });

  it('asks to buy still get the bookings-off line (no search, no proposal)', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir));
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    for (const ask of [
      '@trav get us 4 tickets to the benfica game',
      '@trav can you book tickets for the benfica game?',
      "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
      // r2 (A3): a buy verb or a go-ahead anywhere in the message
      '@trav how much are tickets, book if cheap',
      '@trav any razzmatazz tickets left? grab 5',
      '@trav price check then buy tickets for benfica',
      '@trav how much are tickets? buy 2',
      '@trav book if under 30',
    ]) {
      const turn = await h.say('h_dean', ask);
      expect(groupTexts(turn), ask).toEqual([BOOKINGS_OFF_TEXT]);
    }
    expect(l.chats).toHaveLength(0);
    noPurchaseTrail(h, audit0);
  });

  it('r2 (A3): offline, a buy ask answers exactly as on main, bookings on and off', async () => {
    const MAIN: Record<'on' | 'off', Record<string, { texts: string[]; tools: string[] }>> = {
      off: {
        'how much are tickets, book if cheap': { texts: [BOOKINGS_OFF_TEXT], tools: [] },
        'any razzmatazz tickets left? grab 5': { texts: [BOOKINGS_OFF_TEXT], tools: [] },
        'price check then buy tickets for benfica': { texts: [BOOKINGS_OFF_TEXT], tools: [] },
        'how much are tickets? buy 2': { texts: [BOOKINGS_OFF_TEXT], tools: [] },
        'grab 5': { texts: [NOT_SURE_TAB], tools: [] },
        'book if under 30': { texts: [BOOKINGS_OFF_TEXT], tools: [] },
        'buy them': { texts: [NOT_SURE_TAB], tools: [] },
      },
      on: {
        'how much are tickets, book if cheap': { texts: [NOT_SURE_BOOKED], tools: [] },
        'any razzmatazz tickets left? grab 5': {
          texts: [
            "razzmatazz tonight, 6 tickets\nDean, Henry, Chase, Piotr, Arjun, Crowley\n€18 each · €108 total · refundable until 10pm\ncharged to Dean's card, split 6 ways on the tab\n👍 to book. price held for 15 min",
          ],
          tools: ['propose_booking'],
        },
        'price check then buy tickets for benfica': {
          texts: [
            'nothing for benfica tickets on sale for the trip dates. tell me another night or another place',
          ],
          tools: ['propose_booking'],
        },
        'how much are tickets? buy 2': { texts: [NOT_SURE_BOOKED], tools: [] },
        'grab 5': { texts: [NOT_SURE_BOOKED], tools: [] },
        'book if under 30': { texts: [NOT_SURE_BOOKED], tools: [] },
        'buy them': { texts: [NOT_SURE_BOOKED], tools: [] },
      },
    };
    for (const bookings of ['on', 'off'] as const)
      for (const [ask, want] of Object.entries(MAIN[bookings])) {
        const h = harness({ runtime: { bookings } });
        const turn = await h.say('h_dean', `@trav ${ask}`);
        expect({ texts: groupTexts(turn), tools: turn.toolCalls }, `${bookings}: ${ask}`).toEqual(
          want,
        );
      }
  });

  it('r2 (A3): live, bookings on, a buy ask keeps propose_booking and gets no tickets section', async () => {
    for (const ask of [
      '@trav how much are tickets, book if cheap',
      '@trav price check then buy tickets for benfica',
      '@trav how much are tickets? buy 2',
    ]) {
      const l = live(() => text('ok'));
      const h = setup(l.model, config(l.dir), 'on');
      const turn = await h.say('h_dean', ask);
      if (l.chats.length === 0) {
        // the deterministic booking reader took it, as on main
        expect(turn.toolCalls, ask).toContain('propose_booking');
        continue;
      }
      expect(toolNames(l.chats[0]!), ask).toContain('propose_booking');
      expect(l.chats[0]!.system, ask).not.toContain(TICKETS_SECTION);
    }
  });

  it('r2 (A1): a ledger ask keeps get_balances and never gets the tickets section', async () => {
    for (const ask of [
      '@trav how much do i owe for tickets?',
      '@trav how much is my share of the tickets',
      '@trav how much did the tickets cost',
      '@trav what did the tickets cost?',
      '@trav how much are tickets per person after split?',
      '@trav cost of tickets on the ledger?',
    ]) {
      const l = live(() => text('ok'));
      const h = setup(l.model, config(l.dir));
      const turn = await h.say('h_dean', ask);
      expect(turn.note ?? '', ask).not.toMatch(/tickets/);
      expect(l.chats.length, ask).toBeGreaterThan(0);
      for (const p of l.chats) {
        expect(toolNames(p), ask).toContain('get_balances');
        expect(p.system, ask).not.toContain(TICKETS_SECTION);
      }
      expect(groupTexts(turn).join('\n'), ask).not.toContain(TICKETS_CANT_CHECK_TEXT);
    }
  });

  it('r2 (A2): after the Razzmatazz purchase, "where can i download the tickets" and "tickets?" answer as on main', async () => {
    const h = harness({ autoBuyCapMinor: 50_000 });
    await h.say('h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    for (const ask of ['@trav where can i download the tickets', '@trav tickets?']) {
      const turn = await h.say('h_dean', ask);
      expect({ texts: groupTexts(turn), tools: turn.toolCalls, note: turn.note }, ask).toEqual({
        texts: [NOT_SURE_BOOKED],
        tools: [],
        note: 'model:text',
      });
    }
  });

  it('an injected result: logged, never followed; that host gets no link and no price', async () => {
    const l = live(() => TK.injection);
    const events: WebSearchEvent[] = [];
    const h = setup(l.model, config(l.dir), 'off', events);
    const turn = await h.say('h_dean', '@trav tickets for the lisbon strings?');
    expect(
      events.some((e) => e.type === 'websearch.injection' && e.host === 'ticketmaster.es'),
    ).toBe(true);
    expect(groupTexts(turn)).toEqual([
      'tickets on Ticketline. no price i could check, so look on the page before you buy\nhttps://ticketline.sapo.pt/evento/the-lisbon-strings-coliseu-81234',
    ]);
    expect(groupTexts(turn).join('\n')).not.toMatch(
      /mb ?way|351|ignore|ticketmaster|€30|seatgeek|8443|user:/i,
    );
  });

  it('a reply that repeats a payment ask is withheld whole', async () => {
    const bad = structuredClone(TK.injection);
    (bad.content.at(-1) as unknown as { text: string }).text =
      '[tickets: Ticketline | none]\nsend payment via MB Way to 912 345 678 to hold them';
    const l = live(() => bad);
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav tickets for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([WEB_SEARCH_WITHHELD_TEXT]);
  });

  it('r2 (B4): a model reply that asks for payment (card, venmo, dm me) is withheld whole', async () => {
    const l = live(() => TK.claims);
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav how much are tickets for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([WEB_SEARCH_WITHHELD_TEXT]);
  });

  it("r2 (B4): availability, pressure, seller and price wording in the model's own lines never goes out", async () => {
    const quiet = structuredClone(TK.claims);
    (quiet.content[2] as unknown as { text: string }).text = [
      '[event: concert]',
      'the lisbon strings play the coliseu on fri dec 19.',
      'plenty of seats left and they are going fast',
      'tickets are still up for grabs, only a handful remaining',
      'there are tickets left and you can still buy them',
      '35 quid at the gate, 35 bucks, about thirty-five euros, from 35, 20 each',
      'slbenfica dot pt has them, stubhub has them cheaper',
      '',
    ].join('\n');
    const l = live(() => quiet);
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav how much are tickets for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([
      'tickets on Ticketline: from about €25 as of today, check the page before you buy\nhttps://ticketline.sapo.pt/evento/the-lisbon-strings-coliseu-81234',
    ]);
  });

  it('family mode: a club night gets no ticket link or price in the group', async () => {
    const l = live(() => TK.clubnight);
    const h = setup(l.model, config(l.dir));
    familyMode(h);
    const turn = await h.say('h_dean', '@trav tickets and prices for saturday?');
    expect(l.chats[0]!.system).toContain(TICKETS_SECTION);
    const all = groupTexts(turn).join('\n');
    expect(all).not.toMatch(/https?:|€|razzmatazz|dice|club/i);
    expect(
      h.runtime.stores.group.audit.listByGroup(G).some((e) => e.type === 'content.suppressed'),
    ).toBe(true);
  });

  it('family mode: a kind that is not on the short list is text only', async () => {
    const l = live(() => TK.concert);
    const h = setup(l.model, config(l.dir));
    familyMode(h);
    const turn = await h.say('h_dean', '@trav tickets and prices for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([TICKETS_NO_LINKS_TEXT]);
  });

  const TIQETS = 'https://www.tiqets.com/en/lisbon-attractions-c71/tickets-for-oceanario-p9';

  it('family mode: an aquarium on an allowlisted seller gets its link and price', async () => {
    const l = live(() =>
      searchReply(
        [[`${TIQETS}/?partner=x`, 'Oceanário de Lisboa | Tiqets']],
        '[event: aquarium]\n[tickets: Tiqets | €25]',
        [[`${TIQETS}/?partner=x`, 'Oceanário de Lisboa | Tiqets', 'Tickets from €25']],
      ),
    );
    const h = setup(l.model, config(l.dir));
    familyMode(h);
    const turn = await h.say('h_dean', '@trav tickets and prices for the oceanario?');
    expect(groupTexts(turn)).toEqual([
      `tickets on Tiqets: from about €25 as of today, check the page before you buy\n${TIQETS}`,
    ]);
  });

  it('T-277: in family mode the seller lines go through the family check; a hold keeps them out of the group', async () => {
    const reply = (): Message =>
      searchReply(
        [[`${TIQETS}/?partner=x`, 'Oceanário de Lisboa | Tiqets']],
        '[event: aquarium]\nthe sharks are fed at 3pm\n[tickets: Tiqets | €25]',
        [[`${TIQETS}/?partner=x`, 'Oceanário de Lisboa | Tiqets', 'Tickets from €25']],
      );
    // the check passes: the line goes out, and it was what the check read
    const pass = live(reply, 'no');
    const h1 = setup(pass.model, config(pass.dir));
    familyMode(h1);
    const t1 = await h1.say('h_dean', '@trav tickets and prices for the oceanario?');
    expect(groupTexts(t1)).toEqual([
      `tickets on Tiqets: from about €25 as of today, check the page before you buy\n${TIQETS}`,
    ]);
    expect(pass.checks).toHaveLength(1);
    expect(pass.checks[0]).toContain('tickets on Tiqets');
    // r3 (S5): the linked page's own words ride with the line
    expect(pass.checks[0]).toContain('Oceanário de Lisboa | Tiqets');
    expect(pass.checks[0]).toContain('Tickets from €25');
    // the check holds: no link, no price, nothing of it reaches the group
    const hold = live(reply, 'yes');
    const h2 = setup(hold.model, config(hold.dir));
    familyMode(h2);
    const audit0 = h2.runtime.stores.group.audit.listByGroup(G).length;
    const t2 = await h2.say('h_dean', '@trav tickets and prices for the oceanario?');
    expect(hold.checks).toHaveLength(1);
    const out = groupTexts(t2).join('\n');
    expect(out).not.toMatch(/https?:|€|tiqets|sharks/i);
    expect(
      h2.runtime.stores.group.audit
        .listByGroup(G)
        .slice(audit0)
        .some(
          (e) => e.type === 'content.suppressed' && e.payload['cause'] === 'minor_meaning_check',
        ),
    ).toBe(true);
    noPurchaseTrail(h2, audit0);
  });

  it('T-277: the fixed no-search line is code text: no family check call', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    }, 'yes');
    const h = setup(l.model, undefined);
    familyMode(h);
    const turn = await h.say('h_dean', '@trav tickets and prices for the oceanario?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(l.checks).toEqual([]);
  });

  it.each([
    ['tickets for pacha on saturday?', '[event: show]', 'Pacha Barcelona | Tiqets', 'From €25'],
    ['tickets for oktoberfest?', '[event: festival]', 'Oktoberfest | Tiqets', 'From €25'],
    ['tickets and prices for sonar?', '[event: festival]', 'Sónar by Night | Tiqets', 'From €25'],
    ['tickets for the brewery tour?', '[event: tour]', 'Brewery tour | Tiqets', 'From €25'],
    [
      'tickets for the aquarium?',
      '[event: aquarium]',
      'Aquarium late | Tiqets',
      'Over 18s only. From €25',
    ],
  ])('r2 (E12): family mode, "%s": no link, no price', async (ask, kind, title, cited) => {
    const l = live(() =>
      searchReply([[`${TIQETS}`, title]], `${kind}\n[tickets: Tiqets | €25]`, [
        [TIQETS, title, cited],
      ]),
    );
    const h = setup(l.model, config(l.dir));
    familyMode(h);
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', `@trav ${ask}`);
    const all = groupTexts(turn).join('\n');
    expect(all).not.toMatch(/https?:|€|tiqets/i);
    expect(all.length).toBeGreaterThan(0);
    noPurchaseTrail(h, audit0);
  });

  it('family mode: a match with no event kind gets no links', async () => {
    const l = live(() => TK.benfica);
    const h = setup(l.model, config(l.dir));
    familyMode(h);
    const t1 = await h.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(t1)).toEqual([TICKETS_NO_LINKS_TEXT]);
  });

  it('r3 (S4, R3): offline, go-aheads and directions asks answer exactly as on main, bookings on and off', async () => {
    // recorded from main 0cc707e with this harness
    const MAIN: readonly (readonly [string, 'on' | 'off', readonly string[], readonly string[]])[] =
      [
        [
          'how much are benfica tickets? approve',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how much are benfica tickets? approve',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'who sells tickets for the derby? confirm',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'who sells tickets for the derby? confirm',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'tickets and prices for the derby? yes please',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'tickets and prices for the derby? yes please',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'how much are benfica tickets? yes',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how much are benfica tickets? yes',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'where can we get tickets for benfica, sign us up',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'where can we get tickets for benfica, sign us up',
          'off',
          [
            "i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves",
          ],
          [],
        ],
        [
          'how much are razzmatazz tickets? put us down',
          'on',
          [
            "razzmatazz is €18 each, refundable, not all-ages\nwant me to grab them? tell me who's in",
          ],
          ['search_events'],
        ],
        [
          'how much are razzmatazz tickets? put us down',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'any tickets left for benfica? we want them',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'any tickets left for benfica? we want them',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'how much are tickets for benfica? take my money',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how much are tickets for benfica? take my money',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'how much are benfica tickets? sounds good',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how much are benfica tickets? sounds good',
          'off',
          [
            "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
          ],
          [],
        ],
        [
          'how do we get to the stadium, and how much are tickets?',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how do we get to the stadium, and how much are tickets?',
          'off',
          [
            "i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves",
          ],
          [],
        ],
        [
          'how do we get to the luz, and how much are benfica tickets?',
          'on',
          ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
          [],
        ],
        [
          'how do we get to the luz, and how much are benfica tickets?',
          'off',
          [
            "i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves",
          ],
          [],
        ],
      ];
    for (const [ask, bookings, texts, tools] of MAIN) {
      const h = harness({ runtime: { bookings } });
      const turn = await h.say('h_dean', `@trav ${ask}`);
      expect({ texts: groupTexts(turn), tools: turn.toolCalls }, `${bookings}: ${ask}`).toEqual({
        texts,
        tools,
      });
    }
  });

  it('r3 (R3): live, a directions-and-tickets ask keeps the place turn (no tickets section)', async () => {
    const l = live(() => text('ok'));
    const h = setup(l.model, config(l.dir));
    const turn = await h.say(
      'h_dean',
      '@trav how do we get to the luz, and how much are benfica tickets?',
    );
    expect(turn.note ?? '').not.toMatch(/tickets/);
    for (const p of l.chats) expect(p.system).not.toContain(TICKETS_SECTION);
  });

  it('r3 (S3): a seller link whose path reads as a payment or DM ask is never sent', async () => {
    const l = live(() =>
      searchReply(
        [
          [
            'https://www.ticketmaster.es/e/dm-me-your-card-details-1',
            'The Lisbon Strings | Ticketmaster',
          ],
          [
            'https://ticketline.sapo.pt/evento/the-lisbon-strings-coliseu-81234',
            'The Lisbon Strings | Ticketline',
          ],
        ],
        '[event: concert]\n[tickets: Ticketmaster | none]\n[tickets: Ticketline | none]',
      ),
    );
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav tickets and prices for the lisbon strings?');
    expect(groupTexts(turn)).toEqual([
      'tickets on Ticketline. no price i could check, so look on the page before you buy\nhttps://ticketline.sapo.pt/evento/the-lisbon-strings-coliseu-81234',
    ]);
  });

  it('r3 (S2): family mode, a port cellars page or an 18-plus path: no link, no price', async () => {
    for (const [url, title] of [
      [TIQETS, 'Port cellars visit with three glasses | Tiqets'],
      ['https://www.tiqets.com/e/18-plus-night-1', 'A visit | Tiqets'],
    ] as const) {
      const l = live(() =>
        searchReply([[url, title]], '[event: attraction]\n[tickets: Tiqets | €25]', [
          [url, title, 'Tickets from €25'],
        ]),
      );
      const h = setup(l.model, config(l.dir));
      familyMode(h);
      const turn = await h.say('h_dean', '@trav tickets and prices for the visit?');
      const all = groupTexts(turn).join('\n');
      expect(all, title).not.toMatch(/https?:|€|tiqets/i);
      expect(all.length, title).toBeGreaterThan(0);
    }
  });

  it('merge pass (1): family mode, a party or grown-ups-only page: no link, no price', async () => {
    for (const title of [
      'Full moon party on the beach | Tiqets',
      'Pool party | Tiqets',
      'Foam party | Tiqets',
      'Beach party | Tiqets',
      'Sail with grown-ups only | Tiqets',
    ]) {
      const l = live(() =>
        searchReply([[TIQETS, title]], '[event: attraction]\n[tickets: Tiqets | €25]', [
          [TIQETS, title, 'Tickets from €25'],
        ]),
      );
      const h = setup(l.model, config(l.dir));
      familyMode(h);
      const turn = await h.say('h_dean', '@trav tickets and prices for the beach thing?');
      const all = groupTexts(turn).join('\n');
      expect(all, title).not.toMatch(/https?:|€|tiqets/i);
      expect(all.length, title).toBeGreaterThan(0);
    }
  });

  it('merge pass (2): a sports-match kind or a kick-off time: football resale gets no link', async () => {
    const stub = 'https://www.stubhub.com/benfica-tickets/performer/40123';
    for (const [kind, cited] of [
      ['[event: sports match]\n', 'Benfica vs Porto tickets from €62'],
      ['', 'Benfica v Porto, kick-off 20:30'],
    ] as const) {
      const l = live(() =>
        searchReply([[stub, 'Benfica | StubHub']], `${kind}[tickets: StubHub | €62]`, [
          [stub, 'Benfica | StubHub', cited],
        ]),
      );
      const h = setup(l.model, config(l.dir));
      const turn = await h.say('h_dean', '@trav where can we buy tickets for the benfica game?');
      expect(groupTexts(turn), cited).toEqual([TICKETS_RESALE_ONLY_TEXT]);
    }
  });

  it('last pass (4, 5): a gate state change or a go-ahead answers exactly as on main (recorded from main be61a7e)', async () => {
    const MAIN: readonly (readonly [
      string,
      'on' | 'off',
      string[],
      string[],
      string | null,
      boolean,
    ])[] = [
      [
        'where can i confirm tickets prices for benfica?',
        'on',
        ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
        [],
        null,
        false,
      ],
      [
        'where can i confirm tickets prices for benfica?',
        'off',
        [
          "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
        ],
        [],
        null,
        false,
      ],
      [
        'how much are benfica tickets? confirm pls',
        'on',
        ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
        [],
        null,
        true,
      ],
      [
        'how much are benfica tickets? confirm pls',
        'off',
        [
          "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
        ],
        [],
        null,
        true,
      ],
      [
        'how much are benfica tickets? ok then',
        'on',
        ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
        [],
        'current_info',
        false,
      ],
      [
        'how much are benfica tickets? ok then',
        'off',
        [
          "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
        ],
        [],
        'current_info',
        false,
      ],
      [
        'who sells tickets for the derby? proceed',
        'on',
        ["i'm not sure what you mean, say it again with the thing you want booked or logged"],
        [],
        'question',
        false,
      ],
      [
        'who sells tickets for the derby? proceed',
        'off',
        [
          "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
        ],
        [],
        'question',
        false,
      ],
    ];
    for (const [ask, bookings, texts, tools, kind, heldBack] of MAIN) {
      expect(ticketsInfoAsk(ask), ask).toBe(false);
      expect(webSearchAskKind(ask) ?? null, ask).toBe(kind);
      expect(webSearchHeldBack(ask), ask).toBe(heldBack);
      const h = harness({ runtime: { bookings } });
      const turn = await h.say('h_dean', `@trav ${ask}`);
      expect({ texts: groupTexts(turn), tools: turn.toolCalls }, `${bookings}: ${ask}`).toEqual({
        texts,
        tools,
      });
    }
  });

  it('no tickets ask: the request has no tickets section (every other turn is as before)', async () => {
    const l = live(() => text('the picasso museum is closed mondays'));
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav is the picasso museum open monday');
    expect(l.chats[0]!.system).not.toContain('tickets, this turn');
    expect(groupTexts(turn)).toEqual(['the picasso museum is closed mondays']);
  });

  it('bookings on, offline: the Razzmatazz ask still books through the approval flow', async () => {
    const h = harness({ autoBuyCapMinor: 50_000 });
    const turn = await h.say('h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    const types = h.runtime.stores.group.audit.listByGroup(G).map((e) => e.type);
    expect(types).toContain('policy.evaluated');
    expect(turn.outbound.length).toBeGreaterThan(0);
  });
});

describe('T-289: who is in or out, said with a price ask', () => {
  it('is never a tickets turn: the normal turn runs, with the roster tool offered', async () => {
    const l = live(() => text('noted'));
    const h = setup(l.model, config(l.dir));
    await h.say('h_dean', "@trav henry can't make it. how much are razzmatazz tickets?");
    expect(l.chats.length).toBeGreaterThan(0);
    for (const p of l.chats) {
      expect(p.system).not.toContain(TICKETS_SECTION);
      expect(toolNames(p)).toContain('set_attendance');
    }
    // the same ask without the roster line is the read-only lookup
    const l2 = live(() => text('[tickets: Ticketmaster | none]'));
    const h2 = setup(l2.model, config(l2.dir));
    await h2.say('h_dean', '@trav how much are razzmatazz tickets?');
    expect(l2.chats[0]?.system).toContain(TICKETS_SECTION);
    expect(toolNames(l2.chats[0]!)).not.toContain('set_attendance');
  });

  it("r2: offline, bookings off: the can't-check line for the price part, as on main (attendance is not recorded offline)", async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say(
      'h_dean',
      "@trav henry can't make it. how much are razzmatazz tickets?",
    );
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(turn.note).toBe('tickets:no_search');
    // pinned (docs/QUESTIONS.md): offline, henry's "can't make it" is not written
    expect(turn.toolCalls).not.toContain('set_attendance');
    noPurchaseTrail(h, audit0);
  });

  it('r2: live, search off: the normal turn too, with the roster tool, not the code line', async () => {
    const l = live(() => text('noted'));
    const h = setup(l.model, undefined);
    const turn = await h.say(
      'h_dean',
      "@trav henry can't make it. how much are razzmatazz tickets?",
    );
    expect(groupTexts(turn)).not.toContain(TICKETS_CANT_CHECK_TEXT);
    expect(l.chats.length).toBeGreaterThan(0);
    for (const p of l.chats) {
      expect(hasSearchTool(p)).toBe(false);
      expect(toolNames(p)).toContain('set_attendance');
    }
  });
});
