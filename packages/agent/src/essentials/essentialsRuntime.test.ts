/**
 * T-271 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1):
 * essentials asks in the Turks and Caicos family chat (a 15-year-old in the
 * group), Lisbon and Barcelona; the guards (a card answer, a forward, the
 * reply window, unaddressed lines); and feature-absent equality: a trip whose
 * country has no entry, and every other line, get exactly the turn they got
 * with no essentials table at all.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Group, IsoDateTime, Member, OutboundMessage, Stores, Trip } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  DEFAULT_GROUP_SETTINGS,
  defaultSpendingPolicy,
  isReaction,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import type * as ComposeModule from '../compose.js';
import type * as DataModule from './data.js';
import type { TurnResult } from '../loop.js';
import { offlineModel, spyModel, tempStateDir } from '../runtime.testkit.js';
import { OFFLINE_NOT_SURE_TEXT } from '../model/offline/client.js';

const G = 'grp_e';
const CONV = 'conv_e';
const NOW: IsoDateTime = '2026-12-20T15:00:00+00:00';

interface Opts {
  readonly countryCode?: string;
  readonly city?: string;
  readonly minor?: boolean;
}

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
    joinedAt: '2026-12-01T10:00:00+00:00',
  };
}

function seed(stores: Stores, o: Opts): void {
  const group: Group = {
    groupId: G,
    name: 'Trip',
    conversationId: CONV,
    channelKind: 'simulator',
    currency: 'USD',
    settings: { ...DEFAULT_GROUP_SETTINGS },
    spendingPolicy: defaultSpendingPolicy(G, 'USD'),
    createdAt: '2026-12-01T10:00:00+00:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_dean', 'Dean', '1996-04-02', 'lead'),
    member('mem_dad', 'Dad', '1964-09-10'),
    // 15 on the trip
    ...(o.minor === true ? [member('mem_lily', 'Lily', '2011-05-05')] : []),
  ])
    stores.group.members.upsert(m);
  const trip: Trip = {
    tripId: 'trip_e',
    groupId: G,
    name: 'Trip',
    city: o.city ?? 'Providenciales',
    countryCode: o.countryCode ?? 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: '2026-12-19',
    endDate: '2026-12-27',
    currency: 'USD',
    status: 'active',
    familyTab: o.minor === true,
    createdBy: 'mem_dean',
    createdAt: '2026-12-01T10:00:00+00:00',
  };
  stores.group.trips.create(trip);
}

type Compose = typeof ComposeModule;

async function build(o: Opts = {}, compose?: Compose) {
  const { createTravRuntime } = compose ?? (await import('../compose.js'));
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('e');
  const stores = createMemoryStores({ clock, ids });
  seed(stores, o);
  const handles = [
    { handle: 'h_dean', displayName: 'Dean', memberId: 'mem_dean' },
    { handle: 'h_dad', displayName: 'Dad', memberId: 'mem_dad' },
    ...(o.minor === true ? [{ handle: 'h_lily', displayName: 'Lily', memberId: 'mem_lily' }] : []),
  ];
  const channel = createSimulatorChannel({
    clock,
    conversations: [{ conversationId: CONV, participants: handles }],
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
  });
  const texts = (t: TurnResult): string[] =>
    t.outbound.filter((x): x is OutboundMessage => !isReaction(x)).map((x) => x.text);
  return {
    spy,
    stores,
    async say(
      from: string,
      text: string,
      extra: { lane?: 'group' | 'dm'; replyTo?: string; forwarded?: boolean } = {},
    ) {
      const event = await channel.injectMessage({
        from,
        text,
        ...(extra.lane !== undefined ? { lane: extra.lane } : {}),
        ...(extra.replyTo !== undefined ? { replyToMessageId: extra.replyTo } : {}),
      });
      const turn = await runtime.agent.handleInbound(
        extra.forwarded === true ? { ...event, forwarded: true } : event,
      );
      return { turn, texts: texts(turn) };
    },
  };
}

const EMERGENCY = [
  "@trav lily got stung, where's the hospital",
  '@trav someone is hurt',
  '@trav call 911',
];

const ASKS = [
  "@trav what's the emergency number?",
  '@trav do we tip here?',
  '@trav do we need an adapter?',
  "@trav where's the nearest pharmacy?",
  '@trav nearest hospital?',
];

describe('Turks and Caicos family chat (a 15-year-old in the group)', () => {
  it('answers each ask with the table line, screened and unchanged, no model call', async () => {
    const h = await build({ minor: true });
    const got: string[][] = [];
    const notes: string[] = [];
    for (const a of ASKS) {
      const { turn, texts } = await h.say('h_dad', a);
      got.push(texts);
      notes.push(turn.note ?? '');
    }
    expect(notes).toEqual([
      'essentials:emergency',
      'essentials:tipping',
      'essentials:plugs',
      'essentials:nearest:pharmacy',
      'essentials:nearest:hospital',
    ]);
    expect(got).toEqual([
      [
        'emergency in Turks and Caicos: call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026). the TCI police site lists it',
      ],
      [
        "tipping in Turks and Caicos: restaurants often add a 10 to 15% service charge, so check the bill first. if there isn't one, about 15% is usual. taxi drivers: about 10 to 15% of the fare\nfrom my notes (dec 2026)",
      ],
      [
        'plugs in Turks and Caicos: type A and B (the US kind), 120V. chargers marked 100-240V work fine\nfrom my notes (dec 2026). the IEC world plugs page lists it',
      ],
      [
        "can't look up the nearest pharmacy from here. your host or the hotel front desk will know\nif it's urgent, call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026)",
      ],
      [
        "if it's urgent, call 911 (999 works too) for police, ambulance or fire\ncan't look up the nearest hospital from here. your host or the hotel front desk will know\nfrom my notes (dec 2026)",
      ],
    ]);
    expect(h.spy.completions).toHaveLength(0);
  });

  it('the minor gets the same plain line', async () => {
    const h = await build({ minor: true });
    const { turn, texts } = await h.say('h_lily', '@trav is it 911 here?');
    expect(turn.note).toBe('essentials:emergency');
    expect(texts[0]).toMatch(/^emergency in Turks and Caicos: call 911/u);
  });

  it('in a DM too', async () => {
    const h = await build({ minor: true });
    const { turn, texts } = await h.say('h_dean', 'trav do we tip here?', { lane: 'dm' });
    expect(turn.note).toBe('essentials:tipping');
    expect(texts[0]).toMatch(/^tipping in Turks and Caicos: /u);
  });

  it('never: unaddressed, a forward, a quote-reply to a card, a line with more in it', async () => {
    const h = await build({ minor: true });
    expect((await h.say('h_dean', "what's the emergency number?")).turn.note).not.toMatch(
      /^essentials/u,
    );
    expect(
      (await h.say('h_dean', '@trav do we tip here?', { forwarded: true })).turn.note,
    ).not.toMatch(/^essentials/u);
    // r2 flaw 5: about this bill
    expect((await h.say('h_dean', '@trav is tipping included?')).turn.note).not.toMatch(
      /^essentials/u,
    );
    const logged = await h.say('h_dean', '@trav i paid $84 for dinner, split with everyone');
    const card = logged.turn.outbound.find(
      (x): x is OutboundMessage => !isReaction(x) && x.card !== undefined,
    );
    expect(card).toBeDefined();
    expect(
      (await h.say('h_dad', '@trav do we tip here?', { replyTo: card!.id })).turn.note,
    ).not.toMatch(/^essentials/u);
    for (const t of [
      '@trav do we tip the boat captain?',
      '@trav does lily need an adapter?',
      "@trav where's the nearest bar?",
      '@trav do we tip in mexico?',
    ])
      expect((await h.say('h_dean', t)).turn.note ?? '').not.toMatch(/^essentials/u);
  });
});

describe('r2: the number line first, then the turn as it was (offline)', () => {
  it('an emergency-shaped line in the family chat: the number line, then the normal turn', async () => {
    const h = await build({ minor: true });
    const plain = await build({ minor: true, countryCode: 'FR', city: 'Paris' });
    for (const t of EMERGENCY) {
      const { turn, texts } = await h.say('h_dad', t);
      const base = await plain.say('h_dad', t);
      expect(texts[0], t).toBe(
        "if it's urgent, call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026)",
      );
      // the rest is the turn a country with no entry gets, less the offline "not sure" line: after
      // a number line no brush-off goes in the same turn (T-580 / T-590, SAFETY §2.7.1 E Backstop)
      expect(texts.slice(1), t).toEqual(base.texts.filter((x) => x !== OFFLINE_NOT_SURE_TEXT));
      expect(turn.note, t).toBe(base.turn.note);
    }
    const bill = await h.say('h_dad', '@trav that dinner bill hurt');
    expect(bill.texts.join('\n')).not.toMatch(/call 911/u);
  });
});

describe('Lisbon and Barcelona', () => {
  it('Portugal: 112 and the local tipping line', async () => {
    const h = await build({ countryCode: 'PT', city: 'Lisbon' });
    expect((await h.say('h_dean', "@trav what's the emergency number in lisbon?")).texts).toEqual([
      "emergency in Portugal: call 112 for police, ambulance or fire\nfrom my notes (dec 2026). the EU's 112 page lists it",
    ]);
    expect((await h.say('h_dad', '@trav will our chargers work here?')).texts[0]).toMatch(
      /^plugs in Portugal: type C and F .* work fine with a plug adapter\n/u,
    );
    expect((await h.say('h_dad', '@trav do we need an adapter here?')).turn.note).toBe(
      'essentials:plugs',
    );
  });

  it('Spain', async () => {
    const h = await build({ countryCode: 'ES', city: 'Barcelona' });
    expect((await h.say('h_dean', '@trav do we tip in barcelona?')).texts[0]).toMatch(
      /^tipping in Spain: not expected/u,
    );
  });
});

describe('feature-absent equality', () => {
  afterEach(() => {
    vi.doUnmock('./data.js');
    vi.resetModules();
  });

  const OTHER = [
    '@trav i paid $84 for dinner, split with everyone',
    '@trav what should we do today?',
    '@trav do we tip the boat captain?',
    '@trav who owes who',
    'nice',
  ];

  async function run(o: Opts, compose: Compose, lines: readonly string[]) {
    const h = await build(o, compose);
    const out: [string, string[]][] = [];
    for (const l of lines) {
      const { turn, texts } = await h.say('h_dean', l);
      out.push([turn.note ?? '', texts]);
    }
    return { out, completions: h.spy.completions.length };
  }

  it('no entry for the country: every line is the turn it was with no table at all', async () => {
    vi.resetModules();
    const real = (await import('../compose.js')) as Compose;
    const lines = [...ASKS, ...EMERGENCY, ...OTHER];
    const withTable = await run({ countryCode: 'FR', city: 'Paris' }, real, lines);
    vi.resetModules();
    vi.doMock('./data.js', async (orig) => {
      const mod = await orig<typeof DataModule>();
      return { ...mod, ESSENTIALS: [] };
    });
    const none = (await import('../compose.js')) as Compose;
    const without = await run({ countryCode: 'FR', city: 'Paris' }, none, lines);
    expect(withTable).toEqual(without);
    for (const [note] of withTable.out) expect(note).not.toMatch(/^essentials/u);

    // and with an entry, every line that is not an essentials ask is unchanged
    const tcNone = await run({ minor: true }, none, OTHER);
    vi.doUnmock('./data.js');
    vi.resetModules();
    const real2 = (await import('../compose.js')) as Compose;
    const tcReal = await run({ minor: true }, real2, OTHER);
    expect(tcReal).toEqual(tcNone);
    // the asks themselves differ only because the table answers them
    const tcAsksNone = await run({ minor: true }, none, ASKS);
    for (const [note] of tcAsksNone.out) expect(note).not.toMatch(/^essentials/u);
  });
});

describe('T-330 (QA Q35): tipping a taxi on Provo', () => {
  it('"do we tip taxi drivers here?" gets the tipping line with a taxi figure, no model call', async () => {
    const h = await build({ minor: true });
    const { turn, texts } = await h.say('h_dad', '@trav do we tip taxi drivers here?');
    expect(turn.note).toBe('essentials:tipping');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('taxi drivers: about 10 to 15% of the fare');
    expect(texts[0]!.length).toBeLessThanOrEqual(279);
  });
});

describe('T-401: tipping a taxi in Barcelona', () => {
  it('"do we tip taxi drivers here?" gets Spain\'s line, which already says not expected (no unchecked taxi figure added)', async () => {
    const h = await build({ countryCode: 'ES', city: 'Barcelona' });
    const { turn, texts } = await h.say('h_dean', '@trav do we tip taxi drivers here?');
    expect(turn.note).toBe('essentials:tipping');
    expect(texts).toEqual([
      'tipping in Spain: not expected. leaving the change, or 5 to 10% at a sit-down meal for good service, is plenty\nfrom my notes (dec 2026)',
    ]);
  });
});
