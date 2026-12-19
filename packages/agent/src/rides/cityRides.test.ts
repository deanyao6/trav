/**
 * T-274: Lisbon and Barcelona ride answers, pure (TRAV_OFFLINE=1, no network).
 * The tariff arithmetic in integer cents, the offline geocoder, the Uber link
 * shape, and every line shape against the voice linter.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IsoDateTime } from '@trav/core';
import type { OutboundMessage, Trip } from '@trav/core';
import { voiceViolations } from '../render/lint.js';
import {
  BARCELONA_RIDES,
  CITY_RIDES,
  LISBON_RIDES,
  ROAD_FACTOR_TENTHS,
  TAXI_SEATS,
  CITY_WHERE_FROM_TEXT,
  UBER_LINK_LEAD,
  airportFixedEstimate,
  cityEstimateLines,
  easterSunday,
  isTariffHoliday,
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
  stayLinkLead,
  stayRidePlace,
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
const TRIP: Trip = {
  tripId: 'trip_x',
  groupId: 'grp_x',
  name: 'trip',
  city: 'Barcelona',
  countryCode: 'ES',
  timeZone: 'Europe/Madrid',
  startDate: '2026-03-12',
  endDate: '2026-03-17',
  currency: 'EUR',
  status: 'active',
  createdBy: 'mem_x',
  createdAt: '2026-01-01T00:00:00Z',
} as Trip;

function input(
  o: Partial<Omit<CityRideInput, 'goingCount'>> & { going?: number } = {},
): CityRideInput {
  return {
    trip: o.trip ?? BCN,
    now: o.now ?? SAT_NIGHT,
    goingCount: () => o.going ?? 3,
    ageRestricted: o.ageRestricted ?? false,
    askerAdult: o.askerAdult ?? true,
    ...(o.lane !== undefined ? { lane: o.lane } : {}),
    ...(o.stays !== undefined ? { stays: o.stays } : {}),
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
    expect(ratePeriodAt('2026-03-16T07:59:00+01:00', tz, m, 'ES')).toBe('night');
    expect(ratePeriodAt('2026-03-16T08:00:00+01:00', tz, m, 'ES')).toBe('day');
    expect(ratePeriodAt('2026-03-20T19:59:00+01:00', tz, m, 'ES')).toBe('day');
    expect(ratePeriodAt('2026-03-20T20:00:00+01:00', tz, m, 'ES')).toBe('night');
    expect(ratePeriodAt('2026-03-14T12:00:00+01:00', tz, m, 'ES')).toBe('weekend'); // saturday
    expect(ratePeriodAt('2026-03-15T12:00:00+01:00', tz, m, 'ES')).toBe('weekend'); // sunday
    // the trip's own time zone, not the instant's offset: 23:30 UTC Sunday is 00:30 Monday
    expect(ratePeriodAt('2026-03-15T23:30:00+00:00', tz, m, 'ES')).toBe('night');
    expect(ratePeriodAt('2026-03-16T07:30:00+00:00', tz, m, 'ES')).toBe('day'); // 8:30 local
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
      `taxi from the airport to Sagrada Família: about €34 to €41 (day rate)\nan estimate from Barcelona's 2026 tariff, not a quote. traffic adds to it. that's per taxi (most take ${String(TAXI_SEATS)})`,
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
      'taxi from the airport to Alfama: about €16 to €23 at the fixed fare, if offered\nairport fixed fares (since oct 2026) vary by zone and time. not a quote',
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
      "@trav how much is a taxi to grandma's house",
      '@trav how much is a taxi to your place',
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

  it('r2 #1: EVERY message of every city, kind, place pair (airport start or none), party 1 to 6 and rate period passes the send path voice check', () => {
    const bad: string[] = [];
    let checked = 0;
    let longest = 0;
    const NOWS: Record<string, readonly IsoDateTime[]> = {
      barcelona: [MON_DAY, SAT_NIGHT, '2026-03-16T22:00:00+01:00', '2026-12-25T12:00:00+01:00'],
      lisbon: [LIS_NOV, '2026-03-16T10:00:00+00:00'],
    };
    for (const city of CITY_RIDES) {
      const trip: Trip = {
        ...TRIP,
        city: city.name,
        countryCode: city.countryCode,
        timeZone: city.timeZone,
      };
      const names = city.places.map((p) => p.aliases[0]!);
      const asks: string[] = [
        'how expensive are taxis here',
        'want an uber',
        'book an uber',
        'is there uber here',
      ];
      for (const to of names) {
        for (const from of [undefined, ...names]) {
          const f = from === undefined ? '' : ` from ${from}`;
          asks.push(
            `how much is a taxi${f} to ${to}`,
            `get us an uber${f} to ${to}`,
            `should we get a taxi${f} to ${to}`,
            `how much is a taxi${f} to ${to} for 6`,
          );
        }
      }
      for (const now of NOWS[city.id]!)
        for (let going = 1; going <= 6; going++)
          for (const a of asks)
            for (const m of cityRideFor(`@trav ${a}`, [], input({ trip, now, going }))?.messages ??
              []) {
              checked++;
              longest = Math.max(longest, m.length);
              for (const to of [
                { kind: 'group' } as const,
                { kind: 'member', memberId: 'mem_x' } as const,
              ]) {
                const v = voiceViolations(
                  { id: 'msg_x', groupId: 'grp_x', to, text: m } as OutboundMessage,
                  [],
                  trip,
                );
                if (v.length > 0) bad.push(`${city.id} ${now} ${a}: ${v.join('; ')} :: ${m}`);
              }
              const links = m.match(/https:\/\/\S+/gu) ?? [];
              expect(links.length).toBeLessThanOrEqual(1);
              if (links.length === 1) expect(m.endsWith(links[0]!)).toBe(true);
            }
    }
    expect(checked).toBeGreaterThan(20_000);
    expect(bad.slice(0, 10)).toEqual([]);
    expect(longest).toBeLessThanOrEqual(279);
  }, 120_000);

  it('every flag combination (lane, restricted, adult) on a sample of asks passes the voice check', () => {
    const bad: string[] = [];
    for (const city of CITY_RIDES) {
      const trip: Trip = {
        ...TRIP,
        city: city.name,
        countryCode: city.countryCode,
        timeZone: city.timeZone,
      };
      for (const lane of ['group', 'dm'] as const)
        for (const ageRestricted of [true, false])
          for (const askerAdult of [true, false])
            for (const p of city.places)
              for (const a of [
                `should we get a taxi from the airport to ${p.aliases[0]!}`,
                `get us an uber from the airport to ${p.aliases[0]!}`,
                'want an uber',
              ])
                for (const m of cityRideFor(`@trav ${a}`, [], {
                  ...input({
                    trip,
                    now: city.id === 'lisbon' ? LIS_NOV : SAT_NIGHT,
                    going: 6,
                    lane,
                    ageRestricted,
                    askerAdult,
                  }),
                })?.messages ?? []) {
                  const v = voiceViolations(
                    {
                      id: 'msg_x',
                      groupId: 'grp_x',
                      to: { kind: 'group' },
                      text: m,
                    } as OutboundMessage,
                    [],
                    trip,
                  );
                  if (v.length > 0) bad.push(`${a}: ${v.join('; ')} :: ${m}`);
                }
    }
    expect(bad).toEqual([]);
  });

  it('r2 #1 repro: Lisbon, airport to the castle, six going, an app question: within §3.1', () => {
    const r = cityRideFor(
      '@trav should we get a taxi from the airport to the castle',
      [],
      input({ trip: LIS, now: '2026-11-07T12:00:00+00:00', going: 6 }),
    )!;
    expect(r.messages[0]).toBe(
      "taxi from the airport to Castelo de São Jorge: about €16 to €23 at the fixed fare, if offered\nairport fixed fares (since oct 2026) vary by zone and time. not a quote. that's per taxi (most take 4)",
    );
    expect(r.messages[0]!.length).toBeLessThanOrEqual(279);
  });

  it('r2 #2: the tariff in words only inside its dates (Europe/Madrid), else the turn it was', () => {
    const ask = '@trav how much is a taxi?';
    for (const now of [
      '2026-01-18T23:59:00+01:00',
      '2026-01-18T23:30:00+00:00', // 00:30 on 19 Jan in Madrid: valid
      '2027-01-17T23:59:00+01:00',
      '2027-01-17T23:30:00+00:00', // 00:30 on 18 Jan in Madrid: not valid
      '2027-02-10T12:00:00+01:00',
      '2026-01-10T12:00:00+01:00',
    ] as const) {
      const r = cityRideFor(ask, [], input({ now }));
      const valid = now === '2026-01-18T23:30:00+00:00' || now === '2027-01-17T23:59:00+01:00';
      if (valid) expect(r?.messages[0], now).toContain("Barcelona's 2026 tariff");
      else expect(r, now).toBeUndefined();
    }
    // a leg outside the dates: no figure, said plainly
    expect(
      cityRideFor(
        '@trav how much is a taxi to sants',
        [],
        input({ now: '2027-02-10T12:00:00+01:00' }),
      )!.messages[0],
    ).toBe("i don't have a taxi figure for that ride in Barcelona, so no estimate from me");
  });

  it('r2 #2: the Lisbon fixed fares from 15 Oct 2026 (Europe/Lisbon)', () => {
    const ask = '@trav how much is a taxi from the airport to alfama';
    const at = (now: IsoDateTime) => cityRideFor(ask, [], input({ trip: LIS, now }))!.messages[0]!;
    expect(at('2026-10-14T23:59:00+01:00')).toContain('no estimate from me');
    expect(at('2026-10-14T23:30:00+00:00')).toContain('€16 to €23'); // 00:30 on 15 Oct in Lisbon
  });

  it('r2 #3: a stated party is the party', () => {
    const two = cityRideFor('@trav how much is a taxi to sants for 2', [], input({ going: 6 }))!;
    expect(two.messages[0]).not.toContain('per taxi');
    const six = cityRideFor('@trav how much is a taxi to sants for 6', [], input({ going: 3 }))!;
    expect(six.messages[0]).toContain('per taxi (most take 4)');
    const us = cityRideFor('@trav how much is a taxi to sants for us', [], input({ going: 6 }))!;
    expect(us.messages[0]).toContain('per taxi');
  });

  it('r2 #5: in an age-restricted group no Uber link on the group lane; an adult in their DM gets it', () => {
    const grp = cityRideFor(
      '@trav how much is a taxi to sants',
      [],
      input({ ageRestricted: true }),
    )!;
    expect(grp.messages).toHaveLength(1);
    expect(grp.messages[0]).not.toMatch(/uber|http/iu);
    expect(
      cityRideFor('@trav want an uber?', [], input({ ageRestricted: true }))!.messages,
    ).toEqual(["in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps"]);
    const dm = cityRideFor(
      'how much is a taxi to sants',
      [],
      input({ ageRestricted: true, lane: 'dm' }),
    )!;
    expect(dm.messages[1]).toContain('m.uber.com');
    // a minor in their own DM: never
    expect(
      cityRideFor(
        'how much is a taxi to sants',
        [],
        input({ ageRestricted: true, lane: 'dm', askerAdult: false }),
      )!.messages,
    ).toHaveLength(1);
  });

  it('r2 #6: a public holiday is the holiday rate; an ordinary weekday the day rate', () => {
    const m = BARCELONA_RIDES.meter!;
    const tz = BARCELONA_RIDES.timeZone;
    expect(ratePeriodAt('2026-12-25T12:00:00+01:00', tz, m, 'ES')).toBe('holiday'); // friday
    expect(ratePeriodAt('2027-01-01T12:00:00+01:00', tz, m, 'ES')).toBe('holiday'); // friday
    expect(ratePeriodAt('2026-12-22T12:00:00+01:00', tz, m, 'ES')).toBe('day'); // tuesday
    expect(ratePeriodAt('2026-12-22T21:00:00+01:00', tz, m, 'ES')).toBe('night');
    // Catalan and Barcelona days, and Easter: Good Friday 3 Apr, Easter Monday 6 Apr, Whit Monday 25 May 2026
    for (const d of [
      '2026-12-26',
      '2026-06-24',
      '2026-09-11',
      '2026-09-24',
      '2026-04-03',
      '2026-04-06',
      '2026-05-25',
    ])
      if (![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()))
        expect(ratePeriodAt(`${d}T12:00:00+02:00`, tz, m, 'ES'), d).toBe('holiday');
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
    expect(isTariffHoliday('2026-12-25', 'ES', m)).toBe(true);
    expect(isTariffHoliday('2026-12-22', 'ES', m)).toBe(false);
    // a year the offline table does not cover: Trav can't say, so no period is named
    expect(isTariffHoliday('2028-03-15', 'ES', m)).toBeUndefined();
    expect(ratePeriodAt('2028-03-15T12:00:00+01:00', tz, m, 'ES')).toBe('unknown');
    const xmas = cityRideFor(
      '@trav how much is a taxi to sagrada familia',
      [],
      input({ now: '2026-12-25T12:00:00+01:00' }),
    )!;
    expect(xmas.messages[0]!.split('\n')[0]).toBe(
      'taxi from the centre to Sagrada Família: about €6 to €8 (holiday rate)',
    );
    const ord = cityRideFor(
      '@trav how much is a taxi to sagrada familia',
      [],
      input({ now: '2026-12-22T12:00:00+01:00' }),
    )!;
    expect(ord.messages[0]!.split('\n')[0]).toBe(
      'taxi from the centre to Sagrada Família: about €6 to €7 (day rate)',
    );
    // unknown: the range spans both rates and names none
    const wide = meterEstimate(
      centreOf(BARCELONA_RIDES),
      place(BARCELONA_RIDES, 'bcn_airport'),
      '2028-03-15T12:00:00+01:00',
      { ...BARCELONA_RIDES, meter: { ...m, validTo: '2028-12-31' } },
    )!;
    const day = meterEstimate(
      centreOf(BARCELONA_RIDES),
      place(BARCELONA_RIDES, 'bcn_airport'),
      MON_DAY,
      BARCELONA_RIDES,
    )!;
    const night = meterEstimate(
      centreOf(BARCELONA_RIDES),
      place(BARCELONA_RIDES, 'bcn_airport'),
      SAT_NIGHT,
      BARCELONA_RIDES,
    )!;
    expect(wide).toMatchObject({
      period: 'unknown',
      lowMinor: day.lowMinor,
      highMinor: night.highMinor,
    });
    expect(
      cityEstimateLines(
        centreOf(BARCELONA_RIDES),
        place(BARCELONA_RIDES, 'bcn_airport'),
        wide,
        BARCELONA_RIDES,
        2,
        false,
      )[0],
    ).not.toMatch(/rate/u);
  });

  it('r2 #7: to the centre with no start: "where from?", no figure, no link', () => {
    const r = cityRideFor('@trav how much is a taxi to the centre', [], input())!;
    expect(r.messages).toEqual([CITY_WHERE_FROM_TEXT]);
    // an ask to act or an app question: no "where from?", the can't-book or apps line and the link
    const act = cityRideFor('@trav get us an uber to the centre', [], input())!;
    expect(act.messages[0]).toBe("i can't book rides, nothing's booked or on its way");
    expect(act.messages[1]).toMatch(
      /^an Uber link with the dropoff set, you book it in the app:\nhttps:\/\/m\.uber\.com\/ul\/\?.*nickname%5D=Pla%C3%A7a%20de%20Catalunya$/u,
    );
    const info = cityRideFor('@trav should we get a taxi to the centre', [], input())!;
    expect(info.messages[0]).toBe(
      "in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps",
    );
    expect(info.messages).toHaveLength(2);
    // no link allowed (an age-restricted group lane): the line alone, still no "where from?"
    expect(
      cityRideFor('@trav get us an uber to the centre', [], input({ ageRestricted: true }))!
        .messages,
    ).toEqual([
      "i can't book rides, nothing's booked or on its way. in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps",
    ]);
    for (const m of [...act.messages, ...info.messages]) expect(m).not.toContain('where from');
    expect(CITY_WHERE_FROM_TEXT).not.toMatch(/€|http/u);
  });
});

describe('T-321 (QA Q19): "the hotel" in Lisbon and Barcelona is the group\'s stay', () => {
  /** QA L-R1: the stay "Hotel Avenida Palace, … Baixa". */
  const LIS_STAY = ['Hotel Avenida Palace', 'Rua 1º de Dezembro 123, Baixa, Lisbon'];
  const BCN_STAY = ['Hotel Neri', 'Carrer de Sant Sever 5, Barri Gòtic, Barcelona'];
  const LIS_Q =
    'which part of Lisbon are you staying in? ask me with it, like a taxi from the airport to the centre';
  const BCN_Q =
    'which part of Barcelona are you staying in? ask me with it, like a taxi from the airport to the centre';
  /** T-330 (QA Q28): a stay in Baixa is said as Baixa, never as Rossio. */
  const BAIXA_LINK =
    'https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Blatitude%5D=38.7105&dropoff%5Blongitude%5D=-9.1369&dropoff%5Bnickname%5D=Baixa';

  it('stayRidePlace: the one area the lodging names, never the airport or a club', () => {
    expect(stayRidePlace(LIS_STAY, LISBON_RIDES)?.name).toBe('Baixa');
    expect(stayRidePlace(BCN_STAY, BARCELONA_RIDES)?.name).toBe('the Gothic Quarter');
    expect(stayRidePlace([], BARCELONA_RIDES)).toBeUndefined();
    expect(stayRidePlace(['Hotel 1898, La Rambla 109'], BARCELONA_RIDES)).toBeUndefined();
    // two areas: no guess
    expect(
      stayRidePlace(['flat between Barceloneta and the Gothic Quarter'], BARCELONA_RIDES),
    ).toBeUndefined();
    // never the airport ("BCN" in a name) or a nightlife place
    expect(stayRidePlace(['Hotel BCN Urban', 'El Prat airport road'], BARCELONA_RIDES)).toBe(
      undefined,
    );
    expect(stayRidePlace(['Loft next to Razzmatazz'], BARCELONA_RIDES)).toBeUndefined();
    // whole words only
    expect(stayRidePlace(['Baixada hostel'], LISBON_RIDES)).toBeUndefined();
  });

  it('QA L-R1 repro: Lisbon, airport to the hotel with the stay known: the fixed-fare estimate and the link', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to the hotel',
      [],
      input({ trip: LIS, now: LIS_NOV, going: 4, stays: () => LIS_STAY }),
    );
    expect(r?.messages).toEqual([
      'taxi from the airport to your hotel near Baixa: about €16 to €23 at the fixed fare, if offered\nairport fixed fares (since oct 2026) vary by zone and time. not a quote',
      `${stayLinkLead('your hotel', 'Baixa')}\n${BAIXA_LINK}`,
    ]);
    expect(r?.messages[1]).toBe(
      `an Uber link to Baixa, near your hotel. set the exact dropoff in the app:\n${BAIXA_LINK}`,
    );
    expect(r?.note).toBe('rides:links:fare');
  });

  it('T-595 (QA run 7): "an uber from the hotel to belém" with no stay known: the Belém link, no question', () => {
    const BELEM_LINK =
      'https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Blatitude%5D=38.6916&dropoff%5Blongitude%5D=-9.2160&dropoff%5Bnickname%5D=Torre%20de%20Bel%C3%A9m';
    const lis = input({ trip: LIS, now: LIS_NOV, going: 4, stays: () => [] });
    for (const line of [
      '@trav get us an uber from the hotel to belém',
      '@trav get us an uber from the hotel to Belém',
      '@trav get us an uber from the hotel to belem',
      '@trav get us an uber to belém from the hotel',
    ]) {
      const r = cityRideFor(line, [], lis);
      expect(r?.messages, line).toEqual([
        "i can't book rides, nothing's booked or on its way",
        `${UBER_LINK_LEAD}\n${BELEM_LINK}`,
      ]);
      expect(r?.messages.join(' '), line).not.toContain('staying in');
    }
    // the same dropoff as "to belém" with no start named
    expect(cityRideFor('@trav get us an uber to belém', [], lis)?.messages.at(-1)).toBe(
      `${UBER_LINK_LEAD}\n${BELEM_LINK}`,
    );
    // asked about, not asked for: the apps line and the link
    expect(
      cityRideFor('@trav should we get an uber from the hotel to belém', [], lis)?.messages,
    ).toEqual([
      "in Lisbon it's metered taxis, or Uber, Bolt and FREENOW in the apps",
      `${UBER_LINK_LEAD}\n${BELEM_LINK}`,
    ]);
    // a fare needs the start: still the one question, no figure
    expect(
      cityRideFor('@trav how much is a taxi from the hotel to belém', [], lis)?.messages,
    ).toEqual([LIS_Q]);
    // no link for an asker who isn't a confirmed adult, or in an age-restricted group lane:
    // the question as before
    expect(
      cityRideFor('@trav get us an uber from the hotel to belém', [], { ...lis, askerAdult: false })
        ?.messages,
    ).toEqual([`i can't book rides, nothing's booked or on its way. ${LIS_Q}`]);
    expect(
      cityRideFor('@trav get us an uber from the hotel to belém', [], {
        ...lis,
        ageRestricted: true,
      })?.messages,
    ).toEqual([`i can't book rides, nothing's booked or on its way. ${LIS_Q}`]);
  });

  it('QA B-R1 repro: Barcelona, airport to the hotel with the stay known: the tariff estimate and the link', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to the hotel',
      [],
      input({ stays: () => BCN_STAY, going: 4 }),
    );
    expect(r?.messages[0]).toBe(
      "taxi from the airport to your hotel near the Gothic Quarter: about €36 to €44 (weekend rate)\nan estimate from Barcelona's 2026 tariff, not a quote. traffic adds to it",
    );
    expect(r?.messages[1]).toMatch(
      /^an Uber link to the Gothic Quarter, near your hotel\. set the exact dropoff in the app:\nhttps:\/\/m\.uber\.com\/ul\/\?action=setPickup&pickup=my_location&dropoff/u,
    );
    // the same figures as asking for the area by name (only the label differs)
    const named = cityRideFor(
      '@trav how much is a taxi from the airport to the gothic quarter',
      [],
      input({ going: 4 }),
    );
    expect(r?.messages[0]!.replace('your hotel near ', '')).toBe(named?.messages[0]);
    // the link's dropoff is the gazetteer's own point: nothing from the lodging text
    for (const m of r!.messages) {
      expect(m).not.toMatch(/neri|sever|carrer/iu);
      // pickup is always the phone's own location, never the lodging
      expect(m).not.toMatch(/pickup%5B/u);
      if (m.includes('https://')) expect(m).toContain('pickup=my_location');
    }
  });

  it('the stay as the start, "our place", an ask to act, and the area being the centre', () => {
    const from = cityRideFor(
      '@trav how much is a taxi from our place to sagrada familia',
      [],
      input({ stays: () => BCN_STAY }),
    );
    expect(from?.messages[0]).toMatch(
      /^taxi from your place near the Gothic Quarter to Sagrada Família: about €\d+ to €\d+ \(weekend rate\)/u,
    );
    // the link goes to the named place, with the usual lead
    expect(from?.messages[1]?.startsWith(UBER_LINK_LEAD)).toBe(true);
    // Lisbon: the stay is in the centre and no start is named: "where from?"
    expect(
      cityRideFor(
        '@trav how much is a taxi to our hotel',
        [],
        input({ trip: LIS, now: LIS_NOV, stays: () => LIS_STAY }),
      )?.messages,
    ).toEqual([CITY_WHERE_FROM_TEXT]);
    const act = cityRideFor(
      '@trav get us an uber to the hotel',
      [],
      input({ trip: LIS, now: LIS_NOV, stays: () => LIS_STAY }),
    );
    expect(act?.messages).toEqual([
      "i can't book rides, nothing's booked or on its way",
      `${stayLinkLead('your hotel', 'Baixa')}\n${BAIXA_LINK}`,
    ]);
  });

  it('no stay known, or a stay no area names: one question, no figure, no link', () => {
    for (const stays of [[], ['Hotel 1898', 'La Rambla 109']])
      for (const t of [
        '@trav how much is a taxi from the airport to the hotel',
        '@trav how much is a taxi to our place',
        '@trav how much is a taxi from the hotel to sagrada familia',
      ]) {
        const r = cityRideFor(t, [], input({ stays: () => stays }));
        expect(r?.messages, `${t} ${JSON.stringify(stays)}`).toEqual([BCN_Q]);
      }
    expect(
      cityRideFor('@trav call us a taxi to the airbnb', [], input({ trip: LIS, now: LIS_NOV }))
        ?.messages,
    ).toEqual([`i can't book rides, nothing's booked or on its way. ${LIS_Q}`]);
    // a way-there ask stays the directions turn
    expect(
      cityRideFor(
        '@trav how do we get from the airport to the hotel',
        [],
        input({ stays: () => BCN_STAY }),
      ),
    ).toBeUndefined();
  });

  it("a stay word the lodging is not is someone else's: the turn it was", () => {
    const villa = ['Villa Sol', 'Carrer de Sant Sever 5, Barri Gòtic'];
    expect(
      cityRideFor('@trav how much is a taxi to the hotel', [], input({ stays: () => villa })),
    ).toBeUndefined();
    expect(
      cityRideFor('@trav how much is a taxi to the villa', [], input({ stays: () => villa }))
        ?.messages[0],
    ).toContain('your villa near the Gothic Quarter');
  });

  it('the lodging is read only when an end is not in the gazetteer, and at most once', () => {
    let reads = 0;
    const stays = () => {
      reads++;
      return BCN_STAY;
    };
    cityRideFor('@trav how much is a taxi to sagrada familia', [], input({ stays }));
    expect(reads).toBe(0);
    cityRideFor('@trav how much is a taxi from the hotel to the hotel', [], input({ stays }));
    expect(reads).toBe(1);
  });

  it('r2 #3: the lodging is never read for an unknown place, or before the age check', () => {
    let reads = 0;
    const stays = () => {
      reads++;
      return BCN_STAY;
    };
    for (const t of [
      '@trav how much is a taxi from the hotel to razzmatazz',
      '@trav how much is a taxi from our place to sala apolo',
    ])
      expect(cityRideFor(t, [], input({ stays, ageRestricted: true })), t).toBeUndefined();
    expect(cityRideFor('@trav how much is a taxi to the beach', [], input({ stays }))).toBe(
      undefined,
    );
    expect(cityRideFor('@trav how much is a taxi to hotel neri', [], input({ stays }))).toBe(
      undefined,
    );
    expect(reads).toBe(0);
  });

  it('age-restricted groups: the figures alone, no link; a nightlife place from the hotel is still no answer', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to the hotel',
      [],
      input({ stays: () => BCN_STAY, ageRestricted: true }),
    );
    expect(r?.messages).toHaveLength(1);
    expect(r?.messages[0]).not.toContain('https://');
    for (const t of [
      '@trav how much is a taxi from the hotel to razzmatazz',
      '@trav get us an uber from our hotel to sala apolo',
      '@trav how much is a taxi from razzmatazz to the hotel',
    ]) {
      expect(cityRideFor(t, [], input({ stays: () => BCN_STAY, ageRestricted: true })), t).toBe(
        undefined,
      );
      expect(cityRideFor(t, [], input({ ageRestricted: true })), t).toBeUndefined();
    }
    // a confirmed adult not in a restricted group, but not an adult asker: no link either
    expect(
      cityRideFor(
        '@trav how much is a taxi from the airport to the hotel',
        [],
        input({ stays: () => BCN_STAY, askerAdult: false }),
      )?.messages,
    ).toHaveLength(1);
  });

  it('every stay answer passes the voice check and fits §3.1', () => {
    const bad: string[] = [];
    const lisTrip: Trip = { ...TRIP, city: 'Lisbon', countryCode: 'PT', timeZone: 'Europe/Lisbon' };
    const cases: [Trip, IsoDateTime, readonly string[]][] = [
      [TRIP, SAT_NIGHT, BCN_STAY],
      [lisTrip, LIS_NOV, LIS_STAY],
      [TRIP, SAT_NIGHT, []],
    ];
    for (const [trip, now, stays] of cases)
      for (const a of [
        'how much is a taxi from the airport to the hotel',
        'how much is a taxi from the airport to our place for 6',
        'get us an uber to the airbnb',
        'should we get a taxi from the hotel to the airport',
        "how much is a taxi to where we're staying",
      ])
        for (const m of cityRideFor(
          `@trav ${a}`,
          [],
          input({ trip, now, going: 6, stays: () => stays }),
        )?.messages ?? []) {
          expect(m.length, m).toBeLessThanOrEqual(279);
          const v = voiceViolations(
            { id: 'msg_x', groupId: 'grp_x', to: { kind: 'group' }, text: m } as OutboundMessage,
            [],
            trip,
          );
          if (v.length > 0) bad.push(`${a}: ${v.join('; ')} :: ${m}`);
        }
    expect(bad).toEqual([]);
  });
});
