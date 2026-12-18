/**
 * T-299 (QA Q11): a morning whose ideas are all dropped still says the
 * code-written facts. Turks and Caicos over New Year, a family group with a
 * minor (Kit, 14) on one family pot, offline (TRAV_OFFLINE=1, no network): the
 * ideas call is a scripted stand-in whose ideas are all drink or nightlife
 * ones (so every one is dropped), or ones the meaning check holds.
 *
 *  - all ideas dropped: the holiday line and the weather clause still go out,
 *    under the plain "morning, day N ☀️" header, with no ideas section and
 *    no hint of what was dropped; with neither, the morning stays silent
 *    (VOICE §4.7: "if nothing happened, no message");
 *  - a family pot's "yesterday" is the whole day: spend logged before the
 *    10:00 morning on the day before is recapped the next morning;
 *  - some ideas dropped, an adults-only group, weather and holidays off: as
 *    before; the morning is sent once (a rerun and a failed channel never
 *    send it twice).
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
import type { SimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import type { ChannelAdapter, SimulatorChannel } from '@trav/adapters';
import { createMockWeather, createSimulatorChannel, createStaticHolidays } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { offlineModel, tempStateDir } from '../runtime.testkit.js';
import { FAMILY_CHECK_PROMPT } from '../outbound/familyCheck.js';
import { HOLIDAY_SAID_NAMESPACE } from '../holidays/morning.js';
import { MORNING_IDEAS_PROMPT_ID, MORNING_SENT_NS } from './morningIdeas.js';

const G = 'grp_tci';
const CONV = 'conv_tci';
const TZ = 'America/Grand_Turk';
const START = '2026-12-27';
const END = '2027-01-03';

/** Every idea is a drink or a night out: a family group keeps none (too_few). */
const ALL_DROPPED = JSON.stringify({
  ideas: [
    { when: 'afternoon', what: 'rum punch at a beach bar on Grace Bay' },
    { when: 'evening', what: 'cocktails at a rooftop bar' },
    { when: 'late afternoon', what: 'a wine tasting at the marina' },
  ],
});
const REEFS = [
  'Smith’s Reef',
  'Bight Reef',
  'Coral Gardens',
  'Chalk Sound',
  'Sapodilla Bay',
  'Taylor Bay',
  'Long Bay',
  'Leeward Beach',
];
const LUNCHES = [
  'conch fritters',
  'jerk chicken',
  'fish tacos',
  'grilled snapper',
  'cracked conch',
  'lobster rolls',
  'peas and rice',
  'johnny cakes',
];
/**
 * One drink idea and two all-ages ones (new each morning, so the repeat check
 * keeps them): the drink is dropped, two go out.
 */
const SOME_DROPPED = (n: number): string =>
  JSON.stringify({
    ideas: [
      { when: 'evening', what: 'rum punch at a beach bar on Grace Bay' },
      { when: 'morning', what: `snorkelling at ${REEFS[n % REEFS.length]!}` },
      { when: 'lunch', what: `${LUNCHES[n % LUNCHES.length]!} at a beach shack` },
    ],
  });
/** Words that would give away a dropped idea. */
const DROPPED_WORDS = /rum|punch|cocktail|rooftop|wine|tasting|marina|\bbar\b|ideas|kept off/iu;

interface Opts {
  readonly ideasReply?: string | ((n: number) => string);
  /** The family meaning check holds everything it is asked about. */
  readonly holdMeaning?: boolean;
  readonly holidays?: boolean;
  readonly weather?: boolean;
  /** A weather source label too long for any clause to fit (made-up weather that can't be labelled). */
  readonly weatherLabel?: string;
  readonly minor?: boolean;
  readonly familyPot?: boolean;
  readonly wrap?: (c: SimulatorChannel) => ChannelAdapter;
  /** The trip's city (default Providenciales) and first day (default START). */
  readonly city?: string;
  readonly start?: string;
  /** The ideas call throws with this error code (`budget_exhausted`: the spend guard's stop). */
  readonly ideasError?: string;
  /** Every member is still onboarding: nobody is around for ideas (`nobody`). */
  readonly pending?: boolean;
}

function member(memberId: string, displayName: string, birthDate: string): Member {
  return {
    memberId,
    groupId: G,
    displayName,
    role: memberId === 'mem_sam' ? 'lead' : 'member',
    active: true,
    senderId: `h_${memberId.slice(4)}`,
    ageBand: birthDate > '2009-01-01' ? 'under18' : 'adult',
    birthDate,
    joinedAt: '2026-11-01T10:00:00+00:00',
  };
}

function seed(stores: Stores, o: Opts): void {
  const group: Group = {
    groupId: G,
    name: 'Turks and Caicos',
    conversationId: CONV,
    channelKind: 'simulator',
    currency: 'USD',
    settings: { ...DEFAULT_GROUP_SETTINGS, morningIdeas: true },
    spendingPolicy: defaultSpendingPolicy(G, 'USD'),
    createdAt: '2026-11-01T10:00:00+00:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_sam', 'Sam', '1978-03-02'),
    member('mem_pat', 'Pat', '1980-07-19'),
    member('mem_robin', 'Robin', '2006-01-11'),
    ...(o.minor === false ? [] : [member('mem_kit', 'Kit', '2012-05-05')]),
  ])
    stores.group.members.upsert(o.pending === true ? { ...m, onboarding: 'pending' } : m);
  const trip: Trip = {
    tripId: 'trip_tci',
    groupId: G,
    name: 'Turks and Caicos',
    city: o.city ?? 'Providenciales',
    countryCode: 'TC',
    timeZone: TZ,
    startDate: o.start ?? START,
    endDate: END,
    currency: 'USD',
    status: 'planning',
    familyTab: o.familyPot !== false,
    createdBy: 'mem_sam',
    createdAt: '2026-11-01T10:00:00+00:00',
  };
  stores.group.trips.create(trip);
}

function nextDay(d: string): string {
  return new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

const parseIso = (iso: string): number => Date.parse(iso);

/** `hh:mm` local in Providenciales (UTC-5) as a UTC instant. */
function local(date: string, hh: number, mm = 0): IsoDateTime {
  const ms = Date.parse(`${date}T00:00:00Z`) + ((hh + 5) * 60 + mm) * 60_000;
  return new Date(ms).toISOString().replace('.000Z', '+00:00');
}

/**
 * Offline for every call but the morning ideas while `live` is set: that call
 * gets the scripted reply (never a network call). The family meaning check
 * fails (a hold) when `holdMeaning`.
 */
function scripted(
  clock: SimulatedClock,
  o: Opts,
): ModelClient & { live: boolean; ideasCalls: number } {
  const offline = offlineModel(clock);
  const state = { live: false, ideasCalls: 0 };
  return {
    get mode() {
      return state.live ? 'live' : 'offline';
    },
    get live() {
      return state.live;
    },
    set live(v: boolean) {
      state.live = v;
    },
    get ideasCalls() {
      return state.ideasCalls;
    },
    set ideasCalls(_v: number) {
      /* read only */
    },
    async complete(req) {
      if (!state.live || req.systemPromptId !== MORNING_IDEAS_PROMPT_ID)
        return offline.complete(req);
      if (o.ideasError !== undefined)
        throw Object.assign(new Error('scripted failure'), { code: o.ideasError });
      const r = o.ideasReply ?? ALL_DROPPED;
      const text = typeof r === 'string' ? r : r(state.ideasCalls);
      state.ideasCalls += 1;
      return {
        text,
        toolCalls: [],
        json: JSON.parse(text) as unknown,
        usage: { inputTokens: 10, outputTokens: 10 },
        source: 'script',
        scriptKey: 'test:t299',
      };
    },
    classify(req) {
      if (o.holdMeaning === true && req.classifierId === FAMILY_CHECK_PROMPT.classifierId)
        return Promise.reject(new Error('held for the test'));
      return offline.classify(req);
    },
  } as ModelClient & { live: boolean; ideasCalls: number };
}

function build(o: Opts = {}) {
  const clock = createSimulatedClock(`${o.start ?? START}T05:00:00+00:00`);
  const ids = createDeterministicIdGenerator('t299');
  const stores = createMemoryStores({ clock, ids });
  seed(stores, o);
  const handles = [
    { handle: 'h_sam', displayName: 'Sam', memberId: 'mem_sam' },
    { handle: 'h_pat', displayName: 'Pat', memberId: 'mem_pat' },
    { handle: 'h_robin', displayName: 'Robin', memberId: 'mem_robin' },
    ...(o.minor === false ? [] : [{ handle: 'h_kit', displayName: 'Kit', memberId: 'mem_kit' }]),
  ];
  const channel = createSimulatorChannel({
    clock,
    conversations: [{ conversationId: CONV, participants: handles }],
  });
  const model = scripted(clock, o);
  const runtime = createTravRuntime({
    channel: o.wrap === undefined ? channel : o.wrap(channel),
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model,
    voice: 'strict',
    transactions: false,
    ...(o.weather !== false
      ? {
          weather: {
            ...createMockWeather({ clock }),
            ...(o.weatherLabel !== undefined ? { sourceLabel: o.weatherLabel } : {}),
          },
        }
      : {}),
    ...(o.holidays !== false
      ? { holidays: { adapter: createStaticHolidays(), fallback: true } }
      : {}),
  });
  let cursor = o.start ?? START;
  const texts = (t: TurnResult): string[] =>
    t.outbound
      .filter((x): x is OutboundMessage => !isReaction(x) && x.to.kind === 'group')
      .map((x) => x.text);
  return {
    clock,
    stores,
    model,
    runtime,
    async say(from: string, text: string, when: IsoDateTime) {
      clock.set(when);
      model.live = false;
      const event = await channel.injectMessage({ from, text });
      const turn = await runtime.agent.handleInbound(event);
      return texts(turn);
    },
    /** The morning of `date` (10:00 local): the group texts and the turn notes. */
    async morning(date: string) {
      // every earlier morning first, each at its own 10:00 (never a stale catch-up)
      let turns: readonly TurnResult[] = [];
      for (; cursor <= date; cursor = nextDay(cursor)) {
        if (parseIso(local(cursor, 10)) < parseIso(clock.now())) continue;
        clock.set(local(cursor, 10));
        model.live = true;
        turns = await runtime.drain({ groupId: G });
        model.live = false;
      }
      return { text: turns.flatMap(texts).join('\n---\n'), notes: turns.map((t) => t.note) };
    },
    channel,
    groupSends: () =>
      channel.groupTranscript(CONV).filter((m) => m.direction === 'outbound').length,
  };
}

const NEW_YEAR =
  "today's New Year's Day, a public holiday here, so check hours before you head out";
const EVE_NEW_YEAR =
  "heads up: tomorrow's New Year's Day, a public holiday here, so lots of places close. stock up or book today";
const CLAUSE = 'high 85°F, 20% chance of rain, UV 10 (via a made-up demo forecast)';
const WEATHER = /^morning, day \d+ (?:☀️|·) .*°F.*\(via a made-up demo forecast\)$/u;

describe('T-299: all ideas dropped, the facts still go out', () => {
  it("QA Q11 repro: New Year's Day after daytime-only spend on Dec 31 still gets the morning", async () => {
    const w = build();
    for (const d of ['2026-12-28', '2026-12-29', '2026-12-30']) await w.morning(d);
    await w.say('h_sam', '@trav i paid $108 for lunch', local('2026-12-31', 9, 39));
    await w.morning('2026-12-31');
    const m = await w.morning('2027-01-01');
    expect(m.text).toBe(
      [
        `morning, day 6 ☀️ ${CLAUSE}`,
        'yesterday: lunch $108 on Sam',
        '$108 yesterday · $108 so far, about $22 a day',
        NEW_YEAR,
      ].join('\n'),
    );
    expect(m.text).not.toMatch(DROPPED_WORDS);
    expect(m.text).not.toMatch(/ideas for today/u);
  });

  it('holiday and weather: the plain header with the weather clause, then the holiday line', async () => {
    const w = build();
    const m = await w.morning('2027-01-01');
    // Jan 1 is day 6 of a trip from Dec 27; nothing to recap (no spend at all)
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few+facts']);
    expect(m.text).toBe(`morning, day 6 ☀️ ${CLAUSE}\n${NEW_YEAR}`);
    expect(m.text.split('\n')[0]).toMatch(WEATHER);
    expect(m.text).not.toMatch(DROPPED_WORDS);
    expect(w.model.ideasCalls).toBe(6); // one per morning, Dec 27 to Jan 1
  });

  it('holiday only (weather off): "morning, day N ☀️" and the holiday line', async () => {
    const w = build({ weather: false });
    const m = await w.morning('2026-12-31');
    expect(m.text).toBe(`morning, day 5 ☀️\n${EVE_NEW_YEAR}`);
    // said once: the eve key is recorded after the send
    const said = w.stores.group.runtime
      .list(HOLIDAY_SAID_NAMESPACE, { groupId: G })
      .map((e) => e.key);
    expect(said).toEqual(['2027-01-01|eve']);
  });

  it('weather only (holidays off): one line, the header and the clause', async () => {
    const w = build({ holidays: false });
    const m = await w.morning('2026-12-29');
    expect(m.text).toBe(`morning, day 3 ☀️ ${CLAUSE}`);
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few+facts']);
    expect(m.text).not.toMatch(DROPPED_WORDS);
  });

  it('neither (weather and holidays off, or no holiday that day with weather off): silent, as before', async () => {
    const w = build({ weather: false, holidays: false });
    const m = await w.morning('2027-01-01');
    expect(m.text).toBe('');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few']);
    const v = build({ weather: false });
    expect((await v.morning('2026-12-29')).text).toBe('');
  });

  it('demo weather that cannot carry its label is never said unlabelled: no clause, so silent', async () => {
    const w = build({
      holidays: false,
      weatherLabel: `a made-up demo forecast ${'x'.repeat(300)}`,
    });
    const m = await w.morning('2026-12-29');
    expect(m.text).toBe('');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few']);
    // with a holiday line: the line alone, still no unlabelled weather
    const h = build({ weatherLabel: `a made-up demo forecast ${'x'.repeat(300)}` });
    expect((await h.morning('2026-12-31')).text).toBe(`morning, day 5 ☀️\n${EVE_NEW_YEAR}`);
  });

  it('the first trip day: "morning, day 1 in Providenciales ☀️" with the weather', async () => {
    const w = build({ holidays: false });
    const m = await w.morning(START);
    expect(m.text).toBe(`morning, day 1 in Providenciales ☀️ ${CLAUSE}`);
  });

  it('ideas held by the meaning check: the facts go out, nothing about the ideas', async () => {
    const w = build({ ideasReply: SOME_DROPPED, holdMeaning: true });
    const m = await w.morning('2027-01-01');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:held+facts']);
    expect(m.text).toBe(`morning, day 6 ☀️ ${CLAUSE}\n${NEW_YEAR}`);
    expect(w.model.ideasCalls).toBeGreaterThan(0);
    expect(m.text).not.toMatch(/snorkel|conch|fritters/iu);
    expect(m.text).not.toMatch(DROPPED_WORDS);
  });

  it('a recap morning with every idea dropped: the recap, the holiday line and the weather', async () => {
    const w = build();
    await w.morning('2026-12-31');
    await w.say('h_sam', '@trav i paid $160 for dinner', local('2026-12-31', 20));
    const m = await w.morning('2027-01-01');
    expect(m.notes[0]).toMatch(/^scheduled:morning_after:quiet\+no_ideas:too_few$/u);
    expect(m.text).toBe(
      [
        `morning, day 6 ☀️ ${CLAUSE}`,
        'yesterday: dinner $160 on Sam',
        '$160 yesterday · $160 so far, about $32 a day',
        NEW_YEAR,
      ].join('\n'),
    );
    expect(m.text).not.toMatch(DROPPED_WORDS);
  });

  it('sent once: a rerun of the job sends nothing more', async () => {
    const w = build();
    await w.morning('2027-01-01');
    const before = w.groupSends();
    // the same morning drained again, and the claim row is there
    w.clock.set(local('2027-01-01', 10, 5));
    const again = await w.runtime.drain({ groupId: G });
    expect(again.flatMap((t) => t.outbound)).toEqual([]);
    expect(w.groupSends()).toBe(before);
    expect(
      w.stores.group.runtime.list(MORNING_SENT_NS, { groupId: G }).map((e) => e.key),
    ).toContain('2027-01-01');
  });

  it('a failed channel send: nothing sent, the holiday stays unsaid, never sent twice', async () => {
    let calls = 0;
    const w = build({
      weather: false,
      wrap: (ch) => ({
        ...ch,
        sendGroup: (conv, msg, opts) => {
          calls += 1;
          return msg.text.includes('public holiday')
            ? Promise.resolve({
                ok: false,
                error: { code: 'provider_unavailable', message: 'down', retryable: true },
              })
            : ch.sendGroup(conv, msg, opts);
        },
      }),
    });
    const m = await w.morning('2026-12-31');
    expect(m.text).toBe('');
    expect(calls).toBe(1);
    expect(w.stores.group.runtime.list(HOLIDAY_SAID_NAMESPACE, { groupId: G })).toEqual([]);
    w.clock.set(local('2026-12-31', 10, 30));
    await w.runtime.drain({ groupId: G });
    expect(calls).toBe(1);
  });
});

describe('T-299: unchanged where ideas survive, and in an adults-only group', () => {
  it('some ideas dropped: the surviving ideas go out as before, the dropped one nowhere', async () => {
    const w = build({ ideasReply: SOME_DROPPED, holidays: false });
    const m = await w.morning('2026-12-29');
    expect(m.notes).toEqual(['scheduled:morning_ideas']);
    expect(m.text).toMatch(/ideas for today:/u);
    expect(m.text).toMatch(/snorkelling/u);
    expect(m.text).not.toMatch(/rum|punch|\bbar\b/iu);
  });

  it('an adults-only friends group: every idea kept, the message as before', async () => {
    const w = build({ minor: false, familyPot: false, holidays: false, weather: false });
    const m = await w.morning(START);
    expect(m.notes).toEqual(['scheduled:morning_ideas:first_day']);
    expect(m.text).toBe(
      [
        'morning, day 1 in Providenciales ☀️ ideas for today:',
        'afternoon · rum punch at a beach bar on Grace Bay',
        'evening · cocktails at a rooftop bar',
        'late afternoon · a wine tasting at the marina',
      ].join('\n'),
    );
  });
});

describe('T-299: a family pot\'s "yesterday" is the whole day', () => {
  it("spend logged at 09:39 is in the next morning's recap, once", async () => {
    const w = build({ ideasReply: SOME_DROPPED, holidays: false, weather: false });
    await w.morning('2026-12-29');
    await w.say('h_sam', '@trav i paid $108 for lunch', local('2026-12-30', 9, 39));
    const m30 = await w.morning('2026-12-30');
    expect(m30.text).not.toMatch(/yesterday: lunch/u);
    const m31 = await w.morning('2026-12-31');
    expect(m31.notes[0]).toMatch(/^scheduled:morning_after:quiet/u);
    expect(m31.text).toMatch(/yesterday: lunch \$108/u);
    const m01 = await w.morning('2027-01-01');
    expect(m01.text).not.toMatch(/lunch \$108/u);
  });

  it('family mode on a split tab keeps its tab window (no change: its quiet morning is the tab)', async () => {
    const w = build({
      ideasReply: SOME_DROPPED,
      holidays: false,
      weather: false,
      familyPot: false,
    });
    await w.morning('2026-12-29');
    await w.say(
      'h_sam',
      '@trav i paid $108 for lunch, split with everyone',
      local('2026-12-30', 9, 39),
    );
    expect((await w.morning('2026-12-30')).notes[0]).toBe('scheduled:morning_after:needs_guardian');
    const m31 = await w.morning('2026-12-31');
    expect(m31.notes).toEqual(['scheduled:morning_ideas']);
  });

  it('family mode: drinks alone never open a morning (they are not listed)', async () => {
    const w = build({ ideasReply: SOME_DROPPED, holidays: false, weather: false });
    await w.morning('2026-12-29');
    await w.say('h_sam', '@trav i paid $40 for beers', local('2026-12-30', 9, 39));
    await w.morning('2026-12-30');
    const m31 = await w.morning('2026-12-31');
    expect(m31.notes).toEqual(['scheduled:morning_ideas']);
    expect(m31.text).not.toMatch(/beer|\$40/iu);
  });

  it('a friends trip keeps its 10:00 to 10:00 tab window (no change)', async () => {
    const w = build({
      minor: false,
      familyPot: false,
      holidays: false,
      weather: false,
      ideasReply: SOME_DROPPED,
    });
    await w.morning('2026-12-29');
    await w.say(
      'h_sam',
      '@trav i paid $108 for lunch, split with everyone',
      local('2026-12-30', 9, 39),
    );
    await w.morning('2026-12-30');
    const m31 = await w.morning('2026-12-31');
    expect(m31.notes[0]).toBe('scheduled:morning_ideas');
  });
});

describe('T-299 review pass: the city, the note and which failures say the facts', () => {
  it('first day in a family group: a city the screen would hold loses the city, never the facts', async () => {
    for (const city of ['Rum Cay', 'Bar Harbor']) {
      const w = build({ city, start: '2026-12-31', weather: false });
      const m = await w.morning('2026-12-31');
      expect(m.text, city).toBe(`morning, day 1 ☀️\n${EVE_NEW_YEAR}`);
      expect(m.notes, city).toEqual(['scheduled:morning_ideas:none:too_few+facts']);
    }
    for (const city of ['Barbados', 'Winelands']) {
      const w = build({ city, start: '2026-12-31', weather: false });
      const m = await w.morning('2026-12-31');
      expect(m.text, city).toBe(`morning, day 1 in ${city} ☀️\n${EVE_NEW_YEAR}`);
    }
    // the city with weather: kept, clause and all
    const p = build({ start: '2026-12-31' });
    expect((await p.morning('2026-12-31')).text).toBe(
      `morning, day 1 in Providenciales ☀️ ${CLAUSE}\n${EVE_NEW_YEAR}`,
    );
  });

  it('a send that did not go out (relay timeout) is noted +facts_unsent, and not retried', async () => {
    let calls = 0;
    const w = build({
      wrap: (ch) => ({
        ...ch,
        sendGroup: () => {
          calls += 1;
          return Promise.resolve({
            ok: false,
            // what the relay core returns for a timed-out send (no 'timeout' code exists)
            error: {
              code: 'provider_unavailable',
              message: 'bluebubbles: timeout (may have been sent)',
              retryable: false,
            },
          });
        },
      }),
    });
    const m = await w.morning('2026-12-27');
    expect(m.text).toBe('');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few+facts_unsent']);
    expect(calls).toBe(1);
    w.clock.set(local('2026-12-27', 10, 30));
    await w.runtime.drain({ groupId: G });
    expect(calls).toBe(1);
  });

  it('an adults group whose ideas repeat (too_few) still gets the weather', async () => {
    const w = build({
      minor: false,
      familyPot: false,
      holidays: false,
      ideasReply: SOME_DROPPED(0),
    });
    expect((await w.morning(START)).notes).toEqual(['scheduled:morning_ideas:first_day']);
    const m = await w.morning('2026-12-28');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:too_few+facts']);
    expect(m.text).toBe(`morning, day 2 ☀️ ${CLAUSE}`);
  });

  it('budget out with weather only: silent, as on main; on a holiday the holiday line goes', async () => {
    const w = build({ ideasError: 'budget_exhausted', holidays: false });
    const m = await w.morning('2026-12-29');
    expect(m.text).toBe('');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:budget']);
    const h = build({ ideasError: 'budget_exhausted' });
    expect((await h.morning('2026-12-30')).text).toBe('');
    const m31 = await h.morning('2026-12-31');
    expect(m31.notes).toEqual(['scheduled:morning_ideas:none:budget+facts']);
    expect(m31.text).toBe(`morning, day 5 ☀️ ${CLAUSE}\n${EVE_NEW_YEAR}`);
    // a model error: the same rule
    const e = build({ ideasError: 'provider_unavailable' });
    expect((await e.morning('2026-12-30')).text).toBe('');
    expect((await e.morning('2026-12-31')).notes).toEqual([
      'scheduled:morning_ideas:none:model_error+facts',
    ]);
  });

  it('nobody around: silent, even on a holiday with weather', async () => {
    const w = build({ pending: true });
    const m = await w.morning('2026-12-31');
    expect(m.text).toBe('');
    expect(m.notes).toEqual(['scheduled:morning_ideas:none:nobody']);
  });
});
