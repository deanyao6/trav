/**
 * T-253: the fare table, the arithmetic, the ask templates and the lines.
 */
import { describe, expect, it } from 'vitest';
import { safety } from '@trav/core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ageOn,
  countRiders,
  extraRiderFare,
  fareTableFor,
  legOf,
  noTableText,
  rideAskFor,
  rideAskOf,
  rideReply,
  rideTurnText,
  ridesPromptRules,
  stayRoute,
  isOwnStay,
  isStayPhrase,
  yourStay,
  TCI_FARES,
  typicalFare,
  type RiderCount,
} from './index.js';
import { screenFamilyPotDebt } from '../outbound/familyPotScreen.js';
import { DIRECTIONS_OFFLINE_TEXT } from '../model/offline/asks.js';
import { familyBlockedDestination } from '../places/maps.js';

const T = TCI_FARES;
const route = (id: string) => T.routes.find((r) => r.id === id)!;
const riders = (paying: number, extra: Partial<RiderCount> = {}): RiderCount => ({
  paying,
  free: 0,
  kids: false,
  stated: true,
  ...extra,
});
const PROVO = { city: 'Providenciales', countryCode: 'TC', timeZone: 'America/Grand_Turk' };
const NOW = '2026-12-20T15:00:00-05:00';
const NAMES = ['Mom', 'Dad', 'Dean', 'Lily'];
const PROPER = ['Mom', 'Dad', 'Dean', 'Lily', 'Providenciales', 'Barcelona'];
/** T-321: the one question when the stay can't be placed. */
const STAY_Q =
  'which part of Provo are you staying in? ask me with it, like a taxi from the airport to grace bay';

describe('the fare table matches research/action-links.md', () => {
  const research = readFileSync(
    fileURLToPath(new URL('../../../../research/action-links.md', import.meta.url)),
    'utf8',
  );

  it('every listed figure is stated in the research file, with its date', () => {
    expect(research).toContain('editor review 1 Sep 2026');
    expect(T.asOf).toBe('2026-09-01');
    expect(research).toContain('## Sources (read 2026-12-18)');
    expect(T.readOn).toBe('2026-12-18');
    for (const [name, line] of [
      ['grace_bay', 'Most Grace Bay resorts: $28.'],
      ['turtle_cove', 'Turtle Cove: $16.'],
      ['chalk_sound', 'Chalk Sound: $36.'],
      ['blue_haven', 'Blue Haven: $43.'],
    ] as const) {
      expect(research).toContain(line);
      const dollars = Number(/\$(\d+)/u.exec(line)![1]);
      expect(route(name).listedMinor).toBe(dollars * 100);
    }
    expect(T.routes).toHaveLength(4);
  });

  it('the rules are the research rules', () => {
    expect(research).toContain(
      'Listed fares are for two people, and each additional person pays half the rate',
    );
    expect(research).toContain(
      'Children under 2 ride free; **age 2 and up pay the full adult fare.**',
    );
    expect(research).toContain('A family of five to Grace Bay is about $28 + 3 × $14 ≈ $70');
    expect(research).toContain('Uber and Lyft are not available in the Turks and Caicos');
    expect(T.partyListed).toBe(2);
    expect(T.extraRiderFraction).toEqual({ num: 1, den: 2 });
    expect(T.freeUnderAge).toBe(2);
    expect(T.noRideHailing).toBe(true);
  });

  it('applies to a Provo trip only', () => {
    expect(fareTableFor(PROVO)).toBe(T);
    expect(fareTableFor({ city: 'provo', countryCode: 'tc' })).toBe(T);
    expect(fareTableFor({ city: 'Grand Turk', countryCode: 'TC' })).toBeUndefined();
    expect(fareTableFor({ city: 'Barcelona', countryCode: 'ES' })).toBeUndefined();
    expect(fareTableFor({ city: 'Providenciales', countryCode: 'PT' })).toBeUndefined();
  });
});

describe('arithmetic (integer cents)', () => {
  const gb = route('grace_bay');
  it.each([
    [2, 2800],
    [3, 4200],
    [4, 5600],
    [5, 7000], // the research's own worked example: $28 + 3 × $14 ≈ $70
    [6, 8400],
  ])('Grace Bay for %i riders is %i cents', (n, cents) => {
    expect(typicalFare(gb, n, T)).toEqual({ amountMinor: cents, currency: 'USD' });
  });

  it('every route, 2 to 5 riders', () => {
    const want: Record<string, number[]> = {
      turtle_cove: [1600, 2400, 3200, 4000],
      chalk_sound: [3600, 5400, 7200, 9000],
      blue_haven: [4300, 6450, 8600, 10750],
    };
    for (const [id, totals] of Object.entries(want))
      expect([2, 3, 4, 5].map((n) => typicalFare(route(id), n, T)?.amountMinor)).toEqual(totals);
    expect(extraRiderFare(route('blue_haven'), T).amountMinor).toBe(2150);
  });

  it('no figure for one rider (the research gives none), zero, or a fraction', () => {
    expect(typicalFare(gb, 1, T)).toBeUndefined();
    expect(typicalFare(gb, 0, T)).toBeUndefined();
    expect(typicalFare(gb, 2.5, T)).toBeUndefined();
  });

  it('ages: under 2 free, 2 and up full fare, unknown pays', () => {
    expect(ageOn('2011-09-08', '2026-12-20')).toBe(15);
    expect(ageOn('2024-12-21', '2026-12-20')).toBe(1);
    expect(ageOn('2024-12-20', '2026-12-20')).toBe(2);
    const family = [
      { birthDate: '1970-03-22' },
      { birthDate: '1968-07-11' },
      { birthDate: '2004-05-02' },
      { birthDate: '2011-09-08' }, // 15: full fare
    ];
    expect(countRiders(family, '2026-12-20', T)).toEqual({
      paying: 4,
      free: 0,
      kids: true,
      stated: false,
    });
    expect(countRiders([...family, { birthDate: '2025-06-01' }, {}], '2026-12-20', T)).toEqual({
      paying: 5,
      free: 1,
      kids: true,
      stated: false,
    });
    expect(countRiders([{}, {}], '2026-12-20', T)).toEqual({
      paying: 2,
      free: 0,
      kids: false,
      stated: false,
    });
  });
});

describe('ride asks (whole-line templates)', () => {
  const yes: [string, string, Record<string, unknown>?][] = [
    ['@trav how much is a taxi to grace bay?', 'fare', { to: 'grace bay' }],
    [
      '@trav how much does a taxi cost from the airport to turtle cove',
      'fare',
      { to: 'turtle cove', from: 'the airport' },
    ],
    [
      '@trav what does a cab cost to chalk sound for the 5 of us?',
      'fare',
      { to: 'chalk sound', party: { kind: 'count', riders: 5 } },
    ],
    ['@trav taxi fare to blue haven', 'fare', { to: 'blue haven' }],
    [
      "trav what's the taxi fare from pls to grace bay for two",
      'fare',
      { to: 'grace bay', from: 'pls', party: { kind: 'count', riders: 2 } },
    ],
    ['@trav how expensive are taxis here?', 'fare'],
    ['@trav how much would a taxi be for all of us', 'fare', { party: { kind: 'everyone' } }],
    ['@trav how do we get to grace bay?', 'get_there', { to: 'grace bay' }],
    [
      '@trav how do we get from the airport to grace bay',
      'get_there',
      { to: 'grace bay', from: 'the airport' },
    ],
    ["@trav what's the best way to get to turtle cove?", 'get_there', { to: 'turtle cove' }],
    ['@trav how do we get around?', 'get_around'],
    ['@trav want an uber?', 'ride_info'],
    ['@trav is there uber here?', 'ride_info'],
    ['@trav does uber work here', 'ride_info'],
    ['@trav should we get a taxi to grace bay', 'ride_info', { to: 'grace bay' }],
    ['@trav uber or taxi?', 'ride_info'],
    ['@trav get us a ride', 'ride_action'],
    ['@trav book an uber', 'ride_action'],
    ['@trav call us a taxi to grace bay please', 'ride_action', { to: 'grace bay' }],
    ['@trav can you get us a cab over to chalk sound', 'ride_action', { to: 'chalk sound' }],
    ['@trav order a lyft', 'ride_action'],
    ['how much is a taxi to grace bay @trav', 'fare', { to: 'grace bay' }],
    // T-506 (QA run 6, FARE): an arrival line first, or the ride before "how much"
    [
      '@trav we just landed in provo! how much is a taxi from the airport to grace bay club?',
      'fare',
      { to: 'grace bay club', from: 'the airport' },
    ],
    [
      '@trav landed! taxi from the airport to grace bay club, how much?',
      'fare',
      { to: 'grace bay club', from: 'the airport' },
    ],
    ['@trav just landed, how much is a taxi to grace bay?', 'fare', { to: 'grace bay' }],
    ["@trav we're here. how much is a cab to turtle cove", 'fare', { to: 'turtle cove' }],
    ['@trav a taxi to grace bay, how much would it be?', 'fare', { to: 'grace bay' }],
  ];
  it.each(yes)('%s', (text, kind, extra) => {
    expect(rideAskFor(text, NAMES)).toEqual({ kind, ...(extra ?? {}) });
  });

  const no = [
    '@trav i paid $56 for the taxi to grace bay',
    '@trav taxi to grace bay was 56, split it',
    '@trav how much is a taxi to grace bay, and is the beach busy?',
    '@trav how much is a taxi to grace bay tonight',
    '@trav how do we get to grace bay with Lily',
    '@trav how much is a taxi for dad',
    '@trav how much is a taxi to grace bay for 40',
    '@trav get us tickets',
    '@trav get us a table',
    '@trav how do we get to grace bay 🌴',
    '@trav how do we get there',
    '@trav what does the snorkel tour cost',
    '@trav roast mode on',
    '@trav how much was the taxi',
    '@trav how much is a taxi to grace bay and then dinner',
    '@trav how do we get to the airport by 9',
    '@trav how much is a taxi to grace bay for me and the kids',
    '@trav did dean book the uber?',
    '@trav the uber is here',
    // r2 #5: "the taxi" with no leg may be the ledger
    "@trav what's the taxi cost",
    '@trav how much was the cab',
    '@trav how much is the taxi',
    "@trav what's the taxi fare?",
    // T-506: only an arrival line is dropped before the ask, and only a ride before "how much"
    '@trav book dinner at 8! how much is a taxi to grace bay?',
    '@trav we just landed, is the beach busy?',
    '@trav just landed, how much is a taxi to grace bay and is the beach busy?',
    '@trav landed! the taxi to grace bay, how much was it?',
    '@trav dinner at da conch shack, how much?',
    '@trav we just landed 🎉 how much is a taxi to grace bay?',
  ];
  it.each(no)('not a ride ask: %s', (text) => {
    expect(rideAskFor(text, NAMES)).toBeUndefined();
  });

  it('a party size word or digit, 1 to 12', () => {
    expect(rideAskOf('@trav how much is a taxi to grace bay for four')?.party).toEqual({
      kind: 'count',
      riders: 4,
    });
    expect(rideAskOf('@trav how much is a taxi for 12')?.party).toEqual({
      kind: 'count',
      riders: 12,
    });
    expect(rideAskOf('@trav how much is a taxi for 13')).toBeUndefined();
    expect(rideAskOf('@trav how much is a taxi for 0')).toBeUndefined();
    expect(rideAskOf('@trav how much is a taxi for me')?.party).toEqual({
      kind: 'count',
      riders: 1,
    });
  });
});

describe('legs', () => {
  const k = { kind: 'fare' as const };
  it('reads the destination and the origin against the table', () => {
    expect(legOf({ ...k, to: 'grace bay' }, T)).toEqual({
      kind: 'route',
      route: route('grace_bay'),
    });
    expect(legOf({ ...k, to: 'the grace bay resorts', from: 'the airport' }, T).kind).toBe('route');
    expect(legOf(k, T)).toEqual({ kind: 'example', route: route('grace_bay') });
    // r2 #7: no place and not a fare ask: no figure at all
    expect(legOf({ kind: 'ride_info' }, T)).toEqual({ kind: 'none' });
    expect(legOf({ kind: 'ride_action' }, T)).toEqual({ kind: 'none' });
    // the reverse leg and the remote beaches: known places, no figure
    expect(legOf({ ...k, to: 'the airport' }, T)).toEqual({ kind: 'no_figure', costsMore: false });
    expect(legOf({ ...k, to: 'chalk sound', from: 'grace bay' }, T)).toEqual({
      kind: 'no_figure',
      costsMore: false,
    });
    expect(legOf({ ...k, to: 'long bay' }, T)).toEqual({ kind: 'no_figure', costsMore: true });
    // r2 #1: a place the table does not know is not Trav's by rule
    for (const to of ['da conch shack', 'the hospital', 'miami', 'grand turk', 'bed', 'it'])
      expect(legOf({ ...k, to }, T)).toEqual({ kind: 'unresolved' });
    expect(legOf({ ...k, to: 'grace bay', from: 'the hospital' }, T)).toEqual({
      kind: 'unresolved',
    });
  });
});

/** Every number in a line, as written. */
const numbers = (s: string): string[] => s.match(/\$?\d[\d,.]*/gu) ?? [];

const APPS = "no Uber or Lyft on Provo. it's taxis, no meters, priced per person";
const TAIL = 'as of sep 2026, Provo fares. confirm the total with the driver before you get in';

describe('lines', () => {
  const ask = (text: string) => rideAskFor(text, NAMES)!;
  const reply = (text: string, r: RiderCount, lane: 'group' | 'dm' = 'group') =>
    rideReply(ask(text), r, T, { lane })!;

  it('Grace Bay for 2, 3, 4, 5 riders', () => {
    const lines = [2, 3, 4, 5].map((n) =>
      reply('@trav how much is a taxi to grace bay', riders(n)),
    );
    expect(lines[0]).toBe(`${APPS}\nairport to Grace Bay for the 2 of you: typically $28\n${TAIL}`);
    expect(lines[1]).toBe(
      `${APPS}\nairport to Grace Bay for the 3 of you: typically $42 ($28 for two, $14 per extra rider)\n${TAIL}`,
    );
    expect(lines[2]).toContain(
      'for the 4 of you: typically $56 ($28 for two, $14 per extra rider)',
    );
    expect(lines[3]).toContain(
      'for the 5 of you: typically $70 ($28 for two, $14 per extra rider)',
    );
  });

  it('a family with a 15-year-old: she pays the full fare and the line says so', () => {
    const fam = countRiders(
      [
        { birthDate: '1970-03-22' },
        { birthDate: '1968-07-11' },
        { birthDate: '2004-05-02' },
        { birthDate: '2011-09-08' },
      ],
      '2026-12-20',
      T,
    );
    // T-293: a way-there ask names the airport to get the fare (it was "how do we get to blue haven?")
    expect(reply('@trav how do we get from the airport to blue haven?', fam)).toBe(
      `${APPS}\nairport to Blue Haven for the 4 of you: typically $86 ($43 for two, $21.50 per extra rider, kids 2 and up pay)\n${TAIL}`,
    );
  });

  it('r2 #3: a baby rides free; the headcount is everyone going, the fare is on the payers', () => {
    expect(reply('@trav taxi fare to grace bay', riders(3, { free: 1, kids: true }))).toContain(
      'airport to Grace Bay for the 4 of you: typically $42 ($28 for two, $14 per extra rider, kids 2 and up pay, under 2s free)',
    );
  });

  it('r2 #6: in a DM the count is the group going', () => {
    expect(reply('@trav how much is a taxi to grace bay', riders(4), 'dm')).toContain(
      'airport to Grace Bay for the 4 going: typically $56',
    );
  });

  it('one rider: the listed two-person figure, no invented one-rider fare', () => {
    expect(reply('@trav how much is a taxi to grace bay for me', riders(1))).toBe(
      `${APPS}\nairport to Grace Bay is listed at $28 for two (Provo fares as of sep 2026). i don't have a one-rider fare, so confirm the total with the driver before you get in`,
    );
  });

  it('a party past 12 paying riders: the rule, no total', () => {
    expect(reply('@trav how much is a taxi to grace bay', riders(14))).toBe(
      `${APPS}\nairport to Grace Bay is listed at $28 for two, $14 per extra rider (Provo fares as of sep 2026). confirm the total with the driver before you get in`,
    );
  });

  it('a fare ask with no place: the common leg as the example', () => {
    expect(reply('@trav how expensive are taxis here?', riders(4))).toContain(
      'airport to Grace Bay for the 4 of you: typically $56',
    );
  });

  it('r2 #7: an app or taxi question with no place: the apps line alone, no figure', () => {
    for (const t of [
      '@trav want an uber?',
      '@trav uber or taxi?',
      '@trav should we get a taxi',
      '@trav is there uber here?',
    ]) {
      const line = reply(t, riders(4));
      expect(line).toBe(`${APPS}. call one or ask your hotel`);
      expect(numbers(line)).toEqual([]);
    }
    expect(reply('@trav should we get a taxi to grace bay', riders(4))).toContain('typically $56');
  });

  it('a known leg with no figure says so and gives none', () => {
    for (const t of [
      '@trav how much is a taxi to the airport',
      '@trav how much is a taxi from grace bay to chalk sound',
      // T-293: was "how do we get to the airport" (now the directions answer, below)
      '@trav how much is a cab to the airport',
    ]) {
      const line = reply(t, riders(4));
      expect(line).toBe(
        `${APPS}\ni don't have a fare for that leg. ask the driver or your hotel for the total before you get in`,
      );
      expect(numbers(line)).toEqual([]);
    }
    // T-293: was "how do we get to long bay" (now the directions answer, below)
    expect(reply('@trav how much is a taxi to long bay', riders(4))).toContain(
      "i don't have a fare for that leg, and the remote beaches cost more.",
    );
  });

  it('r2 #1: a place the table does not know gets no rule line', () => {
    for (const t of [
      '@trav how do we get to the hospital',
      '@trav how do we get to miami',
      '@trav how do we get to grand turk',
      '@trav how much is a taxi to the hospital',
      '@trav call us a taxi to the hospital',
      '@trav how do we get to it',
    ])
      expect(rideReply(ask(t), riders(4), T)).toBeUndefined();
  });

  it('get us a ride / book an uber: never booked, never on its way, no app link', () => {
    const plain = reply('@trav book an uber', riders(4, { kids: true }));
    expect(plain).toBe(
      "i can't book rides, nothing's booked or on its way. no Uber or Lyft on Provo, call a taxi or ask your hotel",
    );
    const leg = reply('@trav call us a taxi to grace bay', riders(4, { kids: true }));
    expect(leg).toBe(
      `i can't book rides. no Uber or Lyft here, call a taxi\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up pay)\n${TAIL}`,
    );
    for (const l of [plain, leg])
      expect(l).not.toMatch(
        /https?:|uber\.com|lyft\.com|is on (?:its|the) way|i booked|i've booked|booked ✅/iu,
      );
  });

  it('how do we get around: taxis or a rental car, no figure', () => {
    expect(reply('@trav how do we get around?', riders(4))).toBe(
      "no Uber or Lyft on Provo. it's taxis (no meters, they charge per person, call ahead) or a rental car, and you drive on the left",
    );
  });

  it('r2 #2: a trip with no table: a fare ask gets no figure only when the turn would not search', () => {
    const bcn = { city: 'Barcelona', countryCode: 'ES', timeZone: 'Europe/Madrid' };
    const fare = ask('@trav how much is a taxi to the beach?');
    const NO_TABLE =
      "i don't have taxi fares for Barcelona, so no figure from me. the taxi rank or your hotel can give you a rough total";
    expect(rideTurnText(fare, { trip: bcn, going: [], now: NOW })).toEqual({
      text: NO_TABLE,
      note: 'rides:no_table',
    });
    expect(
      rideTurnText(fare, { trip: bcn, going: [], now: NOW, searchOffered: () => false })?.text,
    ).toBe(NO_TABLE);
    expect(
      rideTurnText(fare, { trip: bcn, going: [], now: NOW, searchOffered: () => true }),
    ).toBeUndefined();
    expect(numbers(noTableText('Barcelona'))).toEqual([]);
    expect(noTableText('Barcelona')).not.toMatch(/meter/u);
    for (const t of [
      '@trav how do we get to the beach',
      '@trav get us a ride',
      '@trav want an uber?',
      '@trav how do we get around',
    ])
      expect(rideTurnText(ask(t), { trip: bcn, going: [], now: NOW })).toBeUndefined();
    expect(ridesPromptRules(bcn)).toEqual([]);
    expect(ridesPromptRules(null)).toEqual([]);
  });

  it('r2 #4: a TC trip with no city set gets the table, and every figure says "Provo fares"', () => {
    const unset = { city: '', countryCode: 'TC', timeZone: 'America/Grand_Turk' };
    const t = rideTurnText(ask('@trav how much is a taxi to grace bay'), {
      trip: unset,
      going: [{}, {}],
      now: NOW,
    })?.text;
    expect(t).toContain('as of sep 2026, Provo fares');
  });

  it('the roster decides the party unless the line says it', () => {
    const going = [{ birthDate: '1970-03-22' }, { birthDate: '2011-09-08' }, {}];
    const at = (text: string) => rideTurnText(ask(text), { trip: PROVO, going, now: NOW })?.text;
    expect(at('@trav how much is a taxi to grace bay')).toContain(
      'for the 3 of you: typically $42 ($28 for two, $14 per extra rider, kids 2 and up pay)',
    );
    expect(at('@trav how much is a taxi to grace bay for 5')).toContain(
      'for the 5 of you: typically $70 ($28 for two, $14 per extra rider)\n',
    );
    expect(at('@trav how much is a taxi to grace bay for all of us')).toContain('for the 3 of you');
  });

  it('every number in every line is a table figure or computed from one', () => {
    const allowed = new Set<string>(['2', '2026']);
    const dollars = (minor: number) => {
      const d = minor / 100;
      return `$${d % 1 === 0 ? String(d) : d.toFixed(2)}`;
    };
    for (const r of T.routes) {
      allowed.add(dollars(r.listedMinor));
      allowed.add(dollars(extraRiderFare(r, T).amountMinor));
      for (let n = 1; n <= 20; n++) {
        const t = typicalFare(r, n, T);
        if (t !== undefined) allowed.add(dollars(t.amountMinor));
      }
    }
    for (let n = 1; n <= 20; n++) allowed.add(String(n));
    const asks = [
      '@trav how much is a taxi to grace bay',
      '@trav how much is a taxi to turtle cove',
      '@trav how much is a taxi to chalk sound',
      '@trav how much is a taxi to blue haven',
      '@trav how expensive are taxis here',
      '@trav get us a ride',
      '@trav call us a taxi to blue haven',
      '@trav want an uber',
      '@trav how do we get around',
      '@trav how much is a taxi to long bay',
    ];
    for (const a of asks)
      for (let n = 1; n <= 14; n++)
        for (const extra of [{}, { kids: true }, { free: 1 }])
          for (const lane of ['group', 'dm'] as const) {
            const line = reply(a, riders(n, extra), lane);
            for (const x of numbers(line)) expect(allowed.has(x.replace(/[.,]$/u, ''))).toBe(true);
          }
  });

  it('every line passes the voice lint (strict proper nouns), the family-pot screen, and avoids family-screen words', () => {
    const lines = [
      ...[1, 2, 3, 4, 5, 12, 14].flatMap((n) =>
        [
          '@trav how much is a taxi to blue haven',
          '@trav how expensive are taxis here',
          '@trav book an uber',
          '@trav want an uber',
          '@trav call us a taxi to blue haven',
          // T-293: was "how do we get to long bay" (now the directions answer)
          '@trav how much is a taxi to long bay',
          '@trav how do we get from the airport to chalk sound',
          '@trav how do we get around',
        ].flatMap((a) =>
          (['group', 'dm'] as const).map((lane) =>
            reply(a, riders(n, { kids: true, free: 1 }), lane),
          ),
        ),
      ),
      noTableText('Barcelona'),
      noTableText(''),
    ];
    for (const l of lines) {
      expect(safety.lintVoice(l, { kind: 'reply', properNouns: PROPER }).violations).toEqual([]);
      expect(l).not.toMatch(
        /\b(?:bars?|shots?|rounds?|punch|clubs?|drinks?|alcohol|nightlife)\b/iu,
      );
      // a family pot (T-226) never cuts a sentence of it as a share
      expect(screenFamilyPotDebt(l, NAMES)).toEqual({ text: l, dropped: 0 });
    }
  });

  it('the model rule on a Provo trip names no figure', () => {
    const [rule] = ridesPromptRules(PROVO);
    expect(rule).toContain('no Uber or Lyft');
    expect(rule).toContain('never say a ride is booked, called or on its way');
    expect(numbers(rule!)).toEqual([]);
  });
});

describe('T-293 (QA Q4): a way-there ask names the airport to get a fare', () => {
  const ask = (text: string) => rideAskFor(text, NAMES)!;
  const reply = (text: string, r: RiderCount) => rideReply(ask(text), r, T)!;
  it('no start named, another start, the reverse leg, a remote beach: no rule line (the directions answer)', () => {
    for (const t of [
      '@trav how do we get to chalk sound',
      'trav how do we get to chalk sound',
      '@trav how do we get to grace bay?',
      "@trav what's the best way to get to turtle cove?",
      '@trav how do we get to chalk sound from grace bay?',
      '@trav how do we get from grace bay to chalk sound',
      '@trav how do we get to the airport',
      '@trav how do we get to long bay',
      '@trav how can we get over to blue haven for the 4 of us',
    ]) {
      const a = ask(t);
      expect(a.kind, t).toBe('get_there');
      expect(rideReply(a, riders(4), T), t).toBeUndefined();
      expect(
        rideTurnText(a, { trip: PROVO, going: [{}, {}, {}, {}], now: NOW }),
        t,
      ).toBeUndefined();
    }
  });

  it('"from the airport to <listed leg>" keeps the fare line, byte for byte as before', () => {
    expect(reply('@trav how do we get from the airport to chalk sound', riders(4))).toBe(
      `${APPS}\nairport to Chalk Sound for the 4 of you: typically $72 ($36 for two, $18 per extra rider)\n${TAIL}`,
    );
    expect(reply('@trav how do we get to grace bay from pls', riders(2))).toBe(
      `${APPS}\nairport to Grace Bay for the 2 of you: typically $28\n${TAIL}`,
    );
  });

  it('fare, app and action asks with a listed leg are unchanged', () => {
    expect(reply('@trav how much is a cab to grace bay', riders(4))).toContain(
      'airport to Grace Bay for the 4 of you: typically $56',
    );
    expect(reply('@trav what does a cab cost to chalk sound', riders(4))).toContain(
      'airport to Chalk Sound for the 4 of you: typically $72',
    );
    expect(reply('@trav should we get a taxi to grace bay', riders(4))).toContain('typically $56');
    expect(reply('@trav call us a taxi to chalk sound', riders(4))).toContain('typically $72');
  });

  it('"taxi to chalk sound?" is not a ride ask at all', () => {
    expect(rideAskFor('@trav taxi to chalk sound?', NAMES)).toBeUndefined();
    expect(rideAskFor('taxi to chalk sound?', NAMES)).toBeUndefined();
  });

  it('stayRoute: the one listed leg named in the trip lodging, else none', () => {
    expect(stayRoute(['the villa', 'Grace Bay Road, Providenciales'], T)?.id).toBe('grace_bay');
    expect(stayRoute(['Turtle Cove Inn'], T)?.id).toBe('turtle_cove');
    expect(stayRoute(['Chalk Sound Drive'], T)?.id).toBe('chalk_sound');
    expect(stayRoute([], T)).toBeUndefined();
    expect(stayRoute(['Long Bay Hills'], T)).toBeUndefined();
    expect(stayRoute(['between Grace Bay and Turtle Cove'], T)).toBeUndefined();
    // whole words only
    expect(stayRoute(['Gracebay Villas'], T)).toBeUndefined();
  });

  it('"from the airport to the villa": the stay\'s listed leg, only when the lodging places it', () => {
    const villa = ask('@trav how do we get from the airport to the villa?');
    expect(villa).toMatchObject({ kind: 'get_there', to: 'the villa', from: 'the airport' });
    const stays = ['the villa', 'Grace Bay Road, Providenciales'];
    expect(rideReply(villa, riders(4), T, { stays })).toBe(
      `${APPS}\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider)\n${TAIL}`,
    );
    // the lodging's own name is the stay too
    expect(
      rideReply(ask('@trav how much is a taxi to the grace bay club'), riders(2), T, {
        stays: ['Grace Bay Club', 'Grace Bay Road'],
      }),
    ).toContain('airport to Grace Bay for the 2 of you: typically $28');
    // T-321: no lodging, or the stay no single listed leg places: one question, never a row
    for (const s of [[], ['between Grace Bay and Turtle Cove'], ['Sandpiper Key']])
      expect(rideReply(villa, riders(4), T, { stays: s })).toBe(STAY_Q);
    // a stay on a remote beach: a way-there ask with no figure is the directions answer
    expect(rideReply(villa, riders(4), T, { stays: ['Long Bay Hills'] })).toBeUndefined();
    // a stay as the start is not resolved: no row is guessed
    expect(
      rideReply(ask('@trav how much is a taxi from the villa to chalk sound'), riders(4), T, {
        stays,
      }),
    ).toBeUndefined();
    // a place that is not a stay is never read as one
    expect(
      rideReply(ask('@trav how much is a taxi to the hospital'), riders(4), T, { stays }),
    ).toBeUndefined();
    // the lazy input: read once, on a trip with a table
    let reads = 0;
    const lazy = () => {
      reads++;
      return stays;
    };
    expect(
      rideTurnText(villa, { trip: PROVO, going: [{}, {}], now: NOW, stays: lazy })?.text,
    ).toContain('airport to Grace Bay for the 2 of you');
    expect(reads).toBe(1);
  });

  // T-293 r2 (review #1): only the group's own stay resolves; anyone else's place never does
  const VILLA_TRIP = ['the villa', 'Grace Bay Road, Providenciales'];
  const HOTEL_TRIP = ['Grace Bay Hotel', 'Grace Bay Road, Providenciales'];
  const OTHERS = [
    "@trav how much is a taxi to grandma's house",
    "@trav how much is a cab to henry's house",
    '@trav how much is a taxi to your place',
    "@trav how much is a taxi to my brother's house",
    "@trav how much is a taxi to someone's apartment",
    '@trav how much is a taxi to the hostel',
    '@trav call us a taxi to the hotel',
  ];

  it("r2 #1: anyone else's place, or a lodging word the stay is not, is never the stay", () => {
    for (const t of OTHERS) {
      const a = ask(t);
      expect(a, t).toBeDefined();
      // T-321: "the hostel" / "the hotel" with no lodging known is the one question
      const main = rideReply(a, riders(4), T);
      if (/the (?:hostel|hotel)$/u.test(t)) expect(main, t).toContain(STAY_Q);
      else expect(main, t).toBeUndefined();
      expect(rideReply(a, riders(4), T, { stays: VILLA_TRIP }), t).toBeUndefined();
      expect(
        rideTurnText(a, {
          trip: PROVO,
          going: [{}, {}, {}, {}],
          now: NOW,
          stays: () => VILLA_TRIP,
        }),
        t,
      ).toBeUndefined();
    }
    // on a hotel trip, "the hotel" is the group's own stay; the others still are not
    expect(
      rideReply(ask('@trav call us a taxi to the hotel'), riders(4), T, { stays: HOTEL_TRIP }),
    ).toBe(
      `i can't book rides. no Uber or Lyft here, call a taxi\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider)\n${TAIL}`,
    );
    for (const t of OTHERS.filter((x) => !x.endsWith('the hotel')))
      expect(rideReply(ask(t), riders(4), T, { stays: HOTEL_TRIP }), t).toBeUndefined();
  });

  it("isOwnStay: the/our/my + the kind of stay the lodging is, or the lodging's own string", () => {
    for (const p of ['the villa', 'our villa', 'my villa', 'the grace bay road, providenciales'])
      expect(isOwnStay(p, VILLA_TRIP), p).toBe(true);
    for (const p of [
      'the hotel',
      'our resort',
      'my hotel',
      'the inn',
      'grace bay hotel',
      'the grace bay hotel',
    ])
      expect(isOwnStay(p, HOTEL_TRIP), p).toBe(true);
    for (const p of [
      'the hotel',
      'our resort',
      'the hostel',
      'our airbnb',
      "grandma's house",
      "henry's house",
      'your place',
      'your villa',
      'his villa',
      'their villa',
      "my brother's house",
      "someone's apartment",
      'my place',
      'the place',
      'the stay',
      'home',
      'providenciales',
      'grace bay road',
      'the',
      '',
    ])
      expect(isOwnStay(p, VILLA_TRIP), p).toBe(false);
    expect(isOwnStay('the villa', HOTEL_TRIP)).toBe(false);
    expect(isOwnStay('the villa', [])).toBe(false);
    expect(isOwnStay('our airbnb', ['Airbnb on Chalk Sound Drive'])).toBe(true);
  });

  it('r2 #2: the offline directions line passes the voice lint and names no app, figure or link', () => {
    expect(DIRECTIONS_OFFLINE_TEXT).toBe(
      "i can't look up the way there right now. a maps app from where you are will have it",
    );
    expect(
      safety.lintVoice(DIRECTIONS_OFFLINE_TEXT, { kind: 'reply', properNouns: PROPER }).violations,
    ).toEqual([]);
    expect(DIRECTIONS_OFFLINE_TEXT).not.toMatch(/\d|https?:|uber|lyft|tab/iu);
  });
});

describe('T-321 (QA Q19): "the hotel" / "our hotel" / "our place" is the group\'s stay on Provo', () => {
  const ask = (text: string) => rideAskFor(text, NAMES)!;
  /** QA H5: the stay is a resort whose name has no lodging word. */
  const GRACE_BAY_CLUB = ['Grace Bay Club', 'Grace Bay Road, Providenciales'];
  const FARE_4 = `${APPS}\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider)\n${TAIL}`;
  const turn = (text: string, stays: readonly string[], blocked = false) =>
    rideTurnText(ask(text), {
      trip: PROVO,
      going: [{}, {}, {}, {}],
      now: NOW,
      stays: () => stays,
      ...(blocked ? { blockedPlace: familyBlockedDestination } : {}),
    });

  it('isStayPhrase: the/our/my + a lodging word, "our place", "where we\'re staying"; nobody else\'s', () => {
    for (const p of [
      'the hotel',
      'our hotel',
      'my hotel',
      'the airbnb',
      'our airbnb',
      'the villa',
      'the resort',
      'the apartment',
      'our place',
      'our stay',
      "where we're staying",
      'where we are staying',
    ])
      expect(isStayPhrase(p), p).toBe(true);
    for (const p of [
      'the place',
      'my place',
      'your place',
      'the stay',
      'home',
      "grandma's house",
      'your hotel',
      'his villa',
      'grace bay',
      'the hotel bar',
      '',
    ])
      expect(isStayPhrase(p), p).toBe(false);
  });

  it('isOwnStay: a lodging with no kind word takes any stay word; "our place" is always ours', () => {
    for (const p of ['the hotel', 'our hotel', 'the airbnb', 'our resort', 'our place'])
      expect(isOwnStay(p, GRACE_BAY_CLUB), p).toBe(true);
    for (const p of ['our place', 'our stay', "where we're staying"])
      expect(isOwnStay(p, ['the villa', 'Grace Bay Road']), p).toBe(true);
    // the T-293 r2 rule stands: a stay word the lodging is not is someone else's
    expect(isOwnStay('the hotel', ['the villa', 'Grace Bay Road'])).toBe(false);
    expect(isOwnStay('our airbnb', ['Grace Bay Hotel'])).toBe(false);
    // no lodging known: nothing is the stay
    for (const p of ['the hotel', 'our place', "where we're staying"])
      expect(isOwnStay(p, []), p).toBe(false);
    expect(isOwnStay('our place', ['', ' '])).toBe(false);
  });

  it("yourStay: said back from the member's own stay word only", () => {
    expect(yourStay('the hotel')).toBe('your hotel');
    expect(yourStay('our airbnb')).toBe('your airbnb');
    expect(yourStay('our place')).toBe('your place');
    expect(yourStay("where we're staying")).toBe('your place');
    expect(yourStay('hotel avenida palace')).toBe('your place');
  });

  it('QA H5 repro: with the stay known (Grace Bay Club), "our hotel" gets the Grace Bay fare', () => {
    for (const t of [
      '@trav how much is a taxi from the airport to our hotel?',
      '@trav how much is a taxi from the airport to the hotel',
      '@trav how much is a taxi from the airport to the hotel for the 4 of us',
      '@trav how much is a taxi to our place',
      "@trav how much is a taxi to where we're staying",
      '@trav how do we get from the airport to the hotel?',
    ]) {
      const r = turn(t, GRACE_BAY_CLUB);
      expect(r?.text, t).toBe(FARE_4);
      expect(r?.note, t).toMatch(/^rides:/u);
    }
    // and an ask to act: the can't-book line first
    expect(turn('@trav call us a taxi to the airbnb', GRACE_BAY_CLUB)?.text).toBe(
      `i can't book rides. no Uber or Lyft here, call a taxi\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider)\n${TAIL}`,
    );
  });

  it('no stay known, or a stay no single listed leg places: one question, no figure, no guess', () => {
    for (const stays of [[], ['Sandpiper Key'], ['between Grace Bay and Turtle Cove']])
      for (const t of [
        '@trav how much is a taxi from the airport to the hotel',
        '@trav how much is a taxi to our place for the 4 of us',
        '@trav how do we get from the airport to our hotel?',
      ]) {
        const r = turn(t, stays);
        expect(r?.text, `${t} ${JSON.stringify(stays)}`).toBe(STAY_Q);
        expect(r?.text).not.toMatch(/\$\d/u);
      }
    expect(turn('@trav call us a taxi to the hotel', [])?.text).toBe(
      `i can't book rides. no Uber or Lyft here, call a taxi\n${STAY_Q}`,
    );
    // a way-there ask with no start stays the directions answer (T-293)
    expect(turn('@trav how do we get to the hotel?', [])).toBeUndefined();
    expect(turn('@trav how do we get to the hotel?', GRACE_BAY_CLUB)).toBeUndefined();
    // the stay as the start: no listed leg starts there, so no row is guessed
    expect(turn('@trav how much is a taxi from the hotel to chalk sound', GRACE_BAY_CLUB)).toBe(
      undefined,
    );
  });

  it('r2 #4: a stay on a remote beach whose text also names a listed leg is never that leg', () => {
    const shore = ['The Shore Club', 'Long Bay Beach, near Grace Bay'];
    for (const t of [
      '@trav how much is a taxi from the airport to our hotel',
      '@trav how much is a taxi to the hotel',
    ])
      expect(turn(t, shore)?.text, t).toBe(
        `${APPS}\ni don't have a fare for that leg, and the remote beaches cost more. ask the driver or your hotel for the total before you get in`,
      );
  });

  it('a stay on a remote beach: no figure, said so', () => {
    expect(turn('@trav how much is a taxi to our place', ['Long Bay Hills villa'])?.text).toBe(
      `${APPS}\ni don't have a fare for that leg, and the remote beaches cost more. ask the driver or your hotel for the total before you get in`,
    );
  });

  it('family mode: a ride to a listed bar from "the hotel" is still no ride line at all', () => {
    for (const t of [
      "@trav how much is a taxi from the hotel to danny buoy's",
      "@trav how much is a taxi from the airport to danny buoy's",
      '@trav call us a taxi from our hotel to danny buoys',
    ]) {
      expect(ask(t), t).toBeDefined();
      expect(turn(t, GRACE_BAY_CLUB, true), t).toBeUndefined();
      expect(turn(t, [], true), t).toBeUndefined();
    }
  });

  it('the question passes the voice lint and carries no link, figure or address', () => {
    expect(safety.lintVoice(STAY_Q, { kind: 'reply', properNouns: PROPER }).violations).toEqual([]);
    expect(STAY_Q).not.toMatch(/\d|https?:|road|club/iu);
  });
});
