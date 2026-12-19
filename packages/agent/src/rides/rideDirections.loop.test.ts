/**
 * T-293 (QA Q4) through the real agent loop (`createTravRuntime`, offline,
 * TRAV_OFFLINE=1, bookings off as on the live line): on a Providenciales
 * trip, "how do we get to chalk sound" is a directions ask, never the
 * airport taxi fare. A stand-in model writes the place answer; code builds
 * the directions link. No network.
 *
 * Decided here (D-084): a way-there ask gets the fare table only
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
import { DIRECTIONS_OFFLINE_TEXT } from '../model/offline/asks.js';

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
/** T-321: the one question when the stay can't be placed. */
const STAY_Q =
  'which part of Provo are you staying in? ask me with it, like a taxi from the airport to grace bay';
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
  /** The system prompt of each chat call. */
  readonly systems: string[];
}

/** A stand-in model: the interpreter hands the turn to chat; every chat call answers `reply`. */
function stand(reply: string, now: IsoDateTime): Stand {
  const inner = offlineModel(createSimulatedClock(now));
  let calls = 0;
  const systems: string[] = [];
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
      systems.push(req.system);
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
  return { model, chatCalls: () => calls, systems };
}

interface Opts {
  readonly now?: IsoDateTime;
  readonly reply?: string;
  /** A lodging activity with this address. */
  readonly lodging?: string;
  /** The lodging's name (default "the villa"). */
  readonly lodgingName?: string;
  /** An all-adults group (Kit is 26, and Henry, 30, comes too): no family mode. */
  readonly adults?: boolean;
  /** The real offline model (TRAV_OFFLINE=1 scripts and fallbacks) instead of the stand-in. */
  readonly offlineScripts?: boolean;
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
    member('mem_kit', 'Kit', o.adults === true ? '2000-01-20' : '2012-01-20'),
    ...(o.adults === true ? [member('mem_henry', 'Henry', '1996-05-05')] : []),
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
      name: o.lodgingName ?? 'the villa',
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
          ...(o.adults === true
            ? [{ handle: 'h_henry', displayName: 'Henry', memberId: 'mem_henry' }]
            : []),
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
    model: o.offlineScripts === true ? offlineModel(clock) : s.model,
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
    systems: s.systems,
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

  it('…with no known stay, or a stay the table cannot place: one question, never a guessed row (T-321)', async () => {
    for (const lodging of [undefined, 'somewhere quiet', 'between Grace Bay and Turtle Cove']) {
      const h = build({ now: ARRIVAL_DAY, ...(lodging !== undefined ? { lodging } : {}) });
      const { turn, texts } = await h.say(
        'h_pat',
        '@trav how do we get from the airport to the villa?',
      );
      expect(turn.note, lodging).toBe('rides:get_there');
      expect(texts, lodging).toEqual([STAY_Q]);
      expect(h.chatCalls()).toBe(0);
    }
    // a villa on a remote beach: no figure; T-323: never the can't-book line
    const h = build({ now: ARRIVAL_DAY, lodging: 'Long Bay Hills, Providenciales' });
    const { turn, texts } = await h.say(
      'h_pat',
      '@trav how do we get from the airport to the villa?',
    );
    expect(turn.note).not.toMatch(/^rides:|^bookings_off/u);
    noFare(texts);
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
    const pub = await h.say('h_robin', "@trav how do we get to danny buoy's?");
    expect(pub.turn.note).not.toMatch(/^rides:/u);
    expect(pub.texts.length).toBeGreaterThan(0);
    for (const t of pub.texts) {
      expect(t).not.toContain('https://');
      expect(t.toLowerCase()).not.toContain('danny');
    }
    // SC-20: Danny Buoy's is a listed pub, so the ask reads as a night out: the family answer
    // with the adults line (before SC-20 the name was unknown and the options line went alone)
    expect(pub.texts).toEqual([
      "nothing on the plan for the four of you that fits yet\nfor something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan",
    ]);
    const { texts } = await h.say('h_robin', '@trav how do we get to the casino');
    for (const t of texts) expect(t).not.toContain('https://');
  });
});

describe("T-293 r2: only the group's own stay resolves to a fare row", () => {
  const OTHERS = [
    "@trav how much is a taxi to grandma's house",
    "@trav how much is a cab to henry's house",
    '@trav how much is a taxi to your place',
    "@trav how much is a taxi to my brother's house",
    "@trav how much is a taxi to someone's apartment",
    '@trav how much is a taxi to the hostel',
    '@trav call us a taxi to the hotel',
  ];
  const ANSWER = 'about 10 min by car, the driver will know it';

  it("anyone else's place, in a family and an adults group: the same turn as with no lodging (main's path)", async () => {
    for (const adults of [false, true])
      for (const t of OTHERS.filter((x) => !/the (?:hostel|hotel)$/u.test(x))) {
        const withStay = build({
          adults,
          reply: ANSWER,
          lodging: 'Grace Bay Road, Providenciales',
        });
        const without = build({ adults, reply: ANSWER });
        const a = await withStay.say('h_pat', t);
        const b = await without.say('h_pat', t);
        const label = `${adults ? 'adults' : 'family'}: ${t}`;
        expect(a.turn.note, label).not.toMatch(/^rides:/u);
        expect(a.turn.note, label).toBe(b.turn.note);
        expect(a.texts, label).toEqual(b.texts);
        noFare(a.texts);
      }
  });

  it('T-321: "the hostel" / "the hotel" on a villa trip is the turn it was; with no lodging known, the one question', async () => {
    for (const adults of [false, true])
      for (const t of [
        '@trav how much is a taxi to the hostel',
        '@trav call us a taxi to the hotel',
      ]) {
        const villa = build({ adults, reply: ANSWER, lodging: 'Grace Bay Road, Providenciales' });
        const a = await villa.say('h_pat', t);
        expect(a.turn.note, t).not.toMatch(/^rides:/u);
        noFare(a.texts);
        const none = build({ adults, reply: ANSWER });
        const b = await none.say('h_pat', t);
        expect(b.turn.note, t).toMatch(/^rides:/u);
        expect(b.texts.join('\n'), t).toContain(STAY_Q);
        expect(b.texts.join('\n'), t).not.toMatch(/\$\d/u);
      }
  });

  it('"call us a taxi to the hotel" on a hotel trip is the own stay; on a villa trip it is not', async () => {
    const hotel = build({
      lodgingName: 'Grace Bay Hotel',
      lodging: 'Grace Bay Road, Providenciales',
    });
    const h1 = await hotel.say('h_pat', '@trav call us a taxi to the hotel');
    expect(h1.turn.note).toBe('rides:ride_action');
    expect(h1.texts[0]).toContain('airport to Grace Bay for the 4 of you: typically $56');
    const villa = build({ lodging: 'Grace Bay Road, Providenciales', reply: ANSWER });
    const v1 = await villa.say('h_pat', '@trav call us a taxi to the hotel');
    expect(v1.turn.note).not.toMatch(/^rides:/u);
    noFare(v1.texts);
  });
});

describe('T-293 r2: the directions turn on a fare-table trip', () => {
  it('its system prompt carries the no-Uber rule (group context, T-253), adults and family alike', async () => {
    for (const adults of [false, true]) {
      const h = build({ adults });
      await h.say('h_pat', '@trav how do we get to chalk sound');
      expect(h.systems).toHaveLength(1);
      expect(h.systems[0]).toContain('directions, this turn:');
      expect(h.systems[0]).toContain(
        "there is no Uber or Lyft here. rides are taxis with no meters that charge per person, or a rental car. you can't book, call or pay for a ride",
      );
    }
  });

  it('offline (the real scripts): a way-there ask gets the neutral directions line, never the tab line', async () => {
    for (const t of [
      '@trav how do we get to chalk sound',
      '@trav how do we get to the airport',
      '@trav how do we get to grace bay?',
    ]) {
      const h = build({ offlineScripts: true });
      const { turn, texts } = await h.say('h_pat', t);
      expect(turn.note, t).not.toMatch(/^rides:/u);
      expect(texts, t).toEqual([DIRECTIONS_OFFLINE_TEXT]);
    }
  });
});

describe("T-323 (QA Q21): a way-there ask from the stay is the directions answer, never the can't-book line", () => {
  const ANSWER_TEXT = 'about 20 min by car from grace bay, park at sapodilla bay';

  it('QA R3 repro: "how do we get to chalk sound from the hotel?" gets directions and the link', async () => {
    for (const stay of [undefined, 'Grace Bay Club'])
      for (const adults of [false, true]) {
        const h = build({
          adults,
          // an adults group's marker carries no kind (T-240: kinds are for age-restricted groups)
          ...(adults ? { reply: `[map: Chalk Sound, Providenciales]\n${ANSWER_TEXT}` } : {}),
          ...(stay !== undefined
            ? { lodgingName: stay, lodging: 'Grace Bay Road, Providenciales' }
            : {}),
        });
        const { turn, texts } = await h.say(
          'h_robin',
          '@trav how do we get to chalk sound from the hotel?',
        );
        const label = `${stay ?? 'no stay'} ${adults ? 'adults' : 'family'}`;
        expect(turn.note, label).not.toMatch(/^bookings_off|^rides:/u);
        expect(texts, label).toEqual([`${ANSWER_TEXT}\n${CHALK_LINK}`]);
        expect(h.chatCalls(), label).toBe(1);
        // the directions prompt ran (T-254)
        expect(h.systems[0], label).toContain('directions, this turn:');
        noFare(texts);
      }
  });

  it('near variants: from the stay first, how far, directions, best way, the villa', async () => {
    for (const t of [
      '@trav how do we get from the hotel to chalk sound?',
      '@trav how far is chalk sound from the hotel?',
      '@trav directions to chalk sound',
      '@trav how do we get to chalk sound from the villa?',
      "@trav what's the best way to get to chalk sound from our airbnb?",
    ]) {
      const h = build({ lodging: 'Grace Bay Road, Providenciales' });
      const { turn, texts } = await h.say('h_pat', t);
      expect(turn.note, t).not.toMatch(/^bookings_off|^rides:/u);
      expect(texts, t).toEqual([`${ANSWER_TEXT}\n${CHALK_LINK}`]);
    }
  });

  it("offline (the real scripts): the neutral directions line, never the can't-book line", async () => {
    const h = build({ offlineScripts: true });
    const { turn, texts } = await h.say(
      'h_robin',
      '@trav how do we get to chalk sound from the hotel?',
    );
    expect(turn.note).not.toMatch(/^bookings_off/u);
    expect(texts).toEqual([DIRECTIONS_OFFLINE_TEXT]);
  });

  it('r2 #2: a way-there ask that mentions a held booking is the directions turn', async () => {
    for (const t of [
      '@trav how do we get to the airport for our flight',
      '@trav how do we get to the airport for our flights?',
      '@trav how do we get to the stadium, we have tickets',
      '@trav how long does it take to get to the stadium, we already have our tickets',
      '@trav how do we get to the restaurant, we have a table at 9',
      '@trav how do we get to the venue, our seats are in section 4',
    ]) {
      const h = build({ adults: true, reply: 'about 15 min by car' });
      const { turn, texts } = await h.say('h_pat', t);
      expect(turn.note ?? '', t).not.toMatch(/^bookings_off|^rides:/u);
      expect(h.chatCalls(), t).toBe(1);
      expect(h.systems[0], t).toContain('directions, this turn:');
      expect(texts, t).toEqual(['about 15 min by car']);
    }
    // the control: a buy in its own clause is still a booking ask
    const h = build({ reply: 'x' });
    const { turn } = await h.say('h_pat', '@trav how do we get to the stadium? get us tickets');
    expect(turn.note).toBe('bookings_off:ask');
  });

  it('real booking asks still get the bookings-off line', async () => {
    for (const t of [
      '@trav get us tickets',
      '@trav book us a room at the hotel',
      '@trav find us a hotel near grace bay',
      '@trav how far is the hotel? get us tickets for the fish fry',
    ]) {
      const h = build({ reply: 'x' });
      const { turn } = await h.say('h_pat', t);
      expect(turn.note, t).toBe('bookings_off:ask');
    }
    // "book us a taxi" on a fare-table trip is the ride line (T-253: never a booking either way)
    const h = build();
    const { turn, texts } = await h.say('h_pat', '@trav book us a taxi');
    expect(turn.note).toBe('rides:ride_action');
    expect(texts[0]).toMatch(/^i can't book rides/u);
  });

  it('family mode: a listed bar from the hotel is still held: no name, no link', async () => {
    const h = build({
      lodgingName: 'Grace Bay Club',
      lodging: 'Grace Bay Road, Providenciales',
      reply: "[map: Danny Buoy's, Grace Bay, pub]\n10 min by taxi",
    });
    for (const t of [
      "@trav how do we get to danny buoy's from the hotel?",
      "@trav how much is a taxi from the hotel to danny buoy's",
      '@trav how much is a taxi from the airport to danny buoys',
    ]) {
      const { turn, texts } = await h.say('h_robin', t);
      expect(turn.note ?? '', t).not.toMatch(/^rides:/u);
      expect(texts.length, t).toBeGreaterThan(0);
      for (const x of texts) {
        expect(x, t).not.toContain('https://');
        expect(x.toLowerCase(), t).not.toContain('danny');
        expect(x, t).not.toMatch(/\$\d/u);
      }
    }
  });
});

describe('T-321 (QA Q19, H5): "our hotel" is the group\'s stay whatever its name', () => {
  it('stay "Grace Bay Club": "our hotel" / "the hotel for the 4 of us" get the Grace Bay fare, family and adults', async () => {
    for (const adults of [false, true])
      for (const t of [
        '@trav how much is a taxi from the airport to our hotel?',
        '@trav how much is a taxi from the airport to the hotel for the 4 of us',
        '@trav how much is a taxi to our place',
      ]) {
        const h = build({
          adults,
          lodgingName: 'Grace Bay Club',
          lodging: 'Grace Bay Road, Providenciales',
        });
        const { turn, texts } = await h.say('h_sam', t);
        expect(turn.note, t).toBe('rides:fare');
        expect(texts[0], t).toContain('airport to Grace Bay for the');
        expect(texts[0], t).toContain(TAIL);
        expect(texts.join('\n'), t).not.toMatch(/club|https?:/iu);
        expect(h.chatCalls()).toBe(0);
      }
  });

  it('no stay known: the one question, no model call, no figure', async () => {
    const h = build();
    const { turn, texts } = await h.say(
      'h_sam',
      '@trav how much is a taxi from the airport to our hotel?',
    );
    expect(turn.note).toBe('rides:fare');
    expect(texts).toEqual([STAY_Q]);
    expect(h.chatCalls()).toBe(0);
  });
});

describe('T-325 (QA Q23): the directions link never walks a drive', () => {
  it('"about 20 min by car … park at sapodilla bay and walk down" links a drive', async () => {
    const h = build({
      reply: [
        'about 20 min by car from grace bay, taxi or rental:',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: park at sapodilla bay and walk down',
      ].join('\n'),
    });
    const { texts } = await h.say('h_pat', 'trav how do we get to chalk sound');
    const all = texts.join('\n');
    expect(all).toContain('park at sapodilla bay and walk down');
    expect(all).toMatch(/maps\/dir\/\?api=1&destination=[^\s]+&travelmode=driving$/u);
    expect(all).not.toContain('travelmode=walking');
  });

  it('a lead by car and a place line on foot: the link has no mode', async () => {
    const h = build({
      reply: [
        'about 20 min by car from grace bay:',
        '[map: Chalk Sound, Providenciales, beach]',
        'chalk sound: a 10 min walk along the water',
      ].join('\n'),
    });
    const { texts } = await h.say('h_pat', 'trav how do we get to chalk sound');
    const all = texts.join('\n');
    expect(all).toContain(`${DIR}Chalk+Sound,+Providenciales`);
    expect(all).not.toContain('travelmode=');
  });
});
