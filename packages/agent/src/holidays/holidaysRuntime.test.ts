/**
 * T-262 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1, no
 * network): the morning holiday line on the eve and the day (Turks and
 * Caicos over Christmas, Portugal in December), once only, its interplay with
 * the T-260 weather clause and the ideas, a group with a minor, the narrow
 * ask, and holidays off (every message byte-identical).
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
import type {
  ChannelAdapter,
  HolidaysAdapter,
  HolidaysFetch,
  SimulatorChannel,
  WeatherAdapter,
} from '@trav/adapters';
import {
  createMockWeather,
  createNagerHolidays,
  createSimulatorChannel,
  createStaticHolidays,
} from '@trav/adapters';
import { readFileSync } from 'node:fs';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { offlineModel, spyModel, tempStateDir } from '../runtime.testkit.js';
import type { HolidaysConfig } from './index.js';
import { HOLIDAY_SAID_NAMESPACE } from './morning.js';

const G = 'grp_h';
const CONV = 'conv_h';

interface Opts {
  readonly holidays?: HolidaysConfig;
  readonly weather?: WeatherAdapter | 'mock';
  readonly city?: string;
  readonly countryCode?: string;
  readonly timeZone?: string;
  readonly start: string;
  readonly end: string;
  readonly minor?: boolean;
  readonly ideas?: boolean;
}

const TC = {
  city: 'Providenciales',
  countryCode: 'TC',
  timeZone: 'America/Grand_Turk',
  start: '2026-12-23',
  end: '2026-12-28',
} as const;
const PT = {
  city: 'Lisbon',
  countryCode: 'PT',
  timeZone: 'Europe/Lisbon',
  start: '2026-11-30',
  end: '2026-12-09',
} as const;
const STATIC: HolidaysConfig = { adapter: createStaticHolidays(), fallback: true };

function member(memberId: string, displayName: string, birthDate: string): Member {
  return {
    memberId,
    groupId: G,
    displayName,
    role: memberId === 'mem_dean' ? 'lead' : 'member',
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
    name: 'Trip',
    conversationId: CONV,
    channelKind: 'simulator',
    currency: 'USD',
    settings: { ...DEFAULT_GROUP_SETTINGS, ...(o.ideas === false ? {} : { morningIdeas: true }) },
    spendingPolicy: defaultSpendingPolicy(G, 'USD'),
    createdAt: '2026-11-01T10:00:00+00:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_dean', 'Dean', '1996-04-02'),
    member('mem_dad', 'Dad', '1964-09-10'),
    ...(o.minor === true ? [member('mem_lily', 'Lily', '2012-05-05')] : []),
  ])
    stores.group.members.upsert(m);
  const trip: Trip = {
    tripId: 'trip_h',
    groupId: G,
    name: 'Trip',
    city: o.city ?? 'Providenciales',
    countryCode: o.countryCode ?? 'TC',
    timeZone: o.timeZone ?? 'America/Grand_Turk',
    startDate: o.start,
    endDate: o.end,
    currency: 'USD',
    status: 'planning',
    familyTab: o.minor === true,
    createdBy: 'mem_dean',
    createdAt: '2026-11-01T10:00:00+00:00',
  };
  stores.group.trips.create(trip);
}

/** 10:00 local on `date` as a UTC instant (TC is UTC-5, Lisbon UTC+0 in winter). */
function tenLocal(date: string, timeZone: string): IsoDateTime {
  return `${date}T${timeZone === 'America/Grand_Turk' ? '15' : '10'}:00:00+00:00`;
}

function build(o: Opts, wrap?: (c: SimulatorChannel) => ChannelAdapter) {
  const tz = o.timeZone ?? 'America/Grand_Turk';
  const clock = createSimulatedClock(`${o.start}T05:00:00+00:00`);
  const ids = createDeterministicIdGenerator('h');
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
  const events: string[] = [];
  const runtime = createTravRuntime({
    channel: wrap === undefined ? channel : wrap(channel),
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: spy.client,
    voice: 'strict',
    transactions: false,
    ...(o.weather !== undefined
      ? { weather: o.weather === 'mock' ? createMockWeather({ clock }) : o.weather }
      : {}),
    ...(o.holidays !== undefined
      ? { holidays: o.holidays, onHolidayEvent: (e) => events.push(e.type) }
      : {}),
  });
  const texts = (t: TurnResult): string[] =>
    t.outbound
      .filter((x): x is OutboundMessage => !isReaction(x) && x.to.kind === 'group')
      .map((x) => x.text);
  return {
    clock,
    stores,
    spy,
    events,
    async say(from: string, text: string, when?: IsoDateTime) {
      if (when !== undefined) clock.set(when);
      const event = await channel.injectMessage({ from, text });
      const turn = await runtime.agent.handleInbound(event);
      return { turn, texts: texts(turn) };
    },
    /** The morning message of `date` (10:00 local). */
    async morning(date: string) {
      clock.set(tenLocal(date, tz));
      const turns = await runtime.drain({ groupId: G });
      return turns.flatMap(texts).join('\n---\n');
    },
  };
}

const lastLine = (t: string): string => t.split('\n').at(-1) ?? '';
const EVE_XMAS =
  "heads up: tomorrow's Christmas Day, a public holiday here, so lots of places close. stock up or book today";
const BOTH_XMAS =
  "heads up: today's Christmas Day, tomorrow's Boxing Day, both public holidays here. check hours and stock up today";
const DAY_BOXING = "today's Boxing Day, a public holiday here, so check hours before you head out";
const ADULT_WORDS =
  /\b(?:bar|bars|club|clubs|drinks?|cocktails?|beer|wine|rum|nightlife|party|parties)\b/iu;

describe('the morning line: Turks and Caicos over Christmas 2026 (static table)', () => {
  it('Dec 24 the eve, Dec 25 the day and the eve of Boxing Day, Dec 26 the day; nothing either side', async () => {
    const w = build({ ...TC, holidays: STATIC });
    const m23 = await w.morning('2026-12-23');
    expect(m23).not.toMatch(/holiday/u);
    const m24 = await w.morning('2026-12-24');
    expect(lastLine(m24)).toBe(EVE_XMAS);
    const m25 = await w.morning('2026-12-25');
    expect(lastLine(m25)).toBe(BOTH_XMAS);
    const m26 = await w.morning('2026-12-26');
    expect(lastLine(m26)).toBe(DAY_BOXING);
    const m27 = await w.morning('2026-12-27');
    expect(m27).not.toMatch(/holiday/u);
    for (const m of [m24, m25, m26]) {
      expect(m.split('\n').length).toBeLessThanOrEqual(4);
      expect([...m].length).toBeLessThanOrEqual(279);
      // never a claim that a specific place is closed, nothing for grown-ups only
      expect(m).not.toMatch(ADULT_WORDS);
      expect(m).not.toMatch(/\bis closed\b|\bare closed\b/u);
    }
    // ideas-only mornings: a third idea gave way to the line, two are left
    expect(m24.split('\n')).toHaveLength(4);
    expect(w.spy.completions).toHaveLength(0);
    // the static table is asked once for 2026 (not per morning)
    expect(w.events).toEqual(['holidays.fetched']);
  });

  it('once per holiday per kind: what was said is recorded and never said again', async () => {
    const w = build({ ...TC, holidays: STATIC });
    await w.morning('2026-12-23');
    await w.morning('2026-12-24');
    await w.morning('2026-12-25');
    const said = w.stores.group.runtime
      .list(HOLIDAY_SAID_NAMESPACE, { groupId: G })
      .map((e) => e.key);
    expect(said).toEqual(['2026-12-25|eve', '2026-12-25|day', '2026-12-26|eve']);
  });

  it('a recap morning carries the line at its end, after the ideas', async () => {
    const w = build({ ...TC, holidays: STATIC });
    await w.morning('2026-12-23');
    await w.say(
      'h_dean',
      '@trav i paid $84 for dinner, split with everyone',
      '2026-12-24T01:00:00+00:00',
    );
    const m24 = await w.morning('2026-12-24');
    expect(m24).toMatch(/dinner/u);
    expect(lastLine(m24)).toBe(EVE_XMAS);
    expect(m24.split('\n').length).toBeLessThanOrEqual(10);
    expect([...m24].length).toBeLessThanOrEqual(700);
  });

  it('a group with a minor gets the same family-safe line', async () => {
    const w = build({ ...TC, holidays: STATIC, minor: true });
    await w.morning('2026-12-23');
    const m24 = await w.morning('2026-12-24');
    expect(lastLine(m24)).toBe(EVE_XMAS);
    expect(m24).not.toMatch(ADULT_WORDS);
  });

  it('a trip with no country code says nothing', async () => {
    const on = build({ ...TC, countryCode: '', holidays: STATIC });
    const off = build({ ...TC, countryCode: '' });
    for (const d of ['2026-12-23', '2026-12-24', '2026-12-25'])
      expect(await on.morning(d)).toBe(await off.morning(d));
  });

  it('ideas off: a recap morning still gets the line; a morning with nothing to say stays silent', async () => {
    const w = build({ ...TC, holidays: STATIC, ideas: false });
    expect(await w.morning('2026-12-23')).toBe('');
    await w.say(
      'h_dean',
      '@trav i paid $84 for dinner, split with everyone',
      '2026-12-24T01:00:00+00:00',
    );
    expect(lastLine(await w.morning('2026-12-24'))).toBe(EVE_XMAS);
    expect(await w.morning('2026-12-25')).toBe('');
  });
});

describe('the morning line: Portugal, December 2026', () => {
  it('Restoration of Independence (Dec 1) and Immaculate Conception (Dec 8), eve and day', async () => {
    const w = build({ ...PT, holidays: STATIC });
    const seen: Record<string, string> = {};
    for (let d = 30; d <= 39; d += 1) {
      const date = d === 30 ? '2026-11-30' : `2026-12-${String(d - 30).padStart(2, '0')}`;
      seen[date] = lastLine(await w.morning(date));
    }
    expect(seen['2026-11-30']).toBe(
      "heads up: tomorrow's Restoration of Independence, a public holiday here, so lots of places close. stock up or book today",
    );
    expect(seen['2026-12-01']).toBe(
      "today's Restoration of Independence, a public holiday here, so check hours before you head out",
    );
    expect(seen['2026-12-07']).toBe(
      "heads up: tomorrow's Immaculate Conception, a public holiday here, so lots of places close. stock up or book today",
    );
    expect(seen['2026-12-08']).toBe(
      "today's Immaculate Conception, a public holiday here, so check hours before you head out",
    );
    for (const d of ['2026-12-02', '2026-12-03', '2026-12-05', '2026-12-09'])
      expect(seen[d]).not.toMatch(/holiday/u);
  });
});

describe('with the T-260 weather clause', () => {
  it('both when they fit; on the eve the holiday line wins, and no limit is ever broken', async () => {
    const w = build({ ...TC, holidays: STATIC, weather: 'mock' });
    const noHol = build({ ...TC, weather: 'mock' });
    for (const d of ['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']) {
      const m = await w.morning(d);
      const plain = await noHol.morning(d);
      expect(m.split('\n').length).toBeLessThanOrEqual(4);
      expect([...m].length).toBeLessThanOrEqual(279);
      if (d === '2026-12-24') {
        expect(lastLine(m)).toBe(EVE_XMAS);
        // the weather-only morning had its clause; with the holiday line it no longer fits
        expect(plain.split('\n')[0]).toMatch(/°F/u);
        expect(m.split('\n')[0]).not.toMatch(/°F/u);
      }
    }
  });

  it('a short source label: the weather clause and the holiday line together', async () => {
    const mock = createMockWeather({ clock: createSimulatedClock('2026-12-23T05:00:00+00:00') });
    const w = build({
      ...TC,
      holidays: STATIC,
      weather: { ...mock, sourceLabel: 'X' },
      ideas: false,
    });
    await w.morning('2026-12-23');
    await w.say(
      'h_dean',
      '@trav i paid $84 for dinner, split with everyone',
      '2026-12-24T01:00:00+00:00',
    );
    const m = await w.morning('2026-12-24');
    expect(m.split('\n')[0]).toMatch(/°F/u);
    expect(lastLine(m)).toBe(EVE_XMAS);
  });
});

describe('holidays off: byte-identical', () => {
  it('no config: every morning and every turn as before; on with no holiday that day: the same', async () => {
    const off = build({ ...PT });
    const on = build({ ...PT, holidays: STATIC });
    for (const d of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']) {
      const a = await off.morning(d);
      const b = await on.morning(d);
      if (d === '2026-12-02' || d === '2026-12-03') expect(b).toBe(a);
      else expect(b).not.toBe(a);
      // off: never a holiday word
      expect(a).not.toMatch(/holiday/u);
    }
    for (const t of [
      '@trav is tomorrow a public holiday?',
      '@trav is today a holiday here',
      '@trav i paid €84 for dinner, split with everyone',
      "@trav what's the weather tomorrow",
    ]) {
      const x = await off.say('h_dean', t, '2026-12-03T12:00:00+00:00');
      expect(x.turn.note).not.toMatch(/^holiday/u);
    }
  });

  it('a country the table lacks: nothing anywhere, identical to off', async () => {
    const off = build({ ...PT, city: 'Paris', countryCode: 'FR', timeZone: 'Europe/Paris' });
    const on = build({
      ...PT,
      city: 'Paris',
      countryCode: 'FR',
      timeZone: 'Europe/Paris',
      holidays: STATIC,
    });
    for (const d of ['2026-11-30', '2026-12-01', '2026-12-07', '2026-12-08'])
      expect(await on.morning(d)).toBe(await off.morning(d));
  });
});

describe('the ask: "is tomorrow a public holiday?"', () => {
  it('yes from the static table, by rule, no model call', async () => {
    const w = build({ ...TC, holidays: STATIC });
    const r = await w.say(
      'h_dean',
      '@trav is tomorrow a public holiday?',
      '2026-12-24T17:00:00+00:00',
    );
    expect(r.turn.note).toBe('holiday:yes');
    expect(r.texts).toEqual([
      "yes, tomorrow's Christmas Day, a public holiday here. lots of places close, so stock up or book today",
    ]);
    const t = await w.say('h_dad', '@trav is it a bank holiday today', '2026-12-26T17:00:00+00:00');
    expect(t.texts).toEqual([
      "yes, today's Boxing Day, a public holiday here. lots of places close, so check hours before you head out",
    ]);
    expect(w.spy.completions).toHaveLength(0);
  });

  it('no from the static table: never said (it lacks movable holidays); the normal turn', async () => {
    const w = build({ ...TC, holidays: STATIC });
    const off = build({ ...TC });
    const at = '2026-12-23T17:00:00+00:00';
    const a = await w.say('h_dean', '@trav is today a holiday?', at);
    const b = await off.say('h_dean', '@trav is today a holiday?', at);
    expect(a.turn.note).toBe(b.turn.note);
    expect(a.texts).toEqual(b.texts);
  });

  it('no from a complete live list, naming the source; never with a regional row that day (r2 #5)', async () => {
    const fetch: HolidaysFetch = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        body: new Response(
          readFileSync(
            new URL('../../../../fixtures/holidays/nager/tc-2026.json', import.meta.url),
            'utf8',
          ),
        ).body,
      });
    const live = { adapter: createNagerHolidays({ fetch }), fallback: true };
    const w = build({ ...TC, holidays: live });
    const r = await w.say('h_dean', '@trav is today a holiday here?', '2026-12-23T17:00:00+00:00');
    expect(r.texts).toEqual(["no, today's not a nationwide public holiday here\nvia Nager.Date"]);
    // Dec 24 has a regional row in the fixture: no "no", the normal turn
    const on = build({ ...TC, holidays: live });
    const off = build({ ...TC });
    const at = '2026-12-23T17:30:00+00:00';
    const a = await on.say('h_dean', '@trav is tomorrow a holiday here?', at);
    const b = await off.say('h_dean', '@trav is tomorrow a holiday here?', at);
    expect(a.turn.note).toBe(b.turn.note);
    expect(a.texts).toEqual(b.texts);
  });

  it('r2 #2: the day asked about is the calendar day in the trip zone, small hours included', async () => {
    const w = build({ ...TC, holidays: STATIC });
    // 01:30 on Dec 25 in Providenciales (UTC-5)
    const night = '2026-12-25T06:30:00+00:00';
    expect((await w.say('h_dean', '@trav is today a public holiday?', night)).texts).toEqual([
      "yes, today's Christmas Day, a public holiday here. lots of places close, so check hours before you head out",
    ]);
    expect((await w.say('h_dad', '@trav is tomorrow a public holiday?', night)).texts).toEqual([
      "yes, tomorrow's Boxing Day, a public holiday here. lots of places close, so stock up or book today",
    ]);
    // 23:30 on Dec 24
    const late = '2026-12-25T04:30:00+00:00';
    expect((await w.say('h_dean', '@trav is tomorrow a holiday?', late)).texts).toEqual([
      "yes, tomorrow's Christmas Day, a public holiday here. lots of places close, so stock up or book today",
    ]);
    const today24 = await w.say('h_dad', '@trav is today a holiday?', late);
    expect(today24.turn.note).not.toMatch(/^holiday/u); // Dec 24: the static table can't say no
  });

  it('anything else is the turn it would have been with holidays off', async () => {
    const lines = [
      '@trav is tomorrow a public holiday, and is the museum open?',
      '@trav is the museum open on the holiday?',
      '@trav what holidays are there this week?',
      '@trav is saturday a holiday?',
      '@trav is tomorrow a holiday in sintra?',
      '@trav is tomorrow a holiday for dad?',
      '@trav i paid $20 for the holiday cake, is tomorrow a holiday?',
      '@trav tell dad tomorrow is a holiday',
      'is tomorrow a public holiday?',
    ];
    const at = '2026-12-24T17:00:00+00:00';
    for (const l of lines) {
      const on = build({ ...TC, holidays: STATIC });
      const off = build({ ...TC });
      const a = await on.say('h_dean', l, at);
      const b = await off.say('h_dean', l, at);
      expect(a.turn.note, l).toBe(b.turn.note);
      expect(a.texts, l).toEqual(b.texts);
    }
  });

  it('outside the trip window: the normal turn', async () => {
    const w = build({ ...TC, holidays: STATIC });
    const r = await w.say(
      'h_dean',
      '@trav is tomorrow a public holiday?',
      '2026-12-31T17:00:00+00:00',
    );
    expect(r.turn.note).not.toMatch(/^holiday/u);
  });
});

describe('a failing live provider', () => {
  it('falls back to the static table; asks again only after an hour', async () => {
    let calls = 0;
    const down: HolidaysAdapter = {
      ...createNagerHolidays(),
      holidaysFor: () => {
        calls += 1;
        return Promise.resolve({
          ok: false,
          error: { code: 'provider_unavailable', message: 'down', retryable: true },
        });
      },
    };
    const w = build({ ...TC, holidays: { adapter: down, fallback: true } });
    await w.morning('2026-12-23');
    expect(lastLine(await w.morning('2026-12-24'))).toBe(EVE_XMAS);
    expect(calls).toBe(2); // one per morning (each more than an hour apart)
    expect(w.events).toEqual(['holidays.failed', 'holidays.failed']);
    // without the fallback: nothing said
    const bare = build({ ...TC, holidays: { adapter: down, fallback: false } });
    await bare.morning('2026-12-23');
    expect(await bare.morning('2026-12-24')).not.toMatch(/holiday/u);
  });
});

describe('r2 #4: said only once the morning actually went out', () => {
  it('a failed morning send leaves the note unsaid; the next sent morning that qualifies carries it', async () => {
    let failing = true;
    const w = build({ ...TC, holidays: STATIC }, (ch) => ({
      ...ch,
      sendGroup: (conv, msg, opts) =>
        failing && msg.text.includes('public holiday')
          ? Promise.resolve({
              ok: false,
              error: { code: 'provider_unavailable', message: 'down', retryable: true },
            })
          : ch.sendGroup(conv, msg, opts),
    }));
    await w.morning('2026-12-23');
    expect(await w.morning('2026-12-24')).toBe('');
    const saidKeys = () =>
      w.stores.group.runtime.list(HOLIDAY_SAID_NAMESPACE, { groupId: G }).map((e) => e.key);
    expect(saidKeys()).toEqual([]);
    failing = false;
    const m25 = await w.morning('2026-12-25');
    expect(lastLine(m25)).toBe(BOTH_XMAS);
    expect(saidKeys()).toEqual(['2026-12-25|day', '2026-12-26|eve']);
  });
});
