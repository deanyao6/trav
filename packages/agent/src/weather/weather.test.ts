import { describe, expect, it } from 'vitest';
import type { OutboundMessage, Stores, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import type { DayWeather, WeatherAdapter } from '@trav/adapters';
import { createMockWeather, parseMockWeatherTable } from '@trav/adapters';
import { ideasPrompt, offlineIdeas } from '../recaps/morningIdeas.js';
import type { MorningIdeasInput } from '../recaps/morningIdeas.js';
import {
  datesFor,
  ideasWeatherLines,
  isBeachTrip,
  morningWeatherClause,
  morningClauseWithSource,
  inSmallHours,
  tripDayOf,
  weatherWindowOpen,
  FAILED_RETRY_MS,
  SEA_HINT_RULE,
  weatherAskFor,
  weatherAskOf,
  weatherReply,
  weatherRetargetOf,
  withWeatherClause,
  createWeatherSource,
  WEATHER_DAY_NAMESPACE,
} from './index.js';
import type { WeatherAsk } from './index.js';

const NAMES = ['Dean', 'Dad', 'Henry'];

describe('weatherAskOf', () => {
  const yes: [string, WeatherAsk['focus'], string][] = [
    ["@trav what's the weather tomorrow", 'general', 'tomorrow'],
    ['@trav whats the weather like today?', 'general', 'today'],
    ['trav, is it going to rain?', 'rain', 'today'],
    ['@trav will it rain on saturday?', 'rain', 'saturday'],
    ['@trav do we need jackets', 'temperature', 'today'],
    ['@trav do we need jackets tonight?', 'temperature', 'tonight'],
    ['@trav should we bring umbrellas tomorrow?', 'rain', 'tomorrow'],
    ['@trav how cold is it tonight?', 'temperature', 'tonight'],
    ['@trav is it going to be windy tomorrow?', 'wind', 'tomorrow'],
    ["@trav what's the uv like today?", 'sun', 'today'],
    ["@trav what's the forecast for the weekend?", 'general', 'weekend'],
    ['@trav weather in Lisbon tomorrow?', 'general', 'tomorrow'],
    ['@trav weather tomorrow in lisbon', 'general', 'tomorrow'],
    ["@trav when's sunset tonight?", 'sunset', 'tonight'],
    ['@trav is the sea calm tomorrow?', 'sea', 'tomorrow'],
    ["@trav what's the sea temperature?", 'sea', 'today'],
    ['@trav is it raining in lisbon', 'rain', 'today'],
    ['@trav will it be cold tomorrow night?', 'temperature', 'tomorrow night'],
  ];
  for (const [text, focus, day] of yes)
    it(`reads "${text}"`, () => {
      const a = weatherAskOf(text, 'Lisbon', NAMES);
      expect(a?.focus).toBe(focus);
      const label =
        a?.day.kind === 'weekend' ? 'weekend' : a?.day.kind === undefined ? undefined : a.day.label;
      expect(label).toBe(day);
    });

  /** r1 passing cases and every r2 review line: never a weather ask. */
  const no = [
    // r1
    '@trav i paid €20 for umbrellas, is it going to rain?',
    '@trav is it going to rain at 3pm?',
    '@trav what was the weather like yesterday?',
    "@trav what's the weather in Sintra tomorrow?",
    '@trav is it raining there?',
    '@trav tell henry to bring a jacket',
    '@trav book us a table inside in case it rains',
    '@trav is it going to rain? move dinner inside',
    '@trav is it safe to snorkel tomorrow?',
    '@trav is it safe to swim tomorrow',
    '@trav is the sea ok to swim in?',
    '@trav is the sea ok for the kids',
    '@trav can we take the boat out tomorrow, is the sea calm?',
    '@trav can we take the boat out',
    '@trav will the ferry run in this wind',
    '@trav what are we doing tomorrow?',
    '@trav the hot chocolate place, is it open?',
    "@trav what's the weather next week?",
    'it is going to rain',
    '@trav jackets',
    // r2 #1: a second ask, an act, a condition, an event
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
    // r2 #2: go / no-go on the water, people, activities
    '@trav is the sea calm enough for the kids tomorrow?',
    '@trav sea calm enough for lily tomorrow?',
    '@trav is the sea calm enough to go in tomorrow?',
    '@trav will the sea be flat for the kids tomorrow',
    '@trav calm sea tomorrow for the kids?',
    '@trav big waves tomorrow, can we surf?',
    '@trav is it too windy for the catamaran tomorrow?',
    "@trav how's the surf tomorrow?",
    '@trav is it windy enough to kite tomorrow?',
    '@trav is the sea calm for the excursion tomorrow?',
    // r2 #3: other places
    '@trav is it raining in the algarve',
    "@trav what's the weather like in the gothic quarter",
    '@trav weather for sintra tomorrow?',
    '@trav is it going to rain on the douro tomorrow',
    '@trav is it raining back home',
    "@trav what's the weather like for the porto trip",
    '@trav is it going to be windy at the beach tomorrow?',
    // r2 #5: no day we can name
    '@trav is it going to rain when we land',
    "@trav what's the weather for our flight home",
    "@trav what's the weather for the wedding",
    "@trav will it rain on henry's birthday",
    "@trav what's the forecast for mom's arrival",
    '@trav will it rain next saturday',
    "@trav what's the weather the next few days",
    '@trav will it rain saturday or sunday',
    // r2 #6
    '@trav is the water warm at the hotel pool',
    '@trav is the hot tub warm',
    "@trav how's the water temperature?",
  ];
  for (const text of no)
    it(`leaves "${text}" alone`, () => {
      expect(weatherAskOf(text, 'Lisbon', [...NAMES, 'Lily'])).toBeUndefined();
      expect(
        weatherAskFor(text, { city: 'Lisbon', memberNames: [...NAMES, 'Lily'] }),
      ).toBeUndefined();
    });

  it('a member name in an otherwise weather-shaped line is never a weather ask', () => {
    expect(weatherAskOf('@trav weather tomorrow henry', 'Lisbon', NAMES)).toBeUndefined();
  });
});

describe('weatherAskFor (through the search gate)', () => {
  it('a weather question passes the gate; a gear ask passes on its own rules', () => {
    expect(
      weatherAskFor("@trav what's the weather tomorrow", { city: 'Lisbon', memberNames: NAMES })
        ?.gateKind,
    ).toBe('current_info');
    const jackets = weatherAskFor('@trav do we need jackets', {
      city: 'Lisbon',
      memberNames: NAMES,
    });
    expect(jackets?.ask.gear).toBe(true);
  });

  it('a follow-up re-aims only to a day, and only after a weather ask', () => {
    const prev = "@trav what's the weather tomorrow";
    const f = weatherAskFor('what about saturday?', {
      city: 'Lisbon',
      memberNames: NAMES,
      previousAsk: prev,
    });
    expect(f?.followUp).toBe(true);
    expect(f?.ask.day).toEqual({ kind: 'weekday', weekday: 6, label: 'saturday' });
    for (const t of ['what about belém?', 'and for dinner?', 'what about henry?'])
      expect(
        weatherAskFor(t, { city: 'Lisbon', memberNames: NAMES, previousAsk: prev }),
      ).toBeUndefined();
    expect(
      weatherAskFor('what about saturday?', {
        city: 'Lisbon',
        memberNames: NAMES,
        previousAsk: '@trav best natas in belém?',
      }),
    ).toBeUndefined();
    expect(
      weatherRetargetOf('and tomorrow?', weatherAskOf('@trav is it going to rain?'))?.focus,
    ).toBe('rain');
  });
});

const D = (date: string, v: Partial<DayWeather> = {}): DayWeather => ({ date, ...v });
const LIS = { city: 'Lisbon', countryCode: 'PT', sourceLabel: 'Open-Meteo' };
// 2026-12-13 is a sunday
const TODAY = '2026-12-13';
const WEEK = [
  D('2026-12-13', {
    highC: 15.4,
    lowC: 9.2,
    rainChancePct: 10,
    windMaxKmh: 12,
    uvIndexMax: 2.1,
    sunrise: '07:43',
    sunset: '17:13',
  }),
  D('2026-12-14', {
    highC: 13.1,
    lowC: 8.0,
    rainChancePct: 80,
    precipitationMm: 6.4,
    windMaxKmh: 33,
  }),
  D('2026-12-15', { highC: 16 }),
  D('2026-12-19', { highC: 17, rainChancePct: 20 }),
  D('2026-12-20', { highC: 18, rainChancePct: 65 }),
];
const ask = (t: string): WeatherAsk => weatherAskOf(t, 'Lisbon')!;

describe('weatherReply', () => {
  it('one weather line naming the city and one naming the source, lowercase, no emoji', () => {
    expect(weatherReply(ask("@trav what's the weather tomorrow"), WEEK, TODAY, LIS)).toBe(
      'tomorrow in Lisbon: high 13°C, low 8°C, 80% chance of rain, windy (up to 33 km/h)\nvia Open-Meteo',
    );
    expect(weatherReply(ask('@trav is it going to rain?'), WEEK, TODAY, LIS)).toBe(
      '10% chance of rain in Lisbon today, should stay dry\nvia Open-Meteo',
    );
    expect(weatherReply(ask('@trav will it rain tomorrow?'), WEEK, TODAY, LIS)).toBe(
      '80% chance of rain in Lisbon tomorrow (about 6mm), bring an umbrella\nvia Open-Meteo',
    );
    expect(weatherReply(ask('@trav do we need jackets'), WEEK, TODAY, LIS)).toBe(
      'Lisbon today: high 15°C, low 9°C, so bring a jacket\nvia Open-Meteo',
    );
    expect(weatherReply(ask("@trav when's sunset?"), WEEK, TODAY, LIS)).toBe(
      'today in Lisbon: sunrise 7:43am, sunset 5:13pm\nvia Open-Meteo',
    );
    // from friday dec 18
    expect(
      weatherReply(ask("@trav what's the forecast for the weekend?"), WEEK, '2026-12-18', LIS),
    ).toBe(
      'Lisbon this weekend: sat high 17°C, 20% chance of rain · sun high 18°C, 65% chance of rain\nvia Open-Meteo',
    );
    // r2 #2: wind lines carry the caveat too
    expect(weatherReply(ask('@trav is it going to be windy tomorrow?'), WEEK, TODAY, LIS)).toBe(
      'wind up to 33 km/h in Lisbon tomorrow, breezy\nvia Open-Meteo. a forecast, not a safety call',
    );
    expect(weatherReply(ask("@trav what's the uv like today?"), WEEK, TODAY, LIS)).toBe(
      'UV up to 2 in Lisbon today, low\nvia Open-Meteo',
    );
  });

  it('r2 #3: every focus names the city', () => {
    for (const q of [
      "@trav what's the weather tomorrow",
      '@trav is it going to rain?',
      '@trav do we need jackets',
      '@trav is it going to be windy tomorrow?',
      "@trav what's the uv like today?",
      "@trav when's sunset?",
      "@trav what's the forecast for the weekend?",
    ])
      expect(weatherReply(ask(q), WEEK, '2026-12-13', LIS)?.split('\n')[0]).toContain('Lisbon');
  });

  it('r2 #5: tonight is the evening, never the daytime high', () => {
    expect(weatherReply(ask("@trav what's the weather tonight"), WEEK, TODAY, LIS)).toBe(
      'tonight in Lisbon: down to 9°C, 10% chance of rain that day\nvia Open-Meteo',
    );
    expect(weatherReply(ask('@trav do we need jackets tonight?'), WEEK, TODAY, LIS)).toBe(
      'Lisbon tonight: down to 9°C, so bring a jacket\nvia Open-Meteo',
    );
    expect(weatherReply(ask('@trav will it be cold tomorrow night?'), WEEK, TODAY, LIS)).toBe(
      'Lisbon tomorrow night: down to 8°C, so bring a jacket\nvia Open-Meteo',
    );
  });

  it('r2 #10: wording edges', () => {
    const rain = (p: number): string | undefined =>
      weatherReply(ask('@trav is it going to rain?'), [D(TODAY, { rainChancePct: p })], TODAY, LIS);
    expect(rain(19)).toContain('should stay dry');
    expect(rain(20)).toContain('probably dry');
    expect(rain(39)).toContain('probably dry');
    expect(rain(40)).toContain('maybe pack an umbrella');
    expect(rain(60)).toContain('bring an umbrella');
    const hotDayColdNight = weatherReply(
      ask('@trav do we need jackets'),
      [D(TODAY, { highC: 30, lowC: 8 })],
      TODAY,
      LIS,
    );
    expect(hotDayColdNight).toBe(
      'Lisbon today: high 30°C, low 8°C, so bring a jacket for the evening\nvia Open-Meteo',
    );
    expect(hotDayColdNight).not.toContain('no jacket');
    expect(
      weatherReply(
        ask('@trav do we need jackets'),
        [D(TODAY, { highC: 31, lowC: 22 })],
        TODAY,
        LIS,
      ),
    ).toContain('a hot one, no jacket needed');
    const flat = weatherReply(
      ask('@trav is the sea calm tomorrow?'),
      [D('2026-12-14', { waveHeightMaxM: 0.02 })],
      TODAY,
      { city: 'Lisbon', countryCode: 'PT', sourceLabel: 'Open-Meteo' },
    );
    expect(flat).toBe(
      'sea at Lisbon looks calm tomorrow per the forecast, barely any waves\nvia Open-Meteo. a forecast, not a safety call',
    );
    expect(flat).not.toContain('0.0');
  });

  it('°F on a Fahrenheit trip', () => {
    expect(
      weatherReply(ask('@trav weather today?'), [D(TODAY, { highC: 30, lowC: 25 })], TODAY, {
        city: 'Providenciales',
        countryCode: 'TC',
        sourceLabel: 'Open-Meteo',
      }),
    ).toBe('today in Providenciales: high 86°F, low 77°F\nvia Open-Meteo');
  });

  it('nothing for a day the forecast does not have, or a value it lacks', () => {
    expect(weatherReply(ask('@trav weather on thursday?'), WEEK, TODAY, LIS)).toBeUndefined();
    expect(weatherReply(ask('@trav weather today?'), [], TODAY, LIS)).toBeUndefined();
    expect(
      weatherReply(ask('@trav weather today?'), [D(TODAY, { windMaxKmh: 5 })], TODAY, LIS),
    ).toBeUndefined();
    // rain asked, no rain chance: the day's summary instead
    expect(weatherReply(ask('@trav is it going to rain on tuesday?'), WEEK, TODAY, LIS)).toBe(
      'tuesday in Lisbon: high 16°C\nvia Open-Meteo',
    );
    // only part of the weekend in the forecast: nothing
    expect(
      weatherReply(
        ask("@trav what's the forecast for the weekend?"),
        [WEEK[3]!],
        '2026-12-18',
        LIS,
      ),
    ).toBeUndefined();
  });

  it('sea: a hint per the forecast, never a safety call', () => {
    const r = weatherReply(
      ask('@trav is the sea calm tomorrow?'),
      [D('2026-12-14', { waveHeightMaxM: 0.4, seaTempC: 26.1 })],
      TODAY,
      { city: 'Providenciales', countryCode: 'TC', sourceLabel: 'Open-Meteo' },
    );
    expect(r).toBe(
      'sea at Providenciales looks calm tomorrow per the forecast, waves up to 1 ft, water around 79°F\nvia Open-Meteo. a forecast, not a safety call',
    );
    expect(r).not.toMatch(/\bsafe to\b|go ahead|fine to|ok to|okay to|you can|don't swim|avoid/iu);
    expect(weatherReply(ask('@trav is the sea calm tomorrow?'), WEEK, TODAY, LIS)).toBeUndefined();
  });

  it('weekdays and the weekend from any day', () => {
    expect(datesFor({ kind: 'weekday', weekday: 0, label: 'sunday' }, TODAY)).toEqual([
      { date: TODAY, label: 'today' },
    ]);
    expect(datesFor({ kind: 'weekday', weekday: 1, label: 'monday' }, TODAY)).toEqual([
      { date: '2026-12-14', label: 'tomorrow' },
    ]);
    expect(datesFor({ kind: 'weekend' }, TODAY)).toEqual([{ date: TODAY, label: 'today' }]);
    expect(datesFor({ kind: 'weekend' }, '2026-12-19').map((d) => d.date)).toEqual([
      '2026-12-19',
      '2026-12-20',
    ]);
  });
});

describe('the morning clause', () => {
  it('high and rain chance; a beach trip adds UV when high, else wind when strong', () => {
    expect(morningWeatherClause(WEEK[0], { city: 'Lisbon', countryCode: 'PT' })).toBe(
      'high 15°C, 10% chance of rain',
    );
    const beach = { city: 'Providenciales', countryCode: 'TC' };
    expect(isBeachTrip(beach.city, beach.countryCode)).toBe(true);
    expect(
      morningWeatherClause(
        D(TODAY, { highC: 29, rainChancePct: 20, uvIndexMax: 10.4, windMaxKmh: 30 }),
        beach,
      ),
    ).toBe('high 84°F, 20% chance of rain, UV 10');
    expect(
      morningWeatherClause(D(TODAY, { highC: 29, uvIndexMax: 4, windMaxKmh: 30 }), beach),
    ).toBe('high 84°F, wind 19 mph');
    expect(morningWeatherClause(D(TODAY, { windMaxKmh: 30 }), beach)).toBeUndefined();
    expect(morningWeatherClause(undefined, beach)).toBeUndefined();
  });

  const msg = (text: string, card = false): OutboundMessage =>
    ({
      id: 'm1',
      groupId: 'g',
      to: { kind: 'group' },
      text,
      ...(card ? { card: { type: 'recap', fallbackText: text, photos: [] } } : {}),
    }) as unknown as OutboundMessage;

  it('r2 #7: the clause names its source; a rainy day loses the ☀️; too long means no clause', () => {
    expect(
      morningClauseWithSource(D(TODAY, { highC: 16, rainChancePct: 80 }), LIS, 'Open-Meteo'),
    ).toBe('high 16°C, 80% chance of rain (via Open-Meteo)');
    expect(morningClauseWithSource(D(TODAY, { highC: 16 }), LIS, 'a made-up demo forecast')).toBe(
      'high 16°C (via a made-up demo forecast)',
    );
    const ideas = msg('morning, day 2 ☀️ ideas for today:\nmorning · a\nlunch · b\nevening · c');
    expect(
      withWeatherClause(ideas, 'high 16°C, 80% chance of rain (via Open-Meteo)', {
        rainy: true,
      })?.text.split('\n')[0],
    ).toBe('morning, day 2 · high 16°C, 80% chance of rain (via Open-Meteo). ideas for today:');
    expect(
      withWeatherClause(ideas, 'high 16°C, 10% chance of rain (via Open-Meteo)', {
        rainy: false,
      })?.text.split('\n')[0],
    ).toBe('morning, day 2 ☀️ high 16°C, 10% chance of rain (via Open-Meteo). ideas for today:');
    const long = msg(`morning, day 2 ☀️ ideas for today:\n${'x'.repeat(230)}`);
    expect(withWeatherClause(long, 'high 16°C (via Open-Meteo)')).toBeUndefined();
  });

  it('rides on the first line after the ☀️, never adds a line', () => {
    const ideas = msg('morning, day 2 ☀️ ideas for today:\nmorning · a\nlunch · b\nevening · c');
    expect(withWeatherClause(ideas, 'high 16°C, 80% chance of rain')?.text.split('\n')[0]).toBe(
      'morning, day 2 ☀️ high 16°C, 80% chance of rain. ideas for today:',
    );
    const recap = withWeatherClause(
      msg('morning after, day 3 ☀️\nlast night: x', true),
      'high 24°C',
    );
    expect(recap?.text).toBe('morning after, day 3 ☀️ high 24°C\nlast night: x');
    expect((recap?.card as { fallbackText?: string } | undefined)?.fallbackText).toBe(recap?.text);
    // too long for a reply: no clause
    expect(withWeatherClause(msg(`morning ☀️ ${'x'.repeat(270)}`), 'high 24°C')).toBeUndefined();
  });
});

function ideasInput(weather?: DayWeather): MorningIdeasInput {
  return {
    city: 'Lisbon',
    timeZone: 'Europe/Lisbon',
    date: TODAY,
    dayNumber: 2,
    lastDay: false,
    members: [],
    going: [],
    blend: {
      likes: [],
      dislikes: [],
      dietary: [],
      said: { likes: [], dislikes: [] },
    } as unknown as MorningIdeasInput['blend'],
    familySafe: false,
    chatLines: [],
    bookedToday: [],
    visited: [],
    yesterday: [],
    ...(weather !== undefined ? { weather, countryCode: 'PT' } : {}),
  };
}

describe('morning ideas and the weather', () => {
  it('no weather: the prompt is exactly what it was', () => {
    expect(ideasPrompt(ideasInput())).not.toMatch(/weather|rain|sea/u);
  });

  it('a rainy day tells the ideas call to lean indoors; the sea comes with its rule', () => {
    const p = ideasPrompt(
      ideasInput(D(TODAY, { highC: 14, rainChancePct: 85, waveHeightMaxM: 1.6 })),
    );
    expect(p).toContain('weather today (forecast): high 14°C, 85% chance of rain');
    expect(p).toContain('lean indoors');
    expect(p).toContain('sea today per the forecast: looks choppy');
    expect(p).toContain(SEA_HINT_RULE);
    expect(SEA_HINT_RULE).toMatch(
      /never say whether it is safe to swim, snorkel or take a boat out/u,
    );
    expect(
      ideasWeatherLines(D(TODAY, { highC: 22, rainChancePct: 10 }), {
        city: 'Lisbon',
        countryCode: 'PT',
      }),
    ).toEqual(['weather today (forecast): high 22°C, 10% chance of rain']);
  });

  it('offline: a rainy day drops the outdoor lines', () => {
    const outdoor =
      /walk|wander|stroll|viewpoint|park|garden|picnic|outside|sunset|river|by the water/iu;
    // the people around are needed for ideas at all; offlineIdeas reads slots and the blend only
    const dry = offlineIdeas(ideasInput(D(TODAY, { rainChancePct: 5 })));
    const wet = offlineIdeas(ideasInput(D(TODAY, { rainChancePct: 90 })));
    expect(dry.some((i) => outdoor.test(i.what))).toBe(true);
    expect(wet.length).toBeGreaterThanOrEqual(2);
    expect(wet.some((i) => outdoor.test(i.what))).toBe(false);
    expect(offlineIdeas(ideasInput())).toEqual(dry);
  });
});

describe('trip days and the trip window (r2 #4, #5)', () => {
  const trip = { startDate: '2026-12-13', endDate: '2026-12-17', timeZone: 'Europe/Lisbon' };
  it('a trip day starts at 06:00 local', () => {
    expect(tripDayOf('2026-12-14T05:59:00+00:00', 'Europe/Lisbon')).toBe('2026-12-13');
    expect(tripDayOf('2026-12-14T06:00:00+00:00', 'Europe/Lisbon')).toBe('2026-12-14');
    expect(inSmallHours('2026-12-14T01:00:00+00:00', 'Europe/Lisbon')).toBe(true);
    expect(inSmallHours('2026-12-14T12:00:00+00:00', 'Europe/Lisbon')).toBe(false);
  });
  it('open from two days before the start through the end date', () => {
    const at = (d: string): boolean => weatherWindowOpen(trip, `${d}T12:00:00+00:00`);
    expect(at('2026-12-06')).toBe(false); // start − 7
    expect(at('2026-12-10')).toBe(false); // start − 3
    expect(at('2026-12-11')).toBe(true); // start − 2
    expect(at('2026-12-15')).toBe(true); // mid-trip
    expect(at('2026-12-17')).toBe(true); // end
    expect(at('2026-12-18')).toBe(false); // end + 1
    // 01:00 the morning after the last day is still the last trip day
    expect(weatherWindowOpen(trip, '2026-12-18T01:00:00+00:00')).toBe(true);
  });
});

// ---------- the per-day cache ----------

const TRIP: Trip = {
  tripId: 'trip_l',
  groupId: 'grp_l',
  name: 'Lisbon',
  city: 'Lisbon',
  countryCode: 'PT',
  timeZone: 'Europe/Lisbon',
  startDate: '2026-12-13',
  endDate: '2026-12-17',
  currency: 'EUR',
  status: 'planning',
  familyTab: false,
  createdBy: 'mem_dean',
  createdAt: '2026-12-01T10:00:00+00:00',
};

function counting(inner: WeatherAdapter): { adapter: WeatherAdapter; calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    adapter: {
      ...inner,
      getDailyForecast(place, days) {
        calls.push(structuredClone(place));
        return inner.getDailyForecast(place, days);
      },
    },
  };
}

describe('createWeatherSource', () => {
  const setup = (inner?: WeatherAdapter) => {
    const clock = createSimulatedClock('2026-12-13T08:00:00+00:00');
    const stores: Stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('w') });
    const c = counting(inner ?? createMockWeather({ clock }));
    const events: string[] = [];
    const source = createWeatherSource({
      adapter: c.adapter,
      stores,
      onEvent: (e) => events.push(e.type),
    });
    return { clock, stores, source, calls: c.calls, events };
  };

  it('one fetch per group per trip-local day, shared by concurrent asks, kept across a restart', async () => {
    const s = setup();
    const [a, b] = await Promise.all([
      s.source.forecast('grp_l', TRIP, s.clock.now()),
      s.source.forecast('grp_l', TRIP, s.clock.now()),
    ]);
    expect(a?.length).toBe(7);
    expect(b).toEqual(a);
    s.clock.set('2026-12-13T23:30:00+00:00');
    await s.source.forecast('grp_l', TRIP, s.clock.now());
    expect(s.calls).toHaveLength(1);
    // a new source on the same stores (a restart) reads the stored day
    const again = createWeatherSource({
      adapter: counting(createMockWeather({ clock: s.clock })).adapter,
      stores: s.stores,
    });
    expect(await again.forecast('grp_l', TRIP, s.clock.now())).toEqual(a);
    // the next trip-local day fetches once more, and only one day is kept
    s.clock.set('2026-12-14T00:30:00+00:00');
    await s.source.forecast('grp_l', TRIP, s.clock.now());
    expect(s.calls).toHaveLength(2);
    expect(
      s.stores.group.runtime.list(WEATHER_DAY_NAMESPACE, { groupId: 'grp_l' }).map((e) => e.key),
    ).toEqual(['2026-12-14']);
    // another group fetches its own
    await s.source.forecast('grp_other', { ...TRIP, groupId: 'grp_other' }, s.clock.now());
    expect(s.calls).toHaveLength(3);
  });

  it('T-280: days kept from the made-up demo forecast are never said under another label (and back)', async () => {
    const s = setup();
    const demo = await s.source.forecast('grp_l', TRIP, s.clock.now());
    expect(s.source.sourceLabel).toBe('a made-up demo forecast');
    expect(demo).toHaveLength(7);
    // a restart on a live provider, same stores, same day: fetched again from it
    const liveDay = { date: '2026-12-13', highC: 9, rainChancePct: 70 };
    const live = counting({
      info: { provider: 'open-meteo', mode: 'live' },
      sourceLabel: 'Open-Meteo',
      getDailyForecast: () => Promise.resolve({ ok: true, value: { days: [liveDay] } }),
    });
    const onLive = createWeatherSource({ adapter: live.adapter, stores: s.stores });
    expect(await onLive.forecast('grp_l', TRIP, s.clock.now())).toEqual([liveDay]);
    expect(live.calls).toHaveLength(1);
    expect(await onLive.forecast('grp_l', TRIP, s.clock.now())).toEqual([liveDay]);
    expect(live.calls).toHaveLength(1);
    // and back to the fixture: its own days again, under its own label
    const back = counting(createMockWeather({ clock: s.clock }));
    const onDemo = createWeatherSource({ adapter: back.adapter, stores: s.stores });
    expect(await onDemo.forecast('grp_l', TRIP, s.clock.now())).toEqual(demo);
    expect(back.calls).toHaveLength(1);
    expect(onDemo.sourceLabel).toBe('a made-up demo forecast');
    // a row kept before T-280 (no source on it) is fetched again, never trusted
    const row = s.stores.group.runtime.get(WEATHER_DAY_NAMESPACE, 'grp_l', '2026-12-13')!;
    const { source: _drop, ...old } = row.value as Record<string, unknown>;
    s.stores.group.runtime.put({ ...row, value: old });
    await onDemo.forecast('grp_l', TRIP, s.clock.now());
    expect(back.calls).toHaveLength(2);
  });

  it('only the place is sent: city, country, zone (and the sea flag on a beach trip)', async () => {
    const s = setup();
    await s.source.forecast('grp_l', TRIP, s.clock.now());
    expect(s.calls[0]).toEqual({ city: 'Lisbon', countryCode: 'PT', timeZone: 'Europe/Lisbon' });
    await s.source.forecast(
      'grp_b',
      { ...TRIP, groupId: 'grp_b', city: 'Providenciales', countryCode: 'TC' },
      s.clock.now(),
    );
    expect(s.calls[1]).toEqual({
      city: 'Providenciales',
      countryCode: 'TC',
      timeZone: 'Europe/Lisbon',
      sea: true,
    });
  });

  it('a failed fetch is no weather for the rest of the day, without a retry or a throw', async () => {
    const failing: WeatherAdapter = {
      info: { provider: 'x', mode: 'live' },
      sourceLabel: 'x',
      getDailyForecast: () =>
        Promise.resolve({
          ok: false,
          error: { code: 'provider_unavailable', message: 'down', retryable: true },
        }),
    };
    const s = setup(failing);
    expect(await s.source.forecast('grp_l', TRIP, s.clock.now())).toBeUndefined();
    expect(await s.source.forecast('grp_l', TRIP, s.clock.now())).toBeUndefined();
    expect(s.calls).toHaveLength(1);
    expect(s.events).toEqual(['weather.failed']);
    const throwing = setup({
      ...failing,
      getDailyForecast: () => Promise.reject(new Error('boom')),
    });
    expect(await throwing.source.forecast('grp_l', TRIP, throwing.clock.now())).toBeUndefined();
  });

  it('r2 #8: a transient failure is retried after an hour, not the next day', async () => {
    let n = 0;
    const flaky: WeatherAdapter = {
      info: { provider: 'x', mode: 'live' },
      sourceLabel: 'x',
      getDailyForecast: () => {
        n += 1;
        return Promise.resolve(
          n === 1
            ? {
                ok: false,
                error: { code: 'provider_unavailable', message: 'timeout', retryable: true },
              }
            : { ok: true, value: { days: [D('2026-12-13', { highC: 15 })] } },
        );
      },
    };
    const s = setup(flaky);
    expect(await s.source.forecast('grp_l', TRIP, s.clock.now())).toBeUndefined();
    s.clock.set('2026-12-13T08:59:00+00:00');
    expect(await s.source.forecast('grp_l', TRIP, s.clock.now())).toBeUndefined();
    expect(n).toBe(1);
    s.clock.set('2026-12-13T09:01:00+00:00'); // 61 minutes later
    expect((await s.source.forecast('grp_l', TRIP, s.clock.now()))?.[0]?.highC).toBe(15);
    expect(n).toBe(2);
    expect(FAILED_RETRY_MS).toBe(3_600_000);
    // a city the provider doesn't know waits for the next day
    const unknown = setup({
      ...flaky,
      getDailyForecast: () =>
        Promise.resolve({
          ok: false,
          error: { code: 'not_found', message: 'x', retryable: false },
        }),
    });
    await unknown.source.forecast('grp_l', TRIP, unknown.clock.now());
    unknown.clock.set('2026-12-13T20:00:00+00:00');
    await unknown.source.forecast('grp_l', TRIP, unknown.clock.now());
    expect(unknown.calls).toHaveLength(1);
  });

  it('r2 #8: the in-flight fetch is per city', async () => {
    const s = setup();
    await Promise.all([
      s.source.forecast('grp_l', TRIP, s.clock.now()),
      s.source.forecast('grp_l', { ...TRIP, city: 'Barcelona', countryCode: 'ES' }, s.clock.now()),
    ]);
    expect(s.calls).toHaveLength(2);
  });

  it('geocoded coordinates are kept and sent next time instead of the name lookup', async () => {
    const clock = createSimulatedClock('2026-12-13T08:00:00+00:00');
    const table = parseMockWeatherTable({
      cities: { lisbon: { daily: { time: ['2026-01-01'], temperature_2m_max: [10] } } },
    });
    const inner = createMockWeather({ clock, table });
    const geoAdapter: WeatherAdapter = {
      ...inner,
      async getDailyForecast(place, days) {
        const r = await inner.getDailyForecast(place, days);
        return r.ok ? { ok: true, value: { ...r.value, geo: { lat: 38.7, lon: -9.1 } } } : r;
      },
    };
    const c = counting(geoAdapter);
    const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('w') });
    const src = createWeatherSource({ adapter: c.adapter, stores });
    await src.forecast('grp_l', TRIP, clock.now());
    clock.set('2026-12-14T08:00:00+00:00');
    await src.forecast('grp_l', TRIP, clock.now());
    expect((c.calls[1] as { geo?: unknown }).geo).toEqual({ lat: 38.7, lon: -9.1 });
  });
});
