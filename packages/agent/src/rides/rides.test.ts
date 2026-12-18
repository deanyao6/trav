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
  noTableReply,
  rideAskFor,
  rideAskOf,
  rideReply,
  rideTurnText,
  ridesPromptRules,
  TCI_FARES,
  typicalFare,
  type RiderCount,
} from './index.js';
import { screenFamilyPotDebt } from '../outbound/familyPotScreen.js';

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
const PROPER = ['Uber', 'Lyft', 'Provo', 'Grace', 'Turtle', 'Chalk', 'Blue', 'Barcelona', 'Lisbon'];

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
  it('reads the destination and the origin against the table', () => {
    expect(legOf({ to: 'grace bay' }, T)).toEqual({ kind: 'route', route: route('grace_bay') });
    expect(legOf({ to: 'the grace bay resorts', from: 'the airport' }, T).kind).toBe('route');
    expect(legOf({}, T)).toEqual({ kind: 'example', route: route('grace_bay') });
    expect(legOf({ to: 'the airport' }, T)).toEqual({ kind: 'unknown', costsMore: false });
    expect(legOf({ to: 'chalk sound', from: 'grace bay' }, T)).toEqual({
      kind: 'unknown',
      costsMore: false,
    });
    expect(legOf({ to: 'long bay' }, T)).toEqual({ kind: 'unknown', costsMore: true });
    expect(legOf({ to: 'da conch shack' }, T)).toEqual({ kind: 'unknown', costsMore: false });
  });
});

/** Every number in a line, as written. */
const numbers = (s: string): string[] => s.match(/\$?\d[\d,.]*/gu) ?? [];

describe('lines', () => {
  const ask = (text: string) => rideAskFor(text, NAMES)!;

  it('Grace Bay for 2, 3, 4, 5 riders', () => {
    const lines = [2, 3, 4, 5].map((n) =>
      rideReply(ask('@trav how much is a taxi to grace bay'), riders(n), T),
    );
    expect(lines[0]).toBe(
      "no Uber or Lyft on Provo. it's taxis, no meters, priced per person\nairport to Grace Bay for the 2 of you: typically $28\nas of sep 2026. confirm the total with the driver before you get in",
    );
    expect(lines[1]).toContain(
      'airport to Grace Bay for the 3 of you: typically $42 ($28 for two, $14 per extra rider)',
    );
    expect(lines[2]).toContain(
      'for the 4 of you: typically $56 ($28 for two, $14 per extra rider)',
    );
    expect(lines[3]).toContain(
      'for the 5 of you: typically $70 ($28 for two, $14 per extra rider)',
    );
  });

  it('a family with a 15-year-old: she pays the full fare and the line says kids count', () => {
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
    const line = rideReply(ask('@trav how do we get to blue haven?'), fam, T);
    expect(line).toBe(
      "no Uber or Lyft on Provo. it's taxis, no meters, priced per person\nairport to Blue Haven for the 4 of you: typically $86 ($43 for two, $21.50 per extra rider, kids 2 and up count)\nas of sep 2026. confirm the total with the driver before you get in",
    );
  });

  it('a baby rides free and is not counted', () => {
    const line = rideReply(ask('@trav taxi fare to turtle cove'), riders(3, { free: 1 }), T);
    expect(line).toContain(
      'airport to Turtle Cove for the 3 of you: typically $24 ($16 for two, $8 per extra rider, under 2s free)',
    );
  });

  it('one rider: the listed two-person figure, no invented one-rider fare', () => {
    const line = rideReply(ask('@trav how much is a taxi to grace bay for me'), riders(1), T);
    expect(line).toContain(
      "airport to Grace Bay is listed at $28 for two (as of sep 2026). i don't have a one-rider fare, so confirm the total with the driver before you get in",
    );
  });

  it('no destination: the common leg as the example', () => {
    expect(rideReply(ask('@trav want an uber?'), riders(4), T)).toContain(
      'airport to Grace Bay for the 4 of you: typically $56',
    );
  });

  it('a leg with no figure says so and gives none', () => {
    for (const t of [
      '@trav how much is a taxi to the airport',
      '@trav how much is a taxi from grace bay to chalk sound',
      '@trav how do we get to da conch shack',
    ]) {
      const line = rideReply(ask(t), riders(4), T);
      expect(line).toContain(
        "i don't have a fare for that leg. ask the driver or your hotel for the total before you get in",
      );
      expect(numbers(line)).toEqual([]);
    }
    expect(rideReply(ask('@trav how do we get to long bay'), riders(4), T)).toContain(
      "i don't have a fare for that leg, and the remote beaches cost more.",
    );
  });

  it('get us a ride / book an uber: never booked, never on its way, no app link', () => {
    const line = rideReply(ask('@trav book an uber'), riders(4, { kids: true }), T);
    expect(line).toBe(
      "i can't book rides, nothing's on its way. no Uber or Lyft on Provo, call a taxi\nairport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up count)\nas of sep 2026. confirm the total with the driver before you get in",
    );
    expect(line).not.toMatch(
      /https?:|uber\.com|lyft\.com|is on (?:its|the) way|i booked|i've booked|booked ✅/iu,
    );
  });

  it('how do we get around: taxis or a rental car, no figure', () => {
    const line = rideReply(ask('@trav how do we get around?'), riders(4), T);
    expect(line).toBe(
      "no Uber or Lyft on Provo. it's taxis (no meters, they charge per person, call ahead) or a rental car, and you drive on the left",
    );
  });

  it('a trip with no table: a fare ask gets no figure; other asks keep their turn', () => {
    const bcn = { city: 'Barcelona', countryCode: 'ES', timeZone: 'Europe/Madrid' };
    expect(
      rideTurnText(ask('@trav how much is a taxi to the beach?'), {
        trip: bcn,
        going: [],
        now: NOW,
      }),
    ).toEqual({
      text: "i don't have taxi fares for Barcelona, so no figure from me. the driver or your hotel can tell you the total before you get in",
      note: 'rides:no_table',
    });
    expect(numbers(noTableReply('Barcelona'))).toEqual([]);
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

  it('the roster decides the party unless the line says it', () => {
    const going = [{ birthDate: '1970-03-22' }, { birthDate: '2011-09-08' }, {}];
    expect(
      rideTurnText(ask('@trav how much is a taxi to grace bay'), { trip: PROVO, going, now: NOW })
        ?.text,
    ).toContain(
      'for the 3 of you: typically $42 ($28 for two, $14 per extra rider, kids 2 and up count)',
    );
    expect(
      rideTurnText(ask('@trav how much is a taxi to grace bay for 5'), {
        trip: PROVO,
        going,
        now: NOW,
      })?.text,
    ).toContain('for the 5 of you: typically $70 ($28 for two, $14 per extra rider)\n');
    expect(
      rideTurnText(ask('@trav how much is a taxi to grace bay for all of us'), {
        trip: PROVO,
        going,
        now: NOW,
      })?.text,
    ).toContain('for the 3 of you');
  });

  it('every number in every line is a table figure or computed from one', () => {
    const allowed = new Set<string>(['2', '2026']);
    for (const r of T.routes)
      for (let n = 1; n <= 12; n++) {
        allowed.add(`$${String(r.listedMinor / 100)}`);
        const e = extraRiderFare(r, T).amountMinor / 100;
        allowed.add(`$${e % 1 === 0 ? String(e) : e.toFixed(2)}`);
        const t = typicalFare(r, n, T);
        if (t !== undefined) {
          const d = t.amountMinor / 100;
          allowed.add(`$${d % 1 === 0 ? String(d) : d.toFixed(2)}`);
        }
        allowed.add(String(n));
      }
    const asks = [
      '@trav how much is a taxi to grace bay',
      '@trav how much is a taxi to turtle cove',
      '@trav how much is a taxi to chalk sound',
      '@trav how much is a taxi to blue haven',
      '@trav get us a ride',
      '@trav how do we get around',
      '@trav how much is a taxi to long bay',
    ];
    for (const a of asks)
      for (let n = 1; n <= 12; n++)
        for (const extra of [{}, { kids: true }, { free: 1 }]) {
          const line = rideReply(ask(a), riders(n, extra), T);
          for (const x of numbers(line)) expect(allowed.has(x.replace(/[.,]$/u, ''))).toBe(true);
        }
  });

  it('every line passes the voice lint (strict proper nouns), the family-pot screen, and avoids family-screen words', () => {
    const lines = [
      ...[1, 2, 3, 4, 5, 12].flatMap((n) =>
        [
          '@trav how much is a taxi to blue haven',
          '@trav book an uber',
          '@trav call us a taxi to blue haven',
          '@trav how do we get to long bay',
          '@trav how do we get around',
        ].map((a) => rideReply(ask(a), riders(n, { kids: true, free: 1 }), T)),
      ),
      noTableReply('Barcelona'),
      noTableReply(''),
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
