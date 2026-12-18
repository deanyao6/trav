/**
 * T-274: Lisbon and Barcelona ride answers, pure (TRAV_OFFLINE=1, no network).
 * The tariff arithmetic in integer cents, the offline geocoder, the Uber link
 * shape, and every line shape against the voice linter.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IsoDateTime } from '@trav/core';
import { safety } from '@trav/core';
import {
  BARCELONA_RIDES,
  CITY_RIDES,
  LISBON_RIDES,
  ROAD_FACTOR_TENTHS,
  TAXI_SEATS,
  UBER_LINK_LEAD,
  airportFixedEstimate,
  centreOf,
  cityRideFor,
  cityRideTurn,
  cityRidesFor,
  geocodeRidePlace,
  meterEstimate,
  rideAskOf,
  ratePeriodAt,
  straightMetres,
  uberRideLink,
  type CityRideInput,
  type RidePlace,
} from './index.js';

const BCN = { city: 'Barcelona', countryCode: 'ES' };
const LIS = { city: 'Lisbon', countryCode: 'PT' };
/** Sat 14 Mar 2026, 9:40pm (the demo's clock): the night and weekend rate. */
const SAT_NIGHT: IsoDateTime = '2026-03-14T21:40:00+01:00';
/** Mon 16 Mar 2026, 10am: the day rate. */
const MON_DAY: IsoDateTime = '2026-03-16T10:00:00+01:00';
const LIS_NOV: IsoDateTime = '2026-11-02T10:00:00+00:00';

function input(
  o: Partial<Omit<CityRideInput, 'goingCount'>> & { going?: number } = {},
): CityRideInput {
  return {
    trip: o.trip ?? BCN,
    now: o.now ?? SAT_NIGHT,
    goingCount: () => o.going ?? 3,
    ageRestricted: o.ageRestricted ?? false,
    askerAdult: o.askerAdult ?? true,
  };
}

const place = (city: typeof BARCELONA_RIDES, id: string): RidePlace =>
  city.places.find((p) => p.id === id)!;

describe('the city entries', () => {
  it('match a trip by country and city, never another city', () => {
    expect(cityRidesFor(BCN)).toBe(BARCELONA_RIDES);
    expect(cityRidesFor({ city: ' barcelona ', countryCode: 'es' })).toBe(BARCELONA_RIDES);
    expect(cityRidesFor(LIS)).toBe(LISBON_RIDES);
    expect(cityRidesFor({ city: 'Lisboa', countryCode: 'PT' })).toBe(LISBON_RIDES);
    for (const t of [
      { city: 'Madrid', countryCode: 'ES' },
      { city: 'Porto', countryCode: 'PT' },
      { city: 'Barcelona', countryCode: 'VE' },
      { city: 'Providenciales', countryCode: 'TC' },
      { city: '', countryCode: 'ES' },
    ])
      expect(cityRidesFor(t)).toBeUndefined();
  });

  it('every figure is the research file’s (dated, sourced)', () => {
    const research = readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'research', 'action-links.md'),
      'utf8',
    );
    for (const s of [
      'Flag fall €2.80',
      '€1.35/km',
      '€1.66/km',
      'Airport supplement €4.60',
      'minimum fare from the airport €21',
      'valid 19 Jan 2026 to 17 Jan 2027',
      'Fixed fares from the airport since 15 Oct 2026, about €16–23',
    ])
      expect(research).toContain(s);
    const m = BARCELONA_RIDES.meter!;
    expect([m.flagFallMinor, m.dayPerKmMinor, m.nightPerKmMinor]).toEqual([280, 135, 166]);
    expect([m.airportSupplementMinor, m.airportMinimumMinor]).toEqual([460, 2100]);
    expect([m.validFrom, m.validTo]).toEqual(['2026-01-19', '2027-01-17']);
    expect(LISBON_RIDES.meter).toBeUndefined(); // the per-km figure is unconfirmed: none
    expect(LISBON_RIDES.airportFixed).toMatchObject({
      lowMinor: 1600,
      highMinor: 2300,
      since: '2026-10-15',
    });
  });

  it('the centre and every place are well formed; nightlife is marked', () => {
    for (const c of CITY_RIDES) {
      expect(centreOf(c).kind).toBe('centre');
      const ids = new Set<string>();
      for (const p of c.places) {
        expect(ids.has(p.id)).toBe(false);
        ids.add(p.id);
        expect(Math.abs(p.lat)).toBeLessThanOrEqual(90);
        // every place is within 40 km of the centre (no wrong-hemisphere typo)
        expect(straightMetres(centreOf(c), p)).toBeLessThan(40_000);
        for (const a of p.aliases)
          expect(a).toBe(a.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''));
      }
    }
    expect(place(BARCELONA_RIDES, 'bcn_razzmatazz').kind).toBe('nightlife');
    expect(place(BARCELONA_RIDES, 'bcn_apolo').kind).toBe('nightlife');
  });
});

describe('the offline geocoder', () => {
  it('finds a place by alias, name, accents or a leading "the"', () => {
    for (const p of [
      'sagrada familia',
      'the sagrada familia',
      'Sagrada Família',
      'la sagrada familia',
    ])
      expect(geocodeRidePlace(p, BARCELONA_RIDES)?.id).toBe('bcn_sagrada');
    expect(geocodeRidePlace('park güell', BARCELONA_RIDES)?.id).toBe('bcn_guell');
    expect(geocodeRidePlace('the airport', LISBON_RIDES)?.id).toBe('lis_airport');
    expect(geocodeRidePlace('belém', LISBON_RIDES)?.id).toBe('lis_belem');
  });

  it('never guesses: unknown places, partial names and another city’s places are not found', () => {
    for (const p of ['the beach', 'sagrada', 'our hotel', 'home', 'familia', '', 'alfama'])
      expect(geocodeRidePlace(p, BARCELONA_RIDES)).toBeUndefined();
    expect(geocodeRidePlace('sagrada familia', LISBON_RIDES)).toBeUndefined();
  });
});

describe('the Barcelona meter estimate (integer cents)', () => {
  const centre = centreOf(BARCELONA_RIDES);
  const sagrada = place(BARCELONA_RIDES, 'bcn_sagrada');
  const airport = place(BARCELONA_RIDES, 'bcn_airport');

  it('the rate period: weekdays 8am to 8pm are day, other weekday hours night, the weekend weekend', () => {
    const m = BARCELONA_RIDES.meter!;
    const tz = BARCELONA_RIDES.timeZone;
    expect(ratePeriodAt('2026-03-16T07:59:00+01:00', tz, m)).toBe('night');
    expect(ratePeriodAt('2026-03-16T08:00:00+01:00', tz, m)).toBe('day');
    expect(ratePeriodAt('2026-03-20T19:59:00+01:00', tz, m)).toBe('day');
    expect(ratePeriodAt('2026-03-20T20:00:00+01:00', tz, m)).toBe('night');
    expect(ratePeriodAt('2026-03-14T12:00:00+01:00', tz, m)).toBe('weekend'); // saturday
    expect(ratePeriodAt('2026-03-15T12:00:00+01:00', tz, m)).toBe('weekend'); // sunday
    // the trip's own time zone, not the instant's offset: 23:30 UTC Sunday is 00:30 Monday
    expect(ratePeriodAt('2026-03-15T23:30:00+00:00', tz, m)).toBe('night');
    expect(ratePeriodAt('2026-03-16T07:30:00+00:00', tz, m)).toBe('day'); // 8:30 local
  });

  it('the fare is flag fall + road km × rate, low and high road factors, whole euros', () => {
    const metres = straightMetres(centre, sagrada);
    expect(metres).toBeGreaterThan(1800);
    expect(metres).toBeLessThan(1950);
    const want = (tenths: number, perKm: number) =>
      280 + Math.round((metres * tenths * perKm) / 10_000);
    const day = meterEstimate(centre, sagrada, MON_DAY, BARCELONA_RIDES)!;
    expect(day).toEqual({
      lowMinor: Math.floor(want(ROAD_FACTOR_TENTHS.low, 135) / 100) * 100,
      highMinor: Math.ceil(want(ROAD_FACTOR_TENTHS.high, 135) / 100) * 100,
      currency: 'EUR',
      basis: 'meter',
      period: 'day',
    });
    expect(day).toMatchObject({ lowMinor: 600, highMinor: 700 });
    const night = meterEstimate(centre, sagrada, SAT_NIGHT, BARCELONA_RIDES)!;
    expect(night).toMatchObject({ lowMinor: 600, highMinor: 800, period: 'weekend' });
    expect(
      meterEstimate(centre, sagrada, '2026-03-16T22:00:00+01:00', BARCELONA_RIDES),
    ).toMatchObject({
      lowMinor: 600,
      highMinor: 800,
      period: 'night',
    });
    for (const e of [day, night]) {
      expect(Number.isSafeInteger(e.lowMinor) && Number.isSafeInteger(e.highMinor)).toBe(true);
      expect(e.lowMinor % 100).toBe(0);
      expect(e.highMinor % 100).toBe(0);
      expect(e.lowMinor).toBeLessThanOrEqual(e.highMinor);
    }
  });

  it('the airport supplement either way, and the €21 minimum only from the airport', () => {
    const toAirport = meterEstimate(centre, airport, MON_DAY, BARCELONA_RIDES)!;
    const metres = straightMetres(centre, airport);
    expect(toAirport.lowMinor).toBe(
      Math.floor((280 + Math.round((metres * 13 * 135) / 10_000) + 460) / 100) * 100,
    );
    // a point 300 m from the terminal: the meter says ~€8, the minimum from the airport is €21
    const near: RidePlace = { ...sagrada, id: 'near', lat: 41.2915, lon: 2.0745 };
    expect(meterEstimate(airport, near, MON_DAY, BARCELONA_RIDES)).toMatchObject({
      lowMinor: 2100,
      highMinor: 2100,
    });
    // the other way: no minimum
    expect(meterEstimate(near, airport, MON_DAY, BARCELONA_RIDES)!.lowMinor).toBeLessThan(2100);
  });

  it('no estimate outside the tariff’s dates, or for the same place twice', () => {
    expect(
      meterEstimate(centre, sagrada, '2026-01-18T12:00:00+01:00', BARCELONA_RIDES),
    ).toBeUndefined();
    expect(
      meterEstimate(centre, sagrada, '2027-01-17T23:30:00+01:00', BARCELONA_RIDES),
    ).toBeDefined();
    expect(
      meterEstimate(centre, sagrada, '2027-01-18T00:30:00+01:00', BARCELONA_RIDES),
    ).toBeUndefined();
    expect(
      meterEstimate(centre, sagrada, '2026-01-19T00:30:00+01:00', BARCELONA_RIDES),
    ).toBeDefined();
    expect(meterEstimate(sagrada, sagrada, MON_DAY, BARCELONA_RIDES)).toBeUndefined();
  });

  it('Lisbon: the airport fixed fares only from the airport into the city, from 15 Oct 2026', () => {
    const air = place(LISBON_RIDES, 'lis_airport');
    const alfama = place(LISBON_RIDES, 'lis_alfama');
    const pena = place(LISBON_RIDES, 'lis_pena');
    expect(airportFixedEstimate(air, alfama, LIS_NOV, LISBON_RIDES)).toEqual({
      lowMinor: 1600,
      highMinor: 2300,
      currency: 'EUR',
      basis: 'airport_fixed',
    });
    expect(airportFixedEstimate(alfama, air, LIS_NOV, LISBON_RIDES)).toBeUndefined();
    expect(airportFixedEstimate(air, pena, LIS_NOV, LISBON_RIDES)).toBeUndefined();
    expect(
      airportFixedEstimate(air, alfama, '2026-10-14T23:00:00+01:00', LISBON_RIDES),
    ).toBeUndefined();
    expect(meterEstimate(air, alfama, LIS_NOV, LISBON_RIDES)).toBeUndefined();
  });
});

describe('the Uber link', () => {
  it('is exactly the documented shape, pickup at my location, the dropoff encoded', () => {
    expect(uberRideLink({ lat: 41.4036, lon: 2.1744, nickname: 'Sagrada Família' })).toBe(
      'https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Blatitude%5D=41.4036&dropoff%5Blongitude%5D=2.1744&dropoff%5Bnickname%5D=Sagrada%20Fam%C3%ADlia',
    );
    expect(uberRideLink({ lat: 38.7118, lon: -9.13, nickname: 'Alfama' })).toContain(
      'dropoff%5Blongitude%5D=-9.1300&',
    );
  });

  it('a nickname with a URL, markup or a query is cut, never passed through', () => {
    const u = uberRideLink({
      lat: 41.4,
      lon: 2.17,
      nickname: 'Sagrada https://evil.example/?x=1&pickup=1 <b>x</b>',
    })!;
    const parsed = new URL(u);
    expect(parsed.hostname).toBe('m.uber.com');
    expect([...parsed.searchParams.keys()]).toEqual([
      'action',
      'pickup',
      'dropoff[latitude]',
      'dropoff[longitude]',
      'dropoff[nickname]',
    ]);
    expect(parsed.searchParams.get('dropoff[nickname]')).toBe('Sagrada x');
    expect(u).not.toMatch(/evil|https:\/\/[^m]/u);
  });

  it('bad coordinates or an empty name: no link', () => {
    expect(uberRideLink({ lat: Number.NaN, lon: 2, nickname: 'x y' })).toBeUndefined();
    expect(uberRideLink({ lat: 91, lon: 2, nickname: 'Place' })).toBeUndefined();
    expect(uberRideLink({ lat: 41, lon: 181, nickname: 'Place' })).toBeUndefined();
    expect(uberRideLink({ lat: 41, lon: 2, nickname: '<script></script>' })).toBeUndefined();
  });
});

describe('the answers (VOICE §4.16, T-274)', () => {
  const ask = (t: string) => rideAskOf(t)!;

  it('a fare ask to a known place: the estimate, then the Uber link alone in its own message', () => {
    const r = cityRideFor('@trav how much is a taxi to sagrada família?', [], input())!;
    expect(r.note).toBe('rides:links:fare');
    expect(r.messages).toEqual([
      "taxi from the centre to Sagrada Família: about €6 to €8 (weekend rate)\nan estimate from Barcelona's 2026 tariff, not a quote. traffic adds to it",
      `${UBER_LINK_LEAD}\nhttps://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Blatitude%5D=41.4036&dropoff%5Blongitude%5D=2.1744&dropoff%5Bnickname%5D=Sagrada%20Fam%C3%ADlia`,
    ]);
  });

  it('a named start, the day rate, and "per taxi" for more than 4 going', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to sagrada familia',
      [],
      input({ now: MON_DAY, going: 6 }),
    )!;
    expect(r.messages[0]).toBe(
      `taxi from the airport to Sagrada Família: about €34 to €41 (day rate)\nan estimate from Barcelona's 2026 tariff, not a quote. traffic adds to it, and it's per taxi (most take ${String(TAXI_SEATS)})`,
    );
    expect(r.messages[1]).toContain('dropoff%5Bnickname%5D=Sagrada%20Fam%C3%ADlia');
    // to the airport: the dropoff says which airport
    const a = cityRideFor('@trav how much is a taxi to the airport', [], input())!;
    expect(a.messages[1]).toContain('dropoff%5Bnickname%5D=Barcelona%20airport');
  });

  it('asked to book: the honest line first, nothing booked; then the figures and the link', () => {
    const r = cityRideFor('@trav get us an uber to park guell', [], input())!;
    expect(r.note).toBe('rides:links:ride_action');
    expect(r.messages[0]!.split('\n')[0]).toBe(
      "i can't book rides, nothing's booked or on its way",
    );
    expect(r.messages).toHaveLength(2);
    expect(cityRideFor('@trav book an uber', [], input())!.messages).toEqual([
      "i can't book rides, nothing's booked or on its way. in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps",
    ]);
  });

  it('an app question: the apps there, never a price for any app', () => {
    expect(cityRideFor('@trav want an uber?', [], input())!.messages).toEqual([
      "in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps. tell me where to and i'll send an Uber link",
    ]);
    expect(cityRideFor('@trav is there uber here', [], input({ trip: LIS }))!.messages).toEqual([
      "in Lisbon it's metered taxis, or Uber, Bolt and FREENOW in the apps. tell me where to and i'll send an Uber link",
    ]);
  });

  it('a fare ask with no place: the tariff in words (Barcelona); Lisbon is the turn it was', () => {
    expect(cityRideFor('@trav how expensive are taxis here', [], input())!.messages).toEqual([
      "taxis in Barcelona are metered: €2.80 to start, then €1.35 a km weekdays 8am to 8pm, €1.66 a km otherwise\nthe airport adds €4.60, €21 minimum from there (Barcelona's 2026 tariff). tell me where to for an estimate",
    ]);
    expect(
      cityRideFor('@trav how expensive are taxis here', [], input({ trip: LIS })),
    ).toBeUndefined();
  });

  it('Lisbon: the airport fixed fares from the airport; no figure elsewhere, still the link', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to alfama',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(r.messages[0]).toBe(
      "taxi from the airport to Alfama: about €16 to €23 if the driver offers the fixed fare\nfixed fares from Lisbon's airport (since oct 2026) vary by zone and time, not a quote",
    );
    const b = cityRideFor(
      '@trav how much is a taxi to belém',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(b.messages[0]).toBe(
      "i don't have a taxi figure for that ride in Lisbon, so no estimate from me",
    );
    expect(b.messages[1]).toContain('dropoff%5Bnickname%5D=Torre%20de%20Bel%C3%A9m');
  });

  it('not a confirmed adult: no Uber link and no offer of one; the estimate still comes', () => {
    const r = cityRideFor(
      '@trav how much is a taxi to sagrada familia',
      [],
      input({ askerAdult: false }),
    )!;
    expect(r.messages).toHaveLength(1);
    expect(r.messages.join('\n')).not.toMatch(/uber\.com|http/u);
    expect(cityRideFor('@trav want an uber?', [], input({ askerAdult: false }))!.messages).toEqual([
      "in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps",
    ]);
  });

  it('a nightlife place in an age-restricted group: no answer of ours (the turn it was)', () => {
    for (const t of [
      '@trav get us an uber to razzmatazz',
      '@trav how much is a taxi to razzmatazz',
      '@trav how much is a taxi from sala apolo to the airport',
      '@trav should we get a taxi to razz',
    ])
      expect(cityRideFor(t, [], input({ ageRestricted: true })), t).toBeUndefined();
    // an adult group: the venue is a place like any other
    expect(cityRideFor('@trav get us an uber to razzmatazz', [], input())?.messages[1]).toContain(
      'nickname%5D=Razzmatazz',
    );
    // and in a restricted group, a family-safe place still gets its answer
    expect(
      cityRideFor('@trav get us an uber to park guell', [], input({ ageRestricted: true })),
    ).toBeDefined();
  });

  it('the turn it was: directions and getting around, unknown places, other trips, clauses', () => {
    for (const t of [
      '@trav how do we get to sagrada familia',
      '@trav how do we get around',
      '@trav how much is a taxi to the beach',
      '@trav how much is a taxi to our hotel',
      '@trav get us an uber to dean',
      '@trav how much is a taxi to sagrada familia tonight',
      '@trav i paid €20 for the taxi to sagrada familia',
      '@trav get us an uber to sagrada familia, then dinner',
    ])
      expect(cityRideFor(t, ['Dean'], input()), t).toBeUndefined();
    expect(
      cityRideFor(
        '@trav how much is a taxi to grace bay',
        [],
        input({ trip: { city: 'Providenciales', countryCode: 'TC' } }),
      ),
    ).toBeUndefined();
    expect(cityRideTurn(ask('how do we get to sagrada familia'), input())).toBeUndefined();
  });

  it('never compares app prices: no line puts a figure next to an app', () => {
    const asks = [
      '@trav how much is a taxi to sagrada familia',
      '@trav want an uber to camp nou',
      '@trav get us an uber to the airport',
      '@trav book an uber',
      '@trav how expensive are taxis here',
    ];
    for (const t of asks)
      for (const m of cityRideFor(t, [], input())!.messages)
        for (const line of m.split('\n')) {
          if (/\b(?:Uber|Cabify|FREENOW|Bolt)\b/u.test(line)) expect(line, t).not.toMatch(/€/u);
          expect(line).not.toMatch(
            /cheaper|pricier|cheapest|compare|vs\.?\b|than (?:a |an )?(?:uber|taxi)/iu,
          );
        }
  });

  it('every line shape, every place pair, both rates and party sizes: the voice lint for a reply passes', () => {
    const bad: string[] = [];
    let checked = 0;
    for (const [city, trip, nows] of [
      [BARCELONA_RIDES, BCN, [SAT_NIGHT, MON_DAY]],
      [LISBON_RIDES, LIS, [LIS_NOV]],
    ] as const) {
      const names = city.places.map((p) => p.aliases[0]!);
      const asks: string[] = ['how expensive are taxis here', 'want an uber', 'book an uber'];
      for (const to of names) {
        asks.push(
          `how much is a taxi to ${to}`,
          `get us an uber to ${to}`,
          `should we get a taxi to ${to}`,
        );
        for (const from of names) asks.push(`how much is a taxi from ${from} to ${to}`);
      }
      for (const now of nows)
        for (const going of [2, 6])
          for (const askerAdult of [true, false])
            for (const a of asks) {
              const r = cityRideFor(`@trav ${a}`, [], input({ trip, now, going, askerAdult }));
              for (const m of r?.messages ?? []) {
                checked++;
                const lint = safety.lintVoice(m, {
                  kind: 'reply',
                  properNouns: [city.name, 'Uber', 'FREENOW', 'Cabify', 'Bolt'],
                });
                if (!lint.ok) bad.push(`${a}: ${JSON.stringify(lint.violations)} :: ${m}`);
                const links = m.match(/https:\/\/\S+/gu) ?? [];
                expect(links.length).toBeLessThanOrEqual(1);
                if (links.length === 1) expect(m.endsWith(links[0]!)).toBe(true);
              }
            }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(bad).toEqual([]);
  });
});
