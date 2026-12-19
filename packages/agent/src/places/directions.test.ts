/**
 * T-254: directions links. Pure: the ask reader, the mode reader, the link
 * builder and the place path with a directions builder (`placeMessages`).
 */
import { describe, expect, it } from 'vitest';
import type { Member, MemberId } from '@trav/core';
import {
  DIRECTIONS_LINK_MAX,
  directionsLink,
  directionsLinkFor,
  isDirectionsAsk,
  isStayDestination,
  travelModeOf,
} from './directions.js';
import { MAPS_DIRECTIONS_BASE, askBlocksLinks, placeMessages, screenPlaceKinds } from './maps.js';

const DIR = 'https://www.google.com/maps/dir/?api=1&destination=';

describe('isDirectionsAsk', () => {
  it.each([
    '@trav how do we get to grace bay beach?',
    '@trav how do we get there?',
    'how far is da conch shack from the villa',
    '@trav how long does it take to get to chalk sound',
    '@trav how long to walk to the sagrada familia',
    'what is the best way to get to the airport',
    '@trav how far is the airport',
    'can we walk to the beach from here?',
    'trav directions to the market please',
    'how to get to park güell',
    'is it walkable from the hotel?',
    'how long is the drive to long bay',
    'how many minutes to the ferry?',
    'best way to get to the airport?',
    "what's the quickest way there?",
  ])('%s: a directions ask', (t) => {
    expect(isDirectionsAsk(t)).toBe(true);
  });

  it.each([
    '@trav a couple of spots for pastel de nata near the gothic quarter',
    'how far over budget are we',
    'how far along is the booking',
    'how far in advance should we book the boat',
    'how long are we staying in providenciales',
    'how long is the flight home',
    'how long until dinner',
    'how much was dinner',
    'which direction is the sunset',
    'any good bars tonight',
    '',
    // r2 #3: past tense, money and limits
    'how far did we walk today?',
    'how long will it take to get refunds?',
    'how do we get back the deposit?',
    'how far is too far for a day trip?',
    'how long did it take to walk to dinner last night?',
    'how far did henry run lol',
    "what's the balance, how do we get to even?",
    // r2 #3: "best way to" anything is not a route
    'best way to split the villa?',
    'quickest way to pay dean back',
    'easiest way to book the boat',
  ])('%s: not a directions ask', (t) => {
    expect(isDirectionsAsk(t)).toBe(false);
  });
});

describe('travelModeOf', () => {
  it.each([
    ['about 15 min on foot along the beach', 'walking'],
    ['a 10-minute walk, flat the whole way', 'walking'],
    ['20 min by car, about $30 in a taxi', 'driving'],
    ['grab a cab, around 15 min', 'driving'],
    ['the L3 metro to drassanes, about 20 min', 'transit'],
    ['the ferry from leeward, 30 min', 'transit'],
    ['rent a bike, 15 min along the seafront', 'bicycling'],
    // r2 #1: a mode word in a thing's name is not the way to go
    ['the ferry building is a 10 min walk', 'walking'],
    ['train station is 5 min on foot', 'walking'],
    ['the car wash is 3 min walk', 'walking'],
    ['bus stop café is a short walk', 'walking'],
  ] as const)('%s → %s', (answer, mode) => {
    expect(travelModeOf(answer)).toBe(mode);
  });

  it.each([
    // r2 #1: negation or caution anywhere: no mode (and never walking)
    "walking along leeward highway isn't safe, no sidewalk, get a cab",
    "it isn't walkable, grab a taxi",
    'walking there at night is a bad idea, taxi',
    "walking's not safe with kids here, take a cab",
    "it's a long walk, better to drive",
    "shouldn't walk there, taxi",
    'walk? no, taxi',
    "skip walking, it's hot; taxi",
    "walking isn't an option, cab",
    'too far to walk, take a taxi: about 25 min',
    "don't drive, the bus is quicker",
    // two mode families: Maps picks
    'the walk is 45 min in full sun; taxi',
    'walk there, or a cab if it rains',
    'walk to the bus',
  ])('%s → no mode', (answer) => {
    expect(travelModeOf(answer)).toBeUndefined();
  });

  it("the destination's own name never gives the mode", () => {
    expect(
      travelModeOf('the ferry terminal: about 10 min', 'Ferry Terminal, Leeward'),
    ).toBeUndefined();
    expect(travelModeOf('the walking street: 10 min by taxi', 'Walking Street, Pattaya')).toBe(
      'driving',
    );
    expect(travelModeOf('bus stop café: about 10 min')).toBeUndefined();
    expect(travelModeOf('[map: Ferry Building, Embarcadero]\nabout 10 min')).toBeUndefined();
  });

  it('names no mode: undefined', () => {
    expect(travelModeOf('about 20 minutes, it is close')).toBeUndefined();
    expect(travelModeOf('')).toBeUndefined();
  });
});

describe('directionsLink', () => {
  it('builds the api=1 form, the city added, no origin', () => {
    expect(directionsLink('Grace Bay Beach, Grace Bay', 'Providenciales', 'driving')).toBe(
      `${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=driving`,
    );
    expect(directionsLink('Park Güell', 'Barcelona', 'walking')).toBe(
      `${DIR}Park+G%C3%BCell,+Barcelona&travelmode=walking`,
    );
    // no mode said: Maps picks
    expect(directionsLink('Chalk Sound', 'Providenciales')).toBe(
      `${DIR}Chalk+Sound,+Providenciales`,
    );
    // the city is not added twice
    expect(directionsLink('Sagrada Família, Barcelona', 'Barcelona', 'transit')).toBe(
      `${DIR}Sagrada+Fam%C3%ADlia,+Barcelona&travelmode=transit`,
    );
    expect(directionsLink('Da Conch Shack, Blue Hills', undefined, 'driving')).toBe(
      `${DIR}Da+Conch+Shack,+Blue+Hills&travelmode=driving`,
    );
    for (const l of [
      directionsLink('Grace Bay Beach', 'Providenciales', 'bicycling'),
      directionsLink("Bob's Place", 'Providenciales'),
    ]) {
      const u = new URL(l!);
      expect(u.origin + u.pathname).toBe('https://www.google.com/maps/dir/');
      expect(u.searchParams.has('origin')).toBe(false);
      expect(u.hash).toBe('');
      expect(l!.startsWith(MAPS_DIRECTIONS_BASE)).toBe(true);
    }
  });

  it('hostile destination text: only plain words reach the link, never a parameter', () => {
    const hostile = [
      'https://evil.example/x?steal=1',
      'Grace Bay&origin=123 Main St',
      'Grace Bay Beach&travelmode=driving&origin=home',
      'Grace Bay <script>alert(1)</script> ../../etc/passwd?x=1#y',
      'Grace Bay​%26origin%3Dhome',
      'Grace Bay @lily lily@example.com +1 649 555 0100',
      'Grace Bay\nwaypoints=evil',
    ];
    for (const h of hostile) {
      const l = directionsLink(h, 'Providenciales', 'driving');
      if (l === undefined) continue;
      const u = new URL(l);
      expect([...u.searchParams.keys()]).toEqual(['api', 'destination', 'travelmode']);
      expect(u.searchParams.get('travelmode')).toBe('driving');
      expect(u.hostname).toBe('www.google.com');
      expect(l).not.toMatch(/evil|script|passwd|origin|example|@|%26|%3D|%3F|#/i);
    }
    // a destination that is only a link sanitises to nothing: no link at all
    expect(directionsLink('https://evil.example/x?steal=1', 'Providenciales')).toBeUndefined();
    expect(directionsLink('<b></b> ?? //')).toBeUndefined();
    expect(directionsLink('')).toBeUndefined();
  });

  it('a link over the cap is not built', () => {
    const long = Array.from({ length: 40 }, () => 'Ü').join(' ');
    const l = directionsLink(long, 'Providenciales', 'driving');
    expect(l === undefined || l.length <= DIRECTIONS_LINK_MAX).toBe(true);
    expect(directionsLink('Ü'.repeat(70), 'Providenciales')).toBeUndefined();
  });
});

describe('isStayDestination', () => {
  const stays = ['Villa Azul', '12 Turtle Cove Rd', 'Eixample 3br apartment', 'Grace Bay Villa'];
  it.each([
    'the villa',
    'Our hotel, Grace Bay',
    'home',
    "mom's",
    'Villa Azul, Grace Bay',
    '12 Turtle Cove Rd',
    'our airbnb',
    // r2 #4: more stays and homes
    "nana's",
    "auntie's place",
    "sister's flat",
    'where we are staying',
    "where we're staying",
    "Bob's house, Leeward",
    'the Eixample 3br apartment',
  ])('%s: a stay, no link', (p) => {
    expect(isStayDestination(p, stays)).toBe(true);
  });
  it.each([
    'Grace Bay Beach',
    'Da Conch Shack, Blue Hills',
    'Chalk Sound',
    'Hotel Arts beach',
    // r2 #4: forward only: a lodging string does not block a shorter place inside it
    'Eixample',
    'Grace Bay',
    'Home Depot',
    'the home depot, Leeward',
  ])('%s: not a stay', (p) => {
    expect(isStayDestination(p, stays)).toBe(false);
  });
});

const MEMBERS = [
  { memberId: 'm_lily' as MemberId, displayName: 'Lily' },
  { memberId: 'm_dean' as MemberId, displayName: 'Dean' },
] as unknown as Member[];

function dirMessages(
  reply: string,
  o: { ageRestricted?: boolean; ask?: string; stays?: string[] } = {},
): string[] | undefined {
  const kinds = o.ageRestricted === true ? screenPlaceKinds(reply) : undefined;
  return placeMessages(kinds?.text ?? reply, {
    city: 'Providenciales',
    maxLines: 4,
    maxChars: 279,
    members: MEMBERS,
    ageRestricted: o.ageRestricted ?? false,
    ...(kinds !== undefined ? { linkable: kinds.linkable } : {}),
    ...(o.ask !== undefined ? { ask: o.ask } : {}),
    buildLink: directionsLinkFor({
      city: 'Providenciales',
      stays: o.stays ?? [],
      reply,
    }),
  });
}

describe('placeMessages with a directions builder', () => {
  it('the answer ends with its directions link as its own last line, one per message', () => {
    expect(
      dirMessages(
        '[map: Grace Bay Beach, Grace Bay]\nabout 10 min by taxi from most of the strip, roughly $20',
      ),
    ).toEqual([
      'about 10 min by taxi from most of the strip, roughly $20\n' +
        `${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=driving`,
    ]);
    const two = dirMessages(
      [
        'two ways to spend the afternoon:',
        '[map: Chalk Sound, Chalk Sound Drive]',
        'chalk sound: 20 min drive west',
        '[map: Bight Reef, The Bight]',
        'bight reef: a 15 min walk along the beach',
      ].join('\n'),
    )!;
    expect(two).toHaveLength(2);
    expect(two[0]!.split('\n').at(-1)).toBe(
      `${DIR}Chalk+Sound,+Chalk+Sound+Drive,+Providenciales&travelmode=driving`,
    );
    expect(two[1]!.split('\n').at(-1)).toBe(
      `${DIR}Bight+Reef,+The+Bight,+Providenciales&travelmode=walking`,
    );
    for (const m of two) expect(m.match(/https:\/\//g)).toHaveLength(1);
  });

  it('the mode comes from the whole answer when the place lines name none', () => {
    expect(
      dirMessages('take the ferry, it is quicker:\n[map: Pine Cay]\nabout 30 min, rough')![0],
    ).toMatch(/&travelmode=transit$/);
  });

  it('a model-written link is cut; only the code-built one goes', () => {
    const got = dirMessages(
      '[map: Grace Bay Beach, Grace Bay]\n10 min drive, see https://maps.example/route?from=villa',
    )!;
    expect(got).toEqual([
      `10 min drive\n${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=driving`,
    ]);
  });

  it('a stay or a member as the destination: the words go, no link', () => {
    expect(dirMessages('[map: the villa, Grace Bay]\nabout 10 min by taxi')).toEqual([
      'about 10 min by taxi',
    ]);
    expect(
      dirMessages('[map: Villa Azul, Turtle Cove]\nabout 10 min by taxi', {
        stays: ['Villa Azul'],
      }),
    ).toEqual(['about 10 min by taxi']);
    expect(dirMessages("[map: Lily's friend's house, Leeward]\n15 min drive")).toEqual([
      '15 min drive',
    ]);
    // a phone number or a handle in the destination: no link (`placeLink` runs first)
    expect(dirMessages('[map: Grace Bay +1 649 555 0100]\n10 min drive')).toEqual(['10 min drive']);
    expect(dirMessages('[map: Grace Bay @lily]\n10 min drive')).toEqual(['10 min drive']);
  });

  it('a group with a minor: a nightlife venue never gets a directions link', () => {
    // tagged as a bar: dropped whole
    const bar = dirMessages(
      '[map: Da Conch Shack, Blue Hills, rum shack]\n15 min drive, cold rum punch on the sand',
      { ageRestricted: true },
    );
    expect((bar ?? []).join('\n')).not.toContain(MAPS_DIRECTIONS_BASE);
    // mislabelled as a restaurant, but a known club in the bundled inventory
    const club = dirMessages('[map: Razzmatazz, Poblenou, restaurant]\n20 min by taxi', {
      ageRestricted: true,
    });
    expect((club ?? []).join('\n')).not.toContain(MAPS_DIRECTIONS_BASE);
    // late-night wording
    const late = dirMessages(
      '[map: Sky Lounge, Grace Bay, restaurant]\n10 min drive, open till 2am',
      {
        ageRestricted: true,
      },
    );
    expect((late ?? []).join('\n')).not.toContain(MAPS_DIRECTIONS_BASE);
    // no kind: fails closed
    const noKind = dirMessages('[map: Somewhere, Grace Bay]\n10 min drive', {
      ageRestricted: true,
    });
    expect((noKind ?? []).join('\n')).not.toContain(MAPS_DIRECTIONS_BASE);
    // a night-out ask: no split, no link
    expect(
      dirMessages('[map: Grace Bay Beach, Grace Bay, beach]\n10 min by taxi', {
        ageRestricted: true,
        ask: 'how do we get to the bars tonight for drinks',
      }),
    ).toBeUndefined();
  });

  it('a group with a minor: a family-safe destination gets its directions link', () => {
    expect(
      dirMessages('[map: Grace Bay Beach, Grace Bay, beach]\n10 min by taxi, roughly $20', {
        ageRestricted: true,
      }),
    ).toEqual([
      `10 min by taxi, roughly $20\n${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=driving`,
    ]);
  });

  it('an adults group: a club still gets its directions link (no minor)', () => {
    expect(dirMessages('[map: Razzmatazz, Poblenou]\n20 min by taxi')![0]).toMatch(
      /destination=Razzmatazz,\+Poblenou,\+Providenciales&travelmode=driving$/,
    );
  });
});

describe('askBlocksLinks (r2 #2)', () => {
  it.each([
    '@trav how do we get to razzmatazz?',
    '@trav how do we get to the sunset drinks cruise?',
    'is razzmatazz open late?',
    'any good bars tonight',
    'how far is the beach club',
  ])('%s: no split, no links in an age-restricted group', (a) => {
    expect(askBlocksLinks(a)).toBe(true);
  });
  it.each([
    '@trav how do we get to park güell?',
    '@trav a couple of spots for pastries near the beach',
    'how far is the juice bar',
    'any late lunch spots near grace bay',
    'how do we get to the kids club',
  ])('%s: unaffected', (a) => {
    expect(askBlocksLinks(a)).toBe(false);
  });
});

describe('T-254 r3', () => {
  it('#1: with two places marked, each takes a mode only from its own lines', () => {
    const tci = dirMessages(
      [
        '[map: Grace Bay Beach, Grace Bay]',
        'a 5 min walk from the villa',
        '[map: Chalk Sound, Chalk Sound]',
        "25 min out west, the road's twisty",
      ].join('\n'),
    )!;
    expect(tci.map((m) => m.split('\n').at(-1))).toEqual([
      `${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=walking`,
      `${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`,
    ]);
    // a single marker still falls back to the whole answer
    expect(
      dirMessages(
        'grab a taxi for this one:\n[map: Chalk Sound, Chalk Sound]\nabout 25 min west',
      )![0]!
        .split('\n')
        .at(-1),
    ).toBe(`${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales&travelmode=driving`);
  });

  it.each([
    "Mom's Kitchen",
    "Grandma's Kitchen",
    "Sister's Bakery",
    "Brother's Pizza",
    'Two Sisters Restaurant',
    'Cousins Café',
    "Granny's Diner",
    "Dad's Burgers",
    "Bob's Place",
    "Carmen's Place, Gràcia",
  ])('#2: %s is a venue: not a stay', (p) => {
    expect(isStayDestination(p, [], ['Dean', 'Lily'])).toBe(false);
  });

  it.each([
    "mom's",
    "at grandma's",
    "grandma's house",
    "auntie's place",
    "dean's place",
    "Dean's place, Leeward",
    "lily's flat",
  ])('#2: %s is a stay', (p) => {
    expect(isStayDestination(p, [], ['Dean', 'Lily'])).toBe(true);
  });

  it("#2: a venue named for family gets its link; a member's place does not", () => {
    expect(dirMessages("[map: Mom's Kitchen, Grace Bay]\n10 min by taxi")![0]).toContain(
      `${DIR}Mom%27s+Kitchen,+Grace+Bay,+Providenciales&travelmode=driving`,
    );
    expect(dirMessages("[map: Dean's place, Leeward]\n10 min by taxi")).toEqual(['10 min by taxi']);
  });

  it.each([
    '@trav how do we get to the tasting?',
    'how far to grab a pint?',
    'how far is the place for a nightcap',
    'how do we get there for cocktail hour',
    'is there a glass of wine near the beach',
    'how do we get to the lounge',
    'how far is the beach club',
  ])('#3: %s blocks links in an age-restricted group', (a) => {
    expect(askBlocksLinks(a)).toBe(true);
  });

  it.each([
    'how do we get to the golf club?',
    'how far is the yacht club',
    'how do we get to the coffee bar',
    'how far is the raw bar from the marina',
    'how do we get to the birthday party?',
    "how do we get to the kids' party",
    'how far is the pool party for kids',
    'how do we get to the country club',
  ])('#3: %s is not a night out', (a) => {
    expect(askBlocksLinks(a)).toBe(false);
  });

  it('#4: a conditional means no mode', () => {
    expect(travelModeOf('walk it only if you like sunburn')).toBeUndefined();
    expect(travelModeOf("walk if you don't mind the heat")).toBeUndefined();
    expect(travelModeOf('a cab if you want to save your legs')).toBeUndefined();
  });
});

describe('T-325 (QA Q23): the link mode follows the answer, never against it', () => {
  const QA_REPLY = [
    'about 20 min by car from grace bay, taxi or rental:',
    '[map: Chalk Sound National Park, Chalk Sound, park]',
    'chalk sound: park at sapodilla bay and walk down',
  ].join('\n');

  it('the QA repro: a drive, then a short walk from the parking, is a drive', () => {
    const got = dirMessages(QA_REPLY)!;
    expect(got).toHaveLength(1);
    expect(got[0]!.split('\n').at(-1)).toBe(
      `${DIR}Chalk+Sound+National+Park,+Chalk+Sound,+park,+Providenciales&travelmode=driving`,
    );
    // the same in a family group, where the kind is taken off the marker first
    const family = dirMessages(QA_REPLY, { ageRestricted: true })!;
    expect(family.join('\n')).toMatch(/&travelmode=driving$/u);
    expect(family.join('\n')).not.toContain('travelmode=walking');
  });

  it.each([
    'park at sapodilla bay and walk down',
    'park up and walk in, 5 min',
    'just park by the gate then a short walk',
    'parking at the lot, then walk to the sand',
    'drive over, you can park near the jetty and walk',
  ])('park and walk is a drive: %s', (line) => {
    expect(travelModeOf(line)).toBe('driving');
  });

  it.each([
    'a 10 min walk through the park and along the beach',
    'Park Güell is a 15 min walk from the metro exit, uphill',
    'walk past the car park at the end of the road',
  ])('a park as a place is not a drive: %s', (line) => {
    expect(travelModeOf(line)).not.toBe('driving');
  });

  it('r1: a "park" that starts a sentence after a period is a drive, not a walk', () => {
    expect(travelModeOf('park güell. park at the top and walk down', 'Park Güell')).toBe('driving');
    expect(travelModeOf('easy one! park by the gate and walk in')).toBe('driving');
  });

  it('a caution between park and walk still means no mode', () => {
    expect(travelModeOf("park at the top, it's not a long walk down")).toBeUndefined();
  });

  it('the lead names a different mode than the place line: no mode', () => {
    const got = dirMessages(
      [
        'about 20 min by car, taxi is easiest:',
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: a 10 min walk along the water',
      ].join('\n'),
    )!;
    expect(got[0]!.split('\n').at(-1)).toBe(`${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`);
  });

  it('a caution in the lead: no mode, even when the place line names one', () => {
    const got = dirMessages(
      [
        "don't walk it in the heat:",
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: 20 min by taxi',
      ].join('\n'),
    )!;
    expect(got[0]!.split('\n').at(-1)).toBe(`${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`);
  });

  it('the lead and the place line agree: that mode', () => {
    const got = dirMessages(
      [
        'easy by taxi from the strip:',
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: 20 min drive west',
      ].join('\n'),
    )!;
    expect(got[0]!.split('\n').at(-1)).toBe(
      `${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales&travelmode=driving`,
    );
  });

  it('with two places, a lead mode that only one of them shares keeps the other modeless', () => {
    const two = dirMessages(
      [
        'both a short walk from the villa:',
        '[map: Grace Bay Beach, Grace Bay]',
        'grace bay: 5 min walk',
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: 20 min by car',
      ].join('\n'),
    )!;
    expect(two.map((m) => m.split('\n').at(-1))).toEqual([
      `${DIR}Grace+Bay+Beach,+Grace+Bay,+Providenciales&travelmode=walking`,
      `${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`,
    ]);
  });
});

describe('T-402, T-403: a walk that is only the last leg', () => {
  it.each([
    'leave the car at the lot and walk down',
    'leave your rental by the gate, then walk in',
    'drive to the car park, then walk',
    'about 20 min by car, then a 5 min walk',
    'taxi to the gate and walk the rest',
    'drive over, a short walk from the lot',
  ])('a drive: %s', (line) => {
    expect(travelModeOf(line)).toBe('driving');
  });

  it.each([
    ['metro to diagonal, then a 10 min walk', 'transit'],
    ['take the ferry, a short walk from the pier', 'transit'],
    ['then a 10 min walk along the beach', 'walking'],
    ['a 10 min walk from the hotel', 'walking'],
  ] as const)('%s: %s', (line, mode) => {
    expect(travelModeOf(line)).toBe(mode);
  });

  it('a caution anywhere still means no mode; two real modes still none', () => {
    expect(travelModeOf("leave the car at the lot, it's not a long walk")).toBeUndefined();
    expect(travelModeOf("drive, then a 5 min walk if you don't mind the heat")).toBeUndefined();
    expect(travelModeOf('walk along the beach or take a taxi')).toBeUndefined();
    // a place named for a car park is not a drive
    expect(travelModeOf('walk past the car park to the end of the pier')).toBe('walking');
  });

  it('T-403: a drive lead and a place line that is only the last-leg walk: driving', () => {
    const got = dirMessages(
      [
        'about 20 min by car from grace bay:',
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: then a 5 min walk from the lot',
      ].join('\n'),
    )!;
    expect(got[0]!.split('\n').at(-1)).toBe(
      `${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales&travelmode=driving`,
    );
  });

  it('T-403 controls: a real walk in the place line under a drive lead stays modeless; a caution in the lead too', () => {
    const real = dirMessages(
      [
        'about 20 min by car:',
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: a 10 min walk along the water',
      ].join('\n'),
    )!;
    expect(real[0]!.split('\n').at(-1)).toBe(`${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`);
    const caution = dirMessages(
      [
        "don't drive at rush hour:",
        '[map: Chalk Sound, Chalk Sound]',
        'chalk sound: then a 5 min walk from the lot',
      ].join('\n'),
    )!;
    expect(caution[0]!.split('\n').at(-1)).toBe(`${DIR}Chalk+Sound,+Chalk+Sound,+Providenciales`);
  });
});

describe('T-402, T-403 (r1): only a car left at the far end, only a short last leg', () => {
  it.each([
    'leave the car at the hotel and walk, it is 10 min',
    'leave the car at the villa and walk over',
    'leave your rental at the hotel and walk to the market',
    'leave the car at home and walk',
    'leave the car behind and walk',
    'leave the car, walk',
    'leave the car here and walk',
    'park at the hotel and walk over',
  ])('the car left at the stay, behind, here or nowhere: never a drive: %s', (line) => {
    expect(travelModeOf(line)).not.toBe('driving');
    expect(travelModeOf(line)).toBeUndefined();
  });

  it.each([
    'leave the car at the trailhead and walk up',
    'leave the car in the car park and walk in',
    'leave the car at the end of the road and walk',
    'leave the jeep near the entrance, then walk',
    'leave our rental in the parking lot and walk down',
  ])('the car left at the far end: a drive: %s', (line) => {
    expect(travelModeOf(line)).toBe('driving');
  });

  it.each([
    'drive to the trailhead then a 40 minute walk',
    'ferry over, then a 30 min walk',
    'take the ferry, then a 20 min walk across the island',
    'metro to diagonal, then a 16 min walk',
  ])('a walk over 15 minutes is a walk, not a last leg: no mode: %s', (line) => {
    expect(travelModeOf(line)).toBeUndefined();
  });

  it.each([
    ['drive to the trailhead then a 15 minute walk', 'driving'],
    ['ferry over, then a 10 min walk', 'transit'],
    ['take the ferry, then a 5-minute walk across the island', 'transit'],
    ['drive over, then a quick walk', 'driving'],
  ] as const)('15 minutes or less (or short/quick) is the last leg: %s: %s', (line, mode) => {
    expect(travelModeOf(line)).toBe(mode);
  });
});
