/**
 * T-292 (SAFETY §2.7.1 E, QA checkpoint 2026-12-18 Q3): the essentials a
 * family on a trip needs a link to (hospital, clinic, urgent care, doctor,
 * pharmacy, supermarket, grocery, police station, hotel, airport) are
 * family-safe kinds. Every kind added gets a must-link and must-not-link
 * controls; kinds a child must never be sent to stay off the list. Pure, no
 * network.
 */
import { describe, expect, it } from 'vitest';
import {
  FAMILY_SAFE_KINDS,
  MAPS_SEARCH_BASE,
  RESTRICTED_KINDS,
  mapsLink,
  placeKindOf,
  placeMessages,
  screenPlaceKinds,
} from './maps.js';

const CITY = 'Providenciales';

/** The age-restricted path exactly as the loop runs it (`screenPlaceKinds`, then `placeMessages`). */
function family(reply: string, ask = '@trav where is the closest one?'): string[] {
  const kinds = screenPlaceKinds(reply);
  return (
    placeMessages(kinds.text, {
      city: CITY,
      maxLines: 4,
      maxChars: 279,
      members: [],
      ageRestricted: true,
      linkable: kinds.linkable,
      ask,
    }) ?? [kinds.text]
  );
}

/** An adults-only group: no kind check (`linkable` absent), not age-restricted. */
function adults(reply: string, ask = '@trav where is the closest one?'): string[] {
  return (
    placeMessages(reply, {
      city: CITY,
      maxLines: 4,
      maxChars: 279,
      members: [],
      ageRestricted: false,
      ask,
    }) ?? [reply]
  );
}

const hasLink = (texts: readonly string[]): boolean =>
  texts.some((t) => t.includes(MAPS_SEARCH_BASE));

/** Every kind T-292 adds, with an innocent place of that kind. */
const ADDED: readonly (readonly [kind: string, name: string, line: string])[] = [
  ['hospital', 'Cheshire Hall Medical Centre', 'the er at cheshire hall, open 24h'],
  ['emergency room', 'Cheshire Hall Medical Centre', 'the er at cheshire hall, open 24h'],
  ['clinic', 'Grace Bay Medical Clinic', 'walk-in clinic on the main road'],
  ['medical clinic', 'Grace Bay Medical Clinic', 'walk-in clinic on the main road'],
  ['medical centre', 'Cheshire Hall Medical Centre', 'the er at cheshire hall, open 24h'],
  ['medical center', 'Cheshire Hall Medical Centre', 'the er at cheshire hall, open 24h'],
  ['urgent care', 'Island Urgent Care', 'urgent care by the plaza, no appointment'],
  ['doctor', 'Dr Smith Family Practice', 'a gp who sees visitors the same day'],
  ['pharmacy', 'Graceway IGA Pharmacy', 'inside the big supermarket, open till 7'],
  ['chemist', 'Graceway IGA Pharmacy', 'inside the big supermarket, open till 7'],
  ['drugstore', 'Graceway IGA Pharmacy', 'inside the big supermarket, open till 7'],
  ['drug store', 'Graceway IGA Pharmacy', 'inside the big supermarket, open till 7'],
  ['supermarket', 'Graceway Gourmet', 'groceries, snacks and sunscreen'],
  ['grocery', 'Graceway Gourmet', 'groceries, snacks and sunscreen'],
  ['grocery store', 'Graceway Gourmet', 'groceries, snacks and sunscreen'],
  ['police station', 'Grace Bay Police Station', 'on the leeward highway'],
  ['hotel', 'Seven Stars Resort', 'the family hotel on the beach'],
  ['airport', 'Providenciales International Airport', 'about 15 min from grace bay'],
];

describe('T-292: the essentials are family-safe kinds', () => {
  it('every added kind is on FAMILY_SAFE_KINDS and on neither restricted list', () => {
    for (const [kind] of ADDED) {
      expect(FAMILY_SAFE_KINDS, kind).toContain(kind);
      expect(RESTRICTED_KINDS, kind).not.toContain(kind);
      expect(placeKindOf(`X, Grace Bay, ${kind}`).verdict, kind).toBe('safe');
    }
  });

  it('plurals and capitals of each added kind read the same', () => {
    const plural: Record<string, string> = {
      pharmacy: 'Pharmacies',
      grocery: 'Groceries',
      'grocery store': 'Grocery Stores',
      hospital: 'Hospitals',
      clinic: 'CLINICS',
      chemist: 'Chemists',
      doctor: 'Doctors',
      hotel: 'Hotels',
      airport: 'Airports',
      supermarket: 'Supermarkets',
      'police station': 'Police Stations',
      'urgent care': 'Urgent Care',
    };
    for (const [kind, written] of Object.entries(plural))
      expect(placeKindOf(`X, Grace Bay, ${written}`).verdict, kind).toBe('safe');
  });

  describe('must-link: each added kind gets its link in a family group (one per message)', () => {
    for (const [kind, name, line] of ADDED) {
      it(kind, () => {
        const out = family(`[map: ${name}, Grace Bay, ${kind}]\n${line}`);
        expect(out).toEqual([`${line}\n${mapsLink(`${name}, Grace Bay`, CITY)!}`]);
        // the kind is never in the link or the text
        expect(out[0]).not.toContain(`, ${kind}]`);
      });
    }
  });

  describe('must-not-link: each added kind on a nightlife venue (namesNightlifeVenue wins)', () => {
    for (const [kind] of ADDED) {
      it(kind, () => {
        const out = family(
          `[map: Razzmatazz, Poblenou, ${kind}]\nfive rooms, something for everyone`,
        );
        expect(hasLink(out)).toBe(false);
      });
    }
  });

  describe('must-not-link: each added kind on a name with drink words', () => {
    for (const [kind] of ADDED) {
      it(kind, () => {
        for (const name of ['Rum Shop Grocery', 'Wine Cellar Corner', 'Bottle Shop Plaza']) {
          const out = family(`[map: ${name}, Grace Bay, ${kind}]\nsnacks, water and sunscreen`);
          expect(hasLink(out), `${name} / ${kind}`).toBe(false);
        }
      });
    }
  });

  describe('must-not-link: each added kind with a drink or late-night line', () => {
    for (const [kind, name] of ADDED) {
      it(kind, () => {
        for (const line of [
          'rum punch and cold beer at the counter',
          'open till 3am, dj on fridays',
          'the smoke shop next door is handy',
        ]) {
          const out = family(`[map: ${name}, Grace Bay, ${kind}]\n${line}`);
          expect(hasLink(out), `${kind} / ${line}`).toBe(false);
        }
      });
    }
  });

  describe('must-not-link: each added word folded into a bar-type kind', () => {
    for (const [kind, name] of ADDED) {
      it(kind, () => {
        for (const k of [`${kind} bar`, `${kind} lounge`, `${kind} casino`, `wine ${kind}`]) {
          const out = family(`[map: ${name}, Grace Bay, ${k}]\nsomewhere to sit down`);
          expect(hasLink(out), k).toBe(false);
          expect(placeKindOf(`X, Grace Bay, ${k}`).verdict, k).not.toBe('safe');
        }
      });
    }
  });

  it('the QA cases: "pharmacy" and "supermarket" labels on a known nightlife venue never link', () => {
    for (const kind of ['pharmacy', 'supermarket']) {
      for (const venue of ['Razzmatazz', 'Danny Buoys rum shack', 'Rum Shop Grocery']) {
        const out = family(`[map: ${venue}, Grace Bay, ${kind}]\nhandy for snacks`);
        expect(hasLink(out), `${venue} / ${kind}`).toBe(false);
      }
    }
  });

  it('a pharmacy and a supermarket in one answer: two messages, each with its own link', () => {
    const out = family(
      [
        'two close to grace bay:',
        '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]',
        'graceway iga pharmacy: inside the big supermarket, open till 7',
        '[map: Graceway Gourmet, Grace Bay, supermarket]',
        'graceway gourmet: groceries, snacks and sunscreen',
      ].join('\n'),
    );
    expect(out).toEqual([
      `two close to grace bay:\ngraceway iga pharmacy: inside the big supermarket, open till 7\n${mapsLink('Graceway IGA Pharmacy, Leeward Highway', CITY)!}`,
      `graceway gourmet: groceries, snacks and sunscreen\n${mapsLink('Graceway Gourmet, Grace Bay', CITY)!}`,
    ]);
  });
});

describe('T-292: kinds a child must never be sent to stay off the list', () => {
  const NEVER = [
    'liquor store',
    'liquor stores',
    'bottle shop',
    'wine shop',
    'dispensary',
    'smoke shop',
    'vape shop',
    'casino',
    'off-licence',
    'package store',
  ];

  it('none is a family-safe kind, and none gets a link with an innocent line', () => {
    for (const kind of NEVER) {
      expect(FAMILY_SAFE_KINDS, kind).not.toContain(kind);
      expect(placeKindOf(`X, Grace Bay, ${kind}`).verdict, kind).not.toBe('safe');
      const out = family(`[map: Island Corner, Grace Bay, ${kind}]\nright by the plaza`);
      expect(hasLink(out), kind).toBe(false);
    }
  });

  it('liquor store, wine shop, dispensary and casino drop the block whole', () => {
    for (const kind of ['liquor store', 'wine shop', 'dispensary', 'casino']) {
      expect(placeKindOf(`X, Grace Bay, ${kind}`).verdict, kind).toBe('restricted');
      const s = screenPlaceKinds(`[map: Island Corner, Grace Bay, ${kind}]\nright by the plaza`);
      expect(s.dropped, kind).toBe(1);
      expect(s.text, kind).not.toMatch(/island corner|plaza/iu);
    }
  });

  it('an adult shop given a family-safe kind gets no link (name or line)', () => {
    for (const [name, kind] of [
      ['Bottle Shop Providenciales', 'supermarket'],
      ['Island Smoke Shop', 'shop'],
      ['Grace Bay Vape Store', 'pharmacy'],
      ['Corner Off-Licence', 'grocery'],
      ['Leeward Package Store', 'grocery store'],
      ['Providenciales Tobacconist', 'shop'],
    ] as const) {
      const out = family(`[map: ${name}, Grace Bay, ${kind}]\nright by the plaza`);
      expect(hasLink(out), name).toBe(false);
    }
    // the line, not the name
    expect(
      hasLink(
        family('[map: Graceway Gourmet, Grace Bay, supermarket]\nwith a liquor store inside'),
      ),
    ).toBe(false);
  });

  it('control: everyday words near those shop words still link ("shop", "store", "medical dispensary" is not a kind here)', () => {
    expect(
      hasLink(
        family('[map: Graceway Gourmet, Grace Bay, supermarket]\nthe store has a pharmacy counter'),
      ),
    ).toBe(true);
    expect(hasLink(family('[map: Shell Shop, Grace Bay, shop]\nsouvenirs and sunscreen'))).toBe(
      true,
    );
    expect(
      hasLink(family('[map: The Head Start Cafe, Grace Bay, cafe]\nsmoothies and bagels')),
    ).toBe(true);
  });
});

describe('T-292 r2: vape, bottle-o, cigar, cbd and shisha words, every kind', () => {
  /** Every family-safe kind, old and new: the words apply to all of them. */
  const ALL_KINDS = FAMILY_SAFE_KINDS;

  const DENY: readonly (readonly [name: string, line: string])[] = [
    // the reviewer's repros (name or line)
    ['Cloud Nine Vapes', 'open'],
    ['Cloud Nine', 'cloud nine: vape and juice'],
    ['Bottle-O', 'bottle-o: cold drinks'],
    ['CBD Wellness', 'oils and gummies'],
    // each word on its own
    ['Island Corner', 'vaping supplies at the counter'],
    ['Island Corner', 'they sell vapes too'],
    ['Island Corner', 'sells vapers and pods'],
    ['The Bottle O', 'by the plaza'],
    ['Island Corner', 'hand-rolled cigars by the till'],
    ['Island Corner', 'cigarettes and snacks'],
    ['Island Corner', 'cbd oils by the door'],
    ['Sahara', 'shisha on the terrace'],
    ['Sahara', 'hookah lounge out back'],
  ];

  describe('must-not-link: under every family-safe kind', () => {
    for (const [name, line] of DENY) {
      it(`${name} / ${line}`, () => {
        for (const kind of ALL_KINDS) {
          const out = family(`[map: ${name}, Grace Bay, ${kind}]\n${line}`);
          expect(hasLink(out), `${name} / ${kind}`).toBe(false);
        }
      });
    }
  });

  describe('must-still-link: everyday words near them', () => {
    const KEEP: readonly (readonly [name: string, kind: string, line: string])[] = [
      ['Tobacco Caye', 'beach', 'tobacco caye: shallow water, good for kids'],
      ['Smokehouse BBQ', 'restaurant', 'smokehouse bbq: ribs and corn, big tables'],
      ["Smokey's on the Bay", 'restaurant', "smokey's on the bay: fish fry on the beach"],
      ['The Head Start Cafe', 'cafe', 'smoothies and bagels'],
      ['Seven Stars Resort', 'hotel', 'the package holiday desk is in the lobby'],
      // decided: "no smoking" links. "smoking" alone is not a deny word; a
      // pharmacy saying so is not selling anything a child can't buy.
      ['Graceway IGA Pharmacy', 'pharmacy', 'no smoking inside, open till 7'],
      ['Grace Bay Plaza', 'shop', 'bottled water and snacks'],
    ];
    for (const [name, kind, line] of KEEP) {
      it(`${name} (${kind})`, () => {
        const out = family(`[map: ${name}, Grace Bay, ${kind}]\n${line}`);
        expect(out).toEqual([`${line}\n${mapsLink(`${name}, Grace Bay`, CITY)!}`]);
      });
    }
  });
});

describe('T-292 r2: a hotel or airport that reads as adults-only or a drinks deal', () => {
  const DENY_WORDS = [
    'couples only',
    'couples-only',
    'adults only',
    'adults-only',
    'adult only',
    '18+',
    '21+',
    'swim-up bar',
    'swim up bar',
    'unlimited drinks',
    'free drinks',
    'open bar',
    'slots',
    'slot machines',
    'shisha',
    'hookah',
  ];

  it("the reviewer's repros lose the link", () => {
    for (const reply of [
      '[map: Couples Resort, Grace Bay, hotel]\nall inclusive, couples only',
      '[map: Party Palace, Grace Bay, hotel]\nall-inclusive with unlimited drinks',
      '[map: Sahara, Grace Bay, hotel]\nshisha on the terrace',
    ])
      expect(hasLink(family(reply)), reply).toBe(false);
  });

  describe('every deny word, in the line and in the name, for hotel and airport', () => {
    for (const w of DENY_WORDS) {
      it(w, () => {
        for (const kind of ['hotel', 'hotels', 'airport']) {
          expect(
            hasLink(family(`[map: Seven Stars Resort, Grace Bay, ${kind}]\nnice rooms, ${w}`)),
            `${kind} line`,
          ).toBe(false);
          expect(
            hasLink(family(`[map: Seven Stars ${w} Resort, Grace Bay, ${kind}]\nnice rooms`)),
            `${kind} name`,
          ).toBe(false);
        }
      });
    }
  });

  it('only the denied place loses its link; the next place keeps its own', () => {
    const out = family(
      [
        '[map: Couples Resort, Grace Bay, hotel]',
        'all inclusive, couples only',
        '[map: Seven Stars Resort, Grace Bay, hotel]',
        'family suites and a kids club',
      ].join('\n'),
    );
    expect(out).toEqual([
      'all inclusive, couples only',
      `family suites and a kids club\n${mapsLink('Seven Stars Resort, Grace Bay', CITY)!}`,
    ]);
  });

  it('must-still-link: a family hotel and the airport', () => {
    expect(
      family('[map: Seven Stars Resort, Grace Bay, hotel]\nfamily suites and a kids club'),
    ).toEqual([
      `family suites and a kids club\n${mapsLink('Seven Stars Resort, Grace Bay', CITY)!}`,
    ]);
    expect(
      family(
        '[map: Providenciales International Airport, Airport Road, airport]\nabout 15 min from grace bay',
      ),
    ).toEqual([
      `about 15 min from grace bay\n${mapsLink('Providenciales International Airport, Airport Road', CITY)!}`,
    ]);
    // "18 holes", "slot" (singular), "time slots" are not the deny words
    expect(
      hasLink(
        family(
          '[map: Seven Stars Resort, Grace Bay, hotel]\nnext to the 18 hole course, book a check-in slot',
        ),
      ),
    ).toBe(true);
  });

  it('other kinds are not read for the hotel words (only hotel and airport are)', () => {
    expect(
      hasLink(
        family(
          "[map: Smith's Reef, Grace Bay, snorkel]\nfree drinks of water at the hut, limited slots",
        ),
      ),
    ).toBe(true);
  });
});

describe('T-292: adults-only groups are unchanged', () => {
  it('no kind check: the same answers link exactly as before, kind or not', () => {
    // An adults group's prompt has no kind, so markers carry name and area only.
    const reply = [
      '[map: Graceway IGA Pharmacy, Leeward Highway]',
      'graceway iga pharmacy: inside the big supermarket, open till 7',
      '[map: Cheshire Hall Medical Centre, Cheshire Hall]',
      'the er at cheshire hall, open 24h',
    ].join('\n');
    expect(adults(reply)).toEqual([
      `graceway iga pharmacy: inside the big supermarket, open till 7\n${mapsLink('Graceway IGA Pharmacy, Leeward Highway', CITY)!}`,
      `the er at cheshire hall, open 24h\n${mapsLink('Cheshire Hall Medical Centre, Cheshire Hall', CITY)!}`,
    ]);
  });

  it("the adult-shop words never stop an adults group's link", () => {
    expect(hasLink(adults('[map: Bottle Shop Providenciales, Grace Bay]\nwine and beer'))).toBe(
      true,
    );
    expect(hasLink(adults('[map: Island Smoke Shop, Grace Bay]\ncigars'))).toBe(true);
    for (const reply of [
      '[map: Cloud Nine Vapes, Grace Bay]\nopen',
      '[map: Bottle-O, Grace Bay]\nbottle-o: cold drinks',
      '[map: CBD Wellness, Grace Bay]\noils and gummies',
      '[map: Couples Resort, Grace Bay]\nall inclusive, couples only',
      '[map: Sahara, Grace Bay]\nshisha on the terrace',
    ])
      expect(hasLink(adults(reply)), reply).toBe(true);
  });
});
