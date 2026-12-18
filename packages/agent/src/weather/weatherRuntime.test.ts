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
import type { ChannelAdapter, WeatherAdapter, WeatherFetch } from '@trav/adapters';
import {
  createMockWeather,
  createOpenMeteoWeather,
  createSimulatorChannel,
  parseMockWeatherTable,
} from '@trav/adapters';
import { readFileSync } from 'node:fs';
import { createSendPathSender, createTravRuntime } from '../compose.js';
import type { TurnSender } from '../loop.js';
import { morningClausesWithSource } from './say.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, ModelClient } from '../model/client.js';
import { MORNING_IDEAS_PROMPT_ID } from '../recaps/morningIdeas.js';
import { offlineModel, spyModel, tempStateDir } from '../runtime.testkit.js';

const G = 'grp_w';
const CONV = 'conv_w';
const at = (date: string, hhmm: string): IsoDateTime => `${date}T${hhmm}:00+00:00`;
// Lisbon is UTC+0 in December; 2026-12-13 is a sunday.
const DAY1 = '2026-12-13';
const DAY2 = '2026-12-14';
/** T-289: the stand-in's ideas, a fresh set per call (a morning never repeats yesterday's). */
const standInIdeas = (n: number) => ({
  ideas: [
    { when: 'morning', what: `the tile museum, room ${String(n)}` },
    { when: 'lunch', what: `the food hall, stall ${String(n)}` },
    { when: 'evening', what: `fado in Alfama, show ${String(n)}` },
  ],
});

interface Opts {
  readonly weather?: WeatherAdapter | 'mock';
  readonly city?: string;
  readonly countryCode?: string;
  readonly timeZone?: string;
  readonly minor?: boolean;
  readonly ideas?: boolean;
  readonly familyTab?: boolean;
  /** T-280: the send path holds back (audited, as a screen would) a group line matching this. */
  readonly holdBack?: RegExp;
  /** T-280: the channel delivers a group line matching this, then reports a timeout. */
  readonly timeoutAfterSend?: RegExp;
  /**
   * T-289: morning drains read as live and the ideas calls are answered by a
   * stand-in (never the network) and recorded here; everything else offline.
   */
  readonly liveIdeas?: CompletionRequest[];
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
  const timeoutAfter = o.timeoutAfterSend;
  const wire: ChannelAdapter =
    timeoutAfter === undefined
      ? channel
      : {
          ...channel,
          async sendGroup(conversationId, message, opts) {
            const res = await channel.sendGroup(conversationId, message, opts);
            if (!res.ok || !timeoutAfter.test(message.text)) return res;
            return {
              ok: false,
              error: {
                code: 'provider_unavailable',
                message: 'timeout (may have been sent)',
                retryable: false,
              },
            };
          },
        };
  const real = createSendPathSender(wire, stores, clock, { ids, voice: 'strict' });
  const hold = o.holdBack;
  const sendTurn: TurnSender | undefined =
    hold === undefined
      ? undefined
      : (outbounds, ctx) => {
          const held = outbounds.filter(
            (x) => !isReaction(x) && x.to.kind === 'group' && hold.test(x.text),
          );
          for (const x of held)
            stores.group.audit.append({
              groupId: ctx.group.groupId,
              tripId: ctx.trip?.tripId ?? null,
              type: 'content.suppressed',
              actor: { kind: 'trav', id: 'trav' },
              visibility: 'group',
              payload: { cause: 'family_pot_debt', messageDraftId: x.id },
            });
          const rest = outbounds.filter((x) => !held.includes(x));
          return real(rest, ctx).then((sent) => [
            ...held.map((x) => ({
              outbound: x,
              sent: null,
              suppressed: true,
              degraded: false,
              suppressions: [],
              violations: [],
            })),
            ...sent,
          ]);
        };
  const offline = offlineModel(clock);
  const ideasLog = o.liveIdeas;
  let liveNow = false;
  const base: ModelClient =
    ideasLog === undefined
      ? offline
      : {
          get mode() {
            return liveNow ? 'live' : 'offline';
          },
          complete(req) {
            if (req.systemPromptId !== MORNING_IDEAS_PROMPT_ID) return offline.complete(req);
            ideasLog.push(req);
            return Promise.resolve({
              text: '',
              json: standInIdeas(ideasLog.length),
              toolCalls: [],
              usage: { inputTokens: 0, outputTokens: 0 },
              source: 'script',
              scriptKey: 'stand-in',
            });
          },
          classify: (req) => offline.classify(req),
        };
  const spy = spyModel(base);
  const inner = o.weather === 'mock' ? createMockWeather({ clock }) : o.weather;
  const c = inner === undefined ? undefined : counted(inner);
  const events: string[] = [];
  const unanswered: string[] = [];
  const runtime = createTravRuntime({
    channel: wire,
    ...(sendTurn !== undefined ? { sendTurn } : {}),
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: ideasLog === undefined ? spy.client : base, // T-289: the spy would freeze `mode`
    voice: 'strict',
    transactions: false,
    ...(c !== undefined
      ? {
          weather: c.adapter,
          onWeatherEvent: (e) => {
            events.push(e.type);
            if (e.type === 'weather.unanswered') unanswered.push(e.reason ?? '');
          },
        }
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
    unanswered,
    calls: c?.calls ?? [],
    groupLines: () =>
      channel
        .groupTranscript()
        .filter((e) => e.direction === 'outbound')
        .map((e) => ('text' in e ? e.text : '')),
    async say(from: string, text: string) {
      const event = await channel.injectMessage({ from, text });
      const turn = await runtime.agent.handleInbound(event);
      return { turn, texts: texts(turn) };
    },
    async morning(when: IsoDateTime) {
      clock.set(when);
      liveNow = true;
      try {
        const turns = await runtime.drain({ groupId: G });
        return { turns, texts: turns.flatMap(texts) };
      } finally {
        liveNow = false;
      }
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
      '10% chance of rain in Lisbon today, should stay dry\nvia a made-up demo forecast',
    ]);
    expect((await w.say('h_dad', '@trav do we need jackets')).texts[0]).toMatch(
      /^Lisbon today: high 21°C, low 14°C, so /u,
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
      Promise.resolve({ ok: true, status: 200, body: new Response(hostile).body });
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

describe('T-280: a weather ask Trav cannot answer as it is goes to the normal turn, with a note', () => {
  // Cognac (FR) is a real town whose name the minors screen reads as a drink.
  const cognacDay = (date: string) => ({ date, highC: 11, lowC: 4, rainChancePct: 30 });
  const cognac = (): WeatherAdapter => ({
    info: { provider: 'test-weather', mode: 'mock' },
    sourceLabel: 'a made-up demo forecast',
    getDailyForecast: () =>
      Promise.resolve({ ok: true, value: { days: [cognacDay(DAY1), cognacDay(DAY2)] } }),
  });
  const COGNAC = { city: 'Cognac', countryCode: 'FR', timeZone: 'Europe/Paris' } as const;

  it('a reply the outbound screen would hold back is never dropped: the weather-off turn instead', async () => {
    const w = build({ ...COGNAC, minor: true, weather: cognac() });
    const off = build({ ...COGNAC, minor: true });
    const a = await w.say('h_dean', "@trav what's the weather tomorrow");
    const b = await off.say('h_dean', "@trav what's the weather tomorrow");
    expect(a.turn.note).not.toMatch(/^weather/u);
    expect(a.turn.note).toBe(b.turn.note);
    expect(a.texts).toEqual(b.texts);
    expect(a.texts.length).toBeGreaterThan(0);
    expect(a.texts.join('\n')).not.toMatch(/made-up demo forecast/u);
    expect(w.unanswered).toEqual(['screened']);
    // the same reply in an all-adult group passes the screen and is said
    const adults = build({ ...COGNAC, weather: cognac() });
    const c = await adults.say('h_dean', "@trav what's the weather tomorrow");
    expect(c.turn.note).toBe('weather:general');
    expect(c.texts).toEqual([
      'tomorrow in Cognac: high 11°C, low 4°C, 30% chance of rain\nvia a made-up demo forecast',
    ]);
    expect(adults.unanswered).toEqual([]);
  });

  it('an ask the forecast has no line for (the sea, inland) is the weather-off turn, logged', async () => {
    const w = build({ weather: 'mock' });
    const off = build();
    const a = await w.say('h_dean', '@trav is the sea calm tomorrow?');
    const b = await off.say('h_dean', '@trav is the sea calm tomorrow?');
    expect(a.turn.note).toBe(b.turn.note);
    expect(a.texts).toEqual(b.texts);
    expect(w.unanswered).toEqual(['no_template']);
    expect(w.events).toEqual(['weather.fetched', 'weather.unanswered']);
  });

  it('a reply the send path holds back: the normal turn runs, once, and it is logged', async () => {
    const DEMO = /made-up demo forecast/u;
    const w = build({ weather: 'mock', holdBack: DEMO });
    const off = build();
    const a = await w.say('h_dean', "@trav what's the weather tomorrow");
    const b = await off.say('h_dean', "@trav what's the weather tomorrow");
    expect(a.turn.note).toBe(b.turn.note);
    expect(a.texts).toEqual(b.texts);
    expect(w.groupLines()).toEqual(off.groupLines());
    expect(w.groupLines().join('\n')).not.toMatch(DEMO);
    expect(w.unanswered).toEqual(['held_back']);
    expect(w.spy.completions).toHaveLength(off.spy.completions.length);
  });

  it('a channel timeout after delivery: one weather line in the chat, no second turn, no model call', async () => {
    const w = build({ weather: 'mock', timeoutAfterSend: /made-up demo forecast/u });
    const a = await w.say('h_dean', "@trav what's the weather tomorrow");
    expect(a.turn.note).toBe('weather:general');
    expect(a.turn.outbound).toEqual([]);
    expect(w.groupLines()).toEqual([
      'tomorrow in Lisbon: high 16°C, low 12°C, 80% chance of rain, windy (up to 32 km/h)\nvia a made-up demo forecast',
    ]);
    expect(w.spy.completions).toHaveLength(0);
    expect(w.unanswered).toEqual([]);
  });

  it('"tonight" in the small hours is the weather-off turn, logged', async () => {
    const w = build({ weather: 'mock' }, at(DAY2, '02:00'));
    const off = build({}, at(DAY2, '02:00'));
    const a = await w.say('h_dean', '@trav how cold is it tonight?');
    const b = await off.say('h_dean', '@trav how cold is it tonight?');
    expect(a.turn.note).toBe(b.turn.note);
    expect(w.unanswered).toEqual(['no_template']);
  });
});

/** Every r2 review line (and r1's passing cases): with weather on, the turn weather off gives. */
const NOT_WEATHER = [
  "@trav do we need jackets, henry's out tonight",
  "@trav do we need jackets henry isn't coming",
  "@trav do we need jackets, we're out tonight",
  '@trav do we need umbrellas, also turn on roast mode',
  '@trav is it going to rain, im vegetarian btw',
  '@trav find us something to do if it rains tomorrow?',
  '@trav what should we do if it rains tomorrow?',
  "@trav pick a rooftop if it's sunny tonight?",
  '@trav is the tour on if it rains',
  '@trav is the match cancelled if it rains',
  '@trav will the storm delay our flight',
  '@trav is the flight delayed by the storm',
  '@trav should we eat outside tonight or is it going to rain',
  '@trav should we take a taxi or is it going to rain',
  '@trav is the sea calm enough for the kids tomorrow?',
  '@trav sea calm enough for lily tomorrow?',
  '@trav is the sea calm enough to go in tomorrow?',
  '@trav will the sea be flat for the kids tomorrow',
  '@trav calm sea tomorrow for the kids?',
  '@trav big waves tomorrow, can we surf?',
  '@trav is it too windy for the catamaran tomorrow?',
  '@trav is it raining in the algarve',
  "@trav what's the weather like in the gothic quarter",
  '@trav weather for sintra tomorrow?',
  '@trav is it going to rain on the douro tomorrow',
  '@trav is it raining back home',
  "@trav what's the weather like for the porto trip",
  '@trav is it going to rain when we land',
  "@trav what's the weather for our flight home",
  "@trav what's the weather for the wedding",
  "@trav will it rain on henry's birthday",
  "@trav what's the forecast for mom's arrival",
  '@trav will it rain next saturday',
  "@trav what's the weather the next few days",
  '@trav will it rain saturday or sunday',
  '@trav is the water warm at the hotel pool',
  '@trav is it safe to swim tomorrow',
  '@trav can we take the boat out',
  '@trav will the ferry run in this wind',
  '@trav is the sea ok for the kids',
  '@trav i paid €20 for umbrellas, is it going to rain?',
  "@trav what's the weather in sintra tomorrow?",
];

describe('r2: lines that ask for more than the weather get the weather-off turn', () => {
  it('each line: same texts and note as with weather off, and nothing fetched', async () => {
    const off = build();
    const on = build({ weather: 'mock' });
    for (const line of NOT_WEATHER) {
      const x = await off.say('h_dean', line);
      const y = await on.say('h_dean', line);
      expect({ line, texts: y.texts, note: y.turn.note }).toEqual({
        line,
        texts: x.texts,
        note: x.turn.note,
      });
    }
    expect(on.calls).toEqual([]);
  }, 60_000);
});

describe('r2 #4: only around the trip dates', () => {
  const ask = "@trav what's the weather tomorrow";
  const note = async (now: IsoDateTime): Promise<string | undefined> =>
    (await build({ weather: 'mock' }, now).say('h_dean', ask)).turn.note;
  it('start − 7 and end + 1: the normal turn; start − 2, mid-trip and the end day: weather', async () => {
    expect(await note(at('2026-12-06', '12:00'))).not.toMatch(/^weather/u);
    expect(await note(at('2026-12-11', '12:00'))).toBe('weather:general');
    expect(await note(at('2026-12-15', '12:00'))).toBe('weather:general');
    expect(await note(at('2026-12-17', '12:00'))).toBe('weather:general');
    expect(await note(at('2026-12-18', '12:00'))).not.toMatch(/^weather/u);
  });

  it('r2 #5: "tonight" at 01:00 is the normal turn', async () => {
    const w = build({ weather: 'mock' }, at(DAY2, '01:00'));
    expect((await w.say('h_dean', "@trav what's the weather tonight")).turn.note).not.toMatch(
      /^weather/u,
    );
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
    // r2 #7: rainy (90%): no ☀️; the made-up forecast says so
    expect(lines[0]).toBe(
      'morning, day 1 in Lisbon · high 14°C, 90% chance of rain (via a made-up demo forecast). ideas for today:',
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
    expect(after[0]).toBe(
      `${before[0]!} · high 14°C, 90% chance of rain (via a made-up demo forecast)`,
    );
    expect(after.length).toBe(before.length);
    expect(w.calls.length).toBe(2); // one per day
  });

  it('T-280: made-up weather that cannot be labelled never steers the ideas', async () => {
    const table = parseMockWeatherTable({
      cities: {
        lisbon: {
          daily: {
            time: ['2026-01-01'],
            temperature_2m_max: [14.2],
            precipitation_probability_max: [90],
          },
        },
      },
    });
    const rainy = createMockWeather({ clock: createSimulatedClock(at(DAY1, '08:00')), table });
    // the same made-up days under a label too long for any clause to fit the header
    const long =
      `a made-up demo forecast ${'far too long to fit any morning message, '.repeat(16)}`.trim();
    const unfit = build({ weather: { ...rainy, sourceLabel: long } }, at(DAY1, '08:00'));
    const off = build({}, at(DAY1, '08:00'));
    const on = (await unfit.morning(at(DAY1, '10:00'))).texts;
    const plain = (await off.morning(at(DAY1, '10:00'))).texts;
    expect(on.join('\n')).not.toMatch(/demo forecast|chance of rain/u);
    // the ideas are the weather-off ideas: nothing leans indoors on unlabelled made-up rain
    expect(on).toEqual(plain);
    // with the real fixture label it fits: labelled, and the ideas lean indoors
    const fits = build({ weather: rainy }, at(DAY1, '08:00'));
    const shown = (await fits.morning(at(DAY1, '10:00'))).texts[0]!;
    expect(shown).toMatch(/\(via a made-up demo forecast\)/u);
    expect(shown).not.toEqual(plain[0]);
    // a recap morning too: the recap with weather-off ideas, never unlabelled rain ideas
    for (const b of [unfit, off]) {
      b.clock.set(at(DAY1, '21:00'));
      await b.say('h_dean', '@trav i paid €84 for dinner, split with everyone');
    }
    const recapOn = (await unfit.morning(at(DAY2, '10:00'))).texts;
    const recapOff = (await off.morning(at(DAY2, '10:00'))).texts;
    expect(recapOn).toEqual(recapOff);
  });

  it('weather off: the morning is exactly as before', async () => {
    const off = build();
    const t = await off.morning(at(DAY1, '10:00'));
    expect(t.texts[0]!.split('\n')[0]).toBe('morning, day 1 in Lisbon ☀️ ideas for today:');
  });

  it('a beach trip adds UV; family-safe and minors rules hold; the sea is a hint, not a safety call', async () => {
    const w = build(
      {
        // T-280: the fixture keeps its own demo label (never a live provider's name)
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
    // the UV part gives way so the labelled clause fits the ideas-only header
    expect(m.texts[0]!.split('\n')[0]).toBe(
      'morning, day 1 in Providenciales ☀️ high 85°F, 20% chance of rain (via a made-up demo forecast). ideas for today:',
    );
    expect([...m.texts[0]!].length).toBeLessThanOrEqual(279);
    expect(m.texts.join('\n')).not.toMatch(
      /\b(?:bar|bars|club|clubs|drinks?|cocktails?|beer|wine|nightlife)\b/iu,
    );
    const sea = await w.say('h_dean', '@trav is the sea calm tomorrow?');
    expect(sea.texts).toEqual([
      'sea at Providenciales looks choppy tomorrow per the forecast, waves up to 5 ft, water around 79°F\nvia a made-up demo forecast. a forecast, not a safety call',
    ]);
    expect((await w.say('h_dean', '@trav is it safe to snorkel tomorrow?')).turn.note).not.toMatch(
      /^weather/u,
    );
    // the full clause with UV, where it fits (a recap morning has room)
    expect(
      morningClausesWithSource(
        { date: DAY1, highC: 29.4, rainChancePct: 20, uvIndexMax: 10 },
        { city: 'Providenciales', countryCode: 'TC' },
        'a made-up demo forecast',
      ),
    ).toEqual([
      'high 85°F, 20% chance of rain, UV 10 (via a made-up demo forecast)',
      'high 85°F, 20% chance of rain (via a made-up demo forecast)',
    ]);
    // a member under 18 asking gets the same weather line
    expect((await w.say('h_lily', '@trav is it going to rain?')).turn.note).toBe('weather:rain');
  });
});

describe('T-289: whether made-up weather steers the ideas is decided before they are made', () => {
  const table = parseMockWeatherTable({
    cities: {
      lisbon: {
        daily: {
          time: ['2026-01-01'],
          temperature_2m_max: [14.2],
          precipitation_probability_max: [90],
        },
      },
    },
  });
  const steered = (r: CompletionRequest) =>
    JSON.stringify(r.messages).includes('weather today (forecast)');

  it('a label that can never fit: one ideas call, made without the weather (no second call)', async () => {
    const rainy = createMockWeather({ clock: createSimulatedClock(at(DAY1, '08:00')), table });
    const long =
      `a made-up demo forecast ${'far too long to fit any morning message, '.repeat(16)}`.trim();
    const calls: CompletionRequest[] = [];
    const w = build(
      { weather: { ...rainy, sourceLabel: long }, liveIdeas: calls },
      at(DAY1, '08:00'),
    );
    const first = await w.morning(at(DAY1, '10:00'));
    expect(first.texts[0]).toMatch(/tile museum/u);
    expect(first.texts.join('\n')).not.toMatch(/demo forecast|chance of rain/u);
    expect(calls).toHaveLength(1);
    expect(steered(calls[0]!)).toBe(false);
    // a recap morning: the same, one call, no weather in it
    w.clock.set(at(DAY1, '21:00'));
    await w.say('h_dean', '@trav i paid €84 for dinner, split with everyone');
    const second = await w.morning(at(DAY2, '10:00'));
    expect(second.texts[0]).toMatch(/tile museum/u);
    expect(calls).toHaveLength(2);
    expect(steered(calls[1]!)).toBe(false);
  });

  it('a label that fits: one ideas call, made with the weather, and the clause is in the message', async () => {
    const rainy = createMockWeather({ clock: createSimulatedClock(at(DAY1, '08:00')), table });
    const calls: CompletionRequest[] = [];
    const w = build({ weather: rainy, liveIdeas: calls }, at(DAY1, '08:00'));
    const first = await w.morning(at(DAY1, '10:00'));
    expect(first.texts[0]).toMatch(/\(via a made-up demo forecast\)/u);
    expect(first.texts[0]).toMatch(/tile museum/u);
    expect(calls).toHaveLength(1);
    expect(steered(calls[0]!)).toBe(true);
  });

  it('steered ideas that crowd the label out give way one at a time; still one call', async () => {
    const rainy = createMockWeather({ clock: createSimulatedClock(at(DAY1, '08:00')), table });
    // a label long enough that three ideas push the clause out, short enough for two
    const label = `a made-up demo forecast ${'y'.repeat(90)}`;
    const calls: CompletionRequest[] = [];
    const w = build(
      { weather: { ...rainy, sourceLabel: label }, liveIdeas: calls },
      at(DAY1, '08:00'),
    );
    const text = (await w.morning(at(DAY1, '10:00'))).texts[0]!;
    expect(text).toContain(`(via ${label})`);
    expect(text).toMatch(/tile museum/u);
    expect(text).toMatch(/food hall/u);
    expect(text).not.toMatch(/fado/u);
    expect([...text].length).toBeLessThanOrEqual(279);
    expect(calls).toHaveLength(1);
    expect(steered(calls[0]!)).toBe(true);
  });
});
