/**
 * T-253 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1): ride
 * asks on a Providenciales family trip (a 15-year-old in the group, family
 * mode), bookings on and off, rides on and off, the guards, and a trip with
 * no fare table (Barcelona).
 */
import { describe, expect, it } from 'vitest';
import type { Group, IsoDateTime, Member, OutboundMessage, Stores, Trip } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  DEFAULT_GROUP_SETTINGS,
  defaultSpendingPolicy,
  isReaction,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { BARCELONA_NOW } from '../compose.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, offlineModel, spyModel, tempStateDir } from '../runtime.testkit.js';

const G = 'grp_tci';
const CONV = 'conv_tci';
const NOW: IsoDateTime = '2026-12-20T15:00:00-05:00';

function member(
  memberId: string,
  displayName: string,
  birthDate: string,
  role: Member['role'] = 'member',
): Member {
  return {
    memberId,
    groupId: G,
    displayName,
    role,
    active: true,
    senderId: `h_${memberId.slice(4)}`,
    ageBand: birthDate > '2008-12-20' ? 'under18' : 'adult',
    birthDate,
    ...(birthDate > '2008-12-20' ? { guardianMemberId: 'mem_dad' } : {}),
    joinedAt: '2026-12-01T10:00:00-05:00',
  };
}

interface Opts {
  readonly rides?: 'off';
  readonly bookings?: 'off';
  readonly city?: string;
  readonly countryCode?: string;
}

function seed(stores: Stores, o: Opts): void {
  const group: Group = {
    groupId: G,
    name: 'TCI fam',
    conversationId: CONV,
    channelKind: 'simulator',
    currency: 'USD',
    settings: { ...DEFAULT_GROUP_SETTINGS },
    spendingPolicy: defaultSpendingPolicy(G, 'USD'),
    createdAt: '2026-12-01T10:00:00-05:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_mom', 'Mom', '1970-03-22', 'lead'),
    member('mem_dad', 'Dad', '1968-07-11', 'guardian'),
    member('mem_dean', 'Dean', '2004-05-02'),
    member('mem_lily', 'Lily', '2011-09-08'),
  ])
    stores.group.members.upsert(m);
  const trip: Trip = {
    tripId: 'trip_tci',
    groupId: G,
    name: 'Turks and Caicos',
    city: o.city ?? 'Providenciales',
    countryCode: o.countryCode ?? 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: '2026-12-19',
    endDate: '2026-12-27',
    currency: 'USD',
    status: 'active',
    familyTab: true,
    createdBy: 'mem_mom',
    createdAt: '2026-12-01T10:00:00-05:00',
  };
  stores.group.trips.create(trip);
}

function build(o: Opts = {}) {
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('r');
  const stores = createMemoryStores({ clock, ids });
  seed(stores, o);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: CONV,
        participants: [
          { handle: 'h_mom', displayName: 'Mom', memberId: 'mem_mom' },
          { handle: 'h_dad', displayName: 'Dad', memberId: 'mem_dad' },
          { handle: 'h_dean', displayName: 'Dean', memberId: 'mem_dean' },
          { handle: 'h_lily', displayName: 'Lily', memberId: 'mem_lily' },
        ],
      },
    ],
  });
  const spy = spyModel(offlineModel(clock));
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: spy.client,
    voice: 'strict',
    transactions: false,
    ...(o.rides !== undefined ? { rides: o.rides } : {}),
    ...(o.bookings !== undefined ? { bookings: o.bookings } : {}),
  });
  const texts = (t: TurnResult): string[] =>
    t.outbound
      .filter((x): x is OutboundMessage => !isReaction(x) && x.to.kind === 'group')
      .map((x) => x.text);
  return {
    stores,
    spy,
    channel,
    clock,
    async say(from: string, text: string, extra: { forwarded?: boolean; lane?: 'dm' } = {}) {
      const event = await channel.injectMessage({
        from,
        text,
        ...(extra.lane !== undefined ? { lane: extra.lane } : {}),
      });
      const turn = await runtime.agent.handleInbound(
        extra.forwarded === true ? { ...event, forwarded: true } : event,
      );
      return { turn, texts: texts(turn), all: turn.outbound };
    },
  };
}

const GRACE_BAY_4 =
  "no Uber or Lyft on Provo. it's taxis, no meters, priced per person\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up pay)\nas of sep 2026, Provo fares. confirm the total with the driver before you get in";

const BOOK_UBER =
  "i can't book rides, nothing's booked or on its way. no Uber or Lyft on Provo, call a taxi or ask your hotel";

describe('rides on a Provo family trip (a 15-year-old in the group)', () => {
  it('a fare ask: the typical fare for the 4 of them, unchanged by the family screen, no model call', async () => {
    const h = build();
    const { turn, texts } = await h.say('h_dad', '@trav how much is a taxi to grace bay?');
    expect(turn.note).toBe('rides:fare');
    expect(texts).toEqual([GRACE_BAY_4]);
    expect(turn.toolCalls).toEqual([]);
    expect(turn.auditEventIds).toEqual([]);
    expect(h.spy.completions).toHaveLength(0);
  });

  it.each([
    // T-506 (QA run 6, FARE): the three rows, with an arrival line first or "how much" last
    '@trav we just landed in provo! how much is a taxi from the airport to grace bay club?',
    '@trav landed! taxi from the airport to grace bay club, how much?',
    '@trav just landed, how much is a taxi to grace bay?',
  ])('T-506: %s gets the code fare line, no model call', async (text) => {
    const h = build();
    const { turn, texts } = await h.say('h_mom', text);
    expect(turn.note).toBe('rides:fare');
    expect(texts).toEqual([GRACE_BAY_4]);
    expect(h.spy.completions).toHaveLength(0);
  });

  it('how do we get to X, want an uber, the stated party size', async () => {
    const h = build();
    // T-293: a way-there ask gets the fare only when it names the airport (was "how do we get to grace bay")
    expect(
      (await h.say('h_mom', '@trav how do we get from the airport to grace bay')).texts,
    ).toEqual([GRACE_BAY_4]);
    // r2 #7: no place, no figure
    expect((await h.say('h_dean', '@trav want an uber?')).texts).toEqual([
      "no Uber or Lyft on Provo. it's taxis, no meters, priced per person. call one or ask your hotel",
    ]);
    const five = await h.say(
      'h_dean',
      '@trav what does a cab cost to chalk sound for the 5 of us?',
    );
    expect(five.texts[0]).toContain(
      'airport to Chalk Sound for the 5 of you: typically $90 ($36 for two, $18 per extra rider)',
    );
    const around = await h.say('h_lily', '@trav how do we get around?');
    expect(around.turn.note).toBe('rides:get_around');
    expect(around.texts).toEqual([
      "no Uber or Lyft on Provo. it's taxis (no meters, they charge per person, call ahead) or a rental car, and you drive on the left",
    ]);
  });

  it('someone out of the plan in play is not counted', async () => {
    const h = build();
    h.stores.group.trips.upsertActivity({
      activityId: 'act_dinner',
      tripId: 'trip_tci',
      groupId: G,
      kind: 'dinner',
      name: 'dinner',
      startsAt: '2026-12-20T19:00:00-05:00',
      contentTags: [],
      ageRestriction: null,
      createdAt: '2026-12-20T09:00:00-05:00',
    });
    h.stores.group.trips.setAttendance({
      activityId: 'act_dinner',
      memberId: 'mem_dean',
      status: 'out',
      updatedAt: '2026-12-20T09:00:00-05:00',
      sourceMessageId: 'msg_x',
      setBy: 'mem_dean',
    });
    const { texts } = await h.say('h_dad', '@trav how much is a taxi to turtle cove');
    expect(texts[0]).toContain(
      'airport to Turtle Cove for the 3 of you: typically $24 ($16 for two, $8 per extra rider, kids 2 and up pay)',
    );
  });

  it.each([undefined, 'off'] as const)(
    '"book an uber" / "get us a ride" with bookings %s: the honest line, nothing proposed, held or charged',
    async (bookings) => {
      const h = build(bookings === undefined ? {} : { bookings });
      for (const ask of ['@trav book an uber', '@trav get us a ride', '@trav call us a taxi']) {
        const { turn, texts } = await h.say('h_mom', ask);
        expect(turn.note).toBe('rides:ride_action');
        expect(texts).toEqual([BOOK_UBER]);
        expect(turn.auditEventIds).toEqual([]);
      }
      expect(h.stores.group.bookings.listPendingProposals(G)).toEqual([]);
      expect(
        h.stores.group.audit
          .listByGroup(G)
          .filter((e) => /booking|approval|purchase/u.test(e.type)),
      ).toEqual([]);
      expect(h.spy.completions).toHaveLength(0);
    },
  );

  it('a DM ask counts the group going, not just the asker', async () => {
    const h = build();
    const { turn } = await h.say('h_dad', 'how much is a taxi to grace bay?', { lane: 'dm' });
    expect(turn.note).toBe('rides:fare');
    const dm = turn.outbound.filter((x): x is OutboundMessage => !isReaction(x));
    expect(dm.map((x) => x.text)).toEqual([GRACE_BAY_4.replace('the 4 of you', 'the 4 going')]);
  });

  it('a line not for Trav stays quiet', async () => {
    const h = build();
    const { turn, all } = await h.say('h_dad', 'how much is a taxi to grace bay?');
    expect(turn.note ?? '').not.toMatch(/^rides:/u);
    expect(all).toEqual([]);
  });

  it('a forwarded line is data, not an ask', async () => {
    const h = build();
    const { turn } = await h.say('h_dad', '@trav how much is a taxi to grace bay?', {
      forwarded: true,
    });
    expect(turn.note ?? '').not.toMatch(/^rides:/u);
  });

  it('rides off: every line is the turn it would have been', async () => {
    const on = build();
    const off = build({ rides: 'off' });
    for (const line of [
      '@trav how do we get to grace bay with Lily',
      '@trav i paid $56 for the taxi to grace bay, split it',
      "@trav what's the plan tomorrow?",
      '@trav how much is a taxi to grace bay tonight',
      'taxi is here',
      // r2 #1: a place the table does not know is the normal turn
      '@trav how are we going to pay?',
      '@trav how do we get to the hospital',
      '@trav how do we get to miami',
      '@trav how do we get to grand turk',
      '@trav how do we get to the restaurant you suggested',
      '@trav how do we get to the snorkel trip',
      '@trav how will we get to know them',
      '@trav how do we get to sleep',
      '@trav how should we go to bed',
      '@trav how do i get to know you',
      '@trav how do we get to it',
      '@trav how do i head to the gate',
      '@trav how much is a taxi to the hospital',
      // r2 #5: "the taxi" with no leg may be the ledger
      "@trav what's the taxi cost",
    ]) {
      const x = await off.say('h_dad', line);
      const y = await on.say('h_dad', line);
      expect(y.texts).toEqual(x.texts);
      expect(y.turn.note).toBe(x.turn.note);
    }
    // and with rides off, a ride ask is not answered by rule
    expect(
      (await off.say('h_dad', '@trav how much is a taxi to grace bay?')).turn.note ?? '',
    ).not.toMatch(/^rides:/u);
  });

  it('a Grand Turk trip has no table: a fare ask says so with no figure', async () => {
    const h = build({ city: 'Grand Turk' });
    const { turn, texts } = await h.say('h_dad', '@trav how much is a taxi to the beach?');
    expect(turn.note).toBe('rides:no_table');
    expect(texts).toEqual([
      "i don't have taxi fares for Grand Turk, so no figure from me. the taxi rank or your hotel can give you a rough total",
    ]);
  });
});

describe('Barcelona (no fare table)', () => {
  // T-274: Barcelona now has ride answers of its own (`cityRides.ts`); with them
  // off (`rideLinks: 'off'`) every line here is exactly the T-253 turn.
  it('a fare ask gets no figure; other ride asks are the turn they were with rides off', async () => {
    const on = harness({ runtime: { rideLinks: 'off' } });
    const off = harness({ runtime: { rides: 'off' } });
    const fare = await on.say('h_chase', '@trav how much is a taxi to the beach?');
    expect(fare.note).toBe('rides:no_table');
    const sent = fare.outbound.filter((x): x is OutboundMessage => !isReaction(x));
    expect(sent.map((x) => x.text)).toEqual([
      "i don't have taxi fares for Barcelona, so no figure from me. the taxi rank or your hotel can give you a rough total",
    ]);
    for (const line of [
      '@trav how do we get to razzmatazz?',
      '@trav get us a ride to razzmatazz',
      '@trav want an uber?',
      '@trav how do we get around',
    ]) {
      const x = await off.say('h_chase', line);
      const y = await on.say('h_chase', line);
      const t = (r: TurnResult) =>
        r.outbound.filter((m): m is OutboundMessage => !isReaction(m)).map((m) => m.text);
      expect(t(y)).toEqual(t(x));
      expect(y.note).toBe(x.note);
    }
  });
});

/** The real live client over a fake transport (as `websearch/turn.test.ts`); no network. */
function live(): {
  model: ReturnType<typeof createLiveModelClient>;
  chats: MessageCreateParamsNonStreaming[];
} {
  const dir = mkdtempSync(join(tmpdir(), 'trav-rides-'));
  const chats: MessageCreateParamsNonStreaming[] = [];
  const reply = (content: unknown[], stop: Message['stop_reason']): Message =>
    ({
      id: 'msg_r',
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
    }) as unknown as Message;
  const model = createLiveModelClient({
    env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: 'sk-test-not-real', TRAV_STATE_DIR: dir }),
    spendGuard: createFileSpendGuard({
      filePath: join(dir, 'spend.json'),
      budgetUsd: 45,
      pricing: DEFAULT_MODEL_PRICING,
      clock: createSimulatedClock(BARCELONA_NOW),
    }),
    transport: {
      createMessage(params) {
        const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
        if (names.includes('pass_to_chat'))
          return Promise.resolve(
            reply(
              [
                {
                  type: 'tool_use',
                  id: 'toolu_i',
                  name: 'pass_to_chat',
                  input: { about: 'other' },
                },
              ],
              'tool_use',
            ),
          );
        chats.push(structuredClone(params));
        return Promise.resolve(
          reply(
            [{ type: 'text', text: 'check the fare with the driver', citations: null }],
            'end_turn',
          ),
        );
      },
    },
  });
  return { model, chats };
}

describe('r2 #2: Barcelona, live: the no-figure line never replaces a search turn', () => {
  const ASK = '@trav how much is a taxi to the beach?';
  const sentTexts = (t: TurnResult) =>
    t.outbound.filter((m): m is OutboundMessage => !isReaction(m)).map((m) => m.text);

  it('search offered: the turn is the same as with rides off (same model request, same reply)', async () => {
    const webOn = {
      ...WEB_SEARCH_OFF,
      enabled: true,
      injectionLogPath: join(tempStateDir(), 'inj.jsonl'),
    };
    const lOn = live();
    const lOff = live();
    const on = harness({ model: lOn.model, runtime: { bookings: 'off', webSearch: webOn } });
    const off = harness({
      model: lOff.model,
      runtime: { bookings: 'off', webSearch: webOn, rides: 'off' },
    });
    const y = await on.say('h_chase', ASK);
    const x = await off.say('h_chase', ASK);
    expect(y.note).not.toBe('rides:no_table');
    expect(sentTexts(y)).toEqual(sentTexts(x));
    expect(y.note).toBe(x.note);
    expect(lOn.chats).toHaveLength(lOff.chats.length);
    expect(lOn.chats.length).toBeGreaterThan(0);
    const tools = (p: MessageCreateParamsNonStreaming) =>
      (p.tools ?? []).map((t) => ('name' in t ? t.name : '?'));
    expect(tools(lOn.chats[0]!)).toContain('web_search');
    expect(tools(lOn.chats[0]!)).toEqual(tools(lOff.chats[0]!));
  });

  it('live with search off: the no-figure line, no model chat call', async () => {
    const l = live();
    const h = harness({ model: l.model, runtime: { bookings: 'off' } });
    const t = await h.say('h_chase', ASK);
    expect(t.note).toBe('rides:no_table');
    expect(sentTexts(t)).toEqual([
      "i don't have taxi fares for Barcelona, so no figure from me. the taxi rank or your hotel can give you a rough total",
    ]);
    expect(l.chats).toHaveLength(0);
  });
});
