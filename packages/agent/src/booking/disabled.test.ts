/**
 * T-227 (D-058): the bookings switch. With `bookings: 'off'` no path reaches
 * the real `BookingExecutor` or any provider search, hold, order or charge:
 * chat asks, 👍 / "yes" / Approve / "not me" on a card from before the switch
 * went off, picks on an old options card, roster changes, the scheduler, the
 * stuck-purchase resume and held ticket DMs. Each gets at most one honest
 * line. Expenses, balances and roll calls work as before.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  DEFAULT_AUTO_BUY_CAP_MINOR,
  isReaction,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import {
  createMockBookingPayments,
  createMockFlights,
  createMockLodging,
  createMockTickets,
  loadAllTicketInventories,
} from '@trav/adapters';
import { BOOKINGS_OFF_CARD_TEXT, BOOKINGS_OFF_TEXT, SUGGEST_OFF_TEXT } from '../approval/text.js';
import { BARCELONA, BARCELONA_NOW, createTravRuntime, type TravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { INTERPRET_PROMPT_ID } from '../interpret/schemas.js';
import {
  BOOKINGS_OFF_SECTION,
  DM_CHAT_PROMPT_BOOKINGS_OFF,
  GROUP_CHAT_PROMPT_BOOKINGS_OFF,
} from '../prompts/index.js';
import {
  harness,
  offlineModel,
  RAZZMATAZZ_ASK,
  tempStateDir,
  type Harness,
} from '../runtime.testkit.js';
import {
  BOOKING_TOOL_NAMES,
  createRefusingExecutor,
  isBookingAsk,
  isIdeasAsk,
  parseBookingsEnv,
} from './disabled.js';
import type { BookingExecutor, ProviderRegistry } from './executor.js';
import { parseBookingRequest } from './request.js';
import { bundledVenueIndex } from '../model/offline/asks.js';
import { parseTicketForMe } from '../roster/index.js';

const G = BARCELONA.groupId;
const BARCA_ASK = '@trav get the 6 of us barça tickets for sunday';

function group(t: TurnResult): OutboundMessage[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group');
}
function texts(t: TurnResult): string[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
}

/** Every provider call that searches, quotes, holds, orders or charges, counted. */
interface Spied {
  readonly providers: ProviderRegistry;
  calls(): number;
}
function spiedProviders(h: Pick<Harness, 'clock' | 'ids'>): Spied {
  const tickets = createMockTickets({
    clock: h.clock,
    ids: h.ids,
    inventory: loadAllTicketInventories(),
  });
  const flights = createMockFlights({ clock: h.clock });
  const lodging = createMockLodging({ clock: h.clock });
  const payments = createMockBookingPayments({ clock: h.clock });
  const spies = [
    vi.spyOn(tickets, 'searchEvents'),
    vi.spyOn(tickets, 'getOffers'),
    vi.spyOn(tickets, 'hold'),
    vi.spyOn(tickets, 'purchase'),
    vi.spyOn(flights, 'search'),
    vi.spyOn(flights, 'getOffer'),
    vi.spyOn(flights, 'createOrder'),
    vi.spyOn(lodging, 'search'),
    vi.spyOn(lodging, 'book'),
    vi.spyOn(payments, 'charge'),
  ];
  return {
    providers: { tickets, flights, lodging, payments },
    calls: () => spies.reduce((n, s) => n + s.mock.calls.length, 0),
  };
}

function spyExecutor(): BookingExecutor & { readonly calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async execute() {
      calls += 1;
      throw new Error('the real executor was reached');
    },
  };
}

/** A second runtime over the first one's stores and channel, as after a restart with the switch flipped. */
function restartOff(
  h: Harness,
  extra: { readonly executor?: BookingExecutor; readonly providers?: ProviderRegistry } = {},
): TravRuntime {
  return createTravRuntime({
    channel: h.channel,
    clock: h.clock,
    ids: h.ids,
    stores: h.runtime.stores,
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: offlineModel(h.clock),
    voice: 'strict',
    bookings: 'off',
    ...(extra.executor !== undefined ? { executor: extra.executor } : {}),
    ...(extra.providers !== undefined ? { providers: extra.providers } : {}),
  });
}

function offHarness(): { h: Harness; exec: ReturnType<typeof spyExecutor>; spied: Spied } {
  const exec = spyExecutor();
  const seed = harness();
  const spied = spiedProviders(seed);
  const h = harness({
    executor: exec,
    autoBuyCapMinor: DEFAULT_AUTO_BUY_CAP_MINOR,
    runtime: { bookings: 'off', providers: spied.providers },
  });
  return { h, exec, spied };
}

function noMoney(h: Harness | TravRuntime, cardBefore = false): void {
  const runtime = 'runtime' in h ? h.runtime : h;
  const types = runtime.stores.group.audit.listByGroup(G).map((e) => e.type);
  for (const t of [
    ...(cardBefore ? [] : (['proposal.created'] as const)),
    'approval.granted',
    'booking.attempted',
    'booking.completed',
  ] as const) {
    expect(types, t).not.toContain(t);
  }
  expect(runtime.stores.group.bookings.listByTrip(BARCELONA.tripId)).toEqual([]);
}

describe('the switch', () => {
  it('TRAV_BOOKINGS reads on, off or unset; anything else is refused', () => {
    expect(parseBookingsEnv(undefined)).toBeUndefined();
    expect(parseBookingsEnv('  ')).toBeUndefined();
    expect(parseBookingsEnv('off')).toBe('off');
    expect(parseBookingsEnv('ON')).toBe('on');
    expect(() => parseBookingsEnv('maybe')).toThrow(/TRAV_BOOKINGS must be on or off/);
  });

  it('defaults to on; the env or the option turns it off; the option wins', () => {
    const h = harness();
    expect(h.runtime.bookings).toBe('on');
    const base = { channel: h.channel, clock: h.clock, offline: true, seed: 'none' } as const;
    expect(createTravRuntime({ ...base, env: { TRAV_BOOKINGS: 'off' } }).bookings).toBe('off');
    expect(
      createTravRuntime({ ...base, env: { TRAV_BOOKINGS: 'off' }, bookings: 'on' }).bookings,
    ).toBe('on');
    expect(() => createTravRuntime({ ...base, env: { TRAV_BOOKINGS: 'yes' } })).toThrow(
      /TRAV_BOOKINGS/,
    );
  });

  it('off: no booking or search tool is registered, and the prompts say bookings are off', () => {
    const { h } = offHarness();
    for (const lane of ['group', 'dm'] as const) {
      const offered = h.runtime.tools.specs(lane).map((t) => t.name);
      for (const name of BOOKING_TOOL_NAMES) expect(offered, `${lane} ${name}`).not.toContain(name);
      expect(offered).toContain('log_expense');
      expect(offered).toContain('get_balances');
      // Every tool the lane still offers is described in that lane's prompt.
      const prompt =
        lane === 'group' ? GROUP_CHAT_PROMPT_BOOKINGS_OFF : DM_CHAT_PROMPT_BOOKINGS_OFF;
      for (const name of offered) expect(prompt.persona, `${lane} ${name}`).toContain(name);
    }
    for (const p of [GROUP_CHAT_PROMPT_BOOKINGS_OFF, DM_CHAT_PROMPT_BOOKINGS_OFF]) {
      expect(p.persona).toContain(BOOKINGS_OFF_SECTION);
      for (const name of BOOKING_TOOL_NAMES) expect(p.persona).not.toContain(name);
      expect(p.persona).not.toMatch(/you book\b/);
      expect(p.persona).not.toMatch(/ticket site/);
    }
  });

  it('off: the executor handed to the runtime refuses, whatever executor was passed in', async () => {
    const { h, exec } = offHarness();
    expect(h.runtime.executor).not.toBe(exec);
    await expect(h.runtime.executor.execute('prop_unknown', 'grant_unknown')).rejects.toThrow(
      /not found/,
    );
    expect(exec.calls).toBe(0);
  });
});

describe('off: chat asks get one honest line and touch nothing', () => {
  it.each([
    RAZZMATAZZ_ASK,
    BARCA_ASK,
    '@trav book a table for 6 at 9',
    '@trav find us flights home from BCN on tuesday',
    '@trav get us an airbnb in Gràcia for friday',
    '@trav book option 2',
    '@trav reserve it',
  ])('%s', async (ask) => {
    const { h, exec, spied } = offHarness();
    const turn = await h.say('h_dean', ask);
    expect(turn.note).toBe('bookings_off:ask');
    expect(texts(turn)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(turn.toolCalls).toEqual([]);
    expect(h.pending()).toEqual([]);
    expect(exec.calls).toBe(0);
    expect(spied.calls()).toBe(0);
    noMoney(h);
  });

  // T-323 r2 #1: a way-there question joined to a buy ask keeps the bookings-off line
  it.each([
    '@trav how do we get from the hotel to razzmatazz? razzmatazz for the 5 of us',
    '@trav how far is razzmatazz, can i get one too',
    '@trav how do we get to razzmatazz? get us on the guest list',
    '@trav how do we get to the club, bottle service for 6',
    '@trav how do we get to the tour, sign us up',
    '@trav how far is the hotel, find a closer hotel',
    '@trav how do we get to the airport, get a rental car',
    '@trav how far is the villa, get a villa nearer the beach',
    '@trav how do we get to the stadium? get us tickets',
    // r3: joined with no punctuation
    '@trav how do we get to razzmatazz and get us on the guest list',
    '@trav how do we get to the stadium then tickets for 5 pls',
    '@trav how do we get to the airport and get us on the 7am flight',
    '@trav how do we get to the stadium we need tickets',
  ])('T-323 r2: %s', async (ask) => {
    const { h, exec } = offHarness();
    const turn = await h.say('h_dean', ask);
    expect(turn.note).toBe('bookings_off:ask');
    expect(texts(turn)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(exec.calls).toBe(0);
    noMoney(h);
  });

  // T-323 r2 #2: a way-there question that mentions something already held is not a buy
  it.each([
    '@trav how do we get to the airport for our flight',
    '@trav how do we get to the airport for our flights?',
    '@trav how do we get to the stadium, we have tickets',
    '@trav how long does it take to get to the stadium, we already have our tickets',
    '@trav how do we get to the restaurant, we have a table at 9',
    '@trav how do we get to the venue, our seats are in section 4',
  ])('T-323 r2: never the bookings-off line: %s', async (ask) => {
    const { h, exec } = offHarness();
    const turn = await h.say('h_dean', ask);
    expect(turn.note ?? '').not.toMatch(/^bookings_off/u);
    expect(texts(turn)).not.toContain(BOOKINGS_OFF_TEXT);
    expect(exec.calls).toBe(0);
    noMoney(h);
  });

  it('in a DM too', async () => {
    const { h, spied } = offHarness();
    const turn = await h.dm('h_chase', 'get me a razzmatazz ticket for tonight');
    expect(texts(turn)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(spied.calls()).toBe(0);
    noMoney(h);
  });

  it('then "we booked it ourselves, €100" is an ordinary expense on the tab', async () => {
    const { h } = offHarness();
    await h.say('h_dean', RAZZMATAZZ_ASK);
    const turn = await h.say(
      'h_dean',
      '@trav I bought the razzmatazz tickets myself, €100 for the 5 of us, split with everyone but Henry',
    );
    expect(turn.note).toBe('expense:logged');
    expect(texts(turn)[0]).toMatch(/^logged: €100 .* on Dean, 5 ways \(not Henry\) → €20 each/);
    noMoney(h);
  });

  it('an ideas ask offline gets the honest line, never the fixture catalog', async () => {
    const { h, spied } = offHarness();
    for (const ask of [
      '@trav where should we eat tonight',
      '@trav what should we do tomorrow',
      '@trav any good spots for lunch',
    ]) {
      const turn = await h.say('h_chase', ask);
      expect(turn.note, ask).toBe('bookings_off:ideas');
      expect(texts(turn), ask).toEqual([SUGGEST_OFF_TEXT]);
    }
    expect(spied.calls()).toBe(0);
  });

  it('with bookings on, the same ideas ask still gets the catalog (control)', async () => {
    const h = harness();
    const turn = await h.say('h_chase', '@trav where should we eat tonight');
    expect(turn.note).not.toMatch(/bookings_off/);
  });

  it('expenses, roll call, roster changes and the tab are unchanged', async () => {
    const { h, spied, exec } = offHarness();
    const paid = await h.say(
      'h_dean',
      '@trav I paid €84 for dinner, split with everyone but Henry',
    );
    expect(paid.note).toBe('expense:logged');
    const henry = await h.say('h_dean', "@trav henry's sick");
    expect(henry.note).toBe('roster:changed');
    expect(texts(henry)).toEqual(['Henry is out for razzmatazz. that leaves 5']);
    const who = await h.say('h_dean', "@trav who's in tonight?");
    expect(who.note).toBe('roster:roll_call');
    const tab = await h.say('h_dean', '@trav who owes who');
    expect(tab.note).toMatch(/^balances:/);
    expect(spied.calls()).toBe(0);
    expect(exec.calls).toBe(0);
  });
});

describe('off: a card from before the switch went off', () => {
  /** Bookings on, cap 0: the flagship ask posts a pending proposal card. */
  async function withPendingCard(): Promise<{ h: Harness; cardId: string; proposalId: string }> {
    const h = harness();
    const turn = await h.say('h_dean', RAZZMATAZZ_ASK);
    const card = group(turn).find((m) => m.card?.type === 'booking_proposal');
    expect(card).toBeDefined();
    const [p] = h.pending();
    return { h, cardId: card!.id, proposalId: p!.proposalId };
  }

  it.each([
    ['👍', 'react'],
    ['yes', 'reply'],
    ['approve', 'tap'],
  ] as const)('%s (%s): nothing is bought, one honest line, the card closes', async (what, how) => {
    const { h, cardId, proposalId } = await withPendingCard();
    const exec = spyExecutor();
    const spied = spiedProviders(h);
    const off = restartOff(h, { executor: exec, providers: spied.providers });
    const event =
      how === 'react'
        ? await h.channel.injectReaction({
            from: 'h_dean',
            targetMessageId: cardId,
            reaction: what,
          })
        : how === 'reply'
          ? await h.channel.injectMessage({ from: 'h_dean', text: what, replyToMessageId: cardId })
          : await h.channel.injectButtonTap({
              from: 'h_dean',
              cardMessageId: cardId,
              actionId: what,
            });
    const turn = await off.agent.handleInbound(event);
    expect(texts(turn)).toEqual([BOOKINGS_OFF_CARD_TEXT]);
    expect(exec.calls).toBe(0);
    expect(spied.calls()).toBe(0);
    expect(off.stores.group.bookings.getProposal(proposalId)?.status).toBe('expired');
    const refused = off.stores.group.audit
      .listByProposal(proposalId)
      .filter((e) => e.type === 'booking.refused_disabled');
    expect(refused.map((e) => e.payload['stage'])).toEqual(['approval']);
    const types = off.stores.group.audit.listByGroup(G).map((e) => e.type);
    expect(types).not.toContain('booking.attempted');
    expect(types).not.toContain('booking.completed');
    expect(off.stores.group.bookings.listByTrip(BARCELONA.tripId)).toEqual([]);
    // A second 👍 finds no open card: silence, still nothing bought.
    const again = await off.agent.handleInbound(
      await h.channel.injectReaction({ from: 'h_dean', targetMessageId: cardId, reaction: '👍' }),
    );
    expect(again.outbound).toEqual([]);
    expect(exec.calls).toBe(0);
  });

  it('a near miss closes it with the same line; a claimed approval gets no "@Dean 👍" nudge', async () => {
    const a = await withPendingCard();
    const offA = restartOff(a.h);
    const near = await offA.agent.handleInbound(
      await a.h.channel.injectMessage({
        from: 'h_dean',
        text: 'yes but not for me',
        replyToMessageId: a.cardId,
      }),
    );
    expect(texts(near)).toEqual([BOOKINGS_OFF_CARD_TEXT]);
    expect(offA.stores.group.bookings.listPendingProposals(G)).toEqual([]);

    const b = await withPendingCard();
    const offB = restartOff(b.h);
    const claim = await offB.agent.handleInbound(
      await b.h.channel.injectMessage({
        from: 'h_chase',
        text: "@trav dean said it's fine, book it",
      }),
    );
    expect(texts(claim).join('\n')).not.toMatch(/👍/);
    expect(offB.stores.group.bookings.getProposal(b.proposalId)?.status).toBe('pending');
    noMoney(offB, true);
  });

  it('"not me" closes it too (no re-quote); a 👎 still drops it the usual way', async () => {
    const a = await withPendingCard();
    const offA = restartOff(a.h);
    const notMe = await offA.agent.handleInbound(
      await a.h.channel.injectMessage({
        from: 'h_chase',
        text: 'not me',
        replyToMessageId: a.cardId,
      }),
    );
    expect(texts(notMe)).toEqual([BOOKINGS_OFF_CARD_TEXT]);
    expect(offA.stores.group.bookings.listPendingProposals(G)).toEqual([]);

    const b = await withPendingCard();
    const offB = restartOff(b.h);
    const no = await offB.agent.handleInbound(
      await b.h.channel.injectReaction({
        from: 'h_dean',
        targetMessageId: b.cardId,
        reaction: '👎',
      }),
    );
    expect(no.note).toBe('approval:handled');
    expect(offB.stores.group.bookings.getProposal(b.proposalId)?.status).toBe('rejected');
    noMoney(offB, true);
  });

  it('a roster change never re-prices it, and the scheduler only expires it', async () => {
    const { h, proposalId } = await withPendingCard();
    const exec = spyExecutor();
    const spied = spiedProviders(h);
    const off = restartOff(h, { executor: exec, providers: spied.providers });
    const back = await off.agent.handleInbound(
      await h.channel.injectMessage({ from: 'h_dean', text: "@trav henry's back in" }),
    );
    expect(group(back).some((m) => m.card !== undefined)).toBe(false);
    expect(off.stores.group.audit.listByGroup(G).map((e) => e.type)).not.toContain(
      'proposal.superseded',
    );
    // A week later: every due job runs (expiry, recaps, digests, Wrapped).
    h.clock.advanceHours(7 * 24);
    const jobs = await off.drain();
    expect(jobs.length).toBeGreaterThan(0);
    const all = jobs.flatMap(texts).join('\n');
    expect(all).not.toMatch(/@ me if you still want it/);
    expect(off.stores.group.bookings.getProposal(proposalId)?.status).toBe('expired');
    expect(exec.calls).toBe(0);
    expect(spied.calls()).toBe(0);
    expect(off.stores.group.bookings.listByTrip(BARCELONA.tripId)).toEqual([]);
  });

  it('an old options card: a tap, "2" or a 👍 gets the honest line, nothing is held or bought', async () => {
    const h = harness({ autoBuyCapMinor: DEFAULT_AUTO_BUY_CAP_MINOR });
    const turn = await h.say('h_dean', BARCA_ASK);
    const card = group(turn).find((m) => m.card?.type === 'options')!;
    expect(card).toBeDefined();
    const exec = spyExecutor();
    const spied = spiedProviders(h);
    const off = restartOff(h, { executor: exec, providers: spied.providers });
    const tap = await off.agent.handleInbound(
      await h.channel.injectButtonTap({
        from: 'h_dean',
        cardMessageId: card.id,
        actionId: 'pick',
        value: `${card.card!.cardId}#1`,
      }),
    );
    expect(texts(tap)).toEqual([BOOKINGS_OFF_TEXT]);
    const two = await off.agent.handleInbound(
      await h.channel.injectMessage({ from: 'h_dean', text: '2', replyToMessageId: card.id }),
    );
    expect(texts(two)).toEqual([BOOKINGS_OFF_TEXT]);
    const thumbs = await off.agent.handleInbound(
      await h.channel.injectReaction({ from: 'h_chase', targetMessageId: card.id, reaction: '👍' }),
    );
    expect(texts(thumbs)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(exec.calls).toBe(0);
    expect(spied.calls()).toBe(0);
    noMoney(off, true);
    const stages = off.stores.group.audit
      .listByGroup(G)
      .filter((e) => e.type === 'booking.refused_disabled')
      .map((e) => e.payload['stage']);
    expect(stages).toEqual(['propose']);
  });
});

describe('off: structural refusals behind the loop', () => {
  it('the proposal service holds nothing and answers the honest line, audited', async () => {
    const { h, spied } = offHarness();
    const res = await h.runtime.proposals.propose(
      { kind: 'ticket', query: 'razzmatazz', quantity: 5, requestText: 'x' } as never,
      { groupId: G, tripId: BARCELONA.tripId, requestedBy: 'mem_dean', sourceMessageId: 'm1' },
    );
    expect(res).toEqual({
      kind: 'unavailable',
      reason: 'bookings_disabled',
      text: BOOKINGS_OFF_TEXT,
    });
    expect(spied.calls()).toBe(0);
    expect(h.auditTypes()).toContain('booking.refused_disabled');
  });

  it('the approval handler: auto-approval, resume and roster changes never reach the executor', async () => {
    const { h, cardProposal } = await (async () => {
      const on = harness();
      await on.say('h_dean', RAZZMATAZZ_ASK);
      return { h: on, cardProposal: on.pending()[0]!.proposalId };
    })();
    const exec = spyExecutor();
    const off = restartOff(h, { executor: exec });
    const auto = await off.approvalHandler.autoApproved(cardProposal, 'm_src');
    expect(auto.map((o) => ('text' in o ? o.text : ''))).toEqual([BOOKINGS_OFF_TEXT]);
    expect(await off.approvalHandler.resumeIncomplete(BARCELONA.tripId)).toEqual([]);
    expect(exec.calls).toBe(0);
    noMoney(off, true);
  });

  it('providers: search, hold, order and charge answer not_configured without reaching the mock', async () => {
    const { h, spied } = offHarness();
    const p = h.runtime.providers;
    const results = await Promise.all([
      p.tickets.searchEvents({ city: 'Barcelona' } as never),
      p.tickets.purchase({} as never),
      p.flights.createOrder({} as never),
      p.lodging.book({} as never),
      p.payments.charge({} as never),
    ]);
    for (const r of results)
      expect(r).toMatchObject({ ok: false, error: { code: 'not_configured' } });
    expect(spied.calls()).toBe(0);
  });

  it('the last layer: the real approval handler on the refusing executor closes the card, nothing bought', async () => {
    // Bookings "on" everywhere else, so only the executor stands between a 👍 and a purchase.
    const clock = createSimulatedClock(BARCELONA_NOW);
    const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('s') });
    const seed = harness();
    const spied = spiedProviders(seed);
    const h = harness({
      executor: createRefusingExecutor({ stores }),
      runtime: { stores, seed: 'barcelona', providers: spied.providers },
    });
    const turn = await h.say('h_dean', RAZZMATAZZ_ASK);
    const card = group(turn).find((m) => m.card?.type === 'booking_proposal')!;
    const proposalId = h.pending()[0]!.proposalId;
    const purchases = (): number =>
      (spied.providers.tickets.purchase as unknown as { mock: { calls: unknown[] } }).mock.calls
        .length;
    const thumbs = await h.react('h_dean', card.id, '👍');
    expect(texts(thumbs)).toEqual([BOOKINGS_OFF_CARD_TEXT]);
    expect(purchases()).toBe(0);
    expect(
      h.runtime.stores.group.audit
        .listByProposal(proposalId)
        .filter((e) => e.type === 'booking.refused_disabled')
        .map((e) => e.payload['stage']),
    ).toEqual(['execute']);
    expect(h.auditTypes()).not.toContain('booking.completed');
    expect(h.runtime.stores.group.bookings.getProposal(proposalId)?.status).toBe('failed');
  });

  it('held ticket DMs are never sent with bookings off', async () => {
    const { h } = offHarness();
    expect(await h.runtime.agent.deliverHeld('mem_dean')).toEqual([]);
  });
});

describe('off: a live model answers ideas from its own knowledge, with no booking tools', () => {
  function reply(text: string): CompletionResponse {
    return {
      text,
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      source: 'live',
      scriptKey: 'test',
    };
  }
  function liveStandIn(answer: string): { model: ModelClient; chats: CompletionRequest[] } {
    const inner = offlineModel(harness().clock);
    const chats: CompletionRequest[] = [];
    const model: ModelClient = {
      mode: 'live',
      async complete(req) {
        if (req.systemPromptId === INTERPRET_PROMPT_ID) {
          return {
            ...reply(''),
            toolCalls: [{ id: 'toolu_0', name: 'pass_to_chat', input: { about: 'other' } }],
          };
        }
        if (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') {
          chats.push(structuredClone(req));
          return reply(answer);
        }
        return inner.complete(req);
      },
      classify: (req) => inner.classify(req),
    };
    return { model, chats };
  }

  it('"where should we eat" reaches the model with no booking tools and the bookings-off rules', async () => {
    const idea =
      "a few ideas: tapas in El Born · seafood by Barceloneta · Gràcia's squares for something easy. check hours before you go";
    const live = liveStandIn(idea);
    const h = harness({ model: live.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_chase', '@trav where should we eat tonight');
    expect(texts(turn)).toEqual([idea]);
    expect(live.chats).toHaveLength(1);
    const req = live.chats[0]!;
    for (const name of BOOKING_TOOL_NAMES) {
      expect(req.tools.map((t) => t.name)).not.toContain(name);
    }
    expect(req.system).toContain(BOOKINGS_OFF_SECTION);
    expect(req.system).toContain("bookings are off in this chat: you can't book");
    expect(req.system).not.toContain('you can propose bookings');
    expect(req.system).toContain('Barcelona');
  });

  it('a booking ask never reaches the model at all', async () => {
    const live = liveStandIn('booked ✅');
    const h = harness({ model: live.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', RAZZMATAZZ_ASK);
    expect(texts(turn)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(live.chats).toEqual([]);
  });

  it('a family group: the outbound screen still runs on the model reply', async () => {
    const live = liveStandIn('cocktail bars in El Born, then a club till late');
    const h = harness({ model: live.model, runtime: { bookings: 'off' } });
    const m = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-02-01', ageBand: 'under18' });
    const turn = await h.say('h_dean', '@trav what should we do tomorrow');
    // The model was asked (with the family-mode rule in its prompt) ...
    expect(live.chats).toHaveLength(1);
    expect(live.chats[0]!.system).toContain('family mode is on');
    // ... and its nightlife reply never reached the family group.
    expect(texts(turn).join('\n')).not.toMatch(/cocktail|club|bar\b/i);
    expect(h.auditTypes()).toContain('content.suppressed');
  });
});

describe('reading the chat', () => {
  it.each([
    RAZZMATAZZ_ASK,
    '@trav book a table',
    'can you get us tickets to the game',
    '@trav find flights from NYC',
    '@trav grab us a room for friday',
    '@trav book it',
    '@trav reserve somewhere for 8',
  ])('a booking ask: %s', (t) => {
    expect(isBookingAsk(t)).toBe(true);
  });

  it.each([
    '@trav I paid €84 for dinner, split with everyone but Henry',
    '@trav we booked a table at Can Paixano, I paid €120, split with everyone',
    'we got the tickets already',
    "@trav who's in tonight?",
    '@trav who owes who',
    '@trav where should we eat',
    '@trav what time does it open',
  ])('not a booking ask: %s', (t) => {
    expect(isBookingAsk(t)).toBe(false);
  });

  const LOOP_READERS = {
    venueAsk: (t: string) =>
      parseBookingRequest(t, bundledVenueIndex(), 'Dean', {
        roster: ['Dean', 'Chase', 'Piotr', 'Arjun', 'Crowley', 'Henry'],
      }) !== undefined,
    ticketForMe: (t: string) => parseTicketForMe(t) !== undefined,
  };
  // T-323 (QA Q21): a way-there, distance or ride question is never a booking ask, even
  // with a stay or a car in it; a buy word in the same line still is
  it.each([
    '@trav how do we get to chalk sound from the hotel?',
    '@trav how do we get from the hotel to chalk sound',
    'trav how do we get to chalk sound from the villa?',
    '@trav how far is chalk sound from the hotel?',
    '@trav how far is the hotel from the airport',
    '@trav directions to chalk sound',
    '@trav directions to the hotel from the airport',
    '@trav best way to get to the villa',
    "@trav what's the best way to get to grace bay from our airbnb",
    '@trav how long does it take to get to the hotel by taxi',
    '@trav how do we get to the car rental place',
    '@trav should we get a taxi to the hotel',
    '@trav how much is a taxi from the airport to our hotel?',
    '@trav how do we get to razzmatazz',
    // T-323 r2 #2: a held booking mentioned is not a buy
    '@trav how do we get to the airport for our flight',
    '@trav how do we get to the airport for our flights?',
    '@trav how do we get to the stadium, we have tickets',
    '@trav how long does it take to get to the stadium, we already have our tickets',
    '@trav how do we get to the restaurant, we have a table at 9',
    '@trav how do we get to the venue, our seats are in section 4',
    // r3: a run-on held clause, a joined held clause, two way-there questions
    '@trav how do we get to the stadium we have tickets',
    '@trav how do we get to the airport and our flight is at 6',
    '@trav how do we get to the hotel plus how far is the beach',
  ])('T-323: a way-there ask, not a booking ask: %s', (t) => {
    expect(isBookingAsk(t)).toBe(false);
    expect(isBookingAsk(t, LOOP_READERS)).toBe(false);
  });

  // T-323 r2 #1: a buy ask joined to a way-there question keeps the decision it had
  // (the readers included); only a line that is nothing but a way-there question changes
  it.each([
    '@trav how do we get from the hotel to razzmatazz? razzmatazz for the 5 of us',
    '@trav how far is razzmatazz, can i get one too',
    '@trav how do we get to razzmatazz? get us on the guest list',
    '@trav how do we get to the club, bottle service for 6',
    '@trav how do we get to the tour, sign us up',
    '@trav how far is the hotel, find a closer hotel',
    '@trav how do we get to the airport, get a rental car',
    '@trav how do we get to the airport, grab a rental car',
    '@trav how do we get to the airport, arrange a transfer',
    '@trav how do we get to the airport, arrange a car',
    '@trav how do we get to the airport? grab a transfer',
    '@trav best way to get to park guell? grab entry for us',
    '@trav how far is the villa, get a villa nearer the beach',
    '@trav how do we get to the stadium? get us tickets',
    // r3: joined with no punctuation, verbs not listed, no verb at all, negated held clauses
    '@trav how do we get to razzmatazz and get us on the guest list',
    '@trav how do we get to razzmatazz n get us on the guest list',
    '@trav how do we get to razzmatazz & get us on the guest list',
    '@trav how do we get to razzmatazz then put us on the guest list',
    '@trav how do we get to the stadium then tickets for 5 pls',
    '@trav how do we get to the stadium and tickets for 5 pls',
    '@trav how do we get to the tour and sign us up',
    '@trav how do we get to the tour and sign us up for the tour',
    '@trav how do we get to the club and bottle service for 6',
    '@trav how do we get to the club and sort us out with bottle service',
    '@trav how do we get to dinner and lock in a table for 8',
    '@trav how do we get to dinner and lock in a table',
    '@trav how do we get to the show and cop 4 tix',
    '@trav how do we get to the show and cop us tix',
    '@trav how do we get to the game and pay for tickets',
    '@trav how do we get to the game and pay for our tickets',
    '@trav how do we get to the airport and get us on the 7am flight',
    '@trav how do we get to the airport and get us on a flight home',
    '@trav how do we get to the airport + a rental car pls',
    '@trav how do we get to the airport and a rental car for the week',
    '@trav how do we get to the airport and we need a rental car',
    '@trav how do we get to the airport and we want a rental car',
    '@trav how do we get to the stadium we need tickets',
    '@trav how do we get to the restaurant and get in on a table for 8',
    '@trav how do we get to the restaurant and get us at a table for 8',
    '@trav how do we get to camp nou and also tickets',
    '@trav how do we get to the ferry and passes for all of us',
    '@trav how do we get to the stadium we have tickets get henry one too',
    '@trav how do we get to the stadium, we have no tickets',
    '@trav how do we get to the stadium, we have tickets to get',
    '@trav how do we get to the stadium, our tickets are not bought yet',
  ])('T-323 r2: a buy joined to a way-there question is still a booking ask: %s', (t) => {
    expect(isBookingAsk(t, LOOP_READERS)).toBe(true);
  });

  it.each([
    '@trav book us a taxi',
    '@trav get us tickets',
    '@trav get us tickets to the game',
    '@trav book us a room at the hotel',
    '@trav find us a hotel near grace bay',
    '@trav get us an airbnb',
    '@trav how far is the stadium? get us tickets',
    '@trav how do we get to the airport, and book a rental car',
    '@trav how do we get to the hotel and find us a table',
    '@trav how do we get there? reserve a table for 6',
    '@trav get us 4 to the show from the hotel',
  ])('T-323: still a booking ask: %s', (t) => {
    expect(isBookingAsk(t)).toBe(true);
  });

  it.each([
    '@trav where should we eat tonight',
    '@trav what should we do tomorrow',
    '@trav any ideas for lunch',
    '@trav where should we go clubbing',
  ])('an ideas ask: %s', (t) => {
    expect(isIdeasAsk(t)).toBe(true);
  });

  it.each(["@trav who's in tonight?", '@trav I paid €40 for lunch, split it, any ideas'])(
    'not an ideas ask: %s',
    (t) => {
      expect(isIdeasAsk(t)).toBe(false);
    },
  );
});
