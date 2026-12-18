/**
 * T-293 (QA Q4) through the real agent loop (`createTravRuntime`, offline,
 * TRAV_OFFLINE=1, bookings off as on the live line): on a Providenciales
 * trip, "how do we get to chalk sound" is a directions ask, never the
 * airport taxi fare. A stand-in model writes the place answer; code builds
 * the directions link. No network.
 *
 * Decided here (D-0 entry T-293): a way-there ask gets the fare table only
 * when it names the airport as the start ("from the airport to …"). With no
 * start named it is the directions answer before the trip, on arrival day
 * and mid-trip alike: nobody said they are at the airport. Fare asks ("how
 * much is a cab to grace bay") keep the T-253 line, which names the leg as
 * "airport to …".
 */
import { describe, expect, it } from 'vitest';
import type {
  Group,
  IsoDate,
  IsoDateTime,
  Member,
  OutboundMessage,
  Stores,
  Trip,
} from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  DEFAULT_GROUP_SETTINGS,
  defaultSpendingPolicy,
  isReaction,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionResponse, ModelClient } from '../model/client.js';
import { offlineModel, tempStateDir } from '../runtime.testkit.js';

const G = 'grp_tci';
const CONV = 'conv_tci';
const DIR = 'https://www.google.com/maps/dir/?api=1&destination=';
const START: IsoDate = '2026-12-26';
/** Day 6 of the trip, mid-afternoon on Provo (QA journey T). */
const MID_TRIP: IsoDateTime = '2026-12-31T14:00:00-05:00';
const ARRIVAL_DAY: IsoDateTime = '2026-12-26T16:00:00-05:00';
const BEFORE: IsoDateTime = '2026-12-20T10:00:00-05:00';

const APPS = "no Uber or Lyft on Provo. it's taxis, no meters, priced per person";
const TAIL = 'as of sep 2026, Provo fares. confirm the total with the driver before you get in';
const GRACE_BAY_4 = `${APPS}\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up pay)\n${TAIL}`;
const CHALK_SOUND_4 = `${APPS}\nairport to Chalk Sound for the 4 of you: typically $72 ($36 for two, $18 per extra rider, kids 2 and up pay)\n${TAIL}`;

/** The model's directions answer (a family-safe kind, as the family prompt asks). */
const CHALK_ANSWER =
  '[map: Chalk Sound, Providenciales, beach]\nabout 20 min by car from grace bay, park at sapodilla bay';
const CHALK_LINK = `${DIR}Chalk+Sound,+Providenciales&travelmode=driving`;

function member(memberId: string, displayName: string, birthDate: string): Member {
  const minor = birthDate > '2008-12-31';
  return {
    memberId,
    groupId: G,
    displayName,
    role: memberId === 'mem_pat' ? 'lead' : 'member',
    active: true,
    senderId: `h_${memberId.slice(4)}`,
    ageBand: minor ? 'under18' : 'adult',
    birthDate,
    ...(minor ? { guardianMemberId: 'mem_pat' } : {}),
    joinedAt: '2026-12-01T10:00:00-05:00',
  };
}

interface Stand {
  readonly model: ModelClient;
  /** How many chat (non-interpreter) calls the model got. */
  readonly chatCalls: () => number;
}

/** A stand-in model: the interpreter hands the turn to chat; every chat call answers `reply`. */
function stand(reply: string, now: IsoDateTime): Stand {
  const inner = offlineModel(createSimulatedClock(now));
  let calls = 0;
  const model: ModelClient = {
    mode: 'offline',
    async complete(req): Promise<CompletionResponse> {
      if (req.systemPromptId === 'interpret_v1')
        return {
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'script',
          scriptKey: 'x',
        };
      calls++;
      return {
        text: reply,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'script',
        scriptKey: 'x',
      };
    },
    classify: (req) => inner.classify(req),
  };
  return { model, chatCalls: () => calls };
}

interface Opts {
  readonly now?: IsoDateTime;
  readonly reply?: string;
  /** A lodging activity with this address. */
  readonly lodging?: string;
}

function seed(stores: Stores, o: Opts): void {
  const group: Group = {
    groupId: G,
    name: 'turks and caicos',
    conversationId: CONV,
    channelKind: 'simulator',
    currency: 'USD',
    settings: { ...DEFAULT_GROUP_SETTINGS },
    spendingPolicy: defaultSpendingPolicy(G, 'USD'),
    createdAt: '2026-12-01T10:00:00-05:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_pat', 'Pat', '1972-03-14'),
    member('mem_sam', 'Sam', '1970-11-02'),
    member('mem_robin', 'Robin', '2003-06-30'),
    member('mem_kit', 'Kit', '2012-01-20'),
  ])
    stores.group.members.upsert(m);
  const trip: Trip = {
    tripId: 'trip_tci',
    groupId: G,
    name: 'turks and caicos',
    city: 'Providenciales',
    countryCode: 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: START,
    endDate: '2027-01-02',
    currency: 'USD',
    status: 'active',
    familyTab: true,
    splitStyle: 'family',
    createdBy: 'mem_pat',
    createdAt: '2026-12-01T10:00:00-05:00',
  };
  stores.group.trips.create(trip);
  if (o.lodging !== undefined)
    stores.group.trips.upsertActivity({
      activityId: 'act_villa',
      tripId: 'trip_tci',
      groupId: G,
      kind: 'lodging',
      name: 'the villa',
      address: o.lodging,
      startsAt: `${START}T15:00:00-05:00`,
      contentTags: [],
      ageRestriction: null,
      createdAt: '2026-12-01T10:00:00-05:00',
    });
}

function build(o: Opts = {}) {
  const now = o.now ?? MID_TRIP;
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('r');
  const stores = createMemoryStores({ clock, ids });
  seed(stores, o);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: CONV,
        participants: [
          { handle: 'h_pat', displayName: 'Pat', memberId: 'mem_pat' },
          { handle: 'h_sam', displayName: 'Sam', memberId: 'mem_sam' },
          { handle: 'h_robin', displayName: 'Robin', memberId: 'mem_robin' },
          { handle: 'h_kit', displayName: 'Kit', memberId: 'mem_kit' },
        ],
      },
    ],
  });
  const s = stand(o.reply ?? CHALK_ANSWER, now);
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: s.model,
    voice: 'strict',
    transactions: false,
    bookings: 'off',
  });
  const texts = (t: TurnResult): string[] =>
    t.outbound
      .filter((x): x is OutboundMessage => !isReaction(x) && x.to.kind === 'group')
      .map((x) => x.text);
  return {
    stores,
    chatCalls: s.chatCalls,
    async say(from: string, text: string) {
      const event = await channel.injectMessage({ from, text });
      const turn = await runtime.agent.handleInbound(event);
      return { turn, texts: texts(turn) };
    },
  };
}

const noFare = (texts: readonly string[]): void => {
  const all = texts.join('\n');
  expect(all).not.toMatch(/\$\d/u);
  expect(all).not.toContain('airport to');
  expect(all).not.toContain("i don't have a fare for that leg");
};

describe('T-293: a way-there ask on a Provo trip is a directions ask, not the airport fare', () => {
  it('QA T5 repro: mid-trip "how do we get to chalk sound" gets the directions answer and its link', async () => {
    const h = build();
    const { turn, texts } = await h.say('h_pat', 'trav how do we get to chalk sound');
    expect(turn.note).not.toMatch(/^rides:/u);
    expect(h.chatCalls()).toBe(1);
    expect(texts).toEqual([
      `about 20 min by car from grace bay, park at sapodilla bay\n${CHALK_LINK}`,
    ]);
    noFare(texts);
  });

  it('QA T5b repro: "…from grace bay?" (no fare for that leg) falls through to the directions answer', async () => {
    const h = build();
    const { turn, texts } = await h.say(
      'h_robin',
      '@trav how do we get to chalk sound from grace bay?',
    );
    expect(turn.note).not.toMatch(/^rides:/u);
    expect(texts).toEqual([
      `about 20 min by car from grace bay, park at sapodilla bay\n${CHALK_LINK}`,
    ]);
    noFare(texts);
  });

  it('before the trip and on arrival day: still the directions answer (the ask names no airport)', async () => {
    for (const now of [BEFORE, ARRIVAL_DAY]) {
      const h = build({ now });
      const { turn, texts } = await h.say('h_sam', '@trav how do we get to chalk sound?');
      expect(turn.note, now).not.toMatch(/^rides:/u);
      expect(texts, now).toEqual([
        `about 20 min by car from grace bay, park at sapodilla bay\n${CHALK_LINK}`,
      ]);
    }
  });

  it('a way-there ask that names the airport as the start keeps the fare line', async () => {
    for (const now of [BEFORE, ARRIVAL_DAY, MID_TRIP]) {
      const h = build({ now });
      const { turn, texts } = await h.say(
        'h_sam',
        '@trav how do we get from the airport to chalk sound?',
      );
      expect(turn.note, now).toBe('rides:get_there');
      expect(texts, now).toEqual([CHALK_SOUND_4]);
      expect(h.chatCalls()).toBe(0);
    }
  });

  it('"how do we get from the airport to the villa": the airport fare to where the stay is', async () => {
    const h = build({ lodging: 'Grace Bay Road, Providenciales', now: ARRIVAL_DAY });
    const { turn, texts } = await h.say(
      'h_pat',
      '@trav how do we get from the airport to the villa?',
    );
    expect(turn.note).toBe('rides:get_there');
    expect(texts).toEqual([GRACE_BAY_4]);
    expect(h.chatCalls()).toBe(0);
  });

  it('…with no known stay, or a stay the table cannot place: the turn main gives, never a guessed row', async () => {
    for (const lodging of [
      undefined,
      'Long Bay Hills, Providenciales',
      'somewhere quiet',
      'between Grace Bay and Turtle Cove',
    ]) {
      const h = build({ now: ARRIVAL_DAY, ...(lodging !== undefined ? { lodging } : {}) });
      const { turn, texts } = await h.say(
        'h_pat',
        '@trav how do we get from the airport to the villa?',
      );
      // as on main: "villa" reads as a lodging booking ask on a bookings-off line
      expect(turn.note, lodging).toBe('bookings_off:ask');
      noFare(texts);
    }
  });

  it('a fare ask keeps the T-253 fare line, which names the leg as from the airport', async () => {
    const h = build();
    const { turn, texts } = await h.say('h_sam', '@trav how much is a cab to grace bay');
    expect(turn.note).toBe('rides:fare');
    expect(texts).toEqual([GRACE_BAY_4]);
  });

  it('"taxi to chalk sound?" is not a ride ask: the normal turn, no airport fare', async () => {
    const h = build({ reply: 'about 20 min by car from grace bay' });
    const { turn, texts } = await h.say('h_robin', '@trav taxi to chalk sound?');
    expect(turn.note).not.toMatch(/^rides:/u);
    expect(texts).toEqual(['about 20 min by car from grace bay']);
    noFare(texts);
  });

  it('a place the table does not know: directions, never a wrong row', async () => {
    const h = build({
      reply: '[map: Sapodilla Bay, Providenciales, beach]\nabout 20 min by car',
    });
    const { turn, texts } = await h.say('h_pat', '@trav how do we get to sapodilla bay?');
    expect(turn.note).not.toMatch(/^rides:/u);
    expect(texts).toEqual([
      `about 20 min by car\n${DIR}Sapodilla+Bay,+Providenciales&travelmode=driving`,
    ]);
    noFare(texts);
  });

  it('family mode unchanged: a nightlife destination named in a way-there ask gets no link', async () => {
    const h = build({ reply: "[map: Danny Buoy's, Grace Bay, pub]\n10 min by taxi" });
    await h.say('h_robin', "@trav how do we get to danny buoy's?");
    const { texts } = await h.say('h_robin', '@trav how do we get to the casino');
    for (const t of texts) expect(t).not.toContain('https://');
  });
});
