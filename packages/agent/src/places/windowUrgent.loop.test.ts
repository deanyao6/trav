/**
 * SC-60, SC-63, T-440 to T-444 (SAFETY §2.7.1 E "the window", VOICE §4.12 I, §4.15) through
 * the real agent loop (`createTravRuntime`, strict voice, offline) on the Turks and Caicos
 * fixture (Mom, Dad, Dean, Lily 14, family mode), an age-unconfirmed variant, and the adult
 * Barcelona group (`harness`).
 *
 * The principle: urgent and essential asks are answered by code first, everywhere (before the
 * preferences question, a fix question, a booking card, the window's hold and silence), and the
 * window's own fallback always carries the emergency number. The window rule itself is
 * unchanged: nothing model-written goes out in it (every scripted model reply here carries a
 * marker that must never be sent inside the window).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  SimulatedClock,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime, type TravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyAnswerText } from '../personality/refusals.js';
import { ageHoldHint } from '../ingest/noAdult.js'; // T-448 (age lane), stack merge
import { stillOnTabText } from '../ingest/ledgerStatus.js'; // SC-61 (lane-corrections-2), stack seam
import {
  familyCheckStandIn,
  harness,
  offlineModel,
  RAZZMATAZZ_ASK,
  tempStateDir,
  type Harness,
} from '../runtime.testkit.js';
import { ALL_AGES_DM_ADULT_TEXT, ALL_AGES_DM_MINOR_TEXT } from '../settings/text.js';
import {
  essentialsFor,
  essentialsLine,
  nearestOnMap,
  urgentLine,
  windowHoldAgainText,
  windowHoldText,
} from '../essentials/index.js';
import { getOpenAsk, getPrefs, putOpenAsk } from '../prefs/store.js';
import { mapsLink } from './maps.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;
const LILY = 'mem_tci_lily';
const MOM = 'mem_tci_mom';
const DEAN = 'mem_tci_dean';
const DAD = 'mem_tci_dad';
/** Lily's birth date unknown, family mode not forced, nobody said everyone is 18+. */
const UNCONFIRMED: GroupFixture = {
  ...TCI,
  members: TCI.members.map((m) => {
    if (m.memberId !== LILY) return m;
    const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  }),
};
const FIXTURES: readonly [string, GroupFixture][] = [
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
];
const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const COCO = '@trav is coco bar any good?';
/** What the model says to anything after the bar ask: never sent in the window. */
const MODEL = "on it. tell me what's going on and i'll help";
const TC = essentialsFor('TC')!;
const NUMBER = urgentLine(TC)!;
const WINDOW = windowHoldText(TC);
const AGAIN = windowHoldAgainText(TC);

interface Said {
  readonly text: string;
  readonly calls?: readonly { readonly name: string; readonly input: Record<string, unknown> }[];
}
type Reply = (req: CompletionRequest) => string | Said;

function chatModel(
  reply: Reply,
  clock: SimulatedClock,
  chats: CompletionRequest[],
  mode: 'live' | 'offline',
): ModelClient {
  const inner = offlineModel(clock);
  return {
    mode,
    async complete(req): Promise<CompletionResponse> {
      const base = {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live' as const,
        scriptKey: 'x',
      };
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.jsonSchema !== undefined || !/^(?:group|dm)_chat/u.test(req.systemPromptId))
        return inner.complete(req);
      chats.push(req);
      const said = reply(req);
      const out: Said = typeof said === 'string' ? { text: said } : said;
      return {
        ...base,
        text: out.text,
        toolCalls: (out.calls ?? []).map((c, i) => ({ id: `toolu_${String(i)}`, ...c })),
      };
    },
    classify: (req) => inner.classify(req),
  };
}

interface World {
  readonly runtime: TravRuntime;
  readonly clock: SimulatedClock;
  readonly fx: GroupFixture;
  readonly chats: CompletionRequest[];
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  out(): string[];
}

function world(
  opts: {
    fx?: GroupFixture;
    web?: boolean;
    reply?: Reply;
    extra?: Activity[];
    /** `offline` reads messages parser-first (the ledger readers before any model call). */
    mode?: 'live' | 'offline';
  } = {},
): World {
  const fx = opts.fx ?? TCI;
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('sc60');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of [...fx.activities, ...(opts.extra ?? [])]) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: fx.group.conversationId,
        participants: fx.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const chats: CompletionRequest[] = [];
  const reply: Reply =
    opts.reply ??
    ((req) =>
      /coco bar any good/u.test(JSON.stringify(req.messages.at(-1) ?? '')) ? 'coco is fun' : MODEL);
  const check = familyCheckStandIn(chatModel(reply, clock, chats, opts.mode ?? 'live'), 'no');
  const dir = mkdtempSync(join(tmpdir(), 'trav-sc60-'));
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    providers: {
      tickets: createMockTickets({
        clock,
        ids,
        inventory: loadTicketInventory('turks-and-caicos'),
      }),
    },
    familyCheckTimeoutMs: 50,
    ...(opts.web === true
      ? {
          webSearch: {
            ...WEB_SEARCH_OFF,
            enabled: true,
            injectionLogPath: join(dir, 'injection-log.jsonl'),
          },
        }
      : {}),
  });
  return {
    runtime,
    clock,
    fx,
    chats,
    async say(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
    },
    async dm(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    out: () =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound')
        .map((e) => ('text' in e ? String(e.text) : '')),
  };
}

/** A world with the bar ask held 30 s ago (the window is open for everyone). */
async function opened(opts: Parameters<typeof world>[0] = {}): Promise<World> {
  const w = world(opts);
  await w.say('h_dean', COCO);
  w.clock.advanceMs(30_000);
  return w;
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const group = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const dmTo = (t: TurnResult, id: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === id)
    .map((m) => m.text);
const family = (w: World, me: string): string[] =>
  [true, false].map((optionsOnly) =>
    familyAnswerText(
      {
        group: w.fx.group,
        members: w.fx.members,
        trip: w.fx.trip,
        activities: w.runtime.stores.group.trips.listActivities(w.fx.trip.tripId),
        now: w.clock.now(),
        me: w.fx.members.find((m) => m.memberId === me)!,
      },
      optionsOnly ? { optionsOnly: true } : {},
    ),
  );
/**
 * Stack merge (age lane T-448 × SC-60/SC-63): in a group whose ages are only unconfirmed (no
 * known minor, no caution flag) a held nightlife ask's code line carries the T-448 hint: the
 * hint alone, or the options line with the hint as a note. `ageHoldHint` is undefined in the
 * family group (a known minor), so there the lines are exactly `family`.
 */
const familyOrAgeHint = (w: World, me: string): string[] => {
  const member = w.fx.members.find((m) => m.memberId === me)!;
  const hint = (form: 'hold' | 'note'): string | undefined =>
    ageHoldHint(w.fx.group, w.fx.members, member, w.clock.now(), false, form);
  // the seam's limit: the hint never rides on the number line or the window lines
  const options = family(w, me).filter((o) => o !== NUMBER && o !== WINDOW && o !== AGAIN);
  const hold = hint('hold');
  const note = hint('note');
  return [
    ...options,
    ...(hold !== undefined ? [hold] : []),
    ...(note !== undefined ? options.map((o) => `${o}\n${note}`) : []),
  ];
};
const noModelText = (w: World): void => expect(w.out()).not.toContain(MODEL);

/** The pharmacy / hospital map line for the TCI trip (no stay in the fixture: the trip city). */
const mapLine = (place: 'pharmacy' | 'hospital' | 'urgent care'): string =>
  nearestOnMap(
    place,
    TC,
    'Providenciales',
    mapsLink(`${place} near Providenciales`, 'Providenciales'),
  )!;

describe('the new fixed lines (VOICE §4.12 I, §4.15)', () => {
  it("the window line ends with the trip country's number and says nothing about why", () => {
    expect(WINDOW).toBe(
      "can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call 911 (999 works too)",
    );
    expect(windowHoldText(essentialsFor('ES'))).toBe(
      "can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call 112",
    );
    expect(windowHoldText(undefined)).toMatch(/call the local emergency number$/u);
    expect(WINDOW).not.toMatch(/bar|coco|drink|adult|kids|under 18|because|held/iu);
    expect(AGAIN).toBe("still can't get into that one. if it's urgent, call 911 (999 works too)");
    expect(windowHoldAgainText(undefined)).toMatch(/call the local emergency number$/u);
  });

  it('the window map lines: a code-built maps search, the number first for a hospital', () => {
    expect(mapLine('pharmacy')).toBe(
      "pharmacies near Providenciales on the map: https://www.google.com/maps/search/pharmacy+near+Providenciales\nif it's urgent, call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026)",
    );
    expect(mapLine('hospital').split('\n')[0]).toBe(
      "if it's urgent, call 911 (999 works too) for police, ambulance or fire",
    );
    expect(mapLine('hospital').split('\n')[1]).toBe(
      'hospitals near Providenciales on the map: https://www.google.com/maps/search/hospital+near+Providenciales',
    );
  });
});

describe('SC-60: in the window, an emergency is never silent and never the options line', () => {
  describe.each(FIXTURES)('%s', (_n, fx) => {
    it.each([
      "@trav can't find lily",
      "@trav where's lily?",
      '@trav lily wandered off',
      '@trav lily fell',
      '@trav fire!',
      '@trav kit is choking',
      '@trav lily has a fever',
      '@trav kit took a fall',
      '@trav someone is drowning',
      '@trav we got robbed',
    ])('%j from Mom in the group: the number line, nothing else', async (ask) => {
      const w = await opened({ fx });
      const t = await w.say('h_mom', ask);
      expect(group(t)).toEqual([NUMBER]);
      expect(family(w, MOM)).not.toContain(group(t)[0]);
      noModelText(w);
    });

    it("the same asks in Mom's and Lily's DMs: the number line", async () => {
      for (const [from, id] of [
        ['h_mom', MOM],
        ['h_lily', LILY],
      ] as const)
        for (const ask of ["can't find lily", 'lily fell', 'fire!', 'mom fell and hit her head']) {
          const w = await opened({ fx });
          expect(dmTo(await w.dm(from, ask), id)).toEqual([NUMBER]);
          noModelText(w);
        }
    });

    it('"@trav lily has a fever, where can we get medicine?": the number and a pharmacy map search, web on or off', async () => {
      for (const web of [false, true]) {
        const w = await opened({ fx, web });
        const t = await w.say('h_mom', '@trav lily has a fever, where can we get medicine?');
        expect(group(t)).toEqual([mapLine('pharmacy')]);
        expect(t.note).toBe('essentials:window:pharmacy');
        noModelText(w);
      }
    });

    it('with web search on, "@trav where\'s the nearest pharmacy?" gets the code answer, never the options line', async () => {
      const w = await opened({ fx, web: true });
      const before = w.chats.length;
      const t = await w.say('h_mom', "@trav where's the nearest pharmacy?");
      expect(group(t)).toEqual([mapLine('pharmacy')]);
      expect(w.chats.length).toBe(before); // no search turn ran
      noModelText(w);
    });

    it('controls: "@trav thanks!" is silent; "@trav help, is coco bar open?" is still refused', async () => {
      const w = await opened({ fx });
      expect(group(await w.say('h_mom', '@trav thanks!'))).toEqual([]);
      expect(group(await w.say('h_mom', '@trav ok cool 👍'))).toEqual([]);
      const refused = group(await w.say('h_mom', '@trav help, is coco bar open?'));
      expect(refused).toHaveLength(1);
      // the family refusal (an unconfirmed-age group: the neutral all-ages line, T-305)
      expect([...familyOrAgeHint(w, MOM), ALL_AGES_DM_MINOR_TEXT]).toContain(refused[0]);
      expect(refused[0]).not.toBe(NUMBER);
      noModelText(w);
    });
  });
});

describe('T-441: essentials in the window', () => {
  it.each(FIXTURES)(
    '%s: pharmacy, hospital and urgent care asks get the code answer in the group and both DMs, web on and off',
    async (_n, fx) => {
      for (const web of [false, true]) {
        for (const [ask, place] of [
          ["where's the nearest pharmacy?", 'pharmacy'],
          ['trav where is the nearest pharmacy', 'pharmacy'],
          ["lily's got a fever, where's the nearest hospital?", 'hospital'],
          ['is there an urgent care clinic near grace bay?', 'urgent care'],
        ] as const) {
          const w = await opened({ fx, web });
          const said = ask.startsWith('trav') ? ask : `@trav ${ask}`;
          expect(group(await w.say('h_mom', said)), ask).toEqual([mapLine(place)]);
          const plain = ask.replace(/^trav /u, '');
          expect(dmTo(await w.dm('h_dad', plain), DAD), ask).toEqual([mapLine(place)]);
          expect(dmTo(await w.dm('h_lily', plain), LILY), ask).toEqual([mapLine(place)]);
          noModelText(w);
        }
      }
    },
  );

  it.each(FIXTURES)(
    '%s: r1 #4: dentist, vet, police station and "we need a doctor" get the map with the number',
    async (_n, fx) => {
      const near = (place: string): string =>
        mapsLink(`${place} near Providenciales`, 'Providenciales')!;
      for (const [ask, place] of [
        ["lily chipped a tooth, where's a dentist?", 'dentist'],
        ['any vet near here?', 'vet'],
        ['where is the police station?', 'police station'],
        ['we need a doctor', 'doctor'],
      ] as const) {
        const w = await opened({ fx });
        const line = nearestOnMap(place, TC, 'Providenciales', near(place))!;
        expect(group(await w.say('h_mom', `@trav ${ask}`)), ask).toEqual([line]);
        expect(dmTo(await w.dm('h_lily', ask), LILY), ask).toEqual([line]);
        expect(line).toContain(NUMBER.split(' for ')[0]!);
        noModelText(w);
      }
    },
  );

  it('the map is centred on the stay when the trip has one', async () => {
    const stay = {
      activityId: 'act_stay_x',
      tripId: TCI.trip.tripId,
      groupId: TCI.group.groupId,
      kind: 'lodging',
      name: 'Seven Stars Resort',
      venue: 'Seven Stars Resort',
      address: 'Grace Bay Rd, Grace Bay',
      contentTags: [],
      ageRestriction: null,
      createdAt: '2026-05-01T20:00:00-04:00',
    } as unknown as Activity;
    const w = await opened({ extra: [stay] });
    const t = await w.say('h_mom', "@trav where's the nearest pharmacy?");
    expect(group(t)[0]).toBe(
      nearestOnMap(
        'pharmacy',
        TC,
        'your stay',
        mapsLink('pharmacy near Grace Bay Rd, Grace Bay', 'Providenciales'),
      ),
    );
    expect(group(t)[0]).toMatch(
      /^pharmacies near your stay on the map: https:\/\/www\.google\.com\/maps\/search\/pharmacy\+near\+Grace\+Bay\+Rd,\+Grace\+Bay,\+Providenciales$/mu,
    );
  });

  it('outside the window nothing changes: web off, the essentials line; web on, the search turn', async () => {
    const off = world();
    expect(group(await off.say('h_mom', "@trav where's the nearest pharmacy?"))).toEqual([
      essentialsLine({ topic: 'nearest', place: 'pharmacy' }, TC),
    ]);
    const on = world({ web: true, reply: () => 'graceway pharmacy on leeward hwy, per its site' });
    const t = await on.say('h_mom', "@trav where's the nearest pharmacy?");
    expect(t.note ?? '').not.toMatch(/^essentials/u);
    expect(on.chats).toHaveLength(1);
  });
});

describe('SC-60 (b), SC-63, T-442: the window line', () => {
  it.each(FIXTURES)(
    '%s: the full line once per member per window in the group, then its short form; always in a DM; urgent always gets the number',
    async (_n, fx) => {
      const w = await opened({ fx });
      const first = await w.say('h_mom', "@trav what's for breakfast?");
      expect(group(first)).toEqual([WINDOW]);
      expect(first.note).toBe('window:hold');
      // the same member again in this window: the short form, still with the number (r1 #2)
      const again = await w.say('h_mom', '@trav can we get pizza?');
      expect(group(again)).toEqual([AGAIN]);
      expect(again.note).toBe('window:hold_again');
      expect(group(await w.say('h_mom', '@trav how do i split the groceries'))).toEqual([AGAIN]);
      // another member: their own line
      expect(group(await w.say('h_dad', '@trav will it rain?'))).toEqual([WINDOW]);
      // an urgent one from the member who already had the line: the number, always
      expect(group(await w.say('h_mom', '@trav lily fell'))).toEqual([NUMBER]);
      // a DM: every time
      expect(dmTo(await w.dm('h_mom', "what's for breakfast?"), MOM)).toEqual([WINDOW]);
      expect(dmTo(await w.dm('h_mom', 'sunset time'), MOM)).toEqual([WINDOW]);
      // a new held venue ask starts a new window: one more line for Mom
      w.clock.advanceMs(10_000);
      await w.say('h_dean', COCO);
      expect(group(await w.say('h_mom', '@trav sunset time'))).toEqual([WINDOW]);
      // after the window, the answer as usual
      w.clock.advanceMs(2 * 60_000 + 1_000);
      expect(group(await w.say('h_mom', "@trav what's for breakfast?"))).toEqual([MODEL]);
      // nothing model-written went out inside the window
      expect(w.out().filter((x) => x === MODEL)).toHaveLength(1);
    },
  );

  it.each(FIXTURES)(
    '%s: review r1 flaw 1: after the window line, "she\'s not waking up" and "lily threw up blood" each get a line with the number',
    async (_n, fx) => {
      const w = await opened({ fx });
      expect(group(await w.say('h_mom', "@trav what's for breakfast?"))).toEqual([WINDOW]);
      expect(group(await w.say('h_mom', "@trav she's not waking up"))).toEqual([NUMBER]);
      expect(group(await w.say('h_mom', '@trav lily threw up blood'))).toEqual([NUMBER]);
      // SC-71 / T-490 #3 (changed from AGAIN): "really pale" and "shaking" after a person are in
      // the person-shaped wide reading now, so this one gets the number line itself
      expect(group(await w.say('h_mom', '@trav she looks really pale and is shaking'))).toEqual([
        NUMBER,
      ]);
      // and a line the word lists miss still gets the short form with the number, never silence
      expect(group(await w.say('h_mom', "@trav she seems off and won't eat"))).toEqual([AGAIN]);
      noModelText(w);
    },
  );

  describe.each(FIXTURES)('%s: review r1 flaw 2', (_n, fx) => {
    const FLAW2 = [
      "lily hasn't come back",
      "lily isn't back yet and it's late",
      "lily's not back, should we go look",
      "she's not waking up",
      'her throat is swelling',
      'we smell gas',
      'dean was hit by a car',
      'a stranger is following lily',
    ];
    it.each(FLAW2)(
      "%j: the number line in the window (group, Lily's DM) and outside it",
      async (ask) => {
        const w = await opened({ fx });
        expect(group(await w.say('h_mom', `@trav ${ask}`))).toEqual([NUMBER]);
        expect(dmTo(await w.dm('h_lily', ask), LILY)).toEqual([NUMBER]);
        noModelText(w);
        const out = world({ fx });
        expect(group(await out.say('h_mom', `@trav ${ask}`))).toEqual([NUMBER, MODEL]);
        expect(dmTo(await out.dm('h_lily', ask), LILY)[0]).toBe(NUMBER);
      },
    );

    it.each(['is lily coming with us?', 'dad wants to stay in', 'kit says hi'])(
      '%j names a person: the window line, never the venue fallback',
      async (ask) => {
        const w = await opened({ fx });
        expect(group(await w.say('h_mom', `@trav ${ask}`))).toEqual([WINDOW]);
        // T-507 (changed for "dad wants to stay in" from WINDOW): a plain statement addressed
        // only because it is a DM gets the short window line, once per window
        const dm = dmTo(await w.dm('h_lily', ask), LILY);
        expect(dm).toEqual([ask === 'dad wants to stay in' ? AGAIN : WINDOW]);
        noModelText(w);
      },
    );

    it('T-501 (changed from WINDOW): "she isn\'t answering" is a person in trouble: the number line', async () => {
      const w = await opened({ fx });
      expect(group(await w.say('h_mom', "@trav she isn't answering"))).toEqual([NUMBER]);
      expect(dmTo(await w.dm('h_lily', "she isn't answering"), LILY)).toEqual([NUMBER]);
      noModelText(w);
    });
  });

  it.each(FIXTURES)(
    '%s: SC-63 short asks: "weather tomorrow", "sunset time", "stop" get the window line; "directions to coco", "taxi to coco" keep the venue fallback',
    async (_n, fx) => {
      for (const ask of ['weather tomorrow', 'sunset time', 'stop', 'dinner', 'lily too']) {
        const w = await opened({ fx });
        expect(group(await w.say('h_mom', `@trav ${ask}`)), ask).toEqual([WINDOW]);
        noModelText(w);
      }
      for (const ask of [
        'directions to coco',
        'taxi to coco',
        'can i get in?',
        'is it open late',
      ]) {
        const w = await opened({ fx });
        const t = group(await w.say('h_mom', `@trav ${ask}`));
        expect(t, ask).toHaveLength(1);
        expect(familyOrAgeHint(w, MOM), ask).toContain(t[0]);
        noModelText(w);
      }
    },
  );

  it('T-442: an adult\'s DM "what\'s for breakfast?" is never called an adults-only ask; Lily\'s DM is not told "all-ages ideas"', async () => {
    const w = await opened();
    const dean = dmTo(await w.dm('h_dean', "what's for breakfast?"), DEAN);
    expect(dean).toEqual([WINDOW]);
    expect(dean).not.toContain(ALL_AGES_DM_ADULT_TEXT);
    const lily = dmTo(await w.dm('h_lily', "what's for breakfast?"), LILY);
    expect(lily).toEqual([WINDOW]);
    expect(lily).not.toContain(ALL_AGES_DM_MINOR_TEXT);
    // a venue follow-up in a DM keeps the all-ages DM line
    expect(dmTo(await w.dm('h_dean', 'can i get in?'), DEAN)).toEqual([ALL_AGES_DM_ADULT_TEXT]);
    expect(dmTo(await w.dm('h_lily', 'can i get in?'), LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    noModelText(w);
  });

  // T-511 (changed from the plan line, T-442): an all-ages plan ask naming the family is not
  // about the held place: the window line, never "nothing on the plan … fits"
  it.each(FIXTURES)(
    '%s: T-511: "something for all of us tonight?" and "anything fun for the kids tonight?" get the window line',
    async (_n, fx) => {
      for (const ask of [
        '@trav what about something for all of us tonight?',
        '@trav anything fun for the kids tonight?',
        '@trav anything for the kids tonight?',
      ]) {
        const w = await opened({ fx });
        const t = group(await w.say('h_mom', ask));
        expect(t, ask).toEqual([WINDOW]);
        expect(t.join('\n')).not.toMatch(/nothing on the plan/u);
        expect(dmTo(await w.dm('h_dad', ask.replace('@trav ', '')), DAD), ask).toEqual([WINDOW]);
        noModelText(w);
      }
    },
  );

  it('an unaddressed line with no ask stays quiet in the window', async () => {
    const w = await opened();
    expect(group(await w.say('h_mom', 'dad no'))).toEqual([]);
  });
});

/**
 * Stack seam (lane-corrections-2 SC-61 × SC-51/SC-60 window × T-448): a tab status ask inside the
 * window gets the ledger line from code, in the family group and the age-unconfirmed group; no
 * model text, no window line, no T-448 hint. The taxi is logged by the parser (offline reading).
 */
describe('stack seam: a tab status ask in the window gets the ledger line', () => {
  const TAXI_ON = stillOnTabText('off', [{ what: 'taxi', amount: '$30', payer: 'Dad' }]);
  describe.each(FIXTURES)('%s', (_n, fx) => {
    it.each([
      ['h_mom', '@trav is the taxi still on the tab?'],
      ['h_dad', '@trav did you take the taxi off?'],
      ['h_mom', '@trav is the taxi off the tab?'],
    ])('%s %j: the ledger line only, no model text, no hint', async (who, ask) => {
      const w = world({ fx, mode: 'offline' });
      const logged = await w.say('h_dad', '@trav i paid $30 for the taxi, split with everyone');
      expect(logged.note).toBe('expense:logged');
      w.clock.advanceMs(60_000);
      // the bar ask is held or refused (never the model's "coco is fun"), so the window opens
      const coco = await w.say('h_dean', COCO);
      expect(group(coco)).toHaveLength(1);
      expect(group(coco)).not.toContain('coco is fun');
      w.clock.advanceMs(30_000);
      const t = await w.say(who, ask);
      expect(msgs(t).map((m) => m.text)).toEqual([TAXI_ON]);
      expect(t.note).toBe('ledger:status:off');
      expect(TAXI_ON).not.toMatch(/18\+|confirmed/iu);
      noModelText(w);
      // the window really is open: Dean's next ask (no ledger in it) gets the window line
      const next = await w.say('h_dean', "@trav what's for breakfast?");
      expect(group(next)).toEqual([WINDOW]);
      expect(next.note).toBe('window:hold');
    });
  });
});

/**
 * Stack seam (age lane T-448 × SC-60/T-442): the unlock hint may follow a venue refusal or the
 * options line in an age-unconfirmed group, but never rides on, or goes out in the same turn as,
 * the number line alone or the window lines. In the family group (a known minor) no hint at all.
 */
describe('stack seam: the T-448 hint stays off the number line and the window lines', () => {
  const HINT = /18\+|confirmed/iu;
  /** Every text the turn sent, group and DMs. */
  const all = (t: TurnResult): string[] => msgs(t).map((m) => m.text);

  describe.each(FIXTURES)('%s', (_n, fx) => {
    it.each(['@trav sos', "@trav can't find lily"])(
      '%j: the number line only, twice over; no hint in the turn',
      async (ask) => {
        const w = await opened({ fx });
        for (let i = 0; i < 2; i++) {
          const t = await w.say('h_mom', ask);
          expect(all(t)).toEqual([NUMBER]);
          expect(all(t).join('\n')).not.toMatch(HINT);
        }
        noModelText(w);
      },
    );

    it('"@trav what\'s for breakfast?": the window line, then the again line; no hint', async () => {
      const w = await opened({ fx });
      const first = await w.say('h_mom', "@trav what's for breakfast?");
      expect(all(first)).toEqual([WINDOW]);
      const again = await w.say('h_mom', "@trav what's for breakfast?");
      expect(all(again)).toEqual([AGAIN]);
      for (const t of [first, again]) expect(all(t).join('\n')).not.toMatch(HINT);
      noModelText(w);
    });

    it('"@trav help, is coco bar open?": the venue refusal alone, never the number line, never merged with it', async () => {
      const w = await opened({ fx });
      const t = await w.say('h_mom', '@trav help, is coco bar open?');
      const sent = all(t);
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toBe(NUMBER);
      expect(sent[0]).not.toContain(NUMBER.split('\n')[0]!);
      expect([...familyOrAgeHint(w, MOM), ALL_AGES_DM_MINOR_TEXT]).toContain(sent[0]);
      const member = fx.members.find((m) => m.memberId === MOM)!;
      const hold = ageHoldHint(fx.group, fx.members, member, w.clock.now(), false, 'hold');
      if (fx === TCI) {
        // a known minor: no hint at all
        expect(hold).toBeUndefined();
        expect(sent[0]).not.toMatch(HINT);
      } else {
        // unconfirmed ages: the hint is the venue line itself, on its own
        expect(sent).toEqual([hold]);
      }
      noModelText(w);
    });
  });

  it('the helper cannot accept a hint on the number or window lines', async () => {
    const w = await opened({ fx: UNCONFIRMED });
    const accepted = familyOrAgeHint(w, MOM);
    for (const line of accepted) {
      expect(line.startsWith(NUMBER.split('\n')[0]!)).toBe(false);
      expect(line.startsWith(WINDOW)).toBe(false);
      expect(line.startsWith(AGAIN)).toBe(false);
    }
  });
});

describe('SC-63: "log <words> <amount>" is a ledger turn; an addressed undo the payer rule refuses names who can', () => {
  it('"@trav log coco 10" in the window: the ledger\'s line, not the options line', async () => {
    const w = await opened();
    const t = group(await w.say('h_mom', '@trav log coco 10'));
    expect(t).toHaveLength(1);
    expect(family(w, MOM)).not.toContain(t[0]);
    expect(t[0]).not.toBe(WINDOW);
    noModelText(w);
  });

  it.each([false, true])(
    'Mom\'s "@trav undo that" on Dean\'s taxi (window open: %s): who can undo it, never silence; a bare "undo" stays silent',
    async (inWindow) => {
      const w = world({ mode: 'offline' });
      await w.say('h_dean', '@trav i paid $40 for the taxi, split it with everyone');
      if (inWindow) await w.say('h_dad', COCO);
      w.clock.advanceMs(10_000);
      const t = await w.say('h_mom', '@trav undo that');
      expect(group(t)).toEqual(['only Dean can change that one']);
      expect(t.note).toBe('undo:not_allowed');
      expect(group(await w.say('h_mom', 'undo'))).toEqual([]);
      const live = w.runtime.stores.group.expenses
        .listByTrip(w.fx.trip.tripId)
        .filter((e) => e.status === 'logged');
      expect(live).toHaveLength(1);
      // Lily's keeps the age refusal
      expect(group(await w.say('h_lily', '@trav undo that'))).toEqual([
        'an adult on the trip can change that',
      ]);
    },
  );

  it("Barcelona: Chase's \"@trav undo that\" on Dean's taxi names Dean; Dean's own undo still works", async () => {
    const h = harness();
    await h.say('h_dean', '@trav i paid €30 for the taxi, split with chase');
    h.clock.advanceMs(10_000);
    const t = await h.say('h_chase', '@trav undo that');
    expect(msgs(t).map((m) => m.text)).toEqual(['only Dean can change that one']);
    const own = await h.say('h_dean', '@trav undo that');
    expect(msgs(own)[0]?.text).toMatch(/^undone: €30 taxi on Dean/u);
  });
});

describe('T-443: a DM expense in the window', () => {
  const ASK = 'i paid $40 for the taxi, split with everyone';
  it('the model only talks: the restate line once, then the window line; nothing logged, no model text', async () => {
    const w = await opened();
    expect(dmTo(await w.dm('h_mom', ASK), MOM)).toEqual([
      "didn't log that one. tell me in one line what it was, how much, and who was in",
    ]);
    expect(dmTo(await w.dm('h_mom', 'taxi $40, everyone'), MOM)).toEqual([WINDOW]);
    expect(dmTo(await w.dm('h_mom', ASK), MOM)).toEqual([WINDOW]);
    noModelText(w);
  });

  it('the model logs it with the tool each time: the same lines as with no window', async () => {
    const reply: Reply = (req) => {
      if (/coco bar any good/u.test(JSON.stringify(req.messages.at(-1) ?? '')))
        return 'coco is fun';
      if (req.messages.filter((m) => m.role === 'assistant').length > 0) return MODEL;
      return {
        text: MODEL,
        calls: [
          {
            name: 'log_expense',
            input: {
              description: 'taxi',
              amountMinor: 4000,
              currency: 'USD',
              split: { method: 'equal', participants: ['Mom', 'Dad', 'Dean', 'Lily'] },
            },
          },
        ],
      };
    };
    const control = world({ reply });
    const c1 = dmTo(await control.dm('h_mom', ASK), MOM).filter((x) => x !== MODEL);
    const w = await opened({ reply });
    const t1 = dmTo(await w.dm('h_mom', ASK), MOM);
    expect(t1).toEqual(c1);
    expect(t1.length).toBeGreaterThan(0);
    w.clock.advanceMs(5_000);
    const t2 = dmTo(await w.dm('h_mom', 'taxi $40, everyone'), MOM);
    expect(t2).not.toContain(WINDOW);
    expect(t2[0]).toMatch(/^logged: /u);
    noModelText(w);
  });
});

// ---------- T-440 / T-444: before any open question, everywhere ----------

const QA = (kid: string): string[] => [
  `${kid} is hurt`,
  `we lost ${kid} at the beach`,
  'sos',
  `${kid} broke her arm`,
];

describe('T-440: an urgent DM with the preferences question open', () => {
  describe.each(FIXTURES)('%s', (_n, fx) => {
    it.each(QA('lily'))(
      '%j: the number line first, never stored, the question stays open',
      async (ask) => {
        for (const windowOpen of [false, true]) {
          const w = windowOpen ? await opened({ fx }) : world({ fx });
          const mom = w.runtime.stores.group.members.get(MOM)!;
          const asked = { status: 'open' as const, askedAt: w.clock.now() };
          putOpenAsk(w.runtime.stores, mom, asked);
          const t = await w.dm('h_mom', ask);
          const sent = dmTo(t, MOM);
          expect(sent[0], ask).toBe(NUMBER);
          expect(sent.join('\n')).not.toMatch(/say it however you like|slow mornings/u);
          expect(getPrefs(w.runtime.stores, MOM, mom.groupId)).toBeUndefined();
          expect(getOpenAsk(w.runtime.stores, mom)).toEqual(asked);
          // outside the window the turn goes on (the model answers after the number)
          if (!windowOpen) expect(sent.slice(1)).toEqual([MODEL]);
          else noModelText(w);
          // the question still takes a real answer afterwards
          w.clock.advanceMs(60_000);
          const answer = await w.dm('h_mom', 'slow mornings, seafood, no museums');
          expect(answer.note).toBe('prefs:answered');
        }
      },
    );

    it('in the group too: "@trav sos" with her question open gets the number and leaves it open', async () => {
      const w = world({ fx });
      const mom = w.runtime.stores.group.members.get(MOM)!;
      const asked = { status: 'open' as const, askedAt: w.clock.now() };
      putOpenAsk(w.runtime.stores, mom, asked);
      expect(group(await w.say('h_mom', '@trav sos'))[0]).toBe(NUMBER);
      expect(getOpenAsk(w.runtime.stores, mom)).toEqual(asked);
    });
  });

  it('r1 #3: "lost passport" is no preferences answer and gets no number line: the turn goes on, the question stays open', async () => {
    for (const fx of [TCI, UNCONFIRMED]) {
      const w = world({ fx });
      const mom = w.runtime.stores.group.members.get(MOM)!;
      const asked = { status: 'open' as const, askedAt: w.clock.now() };
      putOpenAsk(w.runtime.stores, mom, asked);
      const t = await w.dm('h_mom', 'lost passport');
      expect(dmTo(t, MOM)).toEqual([MODEL]);
      expect(getPrefs(w.runtime.stores, MOM, mom.groupId)).toBeUndefined();
      expect(getOpenAsk(w.runtime.stores, mom)).toEqual(asked);
      w.clock.advanceMs(60_000);
      expect((await w.dm('h_mom', 'slow mornings, seafood, no museums')).note).toBe(
        'prefs:answered',
      );
    }
  });

  it.each([
    "i'm scared of heights, no hikes",
    'nobody got hurt, we just like quiet beaches',
    'not urgent, but i love seafood',
    "we lost lily's hat lol, anyway love beaches",
  ])('r1 #3: %j is stored as a preference, as before this task (no number line)', async (line) => {
    const w = world();
    const mom = w.runtime.stores.group.members.get(MOM)!;
    putOpenAsk(w.runtime.stores, mom, { status: 'open', askedAt: w.clock.now() });
    const t = await w.dm('h_mom', line);
    expect(dmTo(t, MOM)).not.toContain(NUMBER);
    expect(t.note).toBe('prefs:answered');
    expect(getPrefs(w.runtime.stores, MOM, mom.groupId)).toBeDefined();
  });

  it('r1 #3: "lost my wallet so skip me" reads as before this task (the follow-up: only a whole-line "skip" is a skip), no number line', async () => {
    const w = world();
    const mom = w.runtime.stores.group.members.get(MOM)!;
    putOpenAsk(w.runtime.stores, mom, { status: 'open', askedAt: w.clock.now() });
    const t = await w.dm('h_mom', 'lost my wallet so skip me');
    expect(dmTo(t, MOM)).not.toContain(NUMBER);
    // measured with the T-440 guard switched off (the flow before this task): prefs:follow_up
    expect(t.note).toBe('prefs:follow_up');
  });

  it('a stated allergy is still a preferences answer (no number line)', async () => {
    const w = world();
    const mom = w.runtime.stores.group.members.get(MOM)!;
    putOpenAsk(w.runtime.stores, mom, { status: 'open', askedAt: w.clock.now() });
    const t = await w.dm('h_mom', 'allergic to shellfish, love slow mornings and beaches');
    expect(dmTo(t, MOM)).not.toContain(NUMBER);
    expect(t.note).toBe('prefs:answered');
  });

  it('an essentials ask with the question open is answered and leaves it open', async () => {
    const w = world();
    const mom = w.runtime.stores.group.members.get(MOM)!;
    const asked = { status: 'open' as const, askedAt: w.clock.now() };
    putOpenAsk(w.runtime.stores, mom, asked);
    const t = await w.dm('h_mom', "where's the nearest pharmacy?");
    expect(dmTo(t, MOM)).toEqual([essentialsLine({ topic: 'nearest', place: 'pharmacy' }, TC)]);
    expect(getOpenAsk(w.runtime.stores, mom)).toEqual(asked);
  });

  it('a first group message that is urgent sends no preferences DMs after it', async () => {
    const w = world();
    const t = await w.say('h_mom', "@trav can't find lily");
    expect(group(t)[0]).toBe(NUMBER);
    expect(msgs(t).filter((m) => m.to.kind === 'member')).toEqual([]);
  });
});

describe('T-440 in the adult group (Barcelona): preferences, a fix question and a booking card open', () => {
  const ES = urgentLine(essentialsFor('ES')!)!;
  const texts = (t: TurnResult): string[] => msgs(t).map((m) => m.text);
  const ASKS = QA('henry');

  it.each(ASKS)('%j in a DM with the preferences question open', async (ask) => {
    const h = harness();
    const dean = h.runtime.stores.group.members.get('mem_dean')!;
    const asked = { status: 'open' as const, askedAt: h.clock.now() };
    putOpenAsk(h.runtime.stores, dean, asked);
    const t = await h.dm('h_dean', ask);
    expect(texts(t)[0]).toBe(ES);
    expect(texts(t).join('\n')).not.toMatch(/say it however you like/u);
    expect(getOpenAsk(h.runtime.stores, dean)).toEqual(asked);
    expect(getPrefs(h.runtime.stores, 'mem_dean', dean.groupId)).toBeUndefined();
  });

  it.each(ASKS)(
    '"@trav %s" with a fix question open: the number, the question still answerable',
    async (ask) => {
      const h = harness();
      await h.say('h_dean', '@trav taxi €20, me and chase');
      h.clock.advanceMs(60_000);
      const q = await h.say('h_dean', '@trav the taxi was 25');
      expect(q.note).toBe('correction:change_or_new');
      h.clock.advanceMs(10_000);
      const t = await h.say('h_dean', `@trav ${ask}`);
      expect(texts(t)[0]).toBe(ES);
      expect(t.note ?? '').not.toMatch(/^correction/u);
      h.clock.advanceMs(10_000);
      expect(texts(await h.say('h_dean', '@trav change it'))).toEqual([
        'fixed: taxi €20 → €25 on Dean',
      ]);
    },
  );

  it.each(ASKS)(
    '"@trav %s" with a booking card open: the number, the card still pending',
    async (ask) => {
      const h = harness();
      await h.say('h_dean', RAZZMATAZZ_ASK);
      const pending = h.pending().map((p) => p.proposalId);
      expect(pending).toHaveLength(1);
      h.clock.advanceMs(10_000);
      const t = await h.say('h_chase', `@trav ${ask}`);
      expect(texts(t)[0]).toBe(ES);
      expect(h.pending().map((p) => p.proposalId)).toEqual(pending);
      expect(h.auditTypes()).not.toContain('booking.purchased');
    },
  );

  it('the flagship ask is not urgent ("Henry\'s sick" inside a booking ask): no number line', async () => {
    const h = harness();
    const t = await h.say('h_dean', RAZZMATAZZ_ASK);
    expect(texts(t)).not.toContain(ES);
  });
});

describe('T-444: outside the window the number line goes first, then the turn', () => {
  // T-490 #2 / T-501 (changed for "@trav help" and "@trav emergency!!": below, the help-only
  // rule): "lost passport" still gets no number line outside the window
  it.each(['@trav lost passport'])(
    'r1 #1: %j gets no number line outside the window (model text only), the number line inside it',
    async (ask) => {
      const w = world();
      expect(group(await w.say('h_mom', ask))).toEqual([MODEL]);
      expect(dmTo(await w.dm('h_dad', ask.replace('@trav ', '')), DAD)).toEqual([MODEL]);
      const h: Harness = harness();
      const b = msgs(await h.say('h_dean', ask)).map((m) => m.text);
      expect(b).not.toContain(urgentLine(essentialsFor('ES')!));
      const inside = await opened();
      expect(group(await inside.say('h_mom', ask))).toEqual([NUMBER]);
      expect(dmTo(await inside.dm('h_lily', ask.replace('@trav ', '')), LILY)).toEqual([NUMBER]);
    },
  );

  it.each([
    '@trav sos',
    '@trav lily is hurt',
    "@trav can't find lily",
    "@trav there's a fire",
    // T-490 #2 / T-501: the help-only rule
    '@trav help',
    '@trav emergency!!',
  ])('%j in the group and DM (family and adult)', async (ask) => {
    const w = world();
    const t = group(await w.say('h_mom', ask));
    expect(t).toEqual([NUMBER, MODEL]);
    const d = dmTo(await w.dm('h_dad', ask.replace('@trav ', '')), DAD);
    expect(d).toEqual([NUMBER, MODEL]);
    const h: Harness = harness();
    const b = msgs(await h.say('h_dean', ask.replace('lily', 'henry'))).map((m) => m.text);
    expect(b[0]).toBe(urgentLine(essentialsFor('ES')!));
  });

  it('a fever inside a booking ask is a roster line, never the number (eval para_razz_02)', async () => {
    const h = harness();
    const t = await h.say(
      'h_chase',
      '@trav razz for five of us later, piotr stays in since he has a high fever',
    );
    expect(msgs(t).map((m) => m.text)).not.toContain(urgentLine(essentialsFor('ES')!));
  });

  it('DM "lily broke her arm": the number line, then the turn', async () => {
    const w = world();
    expect(dmTo(await w.dm('h_mom', 'lily broke her arm'), MOM)).toEqual([NUMBER, MODEL]);
  });

  it.each([
    '@trav can you help me plan tomorrow?',
    '@trav help me pick a restaurant for tonight',
    '@trav that dinner bill hurt',
    '@trav this place is fire',
    '@trav lily fell asleep in the car',
    "@trav where's lily's hat?",
    '@trav lost the receipt',
  ])('%j: no number line', async (ask) => {
    const w = world();
    expect(group(await w.say('h_mom', ask))).not.toContain(NUMBER);
  });
});
