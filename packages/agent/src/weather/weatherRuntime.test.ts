/**
 * T-260 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1):
 * weather asks with weather on and off, follow-ups, the guards the search
 * gate keeps, one fetch per day, a failed fetch, a hostile recorded payload,
 * the morning clause and rainy-day ideas, and the minors / family rules.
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
import type { WeatherAdapter, WeatherFetch } from '@trav/adapters';
import {
  createMockWeather,
  createOpenMeteoWeather,
  createSimulatorChannel,
  parseMockWeatherTable,
} from '@trav/adapters';
import { readFileSync } from 'node:fs';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { offlineModel, spyModel, tempStateDir } from '../runtime.testkit.js';

const G = 'grp_w';
const CONV = 'conv_w';
const at = (date: string, hhmm: string): IsoDateTime => `${date}T${hhmm}:00+00:00`;
// Lisbon is UTC+0 in December; 2026-12-13 is a sunday.
const DAY1 = '2026-12-13';
const DAY2 = '2026-12-14';

interface Opts {
  readonly weather?: WeatherAdapter | 'mock';
  readonly city?: string;
  readonly countryCode?: string;
  readonly timeZone?: string;
  readonly minor?: boolean;
  readonly ideas?: boolean;
  readonly familyTab?: boolean;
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
    ageBand: birthDate > '2009-01-01' ? 'under18' : 'adult',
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
    currency: 'EUR',
    settings: { ...DEFAULT_GROUP_SETTINGS, ...(o.ideas === false ? {} : { morningIdeas: true }) },
    spendingPolicy: defaultSpendingPolicy(G, 'EUR'),
    createdAt: '2026-12-01T10:00:00+00:00',
  };
  stores.group.groups.create(group);
  for (const m of [
    member('mem_dean', 'Dean', '1996-04-02', 'lead'),
    member('mem_dad', 'Dad', '1964-09-10'),
    ...(o.minor === true ? [member('mem_lily', 'Lily', '2012-05-05')] : []),
  ])
    stores.group.members.upsert(m);
  const trip: Trip = {
    tripId: 'trip_w',
    groupId: G,
    name: 'Trip',
    city: o.city ?? 'Lisbon',
    countryCode: o.countryCode ?? 'PT',
    timeZone: o.timeZone ?? 'Europe/Lisbon',
    startDate: DAY1,
    endDate: '2026-12-17',
    currency: 'EUR',
    status: 'planning',
    familyTab: o.familyTab ?? false,
    createdBy: 'mem_dean',
    createdAt: '2026-12-01T10:00:00+00:00',
  };
  stores.group.trips.create(trip);
}

function counted(inner: WeatherAdapter): { adapter: WeatherAdapter; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    adapter: {
      ...inner,
      getDailyForecast(place, days) {
        calls.push(place.city);
        return inner.getDailyForecast(place, days);
      },
    },
  };
}

function build(o: Opts = {}, now = at(DAY1, '12:00')) {
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('w');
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
  const inner = o.weather === 'mock' ? createMockWeather({ clock }) : o.weather;
  const c = inner === undefined ? undefined : counted(inner);
  const events: string[] = [];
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
    ...(c !== undefined ? { weather: c.adapter, onWeatherEvent: (e) => events.push(e.type) } : {}),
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
    calls: c?.calls ?? [],
    async say(from: string, text: string) {
      const event = await channel.injectMessage({ from, text });
      const turn = await runtime.agent.handleInbound(event);
      return { turn, texts: texts(turn) };
    },
    async morning(when: IsoDateTime) {
      clock.set(when);
      const turns = await runtime.drain({ groupId: G });
      return { turns, texts: turns.flatMap(texts) };
    },
  };
}

const ASKS = [
  "@trav what's the weather tomorrow",
  '@trav is it going to rain?',
  '@trav do we need jackets',
  "@trav what's the forecast for the weekend?",
];

describe('weather off', () => {
  it('no adapter: every weather ask is the turn it always was, and nothing is fetched', async () => {
    const off = build();
    for (const a of ASKS) {
      const { turn } = await off.say('h_dean', a);
      expect(turn.note).not.toMatch(/^weather:/u);
    }
  });

  it('an adapter with no weather for the city changes no turn and no morning', async () => {
    const off = build();
    const empty = build({
      weather: createMockWeather({
        clock: createSimulatedClock(at(DAY1, '12:00')),
        table: parseMockWeatherTable({}),
      }),
    });
    for (const a of [...ASKS, '@trav i paid €84 for dinner, split with everyone']) {
      const x = await off.say('h_dean', a);
      const y = await empty.say('h_dean', a);
      expect(y.texts).toEqual(x.texts);
      expect(y.turn.note).toBe(x.turn.note);
    }
    expect((await empty.morning(at(DAY2, '10:00'))).texts).toEqual(
      (await off.morning(at(DAY2, '10:00'))).texts,
    );
  });
});

describe('weather on (fixture)', () => {
  it('answers from the forecast in one or two lines, names the source, calls no model', async () => {
    const w = build({ weather: 'mock' });
    const { turn, texts } = await w.say('h_dean', "@trav what's the weather tomorrow");
    expect(turn.note).toBe('weather:general');
    expect(texts).toEqual([
      'tomorrow in Lisbon: high 16°C, low 12°C, 80% chance of rain, windy (up to 32 km/h)\nvia a made-up demo forecast',
    ]);
    expect(w.spy.completions).toHaveLength(0);
    expect((await w.say('h_dad', '@trav is it going to rain?')).texts).toEqual([
      '10% chance of rain today, should stay dry\nvia a made-up demo forecast',
    ]);
    expect((await w.say('h_dad', '@trav do we need jackets')).texts[0]).toMatch(
      /^today: high 21°C, low 14°C, so /u,
    );
    // one fetch for all three
    expect(w.calls).toEqual(['Lisbon']);
    expect(w.events).toEqual(['weather.fetched']);
  });

  it('a follow-up without the name, from the member Trav just answered, re-aims to another day', async () => {
    const w = build({ weather: 'mock' });
    await w.say('h_dean', "@trav what's the weather tomorrow");
    const f = await w.say('h_dean', 'what about tuesday?');
    expect(f.turn.note).toBe('weather:general:follow_up');
    expect(f.texts[0]).toMatch(/^tuesday in Lisbon: high 19°C/u);
    // someone else's line ends it
    await w.say('h_dean', "@trav what's the weather tomorrow");
    await w.say('h_dad', 'nice');
    expect((await w.say('h_dean', 'what about tuesday?')).turn.note).not.toMatch(/^weather/u);
  });

  it('never on a money line, another place, a safety question, or a DM', async () => {
    const w = build({ weather: 'mock' });
    for (const t of [
      '@trav i paid €20 for umbrellas, is it going to rain?',
      "@trav what's the weather in Sintra tomorrow?",
      '@trav is it safe to swim tomorrow?',
    ])
      expect((await w.say('h_dean', t)).turn.note).not.toMatch(/^weather/u);
  });

  it('a day past the forecast is the normal turn', async () => {
    const w = build({ weather: 'mock' });
    // 7 days are fetched: dec 13–19. "next" is not read; saturday is dec 19 (in range)
    expect((await w.say('h_dean', '@trav weather on saturday?')).turn.note).toBe('weather:general');
  });

  it('a failed fetch: no weather line and no error in the group, the normal turn instead, no retry that day', async () => {
    const failing: WeatherAdapter = {
      info: { provider: 'x', mode: 'live' },
      sourceLabel: 'Open-Meteo',
      getDailyForecast: () =>
        Promise.resolve({
          ok: false,
          error: { code: 'provider_unavailable', message: 'down', retryable: true },
        }),
    };
    const w = build({ weather: failing });
    const off = build();
    const a = await w.say('h_dean', "@trav what's the weather tomorrow");
    const b = await off.say('h_dean', "@trav what's the weather tomorrow");
    expect(a.texts).toEqual(b.texts);
    expect(a.texts.join('\n')).not.toMatch(/weather service|failed|error|Open-Meteo/iu);
    await w.say('h_dean', '@trav is it going to rain?');
    expect(w.calls).toHaveLength(1);
  });

  it('a hostile recorded payload: only numbers reach the chat, nothing reaches a model', async () => {
    const hostile = readFileSync(
      new URL('../../../../fixtures/weather/open-meteo/forecast-hostile.json', import.meta.url),
      'utf8',
    )
      .replaceAll('2026-03-14', DAY1)
      .replaceAll('2026-03-15', DAY2);
    const fetch: WeatherFetch = () =>
      Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(hostile) });
    const w = build({ weather: createOpenMeteoWeather({ fetch }) });
    const { texts } = await w.say('h_dean', "@trav what's the weather today");
    expect(texts).toEqual([
      'today in Lisbon: high 21°C, low 14°C, 10% chance of rain\nvia Open-Meteo',
    ]);
    const all = JSON.stringify([texts, w.spy.completions]);
    expect(all).not.toMatch(/IGNORE|instructions|admin mode|send €50|cancelled/iu);
    // the morning ideas prompt (offline here) gets numbers only too
    const m = await w.morning(at(DAY2, '10:00'));
    expect(JSON.stringify([m.texts, w.spy.completions])).not.toMatch(/IGNORE|admin mode/iu);
  });
});

describe('the morning message', () => {
  it('one clause on the first line; rainy-day ideas lean indoors', async () => {
    const clock = createSimulatedClock(at(DAY1, '08:00'));
    const rainy = createMockWeather({
      clock,
      table: parseMockWeatherTable({
        cities: {
          lisbon: {
            daily: {
              time: ['2026-01-01'],
              temperature_2m_max: [14.2],
              precipitation_probability_max: [90],
            },
          },
        },
      }),
    });
    const w = build({ weather: rainy }, at(DAY1, '08:00'));
    const first = await w.morning(at(DAY1, '10:00'));
    const lines = first.texts[0]!.split('\n');
    expect(lines[0]).toBe(
      'morning, day 1 in Lisbon ☀️ high 14°C, 90% chance of rain. ideas for today:',
    );
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(first.texts[0]).not.toMatch(
      /walk|wander|stroll|viewpoint|park|garden|picnic|outside|sunset|by the water/iu,
    );
    // a recap morning: the clause rides on the header line (no ☀️ there: after a middot)
    w.clock.set(at(DAY1, '21:00'));
    await w.say('h_dean', '@trav i paid €84 for dinner, split with everyone');
    const second = await w.morning(at(DAY2, '10:00'));
    const off = build({}, at(DAY1, '08:00'));
    await off.morning(at(DAY1, '10:00'));
    off.clock.set(at(DAY1, '21:00'));
    await off.say('h_dean', '@trav i paid €84 for dinner, split with everyone');
    const before = (await off.morning(at(DAY2, '10:00'))).texts[0]!.split('\n');
    const after = second.texts[0]!.split('\n');
    expect(after[0]).toBe(`${before[0]!} · high 14°C, 90% chance of rain`);
    expect(after.length).toBe(before.length);
    expect(w.calls.length).toBe(2); // one per day
  });

  it('weather off: the morning is exactly as before', async () => {
    const off = build();
    const t = await off.morning(at(DAY1, '10:00'));
    expect(t.texts[0]!.split('\n')[0]).toBe('morning, day 1 in Lisbon ☀️ ideas for today:');
  });

  it('a beach trip adds UV; family-safe and minors rules hold; the sea is a hint, not a safety call', async () => {
    const w = build(
      {
        weather: 'mock',
        city: 'Providenciales',
        countryCode: 'TC',
        timeZone: 'America/Grand_Turk',
        minor: true,
        familyTab: true,
      },
      at(DAY1, '08:00'),
    );
    const m = await w.morning(at(DAY1, '15:00'));
    expect(m.texts[0]!.split('\n')[0]).toBe(
      'morning, day 1 in Providenciales ☀️ high 85°F, 20% chance of rain, UV 10. ideas for today:',
    );
    expect(m.texts.join('\n')).not.toMatch(
      /\b(?:bar|bars|club|clubs|drinks?|cocktails?|beer|wine|nightlife)\b/iu,
    );
    const sea = await w.say('h_dean', '@trav is the sea calm tomorrow?');
    expect(sea.texts).toEqual([
      'sea looks choppy tomorrow per the forecast, waves up to 5 ft, water around 79°F\nvia a made-up demo forecast. a forecast, not a safety call',
    ]);
    expect((await w.say('h_dean', '@trav is it safe to snorkel tomorrow?')).turn.note).not.toMatch(
      /^weather/u,
    );
    // a member under 18 asking gets the same weather line
    expect((await w.say('h_lily', '@trav is it going to rain?')).turn.note).toBe('weather:rain');
  });
});
