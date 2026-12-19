/**
 * T-330 (QA Q28): ride gaps. Pure, then end to end through
 * `createTravRuntime` (offline, TRAV_OFFLINE=1, no network).
 * - Barcelona's main barrios (El Born, El Raval, Eixample, Gràcia, Poblenou,
 *   Poble-sec, Sant Antoni) and Lisbon's Baixa, Chiado, Graça and Príncipe
 *   Real are gazetteer places; a stay is placed by an area, never by a street
 *   named after one ("Passeig de Gràcia").
 * - "how much is an uber from the airport to alfama?" is a fare ask: the taxi
 *   estimate and the link, never an app's price.
 * - "baixa" is said as Baixa, never silently as Rossio.
 */
import { describe, expect, it } from 'vitest';
import type { IsoDateTime, OutboundMessage, Trip } from '@trav/core';
import { isReaction } from '@trav/core';
import { voiceViolations } from '../render/lint.js';
import type { TurnResult } from '../loop.js';
import { BARCELONA } from '../compose.js';
import { harness, type Harness } from '../runtime.testkit.js';
import {
  APP_FARE_LEAD,
  BARCELONA_RIDES,
  CITY_WHERE_FROM_TEXT,
  LISBON_RIDES,
  UBER_LINK_LEAD,
  cityRideFor,
  geocodeRidePlace,
  rideAskOf,
  rideTurnText,
  stayRidePlace,
  type CityRideInput,
} from './index.js';

const BCN = { city: 'Barcelona', countryCode: 'ES' };
const LIS = { city: 'Lisbon', countryCode: 'PT' };
const SAT_NIGHT: IsoDateTime = '2026-03-14T21:40:00+01:00';
const LIS_NOV: IsoDateTime = '2026-11-02T10:00:00+00:00';

function input(o: Partial<CityRideInput> = {}): CityRideInput {
  return {
    trip: BCN,
    now: SAT_NIGHT,
    goingCount: () => 3,
    ageRestricted: false,
    askerAdult: true,
    ...o,
  };
}

function tripIn(c: { city: string; countryCode: string }): Trip {
  return {
    tripId: 'trip_x',
    groupId: 'grp_x',
    name: 'trip',
    city: c.city,
    countryCode: c.countryCode,
    timeZone: c.city === 'Lisbon' ? 'Europe/Lisbon' : 'Europe/Madrid',
    startDate: '2026-03-12',
    endDate: '2026-03-17',
    currency: 'EUR',
    status: 'active',
    createdBy: 'mem_x',
    createdAt: '2026-01-01T00:00:00Z',
  } as Trip;
}

/** Every line of a ride answer passes the voice linter (as the loop's voice check does). */
function lintClean(messages: readonly string[], c = BCN): void {
  for (const text of messages) {
    const v = voiceViolations(
      { id: 'msg_x', groupId: 'grp_x', to: { kind: 'group' }, text } as OutboundMessage,
      [],
      tripIn(c),
    );
    expect(v, text).toEqual([]);
    expect(text.length, text).toBeLessThanOrEqual(279);
  }
}

describe('T-330: the main barrios', () => {
  it.each([
    ['el born', 'El Born'],
    ['born', 'El Born'],
    ['el raval', 'El Raval'],
    ['raval', 'El Raval'],
    ['eixample', 'Eixample'],
    ["l'eixample", 'Eixample'],
    ['gracia', 'Gràcia'],
    ['gràcia', 'Gràcia'],
    ['poblenou', 'Poblenou'],
    ['poble sec', 'Poble-sec'],
    ['sant antoni', 'Sant Antoni'],
  ])('Barcelona: "%s" is %s', (phrase, name) => {
    expect(geocodeRidePlace(phrase, BARCELONA_RIDES)?.name).toBe(name);
  });

  it.each([
    ['baixa', 'Baixa'],
    ['chiado', 'Chiado'],
    ['graca', 'Graça'],
    ['principe real', 'Príncipe Real'],
    ['rossio', 'Rossio'],
  ])('Lisbon: "%s" is %s', (phrase, name) => {
    expect(geocodeRidePlace(phrase, LISBON_RIDES)?.name).toBe(name);
  });

  it('every new place has its own coordinates inside its city', () => {
    for (const [city, lat, lon] of [
      [BARCELONA_RIDES, [41.3, 41.47], [2.05, 2.23]],
      [LISBON_RIDES, [38.68, 38.8], [-9.25, -9.08]],
    ] as const) {
      const inCity = city.places.filter((p) => p.inCity && p.kind !== 'airport');
      for (const p of inCity) {
        expect(p.lat, p.name).toBeGreaterThan(lat[0]);
        expect(p.lat, p.name).toBeLessThan(lat[1]);
        expect(p.lon, p.name).toBeGreaterThan(lon[0]);
        expect(p.lon, p.name).toBeLessThan(lon[1]);
      }
      // no two places share an alias
      const aliases = city.places.flatMap((p) => p.aliases);
      expect(new Set(aliases).size).toBe(aliases.length);
    }
  });

  it('QA Q28: "taxi to el born" is an estimate naming El Born, then the link', () => {
    const r = cityRideFor('@trav how much is a taxi from the airport to el born', [], input())!;
    expect(r.note).toBe('rides:links:fare');
    expect(r.messages[0]).toMatch(
      /^taxi from the airport to El Born: about €\d+ to €\d+ \(weekend rate\)\n/u,
    );
    expect(r.messages[1]).toMatch(/^an Uber link with the dropoff set.*nickname%5D=El%20Born$/su);
    lintClean(r.messages);
  });

  it('a stay is placed by its area, never by a street named after one', () => {
    // T-404 r1: Passeig de Gràcia is on the closed list (the Eixample); an address that also
    // names Gràcia (the street's top end, above the Diagonal, is in Gràcia) names two areas
    expect(
      stayRidePlace(['Casa Gràcia', 'Passeig de Gràcia 116, Gràcia'], BARCELONA_RIDES),
    ).toBeUndefined();
    expect(
      stayRidePlace(['Eixample 3br apartment', "Carrer d'Aragó 255, Eixample"], BARCELONA_RIDES)
        ?.name,
    ).toBe('Eixample');
    // Passeig de Gràcia runs through the Eixample: the street does not place it in Gràcia
    expect(
      stayRidePlace(['Hotel Majestic', 'Passeig de Gràcia 68, Eixample'], BARCELONA_RIDES)?.name,
    ).toBe('Eixample');
    expect(stayRidePlace(['Hotel Majestic', 'Passeig de Gràcia 68'], BARCELONA_RIDES)?.name).toBe(
      'Eixample',
    );
    expect(
      stayRidePlace(['Hostal', 'Carrer de Sant Antoni Maria Claret 100'], BARCELONA_RIDES),
    ).toBeUndefined();
    expect(stayRidePlace(['Pensão', 'Rua da Graça 12'], LISBON_RIDES)).toBeUndefined();
    // a square is a point: still placed
    expect(stayRidePlace(['Hotel', 'Praça do Rossio 59'], LISBON_RIDES)?.name).toBe('Rossio');
    // two areas named: no guess
    expect(stayRidePlace(['flat between El Born and El Raval'], BARCELONA_RIDES)).toBeUndefined();
  });
});

describe('T-400: a fare verb after the place', () => {
  it.each([
    ['how much would a taxi to alfama be', 'fare', undefined],
    ['how much would an uber to alfama be', 'fare', true],
    ['what would a taxi from the airport to alfama cost', 'fare', undefined],
    ['what would an uber to sagrada familia run', 'fare', true],
  ] as const)('"%s"', (line, kind, app) => {
    const a = rideAskOf(`@trav ${line}?`);
    expect(a?.kind).toBe(kind);
    expect(a?.to).toMatch(/^(?:alfama|sagrada familia)$/u);
    expect(a?.app).toBe(app);
  });

  it('only the last word, only after a part: a place is never cut, a non-fare ask is untouched', () => {
    expect(rideAskOf('@trav how much would a taxi to alfama be')?.to).toBe('alfama');
    expect(rideAskOf('@trav how much would a taxi be to alfama')?.to).toBe('alfama');
    // a way-there ask never takes the strip (its place stays as typed, so the gazetteer finds nothing)
    expect(rideAskOf('@trav how do we get to alfama be')?.to).toBe('alfama be');
  });

  it('end to end in the city reader: the Lisbon estimate', () => {
    const r = cityRideFor(
      '@trav how much would a taxi from the airport to alfama be?',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(r.messages[0]).toMatch(/^taxi from the airport to Alfama: about €16 to €23/u);
  });
});

describe('T-404 (r1): a closed list of streets outside the area they are named after', () => {
  it('Passeig de Gràcia is the Eixample; a hotel named after it names two areas: the question', () => {
    expect(stayRidePlace(['Hotel Majestic, Passeig de Gràcia 68'], BARCELONA_RIDES)?.name).toBe(
      'Eixample',
    );
    expect(stayRidePlace(['Passeig de Gràcia 68, Eixample'], BARCELONA_RIDES)?.name).toBe(
      'Eixample',
    );
    expect(stayRidePlace(['Hotel Gràcia, Passeig de Gràcia 68'], BARCELONA_RIDES)).toBeUndefined();
    expect(
      stayRidePlace(['Hotel Gràcia', 'Passeig de Gràcia 68'], BARCELONA_RIDES),
    ).toBeUndefined();
    expect(
      stayRidePlace(['Hotel Gràcia', 'Passeig de Gràcia 132, Gràcia'], BARCELONA_RIDES),
    ).toBeUndefined();
    expect(
      cityRideFor(
        '@trav how much is a taxi from the airport to the hotel',
        [],
        input({ stays: () => ['Hotel Gràcia', 'Passeig de Gràcia 68'] }),
      )!.messages,
    ).toEqual([
      'which part of Barcelona are you staying in? ask me with it, like a taxi from the airport to the centre',
    ]);
  });

  it.each([
    ['Hotel Born, Passeig del Born 19', BARCELONA_RIDES, 'El Born'],
    ['Hotel Raval, Rambla del Raval 17', BARCELONA_RIDES, 'El Raval'],
    ['Poblenou loft, Rambla del Poblenou 40', BARCELONA_RIDES, 'Poblenou'],
    ['Graça house, Rua da Graça 12', LISBON_RIDES, 'Graça'],
  ] as const)('a street not on the list leaves the name to speak: "%s"', (stay, city, name) => {
    expect(stayRidePlace([stay], city)?.name).toBe(name);
  });

  it('a street alone, not on the list, still places nothing; a name without a street, as before', () => {
    expect(stayRidePlace(['Pensão, Rua da Graça 12'], LISBON_RIDES)).toBeUndefined();
    expect(stayRidePlace(['Hostal, Passeig del Born 19'], BARCELONA_RIDES)).toBeUndefined();
    expect(stayRidePlace(['Hotel Gràcia', 'Carrer de Verdi 10'], BARCELONA_RIDES)?.name).toBe(
      'Gràcia',
    );
    expect(stayRidePlace(['Casa Born', 'Carrer del Rec 20'], BARCELONA_RIDES)?.name).toBe(
      'El Born',
    );
  });

  it('end to end: Hotel Born on Passeig del Born gets the El Born fare, not the question', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to the hotel',
      [],
      input({ stays: () => ['Hotel Born, Passeig del Born 19'] }),
    )!;
    expect(r.messages[0]).toMatch(
      /^taxi from the airport to your hotel near El Born: about €\d+ to €\d+/u,
    );
  });
});

describe('T-330: an uber price ask is a fare ask', () => {
  it.each([
    'how much is an uber from the airport to alfama?',
    'how much is an uber to alfama',
    'how much would an uber be to alfama',
    "what's an uber to alfama",
    'what does an uber cost to alfama?',
    'uber price to alfama',
  ])('"%s" reads as a fare ask about an app', (line) => {
    const a = rideAskOf(`@trav ${line}`);
    expect(a?.kind).toBe('fare');
    expect(a?.app).toBe(true);
    expect(a?.to).toBe('alfama');
  });

  it.each(['how much is an uber', 'how much is the uber', 'how much is an uber from the airport'])(
    '"%s" (no destination) is not a ride ask',
    (line) => {
      expect(rideAskOf(`@trav ${line}`)).toBeUndefined();
    },
  );

  it('taxi asks are unchanged (no app flag)', () => {
    const a = rideAskOf('@trav how much is a taxi from the airport to alfama?');
    expect(a).toEqual({ kind: 'fare', to: 'alfama', from: 'the airport' });
  });

  it("QA Q28 repro (Lisbon): the taxi estimate said as the taxi's, then the link; no app price", () => {
    const r = cityRideFor(
      '@trav how much is an uber from the airport to alfama?',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(r.note).toBe('rides:links:fare');
    expect(r.messages[0]).toBe(
      `${APP_FARE_LEAD}\ntaxi from the airport to Alfama: about €16 to €23 at the fixed fare, if offered\nairport fixed fares (since oct 2026) vary by zone and time. not a quote`,
    );
    expect(r.messages[1]).toMatch(
      new RegExp(`^${UBER_LINK_LEAD}\\nhttps://m\\.uber\\.com/ul/\\?.*nickname%5D=Alfama$`, 'su'),
    );
    // never an app's price: no amount anywhere near the app's name
    expect(r.messages.join('\n')).not.toMatch(/uber[^\n]*€|€[^\n]*uber/iu);
    lintClean(r.messages, LIS);
  });

  it('Barcelona, five going: the per-taxi note still fits one message', () => {
    const r = cityRideFor(
      '@trav how much would an uber be from the airport to sagrada familia for 5',
      [],
      input(),
    )!;
    expect(r.messages[0]!.split('\n')[0]).toBe(APP_FARE_LEAD);
    expect(r.messages[0]).toContain("that's per taxi (most take 4)");
    lintClean(r.messages);
  });

  it("no link allowed (an age-restricted group lane): the figures alone, still said as the taxi's", () => {
    const r = cityRideFor(
      '@trav how much is an uber to sagrada familia',
      [],
      input({ ageRestricted: true }),
    )!;
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]).toMatch(/^no app prices from me[^\n]*\ntaxi from the centre to Sagrada/u);
    expect(r.messages[0]).not.toMatch(/http/u);
  });

  it('r1: Lisbon, no taxi figure for the leg: no "for a taxi:" before the no-estimate line', () => {
    const r = cityRideFor(
      '@trav how much is an uber to alfama',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(r.messages[0]).toBe(
      "no app prices from me, the app shows its own\ni don't have a taxi figure for that ride in Lisbon, so no estimate from me",
    );
    expect(r.messages[0]).not.toContain('for a taxi:');
    expect(r.messages[1]).toContain('nickname%5D=Alfama');
    lintClean(r.messages, LIS);
  });

  it('a place the gazetteer does not know: the turn it was', () => {
    expect(cityRideFor('@trav how much is an uber to the restaurant', [], input())).toBeUndefined();
  });

  it('Provo: the no-Uber line and the taxi fare; a trip with no table: the turn it was', () => {
    const ask = rideAskOf('@trav how much is an uber to grace bay')!;
    const tci = rideTurnText(ask, {
      trip: { city: 'Providenciales', countryCode: 'TC', timeZone: 'America/Grand_Turk' },
      going: [{}, {}],
      now: '2026-12-31T14:00:00-05:00',
    })!;
    expect(tci.text.split('\n')[0]).toBe(
      "no Uber or Lyft on Provo. it's taxis, no meters, priced per person",
    );
    expect(tci.text).toContain('airport to Grace Bay for the 2 of you');
    const paris = rideTurnText(rideAskOf('@trav how much is an uber to the louvre')!, {
      trip: { city: 'Paris', countryCode: 'FR', timeZone: 'Europe/Paris' },
      going: [],
      now: '2026-12-31T14:00:00+01:00',
    });
    expect(paris).toBeUndefined();
  });
});

describe('T-330: "baixa" is said as Baixa', () => {
  it('from the airport: Baixa, its own point; with no start: "where from?" as for the centre', () => {
    const r = cityRideFor(
      '@trav how much is a taxi from the airport to baixa',
      [],
      input({ trip: LIS, now: LIS_NOV }),
    )!;
    expect(r.messages[0]).toMatch(/^taxi from the airport to Baixa: about €16 to €23/u);
    expect(r.messages[0]).not.toContain('Rossio');
    expect(r.messages[1]).toContain('nickname%5D=Baixa');
    expect(
      cityRideFor('@trav how much is a taxi to baixa', [], input({ trip: LIS, now: LIS_NOV }))!
        .messages,
    ).toEqual([CITY_WHERE_FROM_TEXT]);
    // rossio is still Rossio
    expect(
      cityRideFor(
        '@trav how much is a taxi from the airport to rossio',
        [],
        input({ trip: LIS, now: LIS_NOV }),
      )!.messages[0],
    ).toMatch(/^taxi from the airport to Rossio: /u);
  });
});

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((m): m is OutboundMessage => !isReaction(m)).map((m) => m.text);

function toLisbon(h: Harness): void {
  const t = h.runtime.stores.group.trips.get(BARCELONA.tripId)!;
  h.runtime.stores.group.trips.update({
    ...t,
    city: 'Lisbon',
    countryCode: 'PT',
    timeZone: 'Europe/Lisbon',
  });
}

describe('T-330 end to end (offline runtime)', () => {
  it('QA R3: "@trav how much is an uber from the airport to alfama?" is the ride answer, no model call', async () => {
    const h = harness();
    toLisbon(h);
    h.clock.set('2026-11-07T12:00:00+00:00');
    const t = await h.say('h_chase', '@trav how much is an uber from the airport to alfama?');
    expect(t.note).toBe('rides:links:fare');
    expect(texts(t)).toHaveLength(2);
    expect(texts(t)[0]!.split('\n')[0]).toBe(APP_FARE_LEAD);
    expect(texts(t)[0]).toContain('taxi from the airport to Alfama: about €16 to €23');
    expect(texts(t)[1]).toContain('nickname%5D=Alfama');
    expect(h.model.completions).toHaveLength(0);
    expect(
      h.runtime.stores.group.audit
        .listByGroup(BARCELONA.groupId)
        .filter((e) => /booking|approval|purchase|payment/u.test(e.type)),
    ).toEqual([]);
  });

  it('QA B3: Barcelona "taxi to el born" is the ride answer, no model call', async () => {
    const h = harness();
    const t = await h.say('h_chase', '@trav how much is a taxi to el born?');
    expect(t.note).toBe('rides:links:fare');
    expect(texts(t)[0]).toMatch(/^taxi from the centre to El Born: about €\d+ to €\d+/u);
    expect(h.model.completions).toHaveLength(0);
  });
});
